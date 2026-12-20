// Impact pins (shared/pins.ts): the work, gaps and questions hanging off a future-state flow, sorted into four trays
// and pinned to the step they most likely touch. Steps carry no links (the design stage links requirements to the
// whole flow), so a step placement is a deterministic SUGGESTION from shared words, lanes and the kind of work; an
// item with no clear best step stays on the whole flow (pin 0) until a person places it. No model calls.
import type {
  GraphNode, FlowData, FlowStep, RequirementData, BacklogData, ComponentData, InterfaceData, MappingData, QuestionData, RiskData,
} from '../../../shared/types.ts';
import type { FlowPin, FlowPins, PinItem, PinTray, PinsOverview } from '../../../shared/pins.ts';
import { PIN_TRAYS } from '../../../shared/pins.ts';
import { type Graph, stories, requirementsOf, byNodeId } from '../docs/graph.ts';
import { questionState } from '../docs/signals.ts';
import type { PinMove } from './moves.ts';
import { words, laneMatches, stem } from './words.ts';

/** Scoring: a placement needs a total score of at least FLOOR and MARGIN times the runner-up. */
export const FLOOR = 1.5;
export const MARGIN = 1.25;
const LANE_BONUS = 1.2;
const WORK_BONUS = 1.5;
const HANDOFF_BONUS = 1.2;
const REQ_WEIGHT = 0.5;

/** A node tied to the flow, before it is placed. */
export interface PinCandidate {
  node: GraphNode;
  item: Omit<PinItem, 'placement' | 'why' | 'suggestedStepId'>;
  /** Text matched at full weight (title and detail) and the statements of its requirements (half weight). */
  text: string;
  reqText: string;
  /** Names that may match a lane: component system, interface source and target, question role. */
  laneNames: string[];
  /** Interfaces: the source party or system, for the hand-off step. */
  handoffFrom?: string;
  handoffTo?: string;
  workType?: BacklogData['workType'];
}

const one = (s: string | undefined) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** The "I want to ..." part of a user story, without the "As a ... so that ..." frame every story shares. */
function storyCore(desc: string): string {
  const m = /\bI (?:want|need) (?:to )?(.+?)(?:,?\s+so that\b.*)?$/is.exec(desc);
  return m ? m[1] : desc;
}

function trayOf(n: GraphNode): PinTray {
  switch (n.kind) {
    case 'question': case 'risk': return 'irad';
    case 'mapping': return 'config';
    case 'component': {
      const t = (n.data as ComponentData)?.type;
      if (t === 'configuration' || t === 'data') return 'config';
      if (t === 'business-process' || t === 'training' || t === 'access') return 'business';
      return 'technical';
    }
    case 'backlog': {
      const w = (n.data as BacklogData)?.workType;
      if (w === 'config') return 'config';
      if (w === 'process' || w === 'training' || w === 'access' || w === 'reporting') return 'business';
      return 'technical';
    }
    default: return 'technical';
  }
}

/** Future-state flows (current-state flows show what is there today and carry no work). */
export function pinFlows(g: Graph): GraphNode<FlowData>[] {
  return g.kind<FlowData>('flow').filter((f) => f.data?.state !== 'current' && Array.isArray(f.data?.steps));
}

/** Everything tied to the flow through the requirements that derive it, in id order. */
export function flowCandidates(g: Graph, flow: GraphNode<FlowData>, storyReqs?: Map<string, string[]>): PinCandidate[] {
  const R = g.in<RequirementData>(flow.id, 'derives').filter((n) => n.kind === 'requirement');
  if (!R.length) return [];
  const rIds = new Set(R.map((r) => r.id));
  const reqsOf = new Map<string, Set<string>>();
  const tie = (id: string, reqId: string) => { (reqsOf.get(id) ?? reqsOf.set(id, new Set()).get(id)!).add(reqId); };

  // stories (level 3) whose requirements (walking up the parents) include one of R
  const sReqs = storyReqs ?? storyRequirementMap(g);
  const flowStories: string[] = [];
  for (const [sid, reqs] of sReqs) {
    const hit = reqs.filter((r) => rIds.has(r));
    if (!hit.length) continue;
    flowStories.push(sid);
    for (const r of hit) tie(sid, r);
  }
  for (const r of R) {
    for (const n of g.out(r.id, 'derives')) if (n.kind === 'component' || n.kind === 'interface' || n.kind === 'mapping') tie(n.id, r.id);
    for (const n of g.out<QuestionData>(r.id, 'raises')) {
      if (n.kind === 'risk') tie(n.id, r.id);
      else if (n.kind === 'question') { const st = questionState(n); if (st === 'open' || st === 'assumed') tie(n.id, r.id); }
    }
  }
  // components a flow story implements
  for (const sid of flowStories) for (const c of g.out(sid, 'implements')) if (c.kind === 'component') for (const r of reqsOf.get(sid)!) tie(c.id, r);

  const out: PinCandidate[] = [];
  for (const [id, reqSet] of reqsOf) {
    const n = g.get(id);
    if (!n) continue;
    const reqIds = [...reqSet].sort((a, b) => byNodeId({ id: a }, { id: b }));
    const reqText = reqIds.map((r) => { const q = g.get<RequirementData>(r); return one(q?.data?.statement ?? q?.title); }).join(' ');
    const cited = !!n.citations?.length || reqIds.some((r) => !!g.get(r)?.citations?.length);
    const base = { id: n.id, kind: n.kind, title: one(n.title), tray: trayOf(n), reqIds, noSource: !!n.assumption || !cited };
    let detail = '';
    let text = '';
    const laneNames: string[] = [];
    const c: Partial<PinCandidate> = {};
    switch (n.kind) {
      case 'backlog': {
        const d = n.data as BacklogData;
        detail = one(d?.description);
        text = `${n.title} ${storyCore(detail)}`;
        c.workType = d?.workType;
        break;
      }
      case 'component': {
        const d = n.data as ComponentData;
        detail = one(d?.description);
        text = `${n.title} ${detail}`;
        if (d?.system) laneNames.push(d.system);
        break;
      }
      case 'interface': {
        const d = n.data as InterfaceData;
        detail = one([`${d?.source ?? ''} to ${d?.target ?? ''}`, d?.protocol, d?.frequency].filter((x) => one(x)).join(', '));
        text = `${n.title} ${detail}`;
        for (const x of [d?.source, d?.target]) if (x) laneNames.push(x);
        c.handoffFrom = d?.source; c.handoffTo = d?.target;
        break;
      }
      case 'mapping': {
        const d = n.data as MappingData;
        detail = one(`${d?.sourceField ?? ''} to ${d?.targetSystem ?? ''} ${d?.targetField ?? ''}${d?.transformation ? `: ${d.transformation}` : ''}`);
        text = `${n.title} ${d?.transformation ?? ''}`;
        break;
      }
      case 'question': {
        const d = n.data as QuestionData;
        detail = one(d?.why || d?.question);
        text = `${d?.question ?? n.title} ${d?.why ?? ''}`;
        const role = d?.readdressedTo || d?.addressedTo;
        if (role) laneNames.push(role);
        break;
      }
      case 'risk': {
        const d = n.data as RiskData;
        detail = one(d?.description);
        text = `${n.title} ${detail}`;
        break;
      }
    }
    const item: PinCandidate['item'] = { ...base, detail };
    if (n.kind === 'question') { item.open = true; item.blocking = !!(n.data as QuestionData)?.blocking; }
    out.push({ node: n, item, text, reqText, laneNames, ...c });
  }
  return out.sort((a, b) => byNodeId(a.node, b.node));
}

/** Story id to the ids of its requirements (walking parents), for every story; computed once per graph. */
export function storyRequirementMap(g: Graph): Map<string, string[]> {
  return new Map(stories(g).map((s) => [s.id, requirementsOf(g, s.id).map((r) => r.id)] as const));
}

const WORK_WORDS: Partial<Record<NonNullable<BacklogData['workType']>, string[]>> = {
  receive: ['receive'], validate: ['validate'], transform: ['transform'], load: ['load'], acknowledge: ['acknowledge'],
};
const ERROR_WORDS = new Set(['reject', 'error', 'exception', 'fail', 'failure'].map(stem));

interface StepWords { step: FlowStep; words: Map<string, string>; labelWords: Map<string, string> }

export interface Suggestion { stepId: string | null; why: string }

/** The step the matcher chooses for one item, with the reason in plain words. */
function suggest(c: PinCandidate, steps: StepWords[], idf: Map<string, number>, laneOf: Map<string, string>): Suggestion {
  const own = words(c.text);
  const req = words(c.reqText);
  const workStems = c.workType ? (WORK_WORDS[c.workType] ?? []).map(stem) : [];
  const scored = steps.map((sw) => {
    let score = 0;
    const shared: { w: string; v: number; own: boolean }[] = [];
    for (const [st, surface] of sw.words) {
      const weight = own.has(st) ? 1 : req.has(st) ? REQ_WEIGHT : 0;
      if (!weight) continue;
      const v = (idf.get(st) ?? 0) * weight;
      score += v;
      shared.push({ w: sw.labelWords.get(st) ?? surface, v, own: weight === 1 });
    }
    const lane = c.laneNames.some((x) => laneMatches(sw.step.lane, x));
    if (lane) score += LANE_BONUS;
    let work = false;
    if (workStems.length && workStems.some((w) => sw.labelWords.has(w))) work = true;
    if (c.workType === 'error-handling' && (sw.step.kind === 'error' || [...sw.labelWords.keys()].some((w) => ERROR_WORDS.has(w)))) work = true;
    if (work) score += WORK_BONUS;
    let handoff = false;
    if (c.handoffFrom && laneMatches(sw.step.lane, c.handoffFrom)) {
      const nextLanes = (sw.step.next ?? []).map((n) => laneOf.get(n.to)).filter((l): l is string => !!l && l !== sw.step.lane);
      if (nextLanes.length && (!c.handoffTo || nextLanes.some((l) => laneMatches(l, c.handoffTo)))) handoff = true;
    }
    if (handoff) score += HANDOFF_BONUS;
    return { sw, score, shared: shared.sort((a, b) => b.v - a.v || a.w.localeCompare(b.w)), lane, work, handoff };
  });
  const ranked = scored.map((s, i) => ({ s, i })).sort((a, b) => b.s.score - a.s.score || a.i - b.i).map((x) => x.s);
  const best = ranked[0];
  const second = ranked[1];
  if (!best || best.score < FLOOR) {
    const anyWords = scored.some((s) => s.shared.length);
    return { stepId: null, why: anyWords
      ? 'No single step matched clearly: the words it shares with the flow are too few or too common, so it sits on the whole flow.'
      : 'It shares no words with any step, so it sits on the whole flow.' };
  }
  if (second && best.score < MARGIN * second.score) {
    const close = ranked.filter((s) => s.score >= best.score / MARGIN).slice(0, 3).map((s) => `'${s.sw.step.label}'`);
    return { stepId: null, why: `No single step matched clearly: ${listWords(close)} fit about equally, so it sits on the whole flow.` };
  }
  const parts: string[] = [];
  // words of the item itself first; when only its requirements share words with the step, say so
  const ownTop = [...new Set(best.shared.filter((x) => x.own).map((x) => x.w))].slice(0, 3);
  const reqTop = [...new Set(best.shared.map((x) => x.w))].slice(0, 3);
  const quote = (xs: string[]) => listWords(xs.map((w) => `'${w}'`));
  const reqOnly = [...new Set(best.shared.filter((x) => !x.own).map((x) => x.w))].filter((w) => !ownTop.includes(w)).slice(0, 2);
  if (ownTop.length) parts.push(`Shares ${quote(ownTop)} with the step${reqOnly.length ? ` (its ${c.item.reqIds.length === 1 ? 'requirement adds' : 'requirements add'} ${quote(reqOnly)})` : ''}`);
  else if (reqTop.length) parts.push(`${c.item.reqIds.length === 1 ? `Its requirement ${c.item.reqIds[0]} shares` : 'Its requirements share'} ${quote(reqTop)} with the step`);
  if (best.lane) parts.push(`sits in the ${best.sw.step.lane} lane`);
  if (best.handoff) parts.push('is where the hand-off leaves its source');
  if (best.work) parts.push(c.workType === 'error-handling' ? 'is error-handling work on an error step' : `is ${c.workType} work`);
  const why = parts.length <= 1 ? (parts[0] ?? '') : `${parts.slice(0, -1).join('; ')} and ${parts[parts.length - 1]}`.replace(/; /g, ', ');
  return { stepId: best.sw.step.id, why: `${why[0].toUpperCase()}${why.slice(1)}.` };
}

function listWords(xs: string[]): string {
  return xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "15 Dec 2026" from an ISO time (UTC), without locale data. */
export function dayWords(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1] ?? m[2]} ${m[1]}` : String(iso ?? '');
}

/** Pins of one flow: suggestions, then a person's moves on top (a move to a step that no longer exists is ignored). */
export function flowPins(g: Graph, flow: GraphNode<FlowData>, moves: PinMove[] = [], storyReqs?: Map<string, string[]>): FlowPins {
  const steps = flow.data?.steps ?? [];
  const stepIds = new Set(steps.map((s) => s.id));
  const laneOf = new Map(steps.map((s) => [s.id, s.lane] as const));
  const sws: StepWords[] = steps.map((s) => {
    const labelWords = words(s.label);
    const all = new Map(labelWords);
    for (const n of s.next ?? []) for (const [k, v] of words(n.label ?? '')) if (!all.has(k)) all.set(k, v);
    return { step: s, words: all, labelWords };
  });
  const df = new Map<string, number>();
  for (const sw of sws) for (const k of sw.words.keys()) df.set(k, (df.get(k) ?? 0) + 1);
  const N = Math.max(1, sws.length);
  const idf = new Map([...df].map(([k, d]) => [k, Math.log(1 + N / d)] as const));

  const moveOf = new Map(moves.filter((m) => m.flowId === flow.id).map((m) => [m.itemId, m] as const));
  const onStep = new Map<string | null, PinItem[]>();
  const setAside: PinItem[] = [];
  for (const c of flowCandidates(g, flow, storyReqs)) {
    const sug = sws.length ? suggest(c, sws, idf, laneOf) : { stepId: null, why: 'The flow has no steps, so it sits on the whole flow.' };
    let item: PinItem = { ...c.item, placement: sug.stepId ? 'suggested' : 'unplaced', why: sug.why, suggestedStepId: sug.stepId };
    let at: string | null = sug.stepId;
    const m = moveOf.get(c.node.id);
    if (m && (m.setAside || m.stepId === null || stepIds.has(m.stepId))) {
      const when = dayWords(m.movedAt);
      if (m.setAside) {
        setAside.push({ ...item, placement: 'set-aside', why: `Set aside by ${m.movedBy} on ${when} as not about this flow.`, movedBy: m.movedBy, movedAt: m.movedAt });
        continue;
      }
      item = { ...item, placement: 'person', why: m.stepId ? `Placed by ${m.movedBy} on ${when}.` : `Placed on the whole flow by ${m.movedBy} on ${when}.`, movedBy: m.movedBy, movedAt: m.movedAt };
      at = m.stepId;
    }
    (onStep.get(at) ?? onStep.set(at, []).get(at)!).push(item);
  }

  const trayRank = (t: PinTray) => PIN_TRAYS.indexOf(t);
  const sortItems = (xs: PinItem[]) => xs.sort((a, b) => trayRank(a.tray) - trayRank(b.tray) || byNodeId(a, b));
  const pinOf = (n: number, stepId: string | null, label: string, lane: string | undefined, items: PinItem[]): FlowPin => {
    const trays = Object.fromEntries(PIN_TRAYS.map((t) => [t, items.filter((i) => i.tray === t).length])) as Record<PinTray, number>;
    return { n, stepId, stepLabel: label, ...(lane ? { lane } : {}), items: sortItems(items), amber: items.some((i) => i.noSource), trays };
  };
  const pins: FlowPin[] = [];
  const whole = onStep.get(null);
  if (whole?.length) pins.push(pinOf(0, null, 'Whole flow', undefined, whole));
  let n = 0;
  for (const s of steps) {
    const items = onStep.get(s.id);
    if (items?.length) pins.push(pinOf(++n, s.id, s.label, s.lane, items));
  }
  const pinned = pins.flatMap((p) => p.items);
  return {
    flowId: flow.id, flowTitle: flow.title, pins, setAside: sortItems(setAside),
    counts: Object.fromEntries(PIN_TRAYS.map((t) => [t, pinned.filter((i) => i.tray === t).length])) as Record<PinTray, number>,
    placed: pins.filter((p) => p.stepId).reduce((a, p) => a + p.items.length, 0),
    unplaced: whole?.length ?? 0,
    byPerson: pinned.filter((i) => i.placement === 'person').length + setAside.length,
  };
}

/** Pins of every future-state flow of the project. */
export function allPins(g: Graph, moves: PinMove[] = []): PinsOverview {
  const storyReqs = storyRequirementMap(g);
  return { flows: pinFlows(g).map((f) => flowPins(g, f, moves, storyReqs)) };
}
