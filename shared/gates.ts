// Review gates (Plan > Review gates): which outside reviews the work will need, why (quoting the words), and the latest
// date each request must go in. Built live by server/src/gates/; only lead times and people's decisions are stored.
// The functions here are the ONE place that words a lead time, a date and a request line, so the screen, the CSV and the
// copied summary can never show a placeholder number or a date worked out from one without the word "placeholder".
// Erasable TypeScript only (no enums, no parameter properties).
import type { Role } from './types.ts';

export type GateTypeId = 'compliance' | 'privacy' | 'security' | 'legal' | 'database' | 'vendor';
export const GATE_TYPE_IDS: GateTypeId[] = ['compliance', 'privacy', 'security', 'legal', 'database', 'vendor'];
/** The starting lead time, the same for every type on purpose. It is a placeholder, not a finding. */
export const PLACEHOLDER_LEAD_DAYS = 10;
export const MAX_LEAD_DAYS = 250;
/** A request date this many working days away or fewer is "soon". */
export const DUE_SOON_DAYS = 10;
export const GATE_ASSUMPTION = 'A review is taken to be needed before the sprint that builds the story starts.';

export interface GateType {
  id: GateTypeId;
  /** "Security review" */
  name: string;
  leadDays: number;
  /** False until an author or admin saves a lead time: the number is a placeholder. */
  leadConfirmed: boolean;
  leadSetByRole?: Role; leadSetAt?: string;
  /** False: not used on this project. Its rows are hidden and its decisions are kept. */
  enabled: boolean;
}

export type GateField = 'title' | 'description' | 'acceptance' | 'statement' | 'source' | 'group';
/** One quoted sentence or clause and the trigger phrases in it. */
export interface GateHit {
  /** The story or requirement whose words these are. */
  itemId: string;
  field: GateField;
  /** The sentence or clause, at most 200 characters. An ellipsis marks a cut. */
  quote: string;
  /** Where each phrase sits in `quote`. Empty for field 'group', which is a reason and not a quote. */
  marks: { at: number; length: number; phrase: string }[];
}

export type GateState = 'suggested' | 'confirmed' | 'dismissed';
export type GateTiming = 'overdue' | 'due-soon' | 'later' | 'no-date';

export interface GateRow {
  typeId: GateTypeId;
  /** A story, or a requirement that has no story yet. */
  itemId: string; kind: 'story' | 'requirement'; title: string;
  /** In-scope requirements the story builds (itself, for a requirement). */
  requirements: string[];
  hits: GateHit[];
  state: GateState;
  /** 'person': added by hand because the rules missed it. */
  origin: 'rules' | 'person';
  reason?: string;
  /** The role that decided and when. Never a name. */
  decidedRole?: Role; decidedAt?: string;
  /** Something to check again, in a sentence. */
  note?: string;
  /** Set when the text changed after a decision. It is left out of "confirm all". */
  changed?: boolean;
  /** With `changed`: what had been decided before the text changed. */
  was?: 'confirmed' | 'dismissed';
  /** Hash of everything this row was read from. Sent back with a decision so it applies only to the text that was shown. */
  textHash: string;
  sprint?: { number: number; start: string };
  /** Why there is no date. */
  noDate?: string;
  requestBy?: string;
  timing: GateTiming;
  /** False: requestBy comes from a placeholder lead time. */
  leadConfirmed: boolean;
}

/** A review type that is switched off, and how many decisions that hides. */
export interface GateHidden {
  typeId: GateTypeId; typeName: string;
  confirmed: number;
  /** Confirmed, but the text changed since. */
  recheck: number;
}

/** One request to one review team for one sprint. */
export interface GateLine {
  typeId: GateTypeId; typeName: string;
  sprint?: { number: number; start: string };
  requestBy?: string; timing: GateTiming; leadConfirmed: boolean;
  /** Item ids. Only `confirmed` makes this a request. */
  confirmed: string[]; suggested: string[];
}

export interface GateCounts {
  /** Request lines with at least one confirmed item, by timing. Suggestions are never in these. */
  requests: number; overdue: number; dueSoon: number; later: number; noDate: number;
  /** How many of the overdue and due-soon requests take their date from a placeholder lead time. */
  fromPlaceholder: number;
  /** Rows waiting for a person. */
  suggested: number; confirmed: number; dismissed: number;
  /** Suggested rows that were confirmed before their text changed. They are in `suggested` too. */
  recheck: number;
  /** Confirmed items of review types that are switched off. In none of the other counts. */
  hidden: number;
  /** Review types in use whose lead time is still a placeholder. */
  placeholderTypes: number;
}

export interface GatesReport {
  projectKey: string; projectName: string;
  /** The date the timing was worked out against. */
  today: string;
  types: GateType[];
  /** Rows of the types in use. */
  rows: GateRow[]; lines: GateLine[]; counts: GateCounts;
  /** One entry per review type that is switched off. */
  hidden: GateHidden[];
  /** Everything a person can add a review to. */
  items: { id: string; title: string; kind: 'story' | 'requirement' }[];
  notes: string[];
}

export type GateAction = 'confirm' | 'dismiss' | 'add' | 'reopen';

// ---------- words ----------
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "4 Jan 2027" */
export function gateDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}
/** "2 stories", or with more: "2 more stories" */
function items(ids: string[], more = ''): string {
  const req = ids.filter((x) => /^REQ/i.test(x)).length;
  return req === ids.length ? plural(ids.length, `${more}requirement`) : req ? plural(ids.length, `${more}item`) : plural(ids.length, `${more}story`, `${more}stories`);
}

/** "10 working days, placeholder, not confirmed" or "15 working days". */
export function leadText(t: Pick<GateType, 'leadDays' | 'leadConfirmed'>): string {
  return `${plural(t.leadDays, 'working day')}${t.leadConfirmed ? '' : ', placeholder, not confirmed'}`;
}

type Dated = { requestBy?: string; timing: GateTiming; leadConfirmed: boolean; noDate?: string; state?: GateState };
const basis = (r: Dated) => (r.leadConfirmed ? '' : ', from a placeholder lead time');
/** "Request by 4 Jan 2027, from a placeholder lead time". A suggestion's date is said to be provisional. */
export function requestByText(r: Dated): string {
  if (!r.requestBy) return r.noDate ?? 'Not in a sprint, so no date';
  if (r.state === 'suggested') return `Provisional request date ${gateDate(r.requestBy)}${basis(r)}${r.timing === 'overdue' ? ', already passed' : ''}`;
  return r.timing === 'overdue' ? `The request date has passed: ${gateDate(r.requestBy)}${basis(r)}` : `Request by ${gateDate(r.requestBy)}${basis(r)}`;
}

export const TIMING_WORDS: Record<GateTiming, string> = { overdue: 'Date passed', 'due-soon': 'Due soon', later: 'Later', 'no-date': 'No date' };
export const TIMING_MEANING: Record<GateTiming, string> = {
  overdue: 'the latest date to send the request is behind us',
  'due-soon': `the request date is within ${DUE_SOON_DAYS} working days`,
  later: 'the request date is further away',
  'no-date': 'the work is not in a sprint',
};
export const STATE_WORDS: Record<GateState, string> = { suggested: 'Suggested', confirmed: 'Confirmed', dismissed: 'Dismissed' };

/** One request line in a sentence. Suggested items are always said to be suggestions. `bare` leaves out the review's name, for a list under its heading. */
export function lineText(l: GateLine, bare = false): string {
  const text = lineSentence(l);
  return bare ? text.charAt(0).toUpperCase() + text.slice(1) : `${l.typeName}: ${text}`;
}
function lineSentence(l: GateLine): string {
  const real = l.confirmed.length > 0;
  const n = items(real ? l.confirmed : l.suggested);
  const more = real && l.suggested.length ? ` ${items(l.suggested, 'more ')} ${l.suggested.length === 1 ? 'is' : 'are'} suggested and not counted.` : '';
  if (!l.sprint || !l.requestBy) {
    return real ? `${n} not in a sprint, so there is no date yet.${more}`
      : `${n} suggested and not in a sprint. Waiting for a person, no date.`;
  }
  const sprint = `sprint ${l.sprint.number} (starts ${gateDate(l.sprint.start)})`;
  const date = `${gateDate(l.requestBy)}${basis(l)}`;
  if (!real) return `${n} in ${sprint} suggested, waiting for a person. Provisional request date ${date}${l.timing === 'overdue' ? ', already passed' : ''}.`;
  return l.timing === 'overdue'
    ? `the request date has passed (${date}). It covers ${n} first needed in ${sprint}.${more}`
    : `send the request by ${date}, to cover ${n} first needed in ${sprint}.${more}`;
}

/** The header: confirmed requests only. */
export function headerText(c: GateCounts): string {
  if (!c.requests) return c.recheck || c.hidden ? 'No review requests are confirmed right now.' : 'No review requests are confirmed yet.';
  const parts: string[] = [];
  if (c.overdue) parts.push(`${plural(c.overdue, 'request date has', 'request dates have')} passed`);
  if (c.dueSoon) parts.push(`${c.overdue ? plural(c.dueSoon, 'is', 'are') : plural(c.dueSoon, 'request is', 'requests are')} due in the next ${DUE_SOON_DAYS} working days`);
  if (!parts.length) {
    return c.later ? `${plural(c.requests, 'review request')} confirmed, ${c.requests === 1 ? 'not' : 'none'} due in the next ${DUE_SOON_DAYS} working days.`
      : `${plural(c.requests, 'review request')} confirmed, ${c.requests === 1 ? 'with no date yet' : 'none with a date yet'}.`;
  }
  const n = c.overdue + c.dueSoon;
  const ph = !c.fromPlaceholder ? '' : c.fromPlaceholder === n ? ` ${n === 1 ? 'This date comes' : 'These dates come'} from a placeholder lead time.` : ` ${c.fromPlaceholder} of these ${n} dates ${c.fromPlaceholder === 1 ? 'comes' : 'come'} from a placeholder lead time.`;
  return `${parts.join(', ')}.${ph}`;
}
export function waitingText(c: GateCounts): string {
  return c.suggested ? `${plural(c.suggested, 'suggestion')} ${c.suggested === 1 ? 'is' : 'are'} waiting for a person and ${c.suggested === 1 ? 'is' : 'are'} not counted as ${c.suggested === 1 ? 'a request' : 'requests'}.` : '';
}

/** Confirmed requests that a change of text took out of the counts. */
export function recheckText(c: Pick<GateCounts, 'recheck'>): string {
  return !c.recheck ? '' : c.recheck === 1 ? '1 confirmed review needs checking again because its text changed.' : `${c.recheck} confirmed reviews need checking again because their text changed.`;
}
/** A switched-off review, and what that hides. Shown wherever the counts are. */
export function hiddenText(h: GateHidden): string {
  const now = h.confirmed ? ` ${plural(h.confirmed, 'confirmed item')} ${h.confirmed === 1 ? 'is' : 'are'} hidden.` : '';
  const old = h.recheck ? ` ${plural(h.recheck, 'item')} confirmed before ${h.recheck === 1 ? 'its' : 'their'} text changed ${h.recheck === 1 ? 'is' : 'are'} hidden.` : '';
  return `${h.typeName} is switched off for this project.${now}${old}`;
}

/** Plain text for an email or a status note: confirmed requests, then how much is only suggested. */
export function summaryText(r: GatesReport): string {
  const out = [`Review gates for ${r.projectName} (${r.projectKey}), ${gateDate(r.today)}`, headerText(r.counts), ...[recheckText(r.counts), ...r.hidden.map(hiddenText)].filter(Boolean), ''];
  const lines = r.lines.filter((l) => l.confirmed.length);
  if (lines.length) out.push('Confirmed requests', ...lines.map((l) => `- ${lineText({ ...l, suggested: [] })} ${l.confirmed.join(', ')}`), '');
  if (r.counts.suggested) {
    out.push('Suggested, not confirmed and not counted');
    for (const t of r.types) {
      const n = r.rows.filter((x) => x.typeId === t.id && x.state === 'suggested').length;
      if (n) out.push(`- ${t.name}: ${plural(n, 'item')}`);
    }
    out.push('');
  }
  const used = r.types.filter((t) => t.enabled);
  out.push('Lead times used', ...used.map((t) => `- ${t.name}: ${leadText(t)}`), '', GATE_ASSUMPTION);
  return out.join('\n');
}

// ---------- grouping (pure, over rows the server worked out) ----------
/** One line per review type and sprint, in type order then sprint order, undated last. Dismissed rows make no line. */
export function gateLines(types: GateType[], rows: GateRow[]): GateLine[] {
  const out: GateLine[] = [];
  for (const t of types) {
    const by = new Map<number, GateLine>();
    for (const r of rows) {
      if (r.typeId !== t.id || r.state === 'dismissed') continue;
      const k = r.sprint?.number ?? Infinity;
      let l = by.get(k);
      if (!l) by.set(k, l = { typeId: t.id, typeName: t.name, ...(r.sprint ? { sprint: r.sprint } : {}), ...(r.requestBy ? { requestBy: r.requestBy } : {}), timing: r.timing, leadConfirmed: r.leadConfirmed, confirmed: [], suggested: [] });
      (r.state === 'confirmed' ? l.confirmed : l.suggested).push(r.itemId);
    }
    out.push(...[...by.entries()].sort((a, b) => (a[0] === b[0] ? 0 : a[0] < b[0] ? -1 : 1)).map((e) => e[1]));
  }
  return out;
}
export function gateCounts(types: GateType[], rows: GateRow[], lines: GateLine[], hidden: GateHidden[] = []): GateCounts {
  const real = lines.filter((l) => l.confirmed.length);
  const n = (t: GateTiming) => real.filter((l) => l.timing === t).length;
  const st = (s: GateState) => rows.filter((r) => r.state === s).length;
  return {
    requests: real.length, overdue: n('overdue'), dueSoon: n('due-soon'), later: n('later'), noDate: n('no-date'),
    fromPlaceholder: real.filter((l) => !l.leadConfirmed && (l.timing === 'overdue' || l.timing === 'due-soon')).length,
    suggested: st('suggested'), confirmed: st('confirmed'), dismissed: st('dismissed'),
    recheck: rows.filter((r) => r.was === 'confirmed').length, hidden: hidden.reduce((sum, h) => sum + h.confirmed + h.recheck, 0),
    placeholderTypes: types.filter((t) => t.enabled && !t.leadConfirmed).length,
  };
}
