// Review gates worked out on the shared synthetic project: rows, dates, request lines, decisions tied to the text, and
// the rule that a placeholder lead time is called a placeholder in every output.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addRequirement, addStory, linksFixture, retire, type LinksFixture } from '../tracelinks/fixture.ts';
import type { BacklogData, User } from '../../../shared/types.ts';
import { headerText, hiddenText, leadText, lineText, recheckText, requestByText, summaryText, type GatesReport, type GateTypeId } from '../../../shared/gates.ts';
import { buildGates, loadGates } from './report.ts';
import { GATE_CSV_HEADERS, gatesCsv } from './export.ts';
import { gateTypes, saveDecision, saveEnabled, saveLeadTime } from './store.ts';

let fx: LinksFixture;
// the first read makes the tables and the six types, as opening the page does
beforeEach(() => { fx = linksFixture(); gateTypes(fx.ctx.db, fx.pid); });
afterEach(() => fx.close());

const USER = { id: 'u-1', username: 'robin', displayName: 'Robin Quillfeather', role: 'reviewer' } as User;
const TODAY = '2026-12-01';
const report = (today = TODAY): GatesReport => buildGates(loadGates(fx.ctx, fx.pid), today);
const row = (r: GatesReport, typeId: GateTypeId, itemId: string) => r.rows.find((x) => x.typeId === typeId && x.itemId === itemId);
const decide = (typeId: GateTypeId, itemId: string, state: 'confirmed' | 'dismissed', o: { origin?: 'rules' | 'person'; reason?: string } = {}) =>
  saveDecision(fx.ctx.db, fx.pid, { itemId, typeId, state, origin: o.origin ?? 'rules', textHash: loadGates(fx.ctx, fx.pid).hashes.get(itemId)!, ...(o.reason ? { reason: o.reason } : {}) }, USER);
const setText = (id: string, description: string) => {
  const n = fx.ctx.repo.node<BacklogData>(fx.pid, id)!;
  fx.ctx.repo.updateNode<BacklogData>(fx.pid, id, { data: { ...n.data, description } }, 'u-fixture');
};

describe('rows', () => {
  it('flags a story on its own words and on the words of the requirement it builds', () => {
    const r = row(report(), 'security', 'STO-002')!;
    expect(r).toMatchObject({ kind: 'story', state: 'suggested', origin: 'rules', requirements: ['REQ-003'], leadConfirmed: false });
    expect([...new Set(r.hits.map((h) => h.itemId))]).toEqual(['STO-002', 'REQ-003']);
    expect(r.hits[0]).toMatchObject({ field: 'title', quote: 'Encrypt resident data' });
    expect(row(report(), 'privacy', 'STO-002')!.hits.every((h) => h.itemId === 'REQ-003')).toBe(true);
  });
  it('reaches a story through its feature, and never flags an item with no words', () => {
    const r = report();
    expect(row(r, 'compliance', 'STO-005')!.hits[0].quote).toContain('audit log');
    expect(row(r, 'database', 'STO-005')).toBeDefined();
    expect(r.rows.some((x) => x.itemId === 'STO-006')).toBe(false);
    for (const x of r.rows) expect(x.hits.length).toBeGreaterThan(0);
  });
  it('gives a requirement with no story its own row, with no date, and an obligation on another party a reason', () => {
    const r = row(report(), 'vendor', 'REQ-008')!;
    expect(r).toMatchObject({ kind: 'requirement', timing: 'no-date', noDate: 'No story yet, so no sprint and no date' });
    expect(r.requestBy).toBeUndefined();
    expect(r.hits).toEqual([{ itemId: 'REQ-008', field: 'group', quote: 'REQ-008 is an obligation on another party.', marks: [] }]);
  });
  it('leaves out the Won\'t-haves, retired items and sub-tasks', () => {
    addRequirement(fx, 'REQ-020', 'The hub shall encrypt photos.', { priority: 'wont' });
    addStory(fx, 'STO-020', 'Encrypt photos', { points: 1, reqs: ['REQ-020'] });
    addStory(fx, 'STO-021', 'Encrypt videos', { points: 1 });
    addStory(fx, 'STO-022', 'Encrypt sounds', { points: 1 });
    addStory(fx, 'SUB-020', 'Encrypt letters', { level: 4, parent: 'STO-021' });
    retire(fx, 'STO-022');
    const ids = report().rows.filter((x) => x.typeId === 'security').map((x) => x.itemId);
    expect(ids).toContain('STO-021');
    for (const id of ['REQ-020', 'STO-020', 'STO-022', 'SUB-020']) expect(ids).not.toContain(id);
  });
  it('says there is no date for a story outside the sprints', () => {
    addStory(fx, 'STO-030', 'Retire the old database', { points: 1 });
    addStory(fx, 'STO-031', 'Tune the database', {});
    const r = report();
    expect(row(r, 'database', 'STO-030')).toMatchObject({ timing: 'no-date', noDate: 'Planned after go-live, not in a sprint, so no date' });
    expect(row(r, 'database', 'STO-031')).toMatchObject({ timing: 'no-date', noDate: 'Not in a sprint, so no date' });
  });
});

describe('dates and request lines', () => {
  it('counts back from the planned sprint start, and answers to the today it is given', () => {
    const r = row(report(), 'security', 'STO-002')!;
    expect(r.sprint).toEqual({ number: 1, start: '2027-01-04' });
    expect(r.requestBy).toBe('2026-12-10');
    expect(r.timing).toBe('due-soon');
    expect(row(report('2026-12-11'), 'security', 'STO-002')!.timing).toBe('overdue');
    expect(row(report('2026-10-01'), 'security', 'STO-002')!.timing).toBe('later');
    saveLeadTime(fx.ctx.db, fx.pid, 'security', 0, 'author');
    expect(row(report(), 'security', 'STO-002')!.requestBy).toBe('2027-01-04');
  });
  it('never counts a suggestion as a request', () => {
    const before = report();
    expect(before.counts).toMatchObject({ requests: 0, overdue: 0, dueSoon: 0, later: 0, noDate: 0, fromPlaceholder: 0 });
    expect(before.counts.suggested).toBe(before.rows.length);
    expect(headerText(before.counts)).toBe('No review requests are confirmed yet.');
    decide('security', 'STO-002', 'confirmed');
    const after = report();
    expect(after.counts).toMatchObject({ requests: 1, dueSoon: 1, confirmed: 1, fromPlaceholder: 1, suggested: before.rows.length - 1 });
    expect(after.lines.find((l) => l.typeId === 'privacy')).toMatchObject({ confirmed: [], suggested: ['STO-002'] });
  });
  it('a dismissed row makes no line', () => {
    decide('security', 'STO-002', 'dismissed', { reason: 'Covered last year' });
    const r = report();
    expect(r.lines.some((l) => l.typeId === 'security')).toBe(false);
    expect(row(r, 'security', 'STO-002')).toMatchObject({ state: 'dismissed', reason: 'Covered last year', decidedRole: 'reviewer' });
  });
});

describe('a decision is tied to the words it was made on', () => {
  it('goes back to suggested when the story text changes, and keeps the old decision as a note', () => {
    decide('security', 'STO-002', 'confirmed');
    expect(row(report(), 'security', 'STO-002')!.state).toBe('confirmed');
    setText('STO-002', 'Encrypt resident data and the photo store.');
    const r = row(report(), 'security', 'STO-002')!;
    expect(r).toMatchObject({ state: 'suggested', changed: true });
    expect(r.note).toMatch(/^The text changed after this was decided\. Check it again\. It was confirmed by a reviewer on /);
    expect(r.decidedRole).toBeUndefined();
    expect(report().counts).toMatchObject({ requests: 0, recheck: 1 });
    const say = '1 confirmed review needs checking again because its text changed.';
    expect(recheckText(report().counts)).toBe(say);
    expect(summaryText(report())).toContain(say);
    // deciding again settles it; a dismissal that changed is not a lost request
    decide('security', 'STO-002', 'dismissed', { reason: 'no' });
    expect(report().counts.recheck).toBe(0);
    setText('STO-002', 'Encrypt it all.');
    expect(row(report(), 'security', 'STO-002')).toMatchObject({ changed: true, was: 'dismissed' });
    expect(report().counts.recheck).toBe(0);
  });
  it('also when the requirement behind it changes, and not when only the spacing does', () => {
    decide('security', 'STO-002', 'confirmed');
    setText('STO-002', '  Encrypt   resident data. ');
    expect(row(report(), 'security', 'STO-002')!.state).toBe('confirmed');
    const q = fx.ctx.repo.node(fx.pid, 'REQ-003')!;
    fx.ctx.repo.updateNode(fx.pid, 'REQ-003', { data: { ...(q.data as object), statement: 'The locker hub shall encrypt everything.' } }, 'u-fixture');
    expect(row(report(), 'security', 'STO-002')!.state).toBe('suggested');
  });
  it('a review added by a person stays until the text changes, then asks again', () => {
    decide('legal', 'STO-006', 'confirmed', { origin: 'person', reason: 'The landlord must agree' });
    expect(row(report(), 'legal', 'STO-006')).toMatchObject({ state: 'confirmed', origin: 'person', hits: [], reason: 'The landlord must agree' });
    setText('STO-006', 'Show holiday hours.');
    const r = row(report(), 'legal', 'STO-006')!;
    expect(r.state).toBe('suggested');
    expect(r.note).toContain('None of the review words are in the text now.');
  });
  it('drops a dismissal whose words have gone', () => {
    decide('legal', 'STO-006', 'dismissed', { reason: 'no' });
    setText('STO-006', 'Show holiday hours.');
    expect(row(report(), 'legal', 'STO-006')).toBeUndefined();
  });
  it('tells the first story of a requirement that was decided before it had one', () => {
    decide('vendor', 'REQ-008', 'confirmed');
    addStory(fx, 'STO-040', 'Read the delivery manifest', { points: 1, reqs: ['REQ-008'] });
    const r = report();
    expect(row(r, 'vendor', 'REQ-008')).toBeUndefined();
    expect(row(r, 'vendor', 'STO-040')).toMatchObject({ state: 'suggested' });
    expect(row(r, 'vendor', 'STO-040')!.note).toMatch(/^REQ-008 was confirmed for this review by a reviewer on .*before it had a story/);
  });
});

describe('review types', () => {
  it('start with the same placeholder and are created once', () => {
    const t = gateTypes(fx.ctx.db, fx.pid);
    expect(t).toHaveLength(6);
    for (const x of t) expect(x).toMatchObject({ leadDays: 10, leadConfirmed: false, enabled: true });
    gateTypes(fx.ctx.db, fx.pid);
    expect(fx.ctx.db.prepare('select count(*) n from gate_types').get()).toEqual({ n: 6 });
  });
  it('switched off hides the rows and keeps the decisions', () => {
    decide('security', 'STO-002', 'confirmed');
    saveEnabled(fx.ctx.db, fx.pid, 'security', false);
    expect(report().rows.some((x) => x.typeId === 'security')).toBe(false);
    expect(report().counts).toMatchObject({ requests: 0, placeholderTypes: 5 });
    const off = report();
    const say = 'Security review is switched off for this project. 1 confirmed item is hidden.';
    expect(off.hidden).toEqual([{ typeId: 'security', typeName: 'Security review', confirmed: 1, recheck: 0 }]);
    expect(hiddenText(off.hidden[0])).toBe(say);
    expect(headerText(off.counts)).toBe('No review requests are confirmed right now.');
    expect(summaryText(off)).toContain(say);
    const first = gatesCsv(off).slice(1).split('\r\n')[1].slice(1, -1).split('","');
    expect(first).toHaveLength(GATE_CSV_HEADERS.length);
    expect([first[0], first[GATE_CSV_HEADERS.indexOf('State')], first[GATE_CSV_HEADERS.indexOf('Note')]]).toEqual(['Security review', 'Switched off', say]);
    // a confirmed item whose text changes while its review is off is still told about
    setText('STO-002', 'Encrypt everything.');
    expect(hiddenText(report().hidden[0])).toBe('Security review is switched off for this project. 1 item confirmed before its text changed is hidden.');
    decide('security', 'STO-002', 'confirmed');
    saveEnabled(fx.ctx.db, fx.pid, 'security', true);
    expect(report().hidden).toEqual([]);
    expect(row(report(), 'security', 'STO-002')!.state).toBe('confirmed');
  });
});

describe('the word placeholder travels with the number and every date', () => {
  const csvRows = (r: GatesReport) => gatesCsv(r).slice(1).trimEnd().split('\r\n').slice(1);
  const cell = (line: string, h: string) => line.slice(1, -1).split('","')[GATE_CSV_HEADERS.indexOf(h)];
  beforeEach(() => decide('security', 'STO-002', 'confirmed'));

  it('on the screen: the lead time, the row, the request line and the header', () => {
    for (const today of ['2026-10-01', TODAY, '2027-06-01']) {
      const r = report(today);
      expect(leadText(r.types[0])).toBe('10 working days, placeholder, not confirmed');
      for (const x of r.rows) if (x.requestBy) expect(requestByText(x)).toContain('placeholder');
      for (const l of r.lines) if (l.requestBy) expect(lineText(l)).toContain('placeholder');
    }
    expect(requestByText(row(report(), 'security', 'STO-002')!)).toBe('Request by 10 Dec 2026, from a placeholder lead time');
    expect(requestByText(row(report('2026-12-11'), 'security', 'STO-002')!)).toBe('The request date has passed: 10 Dec 2026, from a placeholder lead time');
    expect(requestByText(row(report(), 'privacy', 'STO-002')!)).toBe('Provisional request date 10 Dec 2026, from a placeholder lead time');
    expect(headerText(report().counts)).toBe('1 request is due in the next 10 working days. This date comes from a placeholder lead time.');
    expect(headerText(report('2026-12-11').counts)).toBe('1 request date has passed. This date comes from a placeholder lead time.');
  });
  it('in the CSV: in the cell itself, for the number and the date', () => {
    const lines = csvRows(report());
    expect(lines).toHaveLength(report().rows.length);
    for (const l of lines) {
      expect(cell(l, 'Lead time (working days)')).toBe('10 (placeholder)');
      expect(cell(l, 'Lead time confirmed')).toBe('No, placeholder');
      const by = cell(l, 'Request by');
      if (/\d{4}-\d\d-\d\d/.test(by)) expect(by).toContain('(placeholder)');
    }
    expect(lines.some((l) => cell(l, 'Request by') === '2026-12-10 (placeholder) (provisional)')).toBe(true);
  });
  it('in the copied summary: on every line with a date and on every lead time', () => {
    const text = summaryText(report());
    const used = text.slice(text.indexOf('Lead times used')).split('\n').filter((l) => l.startsWith('- '));
    expect(used).toHaveLength(6);
    for (const l of used) expect(l).toContain('placeholder');
    const req = text.split('\n').filter((l) => l.includes('send the request by'));
    expect(req).toHaveLength(1);
    expect(req[0]).toContain('10 Dec 2026, from a placeholder lead time');
    expect(text).toContain('Suggested, not confirmed and not counted');
  });
  it('is gone everywhere once every lead time is saved, even at the same number', () => {
    for (const t of gateTypes(fx.ctx.db, fx.pid)) saveLeadTime(fx.ctx.db, fx.pid, t.id, 10, 'author');
    const r = report();
    expect(r.types[0]).toMatchObject({ leadDays: 10, leadConfirmed: true, leadSetByRole: 'author' });
    expect(JSON.stringify([gatesCsv(r), summaryText(r), headerText(r.counts), r.types.map(leadText), r.rows.map(requestByText), r.lines.map((l) => lineText(l))])).not.toMatch(/placeholder/i);
    expect(r.counts.placeholderTypes).toBe(0);
  });
  it('stays for the types nobody has saved', () => {
    saveLeadTime(fx.ctx.db, fx.pid, 'security', 15, 'author');
    const r = report();
    expect(lineText(r.lines.find((l) => l.typeId === 'security')!)).not.toContain('placeholder');
    expect(lineText(r.lines.find((l) => l.typeId === 'privacy')!)).toContain('placeholder');
  });
});

it('the report, the CSV and the summary hold the role that decided and never the name', () => {
  decide('security', 'STO-002', 'confirmed');
  const r = report();
  const out = JSON.stringify(r) + gatesCsv(r) + summaryText(r);
  expect(out).toContain('reviewer');
  expect(out).not.toMatch(/Quillfeather|robin|u-1"/);
});

it('a cell that a spreadsheet would run as a formula is made plain text', () => {
  addStory(fx, 'STO-050', '=HYPERLINK("http://x") password', { points: 1 });
  expect(gatesCsv(report())).toContain(`"'=HYPERLINK(""http://x"") password"`);
});

it('works on a project with nothing in it', () => {
  const p = fx.ctx.repo.createProject({ name: 'Empty Orchard', key: 'ORCH' }, 'u-fixture');
  const r = buildGates(loadGates(fx.ctx, p.id), TODAY);
  expect(r).toMatchObject({ rows: [], lines: [], items: [] });
  expect(gatesCsv(r).trimEnd().split('\r\n')).toHaveLength(1);
});
