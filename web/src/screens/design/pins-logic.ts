// Pure helpers behind impact pins on the Design screen's flows: where a pin sits on the drawn diagram, which pins and
// tray items stand out for a choice, what a pin says to a screen reader, and the "Move to" choices for an item.
// The contract (and the API) is shared/pins.ts; nothing here talks to the server.
import { PIN_TRAYS, PIN_TRAY_LABEL, type FlowPin, type FlowPins, type PinItem, type PinTray, type PlacePinBody } from '../../../../shared/pins.ts';

export { PIN_TRAYS, PIN_TRAY_LABEL };

/** The id a flow step gets in the Mermaid text (flowToMermaid) and so in the drawn picture. */
export const mermaidNodeId = (stepId: string) => `n_${stepId.replace(/[^A-Za-z0-9_]/g, '_')}`;

const reEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Does a drawn shape belong to this step? Mermaid gives each shape `data-id="<node id>"` and a DOM id of the form
 * `<diagram id>-flowchart-<node id>-<counter>`. Prefer the exact data-id; fall back to the DOM id with a boundary on
 * both sides, so step s1 never matches s10.
 */
export function shapeMatches(dataId: string | null | undefined, domId: string | null | undefined, stepId: string): boolean {
  const nid = mermaidNodeId(stepId);
  if (dataId) return dataId === nid;
  if (!domId) return false;
  return new RegExp(`(^|-)${reEscape(nid)}(-\\d+)?$`).test(domId);
}

/** Every item on a flow that is pinned (not set aside), with the pin it sits on. */
export interface TrayEntry { n: number; stepId: string | null; item: PinItem }
export function trayEntries(fp: FlowPins): Record<PinTray, TrayEntry[]> {
  const out = Object.fromEntries(PIN_TRAYS.map((t) => [t, [] as TrayEntry[]])) as Record<PinTray, TrayEntry[]>;
  for (const p of [...fp.pins].sort((a, b) => a.n - b.n)) for (const item of p.items) out[item.tray]?.push({ n: p.n, stepId: p.stepId, item });
  return out;
}

/** A pin's items in the trays that are showing. */
export const itemsShowing = (pin: FlowPin, trays: ReadonlySet<PinTray>) => pin.items.filter((i) => trays.has(i.tray));

/** Pins that still have something in the trays that are showing; the rest are hidden by the filter. */
export const visiblePins = (fp: FlowPins, trays: ReadonlySet<PinTray>) => fp.pins.filter((p) => itemsShowing(p, trays).length > 0);

/** Turn a tray on or off; the last tray showing cannot be turned off (that would hide every pin). */
export function toggleTray(trays: ReadonlySet<PinTray>, t: PinTray): Set<PinTray> {
  const next = new Set(trays);
  if (next.has(t)) { if (next.size > 1) next.delete(t); } else next.add(t);
  return next;
}

/** What stands out: a chosen pin lights up with its items; a chosen item lights up with its pin. */
export type PinChoice = { pin: number } | { item: string } | null;
export function highlight(fp: FlowPins | undefined, choice: PinChoice): { pins: Set<number>; items: Set<string> } {
  const pins = new Set<number>(), items = new Set<string>();
  if (!fp || !choice) return { pins, items };
  if ('pin' in choice) {
    const p = fp.pins.find((x) => x.n === choice.pin);
    if (p) { pins.add(p.n); for (const i of p.items) items.add(i.id); }
  } else {
    for (const p of fp.pins) if (p.items.some((i) => i.id === choice.item)) pins.add(p.n);
    if (pins.size) items.add(choice.item);
  }
  return { pins, items };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The pin's name for a screen reader: "Pin 3: Receive, validate. 4 items, 1 with no source sentence". */
export function pinAria(pin: FlowPin): string {
  const where = pin.stepId === null ? 'the whole flow' : pin.stepLabel;
  const amber = pin.items.filter((i) => i.noSource).length;
  return `Pin ${pin.n}: ${where}. ${plural(pin.items.length, 'item')}${amber ? `, ${amber} with no source sentence` : ''}`;
}

/** The whole-flow pin's visible label: "Pin 0 · whole flow: 7 items not tied to one step". */
export const wholeFlowLabel = (pin: FlowPin) => `Pin ${pin.n} · whole flow: ${plural(pin.items.length, 'item')} not tied to one step`;
export const WHOLE_FLOW_TITLE = 'These items concern this flow, but no one step was a clear match. Open to see them or to place them on a step.';

/** Pin number for each step that has one (the "Pin" column of the steps table). */
export const pinByStep = (fp: FlowPins | undefined) => new Map((fp?.pins ?? []).filter((p) => p.stepId !== null).map((p) => [p.stepId as string, p.n]));

/** The tag that says how an item came to sit where it does. */
export function placementTag(item: PinItem): { label: string; tone: 'suggested' | 'unplaced' | 'person' } {
  const who = item.movedBy?.trim();
  switch (item.placement) {
    case 'suggested': return { label: 'Suggested', tone: 'suggested' };
    case 'unplaced': return { label: 'Not placed on a step', tone: 'unplaced' };
    case 'person': return { label: who ? `Placed by ${who}` : 'Placed by a person', tone: 'person' };
    case 'set-aside': return { label: who ? `Set aside by ${who}` : 'Set aside', tone: 'person' };
  }
}

export const KIND_WORD: Record<string, string> = {
  backlog: 'Story', component: 'Component', interface: 'Interface', mapping: 'Mapping', question: 'Question', risk: 'Risk',
};
export const kindWord = (k: string) => KIND_WORD[k] ?? (k ? k[0].toUpperCase() + k.slice(1).replace(/-/g, ' ') : 'Item');

// ---------- moving an item ----------
export const WHOLE = 'whole';
export const SET_ASIDE = 'set-aside';
const STEP = 'step:';

export interface StepRef { id: string; label: string }
export interface MoveOption { value: string; label: string }

/** "Move to" choices: every step (numbered as in the steps table, with its pin when it has one), the whole flow, and "not about this flow". */
export function moveOptions(steps: StepRef[], pinOf: ReadonlyMap<string, number> = new Map()): MoveOption[] {
  return [
    ...steps.map((s, i) => ({ value: STEP + s.id, label: `Step ${i + 1}${pinOf.has(s.id) ? ` (pin ${pinOf.get(s.id)})` : ''}: ${s.label}` })),
    { value: WHOLE, label: 'Whole flow' },
    { value: SET_ASIDE, label: 'Not about this flow' },
  ];
}

/** Where an item sits now, as a "Move to" value. */
export const currentValue = (where: string | null | 'set-aside') => (where === SET_ASIDE ? SET_ASIDE : where === null ? WHOLE : STEP + where);

/** The request body for a "Move to" value. */
export function bodyFor(value: string): PlacePinBody {
  if (value === SET_ASIDE) return { stepId: 'set-aside' };
  if (value === WHOLE) return { stepId: null };
  return { stepId: value.startsWith(STEP) ? value.slice(STEP.length) : value };
}

/** A person moved it or set it aside, so it can go back to what the matcher suggested. */
export const canReset = (item: PinItem) => item.placement === 'person' || item.placement === 'set-aside';

/** "Back to the suggestion" with where that is: a step, or the whole flow when the matcher had no clear step. */
export function resetLabel(item: PinItem, steps: StepRef[]): string {
  const i = item.suggestedStepId ? steps.findIndex((s) => s.id === item.suggestedStepId) : -1;
  return i >= 0 ? `Back to the suggestion (step ${i + 1})` : 'Back to the suggestion (whole flow)';
}

/** An empty set of pins for a flow, so a flow the server has nothing for still draws. */
export const emptyFlowPins = (flowId: string, flowTitle = ''): FlowPins => ({
  flowId, flowTitle, pins: [], setAside: [], counts: { business: 0, technical: 0, config: 0, irad: 0 }, placed: 0, unplaced: 0, byPerson: 0,
});
