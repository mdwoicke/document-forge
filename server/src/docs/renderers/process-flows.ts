// Process flows: the current state read from the uploaded diagrams, what changes, then each future-state flow with a
// swimlane diagram and a readable step table.
import type { FlowData, GraphNode } from '../../../../shared/types.ts';
import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import { plural, sentence, listText } from '../builder.ts';
import { PRODUCED_BY, purpose, flowStepRows, FLOW_STEP_COLUMNS, nameLastTable, mermaidId, mermaidText } from './common.ts';
import { laneKindOf } from './parties.ts';
import { flowPictures, stagingNote, FLOW_READING, STAGE_TARGET, type FlowDrawOptions } from './flow-diagrams.ts';
import { currentStateFlows, compareFlows, UNKNOWN_LANE } from '../uploads.ts';

/** A flow title without a trailing "(future state)" or "(current state)": the section heading already says which. */
export function plainFlowTitle(title: string): string {
  return title.replace(/\s*[(-]\s*(future|current|to-be|as-is)[ -]state\s*\)?\s*$/i, '').trim();
}

function summary(steps: FlowData['steps']): string {
  const lanes = [...new Set(steps.map((s) => s.lane))];
  const nNew = steps.filter((s) => s.change === 'new').length;
  const nChanged = steps.filter((s) => s.change === 'changed').length;
  return `The flow has ${plural(steps.length, 'step')} across ${plural(lanes.length, 'lane')} (${lanes.join(', ')}); ${nNew} ${nNew === 1 ? 'is' : 'are'} new and ${nChanged} ${nChanged === 1 ? 'is' : 'are'} changed.`;
}

export function render(b: DocBuilder, g: Graph): void {
  const flows = g.kind<FlowData>('flow').slice().sort((a, c) =>
    (a.data?.state === c.data?.state ? 0 : a.data?.state === 'future' ? 1 : -1) || a.id.localeCompare(c.id));
  const stored = flows.filter((f) => f.data?.state === 'current');
  const future = flows.filter((f) => f.data?.state !== 'current');
  const read = currentStateFlows(g);
  purpose(b, `This document shows how work moves through ${g.project.name} today and after the change: who or what performs each step, where decisions are made, and which steps are removed, added or changed by this project.`);

  if (!flows.length && !read.length) {
    b.h('flows', 1, 'Process Flows');
    b.missing('flows', 'No process flows have been identified yet.', PRODUCED_BY.flow);
    return;
  }

  b.p('legend', FLOW_READING);

  // ---------- current state ----------
  b.h('current', 1, 'Current State');
  if (read.length || stored.length) {
    const files = [...new Set(read.map((c) => c.file))];
    const names = [...read.map((c) => `${c.flow.id} ${c.flow.title}`), ...stored.map((f) => `${f.id} ${plainFlowTitle(f.title)}`)];
    b.p('current:about', `How the work is done today${files.length ? `, as drawn in the uploaded ${files.length === 1 ? 'diagram' : 'diagrams'} ${listText(files)}` : ''}: ${listText(names)}.`);
  }
  if (!read.length && !stored.length) {
    b.callout('current:none', 'question', 'No current-state diagram was uploaded, so today\'s process is not shown. To be confirmed by the Business Analyst: upload a current-state diagram (draw.io or Visio) or confirm there is no current process.');
  }
  for (const c of read) {
    const f = c.flow;
    const steps = f.data.steps;
    b.h(`cur:${f.id}`, 2, `${f.id} ${f.title}`);
    b.p(`cur:${f.id}:from`, `Read from the uploaded diagram ${c.file}: ${plural(steps.length, 'step')}${c.lanes.length ? ` and ${plural(c.lanes.length, 'lane')} (${c.lanes.join(', ')})` : ''}.${c.notes.length ? ` Note on the diagram: ${c.notes.map((n) => sentence(n)).join(' ')}` : ''}`);
    if (c.laneUnknown.length) {
      b.callout(`cur:${f.id}:lanes`, 'question', `The stored copy of the diagram keeps its shapes and arrows but not which lane each shape sat in. Lanes were matched from the future-state flows where a step is the same; ${plural(c.laneUnknown.length, 'step')} shown under "${UNKNOWN_LANE}" could not be matched. To be confirmed by the Business Analyst.`);
    }
    // the stage note leads into the diagram, as the summary does for a future flow, so the heading keeps its paragraph
    if (stagingNote(steps)) b.p(`cur:${f.id}:stages`, stagingNote(steps).trim());
    drawFlow(b, f, { current: true, unknownLane: UNKNOWN_LANE });
    b.table(`cur:${f.id}:steps`, ['Lane', 'Step', 'Kind', 'Next'], flowStepRows(f).map((r) => ({ cells: [r.cells[0], r.cells[1], r.cells[2], r.cells[4]] })));
    nameLastTable(b, `${f.id} steps`);
  }
  for (const f of stored) futureOrStored(b, g, f, 2);

  // ---------- what changes ----------
  if (read.length) {
    const rows = compareFlows(g, read);
    const n = (c: string) => rows.filter((r) => r.change === c).length;
    b.h('changes', 1, 'What Changes');
    const addedIn = [...new Set(rows.filter((r) => r.change === 'Added').map((r) => r.flows[0]))];
    b.p('changes:summary', `Compared with the current state: ${plural(n('Removed'), 'current step')} ${n('Removed') === 1 ? 'is' : 'are'} removed, ${plural(n('Changed'), 'step')} ${n('Changed') === 1 ? 'is' : 'are'} changed (marked CHANGED in the future-state diagrams), ${plural(n('Added'), 'step')} ${n('Added') === 1 ? 'is' : 'are'} new (marked NEW${addedIn.length ? `, in ${listText(addedIn)}` : ''}) and ${n('Kept')} ${n('Kept') === 1 ? 'is' : 'are'} kept as today. Each changed step is set beside the current step it replaces, matched by who performs it and then by what it does.`);
    const order = { Removed: 0, Changed: 1, Added: 2, Kept: 3 } as const;
    b.table('changes', ['Change', 'Current state', 'Future state', 'Flow'], rows.slice().sort((a, c) => order[a.change] - order[c.change]).map((r) => ({
      cells: [r.change, r.current, r.future, r.flows.join(', ') || 'None'], refs: r.flows, tag: r.change === 'Kept' ? undefined : r.change.toUpperCase(),
    })));
    nameLastTable(b, 'What changes');
  }

  // ---------- future state ----------
  b.h('future', 1, 'Future State');
  if (!future.length) b.missing('future', 'No future-state flows have been identified yet.', PRODUCED_BY.flow);
  for (const f of future) futureOrStored(b, g, f, 2);
}

function futureOrStored(b: DocBuilder, g: Graph, f: GraphNode<FlowData>, level: 1 | 2): void {
  const steps = f.data?.steps ?? [];
  b.h(`flow:${f.id}`, level, `${f.id} ${plainFlowTitle(f.title)}`);
  if (f.data?.description) b.p(`flow:${f.id}:desc`, sentence(f.data.description), { nodes: [f] });
  if (!steps.length) {
    b.p(`flow:${f.id}:empty`, `${f.id} has no steps recorded yet. Steps are produced by the Design stage.`, { nodes: [f] });
    return;
  }
  b.p(`flow:${f.id}:summary`, summary(steps) + stagingNote(steps), { nodes: [f] });
  drawFlow(b, f, { laneKind: laneKindOf(g) }, [f.id]);
  b.table(`flow:${f.id}:steps`, FLOW_STEP_COLUMNS, flowStepRows(f));
  nameLastTable(b, `${f.id} steps`);
}

/** About how many steps one stage holds (kept for callers of flowStages; the staging itself is in flow-diagrams.ts). */
export const STAGE_MAX = STAGE_TARGET;

/** Items split into even runs of at most max weight, in order (a general helper; flows use flowStaging). */
export function flowStages<T>(steps: T[], max = STAGE_MAX, weight: (s: T) => number = () => 1): T[][] {
  const total = steps.reduce((a, s) => a + weight(s), 0);
  if (total <= max) return [steps];
  // cut in reading order near each even share of the weight, never letting a run pass max
  const n = Math.ceil(total / max);
  const share = total / n;
  const out: T[][] = [];
  let cur: T[] = []; let w = 0; let cum = 0;
  for (const s of steps) {
    const k = out.length + 1;
    if (cur.length && (cum + weight(s) > k * share + 0.5 || w + weight(s) > max)) { out.push(cur); cur = []; w = 0; }
    cur.push(s); w += weight(s); cum += weight(s);
  }
  if (cur.length) out.push(cur);
  return out;
}

/**
 * The pictures of one flow: for a long flow an overview and then each stage, for a short one a single diagram. No
 * caption paragraphs between them: each stage is named in its own title. The step table follows the last picture
 * directly (the flowId on it tells exporters the table is already there).
 */
function drawFlow(b: DocBuilder, f: GraphNode<FlowData>, opts: FlowDrawOptions, refs?: string[]): void {
  for (const p of flowPictures(f, opts)) b.mermaid(p.key, p.code, { refs, flowId: p.flowId });
}

/** A top-down diagram of a whole current-state flow in one picture (kept for other callers; documents draw stages). */
export function currentMermaid(f: GraphNode<FlowData>): string {
  const steps = f.data?.steps ?? [];
  const nid = (id: string) => `${mermaidId(f.id)}_${mermaidId(id)}`;
  const shape = (s: FlowData['steps'][number]) => {
    const t = mermaidText(s.label);
    return s.kind === 'decision' ? `{"${t}"}` : s.kind === 'start' || s.kind === 'end' ? `(["${t}"])` : `["${t}"]`;
  };
  const lines = ['flowchart TD'];
  const lanes = [...new Set(steps.map((s) => s.lane))].filter((l) => l !== UNKNOWN_LANE);
  lanes.forEach((lane, i) => {
    lines.push(`  subgraph lane${i}["${mermaidText(lane)}"]`);
    for (const s of steps.filter((x) => x.lane === lane)) lines.push(`    ${nid(s.id)}${shape(s)}`);
    lines.push('  end');
  });
  for (const s of steps.filter((x) => x.lane === UNKNOWN_LANE)) lines.push(`  ${nid(s.id)}${shape(s)}`);
  const ids = new Set(steps.map((s) => s.id));
  for (const s of steps) for (const n of s.next ?? []) {
    if (!ids.has(n.to)) continue;
    lines.push(n.label ? `  ${nid(s.id)} -->|"${mermaidText(n.label)}"| ${nid(n.to)}` : `  ${nid(s.id)} --> ${nid(n.to)}`);
  }
  return lines.join('\n');
}
