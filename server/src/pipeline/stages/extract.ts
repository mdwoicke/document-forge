// Stage 2 (Understand): extract atomic requirements from the primary document and its supporting docs.
import { z } from 'zod';
import type { RequirementData, Sentence } from '../../../../shared/types.ts';
import { emptyRefs, normLabel, PipelineError, primaryOrFail, similarity, type Chunk, type PlanEnv, type StageDef } from '../common.ts';
import { byTopSection, docHeader, loadDocs, renderSentences, type DocSlice } from '../payload.ts';
import { heuristicExtract } from '../heuristics.ts';
import { countOf } from '../preview.ts';

export const promptVersion = 'extract@2';
export const task = 'extract';
// Only documents that state requirements are read here. File layouts feed the design stage (data elements and
// mappings); the companion guide and meeting notes feed the quality gate as context, where their answers and
// contradictions are checked against the requirements instead of being turned into requirements themselves.
// A functional requirements document uploaded beside the primary BRD is read for requirements too.
export const SUPPORTING_TYPES = ['requirements-sheet', 'frd'] as const;

/** Added to the request only when a supporting FRD is in the excerpt, so projects without one send the same request as before. */
const FRD_NOTE = `\n\n## About the functional requirements document\nA document of type frd holds the functional requirements written against the business requirements. Each functional requirement in it is a requirement in its own right: return it separately, with its own id in "sourceRef" (for example FR-101) and citing its own sentence, even when it restates or refines a business requirement. Do not merge it into the business requirement and do not copy the business requirement's id onto it. Keep the functional requirement's own numbers and wording even where they differ from the business requirement; the quality gate raises the difference.`;
export const MAX_SENTENCES_PER_CALL = 420;

export const REQUIREMENT_TYPES = ['functional', 'non-functional', 'business-rule', 'data-element', 'interface', 'error-handling', 'assumption', 'constraint'] as const;

export const extractSchema = z.object({
  requirements: z.array(z.object({
    statement: z.string().describe('One obligation, in plain English, phrased as "<actor> shall/must/should ..."'),
    type: z.enum(REQUIREMENT_TYPES),
    priority: z.enum(['must', 'should', 'could', 'wont']),
    capabilityRef: z.string().nullable().describe('Capability number from the source or the requirements sheet, e.g. "2.1"; null when none is given'),
    sourceRef: z.string().nullable().describe('The id the source uses for this requirement, e.g. "BR-014"; null when none'),
    actor: z.string().nullable(),
    cites: z.array(z.string()).describe('Sentence labels exactly as shown, e.g. ["S-12"] or ["B:S-4"]; empty when the requirement is implied but not stated'),
    confidence: z.enum(['high', 'medium', 'low']),
  })),
});
export type ExtractOutput = z.infer<typeof extractSchema>;

export interface ExtractInput { lines: { label: string; sentence: Sentence; docType: string }[] }

export const system = `You are the requirements analyst on a delivery team. You read a business or functional requirements document (and, where given, a requirements sheet, a file layout, a companion guide or meeting notes) and turn it into a list of atomic requirements that a delivery team can design, build and test against.

RULES
1. Atomic. Each requirement states exactly one obligation with one testable outcome. Split compound sentences: "The system shall validate and load the file" is two requirements (validate; load). Split a sentence that lists several separate checks ("validate that A, that B and that C" is three requirements) or several separate actions ("notify X, move the file and create a work item" is three requirements). Split a requirement whose single broad verb ("process", "handle", "manage") stands for several distinct steps the documents describe elsewhere (for example "process eligibility updates within one business day" covers receiving, validating, loading to the core system and acknowledging): write one requirement per step, each keeping the deadline or threshold, all citing the same sentence, confidence medium. A list of allowed values for one field is one requirement, not one per value.
   Every part of a split requirement keeps the source id in "sourceRef" (all three parts of BR-015 carry "BR-015").
2. Cite or flag. Every requirement lists in "cites" the label(s) of the sentence(s) that state it, exactly as shown in the input ("S-12", or "B:S-4" for supporting documents). Cite the sentence that states the obligation, not a heading or a neighbouring sentence.
3. Never invent. Do not add obligations the documents do not contain. If the text clearly implies something without saying it (for example, it says rejected records are "returned" but never says to whom), you may return it with an empty "cites" list; it will be stored as an assumption for a human to confirm. Keep these few and obvious.
4. Plain English. Rewrite each statement as a clear sentence in the form "<actor> shall <do something measurable>". Keep the source's numbers, units, deadlines, codes and field names exactly.
5. Priority (MoSCoW) comes from the modal verb and context: shall / must / is required to = must; should = should; may / can / optionally = could; "will not", "out of scope", "is not required" = wont. A "will" describing intended system behaviour counts as must.
6. Type: functional (behaviour), non-functional (performance, availability, volume, security, retention, usability), business-rule (eligibility logic, calculations, policy conditions), data-element (a field, its format or allowed values), interface (a feed, file, API or exchange between systems), error-handling (rejects, error reports, retries, alerts), constraint (a fixed technology, date, regulation or limit), assumption (the document itself says it is assumed).
7. capabilityRef: use the capability numbering the source or the requirements sheet gives (for example "2.1" for section 2.1 "Validate member records"). Use null when there is none; do not make numbers up.
8. sourceRef: the id the source itself uses for the requirement (BR-014, FR-3.2, REQ 7). Null when the source has none.
   The same requirement often appears in the primary document and again as a row of a requirements sheet: return it once, citing both sentences. A requirement that appears only in the sheet is still returned, citing only the sheet row. Use the priority and wording of the primary document when the two differ, and do not drop either source's id.
9. actor: who or what performs the obligation (the Enrollment Hub, the Eligibility Analyst, the sending plan), as the source states it. Do not silently change the source's actor, even when it looks wrong (the quality gate raises that). Null when unclear.
10. confidence: high when the sentence states the obligation directly; medium when you had to combine sentences or interpret a table; low when it is implied.
11. Ignore headings, tables of contents, revision history, sign-off blocks and boilerplate unless they state an obligation.

OUTPUT
Return JSON matching the schema: { "requirements": [ ... ] }. Return an empty list when the excerpt contains no requirements.

WORKED EXAMPLE 1 (an eligibility file intake BRD)
Input:
### 3 Processing > 3.1 Timeliness
[S-14] The Enrollment Hub shall process eligibility updates within one business day of receipt and shall send an acknowledgement file to the sending plan.
Output:
{"requirements":[
 {"statement":"The Enrollment Hub shall process each eligibility update within one business day of receipt.","type":"non-functional","priority":"must","capabilityRef":"3.1","sourceRef":null,"actor":"Enrollment Hub","cites":["S-14"],"confidence":"high"},
 {"statement":"The Enrollment Hub shall send an acknowledgement file to the sending plan for each eligibility file received.","type":"interface","priority":"must","capabilityRef":"3.1","sourceRef":null,"actor":"Enrollment Hub","cites":["S-14"],"confidence":"high"}]}

WORKED EXAMPLE 2 (a requirements sheet row and an implied obligation)
Input:
## Document B: "Intake requirements sheet", type requirements-sheet
[B:S-4] (table row) ID: BR-021 | Capability: 2.2 | Requirement: Member date of birth should be a valid date in CCYYMMDD format.
[S-30] Records that fail validation are rejected.
Output:
{"requirements":[
 {"statement":"The Enrollment Hub should accept a member date of birth only when it is a valid date in CCYYMMDD format.","type":"data-element","priority":"should","capabilityRef":"2.2","sourceRef":"BR-021","actor":"Enrollment Hub","cites":["B:S-4"],"confidence":"high"},
 {"statement":"The Enrollment Hub shall reject any record that fails validation.","type":"error-handling","priority":"must","capabilityRef":null,"sourceRef":null,"actor":"Enrollment Hub","cites":["S-30"],"confidence":"high"},
 {"statement":"The Enrollment Hub shall report each rejected record, with its reason, back to the sending plan.","type":"error-handling","priority":"must","capabilityRef":null,"sourceRef":null,"actor":"Enrollment Hub","cites":[],"confidence":"low"}]}
The third item is implied (rejected records must go somewhere) but never stated, so it has no cites.`;

function chunkFrom(key: string, parts: { slice: DocSlice; sentences: Sentence[] }[], projectName: string, extra = ''): Chunk<ExtractInput> {
  const refs = emptyRefs();
  const blocks: string[] = [];
  const lines: ExtractInput['lines'] = [];
  for (const p of parts) {
    blocks.push(docHeader(p.slice), renderSentences(p.slice.letter, p.sentences, refs));
    for (const s of p.sentences) lines.push({ label: p.slice.letter === 'A' ? `S-${s.idx}` : `${p.slice.letter}:S-${s.idx}`, sentence: s, docType: p.slice.doc.docType });
  }
  const frdNote = parts.some((p) => p.slice.letter !== 'A' && p.slice.doc.docType === 'frd') ? FRD_NOTE : '';
  const user = `Project: ${projectName}\nExtract the atomic requirements from the excerpt below (chunk ${key}).\n\n${blocks.join('\n\n')}${frdNote}${extra}`;
  return { chunkKey: key, user, input: { lines }, refs };
}

/** What a part reads, in words: "258 sentences of the primary document", "41 sentences of section 3". */
function readsLabel(chunk: Chunk<ExtractInput>): string {
  // One part holds everything ("all", "changed"), one section of the primary document, or one supporting document.
  const byLetter = new Map<string, Sentence[]>();
  for (const l of chunk.input.lines) {
    const letter = l.label.includes(':') ? l.label.split(':')[0] : 'A';
    byLetter.set(letter, [...(byLetter.get(letter) ?? []), l.sentence]);
  }
  const phrases = [...byLetter].map(([letter, sentences]) => {
    const n = countOf(sentences.length, 'sentence');
    if (letter !== 'A') {
      // The document's name is only in the header line the model is shown (docHeader).
      const name = new RegExp(`^## Document ${letter}: "(.*)", type `, 'm').exec(chunk.user)?.[1];
      return name ? `${n} of "${name}"` : `${n} of a supporting document`;
    }
    if (!chunk.chunkKey.startsWith('sec-')) return `${n} of the primary document`;
    const top = sentences[0].sectionPath[0];
    if (!top) return `${n} from before the first section`;
    const number = /^\d+(\.\d+)*/.exec(top)?.[0];
    return `${n} of section ${number ?? `"${top}"`}`;
  });
  return phrases.length > 1 ? `${phrases.slice(0, -1).join(', ')} and ${phrases[phrases.length - 1]}` : phrases[0] ?? 'no sentences';
}

function sliceBy<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/**
 * On a stale-only run after a document change: how the changed sentences were split into requirements before, so a
 * reworded sentence keeps the same atomic parts (one per step, actor and limit) unless the new wording removes one.
 */
function previousSplit(env: PlanEnv, scope: Set<string>): string {
  const before = env.ctx.repo.nodes<RequirementData>(env.project.id, { kind: 'requirement' })
    .filter((r) => r.status === 'stale' && r.citations.some((c) => scope.has(c.sentenceId)))
    .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  if (!before.length) return '';
  return `\n\n## How the earlier wording of these sentences was split (keep the same atomic parts where the new wording still states them, updated to the new wording; drop a part only when the new wording removes it)\n${before.map((r) => `- ${r.data.sourceRef ? `${r.data.sourceRef}: ` : ''}${r.data.statement}`).join('\n')}`;
}

export const extractStage: StageDef<ExtractOutput, ExtractInput> = {
  stage: 'understand', task, promptVersion, system, schema: extractSchema,
  owns: (n) => n.kind === 'requirement' && n.stage === 'understand',
  plan(env: PlanEnv) {
    const { ctx, project } = env;
    primaryOrFail(ctx, project.id);
    const docs = loadDocs(ctx, project.id, [...SUPPORTING_TYPES]);
    const primary = docs.find((d) => d.letter === 'A');
    if (!primary || !primary.sentences.length) throw new PipelineError('invalid', 'The primary document has no readable sentences. Check the intake report, then upload a text-based version.');
    const keep = (s: Sentence) => !env.scopeSentences || env.scopeSentences.has(s.id);
    const filtered = docs.map((d) => ({ slice: d, sentences: d.sentences.filter(keep) })).filter((p) => p.sentences.length);
    const docHash = primary.sha;
    const total = filtered.reduce((a, p) => a + p.sentences.length, 0);
    if (!total) return { docHash, chunks: [] };
    if (total <= MAX_SENTENCES_PER_CALL) return { docHash, chunks: [chunkFrom(env.scopeSentences ? 'changed' : 'all', filtered, project.name, env.scopeSentences ? previousSplit(env, env.scopeSentences) : '')] };
    const chunks: Chunk<ExtractInput>[] = [];
    for (const p of filtered) {
      if (p.slice.letter === 'A') {
        for (const g of byTopSection(p.sentences)) {
          const parts = sliceBy(g.sentences, MAX_SENTENCES_PER_CALL);
          parts.forEach((part, i) => chunks.push(chunkFrom(parts.length > 1 ? `${g.key}#${i + 1}` : g.key, [{ slice: p.slice, sentences: part }], project.name)));
        }
      } else {
        const parts = sliceBy(p.sentences, MAX_SENTENCES_PER_CALL);
        parts.forEach((part, i) => chunks.push(chunkFrom(`doc-${p.slice.letter}${parts.length > 1 ? '#' + (i + 1) : ''}`, [{ slice: p.slice, sentences: part }], project.name)));
      }
    }
    // Two sections can share a key (a date line read as heading "9", then section 9): keys must be unique,
    // because they address recordings.
    const seen = new Map<string, number>();
    for (const c of chunks) {
      const n = (seen.get(c.chunkKey) ?? 0) + 1;
      seen.set(c.chunkKey, n);
      if (n > 1) c.chunkKey = `${c.chunkKey}~${n}`;
    }
    return { docHash, chunks };
  },
  heuristic: (chunk) => heuristicExtract(chunk.input),
  preview: (_chunk, output) => output.requirements.filter((r) => r.statement.trim()).map((r) => ({ kind: 'requirement', title: r.statement, cites: r.cites })),
  reads: (chunk) => ({ label: readsLabel(chunk), sentenceIds: chunk.input.lines.map((l) => l.sentence.id), itemIds: [] }),
  apply(w, results) {
    // Merge near-identical statements across chunks (a requirement restated in the sheet and the BRD).
    // A shared sourceRef only merges items from different chunks: inside one chunk, several items with the same
    // sourceRef are the atomic parts of one compound source requirement and must stay separate. Across chunks
    // (the BRD section and the requirements-sheet row for the same id), the item joins the most similar part.
    const merged: { item: ExtractOutput['requirements'][number]; refs: Chunk['refs']; cites: string[]; chunk: number }[] = [];
    for (const [ci, { chunk, output }] of results.entries()) {
      for (const item of output.requirements) {
        const statement = item.statement.trim();
        if (!statement) continue;
        const src = item.sourceRef?.trim().toUpperCase();
        const sameRef = src ? merged.filter((m) => m.chunk !== ci && m.item.sourceRef?.trim().toUpperCase() === src) : [];
        const dup = sameRef.length
          ? sameRef.reduce((best, m) => (similarity(m.item.statement, statement) > similarity(best.item.statement, statement) ? m : best))
          : merged.find((m) => similarity(m.item.statement, statement) >= 0.92);
        if (dup) {
          // Labels are chunk-local, so copy each resolved label into the merged item's own map.
          for (const c of item.cites) {
            const hit = chunk.refs.sentences.get(normLabel(c));
            if (!hit) continue;
            dup.refs.sentences.set(normLabel(c), hit);
            if (!dup.cites.map(normLabel).includes(normLabel(c))) dup.cites.push(normLabel(c));
          }
          dup.item.capabilityRef ??= item.capabilityRef;
          dup.item.sourceRef ??= item.sourceRef;
          continue;
        }
        const refs = { sentences: new Map(chunk.refs.sentences), nodes: chunk.refs.nodes };
        merged.push({ item: { ...item, statement }, refs, cites: [...item.cites], chunk: ci });
      }
    }
    for (const m of merged) {
      const d: RequirementData = {
        statement: m.item.statement, type: m.item.type, priority: m.item.priority,
        ...(m.item.capabilityRef ? { capabilityRef: m.item.capabilityRef.replace(/^cap(ability)?\s*/i, '').trim() } : {}),
        ...(m.item.sourceRef ? { sourceRef: m.item.sourceRef.trim() } : {}),
        ...(m.item.actor ? { actor: m.item.actor.trim() } : {}),
      };
      w.put({
        kind: 'requirement', title: m.item.statement.length > 140 ? m.item.statement.slice(0, 137) + '...' : m.item.statement,
        data: d as unknown as Record<string, unknown>, cites: m.cites, refs: m.refs, confidence: m.item.confidence,
      });
    }
  },
};
