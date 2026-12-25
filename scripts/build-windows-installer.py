"""Package an already staged Windows release for the Inno Setup web installer."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


ROOT = Path(__file__).resolve().parents[1]
GROUPS = {
    'application': ('Anyko.exe', 'launcher.py', 'updates.py', 'complete.json', 'README.txt',
                    'components', 'migrator', 'web', 'licenses'),
    'infrastructure': ('infrastructure',),
    'recognition': ('mineru',),
}


def archive(source, paths, output):
    with ZipFile(output, 'w') as bundle:
        for name in paths:
            path = source / name
            files = [path, *sorted(path.rglob('*'))] if path.is_dir() else [path]
            for entry in files:
                if entry.is_symlink() or entry.is_junction():
                    raise ValueError(f'Unexpected link in release: {entry}')
                if '__pycache__' in entry.parts:
                    continue
                name = entry.relative_to(source).as_posix()
                if entry.is_dir():
                    info = ZipInfo(name + '/')
                    info.external_attr = (0o40755 << 16) | 0x10
                    bundle.writestr(info, b'')
                    continue
                info = ZipInfo(name)
                info.compress_type = ZIP_DEFLATED
                info.file_size = entry.stat().st_size
                with entry.open('rb') as original, bundle.open(info, 'w') as dest:
                    shutil.copyfileobj(original, dest, length=1024 * 1024)
    with output.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def package_definition(name, filename, digest):
    return (
        f'#define {name}File "{filename}"\n'
        f'#define {name}Hash "{digest}"\n'
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('stage', type=Path, help='An Anyko directory staged by build:windows:release')
    parser.add_argument('output', type=Path, help='An empty directory for the installer and packages')
    parser.add_argument('--tag', required=True, help='Release tag, for example v0.2.0-preview')
    parser.add_argument('--iscc', default=os.environ.get('ANYKO_ISCC', 'ISCC.exe'))
    args = parser.parse_args()
    if not re.fullmatch(r'v\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?', args.tag):
        parser.error('Invalid release tag')

    source = args.stage.resolve(strict=True)
    if os.name == 'nt':
        value = str(source)
        source = Path('\\\\?\\UNC\\' + value[2:] if value.startswith('\\\\') else '\\\\?\\' + value)
    if json.loads((source / 'complete.json').read_text(encoding='utf-8')).get('format') != 1:
        parser.error('Expected a complete staged Anyko release')
    dest = args.output.resolve()
    dest.mkdir(parents=True, exist_ok=True)
    if any(dest.iterdir()):
        parser.error('Output directory must be empty')

    definitions = [f'#define ReleaseTag "{args.tag}"\n']
    manifest = {'version': args.tag, 'packages': {}}
    for name, paths in GROUPS.items():
        filename = f'anyko-{name}-x64.zip'
        output = dest / filename
        digest = archive(source, paths, output)
        definitions.append(package_definition(name, filename, digest))
        manifest['packages'][name] = {'file': filename, 'sha256': digest, 'bytes': output.stat().st_size}
        print(f'{name}: {output.stat().st_size:,} bytes', flush=True)

    source_script = ROOT / 'infra/windows/installer.iss'
    script = dest / source_script.name
    script.write_text(''.join(definitions) + source_script.read_text(encoding='utf-8'), encoding='utf-8-sig')
    subprocess.run([args.iscc, '/Q', str(script)], cwd=dest, check=True)
    (dest / 'anyko-windows-release.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
    print(f'Installer: {dest / "Anyko-Setup-x64.exe"}')


if __name__ == '__main__':
    main()
