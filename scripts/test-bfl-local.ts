import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { RedisClient } from 'bun';

import {
  validateLocalTestDatabaseUrl,
  withWorkerTestDatabase,
} from '../tests/integration/worker/support/isolated-database';

const root = join(import.meta.dir, '..');
const loopbackHosts = ['localhost', '127.0.0.1', '[::1]'];

function dockerExecutable() {
  const executable = Bun.which('docker');
  if (executable) return executable;

  if (process.platform === 'win32') {
    const installPaths = [
      [process.env.LOCALAPPDATA, 'Programs', 'DockerDesktop'],
      [process.env.ProgramFiles, 'Docker', 'Docker'],
    ] as const;
    for (const [directory, ...parts] of installPaths) {
      if (!directory) continue;
      const path = join(directory, ...parts, 'resources', 'bin', 'docker.exe');
      if (existsSync(path)) return path;
    }
  }
  throw new Error(
    'Start Docker Desktop or make the Docker CLI available on PATH.',
  );
}

async function dockerOutput(executable: string, args: string[]) {
  const child = Bun.spawn([executable, ...args], {
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const [status, output] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
  ]);
  if (status !== 0)
    throw new Error(`Docker ${args[0]} exited with code ${status}.`);
  return output.trim();
}

async function requireLocalDocker(docker: string) {
  const host =
    (!process.env.DOCKER_CONTEXT && process.env.DOCKER_HOST) ||
    (await dockerOutput(docker, [
      'context',
      'inspect',
      '--format',
      '{{.Endpoints.docker.Host}}',
    ]));
  const endpoint = URL.parse(host);
  if (
    !host.startsWith('unix:///') &&
    !host.startsWith('npipe:////./pipe/') &&
    !(
      endpoint?.protocol === 'tcp:' && loopbackHosts.includes(endpoint.hostname)
    )
  )
    throw new Error('Select a local Docker context for test:bfl:local.');
}

async function waitForRedis(url: string) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const client = new RedisClient(url, {
      connectionTimeout: 500,
      enableOfflineQueue: false,
      autoReconnect: false,
    });
    try {
      await client.connect();
      if ((await client.send('PING', [])) === 'PONG') return;
    } catch {
      // Docker can publish the port before Redis accepts connections.
    } finally {
      client.close();
    }
    await Bun.sleep(250);
  }
  throw new Error('Temporary Redis did not answer PING.');
}

function runBun(args: string[], env: Record<string, string | undefined>) {
  return Bun.spawn([process.execPath, ...args], {
    cwd: root,
    env,
    stdout: 'inherit',
    stderr: 'inherit',
  }).exited;
}

async function removeRedis(docker: string, name: string) {
  const find = () =>
    dockerOutput(docker, ['ps', '-aq', '--filter', `name=^/${name}$`]);
  if (!(await find())) return;
  try {
    await dockerOutput(docker, ['rm', '--force', name]);
  } catch (error) {
    // Docker can auto-remove the container between lookup and cleanup.
    if (await find()) throw error;
  }
}

async function startRedis(docker: string, name: string) {
  await dockerOutput(docker, [
    'run',
    '--rm',
    '--detach',
    '--name',
    name,
    '--publish',
    '127.0.0.1::6379',
    '--tmpfs',
    '/data',
    'redis:8.10.3-alpine',
    'redis-server',
    '--appendonly',
    'no',
    '--save',
    '',
  ]);
  const binding = await dockerOutput(docker, ['port', name, '6379/tcp']);
  if (!/^127\.0\.0\.1:[1-9]\d{0,4}$/.test(binding))
    throw new Error(
      'Could not resolve the loopback port of the temporary Redis.',
    );
  return `redis://${binding}`;
}

async function runProfiles(database: string, redis: string) {
  await waitForRedis(redis);
  const env = {
    ...process.env,
    TEST_DATABASE_URL: database,
    TEST_REDIS_URL: redis,
    ANYKO_BFL_ACCEPTANCE_LIVE: '0',
    ANYKO_BFL_ACCEPTANCE_WRITE_GOLDENS: '0',
    ANYKO_BFL_ACCEPTANCE_OUTPUT_DIR: '',
  };
  const acceptance = await runBun(['run', 'test:bfl:acceptance'], env);
  const stepwise = await withWorkerTestDatabase(
    database,
    'bfl_stepwise',
    (url) =>
      runBun(
        [
          'test',
          '--timeout',
          '60000',
          './tests/integration/worker/stepwise-analysis.test.ts',
        ],
        { ...env, TEST_DATABASE_URL: url },
      ),
  );
  const secondProfile = await withWorkerTestDatabase(
    database,
    'second_profile',
    (url) =>
      runBun(
        [
          'test',
          '--timeout',
          '60000',
          '--test-name-pattern',
          'each debt claim package',
          'tests/integration/worker/works.test.ts',
        ],
        { ...env, TEST_DATABASE_URL: url },
      ),
  );
  return acceptance || stepwise || secondProfile;
}

async function runLocal() {
  const database = validateLocalTestDatabaseUrl(process.env.TEST_DATABASE_URL);
  const provided = process.env.TEST_REDIS_URL;
  if (provided !== undefined) {
    const url = URL.parse(provided);
    if (
      url?.protocol !== 'redis:' ||
      !loopbackHosts.includes(url.hostname) ||
      url.search ||
      url.hash
    )
      throw new Error(
        'Set TEST_REDIS_URL to an isolated local Redis instance.',
      );
    return runProfiles(database, url.href);
  }

  const docker = dockerExecutable();
  await requireLocalDocker(docker);
  const name = `anyko-bfl-local-${crypto.randomUUID()}`;
  try {
    const redis = await startRedis(docker, name);
    console.log(`Temporary profile test Redis on ${new URL(redis).host}.`);
    return await runProfiles(database, redis);
  } finally {
    await removeRedis(docker, name);
  }
}

process.exitCode = await runLocal();
