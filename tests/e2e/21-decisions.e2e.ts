// Decision trail: an author uploads a small invented .vtt transcript in which one speaker settles one of the sample's
// open questions, reads the meetings, sees the proposal cite the speaker as "[Speaker N]" or "[Staff: ...]" and never
// by name, accepts it, and sees the question answered. The transcript is deleted and the question reopened afterwards.
// Relies on the sample project built by the earlier e2e files, so it only runs in the full suite.
import { test, expect } from '@playwright/test';
import { api, getJson, KEY, openScreen, stateFile } from './helpers.ts';
import type { GraphNode, QuestionData, SourceDoc } from '../../shared/types.ts';
import type { DecisionTrail } from '../../shared/decisions.ts';

test.use({ storageState: stateFile('author') });

const SPEAKERS = ['Jordan Pike', 'Sam Ortiz'];

test('read a transcript, see a proposal that names roles only, accept it, see the question answered', async ({ page }) => {
  test.setTimeout(180_000);
  const ctx = await api('author');
  const qs = await getJson<GraphNode<QuestionData>[]>(ctx, `/api/projects/${KEY}/nodes?kind=question`);
  const q = qs.find((x) => x.status !== 'retired' && !x.data.answer && x.data.question);
  test.skip(!q, 'The sample has no open question left to answer.');
  const question = q!;
  const vtt = [
    'WEBVTT', '', 'NOTE Decision trail e2e sync, 9 December 2026', '',
    '00:00:01.000 --> 00:00:06.000', `<v ${SPEAKERS[1]}>Next one: ${question.data.question}</v>`, '',
    '00:00:07.000 --> 00:00:15.000', `<v ${SPEAKERS[0]}>On ${question.id} we agreed the answer is to follow the existing operations procedure, confirmed by the team.</v>`, '',
    '00:00:16.000 --> 00:00:19.000', `<v ${SPEAKERS[1]}>Thanks ${SPEAKERS[0].split(' ')[0]}, see you all next week.</v>`, '',
  ].join('\n');

  let docId = '';
  try {
    const up = await ctx.post(`/api/projects/${KEY}/docs`, { multipart: { file: { name: 'Decision trail e2e.vtt', mimeType: 'text/vtt', buffer: Buffer.from(vtt) } } });
    expect(up.ok(), await up.text()).toBe(true);
    docId = ((await up.json()) as { doc: SourceDoc }).doc.id;

    // read the meetings from the screen
    await openScreen(page, 'decisions');
    await expect(page.getByRole('heading', { name: 'Decision trail', level: 1 })).toBeVisible();
    await expect(page.locator('.dt-meeting', { hasText: 'Decision trail e2e.vtt' })).toContainText('Names removed');
    await page.getByRole('button', { name: 'Read meetings' }).click();
    const card = page.locator('.dt-card', { hasText: `Answer ${question.id}` }).first();
    await expect(card).toBeVisible({ timeout: 30_000 });

    // the cited speaker is a placeholder, never a name, anywhere on the page
    await expect(card.locator('.dt-who').last()).toHaveText(/^\[(?:Staff: [^\]]+|Speaker \d+)\] at 00:00:07$/);
    const text = await page.locator('main').innerText();
    for (const n of [...SPEAKERS, ...SPEAKERS.flatMap((s) => s.split(' '))]) expect(text).not.toContain(n);

    // accept it, as proposed
    await card.getByRole('button', { name: 'Accept the answer' }).click();
    await card.getByRole('button', { name: 'Accept the answer' }).click();
    await expect(page.locator('.toast.green').last()).toContainText(`${question.id} is answered.`);
    await expect(page.getByRole('button', { name: 'Refresh the documents' })).toBeVisible();

    // the question is answered, from the meeting, with no name in the answer
    const after = await getJson<GraphNode<QuestionData>>(ctx, `/api/projects/${KEY}/nodes/${question.id}`);
    expect(after.data.answer).toContain('we agreed the answer is to follow the existing operations procedure');
    expect(after.data.answeredBy).toBe('Meeting 9 December 2026');
    for (const n of SPEAKERS) expect(after.data.answer).not.toContain(n);
    const trail = await getJson<DecisionTrail>(ctx, `/api/projects/${KEY}/decisions`);
    expect(JSON.stringify(trail)).not.toMatch(/Jordan|Pike|Ortiz/);
  } finally {
    // put the question back and remove the transcript
    await ctx.patch(`/api/projects/${KEY}/nodes/${question.id}`, { data: { data: { answer: null, answeredBy: null, answeredAt: null } } });
    if (docId) await ctx.delete(`/api/projects/${KEY}/docs/${docId}`);
  }
});
