// The links the project itself gives, each with the sentence, requirement or item that says so. Fixed rules, no model.
// Nothing about schedule is worked out here: dated deliveries come from externalMilestones() with the planner's own filter,
// question holds from buildHolds(), story links from dependencyView().
import type { Ctx } from '../context.ts';
import type { ComponentData, GraphNode, InterfaceData, RequirementData, RiskData, Sentence } from '../../../shared/types.ts';
import type { LinkBasis, LinkEvidence, LinkRule } from '../../../shared/waitmap.ts';
import type { DependencyView } from '../../../shared/depgraph.ts';
import type { QuestionHolds } from '../../../shared/holds.ts';
import type { LinkSource, TraceLinks } from '../../../shared/tracelinks.ts';
import type { SprintPlan } from '../plan/planner.ts';
import { sprintDates } from '../plan/planner.ts';
import { byNodeId, requirementsOf, type Graph } from '../docs/graph.ts';
import { systemOf, UNASSIGNED_SYSTEM } from '../docs/renderers/component-inventory.ts';
import { externalMilestones, findDates, type ExternalMilestone } from '../docs/renderers/plan-facts.ts';
import { raidId, raidTitle } from '../docs/renderers/delivery.ts';
import { longDate } from '../docs/people.ts';
import { requirementGroup } from '../graph/unsettled.ts';
import { obligationParty, partyOf, plain, raidParty, shortHash, type Party } from './parties.ts';

/** Everything heavy, loaded once per request and passed down. */
export interface Loaded { g: Graph; plan: SprintPlan; view: DependencyView; links: TraceLinks; holds: QuestionHolds }

export interface RawLink { id: string; waiting: string; on: string; rule: LinkRule; basis: LinkBasis; evidence: LinkEvidence[] }
export interface RawDelivery { id: string; label: string; date: string; dateText: string; party?: Party; parts: string[]; origin: 'source' | 'person' }
export interface Seed {
  links: RawLink[];
  /** Parties named by a link, and parties that own a delivery on the map. */
  parties: Map<string, Party>;
  deliveries: Map<string, RawDelivery>;
  notes: string[];
}

const uniq = (list: string[]) => [...new Set(list)];
const inOrder = (ids: Iterable<string>) => [...new Set(ids)].sort((a, b) => byNodeId({ id: a }, { id: b }));
export const isRealDate = (iso: string) => /^\d{4}-\d{2}-\d{2}$/.test(iso) && !Number.isNaN(Date.parse(`${iso}T00:00:00Z`)) && new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) === iso;
export const listed = (ids: string[], max = 6) => (ids.length > max ? `${ids.slice(0, max).join(', ')} and ${ids.length - max} more` : ids.length > 1 ? `${ids.slice(0, -1).join(', ')} and ${ids[ids.length - 1]}` : ids[0] ?? '');

/** "Does X wait on Y, directly or through other stories", over a set of links. */
export function reach(pairs: { waiting: string; on: string }[]): (from: string, to: string) => boolean {
  const next = new Map<string, string[]>();
  for (const p of pairs) (next.get(p.waiting) ?? next.set(p.waiting, []).get(p.waiting)!).push(p.on);
  const memo = new Map<string, Set<string>>();
  const all = (id: string): Set<string> => {
    const hit = memo.get(id);
    if (hit) return hit;
    const seen = new Set<string>(); const todo = [...(next.get(id) ?? [])];
    while (todo.length) { const v = todo.pop()!; if (seen.has(v)) continue; seen.add(v); todo.push(...(next.get(v) ?? [])); }
    memo.set(id, seen);
    return seen;
  };
  return (from, to) => all(from).has(to);
}

// ---------------------------------------------------------------- dated deliveries

/** A sentence without its dates, so the same sentence with a new date is still the same delivery. */
function undated(text: string): string {
  let t = text;
  for (const d of findDates(text)) t = t.replace(d.text, ' ');
  return plain(t);
}

/**
 * What a delivery is made of, in keys that hold no date. externalMilestones() puts deliveries with one date into one
 * row, so a row can come apart when one of them moves: comparing the parts still finds the one that moved.
 */
function partsOf(g: Graph, m: ExternalMilestone): string[] {
  const raid = m.refs.map((r) => g.get<RiskData>(r)).filter((n): n is GraphNode<RiskData> => n?.kind === 'risk');
  const heads = raid.map((r) => `${raidId(r)} ${raidTitle(r)}:`);
  const texts = m.what.split('; ').filter((t) => !heads.some((h) => t.startsWith(h))).map(undated).filter((t) => t.split(' ').length >= 3);
  // with its creation date: a regeneration can give an old RAID id to another item
  const parts = uniq([...raid.map((r) => `${raidId(r)}@${r.createdAt}`), ...texts.map((t) => `text-${shortHash(t)}`)]);
  return parts.length ? parts : [`text-${shortHash(undated(m.what))}`];
}

/** `confirmed`: ids of suggestions a person confirmed. They stay when the backlog later gets a path of its own. */
export function buildSeed(ctx: Ctx, l: Loaded, confirmed: ReadonlySet<string> = new Set()): Seed {
  const { g, plan, view, links, holds } = l;
  const out = new Map<string, RawLink>();
  const parties = new Map<string, Party>();
  const deliveries = new Map<string, RawDelivery>();
  const notes: string[] = [];
  const live = new Set(view.stories.map((s) => s.id));

  const put = (rule: LinkRule, basis: LinkBasis, waiting: string, on: string, evidence: LinkEvidence[]) => {
    if (!live.has(waiting) || waiting === on) return;
    const id = `${rule}:${waiting}>${on}`;
    const had = out.get(id);
    if (!had) { out.set(id, { id, waiting, on, rule, basis, evidence: [...evidence] }); return; }
    for (const e of evidence) if (!had.evidence.some((x) => x.kind === e.kind && x.text === e.text && x.ref === e.ref)) had.evidence.push(e);
    if (basis === 'source') had.basis = 'source'; // one sentence is enough to say it is stated
  };
  const toParty = (rule: LinkRule, basis: LinkBasis, waiting: string, p: Party, evidence: LinkEvidence[]) => {
    parties.set(p.id, { id: p.id, name: p.name, kind: p.kind });
    put(rule, basis, waiting, p.id, evidence);
  };

  // ---------- quotes ----------
  const docName = new Map(ctx.repo.listDocs(g.project.id).map((d) => [d.id, d.name]));
  const sentenceOf = (id: string): Sentence | undefined => g.sources.sentence(id) ?? ctx.repo.sentence(id);
  const quote = (s: Sentence): LinkEvidence => ({
    kind: 'sentence', text: s.text, sentenceId: s.id, ...(docName.has(s.docId) ? { docName: docName.get(s.docId)! } : {}),
    ...(s.sectionPath.length ? { section: s.sectionPath.join(' > ') } : {}),
  });
  const quoteSource = (s: LinkSource): LinkEvidence => ({ kind: 'sentence', text: s.text, sentenceId: s.sentenceId, docName: s.docName, ...(s.section ? { section: s.section } : {}) });
  const req = new Map(links.requirements.map((r) => [r.id, r]));
  const reqsOfStory = new Map(links.stories.map((s) => [s.id, s.requirements]));

  // ---------- story waits on story (the backlog's own links) ----------
  const byHand = new Set((ctx.db.prepare("select distinct target from audit where project_id = ? and action = 'edge.add'").all(g.project.id) as { target: string | null }[]).map((r) => r.target ?? ''));
  const behind = (id: string) => { const r = reqsOfStory.get(id) ?? []; return r.length ? `${id} comes from ${listed(r)}` : `${id} comes from no requirement`; };
  for (const s of view.stories) for (const on of s.waitsOn) {
    const who = byHand.has(`${s.id} depends-on ${on}`) ? 'A person added this link to the backlog.' : 'The backlog stage drafted this link.';
    put('depends-on', 'drafted', s.id, on, [{ kind: 'backlog', text: `${who} No source sentence states it. ${behind(s.id)}; ${behind(on)}.` }]);
  }

  // ---------- story waits on a dated delivery ----------
  const firstStart = sprintDates(plan.settings.sprintStartDate, plan.settings.sprintLengthDays, 0).start;
  const { dated, undated: noDate } = externalMilestones(g, firstStart);
  const unlinked: string[] = [];
  for (const m of dated) {
    if (m.kind !== 'available' || !(m.date > firstStart)) continue;
    if (!isRealDate(m.date)) { notes.push(`A delivery was left out because "${m.dateText}" is not a real date: ${m.label}.`); continue; }
    const waiting = m.stories.filter((id) => live.has(id));
    if (!waiting.length) { unlinked.push(`${m.label} (${longDate(m.date, true)})`); continue; }
    const risks = m.refs.map((r) => g.get<RiskData>(r)).filter((n): n is GraphNode<RiskData> => n?.kind === 'risk');
    const parts = partsOf(g, m);
    const first = risks.find((r) => m.key.startsWith(`${r.id}:`));
    const stem = `delivery:${first ? raidId(first) : parts[0].replace(/@.*/, '')}`;
    let id = stem;
    for (let n = 2; deliveries.has(id); n++) id = `${stem}~${n}`;
    // the sentences that hold this date: the ones a RAID item cites, then the ones the requirements behind it cite
    const cited = uniq([...risks.flatMap((r) => r.citations.map((c) => c.sentenceId)), ...m.refs.flatMap((r) => (g.get(r)?.kind === 'requirement' ? g.get(r)!.citations.map((c) => c.sentenceId) : []))])
      .map(sentenceOf).filter((s): s is Sentence => !!s && findDates(s.text).some((d) => d.date === m.date));
    const evidence: LinkEvidence[] = [
      ...cited.map((s): LinkEvidence => {
        const hit = findDates(s.text).find((d) => d.date === m.date)!;
        const at = s.text.indexOf(hit.text);
        return { ...quote(s), ...(at >= 0 ? { mark: [at, at + hit.text.length] as [number, number] } : {}) };
      }),
      ...risks.map((r): LinkEvidence => ({ kind: 'raid', ref: raidId(r), text: `${raidId(r)} ${raidTitle(r)}${r.data?.description ? `: ${r.data.description}` : ''}` })),
    ];
    for (const q of m.refs.map((r) => g.get<RequirementData>(r)).filter((n) => n?.kind === 'requirement').slice(0, 3)) evidence.push({ kind: 'requirement', ref: q!.id, text: q!.data?.statement ?? q!.title });
    if (!evidence.length) evidence.push({ kind: 'sentence', text: m.what });
    const owner = risks[0] ? raidParty(g, risks[0]) : undefined;
    const party = owner && owner.kind !== 'not-named' ? owner : undefined;
    const label = m.label.replace(/^[A-Z][A-Z0-9]*-\d+\s+/, '');
    deliveries.set(id, { id, label, date: m.date, dateText: m.dateText, ...(party ? { party } : {}), parts, origin: 'source' });
    for (const s of waiting) put('dated-delivery', cited.length ? 'source' : 'drafted', s, id, evidence);
  }
  if (unlinked.length) notes.push(`${unlinked.length === 1 ? 'One dated delivery in the sources has' : `${unlinked.length} dated deliveries in the sources have`} no story behind ${unlinked.length === 1 ? 'it' : 'them'}, so nothing on this map waits on ${unlinked.length === 1 ? 'it' : 'them'}: ${unlinked.join('; ')}.`);

  // ---------- story waits on a party: RAID dependencies with no date ----------
  const riskByShownId = new Map(g.kind<RiskData>('risk').map((r) => [raidId(r), r]));
  for (const u of noDate) {
    const r = riskByShownId.get(u.id);
    const cited = (r?.citations ?? []).map((c) => sentenceOf(c.sentenceId)).filter((s): s is Sentence => !!s);
    for (const s of u.stories) toParty('raid-dependency', cited.length ? 'source' : 'drafted', s, raidParty(g, r), [{ kind: 'raid', ref: u.id, text: `${u.id} ${u.title}` }, ...cited.slice(0, 2).map(quote)]);
  }

  // ---------- story waits on a party: obligations on other parties ----------
  for (const r of g.kind<RequirementData>('requirement')) {
    if (requirementGroup(r) !== 'third-party') continue;
    const p = obligationParty(g, r);
    if (p.own) continue;
    const link = req.get(r.id);
    const said: LinkEvidence[] = [{ kind: 'requirement', ref: r.id, text: r.data?.statement ?? r.title }, ...(link?.sources[0] ? [quoteSource(link.sources[0])] : [])];
    for (const s of link?.stories ?? []) toParty('obligation', 'source', s, p, said);
  }

  // ---------- story waits on a question ----------
  const questions = new Map(holds.questions.map((q) => [q.id, q]));
  for (const [story, ids] of Object.entries(holds.byStory)) {
    const own = new Set(requirementsOf(g, story).map((r) => r.id));
    for (const id of ids) {
      const raised = questions.get(id)?.requirements ?? [];
      const mine = raised.filter((r) => own.has(r.id));
      put('question-hold', 'question', story, id, (mine.length ? mine : raised).map((r) => ({ kind: 'requirement', ref: r.id, text: req.get(r.id)?.statement ?? r.title })));
    }
  }

  // ---------- suggestions ----------
  const backlog = reach(view.stories.flatMap((s) => s.waitsOn.map((on) => ({ waiting: s.id, on }))));
  const joined = (rule: LinkRule, a: string, b: string) => backlog(b, a) || (backlog(a, b) && !confirmed.has(`${rule}:${a}>${b}`));
  const counted = new Set([...out.values()].map((x) => `${x.waiting}>${x.on}`));

  const builds = new Map<string, string[]>();
  for (const s of view.stories) for (const c of g.out(s.id, 'implements')) if (c.kind === 'component') (builds.get(c.id) ?? builds.set(c.id, []).get(c.id)!).push(s.id);
  const inUse = (c: GraphNode<ComponentData>) => c.data?.changeType !== 'retired';
  for (const a of g.kind<ComponentData>('component').filter(inUse)) {
    const home = systemOf(g, a.data?.system);
    for (const b of g.out<ComponentData>(a.id, 'depends-on').filter((x) => x.kind === 'component' && inUse(x))) {
      // only across systems: inside one system this rule gave more than a thousand suggestions on the sample, too many to read
      const other = systemOf(g, b.data?.system);
      if (home === other || home === UNASSIGNED_SYSTEM || other === UNASSIGNED_SYSTEM) continue;
      for (const x of builds.get(a.id) ?? []) for (const y of builds.get(b.id) ?? []) {
        if (x === y || joined('component-order', x, y)) continue;
        put('component-order', 'suggested', x, y, [{ kind: 'component', ref: a.id, text: `${x} builds ${a.id} (${a.title}, in ${home}), which depends on ${b.id} (${b.title}, in ${other}), built by ${y}.` }]);
      }
    }
  }

  const storiesOfReq = new Map<string, string[]>();
  for (const [s, ids] of reqsOfStory) for (const r of ids) (storiesOfReq.get(r) ?? storiesOfReq.set(r, []).get(r)!).push(s);
  for (const i of g.kind<InterfaceData>('interface')) {
    const outside = uniqParties([i.data?.source, i.data?.target].filter((x) => x?.trim()).map((x) => partyOf(g, x)).filter((p) => !p.own && p.kind !== 'not-named'));
    for (const r of g.in<RequirementData>(i.id, 'derives').filter((n) => n.kind === 'requirement')) {
      for (const s of storiesOfReq.get(r.id) ?? []) for (const p of outside) {
        if (counted.has(`${s}>${p.id}`)) continue; // already on the map, with better evidence
        toParty('interface-party', 'suggested', s, p, [{ kind: 'interface', ref: i.id, text: `${i.id} ${i.title}, between ${partyOf(g, i.data?.source).name} and ${partyOf(g, i.data?.target).name}, comes from ${r.id}: ${r.data?.statement ?? r.title}` }]);
      }
    }
  }

  for (const hit of references(links)) {
    const a = req.get(hit.from)!; const b = req.get(hit.to)!;
    const pairs = inOrder(a.stories).flatMap((x) => inOrder(b.stories).filter((y) => y !== x && !joined('requirement-reference', x, y)).map((y) => [x, y] as const));
    for (const [x, y] of pairs.slice(0, 9)) put('requirement-reference', 'suggested', x, y, [hit.evidence]);
  }

  return { links: [...out.values()], parties, deliveries, notes };
}

const uniqParties = <T extends Party>(list: T[]) => [...new Map(list.map((p) => [p.id, p])).values()];

// ---------------------------------------------------------------- one requirement naming another

const WAIT_WORDS = /\b(?:depends? (?:up)?on|dependent (?:up)?on|requires?|after|once|following|prerequisites?|subject to|upon receipt|upon completion|waits? (?:on|for)|waiting (?:on|for))\b/gi;
const NOT_BEFORE = /\b(?:not|no longer|never|without|nor)\b(?:\s+\w+){0,2}\s*$/i;
const ID = String.raw`[A-Za-z][A-Za-z0-9]*(?:[-_.][A-Za-z0-9]+)*[-_. ]?\d[\w.-]*`;

/**
 * Where a requirement's statement or cited sentence says it waits on another requirement by id: a waiting phrase, then the
 * id, in the same clause. "BR-012 requires a login" says nothing about who waits on BR-012, so the phrase must come first.
 */
export function references(links: TraceLinks): { from: string; to: string; evidence: LinkEvidence }[] {
  const named = new Map<string, string[]>();
  for (const r of links.requirements) for (const t of uniq([r.id, r.sourceRef ?? ''])) {
    if (/[A-Za-z]/.test(t) && /\d/.test(t)) (named.get(t.toLowerCase()) ?? named.set(t.toLowerCase(), []).get(t.toLowerCase())!).push(r.id);
  }
  if (!named.size) return [];
  const token = new RegExp(`(?<![\\w-])(?:${[...named.keys()].sort((a, b) => b.length - a.length).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\w-])`, 'gi');
  const list = new RegExp(`^,\\s*(?:and\\s+|or\\s+)?${ID}`, 'i');
  const ref = new Map(links.requirements.map((r) => [r.id, r.sourceRef]));
  const out = new Map<string, { from: string; to: string; evidence: LinkEvidence }>();
  for (const a of links.requirements) {
    const texts: LinkEvidence[] = [
      { kind: 'requirement', ref: a.id, text: a.statement },
      ...a.sources.map((s): LinkEvidence => ({ kind: 'sentence', text: s.text, sentenceId: s.sentenceId, docName: s.docName, ...(s.section ? { section: s.section } : {}) })),
    ];
    for (const e of texts) for (const w of e.text.matchAll(WAIT_WORDS)) {
      const from = w.index; const start = from + w[0].length;
      if (NOT_BEFORE.test(e.text.slice(Math.max(0, from - 30), from))) continue;
      // the clause ends at a full stop, a semicolon, or a comma that does not go on with a list of ids
      let end = start;
      while (end < e.text.length) {
        const c = e.text[end];
        if (c === ';' || c === ':' || c === '|' || (/[.!?]/.test(c) && /^(?:\s|$)/.test(e.text.slice(end + 1, end + 2)))) break;
        if (c === ',' && !list.test(e.text.slice(end))) break;
        end++;
      }
      for (const t of e.text.slice(start, end).matchAll(token)) for (const to of named.get(t[0].toLowerCase()) ?? []) {
        if (to === a.id || (ref.get(to) && ref.get(to) === a.sourceRef) || out.has(`${a.id}>${to}`)) continue;
        out.set(`${a.id}>${to}`, { from: a.id, to, evidence: { ...e, mark: [from, start + t.index + t[0].length] } });
      }
    }
  }
  return [...out.values()];
}
