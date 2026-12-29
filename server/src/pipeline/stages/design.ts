// Stage 4 (Design): capability map, components, interfaces, data elements, mappings, future-state
// flows, risks and glossary, all derived from requirements and cited.
import { z } from 'zod';
import type {
  CapabilityData, ComponentData, DataElementData, FlowData, InterfaceData, MappingData, RiskData, TermData,
} from '../../../../shared/types.ts';
import { docHashOf, emptyRefs, PipelineError, requirements, type Chunk, type PlanEnv, type StageDef } from '../common.ts';
import { docHeader, loadDocs, renderSentences, requirementBlock } from '../payload.ts';
import { heuristicDesign } from '../heuristics.ts';
import { countOf, type RawDraft } from '../preview.ts';

export const promptVersion = 'design@2';
export const task = 'design';
/** The supporting document types the Design stage reads (in this order: it sets the letters in the payload). */
export const DESIGN_INPUT_TYPES = ['requirements-sheet', 'file-layout', 'current-state-flow', 'companion-guide'] as const;

const ids = z.array(z.string());
export const designSchema = z.object({
  capabilities: z.array(z.object({
    number: z.string(), title: z.string(), level: z.number().int().min(1).max(4), description: z.string(),
    parent: z.string().nullable(), requirementIds: ids, cites: ids,
  })),
  components: z.array(z.object({
    ref: z.string().describe('Local reference used in dependsOn, e.g. "c1"'),
    title: z.string(),
    type: z.enum(['code', 'stored-procedure', 'configuration', 'business-process', 'training', 'access', 'data', 'infrastructure', 'interface', 'report']),
    system: z.string(), changeType: z.enum(['new', 'changed', 'reused', 'retired']), description: z.string(),
    effortDays: z.number().nullable(), requirementIds: ids, dependsOn: ids, cites: ids,
  })),
  interfaces: z.array(z.object({
    title: z.string(), direction: z.enum(['inbound', 'outbound']), source: z.string(), target: z.string(), protocol: z.string(),
    format: z.string(), frequency: z.string(), volume: z.string().nullable(), errorHandling: z.string(), security: z.string(),
    fileNamePattern: z.string().nullable(), requirementIds: ids, cites: ids,
  })),
  dataElements: z.array(z.object({
    name: z.string(), description: z.string(), dataType: z.string(), length: z.number().nullable(), required: z.boolean(),
    format: z.string().nullable(), allowedValues: ids, start: z.number().nullable(), end: z.number().nullable(),
    record: z.string().nullable(), pii: z.boolean(), rule: z.string().nullable(), requirementIds: ids, cites: ids,
  })),
  mappings: z.array(z.object({
    sourceSystem: z.string(), sourceField: z.string(), targetSystem: z.string(), targetField: z.string(), transformation: z.string(),
    defaultValue: z.string().nullable(), rule: z.string().nullable(),
    changeFromCurrent: z.enum(['new', 'changed', 'unchanged', 'dropped']).nullable(), requirementIds: ids, cites: ids,
  })),
  flows: z.array(z.object({
    title: z.string(), description: z.string(),
    steps: z.array(z.object({
      id: z.string(), lane: z.string(), laneType: z.enum(['people', 'process', 'system']), label: z.string(),
      kind: z.enum(['start', 'step', 'decision', 'end', 'error']), change: z.enum(['new', 'changed', 'unchanged']),
      next: z.array(z.object({ to: z.string(), label: z.string().nullable() })),
    })),
    requirementIds: ids, cites: ids,
  })),
  risks: z.array(z.object({
    title: z.string(), raidType: z.enum(['risk', 'assumption', 'issue', 'dependency']), description: z.string(),
    probability: z.enum(['low', 'medium', 'high']), impact: z.enum(['low', 'medium', 'high']), mitigation: z.string(), owner: z.string(),
    requirementIds: ids, cites: ids,
  })),
  terms: z.array(z.object({ term: z.string(), definition: z.string(), aliases: ids, cites: ids })),
});
export type DesignOutput = z.infer<typeof designSchema>;
export interface DesignInput {
  part: 'all' | 'structure' | 'data';
  requirements: { id: string; statement: string; type: string; priority: string; capabilityRef?: string }[];
  supportLines: { label: string; text: string; docType: string; sectionPath: string[] }[];
  hasCurrentState: boolean;
}

export const system = `You are the solution designer on a delivery team. From an approved set of atomic requirements (and, where given, a file layout and a current-state process flow) you produce the design artefacts a build team works from: a capability map, a component inventory, interfaces, data elements, source-to-target mappings, future-state process flows, design risks and a glossary.

RULES
1. Trace everything. Every item lists the requirement ids it serves in "requirementIds" and/or the sentence labels it rests on in "cites" (as shown: "S-12", "B:S-4"). An item with neither is treated as an unsupported assumption, so only create one when the design truly needs it, and say so in its description.
2. Never invent business facts. Do not make up volumes, deadlines, field lengths, codes or system names the input does not give. When a design needs one, write it as "[to be confirmed]".
3. Capability map: number capabilities hierarchically ("1", "1.1", "1.2", "2" ...). Reuse the capability numbering the requirements already carry (capabilityRef) when present. Level 1 = a top-level business capability (for example "Receive eligibility files"); level 2 = a sub-capability. Every requirement should belong to exactly one leaf capability. "parent" is the parent's number, null for level 1.
4. Components are the real units of change, of any type: code, stored procedures, configuration, business processes, training, access requests, data fixes, infrastructure, interfaces, reports. Give the owning system, whether it is new, changed, reused or retired, a one-paragraph description, a rough effort in days (null if you cannot judge) and dependsOn (other components' refs).
5. Interfaces: one per file or feed or API. Direction is relative to the system being built.
6. Data elements: one per field of the layout the new solution receives (when both a current and a new layout are given, the new one only). Copy start and end positions, length, format, allowed values and the required flag exactly as the layout gives them, and set "record" to the record the field belongs to (for example "Header (HDR)"). Mark pii true for names, dates of birth, member or subscriber ids, government ids, addresses, phone numbers and emails.
7. Source-to-target mappings: one per target field, with the transformation in plain words. When both a current (legacy) layout and a new layout are given, map every field of the new layout from its legacy source field: sourceSystem is the legacy layout, targetSystem the new layout; changeFromCurrent is "unchanged" when name, format and codes carry over as they are, "changed" when the format, length, codes or meaning change (say how in the transformation), and "new" when the legacy layout has no source for it (sourceField "(none)"). Add one row with changeFromCurrent "dropped" for each legacy field that has no target in the new layout. When there is no current layout, set changeFromCurrent null.
8. Future-state flows: swim lanes with laneType people (a role or team), process (a manual or business procedure, for example a work queue or a review), or system (an application). Use all three where the process has them. Each step has a short id ("s1"), a label, a kind (start, step, decision, end, error), whether it is new, changed or unchanged compared with today, and next links (decisions label their branches "Yes"/"No" or the condition). Always include at least: (a) end-to-end file intake from receipt to load and acknowledgement, and (b) error and reject handling. Add more flows when the requirements describe other processes.
9. Risks: design and delivery risks, with probability, impact, a concrete mitigation and an owning role.
10. Glossary: terms and acronyms a new team member would need, defined from the documents.
11. Plain English throughout. Keep descriptions short and specific.
12. The user message says which part to produce. "structure" = capabilities, components, interfaces, flows, risks, terms (dataElements and mappings empty). "data" = dataElements and mappings only (all other lists empty). "all" = everything.

OUTPUT
JSON matching the schema. Empty lists are allowed.

WORKED EXAMPLE 1 (eligibility file intake, part "structure", excerpt)
Input:
REQ-001 (interface; must; cap 1.1): The Enrollment Hub shall receive a weekly full eligibility file from each sending plan over SFTP.
REQ-002 (business-rule; must; cap 1.2): The Enrollment Hub shall reject a record whose member id is not 11 digits.
Output (excerpt):
{"capabilities":[
 {"number":"1","title":"Eligibility file intake","level":1,"description":"Receive, validate and load plan eligibility files.","parent":null,"requirementIds":[],"cites":[]},
 {"number":"1.1","title":"Receive eligibility files","level":2,"description":"Accept weekly full files from sending plans.","parent":"1","requirementIds":["REQ-001"],"cites":[]},
 {"number":"1.2","title":"Validate member records","level":2,"description":"Apply record-level validation rules.","parent":"1","requirementIds":["REQ-002"],"cites":[]}],
 "components":[
 {"ref":"c1","title":"SFTP landing zone for plan files","type":"infrastructure","system":"Enrollment Hub","changeType":"changed","description":"Add a per-plan inbound folder with the agreed permissions.","effortDays":2,"requirementIds":["REQ-001"],"dependsOn":[],"cites":[]},
 {"ref":"c2","title":"Member record validator","type":"code","system":"Enrollment Hub","changeType":"new","description":"Applies the record rules, including the 11-digit member id check, and writes rejects with reasons.","effortDays":5,"requirementIds":["REQ-002"],"dependsOn":["c1"],"cites":[]}],
 "flows":[{"title":"Eligibility file intake (future state)","description":"From file arrival to load and acknowledgement.","requirementIds":["REQ-001","REQ-002"],"cites":[],"steps":[
  {"id":"s1","lane":"Sending plan","laneType":"people","label":"Send weekly file","kind":"start","change":"unchanged","next":[{"to":"s2","label":null}]},
  {"id":"s2","lane":"Enrollment Hub","laneType":"system","label":"Validate records","kind":"decision","change":"new","next":[{"to":"s3","label":"Valid"},{"to":"s4","label":"Invalid"}]},
  {"id":"s3","lane":"Enrollment Hub","laneType":"system","label":"Load members","kind":"end","change":"changed","next":[]},
  {"id":"s4","lane":"Enrollment Hub","laneType":"system","label":"Write reject with reason","kind":"error","change":"new","next":[]}]}]}

WORKED EXAMPLE 2 (part "data", from a file layout)
Input:
[B:S-7] (table row) Field: Member ID | Start: 1 | End: 11 | Type: Numeric | Required: Y
Output (excerpt):
{"dataElements":[{"name":"Member ID","description":"Plan-assigned member identifier.","dataType":"numeric","length":11,"required":true,"format":"11 digits","allowedValues":[],"start":1,"end":11,"record":"Member detail","pii":true,"rule":"Reject the record when not exactly 11 digits.","requirementIds":["REQ-002"],"cites":["B:S-7"]}],
 "mappings":[{"sourceSystem":"Plan eligibility file","sourceField":"Member ID","targetSystem":"Enrollment Hub member table","targetField":"member_id","transformation":"Copy as text, keeping leading zeros.","defaultValue":null,"rule":null,"changeFromCurrent":null,"requirementIds":["REQ-002"],"cites":["B:S-7"]}]}`;

/**
 * On a stale-only run (after a document change) the model sees only the requirements around the change, so it is
 * shown the design that already exists: items to re-check, and items to reuse by their exact name instead of
 * designing a second copy. An item given with its exact existing name keeps its id.
 */
function existingDesign(env: PlanEnv, part: DesignInput['part']): string[] {
  const kinds = part === 'data' ? ['data-element', 'mapping'] : ['capability', 'component', 'interface', 'flow', 'risk', 'term'];
  const items = env.ctx.repo.nodes(env.project.id).filter((n) => n.stage === 'design' && kinds.includes(n.kind) && n.status !== 'retired')
    .sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind) || a.id.localeCompare(b.id, undefined, { numeric: true }));
  if (!items.length) return [];
  const line = (n: (typeof items)[number]) => {
    const d = n.data as Record<string, unknown>;
    const extra = n.kind === 'capability' ? ` (capability ${String(d.number)})` : n.kind === 'component' ? ` (${String(d.system ?? '')}, ${String(d.changeType ?? '')})` : '';
    return `- ${n.kind} "${n.title}"${extra}`;
  };
  const recheck = items.filter((n) => n.status === 'stale').map(line);
  const keep = items.filter((n) => n.status !== 'stale').map(line);
  return [
    '', '## Existing design (this is a re-run after a change to the source document)',
    'Give only the items the requirements above need. Where an existing item is the same thing, use its exact name below (and its capability number); never design a second item for something already listed under another name.',
    ...(recheck.length ? ['', '### Affected by the change: re-check these and give them again, updated, if they still apply', ...recheck] : []),
    ...(keep.length ? ['', '### Not affected: reuse by exact name when needed, do not change', ...keep] : []),
  ];
}

export const designStage: StageDef<DesignOutput, DesignInput> = {
  stage: 'design', task, promptVersion, system, schema: designSchema,
  plan(env: PlanEnv) {
    const { ctx, project } = env;
    const reqs = requirements(ctx, project.id).filter((r) => !env.scope || env.scope.has(r.id));
    if (!reqs.length && !env.scope) throw new PipelineError('invalid', 'There are no requirements to design from yet. Run and approve the earlier stages first.');
    const allDocs = loadDocs(ctx, project.id, [...DESIGN_INPUT_TYPES]).filter((d) => d.letter !== 'A');
    const hasLayout = allDocs.some((d) => d.doc.docType === 'file-layout');
    const hasCurrentState = allDocs.some((d) => d.doc.docType === 'current-state-flow');
    const split = hasLayout || reqs.length > 80;
    const parts: DesignInput['part'][] = split ? ['structure', 'data'] : ['all'];
    // Each part reads only the documents it needs: the structure part the capability map, the current-state flow and
    // the partner's companion guide; the data part the file layouts. The requirement rows of the sheet are already
    // in the requirements, so only its capability map is kept.
    const docsFor = (part: DesignInput['part']) => allDocs
      .filter((d) => part === 'all' || (part === 'data' ? d.doc.docType === 'file-layout' : d.doc.docType !== 'file-layout'))
      .map((d) => d.doc.docType === 'requirements-sheet' ? { ...d, sentences: d.sentences.filter((x) => /capabilit/i.test(x.sectionPath.join(' '))) } : d)
      .filter((d) => d.sentences.length);
    const chunks: Chunk<DesignInput>[] = parts.map((part) => {
      const docs = docsFor(part);
      const refs = emptyRefs();
      for (const r of reqs) refs.nodes.add(r.id);
      // Supporting sentences keep their letters; the primary doc's own sentences are reached through requirements.
      const blocks = docs.map((d) => `${docHeader(d)}\n${renderSentences(d.letter, d.sentences, refs)}`);
      const supportLines = docs.flatMap((d) => d.sentences.map((s) => ({ label: `${d.letter}:S-${s.idx}`, text: s.text, docType: d.doc.docType, sectionPath: s.sectionPath })));
      // Requirements carry their own source sentence labels, so those are citable too.
      const letters = new Map(docs.map((d) => [d.doc.id, d.letter] as [string, string]));
      const reqText = requirementBlock(ctx, project.id, reqs, refs, letters);
      const user = [
        `Project: ${project.name}`,
        `Part to produce: ${part}`,
        hasCurrentState ? 'A current-state flow is provided: mark flow steps and mappings against it.' : 'No current-state flow is provided: set changeFromCurrent to null and judge "change" from the requirements.',
        '', '## Requirements (with their source sentence labels)', reqText,
        ...(blocks.length ? ['', ...blocks] : []),
        ...(env.scope ? existingDesign(env, part) : []),
      ].join('\n');
      return {
        chunkKey: part, user, refs,
        input: { part, requirements: reqs.map((r) => ({ id: r.id, statement: r.data.statement, type: r.data.type, priority: r.data.priority, capabilityRef: r.data.capabilityRef })), supportLines, hasCurrentState },
      };
    });
    return { docHash: docHashOf(ctx, project.id), chunks };
  },
  heuristic: (chunk) => heuristicDesign(chunk.input),
  preview(_chunk, output) {
    const draft = (kind: RawDraft['kind'], title: string, x: { cites: string[]; requirementIds?: string[] }): RawDraft => ({ kind, title, cites: x.cites, fromIds: x.requirementIds ?? [] });
    // A capability number given twice is stored once, as in `apply`.
    const numbers = new Set<string>();
    const caps = [...output.capabilities].sort((a, b) => a.level - b.level || a.number.localeCompare(b.number, 'en', { numeric: true })).filter((c) => {
      const number = c.number.trim().replace(/\.$/, '');
      if (numbers.has(number)) return false;
      numbers.add(number);
      return true;
    });
    return [
      ...caps.map((c) => draft('capability', c.title, c)),
      ...output.components.map((c) => draft('component', c.title, c)),
      ...output.interfaces.map((i) => draft('interface', i.title, i)),
      ...output.dataElements.map((d) => draft('data-element', d.name, d)),
      ...output.mappings.map((m) => draft('mapping', `${m.sourceField} to ${m.targetSystem}.${m.targetField}`, m)),
      ...output.flows.map((f) => draft('flow', f.title, f)),
      ...output.risks.map((k) => draft('risk', k.title, k)),
      ...output.terms.map((t) => draft('term', t.term, t)),
    ];
  },
  reads: (chunk) => {
    const ids = chunk.input.requirements.map((r) => r.id);
    const purpose = { all: '', structure: ', for the structure', data: ', for the data fields' }[chunk.input.part];
    return { label: `${countOf(ids.length, 'requirement')}${purpose}`, sentenceIds: [], itemIds: ids };
  },
  apply(w, results) {
    for (const { chunk, output } of results) {
      const refs = chunk.refs;
      // Capabilities: parents first so parent edges can be drawn.
      const caps = [...output.capabilities].sort((a, b) => a.level - b.level || a.number.localeCompare(b.number, 'en', { numeric: true }));
      const capIds = new Map<string, string>();
      for (const c of caps) {
        const number = c.number.trim().replace(/\.$/, '');
        if (capIds.has(number)) continue;
        const data: CapabilityData = { number, level: c.level, description: c.description };
        const id = w.put({ kind: 'capability', id: `CAP-${number}`, title: c.title, data: data as unknown as Record<string, unknown>, cites: c.cites, reqRefs: c.requirementIds, refs });
        capIds.set(number, id);
        const parentNo = c.parent?.trim() || (number.includes('.') ? number.slice(0, number.lastIndexOf('.')) : '');
        if (parentNo) w.edge(capIds.get(parentNo) ?? (w.ctx.repo.node(w.projectId, `CAP-${parentNo}`) ? `CAP-${parentNo}` : undefined), id, 'parent');
        for (const req of w.validRefs(c.requirementIds, refs)) w.edge(req, id, 'derives');
      }
      const compIds = new Map<string, string>();
      for (const c of output.components) {
        const data: ComponentData = { type: c.type, description: c.description, system: c.system, changeType: c.changeType, ...(c.effortDays != null ? { effortDays: c.effortDays } : {}) };
        const id = w.put({ kind: 'component', title: c.title, data: data as unknown as Record<string, unknown>, cites: c.cites, reqRefs: c.requirementIds, refs });
        compIds.set(c.ref, id);
        for (const req of w.validRefs(c.requirementIds, refs)) w.edge(req, id, 'derives');
      }
      for (const c of output.components) for (const dep of c.dependsOn) w.edge(compIds.get(c.ref), compIds.get(dep) ?? (dep.toUpperCase().startsWith('CMP-') ? dep.toUpperCase() : undefined), 'depends-on');
      const simple = <D extends object>(kind: 'interface' | 'data-element' | 'mapping' | 'flow' | 'risk' | 'term', title: string, data: D, cites: string[], reqIds: string[]) => {
        const id = w.put({ kind, title, data: data as unknown as Record<string, unknown>, cites, reqRefs: reqIds, refs });
        for (const req of w.validRefs(reqIds, refs)) w.edge(req, id, kind === 'risk' ? 'raises' : 'derives');
        return id;
      };
      for (const i of output.interfaces) {
        const data: InterfaceData = {
          direction: i.direction, source: i.source, target: i.target, protocol: i.protocol, format: i.format, frequency: i.frequency,
          errorHandling: i.errorHandling, security: i.security, ...(i.volume ? { volume: i.volume } : {}), ...(i.fileNamePattern ? { fileNamePattern: i.fileNamePattern } : {}),
        };
        simple('interface', i.title, data, i.cites, i.requirementIds);
      }
      for (const d of output.dataElements) {
        const data: DataElementData = {
          name: d.name, description: d.description, dataType: d.dataType, required: d.required, pii: d.pii,
          ...(d.length != null ? { length: d.length } : {}), ...(d.format ? { format: d.format } : {}),
          ...(d.allowedValues.length ? { allowedValues: d.allowedValues } : {}),
          ...(d.start != null && d.end != null ? { position: { start: d.start, end: d.end } } : {}),
          ...(d.record ? { record: d.record } : {}), ...(d.rule ? { rule: d.rule } : {}),
        };
        simple('data-element', d.name, data, d.cites, d.requirementIds);
      }
      for (const m of output.mappings) {
        const data: MappingData = {
          sourceSystem: m.sourceSystem, sourceField: m.sourceField, targetSystem: m.targetSystem, targetField: m.targetField, transformation: m.transformation,
          ...(m.defaultValue ? { defaultValue: m.defaultValue } : {}), ...(m.rule ? { rule: m.rule } : {}), ...(m.changeFromCurrent ? { changeFromCurrent: m.changeFromCurrent } : {}),
        };
        simple('mapping', `${m.sourceField} to ${m.targetSystem}.${m.targetField}`, data, m.cites, m.requirementIds);
      }
      for (const f of output.flows) {
        const stepIds = new Set(f.steps.map((s) => s.id));
        const data: FlowData = {
          description: f.description, state: 'future',
          steps: f.steps.map((s) => ({ id: s.id, lane: s.lane, laneType: s.laneType, label: s.label, kind: s.kind, change: s.change, next: s.next.filter((n) => stepIds.has(n.to)).map((n) => ({ to: n.to, ...(n.label ? { label: n.label } : {}) })) })),
        };
        simple('flow', f.title, data, f.cites, f.requirementIds);
      }
      for (const k of output.risks) {
        const data: RiskData = { raidType: k.raidType, description: k.description, probability: k.probability, impact: k.impact, mitigation: k.mitigation, owner: k.owner };
        simple('risk', k.title, data, k.cites, k.requirementIds);
      }
      for (const t of output.terms) {
        const data: TermData = { definition: t.definition, ...(t.aliases.length ? { aliases: t.aliases } : {}) };
        simple('term', t.term, data, t.cites, []);
      }
    }
  },
};
