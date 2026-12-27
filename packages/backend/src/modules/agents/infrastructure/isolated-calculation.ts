import { randomUUID } from 'node:crypto';

import { z } from 'zod';

export const calculationConfigSchema = z.strictObject({
  image: z.string().regex(/^[a-z0-9][a-z0-9./:_-]*@sha256:[a-f0-9]{64}$/u),
  timeoutMs: z.number().int().min(1000).max(30000).default(5000),
  cleanupTimeoutMs: z.number().int().min(100).max(10000).default(3000),
  maxConcurrent: z.number().int().min(1).max(8).default(1),
});

export type CalculationConfig = z.input<typeof calculationConfigSchema>;

export interface CalculationRow {
  row: number;
  cells: string[];
}

// This protocol version fixes the runtime, limits and Python entrypoint.
const protocol = 'anyko-python-table-v1';
export const maxCalculationInputBytes = 256 * 1024;
const maxOutputBytes = 16 * 1024;
const memory = '128m';
const platform = 'linux/amd64';
const bootstrap = [
  'import json, sys',
  'request = json.load(sys.stdin)',
  'program = compile(request["program"], "<calculation>", "exec")',
  'exec(program, {"rows": request["rows"]})',
].join('\n');

const outputSchema = z.strictObject({
  result: z.json(),
  excludedRows: z.array(
    z.strictObject({
      row: z.number().int().positive(),
      reason: z.string().trim().min(1).max(1000),
    }),
  ),
});

async function readOutput(
  stream: ReadableStream<Uint8Array>,
  reserve: (bytes: number) => boolean,
) {
  const decoder = new TextDecoder();
  let text = '';
  for await (const chunk of stream) {
    if (!reserve(chunk.byteLength)) return text;
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

export function createIsolatedCalculation(config: CalculationConfig) {
  // Validate again at the adapter boundary, including callers outside composition.
  const { image, timeoutMs, cleanupTimeoutMs, maxConcurrent } =
    calculationConfigSchema.parse(config);
  const environment = {
    image,
    protocol,
    platform,
    memory,
    timeoutMs,
    maxInputBytes: maxCalculationInputBytes,
    maxOutputBytes,
  };

  const run = async (
    program: string,
    rows: CalculationRow[],
    signal: AbortSignal,
  ) => {
    signal.throwIfAborted();
    const payload = JSON.stringify({ program, rows });
    if (Buffer.byteLength(payload) > maxCalculationInputBytes)
      return { status: 'table_error', reason: 'input_limit' } as const;

    const name = `anyko-calculation-${randomUUID()}`;
    const dockerArgs = ['docker', '--host=unix:///var/run/docker.sock'];
    // Avoid reading Docker client proxy configuration or forwarding worker env.
    const env = {
      PATH: process.env.PATH,
      DOCKER_CONFIG: `/nonexistent/${name}`,
    };
    const refusal = {
      status: 'environment_error',
      reason: 'unavailable',
      environment,
    } as const;
    if (process.platform !== 'linux' || !Bun.which('docker')) return refusal;

    const deadline = AbortSignal.timeout(timeoutMs);
    const executionSignal = AbortSignal.any([signal, deadline]);
    const args = [
      ...dockerArgs,
      'run',
      '--rm',
      '--name',
      name,
      '--pull=never',
      '--platform',
      platform,
      '--runtime=runsc',
      '--network=none',
      '--ipc=none',
      '--hostname=calculation',
      '--read-only',
      '--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=8m,mode=1777',
      '--user=65534:65534',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      `--memory=${memory}`,
      `--memory-swap=${memory}`,
      '--cpus=1',
      '--pids-limit=32',
      '--ulimit=nofile=64:64',
      '--log-driver=none',
      '--interactive',
      '--entrypoint=/usr/bin/timeout',
      image,
      '--signal=KILL',
      `${String(timeoutMs / 1000)}s`,
      '/usr/local/bin/python',
      '-I',
      '-B',
      '-c',
      bootstrap,
    ];

    try {
      // Docker can accept flags for controls unavailable on the host. Require
      // daemon support before any part of the calculation input is transmitted.
      const probe = Bun.spawn(
        [
          ...dockerArgs,
          'info',
          '--format',
          '{{.MemoryLimit}},{{.SwapLimit}},{{.CPUCfsQuota}},{{.PidsLimit}}',
        ],
        {
          env,
          stdout: 'pipe',
          stderr: 'ignore',
          signal: executionSignal,
          killSignal: 'SIGKILL',
        },
      );
      const capabilities = await new Response(probe.stdout).text();
      if (
        (await probe.exited) !== 0 ||
        capabilities.trim() !== 'true,true,true,true'
      )
        return refusal;
    } catch {
      return refusal;
    }
    signal.throwIfAborted();

    const execute = async () => {
      const output = { exceeded: false };
      let bytes = 0;
      try {
        const child = Bun.spawn(args, {
          env,
          stdin: new Blob([payload]),
          stdout: 'pipe',
          stderr: 'pipe',
          signal: executionSignal,
          killSignal: 'SIGKILL',
        });
        const reserve = (size: number) => {
          bytes += size;
          if (bytes <= maxOutputBytes) return true;
          output.exceeded = true;
          child.kill();
          return false;
        };
        const [code, stdout, stderr] = await Promise.all([
          child.exited,
          readOutput(child.stdout, reserve),
          readOutput(child.stderr, reserve),
        ]);
        signal.throwIfAborted();
        if (output.exceeded)
          return {
            status: 'calculation_error',
            reason: 'output_limit',
            environment,
          } as const;
        if (deadline.aborted)
          return {
            status: 'environment_error',
            reason: 'time_limit',
            environment,
          } as const;
        if (code >= 125 && code <= 127) return refusal;
        if (code === 137)
          return {
            status: 'environment_error',
            reason: 'resource_limit',
            environment,
          } as const;
        if (code !== 0)
          return {
            status: 'calculation_error',
            reason: 'program_failed',
            stderr,
            environment,
          } as const;
        const parsed = outputSchema.safeParse(JSON.parse(stdout) as unknown);
        const addresses = parsed.success
          ? parsed.data.excludedRows.map(({ row }) => row)
          : [];
        if (
          !parsed.success ||
          new Set(addresses).size !== addresses.length ||
          addresses.some((address) => !rows.some(({ row }) => address === row))
        )
          return {
            status: 'calculation_error',
            reason: 'invalid_result',
            environment,
          } as const;
        return { status: 'calculated', ...parsed.data, environment } as const;
      } catch (error) {
        signal.throwIfAborted();
        if (output.exceeded)
          return {
            status: 'calculation_error',
            reason: 'output_limit',
            environment,
          } as const;
        if (deadline.aborted)
          return {
            status: 'environment_error',
            reason: 'time_limit',
            environment,
          } as const;
        if (error instanceof SyntaxError)
          return {
            status: 'calculation_error',
            reason: 'invalid_result',
            environment,
          } as const;
        return refusal;
      }
    };
    const cleanupResult = { cleaned: false };
    const outcome = await execute().finally(async () => {
      // The daemon auto-removes on exit. Explicit cleanup also covers
      // host-side cancellation, using a fresh deadline.
      const cleanup = {
        env,
        stderr: 'ignore' as const,
        signal: AbortSignal.timeout(cleanupTimeoutMs),
        killSignal: 'SIGKILL',
      };
      try {
        const remove = Bun.spawn(
          [...dockerArgs, 'rm', '--force', '--volumes', name],
          {
            ...cleanup,
            stdout: 'ignore',
          },
        );
        if ((await remove.exited) === 0) {
          cleanupResult.cleaned = true;
          return;
        }
        const list = Bun.spawn(
          [
            ...dockerArgs,
            'ps',
            '-a',
            '--filter',
            `name=^/${name}$`,
            '--format',
            '{{.Names}}',
          ],
          { ...cleanup, stdout: 'pipe' },
        );
        const remaining = await new Response(list.stdout).text();
        cleanupResult.cleaned = (await list.exited) === 0 && !remaining.trim();
      } catch {
        // The returned result records that removal could not be verified.
      }
    });
    signal.throwIfAborted();
    if (!cleanupResult.cleaned) {
      return {
        status: 'environment_error',
        reason: 'cleanup_unverified',
        environment,
      } as const;
    }
    return outcome;
  };

  let active = 0;
  return async (
    program: string,
    rows: CalculationRow[],
    signal: AbortSignal,
  ) => {
    signal.throwIfAborted();
    if (active >= maxConcurrent)
      return {
        status: 'environment_error',
        reason: 'busy',
        environment,
      } as const;
    active++;
    try {
      return await run(program, rows, signal);
    } finally {
      active--;
    }
  };
}
