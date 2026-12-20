// The whole Review gates page, worked out from the project as it is now: buildLinks for the items and their source
// sentences, the graph for story text, computePlan for sprints, and the stored lead times and decisions.
import type { Ctx } from '../context.ts';
import type { BacklogData } from '../../../shared/types.ts';
import type { LinkRequirement, TraceLinks } from '../../../shared/tracelinks.ts';
import {
  gateCounts, gateDate, gateLines, GATE_ASSUMPTION, type GateHidden, type GateHit, type GateRow, type GatesReport, type GateType,
} from '../../../shared/gates.ts';
import { loadGraph, type Graph } from '../docs/graph.ts';
import { computePlan, type SprintPlan } from '../plan/planner.ts';
import { HOLIDAY_CALENDAR } from '../plan/holidays.ts';
import { buildLinks } from '../tracelinks/links.ts';
import { detect, textHash, type Piece } from './detect.ts';
import { subtractBusinessDays, timing } from './dates.ts';
import { GATE_RULES } from './rules.ts';
import { decisions, flagKey, gateTypes, type Decision } from './store.ts';

interface Item { id: string; kind: 'story' | 'requirement'; title: string; reqs: LinkRequirement[]; pieces: Piece[]; hash: string }

/**
 * The words of a cited sentence. For a row of a table, the cells that read as text (five words or more, or the longest
 * one): a row also holds an owner, a category and a section name, and "Compliance Officer" in an owner column is not a
 * reason for a compliance review.
 */
export function sourceTexts(s: { text: string; table?: { cells: string[] } } | undefined, fallback: string): string[] {
  const cells = s?.table?.cells.map((c) => c.trim()).filter(Boolean);
  if (!cells?.length) return [fallback];
  const longest = cells.reduce((a, c) => (c.length > a.length ? c : a), '');
  return cells.filter((c) => c === longest || c.split(/\s+/).length >= 5);
}
type ReqPieces = (r: LinkRequirement) => Piece[];
const requirementPieces = (ctx: Ctx): ReqPieces => {
  const memo = new Map<string, Piece[]>();
  return (r) => memo.get(r.id) ?? memo.set(r.id, [
    { itemId: r.id, field: 'statement', text: r.statement },
    ...r.sources.flatMap((s) => sourceTexts(ctx.repo.sentence(s.sentenceId), s.text)).map((text): Piece => ({ itemId: r.id, field: 'source', text })),
  ]).get(r.id)!;
};

/**
 * What a review can be needed for: every live story, and every in-scope requirement that has no story yet. A story also
 * carries the words of the requirements that LIST it (requirement.stories), not of every requirement above its epic,
 * which would flag a whole epic for one sentence. A story that builds only Won't-have requirements is left out.
 */
export function gateItems(g: Graph, links: TraceLinks, reqPieces: ReqPieces): Item[] {
  const inScope = links.requirements.filter((r) => !r.outOfScope);
  const byStory = new Map<string, LinkRequirement[]>();
  for (const r of inScope) for (const s of r.stories) (byStory.get(s) ?? byStory.set(s, []).get(s)!).push(r);
  const out = new Set(links.requirements.filter((r) => r.outOfScope).map((r) => r.id));
  const items: Item[] = [];
  for (const s of links.stories) {
    if (s.requirements.length && s.requirements.every((id) => out.has(id))) continue;
    const d = g.get<BacklogData>(s.id)?.data;
    const reqs = byStory.get(s.id) ?? [];
    const pieces: Piece[] = [
      { itemId: s.id, field: 'title', text: s.title },
      { itemId: s.id, field: 'description', text: d?.description ?? '' },
      ...(d?.acceptance ?? []).flatMap((a) => [a.given, a.when, a.then]).map((text): Piece => ({ itemId: s.id, field: 'acceptance', text: text ?? '' })),
      ...reqs.flatMap(reqPieces),
    ];
    items.push({ id: s.id, kind: 'story', title: s.title, reqs, pieces, hash: textHash(pieces) });
  }
  for (const r of inScope) {
    if (r.stories.length) continue;
    const pieces = reqPieces(r);
    items.push({ id: r.id, kind: 'requirement', title: r.title, reqs: [r], pieces, hash: textHash(pieces) });
  }
  return items;
}

const on = (d: Decision) => `by ${/^[aeiou]/.test(d.role) ? 'an' : 'a'} ${d.role} on ${gateDate(d.at)}`;

/** Where the plan has an item: its sprint, or why it has no date. */
function placer(plan: SprintPlan): (item: Item) => { sprint?: { number: number; start: string }; noDate?: string } {
  const sprintOf = new Map(plan.sprints.flatMap((s) => s.stories.map((x) => [x.id, { number: s.number, start: s.start }] as const)));
  return (item) => item.kind === 'requirement' ? { noDate: 'No story yet, so no sprint and no date' }
    : sprintOf.has(item.id) ? { sprint: sprintOf.get(item.id)! } : { noDate: plan.afterGoLive.some((x) => x.id === item.id) ? 'Planned after go-live, not in a sprint, so no date' : 'Not in a sprint, so no date' };
}

/** The slow part: the items, their words and the plan. A decision or a lead time changes none of it. */
export function loadGates(ctx: Ctx, projectId: string) {
  const g = loadGraph(ctx, projectId);
  const links = buildLinks(ctx, g.project.id, g);
  const reqPieces = requirementPieces(ctx);
  const items = gateItems(g, links, reqPieces);
  // a requirement decided before it had a story: its stories say so, so the decision is not lost without a word
  const reqHash = new Map(links.requirements.map((r) => [r.id, textHash(reqPieces(r))]));
  return { ctx, project: g.project, items, reqHash, place: placer(computePlan(g)), hashes: new Map(items.map((i) => [i.id, i.hash])) };
}
export type GateSource = ReturnType<typeof loadGates>;

export function buildGates(src: GateSource, today: string): GatesReport {
  const { ctx, project, items, reqHash, place } = src;
  const types = gateTypes(ctx.db, project.id);
  const decided = decisions(ctx.db, project.id);

  // a switched-off type is worked out too, only to say how many confirmed items that hides
  const all: GateRow[] = [];
  for (const t of types) {
    for (const item of items) {
      const hits: GateHit[] = detect(item.pieces, GATE_RULES[t.id]);
      if (t.id === 'vendor') {
        for (const r of item.reqs) if (r.group === 'third-party') hits.push({ itemId: r.id, field: 'group', quote: `${r.id} is an obligation on another party.`, marks: [] });
      }
      const d = decided.get(flagKey(item.id, t.id));
      const holds = !!d && d.textHash === item.hash;
      // nothing to ask about: no words and no decision, or a dismissal whose words have gone
      if (!hits.length && (!d || (!holds && d.state === 'dismissed'))) continue;
      const at = place(item);
      const requestBy = at.sprint ? subtractBusinessDays(at.sprint.start, t.leadDays) : undefined;
      const earlier = item.kind === 'story' && !d ? item.reqs.map((r) => decided.get(flagKey(r.id, t.id))).find((x) => x && x.textHash === reqHash.get(x.itemId)) : undefined;
      const note = d && !holds
        ? `The text changed after this was decided. Check it again. It was ${d.state} ${on(d)}${d.reason ? `: "${d.reason}"` : ''}.${hits.length ? '' : ' None of the review words are in the text now.'}`
        : earlier ? `${earlier.itemId} was ${earlier.state} for this review ${on(earlier)}, before it had a story. Check it for this story.` : undefined;
      all.push({
        typeId: t.id, itemId: item.id, kind: item.kind, title: item.title, requirements: item.reqs.map((r) => r.id), hits,
        state: holds ? d.state : 'suggested', origin: d?.origin ?? 'rules', textHash: item.hash,
        ...(holds ? { ...(d.reason ? { reason: d.reason } : {}), decidedRole: d.role, decidedAt: d.at } : {}),
        ...(note ? { note } : {}), ...(d && !holds ? { changed: true, was: d.state } : {}),
        ...at, ...(requestBy ? { requestBy } : {}), timing: timing(requestBy, today), leadConfirmed: t.leadConfirmed,
      });
    }
  }
  const rows = all.filter((r) => typeOf(types, r.typeId)!.enabled);
  const hidden = types.filter((t) => !t.enabled).map((t): GateHidden => {
    const mine = all.filter((r) => r.typeId === t.id);
    return { typeId: t.id, typeName: t.name, confirmed: mine.filter((r) => r.state === 'confirmed').length, recheck: mine.filter((r) => r.was === 'confirmed').length };
  });
  const order = new Map(items.map((i, n) => [i.id, n]));
  const typeOrder = new Map(types.map((t, n) => [t.id, n]));
  rows.sort((a, b) => typeOrder.get(a.typeId)! - typeOrder.get(b.typeId)! || (a.sprint?.number ?? 1e9) - (b.sprint?.number ?? 1e9) || order.get(a.itemId)! - order.get(b.itemId)!);
  const lines = gateLines(types, rows);
  return {
    projectKey: project.key, projectName: project.name, today, types, rows, lines, counts: gateCounts(types, rows, lines, hidden), hidden,
    items: items.map((i) => ({ id: i.id, title: i.title, kind: i.kind })),
    notes: [
      GATE_ASSUMPTION,
      `Lead time is counted back in working days: Monday to Friday, less ${HOLIDAY_CALENDAR}. The day the sprint starts is not counted.`,
      'This page does not know whether a request has been sent. Nothing is sent from here.',
    ],
  };
}

export const typeOf = (types: GateType[], id: string) => types.find((t) => t.id === id);
