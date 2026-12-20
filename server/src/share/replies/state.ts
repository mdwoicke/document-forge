// How each pack item stands now, against the graph: still open, settled since the pack was made, reworded since, or
// removed. Worked out on every read and again at apply time, never stored.
import type { Repo } from '../../context.ts';
import type { GraphNode, QuestionData, RequirementData } from '../../../../shared/types.ts';
import type { PackItem, ReplyItemState } from '../../../../shared/share.ts';
import { assumedValue, questionState } from '../../docs/signals.ts';

export interface ItemNow { state: ReplyItemState; current?: string; warning?: string; /** questions: an accepted assumption the reply would replace */ assumedNow?: boolean }

const live = (n: GraphNode | undefined) => !!n && n.status !== 'retired';

/** The node as it was at revision `rev` (the history keeps the state before every change). */
function atRev<D>(repo: Repo, projectId: string, n: GraphNode<D>, rev: number | undefined): GraphNode<D> | undefined {
  if (rev === undefined || n.rev === rev) return n;
  return repo.nodeHistory(projectId, n.id).find((h) => h.rev === rev)?.snapshot as GraphNode<D> | undefined;
}

const sameText = (a?: string, b?: string) => (a ?? '').replace(/\s+/g, ' ').trim() === (b ?? '').replace(/\s+/g, ' ').trim();

export function itemNow(repo: Repo, projectId: string, item: PackItem): ItemNow {
  const nodes = item.nodeIds.map((id) => repo.node(projectId, id));
  if (!nodes.length || nodes.some((n) => !live(n))) {
    const gone = item.nodeIds.filter((_, i) => !live(nodes[i]));
    return { state: 'removed', warning: `${gone.join(' and ')} ${gone.length === 1 ? 'was' : 'were'} removed from the project after the pack was made, so this reply cannot be recorded against it.` };
  }
  if (item.itemKind === 'question' || item.itemKind === 'assumption') {
    const q = nodes[0] as GraphNode<QuestionData>;
    if (item.itemKind === 'assumption' && q.kind === 'interface') {
      // a partner pack's interface row: what the team assumes about an exchange with an outside party
      const then = atRev(repo, projectId, q as GraphNode, item.revs[0]);
      const current = item.prompt.slice(item.prompt.indexOf(':') + 1).trim() || undefined;
      if (then && JSON.stringify(then.data) !== JSON.stringify(q.data)) return { state: 'changed', current, warning: `${q.id} was changed after the pack was sent. Check the reply against the interface as it is now.` };
      return { state: 'open', current };
    }
    if (q.kind !== 'question') return { state: 'removed', warning: `${q.id} is no longer a question.` };
    const st = questionState(q);
    const then = atRev(repo, projectId, q, item.revs[0]);
    const reworded = !!then && !sameText((then.data as QuestionData)?.question, q.data.question);
    const unknownThen = !then;
    if (st === 'answered') {
      return { state: 'already-settled', current: q.data.answer, warning: `${q.id} was answered after the pack was made. Recording this reply would replace that answer: tick "Replace the answer on record" to do so.` };
    }
    if (reworded) return { state: 'changed', current: st === 'assumed' ? assumedValue(q) : undefined, warning: `The question was reworded after the pack was sent. Now: "${q.data.question}"`, assumedNow: st === 'assumed' };
    if (item.itemKind === 'question' && st === 'assumed') {
      const v = assumedValue(q);
      const current = v ? `Assumed: ${v}` : 'Accepted as an assumption, no value stated.';
      // already assumed when the pack was made: the pack asked for the real answer, so recording it is the point
      const wasAssumed = !!then && questionState(then as GraphNode<QuestionData>) === 'assumed';
      return wasAssumed ? { state: 'open', current, assumedNow: true }
        : { state: 'open', current, assumedNow: true, warning: `${q.id} was accepted as a working assumption after the pack was made. Recording the reply replaces the assumption with this answer.` };
    }
    if (item.itemKind === 'assumption') {
      const v = assumedValue(q);
      if (st === 'open') return { state: 'open', warning: `${q.id} is no longer accepted as an assumption; it is an open question again.` };
      return { state: 'open', current: v ? `Assumed: ${v}` : 'Accepted as an assumption, no value stated.', assumedNow: true, ...(unknownThen ? {} : {}) };
    }
    return { state: 'open' };
  }
  if (item.itemKind === 'wording') {
    const r = nodes[0] as GraphNode<RequirementData>;
    const then = atRev(repo, projectId, r, item.revs[0]);
    if (then && !sameText((then.data as RequirementData)?.statement, r.data.statement)) {
      return { state: 'changed', current: r.data.statement, warning: 'The requirement was reworded after the pack was sent. Check the reply against the wording on record now.' };
    }
    return { state: 'open', current: r.data.statement };
  }
  // decision: two requirements and the conflict or duplicate link between them
  const [a, b] = nodes as GraphNode<RequirementData>[];
  const linked = repo.edges(projectId, { type: ['conflicts', 'duplicates'] }).some((e) => (e.from === a.id && e.to === b.id) || (e.from === b.id && e.to === a.id));
  if (!linked) return { state: 'already-settled', current: `${a.id} and ${b.id} are no longer marked as a conflict or duplicate.`, warning: 'This was settled in the app after the pack was made.' };
  const changed = nodes.some((n, i) => { const then = atRev(repo, projectId, n as GraphNode<RequirementData>, item.revs[i]); return !!then && !sameText((then.data as RequirementData)?.statement, (n as GraphNode<RequirementData>).data.statement); });
  if (changed) return { state: 'changed', warning: 'One of the two requirements was reworded after the pack was sent.' };
  return { state: 'open' };
}
