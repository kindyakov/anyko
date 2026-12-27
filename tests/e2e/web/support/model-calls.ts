import { expect, type Page } from '@playwright/test';

export async function modelCalls(page: Page) {
  const response = await page.request.get(
    'http://127.0.0.1:3031/__e2e/model-calls',
  );
  await expect(response).toBeOK();
  return ((await response.json()) as { count: number }).count;
}
