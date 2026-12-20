// The server-side contract every area codes against. The core area implements it; no other area
// touches SQLite directly except through `ctx.db` for its own tables (which it creates with
// `ctx.db.exec('create table if not exists ...')` in its register function).
import type { DatabaseSync } from 'node:sqlite';
import type { Express, Request, Response, NextFunction, RequestHandler } from 'express';
import type {
  User, Role, Project, SourceDoc, SourceDocVersion, Sentence, GraphNode, GraphEdge, NodeKind, NodeStatus,
  Citation, EdgeType, StageId, StageStatus, Run, AuditEntry, Trace, Origin, Confidence,
} from '../../shared/types.ts';

export interface NewNode<D = unknown> {
  id?: string;                 // omitted: the repo allocates the next key for the kind (REQ-001 ...)
  kind: NodeKind; title: string; data: D;
  status?: NodeStatus; origin?: Origin; confidence?: Confidence; assumption?: boolean;
  citations?: Citation[]; stage: StageId; runId?: string;
}
export interface NodeFilter { kind?: NodeKind | NodeKind[]; status?: NodeStatus | NodeStatus[]; stage?: StageId; q?: string; ids?: string[] }

export interface Repo {
  // projects
  listProjects(): Project[];
  getProject(idOrKey: string): Project | undefined;
  createProject(input: { name: string; key?: string; description?: string; sample?: boolean }, by: string): Project;
  updateProject(id: string, patch: Partial<Pick<Project, 'name' | 'description' | 'settings'>>): Project;
  deleteProject(id: string): void;
  // source documents
  listDocs(projectId: string): SourceDoc[];
  getDoc(projectId: string, docId: string): SourceDoc | undefined;
  primaryDoc(projectId: string): SourceDoc | undefined;
  saveDoc(doc: SourceDoc): void;
  saveDocVersion(v: SourceDocVersion, sentences: Sentence[], rawPath: string): void;
  getDocVersion(docId: string, version: number): SourceDocVersion | undefined;
  listDocVersions(docId: string): SourceDocVersion[];
  sentences(docVersionId: string): Sentence[];
  sentence(sentenceId: string): Sentence | undefined;
  rawPath(docVersionId: string): string | undefined;
  // graph
  nodes<D = unknown>(projectId: string, filter?: NodeFilter): GraphNode<D>[];
  node<D = unknown>(projectId: string, id: string): GraphNode<D> | undefined;
  nextId(projectId: string, kind: NodeKind, data?: unknown): string; // key prefix depends on kind (and backlog level / capability number)
  createNode<D>(projectId: string, n: NewNode<D>, by: string): GraphNode<D>;
  /** Patch a node. `human: true` sets humanEdited and writes node_history. */
  updateNode<D>(projectId: string, id: string, patch: Partial<Pick<GraphNode<D>, 'title' | 'data' | 'status' | 'confidence' | 'assumption' | 'citations' | 'staleReason'>>, by: string, opts?: { human?: boolean }): GraphNode<D>;
  deleteNode(projectId: string, id: string): void;      // hard delete with its edges and citations (used when a stage regenerates)
  nodeHistory(projectId: string, id: string): { rev: number; snapshot: GraphNode; at: string; by: string }[];
  edges(projectId: string, filter?: { from?: string; to?: string; type?: EdgeType | EdgeType[] }): GraphEdge[];
  addEdge(projectId: string, from: string, to: string, type: EdgeType, note?: string): GraphEdge; // idempotent on (from,to,type)
  removeEdge(projectId: string, edgeId: string): void;
  trace(projectId: string, id: string): Trace;
  // stages and runs
  stages(projectId: string): StageStatus[];
  setStage(projectId: string, stage: StageId, patch: Partial<Pick<StageStatus, 'state' | 'approvedBy' | 'approvedAt' | 'error' | 'lastRunId'>>): void;
  saveRun(run: Run): void;
  getRun(id: string): Run | undefined;
  // settings and secrets (secrets are AES-256-GCM at rest; getSecret is server-side only)
  getSetting<T>(key: string, fallback: T): T;
  setSetting(key: string, value: unknown): void;
  getSecret(name: string): string | undefined;
  setSecret(name: string, value: string | null): void;
  hasSecret(name: string): boolean;
  // audit
  audit(e: Omit<AuditEntry, 'id' | 'at' | 'userName'> & { userName?: string }): void;
  transaction<T>(fn: () => T): T;
}

export interface Ctx {
  db: DatabaseSync;
  repo: Repo;
  dataDir: string;            // absolute path of ./data
  rootDir: string;            // absolute path of the repo root
  port: number;
  /** Express middleware: 401 unless logged in, 403 unless the user's role is in the list (empty list = any role). */
  requireRole(...roles: Role[]): RequestHandler;
  /** The logged-in user of a request that passed requireRole. */
  user(req: Request): User;
  /** Send an ApiError with the right HTTP status. */
  fail(res: Response, code: 'unauthenticated' | 'forbidden' | 'not-found' | 'invalid' | 'conflict' | 'provider-unavailable' | 'jira-unreachable' | 'internal', message: string, detail?: unknown): void;
  /** Resolve :p (project id or key) or send 404. Returns undefined after responding. */
  project(req: Request, res: Response): Project | undefined;
  /** Wrap an async handler so rejections become a 500 ApiError. */
  h(fn: (req: Request, res: Response, next: NextFunction) => unknown | Promise<unknown>): RequestHandler;
  /** In-process event bus for run progress and graph changes (SSE reads from it). */
  emit(topic: string, payload: unknown): void;
  on(topic: string, fn: (payload: unknown) => void): () => void;
}

/** Every area exports this from server/src/routes/<area>.ts; app.ts mounts each under /api. */
export type Register = (app: Express, ctx: Ctx) => void | Promise<void>;

export const WRITE: Role[] = ['admin', 'author'];
export const REVIEW: Role[] = ['admin', 'author', 'reviewer'];
export const ADMIN: Role[] = ['admin'];
