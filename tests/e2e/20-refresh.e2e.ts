// Documents > Refresh documents: an author saves a starting version of every document (if the sample has none yet),
// edits one requirement's text, opens the refresh page, sees the changed documents, creates new versions (without
// waiting for a re-draft of the specification), finds the change to that requirement under its document, and
// downloads the change report. The requirement is put back afterwards. Relies on the sample project built by the
// earlier e2e files, so it only runs in the full suite.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { api, getJson, KEY, openScreen, postJson, stateFile } from './helpers.ts';
import type { GraphNode, RequirementData } from '../../shared/types.ts';
import type { RefreshPlan } from '../../shared/refresh.ts';

test.use({ storageState: stateFile('author') });

test('edit a requirement, refresh the documents, see its change under its document, download the report', async ({ page }) => {
  test.setTimeout(180_000);
  const ctx = await api('author');
  const reqs = await getJson<GraphNode<RequirementData>[]>(ctx, `/api/projects/${KEY}/nodes?kind=requirement`);
  const req = reqs.find((r) => r.status !== 'retired' && r.status !== 'stale' && r.data.statement);
  test.skip(!req, 'The sample has no requirement to edit.');
  const r = req!;
  const marker = 'checked in the refresh e2e';

  // 1. a starting version of every document, so the edit shows as a change
  const first = await getJson<RefreshPlan>(ctx, `/api/projects/${KEY}/refresh`);
  if (first.docs.some((d) => d.status === 'new')) await postJson(ctx, `/api/projects/${KEY}/refresh`, { skipRedraft: true, note: 'Starting version (e2e)' });

  try {
    // 2. edit the requirement's text
    const res = await ctx.patch(`/api/projects/${KEY}/nodes/${r.id}`, { data: { data: { ...r.data, statement: `${r.data.statement} (${marker})` } } });
    expect(res.ok()).toBe(true);

    // 3. the library says documents changed; the refresh page lists them with the edit as a reason
    await openScreen(page, 'documents');
    await expect(page.locator('.refresh-banner')).toContainText(/changed since (its|their) last saved version/, { timeout: 30_000 });
    await page.getByRole('button', { name: 'Refresh documents' }).click();
    await expect(page.getByRole('heading', { name: 'Refresh documents', level: 1 })).toBeVisible();
    const plan = page.locator('.rf-docs');
    await expect(plan).toBeVisible({ timeout: 30_000 });
    await expect(plan.locator('.rf-doc.changed').first()).toBeVisible();
    await expect(plan.locator('.rf-chip', { hasText: r.id }).first()).toBeVisible();

    // 4. create the new versions (the specification's re-draft can wait)
    await page.getByLabel('Note for these versions').fill(`Refresh e2e: ${r.id}`);
    const skip = page.getByLabel(/Save without waiting for the re-draft/);
    if (await skip.count()) await skip.check();
    await page.getByRole('button', { name: /^Create \d+ new versions?$/ }).click();
    await expect(page.locator('.toast.green').last()).toContainText(/Saved \d+ new versions?/);

    // 5. the latest refresh lists the change to the requirement under its document
    const view = page.locator('.rf-batch-view');
    await expect(view.locator('.rf-batch-head h3')).toContainText(`Refresh e2e: ${r.id}`);
    // a refresh of three documents or fewer opens whole; a longer one needs Expand all
    const expand = view.getByRole('button', { name: 'Expand all' });
    if (await expand.count()) await expand.click();
    const card = view.locator('.rf-dd').filter({ has: page.locator('.rf-delta', { hasText: marker }) }).first();
    await expect(card).toBeVisible();
    await expect(card.locator('.rf-ver')).toContainText(/v\d+ → v\d+/);
    await expect(card.locator('.rf-delta.changed', { hasText: marker }).first()).toBeVisible();

    // 6. the change report downloads as a PDF
    const dl = page.waitForEvent('download');
    await view.getByRole('button', { name: /Export/ }).click();
    await page.getByRole('menuitem', { name: /PDF/ }).click();
    const file = await (await dl).path();
    expect(readFileSync(file).subarray(0, 4).toString('latin1')).toBe('%PDF');
    expect((await dl).suggestedFilename()).toMatch(/Change-report.*\.pdf$/);
  } finally {
    const back = await ctx.patch(`/api/projects/${KEY}/nodes/${r.id}`, { data: { data: r.data } });
    expect(back.ok()).toBe(true);
  }
});
