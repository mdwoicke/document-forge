// Decision trail routes: reading meetings, accepting (through the same changes as a hand edit) and dismissing,
// roles (a viewer reads, only an author or admin acts), audit entries without the words, and no proposal made twice.
import { test, expect, beforeAll, afterAll, describe } from 'vitest';
import type { GraphNode, QuestionData, RequirementData } from '../../../shared/types.ts';
import type { DecisionProposal, DecisionTrail } from '../../../shared/decisions.ts';
import { seedProject, startHarness, VTT, type Harness } from '../decisions/test-fixtures.ts';

let h: Harness;
let key = '';
let projectId = '';
let trail: DecisionTrail;
const pick = (kind: string, target?: string) => trail.proposals.find((p) => p.kind === kind && (target === undefined || p.target?.id === target)) as DecisionProposal;
const audits = () => h.ctx.db.prepare('select action, target, detail from audit where project_id = ? order by rowid').all(projectId) as { action: string; target: string; detail: string }[];

beforeAll(async () => {
  h = await startHarness('decisions-routes');
  ({ key, id: projectId } = await seedProject(h));
});
afterAll(async () => { await h.close(); });

describe('reading meetings', () => {
  test('with no meetings the trail says how to start', async () => {
    const r = await h.call('GET', `/api/projects/${key}/decisions`, { as: 'viewer' });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ meetings: [], proposals: [], reader: 'built-in' });
    expect(r.json.summary).toMatch(/Upload one on Intake/);
  });

  test('a viewer can read the trail but not read meetings; an author reads them with the built-in reader', async () => {
    expect((await h.upload(key, 'Weekly sync 2026-12-09.vtt', VTT)).status).toBe(201);
    expect((await h.call('POST', `/api/projects/${key}/decisions/read`, { as: 'viewer', body: {} })).status).toBe(403);
    expect((await h.call('POST', `/api/projects/${key}/decisions/read`, { as: 'reviewer', body: {} })).status).toBe(403);
    const r = await h.call('POST', `/api/projects/${key}/decisions/read`, { as: 'author', body: {} });
    expect(r.status).toBe(200);
    trail = r.json;
    expect(trail.reader).toBe('built-in');
    expect(trail.meetings).toHaveLength(1);
    expect(trail.meetings[0]).toMatchObject({ kind: 'transcript', date: '2026-12-09', speakers: 3, names: 'removed', sentences: expect.any(Number) });
    expect(trail.meetings[0].readAt).toBeTruthy();
    expect(trail.proposals.map((p) => `${p.kind} ${p.target?.id ?? ''}`.trim()).sort()).toEqual(['answer-question Q-01', 'answer-question Q-02', 'edit-requirement REQ-001', 'new-question']);
    expect(trail.proposals.every((p) => p.status === 'proposed' && p.foundBy === 'reader')).toBe(true);
    expect(trail.summary).toBe('1 meeting read: 4 proposals waiting (2 answers, 1 requirement change, 1 new question).');
    const edit = pick('edit-requirement', 'REQ-001');
    expect(edit.current).toContain('within 2 hours');
    expect(edit.proposed).toContain('within 30 minutes');
    expect(edit.cites.at(-1)).toMatchObject({ speaker: '[Speaker 1]', at: '00:14:32', sentenceId: expect.stringMatching(/^S-\d+$/) });
    const a = audits().find((x) => x.action === 'decisions.read')!;
    expect(a.detail).toBe('Read 1 meeting with the built-in reader: 4 new proposals.');
  });

  test('reading again proposes nothing twice', async () => {
    const r = await h.call('POST', `/api/projects/${key}/decisions/read`, { as: 'author', body: {} });
    expect(r.json.proposals).toHaveLength(4);
    expect(audits().filter((x) => x.action === 'decisions.read').at(-1)!.detail).toContain('0 new proposals');
  });

  test('a document that is not a meeting is refused for reading', async () => {
    const d = await h.upload(key, 'Scope.md', '# Scope\n\nThe intake covers inbound files only.\n');
    const r = await h.call('POST', `/api/projects/${key}/decisions/read`, { as: 'author', body: { docId: d.json.doc.id } });
    expect(r.status).toBe(400);
    expect((await h.call('POST', `/api/projects/${key}/decisions/read`, { as: 'author', body: { docId: 'doc_none' } })).status).toBe(404);
  });
});

describe('accepting and dismissing', () => {
  test('a viewer or reviewer cannot accept or dismiss', async () => {
    const id = pick('answer-question', 'Q-01').id;
    expect((await h.call('POST', `/api/projects/${key}/decisions/${id}/accept`, { as: 'viewer', body: {} })).status).toBe(403);
    expect((await h.call('POST', `/api/projects/${key}/decisions/${id}/dismiss`, { as: 'reviewer', body: {} })).status).toBe(403);
  });

  test('accepting an answer answers the question as POST /questions/:id/answer does, citing the meeting', async () => {
    const p = pick('answer-question', 'Q-01');
    const r = await h.call('POST', `/api/projects/${key}/decisions/${p.id}/accept`, { as: 'author', body: {} });
    expect(r.status).toBe(200);
    const q = h.ctx.repo.node<QuestionData>(projectId, 'Q-01')!;
    expect(q.data.answer).toBe(`${p.proposed}\n\n(From the meeting on 9 December 2026: [Speaker 1] at 00:14:32, ${p.cites.at(-1)!.sentenceId}.)`);
    expect(q.data.answeredBy).toBe('Meeting 9 December 2026');
    expect(q.assumption).toBe(false);
    expect(q.humanEdited).toBe(true);
    expect(h.ctx.repo.nodeHistory(projectId, 'Q-01').length).toBeGreaterThan(0);
    const accepted = (r.json as DecisionTrail).proposals.find((x) => x.id === p.id)!;
    expect(accepted).toMatchObject({ status: 'accepted', decidedBy: 'Author' });
    const a = audits();
    expect(a.find((x) => x.action === 'question.answer' && x.target === 'Q-01')!.detail).toMatch(/^Answer saved from decision DEC-\d+ \(\d+ characters\)\.$/);
    expect(a.find((x) => x.action === 'decisions.accept' && x.target === p.id)!.detail).toBe('Accepted answer-question for Q-01.');
    // a second accept is refused
    expect((await h.call('POST', `/api/projects/${key}/decisions/${p.id}/accept`, { as: 'author', body: {} })).status).toBe(409);
  });

  test('a requirement change is accepted with an optional edit first, as a node edit with history', async () => {
    const p = pick('edit-requirement', 'REQ-001');
    const wording = 'The system shall return an acknowledgement file within 30 minutes of receipt of the inbound eligibility file, measured from receipt.';
    const r = await h.call('POST', `/api/projects/${key}/decisions/${p.id}/accept`, { as: 'admin', body: { edit: wording } });
    expect(r.status).toBe(200);
    const req = h.ctx.repo.node<RequirementData>(projectId, 'REQ-001')!;
    expect(req.data.statement).toBe(wording);
    expect(req.title).toBe(wording);
    expect(req.data.previousStatement).toContain('within 2 hours');
    expect(req.humanEdited).toBe(true);
    const done = (r.json as DecisionTrail).proposals.find((x) => x.id === p.id)!;
    expect(done.acceptedText).toBe(wording);
    const a = audits();
    expect(a.find((x) => x.action === 'node.edit' && x.target === 'REQ-001')!.detail).toMatch(/^Changed data, title \(rev \d+\) from decision DEC-\d+\.$/);
    expect(a.find((x) => x.action === 'decisions.accept' && x.target === p.id)!.detail).toBe('Accepted edit-requirement for REQ-001, edited first.');
    expect(JSON.stringify(a)).not.toContain('measured from receipt');
  });

  test('dismissing records the reason on the proposal only, and a dismissed proposal is not made again', async () => {
    const p = pick('answer-question', 'Q-02');
    const r = await h.call('POST', `/api/projects/${key}/decisions/${p.id}/dismiss`, { as: 'author', body: { reason: 'Said in passing; the operations lead must confirm it in writing.' } });
    expect(r.status).toBe(200);
    expect((r.json as DecisionTrail).proposals.find((x) => x.id === p.id)).toMatchObject({ status: 'dismissed', dismissReason: 'Said in passing; the operations lead must confirm it in writing.' });
    const a = audits().find((x) => x.action === 'decisions.dismiss')!;
    expect(a.detail).toMatch(/^Dismissed answer-question for Q-02 \(reason given, \d+ characters\)\.$/);
    const again = await h.call('POST', `/api/projects/${key}/decisions/read`, { as: 'author', body: {} });
    expect((again.json as DecisionTrail).proposals).toHaveLength(4);
    expect(h.ctx.repo.node<QuestionData>(projectId, 'Q-02')!.data.answer).toBeUndefined();
  });

  test('accepting a new question creates it for the role in the proposal, linked to the requirement it is about', async () => {
    const p = pick('new-question');
    expect(p.addressedTo).toBeTruthy();
    const r = await h.call('POST', `/api/projects/${key}/decisions/${p.id}/accept`, { as: 'author', body: {} });
    expect(r.status).toBe(200);
    const made = h.ctx.repo.nodes<QuestionData>(projectId, { kind: 'question' }).find((q) => q.data.question === p.proposed)!;
    expect(made).toBeTruthy();
    expect(made.data.addressedTo).toBe(p.addressedTo);
    expect(made.origin).toBe('human');
    expect(made.citations).toHaveLength(1);
    expect(h.ctx.repo.edges(projectId, { to: made.id, type: 'raises' }).map((e) => e.from)).toEqual([p.relatedId]);
    const a = audits().find((x) => x.action === 'node.create' && x.target === made.id)!;
    expect(a.detail).toMatch(/^question from decision DEC-\d+ \(\d+ characters\), 1 link$/);
  });

  test('a person\'s own edit since the proposal was made is kept: the accept is refused', async () => {
    // a second meeting proposes another value for REQ-001; then a person edits REQ-001 by hand
    const vtt = 'WEBVTT\n\n00:00:01.000 --> 00:00:09.000\n<v Avery Quinlan>We agreed the acknowledgement file goes back within 45 minutes of receipt of the inbound eligibility file, not 30 minutes.</v>\n';
    await h.upload(key, 'Second sync.vtt', vtt);
    const r = await h.call('POST', `/api/projects/${key}/decisions/read`, { as: 'author', body: {} });
    trail = r.json;
    const p = trail.proposals.find((x) => x.kind === 'edit-requirement' && x.status === 'proposed')!;
    expect(p.target!.id).toBe('REQ-001');
    expect(p.proposed).toContain('45 minutes');
    const by = await h.call('PATCH', `/api/projects/${key}/nodes/REQ-001`, { as: 'admin', body: { data: { statement: 'The system shall return an acknowledgement file within 20 minutes of receipt.' } } });
    expect(by.status).toBe(200);
    const refused = await h.call('POST', `/api/projects/${key}/decisions/${p.id}/accept`, { as: 'author', body: {} });
    expect(refused.status).toBe(409);
    expect(refused.json.error.message).toMatch(/was changed after this was proposed/);
    expect(h.ctx.repo.node<GraphNode<RequirementData>['data']>(projectId, 'REQ-001')!.data.statement).toContain('20 minutes');
  });

  test('an unknown proposal is not found', async () => {
    expect((await h.call('POST', `/api/projects/${key}/decisions/DEC-999/accept`, { as: 'author', body: {} })).status).toBe(404);
    expect((await h.call('POST', `/api/projects/${key}/decisions/DEC-999/dismiss`, { as: 'author', body: { bogus: 1 } })).status).toBe(400);
  });
});
