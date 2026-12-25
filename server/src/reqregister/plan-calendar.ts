// Register > Plan: the sprints of a register project from its capacity settings, on the planner's own calendar
// (server/src/plan/holidays.ts: US federal holidays on their observed dates and the year-end break from 24 December to
// 1 January). Pure date arithmetic on UTC days; nothing is stored.
//
// Sprint n starts on the first sprint start plus (n - 1) x sprint weeks; its end is the last weekday before the next
// sprint starts. Full days are its weekdays, working days are those less the named days off. Sprints run from the first
// one to the sprint the target date falls in (or the first that ends after it) and then PLAN_LIMITS.extraSprints more,
// so the browser can work out "move the date" from one read.
import { HOLIDAY_CALENDAR, holidaysBetween } from '../plan/holidays.ts';
import { PLAN_LIMITS, addDays, isoTime, weekdayOnOrBefore, type PlanSprint } from '../../../shared/reqregister-plan.ts';
import type { RegisterCapacity } from '../../../shared/reqregister.ts';

export { HOLIDAY_CALENDAR };

/** Weekdays (Monday to Friday) between two ISO days, both included. */
export function weekdaysBetween(startIso: string, endIso: string): number {
  const s = isoTime(startIso); const e = isoTime(endIso);
  if (s === undefined || e === undefined || e < s) return 0;
  let n = 0;
  for (let t = s; t <= e; t += 86_400_000) { const w = new Date(t).getUTCDay(); if (w !== 0 && w !== 6) n++; }
  return n;
}

/** One sprint: its dates, weekdays, working days and named days off. */
export function sprintOf(n: number, firstStart: string, weeks: number): PlanSprint {
  const start = addDays(firstStart, (n - 1) * weeks * 7);
  const end = weekdayOnOrBefore(addDays(start, weeks * 7 - 1));
  const daysOff = holidaysBetween(start, end);
  const fullDays = weekdaysBetween(start, end);
  return { n, start, end, workingDays: fullDays - daysOff.length, fullDays, daysOff };
}

/** The sprints from the first start to the target sprint plus the extra sprints. Settings must be valid. */
export function planSprints(c: Pick<RegisterCapacity, 'firstSprintStart' | 'sprintWeeks' | 'targetDate'>, extra: number = PLAN_LIMITS.extraSprints): PlanSprint[] {
  const out: PlanSprint[] = [];
  const target = isoTime(c.targetDate) ?? 0;
  let targetSprint = 0;
  // the cap keeps a bad setting from running away; capacityProblems refuses targets further than PLAN_LIMITS.maxYears
  for (let n = 1; n <= 400; n++) {
    const s = sprintOf(n, c.firstSprintStart, c.sprintWeeks);
    out.push(s);
    if (!targetSprint && (isoTime(s.end) ?? 0) >= target) targetSprint = n;
    if (targetSprint && n >= targetSprint + extra) break;
  }
  return out;
}
