"""Dokploy one-shot intake. Exit zero acknowledges the signal only."""

import json
from pathlib import Path
import socket
import sys


LIMIT = 512


def main(signal_path, socket_path):
    with Path(signal_path).open('rb') as stream:
        request = json.loads(stream.read(LIMIT + 1))
    if not isinstance(request, dict) or set(request) != {'attempt', 'manifestSha256'}:
        raise ValueError('invalid release signal')
    frame = json.dumps(request, separators=(',', ':')).encode() + b'\n'
    if len(frame) > LIMIT:
        raise ValueError('release signal exceeds size limit')
    with socket.socket(socket.AF_UNIX) as connection:
        connection.settimeout(5)
        connection.connect(socket_path)
        connection.sendall(frame)
        connection.shutdown(socket.SHUT_WR)
        with connection.makefile('rb') as stream:
            response = json.loads(stream.readline(LIMIT + 1))
    if response != {**request, 'received': True}:
        raise ValueError('executor did not accept this signal')
    print(json.dumps(response))


if __name__ == '__main__':
    try:
        main(*sys.argv[1:])
    except (OSError, ValueError) as error:
        sys.exit(str(error))
