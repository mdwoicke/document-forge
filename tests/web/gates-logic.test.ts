// Pure helpers behind Plan > Review gates: filters and groups, the bold words in a quote, who decided in words, the
// typed lead time, and the words for a request line.
import { describe, expect, it } from 'vitest';
import { gateCounts, gateLines, headerText, hiddenText, lineText, recheckText, waitingText, type GateRow, type GatesReport, type GateType, type GateTypeId } from '../../shared/gates.ts';
import { bulkRows, decidedText, findItem, groupCounts, groups, hitLabel, leadSetText, parseLead, quoteParts } from '../../web/src/screens/plan/gates-logic.ts';

const type = (id: GateTypeId, extra: Partial<GateType> = {}): GateType => ({ id, name: `${id[0].toUpperCase()}${id.slice(1)} review`, leadDays: 10, leadConfirmed: false, enabled: true, ...extra });
const row = (itemId: string, extra: Partial<GateRow> = {}): GateRow => ({
  typeId: 'security', itemId, kind: 'story', title: itemId, requirements: [], hits: [], state: 'suggested', origin: 'rules', textHash: `h-${itemId}`,
  sprint: { number: 3, start: '2027-01-18' }, requestBy: '2027-01-04', timing: 'later', leadConfirmed: false, ...extra,
});
function report(rows: GateRow[], types = [type('security'), type('legal')]): GatesReport {
  const lines = gateLines(types, rows);
  return { projectKey: 'K', projectName: 'P', today: '2026-12-01', types, rows, lines, counts: gateCounts(types, rows, lines), hidden: [], items: rows.map((r) => ({ id: r.itemId, title: r.title, kind: r.kind })), notes: [] };
}

describe('groups', () => {
  const r = report([
    row('STO-9', { sprint: undefined, requestBy: undefined, timing: 'no-date', noDate: 'Not in a sprint, so no date' }),
    row('STO-1', { state: 'confirmed' }), row('STO-2'), row('STO-3', { sprint: { number: 1, start: '2026-12-21' }, requestBy: '2026-12-07' }), row('STO-4', { state: 'dismissed' }),
  ]);
  it('puts lines in sprint order, undated last, with their rows, and dismissed rows apart', () => {
    const [g, legal] = groups(r, 'all', 'all');
    expect(g.lines.map((l) => [l.line.sprint?.number, l.rows.map((x) => x.itemId)])).toEqual([[1, ['STO-3']], [3, ['STO-1', 'STO-2']], [undefined, ['STO-9']]]);
    expect(g.dismissed.map((x) => x.itemId)).toEqual(['STO-4']);
    expect(groupCounts(g.counts)).toBe('1 confirmed, 3 suggested, 1 dismissed');
    expect(groupCounts(legal.counts)).toBe('Nothing found');
  });
  it('filters by type and state, keeps the counts of the whole type, and hides a type that is off', () => {
    const [g, ...rest] = groups(r, 'all', 'confirmed');
    expect(rest).toEqual([]);
    expect(g.lines.flatMap((l) => l.rows.map((x) => x.itemId))).toEqual(['STO-1']);
    expect(g.counts.suggested).toBe(3);
    expect(groups(r, 'legal', 'all').map((x) => x.type.id)).toEqual(['legal']);
    expect(groups({ ...r, types: [type('security', { enabled: false })] }, 'all', 'all')).toEqual([]);
  });
  it('finds what was confirmed before its text changed', () => {
    const c = report([row('A', { changed: true, was: 'confirmed' }), row('B', { changed: true, was: 'dismissed' }), row('C')]);
    expect(c.counts.recheck).toBe(1);
    expect(groups(c, 'all', 'recheck').flatMap((g) => g.lines.flatMap((l) => l.rows.map((x) => x.itemId)))).toEqual(['A']);
  });
  it('confirms in one go only what is suggested and has not changed since a decision', () => {
    expect(bulkRows(report([row('A'), row('B', { changed: true }), row('C', { state: 'confirmed' }), row('D', { typeId: 'legal' })]), 'security')).toEqual([{ itemId: 'A', textHash: 'h-A' }]);
  });
});

describe('words', () => {
  it('splits a quote around the words that raised it', () => {
    const quote = 'Data is encrypted at rest';
    expect(quoteParts({ itemId: 'X', field: 'title', quote, marks: [{ at: 18, length: 7, phrase: 'at rest' }, { at: 8, length: 9, phrase: 'encrypt' }] }))
      .toEqual([{ text: 'Data is ', strong: false }, { text: 'encrypted', strong: true }, { text: ' ', strong: false }, { text: 'at rest', strong: true }]);
    expect(hitLabel({ itemId: 'STO-1', field: 'acceptance', quote, marks: [] })).toBe('STO-1, acceptance criteria');
  });
  it('names the role and the date of a decision', () => {
    const at = { decidedAt: '2026-12-19T10:00:00.000Z' };
    expect(decidedText(row('A', { state: 'confirmed', decidedRole: 'reviewer', ...at }))).toBe('Confirmed by a reviewer on 19 Dec 2026');
    expect(decidedText(row('A', { state: 'confirmed', origin: 'person', decidedRole: 'author', ...at }))).toBe('Added by an author on 19 Dec 2026');
    expect(decidedText(row('A'))).toBe('');
    expect(leadSetText(type('legal'))).toBe('Placeholder, not confirmed');
    expect(leadSetText(type('legal', { leadConfirmed: true, leadSetByRole: 'admin', leadSetAt: at.decidedAt }))).toBe('Set by an admin on 19 Dec 2026');
  });
  it('writes a request line for confirmed and for suggested items', () => {
    const line = (rows: GateRow[]) => lineText(gateLines([type('security')], rows)[0]);
    const yes = { state: 'confirmed' as const };
    expect(line([row('STO-1', yes), row('STO-2', yes), row('STO-3')])).toBe('Security review: send the request by 4 Jan 2027, from a placeholder lead time, to cover 2 stories first needed in sprint 3 (starts 18 Jan 2027). 1 more story is suggested and not counted.');
    expect(line([row('STO-1', { ...yes, timing: 'overdue', leadConfirmed: true })])).toBe('Security review: the request date has passed (4 Jan 2027). It covers 1 story first needed in sprint 3 (starts 18 Jan 2027).');
    expect(line([row('STO-1')])).toBe('Security review: 1 story in sprint 3 (starts 18 Jan 2027) suggested, waiting for a person. Provisional request date 4 Jan 2027, from a placeholder lead time.');
    expect(line([row('REQ-1', { sprint: undefined, requestBy: undefined, timing: 'no-date' })])).toBe('Security review: 1 requirement suggested and not in a sprint. Waiting for a person, no date.');
  });
  it('counts confirmed requests in the header, one per review and sprint', () => {
    const yes = { state: 'confirmed' as const, leadConfirmed: true };
    const s = (number: number) => ({ number, start: '2027-01-18' });
    const c = report([row('A', { ...yes, timing: 'overdue', sprint: s(1) }), row('B', { ...yes, timing: 'overdue', sprint: s(1) }), row('C', { ...yes, timing: 'due-soon', sprint: s(2) }), row('D', { timing: 'overdue', sprint: s(4) })]).counts;
    expect(headerText(c)).toBe('1 request date has passed, 1 is due in the next 10 working days.');
    expect(waitingText(c)).toBe('1 suggestion is waiting for a person and is not counted as a request.');
    expect(headerText({ ...c, overdue: 0, dueSoon: 0, later: 2, requests: 2 })).toBe('2 review requests confirmed, none due in the next 10 working days.');
    expect(headerText({ ...c, overdue: 3, dueSoon: 2, fromPlaceholder: 4 })).toBe('3 request dates have passed, 2 are due in the next 10 working days. 4 of these 5 dates come from a placeholder lead time.');
    expect(headerText({ ...c, overdue: 3, dueSoon: 5, fromPlaceholder: 1 })).toContain('1 of these 8 dates comes from a placeholder lead time.');
    expect(headerText({ ...c, requests: 1, overdue: 0, dueSoon: 0, later: 1 })).toBe('1 review request confirmed, not due in the next 10 working days.');
    expect(headerText({ ...c, requests: 1, overdue: 0, dueSoon: 0, later: 0, noDate: 1 })).toBe('1 review request confirmed, with no date yet.');
    expect(recheckText({ recheck: 2 })).toBe('2 confirmed reviews need checking again because their text changed.');
    expect(hiddenText({ typeId: 'privacy', typeName: 'Privacy review', confirmed: 11, recheck: 0 })).toBe('Privacy review is switched off for this project. 11 confirmed items are hidden.');
    expect(hiddenText({ typeId: 'privacy', typeName: 'Privacy review', confirmed: 0, recheck: 0 })).toBe('Privacy review is switched off for this project.');
  });
});

describe('typed values', () => {
  it('takes whole working days from 0 to 250', () => {
    expect(parseLead(' 15 ')).toEqual({ days: 15 });
    expect(parseLead('0')).toEqual({ days: 0 });
    for (const bad of ['', '-1', '2.5', '251', 'ten']) expect(parseLead(bad).problem).toBeTruthy();
  });
  it('finds an item by its id, with or without the title', () => {
    const r = { items: [{ id: 'STO-002', title: 'Encrypt resident data', kind: 'story' as const }] };
    expect(findItem(r, 'sto-002')?.id).toBe('STO-002');
    expect(findItem(r, 'STO-002 Encrypt resident data')?.id).toBe('STO-002');
    expect(findItem(r, 'Encrypt')).toBeUndefined();
    expect(findItem(r, '')).toBeUndefined();
  });
});
