// What the planning and Scrum documents need from outside the project graph, derived once per graph and only when a
// document asks for it: the stakeholder register (people, roles and organisations named in every uploaded document,
// from the extractor in server/src/stakeholders) and the action items and decisions recorded in meeting notes.
// Deterministic reads of stored data; nothing here is sent to a model.
import type { Sentence, StakeholderRegister } from '../../../shared/types.ts';
import type { Graph } from './graph.ts';

/** One action item from an action table in a source document (kickoff notes, steering minutes). */
export interface SourceAction {
  /** The reference the document gives it ("A-1"), or "A-" and its number when it has only a number. */
  ref: string;
  action: string;
  owner: string;
  /** The due date as written. */
  dueText?: string;
  /** The due date as an ISO date, when it can be read. */
  due?: string;
  docName: string;
  section: string;
  /** Date of the meeting the action was raised in, when the document states one. */
  raised?: string;
}

/** One decision recorded in a source document's Decisions list. */
export interface SourceDecision { text: string; docName: string; date?: string; /** The whole item, for working out who decided it. */ full?: string }

export interface ProjectPeople {
  register: StakeholderRegister;
  actions: SourceAction[];
  decisions: SourceDecision[];
  /** Names of the documents that hold action tables or decision lists. */
  meetingDocs: string[];
}

export const NO_REGISTER: StakeholderRegister = { stakeholders: [], documents: [], restored: 0 };
const peopleMemo = new WeakMap<Graph, ProjectPeople>();

/**
 * The stakeholder register and meeting records of a graph's project. The register comes from the stakeholder
 * extractor through graph.stakeholders; the meeting records from every uploaded file's current sentences. Empty for a
 * graph built without a database (unit fixtures).
 */
export function peopleOf(g: Graph): ProjectPeople {
  const hit = peopleMemo.get(g);
  if (hit) return hit;
  let register = NO_REGISTER;
  try { register = g.stakeholders?.() ?? NO_REGISTER; } catch { register = NO_REGISTER; }
  let records: ReturnType<typeof readMeetingRecords> = { actions: [], decisions: [], meetingDocs: [] };
  try { records = readMeetingRecords((g.sources.files ?? []).map((f) => ({ name: f.name, sentences: f.sentences() }))); } catch { /* no files */ }
  const p = { register, ...records };
  peopleMemo.set(g, p);
  return p;
}

// ---------------------------------------------------------------- dates

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
  aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};
const MONTH_RE = 'Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?';
const DATE_RES: RegExp[] = [
  new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?\s+(${MONTH_RE})\.?,?\s+(\d{4})\b`, 'gi'),
  new RegExp(String.raw`\b(${MONTH_RE})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b`, 'gi'),
  /\b(\d{4})-(\d{2})-(\d{2})\b/g,
];

const iso = (y: number, m: number, d: number) => (m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : undefined);

/** Every full date (day, month and year) written in a text, as ISO dates in the order they appear. */
export function datesIn(text: string): string[] {
  const found: { at: number; d: string }[] = [];
  DATE_RES.forEach((re, k) => {
    for (const m of (text ?? '').matchAll(re)) {
      let d: string | undefined;
      if (k === 0) d = iso(+m[3], MONTHS[m[2].toLowerCase().replace(/\.$/, '')] ?? MONTHS[m[2].toLowerCase().slice(0, 3)], +m[1]);
      else if (k === 1) d = iso(+m[3], MONTHS[m[1].toLowerCase()] ?? MONTHS[m[1].toLowerCase().slice(0, 3)], +m[2]);
      else d = iso(+m[1], +m[2], +m[3]);
      if (d) found.push({ at: m.index ?? 0, d });
    }
  });
  return found.sort((a, b) => a.at - b.at).map((x) => x.d);
}

/** The first full date in a text, as an ISO date. */
export function parseDate(text: string | undefined): string | undefined {
  return text ? datesIn(text)[0] : undefined;
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "2027-01-04" as "4 January 2027" (or "4 Jan 2027" when short). */
export function longDate(isoDate: string | undefined, short = false): string {
  if (!isoDate) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
  if (!m) return isoDate;
  const name = MONTH_NAMES[+m[2] - 1] ?? '';
  return `${+m[3]} ${short ? name.slice(0, 3) : name} ${m[1]}`;
}

// ---------------------------------------------------------------- reading the source documents

/** "Header: value; Header: value" rows as stored for tables read as text, or the stored table cells. */
export function rowOf(s: Sentence): { headers: string[]; cells: string[] } | undefined {
  if (s.table && s.table.headers.length) return { headers: s.table.headers.map((h) => h.trim()), cells: s.table.cells.map((c) => (c ?? '').trim()) };
  const parts = s.text.split(/;\s+(?=[A-Z][A-Za-z ./#'-]{0,40}:\s)/);
  if (parts.length < 2) return undefined;
  const headers: string[] = []; const cells: string[] = [];
  for (const p of parts) {
    const m = /^([A-Z][A-Za-z ./#'-]{0,40}):\s*(.*)$/.exec(p.trim());
    if (!m) return undefined;
    headers.push(m[1].trim()); cells.push(m[2].trim());
  }
  return { headers, cells };
}

const ACTION_H = /^(?:action|actions|action item|task|description of action)$/i;
const OWNER_H = /^(?:owner|action owner|who|responsible|assigned to|assignee|by whom)$/i;
const DUE_H = /^(?:due|due date|by when|target date|deadline|date due|by)$/i;
const REF_H = /^(?:no\.?|#|id|ref|reference|number|item)$/i;
const DECISION_HEADING = /^(?:[\d.]+\s+)?(?:decisions?\b|key decisions|decision log|decisions? (?:made|taken|agreed))/i;
const AND_DECISIONS = /\band decisions\b/i;
export const DECIDED = /\b(?:agreed|decided|confirmed|approved|will be|will cover|owns?|only\b.*\bmay\b|must not|is \d+|are loaded|is loaded)\b/i;
export const NOT_DECIDED = /\b(?:remain(?:s)? open|not discussed|not closed|will confirm|to be confirmed|was noted|stays open|follow up|to check)\b/i;

/** Action items and decisions from every current document of a project, in document order. Pure; used by loadPeople and tests. */
export function readMeetingRecords(docs: { name: string; sentences: Sentence[] }[]): { actions: SourceAction[]; decisions: SourceDecision[]; meetingDocs: string[] } {
  const actions: SourceAction[] = [];
  const decisions: SourceDecision[] = [];
  const meetingDocs = new Set<string>();
  for (const d of docs) {
    const sents = d.sentences.slice().sort((a, b) => a.idx - b.idx);
    const meetingDate = sents.slice(0, 12).map((s) => /^(?:date|meeting date|held on)\s*:/i.test(s.text) ? parseDate(s.text) : undefined).find(Boolean);
    const nextMeeting = sents.map((s) => /\bnext (?:meeting|session)\b/i.test(s.text) ? parseDate(s.text) : undefined).find(Boolean);
    let n = 0;
    for (const s of sents) {
      if (s.kind === 'heading') continue;
      const row = rowOf(s);
      if (row) {
        const at = (re: RegExp) => row.headers.findIndex((h) => re.test(h));
        const a = at(ACTION_H); const o = at(OWNER_H);
        if (a >= 0 && o >= 0 && row.cells[a]) {
          n++;
          const due = at(DUE_H); const ref = at(REF_H);
          const dueText = due >= 0 ? row.cells[due] || undefined : undefined;
          const parsed = parseDate(dueText) ?? (dueText && /\bnext (?:meeting|session)\b/i.test(dueText) ? nextMeeting : undefined);
          const refText = ref >= 0 && row.cells[ref] ? row.cells[ref].replace(/\.$/, '') : String(n);
          actions.push({ ref: /^\d+$/.test(refText) ? `A-${refText}` : refText, action: row.cells[a], owner: row.cells[o], dueText, due: parsed, docName: d.name, section: s.sectionPath[s.sectionPath.length - 1] ?? '', raised: meetingDate });
          meetingDocs.add(d.name);
          continue;
        }
      }
      const heading = s.sectionPath[s.sectionPath.length - 1] ?? '';
      if ((s.kind === 'list-item' || s.kind === 'prose') && (DECISION_HEADING.test(heading.trim()) || AND_DECISIONS.test(heading))) {
        // under a plain "Decisions" heading every item is a decision; under "Discussion and Decisions" only the items
        // that record one (agreed, confirmed, decided) and do not say the point stays open
        const strict = DECISION_HEADING.test(heading.trim());
        if (!strict && (!DECIDED.test(s.text) || NOT_DECIDED.test(s.text))) continue;
        decisions.push({ text: shorten(s.text, 260), docName: d.name, date: meetingDate, full: s.text });
        meetingDocs.add(d.name);
      }
    }
  }
  return { actions, decisions, meetingDocs: [...meetingDocs] };
}

function shorten(t: string, max: number): string {
  const s = t.replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const stop = cut.lastIndexOf('. ');
  return stop > max * 0.5 ? cut.slice(0, stop + 1) : `${cut.slice(0, cut.lastIndexOf(' '))}...`;
}
