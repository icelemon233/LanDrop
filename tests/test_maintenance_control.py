from __future__ import annotations

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

from landrop.errors import AppError
from landrop.maintenance_control import Controller, write_json


class FakeProcess:
    def __init__(self, executable):
        self.executable = str(executable)
        self.handles = [1]
        self.alive = True

    def running(self):
        return self.alive

    def image(self, _handle):
        return self.executable

    def close(self):
        pass


@unittest.skipUnless(os.name == 'nt', 'Windows profile locking')
class MaintenanceControlTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='landrop-maintenance-fixture-')
        self.directory = Path(self.temporary.name)
        self.pid = 123456
        self.executable = self.directory / 'application/LanDrop.exe'
        self.process = FakeProcess(self.executable)
        self.controller = None
        self.stop = threading.Event()
        self.thread = None
        self.actions = []

    def tearDown(self):
        self.stop.set()
        if self.thread:
            self.thread.join(timeout=3)
        if self.controller:
            self.controller.close()
        self.temporary.cleanup()

    def host(self, *, busy=False, unsaved=False, healthy=True, bad_identity=False):
        write_json(self.directory / 'electron-runtime.json', {'schema': 1, 'product': 'LanDrop', 'version': '1.3.2', 'pid': self.pid, 'executable': str(self.executable), 'stateDirectory': str(self.directory)})
        def serve():
            seen = None
            while not self.stop.wait(.01):
                try:
                    request = json.loads((self.directory / 'maintenance-request.json').read_text('utf-8'))
                except (OSError, ValueError):
                    continue
                if request['nonce'] == seen:
                    continue
                seen = request['nonce']
                self.actions.append(request['action'])
                write_json(self.directory / 'maintenance.json', {'schema': 1, 'product': 'LanDrop', 'version': '1.3.2', 'pid': self.pid + int(bad_identity), 'executable': str(self.executable), 'requestNonce': seen, 'updatedAt': datetime.now(timezone.utc).isoformat(), 'busy': busy, 'unsaved': unsaved, 'healthy': healthy})
                if request['action'] == 'exit' and not busy and not unsaved and healthy and not bad_identity:
                    self.process.alive = False
        self.thread = threading.Thread(target=serve, daemon=True)
        self.thread.start()

    def make_controller(self):
        self.controller = Controller(self.directory, test_data=True, timeout=1)
        return self.controller

    def test_fresh_profile_requires_the_exclusive_instance_lock(self):
        controller = self.make_controller()
        self.assertEqual(controller.check(), 0)
        self.assertTrue(controller.guard.acquired)
        self.assertEqual(controller.prepare(), 0)

    def test_locked_profile_without_a_process_record_is_not_declared_safe(self):
        controller = self.make_controller()
        with patch.object(controller.guard, 'acquire', return_value=False):
            self.assertEqual(controller.check(), 10)
            self.assertEqual(controller.prepare(), 10)

    def test_transient_windows_reader_is_retried_without_losing_the_request(self):
        path = self.directory / 'maintenance-request.json'
        write_json(path, {'owner': 'one'})
        original_replace = os.replace
        calls = []

        def replace(source, target):
            calls.append(target)
            if len(calls) < 3:
                error = PermissionError('sharing conflict')
                error.winerror = 5
                raise error
            return original_replace(source, target)

        with patch('landrop.runtime.os.replace', side_effect=replace):
            write_json(path, {'owner': 'two'})
        self.assertEqual(len(calls), 3)
        self.assertEqual(json.loads(path.read_text('utf-8')), {'owner': 'two'})
        self.assertEqual(list(self.directory.glob('*.tmp')), [])

    def test_retry_does_not_overwrite_another_owner(self):
        path = self.directory / 'maintenance-request.json'
        write_json(path, {'owner': 'one'})
        other = self.directory / 'incoming'
        other.write_text('{"owner":"other"}', 'utf-8')
        original_replace = os.replace

        def replace(_source, target):
            original_replace(other, target)
            error = PermissionError('sharing conflict')
            error.winerror = 32
            raise error

        with patch('landrop.runtime.os.replace', side_effect=replace):
            with self.assertRaises(AppError):
                write_json(path, {'owner': 'two'})
        self.assertEqual(json.loads(path.read_text('utf-8')), {'owner': 'other'})
        self.assertEqual(list(self.directory.glob('*.tmp')), [])

    def test_matching_fresh_host_can_close_through_the_existing_protocol(self):
        self.host()
        with patch('landrop.maintenance_control.ProcessWaiter', return_value=self.process):
            controller = self.make_controller()
            self.assertEqual(controller.check(), 10)
            self.assertEqual(controller.prepare(), 0)
        self.assertEqual(self.actions, ['inspect', 'exit'])

    def test_busy_transfers_are_preserved(self):
        self.host(busy=True)
        with patch('landrop.maintenance_control.ProcessWaiter', return_value=self.process):
            self.assertEqual(self.make_controller().prepare(), 10)
        self.assertTrue(self.process.alive)
        self.assertNotIn('exit', self.actions)

    def test_unapplied_drafts_block_exit(self):
        self.host(unsaved=True)
        with patch('landrop.maintenance_control.ProcessWaiter', return_value=self.process):
            self.assertEqual(self.make_controller().prepare(), 10)
        self.assertTrue(self.process.alive)
        self.assertEqual(self.actions, ['inspect'])

    def test_mismatched_status_is_rejected_and_never_sent_an_exit(self):
        self.host(bad_identity=True)
        with patch('landrop.maintenance_control.ProcessWaiter', return_value=self.process):
            with self.assertRaises(AppError):
                self.make_controller().prepare()
        self.assertTrue(self.process.alive)
        self.assertEqual(self.actions, ['inspect'])

    def test_process_path_mismatch_is_rejected_before_a_control_request(self):
        self.host()
        self.process.executable = str(self.directory / 'different.exe')
        with patch('landrop.maintenance_control.ProcessWaiter', return_value=self.process):
            with self.assertRaises(AppError):
                self.make_controller().check()
        self.assertEqual(self.actions, [])
