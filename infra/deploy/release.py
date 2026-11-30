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

from delivery import Delivery, atomic_json, project_lock, serve


ROLES = ('postgres', 'redis', 'mineru', 'migrator', 'worker', 'api', 'web')
IMAGE_REF = re.compile(r'[a-z0-9][a-z0-9./_:-]*@sha256:[a-f0-9]{64}')
HOST = re.compile(r'https://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?')
COMPOSE = Path(__file__).resolve().parents[1] / 'compose/dokploy.yml'
SETTINGS = (
    'ANYKO_DOMAIN', 'TRAEFIK_NETWORK', 'TRAEFIK_CERT_RESOLVER',
    'POSTGRES_PASSWORD', 'S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY',
    'S3_SECRET_KEY', 'LLM_CONFIG_ENCRYPTION_KEY', 'AUTH_SECRET',
    'RECOVERY_INSTALLATION', 'RECOVERY_S3_ENDPOINT', 'RECOVERY_S3_BUCKET',
    'RECOVERY_S3_ACCESS_KEY', 'RECOVERY_S3_SECRET_KEY',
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


def docker_command(args, env, lock=()):
    result = subprocess.run(
        args, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True, encoding='utf-8', errors='replace', check=False, pass_fds=lock,
    )
    if result.returncode:
        raise DockerCommandFailed(result.returncode)
    return result.stdout.strip()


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


def private_file(path):
    if not path.is_file() or (os.name == 'posix' and path.stat().st_mode & 0o077):
        raise ValueError('secret files must exist and be accessible only to the operator')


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
    compatible = previous is not None and compatibility(json.loads(contents)) == previous[2]
    if compatible:
        compatible = all(images[role] == previous[1][role] for role in ('postgres', 'redis'))
    maintenance = previous is not None and not compatible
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
    env.update(ANYKO_RELEASE=release, ANYKO_BOOTSTRAP_ENV_FILE=str(args.bootstrap_env_file.resolve()))
    compose_args = (
        'compose', '--project-name', args.project_name, '--file', str(COMPOSE),
        '--env-file', str(args.env_file.resolve()), '--profile', 'operator',
    )
    # The same flock remains held while an orphaned Docker CLI operation finishes.
    args.release_lock = (lock,) if os.name == 'posix' else ()

    def docker(*command):
        return docker_command([args.docker, *command], env, args.release_lock)

    def compose(*command):
        return docker(*compose_args, *command)

    def up(*services):
        compose('up', '-d', '--no-deps', '--wait', '--wait-timeout', '180', '--pull', 'never', *services)

    def one_shot(service, *command, options=()):
        return compose('run', '-T', '--rm', '--no-deps', '--pull', 'never', *options, service, *command)

    def fence(action):
        if args.maintenance_command is None:
            raise ValueError('maintenance command is unavailable')
        docker_command([str(args.maintenance_command.resolve()), action, args.project_name,
                        status['attempt'], digest], env, args.release_lock)

    def migrate(resume):
        name = f"{args.project_name}-migration-{status['attempt']}"
        if resume:
            container, = json.loads(docker('container', 'inspect', name))
            config = container['Config']
            labels = config['Labels']
            if (config['Image'] != images['migrator']
                    or labels.get('com.docker.compose.project') != args.project_name
                    or labels.get('com.docker.compose.service') != 'migrator'
                    or labels.get('io.anyko.release-attempt') != status['attempt']
                    or container['State']['Status'] != 'exited' or container['State']['ExitCode'] != 0
                    or container['State']['OOMKilled'] or container['State']['Error']):
                raise ValueError('migration has no verified successful exit')
        else:
            compose('run', '-T', '--no-deps', '--pull', 'never', '--name', name,
                    '--label', f"io.anyko.release-attempt={status['attempt']}", 'migrator')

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
        if maintenance:
            stage('activate')
            fence('open')
        history = list(dict.fromkeys([
            *accepted.get('history', []), *filter(None, (prior, manifest)),
        ]))[-5:]
        atomic_json(args.state_dir / 'accepted.json', {
            'project': args.project_name, 'current': manifest, 'previous': prior,
            'history': history,
        })
        if maintenance:
            status['maintenance'] = False
        status.update(outcome='succeeded', stage='smoke')
        save_status(status)
        log_phase(status['stage'], 'succeeded')
        return 0

    try:
        if interrupted_migration:
            try:
                migrate(resume=True)
            except (RuntimeError, OSError, ValueError, KeyError, TypeError):
                log_phase('migrate', 'blocked', errorCode='RELEASE_MIGRATION_UNVERIFIED')
                report(status)
                return 1
        if not interrupted_migration and not status.get('smokeAccepted'):
            stage('preflight')
        recovery = args.state_dir / 'recovery.json'
        if recovery.exists():
            receipt = json.loads(recovery.read_text(encoding='utf-8'))
            if (receipt.get('project') != args.project_name or receipt.get('outcome') != 'activated'
                    or (previous is None and not committed and receipt.get('manifestSha256') != digest)):
                raise ValueError('release blocked by offline recovery receipt')
        for path in (args.env_file, args.bootstrap_env_file):
            private_file(path)
        for path in args.storage_dir:
            if shutil.disk_usage(path).free < args.minimum_free_gib * 1024**3:
                raise ValueError('insufficient free space on image storage')
        verify_compose(json.loads(compose('config', '--format', 'json'))['services'], images)
        if not status.get('imagesReady'):
            stage('pull')
            compose('pull', '--policy', 'missing', *ROLES)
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
                    compose('stop', 'web', 'api', 'worker')
                    fence('hold')
                    stage('checkpoint')
                    status['recoveryPoint'] = maintenance_checkpoint(args, prior.encode())
                    fence('check')
                    save_status(status)
        if interrupted_migration:
            status['migrated'] = True
            save_status(status)
        if status.get('smokeAccepted'):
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

        stage('bootstrap')
        one_shot('bootstrap')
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
            smoke = json.loads(one_shot('smoke', options=options))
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
    except (RuntimeError, OSError, ValueError, KeyError, TypeError, ImportError) as error:
        status['outcome'] = 'failed'
        if isinstance(error, DockerCommandFailed):
            log_phase(status['stage'], 'failed', errorCode='DOCKER_COMMAND_FAILED',
                      exitCode=error.exit_code)
        else:
            code = 'RELEASE_IO_FAILED' if isinstance(error, OSError) else 'RELEASE_CHECK_FAILED'
            log_phase(status['stage'], 'failed', errorCode=code)
        if (compatible and not status.get('smokeAccepted')
                and (status['migrated'] or status['stage'] == 'dependencies')):
            status['failedStage'] = status['stage']
            return rollback()
        if status.get('maintenance'):
            try:
                fence('close')
            except (RuntimeError, OSError, ValueError):
                log_phase('maintenance', 'failed', errorCode='RELEASE_FENCE_RECHECK_FAILED')
            try:
                compose('stop', 'web', 'api', 'worker')
            except (RuntimeError, OSError, ValueError):
                log_phase('maintenance', 'failed', errorCode='RELEASE_WRITERS_STOP_FAILED')
        save_status(status)
        return 1


def common_arguments(parser):
    parser.add_argument('--env-file', type=Path, required=True)
    parser.add_argument('--bootstrap-env-file', type=Path, required=True)
    parser.add_argument('--state-dir', type=Path, required=True)
    parser.add_argument('--project-name', default='anyko')
    parser.add_argument('--ca-file', type=Path)
    parser.add_argument('--docker', default='docker')
    parser.add_argument('--storage-dir', action='append', default=[], type=Path)
    parser.add_argument('--minimum-free-gib', type=int, default=20)


def prepare_state(args):
    if args.minimum_free_gib < 1:
        raise ValueError('minimum free space must be positive')
    args.state_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    if os.name == 'posix':
        stat = args.state_dir.stat()
        if stat.st_uid != os.getuid() or stat.st_mode & 0o077:
            raise ValueError('state directory must be private and owned by the executor')


def delivery_main():
    parser = argparse.ArgumentParser(description='Coordinate one pending release per Compose project')
    common_arguments(parser)
    parser.add_argument('--maintenance-command', type=Path)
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
    args = parser.parse_args(sys.argv[2:])
    prepare_state(args)

    def execute(contents, path, attempt, lock, report):
        return launch(args, contents, path, attempt, lock, report)

    delivery = Delivery(args.state_dir, args.project_name, load_manifest, execute)
    if args.action == 'serve':
        return serve(delivery, args.socket, emit)
    if args.action == 'control':
        emit(delivery.control(sys.stdin.buffer))
        return 0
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
    args = parser.parse_args()
    contents = args.manifest.read_bytes()
    load_manifest(contents)
    prepare_state(args)
    with project_lock(args.state_dir) as lock:
        if (args.state_dir / 'delivery.json').exists():
            raise ValueError('use delivery run with the reserved attempt and digest')
        return launch(args, contents, args.state_dir / 'status.json', str(uuid4()), lock, emit)


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError, ValueError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
