// The model reading of a "Talk to the diagram" request (task "flowedit", its own prompt, version and schema; separate
// from the pipeline's prompts, so the offline replay of the sample is not affected). The model gets only the flow's
// steps (ids, lanes, lane types, labels, kinds and links) and the request text: no flow title or description, no
// source sentences and no names of people. When the active provider is the offline mock, or no model answers, the
// caller falls back to the plain-words reader (parse.ts).
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { FlowData } from '../../../shared/types.ts';
import type { FlowEdit } from '../../../shared/flowedit.ts';
import type { ProviderHub } from '../providers/types.ts';

export const FLOWEDIT_PROMPT_VERSION = 'flowedit@1';
export const FLOWEDIT_SYSTEM = `You turn a person's request to change a business process flow into a short list of edits.

You are given the flow's steps, one per line: the step id, its lane and lane type, its kind, its label, and the steps it leads to. Then the request, in the person's own words.

Rules:
1. Use only these five edits:
   - "add-step": a new step with "label", "lane" (and "laneType" people, process or system when the lane is new), optional "kind" (step, decision, error or end), "after" (the id of the step it follows) and optional "before" (the id of the step it leads to, when it goes between two steps) and optional "linkLabel".
   - "move-lane": move the step "step" to the lane "lane".
   - "reroute": make the step "from" lead to the step "to"; "replaces" is the id of the step it stops leading to, when the request says "instead of"; optional "label" for the link.
   - "rename": give the step "step" the new "label".
   - "remove-step": take the step "step" out of the flow (the steps before it are joined to the steps after it).
2. Refer to steps only by the ids given. Never make up an id. A new step is referred to by its position ("after", "before"), not by an id.
3. Put anything you cannot express with these five edits, or anything you are unsure which step it means, in "notUnderstood", quoting the words of the request. Do not guess.
4. Never invent systems, lanes, teams or steps the request does not name. Use the lane names given unless the request names a new lane.
5. Keep labels short (a few words, sentence case), in the person's wording.
6. Leave fields that do not apply to an edit as null.

Reply with JSON only.`;

// One flat object per edit (strict modes of both vendors handle it better than a union); turned into FlowEdit below.
const nullable = <T extends z.ZodType>(t: T) => t.nullable().optional();
export const flowEditSchema = z.object({
  edits: z.array(z.object({
    op: z.enum(['add-step', 'move-lane', 'reroute', 'rename', 'remove-step']),
    step: nullable(z.string()),
    label: nullable(z.string()),
    lane: nullable(z.string()),
    laneType: nullable(z.enum(['people', 'process', 'system'])),
    kind: nullable(z.enum(['step', 'decision', 'error', 'end'])),
    after: nullable(z.string()),
    before: nullable(z.string()),
    linkLabel: nullable(z.string()),
    from: nullable(z.string()),
    to: nullable(z.string()),
    replaces: nullable(z.string()),
  })).max(20),
  notUnderstood: z.array(z.string()).max(20),
});
export type FlowEditOutput = z.infer<typeof flowEditSchema>;

/** The payload: the steps (ids, lanes, labels, links) and the request. Nothing else. */
export function flowEditPayload(flow: FlowData, text: string): string {
  return [
    'Steps:',
    ...flow.steps.map((s) => `${s.id} | lane: ${s.lane} (${s.laneType}) | ${s.kind} | ${s.label} | leads to: ${s.next.length ? s.next.map((n) => `${n.to}${n.label ? ` (${n.label})` : ''}`).join(', ') : 'nothing'}`),
    '',
    'Request:',
    text.trim(),
  ].join('\n');
}

const str = (v: string | null | undefined) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : undefined);

/** The model's edits as FlowEdits; an edit missing what it needs is reported, not guessed at. */
export function toFlowEdits(o: FlowEditOutput): { edits: FlowEdit[]; notUnderstood: string[] } {
  const edits: FlowEdit[] = [];
  const notUnderstood = o.notUnderstood.map((s) => s.trim()).filter(Boolean).map((s) => s.slice(0, 300));
  for (const e of o.edits) {
    const lt = e.laneType ?? undefined;
    switch (e.op) {
      case 'add-step': {
        const label = str(e.label), after = str(e.after), lane = str(e.lane) ?? '';
        if (!label || !after) { notUnderstood.push('A new step was suggested without a name or a place to go, so it was left out.'); break; }
        edits.push({ op: 'add-step', label, lane, after, ...(lt ? { laneType: lt } : {}), ...(e.kind ? { kind: e.kind as 'step' } : {}), ...(str(e.before) ? { before: str(e.before)! } : {}), ...(str(e.linkLabel) ? { linkLabel: str(e.linkLabel)! } : {}) });
        break;
      }
      case 'move-lane': {
        const step = str(e.step), lane = str(e.lane);
        if (!step || !lane) { notUnderstood.push('A move was suggested without a step or a lane, so it was left out.'); break; }
        edits.push({ op: 'move-lane', step, lane, ...(lt ? { laneType: lt } : {}) });
        break;
      }
      case 'reroute': {
        const from = str(e.from), to = str(e.to);
        if (!from || !to) { notUnderstood.push('A new link was suggested without both ends, so it was left out.'); break; }
        edits.push({ op: 'reroute', from, to, ...(str(e.replaces) ? { replaces: str(e.replaces)! } : {}), ...(str(e.label) ? { label: str(e.label)! } : {}) });
        break;
      }
      case 'rename': {
        const step = str(e.step), label = str(e.label);
        if (!step || !label) { notUnderstood.push('A rename was suggested without a step or a new name, so it was left out.'); break; }
        edits.push({ op: 'rename', step, label });
        break;
      }
      case 'remove-step': {
        const step = str(e.step);
        if (!step) { notUnderstood.push('A removal was suggested without a step, so it was left out.'); break; }
        edits.push({ op: 'remove-step', step });
        break;
      }
    }
  }
  return { edits, notUnderstood };
}

/**
 * Ask the active model to read the request. Returns undefined when no model can (no hub, the offline mock, a model
 * that is not reachable, nothing recorded, an answer that did not fit the schema, or a heuristic reply): the caller
 * then uses the plain-words reader.
 */
export async function readWithModel(providers: ProviderHub | undefined, flowId: string, flow: FlowData, text: string): Promise<{ edits: FlowEdit[]; notUnderstood: string[]; model: string } | undefined> {
  if (!providers) return undefined;
  const p = providers.active();
  if (p.id === 'mock') return undefined;
  const user = flowEditPayload(flow, text);
  try {
    const res = await p.complete({
      stage: 'design', task: 'flowedit', promptVersion: FLOWEDIT_PROMPT_VERSION, system: FLOWEDIT_SYSTEM, user, schema: flowEditSchema,
      replay: { docHash: createHash('sha256').update(user).digest('hex'), chunkKey: flowId }, maxTokens: 1500,
    });
    if (res.mode === 'heuristic') return undefined;
    return { ...toFlowEdits(res.output), model: res.model };
  } catch {
    // not reachable, nothing recorded, an answer that did not fit the schema, a timeout: the plain-words reader takes over
    return undefined;
  }
}
