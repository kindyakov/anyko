"""The release procedure admits verified source and yields a complete manifest."""

import json
from hashlib import sha256
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
PUBLISH = ROOT / 'infra/deploy/publish.py'
SHA = 'ab' * 20


class PublishTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)
        self.event = self.directory / 'event.json'
        self.manifest = self.directory / 'manifest.json'
        self.data = {
            'action': 'completed',
            'repository': {'full_name': 'kindyakov/anyko'},
            'workflow_run': {
                'id': 4242, 'name': 'Scaffold CI', 'path': '.github/workflows/ci.yml',
                'event': 'push', 'status': 'completed', 'conclusion': 'success',
                'head_sha': SHA, 'head_branch': 'master',
                'head_repository': {'full_name': 'kindyakov/anyko'},
                'repository': {'full_name': 'kindyakov/anyko'},
            },
        }

    def eligible(self):
        self.event.write_text(json.dumps(self.data), encoding='utf-8')
        return subprocess.run(
            [sys.executable, '-B', str(PUBLISH), 'eligible', str(self.event)],
            capture_output=True, text=True, check=False,
        )

    def test_ci_failure_fork_pr_and_wrong_branch_cannot_select_a_release(self):
        success = self.eligible()
        self.assertEqual(success.returncode, 0, success.stderr)
        self.assertEqual(json.loads(success.stdout)['sourceSha'], SHA)
        for key, rejected in (
            ('conclusion', 'failure'), ('head_branch', 'deploy/production'),
            ('event', 'pull_request'), ('head_repository', {'full_name': 'fork/anyko'}),
            ('repository', {'full_name': 'other/anyko'}),
            ('path', '.github/workflows/windows-components.yml'),
        ):
            with self.subTest(key=key):
                previous = self.data['workflow_run'][key]
                self.data['workflow_run'][key] = rejected
                result = self.eligible()
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, '')
                self.data['workflow_run'][key] = previous

    def test_compatibility_approval_binds_both_manifests_and_keeps_infrastructure(self):
        images = {
            role: f'example.invalid/{role}@sha256:' + 'a' * 64
            for role in ('api', 'worker', 'web', 'migrator', 'mineru', 'postgres', 'redis')
        }
        candidate = {
            'sourceSha': SHA, 'images': images,
            'infrastructure': {'postgres': '18.6', 'redis': '8.10.3'},
            'rollbackCompatibility': 'unverified',
        }
        candidate_bytes = (json.dumps(candidate, indent=2) + '\n').encode()
        self.manifest.write_bytes(candidate_bytes)
        previous = json.dumps({'sourceSha': 'b' * 40, 'images': images})
        proof = self.directory / 'proof.json'
        proof.touch(mode=0o600)
        approved = self.directory / 'approved.json'
        command = [sys.executable, '-B', str(PUBLISH), 'approve-compatibility',
                   str(self.manifest), str(proof), str(approved)]

        def approval(digest, predecessor):
            proof.write_text(json.dumps({'candidateManifestSha256': digest,
                                         'previousManifest': predecessor, 'approval': 'fixture'}))
            return subprocess.run(command, capture_output=True, text=True, check=False)

        digest = sha256(candidate_bytes).hexdigest()
        self.assertNotEqual(approval('0' * 64, previous).returncode, 0)
        different = json.dumps({'sourceSha': 'b' * 40, 'images': {
            **images, 'redis': 'example.invalid/redis@sha256:' + 'c' * 64,
        }})
        self.assertNotEqual(approval(digest, different).returncode, 0)
        self.assertFalse(approved.exists())
        result = approval(digest, previous)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(approved.read_bytes())['rollbackCompatibility'],
                         {'verifiedAgainst': sha256(previous.encode()).hexdigest()})

    def git(self, *args, cwd=None):
        return subprocess.check_output(
            ['git', *args], cwd=cwd or self.directory, text=True, stderr=subprocess.PIPE,
        ).strip()

    def fixture_command(self, name, script):
        path = self.directory / name
        path.write_text(f'#!/bin/sh\nexec {shlex.quote(sys.executable)} '
                        f'{shlex.quote(str(Path(__file__).resolve()))} {script} "$@"\n')
        path.chmod(0o700)

    @unittest.skipUnless(os.name == 'posix', 'Actions publishes on Linux')
    def test_failed_build_or_incomplete_publish_cannot_promote_and_success_uses_exact_manifest(self):
        remote, source = self.directory / 'remote.git', self.directory / 'source'
        self.git('init', '--bare', str(remote))
        self.git('init', '--initial-branch=master', str(source))
        self.git('-c', 'user.name=CI', '-c', 'user.email=ci@example.test',
                 'commit', '--allow-empty', '-m', 'Verified source', cwd=source)
        self.git('remote', 'add', 'origin', str(remote), cwd=source)
        self.git('push', 'origin', 'master', cwd=source)
        verified = self.git('rev-parse', 'HEAD', cwd=source)
        self.data['workflow_run']['head_sha'] = verified
        self.event.write_text(json.dumps(self.data))
        self.fixture_command('docker', 'docker_fixture')
        self.fixture_command('ssh', 'ssh_fixture')
        env = {
            **os.environ, 'PATH': f'{self.directory}{os.pathsep}{os.environ["PATH"]}',
            'FIXTURE_STATE': str(self.directory / 'vps.json'),
            'FIXTURE_REMOTE': str(remote),
            'ANYKO_DEPLOY_PUSH_TOKEN': 'synthetic', 'ANYKO_RELEASE_CONTROL_TARGET': 'ci@example.test',
            'ANYKO_RELEASE_CONTROL_KEY': 'synthetic', 'ANYKO_RELEASE_KNOWN_HOSTS': 'synthetic',
        }

        def call(script, *args, **overrides):
            return subprocess.run(
                [sys.executable, '-B', str(PUBLISH.with_name(script)), *map(str, args)],
                capture_output=True, text=True, check=False, env={**env, **overrides},
            )

        def promote(**overrides):
            return call('promote.py', self.event, source, self.manifest,
                        '--wait-seconds', 0, **overrides)

        def branch_contents(path):
            return self.git('show', f'refs/heads/deploy/production:{path}', cwd=remote)

        for error in ('build', 'inspect'):
            with self.subTest(error=error):
                failed = call('publish.py', 'publish', self.event, source, self.manifest, '42-1',
                              FAIL_PUBLISH=error)
                self.assertNotEqual(failed.returncode, 0)
                self.assertFalse(self.manifest.exists())
                self.assertNotEqual(promote().returncode, 0)
                self.assertEqual(self.git('for-each-ref', '--format=%(refname)', 'refs/heads', cwd=remote),
                                 'refs/heads/master')
                self.assertFalse(Path(env['FIXTURE_STATE']).exists())

        built = call('publish.py', 'publish', self.event, source, self.manifest, '42-2')
        self.assertEqual(built.returncode, 0, built.stderr)
        original = self.manifest.read_bytes()
        contents = json.loads(original)
        self.assertEqual(contents['sourceSha'], verified)
        self.assertEqual(set(contents['images']), {'api', 'web', 'worker', 'migrator', 'mineru', 'postgres', 'redis'})
        for role in ('api', 'web', 'worker', 'migrator', 'mineru'):
            self.assertRegex(contents['images'][role], rf'^ghcr\.io/kindyakov/anyko/{role}@sha256:[a-f0-9]{{64}}$')

        failed_smoke = promote(EXECUTOR_OUTCOME='failed', EXECUTOR_STAGE='smoke')
        self.assertEqual(failed_smoke.returncode, 1, failed_smoke.stderr)
        actual = json.loads(failed_smoke.stdout.splitlines()[-1])
        self.assertEqual((actual['sourceSha'], actual['stage'], actual['outcome'], actual['pending']),
                         (verified, 'smoke', 'failed', True))
        tip = self.git('rev-parse', 'refs/heads/deploy/production', cwd=remote)
        signal = json.loads(branch_contents('signal.json'))
        self.assertEqual(signal, {'attempt': actual['attempt'], 'manifestSha256': sha256(original).hexdigest()})
        self.assertEqual(json.loads(branch_contents('manifest.json')), contents)
        self.assertEqual(self.git('ls-tree', '--name-only', tip, cwd=remote).splitlines(),
                         ['compose.yml', 'intake.py', 'manifest.json', 'signal.json'])

        # A workflow retry rebuilt the same verified source with another digest.
        self.manifest.write_bytes(original + b'\n')
        restored = self.directory / 'restored.json'
        lookup = call('promote.py', self.event, source, restored, '--recover-only',
                      EXECUTOR_OUTCOME='succeeded', EXECUTOR_STAGE='smoke')
        self.assertEqual((lookup.returncode, lookup.stdout.strip()), (0, 'true'), lookup.stderr)
        self.assertEqual(restored.read_bytes(), original)
        recovered = promote(EXECUTOR_OUTCOME='succeeded', EXECUTOR_STAGE='smoke')
        self.assertEqual(recovered.returncode, 0, recovered.stderr)
        self.assertEqual(self.git('rev-parse', 'refs/heads/deploy/production', cwd=remote), tip)
        self.assertFalse(json.loads(Path(env['FIXTURE_STATE']).read_bytes())['status']['pending'])


def docker_fixture(args):
    command = args[1]
    if command == 'build':
        tag = args[args.index('--tag') + 1]
        component, source = tag.split('/')[-1].split(':')
        head = subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip()
        if not source.startswith(head + '-') or f'ANYKO_RELEASE={head}' not in args:
            raise SystemExit('build did not use the verified SHA')
        if component == 'mineru' and os.environ.get('FAIL_PUBLISH') == 'build':
            raise SystemExit('last image build failed')
        metadata = Path(args[args.index('--metadata-file') + 1])
        metadata.write_text(json.dumps({'containerimage.digest': 'sha256:' + sha256(tag.encode()).hexdigest()}))
    elif '/mineru@' in args[-1] and os.environ.get('FAIL_PUBLISH') == 'inspect':
        raise SystemExit('last registry digest missing')


def ssh_fixture():
    request = json.load(sys.stdin)
    action = request['action']
    path = Path(os.environ['FIXTURE_STATE'])
    saved = json.loads(path.read_bytes()) if path.exists() else None
    if action == 'reserve':
        manifest = request['manifest']
        status = {'attempt': request['attempt'], 'sourceSha': json.loads(manifest)['sourceSha'],
                  'manifestSha256': sha256(manifest.encode()).hexdigest(), 'pending': True,
                  'stage': 'delivery', 'outcome': 'reserved'}
        saved = {'manifest': manifest, 'status': status}
        path.write_text(json.dumps(saved))
    elif saved is None:
        print(json.dumps({'outcome': 'unknown'}))
        return
    status = saved['status']
    signal = subprocess.run(
        ['git', '--git-dir', os.environ['FIXTURE_REMOTE'], 'show', 'refs/heads/deploy/production:signal.json'],
        capture_output=True, text=True, check=False,
    )
    if signal.returncode == 0 and json.loads(signal.stdout)['attempt'] == status['attempt']:
        status.update(outcome=os.environ['EXECUTOR_OUTCOME'], stage=os.environ['EXECUTOR_STAGE'])
        status['migrated'] = status['stage'] == 'smoke'
        if status['outcome'] == 'succeeded':
            status['smoke'] = {'ocrMarker': True}
    if action == 'manifest':
        print(json.dumps({'manifest': saved['manifest']}))
        return
    if action == 'reconcile':
        if status['outcome'] != 'succeeded':
            raise SystemExit('unaccepted release')
        status['pending'] = False
        path.write_text(json.dumps(saved))
    print(json.dumps(status))


if __name__ == '__main__':
    if sys.argv[1:2] == ['docker_fixture']:
        docker_fixture(sys.argv[2:])
    elif sys.argv[1:2] == ['ssh_fixture']:
        ssh_fixture()
    else:
        unittest.main()
