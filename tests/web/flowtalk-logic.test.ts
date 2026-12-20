// Pure helpers behind Design > Flows > Change this flow: counts, who read it, the documents line, unreachable steps,
// what blocks Propose and Accept, the accept body for a subset, the toast and the earlier list.
import { describe, expect, it } from 'vitest';
import type { FlowProposal } from '../../shared/flowedit.ts';
import type { FlowData } from '../../shared/types.ts';
import {
  acceptBody, acceptProblem, acceptToast, allTicked, countsText, currentOpen, documentsText, earlier, listText, proposeProblem, readByText,
  sentenceRef, subsetNote, unreachableText,
} from '../../web/src/screens/design/flowtalk-logic.ts';

const flow: FlowData = {
  state: 'future', description: 'x',
  steps: [
    { id: 's1', lane: 'A', laneType: 'people', label: 'Start here', kind: 'start', change: 'unchanged', next: [{ to: 's2' }] },
    { id: 's2', lane: 'A', laneType: 'people', label: 'Reject file', kind: 'error', change: 'unchanged', next: [] },
  ],
};
function proposal(over: Partial<FlowProposal> = {}): FlowProposal {
  return {
    id: 'FP-1', flowId: 'FLW-01', flowTitle: 'Weekly file', text: 'remove x and rename y', status: 'open', createdBy: 'Author', createdAt: '2026-12-15T10:00:00Z',
    basedOn: 't', readBy: 'parser', edits: [{ op: 'remove-step', step: 's2' }, { op: 'rename', step: 's1', label: 'Begin' }], editText: ['Remove', 'Rename'],
    notUnderstood: [], before: flow, after: flow, diff: [], mermaid: 'flowchart TB', unreachable: [], documents: [], support: [],
    counts: { added: 1, removed: 1, changed: 0 }, ...over,
  };
}

describe('flowtalk wording', () => {
  it('counts, zeros left out, removed first', () => {
    expect(countsText({ added: 1, removed: 1, changed: 0 })).toBe('1 removed, 1 added');
    expect(countsText({ added: 0, removed: 0, changed: 2 })).toBe('2 changed');
    expect(countsText({ added: 0, removed: 0, changed: 0 })).toBe('No step changes');
  });
  it('who read it', () => {
    expect(readByText('model')).toBe('Read by the model');
    expect(readByText('parser')).toBe('Read by the plain-words reader');
  });
  it('documents, with the draw.io download when the process flows document changes', () => {
    expect(documentsText([])).toBe('No document reads differently with this change.');
    expect(documentsText(['Process Flows', 'High-Level Design'])).toBe('Changes 2 documents: Process Flows and High-Level Design, and the draw.io download.');
    expect(documentsText(['Technical Specification'])).toBe('Changes 1 document: Technical Specification.');
    expect(listText(['a', 'b', 'c'])).toBe('a, b and c');
  });
  it('names steps left unreachable', () => {
    expect(unreachableText(proposal())).toBeUndefined();
    expect(unreachableText(proposal({ unreachable: ['s2'] }))).toBe("Nothing leads to 'Reject file' after this change, so that step is cut off from the start of the flow.");
  });
  it('sentence references read S-<n>', () => {
    expect(sentenceRef('v1:12')).toBe('S-12');
  });
  it('no visible wording says node or graph', () => {
    const all = [countsText({ added: 1, removed: 2, changed: 3 }), documentsText(['Process Flows']), unreachableText(proposal({ unreachable: ['s2'] }))!,
      acceptToast({ proposal: proposal(), flow: { id: 'FLW-01', data: flow } }, 3), proposeProblem('', true, ''), acceptProblem(proposal({ edits: [] }), new Set(), true, '')!];
    for (const t of all) expect(t).not.toMatch(/\b(node|graph)s?\b/i);
  });
});

describe('flowtalk actions', () => {
  it('Propose needs text, a role that can edit, and a sensible length', () => {
    expect(proposeProblem('  ', true, 'no')).toBe('Type the change first.');
    expect(proposeProblem('remove x', false, 'Only an author or an admin can change this.')).toBe('Only an author or an admin can change this.');
    expect(proposeProblem('x'.repeat(2001), true, '')).toMatch(/under 2,000/);
    expect(proposeProblem('remove x', true, '')).toBeUndefined();
  });
  it('Accept needs an open proposal, an edit and at least one tick', () => {
    const p = proposal();
    expect(acceptProblem(p, allTicked(p), true, '')).toBeUndefined();
    expect(acceptProblem(p, new Set(), true, '')).toBe('Tick at least one change to accept.');
    expect(acceptProblem(proposal({ status: 'outdated' }), allTicked(p), true, '')).toBe('The flow changed since this proposal; make it again.');
    expect(acceptProblem(p, allTicked(p), false, 'Viewer')).toBe('Viewer');
  });
  it('the accept body names the ticked edits only when some are left out', () => {
    const p = proposal();
    expect(acceptBody(p, allTicked(p))).toEqual({});
    expect(acceptBody(p, new Set([1]))).toEqual({ only: [1] });
    expect(subsetNote(p, new Set([1]))).toBe('The drawing shows every proposed change; only the 1 ticked change will be applied.');
    expect(subsetNote(p, allTicked(p))).toBeUndefined();
  });
  it('the toast says what changed and how many were taken', () => {
    const r = { proposal: proposal({ edits: [{ op: 'remove-step', step: 's2' }], counts: { added: 0, removed: 1, changed: 0 } }), flow: { id: 'FLW-01', data: flow } };
    expect(acceptToast(r, 2)).toBe('Weekly file is updated: 1 removed. Accepted 1 of 2 changes. Every document that shows the flow has the new version.');
  });
  it('shows the newest open proposal and lists the rest', () => {
    const a = proposal({ id: 'a', createdAt: '2026-12-15T09:00:00Z' }), b = proposal({ id: 'b', createdAt: '2026-12-15T11:00:00Z' }), c = proposal({ id: 'c', status: 'accepted' });
    expect(currentOpen([a, b, c])?.id).toBe('b');
    expect(earlier([a, b, c], 'b').map((p) => p.id)).toEqual(['a', 'c']);
  });
});
