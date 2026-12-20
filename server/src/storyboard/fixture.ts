// Test support for the storyboard and role home: the eligibility seed graph with stage states, questions addressed to
// named roles, an audit log with approvals and a reopen, and display names. Used by the storyboard and home tests only.
import { FakeRepo, fakeCtx } from '../automation/test-support/fake-repo.ts';
import { seedEligibilityGraph } from '../automation/test-support/seed-graph.ts';
import type { BacklogData, TestData, Project, QuestionData, StageId, StageState, StageStatus } from '../../../shared/types.ts';

const LABEL: Record<StageId, string> = {
  intake: 'Intake', understand: 'Understand', quality: 'Quality gate', design: 'Design', backlog: 'Backlog',
  tests: 'Test cases', documents: 'Documents', plan: 'Plan', jira: 'Jira', automation: 'Automation', progress: 'Test progress',
};

/** FakeRepo with stage rows (the plain one has none). */
export type StagedRepo = FakeRepo & { stageRows: StageStatus[] };

export function seedStoryboard(dataDir: string): { repo: StagedRepo; project: Project; ctx: ReturnType<typeof fakeCtx> } {
  const repo = Object.assign(new FakeRepo(), { stageRows: [] as StageStatus[] }) as StagedRepo;
  (repo as unknown as { stages: () => StageStatus[] }).stages = () => repo.stageRows;
  const project = seedEligibilityGraph(repo);
  const pid = project.id;
  const by = 'seed';
  // estimates, and one story too large to plan
  for (const s of repo.nodes<BacklogData>(pid, { kind: 'backlog' })) repo.updateNode<BacklogData>(pid, s.id, { data: { ...s.data, estimate: { points: s.id === 'STO-006' ? 13 : 3, reasoning: 'test' } } }, by);
  // a test case whose expected value is still to be confirmed
  const tc = repo.node<TestData>(pid, 'TC-0001')!;
  repo.updateNode<TestData>(pid, 'TC-0001', { data: { ...tc.data, expected: 'All records are accepted [count to be confirmed with the sponsor]', steps: tc.data.steps.map((st) => ({ ...st, expected: `${st.expected} [count to be confirmed with the sponsor]` })) } }, by);
  const q = (id: string, data: QuestionData, req: string, assumption = false) => {
    repo.createNode<QuestionData>(pid, { id, kind: 'question', title: data.question, stage: 'quality', assumption, data }, by);
    repo.addEdge(pid, req, id, 'raises');
  };
  q('Q-01', { question: 'Which folder does the sponsor drop the file in?', addressedTo: 'Enrollment Operations Manager', why: 'test', blocking: true }, 'REQ-001');
  q('Q-02', { question: 'Is a resend allowed on the same day?', addressedTo: 'Enrollment Operations Manager', why: 'test', blocking: false }, 'REQ-003');
  q('Q-03', { question: 'Which length applies to the trailer?', addressedTo: 'product owners', why: 'test', blocking: true, answer: 'Accepted as an assumption. 72 characters.' }, 'REQ-004', true);
  q('Q-04', { question: 'Who signs off the acknowledgement wording?', addressedTo: 'Business Sponsor', readdressedTo: 'Claims Operations Manager', why: 'test', blocking: false }, 'REQ-010');
  q('Q-05', { question: 'Is FAM still a valid coverage code?', addressedTo: 'Enrollment Operations Manager', why: 'test', blocking: false, answer: 'Yes.', answeredBy: 'u1' }, 'REQ-006');

  const counts: Partial<Record<StageId, Record<string, number>>> = {
    intake: { documents: 0, sentences: 0 }, understand: { requirements: 10, assumptions: 0 }, quality: { questions: 5, questionsOpen: 3, conflicts: 0, duplicates: 0 },
    design: { capabilities: 3, components: 0, interfaces: 2, dataElements: 12, mappings: 0, flows: 0, risks: 0, terms: 0 },
    backlog: { epics: 0, features: 0, stories: 6, subtasks: 0, points: 28 }, tests: { tests: 24, positive: 9, negative: 11, boundary: 2, nonFunctional: 2 },
    documents: { sections: 0 }, plan: { stories: 6, planned: 6 }, jira: { linked: 0 }, automation: { tests: 24, automated: 10 }, progress: { runs: 0, results: 0, defectsOpen: 0 },
  };
  const states: [StageId, StageState][] = [['intake', 'approved'], ['understand', 'approved'], ['quality', 'approved'], ['design', 'approved'], ['backlog', 'approved'],
    ['tests', 'awaiting-approval'], ['documents', 'locked'], ['plan', 'ready'], ['jira', 'ready'], ['automation', 'locked'], ['progress', 'locked']];
  repo.stageRows = states.map(([stage, state], i) => ({ stage, n: i + 1, label: LABEL[stage], state, counts: counts[stage] ?? {}, staleCount: 0 }));

  const ctx = fakeCtx(repo, dataDir);
  ctx.db.exec(`create table users (id text primary key, username text, display_name text);
    create table audit (id text primary key, at text not null, user_id text not null, user_name text not null, project_id text, action text not null, target text, detail text, model text, prompt_version text);`);
  ctx.db.prepare('insert into users values (?,?,?)').run('u1', 'pat', 'Pat Reviewer');
  ctx.db.prepare('insert into users values (?,?,?)').run('u2', 'sam', 'Sam Lead');
  const audit = (n: number, at: string, user: string, action: string, target: string) =>
    ctx.db.prepare('insert into audit (id, at, user_id, user_name, project_id, action, target) values (?,?,?,?,?,?,?)').run(`a${n}`, at, user, user, pid, action, target);
  audit(1, '2026-11-01T09:00:00Z', 'u1', 'stage.approve', 'intake');
  audit(2, '2026-11-02T09:00:00Z', 'u1', 'stage.approve', 'understand');
  audit(3, '2026-11-03T09:00:00Z', 'u1', 'stage.approve', 'quality');
  audit(4, '2026-11-04T09:00:00Z', 'u2', 'stage.reopen', 'quality');
  audit(5, '2026-11-05T09:00:00Z', 'u2', 'stage.approve', 'quality');
  audit(6, '2026-11-06T09:00:00Z', 'u1', 'stage.approve', 'design');
  audit(7, '2026-11-07T09:00:00Z', 'u2', 'stage.approve', 'backlog');
  audit(8, '2026-11-08T09:00:00Z', 'u1', 'stage.approve', 'tests');
  audit(9, '2026-11-09T09:00:00Z', 'u1', 'stage.reopen', 'tests');
  audit(10, '2026-11-10T09:00:00Z', 'u2', 'question.answer', 'Q-05');
  return { repo, project, ctx };
}
