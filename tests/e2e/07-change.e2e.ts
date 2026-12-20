// BRD version 2: the ripple marks items stale, and regenerating only the stale items keeps a human edit
// (the new text waits as a proposal beside it instead of overwriting it).
import { test, expect } from '@playwright/test';
import { KEY, api, getJson, openScreen, stageState, stateFile } from './helpers.ts';

test.use({ storageState: stateFile('author') });

type Node = { id: string; kind: string; title: string; status: string; humanEdited: boolean; data: { level?: number; sourceRef?: string } };

test('version 2 ripples, stale items are regenerated and the human edit survives', async ({ page }) => {
  test.setTimeout(150_000);
  const author = await api('author');
  // A person edits a story that version 2 will make stale.
  const nodes = await getJson<Node[]>(author, `/api/projects/${KEY}/nodes`);
  const edges = await getJson<{ from: string; to: string; type: string }[]>(author, `/api/projects/${KEY}/edges`);
  const reqIds = new Set(nodes.filter((n) => n.kind === 'requirement' && n.data.sourceRef === 'BR-027').map((n) => n.id));
  const storyIds = new Set(edges.filter((e) => e.type === 'derives' && reqIds.has(e.from)).map((e) => e.to));
  const story = nodes.filter((n) => n.kind === 'backlog' && n.data.level === 3 && storyIds.has(n.id)).sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }))[0];
  expect(story, 'a story derived from BR-027').toBeTruthy();
  const edited = `${story.title} (agreed with Enrollment Operations)`;
  const patch = await author.patch(`/api/projects/${KEY}/nodes/${story.id}`, { data: { title: edited } });
  expect(patch.ok()).toBeTruthy();

  await openScreen(page, 'change');
  await page.getByRole('button', { name: "Use the sample's version 2" }).click();
  await expect(page.getByRole('button', { name: 'Approve the ripple' })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Approve the ripple' }).click();
  await expect(page.getByRole('button', { name: 'Regenerate only what is stale' })).toBeVisible();
  const stale = (await getJson<Node[]>(author, `/api/projects/${KEY}/nodes`)).filter((n) => n.status === 'stale');
  expect(stale.length).toBeGreaterThan(0);
  expect(stale.map((n) => n.id)).toContain(story.id);
  if ((await stageState(author, 'intake')) === 'awaiting-approval') await (await api('reviewer')).post(`/api/projects/${KEY}/stages/intake/approve`);

  await page.getByRole('button', { name: 'Regenerate only what is stale' }).click();
  const finished = page.getByRole('status').getByText('Everything that was stale has been regenerated and approved.').first();
  for (let i = 0; i < 10; i++) {
    const approve = page.locator('.regen-actions').getByRole('button', { name: /^Approve / });
    await expect(approve.or(finished).first()).toBeVisible({ timeout: 60_000 });
    if (!(await approve.isVisible())) break;
    // A blocking question raised by the changed requirements would hold the quality gate; accept them here
    // (the per-question button is covered in 02-pipeline).
    if (/^Approve Quality gate/.test(await approve.innerText())) {
      const reviewer = await api('reviewer');
      const qs = await getJson<{ id: string; data: { blocking?: boolean; answer?: string } }[]>(reviewer, `/api/projects/${KEY}/nodes?kind=question`);
      for (const q of qs.filter((x) => x.data.blocking && !x.data.answer)) await reviewer.post(`/api/projects/${KEY}/questions/${q.id}/accept`, { data: {} });
    }
    const label = await approve.innerText();
    await approve.click();
    await expect(page.locator('.regen-actions').getByRole('button', { name: label })).toHaveCount(0, { timeout: 30_000 });
  }
  await expect(finished).toBeVisible({ timeout: 60_000 });
  for (const stage of ['understand', 'quality', 'design', 'backlog', 'tests', 'documents']) expect(await stageState(author, stage), stage).toBe('approved');

  // Regeneration cleared the stale marks the ripple set; the human-edited story is kept as written.
  const stillStale = (await getJson<Node[]>(author, `/api/projects/${KEY}/nodes`)).filter((n) => n.status === 'stale');
  expect(stillStale.filter((n) => n.id !== story.id).map((n) => n.id)).toEqual([]);
  const after = await getJson<Node>(author, `/api/projects/${KEY}/nodes/${story.id}`);
  expect(after.title).toBe(edited);
  expect(after.humanEdited).toBe(true);
});
