"""Export a verified installer and explicitly requested complete payload formats."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import shutil
import tempfile
import zipfile


def portable_archive(payload: Path, files: list[dict], directory: Path, version: str) -> tuple[Path, str]:
    payload = payload.resolve()
    directory.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(prefix=f'LanDrop-{version}-', suffix='.zip', dir=directory, delete=False) as temporary:
        destination = Path(temporary.name)
    try:
        with zipfile.ZipFile(destination, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
            for item in files:
                relative = PurePosixPath(item['path'].replace('\\', '/'))
                file = payload / str(relative)
                if relative.is_absolute() or '..' in relative.parts or not file.resolve().is_relative_to(payload) or file.is_symlink():
                    raise ValueError('Portable manifest path escapes the verified payload.')
                digest = hashlib.sha256()
                entry = zipfile.ZipInfo('LanDrop/' + relative.as_posix(), date_time=(2000, 1, 1, 0, 0, 0))
                entry.compress_type = zipfile.ZIP_DEFLATED
                with file.open('rb') as source, archive.open(entry, 'w') as target:
                    while block := source.read(1024 * 1024):
                        digest.update(block)
                        target.write(block)
                if digest.hexdigest() != item['sha256']:
                    raise ValueError('Portable input no longer matches the verified payload.')
        with destination.open('rb') as stream:
            return destination, hashlib.file_digest(stream, 'sha256').hexdigest()
    except Exception:
        destination.unlink(missing_ok=True)
        raise


def main():
    root = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, default=root / 'installers')
    parser.add_argument('--portable', action='store_true')
    parser.add_argument('--source', action='store_true')
    args = parser.parse_args()
    state = json.loads((root / '.packaging/state.json').read_text('utf-8'))
    current = state['targets']['windows/x64/stable']['current']
    bundle = Path(current['bundle'])
    receipt = json.loads((bundle / 'receipt.json').read_text('utf-8'))
    version = current['version']
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    records = root / '.packaging/exports'
    records.mkdir(parents=True, exist_ok=True)
    inputs = [(Path(current['installer']), Path(current['installer']).name, current['sha256'])]
    if args.portable:
        manifest = json.loads((bundle / 'installer.build.json').read_text('utf-8-sig'))
        portable, expected = portable_archive(Path(current['payload']), manifest['files'], records, version)
        inputs.append((portable, f'LanDrop-{version}-windows-x64-portable.zip', expected))
    if args.source:
        inputs.append((bundle / 'source.zip', f'LanDrop-{version}-source.zip', receipt['files']['source.zip']))
    exported = []
    for source, name, expected in inputs:
        with source.open('rb') as stream:
            if hashlib.file_digest(stream, 'sha256').hexdigest() != expected:
                raise SystemExit('Export input no longer matches the verified release.')
        destination = output / name
        if destination.exists():
            with destination.open('rb') as stream:
                if hashlib.file_digest(stream, 'sha256').hexdigest() != expected:
                    raise SystemExit('Do not overwrite different delivered bytes.')
        else:
            shutil.copy2(source, destination)
        exported.append({'path': str(destination), 'sha256': expected})
    (records / (version + '.json')).write_text(json.dumps({'version': version, 'files': exported}, indent=2), 'utf-8')
    for item in exported:
        print(item['path'])


if __name__ == '__main__':
    main()
