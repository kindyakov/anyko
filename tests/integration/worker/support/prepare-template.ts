import { afterAll } from 'bun:test';

import { prepareWorkerTestTemplate } from './isolated-database';

const release = await prepareWorkerTestTemplate(process.env.TEST_DATABASE_URL);
afterAll(release);
