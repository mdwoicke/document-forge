// Pure helpers behind Plan > Long poles: the header, the slider's words, the sprint track, the go-live line, the note,
// the copy-ready summary, filtering and sorting.
import { describe, expect, it } from 'vitest';
import type { LongPole, LongPoles, PolePoint } from '../../shared/longpole.ts';
import {
  copySummary, costText, filterPoles, goLiveLine, headerLine, noteLine, pointAt, safePct, safeText, shortDate, slackText,
  sliderText, sortPoles, startSprint, tightCount, trackBoxes, waitLine,
} from '../../web/src/screens/plan/longpole-logic.ts';

const STARTS = ['2027-01-04', '2027-01-18', '2027-02-01', '2027-02-15', '2027-03-01', '2027-03-15', '2027-03-29', '2027-04-12'];
/** A curve over 8 sprints for a pole whose latest safe sprint is `safe`; each sprint after it costs one sprint. */
function curve(safe: number, base = 5): PolePoint[] {
  return STARTS.map((date, i) => {
    const slip = Math.max(0, i + 1 - safe);
    return { bySprint: i + 1, date, lastSprint: base + slip, goLive: slip ? `2027-0${4 + slip}-1${slip}` : '2027-04-12', slip, moved: slip ? 3 : 0, overloaded: slip === 2 ? ['S6 +4 points'] : [] };
  });
}
const pole = (extra: Partial<LongPole> = {}): LongPole => {
  const safe = extra.latestSafe?.bySprint ?? 3;
  return {
    kind: 'question', id: 'Q-07', text: 'Which file layout?', owner: 'Business Analyst', state: 'open',
    stories: [{ id: 'STO-003', title: 'Write the reject file', points: 13, sprint: 3 }, { id: 'STO-009', title: 'Map the codes', points: 8, sprint: 3 }],
    dependents: 2, points: 21, firstSprint: 3, latestSafe: { bySprint: safe, date: STARTS[safe - 1] }, slack: safe - 3, curve: curve(safe), sentence: 'x', ...extra,
  };
};
const lp = (poles: LongPole[] = [pole()]): LongPoles => ({
  plan: { lastSprint: 5, goLive: '2027-04-12', sprintLengthDays: 10, sprints: STARTS.map((start, i) => ({ number: i + 1, start, end: start })) },
  poles, notOnPlan: [], notes: [],
});

describe('words', () => {
  it('writes dates and the header the way the cards do', () => {
    expect(shortDate('2027-01-12')).toBe('12 Jan');
    expect(shortDate('2027-01-12', true)).toBe('12 Jan 2027');
    expect(headerLine(lp())).toBe('Today the plan goes live after sprint 5 (12 Apr 2027).');
    expect(headerLine({ ...lp([]), plan: { ...lp().plan, lastSprint: 0, goLive: '' } })).toMatch(/no story in a sprint/);
  });
  it('labels the slider and its latest safe point', () => {
    const p = pole();
    expect(startSprint(p)).toBe(1);
    expect(sliderText(p, pointAt(p, 4))).toBe('Answered by 15 Feb (sprint 4)');
    expect(sliderText({ ...p, kind: 'delivery' }, pointAt(p, 4))).toBe('Arrives by 15 Feb (sprint 4)');
    expect(safeText(p)).toBe('Answer by 1 Feb (sprint 3) to keep go-live');
    expect(safeText(pole({ latestSafe: { bySprint: 8, date: STARTS[7] } }))).toBe('Go-live holds even if it lands by 12 Apr (sprint 8), the last sprint shown');
    expect(shortDate('2027-09-07')).toBe(new Date('2027-09-07T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }));
    expect(safePct(p)).toBeCloseTo((2 / 7) * 100);
    // out of range clamps
    expect(pointAt(p, 0).bySprint).toBe(1);
    expect(pointAt(p, 99).bySprint).toBe(8);
  });
  it('says what waits and how much slack there is', () => {
    expect(waitLine(pole())).toBe('2 stories, 21 points wait on it; 2 more move with them.');
    expect(waitLine(pole({ stories: [pole().stories[0]], points: 13, dependents: 0 }))).toBe('1 story, 13 points wait on it.');
    expect(slackText(pole())).toBe('No slack');
    expect(slackText(pole({ latestSafe: { bySprint: 5, date: STARTS[4] } }))).toBe('2 sprints of slack');
  });
});

describe('the go-live line and the track', () => {
  it('is green with no change, red with the sprints added when it slips', () => {
    const p = pole();
    expect(goLiveLine(pointAt(p, 3))).toEqual({ text: 'Go-live: after sprint 5 (12 Apr 2027)', tone: 'green' });
    expect(goLiveLine(pointAt(p, 5))).toEqual({ text: 'Go-live: after sprint 7 (12 Jun 2027)', tone: 'red', delta: '+2 sprints' });
    expect(goLiveLine(pointAt(p, 4)).delta).toBe('+1 sprint');
  });
  it('fills today\'s sprints and marks the ones the slip adds', () => {
    const p = pole();
    expect(trackBoxes(lp(), pointAt(p, 3)).map((b) => b.state)).toEqual(['planned', 'planned', 'planned', 'planned', 'planned']);
    const after = trackBoxes(lp(), pointAt(p, 5));
    expect(after.map((b) => b.state)).toEqual(['planned', 'planned', 'planned', 'planned', 'planned', 'added', 'added']);
    expect(after.filter((b) => b.answer).map((b) => b.n)).toEqual([5]);
  });
  it('notes what moves and any sprint over capacity', () => {
    const p = pole();
    expect(noteLine(pointAt(p, 1))).toBe('Nothing moves.');
    expect(noteLine(pointAt(p, 4))).toBe('3 stories move to a later sprint.');
    expect(noteLine(pointAt(p, 5))).toBe('3 stories move to a later sprint. Over capacity: S6 +4 points.');
  });
});

describe('the summary for a status email', () => {
  it('reads as one plain sentence for a pole with no slack', () => {
    expect(costText(pole())).toBe('each sprint late moves go-live one sprint');
    expect(copySummary(pole())).toBe('Q-07 holds go-live: answered after 1 Feb, each sprint late moves go-live one sprint. 2 stories, 21 points wait on it.');
  });
  it('states the slack when there is some, and the real cost when it is not one for one', () => {
    expect(copySummary(pole({ latestSafe: { bySprint: 5, date: STARTS[4] }, slack: 2 }))).toBe('Q-07 has 2 sprints of slack: answered by 1 Mar keeps go-live; after that, each sprint late moves go-live one sprint. 2 stories, 21 points wait on it.');
    const jumpy = pole();
    jumpy.curve = jumpy.curve.map((c) => ({ ...c, slip: c.slip * 2 }));
    expect(costText(jumpy)).toBe('one sprint late moves go-live 2 sprints');
    // never slips inside the range shown
    expect(copySummary(pole({ latestSafe: { bySprint: 8, date: STARTS[7] }, slack: 5 }))).toMatch(/^Q-07 does not hold go-live in the sprints shown/);
  });
});

describe('filter, sort and count', () => {
  const a = pole({ id: 'Q-01', points: 3 });
  const b = pole({ id: 'Q-02', points: 30, latestSafe: { bySprint: 5, date: STARTS[4] }, slack: 2 });
  const c = pole({ id: 'DEP-03', kind: 'delivery', points: 8, state: undefined });
  it('keeps the server order for least slack, and can put most points first', () => {
    expect(sortPoles([a, c, b], 'slack').map((p) => p.id)).toEqual(['Q-01', 'DEP-03', 'Q-02']);
    expect(sortPoles([a, c, b], 'points').map((p) => p.id)).toEqual(['Q-02', 'DEP-03', 'Q-01']);
  });
  it('filters questions and deliveries, and counts the poles with no slack', () => {
    expect(filterPoles([a, b, c], 'delivery').map((p) => p.id)).toEqual(['DEP-03']);
    expect(filterPoles([a, b, c], 'question').map((p) => p.id)).toEqual(['Q-01', 'Q-02']);
    expect(filterPoles([a, b, c], 'all')).toHaveLength(3);
    expect(tightCount(lp([a, b, c]))).toBe(2);
    expect(tightCount(undefined)).toBe(0);
  });
});
