// Talk to the diagram: a person types a change to a process flow in plain words; the app turns it into a small set of
// edits, redraws the flow as a proposal (added in green, removed struck through in red, changed in amber), and applies
// nothing until a person accepts. Shared by the server and the web app.
//
// API (under /api/projects/:p):
//   POST /flows/:flowId/proposals          body ProposeBody  -> FlowProposal   (author or admin; nothing saved to the flow)
//   POST /flows/:flowId/proposals/:id/accept  body AcceptBody -> AcceptResult (author or admin)
//   POST /flows/:flowId/proposals/:id/dismiss                 -> { ok: true }  (author or admin)
//   GET  /flows/:flowId/proposals          -> FlowProposal[] (any signed-in role; open ones first, last 20)
//
// Rules:
// - Only five kinds of edit exist (FlowEdit). Anything else in the request is reported back in `notUnderstood`, never
//   guessed at. Every edit refers to steps by their ids in the current flow; an edit naming a step that does not exist
//   is dropped with a reason.
// - A model reads the request when one is connected (task "flowedit", its own prompt and schema, recorded for replay
//   like every live call). With the offline mock, or when no model answers, a plain-words parser handles the common
//   phrasings ("rename X to Y", "add X after Y in lane Z", "move X to lane Z", "send X to Y", "remove X"). The proposal
//   says which one read it (`readBy`).
// - Accepting writes the new steps to the flow as a human edit (audit "flow.edit", detail with counts and ids only) and
//   raises a graph change, so every document that shows the flow (process flows, high-level design, draw.io export)
//   shows the new version on next open. A proposal made against an older version of the flow cannot be accepted
//   (409, "The flow changed since this proposal; make it again").
// - Removing a step reconnects each of its predecessors to each of its successors (labels kept from the outgoing
//   link), so the flow never breaks into pieces silently. The proposal lists any step left unreachable.
import type { FlowData, FlowStep } from './types.ts';

export type FlowEdit =
  | { op: 'add-step'; label: string; lane: string; laneType?: FlowStep['laneType']; kind?: 'step' | 'decision' | 'error' | 'end'; after: string; before?: string; linkLabel?: string }
  | { op: 'move-lane'; step: string; lane: string; laneType?: FlowStep['laneType'] }
  | { op: 'reroute'; from: string; to: string; replaces?: string; label?: string }
  | { op: 'rename'; step: string; label: string }
  | { op: 'remove-step'; step: string };

export interface ProposeBody { text: string }

export interface StepDiff {
  id: string;
  label: string;
  lane: string;
  state: 'added' | 'removed' | 'changed' | 'same';
  /** What changed on a changed step: "renamed from …", "moved from lane …", "links changed". */
  notes: string[];
}

export interface FlowProposal {
  id: string;
  flowId: string;
  flowTitle: string;
  text: string;
  status: 'open' | 'accepted' | 'dismissed' | 'outdated';
  createdBy: string;
  createdAt: string;
  decidedBy?: string;
  decidedAt?: string;
  /** Version stamp of the flow the proposal was made against (the flow node's updatedAt). */
  basedOn: string;
  readBy: 'model' | 'parser';
  edits: FlowEdit[];
  /** One line per edit in plain words: "Add 'Validate in the gateway' after 'Receive file', in the Gateway lane." */
  editText: string[];
  /** Parts of the request that matched no edit, or edits dropped (with the reason). */
  notUnderstood: string[];
  before: FlowData;
  after: FlowData;
  diff: StepDiff[];
  /** Mermaid source of the proposed flow with added/removed/changed classes (removed steps drawn dashed). */
  mermaid: string;
  /** Steps no longer reachable from a start step after the edits. */
  unreachable: string[];
  /** Documents that show this flow and would change on accept, by title. */
  documents: string[];
  /** Source sentences that support the new wording, when any (id and text), found by word overlap; may be empty. */
  support: { sentenceId: string; text: string }[];
  counts: { added: number; removed: number; changed: number };
}

export interface AcceptBody { /** Optional: accept only some edits, by index into `edits`. Default all. */ only?: number[] }
export interface AcceptResult { proposal: FlowProposal; flow: { id: string; data: FlowData } }
