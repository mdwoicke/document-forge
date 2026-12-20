// Change from any document. Today the Change screen takes only a new version of the primary BRD and proposes a ripple.
// This adds "Bring in another document" on Change: meeting notes or a transcript, an FRD or requirements sheet, a
// companion guide, a file layout, a current-state flow or a spec template, new or as a new version of one already
// uploaded. The app works out what the document can change, shows it, and walks the person through the same
// steps every time, ending in new document versions with deltas (the Document refresh, shared/refresh.ts).
//
// Nothing here is new machinery for changing things. A DocChange is a tracked plan that strings together what
// exists, and reports each step's real state:
//   - a new version of a requirement source (brd, frd, requirements-sheet) -> the existing ripple
//     (proposeRipple / approve / "Regenerate only what is stale"), shown inline;
//   - meeting notes or a transcript -> the Decision trail read for that document (shared/decisions.ts), proposals
//     shown inline to accept or dismiss;
//   - a document a stage reads as input -> that stage (and the ones after it) must be reopened, run and approved:
//       understand:  brd, frd, requirements-sheet (new document, not a new version: new requirements to extract)
//       quality:     companion-guide, meeting-notes (context: answers, contradictions, still-open matters)
//       design:      requirements-sheet, file-layout, current-state-flow, companion-guide
//       documents:   spec-template (a new template generation for the Technical Specification)
//     Derive this table from the stages' own loadDocs calls (server/src/pipeline/stages/*.ts) and keep a test that
//     fails if a stage starts reading a type the table does not list.
//   - always last: the Document refresh (which documents changed and why; save new versions; deltas by document).
//
// API (under /api/projects/:p):
//   POST /changes/upload   multipart file, fields: type?, versionOf? (docId)  -> DocChange
//                          (author, admin; uses the normal intake upload: type detection, scrubbing profile 2,
//                          speaker and staff names removed; audit "change.upload")
//   POST /changes          { docId, version? }  -> DocChange   (author, admin; an already uploaded document)
//   GET  /changes          -> DocChangeSummary[]   newest first (any role)
//   GET  /changes/:id      -> DocChange            step states computed live (any role)
//   POST /changes/:id/close { reason? } -> DocChange (author, admin; "done" or "dismissed"; audit "change.close")
//
// Rules:
// - Every step's state is read from the project as it stands (ripple status, proposals accepted, stage states,
//   refresh plan); none is stored as a flag that can drift. A step done elsewhere in the app shows done here.
// - Nothing is changed by opening or reading a DocChange. Steps run only by a person's action, through the existing
//   endpoints and their role checks and approvals.
// - The preview of affected documents is honest: for proposals and ripple items, the documents whose blocks cite
//   those items (the refresh's own lookup); for a stage re-run, "documents built from <stage>" by name, marked as
//   expected, until the refresh can show the real list.
// - Privacy is the same as intake and the decision trail: no names in the change record, audit or anything sent out.

import type { SourceDocType, StageId } from './types.ts';

export type ChangeRoute = 'ripple' | 'decisions' | 'stages';

export type StepKind =
  | 'review-ripple'       // approve or dismiss the ripple of a new requirement-source version
  | 'regenerate-stale'    // after an approved ripple: run affected stages with only stale, approve each
  | 'accept-decisions'    // accept or dismiss decision-trail proposals from this document
  | 'rerun-stage'         // reopen, run and approve a stage that reads this document (and those after it)
  | 'refresh-documents';  // save new versions of affected documents, see deltas

export interface ChangeStep {
  kind: StepKind;
  /** "Approve the ripple", "Accept or dismiss 5 proposals", "Re-run the Quality gate", "Refresh documents". */
  title: string;
  /** One line on why and what it does. */
  detail: string;
  stage?: StageId;
  state: 'waiting' | 'ready' | 'in-progress' | 'done' | 'skipped';
  /** "3 of 5 decided", "Running", "Waiting for approval", "12 documents changed". */
  progress?: string;
  /** Hash route that acts on it, when the action lives elsewhere (stage screen, Decisions, Refresh). */
  link?: string;
}

export interface AffectedDoc { type: string; title: string; expected: boolean; why: string }

export interface DocChangeSummary {
  id: string;
  createdAt: string;
  createdBy: string;       // display name of the signed-in user
  doc: { id: string; name: string; type: SourceDocType; version: number; isNewVersion: boolean };
  route: ChangeRoute[];
  status: 'open' | 'done' | 'dismissed';
  /** "Meeting notes, 9 Dec: 5 proposals; Quality gate to re-run; then refresh." */
  summary: string;
}

export interface DocChange extends DocChangeSummary {
  steps: ChangeStep[];
  /** Ripple id when route includes 'ripple' (the existing ripple view is shown inline). */
  rippleId?: string;
  /** Decision proposal ids from this document when route includes 'decisions'. */
  proposalIds?: string[];
  /** Stages that read this document type, in pipeline order. */
  stages: StageId[];
  affected: AffectedDoc[];
  closedAt?: string;
  closeReason?: string;
  /**
   * Added to the contract: a plain warning about the document itself, computed live. Today only "staff names were not
   * removed" (scrub profile 1), which stops the decision trail from reading it, said the way the decision trail says it.
   */
  notice?: string;
}
