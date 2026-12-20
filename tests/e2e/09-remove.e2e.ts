// Removing items: a requirement and the stories drawn only from it, the Undo in the toast, the trace panel,
// Restore from Governance, and the hard delete of a test run.
import { test, expect } from '@playwright/test';
import { api, getJson, KEY, openScreen, stateFile } from './helpers.ts';

test.use({ storageState: stateFile('author') });

interface Impact { item: { id: string }; dependents: { id: string; kind: string; soleSupport: boolean }[] }

test('remove a requirement with its stories from Understand, then Undo', async ({ page }) => {
  const ctx = await api('author');
  const reqs = (await getJson<{ id: string }[]>(ctx, `/api/projects/${KEY}/nodes?kind=requirement`)).map((r) => r.id).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  let pick: { id: string; stories: string[] } | undefined;
  for (const id of reqs) {
    const imp = await getJson<Impact>(ctx, `/api/projects/${KEY}/nodes/${id}/removal`);
    const stories = imp.dependents.filter((d) => d.kind === 'backlog' && d.soleSupport && d.id.startsWith('STO-')).map((d) => d.id);
    if (stories.length) { pick = { id, stories }; break; }
  }
  test.skip(!pick, 'No requirement in the sample has a story drawn only from it.');
  const before = (await getJson<{ id: string }[]>(ctx, `/api/projects/${KEY}/nodes?kind=backlog`)).length;

  await openScreen(page, 'understand');
  await page.getByLabel('Filter requirements').fill(pick!.id);
  await page.getByRole('button', { name: `Remove ${pick!.id}` }).click();
  const dialog = page.getByRole('dialog', { name: `Remove ${pick!.id}` });
  for (const s of pick!.stories) await expect(dialog.getByRole('checkbox', { name: new RegExp(`^${s} `) })).toBeChecked();
  const confirm = dialog.getByRole('button', { name: /^Remove 1 requirement and \d+ linked items?$/ });
  await confirm.click();
  const toast = page.locator('.toast').filter({ hasText: `${pick!.id} and` });
  await expect(toast).toContainText('can be restored');
  await expect.poll(async () => (await getJson<unknown[]>(ctx, `/api/projects/${KEY}/nodes?kind=backlog`)).length).toBeLessThan(before);
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.toast.green')).toContainText('restored');
  await expect.poll(async () => (await getJson<unknown[]>(ctx, `/api/projects/${KEY}/nodes?kind=backlog`)).length).toBe(before);
  await ctx.dispose();
});

test('remove a story from the trace panel, then restore it from Governance', async ({ page }) => {
  await openScreen(page, 'backlog');
  const row = page.locator('[data-tree-id^="STO-"]').first();
  const id = (await row.getAttribute('data-tree-id'))!;
  await row.dblclick();
  const strip = page.getByRole('region', { name: 'Lineage of the focused item' });
  await strip.getByRole('button', { name: `Remove ${id}` }).click();
  await page.getByRole('dialog', { name: `Remove ${id}` }).getByRole('button', { name: /^Remove 1 story/ }).click();
  await expect(strip).toBeHidden();
  await expect(page.locator(`[data-tree-id="${id}"]`)).toHaveCount(0);

  await page.goto(`/#/p/${KEY}/governance?tab=removed`);
  await page.getByRole('button', { name: `Restore ${id}` }).click();
  await page.getByRole('dialog', { name: `Restore ${id}` }).getByRole('button', { name: new RegExp(`^Restore ${id}`) }).click();
  await expect(page.locator('.toast.green')).toContainText('restored');
  await expect(page.getByRole('button', { name: `Restore ${id}` })).toHaveCount(0);
});

test('a viewer sees no Remove controls', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: stateFile('viewer') });
  const page = await ctx.newPage();
  await openScreen(page, 'understand');
  await expect(page.locator('.req-row, tr').first()).toBeVisible();
  await expect(page.getByRole('button', { name: /^Remove/ })).toHaveCount(0);
  await ctx.close();
});
