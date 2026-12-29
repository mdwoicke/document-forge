// Plain date arithmetic for worked examples. UTC only and never today's date, so the same card is dealt every time.
// Working days here are Monday to Friday. The cases start in March 2027. March and April have no US federal holiday.
const DAY = 86_400_000;
const NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export const FRIDAY = '2027-03-05';
export const MONDAY = '2027-03-01';
const at = (iso: string) => new Date(`${iso}T00:00:00Z`);
export const addDays = (iso: string, n: number) => new Date(at(iso).getTime() + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((at(to).getTime() - at(from).getTime()) / DAY);
export const weekday = (iso: string) => NAMES[at(iso).getUTCDay()];
export const isWorkday = (iso: string) => { const d = at(iso).getUTCDay(); return d > 0 && d < 6; };
/** `n` working days after a day. The day itself is not counted. */
export function addWorkdays(iso: string, n: number): string {
  let d = iso;
  for (let left = n; left > 0;) { d = addDays(d, 1); if (isWorkday(d)) left--; }
  return d;
}
export const workdaysBetween = (from: string, to: string) => { let n = 0; for (let d = addDays(from, 1); d <= to; d = addDays(d, 1)) if (isWorkday(d)) n++; return n; };
/** "Friday 5 March 2027", or without the year once a case has named it. */
export const say = (iso: string, year = true) => { const d = at(iso); return `${NAMES[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${year ? ` ${d.getUTCFullYear()}` : ''}`; };
/** Minutes past midnight to and from "HH:MM". */
export const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
export const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
