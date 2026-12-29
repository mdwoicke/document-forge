// The deck as it stands: the dealt cards read against the project now. Reading writes nothing: whether a card is out of
// date, what it holds up and what an answer released are worked out here every time, the last two from the holds rule.
import type { Ctx } from '../context.ts';
import type { GraphNode, QuestionData, RequirementData } from '../../../shared/types.ts';
import { NOT_SUITED, type CardState, type DealJob, type HeldStory, type NotSuited, type QuickCard, type QuickDeck, type Released } from '../../../shared/quickfire.ts';
import { byNodeId, loadGraph, stories, type Graph } from '../docs/graph.ts';
import { questionState, signalFor } from '../docs/signals.ts';
import { questionRole } from '../home/home.ts';
import { readQuestion, readRequirements, type ReqDraft, type RuleReq, type Verdict } from './rules.ts';
import { quickfireStore, type Basis, type CardRow, type PickRow } from './store.ts';

type Question = GraphNode<QuestionData>;
const wordsOf = (q: Question) => q.data?.question ?? q.title;
const same = (a: string, b: string) => a.replace(/\W+/g, ' ').trim().toLowerCase() === b.replace(/\W+/g, ' ').trim().toLowerCase();

export const ruleReq = (r: GraphNode<RequirementData>): RuleReq => ({
  id: r.id, statement: r.data?.statement ?? r.title,
  // only what makes it ambiguous: a missing owner or error path is not a choice between two readings
  notes: (r.data?.quality?.issues ?? []).filter((i) => i.dimension === 'ambiguity').map((i) => i.note),
});
export const raisedBy = (g: Graph, qid: string) => g.in<RequirementData>(qid, 'raises').filter((n) => n.kind === 'requirement');
/** Open, or accepted as an assumption: neither is settled, as on the Questions screen. */
export const unsettled = (g: Graph) => g.kind<QuestionData>('question').filter((q) => questionState(q) !== 'answered');

export interface Reading { questions: { q: Question; verdict: Verdict }[]; requirements: ReqDraft[] }
/** What the rules make of the project now. */
export function readProject(g: Graph): Reading {
  const asked = (d: ReqDraft) => d.requirementIds.some((id) => g.out<QuestionData>(id, 'raises').some((q) => q.kind === 'question' && same(wordsOf(q), d.question)));
  return {
    questions: unsettled(g).map((q) => ({ q, verdict: readQuestion(wordsOf(q), raisedBy(g, q.id).map(ruleReq)) })),
    // a requirement ruled out of the project needs no card
    requirements: readRequirements(g.kind<RequirementData>('requirement').filter((r) => r.data?.priority !== 'wont').map(ruleReq)).filter((d) => !asked(d)),
  };
}
export const questionKey = (id: string) => `q:${id}`;
export const requirementKey = (d: ReqDraft) => `r:${d.key}`;

export const basisOf = (g: Graph, questionId: string | undefined, requirementIds: string[]): Basis => {
  const q = questionId ? g.get<QuestionData>(questionId) : undefined;
  return {
    ...(q ? { question: { id: q.id, rev: q.rev, createdAt: q.createdAt } } : {}),
    requirements: requirementIds.map((id) => ({ id, statement: g.get<RequirementData>(id)?.data?.statement ?? '' })),
  };
};

/** Why a card no longer matches the project, or undefined while it does. */
export function staleReason(g: Graph, basis: Basis): string | undefined {
  if (basis.question) {
    const q = g.get<QuestionData>(basis.question.id); const id = basis.question.id;
    if (!q || q.kind !== 'question') return `${id} was removed.`;
    if (q.createdAt !== basis.question.createdAt) return `${id} is a different question now.`;
    if (questionState(q) === 'answered') return `${id} was answered outside this deck.`;
    if (q.rev !== basis.question.rev) return `${id} changed after this card was dealt.`;
  }
  for (const r of basis.requirements) {
    const now = g.get<RequirementData>(r.id);
    if (!now) return `${r.id} was removed.`;
    if ((now.data?.statement ?? '') !== r.statement) return `The wording of ${r.id} changed after this card was dealt.`;
  }
  return undefined;
}
/** The same for a card in any state. A pick is out of date when its question is open again or gone: the card can be dealt anew. */
export function cardStale(g: Graph, r: CardRow): string | undefined {
  if (r.state !== 'picked') return staleReason(g, r.basis);
  const q = r.pick && g.get<QuestionData>(r.pick.questionId);
  if (!q) return `${r.pick?.questionId ?? 'The question'} was removed after it was picked.`;
  return questionState(q) === 'answered' ? undefined : `${q.id} was opened again after it was picked.`;
}
/** Why taking this pick back would overwrite someone's work, or undefined when it is safe. */
export function undoRefusal(q: Question | undefined, p: PickRow): string | undefined {
  if (!q || q.status === 'retired') return `${p.questionId} was removed after this was picked, so there is nothing to undo.`;
  if (q.rev !== p.rev || q.createdAt !== p.createdAt) return `${p.questionId} was changed after this was picked. Undo would overwrite that change, so change it on the Questions screen instead.`;
  return undefined;
}

export interface CardHolds { byStory: Record<string, string[]>; of: Map<string, HeldStory[]> }
/**
 * The stories each question holds up, by the planner's own rule (signalFor), as holds/holds.ts reads it. That file also works
 * out the plan, the long poles and the trace links, which no card shows and which take seconds on a large project, and a pick
 * has to answer at once. routes.test.ts holds the two equal.
 */
export function cardHolds(g: Graph): CardHolds {
  const byStory: CardHolds['byStory'] = {}; const of: CardHolds['of'] = new Map();
  for (const s of stories(g)) {
    const ids = (signalFor(g, s.id)?.questions ?? []).map((q) => q.id);
    if (!ids.length) continue;
    byStory[s.id] = ids;
    for (const q of ids) (of.get(q) ?? of.set(q, []).get(q)!).push({ id: s.id, title: s.title, points: s.data?.estimate?.points ?? 0 });
  }
  return { byStory, of };
}

const sum = (list: HeldStory[]) => list.reduce((n, s) => n + s.points, 0);
/** What an answer set free: the stories it held that no question holds any more. */
function released(p: PickRow, holds: CardHolds): Released {
  const still = p.held.filter((s) => holds.byStory[s.id]?.length);
  const free = p.held.filter((s) => !holds.byStory[s.id]?.length);
  return { stories: free.length, points: sum(free), stillHeld: still.length, stillHeldBy: [...new Set(still.flatMap((s) => holds.byStory[s.id]))].sort((a, b) => byNodeId({ id: a }, { id: b })) };
}

export interface DeckExtras { userId: string; model: { available: boolean; label?: string }; job?: DealJob }
/** The questions a model deal would read: unsettled, and without a card that already has a worked example. */
export function forModel(g: Graph, rows: CardRow[]): Question[] {
  const done = new Set(rows.filter((c) => c.content.questionId && (c.state === 'picked' || c.state === 'flagged' || c.content.example) && !cardStale(g, c)).map((c) => c.content.questionId));
  return unsettled(g).filter((q) => !done.has(q.id));
}

export function buildDeck(ctx: Ctx, projectId: string, x: DeckExtras): QuickDeck {
  const g = loadGraph(ctx, projectId);
  const holds = cardHolds(g);
  const store = quickfireStore(ctx.db, projectId);
  const rows = store.list(); const read = readProject(g); const dealtAt = store.dealtAt();
  const open = new Set(unsettled(g).map((q) => q.id));
  const docName = new Map(ctx.repo.listDocs(projectId).map((d) => [d.id, d.name] as const));

  const cards = rows.map((r): QuickCard & { born: string } => {
    const c = r.content; const q = c.questionId ? g.get<QuestionData>(c.questionId) : undefined;
    const reqs = c.requirementIds.map((id) => g.get<RequirementData>(id)).filter((n): n is GraphNode<RequirementData> => !!n);
    const stale = cardStale(g, r);
    // a flag is somebody's note: it stays on the list for the meeting, with the reason beside it
    const state: CardState = stale && r.state !== 'flagged' ? 'stale' : r.state;
    const cited = [...new Set([...(q?.citations ?? []), ...reqs.flatMap((n) => n.citations)].map((s) => s.sentenceId))];
    return {
      id: r.id, origin: c.origin, ...(c.model ? { model: c.model } : {}), ...(c.questionId ? { questionId: c.questionId } : {}), question: q ? wordsOf(q) : c.question,
      requirements: reqs.map((n) => ({ id: n.id, statement: n.data?.statement ?? n.title })),
      sources: cited.flatMap((id) => { const s = g.sources.sentence(id); return s ? [{ sentenceId: id, text: s.text, doc: docName.get(s.docId) ?? '', section: s.sectionPath.at(-1) ?? '' }] : []; }).slice(0, 6),
      prompt: c.prompt, ...(c.example ? { example: c.example } : {}), ...(c.exampleNote ? { exampleNote: c.exampleNote } : {}), readings: c.readings,
      blocking: !!q?.data?.blocking, assumed: !!q && questionState(q) === 'assumed', role: q ? questionRole(q) : '', holds: (c.questionId && holds.of.get(c.questionId)) || [],
      alsoAsked: c.questionId ? [] : [...new Set(reqs.flatMap((n) => g.out(n.id, 'raises').map((o) => o.id)))].filter((id) => open.has(id)).sort((a, b) => byNodeId({ id: a }, { id: b })),
      state, ...(stale ? { staleReason: stale } : {}),
      ...(r.pick ? { pick: pickView(ctx, projectId, r.pick, holds, x.userId) } : {}),
      ...(r.flag ? { flag: { by: r.flag.by, byRole: r.flag.byRole, at: r.flag.at, ...(r.flag.note ? { note: r.flag.note } : {}) } } : {}),
      dealtAt: r.dealtAt, born: q?.createdAt ?? '',
    };
  });
  const rank: Record<CardState, number> = { ready: 0, flagged: 1, skipped: 2, picked: 3, stale: 4 };
  cards.sort((a, b) => rank[a.state] - rank[b.state]
    || (a.state === 'picked' ? b.pick!.at.localeCompare(a.pick!.at) : 0)
    || Number(b.blocking) - Number(a.blocking) || b.holds.length - a.holds.length
    // a question somebody already asked comes before wording nobody has asked about
    || Number(!!b.questionId) - Number(!!a.questionId) || a.born.localeCompare(b.born) || byNodeId({ id: a.questionId ?? a.requirements[0]?.id ?? '' }, { id: b.questionId ?? b.requirements[0]?.id ?? '' }));

  const live = new Set(rows.filter((r) => !cardStale(g, r)).map((r) => r.key));
  const said = new Map(store.refused().map((r) => [r.questionId, r] as const));
  const notSuited = read.questions.flatMap(({ q, verdict }): NotSuited[] => {
    if ('draft' in verdict || live.has(questionKey(q.id))) return [];
    const m = said.get(q.id); const byModel = m && m.rev === q.rev && m.createdAt === q.createdAt ? m.text : undefined;
    return [{ id: q.id, question: wordsOf(q), role: questionRole(q), blocking: !!q.data?.blocking, reason: byModel ? 'model' : verdict.reason, text: byModel ?? NOT_SUITED[verdict.reason].text }];
  });
  const n = (s: CardState) => cards.filter((c) => c.state === s).length;
  const held = new Map<string, HeldStory>();
  for (const c of cards) if (c.state !== 'picked' && c.state !== 'stale') for (const s of c.holds) held.set(s.id, s);
  for (const r of rows) if (r.pick && !cardStale(g, r)) for (const s of r.pick.held) held.set(s.id, s);
  const free = [...held.values()].filter((s) => !holds.byStory[s.id]?.length);
  return {
    projectKey: g.project.key, generatedAt: new Date().toISOString(), dealt: !!dealtAt, ...(dealtAt ? { dealtAt } : {}),
    cards: cards.map(({ born: _born, ...c }) => c), notSuited,
    counts: {
      ready: n('ready'), picked: n('picked'), flagged: n('flagged'), skipped: n('skipped'), stale: n('stale'), dealt: cards.length - n('stale'), unsettled: open.size,
      toDeal: read.questions.filter((r) => 'draft' in r.verdict && !live.has(questionKey(r.q.id))).length + read.requirements.filter((d) => !live.has(requirementKey(d))).length,
    },
    work: { heldStories: held.size, heldPoints: sum([...held.values()]), releasedStories: free.length, releasedPoints: sum(free) },
    model: { ...x.model, questions: forModel(g, rows).length }, ...(x.job ? { job: x.job } : {}),
  };
}

function pickView(ctx: Ctx, projectId: string, p: PickRow, holds: CardHolds, userId: string): NonNullable<QuickCard['pick']> {
  const no = undoRefusal(ctx.repo.node<QuestionData>(projectId, p.questionId), p);
  return { reading: p.reading, by: p.by, byRole: p.byRole, at: p.at, mine: p.byId === userId, questionId: p.questionId, added: p.added, released: released(p, holds), ...(no ? { noUndo: no } : {}) };
}

/** Cards that can be picked now, for the button on the Questions screen. */
export function countReady(ctx: Ctx, projectId: string): { ready: number; dealt: boolean } {
  const store = quickfireStore(ctx.db, projectId);
  const rows = store.list().filter((r) => r.state === 'ready');
  const g = rows.length ? loadGraph(ctx, projectId) : undefined;
  return { ready: g ? rows.filter((r) => !cardStale(g, r)).length : 0, dealt: !!store.dealtAt() };
}
