// Impact pins on the Design screen's flows: a pin sits on a step of the drawn flow and in the steps table, opens a
// panel that says how each item came to sit there, a reviewer moves an item to the whole flow and puts it back, Escape
// closes the panel with focus back on a pin, and a viewer can read but not move. The draw.io file with pins downloads.
// Relies on the sample project built by the earlier e2e files, so it only runs in the full suite.
import { test, expect, type Page } from '@playwright/test';
import { api, getJson, KEY, openScreen, stateFile } from './helpers.ts';
import type { FlowPins, PinsOverview } from '../../shared/pins.ts';

/** One flow is on show at a time: open the tab, then choose the flow. */
const openFlow = async (page: Page, flowId: string) => {
  await openScreen(page, 'design');
  await page.getByRole('tab', { name: /Flows/ }).click();
  await page.getByRole('navigation', { name: 'Flows' }).getByRole('button', { name: new RegExp(flowId) }).click();
};
const cardOf = (page: Page, flowId: string) => page.locator('section.flow-card').filter({ has: page.locator(`#fl-${flowId}`) });

test.describe('as a reviewer', () => {
  test.use({ storageState: stateFile('reviewer') });

  test('a pin opens its items, and one is moved to the whole flow and back', async ({ page }) => {
    const ctx = await api('reviewer');
    const ov = await getJson<PinsOverview>(ctx, `/api/projects/${KEY}/pins`);
    const flow = ov.flows.find((f) => f.pins.some((p) => p.stepId !== null && p.items.length));
    test.skip(!flow, 'The sample has no flow with a pinned step.');
    const pin = flow!.pins.find((p) => p.stepId !== null && p.items.length)!;
    const item = pin.items[0];

    await openFlow(page, flow!.flowId);
    const card = cardOf(page, flow!.flowId);
    await card.scrollIntoViewIfNeeded();

    // the pin on the drawing, named for a screen reader
    const pinBtn = card.locator('.pin-layer').getByRole('button', { name: new RegExp(`^Pin ${pin.n}: `) });
    await expect(pinBtn).toBeVisible();
    await expect(pinBtn).toHaveAttribute('aria-label', new RegExp(`${pin.items.length} items?`));

    // the steps table carries the same pin number
    await expect(card.locator('.flow-table thead')).toContainText('Pin');
    await expect(card.locator('.flow-table .pin-cell').filter({ hasText: new RegExp(`^${pin.n}$`) })).toHaveCount(1);

    // the trays list the item with its pin number
    await expect(card.locator('.pin-tray').filter({ hasText: item.id })).toBeVisible();

    // the panel says how it got there, and why
    await pinBtn.click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText(`Pin ${pin.n}: ${pin.stepLabel}`);
    const itemCard = dlg.locator('.pin-card').filter({ hasText: item.id });
    await expect(itemCard).toContainText(item.title);
    await expect(itemCard).toContainText(item.placement === 'person' ? 'Placed by' : 'Suggested');
    await expect(itemCard).toContainText(item.why);

    // move it to the whole flow
    await itemCard.getByLabel('Move to').selectOption({ label: 'Whole flow' });
    await expect(page.locator('.toast.green')).toContainText(`${item.id} moved to the whole flow`);
    await expect.poll(async () => {
      const f = await getJson<FlowPins>(ctx, `/api/projects/${KEY}/pins/${flow!.flowId}`);
      return f.pins.find((p) => p.stepId === null)?.items.find((i) => i.id === item.id)?.placement;
    }).toBe('person');

    // Escape closes the panel; focus goes back to a pin
    if (await dlg.count()) await page.keyboard.press('Escape');
    await expect(dlg).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.activeElement?.classList.contains('pin') ?? false)).toBe(true);

    // back to the suggestion, from the whole-flow pin
    await card.locator('.pin-whole').click();
    const moved = page.getByRole('dialog').locator('.pin-card').filter({ hasText: item.id });
    await expect(moved).toContainText('Placed by');
    await moved.getByRole('button', { name: /^Back to the suggestion/ }).click();
    await expect(page.locator('.toast.green').last()).toContainText(`${item.id} is back where it was suggested`);
    await expect.poll(async () => {
      const f = await getJson<FlowPins>(ctx, `/api/projects/${KEY}/pins/${flow!.flowId}`);
      return f.pins.find((p) => p.stepId === pin.stepId)?.items.some((i) => i.id === item.id && i.placement !== 'person') ?? false;
    }).toBe(true);
    await page.keyboard.press('Escape');
  });

  test('the draw.io file with pins downloads', async () => {
    const ctx = await api('reviewer');
    const r = await ctx.get(`/api/projects/${KEY}/documents/process-flows/export?format=drawio&pins=1`);
    expect(r.ok(), `${r.status()}`).toBeTruthy();
    expect(await r.text()).toContain('mxfile');
  });
});

test.describe('as a viewer', () => {
  test.use({ storageState: stateFile('viewer') });

  test('a viewer can read the pins but not move them', async ({ page }) => {
    const ctx = await api('viewer');
    const ov = await getJson<PinsOverview>(ctx, `/api/projects/${KEY}/pins`);
    const flow = ov.flows.find((f) => f.pins.length);
    test.skip(!flow, 'The sample has no pinned flow.');
    const pin = flow!.pins[0];
    await openFlow(page, flow!.flowId);
    const card = cardOf(page, flow!.flowId);
    await card.scrollIntoViewIfNeeded();
    await card.getByRole('button', { name: new RegExp(`^Pin ${pin.n}: `) }).first().click();
    const dlg = page.getByRole('dialog');
    await expect(dlg.locator('.pin-card').first()).toBeVisible();
    await expect(dlg.getByLabel('Move to')).toHaveCount(0);
    await expect(dlg).toContainText('Only a reviewer, author or admin can move an item');
    const put = await ctx.put(`/api/projects/${KEY}/pins/${flow!.flowId}/items/${pin.items[0].id}`, { data: { stepId: null } });
    expect(put.status()).toBe(403);
  });
});
