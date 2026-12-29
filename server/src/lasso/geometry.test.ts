// The loop itself: what is inside it, what a loop catches, in what order, and how many. Pure functions, no page.
import { describe, expect, it } from 'vitest';
import { ASK_MAX_LASSO_IDS } from '../../../shared/ask.ts';
import { boxLoop, catchLoop, coverage, inLoop, LASSO_ID, LASSO_MAX_IDS, placeNear, selectionWords, stepOf, stepRef, thin, type Box, type Pt, type Target } from '../../../shared/lasso.ts';

const box = (left: number, top: number, w: number, h: number): Box => ({ left, top, right: left + w, bottom: top + h });
const loop = (b: Box): Pt[] => [{ x: b.left, y: b.top }, { x: b.right, y: b.top }, { x: b.right, y: b.bottom }, { x: b.left, y: b.bottom }];
const t = (key: string, b: Box, o: Partial<Target> = {}): Target => ({ key, box: b, seen: b, within: [], ...o });

describe('the loop', () => {
  it('knows inside from outside, also for a dented loop and an open one', () => {
    const u: Pt[] = [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 30 }, { x: 20, y: 30 }, { x: 20, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 30 }, { x: 0, y: 30 }];
    expect([inLoop({ x: 5, y: 20 }, u), inLoop({ x: 15, y: 20 }, u), inLoop({ x: 25, y: 20 }, u), inLoop({ x: 40, y: 5 }, u)]).toEqual([true, false, true, false]);
  });
  it('measures how much of a box is covered', () => {
    expect(coverage(box(0, 0, 100, 100), loop(box(-1, -1, 102, 102)))).toBe(1);
    expect(coverage(box(0, 0, 100, 100), loop(box(0, 0, 50, 100)))).toBe(0.5);
    expect(coverage(box(0, 0, 0, 10), loop(box(-5, -5, 50, 50)))).toBe(0);
  });
  it('thins points that sit on top of each other', () => {
    expect(thin([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 5, y: 0 }])).toEqual([{ x: 0, y: 0 }, { x: 5, y: 0 }]);
  });
});

describe('what a loop catches', () => {
  it('takes a box by its middle, and leaves one it only touches', () => {
    expect(catchLoop([t('A', box(0, 0, 40, 40)), t('B', box(60, 0, 40, 40))], loop(box(-5, -5, 70, 60))).keys).toEqual(['A']);
  });
  it('takes a wide row by its left end, and by a narrow box across its middle', () => {
    const rows = [0, 1, 2, 3].map((i) => t(`R${i}`, box(0, i * 40, 1000, 40), { row: true }));
    expect(catchLoop(rows, loop(box(10, 5, 200, 80))).keys).toEqual(['R0', 'R1']);
    expect(catchLoop(rows, loop(box(10, 5, 60, 100))).keys).toEqual(['R0', 'R1', 'R2']);
    expect(catchLoop(rows, loop(box(10, 5, 60, 10))).keys).toEqual([]);
  });
  it('takes a tall row by a good part of what shows, but not by its edge', () => {
    const tall = [t('Q-01', box(0, 0, 700, 400), { row: true, seen: box(0, 0, 700, 200) }), t('Q-02', box(0, 400, 700, 400), { row: true })];
    expect(catchLoop(tall, loop(box(5, 5, 300, 110))).keys).toEqual(['Q-01']);
    expect(catchLoop(tall, loop(box(5, 330, 300, 170))).keys).toEqual([]);
  });
  it('does not take the card when the loop is around some of its steps', () => {
    const card = t('FLW-01', box(0, 0, 600, 600));
    const steps = [t('s1', box(250, 250, 40, 40), { within: [0] }), t('s2', box(310, 310, 40, 40), { within: [0] })];
    expect(catchLoop([card, ...steps], loop(box(240, 240, 130, 130))).keys).toEqual(['s1', 's2']);
    expect(catchLoop([card, ...steps], loop(box(-5, -5, 610, 610))).keys).toEqual(['FLW-01']);
  });
  it('counts what is drawn inside a caught row once, as the row', () => {
    const row = t('CMP-01', box(0, 0, 500, 40), { row: true });
    expect(catchLoop([row, t('REQ-001', box(20, 5, 60, 30), { within: [0] })], loop(box(0, -5, 300, 50))).keys).toEqual(['CMP-01']);
    expect(catchLoop([row, t('REQ-001', box(20, 5, 60, 30), { within: [0] })], loop(box(18, 0, 65, 40))).keys).toEqual(['REQ-001']);
  });
  it('leaves out what is scrolled away', () => {
    expect(catchLoop([t('A', box(0, 0, 100, 40), { row: true, seen: box(0, 35, 100, 5) })], loop(box(-5, -5, 200, 200))).keys).toEqual([]);
  });
  it('keeps page order, names each thing once, and says the full number when it cuts', () => {
    const many = Array.from({ length: 212 }, (_, i) => t(`R${i % 106}`, box(0, i, 10, 1)));
    const c = catchLoop(many, loop(box(-5, -5, 50, 400)));
    expect([c.keys.length, c.keys[0], c.total]).toEqual([LASSO_MAX_IDS, 'R0', 106]);
  });
  it('catches nothing with a click or a line', () => {
    expect(catchLoop([t('A', box(0, 0, 9, 9))], [{ x: 1, y: 1 }, { x: 5, y: 5 }])).toEqual({ keys: [], total: 0, at: [] });
  });
});

describe('words, ids and places', () => {
  it('names a selection', () => {
    expect(selectionWords(['REQ-001', 'REQ-002', 'TC-0001'])).toBe('2 requirements, 1 test case');
    expect(selectionWords([stepRef('FLW-02', 'n_S1'), stepRef('FLW-02', 'n_S2')])).toBe('2 steps of FLW-02');
    expect([selectionWords([], 'some words'), selectionWords([])]).toEqual(['A passage of text', 'Nothing']);
  });
  it('reads a step back and refuses odd ids', () => {
    expect(stepOf('FLW-02/n_S1')).toEqual({ flowId: 'FLW-02', drawnId: 'n_S1' });
    expect(stepOf('REQ-001')).toBeUndefined();
    expect(['REQ-001', 'CAP-2.1', 'SEC-tech-spec-01', 'FLW-02/n_S1', '../x', 'REQ-001 or 1=1', '<b>'].map((x) => LASSO_ID.test(x))).toEqual([true, true, true, true, false, false, false]);
  });
  it('carries as many items as Ask Forge takes', () => expect(LASSO_MAX_IDS).toBe(ASK_MAX_LASSO_IDS));
  it('keeps a panel inside the window', () => {
    expect(placeNear({ x: 100, y: 100 }, { w: 200, h: 100 }, { w: 1000, h: 800 })).toEqual({ x: 112, y: 100 });
    expect(placeNear({ x: 990, y: 790 }, { w: 200, h: 100 }, { w: 1000, h: 800 })).toEqual({ x: 778, y: 692 });
  });
});

describe('the box a person drags', () => {
  const rows = [0, 1, 2, 3].map((i) => t(`R${i}`, box(0, i * 40, 1000, 40), { row: true }));
  it('is the same box whichever corner the drag starts from', () => {
    const a = { x: 10, y: 10 }, b = { x: 300, y: 105 };
    for (const [from, to] of [[a, b], [b, a], [{ x: 300, y: 10 }, { x: 10, y: 105 }], [{ x: 10, y: 105 }, { x: 300, y: 10 }]]) expect(catchLoop(rows, boxLoop(from, to)).keys).toEqual(['R0', 'R1', 'R2']);
  });
  it('takes plain rows with a thin box down one column, anywhere along them', () => {
    expect(catchLoop(rows, boxLoop({ x: 20, y: 50 }, { x: 60, y: 145 })).keys).toEqual(['R1', 'R2', 'R3']);
    expect(catchLoop(rows, boxLoop({ x: 700, y: 5 }, { x: 730, y: 70 })).keys).toEqual(['R0', 'R1']);
  });
  it('leaves a row whose middle the box does not reach, and a sliver takes nothing', () => {
    expect(catchLoop(rows, boxLoop({ x: 20, y: 0 }, { x: 60, y: 15 })).keys).toEqual([]);
    expect(catchLoop(rows, boxLoop({ x: 20, y: 0 }, { x: 26, y: 160 })).keys).toEqual([]);
  });
});
