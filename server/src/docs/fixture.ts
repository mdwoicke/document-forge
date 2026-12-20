// Test support for the documents area: a small in-memory Repo and Ctx, seeded with a hand-built graph for a
// fictional eligibility file intake project. All organisations and systems here are invented.
import { DatabaseSync } from 'node:sqlite';
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import type { Ctx, Repo, NewNode, NodeFilter } from '../context.ts';
import type {
  Project, GraphNode, GraphEdge, NodeKind, EdgeType, StageStatus, User, Role, AuditEntry, ProjectSettings,
  RequirementData, CapabilityData, BacklogData, ComponentData, TestData, InterfaceData, DataElementData, MappingData,
  FlowData, RiskData, QuestionData, TermData, SectionData, StageId,
} from '../../../shared/types.ts';

const AT = '2027-01-04T09:00:00.000Z';

export function fixtureSettings(over: Partial<ProjectSettings> = {}): ProjectSettings {
  return {
    levelNames: { l0: 'Parent Epic', l1: 'Epic', l2: 'Feature', l3: 'Story', l4: 'Sub-task' },
    featureMeaning: 'sub-capability',
    raidLabel: 'RAID',
    sprintLengthDays: 10,
    teamCapacityPerSprint: 13,
    velocityAssumption: 12,
    sprintStartDate: '2027-01-04',
    estimateScale: 'fibonacci',
    exitCriteria: { minExecutedPct: 95, minPassPct: 95, maxOpenCritical: 0, maxOpenHigh: 2, requireAllMustHaveCovered: true, maxFlaky: 3 },
    ...over,
  };
}

export class FakeRepo implements Repo {
  projects: Project[] = [];
  nodeList: GraphNode[] = [];
  edgeList: GraphEdge[] = [];
  auditLog: AuditEntry[] = [];
  settingsMap = new Map<string, unknown>();
  stagesByProject = new Map<string, StageStatus[]>();
  private edgeSeq = 0;

  listProjects(): Project[] { return this.projects; }
  getProject(idOrKey: string): Project | undefined { return this.projects.find((p) => p.id === idOrKey || p.key === idOrKey); }
  createProject(input: { name: string; key?: string; description?: string; sample?: boolean }, by: string): Project {
    const p: Project = {
      id: `prj-${this.projects.length + 1}`, key: input.key ?? `P${this.projects.length + 1}`, name: input.name,
      description: input.description ?? '', createdAt: AT, updatedAt: AT, createdBy: by, settings: fixtureSettings(), sample: input.sample,
    };
    this.projects.push(p);
    return p;
  }
  updateProject(id: string, patch: Partial<Pick<Project, 'name' | 'description' | 'settings'>>): Project {
    const p = this.getProject(id)!;
    Object.assign(p, patch);
    return p;
  }
  deleteProject(id: string): void { this.projects = this.projects.filter((p) => p.id !== id); }
  listDocs(): never[] { return []; }
  getDoc(): undefined { return undefined; }
  primaryDoc(): undefined { return undefined; }
  saveDoc(): void { /* not used by documents */ }
  saveDocVersion(): void { /* not used by documents */ }
  getDocVersion(): undefined { return undefined; }
  listDocVersions(): never[] { return []; }
  sentences(): never[] { return []; }
  sentence(): undefined { return undefined; }
  rawPath(): undefined { return undefined; }
  nodes<D = unknown>(projectId: string, filter?: NodeFilter): GraphNode<D>[] {
    const kinds = filter?.kind ? (Array.isArray(filter.kind) ? filter.kind : [filter.kind]) : undefined;
    const statuses = filter?.status ? (Array.isArray(filter.status) ? filter.status : [filter.status]) : undefined;
    return this.nodeList.filter((n) => n.projectId === projectId
      && (!kinds || kinds.includes(n.kind)) && (!statuses || statuses.includes(n.status))
      && (!filter?.ids || filter.ids.includes(n.id))) as GraphNode<D>[];
  }
  node<D = unknown>(projectId: string, id: string): GraphNode<D> | undefined {
    return this.nodeList.find((n) => n.projectId === projectId && n.id === id) as GraphNode<D> | undefined;
  }
  nextId(_projectId: string, kind: NodeKind): string { return `${kind.toUpperCase()}-${this.nodeList.length + 1}`; }
  createNode<D>(projectId: string, n: NewNode<D>, by: string): GraphNode<D> {
    const node: GraphNode<D> = {
      id: n.id ?? this.nextId(projectId, n.kind), projectId, kind: n.kind, title: n.title, data: n.data,
      status: n.status ?? 'draft', origin: n.origin ?? 'generated', confidence: n.confidence ?? 'high',
      assumption: n.assumption ?? false, citations: n.citations ?? [], humanEdited: false, stage: n.stage,
      createdAt: AT, updatedAt: AT, updatedBy: by, rev: 1,
    };
    this.nodeList.push(node as GraphNode);
    return node;
  }
  updateNode<D>(projectId: string, id: string, patch: Partial<Pick<GraphNode<D>, 'title' | 'data' | 'status' | 'confidence' | 'assumption' | 'citations' | 'staleReason'>>, by: string, opts?: { human?: boolean }): GraphNode<D> {
    const n = this.node<D>(projectId, id);
    if (!n) throw new Error(`No node ${id}`);
    Object.assign(n, patch, { updatedBy: by, rev: n.rev + 1 });
    if (opts?.human) n.humanEdited = true;
    return n;
  }
  deleteNode(projectId: string, id: string): void {
    this.nodeList = this.nodeList.filter((n) => !(n.projectId === projectId && n.id === id));
    this.edgeList = this.edgeList.filter((e) => !(e.projectId === projectId && (e.from === id || e.to === id)));
  }
  nodeHistory(): never[] { return []; }
  edges(projectId: string, filter?: { from?: string; to?: string; type?: EdgeType | EdgeType[] }): GraphEdge[] {
    const types = filter?.type ? (Array.isArray(filter.type) ? filter.type : [filter.type]) : undefined;
    return this.edgeList.filter((e) => e.projectId === projectId && (!filter?.from || e.from === filter.from)
      && (!filter?.to || e.to === filter.to) && (!types || types.includes(e.type)));
  }
  addEdge(projectId: string, from: string, to: string, type: EdgeType, note?: string): GraphEdge {
    const existing = this.edgeList.find((e) => e.projectId === projectId && e.from === from && e.to === to && e.type === type);
    if (existing) return existing;
    const e: GraphEdge = { id: `E${++this.edgeSeq}`, projectId, from, to, type, note };
    this.edgeList.push(e);
    return e;
  }
  removeEdge(_projectId: string, edgeId: string): void { this.edgeList = this.edgeList.filter((e) => e.id !== edgeId); }
  trace(): never { throw new Error('trace is not part of the documents fixture'); }
  stages(projectId: string): StageStatus[] { return this.stagesByProject.get(projectId) ?? []; }
  setStage(): void { /* not used */ }
  saveRun(): void { /* not used */ }
  getRun(): undefined { return undefined; }
  getSetting<T>(key: string, fallback: T): T { return (this.settingsMap.has(key) ? this.settingsMap.get(key) : fallback) as T; }
  setSetting(key: string, value: unknown): void { this.settingsMap.set(key, value); }
  getSecret(): undefined { return undefined; }
  setSecret(): void { /* not used */ }
  hasSecret(): boolean { return false; }
  audit(e: Omit<AuditEntry, 'id' | 'at' | 'userName'> & { userName?: string }): void {
    this.auditLog.push({ id: `A${this.auditLog.length + 1}`, at: AT, userName: e.userName ?? e.userId, ...e });
  }
  transaction<T>(fn: () => T): T { return fn(); }
}

/** A Ctx with an in-memory database. Requests authenticate with the header `x-test-role` (default admin). */
export function fakeCtx(repo: FakeRepo = new FakeRepo()): Ctx & { repo: FakeRepo } {
  const db = new DatabaseSync(':memory:');
  const userOf = (req: Request): User => {
    const role = (req.header('x-test-role') ?? 'admin') as Role;
    return { id: `u-${role}`, username: role, displayName: `Test ${role}`, role, createdAt: AT };
  };
  const listeners = new Map<string, Set<(p: unknown) => void>>();
  const ctx: Ctx & { repo: FakeRepo } = {
    db, repo, dataDir: '', rootDir: '', port: 0,
    requireRole: (...roles: Role[]): RequestHandler => (req, res, next) => {
      const u = userOf(req);
      if (roles.length && !roles.includes(u.role)) { ctx.fail(res, 'forbidden', 'Your role cannot do this.'); return; }
      next();
    },
    user: userOf,
    fail: (res, code, message, detail) => {
      const status = { unauthenticated: 401, forbidden: 403, 'not-found': 404, invalid: 400, conflict: 409, 'provider-unavailable': 503, 'jira-unreachable': 502, internal: 500 }[code];
      res.status(status).json({ error: { code, message, detail } });
    },
    project: (req: Request, res: Response) => {
      const p = repo.getProject(String(req.params.p));
      if (!p) ctx.fail(res, 'not-found', 'That project does not exist.');
      return p;
    },
    h: (fn) => (req: Request, res: Response, next: NextFunction) => {
      Promise.resolve().then(() => fn(req, res, next)).catch((err: unknown) => {
        if (!res.headersSent) ctx.fail(res, 'internal', err instanceof Error ? err.message : String(err));
      });
    },
    emit: (topic, payload) => { for (const fn of listeners.get(topic) ?? []) fn(payload); },
    on: (topic, fn) => {
      const set = listeners.get(topic) ?? listeners.set(topic, new Set()).get(topic)!;
      set.add(fn);
      return () => set.delete(fn);
    },
  };
  return ctx;
}

// ---------- the seeded project ----------

export const PROJECT_ID = 'prj-elig';

export function seedEmptyProject(repo: FakeRepo, id = 'prj-empty', key = 'EMPTY'): Project {
  const p: Project = { id, key, name: 'Empty Project', description: 'A project with no graph yet.', createdAt: AT, updatedAt: AT, createdBy: 'u-admin', settings: fixtureSettings() };
  repo.projects.push(p);
  return p;
}

export function seedEligibilityProject(repo: FakeRepo, settings: Partial<ProjectSettings> = {}): Project {
  const p: Project = {
    id: PROJECT_ID, key: 'ELIG', name: 'Eligibility File Intake',
    description: 'Weekly eligibility file intake from the Brightwater Employer Group into the Larkspur enrollment platform.',
    createdAt: AT, updatedAt: AT, createdBy: 'u-admin', settings: fixtureSettings(settings),
  };
  repo.projects.push(p);
  let s = 0;
  const node = <D>(kind: NodeKind, id: string, title: string, data: D, stage: StageId, extra: Partial<GraphNode> = {}): void => {
    s++;
    repo.nodeList.push({
      id, projectId: p.id, kind, title, data, status: 'approved', origin: 'generated', confidence: 'high', assumption: false,
      citations: extra.assumption ? [] : [{ sentenceId: `dv1:${s}` }], humanEdited: false, stage,
      createdAt: AT, updatedAt: AT, updatedBy: 'u-author', rev: 1, ...extra,
    } as GraphNode);
  };
  const edge = (from: string, to: string, type: EdgeType, note?: string) => repo.addEdge(p.id, from, to, type, note);

  // requirements
  const req = (id: string, statement: string, type: RequirementData['type'], priority: RequirementData['priority'], cap: string, extra: Partial<GraphNode> = {}, more: Partial<RequirementData> = {}) =>
    node<RequirementData>('requirement', id, statement.replace(/^The [a-z ]+ shall /, '').replace(/\.$/, ''), {
      statement, type, priority, capabilityRef: cap, sourceRef: `BR-${id.slice(4)}`, actor: 'Intake Service',
      quality: { ambiguity: 85, testability: 90, completeness: 80, overall: 85, issues: [] }, ...more,
    }, 'understand', extra);
  req('REQ-001', 'The intake service shall receive the weekly eligibility file from the employer group over SFTP.', 'functional', 'must', '1');
  req('REQ-002', 'The intake service shall send an acknowledgement file to the employer group within 1 business day of receipt.', 'functional', 'must', '3');
  req('REQ-003', 'The intake service shall reject a member record whose member ID is not 9 alphanumeric characters.', 'business-rule', 'must', '1');
  req('REQ-004', 'The intake service shall reject a member record whose date of birth is missing, invalid or in the future.', 'business-rule', 'must', '1');
  req('REQ-005', 'The intake service shall reject coverage effective dates earlier than the plan year start where appropriate.', 'business-rule', 'should', '1', {}, {
    quality: { ambiguity: 40, testability: 55, completeness: 60, overall: 52, issues: [
      { dimension: 'ambiguity', note: '"Where appropriate" does not say when the rule applies.', suggestion: 'State the plan types the rule applies to.' },
    ] },
  });
  req('REQ-006', 'The intake service shall transform each valid member record into the enrollment platform format.', 'functional', 'must', '2');
  req('REQ-007', 'The intake service shall insert or update enrollment records keyed by member ID.', 'functional', 'must', '2');
  req('REQ-008', 'The intake service shall write rejected records to a reject file with a reason code for each record.', 'error-handling', 'must', '3');
  req('REQ-009', 'The intake service shall process a file of 50,000 records within 30 minutes.', 'non-functional', 'must', '2');
  req('REQ-010', 'The intake service shall encrypt member personal data in transit and at rest.', 'non-functional', 'must', '1');
  req('REQ-011', 'The intake service shall reject the whole file when the trailer record count does not match the detail record count.', 'error-handling', 'should', '1');
  req('REQ-012', 'The intake service shall email a daily intake summary to Enrollment Operations.', 'functional', 'could', '3', { assumption: true, confidence: 'low', origin: 'heuristic' });
  edge('REQ-004', 'REQ-005', 'conflicts', 'Both rules define date validation, with different cut-off dates.');
  edge('REQ-011', 'REQ-008', 'duplicates', 'Both describe rejecting records when counts do not match.');

  // capabilities
  node<CapabilityData>('capability', 'CAP-1', 'Receive and validate eligibility files', { number: '1', level: 1, description: 'Receive the weekly file and check it against the file layout and business rules.' }, 'design');
  node<CapabilityData>('capability', 'CAP-2', 'Transform and load enrollment', { number: '2', level: 1, description: 'Turn valid member records into enrollment records and load them.' }, 'design');
  node<CapabilityData>('capability', 'CAP-3', 'Acknowledge and report', { number: '3', level: 1, description: 'Tell the employer group and operations what happened to each file.' }, 'design');
  for (const [r, c] of [['REQ-001', 'CAP-1'], ['REQ-003', 'CAP-1'], ['REQ-004', 'CAP-1'], ['REQ-005', 'CAP-1'], ['REQ-010', 'CAP-1'], ['REQ-011', 'CAP-1'],
    ['REQ-006', 'CAP-2'], ['REQ-007', 'CAP-2'], ['REQ-009', 'CAP-2'], ['REQ-002', 'CAP-3'], ['REQ-008', 'CAP-3'], ['REQ-012', 'CAP-3']]) edge(r, c, 'derives');

  // components
  const cmp = (id: string, title: string, data: ComponentData) => node<ComponentData>('component', id, title, data, 'design');
  cmp('CMP-01', 'SFTP landing zone', { type: 'configuration', description: 'Inbound folder, key exchange and file pickup schedule for the employer group.', system: 'Managed File Transfer', changeType: 'changed', effortDays: 2, sequence: 1, owner: 'Integration Platform Team' });
  cmp('CMP-02', 'Eligibility record validator', { type: 'code', description: 'Checks the header, trailer and every detail record against the layout and business rules.', system: 'Intake Service', changeType: 'new', effortDays: 6, sequence: 2, owner: 'Intake Development Team' });
  cmp('CMP-03', 'Enrollment loader procedure', { type: 'stored-procedure', description: 'Inserts or updates enrollment rows keyed by member ID.', system: 'Enrollment Database', changeType: 'changed', effortDays: 4, sequence: 3 });
  cmp('CMP-04', 'Acknowledgement generator', { type: 'code', description: 'Builds the acknowledgement file with accepted and rejected counts.', system: 'Intake Service', changeType: 'new', effortDays: 3, sequence: 4, owner: 'Intake Development Team' });
  edge('CMP-02', 'CMP-01', 'depends-on');
  edge('CMP-03', 'CMP-02', 'depends-on');
  edge('CMP-04', 'CMP-02', 'depends-on');
  for (const [r, c] of [['REQ-001', 'CMP-01'], ['REQ-003', 'CMP-02'], ['REQ-004', 'CMP-02'], ['REQ-007', 'CMP-03'], ['REQ-002', 'CMP-04']]) edge(r, c, 'derives');

  // backlog
  const bl = (id: string, title: string, data: BacklogData, extra: Partial<GraphNode> = {}) => node<BacklogData>('backlog', id, title, data, 'backlog', extra);
  const ac = (given: string, when: string, then: string) => ({ given, when, then });
  bl('EPI-01', 'Eligibility file intake', { level: 1, description: 'Receive, validate, load and acknowledge the weekly eligibility file.', acceptance: [] });
  bl('FEA-01', 'File receipt and validation', { level: 2, description: 'Receive the file and check every record.', acceptance: [] });
  bl('FEA-02', 'Load and acknowledge', { level: 2, description: 'Load valid records and acknowledge the file.', acceptance: [] });
  edge('EPI-01', 'FEA-01', 'parent');
  edge('EPI-01', 'FEA-02', 'parent');
  const story = (id: string, title: string, parent: string, points: number | undefined, workType: BacklogData['workType'], reqs: string[], cmps: string[], deps: string[]) => {
    bl(id, title, {
      level: 3, description: `As an enrollment analyst, I want to ${title.toLowerCase()}, so that member coverage is correct.`,
      acceptance: [ac('a well-formed weekly file', `the intake service processes it`, `the outcome for ${title.toLowerCase()} is recorded`)],
      estimate: points === undefined ? undefined : { points, reasoning: 'Similar in size to earlier intake work.' }, workType,
    });
    edge(parent, id, 'parent');
    for (const r of reqs) edge(r, id, 'derives');
    for (const c of cmps) edge(id, c, 'implements');
    for (const d of deps) edge(id, d, 'depends-on');
  };
  story('STO-001', 'Receive the weekly file over SFTP', 'FEA-01', 5, 'receive', ['REQ-001', 'REQ-010'], ['CMP-01'], []);
  story('STO-002', 'Validate each member record', 'FEA-01', 8, 'validate', ['REQ-003', 'REQ-004', 'REQ-005', 'REQ-011'], ['CMP-02'], ['STO-001']);
  story('STO-003', 'Write the reject file', 'FEA-01', 3, 'error-handling', ['REQ-008'], ['CMP-02'], ['STO-002']);
  story('STO-004', 'Transform records to the enrollment format', 'FEA-02', 5, 'transform', ['REQ-006'], ['CMP-03'], ['STO-002']);
  story('STO-005', 'Load enrollment records', 'FEA-02', 8, 'load', ['REQ-007', 'REQ-009'], ['CMP-03'], ['STO-004']);
  story('STO-006', 'Send the acknowledgement file', 'FEA-02', 3, 'acknowledge', ['REQ-002'], ['CMP-04'], ['STO-005', 'STO-003']);
  bl('SUB-001', 'Add member ID format check', { level: 4, description: 'Implement the 9-character member ID rule.', acceptance: [], estimate: { points: 1, reasoning: 'Small rule.' } });
  edge('STO-002', 'SUB-001', 'parent');

  // tests
  const tc = (id: string, title: string, data: Partial<TestData>, reqs: string[], storiesOf: string[], extra: Partial<GraphNode> = {}) => {
    node<TestData>('test', id, title, {
      type: 'positive', layer: 'file', preconditions: ['The SFTP landing zone is configured.'],
      steps: [{ action: 'Drop the prepared test file into the landing zone.', expected: 'The file is picked up within 5 minutes.' }],
      testData: 'Synthetic weekly file with 20 member records.', expected: 'The file is processed as described.', priority: 'high', automation: 'needs-sample-file', ...data,
    } as TestData, 'tests', extra);
    for (const r of reqs) edge(id, r, 'verifies');
    for (const st of storiesOf) edge(id, st, 'tests');
  };
  tc('TC-0001', 'Valid weekly file is received and processed', { uat: true, priority: 'critical' }, ['REQ-001'], ['STO-001']);
  tc('TC-0002', 'Member ID with 8 characters is rejected', { type: 'negative', automation: 'complete' }, ['REQ-003'], ['STO-002']);
  tc('TC-0003', 'Date of birth equal to today is accepted', { type: 'boundary', automation: 'complete' }, ['REQ-004'], ['STO-002']);
  tc('TC-0004', 'Rejected records appear in the reject file with reason codes', { type: 'negative' }, ['REQ-008'], ['STO-003']);
  tc('TC-0005', 'Valid records are transformed to the enrollment format', {}, ['REQ-006'], ['STO-004'], { status: 'stale', staleReason: 'REQ-006 changed in version 2 of the BRD.' });
  tc('TC-0006', 'Existing member is updated rather than duplicated', { uat: true }, ['REQ-007'], ['STO-005']);
  tc('TC-0007', 'A 50,000 record file loads within 30 minutes', { type: 'non-functional', layer: 'data', priority: 'medium', automation: 'manual' }, ['REQ-009'], ['STO-005']);
  tc('TC-0008', 'Acknowledgement is sent within 1 business day', { uat: true, layer: 'manual', automation: 'manual' }, ['REQ-002'], ['STO-006']);

  // interfaces
  node<InterfaceData>('interface', 'IF-01', 'Weekly eligibility file', {
    direction: 'inbound', source: 'Brightwater Employer Group benefits platform', target: 'Intake Service', protocol: 'SFTP', format: 'Fixed-width text, header, detail and trailer records',
    frequency: 'Weekly, Mondays by 06:00', volume: 'Up to 50,000 records', errorHandling: 'Record-level rejects go to the reject file; a count mismatch rejects the whole file.',
    security: 'SSH key authentication; file encrypted with the exchange key.', fileNamePattern: 'BWEG_ELIG_YYYYMMDD.txt',
  }, 'design');
  node<InterfaceData>('interface', 'IF-02', 'Acknowledgement file', {
    direction: 'outbound', source: 'Intake Service', target: 'Brightwater Employer Group benefits platform', protocol: 'SFTP', format: 'CSV',
    frequency: 'Once per received file', errorHandling: 'Resent on the next pickup if delivery fails.', security: 'SSH key authentication.', fileNamePattern: 'BWEG_ACK_YYYYMMDD.csv',
  }, 'design', { assumption: true, confidence: 'medium' });
  edge('REQ-001', 'IF-01', 'derives');
  edge('REQ-002', 'IF-02', 'derives');

  // data elements
  const de = (id: string, name: string, data: Partial<DataElementData>, extra: Partial<GraphNode> = {}) =>
    node<DataElementData>('data-element', id, name, { name, description: `${name} of the member.`, dataType: 'Text', required: true, pii: false, record: 'Detail', ...data } as DataElementData, 'design', extra);
  de('DE-001', 'Record Type', { description: 'H for header, D for detail, T for trailer.', length: 1, allowedValues: ['H', 'D', 'T'], position: { start: 1, end: 1 }, record: 'All' });
  de('DE-002', 'Member ID', { length: 9, format: 'Alphanumeric', pii: true, position: { start: 2, end: 10 }, rule: 'REQ-003' });
  de('DE-003', 'Last Name', { length: 35, pii: true, position: { start: 11, end: 45 } });
  de('DE-004', 'First Name', { length: 25, pii: true, position: { start: 46, end: 70 } });
  de('DE-005', 'Date of Birth', { dataType: 'Date', length: 8, format: 'CCYYMMDD', pii: true, position: { start: 71, end: 78 }, rule: 'REQ-004' });
  de('DE-006', 'Gender Code', { length: 1, allowedValues: ['F', 'M', 'U'], required: false, position: { start: 79, end: 79 } }, { assumption: true, confidence: 'low' });
  de('DE-007', 'Coverage Effective Date', { dataType: 'Date', length: 8, format: 'CCYYMMDD', position: { start: 80, end: 87 }, rule: 'REQ-005' });
  de('DE-008', 'Plan Code', { length: 6, position: { start: 88, end: 93 } });
  de('DE-009', 'Relationship Code', { length: 2, allowedValues: ['18', '01', '19'], position: { start: 94, end: 95 } });
  de('DE-010', 'Trailer Record Count', { dataType: 'Number', length: 9, record: 'Trailer', position: { start: 2, end: 10 }, rule: 'REQ-011' });
  for (const [r, d] of [['REQ-003', 'DE-002'], ['REQ-004', 'DE-005'], ['REQ-005', 'DE-007'], ['REQ-011', 'DE-010']]) edge(r, d, 'derives');

  // mappings
  const mp = (id: string, srcField: string, tgtField: string, transformation: string, change: MappingData['changeFromCurrent'], extra: Partial<MappingData> = {}) =>
    node<MappingData>('mapping', id, `${srcField} to ${tgtField}`, { sourceSystem: 'Eligibility file', sourceField: srcField, targetSystem: 'Enrollment Database', targetField: tgtField, transformation, changeFromCurrent: change, ...extra }, 'design');
  mp('MAP-001', 'Member ID', 'ENROLLEE.MEMBER_NBR', 'Trim and upper-case.', 'unchanged');
  mp('MAP-002', 'Last Name', 'ENROLLEE.LAST_NM', 'Trim trailing spaces.', 'unchanged');
  mp('MAP-003', 'First Name', 'ENROLLEE.FIRST_NM', 'Trim trailing spaces.', 'unchanged');
  mp('MAP-004', 'Date of Birth', 'ENROLLEE.BIRTH_DT', 'Convert CCYYMMDD to a date.', 'changed');
  mp('MAP-005', 'Coverage Effective Date', 'COVERAGE.EFF_DT', 'Convert CCYYMMDD to a date.', 'new', { rule: 'REQ-005' });
  mp('MAP-006', 'Plan Code', 'COVERAGE.PLAN_CD', 'Look up the plan code crosswalk.', 'new', { defaultValue: 'UNKNWN' });
  edge('REQ-006', 'MAP-001', 'derives');
  edge('REQ-006', 'MAP-004', 'derives');

  // future-state flow
  const flow: FlowData = {
    description: 'Future-state handling of one weekly eligibility file from delivery to acknowledgement.', state: 'future',
    steps: [
      { id: 's1', lane: 'Employer Group', laneType: 'people', label: 'Deliver weekly file', kind: 'start', change: 'unchanged', next: [{ to: 's2' }] },
      { id: 's2', lane: 'Intake Service', laneType: 'system', label: 'Pick up new file', kind: 'step', change: 'changed', next: [{ to: 's3' }] },
      { id: 's3', lane: 'Intake Service', laneType: 'system', label: 'Header and trailer valid?', kind: 'decision', change: 'new', next: [{ to: 's4', label: 'Yes' }, { to: 's9', label: 'No' }] },
      { id: 's4', lane: 'Intake Service', laneType: 'system', label: 'Validate each record', kind: 'step', change: 'new', next: [{ to: 's5' }, { to: 's8', label: 'Rejected records' }] },
      { id: 's5', lane: 'Intake Service', laneType: 'system', label: 'Transform valid records', kind: 'step', change: 'new', next: [{ to: 's6' }] },
      { id: 's6', lane: 'Enrollment Database', laneType: 'system', label: 'Insert or update enrollment', kind: 'step', change: 'changed', next: [{ to: 's7' }] },
      { id: 's7', lane: 'Intake Service', laneType: 'system', label: 'Send acknowledgement', kind: 'step', change: 'new', next: [{ to: 's10' }] },
      { id: 's8', lane: 'Enrollment Operations', laneType: 'people', label: 'Review reject file', kind: 'error', change: 'new', next: [{ to: 's7' }] },
      { id: 's9', lane: 'Enrollment Operations', laneType: 'people', label: 'Contact employer group', kind: 'error', change: 'unchanged', next: [{ to: 's10' }] },
      { id: 's10', lane: 'Employer Group', laneType: 'people', label: 'Acknowledgement received', kind: 'end', change: 'unchanged', next: [] },
    ],
  };
  node<FlowData>('flow', 'FLW-01', 'Weekly eligibility file intake', flow, 'design');
  edge('REQ-001', 'FLW-01', 'derives');

  // risks, questions, terms
  node<RiskData>('risk', 'RSK-01', 'Late file delivery', { raidType: 'risk', description: 'The employer group delivers the file after the Monday 06:00 cut-off.', probability: 'medium', impact: 'high', mitigation: 'Agree a delivery window and alert when the file is late.', owner: 'Enrollment Operations Lead' }, 'design');
  node<RiskData>('risk', 'RSK-02', 'One file per week', { raidType: 'assumption', description: 'The employer group sends exactly one full file each week.', probability: 'low', impact: 'medium', mitigation: 'Confirm with the employer group before build.', owner: 'Business Analyst' }, 'design', { assumption: true, confidence: 'low' });
  node<RiskData>('risk', 'RSK-03', 'Database change window', { raidType: 'dependency', description: 'The loader change needs a database release window.', probability: 'medium', impact: 'medium', mitigation: 'Book the window two sprints ahead.', owner: 'Database Administrator' }, 'design');
  edge('REQ-009', 'RSK-01', 'raises');
  const q = (id: string, data: QuestionData, req: string) => { node<QuestionData>('question', id, data.question, data, 'quality'); edge(req, id, 'raises'); };
  q('Q-01', { question: 'Should a file be rejected when more than a set share of its records fail validation?', addressedTo: 'Enrollment Operations Lead', why: 'The BRD does not say when record failures should stop the whole file.', blocking: true }, 'REQ-008');
  q('Q-02', { question: 'Which plan types does the plan-year start date rule apply to?', addressedTo: 'Enrollment Operations Lead', why: 'REQ-005 says "where appropriate".', blocking: false }, 'REQ-005');
  q('Q-03', { question: 'Which encryption standard applies to files at rest?', addressedTo: 'Information Security Officer', why: 'REQ-010 names encryption but no standard.', blocking: false }, 'REQ-010');
  q('Q-04', { question: 'Does the acknowledgement count business days in the employer group time zone?', addressedTo: 'Integration Platform Lead', why: 'REQ-002 uses business days without a calendar.', blocking: false, answer: 'Yes, the employer group time zone and its holiday calendar.', answeredBy: 'u-reviewer', answeredAt: AT }, 'REQ-002');
  const term = (id: string, title: string, definition: string, aliases?: string[]) => node<TermData>('term', id, title, { definition, aliases }, 'design');
  term('TRM-01', 'Eligibility file', 'The weekly file listing every covered member of the employer group.', ['834 file']);
  term('TRM-02', 'Reject file', 'The file listing records that failed validation, each with a reason code.');
  term('TRM-03', 'Acknowledgement', 'The file sent back to the employer group with accepted and rejected counts.', ['Ack']);
  term('TRM-04', 'Member ID', 'The 9-character identifier the employer group assigns to each member.');
  term('TRM-05', 'Plan year', 'The 12-month period a benefit plan runs for.');

  // tech-spec sections drafted by the model stage
  const sec = (id: string, sectionKey: string, heading: string, order: number, carried: SectionData['carried'], body: SectionData['body'], reqs: string[], extra: Partial<GraphNode> = {}) => {
    node<SectionData>('section', id, heading, { docType: 'tech-spec', sectionKey, heading, order, body, carried }, 'documents', extra);
    for (const r of reqs) edge(r, id, 'derives');
  };
  sec('SEC-tech-spec-01', 'purpose', 'Purpose and Scope', 1, 'carried', [
    { id: 'b1', t: 'p', text: 'This specification describes how the intake service receives, validates, loads and acknowledges the weekly eligibility file.', refs: ['REQ-001', 'REQ-002'] },
    { id: 'b2', t: 'p', text: 'Claims, billing and member correspondence are out of scope.' },
  ], ['REQ-001']);
  sec('SEC-tech-spec-02', 'validation', 'Validation Rules', 2, 'changed', [
    { id: 'b1', t: 'p', text: 'Each detail record is checked for member ID format, date of birth and coverage effective date.', refs: ['REQ-003', 'REQ-004', 'REQ-005'] },
    { id: 'b2', t: 'list', items: [{ text: 'Member ID must be 9 alphanumeric characters.', refs: ['REQ-003'] }, { text: 'Date of birth must be a valid past date.', refs: ['REQ-004'] }] },
  ], ['REQ-003', 'REQ-004']);
  sec('SEC-tech-spec-03', 'errors', 'Error Handling and Rejects', 3, 'new', [
    { id: 'b1', t: 'p', text: 'Rejected records are written to the reject file with a reason code.', refs: ['REQ-008'] },
    { id: 'b2', t: 'p', text: 'A file whose trailer count does not match is rejected as a whole and operations is alerted.', refs: ['REQ-011'], assumption: true },
  ], ['REQ-008', 'REQ-011']);

  repo.stagesByProject.set(p.id, (['intake', 'understand', 'quality', 'design', 'backlog', 'tests', 'documents', 'plan', 'jira', 'automation', 'progress'] as StageId[])
    .map((stage, i) => ({ stage, n: i + 1, label: stage[0].toUpperCase() + stage.slice(1), state: i < 6 ? 'approved' : i === 6 ? 'awaiting-approval' : 'locked', counts: {} })));
  return p;
}

export function eligibilityFixture(settings: Partial<ProjectSettings> = {}) {
  const repo = new FakeRepo();
  const project = seedEligibilityProject(repo, settings);
  const empty = seedEmptyProject(repo);
  const ctx = fakeCtx(repo);
  return { repo, ctx, project, empty };
}
