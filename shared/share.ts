// Share packs: documents made to leave the building. Each pack is addressed to one audience (a role, an outside
// party or the document's author), asks for specific answers or decisions, and carries a reference so the reply can
// be brought back in and reviewed before anything is recorded. This file is the contract between the pack builder
// (server/src/share), the exporters (server/src/export), the reply import (server/src/share/replies) and the web
// screen (web/src/screens/share). Nothing here calls a model, and nothing is ever sent by the app itself.
import type { DocModel } from './types.ts';

/** The kinds of pack. Each has a recipient and something they send back. */
export type PackKind =
  | 'questions'    // open questions for one role: answer each
  | 'assumptions'  // working assumptions awaiting one role: confirm or correct each
  | 'decisions'    // conflicts and duplicates one owner must rule on: choose A, B or other
  | 'wording'      // requirements scored low, with a proposed rewrite, for the document's author: accept or correct
  | 'combined'     // everything for one role in one document: its questions, assumptions to confirm and decisions
  | 'partner';     // an outside party: the interfaces with them, what we assume about each, and the questions for them

export type PackItemKind = 'question' | 'assumption' | 'decision' | 'wording';

/** Who a pack can be addressed to. Packs are addressed to roles and parties, never to a named person. */
export interface PackAudience {
  key: string; label: string; kind: 'role' | 'party' | 'author'; items: number; blocking: number;
  /** Items on offer that are already in another pack not yet closed. Left out of a new pack unless chosen again. */
  alreadyOut?: { ref: string; packId: string }[];
  /** For a combined pack: how many items of each section ({ questions: 12, decisions: 6 }). */
  sections?: Partial<Record<PackKind, number>>;
}
/** One kind of pack and everyone it could go to right now (audiences with nothing to ask are left out). */
export interface PackOffer { kind: PackKind; title: string; description: string; audiences: PackAudience[] }

/** One thing the pack asks. `ref` is printed beside it and is how a reply row is matched back (for example "Q-02"). */
export interface PackItem {
  ref: string;
  itemKind: PackItemKind;
  /** The graph node the reply settles: the question, or the requirement for a wording item. Decisions name two. */
  nodeIds: string[];
  /** Node revisions when the pack was made, so the import can tell that an item changed since it was sent. */
  revs: number[];
  /** What was asked, as sent. */
  prompt: string;
  /** For a decision: the labelled options offered ("A", "B", ...). */
  options?: { label: string; text: string }[];
}

export type PackStatus = 'prepared' | 'reply-imported' | 'closed';
export interface SharePack {
  /** Also the reference printed on every page and in the email subject, for example "VEEF-PK-007". */
  id: string;
  projectId: string;
  kind: PackKind;
  audienceKey: string;
  audienceLabel: string;
  title: string;
  /** ISO date the reply is wanted by. */
  replyBy?: string;
  /** A line from the sender printed in the opening. */
  note?: string;
  /** The role sending it ("Business Analyst"); never a person's name unless the user typed one. */
  from?: string;
  items: PackItem[];
  /** Changes a person made to the wording before sending. Applied on top of the generated pack in preview and export. */
  edits?: PackEdits;
  editedAt?: string;
  editedBy?: string;
  createdAt: string;
  createdBy: string;
  status: PackStatus;
}

/**
 * A person's changes to a pack's wording. The reviewer reads the pack before it is saved or exported and may reword
 * the opening and any paragraph or table cell that is not an item reference or an answer space. Item references,
 * answer columns and tick choices cannot be edited (the reply import depends on them); an item is dropped by leaving
 * its ref out of `refs`, not by editing.
 */
export interface PackEdits {
  header?: Partial<Pick<PackHeader, 'title' | 'ask' | 'howToReply' | 'note'>>;
  /** Replacement text by block id, for 'p', 'h' and 'callout' blocks. */
  blocks?: Record<string, string>;
  /** Replacement text for one table cell, keyed `${blockId}:${item ref}:${column index}`. */
  cells?: Record<string, string>;
}

/**
 * The opening of a pack, set on `DocModel.pack`. The exporters draw it as a letter-style first page (Word, PDF) or a
 * first sheet (Excel): who it is for, what is needed and by when, how to reply, and the reference.
 */
export interface PackHeader {
  ref: string;
  kind: PackKind;
  title: string;
  projectName: string;
  /** "Enrollment Operations Manager" */
  preparedFor: string;
  from?: string;
  date: string;
  replyBy?: string;
  /** One or two sentences: what we need from you. */
  ask: string;
  /** Short numbered steps: how to fill it in and send it back. */
  howToReply: string[];
  /** Counts shown as small figures on the first page, for example [{ label: 'Questions', value: '12' }, { label: 'Blocking', value: '5' }]. */
  figures?: { label: string; value: string }[];
  note?: string;
}

/**
 * A reply table: set as `reply` on a table block. Column `refColumn` holds each item's ref; the columns listed in
 * `answerColumns` are left empty for the recipient (drawn as tall ruled boxes in Word and PDF, unlocked cells in
 * Excel). `choices`, when set, is printed as tick boxes in column `choiceColumn` ("Confirm", "Correct").
 */
export interface ReplyTableHint { refColumn: number; answerColumns: number[]; choiceColumn?: number; choices?: string[] }

// ---------------------------------------------------------------- API (all under /api/projects/:p/share, login required)
//
//   GET    /share                              -> ShareOverview
//   POST   /share/packs                        NewPackBody -> 201 SharePack            (admin, author, reviewer)
//   POST   /share/preview                      NewPackBody -> PackModel (nothing saved: read and edit before saving)
//   GET    /share/packs/:id                    -> SharePack
//   PUT    /share/packs/:id                    UpdatePackBody -> SharePack             (admin, author, reviewer)
//   GET    /share/packs/:id/preview            -> DocModel (with .pack set)
//   GET    /share/packs/:id/export?format=docx|pdf|xlsx|eml   -> file (eml: an unsent draft with the Word file attached)
//   GET    /share/packs/:id/email              -> PackEmail
//   DELETE /share/packs/:id                    -> { ok: true }                         (admin, author, reviewer)
//   POST   /share/packs/:id/replies            multipart "file" (docx or xlsx) or JSON { text } -> 201 ReplyImport
//   GET    /share/packs/:id/replies            -> ReplyImport[]
//   POST   /share/packs/:id/replies/:replyId/apply   ApplyReplyBody -> ApplyReplyResult (admin, author, reviewer)
//   DELETE /share/packs/:id/replies/:replyId   -> { ok: true }

export interface ShareOverview { offers: PackOffer[]; packs: SharePack[] }
export interface NewPackBody { kind: PackKind; audienceKey: string; /** leave out for everything on offer */ refs?: string[]; replyBy?: string; note?: string; from?: string; /** wording changes made in the preview before saving */ edits?: PackEdits }
/** Change a saved pack before it is exported: any of these; `edits` replaces the stored edits whole (send {} to go back to the generated wording). */
export interface UpdatePackBody { refs?: string[]; replyBy?: string; note?: string; from?: string; edits?: PackEdits; status?: PackStatus }
export interface PackEmail { subject: string; body: string; /** mailto: link with subject and body; the file is attached by hand */ mailto: string; attachmentName: string }

/** What the item looks like now, compared with when the pack was sent. */
export type ReplyItemState = 'open' | 'already-settled' | 'changed' | 'removed';
export interface ReplyRow {
  ref: string;
  itemKind: PackItemKind;
  prompt: string;
  state: ReplyItemState;
  /** The answer or position on record now, if any. */
  current?: string;
  /** What came back. Empty when the recipient left it blank. */
  reply: string;
  /** For a choice: the option or tick that came back ("Confirm", "A"). */
  choice?: string;
  /** Why this row needs a look before it is used ("The question was reworded after the pack was sent."). */
  warning?: string;
  /** Set once applied. */
  appliedAt?: string;
}
export interface ReplyImport {
  id: string;
  packId: string;
  source: 'docx' | 'xlsx' | 'pdf' | 'text';
  fileName?: string;
  importedAt: string;
  importedBy: string;
  rows: ReplyRow[];
  /** Text that came back but matched no item, for the reviewer to place by hand. */
  unmatched: string[];
}
export interface ApplyReplyBody {
  /** Who replied, as the reviewer types it (a role or a name); recorded with each answer. */
  respondent: string;
  /** Only the rows listed are applied; `text` may be edited by the reviewer first. */
  rows: { ref: string; text: string; choice?: string; /** replace an answer recorded after the pack was made (an 'already-settled' row); without it such a row is skipped */ overwrite?: boolean }[];
}
export interface ApplyReplyResult { applied: string[]; skipped: { ref: string; reason: string }[]; import: ReplyImport }

/** A pack's document model: an ordinary DocModel of type 'share-pack' with the opening set. */
export type PackModel = DocModel & { pack: PackHeader };
