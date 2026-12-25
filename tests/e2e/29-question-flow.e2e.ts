// Answering a question in the trace panel: its flow chart has room beside the form and pops out on its own.
import { test, expect } from '@playwright/test';
import { openScreen, stateFile } from './helpers.ts';

test.use({ storageState: stateFile('reviewer') });

test('the flow chart of a question pops out full screen and comes back with the typed answer kept', async ({ page }) => {
  await page.setViewportSize({ width: 2200, height: 1200 });
  await openScreen(page, 'quality');
  await page.getByRole('tab', { name: /Open questions/ }).click();
  await page.locator('[data-trace-id^="Q-"]').first().locator('.id').first().click();
  const strip = page.getByRole('region', { name: 'Lineage of the focused item' });
  await expect(strip).toBeVisible();
  const expand = strip.getByRole('button', { name: 'Expand the trace to show every card' });
  if (await expand.isVisible()) await expand.click();
  const form = strip.locator('.lineage-answer');
  const chart = strip.locator('.lineage-cols');
  const box = form.locator('textarea');
  // earlier specs answered the sample's questions: open the form again
  const again = form.getByRole('button', { name: /Change the answer|Replace with the real answer/ });
  await expect(again.or(box).first()).toBeVisible();
  if (await again.isVisible()) await again.click();
  await box.fill('Typed before looking at the chart');

  // the page behind stays put: nothing makes the document itself taller than the window, so the top bar cannot slide away
  expect(await page.evaluate(() => [window.scrollY, document.scrollingElement!.scrollHeight - window.innerHeight])).toEqual([0, 0]);

  // wide window: the chart stands beside the form, at the panel's full height
  const f = (await form.boundingBox())!; const c = (await chart.boundingBox())!; const p = (await strip.boundingBox())!;
  expect(c.x).toBeGreaterThanOrEqual(f.x + f.width);
  expect(c.height).toBeGreaterThan(p.height * 0.8);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/q-side.png` });

  await strip.getByRole('button', { name: 'Pop out flow chart' }).click();
  await expect(form).toBeHidden();
  const big = (await chart.boundingBox())!;
  expect(big.width).toBeGreaterThan(2100);
  expect(big.height).toBeGreaterThan(1050);
  await expect(strip.getByRole('button', { name: 'Back to the question' })).toBeFocused();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/q-popped.png` });

  // Esc goes back to the question, not out of the trace
  await page.keyboard.press('Escape');
  await expect(box).toHaveValue('Typed before looking at the chart');
  await expect(strip.getByRole('button', { name: 'Pop out flow chart' })).toBeFocused();

  // narrow window: one above the other, and it still pops out
  await page.setViewportSize({ width: 1280, height: 900 });
  const f2 = (await form.boundingBox())!; const c2 = (await chart.boundingBox())!;
  expect(c2.y).toBeGreaterThanOrEqual(f2.y + f2.height - 1);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/q-narrow.png` });
  await strip.getByRole('button', { name: 'Pop out flow chart' }).click();
  expect((await chart.boundingBox())!.height).toBeGreaterThan(750);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/q-narrow-popped.png` });
  await strip.getByRole('button', { name: 'Back to the question' }).click();
  await expect(box).toBeVisible();
});
