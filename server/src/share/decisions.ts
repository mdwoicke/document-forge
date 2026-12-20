// Decisions pack: requirements that disagree (open conflicts) or seem to say the same thing twice (duplicates), each
// needing a ruling. The two statements are offered as options A and B with where each comes from; the recipient
// ticks A, B or Neither and writes the ruling. Addressed to the role that owns the question the conflict raised,
// when there is one, otherwise to the document's author. Found as the gap analysis finds them.
import type { GraphEdge, GraphNode, QuestionData, RequirementData } from '../../../shared/types.ts';
import type { PackHeader, PackItem } from '../../../shared/share.ts';
import type { Graph } from '../docs/graph.ts';
import type { DocBuilder } from '../docs/builder.ts';
import { plural } from '../docs/builder.ts';
import { unresolvedRequirements } from '../docs/signals.ts';
import { traceability } from '../docs/renderers/gap-analysis.ts';
import { AUTHOR_LABEL, Candidates, type Candidate, type PackSpec, header, plain, questionRole, replyTable, requirementLine, whatNext } from './common.ts';

export const DECISION_CHOICES = ['A', 'B', 'Neither'];
const natural = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** The reference of a pair: the two requirement ids in natural order, joined by "/": "REQ-011/REQ-105". */
export function pairRef(a: string, b: string): string {
  return [a, b].sort(natural.compare).join('/');
}

interface Pair { e: GraphEdge; kind: 'conflict' | 'duplicate'; a: GraphNode<RequirementData>; b: GraphNode<RequirementData>; question?: GraphNode<QuestionData> }

/** Open conflicts and duplicates (a business requirement and its detailing requirement are not duplicates). */
export function decisionPairs(g: Graph): Pair[] {
  const unresolved = unresolvedRequirements(g);
  const req = (id: string) => { const n = g.get<RequirementData>(id); return n?.kind === 'requirement' ? n : undefined; };
  const shared = (a: string, b: string) => g.out<QuestionData>(a, 'raises').find((q) => q.kind === 'question' && g.out(b, 'raises').some((x) => x.id === q.id));
  const out: Pair[] = [];
  const seen = new Set<string>();
  const push = (p: Pair) => { const r = pairRef(p.a.id, p.b.id); if (seen.has(r)) return; seen.add(r); out.push(p); };
  for (const e of g.edges.filter((x) => x.type === 'conflicts')) {
    const open = unresolved.get(e.from)?.conflicts.find((c) => c.other === e.to);
    const a = req(e.from), b = req(e.to);
    if (!open || !a || !b) continue;
    const [x, y] = natural.compare(a.id, b.id) <= 0 ? [a, b] : [b, a];
    push({ e, kind: 'conflict', a: x, b: y, question: (open.question ? g.get<QuestionData>(open.question) : undefined) ?? shared(a.id, b.id) });
  }
  const tr = traceability(g);
  const detailOf = new Map(tr.detailing.map((d) => [d.r.id, new Set(d.parents)]));
  const isDetailPair = (a: GraphNode<RequirementData>, c: GraphNode<RequirementData>) =>
    !!(detailOf.get(a.id)?.has(c.data?.sourceRef ?? '') || detailOf.get(c.id)?.has(a.data?.sourceRef ?? ''));
  for (const e of g.edges.filter((x) => x.type === 'duplicates')) {
    const a = req(e.from), b = req(e.to);
    if (!a || !b || isDetailPair(a, b)) continue;
    if (a.data?.priority === 'wont' && b.data?.priority === 'wont') continue;
    const [x, y] = natural.compare(a.id, b.id) <= 0 ? [a, b] : [b, a];
    push({ e, kind: 'duplicate', a: x, b: y, question: shared(a.id, b.id) });
  }
  return out;
}

function promptOf(p: Pair): string {
  const why = plain(p.e.note ?? '');
  return p.kind === 'conflict'
    ? `${p.a.id} and ${p.b.id} say different things and cannot both be built as written.${why ? ` ${why}` : ''}`
    : `${p.a.id} and ${p.b.id} appear to say the same thing.${why ? ` ${why}` : ''}`;
}

export function decisionItem(g: Graph, p: Pair): PackItem {
  return {
    ref: pairRef(p.a.id, p.b.id), itemKind: 'decision', nodeIds: [p.a.id, p.b.id], revs: [p.a.rev, p.b.rev], prompt: promptOf(p),
    options: [{ label: 'A', text: requirementLine(g, p.a, 400) }, { label: 'B', text: requirementLine(g, p.b, 400) }],
  };
}

export function decisionCandidates(g: Graph): Candidate[] {
  const c = new Candidates();
  for (const p of decisionPairs(g)) {
    if (p.question) c.add('role', questionRole(p.question), decisionItem(g, p), p.kind === 'conflict');
    else c.add('author', AUTHOR_LABEL, decisionItem(g, p), p.kind === 'conflict');
  }
  return c.list();
}

export function decisionRow(g: Graph, item: PackItem): { cells: string[]; conflict: boolean } {
  const pair = decisionPairs(g).find((p) => pairRef(p.a.id, p.b.id) === item.ref);
  if (!pair) return { cells: [item.ref, item.prompt, item.options?.[0]?.text ?? '', item.options?.[1]?.text ?? '', '', ''], conflict: /different things/.test(item.prompt) };
  const fresh = decisionItem(g, pair);
  const ask = pair.kind === 'conflict' ? `${fresh.prompt} Which one is right?` : `${fresh.prompt} Keep one wording, or say why both are needed.`;
  return { cells: [fresh.ref, ask, fresh.options![0].text, fresh.options![1].text, '', ''], conflict: pair.kind === 'conflict' };
}

/** The decisions reply table (used by the decisions and combined packs). */
export function decisionsTable(b: DocBuilder, rows: string[][]): void {
  replyTable(b, 'decisions', ['Ref', 'What needs a ruling', 'Option A', 'Option B', 'Your choice', 'Your ruling'], rows,
    { refColumn: 0, answerColumns: [5], choiceColumn: 4, choices: DECISION_CHOICES }, { wide: true, sheet: 'Decisions' });
}

export function renderDecisions(b: DocBuilder, g: Graph, spec: PackSpec, items: PackItem[]): PackHeader {
  const rows = items.map((i) => decisionRow(g, i));
  const conflicts = rows.filter((r) => r.conflict).length;
  const dups = rows.length - conflicts;
  b.h('intro', 1, 'The decisions');
  b.p('intro', `The requirements contain ${plural(items.length, 'pair')} of statements that need a ruling: ${conflicts} where the two say different things${dups ? ` and ${dups} where they appear to say the same thing` : ''}. For each pair, tick A or B to keep that statement as written, or Neither, and write the ruling in the last column (for example the right rule, or why both are needed). The reference in the first column names the two requirements.`);
  decisionsTable(b, rows.map((r) => r.cells));
  whatNext(b, spec, 'The statement you choose is kept, the other is reworded or withdrawn, and the work built on them is checked again.');
  return header(spec, `Decisions for the ${spec.audienceLabel}`,
    `Please rule on the ${plural(items.length, 'pair')} of requirements below${conflicts ? `; ${conflicts} of them disagree and block work until settled` : ''}.`,
    'tick A, B or Neither for each pair, and write your ruling', [{ label: 'Decisions', value: String(items.length) }, { label: 'Conflicts', value: String(conflicts) }]);
}
