// Talk to the diagram: the five edits applied purely, removal reconnecting around the step, unreachable steps, edits
// naming unknown steps dropped with a reason, the diff, the proposal picture and accepting a subset.
import { describe, expect, it } from 'vitest';
import type { FlowData, FlowStep } from '../../../shared/types.ts';
import type { FlowEdit } from '../../../shared/flowedit.ts';
import { applyEdits, describeEdits, diffFlows, nextStepId, unreachableSteps } from './edit.ts';

const st = (id: string, lane: string, label: string, next: FlowStep['next'], over: Partial<FlowStep> = {}): FlowStep =>
  ({ id, lane, laneType: lane === 'Clerk' ? 'people' : 'system', label, kind: 'step', change: 'unchanged', next, ...over });
const FLOW: FlowData = {
  state: 'future', description: 'Weekly file',
  steps: [
    st('s1', 'Employer', 'Deliver weekly file', [{ to: 's2' }], { kind: 'start', laneType: 'people' }),
    st('s2', 'Intake', 'Receive file', [{ to: 's3' }]),
    st('s3', 'Intake', 'Header valid?', [{ to: 's4', label: 'Yes' }, { to: 's6', label: 'No' }], { kind: 'decision', change: 'new' }),
    st('s4', 'Clerk', 'Manual review', [{ to: 's5' }]),
    st('s5', 'Intake', 'Load records', [], { kind: 'end' }),
    st('s6', 'Intake', 'Reject file', [], { kind: 'error' }),
  ],
};
const ids = (f: FlowData) => f.steps.map((s) => s.id);
const nextOf = (f: FlowData, id: string) => f.steps.find((s) => s.id === id)!.next;

describe('applying edits', () => {
  it('adds a step after another, taking over its link, in a named lane, with a new id in the flow\'s style', () => {
    const r = applyEdits(FLOW, [{ op: 'add-step', label: 'Check for duplicates', lane: 'Gateway', laneType: 'system', after: 's2' }]);
    expect(r.added).toEqual(['s7']);
    expect(ids(r.after)).toEqual(['s1', 's2', 's7', 's3', 's4', 's5', 's6']);
    expect(nextOf(r.after, 's2')).toEqual([{ to: 's7' }]);
    expect(nextOf(r.after, 's7')).toEqual([{ to: 's3' }]);
    expect(r.after.steps.find((s) => s.id === 's7')).toMatchObject({ lane: 'Gateway', laneType: 'system', change: 'new', kind: 'step' });
    expect(r.lines[0]).toBe("Add 'Check for duplicates' after 'Receive file', in the Gateway lane (a new lane).");
    // the original is untouched
    expect(nextOf(FLOW, 's2')).toEqual([{ to: 's3' }]);
  });

  it('adds between two steps on the branch that joins them, keeping the branch label', () => {
    const r = applyEdits(FLOW, [{ op: 'add-step', label: 'Notify employer', lane: 'Intake', after: 's3', before: 's6' }]);
    expect(nextOf(r.after, 's3')).toEqual([{ to: 's4', label: 'Yes' }, { to: 's7', label: 'No' }]);
    expect(nextOf(r.after, 's7')).toEqual([{ to: 's6' }]);
    expect(r.lines[0]).toContain("between 'Header valid?' and 'Reject file'");
  });

  it('adds an error step as a branch, leaving the flow after it as it was', () => {
    const r = applyEdits(FLOW, [{ op: 'add-step', label: 'Duplicate file', lane: 'Intake', kind: 'error', after: 's2', linkLabel: 'Duplicate' }]);
    expect(nextOf(r.after, 's2')).toEqual([{ to: 's3' }, { to: 's7', label: 'Duplicate' }]);
    expect(nextOf(r.after, 's7')).toEqual([]);
  });

  it('moves a step to another lane, taking that lane\'s type', () => {
    const r = applyEdits(FLOW, [{ op: 'move-lane', step: 's4', lane: 'intake' }]);
    expect(r.after.steps.find((s) => s.id === 's4')).toMatchObject({ lane: 'Intake', laneType: 'system', change: 'changed' });
    expect(r.changed).toEqual(['s4']);
  });

  it('reroutes: replaces the one link, or the named one, and refuses a link that is already there', () => {
    const one = applyEdits(FLOW, [{ op: 'reroute', from: 's2', to: 's5' }]);
    expect(nextOf(one.after, 's2')).toEqual([{ to: 's5' }]);
    expect(one.lines[0]).toBe("Send 'Receive file' to 'Load records' instead of 'Header valid?'.");
    const named = applyEdits(FLOW, [{ op: 'reroute', from: 's3', to: 's5', replaces: 's4' }]);
    expect(nextOf(named.after, 's3')).toEqual([{ to: 's5', label: 'Yes' }, { to: 's6', label: 'No' }]);
    const again = applyEdits(FLOW, [{ op: 'reroute', from: 's1', to: 's2' }]);
    expect(again.applied).toEqual([]);
    expect(again.dropped[0].reason).toContain('already goes to');
  });

  it('renames, marking the step changed but keeping a new step new', () => {
    const r = applyEdits(FLOW, [{ op: 'rename', step: 's2', label: 'Receive the weekly file' }, { op: 'rename', step: 's3', label: 'Header and trailer valid?' }]);
    expect(r.after.steps.find((s) => s.id === 's2')).toMatchObject({ label: 'Receive the weekly file', change: 'changed' });
    expect(r.after.steps.find((s) => s.id === 's3')!.change).toBe('new');
  });

  it('removing a step reconnects each predecessor to each successor, keeping the incoming link label', () => {
    const r = applyEdits(FLOW, [{ op: 'remove-step', step: 's4' }]);
    expect(ids(r.after)).not.toContain('s4');
    expect(nextOf(r.after, 's3')).toEqual([{ to: 's5', label: 'Yes' }, { to: 's6', label: 'No' }]);
    expect(r.removed).toEqual(['s4']);
    // a removed decision: its predecessor goes on to both branches, with the branch labels
    const d = applyEdits(FLOW, [{ op: 'remove-step', step: 's3' }]);
    expect(nextOf(d.after, 's2')).toEqual([{ to: 's4', label: 'Yes' }, { to: 's6', label: 'No' }]);
  });

  it('drops an edit naming a step that does not exist, with the reason, and applies the rest', () => {
    const edits: FlowEdit[] = [{ op: 'rename', step: 's99', label: 'X' }, { op: 'remove-step', step: 's4' }, { op: 'reroute', from: 's4', to: 's5' }];
    const r = applyEdits(FLOW, edits);
    expect(r.applied).toEqual([1]);
    expect(r.dropped.map((d) => d.index)).toEqual([0, 2]);
    expect(r.dropped[0].reason).toContain("'s99' is not a step of this flow");
  });

  it('never reuses an id', () => {
    expect(nextStepId([{ id: 's1' }, { id: 's9' }, { id: 'x' }])).toBe('s10');
    expect(nextStepId([{ id: 'step-2' }, { id: 'step-3' }])).toBe('step-4');
    expect(nextStepId([{ id: 'a' }])).toBe('s1');
  });
});

describe('describing a proposal', () => {
  it('finds steps left unreachable, only the newly cut-off ones', () => {
    expect(unreachableSteps(FLOW)).toEqual([]);
    const d = describeEdits(FLOW, [{ op: 'reroute', from: 's3', to: 's5', replaces: 's6' }]);
    expect(d.unreachable).toEqual(['s6']);
    // a flow with no start step starts from the steps nothing points to
    expect(unreachableSteps({ ...FLOW, steps: FLOW.steps.map((s) => ({ ...s, kind: s.kind === 'start' ? 'step' as const : s.kind })) })).toEqual([]);
  });

  it('diffs added, removed and changed steps, and counts them', () => {
    const d = describeEdits(FLOW, [
      { op: 'remove-step', step: 's4' },
      { op: 'add-step', label: 'Validate in the gateway', lane: 'Gateway', laneType: 'system', after: 's2' },
      { op: 'rename', step: 's5', label: 'Load valid records' },
    ]);
    expect(d.counts).toEqual({ added: 1, removed: 1, changed: 1 });
    expect(d.diff.map((x) => `${x.id}:${x.state}`)).toEqual(['s1:same', 's2:same', 's7:added', 's3:same', 's4:removed', 's5:changed', 's6:same']);
    expect(d.diff.find((x) => x.id === 's5')!.notes).toEqual(["renamed from 'Load records'"]);
    // a neighbour rewired around the change carries a note but stays unmarked
    expect(d.diff.find((x) => x.id === 's3')!.notes[0]).toContain('links changed');
    expect(d.editText).toHaveLength(3);
    // the picture keeps the removed step, dashed, with its old links
    expect(d.mermaid).toContain('n_s4["Removed: Manual review"]');
    expect(d.mermaid).toContain('n_s3 -.->|"Yes"| n_s4');
    expect(d.mermaid).toContain('class n_s7 added');
    expect(d.mermaid).toContain('class n_s4 removed');
    expect(d.mermaid).toContain('class n_s5 amended');
    expect(d.mermaid).not.toContain('[NEW]');
  });

  it('escapes typed labels in the picture', () => {
    const d = describeEdits(FLOW, [{ op: 'rename', step: 's2', label: 'Check "dupes" <v2> [x]' }]);
    expect(d.mermaid).toContain('n_s2["Changed: Check #quot;dupes#quot; v2 [x]"]');
  });

  it('accepting a subset applies only the chosen edits', () => {
    const edits: FlowEdit[] = [{ op: 'rename', step: 's2', label: 'Receive the file' }, { op: 'remove-step', step: 's4' }];
    const sub = describeEdits(FLOW, [edits[1]]);
    expect(sub.after.steps.find((s) => s.id === 's2')!.label).toBe('Receive file');
    expect(sub.counts).toEqual({ added: 0, removed: 1, changed: 0 });
    expect(diffFlows(FLOW, FLOW)).toHaveLength(FLOW.steps.length);
  });
});
