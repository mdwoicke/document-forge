// Requirement river on the sample project: every number in the picture is the number the Traceability screen prints,
// a stream lists its requirements, the picture and the table say the same, and all of it works from the keyboard, on a
// narrow screen and in both themes. Expected numbers are read from the same server. Needs the project of 02-pipeline.
import { test, expect, type Locator, type Page } from '@playwright/test';
import { join } from 'node:path';
import { E2E, api, getJson, KEY, openScreen, stateFile } from './helpers.ts';
import { countedLine, leftOutReason, standText, type TraceMatrixView } from '../../shared/tracematrix.ts';
import { riverOf, type River, type RiverNode } from '../../shared/river.ts';
import { tabForHole } from '../../web/src/screens/traceability/trace-logic.ts';

test.use({ storageState: stateFile('viewer') });

const FIRST = 40;
let view: TraceMatrixView;
let river: River;
test.beforeAll(async () => {
  view = await getJson<TraceMatrixView>(await api('viewer'), `/api/projects/${KEY}/trace-matrix`);
  river = riverOf(view.links, view.ready);
});

/**
 * The sample has a story and a test for everything, so its river has no gap. This is the same answer with some links
 * taken out and a real run put in, served in place of the real one: the screen is real, the gaps are made here.
 */
function withGaps(v: TraceMatrixView): TraceMatrixView {
  const out = structuredClone(v);
  const { links } = out;
  const counted = links.requirements.filter((r) => !leftOutReason(r));
  const hole = (kind: 'requirement-no-story' | 'requirement-no-test' | 'requirement-no-source', r: (typeof counted)[0]) => links.holes.push({ kind, id: r.id, title: r.title, why: 'Taken out for this test.' });
  counted.forEach((r, i) => {
    if (i >= 50 && i < 54) { r.stories = []; hole('requirement-no-story', r); }
    if (i >= 53 && i < 59) { r.tests = []; r.uatTests = []; hole('requirement-no-test', r); }
    if (i >= 70 && i < 73) { r.sources = []; hole('requirement-no-source', r); }
    r.tested = i < 30 ? 'yes' : i < 42 || !r.tests.length ? 'no' : 'no-data';
  });
  links.evidence = 'real';
  Object.assign(links.totals, { withStories: counted.length - 4, withTests: counted.length - 6, tested: 30 });
  return out;
}
const serveGaps = async (page: Page): Promise<River> => {
  const v = withGaps(view);
  await page.route('**/api/projects/*/trace-matrix', (route) => route.fulfill({ json: v }));
  return riverOf(v.links, v.ready);
};

/** A tab sits in the bar, or in the "More" menu when the work area is narrow. */
async function openTab(page: Page, name: RegExp) {
  const tab = page.getByRole('tab', { name });
  if (await tab.isVisible()) await tab.click();
  else { await page.locator('.tm .tabs-more-btn').first().click(); await page.getByRole('menuitem', { name }).click(); }
}
const openRiver = async (page: Page) => { await page.goto(`/#/p/${KEY}/traceability?tab=river`); await expect(page.locator('.rv-svg')).toBeVisible(); };
const node = (page: Page, id: string): Locator => page.locator(`.rv-svg [data-node="${id}"]`);
/** A gap when there is one, else the stream that has a test. */
const choice = (): RiverNode => ['test.none', 'story.none', 'test.with', 'req.all'].map((id) => river.nodes.find((n) => n.id === id)).find((n) => n)!;
const listed = (page: Page) => page.getByTestId('river-list').locator('li[data-trace-id]');

for (const gaps of [false, true]) test(`every number in the picture is on the Traceability page${gaps ? ', with gaps and results' : ''}`, async ({ page }) => {
  const river = gaps ? await serveGaps(page) : riverOf(view.links, view.ready);
  const c = river.counts;
  if (gaps) expect(river.nodes).toHaveLength(10);
  await openScreen(page, 'traceability');
  await expect(page.getByRole('tab', { name: /^Matrix/ })).toHaveAttribute('aria-selected', 'true');
  await openTab(page, /^River/);
  await expect(page.locator('.rv-svg [data-node]')).toHaveCount(river.nodes.length);
  await expect(page.locator('.rv-svg [data-band]')).toHaveCount(river.links.length);
  const stat = (i: number) => page.getByTestId('tm-totals').locator('.stat').nth(i);
  for (const n of river.nodes) {
    const printed = page.locator(`.rv-svg [data-count="${n.id}"]`);
    await expect(printed, n.id).toHaveText(String(n.count));
    if (n.hole) await expect(page.locator(`.tm-tile[data-hole="${n.hole}"] .tm-tile-n`), n.id).toHaveText(String(n.count));
  }
  const count = (id: string) => river.nodes.find((n) => n.id === id)?.count ?? 0;
  await expect(stat(0)).toContainText(String(count('req.all')));
  if (view.ready.backlog) await expect(stat(1)).toContainText(String(count('story.with')));
  if (view.ready.tests) await expect(stat(2)).toContainText(String(count('test.with')));
  await expect(stat(3)).toContainText(standText(c, 'tested'));
  if (c.tested === null) expect(count('result.no-data')).toBe(count('test.with'));
  else expect([count('result.tested'), count('result.not-yet'), count('result.no-data')]).toEqual([c.tested, c.testedNotYet, c.testedNoData]);
  await expect(page.getByTestId('river-caption')).toHaveText(`Each band is a number of requirements. ${countedLine(c)}`);
  for (const a of river.asides) {
    const tile = page.locator(`.tm-tile[data-hole="${a.hole}"] .tm-tile-n`);
    await expect(tile).toHaveText(a.pending ? 'Not known yet' : a.count ? String(a.count) : 'None');
    if (river.asides.some((x) => x.count || x.pending)) await expect(page.locator(`[data-aside="${a.hole}"]`)).toContainText(a.pending ? 'Not known yet' : String(a.count));
  }
});

for (const id of ['', 'source.none', 'story.none', 'test.none']) test(`choosing a stream lists its requirements${id ? `, and the gap ${id} opens its rows` : ''}`, async ({ page }) => {
  const river = id ? await serveGaps(page) : undefined;
  await openRiver(page);
  const n = river ? river.nodes.find((x) => x.id === id)! : choice();
  await node(page, n.id).click();
  await expect(node(page, n.id)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('river-said')).toHaveText(`${n.count} ${n.count === 1 ? 'requirement' : 'requirements'} listed.`);
  if (n.count > FIRST) {
    await expect(listed(page)).toHaveCount(FIRST);
    await page.getByRole('button', { name: `Show all ${n.count}` }).click();
    await expect(listed(page).nth(FIRST)).toBeFocused();
  }
  await expect(listed(page)).toHaveCount(n.count);
  await expect(listed(page).first()).toContainText(n.ids[0]);
  if (n.hole) {
    await page.getByRole('button', { name: 'See these rows in the matrix' }).click();
    const tab = tabForHole(n.hole);
    await expect(page.locator(`#tm-tab-${tab}`)).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator(`#tm-tab-${tab}`)).toBeFocused();
    await expect(page.locator(`#tm-panel-${tab} tr[data-row]`)).toHaveCount(n.count);
  }
});

test('a band can be chosen, and choosing it again clears it', async ({ page }) => {
  await openRiver(page);
  const l = [...river.links].sort((a, b) => b.count - a.count)[0];
  const band = page.locator(`.rv-svg [data-band="${l.id}"]`);
  // near its far end: the words of the bar it leaves stand on its first half, and a click on those chooses the bar
  const box = (await band.boundingBox())!;
  const position = { x: box.width * 0.85, y: box.height / 2 };
  await band.click({ position });
  await expect(band).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('river-list').locator('h3')).toContainText(`${l.count} `);
  await expect(listed(page)).toHaveCount(Math.min(FIRST, l.count));
  await band.click({ position });
  await expect(listed(page)).toHaveCount(0);
  await expect(page.getByTestId('river-list')).toContainText('Choose a stream to list its requirements.');
});

test('the keyboard reaches every stream, Enter and Space choose, Esc clears', async ({ page }) => {
  await openRiver(page);
  await page.locator('.rv-switch').getByRole('button', { name: 'Table' }).focus();
  const want = river.stations.flatMap((s) => [...s.nodes, ...river.links.filter((l) => s.nodes.includes(l.from)).map((l) => l.id)]);
  const got: string[] = [];
  for (let i = 0; i < want.length; i++) {
    await page.keyboard.press('Tab');
    got.push(await page.evaluate(() => { const d = (document.activeElement as SVGElement).dataset; return d.node ?? d.band ?? ''; }));
  }
  expect(got.slice().sort()).toEqual(want.slice().sort());
  expect(got[0]).toBe(want[0]);
  const n = choice();
  await node(page, n.id).focus();
  await page.keyboard.press('Enter');
  await expect(node(page, n.id)).toHaveAttribute('aria-pressed', 'true');
  await expect(node(page, n.id)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(node(page, n.id)).toHaveAttribute('aria-pressed', 'false');
  await expect(node(page, n.id)).toBeFocused();
  await page.keyboard.press('Space');
  await expect(node(page, n.id)).toHaveAttribute('aria-pressed', 'true');
  await expect(node(page, n.id)).toHaveAccessibleName(new RegExp(`${n.label}\\. ${n.count} of ${river.total} `));
});

test('the table holds the same counts, chooses the same streams and is remembered', async ({ page }) => {
  await openRiver(page);
  await page.locator('.rv-switch').getByRole('button', { name: 'Table' }).click();
  const table = page.getByRole('table', { name: 'The river as a table' });
  for (const n of river.nodes) await expect(table.locator(`[data-count="${n.id}"]`), n.id).toHaveText(String(n.count));
  const between = page.getByRole('table', { name: 'Between stations' });
  await expect(between.locator('tbody tr')).toHaveCount(river.links.length);
  for (const l of river.links) await expect(between.locator(`tr[data-band="${l.id}"] td.num`), l.id).toHaveText(String(l.count));
  const n = choice();
  await table.locator(`tr[data-node="${n.id}"]`).getByRole('button').click();
  await expect(listed(page)).toHaveCount(Math.min(FIRST, n.count));
  await page.reload();
  await expect(table).toBeVisible();
  await page.locator('.rv-switch').getByRole('button', { name: 'Picture' }).click();
  await expect(page.locator('.rv-svg')).toBeVisible();
});

test('on a phone the river runs down, and nothing scrolls sideways', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openRiver(page);
  await expect(page.locator('.rv-svg')).toHaveAttribute('data-orient', 'down');
  for (const n of river.nodes) await expect(page.locator(`.rv-svg [data-count="${n.id}"]`)).toHaveText(String(n.count));
  // the top bar and the page title are wider than a phone on every screen; the river must add nothing to that
  const over = () => page.evaluate(() => {
    const river = document.querySelector('.rv')!, edge = river.getBoundingClientRect().right;
    const past = [...river.querySelectorAll('*')].filter((e) => !e.closest('.table-wrap *, .sr-only') && e.getBoundingClientRect().right > edge + 1);
    const work = document.querySelector('.work-scroll')!;
    return { past: past.map((e) => e.getAttribute('class')), work: work.scrollWidth, page: document.documentElement.scrollWidth };
  });
  const river1 = await over();
  expect(river1.past).toEqual([]);
  await node(page, choice().id).click();
  expect((await over()).past).toEqual([]);
  await openTab(page, /^Matrix/);
  const matrix = await page.evaluate(() => ({ work: document.querySelector('.work-scroll')!.scrollWidth, page: document.documentElement.scrollWidth }));
  expect({ work: river1.work, page: river1.page }).toEqual(matrix);
});

for (const theme of ['light', 'dark'] as const) {
  test(`draws in the ${theme} theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript((t) => localStorage.setItem('forge.theme', t), theme); // the app keeps its own choice of theme
    await openRiver(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(page.locator('.rv-svg [data-count="req.all"]')).toBeVisible();
    await expect(page.locator('.rv-svg [data-count="req.all"]')).toHaveText(String(river.total));
  });
}

test('with reduced motion the finished picture is there at once', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openRiver(page);
  expect(await page.evaluate(() => document.querySelector('.rv-svg')!.getAnimations({ subtree: true }).length)).toBe(0);
});

// Pictures for docs/river, and the check that the words stay clear of each other at the size they are really drawn.
const shot = (page: Page, name: string) => page.locator('.rv').screenshot({ path: join(E2E.root, 'docs', 'river', name) });
const clashes = (page: Page) => page.evaluate(() => {
  const words = [...document.querySelectorAll<SVGTextElement>('.rv-svg text')].map((t) => ({ t: t.textContent, r: t.getBoundingClientRect() }));
  const svg = document.querySelector('.rv-card')!.getBoundingClientRect();
  const bars = [...document.querySelectorAll('.rv-bar')].map((b) => ({ t: 'a bar', r: b.getBoundingClientRect() }));
  const out = words.filter((w) => w.r.right > svg.right).map((w) => `${w.t} runs out of the card`);
  // a line box is taller than its letters, so only sideways overlap on the same line counts
  words.forEach((a, i) => { for (const b of [...words.slice(i + 1), ...bars]) if (a.r.left < b.r.right - 1 && b.r.left < a.r.right - 1 && Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > Math.min(a.r.height, b.r.height) * 0.5) out.push(`${a.t} / ${b.t}`); });
  return out;
});
const settled = (page: Page) => page.waitForFunction(() => document.querySelector('.rv-svg')!.getAnimations({ subtree: true }).every((a) => a.playState === 'finished'));
const SHOTS = [['light', 'light', 0, 1440], ['dark', 'dark', 0, 1440], ['presenter-140-dark', 'dark', 140, 1440], ['presenter-140-light-1280', 'light', 140, 1280], ['phone-light', 'light', 0, 390], ['phone-dark', 'dark', 0, 390]] as const;
for (const [name, theme, step, width] of SHOTS) {
  test(`the words keep clear of each other: ${name}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 2600 }); // tall, so the bars pinned to the window stay out of the picture
    await page.addInitScript(([t, s]) => { localStorage.setItem('forge.theme', t as string); if (s) { sessionStorage.setItem('forge.presenting', '1'); localStorage.setItem('forge.presentStep', '2'); } }, [theme, step]);
    for (const gaps of [false, true]) {
      if (gaps) { await serveGaps(page); await page.reload(); }
      await openRiver(page);
      await page.evaluate(() => document.fonts.ready);
      await settled(page);
      expect(await clashes(page), gaps ? 'with gaps' : 'the sample').toEqual([]);
      if (gaps || name === 'light') await shot(page, `${gaps ? 'gaps' : 'sample'}-${name}.png`);
    }
    await node(page, 'test.none').click();
    await page.mouse.move(0, 0);
    await page.waitForTimeout(200);
    await shot(page, `chosen-${name}.png`);
  });
}
