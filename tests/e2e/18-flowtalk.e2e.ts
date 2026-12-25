// Design > Flows > Change this flow: an author types a rename above a future-state flow's drawing, proposes it, sees the
// proposal (the quoted request, the edit line, who read it, the drawing), accepts it and sees the new label in the
// flow's step table; then the flow is put back exactly as it was so later specs are unaffected. Relies on the sample
// project built by the earlier e2e files, so it only runs in the full suite.
import { test, expect } from '@playwright/test';
import { api, getJson, KEY, openScreen, stateFile } from './helpers.ts';
import type { FlowData, GraphNode } from '../../shared/types.ts';

test.use({ storageState: stateFile('author') });

test('rename a step by typing, see the proposal, accept it, then put the flow back', async ({ page }) => {
  const ctx = await api('author');
  const flows = await getJson<GraphNode<FlowData>[]>(ctx, `/api/projects/${KEY}/nodes?kind=flow`);
  const flow = flows.find((f) => f.status !== 'retired' && f.data.state === 'future' && f.data.steps.some((s) => s.kind === 'step'));
  test.skip(!flow, 'The sample has no future-state flow with a plain step.');
  const f = flow!;
  const step = f.data.steps.find((s) => s.kind === 'step' && f.data.steps.filter((x) => x.label.toLowerCase() === s.label.toLowerCase()).length === 1)!;
  const renamed = `${step.label} (checked in e2e)`;

  try {
    await openScreen(page, 'design');
    await page.getByRole('tab', { name: /Flows/ }).click();
    await page.getByRole('navigation', { name: 'Flows' }).getByRole('button', { name: new RegExp(f.id) }).click();
    const card = page.locator('section.flow-card').filter({ has: page.locator(`#fl-${f.id}`) });
    await card.getByRole('button', { name: 'Change this flow' }).click();

    const box = card.getByLabel('The change, in plain words');
    await box.fill(`Rename "${step.label}" to "${renamed}"`);
    await card.getByRole('button', { name: 'Propose', exact: true }).click();

    const panel = card.getByTestId('ft-proposal');
    await expect(panel).toBeVisible();
    await expect(panel.locator('.ft-quote')).toContainText(renamed);
    await expect(panel.locator('.ft-edit')).toHaveCount(1);
    await expect(panel.locator('.ft-edit')).toContainText(`Rename '${step.label}' to '${renamed}'.`);
    await expect(panel).toContainText(/Read by the (model|plain-words reader)/);
    await expect(panel).toContainText('1 changed');
    await expect(panel.locator('.ft-diagram .mermaid-box svg')).toBeVisible();
    await expect(panel).toContainText('Process Flows');

    await panel.getByRole('button', { name: 'Accept', exact: true }).click();
    await expect(page.locator('.toast.green').last()).toContainText('is updated: 1 changed');
    await expect(card.locator('.flow-table')).toContainText(renamed);
    const after = await getJson<GraphNode<FlowData>>(ctx, `/api/projects/${KEY}/nodes/${f.id}`);
    expect(after.data.steps.find((s) => s.id === step.id)!.label).toBe(renamed);
    expect(after.humanEdited).toBe(true);
  } finally {
    // put the flow back exactly as it was
    const res = await ctx.patch(`/api/projects/${KEY}/nodes/${f.id}`, { data: { data: f.data } });
    expect(res.ok()).toBe(true);
  }
});
