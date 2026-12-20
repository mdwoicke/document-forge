// Change from any document: an author brings a small invented .vtt transcript in on the Change screen ("Bring in
// another document"), lands on the change, sees its steps and a proposal citing a role (never a name), accepts it,
// and sees the decisions step done and the refresh step ready. The transcript is brought in as "Other document" so the
// Quality gate (which reads meeting notes) is not part of this change and the shared sample's stages stay untouched;
// the route for meeting notes is covered by server/src/routes/changes.test.ts. The question is reopened, the change
// closed and the transcript deleted afterwards. Relies on the sample project built by the earlier e2e files.
import { test, expect } from '@playwright/test';
import { api, getJson, KEY, openScreen, stateFile } from './helpers.ts';
import type { GraphNode, QuestionData } from '../../shared/types.ts';
import type { DocChange } from '../../shared/docchange.ts';

test.use({ storageState: stateFile('author') });

const SPEAKERS = ['Jordan Pike', 'Sam Ortiz'];

test('bring in a transcript on Change, accept its proposal, see the decisions step done and the refresh ready', async ({ page }) => {
  test.setTimeout(180_000);
  const ctx = await api('author');
  const qs = await getJson<GraphNode<QuestionData>[]>(ctx, `/api/projects/${KEY}/nodes?kind=question`);
  const q = qs.find((x) => x.status !== 'retired' && !x.data.answer && x.data.question);
  test.skip(!q, 'The sample has no open question left to answer.');
  const question = q!;
  const vtt = [
    'WEBVTT', '', 'NOTE Change e2e sync, 9 December 2026', '',
    '00:00:01.000 --> 00:00:06.000', `<v ${SPEAKERS[1]}>Next one: ${question.data.question}</v>`, '',
    '00:00:07.000 --> 00:00:15.000', `<v ${SPEAKERS[0]}>On ${question.id} we agreed the answer is to follow the existing operations procedure, confirmed by the team.</v>`, '',
    '00:00:16.000 --> 00:00:19.000', `<v ${SPEAKERS[1]}>Thanks ${SPEAKERS[0].split(' ')[0]}, see you all next week.</v>`, '',
  ].join('\n');

  let change: DocChange | undefined;
  try {
    await openScreen(page, 'change');
    await page.getByRole('button', { name: 'Bring in another document' }).click();
    const panel = page.locator('.chg-bring');
    await expect(panel).toBeVisible();
    await panel.locator('input[type=file]').setInputFiles({ name: 'Change e2e sync.vtt', mimeType: 'text/vtt', buffer: Buffer.from(vtt) });
    await expect(panel.getByRole('combobox').first()).toContainText('looks like meeting notes');
    await panel.getByRole('combobox').first().selectOption('other');
    await panel.getByRole('button', { name: 'Bring it in' }).click();

    // the change
    await expect(page).toHaveURL(/#\/p\/[^/]+\/change\/doc\/chg_[0-9a-f]+$/, { timeout: 30_000 });
    const id = page.url().split('/').pop()!;
    change = await getJson<DocChange>(ctx, `/api/projects/${KEY}/changes/${id}`);
    await expect(page.locator('.chg-head h1')).toHaveText('Change e2e sync.vtt');
    const decisions = page.locator('.chg-step', { hasText: /Accept or dismiss/ });
    const refresh = page.locator('.chg-step', { hasText: 'Refresh documents' });
    await expect(decisions).toBeVisible();
    await expect(refresh.locator('.pill')).toHaveText('Waiting');

    // a proposal, citing a role and never a name
    const card = decisions.locator('.dt-card', { hasText: `Answer ${question.id}` }).first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card.locator('.dt-who').last()).toHaveText(/^\[(?:Staff: [^\]]+|Speaker \d+)\]/);
    const text = await page.locator('main').innerText();
    for (const n of [...SPEAKERS, ...SPEAKERS.flatMap((s) => s.split(' '))]) expect(text).not.toContain(n);

    // accept it; dismiss anything else the meeting proposed
    await card.getByRole('button', { name: 'Accept the answer' }).click();
    await card.getByRole('button', { name: 'Accept the answer' }).click();
    await expect(page.locator('.toast.green').last()).toContainText(`${question.id} is answered.`);
    for (let i = 0; i < 10; i++) {
      const other = decisions.locator('.dt-card.proposed').first();
      if (!(await other.count())) break;
      await other.getByRole('button', { name: 'Dismiss' }).click();
      await other.getByRole('button', { name: 'Dismiss' }).click();
      await expect(page.locator('.toast').last()).toContainText('was dismissed');
    }

    // the decisions step is done and the refresh is next
    await expect(decisions.locator('.pill').first()).toHaveText('Done', { timeout: 30_000 });
    await expect(refresh.locator('.pill')).toHaveText(/To do|Done/);
    await expect(refresh.getByRole('button', { name: /Open Refresh documents|See the new versions/ })).toBeVisible();

    change = await getJson<DocChange>(ctx, `/api/projects/${KEY}/changes/${id}`);
    expect(change.steps.find((s) => s.kind === 'accept-decisions')?.state).toBe('done');
    expect(['ready', 'done']).toContain(change.steps.find((s) => s.kind === 'refresh-documents')?.state);
    expect(JSON.stringify(change)).not.toMatch(/Jordan|Pike|Ortiz/);
  } finally {
    await ctx.patch(`/api/projects/${KEY}/nodes/${question.id}`, { data: { data: { answer: null, answeredBy: null, answeredAt: null } } });
    if (change) {
      await ctx.post(`/api/projects/${KEY}/changes/${change.id}/close`, { data: { reason: 'e2e clean-up' } });
      await ctx.delete(`/api/projects/${KEY}/docs/${change.doc.id}`);
    }
  }
});
