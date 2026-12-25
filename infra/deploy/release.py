"""Run the first Linux release from an operator-selected manifest."""

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from uuid import uuid4

from delivery import Delivery, SourceUnavailable, StaleSource, atomic_json, project_lock, serve, sync_directory, validate_identity
from process import CommandOutcomeUnknown, mutation_receipt, run_client


ROLES = ('postgres', 'redis', 'mineru', 'migrator', 'worker', 'api', 'web')
IMAGE_REF = re.compile(r'[a-z0-9][a-z0-9./_:-]*@sha256:[a-f0-9]{64}')
HOST = re.compile(r'https://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?')
COMPOSE = Path(__file__).resolve().parents[1] / 'compose/dokploy.yml'
SETTINGS = (
    'ANYKO_DOMAIN', 'TRAEFIK_NETWORK', 'TRAEFIK_CERT_RESOLVER', 'ANYKO_INGRESS_MIDDLEWARE',
    'POSTGRES_PASSWORD', 'S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY',
    'S3_SECRET_KEY', 'LLM_CONFIG_ENCRYPTION_KEY', 'AUTH_SECRET',
    'RECOVERY_INSTALLATION', 'RECOVERY_S3_ENDPOINT', 'RECOVERY_S3_BUCKET',
    'RECOVERY_S3_ACCESS_KEY', 'RECOVERY_S3_SECRET_KEY',
    'RECOVERY_JOURNAL_CAS_ATTEMPTS', 'RECOVERY_JOURNAL_DEADLINE_MS',
)


class DockerCommandFailed(RuntimeError):
    def __init__(self, exit_code):
        self.exit_code = exit_code
        super().__init__(f'Docker command exited with status {exit_code}')


def compatibility(manifest):
    value = manifest.get('rollbackCompatibility', 'unverified')
    if value in ('unverified', 'incompatible'):
        return None
    if (isinstance(value, dict) and set(value) == {'verifiedAgainst'}
            and isinstance(value['verifiedAgainst'], str)
            and re.fullmatch(r'[a-f0-9]{64}', value['verifiedAgainst'])):
        return value['verifiedAgainst']
    raise ValueError('invalid rollback compatibility declaration')


def load_manifest(contents):
    manifest = json.loads(contents)
    base = {'sourceSha', 'images'}
    if not isinstance(manifest, dict) or set(manifest) not in (
        base, base | {'infrastructure', 'rollbackCompatibility'},
    ):
        raise ValueError('manifest requires sourceSha and images')
    if 'infrastructure' in manifest and manifest['infrastructure'] != {'postgres': '18.6', 'redis': '8.10.3'}:
        raise ValueError('unsupported infrastructure')
    compatibility(manifest)
    release = manifest['sourceSha']
    if not isinstance(release, str) or not re.fullmatch(r'[a-f0-9]{40}', release):
        raise ValueError('sourceSha must be a full lowercase Git SHA')
    images = manifest['images']
    if not isinstance(images, dict) or set(images) != set(ROLES):
        raise ValueError('manifest must contain the complete image set')
    for role, image in images.items():
        if not isinstance(image, str) or not IMAGE_REF.fullmatch(image):
            raise ValueError(f'{role} must use an immutable digest')
    return release, images, sha256(contents).hexdigest()


def docker_command(args, env, lock=(), timeout=240):
    code, output = run_client(
        args, timeout, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True, encoding='utf-8', errors='replace', pass_fds=lock,
    )
    if code:
        raise DockerCommandFailed(code)
    return output.strip()


def terminal_exit(docker, name, service, status, image):
    container, = json.loads(docker('container', 'inspect', name))
    config = container['Config']
    labels = config['Labels']
    state = container['State']
    code = state['ExitCode']
    if ((service == 'smoke' and container.get('Name') != f'/{name}')
            or config['Image'] != image
            or labels.get('com.docker.compose.project') != status['project']
            or labels.get('com.docker.compose.service') != service
            or labels.get('io.anyko.release-attempt') != status['attempt']
            or state['Status'] != 'exited' or type(code) is not int or not 0 <= code <= 255
            or state['OOMKilled'] or state['Error']):
        return None
    return code


def verify_images(docker, images, release):
    for role, reference in images.items():
        image, = json.loads(docker('image', 'inspect', reference))
        if (image['Os'], image['Architecture']) != ('linux', 'amd64'):
            raise ValueError(f'{role} requires a linux/amd64 image')
        config = image['Config']
        if role == 'postgres' and 'PG_MAJOR=18' not in (config.get('Env') or []):
            raise ValueError('PostgreSQL image must be version 18')
        if role in ('postgres', 'redis'):
            continue
        labels = config.get('Labels') or {}
        if (labels.get('org.opencontainers.image.revision'), labels.get('io.anyko.component')) != (release, role):
            raise ValueError(f'{role} image labels do not match the manifest')


def verify_compose(services, images):
    for role, image in images.items():
        if services[role]['image'] != image:
            raise ValueError(f'rendered {role} image does not match the manifest')
    if not HOST.fullmatch(services['web']['environment']['APP_ORIGIN']):
        raise ValueError('ANYKO_DOMAIN must be a lowercase DNS hostname')
    password = services['postgres']['environment']['POSTGRES_PASSWORD']
    if not re.fullmatch(r'[A-Za-z0-9._~-]{24,}', password):
        raise ValueError('POSTGRES_PASSWORD requires at least 24 URL-safe characters')


def emit(status):
    try:
        print(json.dumps(status, ensure_ascii=False), flush=True)
    except BrokenPipeError:
        pass


def accepted_releases(args):
    path = args.state_dir / 'accepted.json'
    if path.exists():
        accepted = json.loads(path.read_bytes())
        if accepted['project'] != args.project_name:
            raise ValueError('accepted releases belong to a different Compose project')
        return accepted
    manifests = []
    ledger = args.state_dir / 'delivery.json'
    if ledger.exists():
        for record in json.loads(ledger.read_bytes())['attempts'].values():
            checkpoint = args.state_dir / f"{record['attempt']}.json"
            if checkpoint.exists() and json.loads(checkpoint.read_bytes())['outcome'] == 'succeeded':
                manifests.append(record['manifest'])
    return {
        'project': args.project_name,
        'current': manifests[-1] if manifests else None,
        'previous': manifests[-2] if len(manifests) > 1 else None,
    }


def verify_source(args, source):
    if args.source_repository is None:
        raise ValueError('configure the trusted source repository before admitting a release')
    command = ['git', '--no-replace-objects', '-C', str(args.source_repository.resolve())]
    env = {key: value for key, value in os.environ.items() if not key.startswith('GIT_')}
    env['GIT_TERMINAL_PROMPT'] = '0'
    try:
        # origin is a protected operator setting, never supplied by a delivery request.
        subprocess.run([*command, '-c', 'http.sslVerify=true', 'fetch', '--no-tags', 'origin',
                        '+refs/heads/master:refs/anyko/source-tip'],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=20, env=env)
        tip = subprocess.check_output(
            [*command, 'rev-parse', '--verify', 'refs/anyko/source-tip^{commit}'],
            text=True, stderr=subprocess.DEVNULL, timeout=10, env=env,
        ).strip()
        if source != tip:
            raise StaleSource('selected release is no longer the verified source branch tip')
        current = accepted_releases(args)['current']
        if current is not None:
            predecessor = load_manifest(current.encode())[0]
            if source == predecessor:
                raise StaleSource('source is already accepted; use the original attempt')
            ancestry = subprocess.run([*command, 'merge-base', '--is-ancestor', predecessor, source],
                                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10, env=env)
            if ancestry.returncode == 1:
                raise StaleSource('verified source no longer descends from the accepted release')
            ancestry.check_returncode()
    except subprocess.SubprocessError as error:
        raise SourceUnavailable('could not verify source ordering against the accepted release') from error


def private_file(path):
    if path is None or not path.is_file() or (os.name == 'posix' and path.stat().st_mode & 0o077):
        raise ValueError('secret files must exist and be accessible only to the operator')


def manifest_bytes(manifest):
    return json.dumps(manifest, indent=2).encode() + b'\n'


def verified_compatibility(candidate, proof_path):
    private_file(proof_path)
    proof = json.loads(proof_path.read_bytes())
    if not isinstance(proof, dict) or set(proof) != {'candidateManifestSha256', 'previousManifest', 'approval'}:
        raise ValueError('invalid compatibility approval')
    if not isinstance(proof['approval'], str) or not proof['approval'].strip():
        raise ValueError('compatibility approval requires an operator evidence reference')
    if not isinstance(proof['previousManifest'], str):
        raise ValueError('compatibility approval requires the exact previous manifest bytes')
    contents = manifest_bytes({**candidate, 'rollbackCompatibility': 'unverified'})
    if proof['candidateManifestSha256'] != sha256(contents).hexdigest():
        raise ValueError('compatibility approval does not match the exact candidate')
    old_source, old_images, old_digest = load_manifest(proof['previousManifest'].encode())
    if old_source == candidate['sourceSha'] or any(
        old_images[role] != candidate['images'][role] for role in ('postgres', 'redis')
    ):
        raise ValueError('compatibility approval requires a distinct predecessor and unchanged infrastructure')
    return {'verifiedAgainst': old_digest}


def approved_compatibility(candidate, previous, proof_path):
    declaration = compatibility(candidate)
    if declaration is None:
        return False
    if (previous is None or declaration != previous[2] or
            verified_compatibility(candidate, proof_path) != candidate['rollbackCompatibility']):
        raise ValueError('compatibility proof does not match the current accepted predecessor')
    return True


def operator_file_settings(args):
    smoke = getattr(args, 'smoke_env_file', None) or args.bootstrap_env_file
    return {
        'ANYKO_BOOTSTRAP_ENV_FILE': str(args.bootstrap_env_file.resolve()) if args.bootstrap_env_file else '',
        'ANYKO_SMOKE_ENV_FILE': str(smoke.resolve()) if smoke else '',
    }


def ingress_command(path, action, project, attempt, digest, env, lock, timeout):
    if path is None:
        raise ValueError('configure the operator ingress command')
    return docker_command([str(path.resolve()), action, project, attempt, digest], env, lock, timeout)


def ingress_state(path, project, attempt, digest, env, lock, timeout):
    result = json.loads(ingress_command(path, 'state', project, attempt, digest, env, lock, timeout))
    if result == {'web': 'open', 'api': 'open'}:
        return 'open'
    if result == {'web': 'technical', 'api': 'technical'}:
        return 'technical'
    raise ValueError('actual API and Web ingress state is mixed or unknown')


def external_mutation(args, attempt, digest, operation):
    return mutation_receipt(args.state_dir, args.project_name, attempt, digest, operation)


def restore_technical_ingress(change, state):
    change('close')
    if state() != 'technical':
        raise CommandOutcomeUnknown('both technical ingress restrictions could not be confirmed')


def activate_ingress(args, attempt, digest, change, read_state, stop_writers):
    def state():
        try:
            return read_state()
        except (ValueError, OSError, RuntimeError):
            return 'unconfirmed'

    with external_mutation(args, attempt, digest, 'gate-open'):
        try:
            before = state()
            if before == 'open':
                return
            if before == 'technical':
                try:
                    change('open')
                except DockerCommandFailed:
                    # The adapter can fail after its control plane applied the change.
                    pass
                after = state()
                if after == 'open':
                    return
                if after != 'technical':
                    restore_technical_ingress(change, state)
            else:
                restore_technical_ingress(change, state)
        except (RuntimeError, OSError, ValueError) as error:
            try:
                stop_writers()
            except (RuntimeError, OSError, ValueError):
                pass
            raise CommandOutcomeUnknown('activation requires inspection of ingress and application writers') from error
    raise ValueError('public ingress was not confirmed; both routes are restricted to technical access')


def stop_application_writers(args, env, lock):
    def docker(*command):
        return docker_command([args.docker, *command], env, lock, args.command_timeout)

    unconfirmed = []
    for role in ('web', 'api', 'worker'):
        filters = ('--filter', f'label=com.docker.compose.project={args.project_name}',
                   '--filter', f'label=com.docker.compose.service={role}')
        try:
            ids = docker('ps', '-q', *filters).split()
            if any(not re.fullmatch(r'[a-f0-9]{12,64}', identifier) for identifier in ids):
                raise ValueError('could not identify application writer containers')
            if ids:
                docker('stop', *ids)
            if not docker('ps', '-q', *filters):
                continue
        except (RuntimeError, OSError, ValueError):
            pass
        unconfirmed.append(role)
    if unconfirmed:
        raise CommandOutcomeUnknown(f"application writers could not be confirmed stopped: {', '.join(unconfirmed)}")


def activate_first(args):
    validate_identity(args.attempt, args.digest)
    evidence = args.acceptance_evidence.strip()
    if not evidence or len(evidence) > 512:
        raise ValueError('provide the approved technical acceptance evidence reference')
    with project_lock(args.state_dir, activation=args.attempt) as descriptor:
        lock = (descriptor,) if os.name == 'posix' else ()
        accepted = accepted_releases(args)
        gate = accepted.get('gate', {})
        if (gate.get('attempt'), gate.get('manifestSha256')) != (args.attempt, args.digest):
            raise ValueError('activation must match the accepted first release')
        if accepted['previous'] is not None or load_manifest(accepted['current'].encode())[2] != args.digest:
            raise ValueError('activation must match the accepted first release')
        candidates = (args.state_dir / f'{args.attempt}.json', args.state_dir / 'status.json')
        if not any(path.exists() and all(json.loads(path.read_bytes()).get(key) == value for key, value in (
            ('attempt', args.attempt), ('manifestSha256', args.digest), ('outcome', 'succeeded'),
        )) for path in candidates):
            raise ValueError('activation requires a successful executor receipt')
        if gate['phase'] == 'open':
            emit(gate)
            return 0
        if gate['phase'] == 'authorized' and gate['evidence'] != evidence:
            raise ValueError('resume with the original acceptance evidence')
        env = os.environ.copy()
        command = (args.project_name, args.attempt, args.digest, env, lock, args.command_timeout)
        def state():
            return ingress_state(args.ingress_command, *command)

        if gate['phase'] == 'technical' and state() != 'technical':
            raise ValueError('first release unexpectedly exposes public routes')
        gate.update(phase='authorized', evidence=evidence)
        accepted['gate'] = gate
        path = args.state_dir / 'accepted.json'
        atomic_json(path, accepted)
        activate_ingress(args, args.attempt, args.digest,
                         lambda action: ingress_command(args.ingress_command, action, *command),
                         state, lambda: stop_application_writers(args, env, lock))
        gate['phase'] = 'open'
        atomic_json(path, accepted)
        emit(gate)
        return 0


def record_external_unknown(args, attempt, digest, operation):
    atomic_json(args.state_dir / 'external-command.json', {
        'project': args.project_name, 'operation': operation,
        'attempt': attempt, 'manifestSha256': digest, 'operationId': str(uuid4()),
    })


def reconcile_smoke(args, operation, lock):
    path = args.state_dir / f'{args.attempt}.json'
    if not path.exists():
        path = args.state_dir / 'status.json'
    status = json.loads(path.read_bytes())
    if (status['project'], status['attempt'], status['manifestSha256'], status['stage']) != (
        args.project_name, args.attempt, args.digest, 'smoke',
    ):
        raise ValueError('smoke reconciliation does not match the recorded attempt')
    name = status.get('smokeContainer')
    if not name and operation == 'smoke':
        return  # A command timed out before the named smoke was launched.

    def docker(*command):
        return docker_command([args.docker, *command], os.environ, lock, args.command_timeout)

    try:
        image = status['versions']['migrator']
        code = terminal_exit(docker, name, 'smoke', status, image) if name and IMAGE_REF.fullmatch(image) else None
    except (RuntimeError, ValueError, OSError, KeyError, TypeError) as error:
        raise CommandOutcomeUnknown('smoke requires exact terminal read-back') from error
    if code is None or status.get('smokeExitCode', code) != code:
        raise CommandOutcomeUnknown('smoke requires exact terminal read-back')
    status['smokeExitCode'] = code
    atomic_json(path, status)


def reconcile_external_command(args):
    validate_identity(args.attempt, args.digest)
    evidence = args.terminal_evidence.strip()
    if not evidence or len(evidence) > 512:
        raise ValueError('provide terminal external command evidence')
    with project_lock(args.state_dir, external_reconciliation=True, activation=args.attempt) as descriptor:
        path = args.state_dir / 'external-command.json'
        receipt = json.loads(path.read_bytes())
        if (receipt['project'], receipt['attempt'], receipt['manifestSha256']) != (
            args.project_name, args.attempt, args.digest,
        ):
            raise ValueError('external reconciliation does not match the recorded operation')
        operation_id = receipt.get('operationId')
        if operation_id is not None:
            validate_identity(operation_id, args.digest)
            if args.operation_id != operation_id:
                raise ValueError('external reconciliation requires the exact current operation ID')
        if receipt['operation'] in ('smoke:run', 'smoke'):
            reconcile_smoke(args, receipt['operation'], (descriptor,) if os.name == 'posix' else ())
        if receipt['operation'] == 'gate-open':
            accepted = accepted_releases(args)
            gate = accepted.get('gate', {})
            if (gate.get('attempt'), gate.get('manifestSha256'), gate.get('phase')) != (
                args.attempt, args.digest, 'authorized',
            ):
                raise ValueError('ingress reconciliation requires a matching authorized gate')
            adapter = args.maintenance_command if accepted['previous'] is not None else args.ingress_command
            env = os.environ.copy()
            lock = (descriptor,) if os.name == 'posix' else ()
            context = (args.project_name, args.attempt, args.digest, env, lock, args.command_timeout)
            try:
                restore_technical_ingress(
                    lambda action: ingress_command(adapter, action, *context),
                    lambda: ingress_state(adapter, *context),
                )
            except (RuntimeError, OSError, ValueError) as error:
                stop_application_writers(args, env, lock)
                raise CommandOutcomeUnknown('technical restrictions remain unverified') from error
        receipt.update(outcome='inspected', evidence=evidence)
        atomic_json(args.state_dir / f'external-inspected-{operation_id or args.attempt}.json', receipt)
        path.unlink()
        sync_directory(args.state_dir)
        emit(receipt)
        return 0


def maintenance_checkpoint(args, manifest):
    from botocore.exceptions import BotoCoreError, ClientError
    from recovery import Project, clients, publish_checkpoint

    private_file(args.operator_storage_file)
    credentials = json.loads(args.operator_storage_file.read_bytes())
    if set(credentials) != {'S3_ACCESS_KEY', 'S3_SECRET_KEY', 'RECOVERY_S3_ACCESS_KEY', 'RECOVERY_S3_SECRET_KEY'}:
        raise ValueError('invalid operator storage credential fields')
    project = Project(args, manifest)
    try:
        stores = clients({**project.settings, **credentials})
        with tempfile.TemporaryDirectory(dir=args.state_dir) as directory:
            if project.sql('SELECT count(*) FROM "Run" WHERE status IN (\'queued\', \'running\');').strip() != b'0':
                raise ValueError('processing runs must drain or be held before migration')
            if project.sql('SELECT count(*) FROM "WorkUploadGroup" WHERE "dispatchedAt" IS NULL;').strip() != b'0':
                raise ValueError('automatic upload groups must drain or be held before migration')
            point = publish_checkpoint(project, manifest, *stores, args.encryption_key_ref,
                                       args.secrets_ref, Path(directory))
    except (BotoCoreError, ClientError) as error:
        raise RuntimeError('checkpoint storage operation failed') from error
    return point['point']


def launch(args, contents, status_path, attempt, lock, report):
    release, images, digest = load_manifest(contents)
    manifest = contents.decode('utf-8')
    accepted = accepted_releases(args)
    prior = accepted['current']
    committed = prior is not None and load_manifest(prior.encode())[2] == digest
    if committed:
        prior = accepted['previous']
    previous = load_manifest(prior.encode()) if prior is not None else None
    candidate = json.loads(contents)
    compatible = approved_compatibility(candidate, previous, args.compatibility_proof)
    maintenance = previous is not None and not compatible
    accepted_gate = accepted.get('gate', {}) if committed else {}
    def log_phase(phase, outcome, **diagnostic):
        try:
            print(json.dumps({
                'event': 'release_phase', 'service': 'release', 'environment': 'production',
                'release': release, 'releaseAttempt': attempt, 'phase': phase,
                'outcome': outcome, **diagnostic,
            }), file=sys.stderr, flush=True)
        except OSError:
            pass

    def save_status(status):
        atomic_json(status_path, status)
        report(status)

    if status_path.exists():
        status = json.loads(status_path.read_text(encoding='utf-8'))
        if (status['manifestSha256'], status['project']) != (digest, args.project_name):
            raise ValueError('release state belongs to a different manifest or Compose project')
        if status['outcome'] == 'succeeded':
            if not committed:
                atomic_json(args.state_dir / 'accepted.json', {**accepted, 'current': manifest})
            report(status)
            return 0
        if status['outcome'] == 'rolled_back':
            report(status)
            return 1
    else:
        if previous is None and (args.state_dir / 'status.json').exists():
            raise ValueError('rerun the accepted manual manifest to record its image pins first')
        status = {
            'attempt': attempt, 'sourceSha': release, 'manifestSha256': digest,
            'project': args.project_name, 'migrated': False,
            'catalogPublished': False, 'versions': {},
        }

    env = {key: value for key, value in os.environ.items() if key not in SETTINGS
           and key not in ('COMPOSE_ENV_FILES', 'COMPOSE_PROFILES', 'COMPOSE_PROJECT_NAME')}
    env.update({f'ANYKO_{role.upper()}_IMAGE': image for role, image in images.items()})
    env.update(ANYKO_RELEASE=release, **operator_file_settings(args))
    compose_args = (
        'compose', '--project-name', args.project_name, '--file', str(COMPOSE),
        '--env-file', str(args.env_file.resolve()), '--profile', 'operator',
    )
    # The same flock remains held while an orphaned Docker CLI operation finishes.
    args.release_lock = (lock,) if os.name == 'posix' else ()
    args.release_attempt = status['attempt']
    args.release_digest = digest

    def docker(*command):
        return docker_command([args.docker, *command], env, args.release_lock, args.command_timeout)

    def compose(*command, mutation=False, failed_readback=None):
        if not mutation:
            return docker(*compose_args, *command)
        terminal_failure = None
        with external_mutation(args, status['attempt'], digest, f"{status['stage']}:{command[0]}"):
            try:
                return docker(*compose_args, *command)
            except DockerCommandFailed as error:
                try:
                    confirmed = failed_readback is not None and failed_readback(error.exit_code)
                except (RuntimeError, ValueError, OSError, KeyError, TypeError):
                    confirmed = False
                if not confirmed:
                    raise CommandOutcomeUnknown('Docker mutation requires terminal read-back') from error
                terminal_failure = error
        raise terminal_failure

    def up(*services):
        compose('up', '-d', '--no-deps', '--wait', '--wait-timeout', '180', '--pull', 'never', *services,
                mutation=True)

    def one_shot(service, *command, options=()):
        return compose('run', '-T', '--rm', '--no-deps', '--pull', 'never', *options, service, *command,
                       mutation=True)

    def ingress(action):
        return ingress_command(args.maintenance_command, action, args.project_name,
                               status['attempt'], digest, env, args.release_lock, args.command_timeout)

    def fence(action):
        if action == 'check':
            return ingress(action)
        with external_mutation(args, status['attempt'], digest, f'gate-{action}'):
            try:
                ingress(action)
                if action == 'close':
                    ingress('check')
            except (DockerCommandFailed, OSError) as error:
                raise CommandOutcomeUnknown('ingress mutation requires terminal read-back') from error

    def inspect_exit(name, service):
        return terminal_exit(docker, name, service, status, images['migrator'])

    def migrate(resume):
        name = f"{args.project_name}-migration-{status['attempt']}"
        if resume:
            if inspect_exit(name, 'migrator') != 0:
                raise ValueError('migration has no verified successful exit')
        else:
            compose('run', '-T', '--no-deps', '--pull', 'never', '--name', name,
                    '--label', f"io.anyko.release-attempt={status['attempt']}", 'migrator',
                    mutation=True, failed_readback=lambda code: inspect_exit(name, 'migrator') == code)

    def record_smoke_failure(code):
        status['smokeExitCode'] = code
        save_status(status)

    def run_smoke(options):
        name = f"{args.project_name}-smoke-{status['attempt']}-{uuid4().hex}"
        status['smokeContainer'] = name
        save_status(status)

        def confirm_failure(code):
            if inspect_exit(name, 'smoke') != code:
                return False
            # Keep the verified decision durable before clearing the mutation receipt.
            record_smoke_failure(code)
            return True

        return compose('run', '-T', '--no-deps', '--pull', 'never', '--name', name,
                       '--label', f"io.anyko.release-attempt={status['attempt']}", *options, 'smoke',
                       mutation=True, failed_readback=confirm_failure)

    def resume_smoke():
        name = status.get('smokeContainer')
        if not name or status['stage'] != 'smoke' or status.get('smokeAccepted'):
            return
        code = status.get('smokeExitCode')
        if code is not None:
            if code and (compatible or status['outcome'] != 'failed'):
                raise DockerCommandFailed(code)
        elif status['outcome'] in ('running', 'unknown'):
            try:
                code = inspect_exit(name, 'smoke')
            except (DockerCommandFailed, ValueError, OSError, KeyError, TypeError):
                code = None
            if code:
                record_smoke_failure(code)
                raise DockerCommandFailed(code)
            if code is None:
                raise CommandOutcomeUnknown('interrupted smoke needs terminal read-back')
        # Exit zero without a saved HTTPS result requires a fresh smoke.
        status.pop('smokeContainer')
        status.pop('smokeExitCode', None)

    def stage(name):
        status.update(stage=name, outcome='running')
        save_status(status)
        log_phase(name, 'running')

    def rollback():
        if not compatible:
            raise ValueError('rollback compatibility no longer matches the accepted release')
        stage('rollback')
        try:
            prior_release, prior_images, prior_digest = previous
            verify_images(docker, prior_images, prior_release)
            env.update({f'ANYKO_{role.upper()}_IMAGE': image for role, image in prior_images.items()})
            env['ANYKO_RELEASE'] = prior_release
            verify_compose(json.loads(compose('config', '--format', 'json'))['services'], prior_images)
            up('postgres', 'redis', 'mineru')
            up('worker')
            up('api', 'web')
        except CommandOutcomeUnknown:
            status['outcome'] = 'unknown'
            log_phase('rollback', 'unknown', errorCode='EXTERNAL_COMMAND_OUTCOME_UNKNOWN')
        except (RuntimeError, OSError, ValueError, KeyError, TypeError):
            status['outcome'] = 'failed'
            log_phase('rollback', 'failed', errorCode='RELEASE_ROLLBACK_FAILED')
        else:
            status.update(outcome='rolled_back', activeSourceSha=prior_release,
                          activeManifestSha256=prior_digest)
            log_phase('rollback', 'rolled_back')
        save_status(status)
        return 1

    if status.get('stage') == 'rollback':
        return rollback()

    interrupted_migration = status.get('stage') == 'migrate' and not status['migrated']

    def accept():
        history = list(dict.fromkeys([
            *accepted.get('history', []), *filter(None, (prior, manifest)),
        ]))[-5:]
        selected = {
            'project': args.project_name, 'current': manifest, 'previous': prior,
            'history': history,
        }
        if maintenance:
            stage('activate')
            gate = {'attempt': status['attempt'], 'manifestSha256': digest, 'phase': 'authorized'}
            atomic_json(args.state_dir / 'accepted.json', {**selected, 'gate': gate})
            status['activationAuthorized'] = True
            save_status(status)
            activate_ingress(
                args, status['attempt'], digest, ingress,
                lambda: ingress_state(args.maintenance_command, args.project_name, status['attempt'],
                                      digest, env, args.release_lock, args.command_timeout),
                lambda: stop_application_writers(args, env, args.release_lock),
            )
            selected['gate'] = {**gate, 'phase': 'open'}
        elif previous is None:
            selected['gate'] = {'attempt': status['attempt'], 'manifestSha256': digest, 'phase': 'technical'}
        atomic_json(args.state_dir / 'accepted.json', selected)
        if maintenance:
            status['maintenance'] = False
        status.update(outcome='succeeded', stage='smoke')
        save_status(status)
        log_phase(status['stage'], 'succeeded')
        return 0

    try:
        resume_smoke()
        if not interrupted_migration and not status.get('smokeAccepted'):
            stage('preflight')
        if previous is not None and not committed and accepted.get('gate', {}).get('phase') in (
            'technical', 'authorized',
        ):
            raise ValueError('complete first release ingress activation before updating')
        if interrupted_migration:
            try:
                migrate(resume=True)
            except CommandOutcomeUnknown:
                raise
            except (RuntimeError, OSError, ValueError, KeyError, TypeError):
                log_phase('migrate', 'blocked', errorCode='RELEASE_MIGRATION_UNVERIFIED')
                report(status)
                return 1
        recovery = args.state_dir / 'recovery.json'
        if recovery.exists():
            receipt = json.loads(recovery.read_text(encoding='utf-8'))
            if (receipt.get('project') != args.project_name or receipt.get('outcome') != 'activated'
                    or (previous is None and not committed and receipt.get('manifestSha256') != digest)):
                raise ValueError('release blocked by offline recovery receipt')
        private_file(args.env_file)
        private_file(args.smoke_env_file or args.bootstrap_env_file)
        bootstrap_needed = previous is None and not recovery.exists() and not status.get('bootstrapped')
        if bootstrap_needed:
            private_file(args.bootstrap_env_file)
        for path in args.storage_dir:
            if shutil.disk_usage(path).free < args.minimum_free_gib * 1024**3:
                raise ValueError('insufficient free space on image storage')
        verify_compose(json.loads(compose('config', '--format', 'json'))['services'], images)
        if previous is None and ingress_state(
            args.ingress_command, args.project_name, status['attempt'], digest, env, args.release_lock,
            args.command_timeout,
        ) != 'technical':
            raise ValueError('first release requires verified technical-only API and Web routes')
        if not status.get('imagesReady'):
            stage('pull')
            compose('pull', '--policy', 'missing', *ROLES, mutation=True)
        verify_images(docker, images, release)
        if compatible:
            verify_images(docker, previous[1], previous[0])
        status['versions'].update(images)
        status['imagesReady'] = True

        if previous is None and not status.get('switchStarted') and not recovery.exists():
            if compose('ps', '-aq', 'api', 'web', 'worker'):
                raise ValueError('project already has applications without an accepted manifest')

        if maintenance:
            if not interrupted_migration and not status.get('smokeAccepted'):
                stage('maintenance')
            if not all((args.maintenance_command, args.operator_storage_file,
                        args.encryption_key_ref, args.secrets_ref)):
                raise ValueError('upgrade requires configured maintenance and checkpoint controls')
            if not status.get('smokeAccepted'):
                status['maintenance'] = True
                save_status(status)
                fence('close')
                fence('check')
                if not status.get('recoveryPoint'):
                    compose('stop', 'web', 'api', 'worker', mutation=True)
                    fence('hold')
                    stage('checkpoint')
                    status['recoveryPoint'] = maintenance_checkpoint(args, prior.encode())
                    fence('check')
                    save_status(status)
        if interrupted_migration:
            status['migrated'] = True
            save_status(status)
        if status.get('smokeAccepted'):
            if accepted_gate.get('phase') in ('authorized', 'open') or status.get('activationAuthorized'):
                # 'open' is an idempotent adapter operation. This retry also
                # covers a lost response after Traefik already changed.
                return accept()
            up('postgres', 'redis', 'mineru')
            up('worker')
            up('api', 'web')
            return accept()

        status['switchStarted'] = True
        stage('dependencies')
        up('postgres', 'redis', 'mineru')
        status['versions'].update(
            postgresRuntime=compose('exec', '-T', 'postgres', 'postgres', '--version'),
            redisRuntime=compose('exec', '-T', 'redis', 'redis-server', '--version'),
            mineruRuntime=compose('exec', '-T', 'mineru', 'python', '-c',
                                  "from importlib.metadata import version; print(version('mineru'))"),
        )

        if not status['migrated']:
            if maintenance:
                fence('check')
            stage('migrate')
            migrate(resume=False)
            status['migrated'] = True
            save_status(status)

        if not status['catalogPublished']:
            stage('catalog')
            one_shot('migrator', 'bun', '/app/scripts/publish-packages.ts', '--adopt')
            status['catalogPublished'] = True
            save_status(status)

        if bootstrap_needed:
            stage('bootstrap')
            one_shot('bootstrap')
            status['bootstrapped'] = True
            save_status(status)
        if maintenance:
            fence('check')
        stage('worker')
        up('worker')
        stage('http')
        up('api', 'web')
        stage('smoke')
        with tempfile.TemporaryDirectory(dir=args.state_dir.resolve()) as temporary:
            fixture = Path(temporary) / 'smoke.pdf'
            compose('cp', 'mineru:/app/work/mineru/smoke-basic.pdf', str(fixture))
            fixture.chmod(0o644)
            options = ['--volume', f'{fixture}:/smoke.pdf:ro']
            if args.ca_file:
                options += [
                    '--volume', f'{args.ca_file.resolve()}:/release-ca.pem:ro',
                    '--env', 'NODE_EXTRA_CA_CERTS=/release-ca.pem',
                ]
            smoke = json.loads(run_smoke(options))
            if not isinstance(smoke, dict):
                raise ValueError('invalid HTTPS smoke result')
            version = smoke.get('processorVersion')
            sdk_version = status['versions']['mineruRuntime']
            if (smoke.get('status') != 'succeeded' or smoke.get('ocrMarker') is not True
                    or not isinstance(version, str)
                    or not sdk_version
                    or not version.startswith(f'mineru-{sdk_version}+')):
                raise ValueError('HTTPS smoke did not confirm the running MinerU version')
            status['smoke'] = {'processorVersion': version, 'ocrMarker': True}
        status['smokeAccepted'] = True
        save_status(status)
        return accept()
    except CommandOutcomeUnknown:
        status['outcome'] = 'unknown'
        if not (args.state_dir / 'external-command.json').exists():
            record_external_unknown(args, status['attempt'], digest, status['stage'])
        save_status(status)
        log_phase(status['stage'], 'unknown', errorCode='EXTERNAL_COMMAND_OUTCOME_UNKNOWN')
        return 1
    except (RuntimeError, OSError, ValueError, KeyError, TypeError, ImportError) as error:
        status['outcome'] = 'failed'
        if isinstance(error, DockerCommandFailed):
            log_phase(status['stage'], 'failed', errorCode='DOCKER_COMMAND_FAILED',
                      exitCode=error.exit_code)
        else:
            code = 'RELEASE_IO_FAILED' if isinstance(error, OSError) else 'RELEASE_CHECK_FAILED'
            log_phase(status['stage'], 'failed', errorCode=code)
        if (compatible and not (args.state_dir / 'external-command.json').exists() and not status.get('smokeAccepted')
                and (status['migrated'] or status['stage'] == 'dependencies')):
            status['failedStage'] = status['stage']
            return rollback()
        if status.get('maintenance') and not status.get('activationAuthorized'):
            try:
                fence('close')
            except CommandOutcomeUnknown:
                status['outcome'] = 'unknown'
                save_status(status)
                return 1
            except (RuntimeError, OSError, ValueError):
                log_phase('maintenance', 'failed', errorCode='RELEASE_FENCE_RECHECK_FAILED')
            try:
                compose('stop', 'web', 'api', 'worker', mutation=True)
            except CommandOutcomeUnknown:
                status['outcome'] = 'unknown'
            except (RuntimeError, OSError, ValueError):
                log_phase('maintenance', 'failed', errorCode='RELEASE_WRITERS_STOP_FAILED')
        save_status(status)
        return 1


def common_arguments(parser):
    parser.add_argument('--env-file', type=Path, required=True)
    parser.add_argument('--bootstrap-env-file', type=Path)
    parser.add_argument('--smoke-env-file', type=Path)
    parser.add_argument('--state-dir', type=Path, required=True)
    parser.add_argument('--source-repository', type=Path)
    parser.add_argument('--ingress-command', type=Path)
    parser.add_argument('--project-name', default='anyko')
    parser.add_argument('--ca-file', type=Path)
    parser.add_argument('--docker', default='docker')
    parser.add_argument('--storage-dir', action='append', default=[], type=Path)
    parser.add_argument('--minimum-free-gib', type=int, default=20)
    parser.add_argument('--command-timeout', type=int, default=240)


def prepare_state(args):
    if args.minimum_free_gib < 1:
        raise ValueError('minimum free space must be positive')
    if not 1 <= args.command_timeout <= 900:
        raise ValueError('command timeout must be between 1 and 900 seconds')
    args.state_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    if os.name == 'posix':
        stat = args.state_dir.stat()
        if stat.st_uid != os.getuid() or stat.st_mode & 0o077:
            raise ValueError('state directory must be private and owned by the executor')


def delivery_main():
    parser = argparse.ArgumentParser(description='Coordinate one pending release per Compose project')
    common_arguments(parser)
    parser.add_argument('--maintenance-command', type=Path)
    parser.add_argument('--compatibility-proof', type=Path)
    parser.add_argument('--operator-storage-file', type=Path)
    parser.add_argument('--encryption-key-ref')
    parser.add_argument('--secrets-ref')
    commands = parser.add_subparsers(dest='action', required=True)
    reserve = commands.add_parser('reserve')
    reserve.add_argument('attempt')
    reserve.add_argument('manifest', type=Path)
    for action in ('status', 'manifest', 'run', 'cancel', 'reconcile'):
        command = commands.add_parser(action)
        command.add_argument('attempt')
        command.add_argument('digest')
        if action == 'cancel':
            command.add_argument('--after-inspection', action='store_true')
    commands.add_parser('serve').add_argument('socket', type=Path)
    commands.add_parser('control')
    activate = commands.add_parser('activate-first')
    activate.add_argument('attempt')
    activate.add_argument('digest')
    activate.add_argument('--acceptance-evidence', required=True)
    abandon = commands.add_parser('abandon-publication')
    abandon.add_argument('attempt')
    abandon.add_argument('publisher')
    abandon.add_argument('--terminal-evidence', required=True)
    reconcile_external = commands.add_parser('reconcile-external')
    reconcile_external.add_argument('attempt')
    reconcile_external.add_argument('digest')
    reconcile_external.add_argument('--operation-id')
    reconcile_external.add_argument('--terminal-evidence', required=True)
    args = parser.parse_args(sys.argv[2:])
    prepare_state(args)

    def execute(contents, path, attempt, lock, report):
        return launch(args, contents, path, attempt, lock, report)

    def verify_candidate(contents):
        current = accepted_releases(args)['current']
        predecessor = load_manifest(current.encode()) if current else None
        approved_compatibility(json.loads(contents), predecessor, args.compatibility_proof)

    delivery = Delivery(args.state_dir, args.project_name, load_manifest, execute,
                        lambda source: verify_source(args, source), verify_candidate)
    if args.action == 'serve':
        return serve(delivery, args.socket, emit)
    if args.action == 'control':
        emit(delivery.control(sys.stdin.buffer))
        return 0
    if args.action == 'abandon-publication':
        evidence = args.terminal_evidence.strip()
        if not evidence or len(evidence) > 512:
            raise ValueError('provide the inspected terminal publisher and registry evidence reference')
        emit(delivery.publication(args.attempt, args.publisher, 'abandoned', evidence=evidence))
        return 0
    if args.action == 'activate-first':
        return activate_first(args)
    if args.action == 'reconcile-external':
        return reconcile_external_command(args)
    if args.action == 'reserve':
        emit(delivery.reserve(args.attempt, args.manifest.read_bytes()))
        return 0
    if args.action == 'run':
        return delivery.run(args.attempt, args.digest, emit)
    if args.action == 'cancel':
        emit(delivery.cancel(args.attempt, args.digest, args.after_inspection))
        return 0
    emit(getattr(delivery, args.action)(args.attempt, args.digest))
    return 0


def main():
    if sys.argv[1:2] == ['delivery']:
        return delivery_main()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('manifest', type=Path)
    common_arguments(parser)
    parser.set_defaults(compatibility_proof=None)
    args = parser.parse_args()
    contents = args.manifest.read_bytes()
    source, _, digest = load_manifest(contents)
    prepare_state(args)
    with project_lock(args.state_dir) as lock:
        if (args.state_dir / 'delivery.json').exists():
            raise ValueError('use delivery run with the reserved attempt and digest')
        path = args.state_dir / 'status.json'
        existing = json.loads(path.read_bytes()) if path.exists() else {}
        if existing.get('manifestSha256') != digest or not (
            existing.get('switchStarted') or existing.get('outcome') == 'succeeded'
        ):
            verify_source(args, source)
        return launch(args, contents, path, str(uuid4()), lock, emit)


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError, ValueError, DockerCommandFailed, CommandOutcomeUnknown) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
