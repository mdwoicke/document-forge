// The requirement river's drawing: bars that fit and never overlap, bands that fill their bars, words that do not
// collide, and the two ways round. Also the words of the tab. Invented numbers only.
import { describe, expect, it } from 'vitest';
import type { Hole, LinkRequirement, TraceLinks } from '../../shared/tracelinks.ts';
import type { StageReady } from '../../shared/tracematrix.ts';
import { riverOf, type River } from '../../shared/river.ts';
import { BAR, GAP, MIN, layoutRiver, orientFor, share, wrap, type LayoutOptions, type Orient, type RiverLayout } from '../../web/src/screens/traceability/river/layout.ts';
import { asideText, bandName, dimmed, heading, legend, nodeName, pickOf, shareText } from '../../web/src/screens/traceability/river/river-logic.ts';
import { holeTiles } from '../../web/src/screens/traceability/trace-logic.ts';

const READY: StageReady = { requirements: true, backlog: true, tests: true };
/** A project of `total` counted requirements: the first few of each kind of gap, and how the rest stand on testing. */
function make(total: number, o: { noSource?: number; noStory?: number; noTest?: number; tested?: number; notYet?: number; ready?: StageReady } = {}): River {
  const ready = o.ready ?? READY;
  const id = (i: number) => `REQ-${String(i + 1).padStart(3, '0')}`;
  const noTest = o.noTest ?? 0;
  const requirements = Array.from({ length: total }, (_, i): LinkRequirement => {
    const has = ready.tests && i >= noTest;
    return {
      id: id(i), title: id(i), statement: `The kiosk shall do ${i}.`, outOfScope: false, stories: [], tests: has ? ['TC-1'] : [], uatTests: [], trace: { key: 'x', label: 'x' }, accepted: 'no-uat-test', status: 'approved',
      sources: [], tested: i < noTest ? 'no' : i < noTest + (o.tested ?? 0) ? 'yes' : i < noTest + (o.tested ?? 0) + (o.notYet ?? 0) ? 'no' : 'no-data',
    };
  });
  const holes = (kind: Hole['kind'], n = 0): Hole[] => Array.from({ length: n }, (_, i) => ({ kind, id: id(total - 1 - i), title: 'x', why: 'x' }));
  const links: TraceLinks = {
    projectKey: 'KIOSK', generatedAt: '', evidence: 'real', referenceSetAside: 0, requirements, stories: [], tests: [],
    holes: [...holes('requirement-no-source', o.noSource), ...holes('requirement-no-story', o.noStory), ...Array.from({ length: noTest }, (_, i): Hole => ({ kind: 'requirement-no-test', id: id(i), title: 'x', why: 'x' }))],
    totals: { requirements: total, outOfScope: 0, separate: 0, withStories: 0, withTests: 0, tested: 0, accepted: 0, stories: 0, storiesWithTests: 0, tests: 0 },
  };
  return riverOf(links, ready);
}

const RIVERS: [string, River][] = [
  ['105 requirements', make(105, { noSource: 2, noStory: 3, noTest: 4, tested: 3, notYet: 2 })],
  ['900 with one in each gap', make(900, { noSource: 1, noStory: 1, noTest: 1, tested: 1, notYet: 1 })],
  ['three', make(3, { noStory: 1, tested: 1, notYet: 1 })],
  ['one', make(1)],
  ['an even split', make(90, { noSource: 45, noStory: 45, noTest: 30, tested: 20, notYet: 20 })],
  ['nothing tested at all', make(40, { noTest: 40, noStory: 40 })],
  ['only requirements', make(60, { noSource: 5, ready: { requirements: true, backlog: false, tests: false } })],
  ['no backlog', make(60, { noTest: 5, ready: { requirements: true, backlog: false, tests: true } })],
];
const SIZES: LayoutOptions[] = [{ width: 640, orient: 'across' }, { width: 1040, orient: 'across' }, { width: 900, orient: 'across', scale: 1.4 }, { width: 250, orient: 'down' }, { width: 600, orient: 'down' }, { width: 420, orient: 'down', scale: 1.4 }];
const CASES = RIVERS.flatMap(([name, river]) => SIZES.map((o) => ({ name: `${name}, ${o.orient} at ${o.width}${o.scale ? ` and ${o.scale}` : ''}`, river, o })));
const crossOf = (o: Orient) => (r: { x: number; y: number; w: number; h: number }): [number, number] => (o === 'across' ? [r.y, r.y + r.h] : [r.x, r.x + r.w]);
const overlap = (a: RiverLayout['texts'][0]['box'], b: RiverLayout['texts'][0]['box']) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;

describe.each(CASES)('$name', ({ river, o }) => {
  const l = layoutRiver(river, o);
  const cross = crossOf(o.orient);
  it('draws every bar inside the picture, apart from its neighbours and at least the least size', () => {
    expect(l.bars.map((b) => b.id)).toEqual(river.nodes.map((n) => n.id));
    for (const b of l.bars) {
      expect(b.x).toBeGreaterThanOrEqual(0); expect(b.y).toBeGreaterThanOrEqual(0);
      expect(b.x + b.w).toBeLessThanOrEqual(l.width + 0.1); expect(b.y + b.h).toBeLessThanOrEqual(l.height + 0.1);
      const [from, to] = cross(b); expect(to - from).toBeGreaterThanOrEqual(MIN - 0.02);
    }
    for (const st of river.stations) {
      const own = l.bars.filter((b) => b.station === st.id).map(cross);
      own.slice(1).forEach(([from], i) => expect(from - own[i][1]).toBeGreaterThanOrEqual(GAP - 0.05));
    }
  });
  it('ends every band on its two bars, and fills each bar', () => {
    const head = o.orient === 'across' ? Math.min(...l.bars.map((b) => b.y)) : 0;
    const base = o.orient === 'across' ? Math.min(...l.bands.flatMap((b) => [b.start[0], b.end[0]]), Infinity) : 0;
    const shift = Number.isFinite(base) ? head - base : 0;
    for (const n of river.nodes) for (const side of ['from', 'to'] as const) {
      const own = l.bands.filter((b) => b[side] === n.id).map((b) => (side === 'from' ? b.start : b.end)).sort((a, b) => a[0] - b[0]);
      if (!own.length) continue;
      const [from, to] = cross(l.bars.find((b) => b.id === n.id)!);
      expect(own[0][0] + shift).toBeCloseTo(from, 0); expect(own.at(-1)![1] + shift).toBeCloseTo(to, 0);
      own.forEach(([a, b], i) => { expect(b - a).toBeGreaterThanOrEqual(MIN - 0.02); if (i) expect(a).toBeCloseTo(own[i - 1][1], 5); });
    }
  });
  it('keeps the words apart and inside the picture', () => {
    for (const [i, a] of l.texts.entries()) {
      expect(a.box.y, a.text).toBeGreaterThanOrEqual(-0.5); expect(a.box.y + a.box.h, a.text).toBeLessThanOrEqual(l.height + 0.5);
      expect(a.box.x + a.box.w, a.text).toBeLessThanOrEqual(l.width + 0.5);
      for (const b of l.texts.slice(i + 1)) expect(overlap(a.box, b.box), `"${a.text}" and "${b.text}"`).toBe(false);
      for (const b of l.bars) expect(overlap(a.box, b), `"${a.text}" and the bar ${b.id}`).toBe(false);
    }
  });
});

describe('the layout', () => {
  it('never runs the edge of a band through the words where it leaves its bar', () => {
    for (const [name, r] of RIVERS) for (const o of SIZES.filter((x) => x.orient === 'across')) {
      const l = layoutRiver(r, o);
      const head = l.bars[0].y - Math.min(...l.bands.filter((b) => b.from === l.bars[0].id).map((b) => b.start[0]), Infinity);
      for (const n of r.nodes) {
        const words = l.texts.filter((t) => t.node === n.id).map((t) => t.box);
        const top = Math.min(...words.map((b) => b.y)), bottom = Math.max(...words.map((b) => b.y + b.h));
        const own = l.bands.filter((b) => b.from === n.id);
        if (own.length && own.every((b) => b.start[1] - b.start[0] < bottom - top) && own.reduce((t, b) => t + b.start[1] - b.start[0], 0) >= bottom - top) continue; // many small bands: the words have a halo
        for (const b of own) for (const edge of b.start) expect(edge + head > top + 0.5 && edge + head < bottom - 0.5, `${name}: ${b.id}`).toBe(false);
      }
    }
  });
  it('draws one requirement among 900 at the least size', () => {
    const r = make(900, { tested: 1 });
    const bar = layoutRiver(r, { width: 1000, orient: 'across' }).bars.find((b) => b.id === 'result.tested')!;
    expect(bar.h).toBeCloseTo(MIN, 1);
  });
  it('keeps the same order both ways round', () => {
    const r = RIVERS[0][1];
    const order = (orient: Orient) => { const l = layoutRiver(r, { width: 700, orient }); return river(l, orient); };
    const river = (l: RiverLayout, orient: Orient) => [...l.bars].sort((a, b) => (orient === 'across' ? a.x - b.x || a.y - b.y : a.y - b.y || a.x - b.x)).map((b) => b.id);
    expect(order('down')).toEqual(order('across'));
    expect(order('across')).toEqual(r.nodes.map((n) => n.id));
  });
  it('gives a station that has not been generated an empty column, and joins the bands past it', () => {
    const r = RIVERS.at(-1)![1];
    const l = layoutRiver(r, { width: 1000, orient: 'across' });
    expect(l.pending.map((p) => p.station)).toEqual(['stories']);
    expect(l.pending[0].w).toBe(BAR);
    const band = l.bands.find((b) => b.id === 'req.all>test.with')!;
    const x = [...band.d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => Number(m[1]));
    expect(Math.min(...x)).toBeLessThan(l.pending[0].x); expect(Math.max(...x)).toBeGreaterThan(l.pending[0].x + BAR);
  });
  it('caps only the stream that stops', () => {
    expect(layoutRiver(RIVERS[0][1], { width: 1000, orient: 'across' }).bars.filter((b) => b.stops).map((b) => b.id)).toEqual(['test.none']);
  });
  it('turns at 640, and sooner when the text is larger', () => {
    expect([orientFor(640), orientFor(639), orientFor(800, 1.4), orientFor(900, 1.4)]).toEqual(['across', 'down', 'down', 'across']);
  });
  it('shares room out by count, with the largest paying for the least size', () => {
    expect(share(100, [99, 1], [3, 3])).toEqual([97, 3]);
    expect(share(4, [5, 5], [3, 3])).toEqual([2, 2]);
    expect(share(100, [], [])).toEqual([]);
    expect(wrap('No source sentence', 70, 7)).toEqual(['No source', 'sentence']);
  });
});

describe('the words', () => {
  const r = make(10, { noStory: 1, tested: 1 });
  const node = (id: string) => r.nodes.find((n) => n.id === id)!;
  it('names nodes and bands in full', () => {
    expect(nodeName(r, node('story.none'))).toBe('Stories: No story. 1 of 10 requirements. No backlog item builds it. A gap.');
    expect(bandName(r, r.links.find((l) => l.id === 'req.all>story.with')!)).toBe('9 requirements go from Counted to With a story.');
    expect(bandName(r, r.links.find((l) => l.id === 'req.all>story.none')!)).toBe('1 requirement goes from Counted to No story.');
    expect(heading(r, pickOf(r, 'story.none')!)).toBe('1 requirement: Stories, No story');
    expect(heading(r, pickOf(r, 'req.all>story.with')!)).toBe('9 requirements from "Counted" to "With a story"');
    expect(pickOf(r, 'test.none')).toBeUndefined();
  });
  it('dims what is not joined to the choice', () => {
    expect(dimmed(r, undefined, 'req.all')).toBe(false);
    expect(['story.none', 'req.all>story.none', 'req.all>story.with', 'req.all'].map((id) => dimmed(r, 'story.none', id))).toEqual([false, false, true, true]);
    expect(['req.all', 'story.none', 'story.with'].map((id) => dimmed(r, 'req.all>story.none', id))).toEqual([false, false, true]);
  });
  it('never rounds a part to none or all', () => {
    expect([shareText(1, 900), shareText(899, 900), shareText(900, 900), shareText(0, 5), shareText(1, 4)]).toEqual(['Under 1%', 'Over 99%', '100%', '0%', '25%']);
  });
  it('lists only the looks in use', () => {
    expect(legend(r).map(([t]) => t)).toEqual(['flow', 'gap', 'good', 'unknown']);
  });
  it('says the same beside the river as the tiles say', () => {
    const links = { requirements: [], stories: [], tests: [], evidence: 'none', referenceSetAside: 0, projectKey: 'K', generatedAt: '', totals: { requirements: 0 } } as unknown as TraceLinks;
    const hole = (id: string, coveredViaRequirement: boolean): Hole => ({ kind: 'story-no-test', id, title: 'x', why: 'x', coveredViaRequirement });
    for (const [holes, ready] of [[[hole('a', true)], READY], [[hole('a', true), hole('b', true), hole('c', false)], READY], [[hole('a', true)], { ...READY, tests: false }]] as const) {
      const river = riverOf({ ...links, holes: [...holes] }, ready);
      for (const a of river.asides) {
        const t = holeTiles(river.counts).find((x) => x.kind === a.hole)!;
        expect([a.label, a.count, a.pending, a.note]).toEqual([t.title, t.count, t.pending, t.note]);
      }
    }
    expect(asideText({ hole: 'story-no-test', label: 'Stories with no test', count: 1, ids: ['a'] })).toBe('1 story with no test');
    expect(asideText({ hole: 'story-no-test', label: 'Stories with no test', count: 2, ids: ['a', 'b'] })).toBe('2 stories with no test');
    expect(asideText({ hole: 'story-no-test', label: 'Stories with no test', count: 0, ids: [], pending: 'x' })).toBe('Not known yet: stories with no test');
  });
});
