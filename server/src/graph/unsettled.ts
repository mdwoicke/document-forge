// What a requirement's passing tests cannot yet prove, derived at read time and never stored or sent to a model:
//  - unsettled: the requirement is in a conflict no answered question settles, or a question it raised is still
//    open, or a blocking question it raised was accepted as an assumption with no value stated;
//  - group: a stated assumption ("It is assumed that ...") or an obligation on someone other than the system
//    (a partner, another team): tests cannot prove these, so they sit apart from must-have coverage.
import type { GraphEdge, GraphNode, QuestionData, RequirementData } from '../../../shared/types.ts';
import { assumedValue, questionState } from '../docs/signals.ts';

export interface Unsettled {
  /** Questions behind the doubt: open (any), or blocking and accepted with no value stated. */
  questions: string[];
  /** Requirements on the other side of an unsettled conflict. */
  conflicts: string[];
  /** One short phrase for a person: "Q-25 open", "conflicts with REQ-068". */
  why: string;
}

/** The system itself, as requirements name their actor: anything else doing the work is an outside party. */
const SYSTEM_ACTOR = /\b(system|solution|application|platform|hub|service|eis|engine|software|tool|feed|interface|portal)\b/i;

export type RequirementGroup = 'assumption' | 'third-party';

export function requirementGroup(r: GraphNode<RequirementData>): RequirementGroup | undefined {
  const d = r.data ?? ({} as RequirementData);
  const text = d.statement ?? r.title ?? '';
  if (d.type === 'assumption' || /^\s*it is assumed that\b/i.test(text)) return 'assumption';
  if (d.type === 'constraint') {
    const actor = (d.actor ?? '').trim() || (/^\s*(?:the\s+)?([A-Z][\w-]*(?:\s+[A-Z0-9][\w-]*){0,4})\s+(?:must|shall|will)\b/.exec(text)?.[1] ?? '');
    // An obligation is something the party must do ("must build", "must issue"), not a state ("shall be", "shall remain").
    const acts = /\b(?:must|shall|will)\s+(?!(?:not|be|remain|continue|run|only|exceed|stay|keep)\b)[a-z]+/i.test(text);
    if (actor && acts && !SYSTEM_ACTOR.test(actor)) return 'third-party';
  }
  return undefined;
}

export const GROUP_LABEL: Record<RequirementGroup, string> = {
  assumption: 'Stated assumptions',
  'third-party': 'Obligations on other parties',
};

const settled = (q: GraphNode<QuestionData>) => {
  const st = questionState(q);
  return st === 'answered' || (st === 'assumed' && (!q.data?.blocking || !!assumedValue(q)));
};

/** Requirement id -> what keeps its passes unconfirmed. Only requirements with something unsettled are in the map. */
export function unsettledRequirements(nodes: GraphNode[], edges: GraphEdge[]): Map<string, Unsettled> {
  const byId = new Map(nodes.filter((n) => n.status !== 'retired').map((n) => [n.id, n]));
  const out = new Map<string, Unsettled>();
  const get = (id: string) => out.get(id) ?? out.set(id, { questions: [], conflicts: [], why: '' }).get(id)!;
  const raised = new Map<string, GraphNode<QuestionData>[]>();
  for (const e of edges) {
    if (e.type !== 'raises' || byId.get(e.from)?.kind !== 'requirement') continue;
    const q = byId.get(e.to);
    if (q?.kind !== 'question') continue;
    (raised.get(e.from) ?? raised.set(e.from, []).get(e.from)!).push(q as GraphNode<QuestionData>);
  }
  for (const [reqId, qs] of raised) for (const q of qs) if (!settled(q) && !get(reqId).questions.includes(q.id)) get(reqId).questions.push(q.id);
  for (const e of edges) {
    if (e.type !== 'conflicts' || byId.get(e.from)?.kind !== 'requirement' || byId.get(e.to)?.kind !== 'requirement') continue;
    const shared = (raised.get(e.from) ?? []).filter((q) => (raised.get(e.to) ?? []).some((x) => x.id === q.id));
    if (shared.some(settled)) continue;
    if (!get(e.from).conflicts.includes(e.to)) get(e.from).conflicts.push(e.to);
    if (!get(e.to).conflicts.includes(e.from)) get(e.to).conflicts.push(e.from);
  }
  const num = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });
  for (const [id, u] of out) {
    if (!u.questions.length && !u.conflicts.length) { out.delete(id); continue; }
    u.questions.sort(num); u.conflicts.sort(num);
    const parts: string[] = [];
    if (u.questions.length) parts.push(u.questions.join(', '));
    if (u.conflicts.length) parts.push(`conflicts with ${u.conflicts.join(', ')}`);
    u.why = parts.join('; ');
  }
  return out;
}
