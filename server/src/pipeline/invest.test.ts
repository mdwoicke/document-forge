import { describe, it, expect } from 'vitest';
import type { BacklogData, GraphEdge, GraphNode } from '../../../shared/types.ts';
import { investAll, investCheck, storiesOnCycles } from './invest.ts';

const story = (id: string, title: string, d: Partial<BacklogData> = {}): GraphNode<BacklogData> => ({
  id, projectId: 'p', kind: 'backlog', title, status: 'draft', origin: 'generated', confidence: 'medium', assumption: false, citations: [],
  humanEdited: false, stage: 'backlog', createdAt: '', updatedAt: '', updatedBy: '', rev: 1,
  data: {
    level: 3, description: 'As an operations analyst, I want rejects listed, so that plans can correct them.',
    acceptance: [{ given: 'a bad record', when: 'validated', then: 'it is rejected' }, { given: 'a good record', when: 'validated', then: 'it passes' }],
    estimate: { points: 3, reasoning: 'Small.' }, ...d,
  },
});
const dep = (from: string, to: string): GraphEdge => ({ id: `${from}>${to}`, projectId: 'p', from, to, type: 'depends-on' });

describe('INVEST rules', () => {
  it('passes a well-formed story', () => {
    expect(investCheck(story('STO-001', 'List rejected records for the plan'), 1, false)).toEqual({ independent: true, negotiable: true, valuable: true, estimable: true, small: true, testable: true, failures: [] });
  });

  it('flags each rule with a readable reason', () => {
    expect(investCheck(story('S', 'x'), 3, false).failures[0]).toMatch(/depends on 3 other stories/);
    expect(investCheck(story('S', 'x', { description: 'As an analyst, I want rejects.' }), 0, false).valuable).toBe(false);
    const noEst = investCheck(story('S', 'x', { estimate: undefined }), 0, false);
    expect([noEst.estimable, noEst.small]).toEqual([false, false]);
    expect(investCheck(story('S', 'x', { estimate: { points: 13, reasoning: '' } }), 0, false).failures.join()).toMatch(/13 points is more than 8/);
    expect(investCheck(story('S', 'x', { acceptance: [{ given: 'a', when: 'b', then: 'c' }] }), 0, false).testable).toBe(false);
    expect(investCheck(story('S', 'x', { acceptance: [{ given: 'a', when: 'b', then: 'c' }, { given: 'a', when: 'b', then: ' ' }] }), 0, false).failures.join()).toMatch(/empty "then"/);
    expect(investCheck(story('S', 'Write a stored procedure to load members'), 0, false).negotiable).toBe(false);
    expect(investCheck(story('S', 'Expose an API endpoint for acknowledgements'), 0, false).negotiable).toBe(false);
    expect(investCheck(story('S', 'Load the member table'), 0, false).negotiable).toBe(false);
    expect(investCheck(story('S', 'Load valid member changes'), 0, false).negotiable).toBe(true);
  });

  it('detects dependency cycles and ignores non-story edges', () => {
    const ids = new Set(['A', 'B', 'C', 'D']);
    expect([...storiesOnCycles(ids, [dep('A', 'B'), dep('B', 'C'), dep('C', 'A'), dep('C', 'D')])].sort()).toEqual(['A', 'B', 'C']);
    expect(storiesOnCycles(ids, [dep('A', 'B'), dep('B', 'X'), dep('X', 'A')]).size).toBe(0);
    const checks = investAll([story('A', 'a'), story('B', 'b'), story('E', 'e', { level: 2 })], [dep('A', 'B'), dep('B', 'A')]);
    expect(checks.size).toBe(2);
    expect(checks.get('A')!.independent).toBe(false);
    expect(checks.get('A')!.failures[0]).toMatch(/dependency cycle/);
  });
});
