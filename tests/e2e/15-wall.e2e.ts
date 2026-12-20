// The test wall: opened from Test progress, it shows the verdict in large type, one tile per test case coloured by
// its state, a panel for a chosen tile, and a full-screen mode (the Fullscreen API, or the overlay where the browser
// refuses it) that Escape or the button leaves. Relies on the sample project built by the earlier e2e files, so it
// only runs in the full suite.
import { test, expect } from '@playwright/test';
import { api, getJson, KEY, openScreen, stateFile } from './helpers.ts';
import type { TestWall } from '../../shared/wall.ts';

test.use({ storageState: stateFile('viewer') });

test('the test wall opens from Test progress, shows every test case, and goes full screen', async ({ page }) => {
  const ctx = await api('viewer');
  const wall = await getJson<TestWall>(ctx, `/api/projects/${KEY}/wall`);
  test.skip(!wall.total, 'The sample has no test cases.');
  const tiles = wall.groups.flatMap((g) => g.tiles);

  await openScreen(page, 'progress');
  await page.getByRole('button', { name: 'Test wall', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`#/p/${KEY}/progress/wall$`));
  await expect(page.getByRole('heading', { name: 'Test wall', level: 1 })).toBeVisible();

  // the verdict, the counts and the change line
  const verdict = page.getByTestId('wall-verdict');
  await expect(verdict).toContainText(wall.verdict.ready ? 'READY' : 'NOT READY');
  await expect(verdict).toContainText(wall.verdict.sentence);
  await expect(page.getByTestId('wall-change')).toHaveText(wall.changeLine);
  if (wall.evidence === 'sample') await expect(page.getByTestId('wall-sample-banner')).toContainText('Passes are drawn hatched.');

  // one tile per test case, each named with its state, grouped under its capability
  await expect(page.locator('.wall-tile')).toHaveCount(wall.total);
  for (const s of ['passed', 'failed', 'blocked', 'flaky', 'skipped', 'not-run', 'reference'] as const) {
    await expect(page.locator(`.wall-tile.s-${s}`)).toHaveCount(wall.counts[s]);
  }
  await expect(page.locator('.wall-group-title').first()).toContainText(wall.groups[0].key);
  const first = tiles.find((t) => t.state === 'failed') ?? tiles[0];
  const btn = page.locator(`.wall-tile[data-test-id="${first.testId}"]`);
  await expect(btn).toHaveAttribute('aria-label', new RegExp(`^${first.testId}, `));

  // the panel for a tile
  await btn.click();
  const panel = page.getByRole('dialog');
  await expect(panel).toContainText(first.testId);
  await expect(panel.getByTestId('wall-panel')).toContainText('Last run');
  if (first.message) await expect(panel).toContainText(first.message);
  await expect(panel.getByRole('link', { name: `Open ${first.testId} in Test cases` })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);

  // full screen: the app chrome is covered, then Escape (or the button) leaves
  await page.getByRole('button', { name: 'Full screen', exact: true }).click();
  await expect(page.getByTestId('test-wall')).toHaveClass(/wall-full/);
  await expect(page.getByRole('button', { name: 'Leave full screen', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Leave full screen', exact: true }).click();
  await expect(page.getByTestId('test-wall')).not.toHaveClass(/wall-full/);
  await page.getByRole('button', { name: 'Full screen', exact: true }).click();
  await expect(page.getByTestId('test-wall')).toHaveClass(/wall-full/);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('test-wall')).not.toHaveClass(/wall-full/);
});
