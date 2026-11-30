"""Promote a published manifest and report the executor's actual release result."""

import argparse
from base64 import b64encode
from hashlib import sha256
import hmac
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

from publish import SOURCE_BRANCH, eligible
from release import load_manifest, manifest_bytes, verified_compatibility


DEPLOYMENT_REF = 'refs/heads/deploy/production'
INTAKE_FILES = {
    'compose.yml': 'dokploy-intake.yml',
    'intake.py': 'intake.py',
}
TERMINAL = ('failed', 'cancelled', 'succeeded', 'rolled_back', 'unknown', 'stale', 'source_unverified')


class Promotion:
    def __init__(self, checkout, selection, directory):
        self.checkout = checkout
        self.attempt = selection['attempt']
        self.source = selection['sourceSha']
        self.digest = None
        self.publisher = os.environ.get('GITHUB_RUN_ID', '') + '-' + os.environ.get(
            'ANYKO_PUBLICATION_RUN_ATTEMPT', os.environ.get('GITHUB_RUN_ATTEMPT', ''),
        )
        publication_key = os.environ.get('ANYKO_PUBLICATION_KEY')
        if publication_key:
            if len(publication_key) < 32:
                raise ValueError('publication ownership key must have at least 32 characters')
            token = hmac.new(publication_key.encode(), self.publisher.encode(), sha256).hexdigest()
        else:
            token = os.environ.get('ANYKO_PUBLICATION_TOKEN')
        self.publication_owner = {'publisher': self.publisher, 'token': token}
        self.git_env = {
            **os.environ, 'GIT_TERMINAL_PROMPT': '0',
            'GIT_CONFIG_COUNT': '1',
            'GIT_CONFIG_KEY_0': 'http.https://github.com/.extraheader',
            'GIT_CONFIG_VALUE_0': 'AUTHORIZATION: basic ' + b64encode(
                f'x-access-token:{os.environ["ANYKO_DEPLOY_PUSH_TOKEN"]}'.encode(),
            ).decode(),
            'GIT_AUTHOR_NAME': 'Anyko release',
            'GIT_AUTHOR_EMAIL': 'anyko-release@users.noreply.github.com',
            'GIT_COMMITTER_NAME': 'Anyko release',
            'GIT_COMMITTER_EMAIL': 'anyko-release@users.noreply.github.com',
            'GIT_INDEX_FILE': str(directory / 'git-index'),
        }
        target = os.environ['ANYKO_RELEASE_CONTROL_TARGET']
        if not re.fullmatch(r'[a-z_][a-z0-9_-]*@[a-zA-Z0-9.-]+', target):
            raise ValueError('invalid release control SSH target')
        key = directory / 'identity'
        key.touch(mode=0o600, exist_ok=False)
        key.write_text(os.environ['ANYKO_RELEASE_CONTROL_KEY'].strip() + '\n', encoding='utf-8')
        known_hosts = directory / 'known_hosts'
        known_hosts.write_text(os.environ['ANYKO_RELEASE_KNOWN_HOSTS'].strip() + '\n', encoding='utf-8')
        self.ssh = [
            'ssh', '-F', '/dev/null', '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes',
            '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=2',
            '-o', 'StrictHostKeyChecking=yes', '-o', f'UserKnownHostsFile={known_hosts}',
            '-o', 'GlobalKnownHostsFile=/dev/null', '-i', str(key), '-T', target,
        ]

    def git(self, *args, input_text=None):
        return subprocess.check_output(
            ['git', *args], cwd=self.checkout, env=self.git_env,
            input=input_text, text=True, encoding='utf-8', timeout=90,
        ).strip()

    def tip(self, ref):
        result = self.git('ls-remote', '--refs', 'origin', ref)
        return result.split()[0] if result else None

    def control(self, action, **fields):
        message = json.dumps({'action': action, 'attempt': self.attempt, **fields})
        response = subprocess.check_output(
            self.ssh, input=message, text=True, encoding='utf-8', timeout=30,
        )
        return json.loads(response)

    def check_identity(self, status):
        if (status['attempt'], status['sourceSha'], status['manifestSha256']) != (
            self.attempt, self.source, self.digest,
        ):
            raise ValueError('executor receipt does not match the verified release')
        return status

    def status(self):
        return self.check_identity(self.control('status', manifestSha256=self.digest))

    def reservation(self):
        existing = self.control('lookup')
        if existing['outcome'] == 'unknown':
            return None
        self.digest = existing['manifestSha256']
        self.check_identity(existing)
        reserved = self.control('manifest', manifestSha256=self.digest)['manifest'].encode('utf-8')
        if sha256(reserved).hexdigest() != self.digest or load_manifest(reserved)[0] != self.source:
            raise ValueError('recovered reservation has a different manifest')
        return existing, reserved

    def require_source_tip(self):
        if self.tip(f'refs/heads/{SOURCE_BRANCH}') != self.source:
            raise ValueError('verified commit is no longer the source branch head')

    def reserve(self, manifest, *, published=False, compatibility_proof=None):
        source, _, self.digest = load_manifest(manifest)
        if source != self.source:
            raise ValueError('published manifest does not match the verified source')
        existing = self.reservation()
        if existing:
            if existing[0].get('publicationClaim'):
                self.control('reconcile-publication', manifestSha256=self.digest)
            return existing
        if published:
            self.control('publication-finished', candidateSha256=self.digest, **self.publication_owner)
        if compatibility_proof:
            try:
                candidate = json.loads(manifest)
                if candidate.get('rollbackCompatibility') != 'unverified' or manifest != manifest_bytes(candidate):
                    raise ValueError('approval requires exact original published candidate bytes')
                candidate['rollbackCompatibility'] = verified_compatibility(candidate, compatibility_proof)
                manifest = manifest_bytes(candidate)
                self.digest = sha256(manifest).hexdigest()
            except (ValueError, KeyError, OSError, TypeError):
                if published:
                    self.control('abandon-publication', **self.publication_owner)
                raise
        if self.tip(f'refs/heads/{SOURCE_BRANCH}') != self.source:
            if published:
                self.control('abandon-publication', **self.publication_owner)
            raise ValueError('verified commit is no longer the source branch head')
        action = 'reserve-published' if published else 'reserve'
        owner = self.publication_owner if published else {}
        status = self.check_identity(self.control(action, manifest=manifest.decode('utf-8'), **owner))
        return status, manifest

    def write_promotion(self, parent, manifest, signal):
        self.git('read-tree', '--empty')
        directory = Path(__file__).resolve().parent
        contents = {name: (directory / fixture).read_text(encoding='utf-8')
                    for name, fixture in INTAKE_FILES.items()}
        contents.update({
            'manifest.json': manifest.decode('utf-8'),
            'signal.json': json.dumps(signal) + '\n',
        })
        for name, content in contents.items():
            blob = self.git('hash-object', '-w', '--stdin', input_text=content)
            self.git('update-index', '--add', '--cacheinfo', f'100644,{blob},{name}')
        parent_args = ['-p', parent] if parent else []
        return self.git('commit-tree', self.git('write-tree'), *parent_args, '-m',
                        f'Promote Anyko {self.source} ({self.attempt})')

    def promote(self, parent, manifest):
        signal = {'attempt': self.attempt, 'manifestSha256': self.digest}
        if parent:
            self.git('fetch', '--no-tags', 'origin', DEPLOYMENT_REF)
            if self.git('rev-parse', 'FETCH_HEAD') != parent:
                raise ValueError('deployment branch moved, reconcile the reservation and retry')
            if json.loads(self.git('show', f'{parent}:signal.json')) == signal:
                return
            previous = json.loads(self.git('show', f'{parent}:manifest.json'))['sourceSha']
            if not re.fullmatch(r'[a-f0-9]{40}', previous):
                raise ValueError('deployment branch has an invalid source SHA')
            self.git('merge-base', '--is-ancestor', previous, self.source)
        commit = self.write_promotion(parent, manifest, signal)
        status = self.status()
        if not status['pending'] or status['outcome'] in ('cancelled', 'failed', 'rolled_back'):
            raise ValueError(f'cannot promote attempt in state {status["outcome"]}')
        try:
            self.git('push', f'--force-with-lease={DEPLOYMENT_REF}:{parent or ""}',
                     'origin', f'{commit}:{DEPLOYMENT_REF}')
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            if self.tip(DEPLOYMENT_REF) != commit:
                raise

    def await_result(self, wait_seconds):
        deadline = time.monotonic() + wait_seconds
        while True:
            try:
                status = self.status()
            except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
                status = None
            if status and status['outcome'] in TERMINAL:
                return status
            if time.monotonic() >= deadline:
                if status:
                    print(json.dumps(status), flush=True)
                raise ValueError('executor result is pending or unreachable; query the same attempt before retrying')
            time.sleep(5)

    def deliver(self, manifest, wait_seconds, *, published=False, compatibility_proof=None):
        # Capture the branch before reserving; an old writer cannot overwrite a newer promotion.
        parent = self.tip(DEPLOYMENT_REF)
        status, manifest = self.reserve(manifest, published=published, compatibility_proof=compatibility_proof)
        print(json.dumps(status), flush=True)
        if status['pending'] and status['outcome'] not in TERMINAL:
            self.promote(parent, manifest)
            status = self.await_result(wait_seconds)
            print(json.dumps(status), flush=True)
        if status['outcome'] != 'succeeded' or status['stage'] != 'smoke':
            return 1
        if status.get('migrated') is not True or status.get('smoke', {}).get('ocrMarker') is not True:
            raise ValueError('executor receipt is missing migration or HTTPS smoke confirmation')
        if status['pending']:
            reconciled = self.check_identity(self.control('reconcile', manifestSha256=self.digest))
            if reconciled['pending']:
                raise ValueError('executor still holds this release pending')
        return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('event', type=Path)
    parser.add_argument('checkout', type=Path)
    parser.add_argument('manifest', type=Path)
    parser.add_argument('--recover-only', action='store_true')
    parser.add_argument('--begin-publication', action='store_true')
    parser.add_argument('--finish-publication', action='store_true')
    parser.add_argument('--published', action='store_true')
    parser.add_argument('--compatibility-proof', type=Path)
    parser.add_argument('--wait-seconds', type=int, default=900)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as directory:
        promotion = Promotion(args.checkout, eligible(args.event), Path(directory))
        if promotion.git('rev-parse', 'HEAD') != promotion.source:
            raise ValueError('promotion checkout does not match the CI-tested source')
        if args.begin_publication:
            promotion.require_source_tip()
            print(json.dumps(promotion.control('begin-publication', **promotion.publication_owner)))
            return 0
        if args.finish_publication:
            source, _, digest = load_manifest(args.manifest.read_bytes())
            if source != promotion.source:
                raise ValueError('finished publication does not match the tested source')
            print(json.dumps(promotion.control('publication-finished', candidateSha256=digest,
                                              **promotion.publication_owner)))
            return 0
        if args.recover_only:
            existing = promotion.reservation()
            if existing:
                args.manifest.write_bytes(existing[1])
            print('true' if existing else 'false')
            return 0
        return promotion.deliver(args.manifest.read_bytes(), args.wait_seconds, published=args.published,
                                 compatibility_proof=args.compatibility_proof)


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (KeyError, OSError, TypeError, ValueError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
