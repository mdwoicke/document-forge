// Planning facts shared by the WBS, sprint plan and release plan: the capability a story delivers, sprint goals,
// readiness blockers, dated external dependencies found in the RAID log and the source documents, the measurement
// period of after-go-live work and the go/no-go criteria. All derived from the stored project data, never invented.
import type { Graph } from '../graph.ts';
import type { GraphNode, CapabilityData, RiskData, BacklogData, RequirementData, TestData, QuestionData } from '../../../../shared/types.ts';
import type { SprintPlan, PlannedSprint } from '../../plan/planner.ts';
import { requirementsOf, capabilityOf, byNodeId, stories } from '../graph.ts';
import { signalFor, unresolvedRequirements } from '../signals.ts';
import { listText, plural } from '../builder.ts';
import { raidId, raidTitle, raidOwner } from './delivery.ts';

// ---------- capabilities ----------

const depth = (num: string) => (num ?? '').split('.').length;

/** Every capability a requirement derives (or names by reference). */
export function requirementCapabilities(g: Graph, r: GraphNode<RequirementData>): GraphNode<CapabilityData>[] {
  const direct = g.out<CapabilityData>(r.id, 'derives').filter((n) => n.kind === 'capability');
  if (direct.length) return direct;
  const c = capabilityOf(g, r);
  return c ? [c as GraphNode<CapabilityData>] : [];
}

/** The most specific capability a story's requirements roll up to (a sub-capability before its parent). */
export function storyCapability(g: Graph, storyId: string): GraphNode<CapabilityData> | undefined {
  const caps = requirementsOf(g, storyId).flatMap((r) => requirementCapabilities(g, r));
  return caps.sort((a, b) => (depth(b.data?.number) - depth(a.data?.number)) || byNodeId(a, b))[0];
}

/** The parent capability of a capability (parent edges run parent to child), or undefined at the top. */
export function parentCapability(g: Graph, capId: string): GraphNode<CapabilityData> | undefined {
  return g.in<CapabilityData>(capId, 'parent').find((n) => n.kind === 'capability');
}

/** The sprint goal: an outcome named after the capabilities that carry most of the sprint's points. */
export function sprintGoal(g: Graph, sp: PlannedSprint, atRisk?: { has(id: string): boolean }): string {
  if (!sp.stories.length) return 'no work can start in this sprint: the work left waits for a dated delivery from another party or for work in a later sprint. Use it for refinement, test preparation and the questions still open.';
  // the goal is set by the work that can start: stories still waiting on an answer are not promised
  const ready = atRisk ? sp.stories.filter((s) => !atRisk.has(s.id)) : sp.stories;
  const base = ready.length ? ready : sp.stories;
  const basePoints = base.reduce((a, s) => a + s.points, 0);
  const pts = new Map<string, { title: string; points: number }>();
  for (const s of base) {
    const c = storyCapability(g, s.id);
    const key = c?.id ?? '';
    const title = c?.title ?? 'Supporting work';
    const cur = pts.get(key) ?? pts.set(key, { title, points: 0 }).get(key)!;
    cur.points += s.points;
  }
  const ranked = [...pts.values()].sort((a, b) => b.points - a.points || a.title.localeCompare(b.title));
  const chosen: typeof ranked = [];
  let covered = 0;
  for (const r of ranked) {
    if (chosen.length >= 2 || (chosen.length && covered >= basePoints * 0.6)) break;
    chosen.push(r);
    covered += r.points;
  }
  const rest = ranked.length - chosen.length;
  const names = listText(chosen.map((c) => `"${c.title}"`));
  const riskPts = sp.points - basePoints;
  if (!ready.length && atRisk) return `once its blocking questions are settled, the work for ${names} is built and demonstrated (${covered} of the sprint's ${sp.points} points). Every story in this sprint is waiting on an answer, so the goal is at risk until then.`;
  return `by the sprint review, the work for ${names} is built and demonstrated (${covered} of the ${basePoints} points that are ready to start${riskPts ? `; the other ${riskPts} of the sprint's ${sp.points} points are at risk and come on top if their questions are settled in time` : ''})${rest ? `, with smaller pieces of ${plural(rest, 'other capability', 'other capabilities')}` : ''}.`;
}

// ---------- readiness ----------

/** Why a story cannot start yet: "Starts only when Q-07 is answered", or undefined when nothing blocks it. */
export function readinessBlocker(g: Graph, storyId: string): { text: string; ids: string[] } | undefined {
  const s = signalFor(g, storyId);
  if (!s) return undefined;
  const parts: string[] = [];
  const open = s.questions.filter((q) => q.state === 'open').map((q) => q.id);
  const assumed = s.questions.filter((q) => q.state === 'assumed').map((q) => q.id);
  if (open.length) parts.push(`${listText(open)} ${open.length === 1 ? 'is' : 'are'} answered`);
  if (assumed.length) parts.push(`${listText(assumed)} ${assumed.length === 1 ? 'is' : 'are'} confirmed (only accepted as an assumption so far)`);
  const seen = new Set<string>();
  for (const c of s.conflicts) {
    const k = [c.requirement, c.other].sort().join('|');
    if (seen.has(k)) continue;
    seen.add(k);
    parts.push(`the conflict between ${c.requirement} and ${c.other} is resolved${c.question ? ` (${c.question})` : ''}`);
  }
  if (!parts.length) return undefined;
  const ids = [...new Set([...s.questions.map((q) => q.id), ...s.conflicts.map((c) => c.question).filter((x): x is string => !!x)])];
  return { text: `Starts only when ${listText(parts)}`, ids };
}

// ---------- dates in text ----------

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MON = '(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const QWORD: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4 };
const pad = (n: number) => String(n).padStart(2, '0');
const monthIndex = (m: string) => MONTHS.findIndex((x) => x.startsWith(m.toLowerCase().slice(0, 3)));

export interface FoundDate {
  /** The words as written, e.g. "1 February 2027" or "the second quarter of 2027". */
  text: string;
  /** ISO date: the exact day, or the first day of a quarter. */
  date: string;
  /** The last day of a quarter or year when the text names a period rather than a day. */
  until?: string;
  index: number;
}

/** Dates written as a day, a quarter or the end of a year. Vague phrases ("in 2027", "mid-2027") are ignored. */
export function findDates(text: string): FoundDate[] {
  const out: FoundDate[] = [];
  const t = text ?? '';
  for (const m of t.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MON}\\.?,?\\s+(\\d{4})\\b`, 'gi'))) {
    const mi = monthIndex(m[2]);
    if (mi >= 0) out.push({ text: m[0], date: `${m[3]}-${pad(mi + 1)}-${pad(Number(m[1]))}`, index: m.index! });
  }
  for (const m of t.matchAll(new RegExp(`\\b${MON}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,\\s*(\\d{4})\\b`, 'gi'))) {
    const mi = monthIndex(m[1]);
    if (mi >= 0) out.push({ text: m[0], date: `${m[3]}-${pad(mi + 1)}-${pad(Number(m[2]))}`, index: m.index! });
  }
  // a range written with one year: "from 1 February to 1 April 2027" gives the first day its year too
  for (const m of t.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MON}\\s+(?:to|until|through|and|-|\u2013)\\s+\\d{1,2}(?:st|nd|rd|th)?\\s+${MON}\\.?,?\\s+(\\d{4})\\b`, 'gi'))) {
    const mi = monthIndex(m[2]);
    if (mi >= 0) out.push({ text: `${m[1]} ${m[2]} ${m[4]}`, date: `${m[4]}-${pad(mi + 1)}-${pad(Number(m[1]))}`, index: m.index! });
  }
  for (const m of t.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) out.push({ text: m[0], date: m[0], index: m.index! });
  for (const m of t.matchAll(/\b(?:Q([1-4])\s+(\d{4})|(?:the\s+)?(first|second|third|fourth)\s+quarter\s+of\s+(\d{4}))\b/gi)) {
    const q = m[1] ? Number(m[1]) : QWORD[m[3].toLowerCase()];
    const y = Number(m[2] ?? m[4]);
    const endMonth = q * 3;
    const last = new Date(Date.UTC(y, endMonth, 0)).getUTCDate();
    out.push({ text: m[0], date: `${y}-${pad(endMonth - 2)}-01`, until: `${y}-${pad(endMonth)}-${pad(last)}`, index: m.index! });
  }
  for (const m of t.matchAll(/\b(?:the\s+)?end\s+of\s+(\d{4})\b/gi)) out.push({ text: m[0], date: `${m[1]}-12-31`, index: m.index! });
  return out.sort((a, b) => a.index - b.index);
}

/** How a dated sentence constrains the plan: work cannot start before it, or something must be done by it. */
export type DateKind = 'available' | 'deadline';
const DEADLINE = /\b(?:retired|decommissioned|replaced|completed|complete|finished|switched off|in place|live|signed off)\s+(?:by|before)\b|\bno later than\b|\bdeadline\b|\bmust\b[^.]*\bby\b/i;
const AVAILABLE = /\b(?:supply|supplies|supplied|deliver|delivers|delivered|provide|provides|provided|available|availability|arrive|arrives|ready|due|from|issue|issued|send|sends)\b/i;
export function dateKind(sentence: string): DateKind | undefined {
  if (DEADLINE.test(sentence)) return 'deadline';
  if (AVAILABLE.test(sentence)) return 'available';
  return undefined;
}

const METADATA = /^(?:version|date|item:\s*(?:date|version)|role:|receiver:|no\.:|next meeting)\b|summary of changes|\bversion\s*:/i;

function sentenceOf(text: string, index: number): string {
  const start = Math.max(0, text.lastIndexOf('. ', index) + 1);
  const endDot = text.indexOf('. ', index);
  return text.slice(start, endDot < 0 ? undefined : endDot + 1).trim();
}

// ---------- external milestones ----------

export interface ExternalMilestone {
  key: string;
  /** What arrives or must be done, in the source's words. */
  what: string;
  /** A short name: the RAID item's title, or the start of the source sentence. */
  label: string;
  date: string;
  until?: string;
  dateText: string;
  kind: DateKind;
  owner: string;
  /** RAID ids and requirement ids behind the item. */
  refs: string[];
  /** Stories whose requirements depend on it. */
  stories: string[];
}

/** The date as a table shows it: the day, or the period with its first and last day. */
export function dateCell(m: { date: string; until?: string; dateText: string }): string {
  return m.until ? `${m.date} to ${m.until} (${m.dateText.replace(/^the\s+/i, '')})` : m.date;
}

/** `id` is the id the RAID log shows (DEP-14); `reqs` are the requirements behind it. */
export interface UndatedDependency { id: string; title: string; reqs: string[]; owner: string; stories: string[] }

function storiesOfRequirements(g: Graph, reqIds: Set<string>): string[] {
  return stories(g).filter((s) => requirementsOf(g, s.id).some((r) => reqIds.has(r.id))).map((s) => s.id);
}

const memo = new WeakMap<Graph, Map<string, { dated: ExternalMilestone[]; undated: UndatedDependency[] }>>();

/**
 * Dated external milestones from the RAID log (description, mitigation and the source sentences each item cites) and
 * from source sentences cited by requirements, plus dependencies that carry no date. Dates before `notBefore` (the
 * first sprint) are left out: they belong to the RAID log's actions, not the release.
 */
export function externalMilestones(g: Graph, notBefore?: string): { dated: ExternalMilestone[]; undated: UndatedDependency[] } {
  const key = notBefore ?? '';
  const hit = memo.get(g)?.get(key);
  if (hit) return hit;
  const dated: ExternalMilestone[] = [];
  const undated: UndatedDependency[] = [];
  const bySentence = new Map<string, ExternalMilestone>();
  const add = (m: ExternalMilestone) => {
    if (notBefore && (m.until ?? m.date) < notBefore) return;
    const same = dated.find((x) => x.date === m.date && x.kind === m.kind && (!x.owner || !m.owner || x.owner === m.owner));
    if (same) {
      same.owner = same.owner || m.owner;
      same.refs = [...new Set([...same.refs, ...m.refs])];
      same.stories = [...new Set([...same.stories, ...m.stories])].sort((a, b) => byNodeId({ id: a }, { id: b }));
      if (!same.what.includes(m.what)) { same.what = `${same.what}; ${m.what}`; same.label = `${same.label}; ${m.label}`; }
      return same;
    }
    dated.push(m);
    return m;
  };
  const risks = g.kind<RiskData>('risk');
  for (const r of risks) {
    const reqs = new Set(g.in<RequirementData>(r.id, 'raises').filter((x) => x.kind === 'requirement').map((x) => x.id));
    const sts = storiesOfRequirements(g, reqs);
    const texts = [r.data?.description ?? '', r.data?.mitigation ?? '', ...r.citations.map((c) => g.sources.sentence(c.sentenceId)?.text ?? '')];
    let found = false;
    const seenDates = new Set<string>();
    for (const t of texts) {
      for (const d of findDates(t)) {
        const sent = sentenceOf(t, d.index);
        if (METADATA.test(sent)) continue;
        const kind = dateKind(sent);
        if (!kind) continue;
        found = true;
        if (seenDates.has(d.date)) { const prev = dated.find((x) => x.refs.includes(r.id) && x.date === d.date); if (prev) for (const c of r.citations) bySentence.set(`${c.sentenceId}|${d.date}`, prev); continue; }
        seenDates.add(d.date);
        const m = add({ key: `${r.id}:${d.date}`, what: `${raidId(r)} ${raidTitle(r)}: ${sent}`, label: `${raidId(r)} ${raidTitle(r)}`, date: d.date, until: d.until, dateText: d.text, kind, owner: raidOwner(g, r), refs: [r.id, ...reqs], stories: sts });
        if (m) for (const c of r.citations) bySentence.set(`${c.sentenceId}|${d.date}`, m);
      }
    }
    if (!found && r.data?.raidType === 'dependency') undated.push({ id: raidId(r), title: raidTitle(r), reqs: [...reqs], owner: raidOwner(g, r), stories: sts });
  }
  // sentences cited by requirements that set an availability date or a deadline
  const cited = new Map<string, Set<string>>();
  for (const q of g.kind<RequirementData>('requirement')) for (const c of q.citations) (cited.get(c.sentenceId) ?? cited.set(c.sentenceId, new Set()).get(c.sentenceId)!).add(q.id);
  const list: [string, Set<string>, string][] = [...cited].sort((a, b) => a[0].localeCompare(b[0], 'en', { numeric: true })).map(([sid, reqIds]) => [sid, reqIds, g.sources.sentence(sid)?.text ?? '']);
  // and every other sentence of the uploaded source documents (a dated delivery nobody has turned into a requirement yet)
  for (const f of g.sources.files ?? []) {
    let ss: { id: string; text: string; kind?: string }[] = [];
    try { ss = f.sentences(); } catch { ss = []; }
    for (const s of ss) if (!cited.has(s.id) && s.kind !== 'heading' && findDates(s.text).length) list.push([s.id, new Set(), s.text]);
  }
  for (const [sid, reqIds, text] of list) {
    if (!text || METADATA.test(text)) continue;
    for (const d of findDates(text)) {
      const sent = sentenceOf(text, d.index);
      const kind = dateKind(sent);
      if (!kind) continue;
      const known = bySentence.get(`${sid}|${d.date}`);
      if (known) { known.refs = [...new Set([...known.refs, ...reqIds])]; continue; }
      add({ key: `${sid}:${d.date}`, what: sent, label: sent.length > 80 ? `${sent.slice(0, sent.lastIndexOf(' ', 77))}...` : sent.replace(/\.$/, ''), date: d.date, until: d.until, dateText: d.text, kind, owner: '', refs: [...reqIds], stories: storiesOfRequirements(g, reqIds) });
    }
  }
  dated.sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
  const out = { dated, undated };
  (memo.get(g) ?? memo.set(g, new Map()).get(g)!).set(key, out);
  return out;
}

/** What the planner needs to know per story: whether it is ready, and the earliest date a dated delivery allows it to start. */
export interface StoryConstraint { ready: boolean; notBefore?: string; waitsFor?: string }
const constraintMemo = new WeakMap<Graph, Map<string, Map<string, StoryConstraint>>>();
export function storyConstraints(g: Graph, firstSprintStart: string): Map<string, StoryConstraint> {
  const per = constraintMemo.get(g) ?? constraintMemo.set(g, new Map()).get(g)!;
  const hit = per.get(firstSprintStart);
  if (hit) return new Map([...hit].map(([k, v]) => [k, { ...v }]));
  const out = new Map<string, StoryConstraint>();
  for (const s of stories(g)) out.set(s.id, { ready: !readinessBlocker(g, s.id) });
  const { dated } = externalMilestones(g, firstSprintStart);
  for (const m of dated.filter((x) => x.kind === 'available' && x.date > firstSprintStart)) {
    for (const id of m.stories) {
      const c = out.get(id);
      if (c && (!c.notBefore || m.date > c.notBefore)) { c.notBefore = m.date; c.waitsFor = `${m.label} (${m.dateText})`; }
    }
  }
  per.set(firstSprintStart, out);
  return new Map([...out].map(([k, v]) => [k, { ...v }]));
}

// ---------- dates the sources commit to ----------

export type TargetKind = 'go-live' | 'parallel run' | 'cutover' | 'switch-off' | 'deadline';
export interface CommittedDate {
  kind: TargetKind;
  date: string;
  dateText: string;
  /** The sentence that commits to it, in the source's words. */
  sentence: string;
  /** Where it was found: "kickoff notes", "Q-05", "DEP-10". */
  source: string;
  /** Node ids behind it (a question, a RAID item), for links. */
  refs: string[];
}

const TARGET_WORDS: [TargetKind, RegExp][] = [
  ['parallel run', /\bparallel[- ]run|\brun(?:s|ning)? (?:in parallel|side by side)|\bside[- ]by[- ]side\b/i],
  ['cutover', /\bcut-?over\b/i],
  ['go-live', /\bgo[- ]?live\b|\bgoes live\b|\blaunch(?:es|ed)?\b|\blive in production\b/i],
  ['switch-off', /\bswitch(?:ed|es)? off\b|\bdecommission|\bretire[ds]?\b|\bturn(?:ed)? off\b|\bshut(?:s)? down\b/i],
  ['deadline', /\bdeadline\b|\bno later than\b|\bmust be (?:live|in place|done|complete|completed|ready)\b/i],
];

/**
 * Dates the sources commit the delivery to: a go-live, cutover, parallel run, switch-off or deadline written next to a
 * date in a source sentence, a question or a RAID item. Only dates on or after `notBefore` (the first sprint) count.
 * Each kind keeps its earliest date; a parallel run "from A to B" keeps A.
 */
const committedMemo = new WeakMap<Graph, Map<string, CommittedDate[]>>();
export function committedDates(g: Graph, notBefore: string): CommittedDate[] {
  const per = committedMemo.get(g) ?? committedMemo.set(g, new Map()).get(g)!;
  if (per.get(notBefore)) return per.get(notBefore)!.map((c) => ({ ...c, refs: [...c.refs] }));
  const found: CommittedDate[] = [];
  const scan = (text: string, source: string, refs: string[]) => {
    for (const sent of (text ?? '').split(/(?<=[.!?;])\s+/)) {
      if (!sent || METADATA.test(sent)) continue;
      const dates = findDates(sent).filter((d) => d.date >= notBefore);
      if (!dates.length) continue;
      for (const [kind, re] of TARGET_WORDS) {
        // the milestone word must come before the date it governs ("parallel run ... from 1 February", "retired ... by the end of 2027")
        const w = re.exec(sent);
        let pick = w ? dates.find((d) => d.index > w.index) : undefined;
        // "by 1 March 2027" (or "before") is a deadline even without the word
        // ... unless another party is the one delivering by then: that is a dated delivery, not a commitment of the release
        if (!pick && kind === 'deadline' && dateKind(sent) !== 'available' && !/\bdepend/i.test(sent)) pick = dates.find((d) => /\b(?:by|no later than)\s+(?:the\s+)?$/i.test(sent.slice(0, d.index)));
        if (!pick) continue;
        if (kind === 'deadline' && TARGET_WORDS.some(([k, r]) => k !== 'deadline' && r.test(sent))) continue;
        found.push({ kind, date: pick.date, dateText: pick.text, sentence: sent.trim(), source, refs });
        break;
      }
    }
  };
  for (const f of g.sources.files ?? []) {
    let ss: { id: string; text: string; kind?: string }[] = [];
    try { ss = f.sentences(); } catch { ss = []; }
    for (const x of ss) if (x.kind !== 'heading') scan(x.text, f.name, []);
  }
  for (const q of g.kind<QuestionData>('question')) scan(`${q.data?.question ?? q.title} ${q.data?.why ?? ''} ${q.data?.answer ?? ''}`, q.id, [q.id]);
  for (const r of g.kind<RiskData>('risk')) scan(`${r.data?.description ?? ''} ${r.data?.mitigation ?? ''}`, raidId(r), [r.id]);
  // the earliest date per kind; prefer the source document over a question or RAID item quoting it
  const best = new Map<TargetKind, CommittedDate>();
  for (const c of found) {
    const cur = best.get(c.kind);
    if (!cur || c.date < cur.date) best.set(c.kind, { ...c });
    else if (c.date === cur.date) cur.refs = [...new Set([...cur.refs, ...c.refs])];
  }
  const result = [...best.values()].sort((a, b) => a.date.localeCompare(b.date));
  per.set(notBefore, result);
  return result.map((c) => ({ ...c, refs: [...c.refs] }));
}

/** Story id -> the dated items it waits for that arrive after its sprint starts. */
export function datedGates(g: Graph, plan: SprintPlan): Map<string, ExternalMilestone[]> {
  const first = plan.sprints[0]?.start;
  const { dated } = externalMilestones(g, first);
  const start = new Map<string, string>();
  for (const sp of plan.sprints) for (const s of sp.stories) start.set(s.id, sp.start);
  const out = new Map<string, ExternalMilestone[]>();
  for (const m of dated.filter((x) => x.kind === 'available')) {
    for (const id of m.stories) {
      const st = start.get(id);
      if (st && st < m.date) (out.get(id) ?? out.set(id, []).get(id)!).push(m);
    }
  }
  return out;
}

// ---------- after go-live ----------

const NUM: Record<string, number> = { one: 1, a: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12 };

/** The measurement period a story's text names after go-live ("for six months", "a clean month"), in months or weeks. */
export function measurementPeriod(n: { title: string; data: BacklogData }): { months?: number; weeks?: number; text: string } | undefined {
  const text = [n.title, n.data?.description ?? '', ...(n.data?.acceptance ?? []).flatMap((a) => [a.given, a.when, a.then])].join(' ');
  const m = /\b(?:for|within|over)\s+(one|two|three|four|five|six|seven|eight|nine|ten|twelve|\d+)\s+(week|month|year)s?\b/i.exec(text)
    ?? /\b(a|one)\s+(?:clean|full)\s+(week|month|quarter)\b/i.exec(text);
  if (!m) return undefined;
  const k = Number(m[1]) || NUM[m[1].toLowerCase()] || 1;
  const unit = m[2].toLowerCase();
  if (unit === 'week') return { weeks: k, text: m[0] };
  if (unit === 'quarter') return { months: 3 * k, text: m[0] };
  if (unit === 'year') return { months: 12 * k, text: m[0] };
  return { months: k, text: m[0] };
}

export function addMonthsIso(iso: string, months: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const x = new Date(Date.UTC(y, m - 1 + months, d));
  return x.toISOString().slice(0, 10);
}
export function addWeeksIso(iso: string, weeks: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 7 * weeks)).toISOString().slice(0, 10);
}

const PARALLEL = /\bparallel\b|side by side|\bdual\b|\balongside\b|\bwhile the\b.*\bcontinues\b|\bretire\b|\broster continues\b|\bboth routes\b/i;

export interface AfterGoLiveWindow { id: string; title: string; kind: 'parallel run' | 'monitoring'; start: string; end?: string; period?: string }

/** One window per after-go-live story: a parallel run or a monitoring period, from go-live to the end of its stated period. */
export function afterGoLiveWindows(g: Graph, plan: SprintPlan): AfterGoLiveWindow[] {
  const goLive = plan.release.goLive;
  if (!goLive) return [];
  return plan.afterGoLive.map((x) => {
    const n = g.get<BacklogData>(x.id)!;
    const text = [n.title, n.data?.description ?? '', ...(n.data?.acceptance ?? []).flatMap((a) => [a.given, a.when, a.then])].join(' ');
    const p = measurementPeriod(n);
    const end = p?.months ? addMonthsIso(goLive, p.months) : p?.weeks ? addWeeksIso(goLive, p.weeks) : undefined;
    return { id: x.id, title: x.title, kind: PARALLEL.test(text) ? 'parallel run' : 'monitoring', start: goLive, end, period: p?.text };
  });
}

// ---------- working text that should not reach a reader ----------

/** Drops sentences that cite internal working labels (for example "Treat REQ-015 as met by c6 and c7"). */
export function readerText(s: string): string {
  const parts = (s ?? '').split(/(?<=[.!?])\s+/);
  return parts.filter((p) => !/\b[cC]\d+\b(?:\s+and\s+[cC]\d+)?/.test(p) && !/^Treat [A-Z]+-\d+ as\b/.test(p)).join(' ').trim();
}

// ---------- go / no-go ----------

export interface GoNoGo { criterion: string; measure: string; position: string; refs: string[]; met?: boolean }

/** Go/no-go criteria from the test exit criteria, must-have coverage, blocking questions, defects and go-live conditions in the RAID log. */
export function goNoGoCriteria(g: Graph, businessOwner?: string): GoNoGo[] {
  const e = g.settings.exitCriteria;
  const tests = g.kind<TestData>('test');
  const out: GoNoGo[] = [];
  // results from the shipped sample's recorded runs or from a reference validator are not a run of this build
  const real = (id: string) => { const r = g.results.get(id) as { runSource?: string; runOrigin?: string } | undefined; return !!r && r.runSource !== 'sample' && r.runOrigin !== 'reference'; };
  const anyReal = tests.some((t) => real(t.id));
  const executed = tests.filter((t) => g.results.has(t.id)).length;
  const passed = tests.filter((t) => g.results.get(t.id)?.status === 'passed').length;
  const pctExec = tests.length ? Math.round((executed / tests.length) * 100) : 0;
  const pctPass = executed ? Math.round((passed / executed) * 100) : 0;
  const note = !g.hasResults ? 'no results recorded yet' : anyReal ? 'latest recorded run' : "from recorded sample or reference runs, not a run of this build: measure again in integration and acceptance testing";
  out.push({ criterion: 'Test cases executed', measure: `At least ${e.minExecutedPct}%`, position: `${executed} of ${tests.length} (${pctExec}%), ${note}`, refs: [], met: tests.length && anyReal ? pctExec >= e.minExecutedPct : undefined });
  out.push({ criterion: 'Executed test cases passed', measure: `At least ${e.minPassPct}%`, position: executed ? `${passed} of ${executed} (${pctPass}%)${anyReal ? '' : ', not yet from this build'}` : 'Not measured yet', refs: [], met: executed && anyReal ? pctPass >= e.minPassPct : undefined });
  const defects = g.kind<{ severity: string; state: string }>('defect').filter((d) => d.data?.state === 'open');
  const crit = defects.filter((d) => d.data.severity === 'critical');
  const high = defects.filter((d) => d.data.severity === 'high');
  out.push({ criterion: 'Open critical defects', measure: `At most ${e.maxOpenCritical}`, position: String(crit.length), refs: crit.map((d) => d.id), met: crit.length <= e.maxOpenCritical });
  out.push({ criterion: 'Open high defects', measure: `At most ${e.maxOpenHigh}`, position: String(high.length), refs: high.map((d) => d.id), met: high.length <= e.maxOpenHigh });
  const must = g.kind<RequirementData>('requirement').filter((r) => r.data?.priority === 'must');
  const uncovered = must.filter((r) => !g.in(r.id, 'verifies').some((t) => t.kind === 'test'));
  if (e.requireAllMustHaveCovered) out.push({ criterion: 'Must-have requirements covered by a test', measure: 'All', position: `${must.length - uncovered.length} of ${must.length}${uncovered.length ? ` (not covered: ${uncovered.slice(0, 8).map((r) => r.id).join(', ')}${uncovered.length > 8 ? ' and others' : ''})` : ''}`, refs: uncovered.map((r) => r.id), met: !uncovered.length });
  const unresolved = unresolvedRequirements(g);
  const qs = new Set<string>(); const assumed = new Set<string>(); let conflicts = 0;
  for (const u of unresolved.values()) { for (const q of u.questions) (q.state === 'open' ? qs : assumed).add(q.id); conflicts += u.conflicts.length; }
  out.push({ criterion: 'Blocking questions answered and conflicts resolved', measure: 'None open; assumptions confirmed', position: `${plural(qs.size, 'open question')}, ${plural(assumed.size, 'question')} only accepted as an assumption, ${plural(Math.ceil(conflicts / 2), 'unresolved conflict')}`, refs: [...qs, ...assumed].sort((a, b) => byNodeId({ id: a }, { id: b })), met: !qs.size && !assumed.size && !conflicts });
  for (const r of g.kind<RiskData>('risk')) {
    for (const t of [r.data?.mitigation ?? '', r.data?.description ?? '']) {
      for (const sent of t.split(/(?<=[.!?])\s+/)) {
        if (!/\bgo[- ]?live\b/i.test(sent) || !/\b(?:block|until|before|must|confirm)\b/i.test(sent)) continue;
        out.push({ criterion: `${raidId(r)}: ${readerText(sent)}`, measure: 'Done before go-live', position: `Not confirmed yet (owner: ${raidOwner(g, r)})`, refs: g.in(r.id, 'raises').filter((x) => x.kind === 'requirement').map((x) => x.id) });
      }
    }
  }
  for (const r of g.kind<RequirementData>('requirement')) {
    const t = (r.data?.statement ?? r.title ?? '').trim();
    if (/\bbefore go[- ]?live\b/i.test(t) && !out.some((x) => x.criterion === t)) out.push({ criterion: t, measure: 'Done before go-live', position: 'Not confirmed yet', refs: [r.id] });
  }
  out.push({ criterion: `User acceptance testing signed off by the business owner, ${businessOwner || 'to be named by the project sponsor'}`, measure: 'Signed off', position: 'Not yet', refs: [] });
  return out;
}
