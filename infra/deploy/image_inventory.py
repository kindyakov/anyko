"""Collect versioned recovery pins and evaluate the local image cleanup plan."""

from hashlib import sha256
import json
import re
from typing import NamedTuple

from delivery import Delivery, read_json, validate_identity
from publish import COMPONENTS, REPOSITORY
from release import load_manifest


PACKAGES = {f'ghcr.io/{REPOSITORY}/{role}': role for role in COMPONENTS}
IMAGE_ID = re.compile(r'sha256:[a-f0-9]{64}')
MAX_IMAGES = 4096
MAX_POINTS = 4096


class ReleaseEvidence(NamedTuple):
    current: str
    previous: str | None
    active: str | None
    history: list[str]
    checkpoint_points: set[str]


def manifest(data):
    return load_manifest(data.encode('utf-8'))


def release_evidence(args):
    directory = args.state_dir
    delivery = Delivery(directory, args.project_name, load_manifest, None)
    state = delivery.read()
    if len(state['attempts']) > MAX_IMAGES:
        raise ValueError('release ledger exceeds inventory limit')
    successful = []
    checkpoint_points = set()
    pending = state['pending']
    if pending is not None and pending not in state['attempts']:
        raise ValueError('pending release is absent from the reservation ledger')
    for attempt, record in state['attempts'].items():
        validate_identity(attempt, record['manifestSha256'])
        source, _, digest = manifest(record['manifest'])
        if (record['attempt'], record['project'], record['sourceSha'], record['manifestSha256']) != (
            attempt, args.project_name, source, digest,
        ):
            raise ValueError('invalid reservation evidence')
        receipt = delivery.receipt(state, record)
        if receipt.get('recoveryPoint'):
            checkpoint_points.add(receipt['recoveryPoint'])
        if receipt['outcome'] == 'succeeded':
            successful.append(record['manifest'])
        elif attempt != pending and receipt['outcome'] not in ('cancelled', 'rolled_back', 'stale'):
            raise ValueError('unreconciled release missing from pending state')

    path = directory / 'accepted.json'
    if path.exists():
        state_accepted = read_json(path)
        current, previous = state_accepted['current'], state_accepted['previous']
        if state_accepted['project'] != args.project_name or not current:
            raise ValueError('missing accepted release for this project')
        history = state_accepted.get('history', [])
        if not isinstance(history, list) or len(history) > 5:
            raise ValueError('invalid accepted history')
        if history and (history[-1] != current or (previous and history[-2:-1] != [previous])):
            raise ValueError('accepted history disagrees with current and previous')
        if successful and current != successful[-1] and (
            pending is None or current != state['attempts'][pending]['manifest']
        ):
            raise ValueError('accepted release disagrees with delivery receipts')
    else:
        history = []
        if not successful:
            raise ValueError('missing accepted release evidence; adopt the exact current manifest')
        current = successful[-1]
        previous = successful[-2] if len(successful) > 1 else None

    legacy = directory / 'status.json'
    recent = list(dict.fromkeys([*history, *filter(None, (previous, current))]))
    accepted = [*filter(lambda item: item not in recent, successful), *recent][-5:]
    if legacy.exists():
        receipt = read_json(legacy)
        if receipt.get('recoveryPoint'):
            checkpoint_points.add(receipt['recoveryPoint'])
        if (receipt['project'] != args.project_name or receipt['outcome'] != 'succeeded'
                or (len(accepted) < 5 and receipt['manifestSha256'] not in {
                    manifest(item)[2] for item in accepted
                })):
            raise ValueError('legacy accepted release history is incomplete')
    active = state['attempts'][pending]['manifest'] if pending else None
    return ReleaseEvidence(current, previous, active, accepted, checkpoint_points)


def recovery_evidence(args, current, lock):
    from botocore.exceptions import BotoCoreError, ClientError

    try:
        return read_archive(args, current, lock)
    except (BotoCoreError, ClientError) as error:
        raise ValueError('recovery archive inventory could not be verified') from error


def read_archive(args, current, lock):
    from recovery import JOURNAL, Project, clients, point_prefix
    from release import private_file

    for path in (args.env_file, args.bootstrap_env_file, args.operator_storage_file):
        private_file(path)
    args.release_lock = lock
    project = Project(args, current.encode())
    credentials = read_json(args.operator_storage_file)
    if set(credentials) != {'S3_ACCESS_KEY', 'S3_SECRET_KEY', 'RECOVERY_S3_ACCESS_KEY', 'RECOVERY_S3_SECRET_KEY'}:
        raise ValueError('invalid operator storage credential fields')
    _, archive, _ = clients({**project.settings, **credentials})
    if archive.client.get_bucket_versioning(Bucket=archive.name).get('Status') != 'Enabled':
        raise ValueError('recovery catalogue requires a versioned archive')
    if archive.client.head_object(Bucket=archive.name, Key=archive.prefix + JOURNAL).get('VersionId') in (
        None, 'null',
    ):
        raise ValueError('recovery archive initialization is missing')
    prefix = archive.prefix + 'points/'
    points = {}
    manifests = {}
    paginator = archive.client.get_paginator('list_object_versions')
    for index, page in enumerate(paginator.paginate(Bucket=archive.name, Prefix=prefix)):
        if index >= MAX_POINTS:
            raise ValueError('recovery inventory exceeds page limit')
        for entry in page.get('DeleteMarkers', []):
            if entry['Key'].endswith(('/point.json', '/manifest.json')):
                raise ValueError('recovery catalogue contains a deletion marker')
        for entry in page.get('Versions', []):
            relative = entry['Key'].removeprefix(prefix)
            match = re.fullmatch(r'([^/]+)/(point|manifest)\.json', relative)
            if not match:
                continue
            point, kind = match.groups()
            point_prefix(point)
            records = points if kind == 'point' else manifests
            if point in records or not entry['IsLatest'] or entry['VersionId'] in ('null', ''):
                raise ValueError('recovery catalogue has ambiguous versions')
            records[point] = entry
            if len(records) > MAX_POINTS:
                raise ValueError('recovery inventory exceeds point limit')
    if points.keys() != manifests.keys():
        raise ValueError('recovery catalogue contains an incomplete point')

    def read(entry, limit):
        response = archive.client.get_object(Bucket=archive.name, Key=entry['Key'],
                                             VersionId=entry['VersionId'])
        with response['Body'] as body:
            data = body.read(limit + 1)
        if len(data) > limit or response['VersionId'] != entry['VersionId']:
            raise ValueError('invalid recovery object evidence')
        return data

    result = {}
    for point, entry in points.items():
        catalog = json.loads(read(entry, 64 * 1024 * 1024))
        source, images, digest = manifest(read(manifests[point], 8192).decode('utf-8'))
        if (catalog['schema'], catalog['point'], catalog['sourceSha'], catalog['images'],
                catalog['manifestSha256']) != (1, point, source, images, digest):
            raise ValueError('recovery point does not match its immutable manifest')
        result[point] = {'sourceSha': source, 'manifestSha256': digest, 'images': images}
    return result


def docker_ids(output, pattern):
    values = sorted(set(output.splitlines()))
    if len(values) > MAX_IMAGES or any(not pattern.fullmatch(value) for value in values):
        raise ValueError('Docker inventory exceeds its bounds or contains unknown IDs')
    return values


def local_inventory(docker, protected_refs):
    def inspect(kind, reference):
        item, = json.loads(docker(kind, 'inspect', reference))
        return item

    protected = {}
    for ref in sorted(protected_refs):
        item = inspect('image', ref)
        if ref not in (item['RepoDigests'] or []) or not IMAGE_ID.fullmatch(item['Id']):
            raise ValueError('Docker does not report the protected immutable reference')
        protected.setdefault(item['Id'], []).append(ref)
    for container in docker_ids(docker('container', 'ls', '-aq', '--no-trunc'), re.compile('[a-f0-9]{64}')):
        item = inspect('container', container)
        if item['Id'] != container or not IMAGE_ID.fullmatch(item['Image']):
            raise ValueError('container image evidence is incomplete')
        protected.setdefault(item['Image'], []).append('container:' + container)

    candidates = []
    for identifier in docker_ids(docker('image', 'ls', '-aq', '--no-trunc'), IMAGE_ID):
        if identifier in protected:
            continue
        item = inspect('image', identifier)
        if item['Id'] != identifier:
            raise ValueError('Docker image inventory changed')
        tags = item['RepoTags'] or []
        digests = item['RepoDigests'] or []
        refs = sorted(set(tags + digests))
        if not refs:
            continue
        repos = {ref.rsplit('@', 1)[0] if '@' in ref else ref.rsplit(':', 1)[0] for ref in refs}
        if len(repos) != 1 or not repos <= PACKAGES.keys():
            continue
        package, = repos
        labels = item['Config']['Labels'] or {}
        source = labels.get('org.opencontainers.image.revision', '')
        if (labels.get('io.anyko.component') != PACKAGES[package]
                or not re.fullmatch('[a-f0-9]{40}', source)):
            continue
        # Docker's non-forced removal by ID is conservative about aliases.
        candidates.append({'id': identifier, 'references': refs, 'sourceSha': source})
    return protected, candidates


def plan_digest(plan):
    return sha256(json.dumps(plan, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
