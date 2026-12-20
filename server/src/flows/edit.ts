// Talk to the diagram (shared/flowedit.ts): apply the five kinds of edit to a flow, purely, then describe the result:
// a step-by-step diff, the steps left unreachable, one plain line per edit and the proposal's Mermaid picture.
// No database, no model. The route (routes/flowedit.ts) stores proposals and writes an accepted one to the flow.
import type { FlowData, FlowStep } from '../../../shared/types.ts';
import type { FlowEdit, StepDiff } from '../../../shared/flowedit.ts';
import { flowMermaid, type ProposalMark } from '../../../shared/flowmermaid.ts';

type Link = FlowStep['next'][number];
const clone = (f: FlowData): FlowData => ({ ...f, steps: f.steps.map((s) => ({ ...s, next: s.next.map((n) => ({ ...n })) })) });
const q = (s: string) => `'${s}'`;
const LANE_TYPES: FlowStep['laneType'][] = ['people', 'process', 'system'];

/** The next free step id in the flow's own style: "s7" after "s6", "step-12" after "step-11"; never one in use. */
export function nextStepId(steps: { id: string }[]): string {
  const used = new Set(steps.map((s) => s.id));
  const counts = new Map<string, number>();
  let max = 0;
  for (const s of steps) {
    const m = /^(.*?)(\d+)$/.exec(s.id);
    if (!m) continue;
    counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
    max = Math.max(max, Number(m[2]));
  }
  const prefix = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 's';
  let n = max + 1;
  while (used.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

export interface Applied {
  after: FlowData;
  /** Indexes (into the edits given) that were applied. */
  applied: number[];
  /** Edits that could not be applied, with the reason in plain words. */
  dropped: { index: number; reason: string }[];
  /** Ids of the steps the edits added, and of the steps they changed on purpose (renamed, moved, rerouted). */
  added: string[];
  changed: string[];
  removed: string[];
  /** One plain line per applied edit, in order. */
  lines: string[];
}

/**
 * Apply edits in order to a copy of the flow. Each edit names steps by id in the flow as it stands when the edit is
 * reached (so an edit after a removal cannot name the removed step). An edit that cannot apply is dropped with a reason.
 * New steps get change 'new'; steps renamed, moved or rerouted get 'changed' (a 'new' step stays 'new').
 */
export function applyEdits(before: FlowData, edits: FlowEdit[]): Applied {
  const f = clone(before);
  const out: Applied = { after: f, applied: [], dropped: [], added: [], changed: [], removed: [], lines: [] };
  const byId = (id: string | undefined) => (id ? f.steps.find((s) => s.id === id) : undefined);
  const laneTypeOf = (lane: string) => f.steps.find((s) => s.lane.toLowerCase() === lane.toLowerCase());
  const markChanged = (s: FlowStep) => {
    if (s.change !== 'new') s.change = 'changed';
    if (!out.added.includes(s.id) && !out.changed.includes(s.id)) out.changed.push(s.id);
  };
  const missing = (id: string | undefined, what: string) => `${what} ${id ? q(id) : '(none given)'} is not a step of this flow, so this change was left out.`;

  edits.forEach((e, index) => {
    const drop = (reason: string) => out.dropped.push({ index, reason });
    switch (e.op) {
      case 'rename': {
        const s = byId(e.step);
        const label = (e.label ?? '').replace(/\s+/g, ' ').trim();
        if (!s) return drop(missing(e.step, 'The step to rename,'));
        if (!label) return drop(`No new name was given for ${q(s.label)}.`);
        if (label === s.label) return drop(`${q(s.label)} already has that name.`);
        out.lines.push(`Rename ${q(s.label)} to ${q(label)}.`);
        s.label = label;
        markChanged(s);
        break;
      }
      case 'move-lane': {
        const s = byId(e.step);
        const lane = (e.lane ?? '').replace(/\s+/g, ' ').trim();
        if (!s) return drop(missing(e.step, 'The step to move,'));
        if (!lane) return drop(`No lane was given to move ${q(s.label)} to.`);
        const existing = laneTypeOf(lane);
        if (existing && existing.lane === s.lane) return drop(`${q(s.label)} is already in the ${s.lane} lane.`);
        const from = s.lane;
        s.lane = existing?.lane ?? lane;
        s.laneType = existing?.laneType ?? (e.laneType && LANE_TYPES.includes(e.laneType) ? e.laneType : s.laneType);
        out.lines.push(`Move ${q(s.label)} from the ${from} lane to the ${s.lane} lane${existing ? '' : ' (a new lane)'}.`);
        markChanged(s);
        break;
      }
      case 'reroute': {
        const from = byId(e.from), to = byId(e.to);
        if (!from) return drop(missing(e.from, 'The step to send from,'));
        if (!to) return drop(missing(e.to, 'The step to send to,'));
        if (from.id === to.id) return drop(`${q(from.label)} cannot be sent to itself.`);
        if (from.next.some((n) => n.to === to.id) && (!e.replaces || e.replaces === to.id)) return drop(`${q(from.label)} already goes to ${q(to.label)}.`);
        let replaced: Link | undefined;
        if (e.replaces) {
          replaced = from.next.find((n) => n.to === e.replaces);
          if (!replaced) {
            const r = byId(e.replaces);
            return drop(r ? `${q(from.label)} does not go to ${q(r.label)} today, so there is no link to replace.` : missing(e.replaces, 'The step to stop sending to,'));
          }
        } else if (from.next.length === 1) replaced = from.next[0];
        const label = e.label?.trim() || replaced?.label;
        const was = replaced ? byId(replaced.to) : undefined;
        if (replaced) {
          const at = from.next.indexOf(replaced);
          from.next.splice(at, 1);
          if (from.next.some((n) => n.to === to.id)) from.next = from.next.map((n) => (n.to === to.id && label && !n.label ? { ...n, label } : n));
          else from.next.splice(at, 0, { to: to.id, ...(label ? { label } : {}) });
        } else from.next.push({ to: to.id, ...(label ? { label } : {}) });
        out.lines.push(was ? `Send ${q(from.label)} to ${q(to.label)} instead of ${q(was.label)}${label ? ` (${label})` : ''}.` : `Also send ${q(from.label)} to ${q(to.label)}${label ? ` (${label})` : ''}.`);
        markChanged(from);
        break;
      }
      case 'remove-step': {
        const s = byId(e.step);
        if (!s) return drop(missing(e.step, 'The step to remove,'));
        if (f.steps.length <= 1) return drop(`${q(s.label)} is the only step, so it cannot be removed.`);
        const preds = f.steps.filter((p) => p.id !== s.id && p.next.some((n) => n.to === s.id));
        const succ = s.next.filter((n) => n.to !== s.id);
        for (const p of preds) {
          const into = p.next.find((n) => n.to === s.id)!;
          const at = p.next.indexOf(into);
          const repl: Link[] = [];
          for (const n of succ) {
            if (n.to === p.id || p.next.some((x) => x.to === n.to) || repl.some((x) => x.to === n.to)) continue;
            const label = into.label || n.label;
            repl.push({ to: n.to, ...(label ? { label } : {}) });
          }
          p.next.splice(at, 1, ...repl);
        }
        f.steps = f.steps.filter((x) => x.id !== s.id);
        out.lines.push(`Remove ${q(s.label)}${preds.length && succ.length ? '; the steps before it go straight on to the steps after it' : ''}.`);
        out.removed.push(s.id);
        out.added = out.added.filter((id) => id !== s.id);
        out.changed = out.changed.filter((id) => id !== s.id);
        break;
      }
      case 'add-step': {
        const after = byId(e.after);
        const label = (e.label ?? '').replace(/\s+/g, ' ').trim();
        if (!after) return drop(missing(e.after, 'The step to add after,'));
        if (!label) return drop('A new step needs a name.');
        const beforeStep = e.before ? byId(e.before) : undefined;
        if (e.before && !beforeStep) return drop(missing(e.before, 'The step to add before,'));
        const laneName = (e.lane ?? '').replace(/\s+/g, ' ').trim() || after.lane;
        const existing = laneTypeOf(laneName);
        const kind = e.kind && ['step', 'decision', 'error', 'end'].includes(e.kind) ? e.kind : 'step';
        const step: FlowStep = {
          id: nextStepId(f.steps), lane: existing?.lane ?? laneName,
          laneType: existing?.laneType ?? (e.laneType && LANE_TYPES.includes(e.laneType) ? e.laneType : after.laneType),
          label, kind, change: 'new', next: [],
        };
        const linkLabel = e.linkLabel?.trim() || undefined;
        if (kind === 'end' || kind === 'error') {
          // a terminal step branches off: the flow after `after` carries on as before
          after.next.push({ to: step.id, ...(linkLabel ? { label: linkLabel } : {}) });
        } else {
          const target = beforeStep ? after.next.find((n) => n.to === beforeStep.id) : after.next.find((n) => !n.label) ?? after.next[0];
          if (beforeStep && !target) {
            after.next.push({ to: step.id, ...(linkLabel ? { label: linkLabel } : {}) });
            step.next = [{ to: beforeStep.id }];
          } else if (target) {
            const at = after.next.indexOf(target);
            const label = linkLabel || target.label;
            after.next.splice(at, 1, { to: step.id, ...(label ? { label } : {}) });
            step.next = [{ to: target.to }];
          } else {
            after.next.push({ to: step.id, ...(linkLabel ? { label: linkLabel } : {}) });
          }
        }
        f.steps.splice(f.steps.indexOf(after) + 1, 0, step);
        const where = beforeStep ? `between ${q(after.label)} and ${q(beforeStep.label)}` : `after ${q(after.label)}`;
        const kindWord = kind === 'decision' ? 'a decision ' : kind === 'error' ? 'an error step ' : kind === 'end' ? 'an end ' : '';
        out.lines.push(`Add ${kindWord}${q(label)} ${where}, in the ${step.lane} lane${existing ? '' : ' (a new lane)'}.`);
        out.added.push(step.id);
        break;
      }
      default:
        return drop('This kind of change is not one the flow can take.');
    }
    out.applied.push(index);
  });
  return out;
}

/** Steps not reachable from a start step (or, in a flow without one, from the steps nothing points to). */
export function unreachableSteps(f: FlowData): string[] {
  if (!f.steps.length) return [];
  const into = new Set(f.steps.flatMap((s) => s.next.map((n) => n.to)));
  let starts = f.steps.filter((s) => s.kind === 'start');
  if (!starts.length) starts = f.steps.filter((s) => !into.has(s.id));
  if (!starts.length) starts = [f.steps[0]];
  const seen = new Set(starts.map((s) => s.id));
  const queue = [...seen];
  while (queue.length) {
    const at = queue.shift();
    const s = f.steps.find((x) => x.id === at);
    for (const n of s?.next ?? []) if (!seen.has(n.to)) { seen.add(n.to); queue.push(n.to); }
  }
  return f.steps.filter((s) => !seen.has(s.id)).map((s) => s.id);
}

const linkKey = (from: string, l: Link) => `${from}>${l.to}`;

/** One row per step of either version, in reading order (removed steps where they stood). */
export function diffFlows(before: FlowData, after: FlowData, changed: string[] = []): StepDiff[] {
  const b = new Map(before.steps.map((s) => [s.id, s]));
  const a = new Map(after.steps.map((s) => [s.id, s]));
  const order: FlowStep[] = [...after.steps];
  before.steps.forEach((s, i) => {
    if (a.has(s.id)) return;
    // place a removed step after the nearest earlier step that is still there
    let at = 0;
    for (let j = i - 1; j >= 0; j--) { const k = order.findIndex((x) => x.id === before.steps[j].id); if (k >= 0) { at = k + 1; break; } }
    order.splice(at, 0, s);
  });
  const name = (id: string) => (a.get(id) ?? b.get(id))?.label ?? id;
  return order.map((s): StepDiff => {
    const old = b.get(s.id), now = a.get(s.id);
    if (!old) return { id: s.id, label: s.label, lane: s.lane, state: 'added', notes: [] };
    if (!now) return { id: s.id, label: s.label, lane: s.lane, state: 'removed', notes: [] };
    const notes: string[] = [];
    if (old.label !== now.label) notes.push(`renamed from '${old.label}'`);
    if (old.lane !== now.lane) notes.push(`moved from lane ${old.lane}`);
    const ol = new Set(old.next.map((n) => linkKey(s.id, n))), nl = new Set(now.next.map((n) => linkKey(s.id, n)));
    const gone = old.next.filter((n) => !nl.has(linkKey(s.id, n))), come = now.next.filter((n) => !ol.has(linkKey(s.id, n)));
    if (gone.length || come.length) {
      notes.push(`links changed${come.length ? `: now goes to ${come.map((n) => `'${name(n.to)}'`).join(', ')}` : ''}${gone.length ? `${come.length ? ';' : ':'} no longer to ${gone.map((n) => `'${name(n.to)}'`).join(', ')}` : ''}`);
    }
    // amber is for the steps a person changed on purpose; a neighbour rewired around an added or removed step only
    // carries the note
    const state = old.label !== now.label || old.lane !== now.lane || changed.includes(s.id) ? 'changed' : 'same';
    return { id: s.id, label: s.label, lane: s.lane, state, notes };
  });
}

/** The proposal picture: the new flow, removed steps kept in place (red, dashed) with their old links dashed. */
export function proposalMermaid(before: FlowData, after: FlowData, diff: StepDiff[]): string {
  const removed = new Set(diff.filter((d) => d.state === 'removed').map((d) => d.id));
  const order = diff.map((d) => after.steps.find((s) => s.id === d.id) ?? before.steps.find((s) => s.id === d.id)!).filter(Boolean);
  const steps = order.map((s) => (removed.has(s.id) ? { ...s, next: [] } : s));
  const marks: Record<string, ProposalMark> = {};
  for (const d of diff) if (d.state !== 'same') marks[d.id] = d.state;
  const now = new Set(after.steps.flatMap((s) => s.next.map((n) => linkKey(s.id, n))));
  const dashed = before.steps.flatMap((s) => s.next.filter((n) => !now.has(linkKey(s.id, n))).map((n) => ({ from: s.id, to: n.to, ...(n.label ? { label: n.label } : {}) })));
  return flowMermaid({ ...after, steps }, { marks, dashed, plain: true });
}

export interface Described {
  after: FlowData;
  diff: StepDiff[];
  mermaid: string;
  unreachable: string[];
  counts: { added: number; removed: number; changed: number };
  editText: string[];
  dropped: { index: number; reason: string }[];
  applied: number[];
}

/** Apply and describe: everything a proposal shows about its edits. `unreachable` lists only steps newly cut off. */
export function describeEdits(before: FlowData, edits: FlowEdit[]): Described {
  const r = applyEdits(before, edits);
  const diff = diffFlows(before, r.after, r.changed);
  const was = new Set(unreachableSteps(before));
  return {
    after: r.after, diff, mermaid: proposalMermaid(before, r.after, diff),
    unreachable: unreachableSteps(r.after).filter((id) => !was.has(id)),
    counts: { added: diff.filter((d) => d.state === 'added').length, removed: diff.filter((d) => d.state === 'removed').length, changed: diff.filter((d) => d.state === 'changed').length },
    editText: r.lines, dropped: r.dropped, applied: r.applied,
  };
}
