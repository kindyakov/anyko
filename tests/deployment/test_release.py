"""Black-box tests of the operator command. Docker is the external boundary."""

import json
from hashlib import sha256
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import unittest


ROOT = Path(__file__).resolve().parents[2]
RELEASE = 'a' * 40
ROLES = ('postgres', 'redis', 'mineru', 'migrator', 'worker', 'api', 'web')
ATTEMPT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
ATTEMPT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)
        self.manifest = self.directory / 'release.json'
        self.secret_env = self.directory / 'anyko.env'
        self.secret_env.touch(mode=0o600)
        self.bootstrap_env = self.directory / 'bootstrap.env'
        self.bootstrap_env.touch(mode=0o600)
        self.state = self.directory / 'state'
        self.data = {
            'sourceSha': RELEASE,
            'images': {
                role: f'example.invalid/anyko/{role}@sha256:' + str(index) * 64
                for index, role in enumerate(ROLES, 1)
            },
        }
        stub = self.directory / 'engine.py'
        stub.write_text(
            'import json, os, sys\n'
            'from pathlib import Path\n'
            'args = sys.argv[1:]\n'
            'with open(os.environ["DOCKER_CALLS"], "a") as log:\n'
            '    log.write(json.dumps(args) + "\\n")\n'
            'if args[:2] == ["image", "inspect"]:\n'
            '    role = args[-1].split("/")[-1].split("@")[0]\n'
            '    print(json.dumps([{"Os":"linux","Architecture":"amd64","Id":"sha256:"+role,'
            '"Config":{"Env":["PG_MAJOR=18"],"Labels":{"org.opencontainers.image.revision":os.environ.get("SOURCE_SHA","a"*40),"io.anyko.component":role}}}]))\n'
            'if "exec" in args and "postgres" in args: print("postgres (PostgreSQL) 18.6")\n'
            'if "exec" in args and "redis" in args: print("Redis server v=8.10.3")\n'
            'if "exec" in args and "mineru" in args: print("4.2.3")\n'
            'if "config" in args:\n'
            '    print(json.dumps({"services":{'
            'role:{"image":value,"environment":{"APP_ORIGIN":"https://example.invalid","POSTGRES_PASSWORD":"a"*24}} '
            'for role,value in json.loads(Path(os.environ["MANIFEST"]).read_text())["images"].items()}}))\n'
            'if "cp" in args: Path(args[-1]).touch()\n'
            'if "run" in args and os.environ.get("FAIL_SERVICE") in args:\n'
            '    print("Cookie: synthetic-cookie; document=synthetic-pdf", file=sys.stderr)\n'
            '    sys.exit(34)\n'
            'if "run" in args and "smoke" in args: print(json.dumps({'
            '"status":"succeeded","ocrMarker":True,"processorVersion":"mineru-4.2.3+cyrillic-pdf.2"}))\n',
            encoding='utf-8',
        )
        if os.name == 'nt':
            self.docker = self.directory / 'docker.cmd'
            self.docker.write_text(f'@"{sys.executable}" "{stub}" %*\n', encoding='utf-8')
        else:
            self.docker = self.directory / 'docker'
            self.docker.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{stub}" "$@"\n', encoding='utf-8')
            self.docker.chmod(0o700)

    def run_release(self, **overrides):
        self.manifest.write_text(json.dumps(self.data), encoding='utf-8')
        env = {
            **os.environ,
            'DOCKER_CALLS': str(self.directory / 'docker.jsonl'),
            'MANIFEST': str(self.manifest),
            **overrides,
        }
        return subprocess.run(
            [
                sys.executable, '-B', str(ROOT / 'infra/deploy/release.py'),
                str(self.manifest), '--env-file', str(self.secret_env),
                '--bootstrap-env-file', str(self.bootstrap_env),
                '--state-dir', str(self.state), '--docker', str(self.docker),
            ],
            cwd=ROOT, env=env, capture_output=True, text=True, check=False,
        )

    def test_mutable_reference_cannot_reach_docker(self):
        self.data['images']['web'] = 'example.invalid/anyko/web:latest'
        result = self.run_release()
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn('immutable digest', result.stderr)
        self.assertFalse((self.directory / 'docker.jsonl').exists())

    def docker_calls(self):
        return [
            json.loads(line)
            for line in (self.directory / 'docker.jsonl').read_text().splitlines()
        ]

    def test_migrator_failure_holds_startup_and_returns_failed_attempt(self):
        result = self.run_release(FAIL_SERVICE='migrator')
        self.assertNotEqual(result.returncode, 0, result.stdout)
        status = json.loads(result.stdout.splitlines()[-1])
        self.assertEqual((status['stage'], status['outcome']), ('migrate', 'failed'))
        calls = self.docker_calls()
        self.assertTrue(any('run' in call and 'migrator' in call for call in calls))
        self.assertFalse(any('up' in call and 'worker' in call for call in calls))
        self.assertFalse(any('run' in call and 'smoke' in call for call in calls))
        repeat = self.run_release()
        self.assertNotEqual(repeat.returncode, 0, repeat.stdout)
        self.assertEqual(self.docker_calls(), calls)

    def test_failed_release_emits_safe_attempt_and_phase(self):
        result = self.run_release(FAIL_SERVICE='migrator')
        self.assertEqual(result.returncode, 1)
        status = json.loads(result.stdout.splitlines()[-1])
        events = [json.loads(line) for line in result.stderr.splitlines()]
        self.assertEqual(events[-1], {
            'event': 'release_phase', 'service': 'release', 'environment': 'production',
            'release': RELEASE, 'releaseAttempt': status['attempt'], 'phase': 'migrate',
            'outcome': 'failed', 'errorCode': 'DOCKER_COMMAND_FAILED', 'exitCode': 34,
        })
        self.assertTrue(any(event['phase'] == 'migrate' and event['outcome'] == 'running'
                            for event in events))
        self.assertNotIn('synthetic-cookie', result.stderr)
        self.assertNotIn('synthetic-pdf', result.stderr)

    def test_success_is_bound_to_manifest_and_repeat_does_not_migrate(self):
        result = self.run_release()
        self.assertEqual(result.returncode, 0, result.stderr)
        status = json.loads(result.stdout.splitlines()[-1])
        self.assertEqual((status['stage'], status['outcome']), ('smoke', 'succeeded'))
        self.assertEqual(status['sourceSha'], RELEASE)
        self.assertEqual(status['manifestSha256'], sha256(self.manifest.read_bytes()).hexdigest())
        self.assertEqual(status['smoke'], {'processorVersion': 'mineru-4.2.3+cyrillic-pdf.2', 'ocrMarker': True})
        calls = self.docker_calls()
        operations = [
            call[call.index(action) + 1:]
            for call in calls
            for action in ('up', 'run')
            if action in call
        ]
        steps = [tuple(arg for arg in operation if arg in (*ROLES, 'bootstrap', 'smoke')) for operation in operations]
        self.assertEqual(steps, [
            ('postgres', 'redis', 'mineru'), ('migrator',), ('migrator',),
            ('bootstrap',), ('worker',), ('api', 'web'), ('smoke',),
        ])
        repeat = self.run_release()
        self.assertEqual(repeat.returncode, 0, repeat.stderr)
        self.assertEqual(json.loads(repeat.stdout.splitlines()[-1]), status)
        self.assertEqual(self.docker_calls(), calls)

    def test_failed_smoke_can_retry_without_a_second_migration(self):
        failed = self.run_release(FAIL_SERVICE='smoke')
        self.assertNotEqual(failed.returncode, 0, failed.stdout)
        status = json.loads(failed.stdout.splitlines()[-1])
        self.assertEqual((status['stage'], status['outcome']), ('smoke', 'failed'))
        before = len(self.docker_calls())
        retried = self.run_release()
        self.assertEqual(retried.returncode, 0, retried.stderr)
        accepted = json.loads(retried.stdout.splitlines()[-1])
        self.assertEqual(accepted['attempt'], status['attempt'])
        self.assertEqual(accepted['outcome'], 'succeeded')
        subsequent = self.docker_calls()[before:]
        self.assertTrue(any('run' in call and 'smoke' in call for call in subsequent))
        self.assertFalse(any('run' in call and 'migrator' in call for call in subsequent))

    def delivery_command(self, *command):
        return [
            sys.executable, '-B', str(ROOT / 'infra/deploy/release.py'), 'delivery',
            '--state-dir', str(self.state), '--env-file', str(self.secret_env),
            '--bootstrap-env-file', str(self.bootstrap_env), '--docker', str(self.docker),
            *command,
        ]

    def engine_environment(self, **overrides):
        return {
            **os.environ, 'DOCKER_CALLS': str(self.directory / 'docker.jsonl'),
            'MANIFEST': str(self.manifest), **overrides,
        }

    def delivery(self, *command, **overrides):
        return subprocess.run(
            self.delivery_command(*command),
            cwd=ROOT, capture_output=True, text=True, check=False,
            env=self.engine_environment(**overrides),
        )

    def reserve(self, attempt):
        self.manifest.write_text(json.dumps(self.data), encoding='utf-8')
        digest = sha256(self.manifest.read_bytes()).hexdigest()
        return self.delivery('reserve', attempt, str(self.manifest)), digest

    def receipt(self, result, code=0):
        self.assertEqual(result.returncode, code, result.stderr)
        return json.loads(result.stdout.splitlines()[-1])

    def test_lost_signal_and_reply_reuse_reservation_and_block_promotion(self):
        reserved, digest = self.reserve(ATTEMPT_A)
        self.assertEqual(self.receipt(reserved)['outcome'], 'reserved')
        duplicate, _ = self.reserve(ATTEMPT_A)
        self.assertEqual(self.receipt(duplicate), self.receipt(reserved))
        blocked, _ = self.reserve(ATTEMPT_B)
        self.assertNotEqual(blocked.returncode, 0)
        self.assertFalse((self.directory / 'docker.jsonl').exists())

        self.delivery('run', ATTEMPT_A, digest)  # The operator lost this response.
        actual = self.receipt(self.delivery('status', ATTEMPT_A, digest))
        self.assertEqual((actual['attempt'], actual['stage'], actual['outcome']),
                         (ATTEMPT_A, 'smoke', 'succeeded'))
        before = self.docker_calls()
        self.assertEqual(self.receipt(self.delivery('run', ATTEMPT_A, digest)), actual)
        self.assertEqual(self.docker_calls(), before)
        self.data['sourceSha'] = 'b' * 40
        blocked, _ = self.reserve(ATTEMPT_B)
        self.assertNotEqual(blocked.returncode, 0)
        self.receipt(self.delivery('reconcile', ATTEMPT_A, digest))
        next_release, _ = self.reserve(ATTEMPT_B)
        self.assertEqual(self.receipt(next_release)['attempt'], ATTEMPT_B)

    def await_status(self, attempt, digest, outcome):
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            status = self.receipt(self.delivery('status', attempt, digest))
            if status['outcome'] == outcome:
                return status
            time.sleep(0.1)
        self.fail(f'delivery never reached {outcome}: {status}')

    @unittest.skipUnless(os.name == 'posix', 'Dokploy intake runs on Linux')
    def test_delayed_and_duplicate_intake_cannot_run_a_cancelled_or_reconciled_attempt(self):
        reserved, digest_a = self.reserve(ATTEMPT_A)
        self.receipt(reserved)
        cancelled = self.receipt(self.delivery('cancel', ATTEMPT_A, digest_a))
        self.assertEqual(cancelled['outcome'], 'cancelled')
        self.receipt(self.delivery('reconcile', ATTEMPT_A, digest_a))

        self.data['sourceSha'] = 'b' * 40
        reserved, digest_b = self.reserve(ATTEMPT_B)
        self.receipt(reserved)
        self.assertNotEqual(digest_a, digest_b)
        path = self.directory / 'intake.sock'
        server = subprocess.Popen(
            self.delivery_command('serve', str(path)), cwd=ROOT,
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            env=self.engine_environment(SOURCE_SHA='b' * 40),
        )

        def stop_server():
            server.terminate()
            server.wait(timeout=5)

        self.addCleanup(stop_server)
        deadline = time.monotonic() + 5
        while not path.exists() and time.monotonic() < deadline and server.poll() is None:
            time.sleep(0.02)
        self.assertTrue(path.is_socket())
        signal_file = self.directory / 'signal.json'

        def intake(attempt, digest):
            signal_file.write_text(json.dumps({'attempt': attempt, 'manifestSha256': digest}))
            return subprocess.run(
                [sys.executable, str(ROOT / 'infra/deploy/intake.py'), str(signal_file), str(path)],
                capture_output=True, text=True, check=False,
            )

        stale = intake(ATTEMPT_A, digest_a)
        self.assertNotEqual(stale.returncode, 0)
        self.assertNotEqual(self.delivery('run', ATTEMPT_A, digest_a).returncode, 0)
        self.assertEqual(self.receipt(self.delivery('status', ATTEMPT_B, digest_b))['outcome'], 'reserved')
        self.assertFalse((self.directory / 'docker.jsonl').exists())
        self.assertNotEqual(intake(ATTEMPT_B, digest_a).returncode, 0)

        with socket.socket(socket.AF_UNIX) as connection:
            connection.connect(str(path))
            connection.sendall(json.dumps({'attempt': ATTEMPT_B, 'manifestSha256': digest_b}).encode() + b'\n')
        # This client disconnected before reading its receipt.
        receipt = self.receipt(intake(ATTEMPT_B, digest_b))
        self.assertEqual(receipt, {'received': True, 'attempt': ATTEMPT_B, 'manifestSha256': digest_b})
        status = self.await_status(ATTEMPT_B, digest_b, 'succeeded')
        self.assertEqual(status['stage'], 'smoke')
        calls = self.docker_calls()
        self.assertEqual(sum(call[-1] == 'migrator' and 'run' in call for call in calls), 1)
        self.receipt(self.delivery('reconcile', ATTEMPT_B, digest_b))
        self.assertNotEqual(intake(ATTEMPT_B, digest_b).returncode, 0)
        self.assertNotEqual(intake(ATTEMPT_A, digest_a).returncode, 0)
        self.assertEqual(self.docker_calls(), calls)

    def test_migration_and_smoke_failure_are_executor_results(self):
        reserved, digest = self.reserve(ATTEMPT_A)
        self.receipt(reserved)
        self.receipt(self.delivery('run', ATTEMPT_A, digest, FAIL_SERVICE='migrator'), code=1)
        actual = self.receipt(self.delivery('status', ATTEMPT_A, digest))
        self.assertEqual((actual['stage'], actual['outcome'], actual['migrated']), ('migrate', 'failed', False))
        self.assertNotEqual(self.delivery('reconcile', ATTEMPT_A, digest).returncode, 0)
        calls = self.docker_calls()
        self.assertNotEqual(self.delivery('run', ATTEMPT_A, digest).returncode, 0)
        self.assertEqual(self.docker_calls(), calls)
        self.receipt(self.delivery('cancel', ATTEMPT_A, digest))
        self.receipt(self.delivery('reconcile', ATTEMPT_A, digest))

        self.data['sourceSha'] = 'b' * 40
        reserved, digest = self.reserve(ATTEMPT_B)
        self.receipt(reserved)
        self.receipt(self.delivery('run', ATTEMPT_B, digest, SOURCE_SHA='b' * 40, FAIL_SERVICE='smoke'), code=1)
        actual = self.receipt(self.delivery('status', ATTEMPT_B, digest))
        self.assertEqual((actual['stage'], actual['outcome'], actual['migrated']), ('smoke', 'failed', True))
        self.assertNotEqual(self.delivery('reconcile', ATTEMPT_B, digest).returncode, 0)
        before = len(self.docker_calls())
        actual = self.receipt(self.delivery('run', ATTEMPT_B, digest, SOURCE_SHA='b' * 40))
        self.assertEqual((actual['attempt'], actual['outcome']), (ATTEMPT_B, 'succeeded'))
        self.assertFalse(any('run' in call and 'migrator' in call for call in self.docker_calls()[before:]))
