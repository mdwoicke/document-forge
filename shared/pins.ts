// Impact pins on future-state flows: the contract shared by the server and the web app.
//
// A flow step carries no links of its own (the design stage links requirements to the whole flow), so every pin
// placement here is either SUGGESTED by matching words and lanes, or PLACED by a person. Nothing pretends to be
// more certain than that: an item the matcher cannot place on one step with a clear margin stays on the flow as a
// whole ("whole flow", pin 0) until a person places it.
//
// API (all under /api/projects/:key):
//   GET    /pins                              -> PinsOverview              (any signed-in role)
//   GET    /pins/:flowId                      -> FlowPins                  (any signed-in role)
//   PUT    /pins/:flowId/items/:itemId        PlacePinBody -> FlowPins     (admin, author, reviewer)
//   DELETE /pins/:flowId/items/:itemId        -> FlowPins                  (back to the suggestion; admin, author, reviewer)
//   GET    /documents/process-flows/export?format=drawio&pins=1   the draw.io file with the pins drawn on it
import type { NodeKind } from './types.ts';

/** The four trays under a flow, in this order. */
export type PinTray = 'business' | 'technical' | 'config' | 'irad';
export const PIN_TRAYS: PinTray[] = ['business', 'technical', 'config', 'irad'];
export const PIN_TRAY_LABEL: Record<PinTray, string> = { business: 'Business', technical: 'Technical', config: 'Config', irad: 'IRAD' };

/** How an item came to sit where it does. */
export type PinPlacement =
  | 'suggested'   // the matcher put it on this step (shared words, lane, kind of work)
  | 'unplaced'    // the matcher could not choose one step with confidence: it sits on the whole flow
  | 'person'      // a person placed it (on a step, or on the whole flow)
  | 'set-aside';  // a person said it is not about this flow: listed apart, not pinned

export interface PinItem {
  id: string;                 // graph node id: STO-031, Q-07, RSK-04, CMP-12, IF-03, MAP-08
  kind: NodeKind;             // backlog | component | interface | mapping | question | risk
  title: string;
  /** One plain line under the title: the story's description, the question, the risk, what the component does. */
  detail: string;
  tray: PinTray;
  /** The requirements that tie the item to this flow. */
  reqIds: string[];
  /** No source sentence behind it: an assumption, or nothing it rests on cites the document. Shown amber. */
  noSource: boolean;
  /** Questions: still waiting for an answer (or answered only as a working assumption). */
  open?: boolean;
  blocking?: boolean;
  placement: PinPlacement;
  /** Why it sits here, in plain words: "Shares 'keyword file' with the step and sits in the EIS lane." or "Placed by Pat (reviewer) on 15 Dec 2026." */
  why: string;
  /** The step the matcher would choose (null: none with confidence). Kept when a person moved it, so "Reset" can say where it goes back to. */
  suggestedStepId: string | null;
  movedBy?: string;
  movedAt?: string;
}

export interface FlowPin {
  /** 1, 2, 3 ... in step order; 0 is the whole flow. */
  n: number;
  /** null for the whole flow. */
  stepId: string | null;
  stepLabel: string;          // "Whole flow" for pin 0
  lane?: string;
  items: PinItem[];
  /** Some item on it has no source sentence. */
  amber: boolean;
  trays: Record<PinTray, number>;
}

export interface FlowPins {
  flowId: string;
  flowTitle: string;
  /** Pins in order: the whole-flow pin first when it has items, then one per step that has items. Steps with nothing linked get no pin. */
  pins: FlowPin[];
  /** Items a person set aside as not about this flow. */
  setAside: PinItem[];
  counts: Record<PinTray, number>;
  /** How many items are on a step, on the whole flow, placed by a person. */
  placed: number;
  unplaced: number;
  byPerson: number;
}

export interface PinsOverview { flows: FlowPins[] }

/** stepId: a step of the flow; null: the whole flow; 'set-aside': not about this flow. */
export interface PlacePinBody { stepId: string | null | 'set-aside' }
