"""Select a verified source commit and publish a complete immutable release manifest."""

import argparse
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from uuid import NAMESPACE_URL, uuid5

from release import load_manifest, manifest_bytes, verified_compatibility


REPOSITORY = 'kindyakov/anyko'
SOURCE_BRANCH = 'master'
COMPONENTS = ('api', 'worker', 'web', 'migrator', 'mineru')
INFRASTRUCTURE = {
    'postgres': 'postgres@sha256:e3d24f6906d0760bf4da0dae872415391ededefad23fd471c47dc53b0ddf3c42',
    'redis': 'redis@sha256:71885d8cc6e42f2bc0aa2eb853bfc4be200b5108a46ac50e117ae1df0531fb80',
}


def eligible(path):
    event = json.loads(path.read_bytes())
    run = event['workflow_run']
    repositories = (event['repository'], run['repository'], run['head_repository'])
    if (
        event['action'] != 'completed'
        or any(repository is None or repository['full_name'] != REPOSITORY for repository in repositories)
        or run['name'] != 'Scaffold CI'
        or run['path'] != '.github/workflows/ci.yml'
        or run['head_branch'] != SOURCE_BRANCH
        or (run['event'], run['status'], run['conclusion']) != ('push', 'completed', 'success')
        or not re.fullmatch(r'[a-f0-9]{40}', run['head_sha'])
        or type(run['id']) is not int or run['id'] <= 0
    ):
        raise ValueError('source is not a successful Scaffold CI push on the original master branch')
    return {
        'sourceSha': run['head_sha'],
        'attempt': str(uuid5(NAMESPACE_URL, f'https://github.com/{REPOSITORY}/actions/runs/{run["id"]}')),
    }


def publish(source, checkout, manifest_path, tag, compatibility_proof=None):
    if not re.fullmatch(r'[0-9]+-[0-9]+', tag):
        raise ValueError('publication tag must identify a workflow run and run attempt')
    actual = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=checkout, text=True).strip()
    if actual != source:
        raise ValueError('checkout does not match verified source SHA')
    if manifest_path.exists():
        raise ValueError('publication output already exists')
    images = dict(INFRASTRUCTURE)
    with tempfile.TemporaryDirectory() as temporary:
        metadata = Path(temporary) / 'image.json'
        for component in COMPONENTS:
            image = f'ghcr.io/{REPOSITORY}/{component}'
            command = ['docker', 'buildx', 'build', '--platform', 'linux/amd64', '--push',
                       '--build-arg', f'ANYKO_RELEASE={source}', '--tag', f'{image}:{source}-{tag}',
                       '--metadata-file', str(metadata)]
            if component == 'mineru':
                command += ['--file', 'infra/containers/Dockerfile.mineru']
            else:
                command += ['--file', 'infra/containers/Dockerfile', '--target', component]
            subprocess.run([*command, '.'], cwd=checkout, check=True)
            digest = json.loads(metadata.read_bytes())['containerimage.digest']
            metadata.unlink()
            if not re.fullmatch(r'sha256:[a-f0-9]{64}', digest):
                raise ValueError(f'invalid published digest for {component}')
            reference = f'{image}@{digest}'
            subprocess.run(['docker', 'buildx', 'imagetools', 'inspect', reference], check=True)
            images[component] = reference
    candidate = {
        'sourceSha': source, 'images': images,
        'infrastructure': {'postgres': '18.6', 'redis': '8.10.3'},
        'rollbackCompatibility': 'unverified',
    }
    if compatibility_proof is not None:
        candidate['rollbackCompatibility'] = verified_compatibility(candidate, compatibility_proof)
    data = manifest_bytes(candidate)
    load_manifest(data)
    manifest_path.write_bytes(data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='action', required=True)
    commands.add_parser('eligible').add_argument('event', type=Path)
    build = commands.add_parser('publish')
    build.add_argument('event', type=Path)
    build.add_argument('checkout', type=Path)
    build.add_argument('manifest', type=Path)
    build.add_argument('tag')
    build.add_argument('--compatibility-proof', type=Path)
    approve = commands.add_parser('approve-compatibility')
    approve.add_argument('candidate', type=Path)
    approve.add_argument('proof', type=Path)
    approve.add_argument('manifest', type=Path)
    args = parser.parse_args()
    if args.action == 'approve-compatibility':
        contents = args.candidate.read_bytes()
        load_manifest(contents)
        candidate = json.loads(contents)
        if contents != manifest_bytes(candidate) or candidate['rollbackCompatibility'] != 'unverified':
            raise ValueError('use the original complete unverified candidate manifest')
        candidate['rollbackCompatibility'] = verified_compatibility(candidate, args.proof)
        with args.manifest.open('xb') as output:
            output.write(manifest_bytes(candidate))
        return
    selection = eligible(args.event)
    if args.action == 'eligible':
        print(json.dumps(selection))
    else:
        publish(selection['sourceSha'], args.checkout, args.manifest, args.tag, args.compatibility_proof)


if __name__ == '__main__':
    try:
        main()
    except (KeyError, OSError, TypeError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
