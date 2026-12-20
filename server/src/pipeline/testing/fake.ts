// In-memory Repo, Ctx and provider hub for pipeline tests. Mimics the real repo's behaviour that the
// pipeline relies on: nextId by kind (and backlog level), deleteNode cascading edges, idempotent addEdge.
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import type { Ctx, NewNode, NodeFilter, Repo } from '../../context.ts';
import type {
  AuditEntry, GraphEdge, GraphNode, NodeKind, Project, ProjectSettings, Run, Sentence, SourceDoc, SourceDocVersion,
  StageId, StageStatus, OutlineNode, SourceDocType,
} from '../../../../shared/types.ts';
import type { CompleteRequest, CompleteResult, Provider, ProviderHub } from '../../providers/types.ts';
import { STAGE_ORDER, STAGE_LABEL } from '../common.ts';

export const defaultSettings = (): ProjectSettings => ({
  levelNames: { l0: 'Parent Epic', l1: 'Epic', l2: 'Feature', l3: 'Story', l4: 'Sub-task' },
  featureMeaning: 'sub-capability', raidLabel: 'RAID', sprintLengthDays: 10, teamCapacityPerSprint: 30,
  velocityAssumption: 25, sprintStartDate: '2027-01-04', estimateScale: 'fibonacci',
  exitCriteria: { minExecutedPct: 95, minPassPct: 95, maxOpenCritical: 0, maxOpenHigh: 2, requireAllMustHaveCovered: true, maxFlaky: 3 },
});

const PREFIX: Record<NodeKind, [string, number]> = {
  requirement: ['REQ', 3], capability: ['CAP', 2], backlog: ['STO', 3], component: ['CMP', 2], test: ['TC', 4], risk: ['RSK', 2],
  question: ['Q', 2], interface: ['IF', 2], 'data-element': ['DE', 3], mapping: ['MAP', 3], flow: ['FLW', 2], term: ['TRM', 2],
  section: ['SEC', 2], defect: ['DEF', 2],
};

export class FakeRepo implements Repo {
  projects = new Map<string, Project>();
  docs: SourceDoc[] = [];
  versions: SourceDocVersion[] = [];
  sents = new Map<string, Sentence[]>();
  nodeMap = new Map<string, GraphNode>(); // key projectId|id
  edgeList: GraphEdge[] = [];
  stageMap = new Map<string, StageStatus>();
  runs = new Map<string, Run>();
  settings = new Map<string, unknown>();
  audits: AuditEntry[] = [];
  history: { projectId: string; id: string; rev: number; snapshot: GraphNode; at: string; by: string }[] = [];
  private seq = 0;

  listProjects() { return [...this.projects.values()]; }
  getProject(idOrKey: string) { return [...this.projects.values()].find((p) => p.id === idOrKey || p.key === idOrKey); }
  createProject(input: { name: string; key?: string; description?: string; sample?: boolean }, by: string): Project {
    const id = 'p' + (++this.seq);
    const now = new Date().toISOString();
    const p: Project = { id, key: input.key ?? 'PRJ' + this.seq, name: input.name, description: input.description ?? '', createdAt: now, updatedAt: now, createdBy: by, settings: defaultSettings(), sample: input.sample };
    this.projects.set(id, p);
    for (const s of STAGE_ORDER) this.stageMap.set(`${id}|${s}`, { stage: s, n: STAGE_ORDER.indexOf(s) + 1, label: STAGE_LABEL[s], state: s === 'intake' ? 'ready' : 'locked', counts: {} });
    return p;
  }
  updateProject(id: string, patch: Partial<Pick<Project, 'name' | 'description' | 'settings'>>): Project {
    const p = { ...this.projects.get(id)!, ...patch }; this.projects.set(id, p); return p;
  }
  deleteProject(id: string) { this.projects.delete(id); }
  listDocs(projectId: string) { return this.docs.filter((d) => d.projectId === projectId); }
  getDoc(projectId: string, docId: string) { return this.docs.find((d) => d.projectId === projectId && d.id === docId); }
  primaryDoc(projectId: string) { return this.docs.find((d) => d.projectId === projectId && d.primary); }
  saveDoc(doc: SourceDoc) { this.docs = this.docs.filter((d) => d.id !== doc.id); this.docs.push(doc); }
  saveDocVersion(v: SourceDocVersion, sentences: Sentence[], _rawPath?: string) { this.versions = this.versions.filter((x) => x.id !== v.id); this.versions.push(v); this.sents.set(v.id, sentences); }
  getDocVersion(docId: string, version: number) { return this.versions.find((v) => v.docId === docId && v.version === version); }
  listDocVersions(docId: string) { return this.versions.filter((v) => v.docId === docId); }
  sentences(docVersionId: string) { return this.sents.get(docVersionId) ?? []; }
  sentence(sentenceId: string) { for (const list of this.sents.values()) { const s = list.find((x) => x.id === sentenceId); if (s) return s; } return undefined; }
  rawPath() { return undefined; }

  nodes<D = unknown>(projectId: string, filter: NodeFilter = {}): GraphNode<D>[] {
    const kinds = filter.kind ? (Array.isArray(filter.kind) ? filter.kind : [filter.kind]) : undefined;
    const statuses = filter.status ? (Array.isArray(filter.status) ? filter.status : [filter.status]) : undefined;
    return [...this.nodeMap.values()].filter((n) => n.projectId === projectId
      && (!kinds || kinds.includes(n.kind)) && (!statuses || statuses.includes(n.status))
      && (!filter.stage || n.stage === filter.stage) && (!filter.ids || filter.ids.includes(n.id))
      && (!filter.q || n.title.toLowerCase().includes(filter.q.toLowerCase()))) as GraphNode<D>[];
  }
  node<D = unknown>(projectId: string, id: string) { return this.nodeMap.get(`${projectId}|${id}`) as GraphNode<D> | undefined; }
  nextId(projectId: string, kind: NodeKind, data?: unknown): string {
    let [prefix, width] = PREFIX[kind];
    if (kind === 'backlog') {
      const level = (data as { level?: number } | undefined)?.level ?? 3;
      [prefix, width] = level <= 1 ? ['EPI', 2] : level === 2 ? ['FEA', 2] : level === 3 ? ['STO', 3] : ['SUB', 3];
    }
    if (kind === 'capability' && (data as { number?: string } | undefined)?.number) return `CAP-${(data as { number: string }).number}`;
    let max = 0;
    for (const n of this.nodeMap.values()) {
      if (n.projectId !== projectId) continue;
      const m = new RegExp(`^${prefix}-(\\d+)$`).exec(n.id);
      if (m) max = Math.max(max, Number(m[1]));
    }
    return `${prefix}-${String(max + 1).padStart(width, '0')}`;
  }
  createNode<D>(projectId: string, n: NewNode<D>, by: string): GraphNode<D> {
    const id = n.id ?? this.nextId(projectId, n.kind, n.data);
    if (this.nodeMap.has(`${projectId}|${id}`)) throw new Error(`Node ${id} already exists`);
    const now = new Date().toISOString();
    const node: GraphNode<D> = {
      id, projectId, kind: n.kind, title: n.title, data: n.data, status: n.status ?? 'draft', origin: n.origin ?? 'generated',
      confidence: n.confidence ?? 'medium', assumption: n.assumption ?? false, citations: n.citations ?? [], humanEdited: false,
      stage: n.stage, runId: n.runId, createdAt: now, updatedAt: now, updatedBy: by, rev: 1,
    };
    this.nodeMap.set(`${projectId}|${id}`, node as GraphNode);
    return node;
  }
  updateNode<D>(projectId: string, id: string, patch: Partial<Pick<GraphNode<D>, 'title' | 'data' | 'status' | 'confidence' | 'assumption' | 'citations' | 'staleReason'>>, by: string, opts?: { human?: boolean }): GraphNode<D> {
    const cur = this.nodeMap.get(`${projectId}|${id}`);
    if (!cur) throw new Error(`No node ${id}`);
    this.history.push({ projectId, id, rev: cur.rev, snapshot: structuredClone(cur), at: new Date().toISOString(), by });
    const next = { ...cur, ...patch, rev: cur.rev + 1, updatedAt: new Date().toISOString(), updatedBy: by } as GraphNode;
    if ('staleReason' in patch && patch.staleReason === undefined) delete next.staleReason;
    if (opts?.human) next.humanEdited = true;
    this.nodeMap.set(`${projectId}|${id}`, next);
    return next as GraphNode<D>;
  }
  deleteNode(projectId: string, id: string) {
    this.nodeMap.delete(`${projectId}|${id}`);
    this.edgeList = this.edgeList.filter((e) => !(e.projectId === projectId && (e.from === id || e.to === id)));
  }
  nodeHistory(projectId: string, id: string) { return this.history.filter((h) => h.projectId === projectId && h.id === id); }
  edges(projectId: string, filter: { from?: string; to?: string; type?: GraphEdge['type'] | GraphEdge['type'][] } = {}) {
    const types = filter.type ? (Array.isArray(filter.type) ? filter.type : [filter.type]) : undefined;
    return this.edgeList.filter((e) => e.projectId === projectId && (!filter.from || e.from === filter.from) && (!filter.to || e.to === filter.to) && (!types || types.includes(e.type)));
  }
  addEdge(projectId: string, from: string, to: string, type: GraphEdge['type'], note?: string): GraphEdge {
    const hit = this.edgeList.find((e) => e.projectId === projectId && e.from === from && e.to === to && e.type === type);
    if (hit) return hit;
    const e: GraphEdge = { id: 'e' + (++this.seq), projectId, from, to, type, note };
    this.edgeList.push(e);
    return e;
  }
  removeEdge(projectId: string, edgeId: string) { this.edgeList = this.edgeList.filter((e) => !(e.projectId === projectId && e.id === edgeId)); }
  trace(projectId: string, id: string) { return { focus: id, upstream: [], downstream: [], sentences: [] }; }
  stages(projectId: string) { return STAGE_ORDER.map((s) => this.stageMap.get(`${projectId}|${s}`)!).filter(Boolean); }
  setStage(projectId: string, stage: StageId, patch: Partial<Pick<StageStatus, 'state' | 'approvedBy' | 'approvedAt' | 'error' | 'lastRunId'>>) {
    const cur = this.stageMap.get(`${projectId}|${stage}`)!;
    this.stageMap.set(`${projectId}|${stage}`, { ...cur, ...patch });
  }
  saveRun(run: Run) { this.runs.set(run.id, structuredClone(run)); }
  getRun(id: string) { return this.runs.get(id); }
  getSetting<T>(key: string, fallback: T): T { return (this.settings.has(key) ? this.settings.get(key) : fallback) as T; }
  setSetting(key: string, value: unknown) { this.settings.set(key, value); }
  getSecret() { return undefined; }
  setSecret() { /* not used */ }
  hasSecret() { return false; }
  audit(e: Omit<AuditEntry, 'id' | 'at' | 'userName'> & { userName?: string }) { this.audits.push({ ...e, id: 'a' + (++this.seq), at: new Date().toISOString(), userName: e.userName ?? e.userId }); }
  transaction<T>(fn: () => T): T {
    // Snapshot and restore on failure, like a real transaction.
    const snap = { nodes: new Map(this.nodeMap), edges: [...this.edgeList] };
    try { return fn(); } catch (err) { this.nodeMap = snap.nodes; this.edgeList = snap.edges; throw err; }
  }
}

export function fakeCtx(repo = new FakeRepo()): Ctx & { repo: FakeRepo; events: { topic: string; payload: unknown }[] } {
  const db = new DatabaseSync(':memory:');
  const listeners = new Map<string, Set<(p: unknown) => void>>();
  const events: { topic: string; payload: unknown }[] = [];
  const ctx = {
    db, repo, dataDir: '', rootDir: '', port: 0, events,
    requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next(),
    user: () => ({ id: 'u-author', username: 'author', displayName: 'Author', role: 'author', createdAt: '' }),
    fail: () => undefined,
    project: () => undefined,
    h: (fn: unknown) => fn,
    emit(topic: string, payload: unknown) { events.push({ topic, payload }); for (const fn of listeners.get(topic) ?? []) fn(payload); },
    on(topic: string, fn: (p: unknown) => void) { if (!listeners.has(topic)) listeners.set(topic, new Set()); listeners.get(topic)!.add(fn); return () => listeners.get(topic)!.delete(fn); },
  };
  return ctx as unknown as Ctx & { repo: FakeRepo; events: { topic: string; payload: unknown }[] };
}

export function sha(text: string): string { return createHash('sha256').update(text.trim().toLowerCase().replace(/\s+/g, ' ')).digest('hex'); }

/** Add a document version made of [sectionPath, text] lines; headings start with '#'. */
export function addDoc(repo: Repo, projectId: string, opts: { docId: string; name?: string; docType: SourceDocType; primary?: boolean; version?: number; lines: [string[], string][]; outline?: OutlineNode[] }): { doc: SourceDoc; version: SourceDocVersion; sentences: Sentence[] } {
  const version = opts.version ?? 1;
  const vid = `${opts.docId}v${version}`;
  const sentences: Sentence[] = opts.lines.map(([path, text], idx) => ({
    id: `${vid}:${idx}`, docId: opts.docId, docVersionId: vid, idx, sectionPath: path,
    kind: text.startsWith('#') ? 'heading' : 'prose', text: text.replace(/^#\s*/, ''), hash: sha(text.replace(/^#\s*/, '')),
  }));
  const existing = repo.getDoc(projectId, opts.docId);
  const doc: SourceDoc = {
    id: opts.docId, projectId, name: opts.name ?? opts.docId, docType: opts.docType, docTypeConfidence: 0.9, format: 'docx',
    currentVersion: version, createdAt: existing?.createdAt ?? new Date().toISOString(), primary: opts.primary ?? existing?.primary ?? false,
  };
  const v: SourceDocVersion = {
    id: vid, docId: opts.docId, version, fileName: doc.name + '.docx', sha256: sha(opts.lines.map((l) => l[1]).join('\n')), bytes: 1000,
    uploadedBy: 'u-author', uploadedAt: new Date().toISOString(), outline: opts.outline ?? [], sentenceCount: sentences.length,
    scrub: { findings: [], counts: {}, scrubbedAt: new Date().toISOString() }, parseWarnings: [],
  };
  repo.saveDoc(doc);
  repo.saveDocVersion(v, sentences, '');
  return { doc, version: v, sentences };
}

/** A provider that returns canned outputs keyed by `task` or `task|chunkKey`, else throws like the mock with no recording. */
export function fakeHub(canned: Record<string, unknown | ((req: CompleteRequest<unknown>) => unknown)>, id: Provider['id'] = 'mock'): ProviderHub & { calls: CompleteRequest<unknown>[] } {
  const calls: CompleteRequest<unknown>[] = [];
  const provider: Provider = {
    id,
    async status() { return { id, label: id, configured: true, detail: 'test', active: true }; },
    async complete<T>(req: CompleteRequest<T>): Promise<CompleteResult<T>> {
      calls.push(req as CompleteRequest<unknown>);
      const hit = canned[`${req.task}|${req.replay.chunkKey}`] ?? canned[req.task];
      if (hit === undefined) {
        const err = new Error(`Nothing is recorded for ${req.task} ${req.replay.chunkKey}.`) as Error & { code: string };
        err.code = id === 'mock' ? 'no-recording' : 'provider-unavailable';
        throw err;
      }
      const raw = typeof hit === 'function' ? (hit as (r: CompleteRequest<unknown>) => unknown)(req as CompleteRequest<unknown>) : hit;
      const output = req.schema.parse(raw);
      return { output, mode: id === 'mock' ? 'replay' : 'live', provider: id, model: 'test-model', inputTokens: 100, outputTokens: 50, cachedTokens: 0, durationMs: 1 };
    },
  };
  return { calls, active: () => provider, statuses: async () => [await provider.status()], record: () => undefined };
}
