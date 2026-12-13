from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from urllib.request import ProxyHandler, build_opener

from landrop.processes import ProcessWaiter
from landrop.runtime import RuntimeStore


class HeadlessCliTests(unittest.TestCase):
    @unittest.skipUnless(os.name == 'nt', 'Windows process handles')
    def test_source_child_does_not_wait_for_its_python_parent(self):
        child = subprocess.Popen(
            [sys.executable, '-c', 'import sys; sys.stdin.buffer.read()'],
            stdin=subprocess.PIPE, creationflags=subprocess.CREATE_NO_WINDOW,
        )
        try:
            waiter = ProcessWaiter(child.pid)
            try:
                self.assertTrue(waiter.running())
                self.assertEqual(len(waiter.handles), 1)
                child.communicate(timeout=10)
                waiter.wait(timeout=5)
                self.assertFalse(waiter.running())
            finally:
                waiter.close()
        finally:
            if child.poll() is None:
                child.communicate(timeout=10)

    def test_standalone_service_starts_checks_and_exits_without_a_gui_host(self):
        root = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory(prefix='landrop-cli-fixture-') as temporary:
            directory = Path(temporary)
            arguments = ['--headless', '--test-data', '--qa-loopback', '--state-dir', str(directory), '--port', '0']
            environment = {**os.environ, 'PYTHONUTF8': '1'}
            flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
            process = subprocess.Popen([sys.executable, str(root / 'main.py'), *arguments], cwd=root, env=environment, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=flags)
            try:
                runtime = RuntimeStore(directory / 'runtime.json')
                deadline = time.monotonic() + 15
                info = None
                while info is None:
                    self.assertIsNone(process.poll())
                    self.assertLess(time.monotonic(), deadline)
                    info = runtime.read()
                    if info is None:
                        time.sleep(.05)
                with build_opener(ProxyHandler({})).open(f'http://127.0.0.1:{info.port}/api/health', timeout=5) as response:
                    health = json.load(response)
                self.assertEqual(health['pid'], info.pid)
                self.assertEqual(health['desktopMode'], 'headless')
                checked = subprocess.run([sys.executable, str(root / 'main.py'), '--check-running', *arguments], cwd=root, env=environment, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, creationflags=flags, timeout=15)
                self.assertEqual(checked.returncode, 10)
                stopped = subprocess.run([sys.executable, str(root / 'main.py'), '--prepare-upgrade', *arguments], cwd=root, env=environment, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, creationflags=flags, timeout=20)
                self.assertEqual(stopped.returncode, 0, stopped.stderr.decode('utf-8', errors='replace'))
                self.assertEqual(process.wait(timeout=15), 0)
                self.assertIsNone(runtime.read())
            finally:
                if process.poll() is None:
                    subprocess.run([sys.executable, str(root / 'main.py'), '--prepare-upgrade', *arguments], cwd=root, env=environment, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=flags, timeout=20)
                    process.wait(timeout=15)
