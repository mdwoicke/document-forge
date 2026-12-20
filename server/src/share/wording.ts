// Wording pack: requirements the quality review scored low (below 60, the gap analysis's "low score") that carry a
// proposed rewrite, for the document's author. Current wording, proposed wording, why, tick Accept or Correct, and a
// space for the right wording. The proposed rewrite is the one recorded with the quality review (bracketed blanks
// such as "[N] hours" are left for the author to fill).
import type { GraphNode, RequirementData } from '../../../shared/types.ts';
import type { PackHeader, PackItem } from '../../../shared/share.ts';
import type { Graph } from '../docs/graph.ts';
import type { DocBuilder } from '../docs/builder.ts';
import { plural } from '../docs/builder.ts';
import { sourceIdText } from '../docs/signals.ts';
import { AUTHOR_LABEL, Candidates, type Candidate, type PackSpec, clip, header, plain, replyTable, whatNext } from './common.ts';

/** Same threshold as the gap analysis (LOW_SCORE in docs/renderers/gap-analysis.ts, not exported there). */
export const LOW_SCORE = 60;
export const WORDING_CHOICES = ['Accept', 'Correct'];

type Issue = NonNullable<RequirementData['quality']>['issues'][number];

/** The proposed rewrite of a low-scored requirement and the findings behind it, or undefined. */
export function proposal(r: GraphNode<RequirementData>): { text: string; why: Issue[] } | undefined {
  const q = r.data?.quality;
  if (!q || r.data?.priority === 'wont' || (q.overall ?? 100) >= LOW_SCORE) return undefined;
  const issues = (q.issues ?? []).filter((i) => i.dimension !== 'conflict' && i.dimension !== 'duplicate');
  const weakest = issues.filter((i) => i.suggestion?.trim()).sort((a, b) => (q[a.dimension as 'ambiguity'] ?? 100) - (q[b.dimension as 'ambiguity'] ?? 100))[0];
  if (!weakest) return undefined;
  return { text: weakest.suggestion!.trim(), why: issues };
}

export function wordingItem(r: GraphNode<RequirementData>): PackItem {
  return { ref: r.id, itemKind: 'wording', nodeIds: [r.id], revs: [r.rev], prompt: plain(proposal(r)?.text ?? '') };
}

export function wordingCandidates(g: Graph): Candidate[] {
  const c = new Candidates();
  for (const r of g.kind<RequirementData>('requirement')) if (proposal(r)) c.add('author', AUTHOR_LABEL, wordingItem(r), false);
  return c.list();
}

const DIM: Record<string, string> = { ambiguity: 'Unclear', testability: 'Hard to test', completeness: 'Incomplete' };

function row(g: Graph, item: PackItem): string[] {
  const r = g.get<RequirementData>(item.ref);
  if (!r || r.kind !== 'requirement') return [item.ref, '', item.prompt, '', '', ''];
  const p = proposal(r);
  const src = sourceIdText(g, r);
  const current = `${clip(plain(r.data?.statement ?? r.title), 500)}${src === 'No source id' ? '' : ` (${plain(src)})`}`;
  const why = (p?.why ?? []).slice(0, 3).map((i) => `${DIM[i.dimension] ?? i.dimension}: ${clip(plain(i.note), 200)}`).join(' ');
  return [r.id, current, plain(p?.text ?? item.prompt), why || 'The wording can be read more than one way.', '', ''];
}

export function renderWording(b: DocBuilder, g: Graph, spec: PackSpec, items: PackItem[]): PackHeader {
  b.h('intro', 1, 'The wording');
  b.p('intro', `A review of the requirements found ${plural(items.length, 'requirement')} whose wording is unclear, incomplete or hard to test, and proposes a rewrite for each. Gaps the rewrite cannot fill are shown in square brackets, for example [N] hours. For each one, tick Accept to use the proposed wording, or tick Correct and write the right wording in the last column.`);
  replyTable(b, 'wording', ['Ref', 'Current wording', 'Proposed wording', 'Why it needs attention', 'Accept or correct', 'The right wording'], items.map((i) => row(g, i)),
    { refColumn: 0, answerColumns: [5], choiceColumn: 4, choices: WORDING_CHOICES }, { wide: true, sheet: 'Wording' });
  whatNext(b, spec, 'The agreed wording replaces the current wording, and the tests and documents built from it are checked again.');
  return header(spec, `Requirement wording for the ${spec.audienceLabel} to confirm`,
    `Please accept or correct the proposed wording of ${plural(items.length, 'requirement')} in ${spec.projectName}, filling in any gaps shown in square brackets.`,
    'tick Accept or Correct for each requirement, and write the right wording where needed', [{ label: 'Requirements', value: String(items.length) }]);
}
