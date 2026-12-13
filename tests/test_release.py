import hashlib
from pathlib import Path
import tempfile
import unittest
import zipfile

from scripts.release import portable_archive


class PortableExportTests(unittest.TestCase):
    def test_portable_export_contains_all_verified_electron_and_service_files(self):
        with tempfile.TemporaryDirectory(prefix='landrop-export-fixture-') as temporary:
            root = Path(temporary)
            payload = root / 'payload'
            fixtures = {'LanDrop.exe': b'host fixture', 'resources/app.asar': b'web and desktop fixture', 'resources/service/LanDrop.Service.exe': b'service fixture'}
            files = []
            for name, content in fixtures.items():
                file = payload / name
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_bytes(content)
                files.append({'path': name, 'sha256': hashlib.sha256(content).hexdigest()})
            archive, digest = portable_archive(payload, files, root / 'exports', '1.3.0')
            self.assertEqual(hashlib.sha256(archive.read_bytes()).hexdigest(), digest)
            with zipfile.ZipFile(archive) as exported:
                self.assertEqual(set(exported.namelist()), {'LanDrop/' + name for name in fixtures})
                for name, content in fixtures.items():
                    self.assertEqual(exported.read('LanDrop/' + name), content)

    def test_changed_portable_inputs_are_rejected_without_a_partial_archive(self):
        with tempfile.TemporaryDirectory(prefix='landrop-export-fixture-') as temporary:
            root = Path(temporary)
            payload = root / 'payload'
            payload.mkdir()
            (payload / 'LanDrop.exe').write_bytes(b'changed')
            with self.assertRaises(ValueError):
                portable_archive(payload, [{'path': 'LanDrop.exe', 'sha256': '0' * 64}], root / 'exports', '1.3.0')
            self.assertEqual(list((root / 'exports').iterdir()), [])
