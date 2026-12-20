// In-memory stand-in for the core Repo, used only by the testing area's unit tests.
// It implements the parts of the Repo contract that automation/ and results/ call; the rest throw.
import { DatabaseSync } from 'node:sqlite';
import type { Repo, NewNode, NodeFilter, Ctx } from '../../context.ts';
import type {
  Project, GraphNode, GraphEdge, NodeKind, EdgeType, User, ProjectSettings, AuditEntry,
} from '../../../../shared/types.ts';

const PREFIX: Record<NodeKind, string> = {
  requirement: 'REQ', capability: 'CAP', backlog: 'STO', component: 'CMP', test: 'TC', risk: 'RSK',
  question: 'Q', interface: 'IF', 'data-element': 'DE', mapping: 'MAP', flow: 'FLW', term: 'TRM',
  section: 'SEC', defect: 'DEF',
};
const WIDTH: Partial<Record<NodeKind, number>> = { requirement: 3, test: 4, 'data-element': 3, mapping: 3, backlog: 3 };

export function defaultSettings(): ProjectSettings {
  return {
    levelNames: { l0: 'Parent Epic', l1: 'Epic', l2: 'Feature', l3: 'Story', l4: 'Sub-task' },
    featureMeaning: 'sub-capability', raidLabel: 'RAID', sprintLengthDays: 10, teamCapacityPerSprint: 30,
    velocityAssumption: 25, sprintStartDate: '2026-11-02', estimateScale: 'fibonacci',
    exitCriteria: { minExecutedPct: 95, minPassPct: 95, maxOpenCritical: 0, maxOpenHigh: 2, requireAllMustHaveCovered: true, maxFlaky: 3 },
  };
}

function notUsed(name: string): never { throw new Error(`FakeRepo.${name} is not implemented for testing-area tests.`); }

export class FakeRepo implements Repo {
  projects = new Map<string, Project>();
  graph = new Map<string, GraphNode[]>();
  edgeList = new Map<string, GraphEdge[]>();
  settings = new Map<string, unknown>();
  secrets = new Map<string, string>();
  audits: AuditEntry[] = [];
  private edgeSeq = 0;

  listProjects(): Project[] { return [...this.projects.values()]; }
  getProject(idOrKey: string): Project | undefined {
    return this.projects.get(idOrKey) ?? [...this.projects.values()].find((p) => p.key === idOrKey);
  }
  createProject(input: { name: string; key?: string; description?: string; sample?: boolean }, by: string): Project {
    const id = `p${this.projects.size + 1}`;
    const now = new Date().toISOString();
    const p: Project = { id, key: input.key ?? `P${this.projects.size + 1}`, name: input.name, description: input.description ?? '', createdAt: now, updatedAt: now, createdBy: by, settings: defaultSettings(), sample: input.sample };
    this.projects.set(id, p); this.graph.set(id, []); this.edgeList.set(id, []);
    return p;
  }
  updateProject(id: string, patch: Partial<Pick<Project, 'name' | 'description' | 'settings'>>): Project {
    const p = this.projects.get(id); if (!p) throw new Error('no project');
    Object.assign(p, patch); return p;
  }
  deleteProject(id: string): void { this.projects.delete(id); }
  listDocs() { return []; }
  getDoc() { return undefined; }
  primaryDoc() { return undefined; }
  saveDoc(): void { notUsed('saveDoc'); }
  saveDocVersion(): void { notUsed('saveDocVersion'); }
  getDocVersion() { return undefined; }
  listDocVersions() { return []; }
  sentences() { return []; }
  sentence() { return undefined; }
  rawPath() { return undefined; }

  nodes<D = unknown>(projectId: string, filter: NodeFilter = {}): GraphNode<D>[] {
    const list = this.graph.get(projectId) ?? [];
    const kinds = filter.kind === undefined ? undefined : ([] as NodeKind[]).concat(filter.kind);
    const statuses = filter.status === undefined ? undefined : ([] as string[]).concat(filter.status);
    return list.filter((n) =>
      (!kinds || kinds.includes(n.kind)) && (!statuses || statuses.includes(n.status)) &&
      (!filter.stage || n.stage === filter.stage) && (!filter.ids || filter.ids.includes(n.id)) &&
      (!filter.q || n.title.toLowerCase().includes(filter.q.toLowerCase())),
    ) as GraphNode<D>[];
  }
  node<D = unknown>(projectId: string, id: string): GraphNode<D> | undefined {
    return (this.graph.get(projectId) ?? []).find((n) => n.id === id) as GraphNode<D> | undefined;
  }
  nextId(projectId: string, kind: NodeKind): string {
    const prefix = PREFIX[kind]; const width = WIDTH[kind] ?? 2;
    const used = (this.graph.get(projectId) ?? []).filter((n) => n.id.startsWith(prefix + '-'))
      .map((n) => Number(n.id.slice(prefix.length + 1))).filter((x) => Number.isFinite(x));
    const next = (used.length ? Math.max(...used) : 0) + 1;
    return `${prefix}-${String(next).padStart(width, '0')}`;
  }
  createNode<D>(projectId: string, n: NewNode<D>, by: string): GraphNode<D> {
    const now = new Date().toISOString();
    const node: GraphNode<D> = {
      id: n.id ?? this.nextId(projectId, n.kind), projectId, kind: n.kind, title: n.title, data: n.data,
      status: n.status ?? 'draft', origin: n.origin ?? 'generated', confidence: n.confidence ?? 'high',
      assumption: n.assumption ?? false, citations: n.citations ?? [], humanEdited: false, stage: n.stage,
      runId: n.runId, createdAt: now, updatedAt: now, updatedBy: by, rev: 1,
    };
    if (!this.graph.has(projectId)) this.graph.set(projectId, []);
    this.graph.get(projectId)!.push(node as GraphNode);
    return node;
  }
  updateNode<D>(projectId: string, id: string, patch: Partial<Pick<GraphNode<D>, 'title' | 'data' | 'status' | 'confidence' | 'assumption' | 'citations' | 'staleReason'>>, by: string, opts?: { human?: boolean }): GraphNode<D> {
    const n = this.node<D>(projectId, id); if (!n) throw new Error(`no node ${id}`);
    Object.assign(n, patch); n.rev++; n.updatedAt = new Date().toISOString(); n.updatedBy = by;
    if (opts?.human) n.humanEdited = true;
    return n;
  }
  deleteNode(projectId: string, id: string): void {
    this.graph.set(projectId, (this.graph.get(projectId) ?? []).filter((n) => n.id !== id));
    this.edgeList.set(projectId, (this.edgeList.get(projectId) ?? []).filter((e) => e.from !== id && e.to !== id));
  }
  nodeHistory() { return []; }
  edges(projectId: string, filter: { from?: string; to?: string; type?: EdgeType | EdgeType[] } = {}): GraphEdge[] {
    const types = filter.type === undefined ? undefined : ([] as EdgeType[]).concat(filter.type);
    return (this.edgeList.get(projectId) ?? []).filter((e) =>
      (!filter.from || e.from === filter.from) && (!filter.to || e.to === filter.to) && (!types || types.includes(e.type)));
  }
  addEdge(projectId: string, from: string, to: string, type: EdgeType, note?: string): GraphEdge {
    const existing = this.edges(projectId, { from, to, type })[0];
    if (existing) return existing;
    const e: GraphEdge = { id: `e${++this.edgeSeq}`, projectId, from, to, type, note };
    if (!this.edgeList.has(projectId)) this.edgeList.set(projectId, []);
    this.edgeList.get(projectId)!.push(e);
    return e;
  }
  removeEdge(projectId: string, edgeId: string): void {
    this.edgeList.set(projectId, (this.edgeList.get(projectId) ?? []).filter((e) => e.id !== edgeId));
  }
  trace(): never { return notUsed('trace'); }
  stages() { return []; }
  setStage(): void { /* not needed */ }
  saveRun(): void { /* not needed */ }
  getRun() { return undefined; }
  getSetting<T>(key: string, fallback: T): T { return (this.settings.has(key) ? this.settings.get(key) : fallback) as T; }
  setSetting(key: string, value: unknown): void { this.settings.set(key, value); }
  getSecret(name: string): string | undefined { return this.secrets.get(name); }
  setSecret(name: string, value: string | null): void { if (value === null) this.secrets.delete(name); else this.secrets.set(name, value); }
  hasSecret(name: string): boolean { return this.secrets.has(name); }
  audit(e: Omit<AuditEntry, 'id' | 'at' | 'userName'> & { userName?: string }): void {
    this.audits.push({ id: String(this.audits.length + 1), at: new Date().toISOString(), userName: e.userName ?? e.userId, ...e });
  }
  transaction<T>(fn: () => T): T { return fn(); }
}

export const TEST_USER: User = { id: 'u-tester', username: 'tester', displayName: 'Test Lead', role: 'admin', createdAt: '2026-01-01T00:00:00Z' };

/** A Ctx good enough for unit tests: real in-memory SQLite, fake repo, role checks driven by an `x-test-role` header. */
export function fakeCtx(repo: FakeRepo, dataDir: string, rootDir = dataDir): Ctx {
  const db = new DatabaseSync(':memory:');
  const listeners = new Map<string, Set<(p: unknown) => void>>();
  const ctx: Ctx = {
    db, repo, dataDir, rootDir, port: 0,
    requireRole: (...roles) => (req, res, next) => {
      const role = req.header('x-test-role') as User['role'] | undefined;
      if (!role) { ctx.fail(res, 'unauthenticated', 'Sign in first.'); return; }
      if (roles.length && !roles.includes(role)) { ctx.fail(res, 'forbidden', 'Your role cannot do this.'); return; }
      (req as unknown as { user: User }).user = { ...TEST_USER, role };
      next();
    },
    user: (req) => (req as unknown as { user: User }).user ?? TEST_USER,
    fail: (res, code, message, detail) => {
      const status = { unauthenticated: 401, forbidden: 403, 'not-found': 404, invalid: 400, conflict: 409, 'provider-unavailable': 503, 'jira-unreachable': 502, internal: 500 }[code];
      res.status(status).json({ error: { code, message, detail } });
    },
    project: (req, res) => {
      const p = repo.getProject(String(req.params.p));
      if (!p) { ctx.fail(res, 'not-found', 'That project does not exist.'); return undefined; }
      return p;
    },
    h: (fn) => (req, res, next) => { Promise.resolve(fn(req, res, next)).catch((err: unknown) => ctx.fail(res, 'internal', String((err as Error)?.message ?? err))); },
    emit: (topic, payload) => { listeners.get(topic)?.forEach((fn) => fn(payload)); },
    on: (topic, fn) => { if (!listeners.has(topic)) listeners.set(topic, new Set()); listeners.get(topic)!.add(fn); return () => listeners.get(topic)!.delete(fn); },
  };
  return ctx;
}
