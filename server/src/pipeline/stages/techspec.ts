// Stage 7 (Documents): draft the technical specification one top-level template section at a time.
// Everything else in the Documents stage is rendered from the graph by the documents area.
import { z } from 'zod';
import type { DocBlock, GraphNode, NodeKind, OutlineNode, RequirementData, SectionData, Sentence } from '../../../../shared/types.ts';
import { byIdOrder, currentSentences, docHashOf, emptyRefs, tokens, type Chunk, type PlanEnv, type StageDef } from '../common.ts';
import { heuristicTechspec } from '../heuristics.ts';

export const promptVersion = 'techspec@3';
export const task = 'techspec';
/** The source document type the Documents stage reads: the newest spec template sets the Technical Specification outline. */
export const TEMPLATE_TYPES = ['spec-template'] as const;

export const BUILT_IN_OUTLINE = [
  'Purpose and Scope', 'System Context', 'Interfaces', 'File Layout and Data Elements', 'Validation Rules', 'Transformation and Mapping',
  'Load Processing', 'Error Handling and Rejects', 'Acknowledgements', 'Scheduling and Volumes', 'Security and Privacy',
  'Operational Monitoring', 'Assumptions and Open Questions',
];

const refList = z.array(z.string());
export const techspecSchema = z.object({
  heading: z.string(),
  blocks: z.array(z.object({
    kind: z.enum(['h', 'p', 'list', 'table', 'callout']),
    level: z.number().int().min(2).max(3).nullable(),
    text: z.string().nullable(),
    ordered: z.boolean().nullable(),
    items: z.array(z.object({ text: z.string(), refs: refList, assumption: z.boolean() })).nullable(),
    columns: z.array(z.string()).nullable(),
    rows: z.array(z.object({ cells: z.array(z.string()), refs: refList, assumption: z.boolean() })).nullable(),
    tone: z.enum(['question', 'assumption', 'risk', 'info']).nullable(),
    refs: refList,
    assumption: z.boolean(),
  })),
  carried: z.enum(['carried', 'changed', 'new']),
  changeNote: z.string(),
});
export type TechspecOutput = z.infer<typeof techspecSchema>;
export interface TechspecInput {
  sectionKey: string; heading: string; order: number; templateText: string[];
  slice: { id: string; kind: NodeKind; title: string; detail: string }[];
}

export const system = `You are the technical writer and solution architect drafting one section of a technical specification for a delivery team. The specification is built from a project graph of approved requirements, design items, questions and risks. You write the section as a clean, final document a build team and a reviewer will read.

RULES
1. Write only the section you are given, under its heading. Use sub-headings (kind "h", level 2 or 3) when the template has them or the content needs them.
2. Every paragraph, list item and table row lists in "refs" the graph ids (REQ-012, CMP-03, IF-01, DE-004, MAP-002, FLW-01, Q-02, RSK-01 ...) it is based on. Use only ids from the graph slice you are given.
3. Never invent. If the section needs a fact the graph does not hold (a volume, a schedule, a host name), say so plainly and mark that block "assumption": true, or add a callout with tone "question". A block with no refs must be marked assumption.
4. Prefer tables for structured facts (fields, mappings, interfaces, error codes) and short paragraphs for behaviour. Plain English, present tense, no marketing words, no filler.
5. Prior-generation text: the message gives the template's own text for this section (what the previous system did). Judge the tag on behaviour, not on whether the template has a heading:
   - "new": the prior generation did not do this at all, including when its text says so (for example "the current intake sends no acknowledgement"), or the template has nothing for this section.
   - "carried": the behaviour stays essentially the same, even when inputs are renamed or reformatted (for example the same target tables are loaded the same way from renamed source fields).
   - "changed": the behaviour exists today and works differently in the new solution.
   Use the tag that fits most of the section, and say in "changeNote" (one sentence) what is carried, what changes and what is new.
6. Keep what still holds. Where the prior-generation text describes something the graph does not replace or contradict (target tables and columns, job steps, operational procedures), carry it into the section, updated to the new names, and mark it "assumption": true with "(carried from the prior-generation specification; confirm)" at the end of the text unless a graph id confirms it. Where the graph changes it, describe the new behaviour and, when it helps the reader, what it replaces.
7. Do not copy template instructions ("Describe the ... here") into the document; replace them with the real content.
8. Fields you do not use are null (for example "items" on a paragraph). "refs" and "assumption" are always present.

OUTPUT
JSON: { "heading", "blocks": [...], "carried", "changeNote" }.

WORKED EXAMPLE 1 (section "Validation Rules", eligibility file intake)
Template text: "List the record-level edits applied to the inbound file. Today: member id must be numeric."
Graph slice: REQ-002 (requirement): The Enrollment Hub shall reject a record whose member id is not 11 digits. | DE-001 (data-element): Member ID, numeric, 11, positions 1-11
Output:
{"heading":"Validation Rules","blocks":[
 {"kind":"p","level":null,"text":"Each record in the inbound eligibility file is validated before load. A record that fails any rule is rejected with its reason; the rest of the file continues.","ordered":null,"items":null,"columns":null,"rows":null,"tone":null,"refs":["REQ-002"],"assumption":false},
 {"kind":"table","level":null,"text":null,"ordered":null,"items":null,"columns":["Field","Rule","On failure"],"rows":[{"cells":["Member ID (positions 1-11)","Exactly 11 digits","Reject the record"],"refs":["REQ-002","DE-001"],"assumption":false}],"tone":null,"refs":["REQ-002","DE-001"],"assumption":false}],
 "carried":"changed","changeNote":"The member id rule tightens from numeric to exactly 11 digits."}

WORKED EXAMPLE 2 (section "Scheduling and Volumes" with a missing fact)
Graph slice: REQ-010 (requirement): The sending plan shall send a full eligibility file each week. | Q-03 (question): How many member records does a typical weekly file contain?
Output:
{"heading":"Scheduling and Volumes","blocks":[
 {"kind":"p","level":null,"text":"Each sending plan sends one full eligibility file per week.","ordered":null,"items":null,"columns":null,"rows":null,"tone":null,"refs":["REQ-010"],"assumption":false},
 {"kind":"callout","level":null,"text":"Expected file volumes are not yet known; the load design assumes they are confirmed before performance testing.","ordered":null,"items":null,"columns":null,"rows":null,"tone":"question","refs":["Q-03"],"assumption":true}],
 "carried":"new","changeNote":"The template had no scheduling section."}`;

const SECTION_KINDS: { match: RegExp; kinds: NodeKind[]; reqFilter?: (r: RequirementData) => boolean }[] = [
  { match: /purpose|scope|overview|introduction/i, kinds: ['capability'], reqFilter: (r) => r.priority === 'must' },
  { match: /context|architecture|component|system/i, kinds: ['component', 'interface', 'capability'] },
  { match: /interface|integration|feed/i, kinds: ['interface'], reqFilter: (r) => r.type === 'interface' },
  { match: /layout|data element|field|dictionary|record/i, kinds: ['data-element'], reqFilter: (r) => r.type === 'data-element' },
  { match: /validat|edit/i, kinds: ['data-element'], reqFilter: (r) => r.type === 'business-rule' || r.type === 'data-element' },
  { match: /transform|mapping|map/i, kinds: ['mapping'] },
  { match: /load|process/i, kinds: ['component', 'flow'], reqFilter: (r) => /load|apply|update|process/i.test(r.statement) },
  { match: /error|reject|exception/i, kinds: ['flow'], reqFilter: (r) => r.type === 'error-handling' },
  { match: /acknowledg|response|confirm/i, kinds: ['interface'], reqFilter: (r) => /acknowledg|confirm|response/i.test(r.statement) },
  { match: /schedul|volume|timing|frequenc|performance/i, kinds: ['interface'], reqFilter: (r) => r.type === 'non-functional' },
  { match: /security|privacy|access|encrypt/i, kinds: ['data-element'], reqFilter: (r) => r.type === 'non-functional' && /secur|encrypt|access|privacy|mask|retain|retention/i.test(r.statement) },
  { match: /monitor|operat|alert|support/i, kinds: ['component'], reqFilter: (r) => r.type === 'non-functional' || /monitor|alert|report/i.test(r.statement) },
  { match: /assumption|question|risk|issue/i, kinds: ['question', 'risk'] },
];

function detailOf(n: GraphNode): string {
  const d = n.data as Record<string, unknown>;
  const pick = ['statement', 'description', 'dataType', 'length', 'format', 'rule', 'transformation', 'direction', 'protocol', 'frequency', 'question', 'addressedTo', 'mitigation', 'answer']
    .filter((k) => d[k] !== undefined && d[k] !== '').map((k) => `${k}: ${String(d[k])}`);
  if (d.position && typeof d.position === 'object') pick.push(`positions: ${(d.position as { start: number }).start}-${(d.position as { end: number }).end}`);
  return pick.join('; ').slice(0, 400);
}

/** Pick the graph nodes relevant to a section heading. Exported for the evals and tests. */
export function sliceFor(heading: string, all: GraphNode[], limit = 90): GraphNode[] {
  const reqs = all.filter((n) => n.kind === 'requirement') as GraphNode<RequirementData>[];
  const picked = new Map<string, GraphNode>();
  for (const rule of SECTION_KINDS) {
    if (!rule.match.test(heading)) continue;
    for (const n of all) if (rule.kinds.includes(n.kind)) picked.set(n.id, n);
    if (rule.reqFilter) for (const r of reqs) if (rule.reqFilter(r.data)) picked.set(r.id, r);
  }
  if (picked.size < 5) {
    const words = new Set(tokens(heading).filter((t) => t.length > 3));
    for (const n of all) {
      if (n.kind === 'section' || n.kind === 'test' || n.kind === 'backlog') continue;
      const text = `${n.title} ${detailOf(n)}`.toLowerCase();
      if ([...words].some((w) => text.includes(w.slice(0, Math.max(4, w.length - 2))))) picked.set(n.id, n);
    }
  }
  // Requirements first, so a section with many design items (53 data elements) still sees its requirements.
  const all2 = byIdOrder([...picked.values()]);
  return [...all2.filter((n) => n.kind === 'requirement'), ...all2.filter((n) => n.kind !== 'requirement')].slice(0, limit);
}

export interface SectionPlan { key: string; heading: string; order: number; text: string[] }

export function templateSections(outline: OutlineNode[], sentences: Sentence[]): SectionPlan[] {
  if (!outline.length) return [];
  const top = Math.min(...outline.map((o) => o.level));
  let tops = outline.filter((o) => o.level === top);
  // A single top-level heading is the document's title (a Markdown "# Title" over "## 1. Purpose" sections): the
  // sections are the next level down.
  if (tops.length === 1) {
    const rest = outline.filter((o) => o.level > top);
    if (rest.length > 1) { const next = Math.min(...rest.map((o) => o.level)); tops = rest.filter((o) => o.level === next); }
  }
  // A title page (document title, issue date) sits before section 1: it is not part of the outline.
  const first = tops.findIndex((o) => (o.number ?? '').replace(/\.$/, '') === '1');
  if (first > 0) tops = tops.slice(first);
  return tops.map((o, i) => {
    const key = o.number ? o.number.replace(/\.$/, '') : o.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
    const text = sentences.filter((s) => s.idx >= o.firstSentence && s.idx <= o.lastSentence && s.kind !== 'heading').map((s) => s.text);
    return { key, heading: o.title, order: i + 1, text };
  });
}

const STAGE_PLAIN: Record<string, string> = {
  understand: 'requirements extraction', intake: 'document intake', quality: 'quality review', 'quality gate': 'quality review',
  design: 'solution design', backlog: 'backlog preparation', tests: 'test design', 'test cases': 'test design',
  documents: 'document drafting', plan: 'delivery planning',
};

/** Keep the capital of the replaced word on its replacement. */
function likeCase(from: string, to: string): string {
  return /^[A-Z]/.test(from) ? to[0].toUpperCase() + to.slice(1) : to;
}

/**
 * The model sometimes uses the tool's own words: "the graph" (the project's record of requirements and design),
 * stage names ("the Understand stage"), "quality gate", "node", "heuristic", "stale". A reader of the document
 * never saw any of these, so they are replaced with plain words. Ids, numbers and other text are left alone.
 */
export function plainWords(text: string): string {
  if (!text) return text;
  return text
    .replace(/\b(?:the )?(?:project )?graph (ids?)\b/gi, (m, ids: string) => likeCase(m, `reference ${ids.toLowerCase()}`))
    .replace(/\b(the|this) (?:project )?graph(?: slice)?\b/gi, (_m, art: string) => `${art} source material`)
    .replace(/\bproject graph\b/gi, (m) => likeCase(m, 'source material'))
    .replace(/\bgraph\b/gi, (m) => likeCase(m, 'source material'))
    .replace(/\bat the quality[- ]gate\b/gi, (m) => likeCase(m, 'during the quality review'))
    .replace(/\b(?:the )?(Understand|Intake|Quality gate|Quality|Design|Backlog|Test cases|Tests|Documents|Plan) stage\b/g,
      (m, s: string) => likeCase(m, STAGE_PLAIN[s.toLowerCase()] ?? s.toLowerCase()))
    .replace(/\bquality[- ]gate\b/gi, (m) => likeCase(m, 'quality review'))
    .replace(/\bheuristically\b/gi, (m) => likeCase(m, 'by rule'))
    .replace(/\bheuristics?\b/gi, (m) => likeCase(m, 'rule-based'))
    .replace(/\bnodes\b/gi, (m) => likeCase(m, 'items'))
    .replace(/\bnode\b/gi, (m) => likeCase(m, 'item'))
    .replace(/\bstale\b/gi, (m) => likeCase(m, 'out of date'));
}

export const techspecStage: StageDef<TechspecOutput, TechspecInput> = {
  stage: 'documents', task, promptVersion, system, schema: techspecSchema,
  owns: (n) => n.kind === 'section' && n.stage === 'documents' && (n.data as SectionData).docType === 'tech-spec',
  plan(env: PlanEnv) {
    const { ctx, project } = env;
    const pid = project.id;
    const template = ctx.repo.listDocs(pid).filter((d) => (TEMPLATE_TYPES as readonly string[]).includes(d.docType)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    let sections: SectionPlan[] = [];
    if (template) {
      const cur = currentSentences(ctx, template);
      if (cur) sections = templateSections(cur.outline, cur.sentences);
    }
    if (!sections.length) sections = BUILT_IN_OUTLINE.map((h, i) => ({ key: String(i + 1), heading: h, order: i + 1, text: [] }));
    const graph = ctx.repo.nodes(pid).filter((n) => n.status !== 'retired' && n.kind !== 'section');
    const scopeIds = env.scope;
    // On a stale-only run, a section is rewritten when it is stale itself (it refers to a changed item) or when its
    // slice holds a requirement in scope (an added requirement it should now cover).
    const staleKeys = new Set(ctx.repo.nodes<SectionData>(pid, { kind: 'section' })
      .filter((n) => n.status === 'stale' && n.data.docType === 'tech-spec').map((n) => String(n.data.sectionKey)));
    const chunks: Chunk<TechspecInput>[] = [];
    for (const s of sections) {
      const slice = sliceFor(s.heading, graph);
      if (scopeIds && !staleKeys.has(s.key) && !slice.some((n) => scopeIds.has(n.id))) continue;
      const refs = emptyRefs();
      for (const n of slice) refs.nodes.add(n.id);
      const user = [
        `Project: ${project.name}`,
        `Section ${s.key}: ${s.heading}`,
        '', '## Template text for this section (prior generation)',
        s.text.length ? s.text.join('\n') : '(the template has no text for this section)',
        '', '## Graph slice',
        slice.length ? slice.map((n) => `${n.id} (${n.kind}${n.assumption ? ', assumption' : ''}): ${n.title}${detailOf(n) ? ' | ' + detailOf(n) : ''}`).join('\n') : '(nothing in the graph relates to this section)',
      ].join('\n');
      chunks.push({
        chunkKey: `sec-${s.key}`, user, refs,
        input: { sectionKey: s.key, heading: s.heading, order: s.order, templateText: s.text, slice: slice.map((n) => ({ id: n.id, kind: n.kind, title: n.title, detail: detailOf(n) })) },
      });
    }
    return { docHash: docHashOf(ctx, pid), chunks };
  },
  heuristic: (chunk) => heuristicTechspec(chunk.input),
  preview(chunk, output) {
    const kindOf = new Map(chunk.input.slice.map((n) => [n.id, n.kind] as const));
    const named = new Set<string>();
    const add = (refs: string[]) => { for (const r of refs) { const id = r.trim().toUpperCase(); if (kindOf.has(id)) named.add(id); } };
    for (const b of output.blocks) {
      add(b.refs);
      if (b.kind === 'list') for (const it of b.items ?? []) add(it.refs);
      if (b.kind === 'table' && b.columns?.length) for (const row of b.rows ?? []) add(row.refs);
    }
    // The requirements it names; a section that names only design items is still not an assumption, so it lists those.
    const reqs = [...named].filter((id) => kindOf.get(id) === 'requirement');
    return [{ kind: 'section', title: output.heading || chunk.input.heading, fromIds: reqs.length ? reqs : [...named] }];
  },
  reads: (chunk) => ({ label: `the section "${chunk.input.heading}"`, sentenceIds: [], itemIds: chunk.input.slice.filter((n) => n.kind === 'requirement').map((n) => n.id) }),
  apply(w, results) {
    for (const { chunk, output } of results) {
      const key = chunk.input.sectionKey;
      const used = new Set<string>();
      const keepRefs = (refs: string[]) => { const v = w.validRefs(refs, chunk.refs).filter((id) => chunk.refs.nodes.has(id)); v.forEach((id) => used.add(id)); return v; };
      const body: DocBlock[] = [];
      output.blocks.forEach((raw, i) => {
        const b = { ...raw, text: raw.text ? plainWords(raw.text) : raw.text, items: raw.items?.map((it) => ({ ...it, text: plainWords(it.text) })), rows: raw.rows?.map((row) => ({ ...row, cells: row.cells.map(plainWords) })) };
        const id = `ts-${key}-b${i + 1}`;
        const refs = keepRefs(b.refs);
        const assumption = b.assumption || refs.length === 0;
        if (b.kind === 'h' && b.text) body.push({ id, t: 'h', level: (b.level === 3 ? 3 : 2), text: b.text });
        else if (b.kind === 'p' && b.text) body.push({ id, t: 'p', text: b.text, refs, ...(assumption ? { assumption: true, confidence: 'low' as const } : {}) });
        else if (b.kind === 'list' && b.items?.length) body.push({ id, t: 'list', ordered: !!b.ordered, items: b.items.map((it) => { const r = keepRefs(it.refs); return { text: it.text, refs: r, ...(it.assumption || !r.length ? { assumption: true } : {}) }; }) });
        else if (b.kind === 'table' && b.columns?.length && b.rows) body.push({ id, t: 'table', columns: b.columns, rows: b.rows.map((row) => { const r = keepRefs(row.refs); return { cells: row.cells, refs: r, ...(row.assumption || !r.length ? { assumption: true } : {}) }; }) });
        else if (b.kind === 'callout' && b.text) body.push({ id, t: 'callout', tone: b.tone ?? (assumption ? 'assumption' : 'info'), text: b.text, refs });
      });
      const data: SectionData & { changeNote: string } = {
        docType: 'tech-spec', sectionKey: key, heading: output.heading || chunk.input.heading, order: chunk.input.order, body, carried: output.carried, changeNote: output.changeNote,
      };
      const reqIds = [...used].filter((id) => w.ctx.repo.node(w.projectId, id)?.kind === 'requirement');
      const nodeId = w.put({ kind: 'section', title: data.heading, data: data as unknown as Record<string, unknown>, reqRefs: [...used], refs: chunk.refs });
      for (const r of reqIds) w.edge(r, nodeId, 'derives');
    }
  },
};
