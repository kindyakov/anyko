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
        self.compatibility_proof = self.directory / 'compatibility.json'
        self.source = self.directory / 'source'
        self.source.mkdir()
        self.git('init', '--initial-branch=master')
        self.release_a = self.commit_source('A')
        self.release_b = self.commit_source('B')
        self.upstream = self.directory / 'upstream'
        self.git('clone', '--no-local', '.', str(self.upstream))
        self.git('reset', '--hard', self.release_a)
        self.git('-C', str(self.upstream), 'reset', '--hard', self.release_a)
        self.git('remote', 'add', 'origin', str(self.upstream))
        self.data = {
            'sourceSha': self.release_a,
            'images': {
                role: f'example.invalid/anyko/{role}@sha256:' + str(index) * 64
                for index, role in enumerate(ROLES, 1)
            },
        }
        stub = self.directory / 'engine.py'
        stub.write_text(
            'import json, os, sys\n'
            'import signal\n'
            'from pathlib import Path\n'
            'args = sys.argv[1:]\n'
            'if args[0] in ("state", "open", "close"):\n'
            '    marker = Path(os.environ["INGRESS_MARKER"])\n'
            '    if args[0] == "state":\n'
            '        if marker.exists() and marker.stat().st_size: print(marker.read_text())\n'
            '        else:\n'
            '            state = "open" if marker.exists() else "technical"\n'
            '            print(json.dumps({"web":state,"api":os.environ.get("INGRESS_API",state)}))\n'
            '    elif args[0] == "close":\n'
            '        if os.environ.get("FAIL_CLOSE"): sys.exit(35)\n'
            '        marker.unlink(missing_ok=True)\n'
            '    else:\n'
            '        if os.environ.get("FAIL_BEFORE_OPEN"): sys.exit(33)\n'
            '        partial = os.environ.get("OPEN_ONLY")\n'
            '        if partial:\n'
            '            marker.write_text(json.dumps({route: "open" if route == partial else "technical" for route in ("web","api")}))\n'
            '            sys.exit(36)\n'
            '        marker.touch()\n'
            '        if os.environ.get("FAIL_AFTER_OPEN"): sys.exit(34)\n'
            '    sys.exit(0)\n'
            'with open(os.environ["DOCKER_CALLS"], "a") as log:\n'
            '    log.write(json.dumps(args) + "\\n")\n'
            'if os.environ.get("DOCKER_WRITERS"):\n'
            '    writers_path = Path(os.environ["DOCKER_WRITERS"])\n'
            '    writers = json.loads(writers_path.read_text())\n'
            '    if args[:2] == ["ps", "-q"]:\n'
            '        role = args[-1].split("=")[-1]\n'
            '        print(writers.get(role, "")); sys.exit(0)\n'
            '    if args[0] == "stop":\n'
            '        writers_path.write_text(json.dumps({role: container for role, container in writers.items() if container not in args[1:]}))\n'
            '        sys.exit(0)\n'
            'if args[:2] == ["image", "inspect"]:\n'
            '    role = args[-1].split("/")[-1].split("@")[0]\n'
            '    print(json.dumps([{"Os":"linux","Architecture":"amd64","Id":"sha256:"+role,'
            '"Config":{"Env":["PG_MAJOR=18"],"Labels":{"org.opencontainers.image.revision":'
            '(os.environ["SOURCE_B"] if args[-1].endswith("8"*64) else os.environ["SOURCE_SHA"]),'
            '"io.anyko.component":role}}}]))\n'
            'if "exec" in args and "postgres" in args: print("postgres (PostgreSQL) 18.6")\n'
            'if "exec" in args and "redis" in args: print("Redis server v=8.10.3")\n'
            'if "exec" in args and "mineru" in args: print("4.2.3")\n'
            'if "config" in args:\n'
            '    print(json.dumps({"services":{'
            'role:{"image":value,"environment":{"APP_ORIGIN":"https://example.invalid","POSTGRES_PASSWORD":"a"*24}} '
            'for role in ("postgres","redis","mineru","migrator","worker","api","web") '
            'for value in [os.environ["ANYKO_"+role.upper()+"_IMAGE"]]}}))\n'
            'if "pull" in args and os.environ.get("OBSERVED_MUTATION"):\n'
            '    receipt = Path(os.environ["MUTATION_RECEIPT"])\n'
            '    Path(os.environ["OBSERVED_MUTATION"]).write_bytes(receipt.read_bytes() if receipt.exists() else b"missing")\n'
            'if "pull" in args and args[:1] == ["compose"] and "--policy" in args and os.environ.get("OFFLINE"): sys.exit(24)\n'
            'if "pull" in args and os.environ.get("HANG_PULL"):\n'
            '    if os.environ.get("HUNG_PID"): Path(os.environ["HUNG_PID"]).write_text(str(os.getpid()))\n'
            '    signal.signal(signal.SIGTERM, signal.SIG_IGN)\n'
            '    __import__("time").sleep(20)\n'
            'if "cp" in args: Path(args[-1]).touch()\n'
            'if "run" in args and os.environ.get("FAIL_SERVICE") in args:\n'
            '    print("Cookie: synthetic-cookie; document=synthetic-pdf", file=sys.stderr)\n'
            '    sys.exit(34)\n'
            'if "run" in args and "migrator" in args and "--name" in args and os.environ.get("HUNG_MIGRATOR"):\n'
            '    Path(os.environ["HUNG_MIGRATOR"]).write_text(str(os.getpid()))\n'
            '    __import__("time").sleep(20)\n'
            'if args[:2] == ["container", "inspect"] and (os.environ.get("MIGRATION_EXIT") or os.environ.get("FAIL_SERVICE") == "migrator"):\n'
            '    attempt = args[-1].removeprefix("anyko-migration-")\n'
            '    print(json.dumps([{"Config":{"Image":os.environ["ANYKO_MIGRATOR_IMAGE"],'
            '"Labels":{"com.docker.compose.project":"anyko","com.docker.compose.service":"migrator",'
            '"io.anyko.release-attempt":attempt}},"State":{"Status":"exited",'
            '"ExitCode":int(os.environ.get("MIGRATION_EXIT", "34")),"OOMKilled":False,"Error":""}}]))\n'
            'if "run" in args and "smoke" in args and os.environ.get("SMOKE_EXIT"):\n'
            '    sys.exit(1)\n'
            'if args[:2] == ["container", "inspect"] and "-smoke-" in args[-1] and os.environ.get("SMOKE_TERMINAL"):\n'
            '    attempt = args[-1].split("-smoke-", 1)[1][:36]\n'
            '    if os.environ["SMOKE_TERMINAL"] == "mismatch": attempt = "wrong-attempt"\n'
            '    print(json.dumps([{"Name":"/"+args[-1],"Config":{"Image":os.environ["ANYKO_MIGRATOR_IMAGE"],'
            '"Labels":{"com.docker.compose.project":"anyko","com.docker.compose.service":"smoke",'
            '"io.anyko.release-attempt":attempt}},"State":{"Status":"exited",'
            '"ExitCode":0 if os.environ["SMOKE_TERMINAL"] == "zero" else 1,"OOMKilled":False,"Error":""}}]))\n'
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

    def git(self, *args):
        return subprocess.check_output(['git', *args], cwd=self.source, text=True).strip()

    def commit_source(self, name):
        self.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
                 'commit', '--allow-empty', '-m', name)
        return self.git('rev-parse', 'HEAD')

    def select_update(self):
        self.git('-C', str(self.upstream), 'update-ref', 'refs/heads/master', self.release_b)
        self.data['sourceSha'] = self.release_b

    def test_reserve_refreshes_authoritative_master_when_local_head_is_old(self):
        self.select_update()
        self.assertEqual(self.git('rev-parse', 'master'), self.release_a)
        reserved, _ = self.reserve(ATTEMPT_B)
        self.assertEqual(self.receipt(reserved)['sourceSha'], self.release_b)

    def run_release(self, **overrides):
        self.manifest.write_text(json.dumps(self.data), encoding='utf-8')
        env = self.engine_environment(**overrides)
        return subprocess.run(
            [
                sys.executable, '-B', str(ROOT / 'infra/deploy/release.py'),
                str(self.manifest), '--env-file', str(self.secret_env),
                '--bootstrap-env-file', str(self.bootstrap_env),
                '--state-dir', str(self.state), '--docker', str(self.docker),
                '--source-repository', str(self.source),
                '--ingress-command', str(self.docker),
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
        self.assertEqual([call[:2] for call in self.docker_calls()[len(calls):]],
                         [['container', 'inspect']])

    def test_failed_release_emits_safe_attempt_and_phase(self):
        result = self.run_release(FAIL_SERVICE='migrator')
        self.assertEqual(result.returncode, 1)
        status = json.loads(result.stdout.splitlines()[-1])
        events = [json.loads(line) for line in result.stderr.splitlines()]
        self.assertEqual(events[-1], {
            'event': 'release_phase', 'service': 'release', 'environment': 'production',
            'release': self.release_a, 'releaseAttempt': status['attempt'], 'phase': 'migrate',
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
        self.assertEqual(status['sourceSha'], self.release_a)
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
        self.assertEqual((status['stage'], status['outcome']), ('smoke', 'unknown'))
        blocked = self.run_release()
        self.assertIn('external command outcome', blocked.stderr)
        self.receipt(self.inspect_external(status['attempt'], status['manifestSha256'],
                                           'fixture: synthetic smoke writes inspected', SMOKE_TERMINAL='zero'))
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
            '--source-repository', str(self.source),
            '--ingress-command', str(self.docker),
            '--compatibility-proof', str(self.compatibility_proof),
            '--bootstrap-env-file', str(self.bootstrap_env), '--docker', str(self.docker),
            *command,
        ]

    def inspect_external(self, attempt, digest, evidence='fixture: terminal result inspected', **overrides):
        receipt = json.loads((self.state / 'external-command.json').read_bytes())
        return self.delivery('reconcile-external', attempt, digest, '--operation-id',
                             receipt['operationId'], '--terminal-evidence', evidence, **overrides)

    def engine_environment(self, **overrides):
        return {
            **os.environ, 'SOURCE_SHA': self.release_a, 'SOURCE_B': self.release_b,
            'DOCKER_CALLS': str(self.directory / 'docker.jsonl'),
            'INGRESS_MARKER': str(self.directory / 'public'),
            'MANIFEST': str(self.manifest), **overrides,
            'ANYKO_MIGRATOR_IMAGE': self.data['images']['migrator'],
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

    def control(self, action, attempt, **fields):
        return subprocess.run(
            self.delivery_command('control'), cwd=ROOT, capture_output=True,
            input=json.dumps({'action': action, 'attempt': attempt, **fields}),
            text=True, check=False, env=self.engine_environment(),
        )

    def receipt(self, result, code=0):
        self.assertEqual(result.returncode, code, result.stderr)
        return json.loads(result.stdout.splitlines()[-1])

    def reserve_update(self, compatible, *, reserve=True):
        reserved, prior = self.reserve(ATTEMPT_A)
        prior_manifest = self.manifest.read_text()
        self.receipt(reserved)
        self.receipt(self.delivery('run', ATTEMPT_A, prior))
        self.receipt(self.delivery('activate-first', ATTEMPT_A, prior, '--acceptance-evidence', 'fixture'))
        self.receipt(self.delivery('reconcile', ATTEMPT_A, prior))
        self.select_update()
        for role in ('mineru', 'migrator', 'worker', 'api', 'web'):
            self.data['images'][role] = f'example.invalid/anyko/{role}@sha256:' + '8' * 64
        self.data.update(infrastructure={'postgres': '18.6', 'redis': '8.10.3'},
                         rollbackCompatibility={'verifiedAgainst': prior} if compatible else 'unverified')
        if compatible:
            unverified = {**self.data, 'rollbackCompatibility': 'unverified'}
            self.compatibility_proof.touch(mode=0o600)
            self.compatibility_proof.write_text(json.dumps({
                'candidateManifestSha256': sha256((json.dumps(unverified, indent=2) + '\n').encode()).hexdigest(),
                'previousManifest': prior_manifest, 'approval': 'fixture',
            }))
        if reserve:
            return self.reserve(ATTEMPT_B)

    def test_compatibility_rejects_substituted_candidate_and_stale_predecessor(self):
        self.reserve_update(compatible=True, reserve=False)
        approved = dict(self.data['images'])
        self.data['images']['web'] = 'example.invalid/anyko/web@sha256:' + '9' * 64
        substituted, _ = self.reserve(ATTEMPT_B)
        self.assertIn('exact candidate', substituted.stderr)
        self.data['images'] = approved
        original = self.data['rollbackCompatibility']
        self.data['rollbackCompatibility'] = {'verifiedAgainst': '0' * 64}
        stale, _ = self.reserve(ATTEMPT_B)
        self.assertIn('current accepted predecessor', stale.stderr)
        self.data['rollbackCompatibility'] = original
        self.receipt(self.reserve(ATTEMPT_B)[0])

    def test_pull_failure_preserves_accepted_release_and_can_retry(self):
        reserved, digest = self.reserve_update(compatible=True)
        self.receipt(reserved)
        before = len(self.docker_calls())
        failed = self.receipt(self.delivery('run', ATTEMPT_B, digest, OFFLINE='1'), 1)
        self.assertEqual((failed['stage'], failed['outcome']), ('pull', 'unknown'))
        self.assertFalse(any(set(call) & {'up', 'stop', 'run', 'rm'} for call in self.docker_calls()[before:]))
        self.assertIn('external command outcome', self.delivery('run', ATTEMPT_B, digest).stderr)
        self.receipt(self.inspect_external(ATTEMPT_B, digest, 'fixture: engine confirms no pull remains'))
        self.assertEqual(self.receipt(self.delivery('run', ATTEMPT_B, digest))['outcome'], 'succeeded')

    def test_upgrade_with_rotated_smoke_credentials_does_not_bootstrap(self):
        reserved, digest = self.reserve_update(compatible=True)
        self.receipt(reserved)
        before = len(self.docker_calls())
        self.bootstrap_env.unlink()
        smoke_env = self.directory / 'smoke.env'
        smoke_env.touch(mode=0o600)
        result = subprocess.run(
            self.delivery_command('--smoke-env-file', str(smoke_env), 'run', ATTEMPT_B, digest),
            cwd=ROOT, capture_output=True, text=True, check=False, env=self.engine_environment(),
        )
        self.assertEqual(self.receipt(result)['outcome'], 'succeeded')
        commands = self.docker_calls()[before:]
        self.assertTrue(any('run' in call and 'smoke' in call for call in commands))
        self.assertFalse(any('run' in call and 'bootstrap' in call for call in commands))

    def test_first_release_rejects_mixed_routes_before_mutation(self):
        result = self.receipt(self.run_release(INGRESS_API='open'), 1)
        self.assertEqual((result['stage'], result['outcome']), ('preflight', 'failed'))
        self.assertFalse(any(set(call) & {'pull', 'up', 'stop', 'run', 'rm'} for call in self.docker_calls()))

    def test_first_activation_reconciles_errors_on_both_sides_of_open(self):
        reserved, digest = self.reserve(ATTEMPT_A)
        self.receipt(reserved)
        self.receipt(self.delivery('run', ATTEMPT_A, digest))
        command = ('activate-first', ATTEMPT_A, digest, '--acceptance-evidence', 'fixture')
        public = self.directory / 'public'
        self.assertFalse(public.exists())
        self.assertNotEqual(self.delivery(*command, FAIL_BEFORE_OPEN='1').returncode, 0)
        self.assertFalse(public.exists())
        self.assertEqual(self.receipt(self.delivery(*command, FAIL_AFTER_OPEN='1'))['phase'], 'open')
        self.assertTrue(public.exists())
        self.assertEqual(self.receipt(self.delivery(*command, FAIL_BEFORE_OPEN='1'))['phase'], 'open')

    def test_partial_open_and_interrupted_activation_restrict_both_routes_before_retry(self):
        reserved, digest = self.reserve(ATTEMPT_A)
        self.receipt(reserved)
        self.receipt(self.delivery('run', ATTEMPT_A, digest))
        command = ('activate-first', ATTEMPT_A, digest, '--acceptance-evidence', 'fixture')
        public = self.directory / 'public'
        for route in ('api', 'web'):
            with self.subTest(route=route):
                self.assertNotEqual(self.delivery(*command, OPEN_ONLY=route).returncode, 0)
                self.assertFalse(public.exists())
                accepted = json.loads((self.state / 'accepted.json').read_bytes())
                self.assertEqual(accepted['gate']['phase'], 'authorized')
                self.assertFalse((self.state / 'external-command.json').exists())
        # An interrupted authorized open left only the API route public.
        public.write_text(json.dumps({'api': 'open', 'web': 'technical'}))
        self.assertNotEqual(self.delivery(*command).returncode, 0)
        self.assertFalse(public.exists())
        # The same interrupted state with the new durable receipt first requires
        # operator confirmation that the old control-plane mutation has stopped.
        public.write_text(json.dumps({'api': 'technical', 'web': 'open'}))
        (self.state / 'external-command.json').write_text(json.dumps({
            'project': 'anyko', 'attempt': ATTEMPT_A, 'manifestSha256': digest,
            'operation': 'gate-open', 'operationId': ATTEMPT_B, 'outcome': 'in-flight',
        }))
        self.assertIn('external command outcome', self.delivery(*command).stderr)
        self.receipt(self.inspect_external(ATTEMPT_A, digest, 'fixture: gate adapter has finished'))
        self.assertFalse(public.exists())
        self.assertEqual(self.receipt(self.delivery(*command))['phase'], 'open')

    def test_unconfirmed_restriction_preserves_gate_receipt_and_checks_writers(self):
        reserved, digest = self.reserve(ATTEMPT_A)
        self.receipt(reserved)
        self.receipt(self.delivery('run', ATTEMPT_A, digest))
        command = ('activate-first', ATTEMPT_A, digest, '--acceptance-evidence', 'fixture')
        before = len(self.docker_calls())
        writers = self.directory / 'writers.json'
        writers.write_text(json.dumps({'web': 'a' * 12, 'api': 'b' * 12,
                                       'worker': 'c' * 12, 'postgres': 'd' * 12}))
        self.assertNotEqual(self.delivery(*command, OPEN_ONLY='api', FAIL_CLOSE='1',
                                          DOCKER_WRITERS=str(writers)).returncode, 0)
        self.assertIn('external command outcome', self.delivery(*command).stderr)
        self.assertEqual(json.loads((self.state / 'external-command.json').read_bytes())['operation'], 'gate-open')
        self.assertEqual(len([call for call in self.docker_calls()[before:] if call[:2] == ['ps', '-q']]), 6)
        self.assertEqual(json.loads(writers.read_bytes()), {'postgres': 'd' * 12})

    def test_maintenance_activation_preserves_selected_release_across_failed_open(self):
        reserved, digest = self.reserve_update(compatible=False)
        self.receipt(reserved)
        public = self.directory / 'public'
        public.unlink()
        (self.state / f'{ATTEMPT_B}.json').write_text(json.dumps({
            'attempt': ATTEMPT_B, 'manifestSha256': digest, 'project': 'anyko',
            'sourceSha': self.release_b, 'outcome': 'running', 'stage': 'smoke',
            'migrated': True, 'catalogPublished': True, 'imagesReady': True,
            'switchStarted': True, 'smokeAccepted': True, 'maintenance': True,
            'recoveryPoint': ATTEMPT_B, 'versions': {},
            'smoke': {'ocrMarker': True, 'processorVersion': 'fixture'},
        }))
        command = ('--maintenance-command', str(self.docker),
                   '--operator-storage-file', str(self.secret_env),
                   '--encryption-key-ref', 'fixture-key', '--secrets-ref', 'fixture-secret',
                   'run', ATTEMPT_B, digest)
        result = self.receipt(self.delivery(*command, OPEN_ONLY='web'), 1)
        accepted = json.loads((self.state / 'accepted.json').read_bytes())
        self.assertEqual(sha256(accepted['current'].encode()).hexdigest(), digest)
        self.assertEqual(accepted['gate']['phase'], 'authorized')
        self.assertTrue(result['activationAuthorized'])
        self.assertFalse(public.exists())
        self.assertEqual(self.receipt(self.delivery(*command, FAIL_AFTER_OPEN='1'))['outcome'], 'succeeded')
        self.assertEqual(json.loads((self.state / 'accepted.json').read_bytes())['gate']['phase'], 'open')

    def test_command_timeout_fences_project_until_inspected(self):
        reserved, digest = self.reserve(ATTEMPT_A)
        self.receipt(reserved)
        run = ('--command-timeout', '2', 'run', ATTEMPT_A, digest)
        started = time.monotonic()
        self.assertEqual(self.receipt(self.delivery(*run, HANG_PULL='1'), 1)['outcome'], 'unknown')
        self.assertLess(time.monotonic() - started, 12)
        before = self.docker_calls()
        self.assertIn('external command outcome', self.delivery(*run).stderr)
        self.assertIn('external command outcome', self.delivery('cancel', ATTEMPT_A, digest).stderr)
        self.assertEqual(self.docker_calls(), before)
        inspect = ('reconcile-external', ATTEMPT_A)
        self.assertNotEqual(self.inspect_external(ATTEMPT_A, '0' * 64).returncode, 0)
        self.assertIn('exact current operation ID', self.delivery(*inspect, digest, '--operation-id', ATTEMPT_B,
                                                                 '--terminal-evidence', 'fixture').stderr)
        self.receipt(self.inspect_external(ATTEMPT_A, digest, 'fixture: daemon finished'))
        self.assertEqual(self.receipt(self.delivery(*run))['outcome'], 'succeeded')

    def test_docker_observes_durable_receipt_before_an_unconfirmed_mutation(self):
        reserved, digest = self.reserve(ATTEMPT_A)
        self.receipt(reserved)
        observed = self.directory / 'observed-mutation'
        receipt = self.state / 'external-command.json'
        failed = self.receipt(self.delivery('run', ATTEMPT_A, digest, OFFLINE='1',
                                           MUTATION_RECEIPT=str(receipt), OBSERVED_MUTATION=str(observed)), 1)
        self.assertEqual(failed['outcome'], 'unknown')
        recorded = json.loads(observed.read_bytes())
        self.assertRegex(recorded.pop('operationId'), r'^[a-f0-9-]{36}$')
        self.assertEqual(recorded, {
            'project': 'anyko', 'attempt': ATTEMPT_A, 'manifestSha256': digest,
            'operation': 'pull:pull', 'outcome': 'in-flight',
        })
        self.assertEqual(receipt.read_bytes(), observed.read_bytes())
        calls = self.docker_calls()
        self.assertIn('external command outcome', self.delivery('run', ATTEMPT_A, digest).stderr)
        self.assertEqual(self.docker_calls(), calls)

    def test_failed_acceptance_rolls_back_locally_and_signal_is_terminal(self):
        reserved, digest = self.reserve_update(compatible=True)
        self.receipt(reserved)
        before = len(self.docker_calls())
        result = self.receipt(self.delivery('run', ATTEMPT_B, digest, SMOKE_EXIT='1', SMOKE_TERMINAL='exact'), 1)
        self.assertEqual((result['outcome'], result['activeSourceSha']), ('rolled_back', self.release_a))
        self.assertEqual(result['smokeExitCode'], 1)
        calls = self.docker_calls()[before:]
        smoke = next(index for index, call in enumerate(calls) if 'run' in call and 'smoke' in call)
        self.assertNotIn('--rm', calls[smoke])
        container = calls[smoke][calls[smoke].index('--name') + 1]
        self.assertEqual(calls[smoke + 1], ['container', 'inspect', container])
        rollback = calls[smoke + 1:]
        self.assertTrue(any('up' in call and 'web' in call and 'never' in call for call in rollback))
        self.assertTrue(any('image' in call and call[-1].endswith('7' * 64) for call in rollback))
        self.assertFalse(any('pull' in call or 'run' in call for call in rollback))
        self.receipt(self.delivery('run', ATTEMPT_B, digest), 1)
        self.assertEqual(self.docker_calls()[before:], calls)
        self.assertFalse(self.receipt(self.delivery('reconcile', ATTEMPT_B, digest))['pending'])

    def test_nonzero_smoke_with_mismatched_identity_stays_fenced(self):
        reserved, digest = self.reserve_update(compatible=True)
        self.receipt(reserved)
        result = self.receipt(self.delivery('run', ATTEMPT_B, digest, SMOKE_EXIT='1', SMOKE_TERMINAL='mismatch'), 1)
        self.assertEqual((result['stage'], result['outcome']), ('smoke', 'unknown'))
        self.assertNotIn('smokeExitCode', result)
        calls = self.docker_calls()
        self.assertEqual(calls[-1], ['container', 'inspect', result['smokeContainer']])
        self.assertIn('external command outcome', self.delivery('run', ATTEMPT_B, digest).stderr)
        self.assertEqual(self.docker_calls(), calls)

    def test_smoke_with_lost_terminal_evidence_can_resume_rollback_without_rerunning(self):
        reserved, digest = self.reserve_update(compatible=True)
        self.receipt(reserved)
        unknown = self.receipt(self.delivery('run', ATTEMPT_B, digest, SMOKE_EXIT='1'), 1)
        self.assertEqual((unknown['stage'], unknown['outcome']), ('smoke', 'unknown'))
        marker = self.state / 'external-command.json'
        recorded = marker.read_bytes()
        blocked = self.inspect_external(ATTEMPT_B, digest, 'fixture: client has exited')
        self.assertNotEqual(blocked.returncode, 0)
        self.assertIn('terminal read-back', blocked.stderr)
        self.assertEqual(marker.read_bytes(), recorded)
        self.assertEqual(self.receipt(self.delivery('status', ATTEMPT_B, digest)), unknown)
        before = self.docker_calls()
        self.assertIn('external command outcome', self.delivery('run', ATTEMPT_B, digest).stderr)
        self.assertEqual(self.docker_calls(), before)
        self.receipt(self.inspect_external(ATTEMPT_B, digest, 'fixture: smoke operation inspected',
                                           SMOKE_TERMINAL='exact'))
        self.assertEqual(self.docker_calls()[-1], ['container', 'inspect', unknown['smokeContainer']])
        before = len(self.docker_calls())
        result = self.receipt(self.delivery('run', ATTEMPT_B, digest, OFFLINE='1'), 1)
        self.assertEqual((result['outcome'], result['activeSourceSha'], result['smokeExitCode']),
                         ('rolled_back', self.release_a, 1))
        calls = self.docker_calls()[before:]
        self.assertFalse(any('pull' in call or 'run' in call for call in calls))

    def test_unverified_upgrade_requires_maintenance_before_any_mutation(self):
        reserved, digest = self.reserve_update(compatible=False)
        self.receipt(reserved)
        before = len(self.docker_calls())
        result = self.receipt(self.delivery('run', ATTEMPT_B, digest), 1)
        self.assertEqual((result['stage'], result['outcome']), ('maintenance', 'failed'))
        self.assertFalse(any(set(call) & {'up', 'stop', 'run', 'rm'} for call in self.docker_calls()[before:]))

    @unittest.skipUnless(os.name == 'posix', 'maintenance command is a Linux executable')
    def test_failed_hold_leaves_persistent_maintenance_and_blocks_migration(self):
        reserved, digest = self.reserve_update(compatible=False)
        self.receipt(reserved)
        command = self.directory / 'fence'
        command.write_text(
            '#!/bin/sh\n'
            'case "$1" in\n'
            '  close) touch "$FENCE_MARKER" ;;\n'
            '  check) test -f "$FENCE_MARKER" ;;\n'
            '  hold) exit 32 ;;\n'
            '  open) rm "$FENCE_MARKER" ;;\n'
            'esac\n', encoding='utf-8',
        )
        command.chmod(0o700)
        marker = self.directory / 'fenced'
        before = len(self.docker_calls())
        result = self.receipt(self.delivery(
            '--maintenance-command', str(command), '--operator-storage-file', str(self.secret_env),
            '--encryption-key-ref', 'key-v1', '--secrets-ref', 'secret-v1',
            'run', ATTEMPT_B, digest, FENCE_MARKER=str(marker),
        ), 1)
        self.assertEqual((result['stage'], result['outcome'], result['maintenance']),
                         ('maintenance', 'unknown', True))
        self.assertTrue(marker.exists())
        calls = self.docker_calls()[before:]
        self.assertTrue(any('stop' in call and {'api', 'web', 'worker'} <= set(call) for call in calls))
        self.assertFalse(any('run' in call or 'up' in call for call in calls))
        self.assertNotEqual(self.delivery('cancel', ATTEMPT_B, digest, '--after-inspection').returncode, 0)
        self.assertEqual(self.receipt(self.delivery('status', ATTEMPT_B, digest)), result)

    @unittest.skipUnless(os.name == 'posix', 'requires SIGKILL')
    def test_interrupted_migration_reconciles_container_without_rerunning(self):
        reserved, digest = self.reserve(ATTEMPT_A)
        self.receipt(reserved)
        marker = self.directory / 'migration-pid'
        with subprocess.Popen(
            self.delivery_command('--command-timeout', '3', 'run', ATTEMPT_A, digest),
            env=self.engine_environment(HUNG_MIGRATOR=str(marker)),
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        ) as executor:
            self.wait_fixture(marker.exists)
            executor.kill()
            self.assertEqual(executor.wait(timeout=5), -9)
        receipt = self.receipt(self.delivery('status', ATTEMPT_A, digest))
        self.assertEqual((receipt['stage'], receipt['outcome'], receipt['migrated']),
                         ('migrate', 'running', False))
        before = len(self.docker_calls())
        self.wait_fixture(lambda: 'external command outcome' in self.delivery('run', ATTEMPT_A, digest).stderr)
        self.receipt(self.inspect_external(ATTEMPT_A, digest, 'fixture: recorded migration container inspected'))
        self.receipt(self.delivery('run', ATTEMPT_A, digest, MIGRATION_EXIT='1'), 1)
        self.assertEqual(self.receipt(self.delivery('status', ATTEMPT_A, digest)), receipt)
        self.assertFalse(any(set(call) & {'up', 'run'} for call in self.docker_calls()[before:]))
        result = self.receipt(self.delivery('run', ATTEMPT_A, digest, MIGRATION_EXIT='0', OFFLINE='1'))
        self.assertEqual((result['outcome'], result['migrated']), ('succeeded', True))
        self.assertEqual(sum('run' in call and 'migrator' in call and '--name' in call
                             for call in self.docker_calls()), 1)

    def wait_fixture(self, ready):
        deadline = time.monotonic() + 12
        while not ready():
            if time.monotonic() >= deadline:
                self.fail('fixture did not reach the expected state')
            time.sleep(0.05)

    @unittest.skipUnless(sys.platform.startswith('linux'), 'requires real Linux flock and SIGKILL')
    def test_dead_executor_cannot_orphan_flock_or_permit_a_second_mutation(self):
        reserved, digest = self.reserve(ATTEMPT_A)
        self.receipt(reserved)
        marker = self.directory / 'pull-pid'
        run = ('--command-timeout', '3', 'run', ATTEMPT_A, digest)
        with subprocess.Popen(
            self.delivery_command(*run), env=self.engine_environment(HANG_PULL='1', HUNG_PID=str(marker)),
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        ) as executor:
            self.wait_fixture(marker.exists)
            receipt = json.loads((self.state / 'external-command.json').read_bytes())
            self.assertEqual((receipt['attempt'], receipt['manifestSha256'], receipt['outcome']),
                             (ATTEMPT_A, digest, 'in-flight'))
            executor.kill()
            executor.wait(timeout=5)
        before = self.docker_calls()
        self.wait_fixture(lambda: 'external command outcome' in self.delivery(*run).stderr)
        self.assertFalse(Path(f'/proc/{marker.read_text()}').exists())
        self.assertIn('external command outcome', self.delivery('cancel', ATTEMPT_A, digest).stderr)
        self.assertEqual(self.docker_calls(), before)

    @unittest.skipUnless(sys.platform.startswith('linux'), 'requires the Linux intake socket')
    def test_webhook_queues_a_then_authoritative_b_retires_a_without_docker(self):
        reserved, digest = self.reserve(ATTEMPT_A)
        self.receipt(reserved)
        self.select_update()
        socket_dir = self.directory / 'ipc'
        socket_dir.mkdir()
        path = socket_dir / 'intake.sock'
        with subprocess.Popen(
            self.delivery_command('serve', str(path)), env=self.engine_environment(),
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        ) as server:
            try:
                self.wait_fixture(path.is_socket)
                with socket.socket(socket.AF_UNIX) as client:
                    client.connect(str(path))
                    client.sendall(json.dumps({'attempt': ATTEMPT_A, 'manifestSha256': digest}).encode() + b'\n')
                    self.assertIn(b'"received": true', client.recv(1024))
                result = self.await_status(ATTEMPT_A, digest, 'stale')
                self.assertFalse(result['pending'])
                self.assertFalse((self.directory / 'docker.jsonl').exists())
                self.receipt(self.reserve(ATTEMPT_B)[0])
            finally:
                server.terminate()
                server.wait(timeout=5)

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
        self.select_update()
        blocked, _ = self.reserve(ATTEMPT_B)
        self.assertNotEqual(blocked.returncode, 0)
        self.receipt(self.delivery('reconcile', ATTEMPT_A, digest))
        next_release, _ = self.reserve(ATTEMPT_B)
        self.assertEqual(self.receipt(next_release)['attempt'], ATTEMPT_B)

    def test_delayed_source_cannot_run_or_reserve_through_manual_cli(self):
        reserved, digest = self.reserve(ATTEMPT_A)
        self.receipt(reserved)
        self.select_update()
        delayed = self.delivery('run', ATTEMPT_A, digest)
        self.assertNotEqual(delayed.returncode, 0)
        self.assertIn('source branch tip', delayed.stderr)
        self.assertFalse((self.directory / 'docker.jsonl').exists())
        self.receipt(self.delivery('cancel', ATTEMPT_A, digest))
        self.receipt(self.delivery('reconcile', ATTEMPT_A, digest))
        accepted, current = self.reserve(ATTEMPT_B)
        self.receipt(accepted)
        self.receipt(self.delivery('run', ATTEMPT_B, current, SOURCE_SHA=self.release_b))
        self.receipt(self.delivery('reconcile', ATTEMPT_B, current))
        before = self.docker_calls()
        self.data['sourceSha'] = self.release_a
        self.data['images']['api'] = 'example.invalid/anyko/api@sha256:' + '9' * 64
        stale, _ = self.reserve('cccccccc-cccc-4ccc-8ccc-cccccccccccc')
        self.assertNotEqual(stale.returncode, 0)
        self.assertIn('source branch tip', stale.stderr)
        self.assertEqual(self.docker_calls(), before)

    def test_only_finished_publication_owner_can_abandon_and_unblock_new_source(self):
        source_a = json.dumps(self.data)
        owner = {'publisher': '101-1', 'token': 'a' * 64}
        self.receipt(self.control('begin-publication', ATTEMPT_A, **owner))
        self.select_update()
        self.assertNotEqual(self.control('abandon-publication', ATTEMPT_A, **owner).returncode, 0)
        wrong = {**owner, 'token': 'b' * 64}
        self.assertNotEqual(self.control('publication-finished', ATTEMPT_A,
                                        candidateSha256=sha256(source_a.encode()).hexdigest(), **wrong).returncode, 0)
        stale, _ = self.reserve(ATTEMPT_B)
        self.assertIn('publication owns', stale.stderr)
        self.receipt(self.control('publication-finished', ATTEMPT_A,
                                  candidateSha256=sha256(source_a.encode()).hexdigest(), **owner))
        outdated = self.control('reserve-published', ATTEMPT_A, manifest=source_a, **owner)
        self.assertIn('source branch tip', outdated.stderr)
        self.assertFalse((self.state / 'publication.json').exists())
        self.assertIn('fenced', self.control('begin-publication', ATTEMPT_A, **owner).stderr)
        self.receipt(self.reserve(ATTEMPT_B)[0])

    def test_finished_claim_binds_candidate_even_when_upstream_is_unavailable(self):
        candidate = json.dumps(self.data)
        owner = {'publisher': '101-1', 'token': 'a' * 64}
        self.receipt(self.control('begin-publication', ATTEMPT_A, **owner))
        digest = sha256(candidate.encode()).hexdigest()
        self.receipt(self.control('publication-finished', ATTEMPT_A, candidateSha256=digest, **owner))
        self.assertNotEqual(self.control('publication-finished', ATTEMPT_A, candidateSha256='b' * 64,
                                        **owner).returncode, 0)
        self.git('remote', 'set-url', 'origin', str(self.directory / 'unavailable'))
        result = self.control('reserve-published', ATTEMPT_A, manifest=candidate, **owner)
        self.assertIn('could not verify source ordering', result.stderr)
        self.assertTrue((self.state / 'publication.json').exists())
        substituted = self.control('reserve-published', ATTEMPT_A, manifest=candidate + '\n', **owner)
        self.assertIn('candidate bytes', substituted.stderr)
        self.assertFalse((self.state / 'publication.json').exists())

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

        self.select_update()
        reserved, digest_b = self.reserve(ATTEMPT_B)
        self.receipt(reserved)
        self.assertNotEqual(digest_a, digest_b)
        path = self.directory / 'intake.sock'
        server = subprocess.Popen(
            self.delivery_command('serve', str(path)), cwd=ROOT,
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            env=self.engine_environment(SOURCE_SHA=self.release_b),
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
        self.assertEqual([call[:2] for call in self.docker_calls()[len(calls):]],
                         [['container', 'inspect']])
        self.receipt(self.delivery('cancel', ATTEMPT_A, digest))
        self.receipt(self.delivery('reconcile', ATTEMPT_A, digest))

        self.select_update()
        reserved, digest = self.reserve(ATTEMPT_B)
        self.receipt(reserved)
        self.receipt(self.delivery('run', ATTEMPT_B, digest, SOURCE_SHA=self.release_b, FAIL_SERVICE='smoke'), code=1)
        actual = self.receipt(self.delivery('status', ATTEMPT_B, digest))
        self.assertEqual((actual['stage'], actual['outcome'], actual['migrated']), ('smoke', 'unknown', True))
        self.assertNotEqual(self.delivery('reconcile', ATTEMPT_B, digest).returncode, 0)
        self.receipt(self.inspect_external(ATTEMPT_B, digest, 'fixture: smoke operation inspected',
                                           SMOKE_TERMINAL='zero'))
        before = len(self.docker_calls())
        actual = self.receipt(self.delivery('run', ATTEMPT_B, digest, SOURCE_SHA=self.release_b))
        self.assertEqual((actual['attempt'], actual['outcome']), (ATTEMPT_B, 'succeeded'))
        self.assertFalse(any('run' in call and 'migrator' in call for call in self.docker_calls()[before:]))
