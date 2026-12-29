// Stage 5 (Backlog): one call per top-level capability. Builds the parent epic, epics, features,
// stories (with acceptance criteria and estimates) and subtasks, then runs the INVEST check.
import { z } from 'zod';
import type { BacklogData, CapabilityData, ComponentData, GraphNode, Project, RequirementData } from '../../../../shared/types.ts';
import { byIdOrder, docHashOf, emptyRefs, PipelineError, requirements, type Chunk, type PlanEnv, type StageDef } from '../common.ts';
import { existingItemsBlock, requirementBlock } from '../payload.ts';
import { investAll } from '../invest.ts';
import { heuristicBacklog } from '../heuristics.ts';

export const promptVersion = 'backlog@3';
export const task = 'backlog';

export const WORK_TYPES = ['receive', 'validate', 'transform', 'load', 'acknowledge', 'error-handling', 'reporting', 'config', 'process', 'training', 'access', 'infrastructure', 'other'] as const;
const ids = z.array(z.string());
export const backlogSchema = z.object({
  epic: z.object({ title: z.string(), description: z.string() }),
  features: z.array(z.object({ ref: z.string(), title: z.string(), description: z.string(), capabilityNumber: z.string().nullable(), requirementIds: ids })),
  stories: z.array(z.object({
    ref: z.string().describe('Local reference used in dependsOn, e.g. "s1"'),
    featureRef: z.string().nullable(),
    title: z.string(),
    asA: z.string(), iWant: z.string(), soThat: z.string(),
    acceptance: z.array(z.object({ given: z.string(), when: z.string(), then: z.string() })),
    points: z.number(),
    estimateReasoning: z.string(),
    workType: z.enum(WORK_TYPES),
    dependsOn: ids,
    componentRef: z.string().nullable(),
    requirementIds: ids,
    cites: ids,
    subtasks: z.array(z.object({ title: z.string(), description: z.string() })),
  })),
});
export type BacklogOutput = z.infer<typeof backlogSchema>;
export interface BacklogInput {
  capability: { number: string; title: string; id?: string };
  subCapabilities: { number: string; title: string }[];
  requirements: { id: string; statement: string; type: string; priority: string; capabilityRef?: string }[];
  components: { id: string; title: string; type: string; system: string }[];
  levelNames: Project['settings']['levelNames'];
  featureMeaning: Project['settings']['featureMeaning'];
  estimateScale: Project['settings']['estimateScale'];
}

export const system = `You are the product owner and delivery lead on a scrum team. You turn one capability's approved requirements and design components into a backlog the team can pull from: an epic, features, user stories with acceptance criteria and estimates, and subtasks.

THE DECOMPOSITION RULE (MANDATORY)
Never restate a requirement as one story. Split every requirement into the real units of work behind it. For a file or data requirement these are usually: receive, validate, transform, load, acknowledge, handle errors and rejects, monitor or report, configure, train. A requirement with a deadline, volume or threshold always gets its own story for meeting and monitoring that number.
Example: "The Enrollment Hub shall process eligibility updates within one business day of receipt" is NOT one story. It becomes at least:
  1. receive: pick up the plan's eligibility file from the landing zone and log its arrival time;
  2. validate: apply the record rules and separate rejects with reasons;
  3. transform: map the plan's fields to the hub's member model;
  4. load: apply adds, changes and terminations to the member store;
  5. acknowledge: send the acknowledgement file to the plan with counts accepted and rejected;
  6. reporting (monitor the SLA): measure receipt-to-load time for every file and alert the operations team before the one-business-day limit is missed.
Stories that only say "implement REQ-012" or repeat the requirement's wording will be rejected.

A TIME LIMIT SPLIT INTO STEPS
When the message gives the parts of one source requirement that each name a step under the same time limit (for example five requirements sharing a source id: receive, validate, translate and match, load and acknowledge "within one business day of receipt"), write one story per part, with workType set to that step (receive, validate, transform, load, acknowledge). Do this even when the step's main build work belongs to another capability: the story here makes that step meet the time limit (time-stamp the step, measure its elapsed time against the limit, and say what happens when the step runs late), names the component that performs the step (from either component list), and lists that part's requirement id. Then add the end-to-end story that monitors the whole limit and alerts before it is missed.

RULES
1. Stories are written as "As a <role>, I want <capability>, so that <benefit>" (asA, iWant, soThat separately). The role is a real person or system role (Enrollment Operations Analyst, sending plan, Enrollment Hub), never "user".
2. Acceptance criteria: two or more per story, each as given / when / then with a concrete, checkable "then". At least one criterion per story covers an unhappy path, and its "given" or "when" names the failure in plain words (invalid, missing, late, duplicate, rejected, exceeds the limit, unavailable). Configuration, training and process stories have unhappy paths too (a wrong value is entered, a trainee fails the check, a step is skipped).
3. Estimate in story points on the configured scale (stated in the message) with one sentence of reasoning (what makes it bigger or smaller). Keep stories at 8 points or less; split anything larger.
4. Requirements that are parts of one source requirement (the same source id) usually belong in different stories when they are different kinds of work (receiving, validating, loading and acknowledging are separate stories). workType names the unit of work (receive, validate, transform, load, acknowledge, error-handling, reporting, config, process, training, access, infrastructure, other).
5. dependsOn lists other stories' refs in this answer that must be done first; keep it to what is really needed (two at most) and never circular.
6. componentRef: the design component id (CMP-..) the story builds or changes. Every story names one: pick the component that does most of the work, even for process, training and configuration stories (the work queue, the configuration store, the monitoring service). Use null only when no component in the message is involved at all. requirementIds: every requirement id the story serves. cites: source sentence labels shown next to the requirements, when helpful.
7. Features follow the configured meaning (stated in the message): by default one feature per sub-capability. Every story belongs to a feature (featureRef) unless the capability has no sub-capabilities.
8. Subtasks: the concrete technical or business tasks inside a story (build, configure, unit test, update runbook, train), 1 to 5 per story.
9. Titles are short outcome phrases a business reader understands; do not name tables, classes, endpoints or code in story titles (put those in subtasks).
10. Never invent requirements. Plain English.

OUTPUT
JSON matching the schema: epic, features, stories (with subtasks).

WORKED EXAMPLE 1 (one story from the timeliness requirement)
Input: REQ-007 (non-functional; must; cap 1.3): The Enrollment Hub shall process each eligibility update within one business day of receipt. [S-14]
Output (one of six stories):
{"ref":"s6","featureRef":"f3","title":"Alert operations before the one-day processing limit is missed","asA":"Enrollment Operations Analyst","iWant":"to see the receipt-to-load time of every eligibility file and be alerted when a file is at risk","soThat":"no member update misses the one-business-day commitment","acceptance":[
 {"given":"a file received at 09:00 on a business day","when":"it is loaded by 16:00 the same day","then":"the dashboard shows it as on time with its elapsed time"},
 {"given":"a file received at 09:00 on Monday","when":"it is still not loaded at 09:00 on Tuesday minus the alert margin","then":"an alert is sent to the operations queue naming the file and the plan"}],
 "points":3,"estimateReasoning":"Uses the existing alerting tool; the work is the timing rule and business-day calendar.","workType":"reporting","dependsOn":["s4"],"componentRef":"CMP-05","requirementIds":["REQ-007"],"cites":["S-14"],"subtasks":[{"title":"Add business-day calendar","description":"Load the holiday calendar the SLA clock uses."},{"title":"Configure the at-risk alert","description":"Route alerts to the operations queue."}]}

WORKED EXAMPLE 2 (a validation story with an unhappy path)
Input: REQ-002 (business-rule; must; cap 1.2): The Enrollment Hub shall reject a record whose member id is not 11 digits. [S-21]
Output (one story):
{"ref":"s2","featureRef":"f2","title":"Reject member records with a malformed member id","asA":"Enrollment Hub","iWant":"to check every member id is exactly 11 digits","soThat":"bad identifiers never reach the member store","acceptance":[
 {"given":"a record with member id 12345678901","when":"the file is validated","then":"the record passes the member id rule"},
 {"given":"a record with member id 12345A","when":"the file is validated","then":"the record is rejected with reason code MBR-ID-FORMAT and the rest of the file continues"}],
 "points":2,"estimateReasoning":"Single rule in the new validator.","workType":"validate","dependsOn":["s1"],"componentRef":"CMP-02","requirementIds":["REQ-002"],"cites":["S-21"],"subtasks":[{"title":"Implement member id rule","description":"Add the rule and reason code."}]}`;

function topLevelOf(num: string | undefined): string | undefined {
  return num ? num.split('.')[0] : undefined;
}

export const backlogStage: StageDef<BacklogOutput, BacklogInput> = {
  stage: 'backlog', task, promptVersion, system, schema: backlogSchema,
  plan(env: PlanEnv) {
    const { ctx, project } = env;
    const pid = project.id;
    // Won't-have requirements (out of scope) get no backlog items.
    const reqs = requirements(ctx, pid).filter((r) => r.data.priority !== 'wont');
    if (!reqs.length) throw new PipelineError('invalid', 'There are no requirements to build a backlog from. Run and approve the earlier stages first.');
    const caps = ctx.repo.nodes<CapabilityData>(pid, { kind: 'capability' }).filter((c) => c.status !== 'retired');
    const derives = ctx.repo.edges(pid, { type: 'derives' });
    const capOfReq = new Map<string, string>(); // requirement id -> top-level capability number
    for (const e of derives) {
      const cap = caps.find((c) => c.id === e.to);
      if (cap && !capOfReq.has(e.from)) capOfReq.set(e.from, topLevelOf(cap.data.number)!);
    }
    for (const r of reqs) if (!capOfReq.has(r.id) && r.data.capabilityRef) capOfReq.set(r.id, topLevelOf(r.data.capabilityRef)!);
    const groups = new Map<string, GraphNode<RequirementData>[]>();
    for (const r of reqs) {
      const k = capOfReq.get(r.id) ?? 'none';
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(r);
    }
    const comps = ctx.repo.nodes<ComponentData>(pid, { kind: 'component' }).filter((c) => c.status !== 'retired');
    const chunks: Chunk<BacklogInput>[] = [];
    const keys = [...groups.keys()].sort((a, b) => (a === 'none' ? 1 : b === 'none' ? -1 : a.localeCompare(b, 'en', { numeric: true })));
    for (const key of keys) {
      const groupReqs = byIdOrder(groups.get(key)!).filter((r) => !env.scope || env.scope.has(r.id));
      if (!groupReqs.length) continue;
      const capNode = caps.find((c) => c.data.number === key);
      const subCaps = caps.filter((c) => c.data.number.startsWith(key + '.')).sort((a, b) => a.data.number.localeCompare(b.data.number, 'en', { numeric: true }));
      const reqIds = new Set(groupReqs.map((r) => r.id));
      const compIds = new Set(derives.filter((e) => reqIds.has(e.from)).map((e) => e.to));
      const groupComps = byIdOrder(comps.filter((c) => compIds.has(c.id)));
      const otherComps = byIdOrder(comps.filter((c) => !compIds.has(c.id) && c.status !== 'retired'));
      const refs = emptyRefs();
      for (const c of [...groupComps, ...otherComps]) refs.nodes.add(c.id);
      const s = project.settings;
      const scale = s.estimateScale === 'tshirt' ? 'T-shirt sizes, given as points: XS=1, S=2, M=3, L=5, XL=8' : 'Fibonacci: 1, 2, 3, 5, 8 (13 only if it truly cannot be split)';
      const user = [
        `Project: ${project.name}`,
        `Capability ${key === 'none' ? '(requirements with no capability)' : `${key}: ${capNode?.title ?? ''}`}`,
        subCaps.length ? `Sub-capabilities:\n${subCaps.map((c) => `- ${c.data.number} ${c.title}`).join('\n')}` : 'Sub-capabilities: none',
        `Level names: ${s.levelNames.l1} (epic), ${s.levelNames.l2} (feature), ${s.levelNames.l3} (story), ${s.levelNames.l4} (subtask).`,
        `A feature means: ${s.featureMeaning === 'sub-capability' ? 'one feature per sub-capability' : s.featureMeaning === 'capability' ? 'one feature for the whole capability' : 'a release slice: group stories into the smallest releasable increments'}.`,
        `Estimate scale: ${scale}.`,
        '', '## Requirements', requirementBlock(ctx, pid, groupReqs, refs),
        '', '## Design components', groupComps.length ? groupComps.map((c) => `${c.id} (${c.data.type}, ${c.data.system}, ${c.data.changeType}): ${c.title}`).join('\n') : '(none linked)',
        '', '## Other design components (built under other capabilities; name one only when a story here depends on its step)',
        otherComps.length ? otherComps.map((c) => `${c.id} (${c.data.type}, ${c.data.system}): ${c.title}`).join('\n') : '(none)',
        ...(env.scope ? existingItemsBlock(ctx, pid, reqIds, (n) => n.kind === 'backlog' && (n.data as BacklogData).level === 3, 'stories') : []),
      ].join('\n');
      chunks.push({
        chunkKey: key === 'none' ? 'cap-none' : `cap-${key}`, user, refs,
        input: {
          capability: { number: key, title: capNode?.title ?? (key === 'none' ? 'Other requirements' : `Capability ${key}`), id: capNode?.id },
          subCapabilities: subCaps.map((c) => ({ number: c.data.number, title: c.title })),
          requirements: groupReqs.map((r) => ({ id: r.id, statement: r.data.statement, type: r.data.type, priority: r.data.priority, capabilityRef: r.data.capabilityRef })),
          components: groupComps.map((c) => ({ id: c.id, title: c.title, type: c.data.type, system: c.data.system })),
          levelNames: s.levelNames, featureMeaning: s.featureMeaning, estimateScale: s.estimateScale,
        },
      });
    }
    return { docHash: docHashOf(ctx, pid), chunks };
  },
  heuristic: (chunk) => heuristicBacklog(chunk.input),
  // Sub-tasks are parts of a story and the parent epic belongs to no one part, so neither is listed.
  preview(chunk, output) {
    const capReqs = chunk.input.requirements.map((r) => r.id);
    return [
      { kind: 'backlog', title: output.epic.title, fromIds: capReqs },
      ...output.features.map((f) => ({ kind: 'backlog' as const, title: f.title, fromIds: f.requirementIds.length ? f.requirementIds : capReqs })),
      ...output.stories.map((s) => ({ kind: 'backlog' as const, title: s.title, cites: s.cites, fromIds: s.requirementIds })),
    ];
  },
  reads: (chunk) => {
    const { number, title, id } = chunk.input.capability;
    const label = number === 'none' ? 'requirements with no capability' : `capability ${number}${id ? `, ${title}` : ''}`;
    return { label, sentenceIds: [], itemIds: chunk.input.requirements.map((r) => r.id) };
  },
  apply(w, results, env) {
    const pid = env.project.id;
    const allReqIds = results.flatMap((r) => r.chunk.input.requirements.map((q) => q.id));
    // The parent epic is created once per project; a scoped re-run that does not regenerate it keeps it.
    const existingRoot = w.ctx.repo.nodes<BacklogData>(pid, { kind: 'backlog' }).find((n) => n.data.level === 0 && !w.inPool(n.id));
    const rootId = existingRoot?.id ?? w.put({
      kind: 'backlog', title: `Deliver ${env.project.name}`, reqRefs: allReqIds,
      data: { level: 0, description: `Parent epic for everything delivered from ${env.project.name}.`, acceptance: [], labels: ['parent-epic'] } satisfies BacklogData,
    });
    for (const { chunk, output } of results) {
      const refs = chunk.refs;
      const capReqs = chunk.input.requirements.map((r) => r.id);
      const epicId = w.put({
        kind: 'backlog', title: output.epic.title, reqRefs: capReqs, refs,
        data: { level: 1, description: output.epic.description, acceptance: [], labels: [`capability-${chunk.input.capability.number}`] } satisfies BacklogData,
      });
      w.edge(rootId, epicId, 'parent');
      const featureIds = new Map<string, string>();
      for (const f of output.features) {
        const fid = w.put({
          kind: 'backlog', title: f.title, reqRefs: f.requirementIds.length ? f.requirementIds : capReqs, refs,
          data: { level: 2, description: f.description, acceptance: [], ...(f.capabilityNumber ? { labels: [`capability-${f.capabilityNumber}`] } : {}) } satisfies BacklogData,
        });
        featureIds.set(f.ref, fid);
        w.edge(epicId, fid, 'parent');
      }
      const storyIds = new Map<string, string>();
      for (const s of output.stories) {
        const role = s.asA.replace(/^an?\s+/i, '');
        const description = `As ${/^[aeiou]/i.test(role) ? 'an' : 'a'} ${role}, I want ${s.iWant.replace(/^to\s+/i, 'to ')}, so that ${s.soThat}.`.replace(/\.\.$/, '.');
        const data: BacklogData = {
          level: 3, description, acceptance: s.acceptance.map((a) => ({ given: a.given, when: a.when, then: a.then })),
          estimate: { points: s.points, reasoning: s.estimateReasoning }, workType: s.workType,
        };
        const sid = w.put({ kind: 'backlog', title: s.title, data: data as unknown as Record<string, unknown>, cites: s.cites, reqRefs: s.requirementIds, refs });
        storyIds.set(s.ref, sid);
        w.edge(featureIds.get(s.featureRef ?? '') ?? epicId, sid, 'parent');
        for (const req of w.validRefs(s.requirementIds, refs)) w.edge(req, sid, 'derives');
        if (s.componentRef) {
          const [comp] = w.validRefs([s.componentRef], refs);
          if (comp && w.ctx.repo.node(pid, comp)?.kind === 'component') w.edge(sid, comp, 'implements');
        }
        for (const t of s.subtasks) {
          const tid = w.put({ kind: 'backlog', title: t.title, reqRefs: s.requirementIds, refs, data: { level: 4, description: t.description, acceptance: [] } satisfies BacklogData });
          w.edge(sid, tid, 'parent');
        }
      }
      for (const s of output.stories) for (const dep of s.dependsOn) {
        const to = storyIds.get(dep) ?? (/^STO-\d+$/i.test(dep) ? dep.toUpperCase() : undefined);
        w.edge(storyIds.get(s.ref), to, 'depends-on');
      }
    }
  },
};

/** INVEST check on every story in the project; called by the engine after the backlog is written. */
export function storeInvest(w: { ctx: PlanEnv['ctx']; projectId: string; by: string }): number {
  const repo = w.ctx.repo;
  // Removed items are left as they are and take no part in the check.
  const backlog = repo.nodes<BacklogData>(w.projectId, { kind: 'backlog' }).filter((n) => n.status !== 'retired');
  const checks = investAll(backlog, repo.edges(w.projectId, { type: 'depends-on' }));
  let failing = 0;
  for (const [id, invest] of checks) {
    const n = repo.node<BacklogData>(w.projectId, id)!;
    if (invest.failures.length) failing++;
    if (JSON.stringify(n.data.invest) !== JSON.stringify(invest)) repo.updateNode(w.projectId, id, { data: { ...n.data, invest } }, w.by);
  }
  return failing;
}
