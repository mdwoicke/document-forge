import { describe, it, expect } from 'vitest';
import type { GraphEdge, GraphNode } from '../../../shared/types.ts';
import { requirementGroup, unsettledRequirements } from './unsettled.ts';
import { roleCloseness, sameRole } from '../routes/quality-derived.ts';

const node = (id: string, kind: string, data: Record<string, unknown>, extra: Partial<GraphNode> = {}) =>
  ({ id, kind, title: id, data, status: 'approved', citations: [], ...extra }) as unknown as GraphNode;
const edge = (from: string, to: string, type: string) => ({ id: `${from}-${to}`, from, to, type }) as unknown as GraphEdge;

describe('unsettled requirements', () => {
  it('marks open questions, value-less blocking acceptances and unsettled conflicts, and nothing else', () => {
    const nodes = [
      node('REQ-018', 'requirement', { statement: 'Reject when more than 5% fail.' }),
      node('REQ-068', 'requirement', { statement: 'Reject when 10% or more fail.' }),
      node('REQ-083', 'requirement', { statement: 'Make reports easy to use.' }),
      node('REQ-001', 'requirement', { statement: 'Load files.' }),
      node('REQ-002', 'requirement', { statement: 'Log files.' }),
      node('Q-01', 'question', { question: 'Which threshold?', addressedTo: 'Ops', why: '', blocking: true, answer: 'Accepted as a working assumption at the quality gate; still to be confirmed.' }),
      node('Q-25', 'question', { question: 'What is easy?', addressedTo: 'Ops', why: '', blocking: false }),
      node('Q-03', 'question', { question: 'Which folder?', addressedTo: 'Ops', why: '', blocking: true, answer: 'The inbound folder.', answeredBy: 'Pat' }),
    ];
    const edges = [
      edge('REQ-018', 'Q-01', 'raises'), edge('REQ-068', 'Q-01', 'raises'), edge('REQ-018', 'REQ-068', 'conflicts'),
      edge('REQ-083', 'Q-25', 'raises'), edge('REQ-001', 'Q-03', 'raises'),
    ];
    const u = unsettledRequirements(nodes, edges);
    expect(u.get('REQ-018')).toMatchObject({ questions: ['Q-01'], conflicts: ['REQ-068'], why: 'Q-01; conflicts with REQ-068' });
    expect(u.get('REQ-083')?.why).toBe('Q-25');
    expect(u.has('REQ-001')).toBe(false);
    expect(u.has('REQ-002')).toBe(false);
  });

  it('puts stated assumptions and obligations on other parties in their own group', () => {
    const r = (statement: string, type: string, actor?: string) => node('R', 'requirement', { statement, type, actor }) as never;
    expect(requirementGroup(r('It is assumed that the clearinghouse keeps its format checks.', 'assumption'))).toBe('assumption');
    expect(requirementGroup(r('Information Security must issue SFTP keys.', 'constraint', 'Information Security'))).toBe('third-party');
    expect(requirementGroup(r('PlanCore 6 shall remain the system of record until 2029.', 'constraint', 'PlanCore 6'))).toBeUndefined();
    expect(requirementGroup(r('The system shall not run any load between 23:00 and 05:00.', 'constraint'))).toBeUndefined();
    expect(requirementGroup(r('The system shall validate each file.', 'functional'))).toBeUndefined();
  });
});

describe('role names', () => {
  it('tolerates case and extra words, and ranks near-synonyms closest', () => {
    expect(sameRole('identity management lead', 'NVCA Identity Management Lead')).toBe(true);
    expect(sameRole('Business Sponsor', 'Executive Sponsor')).toBe(false);
    expect(roleCloseness('Business Sponsor', 'Executive Sponsor')).toBeGreaterThan(roleCloseness('Business Sponsor', 'Program Director'));
  });
});
