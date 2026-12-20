// The trace thread: from a test case back through its requirement to the source sentence.
import { test, expect } from '@playwright/test';
import { openScreen, stateFile } from './helpers.ts';

test.use({ storageState: stateFile('reviewer') });

test('a test case traces back to the sentence in the BRD it rests on', async ({ page }) => {
  await openScreen(page, 'tests');
  const row = page.locator('tr[data-trace-id^="TC-"]').first();
  const id = await row.getAttribute('data-trace-id');
  await row.locator('td').nth(1).click();
  const strip = page.getByRole('region', { name: 'Lineage of the focused item' });
  await expect(strip).toBeVisible();
  await expect(strip.locator('.lineage-head .id')).toHaveText(id!);
  await expect(strip.getByRole('list', { name: 'Requirement' }).locator('.chip').first()).toContainText(/REQ-\d+/);
  const source = strip.getByRole('list', { name: 'Source sentence' }).locator('.chip').first();
  await expect(source).toContainText(/S-\d+/);
  // The source panel marks the cited sentence.
  await expect(page.locator('.sent.cited').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(strip).toBeHidden();
});
