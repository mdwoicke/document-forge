// Shared derivations for the planning and Scrum documents (RAID log, RACI, ceremonies, status report, stakeholder
// update, Definition of Ready and Done): display ids by RAID type, when a decision is needed (from the sprint plan),
// who holds a role (from the stakeholder register), role groups for the RACI, and the list of decisions holding the
// team up. Pure functions of the graph; nothing here is sent to a model.
import type { Graph } from '../graph.ts';
import type { GraphNode, RiskData, QuestionData, BacklogData, Stakeholder, FlowData } from '../../../../shared/types.ts';
import { computePlan } from '../../plan/planner.ts';
import { questionState, assumedValue, unresolvedRequirements } from '../signals.ts';
import { peopleOf, longDate, datesIn, type SourceAction } from '../people.ts';
import { readerText } from './plan-facts.ts';
import { keyOf } from '../../stakeholders/extract.ts';

// ---------------------------------------------------------------- RAID display ids

export const RAID_PREFIX: Record<RiskData['raidType'], string> = { risk: 'RSK', assumption: 'ASM', issue: 'ISS', dependency: 'DEP' };

/** The id a RAID item is shown with: its type prefix and its stored number (RSK-07 stored as an issue shows as ISS-07). */
export function raidId(r: GraphNode<RiskData>): string {
  const t = r.data?.raidType ?? 'risk';
  return r.id.replace(/^[A-Z]+(?=-)/, RAID_PREFIX[t] ?? 'RSK');
}

/** A RAID item's title without the generated "Assumption:" prefix. */
export function raidTitle(r: GraphNode<RiskData>): string {
  return r.title.replace(/^(?:assumption|risk|issue|dependency)\s*:\s*/i, '').replace(/^assume\s+/i, (m) => m[0].toUpperCase() + m.slice(1).toLowerCase());
}

const PLACEHOLDER = /\[(?!NAME-)[a-z][a-z /-]{1,40}\]/i;

/**
 * A generated text with a bracketed placeholder ("[channel]", "[cut-off]") does not state the value yet: show the open
 * question that would fill it instead. Text without a placeholder is returned unchanged.
 */
export function withoutPlaceholder(text: string, question?: string): { text: string; incomplete: boolean } {
  if (!text || !PLACEHOLDER.test(text)) return { text, incomplete: false };
  const parts = text.split(/(?<=[.!?])\s+/);
  const kept = parts.filter((p) => !PLACEHOLDER.test(p));
  const q = question?.trim();
  const tail = q ? `Not yet stated, pending the answer to: ${q}` : 'Not yet stated; the missing value is to be confirmed.';
  return { text: [...kept, tail].join(' ').replace(/Working assumption:\s*Not yet stated/, 'Not yet stated'), incomplete: true };
}

// ---------------------------------------------------------------- plan lookups

type SprintPlan = ReturnType<typeof computePlan>;
const planMemo = new WeakMap<Graph, SprintPlan>();
export function planOf(g: Graph): SprintPlan {
  const hit = planMemo.get(g);
  if (hit) return hit;
  const p = computePlan(g);
  planMemo.set(g, p);
  return p;
}

/** Today as an ISO date (date only, so two renders on one day agree). */
export function todayIso(): string { return new Date().toISOString().slice(0, 10); }

/** Stories (level 3) under a backlog item or derived from a requirement, through the parent chain. */
export function storiesUnder(g: Graph, id: string): string[] {
  const out = new Set<string>();
  const seen = new Set<string>();
  const walk = (x: string) => {
    if (seen.has(x)) return;
    seen.add(x);
    const n = g.get<BacklogData>(x);
    if (n?.kind === 'backlog' && n.data?.level === 3) out.add(x);
    for (const c of g.out(x, 'parent')) if (c.kind === 'backlog') walk(c.id);
  };
  const n = g.get(id);
  if (n?.kind === 'backlog') walk(id);
  else for (const s of g.out(id, 'derives').filter((x) => x.kind === 'backlog')) walk(s.id);
  return [...out];
}

export interface NeededBy { date: string; sprint: number; stories: string[] }

/** The start of the first sprint holding a story built on any of these requirements: the date a decision is needed by. */
export function neededBy(g: Graph, reqIds: string[]): NeededBy | undefined {
  const plan = planOf(g);
  const where = new Map<string, number>();
  for (const s of plan.sprints) for (const st of s.stories) where.set(st.id, s.number);
  let best: NeededBy | undefined;
  for (const r of reqIds) for (const st of storiesUnder(g, r)) {
    const n = where.get(st);
    if (n === undefined) continue;
    const sp = plan.sprints.find((x) => x.number === n)!;
    if (!best || sp.start < best.date) best = { date: sp.start, sprint: n, stories: [st] };
    else if (sp.start === best.date && !best.stories.includes(st)) best.stories.push(st);
  }
  return best;
}

/** Requirement ids that raise a node (question or RAID item). */
export function raisedBy(g: Graph, id: string): string[] {
  return g.in(id, 'raises').filter((n) => n.kind === 'requirement').map((n) => n.id);
}

/** Where the schedule stands today against the sprint plan. */
export function schedulePosition(g: Graph, today = todayIso()): { text: string; started: boolean; sprint?: number } {
  const plan = planOf(g);
  if (!plan.sprints.length) return { text: 'Not planned yet: no story has an estimate.', started: false };
  const first = plan.sprints[0]; const last = plan.sprints[plan.sprints.length - 1];
  if (today < first.start) return { text: `Build has not started. Sprint 1 of ${plan.sprints.length} starts on ${longDate(first.start)}.`, started: false };
  const cur = plan.sprints.find((s) => s.start <= today && today <= s.end);
  if (cur) return { text: `Build is in sprint ${cur.number} of ${plan.sprints.length} (${longDate(cur.start, true)} to ${longDate(cur.end, true)}).`, started: true, sprint: cur.number };
  if (today <= last.end) return { text: `Between sprints; sprint ${(plan.sprints.find((s) => s.start > today)?.number) ?? last.number} is next.`, started: true };
  const m = plan.release.milestones.find((x) => x.start <= today && today <= x.end);
  return { text: m ? `Build is complete; ${m.name.toLowerCase()} is under way until ${longDate(m.end)}.` : `Build finished on ${longDate(plan.release.buildComplete)}.`, started: true };
}

// ---------------------------------------------------------------- people and roles

export interface RoleHolder {
  role: string;
  /** Named people holding the role. */
  names: string[];
  /** True when the documents name a person for the role but the name was withheld when the document was read. */
  withheld: boolean;
  organisation?: string;
  /** The stakeholder table calls this role the business owner or sponsor. */
  businessOwner: boolean;
  /** Where the role is named ("Stakeholder table in BRD.pdf"). */
  where: string[];
}

const ROLE_CASE = (s: string) => s.replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/\b(Of|And|The|For|In|On)\b/g, (m) => m.toLowerCase()).replace(/^./, (m) => m.toUpperCase());

/** One spelling per role: the register's spelling when it has one, otherwise title case. */
export function roleDisplay(g: Graph, role: string): string {
  const k = keyOf(role);
  const reg = roleDirectory(g).get(k);
  if (reg) return reg.role;
  return /[A-Z]/.test(role.slice(1)) ? role.trim() : ROLE_CASE(role.trim());
}

const dirMemo = new WeakMap<Graph, Map<string, RoleHolder>>();

/** Role key -> who holds it, from the stakeholder register. */
export function roleDirectory(g: Graph): Map<string, RoleHolder> {
  const hit = dirMemo.get(g);
  if (hit) return hit;
  const m = new Map<string, RoleHolder>();
  for (const s of peopleOf(g).register.stakeholders) {
    const full = holderRole(s);
    if (!full) continue;
    const k = keyOf(full);
    const h = m.get(k) ?? m.set(k, { role: full, names: [], withheld: false, organisation: s.organisation, businessOwner: false, where: [] }).get(k)!;
    if (s.nameStatus === 'named' && s.name && !h.names.includes(s.name)) h.names.push(s.name);
    if (s.nameStatus === 'withheld') h.withheld = true;
    if (s.mentions.some((x) => /\b(?:business owner|sponsor)\b/i.test(x.sentence.text.replace(/^.*?\b(?:interest|responsibility|role in project)\s*:/i, '')))) h.businessOwner = true;
    for (const x of s.mentions) { const w = `${x.source} in ${x.docName}`; if (!h.where.includes(w)) h.where.push(w); }
  }
  dirMemo.set(g, m);
  return m;
}

/** A stakeholder's role with its organisation when the role alone is a bare title ("Director" + "Network Management"). */
function holderRole(s: Stakeholder): string | undefined {
  if (!s.role) return undefined;
  if (s.organisation && /^(?:director|manager|lead|head|officer|chief|vp|vice president|owner)$/i.test(s.role.trim())) return `${s.role}, ${s.organisation}`;
  return s.role;
}

/** The person (or people) holding a role, as a reader should see them: "Tobias Wren", "name withheld" or undefined. */
export function holderOf(g: Graph, role: string | undefined): RoleHolder | undefined {
  if (!role) return undefined;
  const dir = roleDirectory(g);
  const k = keyOf(role);
  const direct = dir.get(k);
  if (direct && (direct.names.length || direct.withheld)) return direct;
  const same = sameFunction(dir, role);
  if (same) return same;
  if (direct) return direct;
  // "Integration Lead, Meridian Enrollment Hub": the role with its organisation
  const comma = role.indexOf(',');
  if (comma > 0) {
    const rk = keyOf(role.slice(0, comma)); const ok = keyOf(role.slice(comma + 1));
    for (const h of dir.values()) if (keyOf(h.role) === rk || keyOf(h.role) === `${rk} ${ok}`) { if (!h.organisation || keyOf(h.organisation) === ok) return h; }
    for (const h of dir.values()) if (keyOf(h.role).startsWith(`${rk} `) && h.organisation && keyOf(h.organisation) === ok) return h;
  }
  // "Network Management lead" asked of "Network Management Lead"; "Information Security" of "Information Security Officer"
  for (const [rk, h] of dir) if (rk.split(' ').length >= 2 && k.split(' ').length >= 2 && (rk.startsWith(`${k} `) || k === rk)) return h;
  // the same function under another title: "Network Management Lead" is held by "Director, Network Management";
  // "ProvMaster system owner" by "ProvMaster Product Owner". Only a single named holder counts.
  return undefined;
}

function sameFunction(dir: Map<string, RoleHolder>, role: string): RoleHolder | undefined {
  const fn = functionWords(role);
  if (!fn) return undefined;
  const hits = [...dir.values()].filter((h) => (h.names.length || h.withheld) && functionWords(h.role) === fn);
  return hits.length === 1 ? hits[0] : undefined;
}

const TITLE_WORDS = new Set(['lead', 'leader', 'manager', 'director', 'head', 'officer', 'chief', 'senior', 'principal', 'owner', 'product', 'system', 'systems', 'of', 'the', 'and', 'vp', 'vice', 'president']);
/** A role's function without its title words, as a sorted key ("management network"), or '' when nothing is left. */
export function functionWords(role: string): string {
  return [...new Set(keyOf(role.replace(/,/g, ' ')).split(' ').filter((w) => w && !TITLE_WORDS.has(w)))].sort().join(' ');
}

/** "Business Analyst (Tobias Wren)", or the role alone when no person is named. */
export function ownerText(g: Graph, role: string | undefined): string {
  if (!role?.trim()) return '';
  const h = holderOf(g, role);
  // a named holder found under another title ("Network Management Lead" held by "Director, Network Management") is shown under that title
  const r = h?.names.length && functionWords(h.role) === functionWords(role) && keyOf(h.role) !== keyOf(role) && !keyOf(h.role).startsWith(keyOf(role)) ? h.role : roleDisplay(g, role);
  return h?.names.length ? `${r} (${h.names.join(', ')})` : r;
}

// ---------------------------------------------------------------- role groups for the RACI and ceremonies

export type RoleGroup = 'sponsor' | 'product-owner' | 'delivery' | 'analyst' | 'architect' | 'build' | 'test' | 'operations' | 'security' | 'support' | 'external';

export const GROUP_LABEL: Record<RoleGroup, string> = {
  sponsor: 'Sponsor or business owner', 'product-owner': 'Product owner', delivery: 'Delivery lead', analyst: 'Business analyst',
  architect: 'Architect', build: 'Build team', test: 'Test lead', operations: 'Business operations and system owners', security: 'Security and compliance',
  support: 'Support', external: 'External parties',
};
/** Short column headings for the matrix. */
export const GROUP_SHORT: Record<RoleGroup, string> = {
  sponsor: 'Sponsor', 'product-owner': 'Product owner', delivery: 'Delivery lead', analyst: 'Analyst', architect: 'Architect',
  build: 'Build team', test: 'Test lead', operations: 'Operations', security: 'Security', support: 'Support', external: 'External',
};
export const GROUP_ORDER: RoleGroup[] = ['sponsor', 'product-owner', 'delivery', 'analyst', 'architect', 'build', 'test', 'operations', 'security', 'support', 'external'];

/** Words that make a role belong to an outside party (a vendor's account manager, a practice, an employer group). */
const EXTERNAL_WORDS = /\b(?:account manager|vendor|supplier|clearinghouse|customer|customers|members?|patients?|practices?|employers?|employer groups?|dentists?|physicians?|brokers?|agents?)\b/i;

/**
 * Outside organisations named by acronym in the interfaces (an interface party such as "NVCA PDS" whose first word is
 * an acronym that none of the systems being built or changed carries). Proper-named systems such as "PlanCore 6" are
 * usually the organisation's own and are not counted.
 */
function externalAcronyms(g: Graph): string[] {
  const own = new Set(g.kind<{ system?: string }>('component').map((c) => (c.data?.system ?? '').trim().split(/\s+/)[0]).filter(Boolean));
  const out = new Set<string>();
  for (const i of g.kind<{ source?: string; target?: string }>('interface')) {
    for (const end of [i.data?.source, i.data?.target]) {
      const first = (end ?? '').trim().split(/\s+/)[0] ?? '';
      if (/^[A-Z]{3,}$/.test(first) && !own.has(first)) out.add(first);
    }
  }
  return [...out];
}

/** Is a role (or a flow lane) an outside party? Its words name one (account manager, practice, employer group) or it starts with an outside acronym. */
export function isExternal(g: Graph, role: string, organisation?: string): boolean {
  if (EXTERNAL_WORDS.test(role)) return true;
  const acr = externalAcronyms(g);
  const first = role.trim().split(/\s+/)[0] ?? '';
  if (acr.includes(first)) return true;
  if (organisation && acr.includes(organisation.trim().split(/\s+/)[0] ?? '')) return true;
  return false;
}

/** The group a role belongs to, by a fixed rule on its words. Order matters only between groups that share no words. */
export function roleGroup(g: Graph, role: string, organisation?: string): RoleGroup {
  const k = keyOf(role);
  if (isExternal(g, role, organisation)) return 'external';
  if (holderOf(g, role)?.businessOwner) return 'sponsor';
  if (/\bsponsor\b|\bvice president\b|\bprogram(?:me)? director\b|\bexecutive\b/.test(k)) return 'sponsor';
  if (k === 'product owner') return 'product-owner';
  if (/\bscrum master\b|\bproject manager\b|\bprogram(?:me)? manager\b|\bdelivery (?:lead|manager)\b/.test(k)) return 'delivery';
  if (/\bbusiness analyst\b|\bsystems? analyst\b|\brequirements analyst\b/.test(k)) return 'analyst';
  if (/\barchitect\b/.test(k)) return 'architect';
  if (/\bquality assurance\b|\bqa\b|\btest(?:ing)? (?:lead|manager)\b|\btesters?\b/.test(k)) return 'test';
  if (/\bsecurity\b|\bprivacy\b|\bcompliance\b|\blegal\b|\bcounsel\b|\brecords management\b|\baudit/.test(k)) return 'security';
  if (/\bsupport\b|\bservice desk\b|\bhelp ?desk\b/.test(k)) return 'support';
  // the owner of a source or upstream system, and IT management, are consulted: they are not the team building this
  if (/\bsystem owner\b|\bplatform owner\b|\bproduct owner\b|\bit director\b|\bdirector\b/.test(k)) return 'operations';
  if (/\b(?:technical|tech|development|dev|integration) lead\b|\bdeveloper\b|\bengineer\b|\bdba\b|\bdatabase administrator\b|\bprogrammer\b|\bintegration\b/.test(k)) return 'build';
  return 'operations';
}

// ---------------------------------------------------------------- decisions holding the team up

export interface DecisionNeeded {
  /** The id to show: a question id, a RAID issue id, or the pair of conflicting requirements. */
  id: string;
  kind: 'open question' | 'accepted only as an assumption' | 'conflict' | 'high issue';
  /** What has to be decided, in one sentence. */
  text: string;
  /** Who decides (role, with the person when known). */
  owner: string;
  /** When it is needed by: the first sprint that builds on it. */
  needed?: NeededBy;
  /** Graph node ids behind it (for refs). */
  refs: string[];
}

const KIND_RANK: Record<DecisionNeeded['kind'], number> = { conflict: 0, 'high issue': 1, 'open question': 2, 'accepted only as an assumption': 3 };

/**
 * Everything holding the team up: blocking questions still open, blocking questions accepted only as an assumption
 * (the same rule the Definition of Ready applies), conflicts between requirements no answer settles, and open issues
 * of high impact. Sorted by the date they are needed, then by kind.
 */
export function decisionsNeeded(g: Graph): DecisionNeeded[] {
  const out: DecisionNeeded[] = [];
  const covered = new Set<string>();
  // conflicts, once per pair
  const pairs = new Map<string, { a: string; b: string; question?: string; note?: string }>();
  for (const [req, u] of unresolvedRequirements(g)) for (const c of u.conflicts) {
    const [a, b] = [req, c.other].sort((x, y) => x.localeCompare(y, 'en', { numeric: true }));
    if (!pairs.has(`${a}|${b}`)) pairs.set(`${a}|${b}`, { a, b, question: c.question, note: c.note });
  }
  // pairs settled by the same question are one decision: "Q-02 (REQ-094, REQ-095, REQ-096)"
  const byQuestion = new Map<string, string[]>();
  for (const p of pairs.values()) {
    if (p.question && g.get(p.question)) { const l = byQuestion.get(p.question) ?? byQuestion.set(p.question, []).get(p.question)!; for (const r of [p.a, p.b]) if (!l.includes(r)) l.push(r); continue; }
    out.push({ id: `${p.a} / ${p.b}`, kind: 'conflict', text: `${p.a} and ${p.b} contradict each other${p.note ? `: ${p.note}` : ''}. Decide which one stands.`, owner: 'Product Owner', needed: neededBy(g, [p.a, p.b]), refs: [p.a, p.b] });
  }
  for (const [qid, reqs] of byQuestion) {
    const q = g.get<QuestionData>(qid)!;
    covered.add(qid);
    reqs.sort((x, y) => x.localeCompare(y, 'en', { numeric: true }));
    out.push({ id: `${qid} (conflict: ${reqs.join(', ')})`, kind: 'conflict', text: q.data.question, owner: ownerText(g, q.data.addressedTo) || 'Product Owner', needed: neededBy(g, reqs), refs: [...reqs, qid] });
  }
  for (const q of g.kind<QuestionData>('question')) {
    if (!q.data?.blocking || covered.has(q.id)) continue;
    const st = questionState(q);
    if (st === 'answered') continue;
    const v = assumedValue(q);
    out.push({
      // accepted "as an assumption" with no value recorded is still simply an open question
      id: q.id, kind: st === 'open' || !v ? 'open question' : 'accepted only as an assumption',
      text: st === 'open' || !v ? q.data.question : `${q.data.question} (working assumption: ${v})`,
      owner: ownerText(g, q.data.addressedTo), needed: neededBy(g, raisedBy(g, q.id)), refs: [q.id],
    });
  }
  for (const r of g.kind<RiskData>('risk')) {
    if (r.data?.raidType !== 'issue' || r.data?.impact !== 'high') continue;
    // the same point already asked as a question or a conflict on the same requirements is one decision, not two
    const reqs = raisedBy(g, r.id);
    const same = reqs.length ? out.find((d) => d.kind !== 'high issue' && d.refs.some((x) => reqs.includes(x) || (g.get(x)?.kind === 'question' && raisedBy(g, x).some((q) => reqs.includes(q))))) : undefined;
    if (same) { if (!same.refs.includes(r.id)) same.refs.push(r.id); continue; }
    const act = actionFor(g, r);
    out.push({ id: raidId(r), kind: 'high issue', text: readerText(`${raidTitle(r)}. ${r.data.mitigation ?? ''}`.trim()), owner: act ? ownerText(g, act.owner) || act.owner : ownerText(g, r.data.owner), needed: neededBy(g, raisedBy(g, r.id)) ?? dueFromText(g, r), refs: [r.id] });
  }
  const far = '9999-12-31';
  return out.sort((a, b) => (a.needed?.date ?? far).localeCompare(b.needed?.date ?? far) || KIND_RANK[a.kind] - KIND_RANK[b.kind] || a.id.localeCompare(b.id, 'en', { numeric: true }));
}

/** A date written in a RAID item's description or cited sentences, as a needed-by date (sprint 0 when outside the plan). */
export function dueFromText(g: Graph, r: GraphNode<RiskData>): NeededBy | undefined {
  const texts = [r.data?.description ?? '', r.data?.mitigation ?? '', ...r.citations.map((c) => g.sources.sentence(c.sentenceId)?.text ?? '')];
  const d = texts.flatMap((t) => datesIn(t)).sort()[0];
  return d ? { date: d, sprint: 0, stories: [] } : undefined;
}

/** "Sprint 1 starts 14 Dec 2026" style text for a needed-by date. */
export function neededText(n: NeededBy | undefined, short = true): string {
  if (!n) return '';
  return n.sprint ? `${longDate(n.date, short)} (sprint ${n.sprint} starts)` : longDate(n.date, short);
}

// ---------------------------------------------------------------- flows and external parties

/** People lanes that are outside parties, with the flows they appear in. */
export function externalLanes(g: Graph): { lane: string; flows: GraphNode<FlowData>[] }[] {
  const m = new Map<string, GraphNode<FlowData>[]>();
  for (const f of g.kind<FlowData>('flow')) for (const s of f.data?.steps ?? []) {
    if (s.laneType !== 'people' || !isExternal(g, s.lane)) continue;
    const list = m.get(s.lane) ?? m.set(s.lane, []).get(s.lane)!;
    if (!list.includes(f)) list.push(f);
  }
  return [...m.entries()].map(([lane, flows]) => ({ lane, flows })).sort((a, b) => a.lane.localeCompare(b.lane));
}

/** True when every ref is a node built on an assumption: the row must then be shown amber. */
export function allAssumed(g: Graph, refs: string[] | undefined): true | undefined {
  return refs?.length && refs.every((r) => g.get(r)?.assumption) ? true : undefined;
}

// ---------------------------------------------------------------- meeting actions behind a RAID item

const STOP = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'to', 'for', 'in', 'on', 'with', 'by', 'is', 'are', 'be', 'confirm', 'agree', 'send', 'file', 'files', 'draft', 'new']);
const content = (t: string) => new Set(t.toLowerCase().split(/[^a-z0-9-]+/).filter((w) => w.length > 2 && !STOP.has(w)));

/** A meeting action that settles this RAID item: at least two of the item title's words, and half the action's own words, are shared. */
export function actionFor(g: Graph, r: GraphNode<RiskData>): SourceAction | undefined {
  // an assumption's title is the assumed answer, not the point an action settles, so only risks, issues and dependencies match
  if (r.data?.raidType === 'assumption') return undefined;
  const title = content(raidTitle(r));
  let best: { a: SourceAction; n: number } | undefined;
  for (const a of peopleOf(g).actions) {
    const words = [...content(a.action)];
    const n = words.filter((w) => title.has(w)).length;
    if (n >= 2 && n * 2 >= words.length && (!best || n > best.n)) best = { a, n };
  }
  return best?.a;
}

/**
 * The owner of a RAID item as every document shows it: the owner of the meeting action on the same point when there
 * is one ("Business Sponsor (Dana Whitcombe), per action A-1"), else the recorded owner resolved to its named holder.
 */
export function raidOwner(g: Graph, r: GraphNode<RiskData>): string {
  const a = actionFor(g, r);
  if (a) return `${ownerText(g, a.owner) || a.owner}, per action ${a.ref}`;
  return ownerText(g, r.data?.owner) || 'To be confirmed by the project manager';
}

const stem = (w: string) => w.replace(/(?:ments?|ing|ed|es|s)$/, '');
const LEAD_STOP = new Set(['with', 'from', 'that', 'this', 'when', 'what', 'which', 'will', 'should', 'must']);
const words = (t: string) => new Set(t.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3 && !LEAD_STOP.has(w)).map(stem));

/**
 * A meeting decision that answers a question: every content word of the decision's lead phrase ("Acknowledgements
 * for rejected files.") appears in the question, and at least two do. Returns the decision and its number in its notes.
 */
export function decisionFor(g: Graph, questionText: string): { number: number; docName: string; text: string } | undefined {
  const q = words(questionText);
  const ds = peopleOf(g).decisions;
  for (let i = 0; i < ds.length; i++) {
    const lead = (ds[i].full ?? ds[i].text).split(/(?<=[.!?])\s+/)[0];
    if (lead.length > 80) continue;
    const w = [...words(lead)];
    if (w.length >= 2 && w.every((x) => q.has(x))) return { number: ds.slice(0, i + 1).filter((d) => d.docName === ds[i].docName).length, docName: ds[i].docName, text: ds[i].text };
  }
  return undefined;
}
