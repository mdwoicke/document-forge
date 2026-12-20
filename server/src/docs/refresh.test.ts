// Document refresh (docs/refresh.ts) on a real SQLite database: the volatile-text mask, block deltas, the first save,
// item edits flowing into deltas and causes, human edits kept, the re-draft rule and its marking, a stale-only
// Documents run that touches only the marked sections, and new inputs waiting on the Quality gate.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DocBlock, QuestionData, RequirementData, SectionData, SourceDoc, SourceDocVersion } from '../../../shared/types.ts';
import { loadGraph } from './graph.ts';
import { renderFromGraph } from './registry.ts';
import { getSnapshot, hashBlocks, putEdit } from './store.ts';
import {
  RefreshError, changedPair, createRefresh, diffBlocks, getBatch, listBatches, markRedraft, normaliseText, readableText, refreshPlan, sameBlocks,
  sectionsToRedraft,
} from './refresh.ts';
import { USERS, editItem, refreshFixture, tick, type RefreshFixture } from './refresh-fixture.ts';
import { approveStage, runStage, waitForRun } from '../pipeline/engine.ts';
import { fakeHub } from '../pipeline/testing/fake.ts';
import { listProposals } from '../pipeline/proposals.ts';

const open: RefreshFixture[] = [];
const fixture = () => { const f = refreshFixture(); open.push(f); return f; };
afterEach(() => { vi.useRealTimers(); for (const f of open.splice(0)) f.close(); });
const author = USERS.author;

describe('readable text, the volatile mask and deltas', () => {
  it('masks the day only in the blocks that state today, and leaves every other date alone', () => {
    expect(normaliseText('status-report:p:purpose', 'Status of Eligibility File Intake on 15 December 2026.')).toBe('Status of Eligibility File Intake on (today).');
    expect(normaliseText('stakeholder-update:p:purpose', 'A short update, as at 3 Jan 2027: where the project is.')).toBe('A short update, as at (today): where the project is.');
    expect(normaliseText('release-plan:p:purpose', 'Go-live on 15 December 2026.')).toBe('Go-live on 15 December 2026.');
  });

  it('renders the same documents on two different days as the same, though the raw text differs', () => {
    const f = fixture();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-05T10:00:00Z'));
    const g = loadGraph(f.ctx, f.project.id);
    const a = renderFromGraph(g, 'status-report').blocks;
    const a2 = renderFromGraph(g, 'stakeholder-update').blocks;
    vi.setSystemTime(new Date('2027-01-06T10:00:00Z'));
    const b = renderFromGraph(g, 'status-report').blocks;
    const b2 = renderFromGraph(g, 'stakeholder-update').blocks;
    expect(hashBlocks(a)).not.toBe(hashBlocks(b));
    expect(sameBlocks(a, b)).toBe(true);
    expect(sameBlocks(a2, b2)).toBe(true);
  });

  it('reads tables as "cell | cell" rows and lists one item a line, and shows only the rows that differ in a long table', () => {
    const t: DocBlock = { id: 'x:table:t', t: 'table', columns: ['ID', 'Text'], rows: [{ cells: ['A', 'one'] }, { cells: ['B', 'two'] }] };
    expect(readableText(t)).toBe('ID | Text\nA | one\nB | two');
    expect(readableText({ id: 'x:list:l', t: 'list', items: [{ text: 'first' }, { text: 'second' }] })).toBe('first\nsecond');
    const before = ['ID | Text', ...Array.from({ length: 10 }, (_, i) => `R${i} | text ${i}`)];
    const after = before.map((l) => (l.startsWith('R4 ') ? 'R4 | text four' : l));
    expect(changedPair('table', before, after)).toEqual({ before: 'ID | Text\nR4 | text 4\n(9 unchanged rows not shown)', after: 'ID | Text\nR4 | text four\n(9 unchanged rows not shown)' });
  });

  it('diffs by block id: added, removed where it stood, changed with before and after; a move is not a delta', () => {
    const h: DocBlock = { id: 'd:h:one', t: 'h', level: 1, text: '1. Scope' };
    const p1: DocBlock = { id: 'd:p:a', t: 'p', text: 'Alpha.', refs: ['REQ-001'] };
    const p2: DocBlock = { id: 'd:p:b', t: 'p', text: 'Bravo.' };
    const p3: DocBlock = { id: 'd:p:c', t: 'p', text: 'Charlie.' };
    const ds = diffBlocks([h, p1, p2, p3], [h, p3, { ...p1, text: 'Alpha, reworded.' }, { id: 'd:p:new', t: 'p', text: 'New.' }]);
    expect(ds.map((d) => [d.blockId, d.kind])).toEqual([['d:p:a', 'changed'], ['d:p:b', 'removed'], ['d:p:new', 'added']]);
    expect(ds[0]).toMatchObject({ section: '1. Scope', before: 'Alpha.', after: 'Alpha, reworded.', refs: ['REQ-001'] });
    expect(diffBlocks([h, p1, p2], [h, p2, p1])).toEqual([]);
  });
});

describe('the first save', () => {
  it('saves v1 of every document with no deltas, after which nothing has changed and nothing more is saved', async () => {
    const f = fixture();
    const plan = refreshPlan(f.ctx, f.project.id);
    expect(plan.docs).toHaveLength(31);
    expect(plan.firstSave).toBe(true);
    expect(plan.docs.every((d) => d.status === 'new' && d.lastVersion === 0)).toBe(true);
    expect(plan.summary).toMatch(/Save a starting version of every document/);
    const batch = createRefresh(f.ctx, f.project.id, {}, author);
    expect(batch.docs).toBe(31);
    expect(batch.documents.every((d) => d.fromVersion === 0 && d.toVersion === 1 && d.deltas.length === 0)).toBe(true);
    expect(batch.note).toBe('Refresh: starting version');
    expect(batch.by).toBe('Arlo Author');
    expect(getSnapshot(f.ctx, f.project.id, 'rtm', 1)?.version).toBe(1);
    await tick();
    const again = refreshPlan(f.ctx, f.project.id);
    expect(again.docs.filter((d) => d.status !== 'unchanged').map((d) => d.type)).toEqual([]);
    expect(again.firstSave).toBe(false);
    expect(again.summary).toMatch(/^Every saved document is up to date\./);
    expect(() => createRefresh(f.ctx, f.project.id, {}, author)).toThrow(/already up to date/);
    const audit = f.ctx.repo.listAudit({ projectId: f.project.id, action: 'documents.refresh' });
    expect(audit).toHaveLength(1);
    expect(listBatches(f.ctx, f.project.id)).toHaveLength(1);
  });
});

describe('after an item is edited', () => {
  async function editedReq() {
    const f = fixture();
    createRefresh(f.ctx, f.project.id, {}, author);
    await tick();
    const r = f.ctx.repo.node<RequirementData>(f.project.id, 'REQ-003')!;
    editItem<RequirementData>(f, 'REQ-003', { data: { ...r.data, statement: 'The intake service shall reject a member record whose member ID is not 11 digits.' }, title: 'reject a member record whose member ID is not 11 digits' });
    await tick();
    return f;
  }

  it('lists the documents that show it as changed, with its deltas and the edit as the cause; the rest stay unchanged', async () => {
    const f = await editedReq();
    const plan = refreshPlan(f.ctx, f.project.id);
    const changed = plan.docs.filter((d) => d.status === 'changed');
    expect(changed.length).toBeGreaterThan(0);
    expect(plan.docs.some((d) => d.status === 'unchanged')).toBe(true);
    const rtm = plan.docs.find((d) => d.type === 'rtm')!;
    expect(rtm.status).toBe('changed');
    expect(rtm.counts.changed).toBeGreaterThan(0);
    expect(rtm.causes[0]).toMatchObject({ kind: 'item-edit', id: 'REQ-003', by: 'Arlo Author' });
    expect(rtm.causes[0].text).toMatch(/^REQ-003 was edited/);
    expect(plan.summary).toMatch(new RegExp(`^${changed.length} documents? changed since`));
  });

  it('needs the drafted section that cites it re-drafted first: 409 unless skipped, and the saved versions carry the deltas', async () => {
    const f = await editedReq();
    const plan = refreshPlan(f.ctx, f.project.id);
    expect(plan.redraft).toHaveLength(1);
    expect(plan.redraft[0]).toMatchObject({ stage: 'documents', items: 1 });
    expect(plan.redraft[0].sections!.map((s) => [s.id, s.marked])).toEqual([['SEC-tech-spec-02', false]]);
    expect(plan.redraft[0].sections![0].causes.map((c) => c.id)).toEqual(['REQ-003']);
    expect(plan.docs.find((d) => d.type === 'tech-spec')!.redraft).toMatchObject({ stage: 'documents', items: ['SEC-tech-spec-02'] });
    let err: unknown;
    try { createRefresh(f.ctx, f.project.id, {}, author); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(RefreshError);
    expect((err as RefreshError).code).toBe('conflict');
    const batch = createRefresh(f.ctx, f.project.id, { skipRedraft: true, note: 'Member ID is 11 digits' }, author);
    expect(batch.note).toBe('Refresh: Member ID is 11 digits');
    const rtm = batch.documents.find((d) => d.type === 'rtm')!;
    expect([rtm.fromVersion, rtm.toVersion]).toEqual([1, 2]);
    const d = rtm.deltas.find((x) => (x.after ?? '').includes('REQ-003'))!;
    expect(d.kind).toBe('changed');
    expect(d.before).toMatch(/9 alphanumeric/);
    expect(d.after).toMatch(/11 digits/);
    expect(batch.unchanged.length).toBe(31 - batch.docs);
    expect(batch.unchanged).toContain('ceremonies');
    expect(getSnapshot(f.ctx, f.project.id, 'ceremonies', 2)).toBeUndefined();
    expect(getBatch(f.ctx, f.project.id, batch.id)?.documents).toHaveLength(batch.docs);
    expect(f.ctx.repo.listAudit({ projectId: f.project.id, action: 'documents.refresh' })[0].detail).toMatch(/without waiting for the re-draft/);
  });

  it('keeps a human edit: the new version saves what the live document shows', async () => {
    const f = fixture();
    createRefresh(f.ctx, f.project.id, {}, author);
    await tick();
    const g = loadGraph(f.ctx, f.project.id);
    const first = renderFromGraph(g, 'glossary').blocks.find((b) => b.t === 'p')!;
    putEdit(f.ctx, f.project.id, 'glossary', first.id, { text: 'Our shared words for the intake project.' }, author.id);
    f.ctx.repo.audit({ userId: author.id, userName: author.displayName, projectId: f.project.id, action: 'document.edit', target: `glossary:${first.id}` });
    await tick();
    const plan = refreshPlan(f.ctx, f.project.id);
    const gl = plan.docs.find((d) => d.type === 'glossary')!;
    expect(gl).toMatchObject({ status: 'changed', counts: { changed: 1, added: 0, removed: 0 } });
    expect(gl.causes.map((c) => c.text)).toContain('A person edited this text in the document');
    const batch = createRefresh(f.ctx, f.project.id, { docs: ['glossary'] }, author);
    expect(batch.docs).toBe(1);
    const saved = getSnapshot(f.ctx, f.project.id, 'glossary', 2)!;
    const b = saved.blocks.find((x) => x.id === first.id)!;
    expect(b.t === 'p' && b.text).toBe('Our shared words for the intake project.');
    expect((b as { edited?: boolean }).edited).toBe(true);
  });
});

describe('re-drafting the specification', () => {
  it('finds nothing to re-draft on an untouched project', () => {
    const f = fixture();
    expect(sectionsToRedraft(f.ctx, f.project.id, loadGraph(f.ctx, f.project.id))).toEqual([]);
  });

  it('an answered question puts the section whose requirement raised it out of date, and the documents that show it changed', async () => {
    const f = fixture();
    createRefresh(f.ctx, f.project.id, {}, author);
    await tick();
    const q = f.ctx.repo.node<QuestionData>(f.project.id, 'Q-01')!;
    f.ctx.repo.updateNode<QuestionData>(f.project.id, 'Q-01', { data: { ...q.data, answer: 'Reject the file when more than 5% of records fail.', answeredBy: 'Rae Reviewer', answeredAt: new Date().toISOString() } }, 'Rae Reviewer', { human: true });
    f.ctx.repo.audit({ userId: USERS.reviewer.id, userName: USERS.reviewer.displayName, projectId: f.project.id, action: 'question.answer', target: 'Q-01', detail: 'Answer saved (48 characters).' });
    await tick();
    const plan = refreshPlan(f.ctx, f.project.id);
    expect(plan.redraft[0].sections!.map((s) => s.id)).toEqual(['SEC-tech-spec-03']);
    expect(plan.redraft[0].sections![0].causes[0]).toMatchObject({ kind: 'answer', id: 'Q-01', by: 'Rae Reviewer' });
    const oq = plan.docs.find((d) => d.type === 'open-questions')!;
    expect(oq.status).toBe('changed');
    expect(oq.causes.some((c) => c.kind === 'answer' && c.id === 'Q-01')).toBe(true);
  });

  it('marks only the out-of-date sections stale with the cause; a stale-only run re-drafts just those, and an edited one gets a proposal', async () => {
    const f = fixture();
    const pid = f.project.id;
    createRefresh(f.ctx, pid, {}, author);
    // SEC-03 was edited by a person; then both its requirement REQ-008 and REQ-003 (behind SEC-02) change
    const s3 = f.ctx.repo.node<SectionData>(pid, 'SEC-tech-spec-03')!;
    f.ctx.repo.updateNode<SectionData>(pid, s3.id, { data: { ...s3.data, body: [...s3.data.body, { id: 'b3', t: 'p', text: 'Operations is told by e-mail.', refs: ['REQ-008'] }] } }, 'Arlo Author', { human: true });
    await tick();
    for (const id of ['REQ-003', 'REQ-008']) {
      const r = f.ctx.repo.node<RequirementData>(pid, id)!;
      editItem<RequirementData>(f, id, { data: { ...r.data, statement: `${r.data.statement} (revised)` } });
    }
    await tick();
    const revs = new Map(f.ctx.repo.nodes(pid, { kind: 'section' }).map((n) => [n.id, n.rev] as const));
    const { marked, plan } = markRedraft(f.ctx, pid, 'documents', author);
    expect(marked.sort()).toEqual(['SEC-tech-spec-02', 'SEC-tech-spec-03']);
    for (const n of f.ctx.repo.nodes(pid, { kind: 'section' })) {
      if (marked.includes(n.id)) { expect(n.status).toBe('stale'); expect(n.staleReason).toMatch(/changed after this section was drafted/); }
      else { expect(n.status).not.toBe('stale'); expect(n.rev).toBe(revs.get(n.id)); }
    }
    expect(f.ctx.repo.node(pid, 'SEC-tech-spec-02')!.staleReason).toMatch(/REQ-003/);
    expect(f.ctx.repo.stages(pid).find((s) => s.stage === 'documents')!.state).toBe('stale');
    expect(f.ctx.repo.listAudit({ projectId: pid, action: 'documents.redraft-mark' })[0].detail).toMatch(/SEC-tech-spec-02, SEC-tech-spec-03/);
    expect(plan.redraft[0].sections!.every((s) => s.marked)).toBe(true);
    expect(plan.redraft[0].sections!.find((s) => s.id === 'SEC-tech-spec-03')!.edited).toBe(true);
    expect(() => markRedraft(f.ctx, pid, 'documents', author)).toThrow(/nothing to mark/);
    expect(() => createRefresh(f.ctx, pid, {}, author)).toThrow(RefreshError);

    // the existing stage run, stale items only, with a fake provider: no model is called
    const sections = f.ctx.repo.nodes(pid, { kind: 'section' }).length;
    const before = new Map(f.ctx.repo.nodes(pid, { kind: 'section' }).map((n) => [n.id, n.rev] as const));
    const hub = fakeHub({ techspec: (req: { replay: { chunkKey: string } }) => ({ heading: req.replay.chunkKey === 'sec-5' ? 'Validation Rules' : 'Error Handling and Rejects', carried: 'changed', changeNote: 'Reworded after the requirement changed.', blocks: [{ kind: 'p', level: null, text: `Redrafted ${req.replay.chunkKey}: member ID is checked.`, ordered: null, items: null, columns: null, rows: null, tone: null, refs: ['REQ-003', 'REQ-008'], assumption: false }] }) });
    const run = runStage(f.ctx, hub, pid, 'documents', author.id, { onlyStale: true });
    expect((await waitForRun(run.id))!.status).toBe('succeeded');
    expect(f.ctx.repo.nodes(pid, { kind: 'section' })).toHaveLength(sections);
    const s2 = f.ctx.repo.node<SectionData>(pid, 'SEC-tech-spec-02')!;
    expect(s2.status).toBe('draft');
    expect(s2.data.body.map((b) => (b.t === 'p' ? b.text : ''))).toEqual(['Redrafted sec-5: member ID is checked.']);
    const s3After = f.ctx.repo.node<SectionData>(pid, 'SEC-tech-spec-03')!;
    expect(s3After.data.body).toHaveLength(3); // the person's text is kept
    expect(listProposals(f.ctx, pid).some((p) => p.nodeId === 'SEC-tech-spec-03')).toBe(true);
    for (const [id, rev] of before) if (!marked.includes(id)) expect(f.ctx.repo.node(pid, id)!.rev).toBe(rev);

    // re-drafted, waiting for approval: still held; approved: the refresh goes ahead and shows the new text
    await tick();
    const waiting = refreshPlan(f.ctx, pid);
    expect(waiting.redraft[0]).toMatchObject({ stage: 'documents', awaitingApproval: true });
    expect(waiting.redraft[0].sections).toEqual([]);
    expect(() => createRefresh(f.ctx, pid, {}, author)).toThrow(/waiting for approval/);
    approveStage(f.ctx, pid, 'documents', author.id);
    await tick();
    const ready = refreshPlan(f.ctx, pid);
    expect(ready.redraft).toEqual([]);
    const batch = createRefresh(f.ctx, pid, {}, author);
    const spec = batch.documents.find((d) => d.type === 'tech-spec')!;
    expect(spec.deltas.some((d) => (d.after ?? '').includes('Redrafted sec-5'))).toBe(true);
  });
});

describe('new inputs', () => {
  it('lists meeting notes uploaded after the Quality gate was approved, with the advice to reopen it', async () => {
    const f = fixture();
    const pid = f.project.id;
    expect(refreshPlan(f.ctx, pid).newInputs).toEqual([]);
    const doc: SourceDoc = { id: 'doc_notes', projectId: pid, name: 'design-review-notes.md', docType: 'meeting-notes', docTypeConfidence: 0.9, format: 'md', currentVersion: 1, createdAt: new Date().toISOString(), primary: false };
    const v: SourceDocVersion = { id: 'doc_notesv1', docId: doc.id, version: 1, fileName: doc.name, sha256: 'x', bytes: 10, uploadedBy: author.id, uploadedAt: new Date().toISOString(), outline: [], sentenceCount: 0, scrub: { findings: [], counts: {}, scrubbedAt: new Date().toISOString() } as unknown as SourceDocVersion['scrub'], parseWarnings: [] };
    f.ctx.repo.saveDoc(doc);
    f.ctx.repo.saveDocVersion(v, [], '');
    const plan = refreshPlan(f.ctx, pid);
    expect(plan.newInputs).toHaveLength(1);
    expect(plan.newInputs[0]).toMatchObject({ kind: 'new-input', id: 'doc_notes', by: 'Arlo Author' });
    expect(plan.newInputs[0].text).toMatch(/Meeting notes \(design-review-notes\.md\).*Reopen and run the Quality gate, then refresh\./);
    expect(plan.summary).toMatch(/1 new input is waiting for the Quality gate/);
  });
});
