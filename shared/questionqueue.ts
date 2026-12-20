// Questions (the open-question queue): every question the project is waiting on, which role is asked, since when, and
// what work waits for the answer. Built live by server/src/questionqueue/; only the follow-up time is stored.
// What a question holds up comes from shared/holds.ts and is never worked out again here.
// Erasable TypeScript only (no enums, no parameter properties).
//
// API (under /api/projects/:p/question-queue):
//   GET /                    -> QuestionQueue   (any signed-in role; reads only)
//   PUT /follow-up           { days } -> FollowUp   (author, admin)
//   GET /export.csv?role=    -> text/csv   (any signed-in role). role: a role name, or NO_ROLE_KEY. Left out: every role.
// Answering, accepting as an assumption and re-addressing use the existing question routes, unchanged.
//
// Honesty rules:
// - Age is in working days and always has its start date beside it. A date the data cannot prove is "Not recorded".
// - The follow-up time is a placeholder until a person saves one. Never "late" or "overdue".
// - Dates are calendar days where the server runs (YYYY-MM-DD), so every reader sees the same one.
// - Roles and sections only: no field names or counts a person. A name the project knows is replaced by the person's role.
// The wording functions at the end are shared by the screen, the copied summary and the CSV, so they never disagree.
import type { HoldStory, QuestionHold } from './holds.ts';

export type DateBasis = 'created' | 'reopened' | 're-addressed' | 'assumed' | 'not-recorded';
export interface ClockDate { at?: string; basis: DateBasis; /** working days from that day to today; absent when at is absent */ workingDays?: number; calendarDays?: number }
export interface Clock {
  raisedAt?: string;                       // createdAt
  openSince: ClockDate;                    // start of the current open spell (basis created | reopened | not-recorded)
  withRoleSince: ClockDate;                // basis created | re-addressed | reopened | not-recorded
  assumedSince?: ClockDate;                // only when state is assumed
  wordingChangedAt?: string;
  reopened: boolean;
}
export type AskedState = 'not-in-a-pack' | 'in-a-pack' | 'exported' | 'reply-imported';
/**
 * Why a pack no longer counts as asking this question:
 * closed; prepared for anyone but the role the question is with now (an outside party, or a role it moved away from); or
 * prepared before the question was reopened.
 */
export type PackPast = 'closed' | 'other-audience' | 'before-reopened';
export interface QueuePack {
  id: string; kind: string; status: string; /** the role or outside party it was prepared for */ audience: string;
  preparedAt: string; exportedAt?: string; replyBy?: string; replyByPassed?: boolean; replyImportedAt?: string;
  /** Set when the pack is history only and does not count in `asked`. */
  past?: PackPast;
}
export interface QueueSource { docName: string; version: number; section: string; sentenceId: string; idx: number; via: 'question' | 'requirement' }
export interface QueueItem {
  id: string; question: string; why: string;
  state: 'open' | 'assumed'; assumedNoValue?: boolean; blocking: boolean;
  role: string; firstRole?: string;        // firstRole only when it differs
  /** Key of its group in QuestionQueue.roles and .sections. */
  roleKey: string; sectionKey: string;
  clock: Clock;
  asked: AskedState; packs: QueuePack[];
  /** Section the queue files it under: the first source's section, or '' (shown as "No source section"). */
  section: string; sources: QueueSource[];
  requirements: { id: string; title: string }[];
  holds: HoldStory[]; holdsPlanned: number; related: number;
  pole?: QuestionHold['pole']; notOnPlan?: string;
  /** withRoleSince.workingDays > followUp.days. Absent when the age is not known. */
  pastFollowUp?: boolean;
}
export interface QueueGroup { key: string; label: string; open: number; assumed: number; blocking: number; holding: number; notInAPack: number;
  /** Largest openSince.workingDays among its dated items; absent when none is dated. */
  oldestWorkingDays?: number; undated: number;
  /** Roles only: every spelling of this role in the project, so a remembered or linked role finds its group. */
  names?: string[];
  /** Sections only: the document the section is in. */
  docName?: string }
export interface FollowUp { days: number; confirmed: boolean; setByRole?: string; setAt?: string }
export interface QuestionQueue {
  projectKey: string; generatedAt: string; today: string;
  /** "Working days: Monday to Friday, less US federal public holidays … (the plan's calendar)" */
  ageNote: string;
  followUp: FollowUp;
  /** Whether there is work to hold: no backlog yet, a backlog with no sprint forecast yet, or both there. */
  work: 'no-backlog' | 'no-plan' | 'planned';
  items: QueueItem[];                      // every open or assumed live question, oldest open first, undated last
  roles: QueueGroup[];                     // alphabetical, never ordered by age
  sections: QueueGroup[];                  // document order
  totals: { open: number; assumed: number; blocking: number; holding: number; storiesHeld: number; notInAPack: number; pastFollowUp: number; replyByPassed: number; undated: number; answered: number };
  qualityRuns: { count: number; lastAt?: string };
  notes: string[];
}

// ---------- constants ----------

export const DEFAULT_FOLLOW_UP_DAYS = 5;
export const MIN_FOLLOW_UP_DAYS = 1;
export const MAX_FOLLOW_UP_DAYS = 60;
/** Group key of questions that name no role, and of questions with no source section. No real key looks like these. */
export const NO_ROLE_KEY = '(no-role)';
export const NO_SECTION_KEY = '(no-section)';
export const NO_ROLE_LABEL = 'No role named';
export const NO_SECTION_LABEL = 'No source section';
export const GUARDRAIL = 'An old question can mean its owner has too much to answer, or was never asked. It is not a measure of a person.';

// ---------- wording ----------

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** "3 Dec 2026". A day is shown as it is; a full time is shown on its local day. "Not recorded" when there is no date. */
export function queueDate(iso: string | undefined): string {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? 'Not recorded' : new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', ...(iso!.length === 10 ? { timeZone: 'UTC' } : {}) });
}
export const workingDaysText = (n: number) => count(n, 'working day');
/** An age. Zero reads the same everywhere: "less than 1 working day". */
export const ageText = (n: number) => (n === 0 ? 'less than 1 working day' : workingDaysText(n));
export const STATE_LABEL: Record<QueueItem['state'], string> = { open: 'Open', assumed: 'Assumption to confirm' };
export const ASKED_LABEL: Record<AskedState, string> = {
  'not-in-a-pack': 'Not in a pack yet', 'in-a-pack': 'In a pack, not exported', exported: 'Pack exported', 'reply-imported': 'Reply imported',
};
/** "Open 12 working days, since 3 Dec 2026", or that the date is not recorded. */
export function openText(c: Clock): string {
  const d = c.openSince;
  return d.at === undefined || d.workingDays === undefined ? 'Open since: not recorded. Age not known' : `Open ${ageText(d.workingDays)}, since ${queueDate(d.at)}`;
}
/** When this role's own clock differs from the question's: "With this role 3 working days, re-addressed 16 Dec 2026". */
export function roleText(c: Clock): string | undefined {
  const d = c.withRoleSince;
  if (d.basis === 're-addressed') return `With this role ${ageText(d.workingDays ?? 0)}, re-addressed ${queueDate(d.at)}`;
  return d.basis === 'not-recorded' && c.openSince.basis !== 'not-recorded' ? 'With this role since: not recorded' : undefined;
}
/** The notes that explain the dates: assumed, reopened, reworded. */
export function clockNotes(c: Clock): string[] {
  const a = c.assumedSince;
  return [
    ...(a ? [a.at === undefined ? 'Accepted as an assumption, date not recorded. Still to be confirmed.' : `Accepted as an assumption on ${queueDate(a.at)}. Still to be confirmed.`] : []),
    ...(c.openSince.basis === 'reopened' ? [`Reopened on that day. First raised on ${queueDate(c.raisedAt)}.`] : []),
    ...(c.openSince.basis === 'not-recorded' ? [c.raisedAt ? `First raised on ${queueDate(c.raisedAt)}, but part of its history is missing, so how long it has been open is not known.` : 'The day it was raised is not recorded.'] : []),
    ...(c.wordingChangedAt ? [`The wording changed on ${queueDate(c.wordingChangedAt)}.`] : []),
  ];
}
/** One sentence per pack, and the line for a question nobody has been asked. "Prepared" and "exported", never "sent". */
export function askedLines(x: Pick<QueueItem, 'packs' | 'asked'>): string[] {
  const out: string[] = [];
  if (x.asked === 'not-in-a-pack') out.push(x.packs.length ? 'Not in a pack for this role now. The owner may not have seen it.' : 'Not in a pack yet. The owner may not have seen it.');
  for (const p of [...x.packs.filter((y) => !y.past), ...x.packs.filter((y) => y.past)]) {
    const made = `${p.id}, prepared ${queueDate(p.preparedAt)}${p.exportedAt ? `, last exported ${queueDate(p.exportedAt)}` : ', not exported yet'}.`;
    if (p.past === 'other-audience') { out.push(`Also in a pack for ${p.audience}: ${made}`); continue; }
    if (p.past) {
      out.push(`Earlier pack ${made} ${p.past === 'closed' ? 'It is closed.' : 'It was prepared before the question was reopened.'}`);
      continue;
    }
    const reply = p.replyImportedAt ? ` A reply was imported on ${queueDate(p.replyImportedAt)}, and this question is still not settled.`
      : p.status === 'reply-imported' ? ' A reply was imported, and this question is still not settled.'
        : p.replyBy ? ` Reply ${p.replyByPassed ? 'was asked for by' : 'asked for by'} ${queueDate(p.replyBy)}.` : '';
    out.push(`In pack ${made}${reply}`);
  }
  return out;
}
/** What waits for the answer. The long pole's own sentence is shown beside it, unchanged. */
export function holdsText(x: Pick<QueueItem, 'blocking' | 'holds' | 'holdsPlanned' | 'related' | 'notOnPlan'>, work: QuestionQueue['work']): string {
  const related = x.related ? ` Relates to ${count(x.related, 'story', 'stories')}.` : '';
  if (!x.blocking) return `Not blocking: no work is held.${related}`;
  if (work === 'no-backlog') return 'The backlog has not been generated yet, so no story waits on it so far.';
  if (!x.holds.length) return `No story waits on it.${related}`;
  const held = `Holds up ${count(x.holds.length, 'story', 'stories')}`;
  if (work === 'no-plan') return `${held}. There is no sprint forecast yet.`;
  const first = Math.min(...x.holds.flatMap((s) => (s.sprint === null ? [] : [s.sprint])));
  if (!Number.isFinite(first)) return `${held}. ${x.notOnPlan ?? 'None of them is in a sprint'}.`;
  const outside = x.holds.length - x.holdsPlanned;
  return `${held}, the first in sprint ${first}${outside ? ` (${outside} not in a sprint)` : ''}.`;
}
/** "5 working days, a placeholder, not confirmed" or "7 working days, set by an author on 19 Dec 2026". */
export function followUpText(f: FollowUp): string {
  if (!f.confirmed) return `${workingDaysText(f.days)}, a placeholder, not confirmed`;
  return `${workingDaysText(f.days)}${f.setByRole ? `, set by ${/^[aeiou]/i.test(f.setByRole) ? 'an' : 'a'} ${f.setByRole}` : ', confirmed'}${f.setAt ? ` on ${queueDate(f.setAt)}` : ''}`;
}
/** The words of the mark. It keeps the word "placeholder" until a person confirms the number. */
export const followUpMark = (f: FollowUp) => (f.confirmed ? 'Follow up' : 'Follow up (placeholder)');
