// Typed client for every endpoint in SPEC section 8. All calls go through `request`, which:
//   - talks to `/api` (Vite proxies it to the server on :4850 in dev),
//   - or, when built with VITE_MOCK=1, to the in-memory mock in ./mock.ts (loaded lazily so it never
//     ships in a production bundle),
//   - turns every failure into an `ApiError` with a plain-English message,
//   - sends the user to #/login on a 401.
import type {
  User, Project, ProjectSettings, SourceDoc, SourceDocVersion, Sentence, StageId, StageStatus, Run, AgentCard,
  GraphNode, GraphEdge, NodeKind, NodeStatus, EdgeType, Trace, DocMeta, DocType, DocModel, DocBlock, DocSnapshot,
  ExportFormat, Ripple, JiraMapping, JiraDryRun, JiraPushResult, TestRunSummary, TestResult, Dashboard, AuditEntry,
  EvalCase, EvalRun, ApiError as ApiErrorBody, Citation, Confidence, ServedBlock, DocConflict, DocSummary, SprintPlan,
  DefectData, Moscow, QuestionData, RemovalImpact, RemovedItem, FlowData,
} from '@shared/types.ts';
import { RUN_PREVIEW_SSE, type RunPreviewEvent } from '../../../shared/runpreview.ts'; // a value import: the unit tests do not resolve @shared
export type { RunWatcher } from './contract.ts';
import type { PinsOverview, FlowPins, FlowPin, PinItem, PinTray, PlacePinBody } from '@shared/pins.ts';
import type { GenerationsView, GenSection, GenTag } from '@shared/generations.ts';
import type { TestWall, TileState, WallGroup, WallTile } from '@shared/wall.ts';
import type { LongPoles } from '@shared/longpole.ts';
import type { Light, MergeBody, MergeResult, MoveBody, NamingPreview, NamingPreviewBody, SplitBody, SplitResult, SplitStory, SplitView } from '@shared/split.ts';
import type { AcceptBody, AcceptResult, FlowProposal } from '@shared/flowedit.ts';
import type { HomeRole, RoleHome, Storyboard, WaitItem } from '@shared/storyboard.ts';
import type {
  SystemInfo, ProviderSettings, RunEvent, RunWatcher, Proposal, AnswerBody, ApproveBody, RunBody, ProviderSettingsPatch, IngestResult, SourceDocWithSignals,
  ProjectListItem, UserInput, ProjectInput,
} from './contract.ts';
import type {
  ShareOverview, NewPackBody, UpdatePackBody, PackModel, SharePack, PackEmail, ReplyImport, ApplyReplyBody, ApplyReplyResult,
} from '@shared/share.ts';

export type { ServedBlock, DocConflict, DocSummary, SprintPlan };

export type ErrorCode = ApiErrorBody['error']['code'] | 'network';

export class ApiError extends Error {
  code: ErrorCode; status: number; detail?: unknown;
  constructor(code: ErrorCode, message: string, status = 0, detail?: unknown) {
    super(message); this.name = 'ApiError'; this.code = code; this.status = status; this.detail = detail;
  }
}

export const MOCK = import.meta.env.VITE_MOCK === '1';
const BASE = '/api';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export interface MockRequest { method: Method; path: string; query: URLSearchParams; body: unknown }

let onUnauthenticated: () => void = () => { if (!location.hash.startsWith('#/login')) location.hash = '#/login'; };
/** The session store installs its own handler so it can clear state before redirecting. */
export function setUnauthenticatedHandler(fn: () => void) { onUnauthenticated = fn; }

const statusCode: Record<number, ErrorCode> = { 400: 'invalid', 401: 'unauthenticated', 403: 'forbidden', 404: 'not-found', 409: 'conflict', 422: 'invalid', 503: 'provider-unavailable', 502: 'jira-unreachable' };

/** Exported for the area API modules beside their screens (screens/documents/refresh-api.ts). */
export async function request<T>(method: Method, path: string, body?: unknown, opts: { raw?: boolean; quiet401?: boolean } = {}): Promise<T> {
  try {
    if (MOCK) {
      const { mockFetch } = await import('./mock.ts');
      const [p, qs = ''] = path.split('?');
      const out = await mockFetch({ method, path: p, query: new URLSearchParams(qs), body });
      return out as T;
    }
    const init: RequestInit = { method, credentials: 'same-origin', headers: {} };
    if (body instanceof FormData) init.body = body;
    else if (body !== undefined) { init.body = JSON.stringify(body); (init.headers as Record<string, string>)['content-type'] = 'application/json'; }
    let res: Response;
    try { res = await fetch(BASE + path, init); }
    catch { throw new ApiError('network', 'The Document Forge server is not answering. Check that it is running and that this computer is on the same network, then try again.'); }
    if (!res.ok) {
      let parsed: ApiErrorBody | undefined;
      try { parsed = await res.json(); } catch { /* not JSON */ }
      const code = parsed?.error?.code ?? statusCode[res.status] ?? 'internal';
      const message = parsed?.error?.message ?? `The server answered ${res.status} ${res.statusText || ''}`.trim() + '.';
      // some refusals carry their item ids beside the message (a document still in use)
      const items = (parsed?.error as { items?: unknown } | undefined)?.items;
      throw new ApiError(code, message, res.status, parsed?.error?.detail ?? (items ? { items } : undefined));
    }
    if (opts.raw) return res as unknown as T;
    if (res.status === 204) return undefined as T;
    const type = res.headers.get('content-type') ?? '';
    return (type.includes('json') ? await res.json() : await res.text()) as T;
  } catch (e) {
    const err = e instanceof ApiError ? e : new ApiError('internal', e instanceof Error ? e.message : String(e));
    if (err.code === 'unauthenticated' && !opts.quiet401) onUnauthenticated();
    throw err;
  }
}

const enc = encodeURIComponent;
const qs = (o: Record<string, string | number | boolean | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== '') p.set(k, String(v));
  const s = p.toString(); return s ? `?${s}` : '';
};
/** URL for a browser download (export, zip). In mock mode there is nothing to download. */
export const downloadUrl = (path: string) => BASE + path;

// ---------- Auth ----------
export const auth = {
  /** The server answers `{ user }`. */
  login: (username: string, password: string) => request<{ user: User }>('POST', '/auth/login', { username, password }, { quiet401: true }).then((r) => r.user),
  logout: () => request<void>('POST', '/auth/logout'),
  me: () => request<{ user: User }>('GET', '/auth/me', undefined, { quiet401: true }).then((r) => r.user),
  changePassword: (current: string, next: string) => request<{ ok: true; user?: User; firstRunFileDeleted?: boolean }>('POST', '/auth/password', { current, next }),
};
export const users = {
  list: () => request<User[]>('GET', '/users'),
  create: (u: UserInput & { username: string; password: string; role: User['role'] }) => request<User>('POST', '/users', u),
  update: (id: string, patch: UserInput) => request<User>('PATCH', `/users/${enc(id)}`, patch),
  /** First-run accounts still on their first-run password and not yet asked to change it (admin). */
  firstRun: () => request<{ accounts: FirstRunAccount[]; bannerHidden?: boolean }>('GET', '/users/first-run'),
  requirePasswordChange: (id: string) => request<User>('POST', `/users/${enc(id)}/require-password-change`),
  /** Admin only. Not your own account, not the last admin. A disabled account cannot sign in; it stays in the audit log. */
  setDisabled: (id: string, disabled: boolean) => request<User>('PATCH', `/users/${enc(id)}`, { disabled }),
};
export interface FirstRunAccount { id: string; username: string; displayName: string; role: User['role']; reason: 'file' | 'demo' | 'never-changed' }

// ---------- System ----------
export const system = {
  get: () => request<SystemInfo>('GET', '/system', undefined, { quiet401: true }),
  providerSettings: () => request<ProviderSettings>('GET', '/settings/provider'),
  saveProviderSettings: (s: ProviderSettingsPatch) => request<ProviderSettings>('PUT', '/settings/provider', s),
  /** Which secrets are stored (never their values). */
  secrets: () => request<{ name: string; set: boolean; updatedAt: string | null }[]>('GET', '/secrets'),
  /** Write-only. Pass null to clear. */
  setSecret: (name: string, value: string | null) => request<{ name: string; set: boolean }>('PUT', `/secrets/${enc(name)}`, { value }),
};

// ---------- Projects and the bundled sample (routes/core.ts, routes/sample.ts) ----------
export interface SampleState {
  project: { id: string; key: string; name: string };
  files: { file: string; docType: string; loaded: boolean; docId?: string; currentVersion?: number }[];
  allFilesLoaded: boolean;
  v2: { file: string; loaded: boolean } | null;
  results: { total: number; loaded: number; runs: { run: number; label: string; ranAt: string; format: string; loaded: boolean }[] };
  stages: StageStatus[];
}
export type SampleLoaded = Project & { created: boolean; docs: SourceDoc[] };
export const projects = {
  list: () => request<ProjectListItem[]>('GET', '/projects'),
  create: (p: ProjectInput) => request<Project>('POST', '/projects', p),
  get: (p: string) => request<Project>('GET', `/projects/${enc(p)}`),
  update: (p: string, patch: Partial<{ name: string; description: string; settings: ProjectSettings }>) => request<Project>('PATCH', `/projects/${enc(p)}`, patch),
  remove: (p: string) => request<void>('DELETE', `/projects/${enc(p)}`),
  /** Loads the bundled sample (or returns it when already loaded); reset deletes and reloads it. */
  loadSample: (reset = false) => request<SampleLoaded>('POST', '/projects/sample', reset ? { reset: true } : {}),
  stages: (p: string) => request<StageStatus[]>('GET', `/projects/${enc(p)}/stages`),
  sampleState: (p: string) => request<SampleState>('GET', `/projects/${enc(p)}/sample/state`),
  sampleV2: (p: string) => request<IngestResult>('POST', `/projects/${enc(p)}/sample/v2`),
  sampleResults: (p: string, through?: number) => request<{ added: number; skipped: number; loaded: number; total: number; runs: TestRunSummary[] }>('POST', `/projects/${enc(p)}/sample/results`, through === undefined ? {} : { through }),
};

// ---------- Intake ----------
export type DocVersionDetail = SourceDocVersion & { uploadedByName?: string; doc?: SourceDoc; detection?: IngestResult['detection'] };
export const intake = {
  /** The server takes one file per request in the form field "file"; this sends them in turn and keeps each answer (ripple ids included). */
  upload: async (p: string, files: File[], opts: { docType?: string; docId?: string } = {}) => {
    const out: (SourceDocWithSignals & { rippleId?: string; rippleError?: string })[] = [];
    for (const f of files) {
      const fd = new FormData();
      fd.append('file', f, f.name);
      if (opts.docType) fd.append('docType', opts.docType);
      if (opts.docId) fd.append('docId', opts.docId);
      const r = await request<IngestResult>('POST', `/projects/${enc(p)}/docs`, fd);
      out.push({ ...r.doc, signals: r.detection?.signals, ...(r.rippleId ? { rippleId: r.rippleId } : {}), ...(r.rippleError ? { rippleError: r.rippleError } : {}) });
    }
    return out;
  },
  docs: (p: string) => request<SourceDocWithSignals[]>('GET', `/projects/${enc(p)}/docs`),
  version: (p: string, d: string, v: number) => request<DocVersionDetail>('GET', `/projects/${enc(p)}/docs/${enc(d)}/versions/${v}`),
  sentences: (p: string, d: string, v: number) => request<Sentence[]>('GET', `/projects/${enc(p)}/docs/${enc(d)}/versions/${v}/sentences`),
  updateDoc: (p: string, d: string, patch: Partial<Pick<SourceDoc, 'docType' | 'primary'>>) => request<SourceDocWithSignals>('PATCH', `/projects/${enc(p)}/docs/${enc(d)}`, patch),
  /** Deletes an uploaded document that nothing live cites. Refused (409) while items cite it: the ids are in `inUseItems(error)`. */
  deleteDoc: (p: string, d: string) => request<{ ok: true }>('DELETE', `/projects/${enc(p)}/docs/${enc(d)}`),
};
/** The item ids a refused delete names (a document still cited), or []. */
export function inUseItems(e: unknown): string[] {
  const d = e instanceof ApiError ? (e.detail as { items?: unknown } | undefined) : undefined;
  return Array.isArray(d?.items) ? d.items.filter((x): x is string => typeof x === 'string') : [];
}

// ---------- Pipeline ----------
export const pipeline = {
  run: (p: string, stage: StageId, body: RunBody = {}) => request<Run>('POST', `/projects/${enc(p)}/stages/${stage}/run`, body),
  getRun: (p: string, r: string) => request<Run>('GET', `/projects/${enc(p)}/runs/${enc(r)}`),
  approve: (p: string, stage: StageId, body: ApproveBody = {}) => request<StageStatus[]>('POST', `/projects/${enc(p)}/stages/${stage}/approve`, body),
  /** Send an approved or waiting stage back; the reason is written to the audit log. */
  reopen: (p: string, stage: StageId, reason?: string) => request<StageStatus[]>('POST', `/projects/${enc(p)}/stages/${stage}/reopen`, reason ? { reason } : {}),
  agentCards: () => request<AgentCard[]>('GET', '/agent-cards'),
};

/**
 * Follow a run's progress. Real mode uses the SSE endpoint; mock mode replays a timer. Returns an unsubscribe.
 * `watch` is what a screen that watches the run draft also listens for (shared/runpreview.ts). `onPreview` gets every preview once
 * (replays after a dropped connection are dropped here by `seq`). `onLink(false)` says the live connection was lost
 * while the run was still going, `onLink(true)` that it is back.
 */
export function subscribeRun(p: string, runId: string, onEvent: (e: RunEvent) => void, watch?: RunWatcher, seen: { seq: number } = { seq: 0 }): () => void {
  if (MOCK) {
    let stop = () => {};
    let cancelled = false;
    import('./mock.ts').then((m) => { if (!cancelled) stop = m.mockRunEvents(p, runId, onEvent, watch); });
    return () => { cancelled = true; stop(); };
  }
  const es = new EventSource(`${BASE}/projects/${enc(p)}/runs/${enc(runId)}/events`, { withCredentials: true });
  let finished = false;
  es.addEventListener(RUN_PREVIEW_SSE, ((m: MessageEvent) => {
    try {
      const ev = JSON.parse(m.data) as RunPreviewEvent;
      if (typeof ev?.seq !== 'number' || ev.seq <= seen.seq) return;
      seen.seq = ev.seq;
      watch?.onPreview?.(ev);
    } catch { /* not a preview */ }
  }) as EventListener);
  es.onopen = () => watch?.onLink?.(true);
  const handle = (type: RunEvent['type']) => (m: MessageEvent) => {
    try {
      const data = JSON.parse(m.data);
      const ev: RunEvent = data && data.run ? data : { type, run: data };
      if (!data.run && (ev.run.status === 'succeeded' || ev.run.status === 'cancelled')) ev.type = 'done';
      if (!data.run && ev.run.status === 'failed') ev.type = 'error';
      if (ev.type === 'done' || ev.type === 'error') { finished = true; es.close(); }
      onEvent(ev);
    } catch { /* ignore keep-alives */ }
  };
  es.addEventListener('run', handle('progress') as EventListener); // the server sends `event: run` with the Run
  // The server ends the stream when the run finishes; EventSource would reconnect, so fetch the final state once instead.
  es.onerror = () => {
    if (finished) return;
    es.close();
    watch?.onLink?.(false);
    check();
  };
  let stopAgain: (() => void) | undefined;
  // Asks where the run stands. While the server cannot be reached it asks again every 3 seconds, until stopped.
  const check = () => {
    pipeline.getRun(p, runId).then((run) => {
      if (finished) return;
      finished = true;
      onEvent({ type: run.status === 'running' ? 'progress' : run.status === 'failed' ? 'error' : 'done', run });
      if (run.status === 'running') { // the connection dropped mid-run: follow it again, after a pause so a server that is down is not hammered
        finished = false;
        const t = setTimeout(() => { if (!finished) { finished = true; stopAgain = subscribeRun(p, runId, onEvent, watch, seen); } }, 1000);
        stopAgain = () => clearTimeout(t);
      }
    }).catch((e) => {
      if (finished || (e instanceof ApiError && e.code === 'not-found')) return; // a run that is gone will not come back
      const t = setTimeout(() => { if (!finished) check(); }, 3000);
      stopAgain = () => clearTimeout(t);
    });
  };
  return () => { finished = true; es.close(); stopAgain?.(); };
}

// ---------- Graph ----------
export interface NodeQuery { kind?: NodeKind | NodeKind[]; status?: NodeStatus; q?: string }
export interface NodePatch<D = unknown> { title?: string; data?: Partial<D>; status?: NodeStatus; confidence?: Confidence; assumption?: boolean; citations?: Citation[] }
/** A link made in the same call as the item: leave `from` or `to` out to mean the new item. */
export interface NewEdge { from?: string; to?: string; type: EdgeType; note?: string }
export interface NodeCreate<D = unknown> { kind: NodeKind; title: string; data: D; citations?: Citation[]; stage: StageId; assumption?: boolean; confidence?: Confidence; edges?: NewEdge[] }
export type HistoryEntry = { rev: number; snapshot: GraphNode; at: string; by: string };

/** GET /projects/:p/coverage (server/src/graph/coverage.ts) */
/** 'unconfirmed': every test passes but an open question or an unsettled conflict sits behind the requirement. */
export type CoverageReqState = 'no-tests' | 'not-run' | 'in-progress' | 'passed' | 'unconfirmed' | 'failed';
export interface CoverageRequirementItem {
  reqId: string; title: string; priority?: Moscow;
  stories: string[]; tests: string[]; executed: number; passed: number; failed: number; notRun: number; state: CoverageReqState;
  /** what keeps its passes unconfirmed, e.g. "Q-01; conflicts with REQ-068" */
  unconfirmed?: string; unconfirmedBy?: string[];
  /** a stated assumption or an obligation on another party: its own group, outside must-have coverage */
  group?: 'assumption' | 'third-party';
}
export interface CoverageRowData {
  capability: string; capabilityId?: string; title: string;
  requirements: number; withStories: number; withTests: number; executed: number; passed: number; failed: number; notRun: number;
  result: 'empty' | CoverageReqState;
  gaps: { noStory: string[]; noTest: string[]; notRun: string[]; failed: string[]; unconfirmed?: string[] };
  /** requirements passing only on an open question or an unsettled conflict (not in passed) */
  unconfirmed?: number;
  /** set on the rows holding stated assumptions or obligations on other parties */
  group?: 'assumption' | 'third-party';
  items: CoverageRequirementItem[];
  /** Won't-have requirements: out of scope, not tested, left out of every count and gap above. */
  outOfScope?: { reqId: string; title: string }[];
}
export interface OrphanTest { testId: string; title: string; reason: string }
export interface CoverageReport {
  rows: CoverageRowData[];
  totals: { requirements: number; withStories: number; withTests: number; executed: number; passed: number; failed: number; notRun: number; outOfScope?: number; unconfirmed?: number; separate?: number };
  /** Test cases that verify no live requirement. */
  orphanTests: OrphanTest[];
}
export type ProposalState = 'open' | 'accepted' | 'dismissed' | 'all';

export const graph = {
  nodes: <D = unknown>(p: string, q: NodeQuery = {}) => request<GraphNode<D>[]>('GET', `/projects/${enc(p)}/nodes${qs({ kind: Array.isArray(q.kind) ? q.kind.join(',') : q.kind, status: q.status, q: q.q })}`),
  node: <D = unknown>(p: string, id: string) => request<GraphNode<D>>('GET', `/projects/${enc(p)}/nodes/${enc(id)}`),
  update: <D = unknown>(p: string, id: string, patch: NodePatch<D>) => request<GraphNode<D>>('PATCH', `/projects/${enc(p)}/nodes/${enc(id)}`, patch),
  /** Creates the item and, in the same call, any `edges` given (returned on the node as `edges`). */
  create: <D = unknown>(p: string, n: NodeCreate<D>) => request<GraphNode<D> & { edges?: GraphEdge[] }>('POST', `/projects/${enc(p)}/nodes`, n),
  /** Removes an item with no impact preview (split and merge replace the original). Prefer the Remove dialog. */
  retire: (p: string, id: string) => request<{ removed: GraphNode[] }>('DELETE', `/projects/${enc(p)}/nodes/${enc(id)}`),
  /** What removing an item would take with it. */
  removal: (p: string, id: string) => request<RemovalImpact>('GET', `/projects/${enc(p)}/nodes/${enc(id)}/removal`),
  /** Soft delete: the item stays in the history. `also` must be among the impact's dependents. */
  remove: (p: string, id: string, body: { reason?: string; also?: string[] } = {}) => request<{ removed: GraphNode[] }>('DELETE', `/projects/${enc(p)}/nodes/${enc(id)}`, body),
  restore: (p: string, id: string, body: { also?: string[] } = {}) => request<{ restored: GraphNode[] }>('POST', `/projects/${enc(p)}/nodes/${enc(id)}/restore`, body),
  /** Removed items, newest first. */
  removed: (p: string) => request<RemovedItem[]>('GET', `/projects/${enc(p)}/removed`),
  history: (p: string, id: string) => request<HistoryEntry[]>('GET', `/projects/${enc(p)}/nodes/${enc(id)}/history`),
  edges: (p: string) => request<GraphEdge[]>('GET', `/projects/${enc(p)}/edges`),
  addEdge: (p: string, e: { from: string; to: string; type: EdgeType; note?: string }) => request<GraphEdge>('POST', `/projects/${enc(p)}/edges`, e),
  removeEdge: (p: string, id: string) => request<{ ok: true; removed: GraphEdge }>('DELETE', `/projects/${enc(p)}/edges/${enc(id)}`),
  trace: (p: string, id: string) => request<Trace>('GET', `/projects/${enc(p)}/trace/${enc(id)}`),
  coverage: (p: string) => request<CoverageReport>('GET', `/projects/${enc(p)}/coverage`),
  proposals: (p: string, state: ProposalState = 'open') => request<Proposal[]>('GET', `/projects/${enc(p)}/proposals${qs({ state })}`),
  acceptProposal: (p: string, id: string) => request<GraphNode>('POST', `/projects/${enc(p)}/proposals/${enc(id)}/accept`),
  dismissProposal: (p: string, id: string) => request<unknown>('POST', `/projects/${enc(p)}/proposals/${enc(id)}/dismiss`),
  answer: (p: string, id: string, body: AnswerBody) => request<GraphNode<QuestionData>>('POST', `/projects/${enc(p)}/questions/${enc(id)}/answer`, body),
  /** Accept one open question as a working assumption; the quality gate then counts it as resolved. */
  acceptQuestion: (p: string, id: string, note?: string) => request<GraphNode<QuestionData>>('POST', `/projects/${enc(p)}/questions/${enc(id)}/accept`, note ? { note } : {}),
  /** Send a question to another role; the role the quality gate chose stays on record. */
  readdressQuestion: (p: string, id: string, role: string) => request<GraphNode<QuestionData>>('POST', `/projects/${enc(p)}/questions/${enc(id)}/address`, { role }),
};

// ---------- Documents ----------
export const documents = {
  types: () => request<DocMeta[]>('GET', '/doc-types'),
  /** One summary per document type: version, staleness, edits and open conflicts. */
  list: (p: string) => request<DocSummary[]>('GET', `/projects/${enc(p)}/documents`),
  get: (p: string, type: DocType) => request<DocModel>('GET', `/projects/${enc(p)}/documents/${type}`),
  editBlock: (p: string, type: DocType, blockId: string, block: DocBlock) => request<DocModel>('PUT', `/projects/${enc(p)}/documents/${type}/blocks/${enc(blockId)}`, block),
  revertBlock: (p: string, type: DocType, blockId: string) => request<DocModel>('DELETE', `/projects/${enc(p)}/documents/${type}/blocks/${enc(blockId)}`),
  conflicts: (p: string, type: DocType) => request<DocConflict[]>('GET', `/projects/${enc(p)}/documents/${type}/conflicts`),
  /** accept = take the regenerated text; keep = keep the human edit */
  resolve: (p: string, type: DocType, blockId: string, action: 'accept' | 'keep') => request<DocModel>('POST', `/projects/${enc(p)}/documents/${type}/conflicts/${enc(blockId)}/${action}`),
  snapshot: (p: string, type: DocType, note: string) => request<DocSnapshot>('POST', `/projects/${enc(p)}/documents/${type}/snapshots`, { note }),
  snapshots: (p: string, type: DocType) => request<DocSnapshot[]>('GET', `/projects/${enc(p)}/documents/${type}/snapshots`),
  snapshotModel: (p: string, type: DocType, version: number) => request<DocModel>('GET', `/projects/${enc(p)}/documents/${type}/snapshots/${version}`),
  /** Deletes a saved version for good. */
  deleteSnapshot: (p: string, type: DocType, version: number) => request<{ ok: true }>('DELETE', `/projects/${enc(p)}/documents/${type}/snapshots/${version}`),
  /** A saved version (snapshot) when `version` is given, else the live document. */
  exportUrl: (p: string, type: DocType, format: ExportFormat, version?: number) => downloadUrl(`/projects/${enc(p)}/documents/${type}/export${qs({ format, version })}`),
  packageUrl: (p: string) => downloadUrl(`/projects/${enc(p)}/export/package`),
};

// ---------- Plan ----------
export const plan = {
  get: (p: string) => request<SprintPlan>('GET', `/projects/${enc(p)}/plan`),
  replan: (p: string) => request<SprintPlan>('POST', `/projects/${enc(p)}/plan/replan`, {}),
  /** Read-time backlog signals: stories resting on an open question, likely duplicates, stories to split. */
  signals: (p: string) => request<import('@shared/types.ts').BacklogSignals>('GET', `/projects/${enc(p)}/plan/signals`),
  /** Chains, the critical path, slack per story and cycles, with the inputs for an in-browser what-if. */
  dependencies: (p: string) => request<import('@shared/depgraph.ts').DependencyView>('GET', `/projects/${enc(p)}/plan/dependencies`),
  /** Open blocking questions and dated deliveries ranked by the schedule they hold, with a go-live curve each (read only). */
  longPoles: (p: string) => (MOCK ? mockLongPoles(p) : request<LongPoles>('GET', `/projects/${enc(p)}/plan/long-poles`)),
  /** People and roles read from every uploaded document version. */
  stakeholders: (p: string) => request<import('@shared/types.ts').StakeholderRegister>('GET', `/projects/${enc(p)}/stakeholders`),
  /** Names typed for roles, links, corrections and entries left out: all saved or none. Answers with the new register. */
  editStakeholders: (p: string, changes: import('@shared/stakeholder-edit.ts').StakeholderChange[]) => request<import('@shared/types.ts').StakeholderRegister>('POST', `/projects/${enc(p)}/stakeholders/edits`, { changes }),
  /** The file itself, so a failure can be shown. It holds real names: the screen warns before asking for it. */
  stakeholdersCsv: async (p: string): Promise<{ fileName: string; blob: Blob }> => {
    if (MOCK) throw new ApiError('invalid', 'Exports are built by the server. This preview runs without one.', 400);
    const res = await request<Response>('GET', `/projects/${enc(p)}/stakeholders/export.csv`, undefined, { raw: true });
    return { fileName: /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? `${p}-stakeholders.csv`, blob: await res.blob() };
  },
  rereadStakeholders: (p: string, files: File[]) => {
    const fd = new FormData();
    for (const f of files) fd.append('files', f, f.name);
    return request<{ read: { file: string; document: string; version: number; people: number }[]; skipped: { file: string; reason: string }[] }>('POST', `/projects/${enc(p)}/stakeholders/reread`, fd);
  },
};

// ---------- Change (routes/pipeline.ts ripples, routes/intake.ts upload) ----------
export const change = {
  ripples: (p: string) => request<Ripple[]>('GET', `/projects/${enc(p)}/ripples`),
  ripple: (p: string, id: string) => request<Ripple>('GET', `/projects/${enc(p)}/ripples/${enc(id)}`),
  propose: (p: string, docId?: string) => request<Ripple>('POST', `/projects/${enc(p)}/ripples`, docId ? { docId } : {}),
  approve: (p: string, id: string) => request<Ripple>('POST', `/projects/${enc(p)}/ripples/${enc(id)}/approve`),
  dismiss: (p: string, id: string) => request<Ripple>('POST', `/projects/${enc(p)}/ripples/${enc(id)}/dismiss`),
  /** Upload a new version of a document and return the ripple it proposed (proposing one if the upload did not). */
  uploadVersion: async (p: string, file: File, docId: string): Promise<{ rippleId?: string; rippleError?: string }> => {
    const [r] = await intake.upload(p, [file], { docId });
    if (r?.rippleId || r?.rippleError) return { rippleId: r.rippleId, rippleError: r.rippleError };
    const rp = await change.propose(p, docId);
    return { rippleId: rp.id };
  },
};

// ---------- Jira (routes/jira.ts) ----------
/** Secret names the Jira code on the server reads (routes/jira.ts, jira/push.ts). */
export const JIRA_SECRETS = { token: 'jira_token', xrayId: 'xray_client_id', xraySecret: 'xray_client_secret', zephyr: 'zephyr_token' } as const;
/** GET /projects/:p/jira/mapping: the mapping, the layout options and the site-wide settings. */
export interface JiraMappingView extends JiraMapping {
  flattenParentEpic: boolean; includeTests: boolean; testLinkType?: string; xrayBaseUrl?: string; zephyrBaseUrl?: string;
  site: string; email: string; hasToken: boolean; hasXray: boolean; hasZephyr: boolean;
}
export interface JiraMappingPut {
  projectKey?: string; issueTypes?: Partial<JiraMapping['issueTypes']>; fields?: JiraMapping['fields'];
  testTarget?: JiraMapping['testTarget']; labels?: string[]; flattenParentEpic?: boolean; includeTests?: boolean;
  site?: string; email?: string; token?: string;
}
/** GET|PUT /jira/site: the one Jira site for this installation (admin to change). */
export interface JiraSite { site: string; email: string; hasToken: boolean; /** The address people open Document Forge at, for trace links in Jira; empty when not set. */ publicUrl?: string }
/** POST /projects/:p/jira/test-connection (jira/push.ts ConnectionReport) */
export interface JiraConnectionReport {
  ok: boolean; site: string; user?: string; accountId?: string; message: string;
  project?: { key: string; name: string };
  issueTypes: { name: string; hierarchyLevel?: number; subtask: boolean }[];
  mappedTypes: { level: string; name: string; found: boolean }[];
  missingTypes: string[];
  customFields: { role: string; id: string; found: boolean }[];
  missingFields: string[];
  storyPointsField?: string;
  messages: string[];
}
/** GET /projects/:p/jira/validate (jira/export.ts ValidationResult) */
export interface JiraValidation { ok: boolean; rows: number; errors: { row: number; issueId: string; code: string; message: string }[]; warnings: string[]; /** The warnings that concern particular items (jira/plan.ts PlanNotice); each is also in warnings. */ notices?: JiraNotice[] }
/** A warning about the export with the items it concerns. For two-parents, the parents and which one Jira gets. */
export interface JiraNotice {
  code: 'two-parents' | 'test-without-story' | 'parent-loop' | 'skips-a-level' | 'subtask-without-parent' | 'epic-name-shared';
  message: string;
  items: { id: string; kind: 'backlog' | 'test'; title: string }[];
  /** chosenBy is a display name. */
  choice?: { childId: string; candidates: { id: string; title: string }[]; chosen: string; why: 'first-linked' | 'person'; chosenBy?: string; chosenAt?: string };
}
/** GET /projects/:p/jira/rows: the exact rows of the CSV and Excel exports. */
export interface JiraRowMeta { issueId: string; nodeId: string; issueType: string; summary: string; parentIssueId: string; parentSummary: string; forgeParentId: string; note: string }
export interface JiraRowsView { headers: string[]; rows: string[][]; meta: JiraRowMeta[]; counts: Record<string, number>; validation: JiraValidation; /** False when no public address is set, so descriptions carry no trace link. */ traceIncluded?: boolean }
export type JiraDryRunOut = JiraDryRun & { expiresAt: string };
export interface JiraRollbackDetail { pushId: string; deleted: string[]; restored: string[]; failed: { key: string; error: string }[]; notRemovable: string[]; rolledBack: boolean; at?: string; by?: string; skippedChanged?: { key: string; nodeId: string; fields: string[]; reason: string }[]; gone?: string[]; forced?: boolean; /** Test-to-story links removed, as "TEST-KEY to STORY-KEY". */ unlinked?: string[] }
/** An update the push skipped because the issue changed in Jira after the dry run. */
export interface JiraPushConflict { nodeId: string; jiraKey: string; fields: string[]; message: string }
export type JiraPushOut = JiraPushResult & { skipped?: number; notes?: string[]; rollback?: JiraRollbackDetail; conflicts?: JiraPushConflict[] };
/** POST /projects/:p/jira/rollback/preview (jira/push.ts RollbackPreview): reads Jira, writes nothing. */
export interface JiraRollbackItem { nodeId: string; key: string; summary: string; action: 'delete' | 'restore' | 'not-removable' | 'gone'; changes?: { field: string; from: string; to: string }[]; changedSincePush: string[]; unverified?: boolean; keptBecause?: string }
export interface JiraRollbackPreview {
  id: string; projectId: string; pushId: string; pushedAt: string; pushedBy: string; createdAt: string; expiresAt: string; confirmToken: string; site: string;
  items: JiraRollbackItem[]; totals: { delete: number; restore: number; changed: number; notRemovable: number; gone: number; unlink?: number }; warnings: string[];
  /** Test-to-story issue links the push made. */
  links?: { testKey: string; storyKey: string; type: string; action: 'remove' | 'kept' | 'gone' }[];
}

export const jira = {
  mapping: (p: string) => request<JiraMappingView>('GET', `/projects/${enc(p)}/jira/mapping`),
  saveMapping: (p: string, m: JiraMappingPut) => request<JiraMappingView>('PUT', `/projects/${enc(p)}/jira/mapping`, m),
  site: () => request<JiraSite>('GET', '/jira/site'),
  /** Admin only. An empty token clears it; leave a field out to keep it. */
  saveSite: (s: { site?: string; email?: string; token?: string; publicUrl?: string }) => request<JiraSite>('PUT', '/jira/site', s),
  testConnection: (p: string) => request<JiraConnectionReport>('POST', `/projects/${enc(p)}/jira/test-connection`),
  validate: (p: string) => request<JiraValidation>('GET', `/projects/${enc(p)}/jira/validate`),
  rows: (p: string) => request<JiraRowsView>('GET', `/projects/${enc(p)}/jira/rows`),
  /** Author or admin: which parent Jira gets for an item with two parents. null goes back to the parent linked first. */
  chooseParent: (p: string, childId: string, parentId: string | null) => request<JiraValidation>('PUT', `/projects/${enc(p)}/jira/parent-choice`, { childId, parentId }),
  /** The CSV export as text (mock mode builds its download from this). */
  exportText: (p: string) => request<string>('GET', `/projects/${enc(p)}/jira/export${qs({ format: 'csv' })}`),
  exportUrl: (p: string, format: 'csv' | 'xlsx') => downloadUrl(`/projects/${enc(p)}/jira/export${qs({ format })}`),
  dryRun: (p: string) => request<JiraDryRunOut>('POST', `/projects/${enc(p)}/jira/dry-run`),
  push: (p: string, dryRunId: string, confirmToken: string) => request<JiraPushOut>('POST', `/projects/${enc(p)}/jira/push`, { dryRunId, confirmToken }),
  /** Step 1 of a rollback: what would be deleted and restored, with a short-lived confirmation token. */
  rollbackPreview: (p: string, pushId?: string) => request<JiraRollbackPreview>('POST', `/projects/${enc(p)}/jira/rollback/preview`, pushId ? { pushId } : {}),
  /** Step 2: a reviewer or admin confirms with the preview's token. `force` also undoes issues changed in Jira since the push. */
  rollback: (p: string, rollbackId: string, confirmToken: string, force = false) => request<JiraPushOut & { rollback: JiraRollbackDetail }>('POST', `/projects/${enc(p)}/jira/rollback`, { rollbackId, confirmToken, force }),
  pushes: (p: string) => request<JiraPushOut[]>('GET', `/projects/${enc(p)}/jira/pushes`),
};

// ---------- Automation (routes/automation.ts) ----------
export type AutomationMark = 'complete' | 'needs-selector' | 'needs-endpoint' | 'needs-sample-file' | 'needs-confirmed-value' | 'support';
export interface AutomationManifestFile { path: string; completeness: AutomationMark; note: string; bytes: number; testIds: string[] }
export interface AutomationManifestTest { testId: string; title: string; layer: 'file' | 'api' | 'ui' | 'manual'; file?: string; completeness: AutomationMark | 'manual'; missing: string; requirements: string[]; capability?: string }
export interface AutomationManifest { projectKey: string; folder: string; files: AutomationManifestFile[]; tests: AutomationManifestTest[]; counts: Record<string, number>; layoutNotes: string[] }
export interface AutomationFileBody { path: string; content: string; completeness: AutomationMark; note: string; testIds?: string[] }
export const automation = {
  manifest: (p: string) => request<AutomationManifest>('GET', `/projects/${enc(p)}/automation/manifest`),
  file: (p: string, path: string) => request<AutomationFileBody>('GET', `/projects/${enc(p)}/automation/file${qs({ path })}`),
  downloadUrl: (p: string) => downloadUrl(`/projects/${enc(p)}/automation/download`),
};

// ---------- Results, defects, ingestion (routes/results.ts) ----------
export interface UploadOutcome { file: string; ok: boolean; run?: TestRunSummary; error?: string }
/** `token` is sent only when it is issued (first read, or a rotate); only its hash is stored, so later reads have `tokenSet`. */
export interface IngestInfo { url: string; header: string; token?: string; tokenSet?: boolean; inbox: string; formats: string[]; maxBytes: number }
export type DefectNode = GraphNode<DefectData> & { testId?: string };
export interface DefectDraft { testId: string; resultId?: string; title: string; severity: DefectData['severity']; description: string; openDefect?: string }
export interface ManualEntry { testId: string; status: 'passed' | 'failed' | 'blocked' | 'skipped'; note?: string }
export type TestHistoryEntry = TestResult & { runLabel: string; source: string };
export const results = {
  dashboard: (p: string) => request<Dashboard>('GET', `/projects/${enc(p)}/dashboard`),
  /** Several report files in one request; each gets its own outcome. */
  upload: (p: string, files: File[], label?: string) => {
    const fd = new FormData();
    for (const f of files) fd.append('files', f, f.name);
    if (label) fd.append('label', label);
    return request<{ results: UploadOutcome[] }>('POST', `/projects/${enc(p)}/results/upload`, fd);
  },
  ingestInfo: (p: string) => request<IngestInfo>('GET', `/projects/${enc(p)}/results/ingest-info`),
  /** Issues the first results upload token (admin or author); the answer is the only time it is shown. */
  issueToken: (p: string) => request<IngestInfo>('POST', `/projects/${enc(p)}/results/ingest-info/issue`),
  rotateToken: (p: string) => request<IngestInfo>('POST', `/projects/${enc(p)}/results/ingest-info/rotate`),
  manual: (p: string, body: { label?: string; ranAt?: string; results: ManualEntry[] }) => request<TestRunSummary>('POST', `/projects/${enc(p)}/results/manual`, body),
  runs: (p: string) => request<TestRunSummary[]>('GET', `/projects/${enc(p)}/results/runs`),
  run: (p: string, id: string) => request<{ run: TestRunSummary; results: TestResult[] }>('GET', `/projects/${enc(p)}/results/runs/${enc(id)}`),
  /** Deletes a recorded run and its results for good (reviewer, author or admin). */
  deleteRun: (p: string, id: string) => request<{ ok: true }>('DELETE', `/projects/${enc(p)}/results/runs/${enc(id)}`),
  testHistory: (p: string, testId: string) => request<{ testId: string; title: string; history: TestHistoryEntry[] }>('GET', `/projects/${enc(p)}/results/tests/${enc(testId)}`),
  defects: (p: string) => request<DefectNode[]>('GET', `/projects/${enc(p)}/results/defects`),
  defectDraft: (p: string, q: { resultId?: string; testId?: string }) => request<DefectDraft>('GET', `/projects/${enc(p)}/results/defects/draft${qs(q)}`),
  raiseDefect: (p: string, body: { testId?: string; resultId?: string; title?: string; severity?: string; description?: string }) => request<DefectNode>('POST', `/projects/${enc(p)}/results/defects`, body),
  updateDefect: (p: string, id: string, patch: { state?: DefectData['state']; severity?: DefectData['severity']; description?: string; title?: string }) => request<DefectNode>('PATCH', `/projects/${enc(p)}/results/defects/${enc(id)}`, patch),
  /** Not called by the browser (the ingest endpoint takes a token header); shown for completeness. */
  ingestUrl: (projectKey: string) => `${location.origin}${BASE}/ingest/${enc(projectKey)}`,
};

// ---------- Governance ----------
export type EvalRunOut = EvalRun & { projectId?: string };
export const governance = {
  audit: (o: { project?: string; action?: string; limit?: number } = {}) => request<AuditEntry[]>('GET', `/audit${qs(o)}`),
  evals: (project?: string) => request<{ cases: EvalCase[]; runs: EvalRunOut[] }>('GET', `/evals${qs({ project })}`),
  /** Admin only; the server scores the named project's graph. */
  runEvals: (projectId: string) => request<EvalRunOut>('POST', '/evals/run', { projectId }),
};

// ---------- Drafted assumptions (suggestions only; nothing is used until a person approves it) ----------
export interface QuestionDraft { nodeId: string; canAssume: boolean; text: string; basis: string; requirementIds: string[]; provider: string; model: string; createdAt: string; createdBy: string }
export interface DraftJob { total: number; done: number; failed: number; running: boolean; error?: string; startedAt: string; ids: string[]; current?: string; cancelled?: boolean }
export interface DraftList { drafts: QuestionDraft[]; job?: DraftJob; pending: number; unavailable?: string }
const drafts = {
  list: (p: string) => request<DraftList>('GET', `/projects/${enc(p)}/question-drafts`),
  /** Start drafting for these questions (or, with no ids, every question that still needs an assumption). Returns at once. */
  run: (p: string, ids?: string[]) => request<DraftJob>('POST', `/projects/${enc(p)}/question-drafts/run`, ids ? { ids } : {}),
  cancel: (p: string) => request<{ cancelled: boolean; job?: DraftJob }>('POST', `/projects/${enc(p)}/question-drafts/cancel`),
  discard: (p: string, id: string) => request<{ ok: true }>('DELETE', `/projects/${enc(p)}/questions/${enc(id)}/draft`),
};

// ---------- Share packs and replies (routes/share.ts, routes/share-replies.ts; contract in shared/share.ts) ----------
// The app never sends anything: these prepare files and email text, and bring replies back for review.
export type PackExportFormat = 'docx' | 'pdf' | 'xlsx' | 'eml';
const sharePath = (p: string, rest = '') => `/projects/${enc(p)}/share${rest}`;
export const share = {
  overview: (p: string) => request<ShareOverview>('GET', sharePath(p)),
  /** The pack as it would be sent, edits applied. Nothing is saved. */
  preview: (p: string, body: NewPackBody) => request<PackModel>('POST', sharePath(p, '/preview'), body),
  create: (p: string, body: NewPackBody) => request<SharePack>('POST', sharePath(p, '/packs'), body),
  get: (p: string, id: string) => request<SharePack>('GET', sharePath(p, `/packs/${enc(id)}`)),
  update: (p: string, id: string, body: UpdatePackBody) => request<SharePack>('PUT', sharePath(p, `/packs/${enc(id)}`), body),
  packPreview: (p: string, id: string) => request<PackModel>('GET', sharePath(p, `/packs/${enc(id)}/preview`)),
  email: (p: string, id: string) => request<PackEmail>('GET', sharePath(p, `/packs/${enc(id)}/email`)),
  exportUrl: (p: string, id: string, format: PackExportFormat) => downloadUrl(sharePath(p, `/packs/${enc(id)}/export${qs({ format })}`)),
  remove: (p: string, id: string) => request<{ ok: true }>('DELETE', sharePath(p, `/packs/${enc(id)}`)),
  replies: (p: string, id: string) => request<ReplyImport[]>('GET', sharePath(p, `/packs/${enc(id)}/replies`)),
  importFile: (p: string, id: string, file: File) => { const fd = new FormData(); fd.append('file', file, file.name); return request<ReplyImport>('POST', sharePath(p, `/packs/${enc(id)}/replies`), fd); },
  importText: (p: string, id: string, text: string) => request<ReplyImport>('POST', sharePath(p, `/packs/${enc(id)}/replies`), { text }),
  apply: (p: string, id: string, replyId: string, body: ApplyReplyBody) => request<ApplyReplyResult>('POST', sharePath(p, `/packs/${enc(id)}/replies/${enc(replyId)}/apply`), body),
  deleteReply: (p: string, id: string, replyId: string) => request<{ ok: true }>('DELETE', sharePath(p, `/packs/${enc(id)}/replies/${enc(replyId)}`)),
};

// ---------- Impact pins on future-state flows (routes/pins.ts; contract in shared/pins.ts) ----------
// Placements are suggestions or a person's choice, never certain: the screen says which, using each item's `why`.
const pinsPath = (p: string, rest = '') => `/projects/${enc(p)}/pins${rest}`;
export const pins = {
  overview: (p: string) => (MOCK ? mockPins.overview(p) : request<PinsOverview>('GET', pinsPath(p))),
  flow: (p: string, flowId: string) => (MOCK ? mockPins.flow(p, flowId) : request<FlowPins>('GET', pinsPath(p, `/${enc(flowId)}`))),
  /** Place an item on a step (stepId), on the whole flow (null), or set it aside ('set-aside'). */
  place: (p: string, flowId: string, itemId: string, body: PlacePinBody) => (MOCK ? mockPins.place(p, flowId, itemId, body) : request<FlowPins>('PUT', pinsPath(p, `/${enc(flowId)}/items/${enc(itemId)}`), body)),
  /** Back to the suggestion. */
  reset: (p: string, flowId: string, itemId: string) => (MOCK ? mockPins.place(p, flowId, itemId, undefined) : request<FlowPins>('DELETE', pinsPath(p, `/${enc(flowId)}/items/${enc(itemId)}`))),
};

// The offline preview (VITE_MOCK=1) has no pin matcher, so it runs a tiny one here over the mock graph: an item that
// shares a word with exactly one step is suggested there, one that shares words with several sits on the whole
// flow, and anything sharing nothing is left off. Moves are kept in memory until the page reloads.
const mockPins = (() => {
  type Where = string | null | 'set-aside';
  const moved = new Map<string, Where>(); // `${p}|${flowId}|${itemId}` -> where a person put it
  const STOP = new Set(['about', 'after', 'again', 'their', 'there', 'these', 'which', 'while', 'where', 'would', 'should', 'could', 'other', 'every', 'being', 'before', 'until', 'within', 'without', 'record', 'records', 'system', 'process', 'flow', 'file', 'files']);
  const wordsOf = (s: string) => new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 5 && !STOP.has(w)));
  const trayOf = (n: GraphNode): PinTray => {
    if (n.kind === 'mapping') return 'config';
    if (n.kind === 'component' || n.kind === 'interface') return 'technical';
    if (n.kind === 'backlog') { const w = String((n.data as { workType?: string }).workType ?? ''); return /config/i.test(w) ? 'config' : /tech|spike|integration/i.test(w) ? 'technical' : 'business'; }
    return 'business';
  };
  const detailOf = (n: GraphNode) => {
    const d = n.data as Record<string, unknown>;
    return String(d.question ?? d.description ?? d.purpose ?? d.transformation ?? '').split(/(?<=\.)\s/)[0] ?? '';
  };
  async function build(p: string, flow: GraphNode<FlowData>): Promise<FlowPins> {
    const items = await graph.nodes(p, { kind: ['backlog', 'component', 'interface', 'mapping', 'question', 'risk'] });
    const steps = flow.data.steps;
    const sw = steps.map((s) => wordsOf(s.label));
    const placed: { item: PinItem; where: Where }[] = [];
    for (const n of items) {
      if (n.status === 'retired') continue;
      const w = wordsOf(`${n.title} ${detailOf(n)}`);
      const hits = steps.map((s, i) => ({ s, shared: [...sw[i]].filter((x) => w.has(x)) })).filter((h) => h.shared.length);
      if (!hits.length) continue;
      const best = Math.max(...hits.map((h) => h.shared.length));
      const top = hits.filter((h) => h.shared.length === best);
      const suggested = top.length === 1 ? top[0].s.id : null;
      const key = `${p}|${flow.id}|${n.id}`;
      const person = moved.get(key);
      const where: Where = person !== undefined ? person : suggested;
      const q = n.data as Partial<QuestionData>;
      const item: PinItem = {
        id: n.id, kind: n.kind, title: n.title, detail: detailOf(n), tray: trayOf(n), reqIds: [], noSource: n.assumption,
        ...(n.kind === 'question' ? { open: !q.answer, blocking: !!q.blocking } : {}),
        placement: person === 'set-aside' ? 'set-aside' : person !== undefined ? 'person' : suggested ? 'suggested' : 'unplaced',
        why: person !== undefined ? 'Placed in this offline preview; nothing is saved.'
          : suggested ? `Shares '${top[0].shared[0]}' with the step (offline preview: a simple word match).`
            : `Shares words with ${top.length} steps, so no one step is clear (offline preview).`,
        suggestedStepId: suggested,
        ...(person !== undefined ? { movedBy: 'you', movedAt: new Date().toISOString() } : {}),
      };
      placed.push({ item, where });
    }
    const keep = placed.slice(0, 18);
    const zero = { business: 0, technical: 0, config: 0, irad: 0 } as Record<PinTray, number>;
    const mk = (n: number, stepId: string | null, its: PinItem[]): FlowPin => {
      const st = steps.find((s) => s.id === stepId);
      const trays = { ...zero }; for (const i of its) trays[i.tray]++;
      return { n, stepId, stepLabel: st?.label ?? 'Whole flow', lane: st?.lane, items: its, amber: its.some((i) => i.noSource), trays };
    };
    const out: FlowPin[] = [];
    const whole = keep.filter((x) => x.where === null).map((x) => x.item);
    if (whole.length) out.push(mk(0, null, whole));
    let k = 0;
    for (const s of steps) { const its = keep.filter((x) => x.where === s.id).map((x) => x.item); if (its.length) out.push(mk(++k, s.id, its)); }
    const counts = { ...zero }; for (const pin of out) for (const i of pin.items) counts[i.tray]++;
    return {
      flowId: flow.id, flowTitle: flow.title, pins: out, setAside: keep.filter((x) => x.where === 'set-aside').map((x) => x.item), counts,
      placed: out.filter((x) => x.stepId).reduce((a, x) => a + x.items.length, 0), unplaced: whole.length,
      byPerson: keep.filter((x) => x.item.placement === 'person' || x.item.placement === 'set-aside').length,
    };
  }
  const flowNode = (p: string, flowId: string) => graph.node<FlowData>(p, flowId);
  return {
    async overview(p: string): Promise<PinsOverview> {
      const flows = (await graph.nodes<FlowData>(p, { kind: 'flow' })).filter((f) => f.data.state === 'future');
      return { flows: await Promise.all(flows.map((f) => build(p, f))) };
    },
    async flow(p: string, flowId: string) { return build(p, await flowNode(p, flowId)); },
    async place(p: string, flowId: string, itemId: string, body: PlacePinBody | undefined) {
      const key = `${p}|${flowId}|${itemId}`;
      if (body === undefined) moved.delete(key); else moved.set(key, body.stepId);
      return build(p, await flowNode(p, flowId));
    },
  };
})();

// ---------- Generation slider: the tech spec, current generation against next (routes/generations.ts; contract in shared/generations.ts) ----------
export const generations = {
  techSpec: (p: string) => (MOCK ? mockGenerations(p) : request<GenerationsView>('GET', `/projects/${enc(p)}/generations/tech-spec`)),
};

// The offline preview (VITE_MOCK=1) has no uploaded spec template, so it says so (template null, no current text) and
// shows the mock graph's drafted sections as the next generation with their tags and change notes ("why it moved" is
// left empty: the preview does not trace requirements to sections).
async function mockGenerations(p: string): Promise<GenerationsView> {
  type Sec = { docType?: string; sectionKey?: string; heading?: string; order?: number; body?: DocBlock[]; carried?: GenTag; changeNote?: string };
  const secs = (await graph.nodes<Sec>(p, { kind: 'section' })).filter((s) => s.status !== 'retired' && s.data.docType === 'tech-spec')
    .sort((a, b) => (a.data.order ?? 0) - (b.data.order ?? 0));
  const flat = (bs: DocBlock[]) => bs.flatMap((b) => b.t === 'h' || b.t === 'p' || b.t === 'callout' ? [b.text]
    : b.t === 'list' ? b.items.map((i) => `- ${i.text}`) : b.t === 'table' ? [b.columns.join('\t'), ...b.rows.map((r) => r.cells.join('\t'))] : []);
  const sections: GenSection[] = secs.map((s) => ({
    id: s.id, key: s.data.sectionKey ?? s.id, heading: s.data.heading ?? s.title, order: s.data.order ?? 0, tag: s.data.carried ?? 'new',
    ...(s.data.changeNote ? { changeNote: s.data.changeNote } : {}), current: [], next: s.data.body ?? [], nextText: flat(s.data.body ?? []),
    reasons: [], openQuestions: [], edited: s.humanEdited, stale: s.status === 'stale',
  }));
  const counts = { carried: 0, changed: 0, new: 0 } as Record<GenTag, number>;
  for (const s of sections) counts[s.tag]++;
  return { template: null, templateOnly: [], sections, counts };
}

// ---------- Test wall: one tile per test case, grouped by capability (routes/wall.ts; contract in shared/wall.ts) ----------
export const wall = {
  get: (p: string) => (MOCK ? mockWall(p) : request<TestWall>('GET', `/projects/${enc(p)}/wall`)),
};

// The offline preview (VITE_MOCK=1) builds the wall from the mock dashboard and the mock test cases, so the wall and the
// Test progress screen agree there too. It has one day of history at most, so it makes no comparison with yesterday.
async function mockWall(p: string): Promise<TestWall> {
  const [dash, tests, caps, reqs, edges] = await Promise.all([
    results.dashboard(p), graph.nodes<{ priority?: WallTile['priority'] }>(p, { kind: 'test' }), graph.nodes<{ number: string }>(p, { kind: 'capability' }),
    graph.nodes<{ capabilityRef?: string }>(p, { kind: 'requirement' }), graph.edges(p),
  ]);
  const live = <T extends { status: string }>(xs: T[]) => xs.filter((x) => x.status !== 'retired');
  const zero = (): Record<TileState, number> => ({ passed: 0, failed: 0, blocked: 0, flaky: 0, skipped: 0, 'not-run': 0, reference: 0 });
  const flaky = new Set(dash.flaky.map((f) => f.testId));
  const refOnly = new Set(dash.caveats?.find((c) => c.key === 'reference')?.nodeIds ?? []);
  const reqById = new Map(live(reqs).map((r) => [r.id, r]));
  const capByNumber = new Map(live(caps).map((c) => [c.data.number, c]));
  const order: Record<WallTile['priority'], number> = { critical: 0, high: 1, medium: 2, low: 3 };
  const groups = new Map<string, WallGroup & { n: string }>();
  for (const t of live(tests)) {
    const raw = dash.testStatus?.[t.id];
    const state: TileState = raw === 'failed' || raw === 'blocked' ? raw : refOnly.has(t.id) ? 'reference' : !raw ? 'not-run'
      : (raw === 'passed' || raw === 'flaky') && dash.evidence === 'sample' ? 'reference' : raw === 'flaky' || (raw === 'passed' && flaky.has(t.id)) ? 'flaky' : raw;
    const reqIds = edges.filter((e) => e.from === t.id && e.type === 'verifies' && reqById.has(e.to)).map((e) => e.to);
    const cap = reqIds.map((r) => capByNumber.get(reqById.get(r)?.data.capabilityRef ?? '')).filter(Boolean)
      .sort((a, b) => a!.data.number.localeCompare(b!.data.number, 'en', { numeric: true }))[0];
    const key = cap ? `${cap.data.number} ${cap.title}` : 'Not linked to a capability';
    if (!groups.has(key)) groups.set(key, { key, title: cap ? cap.title : 'Not linked to a capability', tiles: [], counts: zero(), n: cap ? cap.data.number : '\uffff' });
    const g = groups.get(key)!;
    g.tiles.push({
      testId: t.id, title: t.title, state, ...(state === 'reference' && raw ? { rawStatus: raw } : {}), priority: t.data.priority ?? 'medium',
      ...(state === 'blocked' ? { message: dash.blocked.find((b) => b.testId === t.id)?.reason } : {}),
      storyIds: edges.filter((e) => e.from === t.id && e.type === 'tests').map((e) => e.to), reqIds,
    });
    g.counts[state]++;
  }
  const list = [...groups.values()].sort((a, b) => a.n.localeCompare(b.n, 'en', { numeric: true }));
  const counts = zero();
  for (const g of list) {
    g.tiles.sort((a, b) => order[a.priority] - order[b.priority] || a.testId.localeCompare(b.testId, 'en', { numeric: true }));
    for (const k of Object.keys(counts) as TileState[]) counts[k] += g.counts[k];
  }
  const last = dash.runs[0];
  return {
    evidence: dash.evidence ?? 'none', verdict: { ready: dash.verdict.ready, sentence: dash.verdict.sentence },
    groups: list.map(({ n: _n, ...g }) => g), counts, total: live(tests).length, moved: { passed: 0, failed: 0, newlyRun: 0, total: 0 },
    changeLine: last ? 'There is no earlier day of results to compare with in the preview.' : 'Nothing has run yet.',
    at: new Date().toISOString(), ...(last ? { latestRunId: last.id } : {}),
  };
}

// The offline preview (VITE_MOCK=1) has no dependency what-if on its simplified plan, so it shows today's go-live and
// says there is nothing to simulate rather than inventing figures.
async function mockLongPoles(p: string): Promise<LongPoles> {
  const sp = await plan.get(p);
  return {
    plan: { lastSprint: sp.sprints.length, goLive: sp.release.goLive ?? '', sprintLengthDays: sp.settings.sprintLengthDays, sprints: sp.sprints.map((s) => ({ number: s.number, start: s.start, end: s.end })) },
    poles: [], notOnPlan: [],
    notes: ['Sprints, not days. This is what the plan says; nothing here changes it.', 'The offline preview does not run the simulation.'],
  };
}

// ---------- Watch it split: one requirement and the stories behind it (routes/split.ts; contract in shared/split.ts) ----------
const splitPath = (p: string, rest: string, req?: string) => `/projects/${enc(p)}/split${rest}${req ? qs({ req }) : ''}`;
export const split = {
  view: (p: string, reqId: string) => (MOCK ? mockSplitView(p, reqId) : request<SplitView>('GET', splitPath(p, `/${enc(reqId)}`))),
  previewNames: (p: string, body: NamingPreviewBody) => (MOCK ? mockPreviewNames(p, body) : request<NamingPreview>('POST', splitPath(p, '/preview-names'), body)),
  /** `req` names the requirement whose view comes back (default: the story's first requirement). */
  split: (p: string, storyId: string, body: SplitBody, req?: string) => (MOCK ? mockSplitChange() : request<SplitResult>('POST', splitPath(p, `/stories/${enc(storyId)}/split`, req), body)),
  merge: (p: string, body: MergeBody, req?: string) => (MOCK ? mockSplitChange() : request<MergeResult>('POST', splitPath(p, '/merge', req), body)),
  move: (p: string, storyId: string, body: MoveBody, req?: string) => (MOCK ? mockSplitChange() : request<SplitView>('POST', splitPath(p, `/stories/${enc(storyId)}/move`, req), body)),
};

// The offline preview (VITE_MOCK=1) builds the view from the mock graph with the same rules, simplified: questions are
// read from the requirement's own open blocking questions. It does not regroup stories: that needs the server.
const MOCK_PRESETS: Record<'standard' | 'epic-as-feature', ProjectSettings['levelNames']> = {
  standard: { l0: 'Initiative', l1: 'Epic', l2: 'Feature', l3: 'Story', l4: 'Sub-task' },
  'epic-as-feature': { l0: 'Parent epic', l1: "Epic (the program's feature)", l2: 'Feature', l3: 'Story', l4: 'Sub-task' },
};
async function mockSplitView(p: string, reqId: string): Promise<SplitView> {
  type B = { level: number; description?: string; acceptance?: { given: string; when: string; then: string }[]; estimate?: { points: number }; invest?: { failures: string[] } };
  const [proj, nodes, edges] = await Promise.all([projects.get(p), graph.nodes<unknown>(p, { kind: ['backlog', 'requirement', 'test', 'question'] }), graph.edges(p)]);
  const live = nodes.filter((n) => n.status !== 'retired');
  const byId = new Map(live.map((n) => [n.id, n]));
  const req = byId.get(reqId) as GraphNode<{ statement: string; priority: string }> | undefined;
  if (!req || req.kind !== 'requirement') throw new ApiError('not-found', `There is no requirement ${reqId} in this project.`, 404);
  const names = proj.settings.levelNames;
  const parentOf = (id: string) => byId.get(edges.find((e) => e.type === 'parent' && e.to === id && byId.has(e.from))?.from ?? '') as GraphNode<B> | undefined;
  const reqsOf = (id: string): string[] => {
    for (let cur: string | undefined = id, i = 0; cur && i < 8; cur = parentOf(cur)?.id, i++) {
      const r = edges.filter((e) => e.type === 'derives' && e.to === cur && byId.get(e.from)?.kind === 'requirement').map((e) => e.from);
      if (r.length) return r;
    }
    return [];
  };
  const openQ = (rid: string) => edges.filter((e) => e.type === 'raises' && e.from === rid).map((e) => byId.get(e.to) as GraphNode<QuestionData> | undefined)
    .filter((q): q is GraphNode<QuestionData> => !!q && !!q.data.blocking && !q.data.answer?.trim()).map((q) => q.id);
  const stories = live.filter((n) => n.kind === 'backlog' && (n.data as B).level === 3 && reqsOf(n.id).includes(reqId)) as GraphNode<B>[];
  const cards: SplitStory[] = stories.map((s) => {
    const par = parentOf(s.id); const gp = par ? parentOf(par.id) : undefined;
    const ac = s.data.acceptance ?? []; const pts = s.data.estimate?.points; const tests = edges.filter((e) => e.type === 'tests' && e.to === s.id).length;
    const rs = reqsOf(s.id); const open = [...new Set(rs.flatMap(openQ))];
    const L = (key: SplitStory['lights'][number]['key'], light: Light, label: string) => ({ key, light, label });
    return {
      id: s.id, title: s.title, description: s.data.description ?? '', acceptance: ac, ...(pts ? { points: pts } : {}),
      ...(par ? { parent: { id: par.id, title: par.title, level: par.data.level } } : {}), ...(gp ? { grandparent: { id: gp.id, title: gp.title, level: gp.data.level } } : {}),
      alsoServes: rs.filter((r) => r !== reqId), tests, edited: s.humanEdited,
      lights: [
        pts ? L('estimate', 'green', `Estimated: ${pts} points`) : L('estimate', 'red', 'Not estimated'),
        !ac.length ? L('acceptance', 'red', 'No acceptance criteria') : ac.length > 6 ? L('acceptance', 'amber', `${ac.length} acceptance criteria: more than 6`) : L('acceptance', 'green', `${ac.length} acceptance criteri${ac.length === 1 ? 'on' : 'a'}`),
        !s.data.invest ? L('invest', 'grey', 'INVEST not checked') : s.data.invest.failures.length ? L('invest', 'amber', `INVEST: not ${s.data.invest.failures.map((f) => f.split(':')[0]).join(', ')}`) : L('invest', 'green', 'Passes INVEST'),
        open.length ? L('questions', 'red', `Open blocking question ${open.join(', ')}`) : L('questions', 'green', 'No open questions'),
        tests ? L('tests', 'green', `${tests} test${tests === 1 ? '' : 's'}`) : L('tests', 'red', 'No tests'),
      ],
    };
  });
  const pl = live.some((n) => n.kind === 'backlog' && (n.data as B).level === 2) ? 2 : 1;
  const parents = (live.filter((n) => n.kind === 'backlog' && (n.data as B).level === pl) as GraphNode<B>[]).map((n) => ({ id: n.id, title: n.title, level: pl, ...(parentOf(n.id) ? { parentTitle: parentOf(n.id)!.title } : {}) }));
  const word = names.l3.toLowerCase();
  return {
    requirement: { id: req.id, statement: req.data.statement, priority: req.data.priority }, stories: cards, parents, names,
    summary: cards.length ? `${cards.length === 1 ? 'Carried by 1' : `Splits into ${cards.length}`} ${word}${cards.length === 1 ? '' : ' items'} (offline preview).` : `No ${word} carries this requirement yet.`,
    hints: cards.length === 1 ? [`One ${word} carries this whole requirement: consider splitting it.`] : [],
  };
}
async function mockPreviewNames(p: string, body: NamingPreviewBody): Promise<NamingPreview> {
  const proj = await projects.get(p);
  const names = body.preset === 'project' ? proj.settings.levelNames : MOCK_PRESETS[body.preset];
  const v = body.reqId ? await mockSplitView(p, body.reqId).catch(() => undefined) : undefined;
  const s = v?.stories[0];
  const crumbs = s ? [...(s.grandparent ? [`${names[`l${s.grandparent.level}` as 'l1']}: ${s.grandparent.title}`] : []), ...(s.parent ? [`${names[`l${s.parent.level}` as 'l2']}: ${s.parent.title}`] : []), `${names.l3}: ${s.title}`] : [];
  return {
    names, crumbs,
    jira: [`${names.l0} items are not sent to Jira as issues: each becomes a label on its Epic issues.`, `${names.l1} items become Epic issues in Jira.`,
      `${names.l2} items are not sent to Jira as issues: each ${names.l3.toLowerCase()} carries a feature label and sits directly under its Epic.`,
      `${names.l3} items become Story issues in Jira.`, `${names.l4} items become Sub-task issues in Jira.`],
  };
}
function mockSplitChange(): never {
  throw new ApiError('invalid', 'The offline preview does not regroup stories. Run Document Forge with its server to split, merge or move them.', 400);
}

// ---------- Talk to the diagram: proposed changes to a future-state flow (routes/flowedit.ts; contract in shared/flowedit.ts) ----------
// The offline preview (VITE_MOCK=1) has no reader for the request (the plain-words reader runs on the server), so it
// lists no proposals and says it cannot make one.
export const FLOWTALK_OFFLINE = 'This offline preview cannot read a change to a flow: the reader runs on the Document Forge server. Open the app on the server to try it.';
const flowTalkPath = (p: string, flowId: string, rest = '') => `/projects/${enc(p)}/flows/${enc(flowId)}/proposals${rest}`;
const offline = () => Promise.reject(new ApiError('provider-unavailable', FLOWTALK_OFFLINE));
export const flowTalk = {
  list: (p: string, flowId: string) => (MOCK ? Promise.resolve([] as FlowProposal[]) : request<FlowProposal[]>('GET', flowTalkPath(p, flowId))),
  propose: (p: string, flowId: string, text: string) => (MOCK ? offline() : request<FlowProposal>('POST', flowTalkPath(p, flowId), { text })),
  accept: (p: string, flowId: string, id: string, body: AcceptBody = {}) => (MOCK ? offline() : request<AcceptResult>('POST', flowTalkPath(p, flowId, `/${enc(id)}/accept`), body)),
  dismiss: (p: string, flowId: string, id: string) => (MOCK ? offline() : request<{ ok: true }>('POST', flowTalkPath(p, flowId, `/${enc(id)}/dismiss`), {})),
};

// ---------- The record of a flow picture download (routes/flow-export.ts) ----------
// The browser makes the picture, so it asks the server to record the download first and makes the file only when that
// succeeds. The answer holds what the footer of the picture says. The offline preview answers here and records nothing.
export interface FlowExportBody { format: 'svg' | 'png'; pins: boolean }
export interface FlowExportRecord { ok: true; marking: string; projectKey: string; projectName: string; at: string }
/** The same words as INTERNAL_LINE in server/src/export/common.ts (flow-export.test.ts checks that they match). */
const OFFLINE_MARKING = 'Internal delivery use only. Generated with Document Forge; review before use.';
export const flows = {
  exportRecord: (p: string, flowId: string, body: FlowExportBody): Promise<FlowExportRecord> => (MOCK
    ? projects.get(p).then((x) => ({ ok: true as const, marking: OFFLINE_MARKING, projectKey: x.key, projectName: x.name, at: new Date().toISOString() }))
    : request<FlowExportRecord>('POST', `/projects/${enc(p)}/flows/${enc(flowId)}/export-record`, body)),
};

// ---------- Storyboard playback and role home (routes/storyboard.ts; contract in shared/storyboard.ts) ----------
export const storyboard = {
  get: (p: string) => (MOCK ? mockStoryboard(p) : request<Storyboard>('GET', `/projects/${enc(p)}/storyboard`)),
  exportUrl: (p: string, format: 'pptx' | 'pdf') => downloadUrl(`/projects/${enc(p)}/storyboard/export${qs({ format })}`),
};
export const home = {
  roles: (p: string) => (MOCK ? mockHomeRoles(p) : request<HomeRole[]>('GET', `/projects/${enc(p)}/home/roles`)),
  get: (p: string, role: string) => (MOCK ? mockRoleHome(p, role) : request<RoleHome>('GET', `/projects/${enc(p)}/home${qs({ role })}`)),
};

// The offline preview (VITE_MOCK=1) builds the frames from the mock stages and agent cards only: it has no audit log, so
// no one is shown as having passed a gate, and it gives no examples rather than inventing them.
async function mockStoryboard(p: string): Promise<Storyboard> {
  const [proj, stages, cards] = await Promise.all([projects.get(p), projects.stages(p), pipeline.agentCards()]);
  const frames = stages.map((s, i) => {
    const c = cards.find((k) => k.stage === s.stage);
    const ran = s.state !== 'locked' && s.state !== 'ready';
    return {
      stage: s.stage, number: i + 1, title: s.label, owner: c?.supportsRole ?? '', agent: c?.agentName ?? '', purpose: c?.purpose ?? '', state: s.state,
      inputs: c?.inputs ?? [], outputs: ran ? Object.entries(s.counts ?? {}).filter(([, n]) => n > 0).slice(0, 4).map(([k, n]) => `${n} ${k}`) : c?.deliverables ?? [],
      examples: [], gate: c?.humanGate ?? '', link: `#/p/${proj.key}/${s.stage}`,
      ...(ran ? {} : { note: 'Not run yet: this is what it will do.' }),
    };
  });
  return { project: { key: proj.key, name: proj.name }, frames, summary: `11 stages, ${stages.filter((s) => s.state === 'approved').length} approved. The offline preview shows no examples.` };
}
async function mockQuestions(p: string) {
  return (await graph.nodes<QuestionData>(p, { kind: 'question' })).filter((q) => q.status !== 'retired' && !q.data.answer);
}
async function mockHomeRoles(p: string): Promise<HomeRole[]> {
  const [qs, cards] = await Promise.all([mockQuestions(p), pipeline.agentCards()]);
  const out = new Map<string, HomeRole>();
  for (const c of cards) for (const r of c.supportsRole.split(/\s+and\s+/)) out.set(r.toLowerCase(), { role: r, waiting: 0, source: 'agent' });
  for (const q of qs) {
    const r = (q.data.readdressedTo || q.data.addressedTo || '').trim();
    if (!r) continue;
    const hit = out.get(r.toLowerCase());
    if (hit) { hit.waiting++; if (hit.source === 'agent') hit.source = 'both'; } else out.set(r.toLowerCase(), { role: r, waiting: 1, source: 'questions' });
  }
  return [...out.values()].sort((a, b) => b.waiting - a.waiting || a.role.localeCompare(b.role));
}
async function mockRoleHome(p: string, role: string): Promise<RoleHome> {
  if (!role) return { role: '', coworkers: [], waiting: [], headline: 'Choose your role to see what waits on you.', recent: [] };
  const [qs, cards, proj] = await Promise.all([mockQuestions(p), pipeline.agentCards(), projects.get(p)]);
  const mine = qs.filter((q) => (q.data.readdressedTo || q.data.addressedTo || '').trim().toLowerCase() === role.toLowerCase());
  const waiting: WaitItem[] = mine.map((q) => ({ kind: 'question' as const, id: q.id, text: q.data.question, why: q.data.blocking ? 'Addressed to you; blocking: work rests on the answer' : 'Addressed to you', ...(q.data.blocking ? { urgent: true } : {}), link: `#/p/${proj.key}/quality` }))
    .sort((a, b) => Number(!!b.urgent) - Number(!!a.urgent) || a.id.localeCompare(b.id, 'en', { numeric: true }));
  const own = cards.filter((c) => c.supportsRole.toLowerCase().split(/\s+and\s+/).includes(role.toLowerCase()));
  const coworkers = (own.length ? own : cards.filter((c) => c.stage === 'quality')).map((c) => ({ agent: c.agentName, stage: c.stage, purpose: c.purpose, drafted: 'The offline preview does not count what it drafted.' }));
  const n = waiting.length; const urgent = waiting.filter((w) => w.urgent).length;
  return { role, coworkers, waiting, headline: n ? `${n} ${n === 1 ? 'thing waits' : 'things wait'} on you${urgent ? `; ${urgent} ${urgent === 1 ? 'is' : 'are'} urgent` : ''}.` : 'Nothing waits on you right now.', recent: [] };
}

export const api = { auth, users, system, projects, intake, pipeline, graph, documents, plan, change, jira, automation, results, governance, drafts, share, pins, generations, wall, split, flowTalk, flows, storyboard, home };
export default api;

/** Plain-English message for any thrown value. */
export function messageOf(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error) return e.message;
  return 'Something went wrong. Try again.';
}
