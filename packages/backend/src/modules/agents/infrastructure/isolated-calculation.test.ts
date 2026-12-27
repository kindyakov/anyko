import { expect, test } from 'bun:test';

import { createIsolatedCalculation } from './isolated-calculation';

test('unavailable isolation refuses to run Python', async () => {
  const calculate = createIsolatedCalculation({
    image: 'python@sha256:' + '0'.repeat(64),
    timeoutMs: 1000,
  });
  const result = await calculate(
    'raise AssertionError("This program must not run")',
    [{ row: 1, cells: ['100.00'] }],
    new AbortController().signal,
  );
  expect(result).toMatchObject({
    status: 'environment_error',
    reason: 'unavailable',
  });
});

const liveImage = process.env.ANYKO_TEST_CALCULATION_IMAGE;
test.skipIf(!liveImage)(
  'the deployed runner isolates and cleans up Python calculations',
  async () => {
    if (!liveImage) throw new Error('live image required');
    const containers = () => {
      const found = Bun.spawnSync([
        'docker',
        '--host=unix:///var/run/docker.sock',
        'ps',
        '-a',
        '--filter',
        'name=anyko-calculation-',
        '--format',
        '{{.Names}}',
      ]);
      if (found.exitCode !== 0)
        throw new Error('cannot inspect calculation containers');
      return found.stdout.toString().trim().split('\n').sort();
    };
    const existing = containers();
    const calculate = createIsolatedCalculation({
      image: liveImage,
      timeoutMs: 5000,
    });
    const signal = new AbortController().signal;
    const rows = [
      { row: 2, cells: ['payment', '120.00'] },
      { row: 3, cells: ['return', '-20.00'] },
      { row: 4, cells: ['duplicate', '120.00'] },
    ];
    try {
      const program = 'print(\'{"result":42,"excludedRows":[]}\')';
      const inFlight = calculate(program, rows, signal);
      const [first, overlapping] = await Promise.all([
        inFlight,
        calculate(program, rows, signal),
      ]);
      expect(overlapping).toMatchObject({
        status: 'environment_error',
        reason: 'busy',
      });
      expect(first).toMatchObject({ status: 'calculated', result: 42 });
      expect(containers()).toEqual(existing);
      expect(await calculate(program, rows, signal)).toMatchObject({
        status: 'calculated',
        result: 42,
      });
      expect(
        await calculate(
          [
            'import json, os, socket',
            'from decimal import Decimal',
            'assert not os.path.exists("/var/run/docker.sock")',
            'assert not os.path.exists("/workspace")',
            'assert "DATABASE_URL" not in os.environ',
            'assert "S3_SECRET_ACCESS_KEY" not in os.environ',
            'assert socket.if_nameindex() == [(1, "lo")]',
            'assert os.geteuid() == 65534',
            'with open("/proc/mounts") as mounts:',
            '    root = next(line.split() for line in mounts if line.split()[1] == "/")',
            '    assert "ro" in root[3].split(",")',
            'total = sum(Decimal(r["cells"][1]) for r in rows if r["cells"][0] != "duplicate")',
            'with open("/tmp/check", "w") as private:',
            '    private.write(str(total))',
            'print(json.dumps({"result": str(total), "excludedRows": [{"row": 4, "reason": "duplicate"}]}))',
          ].join('\n'),
          rows,
          signal,
        ),
      ).toMatchObject({
        status: 'calculated',
        result: '100.00',
        excludedRows: [{ row: 4, reason: 'duplicate' }],
      });
      expect(
        await calculate('assert False, "invalid algorithm"', rows, signal),
      ).toMatchObject({
        status: 'calculation_error',
        reason: 'program_failed',
      });
      expect(
        await calculate('print("x" * 100000)', rows, signal),
      ).toMatchObject({
        status: 'calculation_error',
        reason: 'output_limit',
      });
      expect(
        await calculate('b = bytearray(256 * 1024 * 1024)', rows, signal),
      ).toMatchObject({
        status: 'environment_error',
        reason: 'resource_limit',
      });
      expect(await calculate('while True: pass', rows, signal)).toMatchObject({
        status: 'environment_error',
        reason: 'time_limit',
      });
    } finally {
      expect(containers()).toEqual(existing);
    }
  },
  30_000,
);
