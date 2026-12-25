// The logic of Register > Plan, on fixed sprints (no calendar): shared/reqregister-plan.ts (starting numbers, checks,
// waves, demand as a range, placement, the gap, each what-if) and the words of web/src/screens/register/plan-logic.ts.
// The server's tests run the same shared code on sprints from the real calendar (plan-calendar.test.ts).
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SIZING, buildPlan, capabilityWave, capacityFieldProblem, capacityProblems, comparePlanItems, defaultCapacity, defaultWave,
  featureWave, mergeCapacity, mergeSizing, notDayOne, sizeRangeProblem, sprintCapacity, waveProblem, waveRows, whatIfDate, whatIfDefer,
  whatIfDevelopers, type PlanItem, type PlanOptions, type PlanSprint, type WaveRow,
} from '../../shared/reqregister-plan.ts';
import type { RegisterCapability, RegisterSizing } from '../../shared/reqregister.ts';
import {
  compareLines, dateText, daysOffText, defaultsSentence, gapSentence, num, pageOf, parseNumber, sprintRows, waveSourceText,
} from '../../web/src/screens/register/plan-logic.ts';

// Eight two-week sprints from Mon 4 Jan 2027. Sprint 2 has one day off, sprint 8 sits on the year-end break (3 of 10).
const sprint = (n: number, workingDays = 10, daysOff: { date: string; name: string }[] = []): PlanSprint => {
  const start = new Date(Date.UTC(2027, 0, 4 + (n - 1) * 14));
  const end = new Date(start.getTime() + 11 * 86_400_000);
  return { n, start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10), workingDays, fullDays: 10, daysOff };
};
const SPRINTS: PlanSprint[] = [
  sprint(1), sprint(2, 9, [{ date: '2027-01-18', name: 'Martin Luther King Jr. Day' }]), sprint(3), sprint(4), sprint(5), sprint(6), sprint(7),
  sprint(8, 3, [{ date: '2027-04-15', name: 'year-end break' }]),
];
// sprint ends: 1 = 2027-01-15, 2 = 01-29, 3 = 02-12, 4 = 02-26, 5 = 03-12, 6 = 03-26, 7 = 04-09, 8 = 04-23
const SIZING: RegisterSizing = { XS: { low: 1, high: 2 }, S: { low: 2, high: 3 }, M: { low: 5, high: 8 }, L: { low: 8, high: 13 }, XL: { low: 13, high: 21 } };
const item = (id: string, size: PlanItem['size'], wave: number | null, dayOne: boolean | null = null): PlanItem => {
  const m = /^F-(.+)-(\d+)$/.exec(id)!;
  return { id, anchor: m[1], seq: Number(m[2]), size, wave, dayOne };
};
const OPTS: PlanOptions = { developers: 2, pointsPerDeveloper: 5, targetDate: '2027-02-26', deferNotDayOne: false };

describe('starting numbers and checks', () => {
  it('the starting capacity starts on the Monday on or after today and targets the end of sprint 12', () => {
    expect(defaultCapacity('2026-12-21')).toEqual({ firstSprintStart: '2026-12-21', sprintWeeks: 2, targetDate: '2027-06-04', developers: 3, pointsPerDeveloper: 8 });
    expect(defaultCapacity('2026-12-23').firstSprintStart).toBe('2026-12-28');
  });
  it('saved fields win one by one; the rest are listed as starting numbers', () => {
    expect(mergeCapacity(null, '2026-12-21').defaults).toEqual(['firstSprintStart', 'sprintWeeks', 'targetDate', 'developers', 'pointsPerDeveloper']);
    const m = mergeCapacity({ developers: 5, pointsPerDeveloper: -3 }, '2026-12-21');
    expect(m.value.developers).toBe(5);
    expect(m.value.pointsPerDeveloper).toBe(8);
    expect(m.defaults).toEqual(['firstSprintStart', 'sprintWeeks', 'targetDate', 'pointsPerDeveloper']);
    // a saved target before an unsaved start (today moved on): the starting date gives way, never the saved one
    const drift = mergeCapacity({ targetDate: '2027-03-26' }, '2027-06-01');
    expect(drift.value.targetDate).toBe('2027-03-26');
    expect(capacityProblems(drift.value)).toEqual([]);
    expect(mergeSizing({ M: { low: 4, high: 9 }, L: { low: 9, high: 3 } })).toEqual({ value: { ...DEFAULT_SIZING, M: { low: 4, high: 9 } }, defaults: ['XS', 'S', 'L', 'XL'] });
  });
  it('bad numbers are refused in plain words', () => {
    expect(capacityFieldProblem('developers', 0)).toMatch(/With no developers there is no capacity/);
    expect(capacityFieldProblem('developers', 2.5)).toMatch(/whole number/);
    expect(capacityFieldProblem('pointsPerDeveloper', -1)).toMatch(/above 0/);
    expect(capacityFieldProblem('pointsPerDeveloper', 7.25)).toMatch(/one decimal place/);
    expect(capacityFieldProblem('sprintWeeks', 0)).toMatch(/1 to 6/);
    expect(capacityFieldProblem('targetDate', '2027-02-30')).toMatch(/real date/);
    expect(capacityProblems({ firstSprintStart: '2027-03-01', sprintWeeks: 2, targetDate: '2027-02-01', developers: 2, pointsPerDeveloper: 5 })).toEqual(['The target date must be after the first sprint starts.']);
    expect(capacityProblems({ firstSprintStart: '2027-03-01', sprintWeeks: 2, targetDate: '2027-03-05', developers: 2, pointsPerDeveloper: 5 })[0]).toMatch(/last weekday of the first sprint \(2027-03-12\)/);
    expect(capacityProblems({ firstSprintStart: '2027-03-01', sprintWeeks: 2, targetDate: '2033-03-05', developers: 2, pointsPerDeveloper: 5 })[0]).toMatch(/at most 5 years/);
    expect(sizeRangeProblem('M', { low: 8, high: 5 })).toBe('For M the low number (8) is above the high number (5).');
    expect(sizeRangeProblem('S', { low: -1, high: 2 })).toMatch(/above 0/);
    expect(sizeRangeProblem('S', { low: 0, high: 2 })).toMatch(/above 0/);
    expect(waveProblem(-1)).toMatch(/0 to 999/);
    expect(waveProblem(1.5)).toMatch(/whole number/);
    expect(waveProblem(3)).toBeUndefined();
  });
});

describe('waves', () => {
  it('starting waves by title words; the latest wave named wins', () => {
    expect(defaultWave('Enrollment')).toBe(1);
    expect(defaultWave('Eligibility verification')).toBe(1);
    expect(defaultWave('Provider directory')).toBe(1);
    expect(defaultWave('Referrals')).toBe(1);
    expect(defaultWave('Member Services')).toBe(1);
    expect(defaultWave('Claims intake')).toBe(2);
    expect(defaultWave('Payment')).toBe(2);
    expect(defaultWave('Member correspondence')).toBe(3);
    expect(defaultWave('Member portal')).toBe(3);
    expect(defaultWave('Claims and Reporting')).toBe(3);
    expect(defaultWave('Fee schedules')).toBe(2);
  });
  const cap = (number: string, title: string, descoped = false): RegisterCapability => ({
    number, title, level: number.split('.').length, parent: null, struck: descoped, descoped, descopedWith: descoped ? number : null, partlyStruck: false, sheet: 'Blueprint', rowNo: 1, ord: 1,
  });
  const caps = [cap('1', 'Member Services'), cap('1.1', 'Enrollment'), cap('1.1.1', 'Enrollment intake'), cap('1.3', 'Member portal', true), cap('3', 'Claims and Reporting'), cap('3.1', 'Claims intake'), cap('3.3', 'Reporting')];
  it('level 1 and 2 in scope only; a saved wave beats a starting one, nearer beats farther', () => {
    const rows = waveRows(caps, [{ number: '3', wave: 1 }]);
    expect(rows.map((r) => `${r.number}:${r.wave}:${r.saved ?? '-'}`)).toEqual(['1:1:-', '1.1:1:-', '3:1:1', '3.1:2:-', '3.3:3:-']);
    const by = new Map<string, WaveRow>(rows.map((r) => [r.number, r]));
    expect(capabilityWave('1.1.1', by)).toEqual({ wave: 1, source: 'default', from: '1.1' });
    // 3 is saved as wave 1; the starting wave of 3.3 (3) gives way to it
    expect(capabilityWave('3.3', by)).toEqual({ wave: 1, source: 'saved', from: '3' });
    expect(capabilityWave('1.3.1', by)).toEqual({ wave: 1, source: 'default', from: '1' });
    expect(capabilityWave('9.1', by)).toEqual({ wave: null, source: 'none', from: null });
    expect(featureWave({ wave: 4, anchor: '3.1' }, by)).toEqual({ wave: 4, source: 'feature', from: null });
    expect(featureWave({ wave: null, anchor: '3.1' }, by)).toEqual({ wave: 1, source: 'saved', from: '3' });
  });
  it('the words say where a wave comes from', () => {
    const titles = { '3': 'Claims and Reporting', '1.1': 'Enrollment' };
    expect(waveSourceText({ wave: 1, waveSource: 'saved', waveFrom: '3' }, titles)).toBe('from 3 Claims and Reporting, saved by the team');
    expect(waveSourceText({ wave: 1, waveSource: 'default', waveFrom: '1.1' }, titles)).toBe('from 1.1 Enrollment, starting wave, not saved');
  });
});

describe('placement and the gap', () => {
  it('order: wave, then day one before not needed, then anchor in capability order and number', () => {
    const xs = [item('F-2.10-01', 'S', 1), item('F-2.9-01', 'S', 1), item('F-1.1-02', 'S', 1, false), item('F-1.1-01', 'S', 2), item('F-3-01', 'S', null)];
    expect([...xs].sort(comparePlanItems).map((x) => x.id)).toEqual(['F-2.9-01', 'F-2.10-01', 'F-1.1-02', 'F-1.1-01', 'F-3-01']);
  });
  it('capacity per sprint is developers x points x working days / full days', () => {
    expect(sprintCapacity(SPRINTS[1], 2, 5)).toBe(9);
    expect(sprintCapacity(SPRINTS[7], 3, 7)).toBe(6.3);
    expect(sprintCapacity({ workingDays: 7, fullDays: 15 }, 1, 1)).toBe(0.5); // 0.4667 rounds to one decimal place
  });
  it('places features across sprints, low and high, and states the gap as a range', () => {
    // capacity 10, 9, 10, 10 (= 39 by the target, sprint 4 ends 26 Feb), then 10, 10, 10, 3
    const items = [item('F-1.1-01', 'L', 1), item('F-1.1-02', 'M', 1), item('F-2.1-01', 'XL', 2), item('F-2.1-02', '', 1), item('F-3.1-01', 'S', 3, false)];
    const p = buildPlan(items, SPRINTS, SIZING, OPTS);
    expect(p.notSized).toEqual(['F-2.1-02']);
    expect(p.order).toEqual(['F-1.1-01', 'F-1.1-02', 'F-2.1-01', 'F-3.1-01']);
    expect(p.demand).toEqual({ low: 8 + 5 + 13 + 2, high: 13 + 8 + 21 + 3 });
    expect(p.capacities).toEqual([10, 9, 10, 10, 10, 10, 10, 3]);
    expect(p.targetSprints).toBe(4);
    expect(p.capacityToTarget).toBe(39);
    // low 28 points: 10 + 9 + 9 of sprint 3; high 45 points: 39 by sprint 4, 6 more in sprint 5
    expect(p.low.finish).toBe(3);
    expect(p.high.finish).toBe(5);
    expect(p.outcome).toBe('fits-low');
    expect(p.gapPoints).toEqual({ low: 0, high: 6 });
    expect(p.gapSprints).toEqual({ low: 0, high: 1 });
    // F-1.1-01 (13 on high) spans sprints 1 and 2
    expect(p.high.perSprint[0].parts).toEqual([{ id: 'F-1.1-01', points: 10 }]);
    expect(p.high.perSprint[1].parts).toEqual([{ id: 'F-1.1-01', points: 3 }, { id: 'F-1.1-02', points: 6 }]);
    expect(p.high.featureFinish['F-3.1-01']).toBe(5);
    expect(p.notSaid).toBe(3);
  });
  it('does not fit, and work past the last sprint never gets a finish', () => {
    const p = buildPlan([item('F-1-01', 'XL', 1), item('F-1-02', 'XL', 1), item('F-1-03', 'XL', 1), item('F-1-04', 'XL', 1)], SPRINTS, SIZING, OPTS);
    // low 52 (finish in sprint 6: 10+9+10+10+10 = 49, +3), high 84 > 72 in all eight sprints
    expect(p.low.finish).toBe(6);
    expect(p.high.finish).toBeNull();
    expect(p.high.featureFinish['F-1-04']).toBeNull();
    expect(p.outcome).toBe('does-not-fit');
    expect(p.gapPoints).toEqual({ low: 13, high: 45 });
    expect(p.gapSprints).toEqual({ low: 2, high: null });
  });
  it('nothing sized gives nothing to place', () => {
    const p = buildPlan([item('F-1-01', '', 1)], SPRINTS, SIZING, OPTS);
    expect(p.outcome).toBe('nothing');
    expect(p.gapSprints).toEqual({ low: 0, high: 0 });
  });
});

describe('what-ifs', () => {
  const items = [item('F-1.1-01', 'L', 1), item('F-1.1-02', 'M', 1), item('F-2.1-01', 'XL', 2), item('F-3.1-01', 'S', 3, false), item('F-3.1-02', 'XL', 3, false)];
  it('add a developer: the new finish and gap, and the one number Confirm writes', () => {
    const base = buildPlan(items, SPRINTS, SIZING, OPTS);
    expect(base.outcome).toBe('does-not-fit');
    const w = whatIfDevelopers(items, SPRINTS, SIZING, OPTS, 1);
    expect(w.writes).toEqual({ developers: 3 });
    expect(w.plan.capacities.slice(0, 4)).toEqual([15, 13.5, 15, 15]);
    expect(w.plan.capacityToTarget).toBe(58.5);
    expect(w.plan.outcome).toBe('fits-low');
  });
  it('move the date: the earliest sprint end at which the high numbers fit, and the low', () => {
    const w = whatIfDate(items, SPRINTS, SIZING, OPTS);
    // low 49 finishes in sprint 5 (12 Mar), high 66 in sprint 7 (10+9+10+10+10+10+10 = 69)
    expect(w.low).toBe('2027-03-12');
    expect(w.high).toBe('2027-04-09');
    expect(w.planHigh!.outcome).toBe('fits');
    expect(w.planLow!.outcome).toBe('fits-low');
    const none = whatIfDate([item('F-1-01', 'XL', 1), item('F-1-02', 'XL', 1), item('F-1-03', 'XL', 1), item('F-1-04', 'XL', 1)], SPRINTS, SIZING, OPTS);
    expect(none.high).toBeNull();
    expect(none.planHigh).toBeNull();
  });
  it('defer features not needed on day one, and bring them back', () => {
    expect(notDayOne(items)).toEqual(['F-3.1-01', 'F-3.1-02']);
    const w = whatIfDefer(items, SPRINTS, SIZING, OPTS);
    expect(w.writes).toEqual({ deferNotDayOne: true });
    expect(w.plan.deferred).toEqual(['F-3.1-01', 'F-3.1-02']);
    expect(w.plan.demand).toEqual({ low: 26, high: 42 });
    expect(w.plan.outcome).toBe('fits-low');
    const back = whatIfDefer(items, SPRINTS, SIZING, { ...OPTS, deferNotDayOne: true });
    expect(back.writes).toEqual({ deferNotDayOne: false });
    expect(back.plan.deferred).toEqual([]);
  });
});

describe('words', () => {
  const page = (capDefaults: any[] = [], sizeDefaults: any[] = []) => ({
    capacity: { value: { ...OPTS, firstSprintStart: '2027-01-04', sprintWeeks: 2 }, defaults: capDefaults, updatedAt: null, updatedByRole: null },
    sizing: { value: SIZING, defaults: sizeDefaults, updatedAt: null, updatedByRole: null },
    sprints: SPRINTS,
  });
  it('dates and numbers', () => {
    expect(dateText('2027-02-26')).toBe('Fri 26 Feb 2027');
    expect(num(6)).toBe('6');
    expect(num(6.25)).toBe('6.3');
  });
  it('which numbers are still starting numbers', () => {
    expect(defaultsSentence([], [])).toBe('Every number in this plan is one the team saved.');
    expect(defaultsSentence(['developers', 'targetDate'], ['XS', 'S'])).toBe("Still starting numbers, not saved yet: point ranges for XS and S, developers and target date. They are not the team's numbers until someone saves them.");
  });
  it('the gap sentence for each outcome', () => {
    const items = [item('F-1.1-01', 'L', 1), item('F-1.1-02', 'M', 1), item('F-2.1-01', 'XL', 2), item('F-2.1-02', '', 1), item('F-3.1-01', 'S', 3, false)];
    const p = buildPlan(items, SPRINTS, SIZING, OPTS);
    expect(gapSentence(page(['developers']), p, OPTS.targetDate)).toBe(
      'Demand: 28 to 45 points from 4 sized features. 1 feature has no size and is left out of the demand. '
      + 'Capacity by the target date (Fri 26 Feb 2027): 39 points over 4 sprints. '
      + 'It fits only on the low numbers, finishing in sprint 3 (Fri 12 Feb 2027). On the high numbers it is 6 points short by the target date, 1 sprint late, finishing in sprint 5 (Fri 12 Mar 2027). '
      + '3 features do not say whether they are needed on day one; they count as day one. '
      + "Still starting numbers, not saved yet: developers. They are not the team's numbers until someone saves them.",
    );
    const big = buildPlan([item('F-1-01', 'XL', 1), item('F-1-02', 'XL', 1), item('F-1-03', 'XL', 1), item('F-1-04', 'XL', 1, true)], SPRINTS, SIZING, OPTS);
    expect(gapSentence(page(), big, OPTS.targetDate)).toContain('It does not fit: by the target date it is 13 to 45 points short, at least 2 sprints late (the high numbers do not finish within the 8 sprints worked out).');
    const ok = buildPlan([item('F-1-01', 'S', 1, true)], SPRINTS, SIZING, OPTS);
    expect(gapSentence(page(), ok, OPTS.targetDate)).toContain('It fits, even on the high numbers: the work finishes in sprint 1 (Fri 15 Jan 2027) on the low numbers and in sprint 1 (Fri 15 Jan 2027) on the high numbers.');
    const def = buildPlan(items, SPRINTS, SIZING, { ...OPTS, deferNotDayOne: true });
    expect(gapSentence(page(), def, OPTS.targetDate)).toMatch(/^Demand: 26 to 42 points from 3 sized features, with 1 feature not needed on day one deferred and left out\./);
  });
  it('the per-sprint rows mark the target and both finishes in words', () => {
    const p = buildPlan([item('F-1.1-01', 'L', 1), item('F-1.1-02', 'M', 1), item('F-2.1-01', 'XL', 2), item('F-3.1-01', 'S', 3)], SPRINTS, SIZING, OPTS);
    const rows = sprintRows(SPRINTS, p);
    expect(rows).toHaveLength(5);
    expect(rows[1]).toMatchObject({ n: 2, capacity: 9, used: 9, features: ['F-1.1-01', 'F-1.1-02'], daysOff: 'Martin Luther King Jr. Day (Mon 18 Jan)' });
    expect(rows[2].marks).toEqual(['Low numbers finish']);
    expect(rows[3].marks).toEqual(['Last sprint by the target date']);
    expect(rows[4]).toMatchObject({ marks: ['High numbers finish'], afterTarget: true });
  });
  it('days off in words, one entry per name', () => {
    expect(daysOffText([
      { date: '2026-12-24', name: 'year-end break' }, { date: '2026-12-25', name: 'Christmas Day' }, { date: '2026-12-28', name: 'year-end break' },
      { date: '2026-12-31', name: 'year-end break' }, { date: '2027-01-01', name: "New Year's Day" },
    ])).toBe("Year-end break (3 days, Thu 24 Dec to Thu 31 Dec), Christmas Day (Fri 25 Dec), New Year's Day (Fri 1 Jan)");
    expect(daysOffText([])).toBe('');
  });
  it('before and after a what-if', () => {
    const items = [item('F-1-01', 'XL', 1), item('F-1-02', 'XL', 1)];
    const lines = compareLines(buildPlan(items, SPRINTS, SIZING, OPTS), whatIfDevelopers(items, SPRINTS, SIZING, OPTS, 2).plan, SPRINTS);
    expect(lines.find((l) => l.label === 'Capacity by the target date')).toEqual({ label: 'Capacity by the target date', before: '39 points', after: '78 points' });
  });
  it('inputs and pages', () => {
    expect(parseNumber('8')).toEqual({ value: 8 });
    expect(parseNumber('', { allowBlank: true })).toEqual({ value: null });
    expect(parseNumber('x')).toEqual({ error: 'Enter a number, such as 8.' });
    expect(parseNumber('2.5', { whole: true })).toEqual({ error: 'Enter a whole number.' });
    expect(pageOf([1, 2, 3, 4, 5], 9, 2)).toEqual({ items: [5], pages: 3, page: 2 });
  });
});
