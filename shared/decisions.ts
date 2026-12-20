// Decision trail from transcripts and meeting notes. Shared by the server and the web app.
//
// A meeting transcript (Teams/Zoom .vtt, .srt, .docx or .txt with "Speaker: words" turns) or meeting notes are
// uploaded on Intake like any document. The decision trail reads them and proposes, for a person to accept one by
// one, what the meeting settled:
//   - answer-question: an open question the meeting answered (with the words that answer it);
//   - edit-requirement: a requirement whose value the meeting changed ("we agreed 30 minutes, not 2 hours");
//   - new-question: something the meeting said is still open and no question covers yet;
//   - confirm-assumption: an assumption the meeting confirmed or rejected.
// Each proposal cites the transcript sentence(s), the meeting date and the speaker's ROLE. Nothing changes until a
// person accepts; an accepted proposal goes through the existing actions (question.answer, node.edit, node.create,
// question.accept) so the history, the document refresh (shared/refresh.ts) and staleness work as for a hand edit.
//
// API (under /api/projects/:p):
//   GET  /decisions                    -> DecisionTrail     (any signed-in role)
//   POST /decisions/read  { docId? }   -> DecisionTrail     (author, admin): read (or re-read) meeting documents
//                                                           and propose; audit "decisions.read"
//   POST /decisions/:id/accept { edit? } -> DecisionTrail   (author, admin; audit "decisions.accept"; optional edit
//                                                           of the proposed answer or wording before accepting)
//   POST /decisions/:id/dismiss { reason? } -> DecisionTrail (author, admin; audit "decisions.dismiss")
//
// PRIVACY AND NAMES (these come first; every rule is tested):
// 1. Speaker labels are names. At intake, before scrubbing, every speaker label in a transcript ("Jordan Pike:",
//    "<v Jordan Pike>", "JORDAN PIKE  10:02") is captured as a staff name into the encrypted stakeholder capture
//    store, with the role when the stakeholder register knows it. Scrub profile 2 then replaces the label and every
//    other mention with "[Staff: <role>]", or a stable "[Speaker N]" for the project when the role is unknown.
// 2. The unscrubbed transcript is not kept (as for every upload). Speaker names are never logged, never written to
//    the audit log, never put in a proposal, and never sent to a model. The UI shows the role placeholder only.
// 3. Model calls (only with a live provider, task "decisions@1", its own prompt and schema; prompts of other tasks
//    are unchanged) send only: scrubbed transcript sentences, open question texts with their addressed role, and the
//    statements of the requirements involved. With replay or no provider, the built-in reader proposes from fixed
//    patterns (DECIDED / NOT_DECIDED in server/src/docs/people.ts readMeetingRecords) and term overlap, and says so.
// 4. A transcript scrubbed with profile 1 (staff names not removed) is refused by the decision trail with a plain
//    reason ("Upload it again so staff names are removed first").
// 5. Health or member data in a transcript is masked by the existing profile-1 detectors like any document.

import type { NodeKind } from './types.ts';

export type DecisionKind = 'answer-question' | 'edit-requirement' | 'new-question' | 'confirm-assumption';

export interface Cite {
  docId: string;
  docName: string;
  sentenceId: string;   // S-41 within that document
  text: string;         // the scrubbed sentence
  speaker?: string;     // "[Staff: Enrollment Operations Manager]" or "[Speaker 2]", never a name
  at?: string;          // "00:14:32" in the recording, when the transcript has times
}

export interface DecisionProposal {
  id: string;
  kind: DecisionKind;
  status: 'proposed' | 'accepted' | 'dismissed';
  /** The item it acts on: Q-08, REQ-061. Empty for new-question. */
  target?: { id: string; kind: NodeKind; text: string };
  /** What accepting does, in one line: "Answer Q-08: 30 minutes, measured from receipt." */
  summary: string;
  /** The proposed answer, new requirement wording, or new question text. */
  proposed: string;
  /** For edit-requirement: the current wording, for a before/after view. */
  current?: string;
  /**
   * For new-question: the role the question goes to (the speaker's role when known, else the role of the requirement
   * it is about). Added to the contract because a new question needs a role and has no target to take it from.
   */
  addressedTo?: string;
  /** For new-question: the requirement the open point is about, linked to the new question on accept. */
  relatedId?: string;
  cites: Cite[];
  meetingDate?: string;
  confidence: 'high' | 'medium' | 'low';
  /** "built-in reader" or "model": how it was found. */
  foundBy: 'reader' | 'model';
  /** How it was found, in one plain line ("Settled wording, and 3 of the question's terms ..."). */
  why?: string;
  /** The text actually recorded, when the person edited the proposal before accepting it. */
  acceptedText?: string;
  decidedAt?: string;   // when accepted or dismissed
  decidedBy?: string;   // display name of the signed-in user
  dismissReason?: string;
}

export interface MeetingDoc {
  docId: string;
  name: string;
  date?: string;
  kind: 'transcript' | 'notes';
  sentences: number;
  speakers: number;     // distinct speaker placeholders
  /** "removed" when staff names were scrubbed (profile 2); otherwise the trail refuses it. */
  names: 'removed' | 'not-removed' | 'failed';
  readAt?: string;
}

export interface DecisionTrail {
  meetings: MeetingDoc[];
  proposals: DecisionProposal[];
  /** "3 meetings read: 7 proposals waiting (4 answers, 2 requirement changes, 1 new question)." */
  summary: string;
  /** How proposals were found on the last read. */
  reader: 'model' | 'built-in';
}
