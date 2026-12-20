// Test support for "Watch it split": the eligibility seed graph with a hierarchy above its stories (one epic, two
// features), estimates, a component, a blocking open question and an assumed one. Used by split.test.ts and
// routes/split.test.ts only.
import { FakeRepo } from '../automation/test-support/fake-repo.ts';
import { seedEligibilityGraph } from '../automation/test-support/seed-graph.ts';
import type { BacklogData, ComponentData, Project, QuestionData } from '../../../shared/types.ts';

export function seedSplitGraph(repo = new FakeRepo()): { repo: FakeRepo; project: Project } {
  const project = seedEligibilityGraph(repo);
  const pid = project.id;
  const by = 'seed';
  const item = (id: string, level: 1 | 2, title: string) => repo.createNode<BacklogData>(pid, { id, kind: 'backlog', title, stage: 'backlog', status: 'approved', data: { level, description: title, acceptance: [] } }, by);
  item('EPC-01', 1, 'Eligibility intake');
  item('FEA-01', 2, 'Receive and check the file');
  item('FEA-02', 2, 'Load and acknowledge');
  repo.addEdge(pid, 'EPC-01', 'FEA-01', 'parent');
  repo.addEdge(pid, 'EPC-01', 'FEA-02', 'parent');
  for (const s of ['STO-001', 'STO-002']) repo.addEdge(pid, 'FEA-01', s, 'parent');
  for (const s of ['STO-003', 'STO-004', 'STO-005', 'STO-006']) repo.addEdge(pid, 'FEA-02', s, 'parent');
  // STO-001 carries three requirements and three criteria; give most stories an estimate and an INVEST check
  const s1 = repo.node<BacklogData>(pid, 'STO-001')!;
  repo.updateNode<BacklogData>(pid, 'STO-001', { data: { ...s1.data, estimate: { points: 5, reasoning: 'test' }, acceptance: [
    { given: 'a file arrives', when: 'the intake picks it up', then: 'it is received' },
    { given: 'a file with a bad name', when: 'it is checked', then: 'it is rejected' },
    { given: 'an empty file', when: 'it is checked', then: 'it is rejected and the sender is told' },
  ], invest: { independent: true, negotiable: true, valuable: true, estimable: true, small: true, testable: true, failures: [] } } }, by);
  for (const id of ['STO-002', 'STO-003']) {
    const s = repo.node<BacklogData>(pid, id)!;
    repo.updateNode<BacklogData>(pid, id, { data: { ...s.data, estimate: { points: 3, reasoning: 'test' }, invest: { independent: true, negotiable: true, valuable: true, estimable: true, small: true, testable: false, failures: ['Testable: fewer than two acceptance criteria.'] } } }, by);
  }
  repo.createNode<ComponentData>(pid, { id: 'CMP-01', kind: 'component', title: 'Intake service', stage: 'design', status: 'approved', data: { type: 'code', description: 'Intake', system: 'Enrollment Platform', changeType: 'new' } }, by);
  for (const s of ['STO-001', 'STO-002', 'STO-003']) repo.addEdge(pid, s, 'CMP-01', 'implements');
  repo.addEdge(pid, 'STO-003', 'STO-002', 'depends-on');
  // REQ-001 rests on an open blocking question; REQ-004 on one accepted as an assumption
  repo.createNode<QuestionData>(pid, { id: 'Q-90', kind: 'question', title: 'Q?', stage: 'quality', data: { question: 'Which folder?', addressedTo: 'Business Analyst', why: 'test', blocking: true } }, by);
  repo.addEdge(pid, 'REQ-001', 'Q-90', 'raises');
  repo.createNode<QuestionData>(pid, { id: 'Q-91', kind: 'question', title: 'Q?', stage: 'quality', assumption: true, data: { question: 'Which length?', addressedTo: 'Business Analyst', why: 'test', blocking: true, answer: 'Accepted as an assumption. 72 characters.' } }, by);
  repo.addEdge(pid, 'REQ-004', 'Q-91', 'raises');
  return { repo, project };
}
