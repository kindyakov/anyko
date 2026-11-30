"""Bound Docker client lifetime without assuming the daemon stopped the operation."""

from contextlib import contextmanager, ExitStack
import os
import signal
import subprocess
import tempfile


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
        with client(args, **options) as process:
            try:
                code = process.wait(timeout=timeout)
            except subprocess.TimeoutExpired as error:
                # Client termination cannot prove that a daemon operation stopped.
                raise CommandOutcomeUnknown('external command exceeded its deadline') from error
        if output is None:
            return code, None
        output.seek(0)
        data = output.read()
        if options.get('text'):
            data = data.decode(options['encoding'], options.get('errors', 'strict'))
        return code, data
