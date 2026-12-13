"""Private Electron control channel around the existing LAN transfer service."""
from __future__ import annotations

import argparse
import json
import logging
import os
import secrets
import sys
import threading
import time
from pathlib import Path

from . import __version__, launcher
from .errors import AppError
from .ports import BAD_PORTS
from .runtime import InstanceGuard, RuntimeStore
from .server import Server
from .state import State

MAX_MESSAGE = 65536


class DesktopChannel:
    def __init__(self, secret: str, state: State):
        self.secret = secret
        self.state = state
        self.ready = threading.Event()
        self.lock = threading.RLock()
        self.writer_lock = threading.Lock()
        self.pending: dict[str, dict] = {}
        self.dialog_busy = False
        self.tray_available = False
        self.closed = False
        self.failure = None
        self.chrome = self
        self.thread = threading.Thread(target=self.read, name='electron-control', daemon=True)

    def send(self, value: dict):
        payload = json.dumps(value, ensure_ascii=False, separators=(',', ':'))
        if len(payload.encode('utf-8')) > MAX_MESSAGE:
            raise AppError('桌面响应超过协议限制。', 500, 'desktop-protocol')
        with self.writer_lock:
            sys.stdout.write(payload + '\n')
            sys.stdout.flush()

    def preferences(self):
        return {'closeBehavior': self.state.config.get('preferences', {}).get('windowCloseBehavior', 'tray'),
                'trayAvailable': self.tray_available}

    def status(self):
        state = self.state
        return {
            'version': __version__, 'pid': os.getpid(),
            'phase': 'stopping' if state.stopping.is_set() else 'running',
            'busy': bool(state.uploads.active_count() or state.active_downloads or state.scan_busy or state.scanning or self.dialog_busy),
            'closeBehavior': self.preferences()['closeBehavior'],
            'theme': state.config.get('preferences', {}).get('windowTheme', 'auto'),
            'trayNoticeSeen': state.config.get('preferences', {}).get('trayNoticeSeen', False),
            'settingsProtected': bool(state.settings.problem),
        }

    def ensure_can_shutdown(self):
        if self.dialog_busy:
            raise AppError('请先关闭系统文件选择窗口，再退出 LanDrop。', 409, 'desktop-busy')

    def _on_ui(self, operation):
        return operation()

    def set_theme(self, mode):
        return self.call('theme', {'mode': mode})

    def call(self, action: str, params: dict | None = None):
        if action not in {'files', 'folder', 'open-inbox', 'activate', 'shutdown', 'theme'}:
            raise AppError('未知的桌面操作。', 400, 'desktop-action')
        if not self.ready.wait(20) or self.closed:
            raise AppError('桌面窗口暂时无法响应，请重新打开程序。', 503, 'desktop-unavailable')
        picker = action in {'files', 'folder'}
        with self.lock:
            if picker and self.dialog_busy:
                raise AppError('请先完成当前的文件选择。', 409, 'desktop-busy')
            if picker:
                self.dialog_busy = True
            identifier = secrets.token_hex(16)
            request = {'event': threading.Event()}
            self.pending[identifier] = request
        try:
            self.send({'type': 'desktop-call', 'id': identifier, 'action': action, 'params': params or {}})
            deadline = time.monotonic() + (600 if picker else 20)
            while not request['event'].wait(.2):
                if self.closed or time.monotonic() > deadline:
                    raise AppError('桌面操作未完成，请重试。', 503, 'desktop-timeout')
            if request.get('error'):
                raise AppError(request['error'], 503, 'desktop-operation')
            result = request.get('value')
            if action == 'files' and (not isinstance(result, list) or len(result) > 100 or not all(isinstance(value, str) and Path(value).is_absolute() for value in result)):
                raise AppError('文件选择结果无效。', 502, 'desktop-protocol')
            if action == 'folder' and (not isinstance(result, str) or result and not Path(result).is_absolute()):
                raise AppError('文件夹选择结果无效。', 502, 'desktop-protocol')
            return result
        finally:
            with self.lock:
                self.pending.pop(identifier, None)
                if picker:
                    self.dialog_busy = False

    def request(self, method: str, params: dict):
        if method == 'status':
            return self.status()
        if method == 'session':
            token = self.state.create_session('admin', 'LanDrop Electron', '127.0.0.1')
            return {'cookie': token}
        if method == 'host-state':
            if any(type(params.get(key)) is not bool for key in ('ready', 'trayAvailable', 'dialogBusy')):
                raise AppError('桌面状态无效。', 400, 'desktop-protocol')
            self.tray_available = params['trayAvailable']
            self.dialog_busy = params['dialogBusy']
            if params['ready']:
                self.ready.set()
            return {'ok': True}
        if method == 'notice-seen':
            self.state.set_window_preference('trayNoticeSeen', True)
            return {'ok': True}
        if method == 'share':
            paths = params.get('paths')
            if not isinstance(paths, list) or len(paths) > 100 or not all(isinstance(value, str) and Path(value).is_absolute() for value in paths):
                raise AppError('共享路径无效。', 400, 'desktop-protocol')
            files = []
            for value in paths:
                path = Path(value)
                if path.is_dir():
                    self.state.add_folder(value)
                else:
                    files.append(value)
            if files:
                self.state.add_files(files)
            return {'ok': True}
        if method == 'maintenance':
            if type(params.get('pending')) is not bool:
                raise AppError('维护状态无效。', 400, 'desktop-protocol')
            self.state.upgrade_pending = params['pending']
            return self.status()
        if method == 'shutdown':
            self.ensure_can_shutdown()
            self.state.stopping.set()
            self.state.scan_requested.set()
            self.state.uploads.cancel_all()
            return {'ok': True}
        raise AppError('未知的后台命令。', 400, 'desktop-method')

    def read(self):
        try:
            while not self.state.stopping.is_set():
                line = sys.stdin.readline(MAX_MESSAGE + 1)
                if not line:
                    break
                if len(line.encode('utf-8')) > MAX_MESSAGE:
                    raise ValueError('Control message exceeds limit')
                message = json.loads(line)
                if not isinstance(message, dict) or not isinstance(message.get('token'), str) or not secrets.compare_digest(message['token'], self.secret):
                    raise ValueError('Control authentication failed')
                identifier = message.get('id')
                if not isinstance(identifier, str) or len(identifier) > 64:
                    raise ValueError('Invalid control identity')
                if message.get('type') == 'desktop-result':
                    with self.lock:
                        pending = self.pending.get(identifier)
                        if pending:
                            pending['value'] = message.get('value')
                            error = message.get('error')
                            pending['error'] = error[:1024] if isinstance(error, str) else None
                            pending['event'].set()
                    continue
                if message.get('type') != 'request' or not isinstance(message.get('params', {}), dict):
                    raise ValueError('Invalid control request')
                try:
                    value = self.request(message.get('method'), message.get('params', {}))
                    self.send({'type': 'result', 'id': identifier, 'value': value})
                except AppError as error:
                    self.send({'type': 'result', 'id': identifier, 'error': str(error), 'code': error.code})
        except (OSError, ValueError, TypeError):
            logging.exception('Electron control channel closed')
        finally:
            self.closed = True
            self.ready.set()
            self.state.stopping.set()
            self.state.scan_requested.set()
            self.state.uploads.cancel_all()
            with self.lock:
                for request in self.pending.values():
                    request['error'] = '桌面进程已退出。'
                    request['event'].set()


def bind_server(port: int, state: State, desktop: DesktopChannel, loopback: bool):
    for attempt in range(20):
        try:
            server = Server(('127.0.0.1' if loopback else '0.0.0.0', port if attempt == 0 else 0), state, desktop, desktop_secret=desktop.secret)
        except OSError:
            continue
        if server.server_port not in BAD_PORTS:
            return server
        server.server_close()
    raise AppError('暂时找不到可用端口，请稍后重试。', 503, 'port-unavailable')


def main():
    sys.stdin.reconfigure(encoding='utf-8')
    sys.stdout.reconfigure(encoding='utf-8')
    parser = argparse.ArgumentParser(description='LanDrop private Electron service')
    parser.add_argument('--state-dir', type=Path, required=True)
    parser.add_argument('--port', type=int, default=41421)
    parser.add_argument('--test-data', action='store_true')
    parser.add_argument('--qa-loopback', action='store_true')
    parser.add_argument('--approve-upgrade', action='store_true')
    controls = parser.add_mutually_exclusive_group()
    controls.add_argument('--check-running', action='store_true')
    controls.add_argument('--prepare-upgrade', action='store_true')
    args = parser.parse_args()
    if not args.state_dir.is_absolute() or not 0 <= args.port <= 65535 or args.port in BAD_PORTS:
        parser.error('Invalid service profile or port')
    if args.qa_loopback and not args.test_data:
        parser.error('Loopback QA requires isolated test data')
    directory = args.state_dir.resolve()
    directory.mkdir(parents=True, exist_ok=True)
    logging.basicConfig(filename=directory / 'errors.log', level=logging.WARNING, encoding='utf-8')
    runtime = RuntimeStore(directory / 'runtime.json')
    guard = InstanceGuard(directory)
    server = scanner = serving = channel = None
    try:
        if args.check_running:
            return 10 if launcher.running(runtime.path) or not guard.acquire() else 0
        if args.prepare_upgrade:
            if launcher.running(runtime.path):
                launcher.stop_previous(runtime.path)
            return 0 if guard.acquire() else 10
        bootstrap = sys.stdin.readline(MAX_MESSAGE + 1)
        value = json.loads(bootstrap)
        secret = value.get('token') if isinstance(value, dict) else None
        if not isinstance(value, dict) or value.get('schema') != 1 or not isinstance(secret, str) or not 32 <= len(secret) <= 128:
            raise AppError('桌面握手无效。', 401, 'desktop-handshake')
        if launcher.running(runtime.path):
            if not args.approve_upgrade:
                sys.stdout.write(json.dumps({'type': 'error', 'code': 'legacy-running', 'error': '已有 LanDrop 实例正在运行。'}) + '\n')
                sys.stdout.flush()
                return 10
            launcher.stop_previous(runtime.path)
        if not guard.acquire():
            raise AppError('LanDrop 后台尚未退出，请稍候重试。', 409, 'instance-busy')
        state = State(directory, test_mode=args.test_data)
        state.cleanup_owned_partials()
        if args.qa_loopback:
            state.ips, state.selected_ip = ['127.0.0.1'], '127.0.0.1'
        channel = DesktopChannel(secret, state)
        server = bind_server(args.port, state, channel, args.qa_loopback)
        scanner = threading.Thread(target=state.scan_loop, name='file-scan', daemon=True)
        serving = threading.Thread(target=server.serve_forever, name='lan-http', daemon=True)
        scanner.start()
        serving.start()
        runtime.write(state.port, state.admin_token)
        channel.send({'type': 'ready', 'port': state.port, 'pid': os.getpid(), 'version': __version__, 'preferences': channel.status()})
        channel.thread.start()
        while not state.stopping.wait(.2):
            if not serving.is_alive():
                raise AppError('文件传输服务已停止。', 503, 'service-unavailable')
        return 0
    finally:
        if channel:
            channel.closed = True
            channel.state.stopping.set()
            channel.state.scan_requested.set()
        if server:
            if serving and serving.is_alive():
                server.close_gracefully()
            else:
                server.server_close()
        if scanner:
            scanner.join(timeout=6)
        if channel:
            runtime.remove_owned()
        guard.close()


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except (AppError, OSError, ValueError) as error:
        logging.exception('Electron service failed')
        print(json.dumps({'type': 'error', 'error': str(error), 'code': getattr(error, 'code', 'service-startup')}), flush=True)
        raise SystemExit(1)
