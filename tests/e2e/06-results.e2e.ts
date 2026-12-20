// Uploading results moves the dashboard and the readiness verdict; a failure can be raised as a defect.
import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { E2E, openScreen, stateFile } from './helpers.ts';

test.use({ storageState: stateFile('reviewer') });

const results = join(E2E.root, 'samples', 'eligibility-intake', 'results');

test('JUnit, Playwright and Cucumber reports move the dashboard and the verdict', async ({ page }) => {
  await openScreen(page, 'progress');
  const verdict = page.locator('#verdict-sentence');
  await expect(verdict).toContainText('Nothing has been executed yet');
  await page.locator('input[type="file"][multiple]').first().setInputFiles([
    join(results, '2026-11-23-run-01-junit.xml'),
    join(results, '2026-11-24-run-02-playwright.json'),
    join(results, '2026-12-03-run-07-cucumber.json'),
  ]);
  await page.getByRole('button', { name: 'Read 3 files' }).click();
  const read = page.getByRole('list', { name: 'What was read' });
  await expect(read.locator('li')).toHaveCount(3);
  await expect(verdict).not.toContainText('Nothing has been executed yet', { timeout: 20_000 });
  await expect(verdict).toHaveText(/\w+/);
  const executed = page.locator('.exec-nums > div').nth(1).locator('.v');
  await expect(executed).not.toHaveText('0');
  await expect(page.getByRole('tab', { name: /Runs/ })).toContainText('3');
});
