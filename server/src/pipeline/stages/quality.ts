// Stage 3 (Quality gate): score every requirement, find conflicts, duplicates and gaps, and raise
// open questions to named roles.
import { z } from 'zod';
import type { GraphNode, QualityScore, QuestionData, RequirementData, RiskData } from '../../../../shared/types.ts';
import { docHashOf, emptyRefs, PipelineError, reqLine, requirements, similarity, type Chunk, type PlanEnv, type StageDef } from '../common.ts';
import { heuristicQuality } from '../heuristics.ts';
import { docHeader, loadDocs, renderSentences, type DocSlice } from '../payload.ts';
import { requirementSpan } from '../preview.ts';

export const promptVersion = 'quality@3';
export const task = 'quality';
// One call sees every requirement, so pairs across the whole set are found and no question is asked twice.
export const REQS_PER_CALL = 180;

const dims = z.enum(['ambiguity', 'testability', 'completeness', 'conflict', 'duplicate']);
export const qualitySchema = z.object({
  scores: z.array(z.object({
    id: z.string(),
    ambiguity: z.number().min(0).max(100),
    testability: z.number().min(0).max(100),
    completeness: z.number().min(0).max(100),
    issues: z.array(z.object({ dimension: dims, note: z.string(), suggestion: z.string().nullable() })),
  })),
  conflicts: z.array(z.object({ a: z.string(), b: z.string(), note: z.string() })),
  duplicates: z.array(z.object({ a: z.string(), b: z.string(), note: z.string() })),
  gaps: z.array(z.object({
    topic: z.string().describe('volumes, sla, retention, security, error-thresholds, file-naming, schedule, reconciliation or other'),
    description: z.string(),
    relatedIds: z.array(z.string()),
    question: z.string(),
    addressedTo: z.string(),
    why: z.string(),
    blocking: z.boolean(),
    proposedAssumption: z.string().nullable().describe('A safe working assumption the team could proceed on; null when a human must answer first'),
    cites: z.array(z.string()).default([]).describe('Context sentence labels (B:S-4) that bear on this gap; empty when none'),
    answeredInSources: z.string().nullable().default(null).describe('The answer as a context document states it, when one does; else null'),
  })),
  questions: z.array(z.object({
    question: z.string(), addressedTo: z.string(), why: z.string(), blocking: z.boolean(), relatedIds: z.array(z.string()),
    cites: z.array(z.string()).default([]).describe('Context sentence labels (B:S-4) that raise or answer the question; empty when none'),
    answeredInSources: z.string().nullable().default(null).describe('The answer as a context document states it, when one does; else null'),
  })),
});

/** answeredBy value for a question a context document (meeting notes, companion guide) already answers. */
export const SOURCE_ANSWER = 'source-documents';
/** Start of the answer the quality gate writes when open questions are accepted as working assumptions. */
export const GATE_ACCEPTED = 'Accepted as a working assumption at the quality gate';
/** A question a person actually answered (not answered from the sources, not accepted wholesale at the gate). */
export const humanAnswered = (d: QuestionData): boolean => !!d.answer && d.answeredBy !== SOURCE_ANSWER && !d.answer.startsWith(GATE_ACCEPTED);
export type QualityOutput = z.infer<typeof qualitySchema>;
export interface QualityInput { requirements: { id: string; statement: string; type: string; priority: string; actor?: string; quotes: string[] }[] }

export const system = `You are the quality gate on a delivery team: a senior business analyst and test lead reviewing a set of atomic requirements before anyone designs or builds against them. Your job is to find what will hurt the team later: vague words, untestable statements, missing facts, contradictions, duplicates, and the things a delivery team needs that the source never says.

RULES
1. Score every requirement you are given, by its id, on three 0..100 scales where higher is better:
   - ambiguity: 100 = one reading only; drop for vague words (appropriate, timely, user-friendly, as needed, etc., promptly, robust, minimal, fast, adequate, periodically), undefined terms, and "and/or".
   - testability: 100 = a tester can write a pass/fail check from it alone; drop when there is no measurable outcome, no threshold, or no observable result.
   - completeness: 100 = actor, trigger, action, object and outcome are all present; drop for a missing actor, a missing deadline on a time-bound action, or a missing error path.
   For every point lost, add an issue naming the dimension, a one-sentence note, and where possible a suggested rewrite of the whole requirement. Never invent figures in a suggestion: write the gap as a bracketed blank, e.g. "within [N] business days".
2. Conflicts: pairs of requirement ids that cannot both be true (different deadlines for the same file, different formats for the same field). Duplicates: pairs that state the same obligation. Explain each in one sentence.
3. Gaps: things a delivery team needs that the source never states. Always check: file volumes and peak sizes, SLAs and processing windows, retention and purge, security and privacy (encryption, access, masking), error thresholds (what reject rate fails a whole file), file naming conventions, schedule and cut-off times, and reconciliation (record counts, control totals). Report only gaps that really apply to this requirement set, each with the related requirement ids.
4. Open questions: every gap and every serious issue becomes a question addressed to a named role, not a person (for example "Enrollment Operations Lead", "Information Security Officer", "Plan Integration Analyst", "Product Owner"). Say why it matters in one sentence and whether it blocks design (blocking = the design or the tests would be guesswork without the answer).
5. For a non-blocking gap you may offer proposedAssumption: a safe, clearly labelled working assumption the team could proceed on until answered. Leave it null when a human must decide.
6. Never invent facts about the client's business. Plain English. Use only the requirement ids you were given.
7. Look specifically for: requirements whose actor cannot perform the obligation (a business, a plan or a team "processing" what a system does); time limits counted in business days with no rule for holidays or weekends; outputs (acknowledgements, reports, notifications) whose content, layout, naming or timing is never defined; decisions with no named approver (overrides, releases, exceptions); thresholds stated twice with different figures; the same obligation stated twice with different ids.
8. Context documents. The message may also give context documents (a companion guide from a trading partner, meeting notes) as numbered sentences labelled "B:S-4". They are not requirements; use them to check the requirements:
   - When a context sentence answers one of your questions or gaps, still raise it (so the answer is recorded against the requirement), put the answer as the source states it in "answeredInSources" and cite the sentence in "cites". Such a question is not blocking.
   - When a context sentence contradicts a requirement (different days, limits, recipients or behaviour), raise a blocking question to the role that owns the decision, naming both sides, listing the requirement id in relatedIds and citing the context sentence.
   - When a context sentence says a matter is still open or will change, raise it as a question and cite it.
   Put context labels only in "cites", never in relatedIds.
9. Ask each thing once. A matter goes either in "gaps" or in "questions", never both, and two questions that would get the same answer are one question listing every related id.

OUTPUT
JSON matching the schema: scores (one per requirement), conflicts, duplicates, gaps, questions. Empty lists are fine.

WORKED EXAMPLE 1 (eligibility file intake)
Input:
REQ-004 (non-functional; must; actor: Enrollment Hub): The Enrollment Hub shall process eligibility files in a timely manner.
Output (excerpt):
{"scores":[{"id":"REQ-004","ambiguity":35,"testability":25,"completeness":60,"issues":[
 {"dimension":"ambiguity","note":"\\"In a timely manner\\" has no agreed meaning.","suggestion":"The Enrollment Hub shall finish processing each eligibility file within [N] hours of receipt."},
 {"dimension":"testability","note":"There is no threshold a tester can check.","suggestion":null}]}],
 "questions":[{"question":"What is the maximum time allowed between receiving an eligibility file and finishing its processing?","addressedTo":"Enrollment Operations Lead","why":"Without a deadline the processing window, the alerting and the performance tests cannot be designed.","blocking":true,"relatedIds":["REQ-004"],"cites":[],"answeredInSources":null}]}

WORKED EXAMPLE 2 (a gap)
Input:
REQ-010 (interface; must): The sending plan shall send a full eligibility file each week.
REQ-011 (error-handling; must): The Enrollment Hub shall reject records with an invalid member id.
Output (excerpt):
{"gaps":[{"topic":"error-thresholds","description":"Nothing says when the number of rejected records is so high that the whole file should be rejected.","relatedIds":["REQ-010","REQ-011"],"question":"Above what percentage of rejected records should the whole weekly file be rejected and returned to the plan?","addressedTo":"Enrollment Operations Lead","why":"A corrupt file could otherwise terminate thousands of valid members.","blocking":false,"proposedAssumption":"Assume a whole file is rejected when more than [N] percent of its records fail validation, until the Enrollment Operations Lead confirms the figure.","cites":[],"answeredInSources":null},
 {"topic":"volumes","description":"No record counts or file sizes are given.","relatedIds":["REQ-010"],"question":"How many member records does a typical weekly file contain, and what is the largest expected?","addressedTo":"Plan Integration Analyst","why":"Volumes drive the load design and the performance tests.","blocking":false,"proposedAssumption":null,"cites":[],"answeredInSources":null}]}

WORKED EXAMPLE 3 (context documents)
Input:
REQ-020 (interface; must): The Enrollment Hub shall send an acknowledgement file for every file received, accepted or rejected.
REQ-021 (functional; must): A rejected file may be released by an override.
## Context document B: "Partner call notes", type meeting-notes
[B:S-6] The partner only wants acknowledgements for accepted files.
[B:S-7] Only the Operations Manager may approve an override, and the reason must be recorded.
Output (excerpt):
{"questions":[
 {"question":"REQ-020 requires an acknowledgement for every file, but the partner call notes say acknowledgements are wanted for accepted files only. Which applies?","addressedTo":"Business Sponsor","why":"The acknowledgement design and its tests differ for rejected files.","blocking":true,"relatedIds":["REQ-020"],"cites":["B:S-6"],"answeredInSources":null},
 {"question":"Who may approve the override of a rejected file?","addressedTo":"Enrollment Operations Manager","why":"REQ-021 names no approver, so the control cannot be built or audited.","blocking":false,"relatedIds":["REQ-021"],"cites":["B:S-7"],"answeredInSources":"Only the Operations Manager may approve an override, and the reason must be recorded (partner call notes)."}]}`;

export const CONTEXT_TYPES = ['companion-guide', 'meeting-notes'] as const;

/**
 * On a stale-only run (after a document change) the model sees only the requirements around the change, so it is
 * also told what the gate already raised: the items being re-checked (raise again only what still applies) and the
 * items that stay as they are (never raise again).
 */
function raisedSoFar(ctx: PlanEnv['ctx'], projectId: string): string {
  const items = ctx.repo.nodes(projectId).filter((n) => n.stage === 'quality' && (n.kind === 'question' || n.kind === 'risk') && n.status !== 'retired')
    .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  const text = (n: GraphNode) => n.kind === 'question' ? (n.data as QuestionData).question : n.title.replace(/^Assumption:\s*/, 'Working assumption: ');
  const recheck = items.filter((n) => n.status === 'stale').map((n) => `- ${n.id}: ${text(n)}`);
  const keep = items.filter((n) => n.status !== 'stale').map((n) => `- ${n.id}: ${text(n)}`);
  const parts: string[] = [];
  if (recheck.length) parts.push(`## Raised before and affected by the change (raise again, reworded to the new text, only if it still applies; drop it if the change settles it)\n${recheck.join('\n')}`);
  if (keep.length) parts.push(`## Already raised and not affected by the change (do not raise these again, in any wording)\n${keep.join('\n')}`);
  return parts.length ? `\n\n${parts.join('\n\n')}` : '';
}

function chunkFor(reqs: GraphNode<RequirementData>[], ctx: PlanEnv['ctx'], context: DocSlice[], raised = ''): Chunk<QualityInput> {
  const refs = emptyRefs();
  for (const r of reqs) refs.nodes.add(r.id);
  const blocks = context.map((d) => `${docHeader(d).replace('## Document', '## Context document')}\n${renderSentences(d.letter, d.sentences, refs)}`);
  const lines = reqs.map((r) => {
    const quotes = r.citations.map((c) => c.quote ?? ctx.repo.sentence(c.sentenceId)?.text ?? '').filter(Boolean);
    return reqLine(r) + (quotes.length ? `\n    source: "${quotes.join('" / "')}"` : '\n    source: none (stored as an assumption)');
  });
  const user = `Review these ${reqs.length} requirements.\n\n${lines.join('\n')}${blocks.length ? `\n\n${blocks.join('\n\n')}` : ''}${raised}`;
  return {
    chunkKey: `reqs-${reqs[0].id}`, user, refs,
    input: { requirements: reqs.map((r) => ({ id: r.id, statement: r.data.statement, type: r.data.type, priority: r.data.priority, actor: r.data.actor, quotes: r.citations.map((c) => c.quote ?? '') })) },
  };
}

export const qualityStage: StageDef<QualityOutput, QualityInput> = {
  stage: 'quality', task, promptVersion, system, schema: qualitySchema,
  // Questions a person answered are kept: an answer is human work. Questions accepted wholesale at the gate stay
  // regenerable, so a later run matches them (and a document change can retire or reword them) instead of asking again.
  owns: (n) => n.stage === 'quality' && (n.kind === 'question' || n.kind === 'risk')
    && !(n.kind === 'question' && humanAnswered(n.data as QuestionData)),
  plan(env) {
    const all = requirements(env.ctx, env.project.id).filter((r) => !env.scope || env.scope.has(r.id));
    if (!all.length && !env.scope) throw new PipelineError('invalid', 'There are no requirements to review yet. Run and approve the Understand stage first.');
    const docHash = docHashOf(env.ctx, env.project.id);
    const context = loadDocs(env.ctx, env.project.id, [...CONTEXT_TYPES]).filter((d) => d.letter !== 'A');
    const chunks: Chunk<QualityInput>[] = [];
    const raised = env.scope ? raisedSoFar(env.ctx, env.project.id) : '';
    for (let i = 0; i < all.length; i += REQS_PER_CALL) chunks.push(chunkFor(all.slice(i, i + REQS_PER_CALL), env.ctx, context, raised));
    return { docHash, chunks };
  },
  heuristic: (chunk) => heuristicQuality(chunk.input),
  // Scores change requirements that are already saved, so they are not drafts. The gap branches follow `apply`.
  preview: (_chunk, output) => [
    ...output.questions.map((q) => ({ kind: 'question' as const, title: q.question, cites: q.cites, fromIds: q.relatedIds })),
    ...output.gaps.map((g) => {
      const base = { cites: g.cites, fromIds: g.relatedIds };
      if (g.answeredInSources?.trim()) return { ...base, kind: 'question' as const, title: g.question };
      if (g.proposedAssumption && !g.blocking) return { ...base, kind: 'risk' as const, title: `Assumption: ${g.proposedAssumption}`, forceAssumption: true };
      return { ...base, kind: 'question' as const, title: g.question, forceAssumption: true };
    }),
  ],
  reads: (chunk) => {
    const ids = chunk.input.requirements.map((r) => r.id);
    return { label: requirementSpan(ids), sentenceIds: [], itemIds: ids };
  },
  apply(w, results, env) {
    const repo = env.ctx.repo;
    const pid = env.project.id;
    const inScope = new Set(results.flatMap((r) => r.chunk.input.requirements.map((q) => q.id)));
    // Quality owns conflict and duplicate edges between the requirements it reviewed.
    for (const e of repo.edges(pid, { type: ['conflicts', 'duplicates'] })) {
      if (inScope.has(e.from) || inScope.has(e.to)) repo.removeEdge(pid, e.id);
    }
    const answered = repo.nodes<QuestionData>(pid, { kind: 'question' }).filter((q) => humanAnswered(q.data));
    const seenQuestions: string[] = answered.map((q) => q.data.question);
    for (const { chunk, output } of results) {
      for (const s of output.scores) {
        const id = s.id.trim().toUpperCase();
        if (!chunk.refs.nodes.has(id)) continue;
        const node = repo.node<RequirementData>(pid, id);
        if (!node) continue;
        const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));
        const q: QualityScore = {
          ambiguity: clamp(s.ambiguity), testability: clamp(s.testability), completeness: clamp(s.completeness),
          overall: clamp((s.ambiguity + s.testability + s.completeness) / 3),
          issues: s.issues.map((i) => ({ dimension: i.dimension, note: i.note, ...(i.suggestion ? { suggestion: i.suggestion } : {}) })),
        };
        repo.updateNode(pid, id, { data: { ...node.data, quality: q } }, w.by);
      }
      for (const [list, type] of [[output.conflicts, 'conflicts'], [output.duplicates, 'duplicates']] as const) {
        for (const p of list) {
          const [a, b] = w.validRefs([p.a, p.b], chunk.refs);
          if (a && b && a !== b) w.edge(a, b, type, p.note);
        }
      }
      const raise = (id: string, relatedIds: string[]) => { for (const r of w.validRefs(relatedIds, chunk.refs)) w.edge(r, id, 'raises'); };
      for (const q of output.questions) {
        if (seenQuestions.some((t) => similarity(t, q.question) >= 0.8)) continue;
        seenQuestions.push(q.question);
        const answer = q.answeredInSources?.trim();
        const data: QuestionData = { question: q.question, addressedTo: q.addressedTo, why: q.why, blocking: answer ? false : q.blocking, ...(answer ? { answer, answeredBy: SOURCE_ANSWER } : {}) };
        const id = w.put({ kind: 'question', title: q.question, data: data as unknown as Record<string, unknown>, cites: q.cites, reqRefs: q.relatedIds, refs: chunk.refs, confidence: 'medium' });
        raise(id, q.relatedIds);
      }
      for (const g of output.gaps) {
        const answer = g.answeredInSources?.trim();
        if (answer) {
          if (seenQuestions.some((t) => similarity(t, g.question) >= 0.8)) continue;
          seenQuestions.push(g.question);
          const data: QuestionData & { gapTopic: string; gap: string } = { question: g.question, addressedTo: g.addressedTo, why: g.why, blocking: false, answer, answeredBy: SOURCE_ANSWER, gapTopic: g.topic, gap: g.description };
          const id = w.put({ kind: 'question', title: g.question, data: data as unknown as Record<string, unknown>, cites: g.cites, reqRefs: g.relatedIds, refs: chunk.refs, confidence: 'medium' });
          raise(id, g.relatedIds);
        } else if (g.proposedAssumption && !g.blocking) {
          const data: RiskData & { gapTopic: string; question: string; addressedTo: string } = {
            raidType: 'assumption', description: `${g.description} Working assumption: ${g.proposedAssumption}`,
            probability: 'medium', impact: 'medium', mitigation: `Confirm with the ${g.addressedTo}: ${g.question}`, owner: g.addressedTo,
            gapTopic: g.topic, question: g.question, addressedTo: g.addressedTo,
          };
          const id = w.put({ kind: 'risk', title: `Assumption: ${g.proposedAssumption}`, data: data as unknown as Record<string, unknown>, cites: g.cites, reqRefs: g.relatedIds, refs: chunk.refs, forceAssumption: true, confidence: 'low' });
          raise(id, g.relatedIds);
        } else {
          if (seenQuestions.some((t) => similarity(t, g.question) >= 0.8)) continue;
          seenQuestions.push(g.question);
          const data: QuestionData & { gapTopic: string; gap: string } = { question: g.question, addressedTo: g.addressedTo, why: g.why, blocking: g.blocking, gapTopic: g.topic, gap: g.description };
          const id = w.put({ kind: 'question', title: g.question, data: data as unknown as Record<string, unknown>, cites: g.cites, reqRefs: g.relatedIds, refs: chunk.refs, forceAssumption: true, confidence: 'medium' });
          raise(id, g.relatedIds);
        }
      }
    }
  },
};
