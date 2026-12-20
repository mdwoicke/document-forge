// Assumptions pack: one role's working assumptions awaiting confirmation. Only an assumption recorded on the question
// (a person accepted it and said what is assumed) goes out. A model-drafted suggestion (question_drafts) is never
// read here: it is unapproved.
import type { GraphNode, QuestionData, RequirementData } from '../../../shared/types.ts';
import type { PackHeader, PackItem } from '../../../shared/share.ts';
import type { Graph } from '../docs/graph.ts';
import type { DocBuilder } from '../docs/builder.ts';
import { plural } from '../docs/builder.ts';
import { questionImpact } from '../docs/renderers/plain.ts';
import { assumedValue, questionState } from '../docs/signals.ts';
import { Candidates, type Candidate, type PackSpec, clip, header, plain, questionRole, replyTable, requirementLines, whatNext } from './common.ts';
import { whyAndHolds } from './questions.ts';

export const CONFIRM_CHOICES = ['Confirm', 'Correct'];

export function recordedAssumption(q: GraphNode<QuestionData>): string | undefined {
  return questionState(q) === 'assumed' ? assumedValue(q) : undefined;
}

export function assumptionItem(q: GraphNode<QuestionData>): PackItem {
  return { ref: q.id, itemKind: 'assumption', nodeIds: [q.id], revs: [q.rev], prompt: `${plain(q.data?.question ?? q.title)} Assumed: ${plain(recordedAssumption(q) ?? '')}`.trim() };
}

export function assumptionCandidates(g: Graph): Candidate[] {
  const c = new Candidates();
  for (const q of g.kind<QuestionData>('question')) if (recordedAssumption(q)) c.add('role', questionRole(q), assumptionItem(q), questionImpact(g, q).blocking);
  return c.list();
}

export function assumptionRow(g: Graph, item: PackItem): string[] {
  const q = g.get<QuestionData>(item.ref);
  if (!q || q.kind !== 'question') return [item.ref, item.prompt, '', '', '', ''];
  const value = recordedAssumption(q) ?? /Assumed: (.*)$/s.exec(item.prompt)?.[1] ?? '';
  const reqs = g.in<RequirementData>(q.id, 'raises').filter((n) => n.kind === 'requirement');
  return [q.id, clip(plain(q.data?.question ?? q.title), 500), plain(value), `${whyAndHolds(g, q)} Requirements affected: ${requirementLines(g, reqs, 2)}`, '', ''];
}

/** The assumptions reply table (used by the assumptions and combined packs). */
export function assumptionsTable(b: DocBuilder, g: Graph, items: PackItem[]): void {
  replyTable(b, 'assumptions', ['Ref', 'The question', 'What we are assuming', 'What it affects', 'Confirm or correct', 'Correction'], items.map((i) => assumptionRow(g, i)),
    { refColumn: 0, answerColumns: [5], choiceColumn: 4, choices: CONFIRM_CHOICES }, { wide: true, sheet: 'Assumptions' });
}

export function renderAssumptions(b: DocBuilder, g: Graph, spec: PackSpec, items: PackItem[]): PackHeader {
  b.h('intro', 1, 'The working assumptions');
  b.p('intro', `While waiting for answers, the project team is working on ${plural(items.length, 'assumption')} that the ${spec.audienceLabel} is best placed to confirm. For each one, tick Confirm if it is right, or tick Correct and write what is right in the last column.`);
  assumptionsTable(b, g, items);
  whatNext(b, spec, 'A confirmed assumption becomes the agreed answer; a corrected one is replaced by what you wrote, and the work that rests on it is checked again.');
  return header(spec, `Working assumptions for the ${spec.audienceLabel} to confirm`,
    `Please confirm or correct the ${plural(items.length, 'working assumption')} the team is using on ${spec.projectName}.`,
    'tick Confirm or Correct for each assumption, and write the correction where needed', [{ label: 'Assumptions', value: String(items.length) }]);
}
