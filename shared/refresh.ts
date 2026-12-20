// Document refresh: after anything changes (a new BRD version and its ripple, an accepted flow change, an edited or
// split requirement, an answered question, new meeting notes run through the Quality gate...), bring every affected
// document to a new saved version in one go, and keep a record of exactly what changed in each one.
//
// Documents are live views of the project, so the live text already moves when an item changes. What was missing:
//  1. knowing which documents now differ from their last saved version, and why;
//  2. re-drafting the model-written parts (Technical Specification sections and any other drafted text) whose
//     sources went stale, through the existing stage run with onlyStale, under the usual human approval;
//  3. saving all of them as new versions together (one "refresh"), with the deltas kept per document.
//
// API (under /api/projects/:p):
//   GET  /refresh                    -> RefreshPlan      (any signed-in role)
//   POST /refresh  { docs?, note?, skipRedraft? } -> RefreshBatch  (author, admin; 409 while a needed re-draft is not
//                                                         approved, unless body.skipRedraft === true; a first save of
//                                                         never-saved documents is never held; audit "documents.refresh")
//   POST /refresh/redraft { stage: 'documents' } -> RedraftResult  (author, admin; marks the out-of-date drafted
//                                                         sections stale, naming the cause; audit "documents.redraft-mark".
//                                                         The person then runs that stage with "only stale" and approves it.)
//   GET  /refresh/batches            -> RefreshBatchSummary[]   newest first
//   GET  /refresh/batches/:id        -> RefreshBatch
//   GET  /refresh/batches/:id/export?format=md|docx|pdf  -> a "Change report" document (audit "documents.refresh-export")
//
// Rules:
// - A document is "changed" when its live blocks hash differently from its latest saved version (doc_snapshots
//   content_hash). A document with no saved version yet is "new": the refresh saves v1 and lists it as "First saved
//   version", with no block deltas.
// - Deltas are computed per block id (ids are stable across renders): added, removed, changed (before/after text).
//   Text of a block is its readable text: headings and paragraphs as is, list items joined by new lines, tables as
//   "cell | cell" rows. Moves without text change are not deltas.
// - Causes are found, never guessed: stale items cited by the document's blocks (refs), and audit entries since the
//   document's last saved version (ripple.approve, flow.edit, item edits, answers, stage approvals), each with its id.
//   Context documents (meeting notes, companion guide) uploaded after the Quality gate was last approved are read by
//   nobody until it is reopened and run: the plan lists them as 'new-input' causes.
// - Text that only says what day it is ("Status of ... on 15 December 2026.") is masked before comparing, so a document
//   is not "changed" just because a day passed (normaliseText in server/src/docs/refresh.ts).
// - A drafted Technical Specification section is out of date when an item it derives from or cites (its requirements,
//   their questions and flows) changed in content after the section was last drafted. Marking turns it 'stale'.
// - Human edits are never overwritten (the existing conflict rules hold). The refresh saves what the live document
//   shows, including people's edits.
// - Re-drafting uses the existing stages with onlyStale and needs the usual approval; the refresh never approves a
//   stage itself.
// - Nothing is sent outside the app; no stakeholder names in causes (display names of signed-in users only).

import type { DocType, StageId } from './types.ts';

export type DeltaKind = 'added' | 'removed' | 'changed';

export interface BlockDelta {
  blockId: string;
  kind: DeltaKind;
  /** The nearest heading above the block, for orientation: "4.2 Error handling". */
  section: string;
  before?: string;
  after?: string;
  /** Item ids the block cites (after, else before). */
  refs: string[];
}

export interface Cause {
  kind: 'stale-item' | 'ripple' | 'flow-edit' | 'item-edit' | 'answer' | 'stage' | 'new-input' | 'other';
  /** REQ-061, FLW-01, Q-08, a ripple id, a stage id. */
  id: string;
  text: string;
  at?: string;
  by?: string;
}

export interface DocImpact {
  type: DocType;
  title: string;
  /** Latest saved version, 0 when none. */
  lastVersion: number;
  status: 'changed' | 'new' | 'unchanged';
  counts: { added: number; removed: number; changed: number };
  causes: Cause[];
  /** Drafted text in this document that needs the model to write it again before saving. */
  redraft?: { stage: StageId; items: string[]; text: string };
}

/** A drafted section that needs the model to write it again. */
export interface RedraftSection {
  id: string;
  heading: string;
  /** Already marked stale (waiting for the stage run), or found out of date and not marked yet. */
  marked: boolean;
  /** A person edited it: the re-draft comes back as a proposal to accept, never over their text. */
  edited: boolean;
  /** One sentence: why it needs re-drafting. */
  why: string;
  causes: Cause[];
}

export interface RedraftStep {
  stage: StageId;
  label: string;
  items: number;
  state: string;
  /** For the Documents stage: the Technical Specification sections to re-draft. */
  sections?: RedraftSection[];
  /** True when the stage has been run since the marking and is waiting for approval. */
  awaitingApproval?: boolean;
}

export interface RefreshPlan {
  docs: DocImpact[];
  /** Stages to run again (onlyStale) and approve before the refresh, in pipeline order. Empty when none. */
  redraft: RedraftStep[];
  /** "9 documents changed since their last version; 2 have never been saved. 3 tech spec sections need re-drafting first." */
  summary: string;
  /** Most documents have never been saved: lead with "Save a starting version of every document". */
  firstSave: boolean;
  /** Context documents uploaded after the Quality gate was last approved, read by nobody yet. */
  newInputs: Cause[];
  /** When the plan was worked out. */
  at: string;
}

export interface RedraftBody { stage: 'documents' }
export interface RedraftResult { marked: string[]; plan: RefreshPlan }
export interface RefreshBody { docs?: DocType[]; note?: string; skipRedraft?: boolean }

export interface DocDelta {
  type: DocType;
  title: string;
  fromVersion: number;     // 0 for a first saved version
  toVersion: number;
  counts: { added: number; removed: number; changed: number };
  deltas: BlockDelta[];    // empty for a first saved version
  causes: Cause[];
}

export interface RefreshBatchSummary {
  id: string;
  at: string;
  by: string;              // display name
  note: string;
  docs: number;
  counts: { added: number; removed: number; changed: number };
}

export interface RefreshBatch extends RefreshBatchSummary {
  documents: DocDelta[];
  /** Documents that were already up to date and were not given a new version. */
  unchanged: DocType[];
}
