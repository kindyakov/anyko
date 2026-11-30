"""Loopback package and versioned archive service for the public cleanup CLI."""

from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from threading import Event, Thread
import unittest
from urllib.parse import unquote, urlsplit
from urllib.request import urlopen
from xml.sax.saxutils import escape


CLI = Path(__file__).resolve().parents[2] / 'infra/deploy/image_cleanup.py'
RELEASE = CLI.with_name('release.py')
ROLES = ('api', 'worker', 'web', 'migrator', 'mineru', 'postgres', 'redis')
REPOSITORY = 'ghcr.io/kindyakov/anyko'
INDEX = 'application/vnd.oci.image.index.v1+json'
IMAGE = 'application/vnd.oci.image.manifest.v1+json'
POINT = 'a1a1a1a1-a1a1-41a1-81a1-a1a1a1a1a1a1'
ARCHIVE = '/archive/anyko-recovery/test/points/' + POINT


class Endpoint(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, body, media_type='application/json', status=200, **headers):
        if not isinstance(body, bytes):
            body = json.dumps(body).encode()
        self.send_response(status)
        self.send_header('Content-Type', media_type)
        self.send_header('Content-Length', str(len(body)))
        for name, value in headers.items():
            self.send_header(name, value)
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)

    def do_HEAD(self):
        if self.path == '/archive/anyko-recovery/test/deletions.json':
            self.reply(b'', **{'x-amz-version-id': 'journal-v1'})
        else:
            self.send_error(404)

    def do_GET(self):
        path = unquote(urlsplit(self.path).path)
        fixture = self.server.fixture
        if path == '/token':
            return self.reply({'token': 'fixture'})
        if path == '/archive' and 'versioning' in self.path:
            return self.reply(b'<VersioningConfiguration><Status>Enabled</Status></VersioningConfiguration>',
                              'application/xml')
        if path == '/archive' and 'versions' in self.path:
            versions = ''.join(
                '<Version><Key>' + escape(key.removeprefix('/archive/')) + '</Key>'
                '<VersionId>v1</VersionId><IsLatest>true</IsLatest></Version>'
                for key in fixture.archive
            )
            return self.reply(('<ListVersionsResult><IsTruncated>false</IsTruncated>' +
                               versions + '</ListVersionsResult>').encode(), 'application/xml')
        if path in fixture.archive:
            return self.reply(fixture.archive[path], **{'x-amz-version-id': 'v1'})
        if path.startswith('/users/kindyakov/packages/container/anyko/') and path.endswith('/versions'):
            role = path.split('/')[-2]
            rows = [row for row in fixture.versions[role] if row['id'] not in fixture.deleted]
            return self.reply(rows)
        if path.startswith('/v2/kindyakov/anyko/'):
            role, kind, digest = path.split('/')[-3:]
            if kind == 'blobs':
                if digest in fixture.blobs:
                    return self.reply(fixture.blobs[digest], 'application/octet-stream')
            else:
                if any(row['name'] == digest and row['id'] in fixture.deleted for row in fixture.versions[role]):
                    return self.send_error(404)
                if digest in fixture.documents:
                    media_type, data = fixture.documents[digest]
                    return self.reply(data, media_type)
        self.send_error(404)

    def do_DELETE(self):
        fixture = self.server.fixture
        role, segment, version = unquote(urlsplit(self.path).path).split('/')[-3:]
        if (role, segment, int(version)) != ('api', 'versions', 99):
            return self.send_error(400)
        fixture.in_delete.set()
        if not fixture.finish_delete.wait(15):
            return self.send_error(503)
        fixture.deleted.add(99)
        fixture.committed.set()
        try:
            self.reply(b'', status=204)
        except (BrokenPipeError, ConnectionResetError):
            pass  # The interrupted client can disappear before the DELETE completes.


def run(args, **kwargs):
    return subprocess.run(args, capture_output=True, text=True, timeout=40, **kwargs)


class CleanupTest(unittest.TestCase):
    def test_missing_release_evidence_blocks_apply_before_docker(self):
        with tempfile.TemporaryDirectory() as directory:
            result = run([
                sys.executable, '-B', str(CLI), '--state-dir', directory,
                '--docker', 'nonexistent-docker-command', 'local', '--apply',
                '--approve', '1' * 64,
            ])
        self.assertEqual(result.returncode, 1)
        self.assertEqual(json.loads(result.stdout)['status'], 'blocked')
        self.assertIn('accepted release', result.stdout)


class RegistryCleanupTest(unittest.TestCase):
    def setUp(self):
        try:
            import boto3  # noqa: F401
        except ImportError:
            self.skipTest('operator S3 client (boto3) is not installed')
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)
        self.versions = {role: [] for role in ROLES}
        self.source = self.directory / 'source'
        self.source.mkdir()
        subprocess.check_output(['git', 'init', '--initial-branch=master'], cwd=self.source)
        self.revisions = {}
        subprocess.check_output(['git', 'remote', 'add', 'origin', '.'], cwd=self.source)
        for revision in 'abcef89':
            subprocess.check_output(
                ['git', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
                 'commit', '--allow-empty', '-m', revision], cwd=self.source,
            )
            self.revisions[revision] = subprocess.check_output(
                ['git', 'rev-parse', 'HEAD'], cwd=self.source, text=True,
            ).strip()
        self.documents = {}
        self.blobs = {}
        self.archive = {}
        self.deleted = set()
        self.in_delete, self.finish_delete = Event(), Event()
        self.committed = Event()
        server = ThreadingHTTPServer(('127.0.0.1', 0), Endpoint)
        server.fixture = self
        self.origin = 'http://127.0.0.1:' + str(server.server_port)
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.addCleanup(self.finish_delete.set)

        self.leaf = self.image('api', 90)
        self.nested = self.document(INDEX, manifests=[self.leaf])
        self.version('api', 91, self.nested)
        self.root = self.document(INDEX, manifests=[self.nested])
        self.version('api', 92, self.root)
        self.control = self.image('api', 99)
        self.recent = self.image('api', 98, recent=True)
        self.old_backup = self.image('api', 97)
        self.current = self.release('f', self.root)
        self.previous = self.release('e', self.image('api', 96))
        oldest = [self.release(character, self.image('api', version))
                  for character, version in zip('abc', (93, 94, 95))]
        self.active = self.release('9', self.image('api', 89))
        self.backup = self.release('8', self.old_backup)
        self.seed_archive()
        self.write('accepted.json', {
            'project': 'anyko', 'current': self.current, 'previous': self.previous,
            'history': [*oldest, self.previous, self.current],
        })
        self.attempt = '11111111-1111-4111-8111-111111111111'
        (self.directory / 'checkpoint-manifest.json').write_text(self.current, encoding='utf-8')
        self.release_args = [
            '--state-dir', str(self.directory), '--env-file', str(self.directory / 'env'),
            '--bootstrap-env-file', str(self.directory / 'bootstrap'),
            '--source-repository', str(self.source),
        ]
        for name in ('env', 'bootstrap'):
            (self.directory / name).touch(mode=0o600)
        self.write('credentials', {key: 'fixture' for key in (
            'S3_ACCESS_KEY', 'S3_SECRET_KEY', 'RECOVERY_S3_ACCESS_KEY', 'RECOVERY_S3_SECRET_KEY',
        )})
        self.make_docker()
        self.command = [
            sys.executable, '-B', str(CLI), '--state-dir', str(self.directory),
            '--docker', str(self.docker), 'ghcr', '--fixture-origin', self.origin,
            '--env-file', str(self.directory / 'env'), '--bootstrap-env-file', str(self.directory / 'bootstrap'),
            '--operator-storage-file', str(self.directory / 'credentials'),
        ]
        self.env = {**os.environ, 'ANYKO_GHCR_ACTOR': 'fixture', 'ANYKO_GHCR_TOKEN': 'fixture'}

    def write(self, name, value):
        path = self.directory / name
        path.touch(mode=0o600)
        path.write_text(json.dumps(value), encoding='utf-8')

    def document(self, media_type, **fields):
        data = json.dumps({'schemaVersion': 2, 'mediaType': media_type, **fields}).encode()
        digest = 'sha256:' + sha256(data).hexdigest()
        self.documents[digest] = media_type, data
        return {'digest': digest, 'size': len(data), 'mediaType': media_type}

    def version(self, role, version, descriptor, *, recent=False):
        from datetime import datetime, timezone

        self.versions[role].append({
            'id': version, 'name': descriptor['digest'],
            'created_at': datetime.now(timezone.utc).isoformat() if recent else '2020-01-01T00:00:00Z',
            'metadata': {'package_type': 'container', 'container': {'tags': ['tag-' + str(version)]}},
        })

    def image(self, role, version, *, recent=False):
        config = json.dumps({'fixture': version}).encode()
        digest = 'sha256:' + sha256(config).hexdigest()
        self.blobs[digest] = config
        descriptor = self.document(IMAGE, layers=[], config={
            'digest': digest, 'size': len(config), 'mediaType': 'application/vnd.oci.image.config.v1+json',
        })
        self.version(role, version, descriptor, recent=recent)
        return descriptor

    def release(self, sha, api):
        images = {role: 'library/' + role + '@sha256:' + '1' * 64 for role in ROLES}
        images['api'] = REPOSITORY + '/api@' + api['digest']
        # Four additional accepted packages share a digest across releases.
        for version, role in enumerate(ROLES[1:5], 100):
            descriptor = self.image(role, version) if not self.versions[role] else {
                'digest': self.versions[role][0]['name'],
            }
            images[role] = REPOSITORY + '/' + role + '@' + descriptor['digest']
        return json.dumps({'sourceSha': self.revisions[sha], 'images': images})

    def seed_archive(self):
        release = json.loads(self.backup)
        self.archive[ARCHIVE + '/manifest.json'] = self.backup.encode()
        self.archive[ARCHIVE + '/point.json'] = json.dumps({
            'schema': 1, 'point': POINT, **release,
            'manifestSha256': sha256(self.backup.encode()).hexdigest(),
        }).encode()

    def make_docker(self):
        stub = self.directory / 'docker.py'
        environment = {
            'APP_ORIGIN': 'https://example.invalid', 'POSTGRES_PASSWORD': 'a' * 24,
            'RECOVERY_INSTALLATION': 'test', 'S3_ENDPOINT': self.origin, 'S3_BUCKET': 'working',
            'RECOVERY_S3_ENDPOINT': self.origin, 'RECOVERY_S3_BUCKET': 'archive',
        }
        stub.write_text(
            'import os, json\n'
            f'environment = {environment!r}\n'
            f'roles = {ROLES!r}\n'
            'print(json.dumps({"services": {role: {"image": os.environ["ANYKO_" + role.upper() + "_IMAGE"],'
            ' "environment": environment} for role in roles}}))\n',
            encoding='utf-8',
        )
        self.docker = self.directory / ('docker.cmd' if os.name == 'nt' else 'docker')
        wrapper = f'@"{sys.executable}" "{stub}" %*\n' if os.name == 'nt' else f'#!/bin/sh\nexec "{sys.executable}" "{stub}" "$@"\n'
        self.docker.write_text(wrapper, encoding='utf-8')
        self.docker.chmod(0o700)

    def delivery(self, action, **fields):
        if action in ('begin-publication', 'publication-finished', 'reserve-published'):
            fields = {'publisher': '101-1', 'token': 'f' * 64, **fields}
        return run([sys.executable, '-B', str(RELEASE), 'delivery', *self.release_args, 'control'],
                   input=json.dumps({'action': action, 'attempt': self.attempt, **fields}))

    def plan(self):
        result = run(self.command, env=self.env)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return json.loads(result.stdout)

    def test_stale_delivery_releases_cleanup_slot(self):
        self.assertEqual(self.delivery('reserve', manifest=self.active).returncode, 0)
        subprocess.check_output(['git', 'update-ref', 'refs/heads/master', self.revisions['8']], cwd=self.source)
        digest = sha256(self.active.encode()).hexdigest()
        stale = run([sys.executable, '-B', str(RELEASE), 'delivery', *self.release_args,
                     'run', self.attempt, digest])
        self.assertEqual(json.loads(stale.stdout)['outcome'], 'stale')
        self.assertEqual([item['id'] for item in self.plan()['candidates']], [99, 89])

    def test_protected_digests_download_after_reviewed_control_deletion(self):
        self.assertEqual(self.delivery('begin-publication').returncode, 0)
        blocked = run(self.command, env=self.env)
        self.assertIn('publication owns the image catalogue', blocked.stdout)
        self.assertEqual(self.delivery('publication-finished',
                                      candidateSha256=sha256(self.active.encode()).hexdigest()).returncode, 0)
        reserved = self.delivery('reserve-published', manifest=self.active)
        self.assertEqual(reserved.returncode, 0, reserved.stderr)
        plan = self.plan()
        self.assertEqual([item['id'] for item in plan['candidates']], [99])
        self.assertFalse(self.deleted)
        api = plan['protected'][REPOSITORY + '/api']
        for descriptor in (self.root, self.nested, self.leaf, self.old_backup, self.recent):
            self.assertIn(descriptor['digest'], api)
        self.assertIn('active', api[json.loads(self.active)['images']['api'].split('@')[1]])
        stale = run([*self.command, '--apply', '--approve', '0' * 64], env=self.env)
        self.assertEqual(stale.returncode, 1)
        self.assertFalse(self.deleted)

        self.finish_delete.set()
        deleted = run([*self.command, '--apply', '--approve', plan['approval']], env=self.env)
        self.assertEqual(deleted.returncode, 0, deleted.stdout + deleted.stderr)
        self.assertEqual(self.deleted, {99})
        self.assertEqual(json.loads(deleted.stdout.splitlines()[-1])['deletedCount'], 1)
        self.assert_downloads(plan['protected'])

    def assert_downloads(self, protected):
        from urllib.error import HTTPError

        self.assertFalse((self.directory / 'registry-delete.json').exists())
        for repository, digests in protected.items():
            for digest in digests:
                kind = 'blobs' if digest in self.blobs else 'manifests'
                with urlopen(self.origin + '/v2/' + repository.removeprefix('ghcr.io/') +
                             f'/{kind}/{digest}', timeout=3) as response:
                    self.assertEqual('sha256:' + sha256(response.read()).hexdigest(), digest)
        with self.assertRaises(HTTPError) as missing:
            urlopen(self.origin + '/v2/kindyakov/anyko/api/manifests/' + self.control['digest'], timeout=3)
        self.assertEqual(missing.exception.code, 404)
        missing.exception.close()

    def test_interrupted_delete_blocks_reservation_and_recovery_until_reconciled(self):
        # Scope this run to the obsolete control by first reserving the valid candidate.
        self.assertEqual(self.delivery('reserve', manifest=self.active).returncode, 0)
        plan = self.plan()
        process = subprocess.Popen([*self.command, '--apply', '--approve', plan['approval']],
                                   env=self.env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            observed = json.loads(process.stdout.readline())
            self.assertEqual(observed['approval'], plan['approval'])
            if not self.in_delete.wait(12):
                process.kill()
                self.fail(process.communicate(timeout=5))
            self.assertIn('another release operation', self.delivery('reserve', manifest=self.active).stderr)
            process.kill()
            process.communicate(timeout=5)
            self.assertIn('registry deletion outcome', self.delivery('begin-publication').stderr)
            blocked = run(self.command, env=self.env)
            self.assertIn('registry deletion outcome', blocked.stdout)
            pin = run([sys.executable, '-B', str(CLI.with_name('recovery.py')), *self.release_args,
                       '--manifest', str(self.directory / 'checkpoint-manifest.json'),
                       '--operator-storage-file', str(self.directory / 'credentials'), 'checkpoint-quiesced',
                       '--encryption-key-ref', 'test-key', '--secrets-ref', 'test-secrets'])
            self.assertEqual((pin.returncode, pin.stderr.strip()), (1, 'Busy'))
        finally:
            if process.poll() is None:
                process.kill()
                process.communicate()
            self.finish_delete.set()
        self.assertTrue(self.committed.wait(3))
        self.assertIn('registry deletion outcome', self.delivery('begin-publication').stderr)

    def test_incomplete_catalog_and_unknown_oci_block_mutation(self):
        del self.archive[ARCHIVE + '/manifest.json']
        blocked = run([*self.command, '--apply', '--approve', '0' * 64], env=self.env)
        self.assertEqual(blocked.returncode, 1)
        self.assertIn('incomplete point', blocked.stdout)
        self.seed_archive()
        del self.documents[self.leaf['digest']]
        blocked = run([*self.command, '--apply', '--approve', '0' * 64], env=self.env)
        self.assertEqual(blocked.returncode, 1)
        self.assertIn('HTTP 404', blocked.stdout)
        self.assertFalse(self.deleted)
