// Pure helpers for the decision trail screen (DecisionTrail.tsx): grouping and filtering proposals, and every line of
// wording the screen shows. Tested in tests/web/decisions-logic.test.ts.
import type { Cite, DecisionKind, DecisionProposal, MeetingDoc } from '@shared/decisions.ts';

export type StatusFilter = DecisionProposal['status'];
type Tone = 'teal' | 'amber' | 'red' | 'green' | 'quiet' | 'neutral';

export const KIND_ORDER: DecisionKind[] = ['answer-question', 'edit-requirement', 'confirm-assumption', 'new-question'];
export const KIND_LABEL: Record<DecisionKind, string> = {
  'answer-question': 'Answers to open questions',
  'edit-requirement': 'Changed requirement values',
  'confirm-assumption': 'Assumptions confirmed',
  'new-question': 'Points left open',
};
export const KIND_SHORT: Record<DecisionKind, string> = {
  'answer-question': 'Answer', 'edit-requirement': 'Requirement change', 'confirm-assumption': 'Assumption', 'new-question': 'New question',
};
export const ACCEPT_LABEL: Record<DecisionKind, string> = {
  'answer-question': 'Accept the answer', 'edit-requirement': 'Accept the change', 'confirm-assumption': 'Confirm it', 'new-question': 'Add the question',
};
export const EDIT_LABEL: Record<DecisionKind, string> = {
  'answer-question': 'The answer to record', 'edit-requirement': 'The new wording', 'confirm-assumption': 'What is confirmed', 'new-question': 'The question to ask',
};
export const STATUS_LABEL: Record<StatusFilter, string> = { proposed: 'Waiting', accepted: 'Accepted', dismissed: 'Dismissed' };

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const RANK = { high: 0, medium: 1, low: 2 } as const;

/** Proposals with this status, grouped by kind in a fixed order, most confident first. Empty groups are left out. */
export function groupProposals(ps: DecisionProposal[], status: StatusFilter): { kind: DecisionKind; label: string; items: DecisionProposal[] }[] {
  const shown = ps.filter((p) => p.status === status);
  return KIND_ORDER.map((kind) => ({
    kind, label: KIND_LABEL[kind],
    items: shown.filter((p) => p.kind === kind).sort((a, b) => RANK[a.confidence] - RANK[b.confidence] || a.id.localeCompare(b.id, 'en', { numeric: true })),
  })).filter((g) => g.items.length > 0);
}

export function statusCounts(ps: DecisionProposal[]): Record<StatusFilter, number> {
  return { proposed: ps.filter((p) => p.status === 'proposed').length, accepted: ps.filter((p) => p.status === 'accepted').length, dismissed: ps.filter((p) => p.status === 'dismissed').length };
}

/** Confidence as a badge: high reads green, low reads amber (a person should look twice). */
export function confidenceBadge(c: DecisionProposal['confidence']): { text: string; tone: Tone } {
  return c === 'high' ? { text: 'High confidence', tone: 'green' } : c === 'medium' ? { text: 'Medium confidence', tone: 'neutral' } : { text: 'Low confidence', tone: 'amber' };
}

export function foundByText(p: Pick<DecisionProposal, 'foundBy' | 'why'>): string {
  const who = p.foundBy === 'model' ? 'Found by the model' : 'Found by the built-in reader';
  return p.why ? `${who}. ${p.why.replace(/^The model:\s*/, '')}` : `${who}.`;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "2026-12-09" as "9 December 2026". */
export function longDate(iso?: string): string {
  const m = iso ? /^(\d{4})-(\d{2})-(\d{2})/.exec(iso) : null;
  return m ? `${+m[3]} ${MONTHS[+m[2] - 1]} ${m[1]}` : iso ?? '';
}

/** Who said a cited sentence and when: "[Speaker 2] at 00:14:32". A role placeholder only, never a name. */
export function citeWho(c: Cite): string {
  const who = c.speaker && /^\[(?:Staff: [^\]]+|Speaker \d+)\]$/.test(c.speaker) ? c.speaker : '';
  return [who, c.at ? `at ${c.at}` : ''].filter(Boolean).join(' ') || 'Speaker not recorded';
}

/** One line under a meeting: "9 December 2026 · transcript · 41 sentences · 4 speakers". */
export function meetingLine(m: MeetingDoc): string {
  return [
    m.date ? longDate(m.date) : 'Date not stated',
    m.kind === 'transcript' ? 'transcript' : 'notes',
    plural(m.sentences, 'sentence'),
    m.kind === 'transcript' ? plural(m.speakers, 'speaker') : '',
  ].filter(Boolean).join(' · ');
}

export function namesStatus(m: MeetingDoc): { text: string; tone: Tone; help?: string } {
  if (m.names === 'removed') return { text: 'Names removed', tone: 'green' };
  if (m.names === 'failed') return { text: 'Name removal failed', tone: 'red', help: 'Upload it again so staff names are removed first. Until then it is not read.' };
  return { text: 'Names not removed', tone: 'amber', help: 'It was uploaded before staff names were removed. Upload it again so staff names are removed first. Until then it is not read.' };
}

export function readText(m: MeetingDoc): string {
  if (m.names !== 'removed') return 'Not read';
  return m.readAt ? `Read ${longDate(m.readAt.slice(0, 10))}` : 'Not read yet';
}

/** What happened to a decided proposal, in one line. */
export function decidedLine(p: DecisionProposal): string {
  const when = p.decidedAt ? ` on ${longDate(p.decidedAt.slice(0, 10))}` : '';
  const by = p.decidedBy ? ` by ${p.decidedBy}` : '';
  if (p.status === 'accepted') return `Accepted${by}${when}${p.acceptedText ? ', edited first' : ''}.`;
  if (p.status === 'dismissed') return `Dismissed${by}${when}${p.dismissReason ? `: ${p.dismissReason}` : '.'}`;
  return '';
}

/** The text a proposal starts its edit box with. */
export const editStart = (p: DecisionProposal) => p.proposed;

/** What a successful accept did, for the toast. */
export function acceptedToast(p: DecisionProposal): string {
  switch (p.kind) {
    case 'answer-question': return `${p.target?.id} is answered.`;
    case 'edit-requirement': return `${p.target?.id} has the new wording.`;
    case 'confirm-assumption': return `${p.target?.id} is confirmed.`;
    case 'new-question': return `The question was added for the ${roleWords(p.addressedTo)}.`;
  }
}

/** The documents may be out of date once anything was accepted. */
export const showRefreshLink = (ps: DecisionProposal[]) => ps.some((p) => p.status === 'accepted');

/** The kind of item a target is, in words. */
export const targetWord = (p: DecisionProposal) => (p.target?.kind === 'requirement' ? 'Requirement' : 'Question');

const roleWords = (r?: string) => (!r || r === 'Business owner' ? 'business owner' : r);
/** The card's heading: short, since the proposed text and the quote follow it. */
export function cardTitle(p: DecisionProposal): string {
  switch (p.kind) {
    case 'answer-question': return `Answer ${p.target?.id ?? 'a question'}`;
    case 'confirm-assumption': return `Confirm the assumption on ${p.target?.id ?? 'an item'}`;
    case 'edit-requirement': return `Change the wording of ${p.target?.id ?? 'a requirement'}`;
    case 'new-question': return `Ask the ${roleWords(p.addressedTo)} a new question${p.relatedId ? ` about ${p.relatedId}` : ''}`;
  }
}

/** The label over the proposed text, which says what became of it once decided. */
export function proposedLabel(p: DecisionProposal): string {
  const done = p.status === 'accepted';
  if (p.kind === 'new-question') return done ? `Question added for the ${roleWords(p.addressedTo)}` : `Question for the ${roleWords(p.addressedTo)}`;
  if (p.kind === 'confirm-assumption') return done ? 'Confirmed' : 'To confirm';
  return done ? 'Answer saved' : 'Proposed answer';
}
