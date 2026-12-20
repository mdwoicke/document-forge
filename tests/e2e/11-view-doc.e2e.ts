// Intake: every uploaded document can be opened and read, from its View button, its name or an outline section.
import { test, expect } from '@playwright/test';
import { openScreen, stateFile } from './helpers.ts';

test.use({ storageState: stateFile('author') });

test('an uploaded document opens from Intake and can be searched', async ({ page }) => {
  await openScreen(page, 'intake');
  const views = page.getByRole('button', { name: /^View / });
  await expect(views.first()).toBeVisible();
  await views.first().click();
  const dlg = page.getByRole('dialog');
  await expect(dlg).toContainText('The text as it was read');
  await expect(dlg.locator('.dv-body [data-idx]').first()).toBeVisible();
  const all = await dlg.locator('.dv-body [data-idx]').count();
  expect(all).toBeGreaterThan(20);

  await dlg.getByLabel('Find words in this document').fill('zzzz-not-there');
  await expect(dlg).toContainText('No sentence contains those words.');
  await dlg.getByLabel('Find words in this document').fill('file');
  await expect.poll(async () => dlg.locator('.dv-body [data-idx]').count()).toBeLessThan(all);
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();

  // an outline section opens the same viewer
  await page.locator('.outline .doc-open').nth(3).click();
  await expect(page.getByRole('dialog').locator('.dv-body [data-idx]').first()).toBeVisible();
});
