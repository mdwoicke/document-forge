// The working-day calendar the plan assumes: Monday to Friday, less US federal public holidays (on their observed
// dates) and the year-end holiday from 24 December to 1 January. Pure date arithmetic on UTC dates, no model.

export const HOLIDAY_CALENDAR = 'US federal public holidays on their observed dates, plus the year-end break from 24 December to 1 January';

function utc(y: number, m: number, d: number): Date { return new Date(Date.UTC(y, m, d)); }
function iso(d: Date): string { return d.toISOString().slice(0, 10); }
/** The n-th (1-based) given weekday (0 = Sunday) of a month. */
function nthWeekday(y: number, m: number, weekday: number, n: number): Date {
  const first = utc(y, m, 1);
  const shift = (weekday - first.getUTCDay() + 7) % 7;
  return utc(y, m, 1 + shift + (n - 1) * 7);
}
function lastWeekday(y: number, m: number, weekday: number): Date {
  const last = utc(y, m + 1, 0);
  const shift = (last.getUTCDay() - weekday + 7) % 7;
  return utc(y, m, last.getUTCDate() - shift);
}
/** A Saturday holiday is observed on the Friday before, a Sunday holiday on the Monday after. */
function observed(d: Date): Date {
  const w = d.getUTCDay();
  if (w === 6) return utc(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - 1);
  if (w === 0) return utc(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return d;
}

const memo = new Map<number, Map<string, string>>();

/** ISO date -> holiday name, for the US federal holidays observed in a calendar year. */
export function usFederalHolidays(year: number): Map<string, string> {
  const hit = memo.get(year);
  if (hit) return hit;
  const list: [Date, string][] = [
    [observed(utc(year, 0, 1)), "New Year's Day"],
    [nthWeekday(year, 0, 1, 3), 'Martin Luther King Jr. Day'],
    [nthWeekday(year, 1, 1, 3), "Washington's Birthday (Presidents' Day)"],
    [lastWeekday(year, 4, 1), 'Memorial Day'],
    [observed(utc(year, 5, 19)), 'Juneteenth'],
    [observed(utc(year, 6, 4)), 'Independence Day'],
    [nthWeekday(year, 8, 1, 1), 'Labor Day'],
    [nthWeekday(year, 9, 1, 2), 'Columbus Day'],
    [observed(utc(year, 10, 11)), 'Veterans Day'],
    [nthWeekday(year, 10, 4, 4), 'Thanksgiving Day'],
    [observed(utc(year, 11, 25)), 'Christmas Day'],
  ];
  const out = new Map<string, string>();
  for (const [d, name] of list) out.set(iso(d), name);
  // New Year's Day of the next year observed on 31 December of this one
  const nextNy = observed(utc(year + 1, 0, 1));
  if (nextNy.getUTCFullYear() === year) out.set(iso(nextNy), "New Year's Day");
  memo.set(year, out);
  return out;
}

/** The federal holiday on a date, or undefined. */
export function federalHoliday(d: Date): string | undefined {
  return usFederalHolidays(d.getUTCFullYear()).get(iso(d));
}

/** Year-end break: 24 December to 1 January inclusive. */
export function inYearEndBreak(d: Date): boolean {
  const m = d.getUTCMonth();
  const day = d.getUTCDate();
  return (m === 11 && day >= 24) || (m === 0 && day <= 1);
}

/** Why a weekday is not worked (a holiday name or the year-end break), or undefined for a normal working day. */
export function nonWorkingReason(d: Date): string | undefined {
  const w = d.getUTCDay();
  if (w === 0 || w === 6) return 'weekend';
  if (inYearEndBreak(d)) return federalHoliday(d) ?? 'year-end break';
  return federalHoliday(d);
}

/** True for Monday to Friday that is neither a federal holiday nor in the year-end break. */
export function isBusinessDay(d: Date): boolean { return !nonWorkingReason(d); }

/** The same day when it is a business day, otherwise the next one. */
export function nextBusinessDay(d: Date): Date {
  let x = d;
  while (!isBusinessDay(x)) x = utc(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate() + 1);
  return x;
}

/** Move n business days forward from a business day (n = 0 returns the next business day itself). */
export function addBusinessDays(d: Date, n: number): Date {
  let x = nextBusinessDay(d);
  let left = n;
  while (left > 0) { x = utc(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate() + 1); if (isBusinessDay(x)) left--; }
  return x;
}

/** Weekdays between two ISO dates (inclusive) that are holidays, with their names. */
export function holidaysBetween(startIso: string, endIso: string): { date: string; name: string }[] {
  const out: { date: string; name: string }[] = [];
  const [y, m, d] = startIso.split('-').map(Number);
  for (let x = utc(y, m - 1, d); iso(x) <= endIso; x = utc(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate() + 1)) {
    const why = nonWorkingReason(x);
    if (why && why !== 'weekend') out.push({ date: iso(x), name: why });
  }
  return out;
}
