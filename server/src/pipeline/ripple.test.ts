import { describe, it, expect } from 'vitest';
import type { BacklogData, RequirementData } from '../../../shared/types.ts';
import { approveStage, runStage, waitForRun } from './engine.ts';
import { approveRipple, diffSentences, dismissRipple, listRipples, proposeRipple, rowText } from './ripple.ts';
import { stateOf } from './common.ts';
import { addDoc, fakeCtx, fakeHub } from './testing/fake.ts';
import { BRD_V1, CANNED_EXTRACT, label, setupProject } from './testing/fixture.ts';

// Version 2: one sentence changed, one removed, one added; everything else identical.
const BRD_V2: [string[], string][] = BRD_V1
  .filter((l) => !l[1].includes('CCYYMMDD'))
  .map((l) => l[1].includes('one business day') ? [l[0], 'The Enrollment Hub shall process eligibility updates within two business days of receipt.'] : l);
BRD_V2.splice(BRD_V2.findIndex((l) => l[1].includes('encrypted in transit')) + 1, 0, [['5 Security'], 'The Enrollment Hub shall retain received files for seven years.']);

async function build() {
  const ctx = fakeCtx();
  const project = setupProject(ctx.repo);
  const pid = project.id;
  approveStage(ctx, pid, 'intake', 'u');
  const r = runStage(ctx, fakeHub({ extract: CANNED_EXTRACT }), pid, 'understand', 'u');
  expect((await waitForRun(r.id))!.status).toBe('succeeded');
  approveStage(ctx, pid, 'understand', 'u');
  const reqs = ctx.repo.nodes<RequirementData>(pid, { kind: 'requirement' });
  const find = (t: string) => reqs.find((x) => x.data.statement.includes(t))!;
  const sla = find('one business day'); const dob = find('CCYYMMDD'); const receive = find('receive a full');
  const mk = (kind: 'backlog' | 'test' | 'component', title: string, data: Record<string, unknown>, stage: 'backlog' | 'tests' | 'design') =>
    ctx.repo.createNode(pid, { kind, title, data, stage }, 'u').id;
  const epic = mk('backlog', 'Processing epic', { level: 1, description: '', acceptance: [] }, 'backlog');
  const slaStory = mk('backlog', 'Load within the processing window', { level: 3, description: '', acceptance: [] }, 'backlog');
  const slaSub = mk('backlog', 'Configure business-day calendar', { level: 4, description: '', acceptance: [] }, 'backlog');
  const recvStory = mk('backlog', 'Pick up weekly files', { level: 3, description: '', acceptance: [] }, 'backlog');
  const comp = mk('component', 'Load scheduler', { type: 'code', description: '', system: 'Hub', changeType: 'new' }, 'design');
  const slaTest = mk('test', 'File loaded within the window', { type: 'positive' }, 'tests');
  const dobTest = mk('test', 'Invalid date of birth rejected', { type: 'negative' }, 'tests');
  const recvTest = mk('test', 'Weekly file picked up', { type: 'positive' }, 'tests');
  const e = (from: string, to: string, type: Parameters<typeof ctx.repo.addEdge>[3]) => ctx.repo.addEdge(pid, from, to, type);
  e(epic, slaStory, 'parent'); e(epic, recvStory, 'parent'); e(slaStory, slaSub, 'parent');
  e(sla.id, slaStory, 'derives'); e(receive.id, recvStory, 'derives');
  e(slaStory, comp, 'implements');
  e(slaTest, sla.id, 'verifies'); e(slaTest, slaStory, 'tests');
  e(dobTest, dob.id, 'verifies');
  e(recvTest, receive.id, 'verifies'); e(recvTest, recvStory, 'tests');
  ctx.db.exec('create table jira_links (project_id text, node_id text, jira_key text, jira_id text, pushed_hash text)');
  ctx.db.prepare('insert into jira_links values (?,?,?,?,?)').run(pid, slaStory, 'BLUE-42', '10042', 'h');
  addDoc(ctx.repo, pid, { docId: 'docA', docType: 'brd', primary: true, version: 2, lines: BRD_V2 });
  return { ctx, pid, sla, dob, receive, epic, slaStory, slaSub, recvStory, comp, slaTest, dobTest, recvTest };
}

describe('sentence diff', () => {
  it('pairs exact matches, then similar sentences in the same section, else added or removed', () => {
    const ctx = fakeCtx();
    const project = setupProject(ctx.repo);
    const v1 = ctx.repo.sentences('docAv1');
    const { sentences: v2 } = addDoc(ctx.repo, project.id, { docId: 'docA', docType: 'brd', version: 2, lines: BRD_V2 });
    const d = diffSentences(v1, v2);
    const count = (op: string) => d.filter((x) => x.op === op).length;
    expect(v1).toHaveLength(30);
    expect([count('same'), count('changed'), count('added'), count('removed')]).toEqual([28, 1, 1, 1]);
    const changed = d.find((x) => x.op === 'changed')!;
    expect(changed.before!.text).toContain('one business day');
    expect(changed.after!.text).toContain('two business days');
    expect(changed.similarity).toBeGreaterThanOrEqual(0.6);
    expect(d.find((x) => x.op === 'removed')!.before!.text).toContain('CCYYMMDD');
    expect(d.find((x) => x.op === 'added')!.after!.text).toContain('seven years');
  });
});

describe('row text', () => {
  it('strips requirements-table scaffolding and keeps the row id as a tag', () => {
    expect(rowText({ text: 'Req ID: BR-002; Requirement: The system shall check the folders every 15 minutes, Monday to Saturday.; Priority: Must' }))
      .toEqual({ ref: 'BR-002', text: 'The system shall check the folders every 15 minutes, Monday to Saturday.' });
    expect(rowText({ text: 'x', table: { row: 1, headers: ['Req ID', 'Requirement', 'Priority'], cells: ['BR-006', 'A single file shall contain no more than 400,000 detail records.', 'Must'] } }))
      .toEqual({ ref: 'BR-006', text: 'A single file shall contain no more than 400,000 detail records.' });
    expect(rowText({ text: 'The system shall check the folders; it shall log each check.' })).toEqual({ text: 'The system shall check the folders; it shall log each check.' });
  });
});

describe('ripple', () => {
  it('proposes requirement changes and the stale set with via paths, leaving untouched items alone', async () => {
    const t = await build();
    const ripple = proposeRipple(t.ctx, t.pid, 'docA', 1, 2);
    expect(ripple.state).toBe('proposed');
    expect(ripple.diff).toEqual({ added: 1, changed: 1, removed: 1, same: 28 });
    const rc = ripple.requirementChanges;
    expect(rc.find((c) => c.nodeId === t.sla.id)).toMatchObject({ change: 'changed', before: t.sla.data.statement, after: expect.stringContaining('two business days') });
    expect(rc.find((c) => c.nodeId === t.dob.id)).toMatchObject({ change: 'removed' });
    expect(rc.find((c) => c.change === 'added')!.after).toContain('seven years');

    const stale = new Map(ripple.stale.map((s) => [s.nodeId, s]));
    for (const id of [t.sla.id, t.slaStory, t.slaSub, t.comp, t.slaTest, t.dob.id, t.dobTest]) expect(stale.has(id), id).toBe(true);
    for (const id of [t.receive.id, t.recvStory, t.recvTest, t.epic]) expect(stale.has(id), id).toBe(false);
    expect(stale.get(t.slaSub)!.via).toEqual([t.sla.id, t.slaStory, t.slaSub]);
    expect(stale.get(t.slaTest)!.via).toEqual([t.sla.id, t.slaTest]);
    expect(stale.get(t.comp)!.via).toEqual([t.sla.id, t.slaStory, t.comp]);
    expect(stale.get(t.slaStory)!.jiraKey).toBe('BLUE-42');
    // The epic over a stale story is flagged for review, not regenerated.
    expect(ripple.review?.map((r) => r.nodeId)).toEqual([t.epic]);
    expect(ripple.review![0].via).toEqual([t.sla.id, t.slaStory, t.epic]);
    // Plain reasons: a reworded requirement names its sentence, a removed one says so, an added one is new.
    expect(stale.get(t.sla.id)!.reason).toMatch(/^Its source sentence S-\d+ was reworded in version 2\.$/);
    expect(stale.get(t.dob.id)!.reason).toBe('Removed in version 2.');
    expect(stale.get(t.dobTest)!.reason).toMatch(/was removed in version 2/);
    expect(rc.find((c) => c.change === 'added')!.reason).toBe('New in version 2.');
    // Like-for-like sentences for the diff: old source sentence against new source sentence.
    expect(rc.find((c) => c.nodeId === t.sla.id)).toMatchObject({ sourceBefore: expect.stringContaining('one business day'), sourceAfter: expect.stringContaining('two business days') });
    // Documents are stale only when they draw on a stale item, each with how many of its items changed.
    expect(ripple.staleDocs).toEqual(expect.arrayContaining(['rtm', 'wbs', 'test-plan']));
    // The glossary draws on requirements only through the terms their wording uses: at most the row citing the reworded one.
    expect(ripple.staleDocItems?.glossary ?? 0).toBeLessThanOrEqual(1);
    expect(ripple.staleDocs).not.toContain('raci');
    for (const d of ripple.staleDocs) expect(ripple.staleDocItems?.[d], d).toBeGreaterThan(0);
    expect(Object.keys(ripple.staleDocItems ?? {}).sort()).toEqual([...ripple.staleDocs].sort());
    // Context: changed entries plus neighbours, never the whole document.
    expect(ripple.sentenceDiffs.length).toBeLessThan(12);
    // Nothing changed yet.
    expect(t.ctx.repo.node(t.pid, t.sla.id)!.status).toBe('approved');
    expect(listRipples(t.ctx, t.pid)).toHaveLength(1);
  });

  it('flags existing stories that may overlap a new requirement, at most three, never a stale one', async () => {
    const t = await build();
    const mk = (title: string) => t.ctx.repo.createNode(t.pid, { kind: 'backlog', title, data: { level: 3, description: '', acceptance: [] }, stage: 'backlog' }, 'u').id;
    const near = ['Retain received files for seven years', 'Retain received files in the archive', 'Keep received files for audit', 'Retain received files for the plan'].map(mk);
    const far = mk('Translate relationship codes');
    const ripple = proposeRipple(t.ctx, t.pid, 'docA', 1, 2);
    const overlap = (ripple.review ?? []).filter((r) => r.reason.startsWith('May overlap new requirement'));
    expect(overlap.length).toBeGreaterThan(0);
    expect(overlap.length).toBeLessThanOrEqual(3);
    expect(overlap[0].nodeId).toBe(near[0]);
    expect(overlap.map((r) => r.nodeId)).not.toContain(far);
    const stale = new Set(ripple.stale.map((s) => s.nodeId));
    for (const r of ripple.review ?? []) expect(stale.has(r.nodeId), r.nodeId).toBe(false);
    expect(new Set((ripple.review ?? []).map((r) => r.nodeId)).size).toBe(ripple.review!.length);
  });

  it('flags a question a person answered for review, and a gate-accepted one as stale', async () => {
    const t = await build();
    const q = (title: string, answer: string, answeredBy: string) => {
      const id = t.ctx.repo.createNode(t.pid, { kind: 'question', title, data: { question: title, addressedTo: 'Operations', why: '', blocking: true, answer, answeredBy }, stage: 'quality' }, 'u').id;
      t.ctx.repo.addEdge(t.pid, t.sla.id, id, 'raises');
      return id;
    };
    const person = q('Which calendar counts business days?', 'The plan calendar.', 'Pat Reviewer');
    const gate = q('Do holidays count?', 'Accepted as a working assumption at the quality gate; still to be confirmed.', 'u');
    const ripple = proposeRipple(t.ctx, t.pid, 'docA', 1, 2);
    expect(ripple.stale.map((s) => s.nodeId)).toContain(gate);
    expect(ripple.stale.map((s) => s.nodeId)).not.toContain(person);
    expect(ripple.review?.find((r) => r.nodeId === person)?.via).toEqual([t.sla.id, person]);
  });

  it('on approval re-points citations, marks stale items and stages, then a stale-only run regenerates just those', async () => {
    const t = await build();
    const ripple = proposeRipple(t.ctx, t.pid, 'docA', 1, 2);
    approveRipple(t.ctx, t.pid, ripple.id, 'u-author');
    const repo = t.ctx.repo;
    const v2 = repo.sentences('docAv2');
    const receive = repo.node<RequirementData>(t.pid, t.receive.id)!;
    expect(receive.status).toBe('approved');
    expect(receive.citations[0].sentenceId).toBe(v2.find((s) => s.text.includes('receive a full'))!.id);
    const sla = repo.node<RequirementData>(t.pid, t.sla.id)!;
    expect(sla.status).toBe('stale');
    expect(sla.data.change).toBe('changed');
    expect(sla.data.previousStatement).toContain('one business day');
    expect(sla.citations[0].sentenceId).toBe(v2.find((s) => s.text.includes('two business days'))!.id);
    expect(repo.node(t.pid, t.slaSub)!.status).toBe('stale');
    expect(repo.node(t.pid, t.recvStory)!.status).not.toBe('stale');
    expect(stateOf(t.ctx, t.pid, 'understand')).toBe('stale');
    expect(stateOf(t.ctx, t.pid, 'backlog')).toBe('locked'); // a locked stage stays locked
    expect(() => approveRipple(t.ctx, t.pid, ripple.id, 'u')).toThrow(/already approved/);

    // Regenerate only the stale requirements, from the changed and added sentences.
    const twoDays = `S-${v2.findIndex((s) => s.text.includes('two business days'))}`;
    const retain = `S-${v2.findIndex((s) => s.text.includes('seven years'))}`;
    const hub = fakeHub({ 'extract|changed': { requirements: [
      { statement: 'The Enrollment Hub shall process each eligibility update within two business days of receipt.', type: 'non-functional', priority: 'must', capabilityRef: '3.1', sourceRef: null, actor: 'Enrollment Hub', cites: [twoDays], confidence: 'high' },
      { statement: 'The Enrollment Hub shall retain received files for seven years.', type: 'non-functional', priority: 'must', capabilityRef: null, sourceRef: null, actor: 'Enrollment Hub', cites: [retain], confidence: 'high' },
    ] } });
    const receiveRev = repo.node(t.pid, t.receive.id)!.rev;
    const run = runStage(t.ctx, hub, t.pid, 'understand', 'u-author', { onlyStale: true });
    const done = (await waitForRun(run.id))!;
    expect(done.status, done.error).toBe('succeeded');
    expect(hub.calls).toHaveLength(1);
    expect(hub.calls[0].user).toContain('two business days');
    expect(hub.calls[0].user).not.toContain('receive a full');
    const after = repo.node<RequirementData>(t.pid, t.sla.id)!;
    expect(after.data.statement).toContain('two business days'); // same id, updated in place
    expect(after.status).toBe('draft');
    expect(repo.node(t.pid, t.dob.id)).toBeUndefined();          // removed from the source, so removed
    expect(repo.nodes<RequirementData>(t.pid, { kind: 'requirement' }).some((r) => r.data.statement.includes('seven years'))).toBe(true);
    expect(repo.node(t.pid, t.receive.id)!.rev).toBe(receiveRev); // untouched
  });

  it('can be dismissed without changing anything', async () => {
    const t = await build();
    const ripple = proposeRipple(t.ctx, t.pid, 'docA', 1, 2);
    dismissRipple(t.ctx, t.pid, ripple.id, 'u');
    expect(listRipples(t.ctx, t.pid)[0].state).toBe('dismissed');
    expect(t.ctx.repo.node(t.pid, t.sla.id)!.status).toBe('approved');
    expect(label('one business day')).toBe('S-13');
  });
});

describe('stale-only regeneration across every model stage', () => {
  it('regenerates only what the change touched, without duplicating untouched items', async () => {
    const ctx = fakeCtx();
    const project = setupProject(ctx.repo);
    const pid = project.id;
    approveStage(ctx, pid, 'intake', 'u');
    const all = ['understand', 'quality', 'design', 'backlog', 'tests', 'documents'] as const;
    const go = async (stage: typeof all[number], hub: ReturnType<typeof fakeHub>, onlyStale = false) => {
      const r = runStage(ctx, hub, pid, stage, 'u-author', { onlyStale });
      const done = (await waitForRun(r.id))!;
      expect(done.status, `${stage}: ${done.error}`).toBe('succeeded');
      approveStage(ctx, pid, stage, 'u-reviewer', { acceptOpenQuestions: true });
      return done;
    };
    const first = fakeHub({ extract: CANNED_EXTRACT }); // everything after extraction is drafted by built-in rules
    for (const s of all) await go(s, first);
    const repo = ctx.repo;
    const snapshot = (kind: Parameters<typeof repo.nodes>[1]) => repo.nodes(pid, kind).map((n) => n.id).sort();
    const before = { caps: snapshot({ kind: 'capability' }), terms: snapshot({ kind: 'term' }), sections: snapshot({ kind: 'section' }), epics: repo.nodes<BacklogData>(pid, { kind: 'backlog' }).filter((n) => n.data.level <= 1).map((n) => n.id).sort() };
    const reqs = repo.nodes<RequirementData>(pid, { kind: 'requirement' });
    const receive = reqs.find((r) => r.data.statement.includes('receive a full'))!;
    const recvStories = repo.edges(pid, { from: receive.id, type: 'derives' }).map((e) => repo.node(pid, e.to)!).filter((n) => n.kind === 'backlog');
    expect(recvStories.length).toBeGreaterThan(0);
    const recvRevs = recvStories.map((s) => [s.id, JSON.stringify([s.title, s.data])] as const);

    addDoc(repo, pid, { docId: 'docA', docType: 'brd', primary: true, version: 2, lines: BRD_V2 });
    const ripple = proposeRipple(ctx, pid, 'docA', 1, 2);
    approveRipple(ctx, pid, ripple.id, 'u-author');
    for (const s of ['understand', 'design', 'backlog', 'tests', 'documents'] as const) expect(stateOf(ctx, pid, s), s).toBe('stale');

    const v2 = repo.sentences('docAv2');
    const lbl = (t: string) => `S-${v2.findIndex((s) => s.text.includes(t))}`;
    const hub = fakeHub({ 'extract|changed': { requirements: [
      { statement: 'The Enrollment Hub shall process each eligibility update within two business days of receipt.', type: 'non-functional', priority: 'must', capabilityRef: '3.1', sourceRef: null, actor: 'Enrollment Hub', cites: [lbl('two business days')], confidence: 'high' },
      { statement: 'The Enrollment Hub shall retain received files for seven years.', type: 'non-functional', priority: 'must', capabilityRef: '5', sourceRef: null, actor: 'Enrollment Hub', cites: [lbl('seven years')], confidence: 'high' },
    ] } });
    for (const s of all) await go(s, hub, true);

    const added = repo.nodes<RequirementData>(pid, { kind: 'requirement' }).find((r) => r.data.statement.includes('seven years'))!;
    expect(added.data.change).toBe('added');
    const addedStories = repo.edges(pid, { from: added.id, type: 'derives' }).map((e) => repo.node(pid, e.to)!).filter((n) => n.kind === 'backlog');
    expect(addedStories.length).toBeGreaterThan(0);
    expect(repo.edges(pid, { to: added.id, type: 'verifies' }).length).toBeGreaterThan(0);
    // Nothing structural was duplicated.
    expect(repo.nodes(pid, { kind: 'capability' }).filter((c) => /^CAP-[\d.]+-\d+$/.test(c.id))).toEqual([]);
    expect(snapshot({ kind: 'term' })).toEqual(before.terms);
    expect(snapshot({ kind: 'section' })).toEqual(before.sections);
    const epicsAfter = repo.nodes<BacklogData>(pid, { kind: 'backlog' }).filter((n) => n.data.level <= 1);
    expect(epicsAfter.filter((n) => n.data.level === 0)).toHaveLength(1);
    expect(new Set(epicsAfter.map((n) => JSON.stringify(n.data.labels ?? []))).size).toBe(epicsAfter.length);
    for (const id of before.caps) expect(repo.node(pid, id), id).toBeTruthy();
    // The untouched requirement's stories were not rewritten (their inherited citations are only repointed to v2).
    for (const [id, body] of recvRevs) expect(JSON.stringify([repo.node(pid, id)!.title, repo.node(pid, id)!.data]), id).toBe(body);
    expect(repo.nodes(pid, { status: 'stale' })).toEqual([]);
  });
});
