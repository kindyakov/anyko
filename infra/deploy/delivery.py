"""Durable release reservation and local intake for the Linux executor."""

from contextlib import contextmanager
from hashlib import sha256
import json
import os
import re
import socket
import sys
import tempfile
import threading
import time


ATTEMPT = re.compile(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}')
DIGEST = re.compile(r'[a-f0-9]{64}')
PUBLISHER = re.compile(r'[1-9][0-9]{0,19}-[1-9][0-9]{0,9}')
MAX_MANIFEST = 8192
MAX_SIGNAL = 512


class Busy(ValueError):
    pass


class StaleSource(ValueError):
    pass


class SourceUnavailable(ValueError):
    pass


@contextmanager
def project_lock(directory, *, publication=None, external_reconciliation=False, activation=None):
    with (directory / 'delivery.lock').open('ab') as lock:
        try:
            if os.name == 'nt':
                import msvcrt
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise Busy('another release operation owns the project lock') from error
        if (directory / 'running').exists():
            raise Busy('an earlier executor owns state/running')
        if (directory / 'registry-delete.json').exists():
            raise Busy('registry deletion outcome must be reconciled')
        if (directory / 'external-command.json').exists() and not external_reconciliation:
            raise Busy('external command outcome must be reconciled')
        accepted = directory / 'accepted.json'
        if accepted.exists():
            gate = read_json(accepted).get('gate', {})
            if gate.get('phase') == 'authorized' and gate['attempt'] != activation:
                raise Busy('ingress activation must be reconciled')
        claim = directory / 'publication.json'
        if claim.exists():
            owner = read_json(claim)['attempt']
            validate_identity(owner, '0' * 64)
            if owner != publication:
                raise Busy('publication owns the image catalogue')
        yield lock.fileno()


def sync_directory(path):
    if os.name == 'posix':
        descriptor = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)


def atomic_json(path, value):
    with tempfile.NamedTemporaryFile(
        mode='w', encoding='utf-8', dir=path.parent, delete=False,
    ) as stream:
        temporary = path.parent / os.path.basename(stream.name)
        try:
            json.dump(value, stream)
            stream.flush()
            os.fsync(stream.fileno())
        except BaseException:
            stream.close()
            temporary.unlink(missing_ok=True)
            raise
    try:
        temporary.replace(path)
        sync_directory(path.parent)
    finally:
        temporary.unlink(missing_ok=True)


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8'))


def validate_identity(attempt, digest):
    if not isinstance(attempt, str) or not ATTEMPT.fullmatch(attempt):
        raise ValueError('invalid attempt identifier')
    if not isinstance(digest, str) or not DIGEST.fullmatch(digest):
        raise ValueError('invalid manifest digest')


class Delivery:
    def __init__(self, directory, project, load_manifest, execute, verify_source=None, verify_candidate=None):
        self.directory = directory
        self.project = project
        self.load_manifest = load_manifest
        self.execute = execute
        self.verify_source = verify_source
        self.verify_candidate = verify_candidate
        self.ledger = directory / 'delivery.json'

    def read(self):
        try:
            state = read_json(self.ledger)
        except FileNotFoundError:
            return {'project': self.project, 'pending': None, 'attempts': {}}
        if state['project'] != self.project:
            raise ValueError('delivery state belongs to a different Compose project')
        return state

    def checkpoint(self, attempt):
        return self.directory / f'{attempt}.json'

    def find(self, state, attempt, digest):
        validate_identity(attempt, digest)
        record = state['attempts'].get(attempt)
        if record is None or record['manifestSha256'] != digest:
            raise ValueError('unknown attempt or manifest digest')
        return record

    def receipt(self, state, record):
        identity = {
            key: record[key] for key in ('attempt', 'sourceSha', 'manifestSha256', 'project')
        }
        path = self.checkpoint(record['attempt'])
        try:
            result = read_json(path)
        except FileNotFoundError:
            result = {**identity, 'stage': 'delivery', 'outcome': record['intake']}
        if any(result[key] != value for key, value in identity.items()):
            raise ValueError('release checkpoint does not match reservation')
        if record['intake'] in ('cancelled', 'stale'):
            result = {**result, 'outcome': record['intake']}
        return {**result, 'pending': state['pending'] == record['attempt']}

    def begin_publication(self, attempt, publisher, token):
        validate_identity(attempt, '0' * 64)
        self.validate_publisher(publisher)
        ownership = self.publisher_token(token)
        with project_lock(self.directory):
            state = self.read()
            if state['pending'] is not None or attempt in state['attempts']:
                raise ValueError('publication requires a new attempt with no pending release')
            path = self.directory / f'publication-{attempt}-{publisher}.json'
            if path.exists():
                raise ValueError('this publisher was fenced')
            atomic_json(self.directory / 'publication.json', {
                'attempt': attempt, 'publisher': publisher, 'phase': 'publishing',
                'ownership': ownership,
            })
        return {'publication': attempt, 'publisher': publisher}

    @staticmethod
    def validate_publisher(publisher):
        if not isinstance(publisher, str) or not PUBLISHER.fullmatch(publisher):
            raise ValueError('invalid publisher identity')

    @staticmethod
    def publisher_token(token):
        if not isinstance(token, str) or not DIGEST.fullmatch(token):
            raise ValueError('invalid publication token')
        return sha256(token.encode()).hexdigest()

    def publication(self, attempt, publisher, phase, *, token=None, evidence=None, candidate_digest=None):
        validate_identity(attempt, '0' * 64)
        self.validate_publisher(publisher)
        with project_lock(self.directory, publication=attempt):
            path = self.directory / 'publication.json'
            claim = read_json(path)
            if (claim['attempt'], claim.get('publisher')) != (attempt, publisher):
                raise ValueError('publication belongs to a different owner')
            if evidence is None and claim.get('ownership') != self.publisher_token(token):
                raise ValueError('invalid publication ownership')
            if phase == 'finished':
                validate_identity(attempt, candidate_digest)
                if claim.get('candidateSha256', candidate_digest) != candidate_digest:
                    raise ValueError('finished publication already belongs to different candidate bytes')
                atomic_json(path, {**claim, 'phase': phase, 'candidateSha256': candidate_digest})
                return {'publication': attempt, 'publisher': publisher, 'phase': phase}
            if claim['phase'] != 'finished' and not evidence:
                raise ValueError('publication requires terminal publisher and registry evidence')
            self.abandon_claim(path, claim, evidence)
            return {'publication': attempt, 'publisher': publisher, 'phase': 'abandoned'}

    def abandon_claim(self, path, claim, evidence):
        atomic_json(self.directory / f"publication-{claim['attempt']}-{claim['publisher']}.json", {
            **claim, 'phase': 'abandoned', 'evidence': evidence,
        })
        path.unlink()
        sync_directory(self.directory)

    def reserve(self, attempt, contents, *, publisher=None, token=None):
        if len(contents) > MAX_MANIFEST:
            raise ValueError('manifest exceeds size limit')
        manifest = contents.decode('utf-8')
        source, _, digest = self.load_manifest(contents)
        validate_identity(attempt, digest)
        with project_lock(self.directory, publication=attempt if publisher else None):
            state = self.read()
            claim = self.directory / 'publication.json'
            if publisher:
                self.validate_publisher(publisher)
                owner = read_json(claim)
                if (owner.get('publisher'), owner.get('phase'), owner.get('ownership')) != (
                    publisher, 'finished', self.publisher_token(token),
                ):
                    raise ValueError('reservation requires the finished publication owner')
                candidate = json.loads(contents)
                published_bytes = contents
                if isinstance(candidate.get('rollbackCompatibility'), dict):
                    published_bytes = json.dumps(
                        {**candidate, 'rollbackCompatibility': 'unverified'}, indent=2,
                    ).encode() + b'\n'
                if sha256(published_bytes).hexdigest() != owner['candidateSha256']:
                    self.abandon_claim(claim, owner, 'candidate bytes differed from the finished publication')
                    raise ValueError('candidate bytes do not match the finished publication')
            if attempt in state['attempts']:
                if publisher:
                    result = self.receipt(state, self.find(state, attempt, digest))
                    claim.unlink()
                    sync_directory(self.directory)
                    return result
                return self.receipt(state, self.find(state, attempt, digest))
            if state['pending'] is not None:
                raise ValueError('a prior release is pending reconciliation')
            if any(record['manifestSha256'] == digest for record in state['attempts'].values()):
                raise ValueError('manifest is already bound to an earlier attempt')
            legacy = self.directory / 'status.json'
            if legacy.exists():
                previous = read_json(legacy)
                if previous['outcome'] != 'succeeded' or previous['project'] != self.project:
                    raise ValueError('reconcile the legacy release before reserving a delivery')
                if previous['manifestSha256'] == digest:
                    raise ValueError('this manifest was already accepted by the manual release')
            try:
                self.verify_source(source)
            except StaleSource:
                if publisher:
                    self.abandon_claim(claim, owner, 'authenticated upstream rejected the finished candidate')
                raise
            if self.verify_candidate:
                try:
                    self.verify_candidate(contents)
                except ValueError:
                    if publisher:
                        self.abandon_claim(claim, owner, 'candidate failed protected admission validation')
                    raise
            record = {
                'attempt': attempt, 'sourceSha': source, 'manifestSha256': digest,
                'project': self.project, 'intake': 'reserved', 'manifest': manifest,
            }
            state['attempts'][attempt] = record
            state['pending'] = attempt
            atomic_json(self.ledger, state)
            if publisher:
                claim.unlink()
                sync_directory(self.directory)
            return self.receipt(state, record)

    def reconcile_publication(self, attempt, digest):
        validate_identity(attempt, digest)
        with project_lock(self.directory, publication=attempt):
            state = self.read()
            record = self.find(state, attempt, digest)
            path = self.directory / 'publication.json'
            claim = read_json(path)
            if claim['attempt'] != attempt or claim['phase'] != 'finished':
                raise ValueError('publication has no finished reservation to reconcile')
            path.unlink()
            sync_directory(self.directory)
            return self.receipt(state, record)

    def status(self, attempt, digest):
        state = self.read()
        return self.receipt(state, self.find(state, attempt, digest))

    def manifest(self, attempt, digest):
        record = self.find(self.read(), attempt, digest)
        return {'manifest': record['manifest']}

    def submit(self, attempt, digest):
        try:
            with project_lock(self.directory):
                state = self.read()
                record = self.find(state, attempt, digest)
                if state['pending'] != attempt or record['intake'] == 'cancelled':
                    raise ValueError('attempt is stale or cancelled')
                if record['intake'] == 'reserved' and not self.checkpoint(attempt).exists():
                    record['intake'] = 'queued'
                    atomic_json(self.ledger, state)
                return self.receipt(state, record)
        except Busy:
            result = self.status(attempt, digest)
            if not result['pending'] or result['outcome'] in ('reserved', 'cancelled'):
                raise
            return result

    def run(self, attempt, digest, report, *, queued_only=False):
        with project_lock(self.directory, activation=attempt) as lock:
            state = self.read()
            record = self.find(state, attempt, digest)
            result = self.receipt(state, record)
            if result['outcome'] == 'succeeded':
                report(result)
                return 0
            if result['outcome'] in ('rolled_back', 'stale'):
                report(result)
                return 1
            if not result['pending'] or result['outcome'] == 'cancelled':
                raise ValueError('attempt is stale or cancelled')
            if queued_only and result['outcome'] != 'queued':
                return 0
            contents = record['manifest'].encode('utf-8')
            if self.load_manifest(contents)[2] != digest:
                raise ValueError('stored manifest does not match reservation')
            if not any(result.get(key) for key in ('switchStarted', 'maintenance')):
                try:
                    self.verify_source(record['sourceSha'])
                except StaleSource as error:
                    record['intake'] = 'stale'
                    state['pending'] = None
                    atomic_json(self.ledger, state)
                    print(str(error), file=sys.stderr, flush=True)
                    report(self.receipt(state, record))
                    return 1
                except SourceUnavailable as error:
                    record['intake'] = 'source_unverified'
                    atomic_json(self.ledger, state)
                    print(str(error), file=sys.stderr, flush=True)
                    report(self.receipt(state, record))
                    return 1
            return self.execute(
                contents, self.checkpoint(attempt), attempt, lock,
                lambda status: report({**status, 'pending': True}),
            )

    def cancel(self, attempt, digest, after_inspection):
        with project_lock(self.directory):
            state = self.read()
            record = self.find(state, attempt, digest)
            result = self.receipt(state, record)
            if result['outcome'] in ('cancelled', 'succeeded', 'rolled_back') or not result['pending']:
                return result
            if result.get('maintenance') or result['stage'] == 'rollback':
                raise ValueError('resolve the maintenance or rollback state before cancelling')
            if result['outcome'] == 'running' and not after_inspection:
                raise ValueError('inspect the interrupted execution before cancelling')
            record['intake'] = 'cancelled'
            atomic_json(self.ledger, state)
            return self.receipt(state, record)

    def reconcile(self, attempt, digest):
        with project_lock(self.directory):
            state = self.read()
            record = self.find(state, attempt, digest)
            result = self.receipt(state, record)
            if result['pending']:
                if result['outcome'] not in ('succeeded', 'cancelled', 'rolled_back'):
                    raise ValueError('attempt must succeed, roll back or be cancelled before reconciliation')
                state['pending'] = None
                atomic_json(self.ledger, state)
            return self.receipt(state, record)

    def control(self, stream):
        request = stream.read(2 * MAX_MANIFEST + 1)
        if len(request) > 2 * MAX_MANIFEST:
            raise ValueError('control request exceeds size limit')
        data = json.loads(request)
        if not isinstance(data, dict):
            raise ValueError('invalid control request')
        action = data.get('action')
        if set(data) == {'action', 'attempt', 'publisher', 'token'}:
            if action == 'begin-publication':
                return self.begin_publication(data['attempt'], data['publisher'], data['token'])
            if action == 'abandon-publication':
                return self.publication(data['attempt'], data['publisher'], 'abandoned', token=data['token'])
        if action == 'publication-finished' and set(data) == {
            'action', 'attempt', 'publisher', 'token', 'candidateSha256',
        }:
            return self.publication(data['attempt'], data['publisher'], 'finished', token=data['token'],
                                    candidate_digest=data['candidateSha256'])
        if action == 'reserve' and set(data) == {'action', 'attempt', 'manifest'}:
            return self.reserve(data['attempt'], data['manifest'].encode('utf-8'))
        if action == 'reserve-published' and set(data) == {'action', 'attempt', 'manifest', 'publisher', 'token'}:
            self.validate_publisher(data['publisher'])
            return self.reserve(data['attempt'], data['manifest'].encode('utf-8'),
                                publisher=data['publisher'], token=data['token'])
        if action in ('status', 'manifest', 'reconcile', 'reconcile-publication') and set(data) == {
            'action', 'attempt', 'manifestSha256',
        }:
            return getattr(self, action.replace('-', '_'))(data['attempt'], data['manifestSha256'])
        if action == 'lookup' and set(data) == {'action', 'attempt'}:
            validate_identity(data['attempt'], '0' * 64)
            state = self.read()
            record = state['attempts'].get(data['attempt'])
            if record:
                result = self.receipt(state, record)
                claim = self.directory / 'publication.json'
                try:
                    owner = read_json(claim)
                    if owner['attempt'] == data['attempt']:
                        result['publicationClaim'] = True
                        result['publisher'] = owner.get('publisher')
                except FileNotFoundError:
                    pass
                return result
            return {'outcome': 'unknown'}
        raise ValueError('invalid control request')


def receive_signal(connection):
    message = bytearray()
    deadline = time.monotonic() + 3
    while b'\n' not in message and len(message) <= MAX_SIGNAL:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError('intake deadline expired')
        connection.settimeout(remaining)
        part = connection.recv(MAX_SIGNAL + 1 - len(message))
        if not part:
            break
        message.extend(part)
    if len(message) > MAX_SIGNAL or not message.endswith(b'\n'):
        raise ValueError('invalid intake frame')
    data = json.loads(message)
    if not isinstance(data, dict) or set(data) != {'attempt', 'manifestSha256'}:
        raise ValueError('invalid intake request')
    return data['attempt'], data['manifestSha256']


def receive_connections(delivery, listener):
    while True:
        connection, _ = listener.accept()
        with connection:
            try:
                result = delivery.submit(*receive_signal(connection))
                reply = {'received': True, 'attempt': result['attempt'], 'manifestSha256': result['manifestSha256']}
            except (ValueError, OSError):
                reply = {'received': False}
            try:
                connection.settimeout(1)
                connection.sendall(json.dumps(reply).encode('utf-8') + b'\n')
            except OSError:
                continue


def serve(delivery, path, report):
    # A separate lock prevents a second listener from unlinking a live socket.
    with project_lock(path.parent), socket.socket(socket.AF_UNIX) as listener:
        if path.exists():
            if not path.is_socket():
                raise ValueError('intake path must be a Unix socket')
            path.unlink()
        listener.bind(str(path))
        path.chmod(0o660)
        listener.listen(8)
        threading.Thread(target=receive_connections, args=(delivery, listener), daemon=True).start()
        try:
            while True:
                state = delivery.read()
                attempt = state['pending']
                if attempt:
                    record = state['attempts'][attempt]
                    if delivery.receipt(state, record)['outcome'] == 'queued':
                        try:
                            delivery.run(
                                attempt, record['manifestSha256'], report, queued_only=True,
                            )
                        except Busy:
                            pass
                        except ValueError as error:
                            print(str(error), file=sys.stderr, flush=True)
                time.sleep(0.25)
        finally:
            path.unlink(missing_ok=True)
