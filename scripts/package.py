"""Build an Electron payload with a self-contained, private Python service."""
from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import json
import shutil
import subprocess
import sys
from pathlib import Path
from uuid import uuid4

from source_manifest import runtime_manifest

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('--mode', choices=['onedir', 'onefile'], default='onedir', help='Python service packaging mode')
parser.add_argument('--output', type=Path)
parser.add_argument('--work', type=Path)
args = parser.parse_args()
version = json.loads((root / 'landrop/version.json').read_text('utf-8'))['version']
package = json.loads((root / 'package.json').read_text('utf-8'))
if package['version'] != version:
    raise SystemExit('package.json must match landrop/version.json.')
if not (root / 'landrop/web/assets/app.js').is_file():
    raise SystemExit('Run pnpm build before packaging.')
subprocess.run(['node', str(root / 'scripts/cinna-build-inputs.mjs'), 'check', str(root), 'frontend', str(root / '.packaging/frontend-build.json')], cwd=root, check=True)
managed = (root / '.packaging').resolve()
work = (args.work or managed / 'builds' / version / uuid4().hex).resolve()
target = (args.output or managed / 'payload' / version).resolve()
if not work.is_relative_to(managed) or not target.is_relative_to(managed):
    raise SystemExit('Build and output directories must remain inside .packaging/.')
work.mkdir(parents=True, exist_ok=False)

licenses = root / 'resources/licenses'
licenses.mkdir(exist_ok=True)
python_license = Path(sys.base_prefix) / 'LICENSE.txt'
if python_license.is_file():
    shutil.copy2(python_license, licenses / 'Python-LICENSE.txt')
for distribution_name in ['qrcode', 'pyinstaller']:
    distribution = importlib.metadata.distribution(distribution_name)
    candidates = [item for item in distribution.files or [] if item.name in {'LICENSE', 'COPYING.txt'} and '.dist-info/' in str(item).replace('\\', '/')]
    if candidates:
        shutil.copy2(distribution.locate_file(candidates[0]), licenses / f'{distribution_name}-LICENSE.txt')
electron_license = root / 'node_modules/electron/LICENSE'
if electron_license.is_file():
    shutil.copy2(electron_license, licenses / 'Electron-LICENSE.txt')
source = runtime_manifest(root)
parts = tuple(int(part) for part in version.split('.')) + (0,)
metadata = f'''VSVersionInfo(ffi=FixedFileInfo(filevers={parts!r}, prodvers={parts!r}, mask=0x3f, flags=0, OS=0x40004, fileType=1, subtype=0, date=(0,0)), kids=[StringFileInfo([StringTable('080404B0', [StringStruct('CompanyName','Cinna'), StringStruct('FileDescription','LanDrop transfer service'), StringStruct('FileVersion','{version}'), StringStruct('InternalName','LanDrop.Service'), StringStruct('OriginalFilename','LanDrop.Service.exe'), StringStruct('ProductName','LanDrop'), StringStruct('ProductVersion','{version}')])]), VarFileInfo([VarStruct('Translation',[2052,1200])])])'''
metadata_path = work / 'version.txt'
metadata_path.write_text(metadata, 'utf-8')
command = [
    sys.executable, '-m', 'PyInstaller', '--noconfirm', '--clean', '--console', '--' + args.mode,
    '--name', 'LanDrop.Service', '--noupx', '--distpath', str(work / 'python'),
    '--workpath', str(work / 'pyinstaller'), '--specpath', str(work),
    '--icon', str(root / 'resources/app.ico'), '--version-file', str(metadata_path),
    '--add-data', str(root / 'landrop/web') + ';landrop/web',
    '--add-data', str(root / 'landrop/version.json') + ';landrop',
    '--add-data', str(root / 'landrop/ui_theme.json') + ';landrop',
    '--add-data', str(root / 'landrop/window_shell.json') + ';landrop',
    '--hidden-import', 'qrcode.image.svg', '--exclude-module', 'webview', '--exclude-module', 'tkinter',
    '--exclude-module', 'clr', '--exclude-module', 'pythonnet', '--exclude-module', 'PIL',
    '--exclude-module', 'unittest', str(root / 'service.py'),
]
subprocess.run(command, cwd=root, check=True)
service = work / 'python/LanDrop.Service'
if args.mode == 'onefile':
    service.mkdir()
    shutil.move(work / 'python/LanDrop.Service.exe', service / 'LanDrop.Service.exe')
maintenance_metadata = work / 'maintenance-version.txt'
maintenance_metadata.write_text(metadata.replace('LanDrop transfer service', 'LanDrop maintenance controller').replace('LanDrop.Service', 'LanDrop.Maintenance'), 'utf-8')
maintenance = work / 'maintenance'
subprocess.run([
    sys.executable, '-m', 'PyInstaller', '--noconfirm', '--clean', '--console', '--onefile',
    '--name', 'LanDrop.Maintenance', '--noupx', '--distpath', str(maintenance),
    '--workpath', str(work / 'maintenance-build'), '--specpath', str(work),
    '--icon', str(root / 'resources/app.ico'), '--version-file', str(maintenance_metadata),
    '--add-data', str(root / 'landrop/version.json') + ';landrop',
    '--exclude-module', 'webview', '--exclude-module', 'tkinter', '--exclude-module', 'clr',
    '--exclude-module', 'pythonnet', '--exclude-module', 'PIL', '--exclude-module', 'qrcode',
    '--exclude-module', 'unittest', str(root / 'maintenance.py'),
], cwd=root, check=True)
subprocess.run(['node', str(root / 'scripts/build-electron.mjs'), str(service), str(work / 'electron'), version, str(maintenance)], cwd=root, check=True)
candidate = work / 'electron/win-unpacked'
if not (candidate / 'LanDrop.exe').is_file() or not (candidate / 'resources/service/LanDrop.Service.exe').is_file() or not (candidate / 'resources/maintenance/LanDrop.Maintenance.exe').is_file():
    raise SystemExit('Electron or service payload is incomplete.')
if runtime_manifest(root) != source:
    raise SystemExit('Application sources changed during packaging. Rebuild before delivery.')
target.parent.mkdir(parents=True, exist_ok=True)
previous = managed / 'previous-builds' / (version + '-' + uuid4().hex)
if target.exists():
    if target.is_symlink():
        raise SystemExit('The payload destination is a link.')
    previous.parent.mkdir(exist_ok=True)
    target.rename(previous)
try:
    candidate.rename(target)
except Exception:
    if previous.exists() and not target.exists():
        previous.rename(target)
    raise
record = {'version': version, 'runtimeSources': source, 'payload': str(target), 'service': 'resources/service/LanDrop.Service.exe', 'maintenance': 'resources/maintenance/LanDrop.Maintenance.exe', 'electron': '45.0.0',
          'files': {file.relative_to(target).as_posix(): hashlib.sha256(file.read_bytes()).hexdigest() for file in sorted(target.rglob('*')) if file.is_file()}}
record_directory = managed / 'work' / version
record_directory.mkdir(parents=True, exist_ok=True)
(record_directory / 'build-manifest.json').write_text(json.dumps(record, indent=2), 'utf-8')
print(target)
