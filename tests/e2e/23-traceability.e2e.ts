// Traceability on the sample project: the figures on the screen are the API's, a tile filters to its items, a row opens
// its trace from the keyboard, a link can name an item, an author builds a review package and a viewer cannot.
// Every expected number is read from the same server. Relies on the project that 02-pipeline builds.
import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import { test, expect, type Page } from '@playwright/test';
import { api, getJson, KEY, openScreen, stateFile } from './helpers.ts';
import { HOLE_TITLE, countedLine, countsOf, evidenceLine, leftOutReason, realHoles, standText, type TraceMatrixView } from '../../shared/tracematrix.ts';
import { holeTiles, tabForHole } from '../../web/src/screens/traceability/trace-logic.ts';

const PATH = `/api/projects/${KEY}/trace-matrix`;
const view = async () => getJson<TraceMatrixView>(await api('viewer'), PATH);

/** A tab sits in the bar, or in the "More" menu when the work area is narrow. */
async function openTab(page: Page, name: RegExp) {
  const tab = page.getByRole('tab', { name });
  if (await tab.isVisible()) await tab.click();
  else { await page.locator('.tm .tabs-more-btn').first().click(); await page.getByRole('menuitem', { name }).click(); }
}

test.describe('as a viewer', () => {
  test.use({ storageState: stateFile('viewer') });

  test('the figures and tiles are the ones the API gives', async ({ page }) => {
    const v = await view();
    const c = countsOf(v.links, v.ready);
    await openScreen(page, 'traceability');
    await expect(page.getByTestId('tm-evidence')).toHaveText(evidenceLine(v.links.evidence));
    const totals = page.getByTestId('tm-totals');
    await expect(totals).toContainText(String(c.requirements));
    await expect(totals.locator('.stat').nth(3)).toContainText(standText(c, 'tested'));
    await expect(totals.locator('.stat').nth(4)).toContainText(standText(c, 'accepted'));
    await expect(page.getByTestId('tm-counted')).toContainText(countedLine(c));
    if (v.links.requirements.some((r) => leftOutReason(r))) {
      await page.getByRole('button', { name: 'See which, and why' }).click();
      await expect(page.locator('.tm-left summary')).toBeFocused();
      await expect(page.locator('.tm-left tr[data-row]').first()).toBeVisible();
    }
    for (const t of holeTiles(c)) {
      const tile = page.locator(`.tm-tile[data-hole="${t.kind}"]`);
      await expect(tile).toContainText(t.title);
      await expect(tile.locator('.tm-tile-n')).toHaveText(t.pending ? 'Not known yet' : t.count ? String(t.count) : 'None');
    }
    await expect(page.getByTestId('tm-shown')).toHaveText(`Showing all ${v.links.totals.requirements} requirements.`);
    await expect(page.getByRole('table', { name: 'Traceability matrix' }).locator('tr[data-row]')).toHaveCount(v.links.totals.requirements);
  });

  test('a tile shows only its items, and the filter can be cleared', async ({ page }) => {
    const v = await view();
    const tile = holeTiles(countsOf(v.links, v.ready)).find((t) => t.count > 0 && !t.pending);
    test.skip(!tile, 'The sample has no hole to filter by.');
    await openScreen(page, 'traceability');
    const button = page.locator(`.tm-tile[data-hole="${tile!.kind}"]`);
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('tm-shown')).toContainText(`${HOLE_TITLE[tile!.kind]}. Showing `);
    const rows = page.locator(`#tm-panel-${tabForHole(tile!.kind)} tr[data-row]`);
    await expect(rows).toHaveCount(tile!.count);
    const first = realHoles(v.links, v.ready).find((h) => h.kind === tile!.kind)!;
    await expect(page.locator(`[role="tabpanel"] tr[data-trace-id="${first.id}"]`)).toHaveCount(1);
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('tm-shown')).toContainText('Showing all');
  });

  test('Enter on a row opens its trace, and the arrow keys move between rows', async ({ page }) => {
    const v = await view();
    const [a, b] = v.links.requirements.filter((r) => !leftOutReason(r));
    await openScreen(page, 'traceability');
    const row = page.locator(`tr[data-trace-id="${a.id}"]`);
    await row.focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.locator(`tr[data-trace-id="${b.id}"]`)).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(row).toBeFocused();
    await page.keyboard.press('Enter');
    const strip = page.getByRole('region', { name: 'Lineage of the focused item' });
    await expect(strip.locator('.lineage-head .id')).toHaveText(a.id);
  });

  test('a link can name an item, counted or left out', async ({ page }) => {
    const v = await view();
    const counted = v.links.requirements.filter((r) => !leftOutReason(r)).at(-1)!;
    await page.goto(`/#/p/${KEY}/traceability?item=${counted.id}`);
    const row = page.locator(`tr[data-trace-id="${counted.id}"]`);
    await expect(row).toHaveClass(/tm-marked/);
    await expect(row).toBeInViewport();
    const left = v.links.requirements.find((r) => leftOutReason(r));
    if (left) {
      await page.goto(`/#/p/${KEY}/traceability?item=${left.id}`);
      await expect(page.locator('.tm-left tr.tm-marked')).toContainText(leftOutReason(left)!);
    }
    await page.goto(`/#/p/${KEY}/traceability?item=REQ-9999`);
    await expect(page.getByText('REQ-9999 is not in this project now.')).toBeVisible();
  });

  test('sees the packages but cannot build one', async ({ page }) => {
    await openScreen(page, 'traceability');
    await expect(page.getByTestId('tm-evidence')).toBeVisible();
    await openTab(page, /^Review packages/);
    await expect(page.getByTestId('tm-who-builds')).toHaveText('Your role is viewer. An author or an admin can build a package.');
    await expect(page.getByRole('button', { name: /^Build/ })).toHaveCount(0);
    expect((await (await api('viewer')).post(`${PATH}/packages`)).status()).toBe(403);
  });
});

test.describe('as an author', () => {
  test.use({ storageState: stateFile('author') });

  test('builds a review package, which downloads and is listed', async ({ page }) => {
    const before = await view();
    await openScreen(page, 'traceability');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Build review package' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(new RegExp(`^${KEY}-traceability-review-TP-\\d{3}-\\d{4}-\\d\\d-\\d\\d\\.zip$`));
    const zip = await JSZip.loadAsync(readFileSync(await file.path()));
    expect(Object.keys(zip.files).sort()).toEqual(['Traceability-matrix.xlsx', 'Traceability-review.docx', 'Traceability-review.pdf', 'audit-log.csv', 'manifest.json']);
    const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'));
    expect(manifest.counts.requirements).toBe(before.links.totals.requirements);

    await expect(page.locator('.toast.green').last()).toContainText(`Review package ${manifest.package} was built and downloaded.`);
    const after = await view();
    expect(after.packages).toHaveLength(before.packages.length + 1);
    const row = page.getByRole('table', { name: 'Review packages built' }).locator('tbody tr').first();
    await expect(row).toContainText(manifest.package);
    await expect(row).toContainText(after.packages[0].manifestSha);
    await expect(row).toContainText('by the role author');
    await expect(page.getByTestId('tm-delta')).toHaveText(`No hole has opened or closed since ${manifest.package}.`);
  });
});
