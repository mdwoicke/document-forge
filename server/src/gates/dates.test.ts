// Review gates: counting working days back from a sprint start, and the status against a given today.
import { describe, expect, it } from 'vitest';
import { businessDaysUntil, localToday, subtractBusinessDays, timing } from './dates.ts';
import { isBusinessDay } from '../plan/holidays.ts';

describe('subtractBusinessDays', () => {
  it('does not count the day itself, and skips weekends', () => {
    expect(subtractBusinessDays('2027-03-15', 1)).toBe('2027-03-12');
    expect(subtractBusinessDays('2027-03-15', 5)).toBe('2027-03-08');
  });
  it('crosses the year-end break without using it up', () => {
    // 24 December to 1 January is not worked: the working day before Mon 4 Jan 2027 is Wed 23 Dec 2026
    expect(subtractBusinessDays('2027-01-04', 1)).toBe('2026-12-23');
    expect(subtractBusinessDays('2027-01-04', 10)).toBe('2026-12-10');
  });
  it('skips a federal holiday', () => {
    // Thu 26 Nov 2026 is Thanksgiving
    expect(subtractBusinessDays('2026-11-30', 2)).toBe('2026-11-25');
  });
  it('counts back from a sprint that starts on a holiday', () => {
    // Mon 18 Jan 2027 is Martin Luther King Jr. Day
    expect(subtractBusinessDays('2027-01-18', 10)).toBe('2027-01-04');
  });
  it('a lead time of 0 is the start day, or the last working day before it', () => {
    expect(subtractBusinessDays('2027-03-15', 0)).toBe('2027-03-15');
    expect(subtractBusinessDays('2027-01-18', 0)).toBe('2027-01-15');
  });
  it('always lands on a working day, up to the longest lead time', () => {
    for (const n of [1, 37, 120, 250]) {
      const d = subtractBusinessDays('2027-08-16', n);
      expect(isBusinessDay(new Date(`${d}T00:00:00Z`))).toBe(true);
      expect(businessDaysUntil(d, '2027-08-16')).toBe(n);
    }
  });
});

describe('timing against today', () => {
  it('is overdue only after the day, soon within 10 working days, then later', () => {
    expect(timing(undefined, '2027-03-01')).toBe('no-date');
    expect(timing('2027-03-01', '2027-03-02')).toBe('overdue');
    expect(timing('2027-03-01', '2027-03-01')).toBe('due-soon');
    expect(timing('2027-03-15', '2027-03-01')).toBe('due-soon');
    expect(timing('2027-03-16', '2027-03-01')).toBe('later');
  });
  it('today is the local calendar date', () => {
    expect(localToday(new Date(2026, 11, 19, 23, 30))).toBe('2026-12-19');
  });
});
