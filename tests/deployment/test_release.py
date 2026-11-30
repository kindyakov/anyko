"""Black-box tests of the operator command. Docker is the external boundary."""

import json
from hashlib import sha256
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
RELEASE = 'a' * 40
ROLES = ('postgres', 'redis', 'mineru', 'migrator', 'worker', 'api', 'web')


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
            '"Config":{"Env":["PG_MAJOR=18"],"Labels":{"org.opencontainers.image.revision":"a"*40,"io.anyko.component":role}}}]))\n'
            'if "exec" in args and "postgres" in args: print("postgres (PostgreSQL) 18.6")\n'
            'if "exec" in args and "redis" in args: print("Redis server v=8.10.3")\n'
            'if "exec" in args and "mineru" in args: print("4.2.3")\n'
            'if "config" in args:\n'
            '    print(json.dumps({"services":{'
            'role:{"image":value,"environment":{"APP_ORIGIN":"https://example.invalid","POSTGRES_PASSWORD":"a"*24}} '
            'for role,value in json.loads(Path(os.environ["MANIFEST"]).read_text())["images"].items()}}))\n'
            'if "cp" in args: Path(args[-1]).touch()\n'
            'if "run" in args and os.environ.get("FAIL_SERVICE") in args: sys.exit(34)\n'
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
                sys.executable, str(ROOT / 'infra/deploy/release.py'),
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
