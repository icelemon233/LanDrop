from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4
import json
import os
import tempfile
import threading
import time
import unittest
from landrop.maintenance import Maintenance, valid_request


class MaintenanceTests(unittest.TestCase):
    def request(self):
        return {'schema':1,'product':'LanDrop','pid':os.getpid(),'nonce':str(uuid4()),'action':'exit','updatedAt':datetime.now(timezone.utc).isoformat()}

    def test_only_matching_fresh_requests_are_accepted(self):
        value=self.request()
        self.assertTrue(valid_request(value,os.getpid()))
        for patch in [{'pid':os.getpid()+1},{'schema':2},{'product':'Other'},{'nonce':'bad'},{'action':'run'},{'updatedAt':(datetime.now(timezone.utc)-timedelta(seconds=45)).isoformat()}]:
            self.assertFalse(valid_request({**value,**patch},os.getpid()))

    def test_waits_for_transfers_and_does_not_cancel_them(self):
        with tempfile.TemporaryDirectory(prefix='cinna-maintenance-') as temporary:
            active=[1]
            state=SimpleNamespace(data_dir=Path(temporary),uploads=SimpleNamespace(active_count=lambda:active[0]),active_downloads=0,scan_busy=False,scanning=set(),stopping=threading.Event())
            channel=Maintenance(state)
            try:
                (state.data_dir/'maintenance-request.json').write_text(json.dumps(self.request()),'utf-8')
                time.sleep(1.25)
                self.assertFalse(state.stopping.is_set())
                self.assertFalse(state.upgrade_pending)
                active[0]=0
                self.assertTrue(state.stopping.wait(3))
            finally:
                channel.close()
