// Pure helpers behind impact pins on the Design screen: matching drawn shapes, tray filtering, highlight sets,
// screen-reader text, placement tags and the "Move to" choices.
import { describe, expect, it } from 'vitest';
import type { FlowPin, FlowPins, PinItem, PinTray } from '../../shared/pins.ts';
import {
  bodyFor, canReset, currentValue, highlight, mermaidNodeId, moveOptions, pinAria, pinByStep, placementTag, resetLabel, shapeMatches,
  toggleTray, trayEntries, visiblePins, wholeFlowLabel,
} from '../../web/src/screens/design/pins-logic.ts';

const item = (id: string, tray: PinTray, extra: Partial<PinItem> = {}): PinItem => ({
  id, kind: 'backlog', title: `Title ${id}`, detail: '', tray, reqIds: ['REQ-001'], noSource: false, placement: 'suggested', why: 'Shares words.', suggestedStepId: null, ...extra,
});
const pin = (n: number, stepId: string | null, stepLabel: string, items: PinItem[]): FlowPin => {
  const trays = { business: 0, technical: 0, config: 0, irad: 0 } as Record<PinTray, number>;
  for (const i of items) trays[i.tray]++;
  return { n, stepId, stepLabel, items, amber: items.some((i) => i.noSource), trays };
};
const flow = (): FlowPins => ({
  flowId: 'FL-01', flowTitle: 'Nightly file',
  pins: [
    pin(0, null, 'Whole flow', [item('Q-07', 'business', { kind: 'question', placement: 'unplaced', open: true }), item('CMP-02', 'technical', { placement: 'unplaced' })]),
    pin(1, 's1', 'Receive file', [item('STO-031', 'business'), item('MAP-08', 'config', { noSource: true })]),
    pin(2, 's10', 'Send report', [item('IF-03', 'technical', { placement: 'person', movedBy: 'Pat (reviewer)', suggestedStepId: 's1' })]),
  ],
  setAside: [item('RSK-04', 'business', { placement: 'set-aside', movedBy: 'Pat' })],
  counts: { business: 2, technical: 2, config: 1, irad: 0 }, placed: 3, unplaced: 2, byPerson: 2,
});

describe('matching drawn shapes', () => {
  it('makes the same node id flowToMermaid writes', () => {
    expect(mermaidNodeId('s-1.a')).toBe('n_s_1_a');
  });
  it('prefers the exact data-id and never matches s1 to s10', () => {
    expect(shapeMatches('n_s1', 'x', 's1')).toBe(true);
    expect(shapeMatches('n_s10', 'mmd-r1-0-flowchart-n_s10-3', 's1')).toBe(false);
  });
  it('falls back to the DOM id with a boundary', () => {
    expect(shapeMatches(null, 'mmdr10-flowchart-n_s1-4', 's1')).toBe(true);
    expect(shapeMatches(null, 'mmdr10-flowchart-n_s10-4', 's1')).toBe(false);
    expect(shapeMatches(null, 'n_s1', 's1')).toBe(true);
    expect(shapeMatches(null, null, 's1')).toBe(false);
  });
});

describe('trays and filters', () => {
  it('lists each pinned item under its tray with its pin number, set-aside items left out', () => {
    const t = trayEntries(flow());
    expect(t.business.map((e) => `${e.n}:${e.item.id}`)).toEqual(['0:Q-07', '1:STO-031']);
    expect(t.config.map((e) => e.item.id)).toEqual(['MAP-08']);
    expect(t.irad).toEqual([]);
    expect(Object.values(t).flat().some((e) => e.item.id === 'RSK-04')).toBe(false);
  });
  it('hides pins with nothing in the trays that show', () => {
    expect(visiblePins(flow(), new Set<PinTray>(['config'])).map((p) => p.n)).toEqual([1]);
    expect(visiblePins(flow(), new Set<PinTray>(['technical'])).map((p) => p.n)).toEqual([0, 2]);
    expect(visiblePins(flow(), new Set<PinTray>(['business', 'technical', 'config', 'irad'])).length).toBe(3);
  });
  it('toggles a tray but keeps at least one showing', () => {
    const one = toggleTray(new Set<PinTray>(['business', 'config']), 'config');
    expect([...one]).toEqual(['business']);
    expect([...toggleTray(one, 'business')]).toEqual(['business']);
    expect(toggleTray(one, 'irad').has('irad')).toBe(true);
  });
});

describe('highlight', () => {
  it('a pin lights its items', () => {
    const h = highlight(flow(), { pin: 1 });
    expect([...h.pins]).toEqual([1]);
    expect([...h.items].sort()).toEqual(['MAP-08', 'STO-031']);
  });
  it('an item lights its pin', () => {
    const h = highlight(flow(), { item: 'IF-03' });
    expect([...h.pins]).toEqual([2]);
    expect([...h.items]).toEqual(['IF-03']);
  });
  it('nothing chosen, or an unknown item, lights nothing', () => {
    expect(highlight(flow(), null).pins.size).toBe(0);
    expect(highlight(flow(), { item: 'NOPE' }).items.size).toBe(0);
    expect(highlight(undefined, { pin: 1 }).pins.size).toBe(0);
  });
});

describe('words', () => {
  it('names a pin for a screen reader', () => {
    const f = flow();
    expect(pinAria(f.pins[1])).toBe('Pin 1: Receive file. 2 items, 1 with no source sentence');
    expect(pinAria(f.pins[2])).toBe('Pin 2: Send report. 1 item');
    expect(pinAria(f.pins[0])).toBe('Pin 0: the whole flow. 2 items');
    expect(wholeFlowLabel(f.pins[0])).toBe('Pin 0 · whole flow: 2 items not tied to one step');
    expect(wholeFlowLabel({ ...f.pins[0], items: f.pins[0].items.slice(0, 1) })).toBe('Pin 0 · whole flow: 1 item not tied to one step');
  });
  it('says how an item came to sit where it does', () => {
    expect(placementTag(item('A', 'business')).label).toBe('Suggested');
    expect(placementTag(item('A', 'business', { placement: 'unplaced' })).label).toBe('Not placed on a step');
    expect(placementTag(item('A', 'business', { placement: 'person', movedBy: 'Pat' })).label).toBe('Placed by Pat');
    expect(placementTag(item('A', 'business', { placement: 'person' })).label).toBe('Placed by a person');
    expect(placementTag(item('A', 'business', { placement: 'set-aside', movedBy: 'Pat' })).label).toBe('Set aside by Pat');
  });
  it('gives the steps table its pin numbers', () => {
    const m = pinByStep(flow());
    expect(m.get('s1')).toBe(1);
    expect(m.get('s10')).toBe(2);
    expect(m.has('s2')).toBe(false);
    expect(pinByStep(undefined).size).toBe(0);
  });
});

describe('moving an item', () => {
  const steps = [{ id: 's1', label: 'Receive file' }, { id: 's2', label: 'Validate' }];
  it('offers every step, the whole flow and "not about this flow"', () => {
    expect(moveOptions(steps)).toEqual([
      { value: 'step:s1', label: 'Step 1: Receive file' }, { value: 'step:s2', label: 'Step 2: Validate' },
      { value: 'whole', label: 'Whole flow' }, { value: 'set-aside', label: 'Not about this flow' },
    ]);
  });
  it('names a step\'s pin when it has one', () => {
    expect(moveOptions(steps, new Map([['s2', 1]]))[1].label).toBe('Step 2 (pin 1): Validate');
  });
  it('round-trips between where an item sits and the request body', () => {
    expect(currentValue('s2')).toBe('step:s2');
    expect(currentValue(null)).toBe('whole');
    expect(currentValue('set-aside')).toBe('set-aside');
    expect(bodyFor('step:s2')).toEqual({ stepId: 's2' });
    expect(bodyFor('whole')).toEqual({ stepId: null });
    expect(bodyFor('set-aside')).toEqual({ stepId: 'set-aside' });
  });
  it('offers "Back to the suggestion" only for a person\'s placement, and says where that is', () => {
    expect(canReset(item('A', 'business'))).toBe(false);
    expect(canReset(item('A', 'business', { placement: 'unplaced' }))).toBe(false);
    expect(canReset(item('A', 'business', { placement: 'person' }))).toBe(true);
    expect(canReset(item('A', 'business', { placement: 'set-aside' }))).toBe(true);
    expect(resetLabel(item('A', 'business', { suggestedStepId: 's2' }), steps)).toBe('Back to the suggestion (step 2)');
    expect(resetLabel(item('A', 'business', { suggestedStepId: null }), steps)).toBe('Back to the suggestion (whole flow)');
  });
});
