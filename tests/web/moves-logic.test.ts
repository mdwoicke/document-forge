// Connected screen moves: which click names an item, when a chip flies, and what it does from frame to frame.
import { describe, expect, it } from 'vitest';
import {
  CANCEL_MS, FADE_MS, FLY_MS, HOLD_MAX, KILL, LAND_MS, NEW_CHIP, STEADY_FRAMES, between, cancel, chipBox, ease, expects, isFresh, isMovable, isSeen,
  itemOfRoute, placeOf, progress, sameScreen, shouldStart, step, titleFrom, type Box, type Change, type Chip,
} from '../../web/src/moves/logic.ts';

const box = (left: number, top: number, width = 300, height = 40): Box => ({ left, top, width, height });

describe('the item a click names', () => {
  it('is read from a link into the project', () => {
    expect(itemOfRoute('#/p/HEFI/traceability?item=REQ-012')).toBe('REQ-012');
    expect(itemOfRoute('#/p/HEFI/backlog?edit=1&item=STO-004')).toBe('STO-004');
    expect(itemOfRoute('/p/HEFI/questions?item=Q-07')).toBe('Q-07');
    for (const no of ['#/p/HEFI/traceability', '#/p/HEFI/traceability?item=', '#/projects?item=REQ-012', 'https://example.com/p/x?item=REQ-012', '', null, undefined]) expect(itemOfRoute(no)).toBeUndefined();
  });
  it('is only an id the app knows', () => {
    for (const id of ['REQ-012', 'Q-07', 'TC-0104', 'CAP-2.1', 'SEC-tech-spec-01']) expect(isMovable(id)).toBe(true);
    for (const id of ['HEFI-12', 'brd_v1:24', '/p/HEFI/tests', 'UTF-8', '', undefined]) expect(isMovable(id)).toBe(false);
  });
  it('lasts a second and a half', () => {
    expect(isFresh(1000, 2500)).toBe(true);
    expect(isFresh(1000, 2501)).toBe(false);
  });
  it('gets a short title without its id', () => {
    expect(titleFrom('  REQ-012\n The system   checks the file. ', 'REQ-012')).toBe('The system checks the file.');
    expect(titleFrom('REQ-012: Checks', 'REQ-012')).toBe('Checks');
    expect(titleFrom('REQ-012', 'REQ-012')).toBe('');
    expect(titleFrom('word '.repeat(40), 'REQ-012').length).toBeLessThanOrEqual(80);
  });
});

describe('when a chip flies', () => {
  it('to the screen of the item, to a list that holds its kind, or where the address names it', () => {
    const home: [string, string][] = [['REQ-001', 'understand'], ['Q-01', 'quality'], ['CMP-01', 'design'], ['CAP-1', 'design'], ['RSK-01', 'design'], ['STO-001', 'backlog'], ['TC-0001', 'tests'], ['SEC-tech-spec-01', 'documents'], ['DEF-01', 'progress']];
    for (const [id, screen] of home) expect(expects(screen, '', id), id).toBe(true);
    for (const screen of ['traceability', 'questions', 'objectives']) {
      for (const id of ['REQ-001', 'STO-001', 'TC-0001', 'Q-01']) expect(expects(screen, '', id), `${id} ${screen}`).toBe(true);
      for (const id of ['CMP-01', 'RSK-01', 'SEC-tech-spec-01', 'DEF-01']) expect(expects(screen, '', id), `${id} ${screen}`).toBe(false);
    }
    expect(expects('plan', '', 'REQ-001')).toBe(false);
    expect(expects('plan', '?item=REQ-001', 'REQ-001')).toBe(true);
    expect(expects('plan', '?item=REQ-002', 'REQ-001')).toBe(false);
    expect(expects('traceability', '?item=HEFI-1', 'HEFI-1')).toBe(false);
  });
  it('only between two screens of one project', () => {
    expect(placeOf('/p/HEFI/documents/brd')).toEqual({ key: 'HEFI', screen: 'documents' });
    expect(placeOf('/projects')).toBeUndefined();
    expect(placeOf('/p/HEFI')).toBeUndefined();
    expect(sameScreen('/p/HEFI/documents', '/p/HEFI/documents/brd')).toBe(true);
    expect(sameScreen('/p/HEFI/documents', '/p/HEFI/plan')).toBe(false);
  });
  it('only when nothing speaks against it', () => {
    const ok: Change = { from: '/p/HEFI/objectives', to: '/p/HEFI/traceability', search: '?item=REQ-001', how: 'PUSH', id: 'REQ-001', still: false, spotlight: false, dialog: false };
    expect(shouldStart(ok)).toBe(true);
    const against: Partial<Change>[] = [
      { how: 'POP' }, { id: undefined }, { still: true }, { spotlight: true }, { dialog: true },
      { from: '/p/OTHER/objectives' }, { from: '/projects' }, { to: '/projects' }, { from: '/p/HEFI/traceability/x' }, { to: '/p/HEFI/plan', search: '' },
    ];
    for (const a of against) expect(shouldStart({ ...ok, ...a }), JSON.stringify(a)).toBe(false);
  });
});

/** Plays 60 frames a second and lists each phase with the time it began. */
function play(at: (t: number) => { box?: Box; seen?: boolean }, cancelAt = Infinity) {
  let c: Chip = NEW_CHIP;
  const seen: [string, number][] = [];
  for (let f = 0; f < 200 && c.phase !== 'gone'; f++) {
    const t = f * 16;
    const was = c.phase;
    if (t >= cancelAt) c = cancel(c, t);
    const s = at(t);
    c = step(c, t, s.box, s.seen);
    if (c.phase !== was) seen.push([c.phase, t]);
  }
  return { phases: seen.map((x) => x[0]), when: Object.fromEntries(seen) as Record<string, number>, chip: c };
}

describe('the chip', () => {
  it('waits for the item to stay in one place, flies, lands and goes', () => {
    const r = play((t) => (t < 200 ? {} : { box: box(10, t < 300 ? t : 300), seen: true }));
    expect(r.phases).toEqual(['fly', 'land', 'gone']);
    expect(r.when.fly).toBeGreaterThanOrEqual(300 + (STEADY_FRAMES - 2) * 16);
    expect(r.when.fly).toBeLessThan(400);
    expect(r.when.gone - r.when.fly).toBeLessThanOrEqual(FLY_MS + LAND_MS + 32);
    expect(r.chip.last).toEqual(box(10, 300));
  });
  it('fades where it is when the item does not turn up, or is out of view', () => {
    for (const at of [() => ({}), () => ({ box: box(10, 4000), seen: false })]) {
      const r = play(at);
      expect(r.phases).toEqual(['fade', 'gone']);
      expect(r.when.fade).toBeGreaterThanOrEqual(HOLD_MAX);
      expect(r.when.gone).toBeLessThanOrEqual(HOLD_MAX + FADE_MS + 32);
    }
  });
  it('waits for an item that is still out of view to be scrolled into it', () => {
    const r = play((t) => (t < 160 ? { box: box(10, 4000), seen: false } : { box: box(10, 300), seen: true }));
    expect(r.phases).toEqual(['fly', 'land', 'gone']);
    expect(r.when.fly).toBeGreaterThanOrEqual(160);
  });
  it('flies to an item that never stops moving once the wait is over, and is gone in time', () => {
    const r = play((t) => ({ box: box(10, t), seen: true }));
    expect(r.phases).toEqual(['fly', 'land', 'gone']);
    expect(r.when.fly).toBeGreaterThanOrEqual(HOLD_MAX);
    expect(r.when.gone).toBeLessThanOrEqual(KILL);
  });
  it('can be cancelled in every phase', () => {
    const still = () => ({ box: box(10, 300), seen: true });
    for (const t of [0, 100, 380]) {
      const r = play(still, t);
      expect(r.when.gone - r.when.cancel, `at ${t}`).toBeLessThanOrEqual(CANCEL_MS + 16);
      expect(r.phases.slice(-2)).toEqual(['cancel', 'gone']);
    }
    expect(cancel({ ...NEW_CHIP, phase: 'gone' }, 5).phase).toBe('gone');
  });
  it('is gone at the last limit whatever the phase', () => {
    for (const phase of ['hold', 'fly', 'land', 'fade', 'cancel'] as const) expect(step({ ...NEW_CHIP, phase, at: KILL - 1 }, KILL, box(0, 0), true).phase).toBe('gone');
  });
  it('moves smoothly from one rectangle to the other', () => {
    const a = box(0, 0), b = box(100, 200, 500, 64);
    expect(between(a, b, 0)).toEqual(a);
    expect(between(a, b, 1)).toEqual(b);
    const e = Array.from({ length: 21 }, (_, i) => ease(i / 20));
    e.slice(1).forEach((v, i) => expect(v).toBeGreaterThan(e[i]));
    expect(progress({ ...NEW_CHIP, phase: 'fly', at: 100 }, 100 + FLY_MS / 2)).toBe(0.5);
  });
});

describe('rectangles', () => {
  it('a chip is 28 to 64 pixels high, has room for an id and stays in the window', () => {
    expect(chipBox(box(20, 30, 400, 40), 1440, 900)).toEqual(box(20, 30, 400, 40));
    expect(chipBox(box(20, 30, 400, 300), 1440, 900)).toEqual(box(20, 30, 400, 64));
    expect(chipBox(box(20, 30, 50, 16), 1440, 900)).toEqual(box(20, 30, 96, 28));
    expect(chipBox(box(-50, -200, 900, 300), 390, 780)).toEqual(box(0, 0, 390, 64));
    expect(chipBox(box(1400, 890, 200, 40), 1440, 900)).toEqual(box(1240, 860, 200, 40));
  });
  it('an item counts as in view with 8 pixels inside the work area', () => {
    const area = box(200, 50, 800, 600);
    expect(isSeen(box(210, 60), [area])).toBe(true);
    expect(isSeen(box(210, 642), [area])).toBe(true);
    expect(isSeen(box(210, 643), [area])).toBe(false);
    expect(isSeen(box(210, 15, 300, 40), [area])).toBe(false);
    expect(isSeen(box(210, 4000), [area])).toBe(false);
    // a row cut off by its own scrolling table is not in view, even though the work area goes on below the table
    expect(isSeen(box(210, 500), [box(210, 100, 700, 390), area])).toBe(false);
  });
});
