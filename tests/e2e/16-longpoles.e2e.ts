// Plan > Long poles: open blocking questions (and dated deliveries) ranked by the schedule they hold. A card shows,
// its "Answered by" slider moves with the keyboard and the go-live line follows the server's curve, and "Copy summary"
// confirms with a toast. Relies on the sample project built by the earlier e2e files, so it only runs in the full suite.
import { test, expect } from '@playwright/test';
import { api, getJson, KEY, openScreen, stateFile } from './helpers.ts';
import type { LongPoles } from '../../shared/longpole.ts';

test.use({ storageState: stateFile('viewer'), permissions: ['clipboard-read', 'clipboard-write'] });

test('long poles rank what holds go-live, and the slider shows where go-live goes', async ({ page }) => {
  const ctx = await api('viewer');
  const lp = await getJson<LongPoles>(ctx, `/api/projects/${KEY}/plan/long-poles`);
  test.skip(!lp.poles.length, 'The sample has no open blocking question behind a story in a sprint.');
  // a pole whose go-live moves inside the range shown, else the first one
  const pole = lp.poles.find((p) => p.curve.some((c) => c.slip > 0)) ?? lp.poles[0];

  await openScreen(page, 'plan');
  // the tab sits in the bar, or in the "More" menu when the window is narrow
  const tab = page.getByRole('tab', { name: /^Long poles/ });
  if (await tab.isVisible()) await tab.click();
  else { await page.locator('.tabs-more-btn').first().click(); await page.getByRole('menuitem', { name: /^Long poles/ }).click(); }
  await expect(page.getByTestId('lp-header')).toHaveText(new RegExp(`^Today the plan goes live after sprint ${lp.plan.lastSprint} `));
  await expect(page.locator('.lp-card')).toHaveCount(lp.poles.length);
  const card = page.locator(`.lp-card[data-pole-id="${pole.id}"]`).first();
  await expect(card).toBeVisible();
  await expect(card).toContainText(pole.text);
  await expect(card.getByTestId('lp-golive')).toHaveText(new RegExp(`^Go-live: after sprint ${lp.plan.lastSprint} \\(`));
  await expect(card.getByTestId('lp-golive')).toHaveClass(/green/);

  // the slider: from the first sprint, arrow keys to one sprint past the latest safe point
  const slider = card.getByRole('slider');
  await expect(slider).toHaveValue('1');
  await slider.focus();
  const target = Math.min(pole.curve.length, pole.latestSafe.bySprint + 1);
  for (let i = 1; i < target; i++) await page.keyboard.press('ArrowRight');
  await expect(slider).toHaveValue(String(target));
  const point = pole.curve[target - 1];
  await expect(card.getByTestId('lp-golive')).toContainText(`Go-live: after sprint ${point.lastSprint} `);
  if (point.slip > 0) {
    await expect(card.getByTestId('lp-golive')).toHaveClass(/red/);
    await expect(card.getByTestId('lp-golive')).toContainText(`+${point.slip} sprint`);
    await expect(card.locator('.lp-box.added')).toHaveCount(point.slip);
  } else {
    await expect(card.getByTestId('lp-golive')).toHaveClass(/green/);
  }
  await page.keyboard.press('Home');
  await expect(slider).toHaveValue('1');
  await expect(card.getByTestId('lp-golive')).toHaveClass(/green/);

  // copy the summary for a status email
  await card.getByRole('button', { name: 'Copy summary' }).click();
  await expect(page.locator('.toast.green').last()).toContainText('Summary copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(new RegExp(`^${pole.id} `));

  // the list is complete: questions with nothing to move are listed under "Not on the plan"
  if (lp.notOnPlan.length) await expect(page.locator('.lp-off summary')).toHaveText(`Not on the plan (${lp.notOnPlan.length})`);
  await expect(page.getByTestId('long-poles')).toContainText('Sprints, not days. This is what the plan says; nothing here changes it.');
});
