import { withWorkerTestDatabase } from './isolated-database';

export function withBflDatabase<T>(
  base: string,
  suite: 'acceptance' | 'stepwise',
  run: (url: string) => Promise<T>,
) {
  return withWorkerTestDatabase(base, `bfl_${suite}`, run);
}
