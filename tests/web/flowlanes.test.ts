// The lane layout of a process flow: every shape of flow either gets a sound picture or a plain reason, and the check
// that decides that finds each kind of fault. All flows here are invented.
import { describe, expect, it } from 'vitest';
import type { FlowData, FlowStep } from '../../shared/types.ts';
import { flowNodeId } from '../../shared/flowmermaid.ts';
import { estimateWidth, layoutLanes, sideInset, validateLanes, wrapText, type LaneLayout } from '../../shared/flowlanes.ts';

type Next = string | [string, string];
const step = (id: string, lane: string, label: string, next: Next[] = [], kind: FlowStep['kind'] = 'step', change: FlowStep['change'] = 'unchanged'): FlowStep => ({
  id, lane, laneType: 'system', label, kind, change, next: next.map((n) => (typeof n === 'string' ? { to: n } : { to: n[0], label: n[1] })),
});
const flow = (steps: FlowStep[]): FlowData => ({ description: '', state: 'future', steps });

/** Lays out, insists on a sound picture, and checks nothing was left out. */
function sound(f: FlowData, opts?: Parameters<typeof layoutLanes>[1]): LaneLayout {
  const l = layoutLanes(f, opts);
  if (!l.ok) throw new Error(l.reason);
  expect(validateLanes(l)).toEqual([]);
  const ids = new Set(f.steps.map((s) => s.id));
  expect(l.boxes.map((b) => b.id)).toEqual(f.steps.map((s) => s.id));
  expect(l.edges.map((e) => [e.from, e.to, e.label?.text])).toEqual(f.steps.flatMap((s) => s.next.filter((n) => ids.has(n.to)).map((n) => [s.id, n.to, n.label])));
  return l;
}
const box = (l: LaneLayout, id: string) => l.boxes.find((b) => b.id === id)!;
const edge = (l: LaneLayout, from: string, to: string) => l.edges.find((e) => e.from === from && e.to === to)!;
const mid = (l: LaneLayout, id: string) => box(l, id).x + box(l, id).w / 2;

// Hand-offs across five lanes with decisions, two error exits, one of them shared, and a step that waits on itself.
const bakery = flow([
  step('a1', 'Shop', 'Customer places an order for a cake', ['a2'], 'start'),
  step('a2', 'Shop', 'Write the order card', ['a3']),
  step('a3', 'Courier', 'Carry the card to the kitchen', ['a4'], 'step', 'changed'),
  step('a4', 'Kitchen', 'Pick up cards every hour', ['a5'], 'step', 'changed'),
  step('a5', 'Kitchen', 'Is the card readable?', [['a6', 'Yes'], ['a15', 'No']], 'decision', 'new'),
  step('a6', 'Kitchen', 'Give the order a number', ['a7'], 'step', 'new'),
  step('a7', 'Kitchen', 'Are all the ingredients in stock today?', [['a8', 'Yes'], ['a16', 'No']], 'decision', 'new'),
  step('a8', 'Kitchen', 'Mix and bake', ['a9'], 'step', 'new'),
  step('a9', 'Kitchen', 'More than one layer burnt?', [['a16', 'Yes'], ['a10', 'No']], 'decision', 'new'),
  step('a10', 'Kitchen', 'Stack the layers', ['a11'], 'step', 'new'),
  step('a11', 'Kitchen', 'Cool enough to ice?', [['a12', 'Yes'], ['a11', 'No - wait']], 'decision', 'new'),
  step('a12', 'Decorator', 'Ice and decorate', ['a13'], 'step', 'changed'),
  step('a13', 'Courier', 'Deliver the cake', ['a14'], 'step', 'new'),
  step('a14', 'Accounts', 'Send the bill', [], 'end', 'changed'),
  step('a15', 'Kitchen', 'Put the card in the unreadable tray', [], 'error', 'new'),
  step('a16', 'Kitchen', 'Tell the shop the order cannot be made', [], 'error', 'new'),
]);
const twoStarts = flow([
  step('b1', 'Library', 'Book returned late', ['b2'], 'start'), step('b2', 'Desk', 'Fine due?', [['b3', 'Yes'], ['b4', 'No']], 'decision'),
  step('b3', 'Reader', 'Pay the fine', [], 'end'), step('b4', 'Library', 'Shelve the book', [], 'end'),
  step('b5', 'Library', 'Book lost', ['b6'], 'start'), step('b6', 'Desk', 'Order a new copy', [], 'end'),
]);
const loopBack = flow([
  step('c1', 'Writer', 'Draft', ['c2'], 'start'), step('c2', 'Writer', 'Revise the draft', ['c3']), step('c3', 'Editor', 'Read it', ['c4']),
  step('c4', 'Editor', 'Good enough?', [['c5', 'Yes'], ['c2', 'No']], 'decision'), step('c5', 'Printer', 'Print', [], 'end'),
]);
const five = flow([
  step('d1', 'Parent', 'Ask for a place', ['d2'], 'start'), step('d2', 'Office', 'Fill in the form', ['d3']),
  step('d3', 'System', 'Form complete?', [['d4', 'Yes'], ['d2', 'No']], 'decision'), step('d4', 'School', 'Make a folder', ['d5']), step('d5', 'System', 'Place confirmed', [], 'end'),
]);

describe('the sample shapes', () => {
  it('draws the long hand-off flow with one lane per party, in order of first appearance', () => {
    const l = sound(bakery);
    expect(l.lanes.map((c) => c.name)).toEqual(['Shop', 'Courier', 'Kitchen', 'Decorator', 'Accounts']);
    for (const b of l.boxes) expect(l.lanes[b.lane].name).toBe(bakery.steps.find((s) => s.id === b.id)!.lane);
    expect(box(l, 'a1').nodeId).toBe(flowNodeId('a1'));
    // time runs down: every link that is not a loop goes to a lower row
    for (const e of l.edges.filter((x) => !x.back)) expect(box(l, e.to).y).toBeGreaterThan(box(l, e.from).y + box(l, e.from).h);
    // the main path of the kitchen runs straight down and the exits stand beside it
    for (const id of ['a5', 'a6', 'a7', 'a8', 'a9', 'a10', 'a11']) expect(mid(l, id)).toBe(mid(l, 'a4'));
    for (const id of ['a15', 'a16']) expect(mid(l, id)).toBeGreaterThan(mid(l, 'a4'));
    expect(edge(l, 'a5', 'a6').points).toHaveLength(2);
  });
  it('draws a step that waits on itself as a small loop on its right, with the answer beside it', () => {
    const l = sound(bakery), b = box(l, 'a11'), e = edge(l, 'a11', 'a11');
    expect(e.back).toBe(true);
    expect(e.points).toHaveLength(4);
    for (const [x] of e.points) expect(x).toBeGreaterThan(b.x + b.w / 2);
    expect(e.label!.x).toBeGreaterThan(b.x + b.w);
    // the ends meet the slanted side of the six-sided box, not the rectangle around it
    expect(e.points[0][0]).toBeCloseTo(b.x + b.w - sideInset('decision', b.h, 10), 0);
  });
  it('puts parts with no link between them one under another', () => {
    const l = sound(twoStarts);
    expect(box(l, 'b5').y).toBeGreaterThan(Math.max(...['b1', 'b2', 'b3', 'b4'].map((i) => box(l, i).y)));
  });
  it('brings a loop back in at the side of the step it returns to', () => {
    for (const [f, from, to] of [[loopBack, 'c4', 'c2'], [five, 'd3', 'd2']] as const) {
      const l = sound(f), e = edge(l, from, to), b = box(l, to), end = e.points[e.points.length - 1];
      expect(e.back).toBe(true);
      expect(end).toEqual([b.x + b.w, b.y + b.h / 2]);
      expect(l.edges.filter((x) => x.back)).toHaveLength(1);
    }
  });
});

describe('unusual flows', () => {
  it('draws one lane, and 14 lanes', () => {
    expect(sound(flow([step('a', 'Only', 'One', ['b'], 'start'), step('b', 'Only', 'Two', [], 'end')])).lanes).toHaveLength(1);
    const many = flow(Array.from({ length: 28 }, (_, i) => step(`s${i}`, `Party ${i % 14}`, `Do part ${i}`, i < 27 ? [`s${i + 1}`, `s${(i * 5) % 28}`] : [])));
    expect(sound(many).lanes).toHaveLength(14);
  });
  it('draws 150 steps in 8 lanes quickly', () => {
    const f = flow(Array.from({ length: 150 }, (_, i) => step(`s${i}`, `Lane ${(i * 7) % 8}`, 'Check the parcel and write down what is in it', [[`s${i + 1}`, 'Yes'], [`s${(i * 13 + 5) % 150}`, 'No']], 'decision', 'new')));
    const t = performance.now();
    const l = layoutLanes(f);
    const took = performance.now() - t;
    expect(l.ok).toBe(true);
    expect(took).toBeLessThan(500);
    sound(f);
  });
  it('never cuts a label: 1 character, 400 characters, an 80-character word, and none', () => {
    const long = `${'a label that goes on and on '.repeat(15).slice(0, 399)}x`, word = 'Wm'.repeat(40);
    const l = sound(flow([step('a', 'L', 'x', [['b', long]]), step('b', 'L', long, [['c', word]], 'decision'), step('c', 'L', word, [['c', word]], 'start'), step('d', word, '')]));
    expect(long).toHaveLength(400);
    expect(box(l, 'a').lines).toEqual(['x']);
    expect(box(l, 'b').lines.join('')).toBe(long);
    expect(box(l, 'c').lines.join('')).toBe(word);
    for (const b of l.boxes) {
      for (const t of b.lines) expect(estimateWidth(t.trimEnd(), 500)).toBeLessThanOrEqual(b.w - 20);
      expect(b.h).toBeGreaterThanOrEqual(b.lines.length * 17);
    }
    expect(l.lanes[1].nameLines.join('')).toBe(word);
    expect(edge(l, 'c', 'c').label!.lines!.join('')).toBe(word);
  });
  it('gives each of five answers its own line and place', () => {
    const to = ['b', 'c', 'd', 'e', 'f'], say = ['Yes', 'No', 'Not known yet, ask the office', 'Later', 'Never'];
    const l = sound(flow([step('a', 'L1', 'Which one?', to.map((t, i): Next => [t, say[i]]), 'decision'), ...to.map((t, i) => step(t, `L${i % 3}`, t))]));
    expect(new Set(l.edges.map((e) => e.points[0][0])).size).toBe(5);
  });
  it('draws a knot of 6 steps that all lead to each other and to themselves', () => {
    const ids = 'abcdef'.split('');
    expect(sound(flow(ids.map((i, n) => step(i, n % 2 ? 'X' : 'Y', i, ids.map((j): Next => [j, `to ${j}`]))))).edges).toHaveLength(36);
  });
  it('draws steps with no links, two links between the same steps, and leaves out links to unknown steps', () => {
    sound(flow(Array.from({ length: 9 }, (_, i) => step(`s${i}`, `L${i % 2}`, `Alone ${i}`))));
    expect(sound(flow([step('a', 'L', 'A', [['b', 'Yes'], ['b', 'Maybe'], 'gone']), step('b', 'L', 'B')])).edges).toHaveLength(2);
  });
  it('writes the words for errors, marks and tags', () => {
    const l = sound(flow([step('a', 'L', 'Stop', [], 'error', 'new'), step('b', 'L', 'Go', [], 'step', 'changed')]), { marks: { a: 'removed', b: 'added' } });
    expect(l.boxes.map((b) => [b.lines.join(''), b.tag, b.mark])).toEqual([['Removed: Error: Stop', 'NEW', 'removed'], ['Added: Go', 'CHANGED', 'added']]);
  });
  it('refuses in plain words what it cannot draw, and never throws', () => {
    const reason = (f: unknown) => { const l = layoutLanes(f as FlowData); return l.ok ? 'drawn' : l.reason; };
    expect(reason(flow([]))).toBe('it has no steps');
    expect(reason(flow([step('a', 'L', 'A'), step('a', 'L', 'B')]))).toBe('two of its steps have the same id');
    for (const [x, y] of [['s-1', 's_1'], ['s.1', 's-1'], ['a b', 'a/b']]) expect(reason(flow([step(x, 'L', 'A'), step(y, 'L', 'B')]))).toBe('two of its steps have ids that cannot be told apart');
    expect(reason(flow([step('s-1', 'L', 'A'), step('s-10', 'L', 'B'), step('S-1', 'L', 'C')]))).toBe('drawn');
    expect(reason(flow(Array.from({ length: 401 }, (_, i) => step(`s${i}`, 'L', 'A'))))).toBe('it has 401 steps and lanes are drawn for 400 at most');
    expect(reason(flow(Array.from({ length: 41 }, (_, i) => step(`s${i}`, `L${i}`, 'A'))))).toBe('it has 41 lanes and 40 can be drawn at most');
    const links = (n: number) => Array.from({ length: n }, (_, j) => `s${j}`);
    expect(reason(flow(Array.from({ length: 40 }, (_, i) => step(`s${i}`, 'L', 'A', links(31)))))).toBe('it has 1,240 links and lanes are drawn for 1,200 at most');
    for (const bad of [undefined, null, {}, { steps: 'x' }, { steps: [null] }, { steps: [{ id: 'a', next: 5 }] }]) expect(reason(bad)).not.toBe('drawn');
  });
});

describe('wrapping', () => {
  it('keeps every character and never splits an emoji or an accent', () => {
    const family = '\u{1f469}\u200d\u{1f469}\u200d\u{1f467}', text = `Straße ${family.repeat(5)} ${'cafe\u0301'.repeat(4)} שלום עולם`;
    const lines = wrapText(text, 60, 500, estimateWidth);
    expect(lines.length).toBeGreaterThan(4);
    expect(lines.join('')).toBe(text);
    for (const t of lines) expect(/^[\u0301\u200d]|\u200d$/.test(t)).toBe(false);
  });
});

describe('the check', () => {
  // one step above another, and a third beside the second; every fault below is made by hand from this
  const good = (): LaneLayout => ({
    ok: true, width: 500, height: 400, headerH: 40,
    lanes: [{ index: 0, name: 'A', type: 'people', x: 10, w: 230, nameLines: ['A'] }, { index: 1, name: 'B', type: 'people', x: 240, w: 230, nameLines: ['B'] }],
    boxes: [
      { id: 'p', nodeId: 'n_p', lane: 0, rank: 0, x: 20, y: 60, w: 200, h: 50, kind: 'step', change: 'new', lines: ['p'] },
      { id: 'q', nodeId: 'n_q', lane: 0, rank: 1, x: 20, y: 200, w: 200, h: 50, kind: 'step', change: 'new', lines: ['q'] },
      { id: 'r', nodeId: 'n_r', lane: 1, rank: 1, x: 250, y: 200, w: 200, h: 50, kind: 'decision', change: 'new', lines: ['r'] },
    ],
    edges: [
      { from: 'p', to: 'q', points: [[100, 110], [100, 200]], back: false, label: { text: 'Yes', x: 85, y: 115, w: 30, h: 19 } },
      { from: 'p', to: 'r', points: [[150, 110], [150, 150], [350, 150], [350, 200]], back: false, label: { text: 'No', x: 135, y: 115, w: 30, h: 19 } },
    ],
  });
  it('passes a sound picture', () => { expect(validateLanes(good())).toEqual([]); });
  it.each<[string, (l: LaneLayout) => void]>([
    ['a position is not a number', (l) => { l.boxes[0].x = NaN; }],
    ['two lanes overlap or a lane is outside the drawing', (l) => { l.lanes[1].x = 235; }],
    ['a step is drawn twice', (l) => { l.boxes.push({ ...l.boxes[2], y: 300 }); }],
    ['a step is outside its lane', (l) => { l.boxes[2].lane = 0; }],
    ['a step is outside the drawing', (l) => { l.boxes[0].y = 30; }],
    ['two steps overlap', (l) => { l.boxes[1].y = 111; }],
    ['a link belongs to a step that is not drawn', (l) => { l.edges[0].to = 'zz'; }],
    ['a link has no line', (l) => { l.edges[0].points = [[100, 110]]; }],
    ['a link does not start and end on the edge of its own steps', (l) => { l.edges[0].points = [[100, 110], [100, 190]]; }],
    ['a link does not start and end on the edge of its own steps', (l) => { l.edges[1].points = [[150, 110], [150, 150], [252, 150], [252, 200]]; }],
    ['a link has a slanted or empty stretch', (l) => { l.edges[0].points = [[100, 110], [110, 200]]; }],
    ['a link doubles back on itself', (l) => { l.edges[0].points = [[100, 110], [100, 180], [100, 170], [100, 200]]; }],
    ['a link is outside the drawing', (l) => { l.edges[0].points = [[220, 85], [600, 85], [600, 225], [220, 225]]; }],
    ['a link is too short to see', (l) => { l.boxes[1].y = 115; l.edges[0].points = [[100, 110], [100, 115]]; }],
    ['a link runs through or along a step', (l) => { l.edges[1].points = [[150, 110], [150, 230], [350, 230], [350, 200]]; }],
    ['a link runs through or along a step', (l) => { l.edges[1].points = [[150, 110], [150, 198], [350, 198], [350, 200]]; }],
    ['two links share a stretch of line or run too close to tell apart', (l) => { l.edges[1].points = [[102, 110], [102, 150], [350, 150], [350, 200]]; }],
    ['a corner of one link touches another link', (l) => { l.edges[0].points = [[60, 110], [60, 150], [150, 150], [150, 200]]; }],
    ['an answer is outside the drawing', (l) => { l.edges[0].label!.w = 900; }],
    ['an answer covers a step', (l) => { l.edges[0].label!.y = 105; }],
    ['two answers overlap', (l) => { l.edges[0].label!.x = 110; }],
    ['an answer covers the line of another link', (l) => { l.edges[0].label = { text: 'Yes', x: 95, y: 140, w: 60, h: 19 }; }],
    ['an answer is away from its own line', (l) => { l.edges[0].label!.x = 40; }],
  ])('finds: %s', (reason, change) => { const l = good(); change(l); expect(validateLanes(l)).toContain(reason); });
});

describe('random flows', () => {
  const rng = (a: number) => () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  it('gives 600 random flows a sound picture', () => {
    const words = 'check the parcel against the list before sending a reply yes no Rindfleischetikettierungsgesetz'.split(' ');
    const kinds = ['start', 'step', 'step', 'decision', 'decision', 'end', 'error'] as const, changes = ['new', 'changed', 'unchanged'] as const;
    const refused: string[] = [];
    for (let seed = 1; seed <= 600; seed++) {
      const r = rng(seed), int = (a: number, b: number) => a + Math.floor(r() * (b - a + 1));
      const text = (k: number) => Array.from({ length: k }, () => words[int(0, words.length - 1)]).join(' ');
      const count = int(2, 40), lanes = int(1, 8), most = r() < 0.15 ? 8 : 3;
      const link = (i: number): Next => {
        const to = `s${r() < 0.7 ? Math.min(count - 1, i + int(1, 4)) : int(0, count - 1)}`;
        return r() < 0.5 ? [to, text(int(1, r() < 0.1 ? 25 : 4))] : to;
      };
      const l = layoutLanes(flow(Array.from({ length: count }, (_, i) =>
        step(`s${i}`, `Lane ${int(1, lanes)}`, text(int(0, 14)), Array.from({ length: int(0, most) }, () => link(i)), kinds[int(0, 6)], changes[int(0, 2)]))));
      if (!l.ok) { expect(l.reason).not.toBe(''); refused.push(`${seed}: ${l.reason}`); continue; }
      expect(validateLanes(l)).toEqual([]);
      expect(l.boxes).toHaveLength(count);
    }
    // the layout is built so that none is refused; the design asks for 95 in 100
    expect(refused).toEqual([]);
  }, 60_000); // 600 layouts take about a second alone, and longer when the whole suite runs at once
});
