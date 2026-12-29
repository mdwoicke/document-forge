// The rewind screen's own arithmetic: stops, days, keys, the address, the skyline and the words.
import { describe, expect, it } from 'vitest';
import type { MomentKind, RewindMoment } from '../../shared/rewind.ts';
import { days, indexOf, keyTarget, legendOf, nearest, place, restMs, sinceWords, skyline, tookWords, valueText } from '../../web/src/screens/rewind/rewind-logic.ts';

// local times, so the days hold whatever time zone the test runs in
const at = (day: number, hour: number, min = 0) => new Date(2026, 11, day, hour, min).toISOString();
const mk = (when: string, title: string, total: number, kind: MomentKind = 'run'): RewindMoment => ({ at: when, from: when, kind, title, lines: [], added: 0, changed: 0, removed: 0, addedKinds: {}, total });
const ms = [mk(at(14, 9), 'Created', 0, 'other'), mk(at(14, 10), 'A', 50), mk(at(14, 23, 59), 'B', 100), mk(at(15, 0, 1), 'C', 80, 'approval'), mk(at(18, 8), 'D', 90), mk(at(25, 7), 'Now', 90, 'now')];

describe('stops', () => {
  it('are spaced evenly and found again from a point', () => {
    expect(ms.map((_, i) => nearest(place(i, ms.length), ms.length))).toEqual([0, 1, 2, 3, 4, 5]);
    expect(nearest(-3, 6)).toBe(0); expect(nearest(9, 6)).toBe(5); expect(nearest(0.29, 6)).toBe(1);
    expect(place(0, 1)).toBe(0);
  });
  it('come from an address by the last one at or before it', () => {
    expect(indexOf(ms, null)).toBe(5); expect(indexOf(ms, 'now')).toBe(5);
    expect(indexOf(ms, ms[2].at)).toBe(2);
    expect(indexOf(ms, at(16, 12))).toBe(3);
    expect(indexOf(ms, at(1, 1))).toBe(0);
    expect(indexOf(ms, at(28, 1))).toBe(5);
  });
  it('group into the days of the reader', () => { expect(days(ms).map((d) => [d.first, d.last])).toEqual([[0, 2], [3, 3], [4, 4], [5, 5]]); });
});

describe('keys', () => {
  it('step, jump by day and go to the ends', () => {
    expect(keyTarget('ArrowRight', 2, ms)).toBe(3); expect(keyTarget('ArrowRight', 5, ms)).toBe(5);
    expect(keyTarget('ArrowLeft', 0, ms)).toBe(0);
    expect(keyTarget('PageUp', 0, ms)).toBe(3); expect(keyTarget('PageUp', 5, ms)).toBe(5);
    expect(keyTarget('PageDown', 4, ms)).toBe(3); expect(keyTarget('PageDown', 2, ms)).toBe(0); expect(keyTarget('PageDown', 0, ms)).toBe(0);
    expect(keyTarget('Home', 3, ms)).toBe(0); expect(keyTarget('End', 0, ms)).toBe(5);
    expect(keyTarget('a', 0, ms)).toBeUndefined();
  });
});

describe('the skyline', () => {
  it('passes through every total exactly', () => {
    const s = skyline(ms);
    expect(s.y).toEqual([100, 50, 0, 20, 10, 10]);
    expect(s.line.startsWith('M0 100 C10 100 10 50 20 50')).toBe(true);
    expect(s.area.endsWith('L100 100 L0 100 Z')).toBe(true);
    expect(skyline([mk(at(14, 9), 'x', 0)]).y).toEqual([100]);
  });
});

describe('words', () => {
  it('say the moment, the difference and the time it took', () => {
    expect(valueText(ms[1], 1, 6)).toMatch(/^A\. 14 December 2026, 10:00:00\. Stop 2 of 6\.$/);
    expect(valueText(ms[5], 5, 6)).toBe('Now. Stop 6 of 6.');
    expect([sinceWords(1, 85), sinceWords(5, 2), sinceWords(3, 3)]).toEqual(['+84 since', '3 fewer now', 'same as now']);
    expect(tookWords(at(14, 9), at(14, 9))).toBeUndefined();
    expect(tookWords(at(14, 9), at(14, 9, 1))).toBe('It took 60 seconds.');
    expect(tookWords(at(14, 9), at(14, 9, 33))).toBe('It took 33 minutes.');
    expect([restMs('1'), restMs('4')]).toEqual([1000, 250]);
    expect(legendOf(ms)).toEqual(['run', 'approval', 'other', 'now']);
  });
});
