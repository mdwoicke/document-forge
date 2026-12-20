// Date maths for review gates. Pure: `today` is always given.
// Two calendars meet here, both the planner's own. A sprint's start is taken as planned (planner.ts lays sprints end to
// end on weekdays and lets holidays cut their capacity instead of moving them). Lead time counts real working days with
// isBusinessDay, the calendar the plan states for testing and go-live: Monday to Friday, less US federal public holidays
// on their observed dates and the year-end break. So no lead time is spent on a day a review team is not at work.
import { DUE_SOON_DAYS, type GateTiming } from '../../../shared/gates.ts';
import { isBusinessDay } from '../plan/holidays.ts';

const parse = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00Z`);
const fmt = (d: Date) => d.toISOString().slice(0, 10);
const step = (d: Date, n: number) => new Date(d.getTime() + n * 86400000);

/**
 * `n` working days before a date. The date itself is not counted: one working day before a Monday is the Friday.
 * n = 0 gives the date itself, or the last working day before it when it is not a working day.
 */
export function subtractBusinessDays(iso: string, n: number): string {
  let d = parse(iso);
  while (n === 0 && !isBusinessDay(d)) d = step(d, -1);
  for (let left = n; left > 0;) { d = step(d, -1); if (isBusinessDay(d)) left--; }
  return fmt(d);
}

/** Working days after `from`, up to and including `to`. 0 when `to` is not later. */
export function businessDaysUntil(from: string, to: string): number {
  let n = 0;
  for (let d = step(parse(from), 1); fmt(d) <= to; d = step(d, 1)) if (isBusinessDay(d)) n++;
  return n;
}

export function timing(requestBy: string | undefined, today: string): GateTiming {
  if (!requestBy) return 'no-date';
  if (requestBy < today) return 'overdue';
  return businessDaysUntil(today, requestBy) <= DUE_SOON_DAYS ? 'due-soon' : 'later';
}

/** The calendar date where the server runs, not the UTC one, so an evening is not already tomorrow. */
export function localToday(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}
