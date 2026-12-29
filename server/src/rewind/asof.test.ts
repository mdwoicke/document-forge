// The as-of rebuild, the stage replay and the stops of the slider, on small hand-made rows.
import { describe, expect, it } from 'vitest';
import { buildLives, itemAt, itemNow, linksAt, liveAt, removedAt, type EdgeEvent, type HistoryRow, type Item, type TombstoneRow } from './asof.ts';
import { changesBetween, fieldsOf, plain, revisionWords } from './fields.ts';
import { buildMoments } from './moments.ts';
import { stagesAt, type AuditRow, type RunRow } from './stages.ts';

const T = (min: number, ms = 0) => new Date(Date.UTC(2026, 11, 14, 10, min, 0, ms)).toISOString();
const mk = (id: string, created: string, rev: number, title: string, extra: Partial<Item> = {}): Item => ({
  id, projectId: 'p', kind: 'requirement', title, data: { statement: title }, status: 'draft', origin: 'generated', confidence: 'medium', assumption: false,
  citations: [], humanEdited: false, stage: 'understand', createdAt: created, updatedAt: created, updatedBy: 'u1', rev, ...extra,
});
const was = (item: Item, at: string): HistoryRow => ({ id: item.id, rev: item.rev, at, by: 'u1', item });

describe('an item as of a moment', () => {
  const [l] = buildLives([mk('REQ-001', T(1), 4, 'Fourth')], [was(mk('REQ-001', T(1), 3, 'Third'), T(5)), was(mk('REQ-001', T(1), 1, 'First'), T(3)), was(mk('REQ-001', T(1), 2, 'Second'), T(5))]);
  it('is the lowest revision kept after the moment, and today\'s row when there is none', () => {
    expect(itemAt(l, T(0))).toBeUndefined();
    expect(itemAt(l, T(1))?.title).toBe('First');
    expect(itemAt(l, T(2))?.title).toBe('First');
    // a change made at the very moment is included; two changes at one instant are told apart by revision
    expect(itemAt(l, T(3))?.title).toBe('Second');
    expect(itemAt(l, T(5))?.title).toBe('Fourth');
    expect(itemNow(l)?.title).toBe('Fourth');
  });

  it('keeps the holders of a reused number apart', () => {
    const lives = buildLives([mk('REQ-001', T(9), 2, 'New holder, now')], [was(mk('REQ-001', T(9), 1, 'New holder'), T(10)), was(mk('REQ-001', T(1), 2, 'Old holder'), T(4))]);
    expect(lives).toHaveLength(2);
    const at = (t: string) => lives.map((x) => itemAt(x, t)?.title).filter(Boolean);
    expect(at(T(2))).toEqual(['Old holder']);
    expect(at(T(6))).toEqual([]);
    expect(at(T(9))).toEqual(['New holder']);
    expect(at(T(11))).toEqual(['New holder, now']);
  });

  it('treats a history row with no item as an item removed at an unknown time', () => {
    const [o] = buildLives([], [was(mk('STO-009', T(1), 1, 'Gone'), T(4))]);
    expect(o.lastSeen).toBe(T(4));
    expect(itemAt(o, T(3))?.title).toBe('Gone');
    expect(itemAt(o, T(4))).toBeUndefined();
    expect(itemNow(o)).toBeUndefined();
    expect(removedAt(o)).toBeUndefined();
  });

  it('uses a tombstone for a recorded removal, with its own revisions rather than the overwritten ones', () => {
    const old1 = mk('REQ-001', T(1), 1, 'Old, first'); const old2 = mk('REQ-001', T(1), 2, 'Old, second');
    const tomb: TombstoneRow = { id: 'REQ-001', createdAt: T(1), deletedAt: T(6), item: old2, revisions: [{ rev: 1, at: T(3), by: 'u1', snapshot: old1 }] };
    // revision 1 in the history now belongs to the new holder
    const lives = buildLives([mk('REQ-001', T(7), 2, 'New, now')], [was(mk('REQ-001', T(7), 1, 'New, first'), T(8))], [tomb]);
    const at = (t: string) => lives.map((x) => itemAt(x, t)?.title).filter(Boolean);
    expect([T(2), T(3), T(5), T(6), T(7), T(8)].map(at)).toEqual([['Old, first'], ['Old, second'], ['Old, second'], [], ['New, first'], ['New, now']]);
    expect(removedAt(lives.find((x) => x.endedAt)!)).toBe(T(6));
  });

  it('leaves out an item a person removed, and knows when', () => {
    const [x] = buildLives([mk('REQ-002', T(1), 2, 'Kept out', { status: 'retired' })], [was(mk('REQ-002', T(1), 1, 'Kept out'), T(4))]);
    expect(liveAt(x, T(3))?.id).toBe('REQ-002');
    expect(liveAt(x, T(5))).toBeUndefined();
    expect(removedAt(x)).toBe(T(4));
  });
});

describe('links as of a moment', () => {
  it('brings back a link recorded as removed later, and leaves out one not made yet', () => {
    const e = (id: string, createdAt: string) => ({ id, from: 'A', to: 'B', type: 'derives', createdAt });
    const events: EdgeEvent[] = [{ ...e('e2', T(2)), op: 'add', at: T(2) }, { ...e('e2', T(2)), op: 'remove', at: T(5) }];
    const at = (t: string) => linksAt([e('e1', T(1)), e('e3', T(6))], events, t).map((x) => x.id);
    expect([T(1), T(3), T(5), T(6)].map(at)).toEqual([['e1'], ['e1', 'e2'], ['e1'], ['e1', 'e3']]);
  });
});

describe('what changed, in plain words', () => {
  const a = mk('REQ-001', T(1), 1, 'Send daily', { data: { statement: 'Send daily', priority: 'must' }, citations: [{ sentenceId: 'v1:3', quote: 'Send it daily.' }] });
  const b = mk('REQ-001', T(1), 2, 'Send hourly', { data: { statement: 'Send hourly', priority: 'must' }, status: 'approved', citations: [{ sentenceId: 'v2:4', quote: 'Send it daily.' }] });
  it('names the changed fields and ignores moved sentence ids', () => {
    expect(changesBetween(a, b)).toEqual(['Title', 'Status', 'Statement']);
    expect(revisionWords(a, b)).toContain('Status: draft to approved');
    expect(changesBetween(a, { ...a, rev: 2, citations: b.citations })).toEqual([]);
    const f = fieldsOf(a, b, (x) => x);
    expect(f.filter((x) => x.changed).map((x) => x.label)).toEqual(['Title', 'Status', 'Statement']);
    expect(f.find((x) => x.label === 'Priority')).toEqual({ label: 'Priority', then: 'must', now: 'must', changed: false });
    expect(fieldsOf(a, undefined, (x) => x).every((x) => !x.changed && x.now === undefined)).toBe(true);
  });
  it('writes lists and nested values out', () => {
    expect(plain([{ given: 'a file', when: 'it arrives', then: 'it is read' }], 'acceptance')).toBe('Given a file, when it arrives, then it is read');
    expect(plain({ points: 1, reasoning: 'Small.' }, 'estimate')).toBe('1 point. Small.');
    expect(plain('u1', 'answeredBy', () => 'Dana')).toBe('Dana');
  });
});

const au = (at: string, action: string, target?: string, detail?: string): AuditRow => ({ at, userId: 'u1', userName: 'admin', action, ...(target ? { target } : {}), ...(detail ? { detail } : {}) });
const name = (x: string) => (x === 'u1' ? 'Admin' : x);

describe('the stage replay', () => {
  const trail = [
    au(T(1), 'intake.upload', 'd1', 'BRD.docx (version 1, docx, 5 bytes) read as brd'), au(T(2), 'stage.approve', 'intake'), au(T(3), 'stage.run.start', 'understand'),
    au(T(4), 'stage.run', 'understand', 'Done: 3 created, 0 updated, 0 removed, 1 flagged as assumptions.'), au(T(5), 'stage.approve', 'understand'), au(T(6), 'stage.run.start', 'quality'),
  ];
  const at = (t: string, today: { stage: 'quality'; state: 'running' | 'error' }[] = [{ stage: 'quality', state: 'running' }], runs: RunRow[] = []) =>
    stagesAt(trail, runs, today, T(0), t, name).slice(0, 4).map((s) => s.state);
  it('walks the stages the way the pipeline did', () => {
    expect(at(T(0))).toEqual(['ready', 'locked', 'locked', 'locked']);
    expect(at(T(1))).toEqual(['awaiting-approval', 'locked', 'locked', 'locked']);
    expect(at(T(3))).toEqual(['approved', 'running', 'locked', 'locked']);
    expect(at(T(4))).toEqual(['approved', 'awaiting-approval', 'locked', 'locked']);
    expect(at(T(6))).toEqual(['approved', 'approved', 'running', 'locked']);
    expect(stagesAt(trail, [], [], T(0), T(5), name)[1]).toMatchObject({ approvedBy: 'Admin', approvedAt: T(5) });
  });
  it('says unknown, from the last recorded move on, when the replay does not end where the project stands', () => {
    expect(at(T(5), [{ stage: 'quality', state: 'error' }])[2]).toBe('ready');
    expect(at(T(7), [{ stage: 'quality', state: 'error' }])[2]).toBe('unknown');
    // unless the run itself says when it was closed
    const run: RunRow = { id: 'r', stage: 'quality', status: 'failed', startedAt: T(6), endedAt: T(8) };
    expect(at(T(7), [{ stage: 'quality', state: 'error' }], [run])[2]).toBe('running');
    expect(at(T(8), [{ stage: 'quality', state: 'error' }], [run])[2]).toBe('error');
  });
  it('reads which stages a ripple made stale, and says unknown when it cannot', () => {
    const run = (detail: string) => stagesAt([...trail.slice(0, 5), au(T(7), 'ripple.approve', 'rip', detail)], [], [], T(0), T(8), name).map((s) => s.state).slice(0, 3);
    expect(run('4 item(s) marked stale; stages: understand, quality.')).toEqual(['approved', 'stale', 'ready']);
    expect(run('')).toEqual(['approved', 'unknown', 'ready']);
  });
});

describe('the stops of the slider', () => {
  const lives = buildLives([mk('REQ-001', T(4), 2, 'A', { status: 'approved' }), mk('REQ-002', T(4), 1, 'B'), mk('REQ-003', T(30), 1, 'C')], [was(mk('REQ-001', T(4), 1, 'A'), T(5))]);
  const audit = [
    au(T(1), 'intake.upload', 'd1', 'BRD.docx (version 1, docx, 5 bytes) read as brd'), au(T(1, 40), 'intake.upload', 'd2', 'notes.md (version 1, md, 5 bytes) read as meeting-notes'),
    au(T(2), 'document.export', 'x'), au(T(3), 'stage.run.start', 'understand'), au(T(4, 5), 'stage.run', 'understand', 'Done: 2 created, 0 updated, 0 removed, 0 flagged as assumptions.'),
    au(T(5, 5), 'stage.approve', 'understand'), au(T(20), 'question.answer', 'Q-001'), au(T(21), 'question.answer', 'Q-002'), au(T(22), 'node.edit', 'REQ-001'),
  ];
  const ms = buildMoments({ project: { name: 'P', createdAt: T(0), createdBy: 'u1' }, audit, runs: [], lives, name, now: T(59) });
  it('merges bursts, leaves noise out and ends at Now', () => {
    expect(ms.map((m) => [m.kind, m.title])).toEqual([
      ['other', 'The project was created'], ['upload', '2 source documents were uploaded'], ['run', 'Understand finished: 2 requirements drafted'], ['approval', 'Understand approved by Admin'],
      ['edit', 'Admin answered 2 questions and changed an item'], ['edit', '1 item was added'], ['now', 'Now'],
    ]);
    expect(ms[1].lines).toEqual(['BRD.docx', 'notes.md']);
    expect(ms[2]).toMatchObject({ from: T(3), at: T(4, 5), added: 2, changed: 0, total: 2, addedKinds: { requirement: 2 } });
    expect(ms[3]).toMatchObject({ added: 0, changed: 1, total: 2 });
    expect(ms.at(-1)).toMatchObject({ total: 3 });
  });
  it('gives every stop its own time, oldest first', () => {
    const times = ms.map((m) => m.at);
    expect([...new Set(times)].sort()).toEqual(times);
  });
});
