// Mermaid text for a process flow: one subgraph per lane (labelled with its type), NEW and CHANGED written into the
// label. Shared so the Design screen and a "Talk to the diagram" proposal (server/src/flows/edit.ts) draw a flow the
// same way, with the same node ids (n_<step id>, which impact pins look up in the drawn picture).
import type { FlowData, FlowStep } from './types.ts';

/** The id a flow step gets in the Mermaid text and so in the drawn picture. */
export const flowNodeId = (stepId: string) => `n_${stepId.replace(/[^A-Za-z0-9_]/g, '_')}`;

/** Why a flow's steps cannot be told apart in a picture, or nothing when they can: two steps with one drawn id would be
 *  drawn as one box in Mermaid, and would share their pins in any drawing. The words go after "because". */
export function idClash(steps: readonly { id: string }[]): string | undefined {
  const ids = new Set(steps.map((s) => s.id)), drawn = new Set(steps.map((s) => flowNodeId(s.id)));
  if (ids.size < steps.length) return 'two of its steps have the same id';
  return drawn.size < steps.length ? 'two of its steps have ids that cannot be told apart' : undefined;
}

const esc = (s: string) => s.replace(/"/g, '#quot;').replace(/[<>]/g, '');

export type ProposalMark = 'added' | 'removed' | 'changed';
export interface FlowMermaidOptions {
  /** Proposal marks by step id: drawn green (added), red and dashed (removed) or amber (changed). */
  marks?: Record<string, ProposalMark>;
  /** Links drawn dashed (links a proposal takes away). */
  dashed?: { from: string; to: string; label?: string }[];
  /** Leave out the [NEW] / [CHANGED] words and their styling (a proposal shows its own marks instead). */
  plain?: boolean;
}

/** Longest label a proposal draws (typed text can be long); the full text is in the edit lines. */
const MAX_LABEL = 120;
const cut = (s: string) => (s.length > MAX_LABEL ? `${s.slice(0, MAX_LABEL - 3).trimEnd()}...` : s);

export function flowMermaid(f: FlowData, opts: FlowMermaidOptions = {}): string {
  const lanes = [...new Map(f.steps.map((s) => [s.lane, s.laneType] as const)).entries()];
  const id = flowNodeId;
  const marks = opts.marks ?? {};
  const tag = (s: FlowStep) => (opts.plain ? '' : s.change === 'new' ? '[NEW] ' : s.change === 'changed' ? '[CHANGED] ' : '');
  const markWord = (s: FlowStep) => (marks[s.id] === 'added' ? 'Added: ' : marks[s.id] === 'removed' ? 'Removed: ' : marks[s.id] === 'changed' ? 'Changed: ' : '');
  const label = (s: FlowStep) => { const t = `${markWord(s)}${tag(s)}${s.kind === 'error' ? 'Error: ' : ''}${s.label}`; return esc(opts.marks ? cut(t) : t); };
  const shape = (s: FlowStep) => {
    const l = label(s);
    if (s.kind === 'decision') return `${id(s.id)}{"${l}"}`;
    if (s.kind === 'start' || s.kind === 'end') return `${id(s.id)}(["${l}"])`;
    if (s.kind === 'error') return `${id(s.id)}[/"${l}"/]`;
    return `${id(s.id)}["${l}"]`;
  };
  const out = ['%%{init: {"flowchart": {"useMaxWidth": false, "nodeSpacing": 28, "rankSpacing": 36}}}%%', 'flowchart TB'];
  lanes.forEach(([lane, type], i) => {
    out.push(`  subgraph lane${i}["${esc(lane)} · ${type}"]`, '    direction TB');
    for (const s of f.steps.filter((x) => x.lane === lane)) out.push(`    ${shape(s)}`);
    out.push('  end');
  });
  const known = new Set(f.steps.map((s) => s.id));
  for (const s of f.steps) for (const n of s.next) if (known.has(n.to)) out.push(`  ${id(s.id)} -->${n.label ? `|"${esc(n.label)}"|` : ''} ${id(n.to)}`);
  for (const d of opts.dashed ?? []) if (known.has(d.from) && known.has(d.to)) out.push(`  ${id(d.from)} -.->${d.label ? `|"${esc(d.label)}"|` : ''} ${id(d.to)}`);
  out.push('  classDef new stroke-width:3px', '  classDef changed stroke-width:2px,stroke-dasharray:6 3', '  classDef error stroke-dasharray:2 2');
  const cls = (c: string, pick: (s: FlowStep) => boolean) => { const ids = f.steps.filter(pick).map((s) => id(s.id)); if (ids.length) out.push(`  class ${ids.join(',')} ${c}`); };
  if (!opts.plain) {
    cls('new', (s) => s.change === 'new' && s.kind !== 'error');
    cls('changed', (s) => s.change === 'changed');
  }
  cls('error', (s) => s.kind === 'error');
  if (opts.marks) {
    out.push(
      '  classDef added fill:#dcfce7,stroke:#15803d,stroke-width:3px',
      '  classDef removed fill:#fee2e2,stroke:#b91c1c,stroke-width:2px,stroke-dasharray:6 4',
      '  classDef amended fill:#fef3c7,stroke:#b45309,stroke-width:3px',
    );
    cls('added', (s) => marks[s.id] === 'added');
    cls('removed', (s) => marks[s.id] === 'removed');
    cls('amended', (s) => marks[s.id] === 'changed');
  }
  return out.join('\n');
}
