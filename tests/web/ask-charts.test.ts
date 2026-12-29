// Ask Forge: chart arithmetic, and where the pill, the panel and the toasts go.
import { describe, expect, it } from 'vitest';
import { barPct, linePath, niceMax, num, ringSlices, sharePct, ticks, withUnit } from '../../web/src/ask/charts/math.ts';
import { place, type Room } from '../../web/src/ask/dock.ts';

describe('numbers', () => {
  it('are written in full', () => { expect([num(1234), num(2.345), num(NaN), withUnit(5, '%'), withUnit(5, 'points'), withUnit(5)]).toEqual(['1,234', '2.3', '0', '5%', '5 points', '5']); });
  it('bars: zero draws nothing, a small value is still seen, the longest is full', () => {
    expect([barPct(0, 10), barPct(1, 10_000), barPct(5, 10), barPct(10, 10), barPct(3, 0), barPct(-2, 10)]).toEqual([0, 1.5, 50, 100, 0, 0]);
  });
  it('shares never round a part away or up to the whole', () => { expect([sharePct(0, 9), sharePct(1, 900), sharePct(899, 900), sharePct(9, 9), sharePct(1, 3), sharePct(1, 0)]).toEqual(['0%', 'under 1%', 'over 99%', '100%', '33%', '0%']); });
  it('axis tops are round and never too low', () => { for (const v of [0.4, 1, 3, 7, 12, 26, 99, 101, 1204]) expect(niceMax(v)).toBeGreaterThanOrEqual(v); expect([niceMax(0), niceMax(26), niceMax(101)]).toEqual([1, 50, 200]); });
  it('ticks keep both ends', () => { expect([ticks(0, 5), ticks(1, 5), ticks(3, 5), ticks(24, 4)]).toEqual([[], [0], [0, 1, 2], [0, 8, 15, 23]]); });
});

describe('ring and line', () => {
  it('slices go once round, with a gap between them', () => {
    const s = ringSlices([1, 1, 2], 100, 2);
    expect(s).toEqual([{ index: 0, from: 1, len: 23 }, { index: 1, from: 26, len: 23 }, { index: 2, from: 51, len: 48 }]);
  });
  it('one slice is a whole ring, zeros are left out, nothing is nothing', () => {
    expect(ringSlices([0, 7, 0], 100, 2)).toEqual([{ index: 1, from: 0, len: 100 }]);
    expect(ringSlices([0, 0], 100, 2)).toEqual([]); expect(ringSlices([], 100, 2)).toEqual([]);
  });
  it('a missing value breaks the line', () => { expect(linePath([1, null, 2, 3], (i) => i, (v) => v)).toBe('M0.0 1.0 M2.0 2.0 L3.0 3.0'); expect(linePath([null], (i) => i, (v) => v)).toBe(''); });
});

describe('place', () => {
  const desk: Room = { vw: 1440, vh: 900, top: 52, right: 1060, bottom: 840, gateTop: 840 };
  it('the pill and the panel sit in the work area, clear of the gate and the source panel', () => {
    const d = place(desk, false, true);
    expect(d.pill.right).toBeGreaterThanOrEqual(1440 - 1060); expect(d.pill.bottom).toBeGreaterThanOrEqual(900 - 840);
    expect(d.panel).toEqual({ right: 396, bottom: 76, width: 420, height: 756 });
    expect(place(desk, true, true).panel.width).toBe(760);
  });
  it('above a short trace strip; over the cards of a tall one, still above the gate', () => {
    expect(place({ ...desk, bottom: 600, traceHead: 640 }, false, true).panel).toMatchObject({ bottom: 316, height: 516 });
    // a short window: the panel shrinks above the strip instead of lying on its buttons
    const small = place({ vw: 1024, vh: 600, top: 52, right: 988, bottom: 392, gateTop: 536, traceHead: 427 }, false, true).panel;
    expect(600 - small.bottom).toBeLessThanOrEqual(392); expect(small.height).toBeGreaterThanOrEqual(300);
    const tall = place({ ...desk, bottom: 100, traceHead: 140 }, false, true);
    expect(tall.panel).toMatchObject({ bottom: 76, height: 668 }); expect(tall.panel.height + tall.panel.bottom).toBeLessThanOrEqual(900 - 140);
    expect(tall.pill.bottom + 38).toBeLessThanOrEqual(900 - 52);
  });
  it('never leaves the window, whatever its size', () => {
    for (const vw of [700, 820, 1024, 1440]) for (const vh of [420, 600, 900]) for (const wide of [true, false]) {
      const p = place({ vw, vh, top: 52, right: vw - 380, bottom: vh - 60, gateTop: vh - 60 }, wide, true).panel;
      expect(p.right).toBeGreaterThanOrEqual(0); expect(p.bottom).toBeGreaterThanOrEqual(0);
      expect(p.right + p.width).toBeLessThanOrEqual(vw); expect(p.bottom + p.height).toBeLessThanOrEqual(vh);
    }
  });
  it('toasts: above the pill, beside the open panel, or at the top when there is no room', () => {
    expect(place(desk, false, false).toasts).toMatchObject({ bottom: 124 });
    expect(place(desk, false, true).toasts).toEqual({ right: 828, bottom: 76 });
    expect(place({ ...desk, vw: 900, right: 864 }, true, true).toasts).toHaveProperty('top');
    const phone = place({ vw: 390, vh: 844, top: 52, right: 354, bottom: 700, gateTop: 700 }, false, true);
    expect(phone.phone).toBe(true); expect(phone.toasts).toHaveProperty('top');
  });
});
