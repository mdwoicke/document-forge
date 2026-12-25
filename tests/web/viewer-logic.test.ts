// The maths of the diagram viewer: opening view, zoom around a point, panning limits, keys, and saved pictures.
import { describe, expect, test } from 'vitest';
import {
  CORNER_SLACK, MAX, MIN, MIN_READABLE, PAD, SLACK, STEP, STEP_SCALE, centreOn, clampPose, clampScale, isPartial, keyAct, minimapScale, openPose, openScale, percent, pictureName, pngPlan,
  reachesOut, revealPose, sameInk, shownBox, slug, statusWords, viewHeight, wheelFactor, wheelPx, wholePose, wholeScale, wrapLine, zoomAt, type Pose, type Size, stepPose, stepScale,
} from '../../web/src/components/viewer/viewer-logic.ts';

const view: Size = { w: 1000, h: 600 };

describe('the opening view', () => {
  test('fits the width, never above 100% and never under 75%', () => {
    expect(openScale(1000, 500)).toBe(1);
    expect(openScale(2500, 1100)).toBe(1);
    expect(openScale(1000, 1250)).toBeCloseTo(0.8);
    expect(openScale(1000, 4000)).toBe(MIN_READABLE);
    expect(openScale(0, 500)).toBe(1);
    expect(openScale(500, Number.NaN)).toBe(1);
  });
  test('a small drawing is centred across and starts at the top', () => {
    expect(openPose({ w: 400, h: 200 }, view)).toEqual({ s: 1, x: 300, y: PAD });
    expect(openPose({ w: 400, h: 5000 }, view)).toEqual({ s: 1, x: 300, y: PAD });
  });
  test('a drawing that is too wide shows the part around the anchor, with no empty room beside it', () => {
    const wide: Size = { w: 4000, h: 300 };
    expect(openPose(wide, view)).toEqual({ s: 0.75, x: -1000, y: PAD });
    expect(openPose(wide, view, { x: 0, y: 0, w: 100, h: 40 }).x).toBe(0);
    expect(openPose(wide, view, { x: 3900, y: 0, w: 100, h: 40 }).x).toBe(1000 - 3000);
    const p = openPose(wide, view, { x: 1500, y: 0, w: 100, h: 40 });
    expect(p.x + 1550 * p.s).toBeCloseTo(500); // in the middle
  });
  test('the height on the page follows the drawing up to a cap', () => {
    expect(viewHeight(200, 1, 900)).toBe(200 + 2 * PAD);
    expect(viewHeight(200.4, 0.8, 900)).toBe(Math.ceil(200.4 * 0.8 + 2 * PAD));
    expect(viewHeight(5000, 1, 900)).toBe(648);
    expect(viewHeight(5000, 1, 2000)).toBe(860);
    expect(viewHeight(5000, 1, 300)).toBe(320);
    expect(viewHeight(5000, 1, 900, true)).toBe(520);
    expect(viewHeight(5000, 1, 600, true)).toBe(432);
  });
});

describe('whole, zoom and pan', () => {
  test('whole shows everything, down to the smallest scale, and does not enlarge', () => {
    expect(wholeScale(view, { w: 100, h: 100 })).toBe(1);
    const tall: Size = { w: 1085, h: 3131 };
    const p = wholePose(tall, view);
    expect(tall.h * p.s + 2 * PAD).toBeCloseTo(600);
    expect(isPartial(tall, view, p.s)).toBe(false);
    expect(p.x).toBeCloseTo((1000 - tall.w * p.s) / 2);
    expect(wholeScale(view, { w: 1e6, h: 10 })).toBe(MIN);
  });
  test('scales stay within the limits', () => {
    expect(clampScale(99)).toBe(MAX);
    expect(clampScale(0)).toBe(MIN);
    expect(clampScale(Number.NaN)).toBe(1);
  });
  test('zooming keeps the point under the pointer still', () => {
    const p: Pose = { x: -120, y: -340, s: 0.8 };
    for (const s of [0.1, 0.5, 1, 2.2, 3]) {
      const q = zoomAt(p, s, 310, 220);
      expect((310 - q.x) / q.s).toBeCloseTo((310 - p.x) / p.s);
      expect((220 - q.y) / q.s).toBeCloseTo((220 - p.y) / p.s);
    }
    // past the limit the point still does not drift
    const q = zoomAt(p, 50, 310, 220);
    expect(q.s).toBe(MAX);
    expect((310 - q.x) / q.s).toBeCloseTo((310 - p.x) / p.s);
  });
  test('a drawing that fits stays put; a larger one stops a little past its edge', () => {
    expect(clampPose({ x: 900, y: -900, s: 1 }, { w: 400, h: 200 }, view)).toEqual({ s: 1, x: 300, y: PAD });
    const big: Size = { w: 2000, h: 3000 };
    expect(clampPose({ x: 1e7, y: 1e7, s: 1 }, big, view)).toEqual({ s: 1, x: SLACK, y: SLACK });
    expect(clampPose({ x: -1e7, y: -1e7, s: 1 }, big, view)).toEqual({ s: 1, x: 1000 - 2000 - SLACK, y: 600 - 3000 - SLACK });
    expect(clampPose({ x: -50, y: -60, s: 1 }, big, view)).toEqual({ s: 1, x: -50, y: -60 });
  });
  test('reveal leaves what is in sight alone and centres what is not', () => {
    const big: Size = { w: 2000, h: 3000 };
    const p: Pose = { x: 0, y: 0, s: 1 };
    expect(revealPose(p, { x: 100, y: 100, w: 50, h: 50 }, big, view)).toEqual(p);
    const q = revealPose(p, { x: 1200, y: 1500, w: 20, h: 20 }, big, view);
    expect([q.x + 1210, q.y + 1510, q.s]).toEqual([500, 300, 1]);
    // only the direction that needs it moves
    expect(revealPose(p, { x: 100, y: 1500, w: 20, h: 20 }, big, view).x).toBe(0);
    // larger than the view: its top left corner
    expect(revealPose({ x: 0, y: 0, s: 1 }, { x: 300, y: 700, w: 100, h: 900 }, big, view).y).toBe(8 - 700);
  });
  test('reveal keeps clear of a strip that covers the top of the view', () => {
    const big: Size = { w: 2000, h: 3000 };
    const p: Pose = { x: 0, y: -400, s: 1 };
    const under = { x: 100, y: 420, w: 24, h: 24 }; // 20 px from the top of the view
    expect(revealPose(p, under, big, view)).toEqual(p);
    const q = revealPose(p, under, big, view, 8, 50);
    expect(q.y + under.y).toBeGreaterThanOrEqual(50);
    expect(q.y + under.y + under.h).toBeLessThanOrEqual(600 - 8);
    expect(revealPose(p, { ...under, y: 460 }, big, view, 8, 50)).toEqual(p);
    // too tall for what is left: its top, just under the strip
    expect(revealPose(p, { ...under, y: 1500, h: 580 }, big, view, 8, 50).y).toBe(50 - 1500);
  });
  describe('a minimap in the bottom right corner', () => {
    const corner: Size = { w: 190, h: 240 };
    const at = (q: Pose, b: { x: number; y: number; w: number; h: number }) => ({ l: q.x + b.x * q.s, t: q.y + b.y * q.s, r: q.x + (b.x + b.w) * q.s, b: q.y + (b.y + b.h) * q.s });
    /** Inside the view, under the strip, and above or to the left of the map. */
    const clear = (q: Pose, b: { x: number; y: number; w: number; h: number }, v: Size, top: number) => {
      const r = at(q, b);
      return r.l >= 0 && r.r <= v.w && r.t >= top && r.b <= v.h && (r.r <= v.w - corner.w || r.b <= v.h - corner.h);
    };
    test('what is in sight but under the map moves clear of it, the shorter way', () => {
      const big: Size = { w: 2000, h: 3000 }, p: Pose = { x: 0, y: 0, s: 1 };
      const near = { x: 815, y: 500, w: 24, h: 24 }; // just inside the map's left edge
      expect(revealPose(p, near, big, view)).toEqual(p);
      const q = revealPose(p, near, big, view, 8, 0, corner);
      expect(clear(q, near, view, 0)).toBe(true);
      const beside = { x: 700, y: 500, w: 24, h: 24 };
      expect(revealPose(p, beside, big, view, 8, 0, corner)).toEqual(p);
    });
    test('every place of every drawing can be brought clear, its last corner too', () => {
      for (const v of [{ w: 700, h: 648 }, { w: 316, h: 648 }, { w: 1300, h: 648 }, { w: 1440, h: 800 }]) for (const c of [{ w: 1440, h: 2240 }, { w: 400, h: 2000 }, { w: 3000, h: 400 }]) for (const s of [0.75, 1, 2]) {
        const top = 50 * s;
        // a pin sits on the corner of a box, and boxes keep 20 px from the drawing's edge
        for (let x = 40; x <= c.w - 20; x += (c.w - 60) / 8) for (let y = 70; y <= c.h; y += (c.h - 70) / 8) {
          const pin = { x: x - 12 / s, y: y - 12 / s, w: 24 / s, h: 24 / s };
          for (const from of [{ x: 0, y: 8, s }, { x: -c.w * s, y: -c.h * s, s }]) {
            const start = clampPose(from, c, v, corner);
            if (c.w * s + 24 <= v.w && c.h * s <= v.h - 2 * PAD) continue; // all in sight: there is no map
            const q = revealPose(start, pin, c, v, 8, top, corner);
            expect(clear(q, pin, v, top), JSON.stringify({ v, c, s, pin, q })).toBe(true);
          }
        }
      }
    });
    test('the drawing can be pulled past the map and no further', () => {
      const big: Size = { w: 2000, h: 3000 };
      expect(clampPose({ x: -1e7, y: -1e7, s: 1 }, big, view, corner)).toEqual({ s: 1, x: 1000 - 2000 - 190 - CORNER_SLACK, y: 600 - 3000 - 240 - CORNER_SLACK });
      expect(clampPose({ x: 1e7, y: 1e7, s: 1 }, big, view, corner)).toEqual({ s: 1, x: SLACK, y: SLACK });
    });
  });
  test('wheel: a notch is one step either way, a pinch is gentle, any unit', () => {
    expect(wheelFactor(-100)).toBeCloseTo(STEP);
    expect(wheelFactor(100)).toBeCloseTo(1 / STEP);
    expect(wheelFactor(-5000)).toBeCloseTo(STEP);
    expect(wheelFactor(-2)).toBeCloseTo(Math.exp(0.02));
    expect(wheelFactor(0)).toBe(1);
    expect(wheelPx(3, 1)).toBe(48);
    expect(wheelFactor(-3, 1)).toBeCloseTo(STEP);
  });
});

describe('what the toolbar and the minimap say', () => {
  const big: Size = { w: 2000, h: 3000 };
  test('words', () => {
    expect(statusWords({ w: 400, h: 200 }, view, 1)).toBe('');
    expect(statusWords(big, view, 1)).toBe('Part of the diagram is shown');
    expect(statusWords(big, view, 0.75)).toBe('Part of the diagram is shown');
    expect(statusWords(big, view, 0.18)).toBe('Small text: zoom in to read');
    expect(percent(0.8249)).toBe('82%');
  });
  test('the frame in the minimap is the part in sight, cut to the drawing', () => {
    expect(shownBox({ x: -500, y: -1000, s: 1 }, big, view)).toEqual({ x: 500, y: 1000, w: 1000, h: 600 });
    expect(shownBox({ x: 40, y: 40, s: 1 }, big, view)).toEqual({ x: 0, y: 0, w: 960, h: 560 });
    expect(shownBox({ x: 300, y: 8, s: 1 }, { w: 400, h: 200 }, view)).toEqual({ x: 0, y: 0, w: 400, h: 200 });
  });
  test('the minimap keeps the drawing\'s shape within 168 by 220', () => {
    expect(minimapScale({ w: 1680, h: 100 })).toBeCloseTo(0.1);
    expect(minimapScale({ w: 100, h: 2200 })).toBeCloseTo(0.1);
    expect(minimapScale({ w: 0, h: 10 })).toBe(0);
  });
  test('a point chosen in the minimap comes to the middle', () => {
    const p = centreOn({ x: 0, y: 0, s: 2 }, 900, 1400, big, view);
    expect([p.x + 1800, p.y + 2800]).toEqual([500, 300]);
  });
});

describe('keys', () => {
  const k = (key: string, o: object = {}) => keyAct({ key, ...o }, 500);
  test('arrows, pages, zoom, fit, whole, full screen', () => {
    expect(k('ArrowRight')).toEqual({ pan: [-60, 0] });
    expect(k('ArrowUp', { shiftKey: true })).toEqual({ pan: [0, 240] });
    expect(k('PageDown')).toEqual({ pan: [0, -450] });
    expect(k('Home')).toEqual({ do: 'top' });
    expect(k('+', { shiftKey: true })).toEqual({ do: 'in' });
    expect(k('=')).toEqual({ do: 'in' });
    expect(k('-')).toEqual({ do: 'out' });
    expect(k('0', { code: 'Digit0' })).toEqual({ do: 'fit' });
    expect(k(')', { code: 'Digit0', shiftKey: true })).toEqual({ do: 'whole' });
    expect(k('F', { shiftKey: true })).toEqual({ do: 'full' });
  });
  test('other digits, letters and browser shortcuts are not the viewer\'s', () => {
    for (const d of ['1', '2', '8', '9', 'a', 'j', 'Enter', 'Escape', 'Tab', '[']) expect(k(d)).toBeUndefined();
    expect(k('0', { ctrlKey: true, code: 'Digit0' })).toBeUndefined();
    expect(k('+', { ctrlKey: true })).toBeUndefined();
    expect(k('ArrowLeft', { altKey: true })).toBeUndefined();
  });
});

describe('saved pictures', () => {
  test('twice the size when it fits, else the largest that does, never under natural size', () => {
    expect(pngPlan(1000, 2000)).toEqual({ scale: 2 });
    expect(pngPlan(1000, 16384)).toEqual({ scale: 1 });
    expect(pngPlan(500, 12000)).toEqual({ scale: 16384 / 12000 });
    expect(pngPlan(1000, 16385)).toEqual({ tooLarge: true });
    // a chain of 100 steps: the area is what limits it, and it is still larger than natural size
    const chain = pngPlan(1360, 9176) as { scale: number };
    expect(chain.scale).toBeCloseTo(Math.sqrt(32e6 / (1360 * 9176)));
    expect(chain.scale).toBeGreaterThan(1.5);
    const area = pngPlan(5000, 5000) as { scale: number };
    expect(area.scale).toBeCloseTo(Math.sqrt(32e6 / 25e6));
    expect(pngPlan(6000, 6000)).toEqual({ tooLarge: true });
    for (const [w, h] of [[0, 10], [-1, 10], [Number.NaN, 10], [Infinity, 10]]) expect(pngPlan(w, h)).toEqual({ tooLarge: true });
  });
  const pic = (w: number, h: number, black: (x: number, y: number) => boolean, alpha = 255) => {
    const d = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const c = black(x, y) ? 0 : 255; d.set([c, c, c, alpha], (y * w + x) * 4); }
    return d;
  };
  test('a blank, cut or see-through picture is caught', () => {
    const all = pic(60, 60, (x) => x % 10 === 0);
    expect(sameInk(all, all, 60, 60)).toBe(true);
    expect(sameInk(pic(60, 60, () => false), all, 60, 60)).toBe(false);
    expect(sameInk(pic(60, 60, (x, y) => x % 10 === 0 && y < 40), all, 60, 60)).toBe(false);
    expect(sameInk(pic(60, 60, (x) => x % 10 === 0, 0), all, 60, 60)).toBe(false);
    expect(sameInk(new Uint8ClampedArray(0), all, 60, 60)).toBe(false);
  });
  test('file names', () => {
    expect(pictureName('HEFI', 'FLW-01', 'Eligibility: file intake & checks', 'svg')).toBe('HEFI-FLW-01-eligibility-file-intake-checks.svg');
    expect(pictureName('HEFI', '../FLW/1', '', 'png')).toBe('HEFI--FLW-1.png');
    expect(slug('Caf\u00e9 \u2192 R\u00e9sum\u00e9')).toBe('cafe-resume');
    expect(slug('a'.repeat(59) + ' bcd')).toBe('a'.repeat(59));
    expect(slug('x'.repeat(200))).toHaveLength(60);
    expect(slug('\u0639\u0631\u0628\u064a')).toBe('');
  });
  test('addresses and code in a style or attribute are recognised, also when disguised', () => {
    for (const bad of ['url(http://x.test/a)', 'fill:url( "https://x.test" )', "url('//x.test')", 'url(data:text/html,x)', '@import "x.css"', 'width: expression(alert(1))', 'javascript:alert(1)', 'java\nscript:alert(1)',
      'u\\72l(http://x.test)', 'u\\000072 l(http://x.test)', '\\75\\72\\6c(http://x.test)', '@im/**/port "x"', '@\\69mport "x"', 'image-set("http://x.test/a.png" 1x)', 'URL(HTTP://X.TEST)', 'url()', 'url(#a) url(http://x.test)']) expect(reachesOut(bad), bad).toBe(true);
    for (const ok of ['url(#arrow)', 'url("#arrow")', "marker-end:url('#m_1-end')", 'fill:#fff;stroke:rgb(1,2,3)', 'M0 0L10 10', 'Curly words (url) and import']) expect(reachesOut(ok), ok).toBe(false);
  });
  test('long lines wrap and nothing is lost', () => {
    const m = (s: string) => s.length;
    expect(wrapLine('one two three', 7, m)).toEqual(['one two', 'three']);
    expect(wrapLine('a abcdefghij b', 4, m)).toEqual(['a', 'abcd', 'efgh', 'ij b']);
    expect(wrapLine('   ', 4, m)).toEqual([]);
  });
});

describe('one step brought close', () => {
  const view = { w: 1150, h: 800 }, content = { w: 1400, h: 2400 }, box = { x: 500, y: 900, w: 200, h: 74 };
  const mid = (p: { x: number; y: number; s: number }, b = box) => [p.x + (b.x + b.w / 2) * p.s, p.y + (b.y + b.h / 2) * p.s];
  test('is large, and in the middle of the room under the lane names', () => {
    const p = stepPose(box, content, view, 48);
    expect(p.s).toBe(STEP_SCALE);
    const [x, y] = mid(p);
    expect(x).toBeCloseTo(575);
    expect(y).toBeCloseTo((800 + 48 * STEP_SCALE) / 2);
  });
  test('is never larger than the view', () => {
    const small = { w: 300, h: 320 };
    const s = stepScale(box, small, 48);
    expect(box.w * s).toBeLessThanOrEqual(small.w);
    expect((box.h + 48) * s).toBeLessThanOrEqual(small.h);
  });
  test('keeps the scale the person chose, unless the next step would not fit at it', () => {
    expect(stepPose(box, content, view, 48, undefined, 1.5).s).toBe(1.5);
    expect(stepPose(box, content, view, 48, undefined, 4).s).toBe(4);
    const wide = { ...box, w: 600 };
    const p = stepPose(wide, content, view, 48, undefined, 5);
    expect(wide.w * p.s).toBeLessThanOrEqual(view.w);
  });
  test('has keys of its own', () => {
    expect(keyAct({ key: 'z' }, 800)).toEqual({ do: 'step' });
    expect(keyAct({ key: 'n' }, 800)).toEqual({ do: 'next' });
    expect(keyAct({ key: 'p' }, 800)).toEqual({ do: 'prev' });
    expect(keyAct({ key: 'z', ctrlKey: true }, 800)).toBeUndefined();
  });
});
