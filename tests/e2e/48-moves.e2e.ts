// Connected screen moves: a click on an item that opens another screen sends a chip from the click to the item there. The
// chip must land, must never be in the way, and must not appear when it should not. No model is called.
// Relies on the sample project loaded by 02-pipeline, as the other late specs do.
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { AskAnswer } from '../../shared/ask.ts';
import type { ObjectivesReport } from '../../shared/objectives.ts';
import { kindOfId } from '../../web/src/ask/ids.ts';
import { stageOfKind } from '../../web/src/lib/stages.ts';
import { api, E2E, getJson, KEY, openScreen, stateFile } from './helpers.ts';

test.use({ storageState: stateFile('admin') });

const ghost = (page: Page) => page.locator('[data-move-ghost]');
const at = (screen: string) => new RegExp(`#/p/${KEY}/${screen}`);
interface Seen { at: number; what: string }

/** Writes down when a chip is attached, changes phase and is removed, from before the app starts. */
async function record(page: Page) {
  await page.addInitScript(() => {
    const log: { at: number; what: string }[] = [];
    (window as any).__moves = log;
    const chip = (n: Node): n is HTMLElement => n instanceof HTMLElement && n.hasAttribute('data-move-ghost');
    new MutationObserver((list) => {
      for (const m of list) {
        if (m.type === 'attributes') { log.push({ at: performance.now(), what: (m.target as HTMLElement).dataset.moveGhost! }); continue; }
        m.addedNodes.forEach((n) => { if (chip(n)) log.push({ at: performance.now(), what: 'attached' }); });
        m.removedNodes.forEach((n) => { if (chip(n)) log.push({ at: performance.now(), what: 'removed' }); });
      }
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-move-ghost'] });
  });
}
const seen = (page: Page) => page.evaluate(() => (window as any).__moves as Seen[]);
const attached = async (page: Page) => (await seen(page)).filter((x) => x.what === 'attached').length;
const forget = (page: Page) => page.evaluate(() => { (window as any).__moves.length = 0; });
const lastMove = (page: Page) => page.evaluate(() => document.documentElement.dataset.lastMove);
/** Long enough for a chip to have been drawn, had there been one. */
const none = async (page: Page, why: string) => { await page.waitForTimeout(400); expect(await attached(page), why).toBe(0); await expect(ghost(page)).toHaveCount(0); };

/** A requirement in the list "Requirements tied to no objective" on Objectives, and the link to its trace row. */
async function rowLink(page: Page) {
  const { untied } = await getJson<ObjectivesReport>(await api('viewer'), `/api/projects/${KEY}/objectives`);
  expect(untied.length, 'a requirement tied to no objective').toBeGreaterThan(0);
  const id = untied[Math.min(2, untied.length - 1)].id;
  const link = page.getByRole('link', { name: `See the full trace row of ${id}`, exact: true });
  await openScreen(page, 'objectives');
  await expect(link).toBeVisible();
  return { id, link };
}
/** Keeps the Traceability screen waiting for its data, so that the chip has to wait too. */
const slow = (page: Page, ms: number) => page.route(`**/api/projects/${KEY}/trace-matrix*`, async (r) => { await new Promise((done) => setTimeout(done, ms)); await r.continue().catch(() => {}); });
/** The item whose element has the focus, once it has settled. */
async function focused(page: Page, id: string) {
  await expect(page.locator(`tr[data-trace-id="${id}"]`)).toBeFocused();
  await page.waitForTimeout(900);
  return page.evaluate(() => { const e = document.activeElement as HTMLElement; return `${e.tagName} ${e.dataset.traceId} ${e.className}`; });
}

test.beforeEach(async ({ page }) => { await record(page); });

/** Answers the Traceability screen at once with what the server says now, so that the chip is tested and not the server's speed. */
async function ready(page: Page) {
  const json = await getJson(await api('admin'), `/api/projects/${KEY}/trace-matrix`);
  await page.route(`**/api/projects/${KEY}/trace-matrix`, (r) => r.fulfill({ json }));
}
/** Follows the link and waits for the chip to end; checks that the screen arrived exactly as it does without one. */
async function follow(page: Page) {
  const { id, link } = await rowLink(page);
  await forget(page);
  await page.evaluate((x) => {
    (window as any).__row = undefined;
    const look = () => { if (document.querySelector(`.work-scroll tr.tm-marked[data-trace-id="${x}"]`)) (window as any).__row = performance.now(); else requestAnimationFrame(look); };
    look();
  }, id);
  await link.click();
  await expect(page).toHaveURL(at(`traceability\\?item=${id}`));
  const row = page.locator(`tr[data-trace-id="${id}"]`);
  await expect(row).toHaveClass(/tm-marked/);
  await expect(row).toBeFocused();
  await expect(row).toBeInViewport();
  await expect.poll(async () => (await seen(page)).at(-1)?.what, { timeout: 5000 }).toBe('removed');
  await expect(ghost(page)).toHaveCount(0);
  // nothing is left on the row
  expect(await row.evaluate((e) => [e.getAttribute('style') ?? '', e.className.includes('move')])).toEqual(['', false]);
  const log = await seen(page), start = log[0].at, ends = log.find((x) => x.what === 'fly' || x.what === 'fade')!;
  expect(log.at(-1)!.at - start).toBeLessThan(2000);
  const rowAt = await page.evaluate(() => (window as any).__row as number) - start;
  return { id, log, end: await lastMove(page), rowAt: Math.round(rowAt), hold: Math.round(ends.at - start) };
}

test('the chip carries a requirement from Objectives to its row and lands on it, five times in a row', async ({ page }) => {
  await ready(page);
  const holds: number[] = [];
  for (let i = 0; i < 5; i++) {
    const r = await follow(page);
    expect(r.end, JSON.stringify(r)).toBe(`landed:${r.id}`);
    expect(r.log.map((x) => x.what)).toEqual(['attached', 'fly', 'land', 'removed']);
    holds.push(r.hold);
    await page.goto('/#/projects');
    if (i % 2) await page.reload(); // a first visit has to fetch the screen's code as well
  }
  console.log(`data ready: the chip held for ${holds.join(', ')} ms`);
});

test('with the server as it is, the chip lands when the row is there in time and fades when it is not', async ({ page }) => {
  const lines: string[] = [];
  for (let i = 0; i < 5; i++) {
    const r = await follow(page);
    lines.push(`${r.end} (row marked at ${r.rowAt} ms, chip held ${r.hold} ms)`);
    // between the two the frame rate decides
    if (r.rowAt < 700) expect(r.end, JSON.stringify(r)).toBe(`landed:${r.id}`);
    if (r.rowAt > 950) expect(r.end, JSON.stringify(r)).toBe(`faded:${r.id}`);
    await page.goto('/#/projects');
    if (i % 2) await page.reload();
  }
  console.log(`live server:\n  ${lines.join('\n  ')}`);
});

test('a click on an item and then on the stage list carries nothing', async ({ page }) => {
  await openScreen(page, 'understand');
  const row = page.locator('.work-scroll tr[data-trace-id^="REQ-"]').first();
  await row.locator('.id').first().click();
  // Traceability would be a place for this requirement, had it been the thing that was clicked
  await page.locator('.rail').getByRole('link', { name: /Traceability/ }).click();
  await expect(page).toHaveURL(at('traceability'));
  await none(page, 'the last click was not on an item');
});

test('during the wait a click goes through, and the chip goes away', async ({ page }) => {
  await slow(page, 1500);
  const { id, link } = await rowLink(page);
  await link.click();
  await expect(ghost(page)).toHaveCount(1);
  await page.locator('.rail').getByRole('link', { name: /Questions/ }).click();
  await expect(page).toHaveURL(at('questions'));
  await expect(ghost(page)).toHaveCount(0);
  expect(await lastMove(page)).toBe(`faded:${id}`);
  const log = await seen(page), when = (what: string) => log.find((x) => x.what === what)!.at;
  expect(when('removed') - when('cancel')).toBeLessThan(200);
  expect(await attached(page)).toBe(1);
});

test('when the item does not turn up the chip fades, inside its limit', async ({ page }) => {
  await slow(page, 3000);
  const { id, link } = await rowLink(page);
  await link.click();
  await expect.poll(() => lastMove(page)).toBe(`faded:${id}`);
  const log = await seen(page);
  expect(log.map((x) => x.what)).toEqual(['attached', 'fade', 'removed']);
  expect(log[2].at - log[0].at).toBeLessThan(1700);
  // the screen still arrives as it always did
  await expect(page.locator(`tr[data-trace-id="${id}"]`)).toBeFocused();
});

test('the chip cannot be clicked, read out or found as text', async ({ page }) => {
  await slow(page, 1500);
  const { id, link } = await rowLink(page);
  await link.click();
  await expect(ghost(page)).toHaveCount(1);
  const chip = await ghost(page).evaluate((e) => {
    const r = e.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return {
      hidden: e.getAttribute('aria-hidden'), events: getComputedStyle(e).pointerEvents, text: e.textContent, children: e.childNodes.length, parent: e.parentElement!.tagName,
      id: e.dataset.id, hit: hit === e, attrs: e.getAttributeNames().filter((n) => /trace|item|nav|tabindex|role/.test(n)), inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
    };
  });
  expect(chip).toEqual({ hidden: 'true', events: 'none', text: '', children: 0, parent: 'BODY', id, hit: false, attrs: [], inside: true });
});

test('with reduced motion there is no chip, and the focus ends in the same place with and without one', async ({ page }) => {
  const { id, link } = await rowLink(page);
  await link.click();
  const withChip = await focused(page, id);
  expect(await attached(page), 'a chip with motion').toBe(1);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openScreen(page, 'objectives');
  await forget(page);
  await page.getByRole('link', { name: `See the full trace row of ${id}`, exact: true }).click();
  expect(await focused(page, id)).toBe(withChip);
  await none(page, 'reduced motion');
});

test('Back carries nothing, and neither does a move while a dialog is open', async ({ page }) => {
  const { id, link } = await rowLink(page);
  await link.click();
  await expect(page.locator(`tr[data-trace-id="${id}"]`)).toBeFocused();
  await expect.poll(async () => (await seen(page)).at(-1)?.what).toBe('removed');
  await forget(page);
  // a fresh click on the item first, so that only the way back speaks against a chip
  await page.locator(`tr[data-trace-id="${id}"] .id`).first().click();
  await page.goBack();
  await expect(page).toHaveURL(at('objectives'));
  await none(page, 'Back');

  await expect(link).toBeVisible();
  await page.evaluate(() => { const d = document.createElement('div'); d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true'); document.body.append(d); });
  await link.click();
  await expect(page).toHaveURL(at('traceability'));
  await none(page, 'a dialog is open');
});

/** Finds an item in the palette and opens it. The first item found is the marked row, so Enter opens it. */
async function fromPalette(page: Page, q: string, how: 'Enter' | 'click') {
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: /^Search commands/ }).fill(q);
  const row = page.locator('#palette-list [role="option"][aria-selected="true"][data-move-id]');
  await expect(row).toBeVisible();
  const id = (await row.getAttribute('data-move-id'))!;
  if (how === 'Enter') await page.keyboard.press('Enter'); else await row.click();
  return id;
}

test('an item opened from the palette or from a trace card is carried too, but not while Show me is on', async ({ page }) => {
  for (const how of ['Enter', 'click'] as const) {
    await openScreen(page, 'plan');
    await forget(page);
    const id = await fromPalette(page, 'REQ-00', how);
    await expect(page).toHaveURL(at(stageOfKind(kindOfId(id)!)));
    await expect.poll(() => attached(page), { message: `the palette, ${how}` }).toBe(1);
    await expect.poll(() => lastMove(page)).toMatch(new RegExp(`^(landed|faded):${id}$`));
    await expect(ghost(page)).toHaveCount(0);
  }

  // a card in the trace diagram
  await openScreen(page, 'understand');
  await page.locator('.work-scroll tr[data-trace-id^="REQ-"] .id').first().click();
  const card = page.locator('.lineage-col button[data-move-id^="TC-"], .lineage-col button[data-move-id^="STO-"]').first();
  await expect(card).toBeVisible();
  await forget(page);
  await card.click();
  await expect(page).toHaveURL(/\/(tests|backlog)/);
  await expect.poll(() => attached(page), { message: 'a trace card' }).toBe(1);

  // the same palette step, with Show me on
  const answer: AskAnswer = { id: 'made-up', question: 'Which requirement?', blocks: [{ type: 'items', items: [{ id: 'REQ-001', kind: 'requirement', title: 'The first one' }] }], refs: [], followUps: [], mode: 'instant', sources: [], durationMs: 1, at: new Date().toISOString() };
  await page.route(`**/api/projects/${KEY}/ask/thread`, (r) => r.fulfill({ json: { projectKey: KEY, turns: [{ id: 'u', role: 'user', text: answer.question, at: answer.at }, { id: 'a', role: 'assistant', answer, at: answer.at }] } }));
  await page.goto('/#/projects');
  await page.reload();
  await openScreen(page, 'understand');
  const pill = page.getByTestId('ask-pill');
  await expect(pill.or(page.getByTestId('ask-panel'))).toBeVisible();
  if (await pill.isVisible()) await pill.click();
  await page.getByTestId('show-me').click();
  await expect(page.getByTestId('spot-bar')).toBeVisible();
  await page.locator('.rail a[href$="/plan"]').click();
  await expect(page).toHaveURL(at('plan'));
  await expect(page.getByTestId('spot-bar')).toBeVisible();
  await forget(page);
  const id = await fromPalette(page, 'REQ-00', 'Enter');
  await expect(page).toHaveURL(at(stageOfKind(kindOfId(id)!)));
  await expect(page.getByTestId('spot-bar')).toBeVisible();
  await none(page, 'Show me is on');
});

test('a picture of the chip on its way', async ({ page }) => {
  test.skip(!process.env.FORGE_SHOTS, 'only when screenshots are asked for');
  await ready(page);
  for (const theme of ['dark', 'light']) {
    const { link } = await rowLink(page);
    await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
    // the page stops in the middle of the flight: no more frames, and no timer to take the chip away
    await page.evaluate(() => {
      const frame = window.requestAnimationFrame.bind(window), timer = window.setTimeout.bind(window);
      (window as any).setTimeout = (f: () => void, ms?: number) => (ms === 1600 ? 0 : timer(f, ms));
      let left = 5;
      window.requestAnimationFrame = (f) => (document.querySelector('[data-move-ghost="fly"]') && left-- <= 0 ? 0 : frame(f));
    });
    await link.click();
    await expect(page.locator('[data-move-ghost="fly"]')).toHaveCount(1);
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(E2E.root, 'docs', 'moves', `mid-flight-${theme}.png`) });
    await page.goto('/#/projects');
    await page.reload();
  }
});
