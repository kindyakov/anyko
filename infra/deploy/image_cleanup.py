"""Report or apply bounded Anyko image cleanup under the release project lock."""

import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import sys
from urllib.error import HTTPError
from uuid import uuid4

from delivery import atomic_json, project_lock, read_json, sync_directory
from ghcr import Registry, remote_inventory
from image_inventory import PACKAGES, local_inventory, manifest, plan_digest, recovery_evidence, release_evidence
from release import docker_command, emit, external_mutation, prepare_state


def retained_image_sets(releases, points, *, include_history=False):
    manifests = [('current', releases.current), ('previous', releases.previous), ('active', releases.active)]
    if include_history:
        manifests.extend((f'accepted:{index}', item) for index, item in enumerate(releases.history, start=1))
    retained = {}
    for reason, item in manifests:
        if item is not None:
            source, images, digest = manifest(item)
            retained[reason] = {'sourceSha': source, 'manifestSha256': digest, 'images': images}
    retained.update((f'recovery:{point}', release) for point, release in sorted(points.items()))
    return retained


def protection_reasons(retained):
    refs = {}
    for reason, release in retained.items():
        for ref in release['images'].values():
            refs.setdefault(ref, []).append(reason)
    return refs


def execute(args):
    prepare_state(args)
    with project_lock(args.state_dir) as lock:
        releases = release_evidence(args)
        if args.scope == 'local':
            def docker(*command):
                return docker_command([args.docker, *command], os.environ,
                                      (lock,) if os.name == 'posix' else (), args.command_timeout)

            retained = retained_image_sets(releases, {})
            pins = protection_reasons(retained)
            protected, inventory = local_inventory(docker, pins)

            def delete(item):
                with external_mutation(args, str(uuid4()), approval, f"local-image-delete:{item['id']}"):
                    docker('image', 'rm', '--no-prune', item['id'])

        else:
            points = recovery_evidence(args, releases.current, (lock,) if os.name == 'posix' else ())
            if releases.checkpoint_points - points.keys():
                raise ValueError('release receipts reference missing recovery points')
            gate = args.state_dir / 'recovery.json'
            if gate.exists():
                receipt = read_json(gate)
                if receipt['project'] != args.project_name or receipt['point'] not in points:
                    raise ValueError('recovery receipt has no matching point in the archive')
            retained = retained_image_sets(releases, points, include_history=True)
            refs = protection_reasons(retained)
            pins = {repo: {} for repo in PACKAGES}
            for ref, reasons in refs.items():
                repo, digest = ref.split('@')
                if repo in pins:
                    pins[repo][digest] = reasons
            registry = Registry(args.actor, args.token, fixture_origin=args.fixture_origin)
            protected, inventory = remote_inventory(registry, pins, datetime.now(timezone.utc))

            def delete(item):
                registry.delete(item['repository'], item['id'])

        candidates = inventory[:args.limit]
        evidence = {
            'schema': 1, 'scope': args.scope, 'project': args.project_name, 'limit': args.limit,
            'protected': protected, 'retained': retained,
            'candidates': candidates, 'eligibleCount': len(inventory),
        }
        approval = plan_digest(evidence)
        emit({**evidence, 'status': 'plan', 'approval': approval,
              'observedAt': datetime.now(timezone.utc).isoformat()})
        if not args.apply:
            return
        if args.approve != approval:
            raise ValueError('approval does not match the current cleanup plan')

        fence = args.state_dir / 'registry-delete.json'
        for item in candidates:
            if args.scope == 'ghcr':
                # Persist before sending any DELETE. HTTP timeout, process death
                # and an ambiguous response all leave mutation fenced.
                atomic_json(fence, {'approval': approval, 'candidate': item})
            delete(item)
            emit({'status': 'deleted', 'candidate': item, 'approval': approval})
            if args.scope == 'ghcr':
                fence.unlink()
                sync_directory(args.state_dir)
        emit({'status': 'applied', 'approval': approval, 'deletedCount': len(candidates)})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.set_defaults(minimum_free_gib=1)
    parser.add_argument('--state-dir', type=Path, required=True)
    parser.add_argument('--project-name', default='anyko')
    parser.add_argument('--docker', default='docker')
    parser.add_argument('--command-timeout', type=int, default=240)
    scopes = parser.add_subparsers(dest='scope', required=True)
    local = scopes.add_parser('local')
    remote = scopes.add_parser('ghcr')
    for command in (local, remote):
        command.add_argument('--apply', action='store_true')
        command.add_argument('--approve')
        command.add_argument('--limit', type=int, default=10)
    for name in ('env-file', 'bootstrap-env-file', 'operator-storage-file'):
        remote.add_argument('--' + name, type=Path, required=True)
    remote.add_argument('--control', action='store_true',
                        help='read a bounded workflow request on stdin via a forced SSH command')
    remote.add_argument('--fixture-origin', help='use loopback HTTP for isolated registry tests')
    args = parser.parse_args()
    if args.scope == 'ghcr':
        if args.control:
            if args.fixture_origin or args.apply or args.approve or args.limit != 10:
                parser.error('control reads its cleanup scope from stdin')
            data = sys.stdin.buffer.read(4097)
            if len(data) > 4096:
                raise ValueError('cleanup request exceeds size limit')
            request = json.loads(data)
            if set(request) != {'actor', 'token', 'limit', 'apply', 'approve'}:
                raise ValueError('unknown cleanup request fields')
            for key, value in request.items():
                setattr(args, key, value)
        else:
            args.actor = os.environ['ANYKO_GHCR_ACTOR']
            args.token = os.environ['ANYKO_GHCR_TOKEN']
        if args.fixture_origin and not re.fullmatch(r'http://127\.0\.0\.1:[0-9]{1,5}', args.fixture_origin):
            parser.error('fixture origin must be loopback HTTP')
        if (not re.fullmatch(r'[a-zA-Z0-9_-]+(?:\[bot\])?', args.actor)
                or not re.fullmatch(r'[a-zA-Z0-9_]{1,512}', args.token)):
            raise ValueError('invalid GHCR actor or token')
    if type(args.limit) is not int or not 1 <= args.limit <= 50:
        raise ValueError('deletion limit must be between 1 and 50')
    if type(args.apply) is not bool or args.apply != bool(args.approve):
        raise ValueError('apply requires explicit plan approval')
    if args.approve is not None and not re.fullmatch('[a-f0-9]{64}', args.approve):
        raise ValueError('invalid plan approval')
    execute(args)


if __name__ == '__main__':
    try:
        main()
    except HTTPError as error:
        error.close()
        emit({'status': 'blocked', 'reason': f'registry returned HTTP {error.code}'})
        sys.exit(1)
    except (AttributeError, ImportError, KeyError, OSError, RuntimeError, TypeError, ValueError) as error:
        emit({'status': 'blocked', 'reason': str(error)})
        sys.exit(1)
