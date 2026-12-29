// What a person can do with a card. Dealing, flagging and skipping never touch a question. A pick makes the same change as
// POST /questions/:id/answer in routes/core.ts, and undo writes the question back as it was, so the Questions screen, the
// holds, the audit log and Rewind all see two ordinary changes to one question.
import { randomUUID } from 'node:crypto';
import type { Ctx } from '../context.ts';
import type { QuestionData, User } from '../../../shared/types.ts';
import { answerTrace, MAX_NOTE, type ReadingKey } from '../../../shared/quickfire.ts';
import { loadGraph, type Graph } from '../docs/graph.ts';
import { removeItems } from '../graph/removal.ts';
import { basisOf, cardHolds, cardStale, questionKey, raisedBy, readProject, requirementKey, undoRefusal } from './deck.ts';
import { quickfireStore, type CardRow, type Content } from './store.ts';

export class CardProblem extends Error {
  code: 'not-found' | 'conflict' | 'invalid';
  constructor(code: CardProblem['code'], message: string) { super(message); this.code = code; }
}
const GONE = 'That card is no longer in the deck. It was dealt again since you opened it.';
const audit = (ctx: Ctx, projectId: string, u: User, action: string, target: string, detail: string) =>
  ctx.repo.audit({ userId: u.id, userName: u.displayName, projectId, action, target, detail });
const changed = (ctx: Ctx, projectId: string, ids: string[], u: User) => ctx.emit('graph.changed', { projectId, ids, by: u.displayName });
export const newCard = (g: Graph, key: string, content: Content, at: string): CardRow => ({ id: randomUUID(), key, state: 'ready', content, basis: basisOf(g, content.questionId, content.requirementIds), dealtAt: at });

/** Deals from the rules. Picked, flagged, skipped and model cards that still match the project are left alone. */
export function dealRules(ctx: Ctx, projectId: string, u: User): number {
  const g = loadGraph(ctx, projectId); const store = quickfireStore(ctx.db, projectId); const at = new Date().toISOString();
  const read = readProject(g);
  const wanted: [string, Content][] = [
    ...read.questions.flatMap(({ q, verdict }): [string, Content][] => ('draft' in verdict
      ? [[questionKey(q.id), { ...verdict.draft, questionId: q.id, question: q.data?.question ?? q.title, why: q.data?.why ?? '', requirementIds: raisedBy(g, q.id).map((r) => r.id), origin: 'rules' }]] : [])),
    ...read.requirements.map((d): [string, Content] => {
      const { key: _key, ...content } = d;
      return [requirementKey(d), { ...content, origin: 'rules' }];
    }),
  ];
  let dealt = 0;
  ctx.repo.transaction(() => {
    const keep = new Set<string>();
    for (const r of store.list()) {
      const stale = cardStale(g, r);
      if (!stale || (r.state === 'flagged' && r.flag)) keep.add(r.key); else store.remove(r.id);
    }
    for (const [key, content] of wanted) if (!keep.has(key)) { store.put(newCard(g, key, content, at)); dealt++; }
    store.markDealt(at);
    audit(ctx, projectId, u, 'quickfire.deal', 'deck', `Quick-fire cards dealt from the rules: ${dealt} new. No question was changed.`);
  });
  return dealt;
}

function find(ctx: Ctx, projectId: string, id: string): CardRow {
  const r = quickfireStore(ctx.db, projectId).list().find((c) => c.id === id);
  if (!r) throw new CardProblem('not-found', GONE);
  return r;
}

export function pick(ctx: Ctx, projectId: string, id: string, reading: ReadingKey, u: User): void {
  const c = find(ctx, projectId, id);
  if (c.state === 'picked') throw new CardProblem('conflict', 'This card is already settled. Undo it first to pick again.');
  const g = loadGraph(ctx, projectId); const stale = cardStale(g, c);
  if (stale) throw new CardProblem('conflict', `${stale} Nothing was recorded. Deal the cards again.`);
  const { repo } = ctx; const { content } = c; const r = content.readings[reading]; const at = new Date().toISOString();
  const answer = `${r.answer} ${answerTrace(!!content.example)}`;
  const done = { answer, answeredBy: u.displayName, answeredAt: at };
  let ids: string[] = [];
  repo.transaction(() => {
    const store = quickfireStore(ctx.db, projectId); const base = { reading, byId: u.id, by: u.displayName, byRole: u.role, at };
    if (content.questionId) {
      const q = repo.node<QuestionData>(projectId, content.questionId)!;
      const held = cardHolds(g).of.get(q.id) ?? [];
      const n = repo.updateNode<QuestionData>(projectId, q.id, { data: { ...q.data, ...done }, assumption: false }, u.displayName, { human: true });
      store.put({ ...c, state: 'picked', flag: undefined, pick: { ...base, questionId: q.id, added: false, before: { data: q.data, assumption: q.assumption }, rev: n.rev, createdAt: n.createdAt, held } });
      ids = [q.id];
    } else {
      const reqs = content.requirementIds;
      const q = repo.createNode<QuestionData>(projectId, {
        kind: 'question', title: content.question.slice(0, 200), stage: 'quality', origin: 'human', confidence: 'high', assumption: false,
        data: { question: content.question, addressedTo: '', why: content.why, blocking: false, ...done },
        citations: [...new Map(reqs.flatMap((rid) => g.get(rid)?.citations ?? []).map((s) => [s.sentenceId, s])).values()],
      }, u.displayName);
      for (const rid of reqs) repo.addEdge(projectId, rid, q.id, 'raises');
      audit(ctx, projectId, u, 'node.create', q.id, `question from a Quick-fire card about ${reqs.join(', ')} (${content.question.length} characters)`);
      store.put({ ...c, state: 'picked', flag: undefined, pick: { ...base, questionId: q.id, added: true, rev: q.rev, createdAt: q.createdAt, held: [] } });
      ids = [q.id, ...reqs];
    }
    // the audit log records the answer's length, never its words, as the Questions screen does
    audit(ctx, projectId, u, 'question.answer', ids[0], `Answer picked on Quick-fire cards (${answer.length} characters).`);
  });
  changed(ctx, projectId, ids, u);
}

export function undo(ctx: Ctx, projectId: string, id: string, u: User): void {
  const c = find(ctx, projectId, id); const p = c.pick;
  if (c.state !== 'picked' || !p) throw new CardProblem('conflict', 'This card is not settled, so there is nothing to undo.');
  const { repo } = ctx;
  const no = undoRefusal(repo.node<QuestionData>(projectId, p.questionId), p);
  if (no) throw new CardProblem('conflict', no);
  repo.transaction(() => {
    const store = quickfireStore(ctx.db, projectId);
    let basis = c.basis;
    if (p.before) {
      const n = repo.updateNode<QuestionData>(projectId, p.questionId, { data: p.before.data, assumption: p.before.assumption }, u.displayName, { human: true });
      basis = { ...basis, question: { id: n.id, rev: n.rev, createdAt: n.createdAt } };
      audit(ctx, projectId, u, 'question.reopen', p.questionId, `The answer picked on Quick-fire cards was taken back. The question is ${p.before.data.answer ? 'an assumption to confirm' : 'open'} again.`);
    } else {
      removeItems(repo, ctx.db, projectId, p.questionId, { reason: 'Undone on Quick-fire cards' }, u.displayName);
      audit(ctx, projectId, u, 'node.remove', p.questionId, 'The question a Quick-fire card had added was removed by Undo.');
    }
    store.put({ ...c, state: 'ready', pick: undefined, basis });
  });
  changed(ctx, projectId, [p.questionId, ...(p.added ? c.content.requirementIds : [])], u);
}

/** Flag, skip or put back: only the card changes. */
export function mark(ctx: Ctx, projectId: string, id: string, state: 'flagged' | 'skipped' | 'ready', u: User, note?: string): void {
  const c = find(ctx, projectId, id);
  if (c.state === 'picked') throw new CardProblem('conflict', 'This card is already settled. Undo it first.');
  const text = note?.replace(/\s+/g, ' ').trim();
  if (text && text.length > MAX_NOTE) throw new CardProblem('invalid', `That note is ${text.length} characters long. Shorten it to ${MAX_NOTE} or fewer.`);
  ctx.repo.transaction(() => {
    quickfireStore(ctx.db, projectId).put({ ...c, state, flag: state === 'flagged' ? { byId: u.id, by: u.displayName, byRole: u.role, at: new Date().toISOString(), ...(text ? { note: text } : {}) } : undefined });
    if (state === 'flagged') audit(ctx, projectId, u, 'quickfire.flag', c.content.questionId ?? c.content.requirementIds[0], `Flagged for discussion on Quick-fire cards${text ? `, with a note (${text.length} characters)` : ''}. The question was not changed.`);
  });
}
