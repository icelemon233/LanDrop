"""Standalone, fail-closed maintenance for the legacy and Electron hosts."""
from __future__ import annotations

import argparse
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import sys
import tempfile
import time
from uuid import uuid4

from . import __version__
from .errors import AppError
from .processes import ProcessWaiter
from .runtime import InstanceGuard, RuntimeStore, replace_record


def read_json(file: Path):
    try:
        if file.stat().st_size > 65536 or file.is_symlink():
            raise ValueError('Invalid lifecycle record')
        value = json.loads(file.read_text('utf-8-sig'))
        if not isinstance(value, dict):
            raise ValueError('Invalid lifecycle record')
        return value
    except FileNotFoundError:
        return None
    except (OSError, ValueError, UnicodeError) as error:
        raise AppError('运行记录无法安全读取，请先从应用中正常退出。', 409, 'maintenance-record') from error


def write_json(file: Path, value: dict):
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(prefix='.maintenance-', suffix='.tmp', dir=file.parent, delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(json.dumps(value).encode('utf-8'))
            stream.flush()
            os.fsync(stream.fileno())
        try:
            replace_record(temporary, file)
        except (OSError, RuntimeError) as error:
            raise AppError('维护记录暂时无法更新，运行中的应用已保留。', 409, 'maintenance-busy') from error
    finally:
        if temporary:
            temporary.unlink(missing_ok=True)


def normalized(file: str | Path) -> str:
    return os.path.normcase(str(Path(file).resolve()))


@dataclass(frozen=True)
class Target:
    pid: int
    version: str
    executable: str
    electron: bool


class Controller:
    def __init__(self, directory: Path, *, test_data: bool = False, timeout: float = 20):
        if os.name != 'nt':
            raise AppError('维护控制器需要 Windows。', 400, 'maintenance-platform')
        self.directory = directory.resolve()
        self.directory.mkdir(parents=True, exist_ok=True)
        self.test_data = test_data
        self.timeout = timeout
        self.guard = InstanceGuard(self.directory)
        self.processes: dict[int, ProcessWaiter] = {}
        self.owner = str(uuid4())

    def process(self, pid: int):
        if type(pid) is not int or pid <= 0:
            raise AppError('运行记录缺少可核对的进程身份。', 409, 'maintenance-identity')
        if pid not in self.processes:
            self.processes[pid] = ProcessWaiter(pid)
        return self.processes[pid]

    def identity(self, pid: int, executable: str | None = None, *, service: bool = False):
        process = self.process(pid)
        if not process.running():
            return None
        image = process.image(process.handles[0])
        if not image:
            raise AppError('无法核对正在运行的程序路径。', 409, 'maintenance-identity')
        if executable is not None and normalized(image) != normalized(executable):
            raise AppError('运行记录与实际程序路径不一致。', 409, 'maintenance-identity')
        allowed = {'landrop.service.exe'} if service else {'landrop.exe'}
        if Path(image).name.lower() not in allowed:
            raise AppError('运行进程的产品身份不一致。', 409, 'maintenance-identity')
        return image

    def discover(self):
        main = read_json(self.directory / 'electron-runtime.json')
        info = RuntimeStore(self.directory / 'runtime.json').read()
        target = None
        if main is not None:
            if main.get('schema') != 1 or main.get('product') != 'LanDrop' or not isinstance(main.get('version'), str) or not main['version'] or not isinstance(main.get('executable'), str) or not Path(main['executable']).is_absolute() or not isinstance(main.get('stateDirectory'), str) or normalized(main['stateDirectory']) != normalized(self.directory):
                raise AppError('桌面运行记录不完整。', 409, 'maintenance-identity')
            image = self.identity(main.get('pid'), main['executable'])
            if image:
                target = Target(main['pid'], main['version'], image, True)
            worker_pid = main.get('workerPid')
            if type(worker_pid) is int and worker_pid > 0:
                worker_path = str(Path(main['executable']).parent / 'resources/service/LanDrop.Service.exe')
                self.identity(worker_pid, worker_path, service=True)
        if info is not None:
            process = self.process(info.pid)
            if process.running():
                image = process.image(process.handles[0])
                if Path(image).name.lower() == 'landrop.service.exe':
                    image = self.identity(info.pid, str(Path(main['executable']).parent / 'resources/service/LanDrop.Service.exe') if main else None, service=True)
                    if target and (info.version != target.version or main.get('workerPid') != info.pid):
                        raise AppError('桌面与后台实例不一致。', 409, 'maintenance-identity')
                    if not image:
                        raise AppError('后台退出尚未确认。', 409, 'maintenance-identity')
                else:
                    image = self.identity(info.pid)
                    if main is not None and target is not None:
                        raise AppError('同一资料目录存在不同宿主记录。', 409, 'maintenance-identity')
                    if not info.version:
                        raise AppError('运行记录缺少可核对的版本。', 409, 'maintenance-identity')
                    target = Target(info.pid, info.version, image, False)
        locked = not self.guard.acquire()
        active = any(process.running() for process in self.processes.values())
        return target, active or locked

    def status(self, target: Target, action: str, deadline: float):
        request_file = self.directory / 'maintenance-request.json'
        previous = read_json(request_file)
        if previous is not None:
            if previous.get('schema') != 1 or previous.get('product') != 'LanDrop':
                raise AppError('已有维护请求无法识别，原件已保留。', 409, 'maintenance-request')
            try:
                age = abs((datetime.now(timezone.utc) - datetime.fromisoformat(previous['updatedAt'].replace('Z', '+00:00'))).total_seconds())
            except (KeyError, TypeError, ValueError) as error:
                raise AppError('已有维护请求无法识别，原件已保留。', 409, 'maintenance-request') from error
            if previous.get('owner') != self.owner and age <= 30:
                raise AppError('另一个维护请求正在处理，请稍候重试。', 409, 'maintenance-busy')
        nonce = str(uuid4())
        write_json(request_file, {'schema': 1, 'product': 'LanDrop', 'owner': self.owner, 'pid': target.pid, 'nonce': nonce, 'action': action, 'updatedAt': datetime.now(timezone.utc).isoformat()})
        response_deadline = min(deadline, time.monotonic() + 4)
        while time.monotonic() < response_deadline:
            if not self.process(target.pid).running():
                return None
            value = read_json(self.directory / 'maintenance.json')
            if value and value.get('requestNonce') == nonce:
                try:
                    fresh = abs((datetime.now(timezone.utc) - datetime.fromisoformat(value['updatedAt'].replace('Z', '+00:00'))).total_seconds()) <= 15
                except (KeyError, TypeError, ValueError):
                    fresh = False
                if value.get('schema') != 1 or value.get('product') != 'LanDrop' or value.get('pid') != target.pid or value.get('version') != target.version or not isinstance(value.get('executable'), str) or normalized(value['executable']) != normalized(target.executable) or not fresh or any(type(value.get(key)) is not bool for key in ['busy', 'unsaved', 'healthy']):
                    raise AppError('维护响应与正在运行的实例不一致。', 409, 'maintenance-identity')
                return value
            time.sleep(.05)
        raise AppError('应用尚未确认维护状态，正在进行的任务已保留。', 409, 'maintenance-unavailable')

    @staticmethod
    def ready(value, target: Target):
        return not value['busy'] and not value['unsaved'] and (value['healthy'] or target.electron and value.get('serviceExited') is True)

    def check(self):
        _, active = self.discover()
        return 10 if active else 0

    def prepare(self):
        deadline = time.monotonic() + self.timeout
        exit_pid = None
        while time.monotonic() < deadline:
            target, active = self.discover()
            if not active:
                return 0
            if target is None or exit_pid == target.pid:
                time.sleep(.1)
                continue
            try:
                current = self.status(target, 'inspect', deadline)
            except AppError as error:
                if error.code == 'maintenance-unavailable' and time.monotonic() >= deadline:
                    return 10
                raise
            if current is None:
                continue
            if current['unsaved']:
                return 10
            if not self.ready(current, target):
                time.sleep(.1)
                continue
            current = self.status(target, 'exit', deadline)
            if current is None:
                continue
            if self.ready(current, target):
                exit_pid = target.pid
        return 10

    def close(self):
        request_file = self.directory / 'maintenance-request.json'
        try:
            value = read_json(request_file)
            if value and value.get('owner') == self.owner:
                request_file.unlink(missing_ok=True)
        except (AppError, OSError):
            pass
        for process in self.processes.values():
            process.close()
        self.guard.close()


def main():
    parser = argparse.ArgumentParser(description='LanDrop standalone maintenance controller')
    parser.add_argument('--headless', action='store_true')
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument('--check-running', action='store_true')
    action.add_argument('--prepare-upgrade', action='store_true')
    parser.add_argument('--state-dir', type=Path)
    parser.add_argument('--test-data', action='store_true')
    parser.add_argument('--qa-loopback', action='store_true')
    parser.add_argument('--timeout', type=float, default=20)
    args = parser.parse_args()
    daily = Path(os.environ.get('LOCALAPPDATA', str(Path.home() / '.local/share'))) / 'LanDrop'
    directory = args.state_dir or daily
    if not directory.is_absolute() or not 1 <= args.timeout <= 120 or args.test_data and (args.state_dir is None or normalized(directory) == normalized(daily)) or args.qa_loopback and not args.test_data:
        parser.error('Use a valid absolute profile and isolated QA parameters.')
    controller = None
    try:
        controller = Controller(directory, test_data=args.test_data, timeout=args.timeout)
        code = controller.check() if args.check_running else controller.prepare()
        if sys.stdout:
            print(json.dumps({'product': 'LanDrop', 'controllerVersion': __version__, 'result': 'profile-not-running' if code == 0 else 'running-or-not-idle', 'exitCode': code}), flush=True)
        return code
    except (AppError, OSError) as error:
        if sys.stdout:
            print(json.dumps({'product': 'LanDrop', 'controllerVersion': __version__, 'error': str(error), 'code': getattr(error, 'code', 'maintenance-io'), 'exitCode': 20}), flush=True)
        return 20
    finally:
        if controller:
            controller.close()
