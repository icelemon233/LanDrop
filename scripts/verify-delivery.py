"""Verify exact Electron/service resources and run an isolated packaged self-test."""
from __future__ import annotations

import argparse
import hashlib
import http.cookiejar
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import time
from urllib.request import build_opener, HTTPCookieProcessor, ProxyHandler, Request
from uuid import uuid4

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root))
from landrop.runtime import RuntimeStore


def asar_file(archive: Path, relative: str) -> bytes:
    with archive.open('rb') as stream:
        _, header_size, _, json_size = struct.unpack('<IIII', stream.read(16))
        tree = json.loads(stream.read(json_size))
        item = tree
        for part in relative.split('/'):
            item = item['files'][part]
        if item.get('unpacked'):
            return (archive.with_name(archive.name + '.unpacked') / relative).read_bytes()
        stream.seek(8 + header_size + int(item['offset']))
        return stream.read(item['size'])


def verify_electron(payload: Path, source: Path, state: Path, report: Path, sealed: bool):
    archive = payload / 'resources/app.asar'
    checked = 0
    if not sealed:
        inputs = list((source / 'desktop').rglob('*')) + [source / 'landrop' / name for name in ['version.json', 'window_shell.json', 'ui_theme.json']]
        for file in inputs:
            if file.is_file():
                assert asar_file(archive, file.relative_to(source).as_posix()) == file.read_bytes(), f'ASAR resource mismatch {file.relative_to(source)}'
                checked += 1
        for file in (source / 'landrop/web').rglob('*'):
            if file.is_file():
                packed = payload / 'resources/service/_internal' / file.relative_to(source)
                assert packed.read_bytes() == file.read_bytes(), f'Service resource mismatch {file.relative_to(source)}'
                checked += 1
    package = json.loads(asar_file(archive, 'package.json'))
    assert package['main'] == 'desktop/main.cjs'
    environment = dict(os.environ)
    environment.pop('ELECTRON_RUN_AS_NODE', None)
    process = subprocess.run([str(payload / 'LanDrop.exe'), '--headless', '--test-data', '--qa-loopback', '--state-dir', str(state), '--port', '0', '--self-test', str(report)], cwd=state, env=environment, creationflags=subprocess.CREATE_NO_WINDOW, timeout=120)
    assert process.returncode == 0, 'Packaged Electron service self-test failed'
    value = json.loads(report.read_text('utf-8'))
    assert value['passed'] and value['packaged'] and value['version'] == package['version']
    assert value['electron'] == '45.0.0'
    value.update(resources=checked, normalExit=True, uiVerified=False)
    return value


def verify_legacy(payload: Path, state: Path):
    process = subprocess.Popen([str(payload / 'LanDrop.exe'), '--headless', '--state-dir', str(state), '--test-data', '--qa-loopback', '--port', '0'], cwd=state, creationflags=subprocess.CREATE_NO_WINDOW)
    client = build_opener(ProxyHandler({}), HTTPCookieProcessor(http.cookiejar.CookieJar()))
    try:
        deadline = time.monotonic() + 45
        info = None
        while info is None:
            if process.poll() is not None or time.monotonic() > deadline:
                raise RuntimeError('Legacy packaged service did not start')
            info = RuntimeStore(state / 'runtime.json').read()
            if info is None:
                time.sleep(.2)
        base = f'http://127.0.0.1:{info.port}'
        def post(route, body):
            request = Request(base + route, data=json.dumps(body).encode(), headers={'Content-Type': 'application/json', 'X-LanDrop': '1'})
            with client.open(request, timeout=10) as response:
                return json.load(response)
        with client.open(base + '/api/health') as response:
            health = json.load(response)
        assert health['pid'] == info.pid
        post('/api/session', {'role': 'admin', 'token': info.secret})
        with client.open(base + '/api/state') as response:
            assert json.load(response)['role'] == 'admin'
        post('/api/admin/shutdown', {})
        assert process.wait(timeout=30) == 0
        return {'passed': True, 'version': health['version'], 'normalExit': True, 'uiVerified': False, 'framework': 'legacy Python service'}
    finally:
        if process.poll() is None:
            subprocess.run([str(payload / 'LanDrop.exe'), '--prepare-upgrade', '--state-dir', str(state), '--test-data', '--headless'], timeout=40, creationflags=subprocess.CREATE_NO_WINDOW)
            process.wait(timeout=30)


parser = argparse.ArgumentParser()
parser.add_argument('--context', type=Path, required=True)
parser.add_argument('--payload', type=Path, required=True)
parser.add_argument('--report', type=Path, required=True)
parser.add_argument('--sealed', action='store_true')
args = parser.parse_args()
context = json.loads(args.context.read_text('utf-8-sig'))
source = Path(context.get('validationRoot', root))
state = root / '.local' / ('delivery-' + uuid4().hex)
state.mkdir(parents=True)
args.report.parent.mkdir(parents=True, exist_ok=True)
if (args.payload / 'resources/app.asar').is_file():
    result = verify_electron(args.payload, source, state, args.report, args.sealed)
else:
    result = verify_legacy(args.payload, state)
assert result['version'] == context['version']
result['payloadSha256'] = hashlib.sha256((args.payload / 'LanDrop.exe').read_bytes()).hexdigest()
args.report.write_text(json.dumps(result, indent=2), 'utf-8')
