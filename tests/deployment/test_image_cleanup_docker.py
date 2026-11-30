"""Opt-in Docker proof with uniquely named fixtures and cached Redis pins."""

from io import BytesIO
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from uuid import uuid4

from test_image_cleanup import CLI, REPOSITORY, ROLES, run


@unittest.skipUnless(os.environ.get('ANYKO_CLEANUP_PROOF_DOCKER'), 'scoped Docker rehearsal is opt-in')
class RealDockerCleanupTest(unittest.TestCase):
    def test_exact_local_delete_preserves_stopped_shared_and_offline_previous(self):
        executable = os.environ['ANYKO_CLEANUP_PROOF_DOCKER']
        run_id = 'anyko108-' + uuid4().hex
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        path = Path(temp.name)

        def docker(*args, **kwargs):
            return subprocess.run([executable, *args], capture_output=True, timeout=40, **kwargs)

        def checked(*args, **kwargs):
            result = docker(*args, **kwargs)
            self.assertEqual(result.returncode, 0, result.stderr.decode(errors='replace'))
            return result.stdout.decode().strip()

        def remove_image(tag, identifier):
            identity = docker('image', 'inspect', '--format', '{{.Id}}', tag)
            if identity.returncode == 0 and identity.stdout.decode().strip() == identifier:
                checked('image', 'rm', '--no-prune', tag)

        def new_image(label):
            tag = f'{REPOSITORY}/api:{run_id}-{label}'
            payload = BytesIO()
            with tarfile.open(fileobj=payload, mode='w') as archive:
                content = (run_id + label).encode()
                info = tarfile.TarInfo('test-marker')
                info.size = len(content)
                archive.addfile(info, BytesIO(content))
            identifier = checked(
                'import', '--change', 'LABEL io.anyko.component=api',
                '--change', 'LABEL org.opencontainers.image.revision=' + 'e' * 40, '-', tag,
                input=payload.getvalue(),
            )
            self.addCleanup(remove_image, tag, identifier)
            return tag, identifier

        disposable, identifier = new_image('unused')
        stopped, stopped_id = new_image('stopped')
        shared, shared_id = new_image('shared')
        shared_alias = f'{run_id}/another-project:shared'
        checked('image', 'tag', shared, shared_alias)
        self.addCleanup(remove_image, shared_alias, shared_id)
        stopped_name = run_id + '-stopped'
        checked('container', 'create', '--name', stopped_name, stopped, '/test-marker')
        self.addCleanup(checked, 'container', 'rm', stopped_name)

        def cached(tag):
            values = json.loads(checked('image', 'inspect', '--format', '{{json .RepoDigests}}', tag))
            self.assertEqual(len(values), 1)
            return values[0]

        current = cached('redis:7-alpine')
        previous = cached('redis:8.10.3-alpine')
        self.assertNotEqual(current, previous)
        state = path / 'accepted.json'
        state.write_text(json.dumps({
            'project': run_id,
            'current': json.dumps({'sourceSha': 'f' * 40, 'images': dict.fromkeys(ROLES, current)}),
            'previous': json.dumps({'sourceSha': 'e' * 40, 'images': dict.fromkeys(ROLES, previous)}),
        }), encoding='utf-8')

        compose_file = path / 'compose.json'
        compose = ('compose', '-p', run_id, '-f', str(compose_file))

        def start(image):
            compose_file.write_text(json.dumps({'services': {'redis': {
                'image': image, 'network_mode': 'none', 'tmpfs': ['/data'],
            }}}), encoding='utf-8')
            checked(*compose, 'up', '-d', '--pull', 'never', '--wait')
            container = checked(*compose, 'ps', '-q', 'redis')
            self.assertEqual(checked('container', 'inspect', '--format', '{{.Config.Image}}', container), image)
            self.assertEqual(checked(*compose, 'exec', '-T', 'redis', 'redis-cli', 'ping'), 'PONG')

        start(current)
        self.addCleanup(checked, *compose, 'down')
        command = [
            sys.executable, '-B', str(CLI), '--state-dir', str(path),
            '--project-name', run_id, '--docker', executable, 'local', '--limit', '1',
        ]
        dry_run = run(command)
        self.assertEqual(dry_run.returncode, 0, dry_run.stdout + dry_run.stderr)
        plan = json.loads(dry_run.stdout)
        # Fail before applying if this daemon happens to contain a different
        # candidate or the cleanup attempts to include a shared/stopped image.
        self.assertEqual(plan['eligibleCount'], 1, plan)
        self.assertEqual([item['id'] for item in plan['candidates']], [identifier])
        image, = json.loads(checked('image', 'inspect', disposable))
        self.assertEqual(plan['candidates'][0]['references'],
                         sorted([disposable, *(image['RepoDigests'] or [])]))
        self.assertIn(stopped_id, plan['protected'])
        self.assertEqual(checked('image', 'inspect', '--format', '{{.Id}}', disposable), identifier)

        applied = run([*command, '--apply', '--approve', plan['approval']])
        self.assertEqual(applied.returncode, 0, applied.stdout + applied.stderr)
        self.assertEqual(json.loads(applied.stdout.splitlines()[-1])['deletedCount'], 1)
        self.assertNotEqual(docker('image', 'inspect', identifier).returncode, 0)
        self.assertEqual(checked('image', 'inspect', '--format', '{{.Id}}', shared_alias), shared_id)
        self.assertEqual(checked('container', 'inspect', '--format', '{{.Image}}', stopped_name), stopped_id)
        start(previous)
