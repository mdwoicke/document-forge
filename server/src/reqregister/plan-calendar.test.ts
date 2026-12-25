// The sprints of Register > Plan on the planner's calendar (server/src/plan/holidays.ts). Every expected number below
// was counted by hand on a calendar, not worked out with the functions under test.
import { describe, expect, it } from 'vitest';
import { planSprints, sprintOf, weekdaysBetween } from './plan-calendar.ts';
import { PLAN_LIMITS, buildPlan, sprintCapacity } from '../../../shared/reqregister-plan.ts';

describe('one sprint', () => {
  it('a sprint across the year-end break keeps three working days and names every day off', () => {
    // Monday 21 Dec 2026 to Friday 1 Jan 2027: ten weekdays; 24 Dec and 28 to 31 Dec are the year-end break, 25 Dec is
    // Christmas Day and 1 Jan 2027 (a Friday) is New Year's Day. Left: 21, 22 and 23 Dec.
    const s = sprintOf(1, '2026-12-21', 2);
    expect(s).toMatchObject({ n: 1, start: '2026-12-21', end: '2027-01-01', fullDays: 10, workingDays: 3 });
    expect(s.daysOff).toEqual([
      { date: '2026-12-24', name: 'year-end break' },
      { date: '2026-12-25', name: 'Christmas Day' },
      { date: '2026-12-28', name: 'year-end break' },
      { date: '2026-12-29', name: 'year-end break' },
      { date: '2026-12-30', name: 'year-end break' },
      { date: '2026-12-31', name: 'year-end break' },
      { date: '2027-01-01', name: "New Year's Day" },
    ]);
    // 4 developers x 8 points x 3 / 10 = 9.6 points
    expect(sprintCapacity(s, 4, 8)).toBe(9.6);
  });

  it('a sprint with a federal holiday loses that one day', () => {
    // Monday 24 May to Friday 4 Jun 2027; Memorial Day is Monday 31 May 2027
    const s = sprintOf(1, '2027-05-24', 2);
    expect(s).toMatchObject({ start: '2027-05-24', end: '2027-06-04', fullDays: 10, workingDays: 9, daysOff: [{ date: '2027-05-31', name: 'Memorial Day' }] });
    // 3 x 8 x 9 / 10 = 21.6
    expect(sprintCapacity(s, 3, 8)).toBe(21.6);
    // Juneteenth 2027 falls on a Saturday and is observed on Friday 18 June
    expect(sprintOf(2, '2027-05-24', 2).daysOff).toEqual([{ date: '2027-06-18', name: 'Juneteenth' }]);
  });

  it('a one-week sprint inside the break has no capacity and the plan steps over it', () => {
    const s = sprintOf(1, '2026-12-28', 1);
    expect(s).toMatchObject({ start: '2026-12-28', end: '2027-01-01', fullDays: 5, workingDays: 0 });
    expect(sprintCapacity(s, 5, 10)).toBe(0);
    const sprints = planSprints({ firstSprintStart: '2026-12-28', sprintWeeks: 1, targetDate: '2027-01-15' });
    const plan = buildPlan([{ id: 'F-1-01', anchor: '1', seq: 1, size: 'M', wave: 1, dayOne: null }], sprints, { XS: { low: 1, high: 1 }, S: { low: 1, high: 1 }, M: { low: 5, high: 30 }, L: { low: 1, high: 1 }, XL: { low: 1, high: 1 } }, { developers: 1, pointsPerDeveloper: 10, targetDate: '2027-01-15', deferNotDayOne: false });
    expect(plan.capacities.slice(0, 5)).toEqual([0, 10, 10, 8, 10]); // 18 Jan 2027 is Martin Luther King Jr. Day
    expect(plan.low.finish).toBe(2);
    expect(plan.high.finish).toBe(5); // 10 + 10 + 8 = 28, two short
    expect(plan.targetSprints).toBe(3);
    expect(plan.outcome).toBe('fits-low');
  });

  it('a sprint that starts mid-week ends on the weekday before the next one starts', () => {
    const s = sprintOf(1, '2027-03-03', 2); // Wednesday 3 Mar to Tuesday 16 Mar 2027
    expect(s).toMatchObject({ end: '2027-03-16', fullDays: 10, workingDays: 10, daysOff: [] });
    expect(weekdaysBetween('2027-03-06', '2027-03-07')).toBe(0);
  });
});

describe('the run of sprints', () => {
  it('runs to the sprint the target falls in and 26 sprints more', () => {
    // target Friday 26 Mar 2027 is the end of sprint 6 from Monday 4 Jan 2027
    const s = planSprints({ firstSprintStart: '2027-01-04', sprintWeeks: 2, targetDate: '2027-03-26' });
    expect(s[5]).toMatchObject({ n: 6, start: '2027-03-15', end: '2027-03-26' });
    expect(s).toHaveLength(6 + PLAN_LIMITS.extraSprints);
    expect(s[1].daysOff).toEqual([{ date: '2027-01-18', name: 'Martin Luther King Jr. Day' }]);
    expect(s[3].daysOff).toEqual([{ date: '2027-02-15', name: "Washington's Birthday (Presidents' Day)" }]);
    // a target inside a sprint: that sprint is the target sprint, and still 26 more follow
    const mid = planSprints({ firstSprintStart: '2027-01-04', sprintWeeks: 2, targetDate: '2027-03-17' });
    expect(mid).toHaveLength(6 + PLAN_LIMITS.extraSprints);
  });

  it('the longest allowed plan stays bounded', () => {
    const s = planSprints({ firstSprintStart: '2027-01-04', sprintWeeks: 1, targetDate: '2031-12-31' });
    expect(s.length).toBeLessThan(300);
    expect(s.length).toBeGreaterThan(260);
  });
});
