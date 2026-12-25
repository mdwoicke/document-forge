// Design > Flows in the diagram viewer: the tab and the flow in the address, lanes, zoom and pan, pins that stay on their
// steps and open at any zoom and in full screen, the Esc order, the map, the box to change a flow, the earlier drawing and
// the picture downloads with their audit rows. Relies on the sample project built by 02-pipeline.
import { readFileSync } from 'node:fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { api, getJson, KEY, postJson, stateFile } from './helpers.ts';
import type { FlowPins, PinsOverview } from '../../shared/pins.ts';
import type { FlowData, GraphNode } from '../../shared/types.ts';

test.use({ storageState: stateFile('author') });

type Flow = GraphNode<FlowData>;
const num = (id: string) => Number(id.replace(/\D/g, ''));
async function flowsOf(): Promise<Flow[]> {
  const all = await getJson<Flow[]>(await api('author'), `/api/projects/${KEY}/nodes?kind=flow`);
  return all.filter((f) => f.status !== 'retired').sort((a, b) => num(a.id) - num(b.id));
}
/** The flow with the most steps. */
const longest = (flows: Flow[]) => [...flows].sort((a, b) => b.data.steps.length - a.data.steps.length)[0];

const card = (page: Page) => page.locator('section.flow-card');
const viewer = (page: Page) => card(page).locator('> .dv');
const view = (page: Page) => viewer(page).locator('> .dv-view');
async function openFlow(page: Page, id: string) {
  await page.goto(`/#/p/${KEY}/design?tab=flows&flow=${id}`);
  await expect(page.locator(`#fl-${id}`)).toBeVisible();
  await expect(viewer(page).locator('.lane-box')).toBeVisible();
  await expect(viewer(page)).toHaveAttribute('data-layout-ready', '');
  await expect(card(page).locator('.pin-trays-wrap, .pin-note')).not.toHaveCount(0);
}
/** Bring the view to the middle of the page, and wait until the page stands still. */
async function centre(page: Page) { await view(page).evaluate((e) => e.scrollIntoView({ block: 'center' })); await page.waitForTimeout(80); }
const pose = (page: Page) => viewer(page).evaluate((el) => {
  const v = el.querySelector<HTMLElement>(':scope > .dv-view')!;
  return { scale: Number((el as HTMLElement).dataset.scale), x: parseFloat(v.style.getPropertyValue('--dv-x')), y: parseFloat(v.style.getPropertyValue('--dv-y')) };
});
const scrollTop = (page: Page) => page.locator('.work-scroll').evaluate((e) => e.scrollTop);
const settle = (page: Page) => page.waitForTimeout(230); // longer than the 140 ms a zoom takes
async function zoomTo(page: Page, presses: number) {
  await viewer(page).getByRole('button', { name: 'Show at 100%' }).click();
  for (let i = 0; i < Math.abs(presses); i++) await viewer(page).getByRole('button', { name: presses > 0 ? 'Zoom in' : 'Zoom out' }).click();
  await settle(page);
}
/** How far each pin's centre is from the top right corner of its step, in screen px, and the pins' sizes. */
const pinGaps = (page: Page, fp: FlowPins) => viewer(page).evaluate((el, pins) => pins.map((p) => {
  const b = el.querySelector(`.pin-layer .pin[data-pin-n="${p.n}"]`)?.getBoundingClientRect();
  // lanes name a step in data-id, Mermaid in the element's id
  const g = el.querySelector(`g.node[data-id="${p.node}"], g.node[id*="-flowchart-${p.node}-"]`)?.getBoundingClientRect();
  return b && g ? { n: p.n, gap: Math.hypot(b.left + b.width / 2 - g.right, b.top + b.height / 2 - g.top), h: b.height } : { n: p.n, gap: 9999, h: 0 };
}), fp.pins.filter((p) => p.stepId !== null).map((p) => ({ n: p.n, node: `n_${p.stepId!.replace(/[^A-Za-z0-9_]/g, '_')}` })));
async function pinnedFlow(): Promise<FlowPins> {
  const ov = await getJson<PinsOverview>(await api('author'), `/api/projects/${KEY}/pins`);
  return [...ov.flows].sort((a, b) => b.pins.length - a.pins.length)[0];
}
const openPin = (l: Locator) => l.evaluate((e) => (e as HTMLElement).dataset.pinN);

test('the tab and the flow are in the address, and each choice is one step back', async ({ page }) => {
  const flows = await flowsOf();
  test.skip(flows.length < 2, 'The sample has one flow.');
  await page.goto(`/#/p/${KEY}/design`);
  await page.getByRole('tab', { name: /^Flows/ }).click();
  await expect(page).toHaveURL(/\?tab=flows$/);
  await expect(page.locator(`#fl-${flows[0].id}`)).toBeVisible();
  await expect(card(page)).toHaveCount(1);
  const list = page.getByRole('navigation', { name: 'Flows' });
  await expect(list.getByRole('button')).toHaveCount(flows.length);
  await list.getByRole('button', { name: new RegExp(flows[1].id) }).click();
  await expect(page).toHaveURL(new RegExp(`tab=flows&flow=${flows[1].id}$`));
  await expect(list.locator('[aria-current="true"]')).toContainText(flows[1].title);

  await page.reload();
  await expect(page.locator(`#fl-${flows[1].id}`)).toBeVisible();
  await page.goBack();
  await expect(page.locator(`#fl-${flows[0].id}`)).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('tab', { name: /^Capability map/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page).not.toHaveURL(/tab=/);

  // the arrow keys move along the list without choosing
  await page.goto(`/#/p/${KEY}/design?tab=flows`);
  await list.getByRole('button').first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(list.getByRole('button').nth(1)).toBeFocused();
  await expect(page).toHaveURL(/\?tab=flows$/);

  // a run of arrow keys along the tabs is one step back, and the number keys still work
  await page.getByRole('tab', { name: /^Flows/ }).focus();
  for (let i = 0; i < 3; i++) { await page.keyboard.press('ArrowLeft'); await page.waitForTimeout(80); }
  await expect(page).toHaveURL(/tab=interfaces$/);
  await page.goBack();
  await expect(page).toHaveURL(/\?tab=flows$/);
  await page.locator('h1').click();
  await page.keyboard.press('4');
  await expect(page).toHaveURL(/tab=data$/);

  // an unknown tab or flow is the default, without an error
  await page.goto(`/#/p/${KEY}/design?tab=nonsense&flow=x`);
  await expect(page.getByRole('tab', { name: /^Capability map/ })).toHaveAttribute('aria-selected', 'true');
  await page.goto(`/#/p/${KEY}/design?tab=flows&flow=FLW-999`);
  await expect(page.locator(`#fl-${flows[0].id}`)).toBeVisible();
});

test('every flow is drawn in lanes with every step, and the same steps are in the table', async ({ page }) => {
  for (const f of await flowsOf()) {
    await openFlow(page, f.id);
    const dv = viewer(page);
    await expect(dv.locator('g.lane')).toHaveCount(new Set(f.data.steps.map((s) => s.lane)).size);
    await expect(dv.locator('g.node')).toHaveCount(f.data.steps.length);
    await expect(card(page).locator('.flow-table tbody tr')).toHaveCount(f.data.steps.length);
    await expect(card(page).locator('.lane-note')).toHaveCount(0);
  }
  await expect(page.locator('.flow-legend')).toContainText('Six-sided boxes are decisions');
});

for (const width of [1024, 1440, 2500]) {
  test(`the longest flow opens at a readable size at ${width} wide`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openFlow(page, longest(await flowsOf()).id);
    const { scale, y } = await pose(page);
    expect(scale).toBeGreaterThanOrEqual(0.75);
    expect(scale).toBeLessThanOrEqual(1);
    expect(y).toBe(8);
    // the first step is in sight
    const inside = await viewer(page).evaluate((el) => { const a = el.querySelector('[data-start]')!.getBoundingClientRect(), b = el.querySelector('.dv-view')!.getBoundingClientRect(); return a.left >= b.left && a.right <= b.right && a.top >= b.top; });
    expect(inside).toBe(true);
    // nothing sticks out of the page sideways
    expect(await page.locator('.work-scroll').evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
  });
}

test('zoom, the page wheel, the map and dragging', async ({ page }) => {
  await openFlow(page, longest(await flowsOf()).id);
  await centre(page);
  const start = await pose(page);
  await viewer(page).getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(async () => (await pose(page)).scale).toBeGreaterThan(start.scale * 1.2);
  await view(page).focus();
  await page.keyboard.press('0');
  await expect.poll(async () => (await pose(page)).scale).toBe(start.scale);

  const b = (await view(page).boundingBox())!;
  await page.mouse.move(b.x + 200, b.y + 250);
  const top = await scrollTop(page);
  // a plain wheel zooms around the pointer, and the page stays
  await page.mouse.wheel(0, -100);
  await expect.poll(async () => (await pose(page)).scale).toBeGreaterThan(start.scale * 1.2);
  const near = await pose(page), k = near.scale / start.scale;
  expect(Math.abs(near.x - (200 - (200 - start.x) * k))).toBeLessThan(6);
  // out as far as the whole drawing, and one long turn never runs on into the page
  for (let i = 0; i < 14; i++) await page.mouse.wheel(0, 100);
  await settle(page);
  expect((await pose(page)).scale).toBeLessThan(start.scale);
  expect(await scrollTop(page)).toBe(top);
  // a new turn further out has nothing left to zoom: it scrolls the page, up again zooms in
  const all = (await pose(page)).scale;
  await page.waitForTimeout(400);
  await page.mouse.wheel(0, 120);
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(top + 40);
  expect((await pose(page)).scale).toBe(all);
  await page.waitForTimeout(400);
  // a turn that began above the drawing goes on scrolling the page when the drawing comes under the pointer
  await view(page).focus();
  await page.keyboard.press('0');
  await view(page).evaluate((e) => e.closest('section')!.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(100);
  const h = (await card(page).locator('.flow-head').boundingBox())!;
  await page.mouse.move(h.x + 200, h.y + h.height / 2);
  const from = await scrollTop(page);
  for (let i = 0; i < 5; i++) await page.mouse.wheel(0, 60);
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(from + 150);
  expect((await pose(page)).scale).toBe(start.scale);
  await page.waitForTimeout(400);
  await centre(page);
  await page.mouse.move(b.x + 200, b.y + 250);
  const held = await scrollTop(page);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -100);
  await page.keyboard.up('Control');
  await expect.poll(async () => (await pose(page)).scale).toBeGreaterThan(start.scale * 1.2);
  expect(await scrollTop(page)).toBe(held);

  // the map shows, and a click on it moves the view
  const map = viewer(page).locator('.dv-minimap');
  await expect(map).toBeVisible();
  const before = await pose(page);
  const m = (await map.boundingBox())!;
  await page.mouse.click(m.x + m.width / 2, m.y + m.height * 0.8);
  await expect.poll(async () => (await pose(page)).y).toBeLessThan(before.y - 200);

  // dragging pans and traces nothing; a plain click on the drawing traces the flow, as before
  const at = await pose(page);
  await page.mouse.move(b.x + 200, b.y + 250);
  await page.mouse.down();
  await page.mouse.move(b.x + 200, b.y + 340, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await pose(page)).y - at.y)).toBe(90);
  await page.waitForTimeout(100);
  await expect(page.locator('.lineage')).toHaveCount(0);
  await page.mouse.click(b.x + 12, b.y + 250);
  await expect(page.locator('.lineage')).toBeVisible();
});

test('a step comes close by button, double click and key, and the way back is where the drawing was', async ({ page }) => {
  const f = longest(await flowsOf());
  await openFlow(page, f.id);
  await centre(page);
  const dv = viewer(page), bar = dv.getByRole('group', { name: 'Step by step' }), toggle = dv.getByRole('button', { name: 'Zoom to a step' });
  const start = await pose(page);
  /** the marked step: its place among the steps, and whether all of it is in sight under the lane names */
  const close = () => dv.evaluate((el, ids) => {
    const g = el.querySelectorAll('g.node.dv-at'), v = el.querySelector('.dv-view')!.getBoundingClientRect(), heads = el.querySelector('[data-dv-sticky]')?.getBoundingClientRect();
    if (g.length !== 1) return { n: -1, whole: false };
    const r = g[0].getBoundingClientRect();
    return { n: ids.indexOf(g[0].getAttribute('data-id')!) + 1, whole: r.left >= v.left && r.right <= v.right && r.top >= (heads?.bottom ?? v.top) - 1 && r.bottom <= v.bottom };
  }, f.data.steps.map((s) => `n_${s.id.replace(/[^A-Za-z0-9_]/g, '_')}`));

  // double click: close, without the trace a single click opens
  await dv.locator('g.node').first().dblclick({ position: { x: 12, y: 30 } });
  await settle(page);
  expect((await pose(page)).scale).toBeGreaterThan(start.scale * 1.8);
  await expect(bar).toContainText(`of ${f.data.steps.length}`);
  expect((await close()).whole).toBe(true);
  await page.waitForTimeout(400);
  await expect(page.locator('section.flow-card.trace-focus')).toHaveCount(0);
  await bar.getByRole('button', { name: 'Zoom back out' }).click();
  await settle(page);
  expect(await pose(page)).toEqual(start);
  await expect(bar).toHaveCount(0);
  await expect(view(page)).toBeFocused();

  // the button, then through every step in the order of the table
  await toggle.click();
  await settle(page);
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  for (let i = (await close()).n; i > 1; i--) await bar.getByRole('button', { name: 'Previous step' }).click();
  for (let n = 1; n <= f.data.steps.length; n++) {
    await settle(page);
    await expect(bar).toContainText(`Step ${n} of`);
    expect(await close()).toEqual({ n, whole: true });
    if (n < f.data.steps.length) await bar.getByRole('button', { name: 'Next step' }).click();
  }
  await dv.getByRole('button', { name: 'Fit', exact: true }).click();
  await settle(page);
  expect(await pose(page)).toEqual(start);
  await expect(bar).toHaveCount(0);

  // keys, and full screen keeps the step in sight
  await view(page).focus();
  await page.keyboard.press('z');
  await settle(page);
  const { n } = await close();
  await page.keyboard.press(n > 1 ? 'p' : 'n');
  await settle(page);
  expect((await close()).n).toBe(n > 1 ? n - 1 : n + 1);
  await page.keyboard.press('f');
  await settle(page);
  expect((await close()).whole).toBe(true);
  await page.keyboard.press('z');
  await settle(page);
  await expect(bar).toHaveCount(0);
  await page.keyboard.press('Escape');

  // a single click on a step still opens the trace
  await dv.locator('g.node').first().click({ position: { x: 12, y: 30 } });
  await expect(page.locator('section.flow-card.trace-focus')).toHaveCount(1);
});

test('pins stay on their steps and keep their size at every zoom, in both drawings', async ({ page }) => {
  const fp = await pinnedFlow();
  await openFlow(page, fp.flowId);
  const steps = fp.pins.filter((p) => p.stepId !== null).length;
  await expect(viewer(page).locator('.pin-layer .pin')).toHaveCount(steps);
  for (const presses of [-2, 0, 3]) {
    await zoomTo(page, presses);
    const scale = (await pose(page)).scale;
    expect(Math.abs(scale - 1.25 ** presses)).toBeLessThan(0.02);
    for (const g of await pinGaps(page, fp)) { expect(g.gap, `pin ${g.n} at ${scale}`).toBeLessThan(12); expect(Math.round(g.h)).toBe(24); }
  }
  await page.getByRole('radio', { name: 'Earlier drawing' }).click();
  await expect(viewer(page).locator('.lane-box')).toHaveCount(0);
  await expect(viewer(page).locator('.mermaid-box g.cluster').first()).toBeVisible();
  await expect(viewer(page).locator('.pin-layer .pin')).toHaveCount(steps);
  await expect(page.locator('.flow-legend')).toContainText('diamonds are decisions');
  await settle(page);
  // it opens on its first step too
  const first = (await flowsOf()).find((f) => f.id === fp.flowId)!.data.steps.find((s) => s.kind === 'start')!;
  expect(await viewer(page).evaluate((el, id) => {
    const a = el.querySelector(`g.node[id*="-flowchart-${id}-"]`)!.getBoundingClientRect(), b = el.querySelector('.dv-view')!.getBoundingClientRect();
    return a.left >= b.left && a.right <= b.right;
  }, `n_${first.id.replace(/[^A-Za-z0-9_]/g, '_')}`)).toBe(true);
  await expect.poll(async () => Math.max(...(await pinGaps(page, fp)).map((g) => g.gap))).toBeLessThan(12);
  await zoomTo(page, 3);
  expect(Math.max(...(await pinGaps(page, fp)).map((g) => g.gap))).toBeLessThan(12);
  // the choice is kept for the session
  await page.reload();
  await expect(page.getByRole('radio', { name: 'Earlier drawing' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('radio', { name: 'Lanes' }).click();
  await expect(viewer(page).locator('.lane-box')).toBeVisible();
});

test('a pin opens when zoomed in and in full screen, a tray item brings its pin into sight, and Esc steps out in order', async ({ page }) => {
  const fp = await pinnedFlow();
  const last = fp.pins.filter((p) => p.stepId !== null).at(-1)!;
  await openFlow(page, fp.flowId);
  await centre(page);
  await zoomTo(page, 3);

  // a tray item far down the flow: the view pans, the pin is in sight, lit, and on top where it can be clicked
  const pin = viewer(page).locator(`.pin-layer .pin[data-pin-n="${last.n}"]`);
  await card(page).locator('.pin-tray button').filter({ has: page.locator('.pin-dot', { hasText: new RegExp(`^${last.n}$`) }) }).first().click();
  await expect(pin).toHaveClass(/lit/);
  const seen = () => pin.evaluate((e) => {
    const r = e.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit === e;
  });
  await expect.poll(seen).toBe(true);
  expect((await pose(page)).scale).toBeGreaterThan(1.9);
  await page.waitForTimeout(500);
  await pin.click();
  const drawer = page.locator('.drawer[role="dialog"]');
  await expect(drawer).toContainText(`Pin ${last.n}: ${last.stepLabel}`);
  // a click on the words in the panel is not a click on the flow
  await drawer.locator('.pin-panel > p').first().click();
  await expect(page.locator('.lineage')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  expect(await openPin(page.locator(':focus'))).toBe(String(last.n));

  // trace the flow, then go to full screen: the box, the trays and the whole-flow pin are there too
  await card(page).locator('.flow-head h3').click();
  await expect(page.locator('.lineage')).toBeVisible();
  await viewer(page).getByRole('button', { name: 'Full screen' }).click();
  const full = page.locator('.dv-full');
  await expect(full).toBeVisible();
  await expect(full.getByLabel('The change, in plain words')).toBeVisible();
  await expect(full.locator('.pin-tray').first()).toBeVisible();
  if (fp.pins.some((p) => p.stepId === null)) {
    await full.locator('.dv-title .pin-whole').click();
    await expect(drawer).toContainText('Pin 0: the whole flow');
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
    expect(await page.evaluate(() => !!document.activeElement?.closest('.dv-full'))).toBe(true);
  }
  await full.locator('.pin-tray button').filter({ has: page.locator('.pin-dot', { hasText: new RegExp(`^${last.n}$`) }) }).first().click();
  await expect.poll(seen).toBe(true);
  await page.waitForTimeout(300);
  await pin.click();
  await expect(drawer).toBeVisible();

  // Esc: the drawer, then full screen, then the trace
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(full).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(full).toHaveCount(0);
  await expect(page.locator('.lineage')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.lineage')).toHaveCount(0);
});

test('a trace that lands on another flow shows it, and another flow can still be chosen', async ({ page }) => {
  const flows = await flowsOf();
  test.skip(flows.length < 2, 'The sample has one flow.');
  await openFlow(page, flows[0].id);
  await page.keyboard.press('Control+k');
  await page.getByRole('dialog').locator('input').fill(flows[1].id);
  await page.getByRole('dialog').getByRole('option', { name: new RegExp(flows[1].id) }).first().click();
  await expect(page.locator(`#fl-${flows[1].id}`)).toBeVisible();
  await page.getByRole('navigation', { name: 'Flows' }).getByRole('button', { name: new RegExp(flows[0].id) }).click();
  await expect(page.locator(`#fl-${flows[0].id}`)).toBeVisible();
});

test('"Change this flow" opens the box beside the drawing, and a proposal has a viewer of its own', async ({ page }) => {
  const f = (await flowsOf()).find((x) => x.data.state === 'future' && x.data.steps.some((s) => s.kind === 'step'))!;
  await openFlow(page, f.id);
  const box = card(page).getByLabel('The change, in plain words');
  await expect(box).toHaveCount(0);
  await viewer(page).evaluate((e) => e.scrollIntoView({ block: 'start' }));
  const button = viewer(page).getByRole('button', { name: 'Change this flow' });
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(box).toBeFocused();
  await expect(viewer(page).locator('[data-start]')).toBeInViewport();
  await button.click();
  await expect(box).toHaveCount(0);

  // a waiting proposal opens the box by itself
  const ctx = await api('author');
  const step = f.data.steps.find((s) => s.kind === 'step')!;
  const p = await postJson<{ id: string }>(ctx, `/api/projects/${KEY}/flows/${f.id}/proposals`, { text: `Rename "${step.label}" to "${step.label} again"` });
  try {
    await page.reload();
    const panel = card(page).getByTestId('ft-proposal');
    await expect(panel).toBeVisible();
    await expect(panel.locator('.dv-compact .mermaid-box svg')).toBeVisible();
    // full screen inside full screen: Esc leaves the inner one first
    await viewer(page).locator('> .dv-toolbar').getByRole('button', { name: 'Full screen' }).click();
    await expect(panel).toBeVisible();
    await panel.locator('.dv-compact').getByRole('button', { name: 'Full screen' }).click();
    await expect(page.locator('.dv-full')).toHaveCount(2);
    await page.keyboard.press('Escape');
    await expect(page.locator('.dv-full')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(page.locator('.dv-full')).toHaveCount(0);
    await panel.getByRole('button', { name: 'Dismiss', exact: true }).click();
    await expect(page.locator('.toast').last()).toContainText('dismissed');
  } finally { await ctx.post(`/api/projects/${KEY}/flows/${f.id}/proposals/${p.id}/dismiss`); }
});

test.describe('downloads as a viewer', () => {
  test.use({ storageState: stateFile('viewer') });

  test('the SVG and the PNG are whole, marked, safe and recorded', async ({ page }) => {
    const fp = await pinnedFlow();
    const f = (await flowsOf()).find((x) => x.id === fp.flowId)!;
    const admin = await api('admin');
    const rows = async () => (await getJson<{ action: string; target?: string; detail?: string }[]>(admin, `/api/audit?project=${KEY}&action=document.export`)).filter((r) => r.target === `process-flows:${f.id}`);
    await openFlow(page, f.id);
    const before = (await rows()).length; // opening the page recorded nothing yet
    const outside: string[] = [];
    page.on('request', (r) => { if (!r.url().startsWith('http://localhost:') && !/^(blob|data):/.test(r.url())) outside.push(r.url()); });
    const menu = viewer(page).getByRole('button', { name: 'Download' });
    const take = async (name: RegExp) => {
      await menu.click();
      const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name }).click()]);
      await expect(page.locator('.toast.green').last()).toContainText(d.suggestedFilename());
      return { name: d.suggestedFilename(), bytes: readFileSync(await d.path()) };
    };
    // Esc closes the menu and goes back to its button
    await menu.click();
    await expect(page.getByRole('menuitem').first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu', { name: 'Download' })).toHaveCount(0);
    await expect(menu).toBeFocused();

    const svg = await take(/^SVG picture/);
    expect(svg.name).toMatch(new RegExp(`^${KEY}-${f.id}-[a-z0-9-]+\\.svg$`));
    const text = svg.bytes.toString('utf8');
    expect(XMLValidator.validate(text)).toBe(true);
    const names = new Set<string>();
    const attrs = new Set<string>();
    const walk = (n: Record<string, unknown>[]) => { for (const e of n) for (const [k, v] of Object.entries(e)) { if (k === ':@') { for (const a of Object.keys(v as object)) attrs.add(a); } else if (k !== '#text') { names.add(k); walk(v as Record<string, unknown>[]); } } };
    walk(new XMLParser({ preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: '' }).parse(text));
    for (const bad of ['script', 'foreignObject', 'a', 'image', 'use', 'iframe']) expect(names.has(bad), bad).toBe(false);
    expect([...attrs].filter((a) => /^on|href$/i.test(a))).toEqual([]);
    expect(text).not.toContain('var(--');
    const words = await page.evaluate((s) => Array.from(new DOMParser().parseFromString(s, 'image/svg+xml').querySelectorAll('text'), (t) => (t.textContent ?? '').replace(/\s+/g, ' ').trim()), text);
    const all = words.join(' | ');
    for (const s of f.data.steps) expect(all).toContain(s.label.replace(/\s+/g, ' ').trim());
    expect(all).toContain('Internal delivery use only');
    expect(all).toContain(`${f.id} ${f.title}`);
    expect(all).toContain('Pins are suggestions until a person places them');
    for (const p of fp.pins) for (const i of p.items) expect(all).not.toContain(i.id);

    // without pins
    await menu.click();
    const tick = page.getByRole('menuitemcheckbox', { name: /Include pins/ });
    await expect(tick).toHaveAttribute('aria-checked', 'true');
    await tick.click();
    await expect(tick).toHaveAttribute('aria-checked', 'false');
    await page.keyboard.press('Escape');
    const png = await take(/^PNG picture/);
    expect([...png.bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(png.bytes.length).toBeGreaterThan(20_000);
    expect(outside).toEqual([]);

    const after = await rows();
    expect(after.length).toBe(before + 2);
    expect(after.map((r) => r.detail)).toEqual(expect.arrayContaining(['svg with pins', 'png']));
  });

  test('the earlier drawing downloads too, without pins, and a download that is not recorded is not made', async ({ page }) => {
    const fp = await pinnedFlow();
    await openFlow(page, fp.flowId);
    await page.getByRole('radio', { name: 'Earlier drawing' }).click();
    await expect(viewer(page).locator('.mermaid-box g.cluster').first()).toBeVisible();
    const menu = viewer(page).getByRole('button', { name: 'Download' });
    await menu.click();
    const tick = page.getByRole('menuitemcheckbox', { name: /Include pins/ });
    await expect(tick).toHaveAttribute('aria-disabled', 'true');
    await expect(tick).toContainText('Pins are not drawn on the earlier drawing');
    const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: /^SVG picture/ }).click()]);
    const text = readFileSync(await d.path(), 'utf8');
    expect(XMLValidator.validate(text)).toBe(true);
    expect(text).not.toMatch(/<script|foreignObject|<a[\s>]|\son\w+=/);
    expect(text).toContain('Internal delivery use only');

    let made = 0;
    page.on('download', () => { made++; });
    await page.route('**/export-record', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"code":"server","message":"The download could not be recorded."}}' }));
    await menu.click();
    await page.getByRole('menuitem', { name: /^PNG picture/ }).click();
    await expect(page.locator('.toast.red')).toBeVisible();
    await page.waitForTimeout(500);
    expect(made).toBe(0);
  });
});

// ---------- flows made up for one test: the server's answer is changed on its way to the page, so the sample stays as it is ----------
type Step = FlowData['steps'][number];
const made = (id: string, label: string, over: Partial<Step> = {}): Step => ({ id, label, lane: 'Intake', laneType: 'system', kind: 'step', change: 'new', next: [], ...over });
/** `count` steps, one after another. */
const chain = (count: number, label: (i: number) => string, lanes = 3) => Array.from({ length: count }, (_, i) => made(`s${i + 1}`, label(i + 1), { lane: `Lane ${(i % lanes) + 1}`, next: i + 1 < count ? [{ to: `s${i + 2}` }] : [] }));
async function pretend(page: Page, flowId: string, steps: Step[]) {
  await page.route(/\/api\/projects\/[^/]+\/nodes\?/, async (r) => {
    const res = await r.fetch();
    const all = await res.json() as Flow[];
    await r.fulfill({ response: res, json: all.map((n) => (n.id === flowId ? { ...n, data: { ...n.data, steps } } : n)) });
  });
}
const exportRows = async (flowId: string) => (await getJson<{ target?: string }[]>(await api('admin'), `/api/audit?project=${KEY}&action=document.export`)).filter((r) => r.target === `process-flows:${flowId}`).length;
const choose = async (page: Page, item: RegExp) => { await viewer(page).getByRole('button', { name: 'Download' }).click(); await page.getByRole('menuitem', { name: item }).click(); };
/** A download that must not happen: red words, no file, no audit row. */
async function refused(page: Page, flowId: string, item: RegExp, words: string) {
  const before = await exportRows(flowId);
  let files = 0;
  const count = () => { files++; };
  page.on('download', count);
  await choose(page, item);
  await expect(page.locator('.toast.red').last()).toContainText(words, { timeout: 40_000 });
  await page.waitForTimeout(300);
  page.off('download', count);
  expect(files).toBe(0);
  expect(await exportRows(flowId)).toBe(before);
}
/** The focused element, or the one given, is on top where it is drawn: nothing covers its middle. */
const onTop = (l: Locator) => l.evaluate((e) => { const r = e.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return e.contains(hit) ? '' : `covered by ${hit?.closest('[class^="dv-"], [class^="lane-"]')?.className ?? hit?.tagName}`; });

test('the first click after the keyboard was used lands, and the hint moves nothing', async ({ page }) => {
  const fp = await pinnedFlow();
  const pin = page.locator('.pin-layer .pin').first();
  await openFlow(page, fp.flowId);
  for (const full of [false, true]) {
    await centre(page);
    const button = viewer(page).locator('> .dv-toolbar').getByRole('button', { name: full ? 'Exit full screen' : 'Full screen' });
    if (full) { await viewer(page).locator('> .dv-toolbar').getByRole('button', { name: 'Full screen' }).click(); await settle(page); }
    const at = async () => { const b = (await view(page).boundingBox())!, p = (await pin.boundingBox())!; return [b.y, b.height, p.y].map(Math.round); };
    await view(page).focus();
    await page.keyboard.press('Home');
    await settle(page);
    await button.focus();
    const before = await at();
    if (full) await view(page).focus(); else await page.keyboard.press('Tab');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Home');
    await settle(page);
    await expect(view(page)).toBeFocused();
    const hint = viewer(page).locator('.dv-hint').first();
    expect((await hint.boundingBox())!.width).toBeGreaterThan(100);
    expect(await view(page).getAttribute('aria-describedby')).toBe(await hint.getAttribute('id'));
    expect(await at()).toEqual(before);
    const b = (await pin.boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(90);
    expect(await at()).toEqual(before);
    await page.mouse.up();
    await expect(page.locator('.drawer[role="dialog"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.drawer[role="dialog"]')).toHaveCount(0);
  }
});

for (const width of [1024, 1440, 2500]) {
  test(`a pin reached by Tab or from a tray is never under the map or the lane names at ${width} wide`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const fp = await pinnedFlow();
    const pins = fp.pins.filter((p) => p.stepId !== null).sort((a, b) => a.n - b.n);
    await openFlow(page, fp.flowId);
    for (const full of [false, true]) {
      await centre(page);
      if (full) await viewer(page).locator('> .dv-toolbar').getByRole('button', { name: 'Full screen' }).click();
      await expect(viewer(page).locator('.dv-minimap')).toBeVisible();
      await view(page).focus();
      await settle(page);
      const bad: string[] = [];
      for (let i = 0; i < pins.length; i++) {
        await page.keyboard.press('Tab');
        await settle(page);
        const why = await onTop(page.locator(':focus'));
        if (why) bad.push(`Tab, pin ${await openPin(page.locator(':focus'))}: ${why}`);
      }
      const panel = viewer(page).getByRole('button', { name: 'Show panel' }); // folded at first in a narrow window
      if (await panel.count()) { await panel.click(); await settle(page); }
      for (const p of pins) {
        await card(page).locator('.pin-tray button').filter({ has: page.locator('.pin-dot', { hasText: new RegExp(`^${p.n}$`) }) }).first().click();
        // the page scrolls to the viewer too, outside full screen
        const why = async () => onTop(viewer(page).locator(`.pin-layer .pin[data-pin-n="${p.n}"]`));
        await page.waitForTimeout(full ? 230 : 700);
        if (await why()) bad.push(`tray, pin ${p.n}: ${await why()}`);
      }
      expect(bad, full ? 'full screen' : 'on the page').toEqual([]);
    }
  });
}

test('a flow too large for either drawing says so, and gives no file and no record', async ({ page }) => {
  const id = (await flowsOf())[0].id;
  const long = (i: number) => `Step number ${i} ${'loads the file and checks each record '.repeat(4)}`;
  await pretend(page, id, chain(401, long));
  await page.goto(`/#/p/${KEY}/design?tab=flows&flow=${id}`);
  const note = card(page).locator('.lane-note');
  await expect(note).toHaveText('This flow is too large to draw (it has 401 steps and lanes are drawn for 400 at most). Its steps are in the table below.', { timeout: 40_000 });
  await expect(view(page).locator('.state.error')).toContainText('This diagram could not be drawn');
  await expect(view(page).locator('svg[id^="mmd"]')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('Maximum text size');
  await expect(card(page).locator('.flow-table tbody tr')).toHaveCount(401);
  await refused(page, id, /^SVG picture/, 'This drawing is too large to be made, so nothing was downloaded.');

  // short words and too many links: the other limit
  await page.unrouteAll({ behavior: 'wait' });
  await pretend(page, id, chain(401, (i) => `S${i}`).map((s, i, all) => ({ ...s, next: [...s.next, ...(i + 2 < all.length ? [{ to: all[i + 2].id }] : [])] })));
  await page.reload();
  await expect(note).toContainText('This flow is too large to draw', { timeout: 40_000 });
  await refused(page, id, /^SVG picture/, 'This drawing is too large to be made, so nothing was downloaded.');

  // lanes hold it, the earlier drawing chosen by hand does not
  await page.unrouteAll({ behavior: 'wait' });
  await pretend(page, id, chain(300, (i) => `${long(i)} ${long(i)}`));
  await page.reload();
  await expect(viewer(page).locator('.lane-box g.node')).toHaveCount(300, { timeout: 40_000 });
  await expect(note).toHaveCount(0);
  await page.getByRole('radio', { name: 'Earlier drawing' }).click();
  await expect(note).toHaveText('This flow is too large for the earlier drawing. Try Lanes. Its steps are in the table below.', { timeout: 40_000 });
  await expect(view(page).locator('.state.error')).toContainText('It is too large for the drawing library.');
  await refused(page, id, /^SVG picture/, 'This drawing is too large to be made');
  await page.getByRole('radio', { name: 'Lanes' }).click();
  await expect(viewer(page).locator('.lane-box g.node')).toHaveCount(300, { timeout: 40_000 });
  await expect(note).toHaveCount(0);

  // too many steps for lanes, but the earlier drawing is really there
  await page.unrouteAll({ behavior: 'wait' });
  await pretend(page, id, chain(401, (i) => `S${i}`));
  await page.reload();
  await expect(note).toContainText('It is shown in the earlier drawing; nothing is missing.', { timeout: 60_000 });
  await expect(view(page).locator('g.node')).toHaveCount(401);
});

test('steps whose ids cannot be told apart are not drawn, and no pin is put on a wrong step', async ({ page }) => {
  const fp = await pinnedFlow();
  await pretend(page, fp.flowId, [
    made('s-1', 'Confirm the contact', { kind: 'start', next: [{ to: 's_1' }] }), made('s_1', 'Enter the codes', { next: [{ to: 's.1' }] }), made('s.1', 'Create the folder', { kind: 'end' }),
  ]);
  await page.route(/\/api\/projects\/[^/]+\/pins$/, async (r) => {
    const res = await r.fetch();
    const ov = await res.json() as PinsOverview;
    const ids = ['s-1', 's_1', 's.1'];
    await r.fulfill({ response: res, json: { ...ov, flows: ov.flows.map((f) => (f.flowId !== fp.flowId ? f : { ...f, pins: f.pins.filter((p) => p.stepId !== null).slice(0, 3).map((p, i) => ({ ...p, stepId: ids[i] })) })) } });
  });
  for (const drawing of ['lanes', 'earlier']) {
    await page.goto(`/#/p/${KEY}/design`);
    await page.evaluate((d) => sessionStorage.setItem('forge.flowDrawing', d), drawing);
    await page.goto(`/#/p/${KEY}/design?tab=flows&flow=${fp.flowId}`);
    await page.reload();
    await expect(view(page).locator('.state.error')).toContainText('A picture would show the wrong steps, because two of its steps have ids that cannot be told apart. Every step is in the table below.');
    await expect(card(page).locator('.pin-tray').first()).toBeVisible();
    await expect(view(page).locator('g.node')).toHaveCount(0);
    await expect(view(page).locator('.pin')).toHaveCount(0);
    await expect(card(page)).not.toContainText('nothing is missing');
    await expect(card(page).locator('.flow-table tbody tr')).toHaveCount(3);
    await expect(card(page).locator('.flow-table .pin-cell')).toHaveCount(3);
    await refused(page, fp.flowId, /^SVG picture/, 'This flow cannot be drawn, because two of its steps have ids that cannot be told apart. Nothing was downloaded.');
  }
});

test('characters a picture file may not hold are left out of the earlier drawing', async ({ page }) => {
  const id = (await flowsOf())[0].id;
  await pretend(page, id, [made('s1', 'Load\u0007 the\uffff file\u0001', { kind: 'start', next: [{ to: 's2', label: 'all\u0007 well' }] }), made('s2', 'Done', { kind: 'end', lane: 'In\u0007take two' })]);
  await openFlow(page, id);
  await page.getByRole('radio', { name: 'Earlier drawing' }).click();
  await expect(viewer(page).locator('.mermaid-box g.cluster').first()).toBeVisible();
  const [d] = await Promise.all([page.waitForEvent('download'), choose(page, /^SVG picture/)]);
  const text = readFileSync(await d.path(), 'utf8');
  const r = await page.evaluate((s) => { const doc = new DOMParser().parseFromString(s, 'image/svg+xml'); return { broken: doc.getElementsByTagName('parsererror').length, words: Array.from(doc.querySelectorAll('text'), (t) => (t.textContent ?? '').replace(/\s+/g, '')).join(' | ') }; }, text); // a wrapped label has no space where its line ends
  expect(r.broken).toBe(0);
  for (const w of ['Loadthefile', 'allwell', 'Intaketwo']) expect(r.words).toContain(w);
  const [png] = await Promise.all([page.waitForEvent('download'), choose(page, /^PNG picture/)]);
  expect(readFileSync(await png.path()).length).toBeGreaterThan(1000);
});

test('a chain of 100 steps saves as a whole PNG; one that is too long is refused and not recorded', async ({ page }) => {
  const id = (await flowsOf())[0].id;
  await pretend(page, id, chain(100, (i) => `Step number ${i}`, 6));
  await openFlow(page, id);
  const size = await viewer(page).locator('.lane-svg svg').evaluate((e) => { const b = (e as SVGSVGElement).viewBox.baseVal; return { w: b.width, h: b.height }; });
  expect(size.h).toBeGreaterThan(8192); // more than the old limit
  expect(size.w).toBeGreaterThan(1300); // wide enough that the area, not the side, sets the scale
  const before = await exportRows(id);
  const [d] = await Promise.all([page.waitForEvent('download'), choose(page, /^PNG picture/)]);
  expect(await exportRows(id)).toBe(before + 1);
  const bytes = readFileSync(await d.path());
  const w = bytes.readUInt32BE(16), h = bytes.readUInt32BE(20);
  expect(h).toBeGreaterThan(size.h);
  expect(h).toBeLessThanOrEqual(16384);
  expect(w * h).toBeLessThanOrEqual(32_000_000);
  expect(w * h).toBeGreaterThan(31_500_000);
  test.info().annotations.push({ type: 'size', description: `${size.w} x ${size.h} saved as ${w} x ${h}` });
  // read back: in each of 100 bands from top to bottom there is drawing, and no point is see-through
  const bands = await page.evaluate(async (b64) => {
    const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]));
    const out: { dark: number; clear: number }[] = [];
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = Math.floor(bmp.height / 100);
    const g = c.getContext('2d', { willReadFrequently: true })!;
    for (let i = 0; i < 100; i++) {
      g.clearRect(0, 0, c.width, c.height);
      g.drawImage(bmp, 0, -i * c.height);
      const px = g.getImageData(0, 0, c.width, c.height).data;
      let dark = 0, clear = 0;
      for (let k = 0; k < px.length; k += 4) { if (px[k] < 110) dark++; if (px[k + 3] !== 255) clear++; }
      out.push({ dark, clear });
    }
    return out;
  }, bytes.toString('base64'));
  expect(bands.filter((b) => b.clear)).toEqual([]);
  expect(bands.map((b, i) => (b.dark < 50 ? i : -1)).filter((i) => i >= 0)).toEqual([]);

  await page.unrouteAll({ behavior: 'wait' });
  await pretend(page, id, chain(250, (i) => `Step number ${i}`));
  await page.reload();
  await expect(viewer(page).locator('.lane-box g.node')).toHaveCount(250);
  await refused(page, id, /^PNG picture/, 'This picture is too large to save as one PNG at a readable size.');
});

test('after a proposal is accepted, dismissed or closed the focus is on the box, on the page and in full screen', async ({ page }) => {
  const f = (await flowsOf()).find((x) => x.data.state === 'future' && x.data.steps.some((s) => s.kind === 'step'))!;
  const step = f.data.steps.find((s) => s.kind === 'step')!;
  const ctx = await api('author');
  const url = `/api/projects/${KEY}/flows/${f.id}/proposals`;
  // "accepted" without changing the sample: the answer is made up here
  await page.route(/\/proposals\/[^/]+\/accept$/, async (r) => {
    const p = (await getJson<{ id: string }[]>(ctx, url)).find((x) => r.request().url().includes(x.id))!;
    await r.fulfill({ json: { proposal: { ...p, status: 'accepted' }, flow: { id: f.id, data: f.data } } });
  });
  const box = card(page).getByLabel('The change, in plain words'), panel = card(page).getByTestId('ft-proposal');
  // the box keeps the focus when the proposal comes
  await openFlow(page, f.id);
  await viewer(page).getByRole('button', { name: 'Change this flow' }).click();
  await box.fill(`Rename "${step.label}" to "${step.label} again"`);
  await box.press('Enter');
  await expect(panel).toBeVisible();
  await expect(box).toBeFocused();
  await panel.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(panel).toHaveCount(0);

  for (const full of [false, true]) for (const button of ['Accept', 'Dismiss', 'Close the proposal']) {
    const p = await postJson<{ id: string }>(ctx, url, { text: `Rename "${step.label}" to "${step.label} again"` });
    try {
      await openFlow(page, f.id);
      await page.reload();
      await expect(panel).toBeVisible();
      if (full) await viewer(page).locator('> .dv-toolbar').getByRole('button', { name: 'Full screen' }).click();
      await panel.getByRole('button', { name: button, exact: true }).focus();
      await page.keyboard.press('Enter');
      await expect(panel).toHaveCount(0);
      await expect(box, `${button}, full screen: ${full}`).toBeFocused();
      await page.waitForTimeout(600); // the screen reads the flow again after an accept
      await expect(box).toBeFocused();
      if (full) await page.keyboard.press('Escape');
    } finally { await ctx.post(`${url}/${p.id}/dismiss`); }
  }
});

test('the focus ring of the drawing is whole in full screen, over the lane names too', async ({ page }) => {
  const fp = await pinnedFlow();
  await openFlow(page, fp.flowId);
  await centre(page);
  await viewer(page).locator('> .dv-toolbar').getByRole('button', { name: 'Full screen' }).click();
  await view(page).focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowDown'); // the lane names now stay at the top
  await settle(page);
  const b = (await view(page).boundingBox())!;
  const shot = (await page.screenshot({ clip: { x: b.x, y: b.y, width: Math.floor(b.width), height: Math.floor(b.height) } })).toString('base64');
  const gaps = await page.evaluate(async (b64) => {
    const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]));
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    const g = c.getContext('2d')!;
    g.drawImage(bmp, 0, 0);
    const at = (x: number, y: number) => Array.from(g.getImageData(x, y, 1, 1).data.slice(0, 3));
    const p = document.createElement('i');
    p.style.color = 'var(--teal)'; document.body.append(p);
    const teal = getComputedStyle(p).color.match(/\d+/g)!.map(Number); p.remove();
    const same = (x: number, y: number) => at(x, y).every((v, i) => Math.abs(v - teal[i]) < 12);
    const out: string[] = [];
    for (let x = 1; x < c.width - 1; x += 3) { if (!same(x, 0)) out.push(`top ${x}`); if (!same(x, c.height - 1)) out.push(`bottom ${x}`); }
    for (let y = 1; y < c.height - 1; y += 3) { if (!same(0, y)) out.push(`left ${y}`); if (!same(c.width - 1, y)) out.push(`right ${y}`); }
    return out.slice(0, 8);
  }, shot);
  expect(gaps).toEqual([]);
});
