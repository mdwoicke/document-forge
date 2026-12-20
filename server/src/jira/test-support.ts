// In-memory fake Repo and Ctx for the Jira area's tests, seeded with a small synthetic backlog:
// 1 parent epic, 2 epics, 3 features, 8 stories (acceptance criteria and estimates), 6 sub-tasks, 5 tests.
import { DatabaseSync } from 'node:sqlite';
import type { BacklogData, EdgeType, GraphEdge, GraphNode, NodeKind, Project, ProjectSettings, RequirementData, TestData } from '../../../shared/types.ts';
import type { Ctx, NodeFilter, Repo } from '../context.ts';

export interface FakeRepo extends Repo { _nodes: Map<string, GraphNode>; _edges: GraphEdge[]; _settings: Map<string, unknown>; _secrets: Map<string, string>; _audit: unknown[] }

const SETTINGS: ProjectSettings = {
  levelNames: { l0: 'Parent Epic', l1: 'Epic', l2: 'Feature', l3: 'Story', l4: 'Sub-task' },
  featureMeaning: 'sub-capability', raidLabel: 'RAID', sprintLengthDays: 10, teamCapacityPerSprint: 30, velocityAssumption: 25,
  sprintStartDate: '2027-01-04', estimateScale: 'fibonacci',
  exitCriteria: { minExecutedPct: 95, minPassPct: 95, maxOpenCritical: 0, maxOpenHigh: 2, requireAllMustHaveCovered: true, maxFlaky: 3 },
};

export function makeRepo(projectKey = 'FRG'): FakeRepo {
  const now = '2026-12-13T10:00:00.000Z';
  const project: Project = { id: 'p1', key: projectKey, name: 'Quillfeather Enrollment Intake', description: 'Synthetic test project.', createdAt: now, updatedAt: now, createdBy: 'u1', settings: structuredClone(SETTINGS) };
  const nodes = new Map<string, GraphNode>();
  const edges: GraphEdge[] = [];
  const settings = new Map<string, unknown>();
  const secrets = new Map<string, string>();
  const audit: unknown[] = [];
  let eid = 0;
  const notImpl = (n: string) => () => { throw new Error(`fake repo: ${n} is not implemented`); };
  const match = (n: GraphNode, f?: NodeFilter) => {
    if (!f) return true;
    if (f.kind && !(Array.isArray(f.kind) ? f.kind : [f.kind]).includes(n.kind)) return false;
    if (f.status && !(Array.isArray(f.status) ? f.status : [f.status]).includes(n.status)) return false;
    if (f.ids && !f.ids.includes(n.id)) return false;
    return true;
  };
  const repo: FakeRepo = {
    _nodes: nodes, _edges: edges, _settings: settings, _secrets: secrets, _audit: audit,
    listProjects: () => [project],
    getProject: (idOrKey) => (idOrKey === project.id || idOrKey.toUpperCase() === project.key ? project : undefined),
    createProject: notImpl('createProject'),
    updateProject: (_id, patch) => { Object.assign(project, patch, { settings: patch.settings ? { ...project.settings, ...patch.settings } : project.settings }); return project; },
    deleteProject: notImpl('deleteProject'),
    listDocs: () => [], getDoc: () => undefined, primaryDoc: () => undefined, saveDoc: notImpl('saveDoc'), saveDocVersion: notImpl('saveDocVersion'),
    getDocVersion: () => undefined, listDocVersions: () => [], sentences: () => [], sentence: () => undefined, rawPath: () => undefined,
    nodes: <D,>(_p: string, f?: NodeFilter) => [...nodes.values()].filter((n) => match(n, f)) as GraphNode<D>[],
    node: <D,>(_p: string, id: string) => nodes.get(id) as GraphNode<D> | undefined,
    nextId: notImpl('nextId'),
    createNode: <D,>(_p: string, n: { id?: string; kind: NodeKind; title: string; data: D }) => {
      const g: GraphNode<D> = { id: n.id!, projectId: project.id, kind: n.kind, title: n.title, data: n.data, status: 'draft', origin: 'generated', confidence: 'high', assumption: false, citations: [], humanEdited: false, stage: 'backlog', createdAt: now, updatedAt: now, updatedBy: 'u1', rev: 1 };
      nodes.set(g.id, g as GraphNode); return g;
    },
    updateNode: <D,>(_p: string, id: string, patch: Partial<GraphNode<D>>) => {
      const n = nodes.get(id)!; Object.assign(n, patch, { rev: n.rev + 1 }); return n as GraphNode<D>;
    },
    deleteNode: (_p, id) => { nodes.delete(id); },
    nodeHistory: () => [],
    edges: (_p, f) => edges.filter((e) => (!f?.from || e.from === f.from) && (!f?.to || e.to === f.to) && (!f?.type || (Array.isArray(f.type) ? f.type : [f.type]).includes(e.type))),
    addEdge: (_p, from, to, type: EdgeType) => { const e = { id: `e${++eid}`, projectId: project.id, from, to, type }; edges.push(e); return e; },
    removeEdge: (_p, id) => { const i = edges.findIndex((e) => e.id === id); if (i >= 0) edges.splice(i, 1); },
    trace: notImpl('trace'), stages: () => [], setStage: () => {}, saveRun: () => {}, getRun: () => undefined,
    getSetting: <T,>(k: string, fb: T) => (settings.has(k) ? (settings.get(k) as T) : fb),
    setSetting: (k, v) => { settings.set(k, v); },
    getSecret: (n) => secrets.get(n),
    setSecret: (n, v) => { if (v === null) secrets.delete(n); else secrets.set(n, v); },
    hasSecret: (n) => secrets.has(n),
    audit: (e) => { audit.push(e); },
    transaction: (fn) => fn(),
  };
  seed(repo);
  return repo;
}

function seed(r: FakeRepo) {
  const p = 'p1';
  const add = <D,>(id: string, kind: NodeKind, title: string, data: D) => r.createNode<D>(p, { id, kind, title, data, stage: 'backlog' }, 'seed');
  const req = (id: string, statement: string, priority: RequirementData['priority']) => add<RequirementData>(id, 'requirement', statement, { statement, type: 'functional', priority });
  req('REQ-001', 'The intake service accepts the daily enrollment file from the partner gateway.', 'must');
  req('REQ-002', 'Every record is validated against the enrollment layout before loading.', 'must');
  req('REQ-003', 'An acknowledgement file is returned within 1 business day.', 'should');
  const bl = (id: string, level: BacklogData['level'], title: string, extra: Partial<BacklogData> = {}) => add<BacklogData>(id, 'backlog', title, { level, description: extra.description ?? `${title}.`, acceptance: extra.acceptance ?? [], ...extra });
  const story = (id: string, title: string, rank: number, points: number) => bl(id, 3, title, {
    rank,
    description: `As an enrollment operations analyst, I want to ${title.toLowerCase()}, so that partner files are processed "on time", without manual work.`,
    acceptance: [
      { given: 'a well-formed enrollment file, with 3 records', when: 'the nightly intake runs', then: 'all 3 records are processed' },
      { given: 'a file with one malformed record', when: 'the intake runs', then: 'the record is rejected, and the reason is logged' },
    ],
    estimate: { points, reasoning: `Similar in size to the last intake change; ${points} points.` },
    sprint: 1,
  });
  bl('EPI-01', 0, 'Partner enrollment modernisation', { rank: 1 });
  bl('EPI-02', 1, 'Enrollment file intake', { rank: 1 });
  bl('EPI-03', 1, 'Acknowledgements and errors', { rank: 2 });
  bl('FEA-01', 2, 'Receive and validate files', { rank: 1 });
  bl('FEA-02', 2, 'Load enrollment records', { rank: 2 });
  bl('FEA-03', 2, 'Return acknowledgements', { rank: 3 });
  story('STO-001', 'Receive the daily file from the gateway', 1, 3);
  story('STO-002', 'Validate records against the layout', 2, 5);
  story('STO-003', 'Quarantine files that fail validation', 3, 2);
  story('STO-004', 'Transform records to the member model', 4, 5);
  story('STO-005', 'Load records into the enrollment store', 5, 3);
  story('STO-006', 'Build the acknowledgement file', 6, 3);
  story('STO-007', 'Send the acknowledgement within one business day', 7, 2);
  story('STO-008', 'Report rejected records to operations', 8, 1);
  for (const [i, s] of ['STO-001', 'STO-002', 'STO-002', 'STO-004', 'STO-006', 'STO-007'].entries()) bl(`SUB-00${i + 1}`, 4, `Sub-task ${i + 1} for ${s}`, { rank: i + 1 });
  const par = (a: string, b: string) => r.addEdge(p, a, b, 'parent');
  par('EPI-01', 'EPI-02'); par('EPI-01', 'EPI-03');
  par('EPI-02', 'FEA-01'); par('EPI-02', 'FEA-02'); par('EPI-03', 'FEA-03');
  par('FEA-01', 'STO-001'); par('FEA-01', 'STO-002'); par('FEA-01', 'STO-003');
  par('FEA-02', 'STO-004'); par('FEA-02', 'STO-005');
  par('FEA-03', 'STO-006'); par('FEA-03', 'STO-007'); par('FEA-03', 'STO-008');
  ['STO-001', 'STO-002', 'STO-002', 'STO-004', 'STO-006', 'STO-007'].forEach((s, i) => par(s, `SUB-00${i + 1}`));
  r.addEdge(p, 'REQ-001', 'EPI-02', 'derives'); r.addEdge(p, 'REQ-001', 'STO-001', 'derives');
  r.addEdge(p, 'REQ-002', 'STO-002', 'derives'); r.addEdge(p, 'REQ-003', 'EPI-03', 'derives');
  add('CMP-01', 'component', 'Intake gateway adapter', { type: 'code', description: 'Adapter', system: 'Intake', changeType: 'new' });
  r.addEdge(p, 'STO-001', 'CMP-01', 'implements');
  const test = (id: string, title: string, storyId: string, reqId: string) => {
    add<TestData>(id, 'test', title, { type: 'positive', layer: 'file', preconditions: ['The gateway folder is empty.'], steps: [{ action: 'Drop a valid file in the gateway folder', expected: 'The file is picked up' }, { action: 'Run the intake', expected: 'All records load' }], testData: 'Three-record sample', expected: 'Records are loaded', priority: 'high', automation: 'complete' });
    r.addEdge(p, id, storyId, 'tests'); r.addEdge(p, id, reqId, 'verifies');
  };
  test('TC-0001', 'Valid file is received', 'STO-001', 'REQ-001');
  test('TC-0002', 'Malformed record is rejected', 'STO-002', 'REQ-002');
  test('TC-0003', 'Records load into the store', 'STO-005', 'REQ-001');
  test('TC-0004', 'Acknowledgement is built', 'STO-006', 'REQ-003');
  test('TC-0005', 'Acknowledgement is sent on time', 'STO-007', 'REQ-003');
}

export function makeCtx(repo: FakeRepo = makeRepo()): Ctx & { repo: FakeRepo } {
  const db = new DatabaseSync(':memory:');
  return {
    db, repo, dataDir: '', rootDir: '', port: 4850,
    requireRole: () => (_req, _res, next) => next(),
    user: () => ({ id: 'u1', username: 'author', displayName: 'Author', role: 'author', createdAt: '' }),
    fail: (res, code, message, detail) => { res.status(code === 'not-found' ? 404 : code === 'forbidden' ? 403 : code === 'conflict' ? 409 : code === 'invalid' ? 400 : code === 'jira-unreachable' ? 502 : 500).json({ error: { code, message, detail } }); },
    project: (req, res) => { const p = repo.getProject(String(req.params.p)); if (!p) res.status(404).json({ error: { code: 'not-found', message: 'Project not found.' } }); return p; },
    h: (fn) => (req, res, next) => { Promise.resolve(fn(req, res, next)).catch(next); },
    emit: () => {}, on: () => () => {},
  };
}
