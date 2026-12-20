// Compare generations on the Documents screen: the technical specification's current generation (the spec template)
// against the next (the drafted sections). Opens from the specification, shows a CHANGED tag, the slider moves by
// keyboard and by dragging its handle, "Copy all changes" confirms with a toast, and "Side by side" shows both columns.
// Relies on the sample project built by the earlier e2e files, so it only runs in the full suite.
import { test, expect } from '@playwright/test';
import { api, getJson, KEY, stateFile } from './helpers.ts';
import type { GenerationsView } from '../../shared/generations.ts';

test.use({ storageState: stateFile('viewer'), permissions: ['clipboard-read', 'clipboard-write'] });

test('the two generations of the specification can be compared and the changes copied', async ({ page }) => {
  const ctx = await api('viewer');
  const view = await getJson<GenerationsView>(ctx, `/api/projects/${KEY}/generations/tech-spec`);
  test.skip(!view.sections.length, 'The sample has no drafted specification sections.');
  const changed = view.sections.find((s) => s.tag === 'changed');

  // from the specification to the comparison
  await page.goto(`/#/p/${KEY}/documents/tech-spec`);
  await page.getByRole('button', { name: 'Compare generations' }).click();
  await expect(page.getByRole('heading', { name: 'Compare generations', level: 1 })).toBeVisible();
  await expect(page.locator('.gen-row')).toHaveCount(view.sections.length + view.templateOnly.length);

  if (changed) {
    const row = page.locator(`.gen-row[aria-labelledby="gen-h-${changed.id}"]`);
    await expect(row.locator('.gen-chip.changed')).toHaveText('CHANGED');
    if (changed.changeNote) await expect(row).toContainText(changed.changeNote);
  }
  if (!view.template) await expect(page.locator('.gen')).toContainText('No spec template was uploaded');

  // side by side is the default; switch to the slider
  await expect(page.locator('.gen-layers.side').first()).toBeVisible();
  await page.getByRole('radio', { name: 'Slider' }).click();

  // the slider: keyboard, then dragging the handle
  const slider = page.getByRole('slider', { name: 'Current generation to next generation' });
  await slider.focus();
  await page.keyboard.press('Home');
  await expect(slider).toHaveValue('0');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(slider).toHaveValue('10');
  const rows = (await page.locator('.gen-track').boundingBox())!;
  const handle = (await page.locator('.gen-grip-knob').first().boundingBox())!;
  const y = handle.y + handle.height / 2;
  await page.mouse.move(handle.x + handle.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(rows.x + rows.width * 0.8, y, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(60);

  // copy every change as plain text
  await page.getByRole('button', { name: 'Copy all changes' }).click();
  await expect(page.locator('.toast.green').last()).toContainText('ready to paste into Word');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  if (changed) expect(copied).toContain(changed.heading);

  // side by side: both generations in columns, no slider
  await page.getByRole('radio', { name: 'Side by side' }).click();
  await expect(page.locator('.gen-layers.side').first()).toBeVisible();
  await expect(slider).toHaveCount(0);
  await expect(page.locator('.gen-cols-head')).toContainText('Current generation');

  // back to the specification
  await page.getByRole('button', { name: /Back to the specification/ }).click();
  await expect(page.locator('.paper')).toBeVisible();
});
