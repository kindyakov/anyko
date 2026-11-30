"""Bound Docker client lifetime without assuming the daemon stopped the operation."""

from contextlib import contextmanager, ExitStack
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
from threading import Thread
from uuid import uuid4

from delivery import atomic_json, sync_directory


WATCHDOG_FAILURE = 222


class CommandOutcomeUnknown(RuntimeError):
    pass


def stop_process(process):
    if os.name == 'posix':
        try:
            os.killpg(process.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
    else:
        try:
            subprocess.run(['taskkill', '/PID', str(process.pid), '/T', '/F'],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           timeout=3, check=False)
        except (subprocess.TimeoutExpired, FileNotFoundError):
            if process.poll() is None:
                process.terminate()
    try:
        process.wait(timeout=2)
    except subprocess.TimeoutExpired:
        pass
    finally:
        if os.name == 'posix':
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        elif process.poll() is None:
            process.kill()
    try:
        process.wait(timeout=2)
    except subprocess.TimeoutExpired as error:
        raise CommandOutcomeUnknown('external client did not exit after termination') from error


@contextmanager
def client(args, **options):
    process = subprocess.Popen(args, start_new_session=os.name == 'posix', **options)
    try:
        yield process
    except BaseException:
        if os.name == 'posix' or process.poll() is None:
            stop_process(process)
        raise
    finally:
        try:
            if process.poll() is None:
                stop_process(process)
        finally:
            for stream in (process.stdin, process.stdout, process.stderr):
                if stream is not None:
                    stream.close()


@contextmanager
def supervised_client(args, timeout, **options):
    if os.name != 'posix':
        with client(args, **options) as process:
            yield process
        return
    process = subprocess.Popen(
        [sys.executable, '-B', str(Path(__file__).resolve()), str(timeout), json.dumps(args)],
        start_new_session=True, **options,
    )
    try:
        yield process
    finally:
        for stream in (process.stdin, process.stdout, process.stderr):
            if stream is not None:
                stream.close()
        if process.poll() is None:
            # Closing our pipes does not cancel the watchdog's own deadline.
            # Let it reap its process group even if this executor is leaving.
            Thread(target=process.wait, daemon=True).start()


def configure_watchdog(timeout, args):
    def interrupted(_signal, _frame):
        raise CommandOutcomeUnknown('external watchdog interrupted')

    signal.signal(signal.SIGTERM, interrupted)
    try:
        with client(args) as process:
            code = process.wait(timeout=timeout)
            stop_process(process)
        return code if 0 <= code < 256 else WATCHDOG_FAILURE
    except (CommandOutcomeUnknown, OSError, subprocess.TimeoutExpired):
        return WATCHDOG_FAILURE


@contextmanager
def mutation_receipt(directory, project, attempt, digest, operation):
    path = directory / 'external-command.json'
    if path.exists():
        raise CommandOutcomeUnknown('earlier external mutation still requires reconciliation')
    atomic_json(path, {'project': project, 'attempt': attempt, 'manifestSha256': digest,
                       'operation': operation, 'operationId': str(uuid4()), 'outcome': 'in-flight'})
    yield
    path.unlink()
    sync_directory(directory)


def run_client(args, timeout, *, input_data=None, **options):
    # File-backed capture keeps a descendant with inherited handles from blocking
    # pipe readers during cleanup after the command's deadline.
    with ExitStack() as files:
        output = None
        if options.get('stdout') == subprocess.PIPE:
            output = files.enter_context(tempfile.TemporaryFile())
            options['stdout'] = output
        if options.get('stderr') == subprocess.PIPE:
            options['stderr'] = subprocess.DEVNULL
        if input_data is not None:
            source = files.enter_context(tempfile.TemporaryFile())
            source.write(input_data)
            source.seek(0)
            options['stdin'] = source
        with supervised_client(args, timeout, **options) as process:
            try:
                code = process.wait(timeout=timeout + 8 if os.name == 'posix' else timeout)
            except subprocess.TimeoutExpired as error:
                # Client termination cannot prove that a daemon operation stopped.
                raise CommandOutcomeUnknown('external command exceeded its deadline') from error
            if os.name == 'posix' and code == WATCHDOG_FAILURE:
                raise CommandOutcomeUnknown('external watchdog did not confirm a terminal client response')
        if output is None:
            return code, None
        output.seek(0)
        data = output.read()
        if options.get('text'):
            data = data.decode(options['encoding'], options.get('errors', 'strict'))
        return code, data


if __name__ == '__main__':
    sys.exit(configure_watchdog(float(sys.argv[1]), json.loads(sys.argv[2])))
