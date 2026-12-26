export {};

if (process.env.ANYKO_BFL_ACCEPTANCE_LIVE === '1')
  throw new Error('Recovery rehearsal requires recorded provider responses');

const test = Bun.spawn(
  [
    process.execPath,
    'test',
    'tests/integration/worker/bfl-acceptance.test.ts',
    '-t',
    'BFL acceptance package active',
  ],
  {
    env: { ...process.env, ANYKO_BFL_RECOVERY: '1' },
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  },
);
process.exit(await test.exited);
