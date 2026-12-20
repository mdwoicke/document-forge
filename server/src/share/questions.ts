// Questions pack: one role's unsettled questions. Each row is self-contained: the reference, whether it blocks, the
// question in plain words, why it matters and what it holds up, what the requirements say now, and an empty answer
// box. A question accepted as a working assumption with a stated value goes in the assumptions pack instead; one
// accepted with nothing stated is still asked here.
import type { GraphNode, QuestionData, RequirementData } from '../../../shared/types.ts';
import type { PackItem } from '../../../shared/share.ts';
import type { Graph } from '../docs/graph.ts';
import type { DocBuilder } from '../docs/builder.ts';
import { plural } from '../docs/builder.ts';
import { questionImpact } from '../docs/renderers/plain.ts';
import { questionState, assumedValue } from '../docs/signals.ts';
import { Candidates, type Candidate, type PackSpec, header, plain, questionRole, replyTable, requirementLines, whatNext, clip, dateWords } from './common.ts';
import type { PackHeader } from '../../../shared/share.ts';

/** True when a question belongs in a questions pack: open, or accepted as an assumption with nothing stated. */
export function askable(q: GraphNode<QuestionData>): boolean {
  const st = questionState(q);
  return st === 'open' || (st === 'assumed' && !assumedValue(q));
}

export function questionItem(q: GraphNode<QuestionData>): PackItem {
  return { ref: q.id, itemKind: 'question', nodeIds: [q.id], revs: [q.rev], prompt: plain(q.data?.question ?? q.title) };
}

export function questionCandidates(g: Graph): Candidate[] {
  const c = new Candidates();
  for (const q of g.kind<QuestionData>('question').filter(askable)) c.add('role', questionRole(q), questionItem(q), questionImpact(g, q).blocking);
  return c.list();
}

/** Why it matters and what it holds up, in plain words, for one question. */
export function whyAndHolds(g: Graph, q: GraphNode<QuestionData>): string {
  const imp = questionImpact(g, q);
  const parts: string[] = [];
  if (q.data?.why) parts.push(`Why it matters: ${plain(q.data.why)}`);
  const holds: string[] = [];
  if (imp.mustHaves.length) holds.push(`It holds up ${imp.mustHaves.length === 1 ? 'a must-have requirement' : `${imp.mustHaves.length} must-have requirements`}.`);
  if (imp.conflicts.length) holds.push(`Answering it settles a disagreement between ${imp.conflicts.join('; ')}.`);
  if (imp.neededBy) holds.push(`Work planned to start on ${dateWords(imp.neededBy.slice(0, 10)) ?? imp.neededBy.slice(0, 10)} depends on it.`);
  else if (imp.stories.length) holds.push(`${plural(imp.stories.length, 'planned piece', 'planned pieces')} of work depend on it.`);
  if (!holds.length && q.data?.blocking) holds.push('The design cannot be finished until it is answered.');
  if (holds.length) parts.push(holds.join(' '));
  return parts.join(' ') || 'Not stated.';
}

export function questionRow(g: Graph, item: PackItem): string[] {
  const q = g.get<QuestionData>(item.ref);
  if (!q || q.kind !== 'question') return [item.ref, '', item.prompt, '', ''];
  const reqs = g.in<RequirementData>(q.id, 'raises').filter((n) => n.kind === 'requirement');
  const blocking = questionImpact(g, q).blocking;
  return [q.id, blocking ? 'Yes' : 'No', `${clip(plain(q.data?.question ?? q.title), 600)} ${whyAndHolds(g, q)}`, requirementLines(g, reqs, 2), ''];
}

export const QUESTION_COLUMNS = ['Ref', 'Blocking', 'The question, why it matters and what it holds up', 'What the requirements say now', 'Your answer'];

/** The questions reply table (used by the questions and partner packs). */
export function questionTable(b: DocBuilder, g: Graph, key: string, items: PackItem[]): void {
  replyTable(b, key, QUESTION_COLUMNS, items.map((i) => questionRow(g, i)), { refColumn: 0, answerColumns: [4] }, { wide: true, sheet: 'Questions' });
}

export function renderQuestions(b: DocBuilder, g: Graph, spec: PackSpec, items: PackItem[]): PackHeader {
  const rows = items.map((i) => questionRow(g, i));
  const blocking = rows.filter((r) => r[1] === 'Yes').length;
  b.h('intro', 1, 'The questions');
  b.p('intro', `The project team needs answers to ${plural(items.length, 'question')} from the ${spec.audienceLabel}. ${blocking ? `${blocking === items.length && items.length > 1 ? `All ${blocking} are` : `${blocking} of them ${blocking === 1 ? 'is' : 'are'}`} marked as blocking: work cannot go ahead until ${blocking === 1 ? 'it is' : 'they are'} answered${blocking < items.length ? `, so please start with ${blocking === 1 ? 'that one' : 'those'}` : ''}. ` : ''}Each row says why the question matters and quotes what the requirements say now, so it can be answered on its own.`);
  questionTable(b, g, 'questions', items);
  whatNext(b, spec, 'Each answer is recorded against its question, and the documents that depend on it are brought up to date.');
  return header(spec, `Questions for the ${spec.audienceLabel}`,
    `Please answer the ${plural(items.length, 'open question')} below about ${spec.projectName}.${blocking ? ` ${blocking === items.length && blocking > 1 ? `All ${blocking} are` : `${blocking} ${blocking === 1 ? 'is' : 'are'}`} blocking work.` : ''}`,
    'one answer per question', [{ label: 'Questions', value: String(items.length) }, { label: 'Blocking', value: String(blocking) }]);
}
