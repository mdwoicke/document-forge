// Lasso anything: hold L, draw a loop, ask about just that, pin the answer, send it on. Real mouse moves; no model.
// Relies on the sample project loaded by 02-pipeline, as the other late specs do.
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import type { GraphNode, BacklogData, FlowData } from '../../shared/types.ts';
import type { TraceLinks } from '../../shared/tracelinks.ts';
import { flowNodeId } from '../../shared/flowmermaid.ts';
import type { LassoPins, LassoRoles } from '../../shared/lasso.ts';
import { api, getJson, KEY, openScreen, postJson, stateFile } from './helpers.ts';

test.use({ storageState: stateFile('admin'), deviceScaleFactor: 2 });
const shot = async (page: Page, name: string) => { if (process.env.FORGE_SHOTS) { await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.FORGE_SHOTS}/${name}.png` }); } };
const P = `/api/projects/${KEY}`;
let ctx: APIRequestContext; let links: TraceLinks;
const clear = async () => { for (const p of (await getJson<LassoPins>(ctx, `${P}/lasso/pins`)).pins) expect((await ctx.delete(`${P}/lasso/pins/${p.id}`)).ok()).toBeTruthy(); };
test.beforeAll(async () => { ctx = await api('admin'); links = await getJson<TraceLinks>(ctx, `${P}/trace-links`); });
test.beforeEach(clear);
// pictures only: the notice about demo passwords is not part of this feature
test.beforeEach(async ({ page }) => { if (process.env.FORGE_SHOTS) await page.route(/\/api\/.*first-run/, (r) => r.fulfill({ json: { accounts: [], bannerHidden: true } })); });
test.afterAll(async () => { await clear(); await ctx.dispose(); });

const panel = (page: Page) => page.getByTestId('lasso-panel');
const words = (page: Page) => page.getByTestId('lasso-words');
async function drag(page: Page, l: number, t: number, r: number, b: number) {
  await page.mouse.move(l, t); await page.mouse.down();
  // corner to corner: the box is the shape
  await page.mouse.move((l + r) / 2, (t + b) / 2, { steps: 4 }); await page.mouse.move(r, b, { steps: 4 });
  await page.mouse.up();
}
/** Hold L and draw around these, from a little outside the first to a little outside the last. */
async function lasso(page: Page, first: Locator, last: Locator, o: { width?: number; pad?: number } = {}) {
  const [a, b] = [(await first.boundingBox())!, (await last.boundingBox())!]; const pad = o.pad ?? 2;
  const left = Math.min(a.x, b.x) - pad, right = o.width ? left + o.width : Math.max(a.x + a.width, b.x + b.width) + pad;
  await page.keyboard.down('l');
  await expect(page.getByTestId('lasso-pad')).toBeVisible();
  await drag(page, left, Math.min(a.y, b.y) + (o.width ? 3 : -pad), right, Math.max(a.y + a.height, b.y + b.height) + (o.width ? -3 : pad));
  await page.keyboard.up('l');
}
const rows = (page: Page) => page.locator('.work-scroll tr[data-trace-id^="REQ-"]');
/** Loop the first rows of the requirements table and give back their ids. */
async function threeRows(page: Page): Promise<string[]> {
  await openScreen(page, 'understand');
  await rows(page).first().waitFor();
  await rows(page).first().evaluate((e) => e.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(200);
  const at = await rows(page).evaluateAll((els) => { const w = document.querySelector('.work-scroll')!.getBoundingClientRect(); return els.findIndex((e) => e.getBoundingClientRect().top > w.top + 60); });
  const ids = await rows(page).evaluateAll((els, i) => els.slice(i, i + 3).map((e) => (e as HTMLElement).dataset.traceId!), at);
  await lasso(page, rows(page).nth(at), rows(page).nth(at + 2), { width: 420 });
  return ids;
}
const listed = (page: Page, group: string) => page.locator(`[data-group="${group}"] [data-lasso-item]`).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.lassoItem!));

test('a loop around table rows counts them, and its answers agree with the project', async ({ page }) => {
  const ids = await threeRows(page);
  await expect(words(page)).toHaveText('3 requirements');
  await expect(page.locator('tr[data-lasso="on"]')).toHaveCount(3);
  await shot(page, 'menu');
  // by keyboard: the first choice has the focus, the arrows move, Enter presses
  await expect(page.getByTestId('lasso-tests')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('lasso-owners')).toBeFocused();
  await page.keyboard.press('ArrowUp'); await page.keyboard.press('Enter');
  await expect(page.getByTestId('lasso-headline')).toBeVisible();
  const want = [...new Set(links.requirements.filter((r) => ids.includes(r.id)).flatMap((r) => r.tests))].sort();
  const got = await listed(page, 'Test cases');
  expect(got.length).toBe(Math.min(12, want.length));
  expect(got.filter((t) => !want.includes(t))).toEqual([]);
  await expect(page.locator('[data-group="Test cases"] h4 .num')).toHaveText(String(want.length));
  await shot(page, 'answer');

  // the plan's own points
  await page.getByRole('button', { name: 'Back' }).last().click();
  await page.getByTestId('lasso-estimate').click();
  const stories = [...new Set(links.requirements.filter((r) => ids.includes(r.id)).flatMap((r) => r.stories))];
  const nodes = await getJson<GraphNode<BacklogData>[]>(ctx, `${P}/nodes?kind=backlog`);
  const points = nodes.filter((n) => stories.includes(n.id)).reduce((a, n) => a + (n.data.estimate?.points ?? 0), 0);
  await expect(page.getByTestId('lasso-headline')).toContainText(`${points} point`);
  // Escape puts the panel and the light away
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(page.locator('[data-lasso]')).toHaveCount(0);
});

test('steps of a flow, and a whole lane by its name', async ({ page }) => {
  const flow = (await getJson<GraphNode<FlowData>[]>(ctx, `${P}/nodes?kind=flow`)).find((f) => f.data.state !== 'current')!;
  await page.goto(`/#/p/${KEY}/design?tab=flows&flow=${flow.id}`);
  const node = (id: string) => page.locator(`.flow-card g.node[data-id="${id}"]`);
  await node(flowNodeId(flow.data.steps[0].id)).waitFor();
  await page.locator('.flow-card .dv-view').evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(500);
  const one = node(flowNodeId(flow.data.steps[0].id));
  await lasso(page, one, one, { pad: 6 });
  await expect(words(page)).toHaveText(`1 step of ${flow.id}`);
  await page.getByTestId('lasso-tests').click();
  await expect(page.getByTestId('lasso-answer')).toContainText(/step/i);
  await page.keyboard.press('Escape');

  const head = page.locator('.flow-card g.lane').first().locator('rect').nth(1);
  await lasso(page, head, head, { pad: 4 });
  const lane = flow.data.steps[0].lane; const name = await page.locator('.flow-card g.lane').first().locator('.lane-name').textContent();
  const n = flow.data.steps.filter((s) => (name!.replace(/\s/g, '') === lane.replace(/\s/g, '') ? s.lane === lane : s.lane.replace(/\s/g, '') === name!.replace(/\s/g, ''))).length;
  await expect(words(page)).toHaveText(`${n} step${n === 1 ? '' : 's'} of ${flow.id}`);
  await shot(page, 'flow');
  await page.getByTestId('lasso-forge').click();
  await expect(page.getByTestId('ask-about')).toContainText(flow.id);
  // the step table says the same steps
  await page.keyboard.press('Escape');
  await expect(page.locator('tr[data-flow-step]')).toHaveCount(flow.data.steps.length);
});

test('a pinned answer comes back after a reload, and is removed by its maker or an admin only', async ({ page, browser }) => {
  const ids = await threeRows(page);
  await page.getByTestId('lasso-open').click();
  await page.getByRole('button', { name: 'Pin this answer' }).click();
  await expect(page.getByTestId('lasso-asof')).toContainText('As of');
  const { pins } = await getJson<LassoPins>(ctx, `${P}/lasso/pins`);
  expect(pins.map((p) => p.ids)).toEqual([ids]);
  await page.reload();
  const marker = page.getByTestId('lasso-marker');
  await expect(marker).toHaveCount(1);
  await expect(marker).toHaveText('1');
  await marker.click();
  await expect(page.locator('tr[data-lasso="on"]')).toHaveCount(3);
  await expect(page.getByTestId('lasso-headline')).toHaveText(pins[0].answer!.headline);
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByTestId('lasso-asof')).toContainText('As the project is now');
  await shot(page, 'pin');

  const other = await browser.newContext({ storageState: stateFile('viewer') });
  const v = await other.newPage();
  await openScreen(v, 'understand');
  await v.getByTestId('lasso-pins').click();
  await v.locator('.lasso-list button').first().click();
  await expect(panel(v)).toContainText('Made by an admin');
  await expect(panel(v).getByRole('button', { name: 'Remove' })).toHaveCount(0);
  expect((await (await api('viewer')).delete(`${P}/lasso/pins/${pins[0].id}`)).status()).toBe(403);
  await other.close();
  await panel(page).getByRole('button', { name: 'Remove' }).click();
  await expect(marker).toHaveCount(0);
});

test('sending to a role copies a link that opens the same loop on a fresh page', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await threeRows(page);
  await page.getByTestId('lasso-send').click();
  const { roles } = await getJson<LassoRoles>(ctx, `${P}/lasso/roles`);
  await page.getByTestId('lasso-role').selectOption(roles[0]);
  await page.getByLabel('Note (optional)').fill('Please check these three.');
  await page.getByTestId('lasso-send-go').click();
  await expect(page.getByText('Nothing was emailed', { exact: false }).last()).toBeVisible();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(link).toBe(await page.getByTestId('lasso-link').inputValue());
  const fresh = await context.newPage();
  await fresh.goto(link);
  await expect(panel(fresh)).toContainText('Please check these three.');
  await expect(panel(fresh)).toContainText(roles[0]);
  await expect(fresh.locator('tr[data-lasso="on"]')).toHaveCount(3);
  await expect(fresh.locator('tr[data-lasso="on"]').first()).toBeInViewport();
  expect(fresh.url()).not.toContain('lasso=');
});

test('a link opens the tab it was drawn on, when the screen does not keep it in the address', async ({ page }) => {
  await openScreen(page, 'quality');
  const tab = page.locator('#q-tab-questions');
  await tab.click();
  const id = (await page.locator('.work-scroll [data-trace-id^="Q-"]').first().getAttribute('data-trace-id'))!;
  const made = await postJson(ctx, `${P}/lasso/pins`, { action: 'open', ids: [id], path: 'quality', tab: 'q-tab-questions' });
  await page.goto('about:blank');
  await page.goto(`/#/p/${KEY}/quality?lasso=${made.id}`);
  await expect(panel(page)).toBeVisible();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator(`[data-trace-id="${id}"][data-lasso="on"]`).first()).toBeVisible();
});

test('Ask Forge opens about the loop, with every item in it', async ({ page }) => {
  await openScreen(page, 'questions');
  const row = page.locator('.qq-row');
  await row.first().waitFor();
  await row.first().evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await lasso(page, row.nth(0), row.nth(0), { width: 420 });
  await expect(words(page)).toHaveText('1 question');
  await page.keyboard.press('Escape');
  const ids = await threeRows(page);
  await page.getByTestId('lasso-forge').click();
  await expect(page.getByTestId('ask-panel')).toBeVisible();
  for (const id of ids) await expect(page.getByTestId('ask-about')).toContainText(id);
});

test('a passage of a document has no items, so only its words can be asked about or sent', async ({ page }) => {
  await openScreen(page, 'documents/tech-spec');
  const blocks = page.locator('.work-scroll .blk-p[data-block-id]:not([data-trace-id])');
  await blocks.first().waitFor();
  await blocks.first().evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(300);
  await lasso(page, blocks.first(), blocks.first());
  await expect(words(page)).toHaveText('A passage of text');
  await expect(panel(page)).toContainText('Drag a box around items, or ask Forge about these words.');
  await expect(page.getByTestId('lasso-tests')).toHaveCount(0);
  await page.getByTestId('lasso-forge').click();
  await expect(page.getByTestId('ask-about')).toContainText((await blocks.first().innerText()).replace(/\s+/g, ' ').trim().slice(0, 25));
});

test('it works on the backlog tree, the tests, traceability and the quality questions', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const [screen, pick, said] of [
    ['backlog', '.bl-node[data-trace-id^="STO-"]', '2 stories'], ['tests', 'tr[data-trace-id^="TC-"]', '2 test cases'],
    ['traceability', 'tr[data-trace-id^="REQ-"]', '1 requirement'], ['quality', '.question[data-trace-id^="Q-"]', '1 question'],
  ]) {
    await openScreen(page, screen);
    const row = page.locator(`.work-scroll ${pick}`);
    await row.first().waitFor();
    await row.first().evaluate((e) => e.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(300);
    await lasso(page, row.first(), row.nth(Number(said[0]) - 1), { width: 300 });
    await expect(words(page), screen).toHaveText(said);
    await expect(page.getByTestId('lasso-line'), 'no closing movement when motion is reduced').toHaveCount(0);
    await page.getByTestId('lasso-open').click();
    await expect(page.getByTestId('lasso-headline')).toBeVisible();
    if (screen === 'backlog') {
      const ids = await page.locator('[data-lasso="on"]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.traceId));
      await page.getByRole('button', { name: 'Pin this answer' }).click();
      const link = await page.getByTestId('lasso-link').inputValue();
      await page.goto('about:blank'); await page.goto(link);
      await expect(page.locator(`[data-trace-id="${ids[0]}"][data-lasso="on"]`).first()).toBeInViewport();
    }
    await page.keyboard.press('Escape');
    await expect(panel(page)).toHaveCount(0);
  }
});

test('a question about seven items carries all seven, and is kept that way', async ({ page }) => {
  await ctx.delete(`${P}/ask/thread`);
  await openScreen(page, 'backlog');
  const row = page.locator('.work-scroll .bl-node[data-trace-id^="STO-"]');
  await row.first().waitFor();
  await row.nth(3).evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(300);
  const ids = await row.evaluateAll((els) => els.slice(0, 7).map((e) => (e as HTMLElement).dataset.traceId!));
  await lasso(page, row.first(), row.nth(6), { width: 300 });
  await expect(words(page)).toContainText('7 stories');
  const got = await page.locator('[data-lasso="on"]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.traceId!));
  expect(got.filter((x) => ids.includes(x))).toEqual(ids);
  await page.getByTestId('lasso-forge').click();
  await page.getByTestId('ask-panel').locator('textarea').fill('What do these have in common?');
  const [sent] = await Promise.all([page.waitForRequest((r) => r.method() === 'POST' && /\/ask$/.test(new URL(r.url()).pathname)), page.keyboard.press('Enter')]);
  expect(sent.postDataJSON().about).toMatchObject({ ids: got, lasso: true });
  await expect(page.getByTestId('ask-answer')).toHaveCount(1, { timeout: 30_000 });
  const thread = await getJson<{ turns: { role: string; about?: { ids: string[] } }[] }>(ctx, `${P}/ask/thread`);
  expect(thread.turns.find((t) => t.role === 'user')?.about?.ids).toEqual(got);
  await ctx.delete(`${P}/ask/thread`);
});

test('an answer leads to its items: Show me lights them, a click opens the trace', async ({ page }) => {
  await threeRows(page);
  await page.getByTestId('lasso-tests').click();
  await page.getByRole('button', { name: 'Show me Test cases on the page' }).click();
  await expect(page).toHaveURL(/\/tests/);
  await expect(page.locator('tr[data-spot="now"]')).toHaveCount(1);
  await expect(page.getByTestId('lasso-headline')).toBeVisible();
  const item = page.locator('[data-lasso-item]').first(); const id = await item.getAttribute('data-lasso-item');
  await item.click();
  await expect(page.locator('.work-scroll')).toHaveAttribute('data-tracing', '1');
  await expect(page.locator(`.work-scroll tr[data-trace-id="${id}"].trace-focus`)).toHaveCount(1);
});

test('a big loop keeps the first forty and says so, and pinned steps come back lit', async ({ page }) => {
  // a very tall window, so one loop can go round more than forty rows
  await page.setViewportSize({ width: 1440, height: 6000 });
  await openScreen(page, 'understand');
  await rows(page).first().waitFor();
  await lasso(page, rows(page).first(), rows(page).nth(44), { width: 420 });
  await expect(words(page)).toHaveText('40 requirements');
  await expect(panel(page)).toContainText('The first 40 of 45 items.');
  await page.setViewportSize({ width: 1440, height: 900 });

  const flow = (await getJson<GraphNode<FlowData>[]>(ctx, `${P}/nodes?kind=flow`)).find((f) => f.data.state !== 'current')!;
  const step = `${flow.id}/${flowNodeId(flow.data.steps[0].id)}`;
  await postJson(ctx, `${P}/lasso/pins`, { action: 'owners', ids: [step], path: `design?tab=flows&flow=${flow.id}` });
  await page.goto('about:blank'); await page.goto(`/#/p/${KEY}/design?tab=flows&flow=${flow.id}`);
  await page.locator('.flow-card .dv-view').evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await page.getByTestId('lasso-marker').click();
  await expect(page.locator('.flow-card g.node[data-lasso="on"]')).toHaveCount(1);
});

test('nothing happens in empty space, while typing, or without the key', async ({ page }) => {
  await openScreen(page, 'understand');
  await rows(page).first().waitFor();
  const w = (await page.locator('.work-scroll').boundingBox())!;
  await page.keyboard.down('l');
  // the thin margin left of the heading holds no item
  await drag(page, w.x + 6, w.y + 10, w.x + 30, w.y + 60);
  await page.keyboard.up('l');
  await expect(page.getByText('Nothing here can be selected.')).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
  await expect(page.getByTestId('lasso-pad')).toHaveCount(0);

  const field = page.locator('.work-scroll input[type="search"], .work-scroll input[type="text"], .work-scroll input:not([type])').first();
  await field.click(); await page.keyboard.down('l');
  await expect(page.getByTestId('lasso-pad')).toHaveCount(0);
  await page.keyboard.up('l');
  await expect(field).toHaveValue('l');
});

test('the Lasso button keeps it on, and Escape puts it away without touching the trace', async ({ page }) => {
  await openScreen(page, 'understand');
  await rows(page).first().waitFor();
  await rows(page).first().click();
  await expect(page.locator('.work-scroll')).toHaveAttribute('data-tracing', '1');
  await page.getByTestId('lasso-toggle').click();
  await expect(page.getByTestId('lasso-pad')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('lasso-pad')).toHaveCount(0);
  await expect(page.locator('.work-scroll')).toHaveAttribute('data-tracing', '1');
  await page.keyboard.press('Shift+L');
  await expect(page.getByTestId('lasso-toggle')).toHaveAttribute('aria-pressed', 'true');
});

test('the shape is a box: dragged from any corner, and a thin one down a column takes the rows', async ({ page }) => {
  await openScreen(page, 'understand');
  await rows(page).first().waitFor();
  await rows(page).first().evaluate((e) => e.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(200);
  const at = await rows(page).evaluateAll((els) => { const w = document.querySelector('.work-scroll')!.getBoundingClientRect(); return els.findIndex((e) => e.getBoundingClientRect().top > w.top + 60); });
  const ids = await rows(page).evaluateAll((els, i) => els.slice(i, i + 3).map((e) => (e as HTMLElement).dataset.traceId!), at);
  const [a, b] = [(await rows(page).nth(at).boundingBox())!, (await rows(page).nth(at + 2).boundingBox())!];
  const lit = () => page.locator('.work-scroll tr[data-lasso="on"]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.traceId!));
  // bottom right to top left, 40 pixels wide
  await page.keyboard.down('l');
  await page.mouse.move(a.x + 70, b.y + b.height - 3); await page.mouse.down();
  await page.mouse.move(a.x + 50, a.y + 40, { steps: 5 });
  const line = (await page.getByTestId('lasso-line').locator('path').boundingBox())!;
  expect(Math.abs(line.width - 20)).toBeLessThanOrEqual(3); // a straight-sided box between the two points (plus its 2 pixel line), not a trail
  await page.mouse.move(a.x + 30, a.y + 3, { steps: 5 });
  await shot(page, 'box');
  await page.mouse.up(); await page.keyboard.up('l');
  await expect(words(page)).toHaveText('3 requirements');
  expect(await lit()).toEqual(ids);
});
