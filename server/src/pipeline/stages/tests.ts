// Stage 6 (Test cases): batches of about 12 requirements. Positive, negative, boundary and
// non-functional cases with concrete synthetic data. Automation status is decided by rule.
import { z } from 'zod';
import type { BacklogData, DataElementData, GraphNode, RequirementData, TestData, TestLayer } from '../../../../shared/types.ts';
import { byIdOrder, docHashOf, emptyRefs, PipelineError, requirements, type Chunk, type PlanEnv, type StageDef } from '../common.ts';
import { existingItemsBlock, requirementBlock } from '../payload.ts';
import { heuristicTests } from '../heuristics.ts';
import { requirementSpan } from '../preview.ts';

export const promptVersion = 'tests@2';
export const task = 'tests';
export const REQS_PER_BATCH = 12;

export const testsSchema = z.object({
  tests: z.array(z.object({
    title: z.string(),
    type: z.enum(['positive', 'negative', 'boundary', 'non-functional']),
    layer: z.enum(['file', 'api', 'ui', 'data', 'manual']),
    preconditions: z.array(z.string()),
    steps: z.array(z.object({ action: z.string(), expected: z.string() })),
    testData: z.string(),
    expected: z.string(),
    priority: z.enum(['critical', 'high', 'medium', 'low']),
    uat: z.boolean(),
    requirementIds: z.array(z.string()),
    storyRef: z.string().nullable(),
  })),
});
export type TestsOutput = z.infer<typeof testsSchema>;
export interface TestsInput {
  requirements: { id: string; statement: string; type: string; priority: string }[];
  stories: { id: string; title: string; requirementIds: string[] }[];
}

/** Automation status follows from the layer: only file and data checks can run with no extra input. */
export function automationFor(layer: TestLayer): TestData['automation'] {
  switch (layer) {
    case 'file': case 'data': return 'complete';
    case 'api': return 'needs-endpoint';
    case 'ui': return 'needs-selector';
    default: return 'manual';
  }
}

export const system = `You are the test lead on a delivery team. You write the test cases that prove each approved requirement is met, ready to be run by a tester or automated.

RULES
1. Coverage, for every requirement you are given:
   - at least one positive case (the requirement works as stated);
   - at least one negative case (invalid, missing, late, duplicate or unauthorised input is handled as the requirements say);
   - boundary cases whenever the requirement states a numeric limit (a size, a count, a length, a number of days or a percentage): one case each just inside, exactly on, and just outside the limit, using the exact values (for "no more than 250,000 records": 249,999, 250,000 and 250,001). Boundary cases count as the positive and negative cases for that requirement;
   - non-functional cases (performance, volume, availability, security, retention) for non-functional requirements.
   Keep the set lean: usually two or three cases per requirement, more only for boundaries. One case may verify several requirements when a single test naturally checks them all (for example the requirements that are the parts of one source requirement). Do not write cases that differ only in their data.
2. Layer: file (rules about a file interface: layout, records, naming, counts), api, ui, data (database state after processing), manual (needs a person, for example reviewing a report or following a business process).
3. Steps are numbered actions, each with its own expected result. Preconditions list what must be true first.
4. testData is concrete and obviously fake: member ids like 99900000001, names like "Testy Mcfakerson", dates in 2030, plan codes like "PLAN-ZZ1". Never use realistic personal data. Give the exact values or the record to build. When the message gives a data dictionary, build records from it: name the record and fields, and give values that fit their positions, lengths, formats and allowed values (and break exactly one of them in a negative case).
5. expected is the overall pass condition in one sentence a tester can check.
6. priority: critical for must-have requirements' main positive and negative paths, high for other must-have cases, medium for should, low for could.
7. uat: true for business-facing cases a business user would run in acceptance testing (outcomes they can see: acknowledgements, reports, member records); false for purely technical checks.
8. requirementIds: every requirement the case verifies. storyRef: the story id (STO-...) it tests when one clearly fits, else null.
9. Never invent rules the requirements do not state. When an expected result depends on an unstated fact (a reject code, a threshold), write it as "[to be confirmed]" rather than guessing. Plain English.

OUTPUT
JSON: { "tests": [ ... ] }.

WORKED EXAMPLE 1 (boundary on a length rule)
Input: REQ-002 (business-rule; must): The Enrollment Hub shall reject a record whose member id is not 11 digits. Stories: STO-004 Reject member records with a malformed member id [REQ-002]
Output (excerpt):
{"tests":[
 {"title":"Member id of exactly 11 digits is accepted","type":"boundary","layer":"file","preconditions":["The validator is deployed in the test environment"],"steps":[{"action":"Submit a one-record eligibility file with member id 99900000001","expected":"The file is accepted"},{"action":"Open the validation report","expected":"The record shows as accepted"}],"testData":"Member id 99900000001; name Testy Mcfakerson; DOB 20300101","expected":"The record passes the member id rule.","priority":"critical","uat":false,"requirementIds":["REQ-002"],"storyRef":"STO-004"},
 {"title":"Member id of 10 digits is rejected","type":"boundary","layer":"file","preconditions":["The validator is deployed in the test environment"],"steps":[{"action":"Submit a one-record file with member id 9990000001","expected":"The file is processed"},{"action":"Open the reject report","expected":"The record is listed with the member id reject reason"}],"testData":"Member id 9990000001 (10 digits)","expected":"The record is rejected and the rest of the file continues.","priority":"critical","uat":false,"requirementIds":["REQ-002"],"storyRef":"STO-004"}]}

WORKED EXAMPLE 2 (non-functional, business-facing)
Input: REQ-007 (non-functional; must): The Enrollment Hub shall process each eligibility update within one business day of receipt.
Output (excerpt):
{"tests":[{"title":"Weekly file received Friday afternoon is loaded by end of next business day","type":"non-functional","layer":"manual","preconditions":["Business-day calendar loaded with 2030 holidays"],"steps":[{"action":"Place a 500-record test file in the landing zone at 16:30 on Friday 2030-03-08","expected":"Arrival time is logged"},{"action":"Check the load status on Monday 2030-03-11 at 17:00","expected":"All valid records are loaded"}],"testData":"500 synthetic members 99900000001 to 99900000500, plan PLAN-ZZ1","expected":"The file is fully processed within one business day of receipt.","priority":"high","uat":true,"requirementIds":["REQ-007"],"storyRef":null}]}`;

export const testsStage: StageDef<TestsOutput, TestsInput> = {
  stage: 'tests', task, promptVersion, system, schema: testsSchema,
  plan(env: PlanEnv) {
    const { ctx, project } = env;
    const pid = project.id;
    // Won't-have requirements (out of scope) get no test cases.
    const reqs = requirements(ctx, pid).filter((r) => r.data.priority !== 'wont' && (!env.scope || env.scope.has(r.id)));
    if (!reqs.length && !env.scope) throw new PipelineError('invalid', 'There are no requirements to write tests for. Run and approve the earlier stages first.');
    const derives = ctx.repo.edges(pid, { type: 'derives' });
    const stories = ctx.repo.nodes<BacklogData>(pid, { kind: 'backlog' }).filter((n) => n.data.level === 3 && n.status !== 'retired');
    const chunks: Chunk<TestsInput>[] = [];
    const dictionary = byIdOrder(ctx.repo.nodes<DataElementData>(pid, { kind: 'data-element' }).filter((n) => n.status !== 'retired'))
      .map((d) => {
        const x = d.data;
        const bits = [x.record, x.position ? `${x.position.start}-${x.position.end}` : '', x.dataType, x.length != null ? `length ${x.length}` : '', x.format ?? '', x.required ? 'required' : 'optional',
          x.allowedValues?.length ? `values ${x.allowedValues.join('/')}` : ''].filter(Boolean).join('; ');
        return `${d.title} (${bits})`;
      }).join('\n');
    for (let i = 0; i < reqs.length; i += REQS_PER_BATCH) {
      const batch: GraphNode<RequirementData>[] = reqs.slice(i, i + REQS_PER_BATCH);
      const ids = new Set(batch.map((r) => r.id));
      const refs = emptyRefs();
      const batchStories = byIdOrder(stories.filter((s) => derives.some((e) => e.to === s.id && ids.has(e.from))));
      for (const s of batchStories) refs.nodes.add(s.id);
      const storyLines = batchStories.map((s) => `${s.id} ${s.title} [${derives.filter((e) => e.to === s.id && ids.has(e.from)).map((e) => e.from).join(', ')}]`);
      const user = [
        `Project: ${project.name}`,
        `Write test cases for these ${batch.length} requirements.`,
        '', '## Requirements', requirementBlock(ctx, pid, batch, refs),
        '', '## Stories derived from them', storyLines.length ? storyLines.join('\n') : '(none)',
        ...(dictionary ? ['', '## Data dictionary (for building test records)', dictionary] : []),
        ...(env.scope ? existingItemsBlock(ctx, pid, ids, (n) => n.kind === 'test', 'test cases') : []),
      ].join('\n');
      chunks.push({
        chunkKey: batch[0].id, user, refs,
        input: {
          requirements: batch.map((r) => ({ id: r.id, statement: r.data.statement, type: r.data.type, priority: r.data.priority })),
          stories: batchStories.map((s) => ({ id: s.id, title: s.title, requirementIds: derives.filter((e) => e.to === s.id && ids.has(e.from)).map((e) => e.from) })),
        },
      });
    }
    return { docHash: docHashOf(ctx, pid), chunks };
  },
  heuristic: (chunk) => heuristicTests(chunk.input),
  preview: (_chunk, output) => output.tests.map((t) => ({ kind: 'test', title: t.title, fromIds: t.requirementIds })),
  reads: (chunk) => {
    const ids = chunk.input.requirements.map((r) => r.id);
    return { label: requirementSpan(ids), sentenceIds: [], itemIds: ids };
  },
  apply(w, results) {
    for (const { chunk, output } of results) {
      for (const t of output.tests) {
        const data: TestData = {
          type: t.type, layer: t.layer, preconditions: t.preconditions, steps: t.steps, testData: t.testData, expected: t.expected,
          priority: t.priority, automation: automationFor(t.layer), ...(t.uat ? { uat: true } : {}),
        };
        const id = w.put({ kind: 'test', title: t.title, data: data as unknown as Record<string, unknown>, reqRefs: t.requirementIds, refs: chunk.refs });
        for (const req of w.validRefs(t.requirementIds, chunk.refs)) {
          if (w.ctx.repo.node(w.projectId, req)?.kind === 'requirement') w.edge(id, req, 'verifies');
        }
        if (t.storyRef) {
          const [story] = w.validRefs([t.storyRef], chunk.refs);
          if (story && w.ctx.repo.node(w.projectId, story)?.kind === 'backlog') w.edge(id, story, 'tests');
        }
      }
    }
  },
};
