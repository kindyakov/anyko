"""Read GHCR package versions and immutable OCI descriptor graphs."""

from base64 import b64encode
from datetime import datetime, timezone
from hashlib import sha256
import json
from urllib.parse import quote, urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

from image_inventory import IMAGE_ID, MAX_IMAGES, PACKAGES


INDEX = (
    'application/vnd.oci.image.index.v1+json',
    'application/vnd.docker.distribution.manifest.list.v2+json',
)
MANIFEST = (
    'application/vnd.oci.image.manifest.v1+json',
    'application/vnd.docker.distribution.manifest.v2+json',
)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class Registry:
    def __init__(self, actor, token, *, fixture_origin=None):
        self.api = fixture_origin or 'https://api.github.com'
        self.oci = fixture_origin or 'https://ghcr.io'
        self.rest = {
            'Authorization': 'Bearer ' + token,
            'Accept': 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
        }
        self.basic = 'Basic ' + b64encode(f'{actor}:{token}'.encode()).decode()
        self.opener = build_opener(NoRedirect())
        self.tokens = {}

    def request(self, url, headers, *, method='GET', expected=200):
        with self.opener.open(Request(url, headers=headers, method=method), timeout=20) as response:
            if response.status != expected:
                raise ValueError(f'unexpected registry {method} response: {response.status}')
            data = response.read(4 * 1024 * 1024 + 1)
            if len(data) > 4 * 1024 * 1024:
                raise ValueError('registry response exceeds size limit')
            return data, response.headers

    def endpoint(self, repository):
        owner, package = repository.removeprefix('ghcr.io/').split('/', 1)
        return f'{self.api}/users/{owner}/packages/container/{quote(package, safe="")}/versions'

    def versions(self, repository):
        versions = {}
        ids = set()
        for page in range(1, 43):
            url = f'{self.endpoint(repository)}?state=active&per_page=100&page={page}'
            data, headers = self.request(url, self.rest)
            batch = json.loads(data)
            if not isinstance(batch, list) or len(batch) > 100:
                raise ValueError('invalid GHCR version page')
            for item in batch:
                digest, version = item['name'], item['id']
                tags = item['metadata']['container']['tags']
                if (not IMAGE_ID.fullmatch(digest) or type(version) is not int or version <= 0
                        or version in ids or digest in versions or item['metadata']['package_type'] != 'container'
                        or not isinstance(tags, list) or any(not isinstance(tag, str) for tag in tags)):
                    raise ValueError('ambiguous GHCR version identity')
                ids.add(version)
                versions[digest] = {
                    'id': version, 'digest': digest, 'createdAt': item['created_at'], 'tags': sorted(tags),
                }
            if len(versions) > MAX_IMAGES:
                raise ValueError('GHCR inventory exceeds version limit')
            next_page = 'rel="next"' in headers.get('Link', '')
            if not next_page and len(batch) < 100:
                return versions
            if not batch:
                raise ValueError('invalid GHCR pagination')
        raise ValueError('GHCR pagination exceeds limit')

    def descriptors(self, repository, digest):
        name = repository.removeprefix('ghcr.io/')
        if repository not in self.tokens:
            query = urlencode({'service': 'ghcr.io', 'scope': f'repository:{name}:pull'})
            data, _ = self.request(self.oci + '/token?' + query, {'Authorization': self.basic})
            self.tokens[repository] = json.loads(data)['token']
        data, headers = self.request(f'{self.oci}/v2/{name}/manifests/{digest}', {
            'Accept': ', '.join(INDEX + MANIFEST),
            'Authorization': 'Bearer ' + self.tokens[repository],
        })
        if 'sha256:' + sha256(data).hexdigest() != digest:
            raise ValueError('OCI bytes do not match requested digest')
        document = json.loads(data)
        media_type = headers['Content-Type'].split(';', 1)[0]
        if document['schemaVersion'] != 2 or document.get('mediaType', media_type) != media_type:
            raise ValueError('unknown OCI manifest schema')
        if media_type in INDEX:
            nested = document['manifests']
            blobs = []
        elif media_type in MANIFEST:
            nested = []
            blobs = [document['config'], *document['layers']]
        else:
            raise ValueError('unknown OCI manifest media type')
        if 'subject' in document:
            nested = [*nested, document['subject']]

        def descriptor(row):
            if (not IMAGE_ID.fullmatch(row['digest']) or type(row['size']) is not int or row['size'] < 0
                    or not isinstance(row['mediaType'], str)):
                raise ValueError('invalid OCI descriptor')
            return row['digest']

        if any(row['mediaType'] not in INDEX + MANIFEST for row in nested):
            raise ValueError('unknown child OCI descriptor type')
        return [descriptor(row) for row in nested], [descriptor(row) for row in blobs]

    def delete(self, repository, version):
        self.request(f'{self.endpoint(repository)}/{version}', self.rest, method='DELETE', expected=204)


def remote_inventory(registry, pins, now):
    protected = {}
    candidates = []
    threshold = now.timestamp() - 30 * 86400
    for repository in sorted(PACKAGES):
        versions = registry.versions(repository)
        reasons = {digest: sorted(labels) for digest, labels in pins[repository].items()}
        if reasons.keys() - versions.keys():
            raise ValueError(f'GHCR inventory is missing a pinned release version in {repository}')
        for digest, version in versions.items():
            created = datetime.fromisoformat(version['createdAt'].replace('Z', '+00:00'))
            if created.tzinfo is None or created > now:
                raise ValueError('invalid GHCR version timestamp')
            if created.timestamp() > threshold:
                reasons.setdefault(digest, []).append('younger-than-30-days')

        # Traverse all visible manifests so removing a child cannot strand an
        # older parent that stays behind when this bounded batch is applied.
        edges = {}
        pending = set(versions) | reasons.keys()
        incoming = set()
        while pending:
            digest = pending.pop()
            if len(edges) >= MAX_IMAGES:
                raise ValueError('OCI graph exceeds manifest limit')
            nested, blobs = registry.descriptors(repository, digest)
            edges[digest] = nested + blobs
            pending.update(set(nested) - edges.keys())
            incoming.update(edges[digest])

        queue = list(reasons)
        while queue:
            parent = queue.pop()
            for child in edges.get(parent, []):
                if child not in reasons:
                    reasons[child] = ['descriptor-of:' + parent]
                    if child in edges:
                        queue.append(child)
        protected[repository] = dict(sorted(reasons.items()))
        for digest, version in sorted(versions.items()):
            if digest not in reasons and digest not in incoming:
                candidates.append({'repository': repository, **version})
    return protected, candidates
