"""Collect notices for the current Electron and Python-service distribution."""
from importlib.metadata import distribution
from pathlib import Path
import sys

root = Path(__file__).resolve().parents[1]
parts = [
    'LanDrop — Third-party notices',
    'This distribution includes Electron 45, Chromium, Python, qrcode and Lucide assets. The private transfer service is frozen with PyInstaller. Electron and Chromium notices are also provided in LICENSE.electron.txt and LICENSES.chromium.html. The installer uses Inno Setup 7.1.0 (https://jrsoftware.org/).',
]
for name in ['qrcode', 'pyinstaller']:
    installed = distribution(name)
    for item in installed.files or []:
        if '.dist-info/' in str(item).replace('\\', '/') and any(word in str(item).lower() for word in ('license', 'licence', 'copying')):
            file = Path(installed.locate_file(item))
            if file.is_file():
                parts.append(f'=== {name} {installed.version} — {file.name} ===\n\n' + file.read_text('utf-8'))
for name, file in [
    ('Python', Path(sys.base_prefix) / 'LICENSE.txt'),
    ('Electron', root / 'node_modules/electron/LICENSE'),
    ('Lucide', root / 'resources/licenses/Lucide-LICENSE.txt'),
    ('Inno Setup', root / 'resources/licenses/inno-setup.txt'),
]:
    if file.is_file():
        parts.append(f'=== {name} ===\n\n' + file.read_text('utf-8'))
(root / 'THIRD_PARTY_NOTICES.txt').write_text('\n\n'.join(parts) + '\n', 'utf-8')
print('Current distribution notices collected.')
