// The clock of one question, row by row of the table in the design. The node and its history are built by hand, so every
// date is fixed: a history row holds the state BEFORE a change and the time OF the change.
import { describe, expect, it } from 'vitest';
import type { GraphNode, QuestionData } from '../../../shared/types.ts';
import { clockNotes, openText, roleText } from '../../../shared/questionqueue.ts';
import { clockDate, dayOf, questionClock, type HistoryRow } from './clock.ts';

const NOW = new Date('2026-12-16T12:00:00.000Z'); // a Wednesday
const at = (day: string) => `${day}T09:00:00.000Z`;
type Q = GraphNode<QuestionData>;
interface State extends Partial<QuestionData> { assumption?: boolean; status?: Q['status'] }
const ASSUMED: State = { answer: 'Accepted as a working assumption; still to be confirmed with the Courier Manager.', assumption: true };
const ANSWERED: State = { answer: 'Thirty days.', assumption: false };
const OPEN: State = { answer: undefined, assumption: false };

/** The first state with its day, then each change with its day. `drop` leaves out history rows by rev. */
function question(created: string, first: State, changes: [string, State][] = [], drop: number[] = []): [Q, HistoryRow[]] {
  const make = (s: State, rev: number): Q => {
    const { assumption, status, ...data } = s;
    return {
      id: 'Q-1', projectId: 'p', kind: 'question', title: 'q', status: status ?? 'draft', origin: 'generated', confidence: 'medium', assumption: !!assumption, humanEdited: false,
      citations: [], stage: 'quality', rev, createdAt: created ? at(created) : '', updatedAt: at('2026-12-15'), updatedBy: 'u',
      data: { question: 'How long is it kept?', addressedTo: 'Courier Manager', why: '', blocking: true, ...data },
    } as Q;
  };
  let state = first; const history: HistoryRow[] = [];
  changes.forEach(([day, patch], i) => { history.push({ rev: i + 1, snapshot: make(state, i + 1), at: at(day) }); state = { ...state, ...patch }; });
  return [make(state, changes.length + 1), history.filter((h) => !drop.includes(h.rev))];
}
const clock = (...a: Parameters<typeof question>) => questionClock(...question(...a), NOW);

describe('working days', () => {
  const days = (from: string, to: string) => clockDate(at(from), 'created', new Date(at(to))).workingDays;
  it('does not count the first day, and skips weekends', () => {
    expect(days('2026-12-16', '2026-12-16')).toBe(0);
    expect(days('2026-12-11', '2026-12-13')).toBe(0); // Friday to Sunday
    expect(days('2026-12-11', '2026-12-14')).toBe(1); // Friday to Monday
    expect(days('2026-12-03', '2026-12-16')).toBe(9);
  });
  it('skips a federal holiday and the year-end break', () => {
    expect(days('2026-11-25', '2026-11-30')).toBe(2); // Thanksgiving is 26 November
    expect(days('2026-12-23', '2027-01-05')).toBe(2); // only 4 and 5 January count
  });
  it('counts local days: late in the evening it is still today, and just after midnight it is the next day', () => {
    const morning = new Date(2026, 11, 15, 9, 0).toISOString(); // a Tuesday, where the server runs
    const count = (now: Date) => { const d = clockDate(morning, 'created', now); return [d.workingDays, d.calendarDays]; };
    expect(count(new Date(2026, 11, 15, 23, 59))).toEqual([0, 0]);
    expect(count(new Date(2026, 11, 16, 0, 1))).toEqual([1, 1]);
    // raised late in the evening: that evening is its day
    const evening = new Date(2026, 11, 15, 23, 50).toISOString();
    expect(dayOf(evening)).toBe('2026-12-15');
    expect(clockDate(evening, 'created', new Date(2026, 11, 16, 0, 5))).toMatchObject({ workingDays: 1, calendarDays: 1 });
  });
});

describe('the clock', () => {
  it('created: starts on the day the question was written', () => {
    const start = { at: at('2026-12-03'), basis: 'created', workingDays: 9, calendarDays: 13 };
    expect(clock('2026-12-03', {})).toEqual({ raisedAt: at('2026-12-03'), reopened: false, openSince: start, withRoleSince: start });
  });
  it('re-addressed: the open clock keeps running and a second one starts', () => {
    const c = clock('2026-12-03', {}, [['2026-12-14', { readdressedTo: 'Privacy Officer' }]]);
    expect(c.openSince).toMatchObject({ at: at('2026-12-03'), basis: 'created', workingDays: 9 });
    expect(c.withRoleSince).toMatchObject({ at: at('2026-12-14'), basis: 're-addressed', workingDays: 2 });
    expect(roleText(c)).toBe('With this role 2 working days, re-addressed 14 Dec 2026');
  });
  it('re-addressed away and back: counts from the last time it came to this role', () => {
    const c = clock('2026-12-01', {}, [['2026-12-07', { readdressedTo: 'Privacy Officer' }], ['2026-12-10', { readdressedTo: 'Courier Manager' }]]);
    expect(c.withRoleSince).toMatchObject({ at: at('2026-12-10'), basis: 're-addressed' });
  });
  it('re-addressed to another spelling of the same role, or with no role at all: not a new start', () => {
    expect(clock('2026-12-03', {}, [['2026-12-14', { readdressedTo: 'courier managers' }]]).withRoleSince).toMatchObject({ at: at('2026-12-03'), basis: 'created' });
    expect(clock('2026-12-03', { addressedTo: '' }, [['2026-12-14', { why: 'x' }]]).withRoleSince).toMatchObject({ at: at('2026-12-03'), basis: 'created' });
  });
  it('accepted as an assumption: still open, with the day it was assumed', () => {
    const c = clock('2026-12-03', {}, [['2026-12-10', ASSUMED], ['2026-12-14', { answer: `${ASSUMED.answer} Assumed: 30 days.` }]]);
    expect(c.openSince).toMatchObject({ at: at('2026-12-03'), basis: 'created' });
    expect(c.assumedSince).toMatchObject({ at: at('2026-12-10'), basis: 'assumed', workingDays: 4 });
    expect(c.reopened).toBe(false);
  });
  it('an assumption taken back never settled it, so the clock was never stopped', () => {
    const c = clock('2026-12-03', {}, [['2026-12-08', ASSUMED], ['2026-12-10', OPEN]]);
    expect(c).toMatchObject({ reopened: false, openSince: { at: at('2026-12-03'), basis: 'created' } });
    expect(c.assumedSince).toBeUndefined();
  });
  it('reopened: a new start on the day the answer was removed, with the first day kept', () => {
    const c = clock('2026-12-01', {}, [['2026-12-04', ANSWERED], ['2026-12-14', OPEN]]);
    expect(c).toMatchObject({ reopened: true, raisedAt: at('2026-12-01'), openSince: { at: at('2026-12-14'), basis: 'reopened', workingDays: 2 }, withRoleSince: { basis: 'reopened', workingDays: 2 } });
    expect(clockNotes(c)).toEqual(['Reopened on that day. First raised on 1 Dec 2026.']);
  });
  it('reopened when an answer from the sources is turned into an assumption', () => {
    expect(clock('2026-12-01', ANSWERED, [['2026-12-14', ASSUMED]])).toMatchObject({ reopened: true, openSince: { at: at('2026-12-14') }, assumedSince: { at: at('2026-12-14') } });
  });
  it('re-addressed before it was reopened: both clocks start at the reopening', () => {
    const c = clock('2026-12-01', {}, [['2026-12-02', { readdressedTo: 'Privacy Officer' }], ['2026-12-04', ANSWERED], ['2026-12-14', OPEN]]);
    expect(c.withRoleSince).toMatchObject({ at: at('2026-12-14'), basis: 'reopened' });
  });
  it('wording changed with the same id: the clock is kept and the day is noted', () => {
    const c = clock('2026-12-01', {}, [['2026-12-04', { question: 'For how many days is it kept?' }], ['2026-12-09', { why: 'other' }], ['2026-12-10', { question: ' For how many  days is it kept? ' }]]);
    expect(c).toMatchObject({ wordingChangedAt: at('2026-12-04'), openSince: { at: at('2026-12-01') } });
    expect(clockNotes(c)).toEqual(['The wording changed on 4 Dec 2026.']);
  });
  it('a change that touches nothing of this (a status mark) moves no clock', () => {
    expect(clock('2026-12-03', {}, [['2026-12-14', { status: 'stale' }]])).toEqual(clock('2026-12-03', {}));
  });
});

describe('what cannot be proven', () => {
  it('a missing row: not recorded, and no number anywhere', () => {
    const c = clock('2026-12-01', {}, [['2026-12-04', { why: 'a' }], ['2026-12-08', { why: 'b' }], ['2026-12-10', { why: 'c' }]], [2]);
    expect(c.openSince).toEqual({ basis: 'not-recorded' });
    expect(c.withRoleSince).toEqual({ basis: 'not-recorded' });
    expect(openText(c)).toBe('Open since: not recorded. Age not known');
    expect(clockNotes(c)[0]).toContain('First raised on 1 Dec 2026, but part of its history is missing');
  });
  it('no history at all for a question that was changed is a gap too; a question never changed needs none', () => {
    expect(clock('2026-12-01', {}, [['2026-12-04', { why: 'a' }]], [1]).openSince.basis).toBe('not-recorded');
    expect(clock('2026-12-01', {}).openSince.basis).toBe('created');
  });
  it('a gap behind a later start does not matter', () => {
    const changes: [string, State][] = [['2026-12-02', { why: 'a' }], ['2026-12-04', ANSWERED], ['2026-12-10', OPEN], ['2026-12-14', { readdressedTo: 'Privacy Officer' }]];
    expect(clock('2026-12-01', {}, changes, [1])).toMatchObject({ openSince: { at: at('2026-12-10'), basis: 'reopened' }, withRoleSince: { at: at('2026-12-14') } });
    // the role change is proven although the start of the open time is not
    const c = clock('2026-12-01', {}, [['2026-12-02', { why: 'a' }], ['2026-12-03', { why: 'b' }], ['2026-12-14', { readdressedTo: 'Privacy Officer' }]], [1]);
    expect(c).toMatchObject({ openSince: { basis: 'not-recorded' }, withRoleSince: { at: at('2026-12-14'), basis: 're-addressed' } });
  });
  it('an assumption behind a gap uses the day saved with it, else says not recorded', () => {
    const changes: [string, State][] = [['2026-12-08', { ...ASSUMED, answeredAt: at('2026-12-08') }], ['2026-12-10', { why: 'b' }]];
    expect(clock('2026-12-01', {}, changes, [1]).assumedSince).toMatchObject({ at: at('2026-12-08') });
    expect(clock('2026-12-01', {}, [['2026-12-08', ASSUMED], ['2026-12-10', { why: 'b' }]], [1]).assumedSince).toEqual({ basis: 'not-recorded' });
  });
  it('a creation date that is blank, unreadable, too old or in the future is not used', () => {
    for (const bad of ['', 'yesterday', '1970-01-01T00:00:00.000Z', '2027-03-01T00:00:00.000Z']) {
      const [q] = question('2026-12-01', {});
      const c = questionClock({ ...q, createdAt: bad }, [], NOW);
      expect(c.openSince, bad).toEqual({ basis: 'not-recorded' });
      expect(c.raisedAt, bad).toBeUndefined();
      expect(clockNotes(c)).toEqual(['The day it was raised is not recorded.']);
    }
  });
  it('history left by a deleted question that had the same id is not this question', () => {
    const [, old] = question('2026-11-02', {}, [['2026-11-03', ANSWERED], ['2026-11-04', OPEN], ['2026-11-05', { why: 'x' }]]);
    const [now, own] = question('2026-12-08', {}, [['2026-12-14', { why: 'y' }]]);
    // rev 1 was written again by the new question; revs 2 and 3 are still the old one's
    const mixed = [...own, ...old.filter((h) => h.rev > 1)];
    expect(questionClock(now, mixed, NOW)).toMatchObject({ raisedAt: at('2026-12-08'), reopened: false, openSince: { at: at('2026-12-08'), basis: 'created' } });
    // changed more often than the rows it has itself: the old rows do not fill the gap
    expect(questionClock({ ...now, rev: 4 }, mixed, NOW).openSince.basis).toBe('not-recorded');
  });
});
