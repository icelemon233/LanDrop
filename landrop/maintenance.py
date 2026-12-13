"""Fixed, user-private lifecycle channel for an already authorized updater."""
from __future__ import annotations

import json
import os
import sys
import threading
from datetime import datetime, timezone
from pathlib import Path
from uuid import UUID, uuid4

from . import __version__
from .runtime import replace_record


def valid_request(value: object, pid: int, now: datetime | None = None) -> bool:
    try:
        if not isinstance(value, dict) or value.get('schema') != 1 or value.get('product') != 'LanDrop' or value.get('pid') != pid or value.get('action') not in {'inspect', 'exit'}:
            return False
        UUID(value['nonce'])
        issued = datetime.fromisoformat(value['updatedAt'].replace('Z', '+00:00'))
        return abs(((now or datetime.now(timezone.utc)) - issued).total_seconds()) <= 30
    except (ValueError, KeyError, TypeError):
        return False


class Maintenance:
    def __init__(self, state):
        self.state = state
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self._run, name='maintenance', daemon=True)
        self.thread.start()

    def observe(self):
        state = self.state
        busy = bool(state.uploads.active_count() or state.active_downloads or state.scan_busy or state.scanning)
        return {'busy': busy, 'unsaved': False, 'healthy': not state.stopping.is_set(), 'windowState': 'headless'}

    def _run(self):
        folder = self.state.data_dir
        status_file = folder / 'maintenance.json'
        request_file = folder / 'maintenance-request.json'
        attempted_nonce = None
        try:
            while not self.stop.wait(1) and not self.state.stopping.is_set():
                try:
                    request = json.loads(request_file.read_text('utf-8'))
                    if not valid_request(request, os.getpid()):
                        self.state.upgrade_pending = False
                        continue
                    result = self.observe()
                    ready = result['healthy'] and not result['busy'] and not result['unsaved']
                    self.state.upgrade_pending = request['action'] == 'exit' and ready
                    if self.state.upgrade_pending:
                        result = self.observe()
                        ready = result['healthy'] and not result['busy'] and not result['unsaved']
                        if not ready:
                            self.state.upgrade_pending = False
                    result.update(schema=1, product='LanDrop', version=__version__, pid=os.getpid(),
                                  executable=str(Path(sys.executable).resolve()), updatedAt=datetime.now(timezone.utc).isoformat(),
                                  requestNonce=request['nonce'])
                    temporary = status_file.with_suffix('.' + uuid4().hex + '.tmp')
                    try:
                        temporary.write_text(json.dumps(result), 'utf-8')
                        replace_record(temporary, status_file)
                    finally:
                        temporary.unlink(missing_ok=True)
                    if request['action'] == 'exit' and ready and attempted_nonce != request['nonce']:
                        attempted_nonce = request['nonce']
                        self.state.stopping.set()
                except (OSError, ValueError, KeyError, TimeoutError):
                    self.state.upgrade_pending = False
                except Exception:
                    self.state.upgrade_pending = False
        finally:
            try:
                if json.loads(status_file.read_text('utf-8')).get('pid') == os.getpid():
                    status_file.unlink()
            except (OSError, ValueError):
                pass

    def close(self):
        self.stop.set()
        self.thread.join(timeout=6)
