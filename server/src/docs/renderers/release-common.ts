// Derivations shared by the release documents (runbook, cutover and rollback plan, release notes, training and change
// plan). Every value is read from the project data; where the data does not hold what a document needs, the helpers
// return nothing and the document shows the gap as an item to be confirmed by a named role.
import type { Graph } from '../graph.ts';
import type {
  GraphNode, RequirementData, InterfaceData, ComponentData, TestData, QuestionData, FlowData, RiskData, Stakeholder,
} from '../../../../shared/types.ts';
import { unresolvedRequirements, questionState, notTestableReason } from '../signals.ts';
import { computePlan } from '../../plan/planner.ts';
import { resultView, people as tcPeople, type Person as TcPerson } from './testing-common.ts';

// ---------- text ----------

/** End a sentence once: "Override justified?" stays as it is, "Load the file" gets a full stop. */
export function endSentence(s: string): string {
  const t = (s ?? '').trim().replace(/\s+/g, ' ');
  if (!t) return t;
  return /[.!?:]$/.test(t) ? t : `${t}.`;
}

export function lowerFirst(s: string): string {
  return s && !/^[A-Z]{2}/.test(s) ? s[0].toLowerCase() + s.slice(1) : s;
}

const TBC_RE = /\[to be confirmed\]|\bto be confirmed\b|\btbc\b|\btbd\b/i;
export function isTbc(s?: string): boolean { return !s || TBC_RE.test(s); }

/** "Not stated" for a missing or "[to be confirmed]" value. */
export function known(s?: string, none = 'Not stated in the source documents'): string {
  return !s || /^\s*\[to be confirmed\]\s*$/i.test(s) ? none : s;
}

/** A date such as 2027-09-06 as "Monday 6 September 2027". */
export function longDate(iso?: string): string {
  if (!iso) return '';
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** Move a date by whole working days (Monday to Friday); negative goes back. */
export function addWorkingDays(iso: string, n: number): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  const step = n < 0 ? -1 : 1;
  let left = Math.abs(n);
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + step);
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) left--;
  }
  return d.toISOString().slice(0, 10);
}

// ---------- release dates (always read from the plan) ----------

export interface ReleaseDates { goLive?: string; sitStart?: string; uatStart?: string; uatEnd?: string; hypercareStart?: string; hypercareEnd?: string; hypercareNote?: string }

export function releaseDates(g: Graph): ReleaseDates {
  let ms: { key: string; start: string; end: string; description: string }[] = [];
  try { ms = computePlan(g).release.milestones; } catch { ms = []; }
  const m = (k: string) => ms.find((x) => x.key === k);
  return {
    goLive: m('cutover')?.start, sitStart: m('sit')?.start, uatStart: m('uat')?.start, uatEnd: m('uat')?.end,
    hypercareStart: m('hypercare')?.start, hypercareEnd: m('hypercare')?.end, hypercareNote: m('hypercare')?.description,
  };
}

// ---------- people and roles ----------

export interface Person { role: string; name?: string; organisation?: string; withheld?: boolean }

/** A role with its organisation: "Director, Network Management". */
export function roleText(p?: Person): string {
  if (!p) return '';
  return p.organisation && !p.role.toLowerCase().includes(p.organisation.toLowerCase()) ? `${p.role}, ${p.organisation}` : p.role;
}

/** Display text for a person: "Keiko Danvers (Integration Architect)" or just the role. */
export function personText(p?: Person): string {
  if (!p) return '';
  return p.name ? `${p.name} (${p.role})` : p.role;
}

function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\b(?:the|a|an|team|teams|staff)\b/g, ' ').replace(/s\b/g, '').replace(/\s+/g, ' ').trim();
}

/** Everyone named in the source documents (stakeholder register), plus the roles questions and risks are routed to. */
export function people(g: Graph): Person[] {
  const out = new Map<string, Person>();
  let reg: Stakeholder[] = [];
  try { reg = g.stakeholders?.().stakeholders ?? []; } catch { reg = []; }
  for (const s of reg) {
    const role = (s.role ?? '').trim();
    if (!role) continue;
    const k = norm(role);
    if (!out.has(k)) out.set(k, { role, name: s.nameStatus === 'named' ? s.name : undefined, organisation: s.organisation, withheld: s.nameStatus === 'withheld' });
  }
  const add = (role?: string) => {
    const r = (role ?? '').trim();
    if (!r || r.length > 60) return;
    const k = norm(r);
    if (!out.has(k)) out.set(k, { role: r });
  };
  for (const q of g.kind<QuestionData>('question')) add(q.data?.addressedTo);
  for (const r of g.kind<RiskData>('risk')) add(r.data?.owner);
  for (const c of g.kind<ComponentData>('component')) add(c.data?.owner);
  // requirement actors that name a team or role ("PlanCore 6 team", "Enrollment Operations analysts")
  for (const r of g.kind<RequirementData>('requirement')) {
    const a = r.data?.actor ?? '';
    if (/\b(?:team|teams|managers?|analysts?|lead|officer|owner|desk|support)\b/i.test(a) && !/\bsystem\b|solution|service\b/i.test(a)) add(a);
  }
  return [...out.values()];
}

/** The first person whose role (or organisation) matches one of the patterns, tried in order. */
export function findPerson(ps: Person[], ...patterns: RegExp[]): Person | undefined {
  for (const re of patterns) {
    const hit = ps.find((p) => re.test(p.role)) ?? ps.find((p) => p.organisation && re.test(`${p.role} ${p.organisation}`));
    if (hit) return hit;
  }
  return undefined;
}

/** The person who owns a system: a role or organisation that names the system, else undefined. */
export function ownerOfSystem(ps: Person[], system: string): Person | undefined {
  const s = norm(system);
  if (!s) return undefined;
  const words = s.split(' ').filter((w) => w.length > 2);
  const names = (p: Person) => [norm(p.role), norm(p.organisation ?? '')];
  return ps.find((p) => names(p).some((n) => n && (n.includes(s) || (s.includes(n) && n.length > 3))))
    ?? ps.find((p) => words.length >= 2 && words.every((w) => norm(`${p.role} ${p.organisation ?? ''}`).includes(w)));
}

export const ROLE = {
  technical: [/integration (?:lead|architect)/i, /technical lead/i, /solution architect/i, /lead developer|senior developer/i, /it director/i, /system owner/i],
  delivery: [/project manager/i, /delivery (?:lead|manager)/i, /programme manager/i, /scrum master/i],
  business: [/^business sponsor$/i, /sponsor/i, /^product owner$/i, /business owner/i, /product owner/i, /\bdirector\b/i],
  security: [/security/i],
  test: [/test|quality assurance|qa lead/i],
  analyst: [/business analyst/i],
};

// ---------- requirements: measurable, unresolved, untestable ----------

const TIME_UNIT = /(?:(?:within|under|below|above|over|at least|at most|no more than|more than|less than|up to|by|before|after|every|for)\s+)?(?:\d[\d,.]*|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|thirty|sixty)\s*(?:business |working |calendar )?(?:minutes?|mins?|hours?|hrs?|seconds?|secs?|days?|weeks?|months?|years?)\b/i;
const CLOCK = /(?:(?:by|at|before|after|between)\s+)?\b\d{1,2}:\d{2}\b(?:\s+and\s+\d{1,2}:\d{2})?(?:\s+(?:Eastern Time|ET|UTC|GMT))?/i;
const PERCENT = /\b\d{1,3}(?:\.\d+)?\s*(?:%|percent|per cent)/i;
const COUNT = /(?:(?:up to|at least|at most|no more than|more than|over|under)\s+)?\d[\d,.]*\s+(?:[a-z-]+\s+){0,2}?(?:records?|events?|files?|transactions?|messages?|mb|gb|kb)\b(?:\s+(?:an|a|per)\s+(?:hour|minute|second|day|file))?/i;

/** The measurable part of a statement ("within 60 minutes", "99.5%", "by 07:00 Eastern Time"), or undefined when there is none. */
export function measure(statement: string): string | undefined {
  for (const re of [PERCENT, TIME_UNIT, CLOCK, COUNT]) {
    const m = re.exec(statement ?? '');
    if (m) {
      if (re === PERCENT) {
        const tail = /^.*?(?=[,;]|\.(?:\s|$)|$)/.exec(statement.slice(m.index))![0];
        return tail.replace(/\s+measured.*$/i, '').trim().slice(0, 90);
      }
      return m[0].trim();
    }
  }
  return undefined;
}

export interface ReqIssue { id: string; why: string; questions: string[]; askRole?: string }

/** Why a requirement's value cannot be relied on yet: an unresolved conflict, an open or only-assumed question, or vague wording. */
export function requirementIssue(g: Graph, r: GraphNode<RequirementData>): ReqIssue | undefined {
  const u = unresolvedRequirements(g).get(r.id);
  const raised = g.out<QuestionData>(r.id, 'raises').filter((q) => q.kind === 'question' && questionState(q) !== 'answered');
  const qIds = [...new Set([...(u?.questions.map((q) => q.id) ?? []), ...(u?.conflicts.map((c) => c.question).filter((x): x is string => !!x) ?? []), ...raised.map((q) => q.id)])]
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const ask = (id?: string) => (id ? g.get<QuestionData>(id)?.data?.addressedTo : undefined);
  if (u?.conflicts.length) {
    return { id: r.id, why: `conflicts with ${[...new Set(u.conflicts.map((c) => c.other))].join(', ')}`, questions: qIds, askRole: ask(qIds[0]) };
  }
  const open = u?.questions.filter((q) => q.state === 'open') ?? [];
  if (open.length) return { id: r.id, why: 'rests on an open question', questions: qIds, askRole: open[0].addressedTo };
  if (u?.questions.length) return { id: r.id, why: 'rests on a value accepted as a working assumption, not yet confirmed', questions: qIds, askRole: u.questions[0].addressedTo };
  const nt = notTestableReason(g, r);
  if (nt && /quality score/.test(nt)) return { id: r.id, why: 'has no measurable target as written', questions: qIds, askRole: ask(qIds[0]) };
  return undefined;
}

export function questionText(ids: string[]): string {
  return ids.length ? ids.join(', ') : 'No question raised yet';
}

// ---------- interfaces ----------

export type InterfaceKind = 'file' | 'event' | 'poll' | 'service' | 'load' | 'report' | 'alert' | 'work-item' | 'notice' | 'other';

export const KIND_TEXT: Record<InterfaceKind, string> = {
  file: 'File transfer', event: 'Event API', poll: 'Scheduled read', service: 'Service call', load: 'Batch load', report: 'Report',
  alert: 'Alert', 'work-item': 'Work item', notice: 'Notice to a person', other: 'Not stated',
};

/** What sort of interface this is, from its title, protocol, format, frequency and file name together. */
export function interfaceKind(i: GraphNode<InterfaceData>): InterfaceKind {
  const d = i.data ?? ({} as InterfaceData);
  const title = i.title;
  const all = `${title} ${d.protocol ?? ''} ${d.format ?? ''} ${d.frequency ?? ''}`;
  if (/\balert\b/i.test(title)) return 'alert';
  if (/work item/i.test(title)) return 'work-item';
  if (/\bnotice\b|notification|e-?mail/i.test(title)) return 'notice';
  if (/\breport\b|\blist\b/i.test(title) && !/file|extract|snapshot/i.test(title)) return 'report';
  if (/batch load|\bload\b/i.test(title)) return 'load';
  if (/\bapi\b|https|webhook|\bevent\b|message/i.test(`${title} ${d.protocol ?? ''}`)) return 'event';
  if (/change log|\bpoll|\bread\b/i.test(title)) return 'poll';
  if (/look-?up|service call|\bservice\b|\bcall\b|on demand/i.test(all) && !/\bfile\b/i.test(title)) return 'service';
  if (/\bfile\b|sftp|ftp|snapshot|extract|fixed-width|csv|\.dat\b|\.txt\b/i.test(all) || (d.fileNamePattern && !isTbc(d.fileNamePattern))) return 'file';
  return 'other';
}

/** The party on the other side of the interface from the solution. */
export function partnerOf(i: GraphNode<InterfaceData>): string {
  return i.data?.direction === 'inbound' ? i.data.source : i.data?.target ?? '';
}

/** The system that hosts the solution: the system named by most components and interfaces. */
export function hubSystem(g: Graph): string | undefined {
  const count = new Map<string, number>();
  for (const c of g.kind<ComponentData>('component')) if (c.data?.system) count.set(c.data.system, (count.get(c.data.system) ?? 0) + 1);
  for (const i of g.kind<InterfaceData>('interface')) {
    const own = i.data?.direction === 'inbound' ? i.data.target : i.data?.source;
    if (own) count.set(own, (count.get(own) ?? 0) + 2);
  }
  return [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
}

// ---------- tests ----------

export interface TestStatus { passed: number; failed: number; flaky: number; blocked: number; notRun: number; total: number }

export function testsFor(g: Graph, reqId: string): GraphNode<TestData>[] {
  return g.in<TestData>(reqId, 'verifies').filter((t) => t.kind === 'test');
}

export function statusOfTests(g: Graph, tests: GraphNode<TestData>[]): TestStatus {
  const s: TestStatus = { passed: 0, failed: 0, flaky: 0, blocked: 0, notRun: 0, total: tests.length };
  for (const t of tests) {
    // real runs only: a reference result (sample results, reference validator) is not a run of the delivered system
    const st = resultView(g, t).status;
    if (st === 'passed') s.passed++;
    else if (st === 'failed') s.failed++;
    else if (st === 'flaky') s.flaky++;
    else if (st === 'blocked') s.blocked++;
    else s.notRun++;
  }
  return s;
}

/** "TC-0016 failed in the latest run on 11 December 2026", or, for a reference result only, "TC-0016 has no real run yet (reference result: failed)". */
export function resultText(g: Graph, t: GraphNode<TestData>): string {
  const r = g.results.get(t.id);
  const v = resultView(g, t);
  if (!v.status) return v.recorded ? `${t.id} has no real run yet (reference result: ${v.recorded})` : `${t.id} has not been run`;
  const when = r?.ranAt ? ` on ${longDate(r.ranAt).replace(/^\w+, /, '')}` : '';
  const verb: Record<string, string> = { passed: 'passed', failed: 'failed', flaky: 'gave different results on repeated runs', blocked: 'could not be run (blocked)', skipped: 'was skipped' };
  return `${t.id} ${verb[v.status] ?? v.status} in the latest run${when}`;
}

const RISKY = /\bby \d{1,2} [A-Z][a-z]+ \d{4}\b|\bE\d{3}\b|sequence gap|\bretr(?:y|ies)\b|\brejected\b|\bfailing\b|\binvalid\b|takes effect|effective date|\bclock\b|system date|set the date|date is set|time is set|\bapprov|sign[- ]?off|\boverride\b|\brelease the\b|\breleases?\b.*quarantin|\bdelete|\bdestroy|\bpurge|\bterminat|\bretire|\brestart|\bkill\b|\bstop the\b|outage|unavailable|\bfail(?:s|ed|ure)? (?:the|a|part)|disconnect|\bcorrect(?:s|ed|ion)?\b|\bresubmit|\bclose[sd]?\b|\b(?:2[5-9]\d|[3-9]\d\d),\d{3}\b|oversize|over 200|larger than|performance|load test|volume test/i;
/** What the check itself does or proves (its title): a smoke test must not set things up, load or change data, or check a test environment. */
const WRITES = /\bsets? up\b|\bset-up\b|\bcreat(?:e|es|ed|ing)\b|\bconfigur|\bnew (?:employer )?group\b|\bevery (?:participating )?group\b|\ball (?:participating )?groups\b|before (?:legacy )?switch-off|out of order|\bload(?:s|ed)? (?:in)?to\b|\bmembership record\b|\bwrites?\b|\bupdat(?:e|es|ed)\b|\bamend|\bin test\b|test (?:region|environment)|\bmasked\b|evidence pack|\bannual\b|\baudit (?:review|evidence)/i;
const READ_ONLY = /\bview|\bdisplay|\bshows?\b|\blist(?:s|ed)?\b|\breport\b|dashboard|\bconnect|log ?in|sign ?in|\bsearch|\bopen(?:s|ed)?\b|look-?up|is available|reachable|\bpublished\b|\bappears?\b|\backnowledg|\bpicked up\b|test mode|test group|\breceived?\b/i;

/**
 * Up to `max` post-deployment checks: tests that are safe to run in production (no clock changes, approvals,
 * overrides, deletions, failure injection or volume runs), preferring read-only checks, critical priority and a
 * spread across requirements and interfaces.
 */
export function smokeTests(g: Graph, max = 12): GraphNode<TestData>[] {
  const text = (t: GraphNode<TestData>) => [t.title, ...(t.data?.preconditions ?? []), ...(t.data?.steps ?? []).flatMap((s) => [s.action, s.expected]), t.data?.testData ?? ''].join(' ');
  const scored = g.kind<TestData>('test')
    .filter((t) => t.data && t.data.type === 'positive' && !RISKY.test(text(t)) && !WRITES.test(t.title))
    .map((t) => {
      const st = resultView(g, t).status;
      let s = 0;
      if (READ_ONLY.test(text(t))) s += 3;
      if (t.data.priority === 'critical') s += 3; else if (t.data.priority === 'high') s += 2;
      if (t.data.type === 'positive') s += 1;
      if (t.data.uat) s += 1;
      if (st === 'passed') s += 2;
      if (st === 'failed' || st === 'flaky') s -= 5;
      if ((t.data.steps ?? []).length > 6) s -= 1;
      return { t, s };
    })
    .sort((a, b) => b.s - a.s || a.t.id.localeCompare(b.t.id, 'en', { numeric: true }));
  const picked: GraphNode<TestData>[] = [];
  const seenReq = new Set<string>();
  for (const { t } of scored) {
    if (picked.length >= max) break;
    const reqs = g.out(t.id, 'verifies').map((r) => r.id);
    if (reqs.some((r) => seenReq.has(r))) continue;
    reqs.forEach((r) => seenReq.add(r));
    picked.push(t);
  }
  return picked.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
}

/**
 * Who signs off user acceptance, by the same rule the UAT plan uses: our own business owners (a remit to sign off or
 * accept, a business owner, sponsor or director role), else the most senior business role. Outside parties never sign.
 */
export function uatSigners(g: Graph): TcPerson[] {
  const internal = tcPeople(g).filter((p) => !p.external);
  const owners = internal.filter((p) => /\bsign(?:s|ed)? off\b|business owner|owns the (?:business|process|intake)|final decision|accept(?:s|ance)\b/i.test(p.remit ?? '') || /business owner|business sponsor|^director\b/i.test(p.role));
  if (owners.length) return owners;
  for (const re of [/business owner/i, /operations manager/i, /\bdirector\b/i, /sponsor/i, /product owner/i]) { const p = internal.find((x) => re.test(x.role)); if (p) return [p]; }
  return [];
}

/** "Helena Sorvino (Director, Network Management)", or the role alone when no name is given. */
export function signerText(ps: TcPerson[]): string {
  return ps.map((p) => (p.name ? `${p.name} (${p.organisation && !p.role.includes(p.organisation) ? `${p.role}, ${p.organisation}` : p.role})` : p.role)).join('; ');
}

/** A check tied to a clock or calendar: it can only run when its schedule comes round, not on demand. */
const TIMED = /\b\d{1,2}:\d{2}\b|\bnightly\b|\beach night\b|\bevery night\b|\bdaily\b|\bweekly\b|\bmonthly\b|\bquarter|\bannual|\bscheduled time\b|\bby the \d+(?:st|nd|rd|th)\b|\bbusiness day\b|\bon (?:its|the) (?:effective|due) date\b|\breport for \d{4}-\d{2}-\d{2}\b|\b\d+ days?\b|\bexpir(?:ing|es|ations)\b|\bscheduled\b|\bhas not arrived\b/i;
/** A check that puts business data into production (a load, a snapshot, an extract, a live send). */
const BUSINESS_DATA = /\bload(?:s|ed|ing)?\b|\bsnapshot\b|\bextract\b|\bdirectory entr|\bprovider\b|\bmember\b|\bsubscriber\b|\bdependent\b|\bcoverage\b|\brecords?\b|\bis sent\b|\bare sent\b|\bsent to\b|\bsends?\b|\bdelivered\b|\bpublished\b|\breaches\b/i;
const CONNECT = /\bconnect(?:ion|ions|s|ed)?\b|\bauthenticat|\bclient credentials\b|\bcertificate\b|\b(?:mutual )?TLS\b|\bOAuth\b|\bunauthori[sz]ed\b|\bkey-based\b/i;
const BAD_FILE = /^(?!.*\bnot (?:be )?rejected\b).*\bfile\b.*\b(?:is|are) rejected\b|\bsent to the reject process\b/i;
const EMPTY_POLL = /\bno (?:new )?changes\b|\bnothing (?:to|is) (?:pick|send|sen)|\bempty (?:poll|read|run|change log)\b/i;

export interface CutoverCheck { t: GraphNode<TestData>; kind: 'connection' | 'bad-file' | 'empty-poll' }
export interface FirstRunCheck { t: GraphNode<TestData>; due: string }

/** When a time-bound check first falls due after go-live, from the time or cadence its test names. */
export function firstDue(text: string): string {
  const time = /\b(\d{1,2}:\d{2})\s*(ET|Eastern Time)?/i.exec(text);
  if (/\bquarter/i.test(text)) return 'First quarterly run after go-live';
  if (/\bmonthly\b|\bmonth\b/i.test(text)) return 'First monthly run after go-live';
  if (/\bannual/i.test(text)) return 'First annual run after go-live';
  if (/\bweekly\b/i.test(text)) return 'First weekly run after go-live';
  if (time) return `First ${time[1]}${time[2] ? ` ${time[2]}` : ''} run after go-live`;
  if (/\bnightly\b|\beach night\b|\bevery night\b/i.test(text)) return 'First nightly run after go-live';
  if (/\bhas not arrived\b|\bscheduled time\b/i.test(text)) return 'First expected file time after go-live';
  if (/\bexpir|\b\d+ days?\b|effective date|due date/i.test(text)) return 'First day a case falls due after go-live';
  return 'First business day after go-live';
}

/**
 * The checks that can be run on demand in the cutover window without loading business data: connections and
 * authentication, a deliberately bad file that must be rejected (it loads nothing), and a read that finds nothing new.
 */
export function cutoverChecks(g: Graph, max = 8): CutoverCheck[] {
  const rank = (t: GraphNode<TestData>) => (t.data.priority === 'critical' ? 0 : t.data.priority === 'high' ? 1 : 2) * 10 + Math.min(9, (t.data.steps ?? []).length);
  const tests = g.kind<TestData>('test').filter((t) => t.data && !TIMED.test(t.title) && !/\bin test\b|test (?:region|environment)/i.test(t.title)).sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id, 'en', { numeric: true }));
  const out: CutoverCheck[] = [];
  const add = (t: GraphNode<TestData>, kind: CutoverCheck['kind']) => { if (!out.some((x) => x.t.id === t.id)) out.push({ t, kind }); };
  for (const t of tests.filter((x) => CONNECT.test(x.title) && !/\bcredentialing\b/i.test(x.title)).slice(0, 4)) add(t, 'connection');
  for (const t of tests.filter((x) => BAD_FILE.test(x.title) && !/\boverride\b|\breleased?\b|\b\d+(?:\.\d+)?%|\bbytes?\b|\bMB\b|\bdetail records failing\b/i.test(x.title)).slice(0, 2)) add(t, 'bad-file');
  for (const t of tests.filter((x) => EMPTY_POLL.test(x.title)).slice(0, 1)) add(t, 'empty-poll');
  return out.slice(0, max);
}

/** Scheduled and time-bound checks: run after go-live when they first fall due, never at cutover. */
export function firstRunChecks(g: Graph, max = 10): FirstRunCheck[] {
  const picked: FirstRunCheck[] = [];
  const seen = new Set<string>();
  const tests = g.kind<TestData>('test').filter((t) => t.data && t.data.type === 'positive' && t.data.priority !== 'low' && TIMED.test(t.title) && !RISKY.test(t.title) && !WRITES.test(t.title))
    
    .sort((a, b) => (['critical', 'high', 'medium'].indexOf(a.data.priority) - ['critical', 'high', 'medium'].indexOf(b.data.priority)) || a.id.localeCompare(b.id, 'en', { numeric: true }));
  for (const t of tests) {
    if (picked.length >= max) break;
    const reqs = g.out(t.id, 'verifies').map((r) => r.id);
    if (reqs.some((r) => seen.has(r))) continue;
    reqs.forEach((r) => seen.add(r));
    picked.push({ t, due: firstDue(`${t.title} ${t.data.expected ?? ''}`) });
  }
  return picked.sort((a, b) => a.t.id.localeCompare(b.t.id, 'en', { numeric: true }));
}

// ---------- source sentences ----------

export interface SourceHit { text: string; where: string }

/** Sentences in any uploaded file that match the pattern, with the file name and heading they sit under. */
export function sourceSentences(g: Graph, re: RegExp, max = 6): SourceHit[] {
  const out: SourceHit[] = [];
  for (const f of g.sources.files ?? []) {
    let ss: ReturnType<typeof f.sentences> = [];
    try { ss = f.sentences(); } catch { ss = []; }
    for (const s of ss) {
      if (s.kind === 'heading' || !re.test(s.text)) continue;
      const sec = s.sectionPath?.[s.sectionPath.length - 1];
      out.push({ text: s.text.trim(), where: `${f.name}${sec ? `, ${sec}` : ''}` });
      if (out.length >= max) return out;
    }
  }
  return out;
}

// ---------- components ----------

/** "Retire FTP with PGP transfer" names the legacy item "FTP with PGP transfer". */
export function legacyName(c: GraphNode<ComponentData>): string {
  const t = c.title.replace(/^retire(?:d|ment of)?\s+(?:the\s+)?/i, '').trim();
  return t ? t[0].toUpperCase() + t.slice(1) : t;
}

/** What a component replaces, from "replaces ..." in its description ("Replaces Control Number" inside a field list is a field name, not a replacement). */
export function replacesText(c: GraphNode<ComponentData>): string | undefined {
  const d = c.data?.description ?? '';
  for (const m of d.matchAll(/\b([Rr]eplaces?)\s+(.+?)(?=\.\s|\.$|;|$)/g)) {
    const before = d.slice(0, m.index).trimEnd();
    if (m[1][0] === 'R' && before && !/[.!?]$/.test(before)) continue;
    return m[2].trim();
  }
  return undefined;
}

/** Components that exist only for testing (a masked test region, test connectivity) are not cut over or operated. */
export function isTestOnly(c: GraphNode<ComponentData>): boolean {
  return /\btest (?:region|environment|connectivity|data|harness)\b|\bmasked\b/i.test(c.title);
}

/** A schedule phrase in a text: "every 15 minutes from 05:00 to 22:00 Eastern Time on business days", "Daily at 02:00". */
export function schedulePhrase(text: string): string | undefined {
  const t = text ?? '';
  const every = /every\s+\d+\s+(?:minutes?|hours?|seconds?)[^.;,]*/i.exec(t);
  if (every) return every[0].trim().replace(/\s+/g, ' ');
  const word = /\b(daily|nightly|weekly|monthly|quarterly|annually|each night|every night|every day|each day|once a day)\b(\s+at\s+\d{1,2}:\d{2}[^.;,]*)?/i.exec(t);
  if (word) return `${word[1]}${word[2] ?? ''}`.trim().replace(/\s+/g, ' ');
  const at = /\bat\s+\d{1,2}:\d{2}\b[^.;,]*/i.exec(t);
  return at ? at[0].trim().replace(/\s+/g, ' ') : undefined;
}

/** When a component job runs: from a sentence that names a job, poll or run, else the title's frequency word with any clock time. */
export function jobSchedule(title: string, description: string): string | undefined {
  const sentences = (description ?? '').split(/(?<=\.)\s+/).filter((x) => !/\breplaces?\b/i.test(x));
  const first = sentences[0] ? schedulePhrase(sentences[0]) : undefined;
  if (first) return first;
  const job = sentences.find((x) => /\bjob\b|\bruns?\b|\bpolls?\b/i.test(x) && schedulePhrase(x));
  if (job) return schedulePhrase(job);
  const word = /\b(daily|nightly|weekly|monthly|quarterly|annual|yearly|hourly)\b/i.exec(title)?.[1];
  if (!word) return undefined;
  const time = sentences.map((x) => /\b(?:at|by)\s+\d{1,2}:\d{2}[^.;,(]*/i.exec(x)?.[0]).find(Boolean);
  return `${word[0].toUpperCase()}${word.slice(1).toLowerCase()}${time ? `, ${time.trim()}` : ''}`;
}

export function flowsOf(g: Graph): GraphNode<FlowData>[] {
  return g.kind<FlowData>('flow').filter((f) => f.data?.state !== 'current');
}
