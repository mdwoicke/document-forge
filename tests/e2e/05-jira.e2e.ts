// Push to the bundled fake Jira: dry run, push, then a second dry run that has nothing left to create.
// With the site pointed at a closed port the screen says Jira is unreachable and offers a retry.
import { test, expect } from '@playwright/test';
import { E2E, KEY, api, openScreen, stateFile } from './helpers.ts';

test.use({ storageState: stateFile('admin') });
test.describe.configure({ mode: 'serial' });

const stat = (page: import('@playwright/test').Page, label: string) => page.locator('.dry-stats .stat').filter({ has: page.locator('.l', { hasText: label }) }).locator('.v');

test('dry run, push, and an idempotent second dry run', async ({ page }) => {
  await openScreen(page, 'jira');
  await page.getByRole('tab', { name: 'Push to Jira' }).click();
  // Opening the tab never tests the connection; only the button does.
  await expect(page.getByRole('heading', { name: 'Not tested yet' })).toBeVisible();
  await page.getByRole('button', { name: 'Test the connection' }).click();
  await expect(page.getByText('Signed in as')).toBeVisible();
  await page.getByRole('button', { name: 'Run a dry run' }).click();
  await expect(stat(page, 'to create')).not.toHaveText('0');
  const creates = Number(await stat(page, 'to create').innerText());
  expect(creates).toBeGreaterThan(50);
  await page.getByRole('button', { name: /^Push \d+ changes? to Jira/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^Create \d+ and update \d+/ }).click();
  await expect(page.locator('.push-result')).toContainText(`${creates} created`, { timeout: 60_000 });

  await page.getByRole('button', { name: /Run (a|the) dry run/ }).click();
  await expect(stat(page, 'to create')).toHaveText('0');
  await page.getByRole('tab', { name: /Push history/ }).click();
  await expect(page.getByText(/created/).first()).toBeVisible();
});

test('an unreachable Jira is reported plainly, and the export path still works', async ({ page }) => {
  const admin = await api('admin');
  const unreachable = await admin.put('/api/jira/site', { data: { site: 'http://127.0.0.1:4876' } });
  expect(unreachable.ok()).toBeTruthy();
  try {
    await openScreen(page, 'jira');
    await page.getByRole('tab', { name: 'Push to Jira' }).click();
    await page.getByRole('button', { name: 'Test the connection' }).click();
    await expect(page.locator('.conn-down')).toContainText(/export file does not need Jira/);
    await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Run a dry run' })).toBeDisabled();
  } finally {
    await admin.put('/api/jira/site', { data: { site: `http://127.0.0.1:${E2E.jiraPort}` } });
  }
  const back = await admin.post(`/api/projects/${KEY}/jira/test-connection`);
  expect(back.ok()).toBeTruthy();
});
