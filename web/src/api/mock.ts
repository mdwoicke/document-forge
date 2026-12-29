// Dev mock of the SPEC section 8 API. Enabled with VITE_MOCK=1 (npm run dev:mock). In-memory: a reload
// resets the data but keeps you signed in (sessionStorage). Flags for exercising states:
//   localStorage['forge.mock.down'] = '1'   -> runs fail with provider-unavailable
//   localStorage['forge.mock.empty'] = '1'  -> the project list starts empty
// Never imported by production code paths: client.ts loads it with a dynamic import behind MOCK.
import type {
  GraphNode, GraphEdge, StageId, StageStatus, StageState, Run, Trace, TraceItem, RequirementData, QuestionData, User,
  DocModel, DocBlock, Project, ProviderStatus, AgentCard, NodeKind, SourceDocVersion, Sentence, Role, DocMeta,
} from '@shared/types.ts';
import { ApiError, type MockRequest } from './client.ts';
import type { RunEvent, ProviderSettings, ProviderConfig, ProviderSettingsPatch, SystemInfo, Proposal, SourceDocWithSignals, RunBody, ApproveBody, AnswerBody } from './contract.ts';
import { previewRegister, previewSave } from './stakeholders-preview.ts';
import { PROJECT_DEFS, buildProject, USERS, STAGE_LABELS, NOW, type BuiltProject } from './fixtures.ts';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clone = <T,>(v: T): T => structuredClone(v);
const nowIso = () => new Date().toISOString();

// ---------- state ----------
const db = {
  users: clone(USERS) as (User & { password?: string })[],
  projects: [] as BuiltProject[],
  runs: new Map<string, Run>(),
  history: new Map<string, { rev: number; snapshot: GraphNode; at: string; by: string }[]>(),
  proposals: [] as Proposal[],
  provider: {
    active: 'mock', claude: { transport: 'auto', model: 'claude-opus-5-5', cliModel: 'opus', timeoutMs: 120_000 },
    openai: { baseUrl: 'https://models.example.internal/openai', model: 'gpt-enterprise', azure: true, deployment: 'forge-drafts', apiVersion: '2026-10-01', timeoutMs: 120_000 },
  } as ProviderConfig,
  secrets: { anthropic_api_key: false, openai_api_key: true, jira_api_token: false } as Record<string, boolean>,
};
function seed() {
  db.projects = localStorage.getItem('forge.mock.empty') === '1' ? [] : PROJECT_DEFS.map(buildProject);
  const hv = db.projects.find((p) => p.project.key === 'HEFI');
  const edited = hv?.nodes.find((n) => n.id === 'REQ-008') as GraphNode<RequirementData> | undefined;
  if (hv && edited) {
    const proposed = clone(edited);
    proposed.data.statement = 'Hold the whole file for review when more than 5 percent of the records in it fail validation, and tell Enrollment Operations.';
    proposed.title = proposed.data.statement; proposed.humanEdited = false;
    const before = clone(edited); before.data.statement = 'If more than 5 percent of records fail validation, the file is held for review.'; before.rev = 1; before.humanEdited = false;
    db.history.set(`${hv.project.id}:REQ-008`, [{ rev: 1, snapshot: before, at: hv.project.createdAt, by: 'system' }]);
    db.proposals.push({ id: 'prop-1', projectId: hv.project.id, nodeId: 'REQ-008', stage: 'understand', state: 'open', createdAt: hv.project.updatedAt, current: edited, proposed: { title: proposed.title, data: proposed.data, citations: proposed.citations, confidence: proposed.confidence, assumption: proposed.assumption }, runId: 'run-0' });
  }
}
seed();

// ---------- session ----------
const SESSION_KEY = 'forge.mock.user';
function currentUser(): User | undefined {
  const id = sessionStorage.getItem(SESSION_KEY);
  return db.users.find((u) => u.id === id && !u.disabled);
}
function need(roles: Role[] = []): User {
  const u = currentUser();
  if (!u) throw new ApiError('unauthenticated', 'Your session has ended. Sign in again to continue.', 401);
  if (roles.length && !roles.includes(u.role)) throw new ApiError('forbidden', `Your role (${u.role}) cannot do this. Ask an ${roles[0]} to do it.`, 403);
  return u;
}
const EDIT: Role[] = ['admin', 'author'];
const DECIDE: Role[] = ['admin', 'author', 'reviewer'];

function proj(key: string): BuiltProject {
  const p = db.projects.find((x) => x.project.key === key || x.project.id === key);
  if (!p) throw new ApiError('not-found', `There is no project with the key ${key}.`, 404);
  return p;
}
const strip = (u: User & { password?: string }): User => { const { password: _p, ...rest } = u; return rest; };

// ---------- stages ----------
function stageStatuses(b: BuiltProject): StageStatus[] {
  const reqs = live(b, 'requirement') as GraphNode<RequirementData>[];
  const qs = live(b, 'question') as GraphNode<QuestionData>[];
  const open = qs.filter((q) => !q.data.answer);
  const count = (k: NodeKind) => live(b, k).length;
  const counts: Record<StageId, Record<string, number>> = {
    intake: { documents: b.docs.length },
    understand: { requirements: reqs.length, assumptions: reqs.filter((r) => r.assumption).length },
    quality: { questions: qs.length, open: open.filter((q) => q.data.blocking).length },
    design: { components: count('component') },
    backlog: { stories: count('backlog') },
    tests: { tests: count('test') },
    documents: { documents: b.stageStates.documents === 'approved' ? 31 : 0 },
    plan: {}, jira: {}, automation: {}, progress: {},
  };
  return STAGE_LABELS.map(([stage, label], i) => {
    const state: StageState = b.stageStates[stage] ?? 'locked';
    const ap = b.approvals[stage];
    return { stage, n: i + 1, label, state, counts: counts[stage], approvedBy: ap?.by, approvedAt: ap?.at, lastRunId: state === 'locked' ? undefined : 'run-0' };
  });
}
const live = (b: BuiltProject, kind?: NodeKind) => b.nodes.filter((n) => n.status !== 'retired' && (!kind || n.kind === kind));

// ---------- trace ----------
const sentenceItem = (b: BuiltProject, sid: string): TraceItem | undefined => {
  for (const list of Object.values(b.sentences)) { const s = list.find((x) => x.id === sid); if (s) return { id: s.id, kind: 'sentence', title: s.text, detail: `S-${s.idx}` }; }
  return undefined;
};
const item = (n: GraphNode): TraceItem => ({ id: n.id, kind: n.kind, title: n.title, status: n.assumption ? 'assumption' : n.status });

function trace(b: BuiltProject, id: string): Trace {
  const node = b.nodes.find((n) => n.id === id);
  if (!node) {
    const s = Object.values(b.sentences).flat().find((x) => x.id === id);
    if (!s) throw new ApiError('not-found', `Nothing in this project has the id ${id}.`, 404);
    const reqs = live(b, 'requirement').filter((r) => r.citations.some((c) => c.sentenceId === id));
    return { focus: id, upstream: [[{ id: s.id, kind: 'sentence', title: s.text, detail: `S-${s.idx}` }]], downstream: [reqs.map(item)], sentences: [s] };
  }
  const E = b.edges;
  const byId = (x: string) => b.nodes.find((n) => n.id === x);
  let reqIds: string[] = [];
  switch (node.kind) {
    case 'requirement': reqIds = [node.id]; break;
    case 'question': case 'risk': reqIds = E.filter((e) => e.to === node.id && e.type === 'raises').map((e) => e.from); break;
    case 'capability': reqIds = E.filter((e) => e.to === node.id && e.type === 'derives').map((e) => e.from); break;
    case 'backlog': reqIds = E.filter((e) => e.to === node.id && e.type === 'derives').map((e) => e.from); break;
    case 'component': { const st = E.filter((e) => e.to === node.id && e.type === 'implements').map((e) => e.from); reqIds = E.filter((e) => st.includes(e.to) && e.type === 'derives').map((e) => e.from); break; }
    case 'test': reqIds = E.filter((e) => e.from === node.id && e.type === 'verifies').map((e) => e.to); break;
    default: reqIds = [];
  }
  const reqs = reqIds.map(byId).filter(Boolean) as GraphNode[];
  const sids = [...new Set([...node.citations, ...reqs.flatMap((r) => r.citations)].map((c) => c.sentenceId))];
  const sentences = sids.map((sid) => Object.values(b.sentences).flat().find((s) => s.id === sid)).filter(Boolean) as Sentence[];
  const caps = [...new Set(reqs.flatMap((r) => E.filter((e) => e.from === r.id && e.type === 'derives' && e.to.startsWith('CAP-')).map((e) => e.to)))].map(byId).filter(Boolean) as GraphNode[];
  let stories = reqs.flatMap((r) => E.filter((e) => e.from === r.id && e.type === 'derives' && e.to.startsWith('STO-')).map((e) => e.to)).map(byId).filter(Boolean) as GraphNode[];
  if (node.kind === 'backlog') stories = [node];
  const comps = [...new Set(stories.flatMap((s) => E.filter((e) => e.from === s.id && e.type === 'implements').map((e) => e.to)))].map(byId).filter(Boolean) as GraphNode[];
  let tests = reqs.flatMap((r) => E.filter((e) => e.to === r.id && e.type === 'verifies').map((e) => e.from)).map(byId).filter(Boolean) as GraphNode[];
  if (node.kind === 'test') tests = [node];
  const questions = node.kind === 'requirement' ? E.filter((e) => e.from === node.id && e.type === 'raises').map((e) => byId(e.to)).filter(Boolean) as GraphNode[] : node.kind === 'question' ? [node] : [];
  const jiraItems: TraceItem[] = [
    ...stories.flatMap((s) => ((s.data as { labels?: string[] }).labels ?? []).filter((l) => l.startsWith('jira:')).map((l) => ({ id: l.slice(5), kind: 'jira' as const, title: `Story ${l.slice(5)}`, status: 'In progress', detail: s.id }))),
    ...tests.map((t) => (t.data as { jiraKey?: string }).jiraKey).filter(Boolean).map((k) => ({ id: k!, kind: 'jira' as const, title: `Test ${k}`, status: 'To do' })),
  ];
  const results: TraceItem[] = tests.map((t) => { const st = (t.data as { lastStatus?: string }).lastStatus; return st ? { id: `RES-${t.id}`, kind: 'result' as const, title: `${t.id} ${st}`, status: st, detail: 'Last run 2026-12-12T16:40:00Z' } : undefined; }).filter(Boolean) as TraceItem[];
  const upstream: TraceItem[][] = [sids.map((s) => sentenceItem(b, s)).filter(Boolean) as TraceItem[], [...reqs, ...(node.kind === 'requirement' ? [] : [])].map(item).concat(node.kind === 'requirement' ? [] : [])];
  if (node.kind === 'requirement' && !upstream[1].some((x) => x.id === node.id)) upstream[1].push(item(node));
  const downstream: TraceItem[][] = [[...caps, ...stories, ...questions].map(item), comps.map(item), tests.map(item), jiraItems, results];
  return { focus: node.id, upstream, downstream, sentences };
}

// ---------- documents ----------
function gapAnalysis(b: BuiltProject): DocModel {
  const reqs = live(b, 'requirement') as GraphNode<RequirementData>[];
  const qs = live(b, 'question') as GraphNode<QuestionData>[];
  const gaps = reqs.filter((r) => r.data.quality?.issues.some((i) => i.dimension === 'completeness'));
  const blocks: DocBlock[] = [
    { id: 'h1', t: 'h', level: 1, text: 'Gap analysis' },
    { id: 'p1', t: 'p', text: `${gaps.length} requirements are missing something a team would need to build or test them. Each gap below is either a question to a named role or a stated assumption.` },
    { id: 't1', t: 'table', columns: ['Requirement', 'What is missing', 'Question'], rows: gaps.map((r) => {
      const q = qs.find((x) => b.edges.some((e) => e.from === r.id && e.to === x.id && e.type === 'raises'));
      return { cells: [r.id, r.data.quality!.issues.find((i) => i.dimension === 'completeness')!.note, q ? `${q.id} to ${q.data.addressedTo}` : 'None raised'], refs: [r.id], assumption: r.assumption };
    }) },
    { id: 'c1', t: 'callout', tone: 'info', text: 'Not covered by the source at all: duplicate-file handling, raw file retention, and who refreshes the Ledgerline plan table.' },
  ];
  return { type: 'gap-analysis', title: 'Gap analysis', projectId: b.project.id, version: 1, generatedAt: NOW, blocks, stale: false, staleRefs: [], stats: { cited: gaps.filter((g) => !g.assumption).length, assumptions: gaps.filter((g) => g.assumption).length, edited: 0 } };
}

// ---------- runs ----------
const RUN_NOTES: Record<string, string[]> = {
  understand: ['Reading 33 sentences from the primary document', 'Drafting requirements for File receipt', 'Drafting requirements for Validation', 'Drafting requirements for Loading', 'Drafting requirements for Acknowledgement', 'Drafting requirements for Exceptions and Reporting', 'Checking every requirement has a citation', 'Keeping 1 human-edited requirement and proposing a diff beside it'],
  quality: ['Scoring ambiguity', 'Scoring testability', 'Scoring completeness', 'Looking for conflicts and duplicates', 'Writing questions for named roles'],
};
// `_watch`: the offline preview sends no previews yet (the run-watch web builder may add them).
export function mockRunEvents(p: string, runId: string, onEvent: (e: RunEvent) => void, _watch?: import('./contract.ts').RunWatcher): () => void {
  const run = db.runs.get(runId);
  if (!run) { onEvent({ type: 'error', run: { id: runId } as Run, message: 'That run no longer exists.' }); return () => {}; }
  const notes = RUN_NOTES[run.stage] ?? ['Working'];
  let i = run.progress.done;
  const timer = window.setInterval(() => {
    i++;
    if (i <= notes.length) {
      run.progress = { done: i, total: notes.length, note: notes[i - 1] };
      run.calls = i; run.inputTokens = 4200 * i; run.outputTokens = 900 * i; run.updated = i;
      onEvent({ type: 'progress', run: clone(run) });
      return;
    }
    clearInterval(timer);
    run.status = 'succeeded'; run.endedAt = nowIso();
    const b = proj(p);
    b.stageStates[run.stage] = 'awaiting-approval';
    delete b.approvals[run.stage];
    for (const n of b.nodes) if (n.stage === run.stage && !n.humanEdited && n.status !== 'retired') { n.status = 'draft'; n.runId = run.id; n.updatedAt = nowIso(); }
    onEvent({ type: 'done', run: clone(run) });
  }, 450);
  return () => clearInterval(timer);
}

// ---------- system ----------
function fakeQr(text: string): string {
  // A deterministic QR-like picture for the mock only; the real server returns a scannable code.
  const n = 25; let h = 7; for (const c of text) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const rnd = () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return (h >>> 0) / 4294967296; };
  const cells: string[] = [];
  const finder = (x: number, y: number) => { for (let i = 0; i < 7; i++) for (let j = 0; j < 7; j++) { const edge = i === 0 || j === 0 || i === 6 || j === 6; const core = i > 1 && i < 5 && j > 1 && j < 5; if (edge || core) cells.push(`M${x + i} ${y + j}h1v1h-1z`); } };
  finder(0, 0); finder(n - 7, 0); finder(0, n - 7);
  for (let x = 0; x < n; x++) for (let y = 0; y < n; y++) { const inF = (x < 8 && y < 8) || (x > n - 9 && y < 8) || (x < 8 && y > n - 9); if (!inF && rnd() > 0.52) cells.push(`M${x} ${y}h1v1h-1z`); }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 -2 ${n + 4} ${n + 4}" shape-rendering="crispEdges"><rect x="-2" y="-2" width="${n + 4}" height="${n + 4}" fill="#fff"/><path fill="#000" d="${cells.join('')}"/></svg>`;
}
function providers(): ProviderStatus[] {
  const a = db.provider.active; const down = localStorage.getItem('forge.mock.down') === '1';
  return [
    { id: 'claude', label: 'Claude', configured: true, reachable: !down, model: db.provider.claude.model, detail: down ? 'The claude command did not answer within 20 seconds.' : 'Signed-in claude command found (version 2.1.345).', active: a === 'claude' },
    { id: 'openai-compatible', label: 'OpenAI-compatible or Azure', configured: !!db.secrets.openai_api_key, reachable: false, model: db.provider.openai.model, detail: 'Key stored. The endpoint has not been tested from this machine yet.', active: a === 'openai-compatible' },
    { id: 'mock', label: 'Replay and built-in rules', configured: true, reachable: true, model: 'recorded outputs', detail: '214 recorded outputs available. Anything not recorded is drafted with built-in rules and labelled.', active: a === 'mock' },
  ];
}

const AGENT_CARDS: AgentCard[] = STAGE_LABELS.map(([stage, label]) => ({ stage, agentName: `${label} agent`, supportsRole: 'Business analyst', purpose: `Drafts the ${label.toLowerCase()} output for a human to check.`, inputs: ['Scrubbed sentences'], deliverables: [label], promptVersion: `${stage}@1`, humanGate: 'A named approver signs the stage off.' }));
const DOC_TYPES: DocMeta[] = [
  { type: 'gap-analysis', title: 'Gap analysis', group: 'Specification', description: 'What the source does not say.', formats: ['docx', 'pdf', 'md'] },
  { type: 'open-questions', title: 'Open questions', group: 'Specification', description: 'Questions to named roles.', formats: ['docx', 'pdf', 'md', 'xlsx'] },
  { type: 'tech-spec', title: 'Technical specification', group: 'Specification', description: 'Built from the template.', formats: ['docx', 'pdf', 'md'] },
  { type: 'rtm', title: 'Requirements traceability matrix', group: 'Testing', description: 'Requirement to story, test and result.', formats: ['xlsx', 'docx', 'pdf', 'md'] },
];

// ---------- router ----------
type Handler = (m: RegExpMatchArray, r: MockRequest) => unknown;
const routes: [string, RegExp, Handler][] = [];
const on = (method: string, pattern: string, h: Handler) => routes.push([method, new RegExp('^' + pattern.replace(/:(\w+)/g, '([^/]+)') + '$'), h]);

on('POST', '/auth/login', (_m, r) => {
  const { username, password } = (r.body ?? {}) as { username?: string; password?: string };
  const u = db.users.find((x) => x.username === (username ?? '').trim().toLowerCase());
  if (!u || !password || password === 'wrong' || u.disabled) throw new ApiError('unauthenticated', 'That username and password do not match. Check both and try again.', 401);
  sessionStorage.setItem(SESSION_KEY, u.id);
  return { user: strip(u) };
});
on('POST', '/auth/logout', () => { sessionStorage.removeItem(SESSION_KEY); return undefined; });
on('GET', '/auth/me', () => ({ user: strip(need()) }));
on('POST', '/auth/password', (_m, r) => { const u = need(); const { next } = (r.body ?? {}) as { next?: string }; if (!next || next.length < 10) throw new ApiError('invalid', 'A password needs at least 10 characters.', 400); delete (u as User).mustChangePassword; return { ok: true, user: strip(u), firstRunFileDeleted: false }; });
on('GET', '/users', () => { need(['admin']); return db.users.map(strip); });
on('POST', '/users', (_m, r) => { need(['admin']); const b = r.body as User & { password: string }; if (db.users.some((u) => u.username === b.username)) throw new ApiError('conflict', `A user named ${b.username} already exists.`, 409); const u = { ...b, id: `u-${Date.now()}`, createdAt: nowIso(), displayName: b.displayName || b.username }; db.users.push(u); return strip(u); });
on('PATCH', '/users/:id', (m, r) => { need(['admin']); const u = db.users.find((x) => x.id === m[1]); if (!u) throw new ApiError('not-found', 'That user no longer exists.', 404); Object.assign(u, r.body); return strip(u); });
on('GET', '/users/first-run', () => { need(['admin']); return { accounts: [] }; });
on('POST', '/users/:id/require-password-change', (m) => { need(['admin']); const u = db.users.find((x) => x.id === m[1]); if (!u) throw new ApiError('not-found', 'That user no longer exists.', 404); (u as User).mustChangePassword = true; return strip(u); });

on('GET', '/system', () => { const signedIn = !!sessionStorage.getItem(SESSION_KEY); return { name: 'Document Forge', version: '0.1.0', notice: 'Internal delivery use only.', port: 4850, local: 'http://localhost:4850', lan: ['http://192.168.1.242:4850'], qrSvg: fakeQr('http://192.168.1.242:4850'), providers: signedIn ? providers() : [], signedIn } satisfies SystemInfo; });
const providerPayload = (): ProviderSettings => ({ active: db.provider.active, statuses: providers(), settings: clone(db.provider), secrets: { anthropic_api_key: db.secrets.anthropic_api_key, openai_api_key: db.secrets.openai_api_key } });
on('GET', '/settings/provider', () => { need(); return providerPayload(); });
on('PUT', '/settings/provider', (_m, r) => {
  need(['admin']); const b = (r.body ?? {}) as ProviderSettingsPatch;
  const extra = Object.keys(b).filter((k) => !['active', 'claude', 'openai'].includes(k));
  if (extra.length) throw new ApiError('invalid', `The provider settings were not saved. Unrecognized key: ${extra.join(', ')}.`, 400);
  db.provider = { active: b.active ?? db.provider.active, claude: { ...db.provider.claude, ...b.claude }, openai: { ...db.provider.openai, ...b.openai } };
  return providerPayload();
});
on('GET', '/secrets', () => { need(['admin']); return Object.entries(db.secrets).map(([name, set]) => ({ name, set, updatedAt: set ? nowIso() : null })); });
on('PUT', '/secrets/:name', (m, r) => { need(['admin']); const v = (r.body as { value: string | null }).value; const name = decodeURIComponent(m[1]); db.secrets[name] = !!v; return { name, set: !!v }; });

on('GET', '/projects', () => { need(); return db.projects.map((b) => ({ ...b.project, stages: stageStatuses(b) })); });
on('POST', '/projects', (_m, r) => {
  const u = need(EDIT); const body = r.body as { name: string; key?: string; description?: string };
  const key = (body.key || body.name.split(/\s+/).map((w) => w[0]).join('')).toUpperCase().slice(0, 6);
  if (db.projects.some((p) => p.project.key === key)) throw new ApiError('conflict', `The key ${key} is already used by another project. Choose a different key.`, 409);
  const project: Project = { id: `p-${key.toLowerCase()}`, key, name: body.name, description: body.description ?? '', createdAt: nowIso(), updatedAt: nowIso(), createdBy: u.id, settings: buildProject(PROJECT_DEFS[0]).project.settings };
  db.projects.push({ project, docs: [], versions: {}, sentences: {}, nodes: [], edges: [], stageStates: { intake: 'ready' }, approvals: {} });
  return project;
});
on('POST', '/projects/sample', () => { need(EDIT); const existing = db.projects.find((p) => p.project.key === 'HEFI'); if (existing) return existing.project; const b = buildProject(PROJECT_DEFS[0]); db.projects.unshift(b); return b.project; });
on('GET', '/projects/:p', (m) => { need(); return proj(m[1]).project; });
on('PATCH', '/projects/:p', (m, r) => { need(EDIT); const b = proj(m[1]); Object.assign(b.project, r.body, { updatedAt: nowIso() }); return b.project; });
on('DELETE', '/projects/:p', (m) => { need(['admin']); db.projects = db.projects.filter((b) => b.project.key !== m[1] && b.project.id !== m[1]); return undefined; });
on('GET', '/projects/:p/stages', (m) => { need(); return stageStatuses(proj(m[1])); });

on('GET', '/projects/:p/docs', (m) => { need(); return proj(m[1]).docs; });
on('POST', '/projects/:p/docs', (m, r) => {
  const u = need(EDIT); const b = proj(m[1]); const fd = r.body as FormData;
  const files = [...fd.getAll('files'), ...fd.getAll('file')] as File[]; const docId = fd.get('docId') as string | null;
  return files.map((f, i) => {
    const lower = f.name.toLowerCase();
    const guess: SourceDocWithSignals['docType'] = /layout|schema/.test(lower) ? 'file-layout' : /notes|minutes/.test(lower) ? 'meeting-notes' : /template/.test(lower) ? 'spec-template' : /frd/.test(lower) ? 'frd' : /brd|requirement/.test(lower) ? 'brd' : 'other';
    const format = (lower.split('.').pop() ?? 'txt') as SourceDocWithSignals['format'];
    let doc = docId ? b.docs.find((d) => d.id === docId) : undefined;
    if (doc) { doc.currentVersion += 1; }
    else {
      doc = { id: `d-${Date.now()}-${i}`, projectId: b.project.id, name: f.name, docType: guess, docTypeConfidence: guess === 'other' ? 0.31 : 0.72, format, currentVersion: 1, createdAt: nowIso(), primary: !b.docs.some((d) => d.primary) && (guess === 'brd' || guess === 'frd'), signals: [{ label: guess === 'other' ? 'No strong signal; the file name and headings did not match a known type' : `File name suggests ${guess}`, weight: 0.4 }] };
      b.docs.push(doc);
    }
    const vid = `${doc.id}-v${doc.currentVersion}`;
    const text = ['Uploaded document', `${f.name} was read: ${Math.max(1, Math.round(f.size / 180))} sentences estimated from ${f.size} bytes.`];
    const sents: Sentence[] = text.map((t, k) => ({ id: `${vid}:${k}`, docId: doc!.id, docVersionId: vid, idx: k, sectionPath: ['Uploaded document'], kind: k ? 'prose' : 'heading', text: t, hash: String(k) }));
    b.sentences[vid] = sents;
    const v: SourceDocVersion = { id: vid, docId: doc.id, version: doc.currentVersion, fileName: f.name, sha256: 'mock', bytes: f.size, uploadedBy: u.displayName, uploadedAt: nowIso(), outline: [{ id: 'o-1', level: 1, title: 'Uploaded document', firstSentence: 0, lastSentence: 1 }], sentenceCount: 1, scrub: { findings: [], counts: {}, scrubbedAt: nowIso() }, parseWarnings: format === 'pdf' ? ['Page 3 has no text layer and was skipped. Scanned pages need OCR, which is not included.'] : [] };
    b.versions[`${doc.id}:${doc.currentVersion}`] = v;
    return doc;
  });
});
on('GET', '/projects/:p/docs/:d/versions/:v', (m) => { need(); const v = proj(m[1]).versions[`${m[2]}:${m[3]}`]; if (!v) throw new ApiError('not-found', 'That document version does not exist.', 404); return v; });
on('GET', '/projects/:p/docs/:d/versions/:v/sentences', (m) => { need(); const b = proj(m[1]); return b.sentences[`${m[2]}-v${m[3]}`] ?? []; });
on('PATCH', '/projects/:p/docs/:d', (m, r) => { need(EDIT); const b = proj(m[1]); const d = b.docs.find((x) => x.id === m[2]); if (!d) throw new ApiError('not-found', 'That document no longer exists.', 404); const patch = r.body as Partial<SourceDocWithSignals>; if (patch.primary) for (const x of b.docs) x.primary = false; Object.assign(d, patch); if (patch.docType) d.docTypeConfidence = 1; return d; });

on('POST', '/projects/:p/stages/:stage/run', (m, r) => {
  const u = need(EDIT); const b = proj(m[1]); const stage = m[2] as StageId;
  const rules = (r.body as RunBody | undefined)?.allowHeuristic === true;
  if (!rules && (localStorage.getItem('forge.mock.down') === '1' || (db.provider.active === 'claude' && providers()[0].reachable === false))) {
    throw new ApiError('provider-unavailable', 'Claude did not answer: the signed-in claude command timed out after 20 seconds.', 503, { provider: 'claude' });
  }
  const run: Run = { id: `run-${Date.now()}`, projectId: b.project.id, stage, status: 'running', provider: db.provider.active === 'mock' ? 'Replay' : 'Claude', model: db.provider.active === 'mock' ? 'recorded outputs' : db.provider.claude.model, promptVersion: `${stage === 'understand' ? 'extract' : stage}@3`, mode: db.provider.active === 'mock' ? 'replay' : 'live', startedBy: u.displayName, startedAt: nowIso(), calls: 0, progress: { done: 0, total: (RUN_NOTES[stage] ?? ['x']).length, note: 'Starting' }, created: 0, updated: 0, flaggedAssumptions: 2 };
  db.runs.set(run.id, run); b.stageStates[stage] = 'running';
  return run;
});
on('GET', '/projects/:p/runs/:r', (m) => { need(); const r = db.runs.get(m[2]); if (!r) throw new ApiError('not-found', 'That run does not exist.', 404); return r; });
on('POST', '/projects/:p/stages/:stage/approve', (m, r) => {
  const u = need(DECIDE); const b = proj(m[1]); const stage = m[2] as StageId;
  const body = (r.body ?? {}) as ApproveBody;
  if (stage === 'quality') {
    const open = (live(b, 'question') as GraphNode<QuestionData>[]).filter((q) => q.data.blocking && !q.data.answer);
    if (open.length && !body.acceptOpenQuestions) throw new ApiError('conflict', `${open.length} blocking questions are still open. Answer them, or accept them as assumptions, before approving.`, 409, { open: open.map((q) => q.id) });
    for (const q of open) acceptAsAssumption(b, q, u);
  }
  b.stageStates[stage] = 'approved'; b.approvals[stage] = { by: u.displayName, at: nowIso() };
  const order = STAGE_LABELS.map(([s]) => s); const next = order[order.indexOf(stage) + 1];
  if (next && (b.stageStates[next] ?? 'locked') === 'locked') b.stageStates[next] = 'ready';
  for (const n of b.nodes) if (n.stage === stage && n.status === 'draft') n.status = 'approved';
  return stageStatuses(b);
});
on('POST', '/projects/:p/stages/:stage/reopen', (m) => {
  need(DECIDE); const b = proj(m[1]); const stage = m[2] as StageId;
  b.stageStates[stage] = 'ready'; delete b.approvals[stage];
  const order = STAGE_LABELS.map(([s]) => s);
  for (const s of order.slice(order.indexOf(stage) + 1)) if (b.stageStates[s] && b.stageStates[s] !== 'locked') b.stageStates[s] = 'locked';
  return stageStatuses(b);
});
on('GET', '/agent-cards', () => AGENT_CARDS);

function acceptAsAssumption(b: BuiltProject, q: GraphNode<QuestionData>, u: User) {
  q.data = { ...q.data, answer: 'Accepted as an assumption: the requirement stands as written until this is confirmed.', answeredBy: u.displayName, answeredAt: nowIso() };
  (q.data as QuestionData & { acceptedAsAssumption?: boolean }).acceptedAsAssumption = true;
  for (const e of b.edges) if (e.to === q.id && e.type === 'raises') { const r = b.nodes.find((n) => n.id === e.from); if (r) r.assumption = true; }
}

on('GET', '/projects/:p/nodes', (m, r) => {
  need(); const b = proj(m[1]);
  const kinds = r.query.get('kind')?.split(','); const status = r.query.get('status'); const q = r.query.get('q')?.toLowerCase();
  return b.nodes.filter((n) => (!kinds || kinds.includes(n.kind)) && (status ? n.status === status : n.status !== 'retired') && (!q || n.id.toLowerCase().includes(q) || n.title.toLowerCase().includes(q)));
});
on('GET', '/projects/:p/nodes/:id', (m) => { need(); const n = proj(m[1]).nodes.find((x) => x.id === decodeURIComponent(m[2])); if (!n) throw new ApiError('not-found', `There is no item ${m[2]} in this project.`, 404); return n; });
on('PATCH', '/projects/:p/nodes/:id', (m, r) => {
  const u = need(EDIT); const b = proj(m[1]); const n = b.nodes.find((x) => x.id === m[2]);
  if (!n) throw new ApiError('not-found', `There is no item ${m[2]} in this project.`, 404);
  const key = `${b.project.id}:${n.id}`; const h = db.history.get(key) ?? []; h.push({ rev: n.rev, snapshot: clone(n), at: nowIso(), by: u.displayName }); db.history.set(key, h);
  const patch = r.body as Partial<GraphNode>;
  if (patch.data) n.data = { ...(n.data as object), ...(patch.data as object) };
  if (patch.title !== undefined) n.title = patch.title;
  for (const k of ['status', 'confidence', 'assumption', 'citations'] as const) if (patch[k] !== undefined) (n as unknown as Record<string, unknown>)[k] = patch[k];
  if (n.kind === 'requirement' && patch.data && (patch.data as RequirementData).statement) n.title = (n.data as RequirementData).statement;
  n.humanEdited = true; n.rev += 1; n.updatedAt = nowIso(); n.updatedBy = u.id;
  return n;
});
on('POST', '/projects/:p/nodes', (m, r) => {
  const u = need(EDIT); const b = proj(m[1]); const body = r.body as GraphNode;
  const prefix = body.kind === 'requirement' ? 'REQ-' : body.kind === 'question' ? 'Q-' : 'N-';
  const max = Math.max(0, ...b.nodes.filter((n) => n.id.startsWith(prefix)).map((n) => parseInt(n.id.slice(prefix.length), 10) || 0));
  const id = prefix + String(max + 1).padStart(prefix === 'Q-' ? 2 : 3, '0');
  const n: GraphNode = { id, projectId: b.project.id, kind: body.kind, title: body.title, data: body.data, status: 'draft', origin: 'human', confidence: body.confidence ?? 'high', assumption: body.assumption ?? !(body.citations?.length), citations: body.citations ?? [], humanEdited: true, stage: body.stage, createdAt: nowIso(), updatedAt: nowIso(), updatedBy: u.id, rev: 1 };
  b.nodes.push(n);
  const cap = (body.data as RequirementData)?.capabilityRef; if (cap) b.edges.push({ id: `e-${Date.now()}`, projectId: b.project.id, from: id, to: `CAP-${cap}`, type: 'derives' });
  return n;
});
on('DELETE', '/projects/:p/nodes/:id', (m) => { need(EDIT); const n = proj(m[1]).nodes.find((x) => x.id === m[2]); if (n) { n.status = 'retired'; n.rev += 1; } return undefined; });
on('GET', '/projects/:p/nodes/:id/history', (m) => { need(); const b = proj(m[1]); return db.history.get(`${b.project.id}:${m[2]}`) ?? []; });
on('GET', '/projects/:p/edges', (m) => { need(); return proj(m[1]).edges; });
on('POST', '/projects/:p/edges', (m, r) => { need(EDIT); const b = proj(m[1]); const e = { id: `e-${Date.now()}`, projectId: b.project.id, ...(r.body as Omit<GraphEdge, 'id' | 'projectId'>) }; b.edges.push(e); return e; });
on('DELETE', '/projects/:p/edges', (m, r) => { need(EDIT); const b = proj(m[1]); b.edges = b.edges.filter((e) => e.id !== r.query.get('id')); return undefined; });
on('GET', '/projects/:p/trace/:id', (m) => { need(); return trace(proj(m[1]), decodeURIComponent(m[2])); });
on('GET', '/projects/:p/coverage', (m) => { need(); const b = proj(m[1]); return live(b, 'capability').map((c) => { const reqs = b.edges.filter((e) => e.to === c.id && e.type === 'derives').length; return { capability: (c.data as { number: string }).number, title: c.title, requirements: reqs, withStories: 0, withTests: 0, withResults: 0 }; }); });
on('GET', '/projects/:p/proposals', (m) => { need(); const b = proj(m[1]); return db.proposals.filter((x) => x.projectId === b.project.id && x.state === 'open'); });
on('POST', '/projects/:p/proposals/:id/accept', (m) => { need(EDIT); const b = proj(m[1]); const pr = db.proposals.find((x) => x.id === m[2]); if (!pr) throw new ApiError('not-found', 'That proposal was already handled.', 404); const n = b.nodes.find((x) => x.id === pr.nodeId)!; n.data = clone(pr.proposed.data); n.title = pr.proposed.title; n.humanEdited = false; n.rev++; pr.state = 'accepted'; return n; });
on('POST', '/projects/:p/proposals/:id/dismiss', (m) => { need(EDIT); proj(m[1]); const pr = db.proposals.find((x) => x.id === m[2]); if (pr) pr.state = 'dismissed'; return pr; });
on('POST', '/projects/:p/questions/:id/answer', (m, r) => {
  const u = need(DECIDE); const b = proj(m[1]); const q = b.nodes.find((x) => x.id === m[2] && x.kind === 'question') as GraphNode<QuestionData> | undefined;
  if (!q) throw new ApiError('not-found', `There is no question ${m[2]}.`, 404);
  const body = (r.body ?? {}) as Partial<AnswerBody>;
  if (!body.answer?.trim()) throw new ApiError('invalid', 'Write the answer before saving it.', 400);
  q.data = { ...q.data, answer: body.answer.trim(), answeredBy: u.displayName, answeredAt: nowIso() };
  q.rev++; q.updatedAt = nowIso();
  return q;
});

on('GET', '/doc-types', () => DOC_TYPES);
on('GET', '/projects/:p/documents/:type', (m) => { need(); const b = proj(m[1]); if (m[2] === 'gap-analysis') return gapAnalysis(b); throw new ApiError('not-found', 'This document is not available in the mock data.', 404); });

on('GET', '/projects/:p/ripples', (m) => { need(); proj(m[1]); return []; });
on('GET', '/audit', () => { need(); return [{ id: 'a1', at: NOW, userId: 'u-reviewer', userName: 'Marcus Oyelaran', projectId: 'p-hefi', action: 'stage.approve', target: 'understand' }]; });

export async function mockFetch(r: MockRequest): Promise<unknown> {
  await wait(r.method === 'GET' ? 140 : 220);
  for (const [method, re, h] of routes) {
    if (method !== r.method) continue;
    const m = r.path.match(re);
    if (m) return clone(h(m, r));
  }
  throw new ApiError('not-found', `The mock server has no data for ${r.method} ${r.path} yet.`, 404);
}

// ---------- stages 4 to 6 (design, backlog, test cases) ----------
// localStorage['forge.mock.hv'] = 'design' | 'backlog' | 'tests' adds the Harborview design, backlog and
// test graph (fixtures.ts, hvdApply) and moves Harborview to that stage. Without it Harborview stays at
// the quality gate. The routes below are put first so they win over the generic ones above; each one
// keeps the generic behaviour for anything it does not handle.
import { hvdApply as hvdApplyFixture, HVD_FLAG as HVD_MOCK_FLAG, type HvdThrough as HvdMockThrough } from './fixtures.ts';
import type { CapabilityData as HvdCapData, BacklogData as HvdBacklogData } from '@shared/types.ts';

(() => {
  const f = localStorage.getItem(HVD_MOCK_FLAG);
  if (f !== 'design' && f !== 'backlog' && f !== 'tests') return;
  const hv = db.projects.find((p) => p.project.key === 'HEFI');
  if (hv) hvdApplyFixture(hv, f as HvdMockThrough);
})();

RUN_NOTES.design = ['Reading 26 approved requirements and the file layout', 'Drafting the capability map', 'Drafting components and interfaces', 'Drafting the data dictionary from the layout', 'Mapping legacy fields to the new layout', 'Drawing the future-state flows', 'Listing design risks and glossary terms', 'Checking every item cites a requirement or a sentence'];
RUN_NOTES.backlog = ['Planning one call per capability', 'Splitting File receipt into units of work', 'Splitting Validation into units of work', 'Splitting Loading into units of work', 'Splitting Acknowledgement into units of work', 'Writing acceptance criteria and estimates', 'Running the INVEST check on every story', 'Keeping human-edited stories and proposing diffs beside them'];
RUN_NOTES.tests = ['Batching 26 requirements in groups of 12', 'Writing positive and negative cases', 'Adding boundary cases at every stated limit', 'Adding non-functional cases', 'Building test records from the data dictionary', 'Deciding automation status by layer'];

const hvdNatural = (a: string, b: string) => {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] ?? -1) - (y[i] ?? -1); if (d) return d; }
  return 0;
};

/** Same algorithm as server/src/graph/coverage.ts; test results come from the fixture's lastStatus. */
function hvdCoverage(b: BuiltProject) {
  const liveNodes = b.nodes.filter((n) => n.status !== 'retired');
  const byId = new Map(liveNodes.map((n) => [n.id, n] as const));
  const caps = liveNodes.filter((n) => n.kind === 'capability').sort((a, c) => hvdNatural(String((a.data as HvdCapData).number), String((c.data as HvdCapData).number)));
  const capByNumber = new Map(caps.map((c) => [String((c.data as HvdCapData).number), c] as const));
  type Row = { capability: string; capabilityId?: string; title: string; requirements: number; withStories: number; withTests: number; executed: number; passed: number; failed: number; notRun: number; result: string; gaps: { noStory: string[]; noTest: string[]; notRun: string[]; failed: string[] }; items: unknown[] };
  const rows = new Map<string, Row>();
  const blank = (capability: string, title: string, capabilityId?: string): Row => ({ capability, ...(capabilityId ? { capabilityId } : {}), title, requirements: 0, withStories: 0, withTests: 0, executed: 0, passed: 0, failed: 0, notRun: 0, result: 'empty', gaps: { noStory: [], noTest: [], notRun: [], failed: [] }, items: [] });
  for (const c of caps) rows.set(c.id, blank(String((c.data as HvdCapData).number), c.title, c.id));
  const level = (id: string) => Number((byId.get(id)?.data as { level?: number } | undefined)?.level ?? 3);
  for (const req of liveNodes.filter((n) => n.kind === 'requirement') as GraphNode<RequirementData>[]) {
    let cap = req.data.capabilityRef ? capByNumber.get(String(req.data.capabilityRef)) : undefined;
    if (!cap) { const e = b.edges.find((x) => x.type === 'derives' && x.from === req.id && byId.get(x.to)?.kind === 'capability'); if (e) cap = byId.get(e.to); }
    const key = cap ? cap.id : '__unassigned__';
    if (!rows.has(key)) rows.set(key, blank('', 'Requirements without a capability'));
    const row = rows.get(key)!;
    const stories = b.edges.filter((e) => e.type === 'derives' && e.from === req.id && byId.get(e.to)?.kind === 'backlog' && level(e.to) >= 3).map((e) => e.to);
    const tests = b.edges.filter((e) => e.type === 'verifies' && e.to === req.id && byId.get(e.from)?.kind === 'test').map((e) => e.from);
    let executed = 0, passed = 0, failed = 0, notRun = 0;
    for (const t of tests) {
      const s = (byId.get(t)!.data as { lastStatus?: string }).lastStatus;
      if (s !== 'passed' && s !== 'failed' && s !== 'flaky') { notRun++; continue; }
      executed++; if (s === 'failed') failed++; else passed++;
    }
    const state = !tests.length ? 'no-tests' : failed ? 'failed' : passed === tests.length ? 'passed' : executed ? 'in-progress' : 'not-run';
    row.items.push({ reqId: req.id, title: req.title, priority: req.data.priority, stories, tests, executed, passed, failed, notRun, state });
    row.requirements++;
    if (stories.length) row.withStories++; else row.gaps.noStory.push(req.id);
    if (tests.length) row.withTests++; else row.gaps.noTest.push(req.id);
    if (executed) row.executed++;
    if (state === 'passed') row.passed++;
    if (state === 'failed') { row.failed++; row.gaps.failed.push(req.id); }
    if (state === 'not-run' || state === 'in-progress') { row.notRun++; row.gaps.notRun.push(req.id); }
  }
  for (const r of rows.values()) r.result = !r.requirements ? 'empty' : r.failed ? 'failed' : r.passed === r.requirements ? 'passed' : r.withTests === 0 ? 'no-tests' : r.executed ? 'in-progress' : 'not-run';
  const list = [...rows.entries()].sort((a, c) => (a[0] === '__unassigned__' ? 1 : c[0] === '__unassigned__' ? -1 : 0)).map(([, r]) => r);
  const totals = { requirements: 0, withStories: 0, withTests: 0, executed: 0, passed: 0, failed: 0, notRun: 0 };
  for (const r of list) for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] += r[k];
  return { rows: list, totals };
}

const hvdFind = (method: string, sample: string) => routes.find(([m, re]) => m === method && re.test(sample))?.[2];
const hvdGenericCreate = hvdFind('POST', '/projects/x/nodes');
const hvdGenericTrace = hvdFind('GET', '/projects/x/trace/y');
const hvdFirst = (method: string, pattern: string, h: Handler) => routes.unshift([method, new RegExp('^' + pattern.replace(/:(\w+)/g, '([^/]+)') + '$'), h]);

hvdFirst('GET', '/projects/:p/coverage', (m) => { need(); return hvdCoverage(proj(m[1])); });

// Real display ids (STO-031, TC-0041, CMP-11 ...) for the kinds the generic mock numbers as N-001.
hvdFirst('POST', '/projects/:p/nodes', (m, r) => {
  const body = (r.body ?? {}) as Partial<GraphNode> & { id?: string };
  const b = proj(m[1]);
  const lvl = (body.data as HvdBacklogData | undefined)?.level;
  const prefix: Record<string, [string, number]> = { test: ['TC-', 4], component: ['CMP-', 2], risk: ['RSK-', 2], term: ['TRM-', 2], interface: ['IF-', 2], 'data-element': ['DE-', 3], mapping: ['MAP-', 3], flow: ['FLW-', 2] };
  const p: [string, number] | undefined = body.kind === 'backlog' ? (lvl === 2 ? ['FEA-', 2] : lvl === 4 ? ['SUB-', 3] : lvl === 0 || lvl === 1 ? ['EPI-', 2] : ['STO-', 3]) : body.kind ? prefix[body.kind] : undefined;
  if (body.id && b.nodes.some((n) => n.id === body.id)) throw new ApiError('conflict', `An item called ${body.id} already exists in this project.`, 409);
  const n = hvdGenericCreate!(m, r) as GraphNode;
  if (body.id) n.id = body.id;
  else if (p) {
    const max = Math.max(0, ...b.nodes.filter((x) => x.id.startsWith(p[0])).map((x) => parseInt(x.id.slice(p[0].length), 10) || 0));
    n.id = p[0] + String(max + 1).padStart(p[1], '0');
  }
  return n;
});

// Design items reach their requirements through derives edges; the generic trace only knows the main kinds.
hvdFirst('GET', '/projects/:p/trace/:id', (m, r) => {
  need(); const b = proj(m[1]); const id = decodeURIComponent(m[2]);
  const node = b.nodes.find((n) => n.id === id);
  const direct = ['interface', 'data-element', 'mapping', 'flow', 'term'];
  if (!node || !direct.includes(node.kind)) return hvdGenericTrace!(m, r);
  const reqs = b.edges.filter((e) => e.to === id && e.type === 'derives').map((e) => b.nodes.find((n) => n.id === e.from)).filter(Boolean) as GraphNode[];
  const sids = [...new Set([...node.citations, ...reqs.flatMap((x) => x.citations)].map((c) => c.sentenceId))];
  const all = Object.values(b.sentences).flat();
  const sentences = sids.map((s) => all.find((x) => x.id === s)).filter(Boolean) as Sentence[];
  const caps = [...new Set(reqs.flatMap((x) => b.edges.filter((e) => e.from === x.id && e.type === 'derives' && e.to.startsWith('CAP-')).map((e) => e.to)))].map((c) => b.nodes.find((n) => n.id === c)).filter(Boolean) as GraphNode[];
  return { focus: id, upstream: [sids.map((s) => sentenceItem(b, s)).filter(Boolean) as TraceItem[], reqs.map(item)], downstream: [caps.map(item), [item(node)]], sentences } satisfies Trace;
});

// =============================================================================================
// Documents (stage 7), Plan (stage 8) and Governance. Appended block; every name starts with df/DF.
// Routes are put in front of the generic ones above (routes.unshift), because the router is
// first-match and the generic block already answers /doc-types, /documents/:type, /audit and
// /agent-cards with placeholders.
//   localStorage['forge.mock.stage7'] = '1'  -> Harborview is advanced to stage 7 (Documents awaiting
//   approval, Plan ready) with stories, components, risks and 13 drafted spec sections seeded.
// Without the flag Harborview stays at the quality gate, so Documents and Plan show the locked state.
// =============================================================================================
type DFMoscowT = import('@shared/types.ts').Moscow;
type DFSectionT = import('@shared/types.ts').SectionData;
type DFDocTypeT = import('@shared/types.ts').DocType;
type DFPlan = import('../screens/plan/types.ts').SprintPlan;
const dfOn = (method: string, pattern: string, h: Handler) => { routes.unshift([method, new RegExp('^' + pattern.replace(/:(\w+)/g, '([^/]+)') + '$'), h]); };
const dfDec = (s: string) => decodeURIComponent(s);
const dfFlag = () => localStorage.getItem('forge.mock.stage7') === '1';

interface DFEdit { block: DocBlock; by: string; at: string; baseGen: string }
interface DFSnap { meta: import('@shared/types.ts').DocSnapshot; model: DocModel; hash: string }
const dfState = {
  edits: new Map<string, Map<string, DFEdit>>(),           // `${projectId}:${type}` -> blockId -> edit
  snaps: new Map<string, DFSnap[]>(),                        // `${projectId}:${type}`
  audit: [] as import('@shared/types.ts').AuditEntry[],
  evalRuns: clone(DF_EVAL_RUNS) as (import('@shared/types.ts').EvalRun & { projectId?: string })[],
  stale: new Map<string, string[]>(),                        // `${projectId}:${type}` -> stale node ids
};
const dfKey = (b: BuiltProject, type: string) => `${b.project.id}:${type}`;
const dfName = (id: string) => db.users.find((u) => u.id === id)?.displayName ?? id;
function dfLog(u: User, b: BuiltProject | undefined, action: string, target?: string, detail?: string, extra: { model?: string; promptVersion?: string } = {}) {
  dfState.audit.unshift({ id: `a-${Date.now()}-${dfState.audit.length}`, at: nowIso(), userId: u.id, userName: u.displayName, projectId: b?.project.id, action, target, detail, ...extra });
}

// ---------- seeding Harborview to stage 7 ----------
function dfAdvance() {
  const b = db.projects.find((p) => p.project.key === 'HEFI');
  if (!b) return;
  const order: StageId[] = ['intake', 'understand', 'quality', 'design', 'backlog', 'tests'];
  order.forEach((s, i) => { b.stageStates[s] = 'approved'; b.approvals[s] ??= { by: i % 2 ? 'Marcus Oyelaran' : 'Priya Raman', at: dfAgo(60 * 24 * (6 - i)) }; });
  if ((b.stageStates.documents ?? 'locked') === 'locked') b.stageStates.documents = 'awaiting-approval';
  for (const s of ['plan', 'jira', 'automation', 'progress'] as StageId[]) if ((b.stageStates[s] ?? 'locked') === 'locked') b.stageStates[s] = 'ready';
  const has = (k: NodeKind) => b.nodes.some((n) => n.kind === k);
  const base = { projectId: b.project.id, createdAt: dfAgo(60 * 24 * 3), updatedAt: dfAgo(60 * 24 * 2), updatedBy: 'u-author', rev: 1, runId: 'run-0', status: 'approved' as const, origin: 'generated' as const, humanEdited: false };
  let e = 1000; const edge = (from: string, to: string, type: GraphEdge['type']) => b.edges.push({ id: `e-df-${++e}`, projectId: b.project.id, from, to, type });
  const reqOf = (id: string) => b.nodes.find((n) => n.id === id) as GraphNode<RequirementData> | undefined;
  if (!has('backlog')) {
    DF_HV_STORIES.forEach((s, i) => {
      const r = reqOf(s.req);
      const data: import('@shared/types.ts').BacklogData = { level: 3, description: `As Enrollment Operations, I want to ${s.title.charAt(0).toLowerCase()}${s.title.slice(1)}, so that eligibility is current by the start of the business day.`, acceptance: [{ given: 'a file from a participating group', when: 'the nightly cycle runs', then: 'the outcome is recorded against the file' }, { given: 'a record that breaks the rule', when: 'the file is processed', then: 'the record is reported with its reason code' }], workType: s.work, rank: i + 1, ...(s.points ? { estimate: { points: s.points, reasoning: 'Compared with similar file-processing stories on earlier intake projects.' } } : {}) };
      b.nodes.push({ ...base, id: s.id, kind: 'backlog', title: s.title, data, confidence: s.points ? 'medium' : 'low', assumption: !!r?.assumption, citations: r?.citations ?? [], stage: 'backlog' });
      edge(s.req, s.id, 'derives');
      for (const d of s.deps ?? []) edge(s.id, d, 'depends-on');
    });
  }
  if (!has('component')) {
    for (const c of DF_HV_COMPONENTS) {
      b.nodes.push({ ...base, id: c.id, kind: 'component', title: c.title, data: { type: c.type, description: `${c.title} for the Harborview intake.`, system: c.system, changeType: c.change, effortDays: c.days, owner: c.owner }, confidence: 'high', assumption: false, citations: [], stage: 'design' });
      for (const s of c.stories) edge(s, c.id, 'implements');
      for (const d of c.deps ?? []) edge(c.id, d, 'depends-on');
    }
  }
  if (!has('risk')) {
    for (const r of DF_HV_RISKS) {
      b.nodes.push({ ...base, id: r.id, kind: 'risk', title: r.title, data: r.data, confidence: 'medium', assumption: !!r.assumption, citations: [], stage: 'quality' });
      for (const q of r.reqs) edge(q, r.id, 'raises');
    }
  }
  if (!b.nodes.some((n) => n.kind === 'section' && (n.data as { docType?: string }).docType === 'tech-spec')) {
    DF_HV_SECTIONS.forEach((s, i) => {
      const body = s.body.map((x, k) => ({ ...x, id: x.key ?? `b${k + 1}` })) as DocBlock[];
      b.nodes.push({ ...base, id: s.id, kind: 'section', title: s.heading, data: { docType: 'tech-spec', sectionKey: s.heading.toLowerCase().replace(/[^a-z]+/g, '-'), heading: s.heading, order: i + 1, body, carried: s.carried, changeNote: s.changeNote }, confidence: 'medium', assumption: false, citations: [], stage: 'documents' });
      for (const r of s.reqs) edge(r, s.id, 'derives');
    });
  }
  // a stale document: the plan-code rule changed in the latest source version
  dfState.stale.set(dfKey(b, 'source-to-target'), ['REQ-009']);
  const r9 = reqOf('REQ-009'); if (r9 && !r9.staleReason) r9.staleReason = 'The plan-code sentence (S-17) changed in the latest version of the BRD: plans are now checked on the coverage start date.';
  // human edits on the tech spec, one of which now conflicts with the regenerated text
  const spec = dfGenerate(b, 'tech-spec');
  const m = new Map<string, DFEdit>();
  for (const ed of DF_HV_EDITS) {
    const id = `tech-spec:p:sec:${ed.section}:${ed.key}`;
    const gen = spec.blocks.find((x) => x.id === id);
    if (!gen || gen.t !== 'p') continue;
    const base0 = ed.generatedWhenEdited ? { ...gen, text: ed.generatedWhenEdited } : gen;
    m.set(id, { block: { ...gen, text: ed.text }, by: ed.by, at: dfAgo(ed.minutesAgo), baseGen: dfHash(base0) });
  }
  dfState.edits.set(dfKey(b, 'tech-spec'), m);
  // two saved versions of the tech spec and one of the RTM
  const v1 = clone(spec); dfMutate(v1, (blk) => {
    if (blk.id === 'tech-spec:p:sec:SEC-05:threshold' && blk.t === 'p') blk.text = DF_HV_EDITS[0].generatedWhenEdited!;
    if (blk.id === 'tech-spec:p:sec:SEC-07:b3' && blk.t === 'p') blk.text = 'The load finishes within 120 minutes for a file of 250,000 records. The source says only that the load should be fast; the 120-minute target is a working assumption until Q-04 is answered.';
  });
  v1.blocks = v1.blocks.filter((x) => !x.id.startsWith('tech-spec:p:sec:SEC-13:'));
  const v2 = clone(spec); dfMutate(v2, (blk) => { if (blk.id === 'tech-spec:p:sec:SEC-05:threshold' && blk.t === 'p') blk.text = DF_HV_EDITS[0].text; });
  const snap = (type: DFDocTypeT, version: number, model: DocModel, by: string, minutes: number, note: string): DFSnap => ({ meta: { id: `snap-${type}-${version}`, docType: type, version, createdAt: dfAgo(minutes), createdBy: by, note }, model: { ...model, version }, hash: dfHashBlocks(model.blocks) });
  dfState.snaps.set(dfKey(b, 'tech-spec'), [snap('tech-spec', 2, v2, 'u-admin', 1500, 'Reviewed by Dana Whitfield'), snap('tech-spec', 1, v1, 'u-author', 2400, 'First draft for review')]);
  const rtm = dfGenerate(b, 'rtm');
  dfState.snaps.set(dfKey(b, 'rtm'), [snap('rtm', 1, rtm, 'u-author', 300, 'Shared with the test team for the planning session')]);
  // the audit trail of how Harborview got here
  for (const [min, uid, action, target, detail, model, pv] of DF_HV_AUDIT) dfState.audit.push({ id: `a-hv-${min}`, at: dfAgo(min), userId: uid, userName: dfName(uid), projectId: b.project.id, action, target: target || undefined, detail, model, promptVersion: pv });
}
function dfSeedAudit() {
  const sm = db.projects.find((p) => p.project.key === 'SCSF');
  if (sm) for (const [min, uid, action, target, detail, model, pv] of [[60 * 24 * 40, 'u-admin', 'project.create', 'SCSF', 'Saltmarsh Claims Status Feed'], [60 * 24 * 30, 'u-admin', 'stage.run', 'documents', 'Built-in outline used; no template uploaded', 'claude-opus-5-5', 'techspec@1'], [60 * 26, 'u-reviewer', 'stage.approve', 'plan', 'Plan reviewed']] as [number, string, string, string, string, string?, string?][]) dfState.audit.push({ id: `a-sm-${min}`, at: dfAgo(min), userId: uid, userName: dfName(uid), projectId: sm.project.id, action, target, detail, model, promptVersion: pv });
  if (!dfFlag()) for (const [min, uid, action, target, detail, model, pv] of DF_HV_AUDIT.filter((x) => x[0] >= 6200)) dfState.audit.push({ id: `a-hv-${min}`, at: dfAgo(min), userId: uid, userName: dfName(uid), projectId: 'p-hefi', action, target: target || undefined, detail, model, promptVersion: pv });
  dfState.audit.sort((a, c) => c.at.localeCompare(a.at));
}

// ---------- hashing and helpers ----------
const dfStable = (v: unknown): string => Array.isArray(v) ? `[${v.map(dfStable).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v as object).filter((k) => (v as Record<string, unknown>)[k] !== undefined && !['edited', 'conflict', 'generated', 'editedBy', 'editedAt'].includes(k)).sort().map((k) => `${k}:${dfStable((v as Record<string, unknown>)[k])}`).join(',')}}` : JSON.stringify(v);
const dfHash = (b: DocBlock) => dfStable(b);
const dfHashBlocks = (bs: DocBlock[]) => dfStable(bs);
function dfMutate(m: DocModel, f: (b: DocBlock) => void) { for (const b of m.blocks) f(b); }
const dfPad = (n: number, w = 3) => String(n).padStart(w, '0');

/** A builder that makes server-style block ids: `<doc>:<t>:<key>`. */
function dfBuilder(type: DFDocTypeT) {
  const blocks: DocBlock[] = []; const ids = new Set<string>();
  const id = (t: string, key: string) => { let x = `${type}:${t}:${key}`; let n = 2; while (ids.has(x)) x = `${type}:${t}:${key}~${n++}`; ids.add(x); return x; };
  return {
    blocks,
    h(key: string, level: 1 | 2 | 3, text: string) { blocks.push({ id: id('h', key), t: 'h', level, text }); return this; },
    p(key: string, text: string, o: { refs?: string[]; assumption?: boolean } = {}) { blocks.push({ id: id('p', key), t: 'p', text, ...(o.refs?.length ? { refs: o.refs } : {}), ...(o.assumption ? { assumption: true } : {}) }); return this; },
    list(key: string, items: { text: string; refs?: string[]; assumption?: boolean }[], ordered = false) { blocks.push({ id: id('list', key), t: 'list', ordered, items }); return this; },
    table(key: string, columns: string[], rows: { cells: string[]; refs?: string[]; assumption?: boolean; tag?: string }[]) { blocks.push({ id: id('table', key), t: 'table', columns, rows }); return this; },
    mermaid(key: string, code: string, refs?: string[]) { blocks.push({ id: id('mermaid', key), t: 'mermaid', code, ...(refs ? { refs } : {}) }); return this; },
    callout(key: string, tone: 'question' | 'assumption' | 'risk' | 'info', text: string, refs?: string[]) { blocks.push({ id: id('callout', key), t: 'callout', tone, text, ...(refs ? { refs } : {}) }); return this; },
    raw(b: DocBlock) { ids.add(b.id); blocks.push(b); return this; },
  };
}
type DFB = ReturnType<typeof dfBuilder>;

const dfReqs = (b: BuiltProject) => live(b, 'requirement') as GraphNode<RequirementData>[];
const dfQs = (b: BuiltProject) => live(b, 'question') as GraphNode<QuestionData>[];
const dfOpenQs = (b: BuiltProject, reqIds: string[]) => dfQs(b).filter((q) => !q.data.answer && b.edges.some((e) => e.type === 'raises' && e.to === q.id && reqIds.includes(e.from)));
const dfStories = (b: BuiltProject) => live(b, 'backlog').filter((n) => (n.data as { level?: number }).level === 3) as GraphNode<import('@shared/types.ts').BacklogData>[];
const dfMoscow: Record<string, string> = { must: 'Must', should: 'Should', could: 'Could', wont: "Won't" };
const dfFmtDate = (iso: string) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

// ---------- the planner (a port of server/src/plan/planner.ts for the mock) ----------
const dfParse = (iso: string) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? ''); return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : new Date(Date.UTC(2027, 0, 4)); };
const dfIso = (d: Date) => d.toISOString().slice(0, 10);
const dfWeekend = (d: Date) => d.getUTCDay() === 0 || d.getUTCDay() === 6;
const dfAddDays = (d: Date, n: number) => { const x = new Date(d.getTime()); x.setUTCDate(x.getUTCDate() + n); return x; };
const dfNextWork = (d: Date) => { let x = d; while (dfWeekend(x)) x = dfAddDays(x, 1); return x; };
const dfAddWork = (d: Date, n: number) => { let x = dfNextWork(d); let left = n; while (left > 0) { x = dfAddDays(x, 1); if (!dfWeekend(x)) left--; } return x; };
function dfComputePlan(b: BuiltProject): DFPlan {
  const s = b.project.settings;
  const length = Math.max(1, Math.round(s.sprintLengthDays || 10)); const capacity = Math.max(1, s.teamCapacityPerSprint || 1); const velocity = Math.max(1, s.velocityAssumption || capacity);
  const all = dfStories(b); const ids = new Set(all.map((n) => n.id));
  const deps = new Map(all.map((n) => [n.id, b.edges.filter((e) => e.type === 'depends-on' && e.from === n.id && ids.has(e.to)).map((e) => e.to)] as const));
  const rank: Record<string, number> = { must: 0, should: 1, could: 2, wont: 3 };
  const prioOf = (id: string) => { const r = b.edges.filter((e) => e.type === 'derives' && e.to === id).map((e) => b.nodes.find((n) => n.id === e.from) as GraphNode<RequirementData> | undefined).filter((x) => x?.kind === 'requirement'); return (r.map((x) => x!.data.priority).sort((a, c) => rank[a] - rank[c])[0] ?? 'should') as DFMoscowT; };
  const bad = new Map<string, string>();
  for (const n of all) { const p = n.data.estimate?.points; if (!(p! > 0)) bad.set(n.id, 'It has no estimate. Estimate it in the Backlog stage to plan it.'); else if (p! > capacity) bad.set(n.id, `Its estimate of ${p} points is larger than the sprint capacity of ${capacity} points. Split it into smaller stories.`); }
  let changed = true; while (changed) { changed = false; for (const n of all) { if (bad.has(n.id)) continue; const d = (deps.get(n.id) ?? []).find((x) => bad.has(x)); if (d) { bad.set(n.id, `It depends on ${d}, which cannot be placed yet.`); changed = true; } } }
  const ok = all.filter((n) => !bad.has(n.id)); const prio = new Map(ok.map((n) => [n.id, prioOf(n.id)] as const));
  const indeg = new Map(ok.map((n) => [n.id, (deps.get(n.id) ?? []).length] as const)); const dependents = new Map<string, string[]>();
  for (const n of ok) for (const d of deps.get(n.id) ?? []) dependents.set(d, [...(dependents.get(d) ?? []), n.id]);
  const cmp = (a: string, c: string) => (rank[prio.get(a)!] - rank[prio.get(c)!]) || a.localeCompare(c);
  const ready = ok.filter((n) => indeg.get(n.id) === 0).map((n) => n.id).sort(cmp); const order: string[] = [];
  while (ready.length) { const id = ready.shift()!; order.push(id); for (const d of dependents.get(id) ?? []) { indeg.set(d, indeg.get(d)! - 1); if (indeg.get(d) === 0) { ready.push(d); ready.sort(cmp); } } }
  const loads: number[] = []; const sprintOf = new Map<string, number>(); const byId = new Map(all.map((n) => [n.id, n] as const));
  const placed = order.map((id, i) => { const n = byId.get(id)!; const pts = n.data.estimate!.points; let sp = Math.max(1, ...(deps.get(id) ?? []).map((d) => sprintOf.get(d) ?? 1)); while ((loads[sp - 1] ?? 0) + pts > capacity) sp++; loads[sp - 1] = (loads[sp - 1] ?? 0) + pts; sprintOf.set(id, sp); return { id, title: n.title, points: pts, priority: prio.get(id)!, sprint: sp, rank: i + 1, dependsOn: deps.get(id) ?? [], assumption: n.assumption }; });
  const first = dfNextWork(dfParse(s.sprintStartDate));
  const sprints = loads.map((_, i) => { const st = placed.filter((p) => p.sprint === i + 1); const pts = st.reduce((a, p) => a + p.points, 0); const start = dfAddWork(first, i * length); return { number: i + 1, name: `Sprint ${i + 1}`, start: dfIso(start), end: dfIso(dfAddWork(start, length - 1)), stories: st, points: pts, capacity, loadPct: Math.round((pts / capacity) * 100) }; });
  const milestones: DFPlan['release']['milestones'] = []; let buildComplete: string | undefined; let goLive: string | undefined;
  if (sprints.length) {
    buildComplete = sprints[sprints.length - 1].end; const phase = Math.max(5, length);
    const sitS = dfAddWork(dfParse(buildComplete), 1); const sitE = dfAddWork(sitS, phase - 1); const uatS = dfAddWork(sitE, 1); const uatE = dfAddWork(uatS, phase - 1); const cut = dfAddWork(uatE, 1);
    goLive = dfIso(cut);
    milestones.push(
      { key: 'build-complete', name: 'Build complete', start: sprints[0].start, end: buildComplete, description: `All ${placed.length} placed stories are done at the end of sprint ${sprints.length}.` },
      { key: 'sit', name: 'System integration testing', start: dfIso(sitS), end: dfIso(sitE), description: `End-to-end testing of the interfaces and loads, ${phase} working days.` },
      { key: 'uat', name: 'User acceptance testing', start: dfIso(uatS), end: dfIso(uatE), description: `Business users run the UAT scripts and sign off, ${phase} working days.` },
      { key: 'cutover', name: 'Cutover and go-live', start: goLive, end: goLive, description: 'Production deployment following the cutover and rollback plan.' },
      { key: 'hypercare', name: 'Hypercare', start: dfIso(dfAddWork(cut, 1)), end: dfIso(dfAddWork(cut, 10)), description: 'Close support for the first 10 working days after go-live.' },
    );
  }
  const dependencies: DFPlan['dependencies'] = [];
  for (const n of all) for (const d of deps.get(n.id) ?? []) dependencies.push({ from: n.id, fromTitle: n.title, to: d, toTitle: byId.get(d)!.title, kind: 'story' });
  for (const c of live(b, 'component')) for (const e of b.edges.filter((x) => x.type === 'depends-on' && x.from === c.id && x.to.startsWith('CMP-'))) dependencies.push({ from: c.id, fromTitle: c.title, to: e.to, toTitle: b.nodes.find((n) => n.id === e.to)?.title ?? e.to, kind: 'component' });
  const best = new Map<string, { pts: number; prev?: string }>();
  for (const id of order) { const own = byId.get(id)!.data.estimate!.points; let top: { pts: number; prev?: string } = { pts: own }; for (const d of deps.get(id) ?? []) { const x = best.get(d); if (x && x.pts + own > top.pts) top = { pts: x.pts + own, prev: d }; } best.set(id, top); }
  let end: string | undefined; for (const [id, x] of best) if (!end || x.pts > best.get(end)!.pts) end = id;
  const path: string[] = []; for (let cur = end; cur; cur = best.get(cur)!.prev) path.unshift(cur);
  const ps = path.map((id) => sprintOf.get(id)!);
  const total = all.reduce((a, n) => a + (n.data.estimate?.points ?? 0), 0); const placedPts = placed.reduce((a, p) => a + p.points, 0); const atV = Math.ceil(total / velocity);
  const assumptions = [`Each sprint is ${length} working days (Monday to Friday; public holidays are not modelled).`, `The team can take ${capacity} story points into a sprint; the plan packs sprints up to that capacity.`, `The velocity assumption is ${velocity} points per sprint, so the estimated backlog of ${total} points needs about ${atV} sprints at that pace.`, 'A story can share a sprint with a story it depends on only when it is sequenced after it (a lower rank number goes first).', 'Must-have work is sequenced before should-have and could-have work whenever dependencies allow.'];
  if (velocity < capacity) assumptions.push(`Capacity (${capacity}) is higher than the velocity assumption (${velocity}); sprints loaded above ${Math.round((velocity / capacity) * 100)}% carry delivery risk.`);
  if (sprints.length) assumptions.push(`System integration and user acceptance testing each take ${Math.max(5, length)} working days after the last sprint.`);
  return { projectId: b.project.id, settings: { sprintLengthDays: length, teamCapacityPerSprint: capacity, velocityAssumption: velocity, sprintStartDate: s.sprintStartDate }, sprints, unplaceable: all.filter((n) => bad.has(n.id)).map((n) => ({ id: n.id, title: n.title, reason: bad.get(n.id)! })), release: { milestones, sprintCount: sprints.length, buildComplete, goLive }, dependencies, criticalPath: { ids: path, points: path.length ? best.get(path[path.length - 1])!.pts : 0, sprintSpan: path.length ? Math.max(...ps) - Math.min(...ps) + 1 : 0 }, totals: { stories: all.length, placed: placed.length, points: total, placedPoints: placedPts, sprintsAtVelocity: atV }, assumptions, supportedSprintLengths: [2, 3, 5, 10, 15] };
}

// ---------- document renderers ----------
const DF_HV_ROLES = ['Product Owner', 'Delivery Manager', 'Integration Architect', 'Integration team', 'Ledgerline platform team', 'Enrollment Operations Lead', 'Test Lead'];
function dfGenerate(b: BuiltProject, type: DFDocTypeT): DocModel {
  const meta = DF_DOC_TYPES.find((m) => m.type === type)!;
  const B = dfBuilder(type); const name = b.project.name; const reqs = dfReqs(b);
  const reqRow = (r: GraphNode<RequirementData>) => ({ cells: [r.id, r.data.statement, dfMoscow[r.data.priority]], refs: [r.id], assumption: r.assumption });
  const hv = b.project.key === 'HEFI';
  const R = hv || !DF_HV_ONLY.has(type) ? DF_RENDER[type] : undefined;
  if (R) R(B, b, name, reqs);
  else {
    const want = DF_GENERIC[type] ?? { lead: meta.description, types: [] as string[] };
    B.p('purpose', `${want.lead.replace('{name}', name)}`);
    const rs = reqs.filter((r) => !want.types.length || want.types.includes(r.data.type));
    if (rs.length) { B.h('requirements', 1, want.heading ?? 'Requirements this document covers'); B.table('requirements', ['Requirement', 'Statement', 'Priority'], rs.map(reqRow)); }
    for (const [i, s] of (hv ? want.sections ?? [] : []).entries()) { B.h(`s${i}`, 1, s[0]); if (Array.isArray(s[1])) B.list(`s${i}`, s[1].map((t) => ({ text: t }))); else B.p(`s${i}`, s[1]); }
    const qs = dfOpenQs(b, rs.map((r) => r.id)); for (const q of qs.slice(0, 2)) B.callout(`q:${q.id}`, 'question', `${q.id}: ${q.data.question} (to ${q.data.addressedTo}).${q.data.blocking ? ' This question blocks the design.' : ''}`, [q.id]);
  }
  const title = type === 'raid' ? `${b.project.settings.raidLabel || 'RAID'} Log` : meta.title;
  return dfFinal({ type, title, projectId: b.project.id, version: 1, generatedAt: NOW, blocks: B.blocks, stale: false, staleRefs: [], stats: { cited: 0, assumptions: 0, edited: 0 } }, b);
}
function dfFinal(m: DocModel, b: BuiltProject): DocModel {
  let cited = 0, assumptions = 0, edited = 0;
  for (const x of m.blocks) {
    const refs = [...('refs' in x && x.refs ? x.refs : []), ...(x.t === 'list' ? x.items.flatMap((i) => i.refs ?? []) : []), ...(x.t === 'table' ? x.rows.flatMap((r) => r.refs ?? []) : [])];
    if (refs.length) cited++;
    if ((x as { edited?: boolean }).edited) edited++;
    if (x.t === 'p' && x.assumption) assumptions++;
    if (x.t === 'callout' && x.tone === 'assumption') assumptions++;
    if (x.t === 'list') assumptions += x.items.filter((i) => i.assumption).length;
    if (x.t === 'table') assumptions += x.rows.filter((r) => r.assumption).length;
  }
  const staleRefs = dfState.stale.get(dfKey(b, m.type)) ?? [];
  return { ...m, stale: staleRefs.length > 0, staleRefs, stats: { cited, assumptions, edited } };
}
/** The live document: generated, human edits overlaid (with conflicts), version from the snapshots. */
function dfServe(b: BuiltProject, type: DFDocTypeT): DocModel {
  if (type === 'gap-analysis') return gapAnalysis(b);
  const gen = dfGenerate(b, type);
  const edits = dfState.edits.get(dfKey(b, type));
  const blocks = gen.blocks.map((g) => {
    const ed = edits?.get(g.id); if (!ed) return g;
    const human = { ...clone(ed.block), id: g.id, edited: true, editedBy: ed.by, editedAt: ed.at } as DocBlock & Record<string, unknown>;
    if (dfHash(g) !== ed.baseGen) { human.conflict = true; human.generated = g; }
    return human as DocBlock;
  });
  const m = dfFinal({ ...gen, blocks }, b);
  const latest = dfState.snaps.get(dfKey(b, type))?.[0];
  return { ...m, version: latest ? (latest.hash === dfHashBlocks(m.blocks) ? latest.meta.version : latest.meta.version + 1) : 1 };
}

type DFRender = (B: DFB, b: BuiltProject, name: string, reqs: GraphNode<RequirementData>[]) => void;
/** Renderers whose content is written for Harborview; other projects get the generic, graph-only version. */
const DF_HV_ONLY = new Set<DFDocTypeT>(['data-dictionary', 'source-to-target', 'process-flows', 'raci', 'glossary', 'stakeholder-update']);
const DF_RENDER: Partial<Record<DFDocTypeT, DFRender>> = {
  'tech-spec': (B, b, name, reqs) => {
    const secs = live(b, 'section').filter((s) => (s.data as DFSectionT).docType === 'tech-spec').sort((x, y) => (x.data as DFSectionT).order - (y.data as DFSectionT).order) as GraphNode<DFSectionT>[];
    B.p('purpose', `This technical specification describes how ${name} is to be built: its scope, interfaces, file layout, validation, transformation, load, error handling and operation. Every statement traces to a requirement or design item in the project graph; items marked as assumptions need confirmation before build.`);
    if (!secs.length) {
      B.callout('outline-note', 'info', 'No specification sections have been drafted yet, so this document uses the built-in outline filled directly from the project graph. The Documents stage drafts narrative for each section.');
      const caps = live(b, 'capability');
      for (const c of caps) { const rs = reqs.filter((r) => r.data.capabilityRef === (c.data as { number: string }).number); B.h(`cap:${c.id}`, 1, c.title); B.p(`cap:${c.id}`, (c.data as { description: string }).description, { refs: [c.id] }); if (rs.length) B.list(`cap:${c.id}`, rs.map((r) => ({ text: `${r.id}: ${r.data.statement}`, refs: [r.id], assumption: r.assumption }))); }
      return;
    }
    const TAG = { carried: 'CARRIED', changed: 'CHANGED', new: 'NEW' } as const;
    const shown = new Set<string>();
    for (const s of secs) {
      B.h(`sec:${s.id}`, 1, `${s.data.heading} [${TAG[s.data.carried]}]`);
      for (const blk of s.data.body) {
        const key = `sec:${s.id}:${blk.id}`; const refs = (r?: string[]) => [...new Set([...(r ?? []), s.id])];
        if (blk.t === 'p') B.p(key, blk.text, { refs: refs(blk.refs), assumption: blk.assumption });
        else if (blk.t === 'list') B.list(key, blk.items.map((i) => ({ ...i, refs: refs(i.refs) })), blk.ordered);
        else if (blk.t === 'table') B.table(key, blk.columns, blk.rows.map((r) => ({ ...r, refs: refs(r.refs) })));
        else if (blk.t === 'mermaid') B.mermaid(key, blk.code, refs(blk.refs));
        else if (blk.t === 'callout') B.callout(key, blk.tone, blk.text, refs(blk.refs));
      }
      const reqIds = b.edges.filter((e) => e.type === 'derives' && e.to === s.id).map((e) => e.from);
      for (const q of dfOpenQs(b, reqIds).filter((q) => !shown.has(q.id))) { shown.add(q.id); B.callout(`sec:${s.id}:q:${q.id}`, 'question', `${q.id}: ${q.data.question} (to ${q.data.addressedTo}).${q.data.blocking ? ' This question blocks the design.' : ''}`, [q.id]); }
    }
    B.h('appendix-reqs', 1, 'Appendix A. Requirements covered');
    B.table('appendix-reqs', ['Requirement', 'Statement', 'Priority', 'Section'], reqs.map((r) => { const sec = secs.find((s) => b.edges.some((e) => e.type === 'derives' && e.from === r.id && e.to === s.id)); return { cells: [r.id, r.data.statement, dfMoscow[r.data.priority], sec ? sec.data.heading : 'Not yet placed'], refs: [r.id], assumption: r.assumption }; }));
  },
  rtm: (B, b, name, reqs) => {
    B.p('purpose', `Each requirement of ${name} traced forward to the stories that build it, the test cases that verify it and the latest result. A requirement with no test is a gap to close before user acceptance testing.`);
    let tc = 0;
    const rows = reqs.map((r) => {
      const st = b.edges.filter((e) => e.type === 'derives' && e.from === r.id && e.to.startsWith('STO-')).map((e) => e.to);
      const tests = b.edges.filter((e) => e.type === 'verifies' && e.to === r.id).map((e) => e.from);
      const planned = tests.length ? tests : [`TC-${dfPad(++tc, 4)}`, ...(r.data.priority === 'must' ? [`TC-${dfPad(++tc, 4)}`] : [])];
      const result = tests.length ? 'See test progress' : 'Not run yet';
      return { cells: [r.id, r.data.statement, dfMoscow[r.data.priority], st.join(', ') || 'None yet', planned.join(', '), result], refs: [r.id], assumption: r.assumption };
    });
    B.h('matrix', 1, 'Traceability matrix');
    B.table('matrix', ['Requirement', 'Statement', 'Priority', 'Stories', 'Test cases', 'Latest result'], rows);
    const none = rows.filter((r) => r.cells[3] === 'None yet');
    B.h('gaps', 1, 'Gaps');
    B.p('gaps', none.length ? `${none.length} requirements have no story yet: ${none.map((r) => r.cells[0]).join(', ')}.` : 'Every requirement has at least one story and one planned test case.');
  },
  'data-dictionary': (B, b, name) => {
    B.p('purpose', `Every data element in the ${name} inbound file, with its position, type, format and rule. Elements marked as personal data are scrubbed from logs and masked on reports.`);
    if (b.project.key !== 'HEFI') { B.callout('none', 'info', 'No data elements have been identified for this project yet. The Design stage produces them.'); return; }
    B.h('detail', 1, 'Detail record');
    B.table('detail', ['Element', 'Positions', 'Type', 'Length', 'Required', 'Format or values', 'Personal data', 'Rule'], [
      { cells: ['Subscriber identifier', '1-12', 'Alphanumeric', '12', 'Yes', 'Left-aligned, space-padded', 'Yes', 'Missing means reject (R01)'], refs: ['REQ-004', 'REQ-005'] },
      { cells: ['Member last name', '13-47', 'Text', '35', 'Yes', 'Letters, space, hyphen, apostrophe', 'Yes', 'Trimmed, upper-cased'], refs: ['REQ-004'] },
      { cells: ['Member first name', '48-72', 'Text', '25', 'No', 'Letters, space, hyphen', 'Yes', 'Trimmed'], refs: ['REQ-004'], assumption: true },
      { cells: ['Date of birth', '73-80', 'Date', '8', 'Yes', 'CCYYMMDD', 'Yes', 'Real calendar date (R02)'], refs: ['REQ-004', 'REQ-006'] },
      { cells: ['Relationship code', '81-82', 'Code', '2', 'Yes', '18 subscriber, 01 spouse, 19 child', 'No', 'Must be a listed value'], refs: ['REQ-004'], assumption: true },
      { cells: ['Plan code', '83-90', 'Alphanumeric', '8', 'Yes', 'For example GLD-200', 'No', 'Active on the coverage start date (R04)'], refs: ['REQ-009'] },
      { cells: ['Coverage start date', '91-98', 'Date', '8', 'Yes', 'CCYYMMDD', 'No', 'Real calendar date (R02)'], refs: ['REQ-006'] },
      { cells: ['Coverage end date', '99-106', 'Date', '8', 'No', 'CCYYMMDD or spaces', 'No', 'Not before the start date (R03)'], refs: ['REQ-007'] },
      { cells: ['Group identifier', '107-112', 'Numeric', '6', 'Yes', 'Six digits', 'No', 'Matches the file name'], refs: ['REQ-003'] },
      { cells: ['Maintenance type', '113-115', 'Code', '3', 'Yes', '021 add, 001 change, 024 terminate', 'No', 'Drives the load action'], refs: ['REQ-011'] },
    ]);
    B.h('trailer', 1, 'Trailer record');
    B.table('trailer', ['Element', 'Positions', 'Type', 'Length', 'Required', 'Format or values', 'Personal data', 'Rule'], [
      { cells: ['Record count', '1-9', 'Numeric', '9', 'Yes', 'Zero-padded', 'No', 'Equals the detail records in the file'], refs: ['REQ-021'] },
      { cells: ['File date', '10-17', 'Date', '8', 'Yes', 'CCYYMMDD', 'No', 'Equals the date in the file name'], refs: ['REQ-003'] },
    ]);
    B.callout('layout-note', 'assumption', 'Member first name, relationship code and maintenance type come from the file layout workbook, not from the BRD. They are marked as assumptions until the Integration Architect confirms the layout.', ['REQ-004']);
  },
  'source-to-target': (B, b, name) => {
    B.p('purpose', `Field-by-field mapping from the inbound eligibility file of ${name} to the Ledgerline member and coverage objects.`);
    B.h('member', 1, 'Member');
    B.table('member', ['Source field', 'Target field', 'Transformation', 'Change from today'], [
      { cells: ['Subscriber identifier', 'member.subscriberId', 'Copied as is', 'Unchanged'], refs: ['REQ-004'] },
      { cells: ['Member last name', 'member.lastName', 'Trimmed and upper-cased', 'Changed'], refs: ['REQ-004'], tag: 'changed' },
      { cells: ['Date of birth', 'member.birthDate', 'CCYYMMDD to ISO 8601', 'Unchanged'], refs: ['REQ-006'] },
    ]);
    B.h('coverage', 1, 'Coverage');
    B.table('coverage', ['Source field', 'Target field', 'Transformation', 'Change from today'], [
      { cells: ['Plan code', 'coverage.planId', 'Looked up in the plan table on the coverage start date', 'Changed'], refs: ['REQ-009'], tag: 'changed' },
      { cells: ['Coverage start date', 'coverage.start', 'CCYYMMDD to ISO 8601', 'Unchanged'], refs: ['REQ-006'] },
      { cells: ['Coverage end date', 'coverage.end', 'CCYYMMDD to ISO 8601; spaces leave the segment open', 'Unchanged'], refs: ['REQ-007'] },
      { cells: ['Maintenance type', 'coverage.action', '021 add, 001 replace segment, 024 terminate and keep history', 'New'], refs: ['REQ-011', 'REQ-012'], tag: 'new' },
    ]);
  },
  'process-flows': (B, b, name) => {
    B.p('purpose', `Future-state process flows for ${name}. New steps are marked new and changed steps changed; everything else works as it does today.`);
    B.h('flow-nightly', 1, 'FLW-01 Nightly file intake');
    B.mermaid('flow-nightly', 'flowchart TD\n  A(["File arrives on the gateway"]) --> B["Register the file"]\n  B --> C{"Name matches the pattern?"}\n  C -- "No" --> R["Reject the file and tell the group"]\n  C -- "Yes" --> D["Validate every record"]\n  D --> E{"More than 5 percent failed?"}\n  E -- "Yes" --> H["Hold the file and email Enrollment Operations"]\n  E -- "No" --> F["Load valid records into Ledgerline"]\n  F --> G["Send the acknowledgement"]\n  G --> Z(["Done"])', ['REQ-001', 'REQ-003', 'REQ-008', 'REQ-010', 'REQ-014']);
    B.table('flow-nightly', ['Step', 'Lane', 'What happens', 'Change'], [
      { cells: ['1', 'Gateway', 'The file arrives between 6:00 PM and 11:00 PM Eastern', 'Changed'], refs: ['REQ-002'], tag: 'changed' },
      { cells: ['2', 'Intake service', 'The file is registered and its name checked', 'New'], refs: ['REQ-003'], tag: 'new' },
      { cells: ['3', 'Intake service', 'Every record is validated; failures get a reason code', 'Changed'], refs: ['REQ-005'], tag: 'changed' },
      { cells: ['4', 'Intake service', 'Above 5 percent failures the file is held', 'New'], refs: ['REQ-008'], tag: 'new' },
      { cells: ['5', 'Ledgerline', 'Valid records are loaded the same night', 'Unchanged'], refs: ['REQ-010'] },
      { cells: ['6', 'Intake service', 'The acknowledgement goes back within 1 business day', 'New'], refs: ['REQ-014'], tag: 'new' },
    ]);
    B.h('flow-held', 1, 'FLW-02 Held file review');
    B.mermaid('flow-held', 'flowchart LR\n  A(["Held-file email"]) --> B["Duty analyst opens the held file"]\n  B --> C{"Release or reject?"}\n  C -- "Release" --> D["Validate again and load next cycle"]\n  C -- "Reject" --> E["Tell the group with the reasons"]\n  B -. "after 2 business days" .-> F["Escalate to the Enrollment Operations Lead"]', ['REQ-017', 'REQ-018']);
    B.p('flow-held', 'Escalation after 2 business days is an assumption: the source does not say what happens to a held file that is still unresolved.', { refs: ['REQ-018'], assumption: true });
  },
  'dependency-map': (B, b) => {
    const plan = dfComputePlan(b);
    B.p('purpose', 'Story and component dependencies, with the critical path: the heaviest chain of dependent stories, which sets the shortest possible build.');
    const story = plan.dependencies.filter((d) => d.kind === 'story');
    if (story.length) {
      const crit = new Set(plan.criticalPath.ids);
      const lines = ['flowchart LR', ...story.map((d) => `  ${d.to.replace('-', '')}["${d.to}"] --> ${d.from.replace('-', '')}["${d.from}"]`), ...[...crit].map((id) => `  class ${id.replace('-', '')} crit`), '  classDef crit stroke-width:3px'];
      B.h('diagram', 1, 'Dependency diagram');
      B.mermaid('diagram', lines.join('\n'), plan.criticalPath.ids);
    }
    B.h('critical', 1, 'Critical path');
    B.p('critical', plan.criticalPath.ids.length ? `${plan.criticalPath.ids.join(' → ')}: ${plan.criticalPath.points} points across ${plan.criticalPath.sprintSpan} sprints. Any slip on these stories moves the build-complete date.` : 'There are no dependencies between stories, so there is no critical path.', { refs: plan.criticalPath.ids });
    B.h('list', 1, 'Dependencies');
    B.table('list', ['Item', 'Depends on', 'Kind'], plan.dependencies.map((d) => ({ cells: [`${d.from} ${d.fromTitle}`, `${d.to} ${d.toTitle}`, d.kind], refs: [d.from] })));
  },
  'sprint-plan': (B, b) => {
    const plan = dfComputePlan(b);
    B.p('purpose', `${plan.totals.placed} of ${plan.totals.stories} stories are placed in ${plan.sprints.length} sprints of ${plan.settings.sprintLengthDays} working days, packed up to ${plan.settings.teamCapacityPerSprint} points each in dependency and priority order.`);
    for (const s of plan.sprints) { B.h(`sprint-${s.number}`, 1, `${s.name}: ${dfFmtDate(s.start)} to ${dfFmtDate(s.end)}`); B.table(`sprint-${s.number}`, ['Rank', 'Story', 'Points', 'Priority', 'Depends on'], s.stories.map((x) => ({ cells: [String(x.rank), `${x.id} ${x.title}`, String(x.points), dfMoscow[x.priority], x.dependsOn.join(', ') || 'None'], refs: [x.id], assumption: x.assumption }))); B.p(`sprint-${s.number}-load`, `${s.points} of ${s.capacity} points (${s.loadPct} percent of capacity).`); }
    if (plan.unplaceable.length) { B.h('unplaced', 1, 'Not placed'); B.table('unplaced', ['Story', 'Why it is not placed'], plan.unplaceable.map((u) => ({ cells: [`${u.id} ${u.title}`, u.reason], refs: [u.id] }))); }
  },
  'release-plan': (B, b) => {
    const plan = dfComputePlan(b);
    B.p('purpose', plan.release.goLive ? `Go-live is planned for ${dfFmtDate(plan.release.goLive)}, after ${plan.release.sprintCount} build sprints, system integration testing and user acceptance testing.` : 'No stories are placed in sprints yet, so there is no release date.');
    B.h('milestones', 1, 'Milestones');
    B.table('milestones', ['Milestone', 'Start', 'End', 'What it means'], plan.release.milestones.map((m) => ({ cells: [m.name, dfFmtDate(m.start), dfFmtDate(m.end), m.description] })));
    B.h('assumptions', 1, 'Planning assumptions');
    B.list('assumptions', plan.assumptions.map((t) => ({ text: t })));
  },
  raid: (B, b) => {
    const label = b.project.settings.raidLabel || 'RAID';
    const rs = live(b, 'risk') as GraphNode<import('@shared/types.ts').RiskData>[];
    B.p('purpose', `The ${label} log: risks, assumptions, issues and dependencies, each with an owner and a mitigation. Assumptions stay amber until the person named confirms them.`);
    for (const t of ['risk', 'assumption', 'issue', 'dependency'] as const) {
      const list = rs.filter((r) => r.data.raidType === t); if (!list.length) continue;
      B.h(t, 1, { risk: 'Risks', assumption: 'Assumptions', issue: 'Issues', dependency: 'Dependencies' }[t]);
      B.table(t, ['ID', 'Description', 'Probability', 'Impact', 'Owner', 'Mitigation'], list.map((r) => ({ cells: [r.id, r.data.description, r.data.probability, r.data.impact, r.data.owner, r.data.mitigation], refs: [r.id], assumption: r.assumption || t === 'assumption' })));
    }
    if (!rs.length) B.callout('none', 'info', `No ${label} items have been raised yet. The quality gate and design stages raise them.`);
  },
  raci: (B, b, name) => {
    B.p('purpose', `Who is responsible (R), accountable (A), consulted (C) and informed (I) for each area of ${name}. Each row has exactly one A.`);
    const areas: [string, string[]][] = [
      ['Requirements and scope', ['A', 'C', 'C', 'I', 'I', 'R', 'I']], ['Solution design', ['C', 'I', 'A', 'R', 'C', 'I', 'C']], ['File receipt and validation build', ['I', 'I', 'C', 'A', 'I', 'C', 'C']],
      ['Ledgerline load', ['I', 'I', 'C', 'R', 'A', 'I', 'C']], ['Held-file procedure', ['C', 'I', 'I', 'C', 'I', 'A', 'C']], ['Plan table refresh', ['C', 'A', 'I', 'I', 'R', 'C', 'I']],
      ['System integration testing', ['I', 'C', 'C', 'R', 'R', 'I', 'A']], ['User acceptance testing', ['A', 'C', 'I', 'C', 'I', 'R', 'R']], ['Cutover and hypercare', ['C', 'A', 'C', 'R', 'R', 'C', 'C']],
    ];
    B.h('matrix', 1, 'RACI matrix');
    B.table('matrix', ['Area of work', ...DF_HV_ROLES], areas.map(([a, v]) => ({ cells: [a, ...v], ...(a === 'Plan table refresh' ? { assumption: true, refs: ['RSK-05'] } : {}) })));
    B.callout('owner', 'assumption', 'The plan table refresh is assigned to the Delivery Manager until someone owns it; it is open issue RSK-05.', ['RSK-05']);
  },
  'dor-dod': (B, b, name) => {
    B.p('purpose', `The checklists every ${name} story passes before it enters a sprint (ready) and before it is called done.`);
    B.h('ready', 1, 'Definition of Ready');
    B.list('ready', ['The story names the requirement it comes from and cites it.', 'It has at least two given/when/then acceptance criteria.', 'It is estimated and fits inside one sprint.', 'Its dependencies are done or planned in an earlier slot of the same sprint.', 'Open questions that block it are answered or accepted as assumptions.', 'Test data for it is described, including a record that should be rejected.'].map((text) => ({ text })), true);
    B.h('done', 1, 'Definition of Done');
    B.list('done', ['Code is reviewed and merged, and the build is green.', 'Every acceptance criterion has a passing test, automated where the test case says it can be.', 'Negative and boundary tests for the story pass.', 'No personal data appears in logs written by the change.', 'The runbook and the technical specification are updated where the story changes them.', 'The product owner has seen it working in the test environment.'].map((text) => ({ text })), true);
  },
  ceremonies: (B, b, name) => {
    const L = Math.max(1, Math.round(b.project.settings.sprintLengthDays || 10)); const compressed = L <= 3; const f = L / 20;
    const dur = (min: number) => { const m = Math.max(15, Math.round(min / 15) * 15); const h = Math.floor(m / 60); const r = m % 60; return !h ? `${r} minutes` : r ? `${h} ${h === 1 ? 'hour' : 'hours'} ${r} minutes` : `${h} ${h === 1 ? 'hour' : 'hours'}`; };
    B.p('purpose', `This document sets the Scrum events for ${name}: when each one happens in a ${L}-working-day sprint, how long it lasts and what it covers. ${compressed ? 'Because the sprints are very short, the events are compressed and the review and retrospective are combined.' : 'Timeboxes are scaled from the Scrum Guide maximums for a one-month sprint in proportion to the sprint length.'}`);
    const who = b.project.key === 'HEFI' ? 'Scrum team, product owner and representatives of Enrollment Operations and Member Services' : 'Scrum team, product owner and business stakeholders';
    const cs: [string, string, string, string, string[]][] = compressed ? [
      ['Sprint planning', 'Day 1, first thing', L === 2 ? '30 minutes' : '45 minutes', 'Scrum team and product owner', ['Confirm the sprint goal in one sentence.', 'Pull the top-ranked ready stories up to capacity.', 'Agree the first task for each story; detailed tasking happens during the sprint.']],
      ['Daily Scrum', L === 2 ? 'Day 2, start of day' : 'Days 2 and 3, start of day', '10 minutes', 'Scrum team', ['Progress towards the sprint goal.', 'Impediments, with an owner for each.']],
      ['Backlog refinement', L === 2 ? 'Day 1, afternoon' : 'Day 2, afternoon', '30 minutes', 'Product owner and two team members', ["Check the next sprint's stories against the Definition of Ready.", 'Estimate any unestimated stories.', 'Raise open questions with the named roles.']],
      ['Combined review and retrospective', `Day ${L}, end of day`, L === 2 ? '45 minutes' : '1 hour', who, ['Demonstrate the completed stories against their acceptance criteria (about two thirds of the time).', 'Stakeholders leave; the team names one thing to keep and one thing to change.', 'Add the change to the next sprint plan.']],
    ] : [
      ['Sprint planning', 'Day 1, morning', dur(480 * f), 'Scrum team and product owner', ['Why: agree the sprint goal.', 'What: select ready stories up to capacity, in rank order.', 'How: break each story into tasks and confirm dependencies.', 'Confirm the plan fits the velocity assumption.']],
      ['Daily Scrum', 'Every day, same time', '15 minutes', 'Scrum team', ['Progress towards the sprint goal since yesterday.', 'Plan for today.', 'Impediments, each with an owner.']],
      ['Backlog refinement', L >= 10 ? 'Mid-sprint, plus a short session in the second half' : 'Mid-sprint', `${dur((60 * L) / 5 / (L >= 10 ? 2 : 1))}${L >= 10 ? ' per session' : ''}`, 'Product owner and Scrum team', ['Review stories for the next two sprints against the Definition of Ready.', 'Split stories larger than a sprint.', 'Estimate new stories.', 'Chase open questions with the named roles.']],
      ['Sprint review', `Day ${L}, morning`, dur(240 * f), who, ['Restate the sprint goal.', 'Demonstrate completed stories against their acceptance criteria.', 'Collect feedback and adjust the backlog.', 'Review the release plan and test progress.']],
      ['Sprint retrospective', `Day ${L}, afternoon`, dur(180 * f), 'Scrum team', ['What went well.', 'What to change.', 'Agree one or two improvements and put them in the next sprint.']],
    ];
    B.h('cadence', 1, 'Cadence');
    B.table('cadence', ['Event', 'When', 'Timebox', 'Who attends'], cs.map((c) => ({ cells: [c[0], c[1], c[2], c[3]] })));
    B.h('agendas', 1, 'Agendas');
    for (const c of cs) { const k = c[0].toLowerCase().replace(/[^a-z]+/g, '-'); B.h(`agenda:${k}`, 2, `${c[0]} (${c[2]})`); B.list(`agenda:${k}`, c[4].map((text) => ({ text })), true); }
  },
  'status-report': (B, b, name) => {
    const st = stageStatuses(b); const qs = dfQs(b).filter((q) => !q.data.answer); const blocking = qs.filter((q) => q.data.blocking);
    const risks = (live(b, 'risk') as GraphNode<import('@shared/types.ts').RiskData>[]).filter((r) => r.data.raidType === 'risk' || r.data.raidType === 'issue');
    const plan = dfComputePlan(b);
    const approved = st.filter((s) => s.state === 'approved').length;
    B.p('purpose', `Status of ${name} on ${dfFmtDate(NOW.slice(0, 10))}. ${approved} of 11 stages are approved; ${blocking.length ? `${blocking.length} blocking questions are still open.` : 'no blocking questions are open.'}`);
    B.h('overall', 1, 'Overall');
    B.table('overall', ['Area', 'Status', 'Comment'], [
      { cells: ['Scope', 'Green', `${dfReqs(b).length} requirements approved; ${dfReqs(b).filter((r) => r.assumption).length} rest on assumptions.`] },
      { cells: ['Schedule', plan.release.goLive ? 'Amber' : 'Grey', plan.release.goLive ? `Go-live ${dfFmtDate(plan.release.goLive)}; ${plan.unplaceable.length} stories not yet placed.` : 'No plan yet.'] },
      { cells: ['Risks', risks.some((r) => r.data.impact === 'high') ? 'Amber' : 'Green', `${risks.length} open risks and issues, ${risks.filter((r) => r.data.impact === 'high').length} with high impact.`], refs: risks.map((r) => r.id) },
      { cells: ['Questions', blocking.length ? 'Amber' : 'Green', `${qs.length} open questions, ${blocking.length} blocking.`], refs: qs.map((q) => q.id) },
    ]);
    B.h('stages', 1, 'Stages');
    B.table('stages', ['Stage', 'State', 'Approved by'], st.map((s) => ({ cells: [`${s.n}. ${s.label}`, s.state.replace('-', ' '), s.approvedBy ?? ''] })));
    if (qs.length) { B.h('questions', 1, 'Questions waiting for an answer'); for (const q of qs) B.callout(`q:${q.id}`, 'question', `${q.id}: ${q.data.question} (to ${q.data.addressedTo}).${q.data.blocking ? ' Blocking.' : ''}`, [q.id]); }
    B.h('next', 1, 'Next steps');
    const firstQ = blocking[0];
    B.list('next', [{ text: 'Sign off the technical specification and the RTM.' }, ...(firstQ ? [{ text: `Get an answer to ${firstQ.id} from the ${firstQ.data.addressedTo}; it blocks the design.`, refs: [firstQ.id] }] : []), { text: plan.sprints[0] ? `Start sprint 1 on ${dfFmtDate(plan.sprints[0].start)}.` : 'Plan the first sprint.' }]);
  },
  'stakeholder-update': (B, b, name) => {
    const plan = dfComputePlan(b);
    B.p('purpose', `${name} is on track to replace the manual review of employer eligibility files with a nightly automated intake. The requirements, design, backlog and tests are approved, and the technical specification is in review.`);
    B.h('done', 1, 'What is done');
    B.list('done', [{ text: 'Every requirement in the BRD is captured and traced to the sentence that states it.' }, { text: 'The design, backlog and test cases are approved.' }, { text: 'A delivery plan is drafted' + (plan.release.goLive ? `, with go-live on ${dfFmtDate(plan.release.goLive)}.` : '.') }]);
    B.h('decisions', 1, 'Decisions we need from you');
    B.list('decisions', dfQs(b).filter((q) => !q.data.answer && q.data.blocking).map((q) => ({ text: `${q.data.addressedTo}: ${q.data.question}`, refs: [q.id] })));
    B.h('risk', 1, 'The main risk');
    B.p('risk', 'The largest group files have not been loaded at full size before. A volume test is planned in sprint 3; if it shows the load cannot finish overnight, go-live may move.', { refs: ['RSK-02'] });
  },
  'open-questions': (B, b, name) => {
    const qs = dfQs(b);
    B.p('purpose', `Questions for ${name} that the source documents do not answer, grouped by the role that can answer them.`);
    for (const role of [...new Set(qs.map((q) => q.data.addressedTo))]) { const list = qs.filter((q) => q.data.addressedTo === role); B.h(`role:${role}`, 1, role); B.table(`role:${role}`, ['Question', 'Why it matters', 'Blocking', 'Answer'], list.map((q) => ({ cells: [`${q.id} ${q.data.question}`, q.data.why, q.data.blocking ? 'Yes' : 'No', q.data.answer ?? 'Open'], refs: [q.id], assumption: !q.data.answer && q.data.blocking }))); }
  },
  glossary: (B, b, name) => {
    B.p('purpose', `Terms used across ${name}, with their meaning in this project.`);
    B.table('terms', ['Term', 'Definition', 'Also called'], [
      { cells: ['Eligibility file', 'The full list of covered members a group sends each business day', 'HVEF file'], refs: ['REQ-001'] },
      { cells: ['Employer group', 'An employer whose members are covered through Tidewater Benefit Partners', 'Group'], refs: ['REQ-001'] },
      { cells: ['Held file', 'A file in which more than 5 percent of records failed, waiting for a person to release or reject it', ''], refs: ['REQ-008'] },
      { cells: ['Acknowledgement', 'The file returned to a group with accepted, rejected and held counts', 'Ack, 999 file'], refs: ['REQ-014'] },
      { cells: ['Coverage segment', 'One period of coverage for a member on one plan', ''], refs: ['REQ-011'] },
      { cells: ['Expedited schedule', 'Groups whose acknowledgement is due within 4 hours; membership is not yet defined', ''], refs: ['REQ-016'], assumption: true },
      { cells: ['Plan table', 'The list of plans in Ledgerline with their active dates', ''], refs: ['REQ-009'] },
    ]);
  },
};
const DF_GENERIC: Partial<Record<DFDocTypeT, { lead: string; types: string[]; heading?: string; sections?: [string, string | string[]][] }>> = {
  nfr: { lead: 'The quality requirements of {name} and how each one will be verified before go-live.', types: ['non-functional', 'constraint'], heading: 'Requirements and how they are verified', sections: [['Verification', ['Volume: a 250,000-record file is loaded in the test environment and timed.', 'Security: an access review confirms only the integration support role can open raw files.', 'Encryption: the storage configuration is inspected and a file is read back from disk.']]] },
  'security-privacy': { lead: 'Personal data in {name}, where it flows and the controls that protect it. The model and the interface only ever see scrubbed text.', types: ['non-functional'], sections: [['Personal data elements', ['Subscriber identifier', 'Member name', 'Date of birth']], ['Controls', ['Encryption at rest for every eligibility file.', 'Raw files readable only by the integration support role.', 'No personal data in application logs.']]] },
  hld: { lead: 'The systems, capabilities and main flow of {name} at a level for architects and leads.', types: ['functional', 'interface'], heading: 'Functional scope' },
  lld: { lead: 'The components of {name}, grouped by system, with what each one is responsible for.', types: ['functional', 'business-rule'], heading: 'Behaviour the components implement' },
  icd: { lead: 'One section per interface of {name}: parties, protocol, format, schedule, volumes, security and error handling.', types: ['interface', 'data-element'], heading: 'Interface requirements' },
  'component-inventory': { lead: 'Every component of {name} to build, change, reuse or retire.', types: ['functional'], sections: [['Components', ['CMP-01 File receipt watcher: new code, 4 days.', 'CMP-02 Record validator: new code, 6 days.', 'CMP-03 Ledgerline loader: changed interface, 8 days.', 'CMP-04 Acknowledgement builder: new code, 5 days.', 'CMP-05 Held-file queue procedure: new business process, 3 days.', 'CMP-06 Raw file access role: changed access, 1 day.']]] },
  wbs: { lead: 'The work of {name} broken down by capability, including configuration, process, training and access work.', types: [], heading: 'Work items by requirement' },
  'test-strategy': { lead: 'How {name} will be tested: levels, types, environments, data, automation and exit criteria.', types: ['must'], sections: [['Levels', ['Unit tests on the validator rules.', 'File-based integration tests with synthetic files.', 'System integration testing against the Ledgerline test environment.', 'User acceptance testing by Enrollment Operations.']], ['Exit criteria', 'At least 95 percent of planned tests executed and 95 percent of those passed, no open critical defects and no more than 2 open high defects.']] },
  'test-plan': { lead: 'Every test case for {name} with its steps, data, expected result, priority and automation status.', types: ['functional', 'business-rule', 'error-handling'], heading: 'Requirements under test' },
  'uat-plan': { lead: 'User acceptance scripts for the business testers of {name}, with sign-off columns.', types: ['functional'], heading: 'Behaviour to accept' },
  runbook: { lead: 'How to run, monitor and recover {name} day to day.', types: ['error-handling'], sections: [['Daily checks', ['By 11:15 PM Eastern: every expected group has a file or an alert.', 'By 6:45 AM Eastern: the intake summary is published.', 'Hourly: no held file is older than 2 business days.']], ['Restart', 'A load that stops is restarted from the first batch not yet committed; nothing is loaded twice.']] },
  'cutover-rollback': { lead: 'The ordered steps to take {name} live, and the steps to back out if go-live fails.', types: [], sections: [['Cutover', ['Freeze the old intake job after the last nightly cycle.', 'Deploy the intake service and switch the gateway route.', 'Process one group\'s file and compare the result with the old job.', 'Open the route for all groups.']], ['Rollback', ['Switch the gateway route back to the old job.', 'Re-send any file received since cutover.', 'Tell Enrollment Operations and the groups affected.']]] },
  'release-notes': { lead: 'What is new and changed in the first release of {name}, known limitations and open items.', types: ['functional'], heading: 'New in this release' },
  'training-change': { lead: 'Who is affected by {name}, what they need to learn and how they will be supported.', types: [], sections: [['Who is affected', ['Enrollment Operations: the held-file queue is new.', 'Member Services: the summary report moves to 7:00 AM.', 'Integration support: raw file access is now restricted to their role.']], ['Training', 'A one-hour walkthrough of the held-file procedure for Enrollment Operations two weeks before go-live, repeated during hypercare.']] },
};
// the test strategy filter above uses priority, not type
DF_GENERIC['test-strategy']!.types = [];

// ---------- run once at load ----------
if (dfFlag()) dfAdvance();
dfSeedAudit();

// ---------- routes ----------
dfOn('GET', '/doc-types', () => DF_DOC_TYPES);
dfOn('GET', '/agent-cards', () => DF_AGENT_CARDS);
dfOn('GET', '/projects/:p/documents', (m) => {
  need(); const b = proj(m[1]);
  return DF_DOC_TYPES.map((meta) => { const d = dfServe(b, meta.type); return { ...meta, title: d.title, version: d.version, stale: d.stale, staleRefs: d.staleRefs, stats: d.stats, conflicts: d.blocks.filter((x) => (x as { conflict?: boolean }).conflict).length }; });
});
dfOn('GET', '/projects/:p/documents/:type', (m) => {
  need(); const b = proj(m[1]); const type = m[2] as DFDocTypeT;
  if (!DF_DOC_TYPES.some((d) => d.type === type)) throw new ApiError('not-found', `There is no document type called "${type}".`, 404);
  return dfServe(b, type);
});
dfOn('PUT', '/projects/:p/documents/:type/blocks/:block', (m, r) => {
  const u = need(EDIT); const b = proj(m[1]); const type = m[2] as DFDocTypeT; const id = dfDec(m[3]);
  const gen = dfGenerate(b, type).blocks.find((x) => x.id === id);
  if (!gen) throw new ApiError('not-found', `The block ${id} is not in the current ${type} document. It may have been removed when the graph changed.`, 404);
  const body = r.body as DocBlock;
  if (body.t && body.t !== gen.t) throw new ApiError('invalid', `This block is a ${gen.t} block and cannot be changed into a ${body.t} block.`, 400);
  const { edited: _e, conflict: _c, generated: _g, editedBy: _b, editedAt: _a, ...block } = body as DocBlock & Record<string, unknown>;
  const k = dfKey(b, type); const map = dfState.edits.get(k) ?? new Map(); dfState.edits.set(k, map);
  map.set(id, { block: { ...(block as DocBlock), id }, by: u.id, at: nowIso(), baseGen: dfHash(gen) });
  dfLog(u, b, 'document.edit', `${type}:${id}`);
  return dfServe(b, type);
});
dfOn('DELETE', '/projects/:p/documents/:type/blocks/:block', (m) => {
  const u = need(EDIT); const b = proj(m[1]); const type = m[2] as DFDocTypeT; const id = dfDec(m[3]);
  if (!dfState.edits.get(dfKey(b, type))?.delete(id)) throw new ApiError('not-found', `Block ${id} has no edit to revert.`, 404);
  dfLog(u, b, 'document.revert', `${type}:${id}`);
  return dfServe(b, type);
});
dfOn('GET', '/projects/:p/documents/:type/conflicts', (m) => {
  need(); const b = proj(m[1]); const type = m[2] as DFDocTypeT;
  return dfServe(b, type).blocks.filter((x) => (x as { conflict?: boolean }).conflict).map((x) => { const { generated, conflict: _c, edited: _e, editedBy, editedAt, ...human } = x as DocBlock & { generated: DocBlock; editedBy: string; editedAt: string; conflict?: boolean; edited?: boolean }; return { blockId: x.id, human, generated, editedBy, editedAt }; });
});
dfOn('POST', '/projects/:p/documents/:type/conflicts/:block/:action', (m) => {
  const u = need(EDIT); const b = proj(m[1]); const type = m[2] as DFDocTypeT; const id = dfDec(m[3]); const action = m[4];
  const map = dfState.edits.get(dfKey(b, type)); const ed = map?.get(id); const gen = dfGenerate(b, type).blocks.find((x) => x.id === id);
  if (!ed || !gen) throw new ApiError('not-found', `There is no edit on block ${id} to resolve.`, 404);
  if (ed.baseGen === dfHash(gen)) throw new ApiError('conflict', `The edit on block ${id} has no conflict to resolve.`, 409);
  if (action === 'accept') map!.delete(id); else ed.baseGen = dfHash(gen);
  dfLog(u, b, action === 'accept' ? 'document.conflict.accept-generated' : 'document.conflict.keep-edit', `${type}:${id}`);
  return dfServe(b, type);
});
dfOn('POST', '/projects/:p/documents/:type/snapshots', (m, r) => {
  const u = need(EDIT); const b = proj(m[1]); const type = m[2] as DFDocTypeT; const note = String((r.body as { note?: string })?.note ?? '').slice(0, 500);
  const k = dfKey(b, type); const list = dfState.snaps.get(k) ?? []; dfState.snaps.set(k, list);
  const live0 = dfServe(b, type); const version = (list[0]?.meta.version ?? 0) + 1;
  const s: DFSnap = { meta: { id: `snap-${type}-${version}-${Date.now()}`, docType: type, version, createdAt: nowIso(), createdBy: u.id, note }, model: { ...clone(live0), version }, hash: dfHashBlocks(live0.blocks) };
  list.unshift(s);
  dfLog(u, b, 'document.snapshot', `${type}:v${version}`, note || undefined);
  return s.meta;
});
dfOn('GET', '/projects/:p/documents/:type/snapshots', (m) => { need(); const b = proj(m[1]); return (dfState.snaps.get(dfKey(b, m[2])) ?? []).map((s) => s.meta); });
dfOn('GET', '/projects/:p/documents/:type/snapshots/:v', (m) => {
  need(); const b = proj(m[1]); const s = (dfState.snaps.get(dfKey(b, m[2])) ?? []).find((x) => x.meta.version === Number(m[3]));
  if (!s) throw new ApiError('not-found', `Version ${m[3]} of this document has not been saved.`, 404);
  return s.model;
});
dfOn('GET', '/projects/:p/plan', (m) => { need(); return dfComputePlan(proj(m[1])); });
dfOn('POST', '/projects/:p/plan/replan', (m) => {
  const u = need(EDIT); const b = proj(m[1]); const plan = dfComputePlan(b);
  const placed = new Map(plan.sprints.flatMap((s) => s.stories.map((x) => [x.id, x] as const)));
  for (const n of dfStories(b)) { const p = placed.get(n.id); const d = n.data as { sprint?: number; rank?: number }; if (p) { d.sprint = p.sprint; d.rank = p.rank; } else { delete d.sprint; delete d.rank; } }
  dfLog(u, b, 'plan.replan', b.project.key, `${plan.totals.placed} of ${plan.totals.stories} stories placed in ${plan.sprints.length} sprints`);
  return plan;
});
// Plan > Stakeholders: an invented register, kept in ./stakeholders-preview.ts. The audit line holds counts, never a name.
dfOn('GET', '/projects/:p/stakeholders', (m) => { need(); proj(m[1]); return previewRegister(); });
dfOn('POST', '/projects/:p/stakeholders/edits', (m, r) => {
  const u = need(EDIT); const b = proj(m[1]); const { changes } = r.body as { changes: import('@shared/stakeholder-edit.ts').StakeholderChange[] };
  const reg = previewSave(changes, nowIso(), (message) => new ApiError('invalid', message, 400));
  dfLog(u, b, 'stakeholders.edit', b.project.key, `Stakeholder register: ${changes.length} change${changes.length === 1 ? '' : 's'}`);
  return reg;
});
dfOn('GET', '/audit', (_m, r) => {
  need(); const pq = r.query.get('project'); const action = r.query.get('action');
  const p = pq ? db.projects.find((x) => x.project.key === pq || x.project.id === pq) : undefined;
  if (pq && !p) throw new ApiError('not-found', `There is no project called ${pq}.`, 404);
  return dfState.audit.filter((a) => (!p || a.projectId === p.project.id) && (!action || a.action === action || a.action.startsWith(action + '.'))).slice(0, Number(r.query.get('limit') ?? 200));
});
dfOn('GET', '/evals', (_m, r) => {
  need(); const pq = r.query.get('project'); const p = pq ? db.projects.find((x) => x.project.key === pq || x.project.id === pq) : undefined;
  return { cases: DF_EVAL_CASES, runs: dfState.evalRuns.filter((x) => !pq || x.projectId === (p?.project.id ?? '__none__')) };
});
dfOn('POST', '/evals/run', (_m, r) => {
  const u = need(['admin']); const pid = (r.body as { projectId?: string })?.projectId;
  if (!pid) throw new ApiError('invalid', 'Choose the project whose graph should be scored (projectId).', 400);
  const b = proj(pid); const prev = dfState.evalRuns.find((x) => x.projectId === b.project.id);
  const base = prev ?? DF_EVAL_RUNS[0];
  const scores = base.scores.map((s) => s.caseId === 'numbers-get-boundaries' ? { ...s, score: Math.min(1, s.score + 0.25), notes: [...s.notes.slice(0, 1), 'The 250,000-record volume (REQ-021) now has a boundary case at 250,000 and 250,001 records.'] } : s);
  const total = Math.round(scores.reduce((a, s) => a + s.score, 0) * 10) / 10;
  const run = { id: `eval_${Date.now().toString(36)}`, projectId: b.project.id, ranAt: nowIso(), provider: base.provider, model: base.model, promptVersions: base.promptVersions, scores, total, max: base.max, ...(prev ? { previousTotal: prev.total } : {}) };
  dfState.evalRuns.unshift(run);
  dfLog(u, b, 'evals.run', b.project.key, `Scored ${total} of ${run.max}${prev ? ` (previously ${prev.total})` : ''}.`, { model: run.model, promptVersion: Object.values(run.promptVersions).join(', ') });
  return run;
});
dfOn('GET', '/projects/:p/proposals', (m, r) => { need(); const b = proj(m[1]); const state = r.query.get('state') ?? 'open'; return db.proposals.filter((x) => x.projectId === b.project.id && (state === 'all' || x.state === state)); });

import { DF_DOC_TYPES, DF_HV_SECTIONS, DF_HV_EDITS, DF_HV_STORIES, DF_HV_COMPONENTS, DF_HV_RISKS, DF_HV_AUDIT, DF_EVAL_CASES, DF_EVAL_RUNS, DF_AGENT_CARDS, dfAgo } from './fixtures.ts';

// =====================================================================================================
// Jira (stage 9), Automation (stage 10), Test progress (stage 11) and Change. Appended block; names start
// with dx. These handlers are put at the front of the route list so they win over the earlier stubs
// (for example GET /ripples, which returned an empty list). Shapes follow server/src/routes/jira.ts,
// automation.ts, results.ts, sample.ts and pipeline.ts. Flags are listed beside D_FLAGS in fixtures.ts.
// =====================================================================================================
import { hvdApply, D_FLAGS, D_RUNS, D_FAIL, D_BLOCK, D_V2, dxHash } from './fixtures.ts';
import type {
  Dashboard, TestRunSummary, TestResult, ResultStatus, TestData, DefectData, CapabilityData, Ripple, SentenceDiff,
  BacklogData, ExitCriteria, ReadinessReason, JiraPlanItem, DocType,
} from '@shared/types.ts';

const dxLs = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const dxById = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id, 'en', { numeric: true });
const dxMine = new Set<Handler>();
const dxOn = (method: string, pattern: string, h: Handler) => { dxMine.add(h); routes.unshift([method, new RegExp('^' + pattern.replace(/:(\w+)/g, '([^/]+)') + '$'), h]); };
/** Hand a request to the earlier handler for the same path (used where this block only adds behaviour). */
function dxFallthrough(r: MockRequest): unknown {
  for (const [method, re, h] of routes) {
    if (method !== r.method || dxMine.has(h)) continue;
    const m = r.path.match(re);
    if (m) return h(m, r);
  }
  throw new ApiError('not-found', `The mock server has no data for ${r.method} ${r.path} yet.`, 404);
}
const dxOut = (b: BuiltProject, id: string) => b.nodes.find((n) => n.id === id);
const dxVerifies = (b: BuiltProject, testId: string) => b.edges.filter((e) => e.from === testId && e.type === 'verifies').map((e) => e.to);

// ---------- Harborview delivered through Automation (opt-in flag) ----------
function dxPrepare(b: BuiltProject) {
  if (b.project.key !== 'HEFI' || dxLs(D_FLAGS.delivered) !== '1') return;
  if (!b.nodes.some((n) => n.kind === 'test')) hvdApply(b, 'tests');
  // Every must-have requirement gets a test so the history can reach "ready".
  const reqs = live(b, 'requirement') as GraphNode<RequirementData>[];
  let k = 900;
  for (const r of reqs) {
    if (r.data.priority !== 'must' || b.edges.some((e) => e.to === r.id && e.type === 'verifies')) continue;
    const id = `TC-0${++k}`;
    b.nodes.push({ ...clone(r), id, kind: 'test', stage: 'tests', title: `Enrollment Operations confirms: ${r.title.charAt(0).toLowerCase()}${r.title.slice(1).replace(/\.$/, '')}`, humanEdited: false, assumption: false, status: 'approved',
      data: { type: 'positive', layer: 'manual', preconditions: ['A test file for group G1042 is in the test gateway'], steps: [{ action: 'Run the nightly cycle and check the outcome', expected: r.title }], testData: 'Synthetic file HVEF_G1042_20261201.txt', expected: r.title, priority: 'high', automation: 'manual', uat: true } satisfies TestData });
    b.edges.push({ id: `dx-e-${id}`, projectId: b.project.id, from: id, to: r.id, type: 'verifies' });
  }
  for (const n of b.nodes) if (['test', 'backlog', 'component'].includes(n.kind) && n.status === 'draft') n.status = 'approved';
  const by = (s: StageId) => (s === 'jira' ? 'Dana Whitfield' : 'Marcus Oyelaran');
  (['design', 'backlog', 'tests', 'documents', 'plan', 'jira', 'automation'] as StageId[]).forEach((s, i) => { b.stageStates[s] = 'approved'; b.approvals[s] = { by: by(s), at: new Date(Date.parse(NOW) - (40 - i * 4) * 3600_000).toISOString() }; });
  b.stageStates.progress = 'ready';
}
for (const b of db.projects) dxPrepare(b);

// ---------- recorded result history ----------
interface DxPlan { pattern: Map<string, string>; role: Map<string, string> }
const dxPlans = new Map<string, DxPlan>();
function dxPlan(b: BuiltProject): DxPlan {
  const tests = (live(b, 'test') as GraphNode<TestData>[]).sort(dxById);
  const key = b.project.id + ':' + tests.map((t) => t.id).join(',');
  const cached = dxPlans.get(key); if (cached) return cached;
  const used = new Set<string>();
  const take = (pred: (t: GraphNode<TestData>) => boolean) => { const t = tests.find((x) => !used.has(x.id) && pred(x)); if (t) used.add(t.id); return t?.id; };
  const forReq = (req: string) => take((t) => dxVerifies(b, t.id).includes(req)) ?? take((t) => t.data.automation === 'complete');
  const role = new Map<string, string>();
  const set = (name: string, id?: string) => { if (id) role.set(id, name); };
  set('ack', forReq('REQ-014')); set('plan', forReq('REQ-009')); set('email', forReq('REQ-017')); set('report', forReq('REQ-005')); set('summary', forReq('REQ-019'));
  set('flakyA', take((t) => t.data.automation === 'complete' && t.data.priority !== 'critical') ?? take(() => true));
  set('flakyB', take((t) => t.data.automation === 'complete') ?? take(() => true));
  const mustReqs = new Set((live(b, 'requirement') as GraphNode<RequirementData>[]).filter((r) => r.data.priority === 'must').map((r) => r.id));
  const safe = (t: GraphNode<TestData>) => dxVerifies(b, t.id).every((r) => !mustReqs.has(r) || tests.filter((x) => dxVerifies(b, x.id).includes(r)).length > 1);
  set('blocked1', take((t) => t.data.automation !== 'complete' && t.data.automation !== 'manual' && safe(t)));
  set('blocked2', take((t) => t.data.automation !== 'complete' && t.data.automation !== 'manual' && safe(t)));
  set('blocked3', take((t) => safe(t) && t.data.priority !== 'critical'));
  const fixed: Record<string, string> = {
    ack: '---PFFFFFFFP', plan: '---PFFFFPPPP', email: '---PFFFFFFPP', report: 'PPPPPPFFFPPP', summary: '--PPPPPFFFFP',
    flakyA: '--PFPFPFPFPP', flakyB: '---PFPPFPFPP', blocked1: '----BBBBBPPP', blocked2: '------BBBBPP', blocked3: '-------BBBBB',
  };
  const pattern = new Map<string, string>();
  tests.forEach((t, i) => {
    const r = role.get(t.id);
    if (r) { pattern.set(t.id, fixed[r]); return; }
    const from = t.data.automation === 'complete' ? 1 + (i % 3) : t.data.automation === 'manual' ? 10 + (i % 2) : 4 + (i % 3);
    pattern.set(t.id, '-'.repeat(from - 1) + 'P'.repeat(13 - from));
  });
  const plan = { pattern, role };
  dxPlans.set(key, plan);
  return plan;
}
const dxRunId = (b: BuiltProject, n: number) => `run-rec-${b.project.key}-${n}`;
function dxRecorded(b: BuiltProject, n: number): { run: TestRunSummary; results: TestResult[] } {
  const r = D_RUNS[n - 1]; const runId = dxRunId(b, n); const plan = dxPlan(b);
  const results: TestResult[] = [];
  const tests = (live(b, 'test') as GraphNode<TestData>[]).sort(dxById);
  const manualRun = r.format === 'manual';
  tests.forEach((t, i) => {
    const ch = plan.pattern.get(t.id)?.[n - 1];
    if (!ch || ch === '-') return;
    const isManual = t.data.automation === 'manual';
    if (manualRun !== isManual && !plan.role.has(t.id)) return;
    const status: ResultStatus = ch === 'P' ? 'passed' : ch === 'F' ? 'failed' : 'blocked';
    const role = plan.role.get(t.id) ?? '';
    const message = status === 'failed' ? D_FAIL[role] ?? D_FAIL.generic : status === 'blocked' ? D_BLOCK[Number(role.slice(-1)) - 1] ?? D_BLOCK[0] : undefined;
    results.push({ id: `res-${n}-${t.id}`, runId, testId: t.id, name: `${t.id} ${t.title}`, status, durationMs: isManual ? 0 : 700 + ((i * 377 + n * 91) % 9000), message, ranAt: r.ranAt });
  });
  if (!manualRun && n % 4 === 1) results.push({ id: `res-${n}-u`, runId, name: 'gateway housekeeping: archive folder is writable', status: 'passed', durationMs: 412, ranAt: r.ranAt });
  const c = (s: ResultStatus) => results.filter((x) => x.status === s).length;
  return { run: { id: runId, projectId: b.project.id, source: r.source, format: r.format === 'manual' ? 'manual' : r.format, label: r.label, ranAt: r.ranAt, total: results.length, passed: c('passed'), failed: c('failed'), skipped: 0, blocked: c('blocked'), unmatched: results.filter((x) => !x.testId).length } as TestRunSummary, results };
}
const dxLoaded = new Map<string, number>();
function dxLoadedOf(b: BuiltProject): number {
  if (!dxLoaded.has(b.project.id)) {
    const f = Number(dxLs(D_FLAGS.runs) ?? '9');
    dxLoaded.set(b.project.id, live(b, 'test').length ? Math.max(0, Math.min(12, Number.isFinite(f) ? f : 9)) : 0);
    dxSyncDefects(b);
  }
  return dxLoaded.get(b.project.id)!;
}
const dxExtra = new Map<string, { run: TestRunSummary; results: TestResult[] }[]>();
/** Runs deleted by a person (`${projectId}:${runId}`); recorded sample runs are built on read, so they are filtered out here. */
const dxDeletedRuns = new Set<string>();
function dxAllRuns(b: BuiltProject) {
  const n = dxLoadedOf(b);
  const rec = Array.from({ length: n }, (_, i) => dxRecorded(b, i + 1));
  return [...rec, ...(dxExtra.get(b.project.id) ?? [])].filter((x) => !dxDeletedRuns.has(`${b.project.id}:${x.run.id}`)).sort((a, c) => a.run.ranAt.localeCompare(c.run.ranAt));
}

// ---------- defects ----------
const DX_DEFECTS: { id: string; role: string; severity: DefectData['severity']; title: string; description: string; open: number; close?: number; end?: DefectData['state'] }[] = [
  { id: 'DEF-01', role: 'ack', severity: 'critical', title: 'No acknowledgement for files received after 10:00 PM', description: 'Files received between 10:00 PM and 11:00 PM Eastern get no acknowledgement: the builder only picks up files registered before 10:00 PM.', open: 5, close: 12 },
  { id: 'DEF-02', role: 'plan', severity: 'high', title: 'Plan lookup checks the file date, not the coverage start date', description: 'Expired plans pass when coverage starts after the file date.', open: 5, close: 9 },
  { id: 'DEF-03', role: 'email', severity: 'high', title: 'Held-file email sent for files that were loaded', description: 'The notification fires for every file with a rejected record, not only for held files.', open: 6, close: 11 },
  { id: 'DEF-04', role: 'report', severity: 'high', title: 'Error report lists a record rejected for two reasons twice', description: 'A record that fails two checks appears twice on the error report.', open: 7, close: 10 },
  { id: 'DEF-05', role: 'summary', severity: 'medium', title: 'Daily summary counts held records as loaded', description: 'Held records are added to the loaded count for the group.', open: 8, close: 12, end: 'fixed' },
];
function dxSyncDefects(b: BuiltProject) {
  const n = dxLoaded.get(b.project.id) ?? 0;
  const plan = dxPlan(b);
  const testOf = (role: string) => [...plan.role.entries()].find(([, r]) => r === role)?.[0];
  for (const d of DX_DEFECTS) {
    const testId = testOf(d.role);
    let node = dxOut(b, d.id) as GraphNode<DefectData> | undefined;
    if (!testId || n < d.open) { if (node) { b.nodes = b.nodes.filter((x) => x.id !== d.id); b.edges = b.edges.filter((e) => e.from !== d.id); } continue; }
    const closed = d.close !== undefined && n >= d.close;
    const data: DefectData = { severity: d.severity, state: closed ? d.end ?? 'closed' : 'open', description: d.description, openedAt: D_RUNS[d.open - 1].ranAt, ...(closed ? { closedAt: D_RUNS[d.close! - 1].ranAt } : {}) };
    if (!node) {
      node = { id: d.id, projectId: b.project.id, kind: 'defect', title: d.title, data, stage: 'progress', status: 'approved', origin: 'human', confidence: 'high', assumption: false, citations: [], humanEdited: false, createdAt: data.openedAt, updatedAt: data.openedAt, updatedBy: 'u-reviewer', rev: 1, runId: dxRunId(b, d.open) };
      b.nodes.push(node);
      b.edges.push({ id: `dx-def-${d.id}`, projectId: b.project.id, from: d.id, to: testId, type: 'defect-of' as GraphEdge['type'] });
    } else node.data = data;
  }
}
const dxDefects = (b: BuiltProject) => (live(b, 'defect') as GraphNode<DefectData>[]).map((d) => ({ ...d, testId: b.edges.find((e) => e.from === d.id && (e.type as string) === 'defect-of')?.to }));

// ---------- dashboard (same maths as server/src/results/dashboard.ts) ----------
function dxDashboard(b: BuiltProject): Dashboard {
  const exit: ExitCriteria = Object.assign({ minExecutedPct: 95, minPassPct: 95, maxOpenCritical: 0, maxOpenHigh: 2, requireAllMustHaveCovered: true, maxFlaky: 3 }, b.project.settings?.exitCriteria);
  const EXECUTED: ResultStatus[] = ['passed', 'failed', 'flaky']; const PASSING: ResultStatus[] = ['passed', 'flaky'];
  const RANK: Record<ResultStatus, number> = { failed: 5, flaky: 4, passed: 3, blocked: 2, skipped: 1 };
  const day = (iso: string) => iso.slice(0, 10);
  const tests = (live(b, 'test') as GraphNode<TestData>[]).sort(dxById);
  const reqs = (live(b, 'requirement') as GraphNode<RequirementData>[]).sort(dxById);
  const caps = (live(b, 'capability') as GraphNode<CapabilityData>[]).filter((c) => !c.data.number.includes('.')).sort((a, c) => a.data.number.localeCompare(c.data.number, 'en', { numeric: true }));
  const defects = live(b, 'defect') as GraphNode<DefectData>[];
  const planned = new Set(tests.map((t) => t.id));
  const testsOfReq = new Map<string, string[]>(); const reqsOfTest = new Map<string, string[]>();
  for (const e of b.edges) if (e.type === 'verifies' && planned.has(e.from) && reqs.some((r) => r.id === e.to)) {
    testsOfReq.set(e.to, [...new Set([...(testsOfReq.get(e.to) ?? []), e.from])]);
    reqsOfTest.set(e.from, [...new Set([...(reqsOfTest.get(e.from) ?? []), e.to])]);
  }
  const all = dxAllRuns(b); const runs = all.map((x) => x.run); const results = all.flatMap((x) => x.results);
  type Pt = { runId: string; ranAt: string; status: ResultStatus; message?: string };
  const points = new Map<string, Pt[]>();
  for (const r of results) {
    if (!r.testId || !planned.has(r.testId)) continue;
    const list = points.get(r.testId) ?? []; const prev = list.find((p) => p.runId === r.runId);
    if (!prev) list.push({ runId: r.runId, ranAt: r.ranAt, status: r.status, message: r.message });
    else if (RANK[r.status] > RANK[prev.status]) { prev.status = r.status; prev.message = r.message ?? prev.message; }
    points.set(r.testId, list);
  }
  for (const l of points.values()) l.sort((a, c) => a.ranAt.localeCompare(c.ranAt));
  const latest = (id: string, until?: string) => { const l = (points.get(id) ?? []).filter((p) => !until || day(p.ranAt) <= until); for (let i = l.length - 1; i >= 0; i--) if (l[i].status !== 'skipped') return l[i]; return l[l.length - 1]; };
  const st = (id: string) => latest(id)?.status;
  for (const t of tests) { const s = st(t.id); const d = t.data as TestData & { lastStatus?: string }; if (s === 'passed' || s === 'failed') d.lastStatus = s; else if (runs.length && s === undefined) delete d.lastStatus; }
  const executedIds = tests.filter((t) => EXECUTED.includes(st(t.id)!)).map((t) => t.id);
  const passedIds = tests.filter((t) => PASSING.includes(st(t.id)!)).map((t) => t.id);
  const failedIds = tests.filter((t) => st(t.id) === 'failed').map((t) => t.id);
  const blockedIds = tests.filter((t) => st(t.id) === 'blocked').map((t) => t.id);
  const totals = { planned: tests.length, executed: executedIds.length, passed: passedIds.length, failed: failedIds.length, blocked: blockedIds.length, notRun: tests.length - executedIds.length - blockedIds.length, automated: tests.filter((t) => t.data.automation !== 'manual').length };
  const eachDay = (from: string, to: string) => { const out: string[] = []; const d = new Date(`${from}T00:00:00Z`); const end = new Date(`${to}T00:00:00Z`); while (d <= end) { out.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() + 1); } return out; };
  const runDays = runs.map((r) => day(r.ranAt)).sort();
  const burnup = runDays.length ? eachDay(runDays[0], runDays[runDays.length - 1]).map((d) => {
    let executed = 0; let passed = 0;
    for (const t of tests) { const s = latest(t.id, d)?.status; if (s && EXECUTED.includes(s)) executed++; if (s && PASSING.includes(s)) passed++; }
    return { date: d, planned: tests.length, executed, passed, target: Math.round((tests.length * exit.minPassPct) / 100) };
  }) : [];
  const inCap = (ref: string | undefined, num: string) => !!ref && (ref === num || ref.startsWith(num + '.'));
  const testsFor = (ids: string[]) => [...new Set(ids.flatMap((r) => testsOfReq.get(r) ?? []))];
  const hasStory = (id: string) => b.edges.some((e) => e.from === id && e.type === 'derives' && dxOut(b, e.to)?.kind === 'backlog');
  const byCapability = caps.map((c) => {
    const rs = reqs.filter((r) => inCap(r.data.capabilityRef, c.data.number)); const ts = testsFor(rs.map((r) => r.id));
    return { capability: c.data.number, title: c.title, requirements: rs.length, withStories: rs.filter((r) => hasStory(r.id)).length, withTests: rs.filter((r) => (testsOfReq.get(r.id) ?? []).length > 0).length, executed: ts.filter((t) => EXECUTED.includes(st(t)!)).length, passed: ts.filter((t) => PASSING.includes(st(t)!)).length, failed: ts.filter((t) => st(t) === 'failed').length };
  });
  const byRequirement = reqs.map((r) => { const ts = testsOfReq.get(r.id) ?? []; const passed = ts.filter((t) => PASSING.includes(st(t)!)).length; const failed = ts.filter((t) => st(t) === 'failed').length; return { reqId: r.id, title: r.title, priority: r.data.priority, tests: ts.length, passed, failed, notRun: ts.length - passed - failed }; });
  const defectDays = defects.flatMap((d) => [d.data.openedAt, d.data.closedAt].filter(Boolean).map((x) => day(x!)));
  const trendEnd = [...defectDays, ...runDays].sort().pop();
  const defectTrend = defectDays.length ? eachDay([...defectDays].sort()[0], trendEnd!).map((d) => ({ date: d, opened: defects.filter((x) => day(x.data.openedAt) === d).length, closed: defects.filter((x) => x.data.closedAt && day(x.data.closedAt) === d).length, open: defects.filter((x) => day(x.data.openedAt) <= d && (!x.data.closedAt || day(x.data.closedAt) > d)).length })) : [];
  const flaky: Dashboard['flaky'] = [];
  for (const t of tests) {
    const last = (points.get(t.id) ?? []).filter((p) => EXECUTED.includes(p.status)).slice(-5).map((p) => p.status);
    if (!last.length) continue;
    let flips = last.filter((s) => s === 'flaky').length; const pf = last.map((s) => (s === 'failed' ? 'F' : 'P'));
    for (let i = 1; i < pf.length; i++) if (pf[i] !== pf[i - 1]) flips++;
    if (flips >= 2) flaky.push({ testId: t.id, title: t.title, flips, lastStatuses: last });
  }
  const blocked = blockedIds.map((id) => ({ testId: id, title: dxOut(b, id)!.title, reason: latest(id)?.message || 'No reason was recorded.' }));
  const orphans = { requirementsWithoutTests: reqs.filter((r) => r.data.priority !== 'wont' && !(testsOfReq.get(r.id) ?? []).length).map((r) => r.id), testsWithoutRequirement: tests.filter((t) => !(reqsOfTest.get(t.id) ?? []).length).map((t) => t.id) };
  const pct = (n: number, d: number) => (d === 0 ? 0 : (n / d) * 100);
  const fmt = (v: number, target?: number) => { const r = Math.round(v); return target !== undefined && v < target && r >= target ? `${(Math.floor(v * 10) / 10).toFixed(1)}%` : `${r}%`; };
  const pl = (n: number, one: string) => `${n} ${n === 1 ? one : one + 's'}`;
  const ids = (l: string[], max = 5) => (l.length <= max ? l.join(', ') : `${l.slice(0, max).join(', ')} and ${l.length - max} more`);
  const lower = (t: string) => t.split(/\s+/).map((w) => (w.length > 1 && w === w.toUpperCase() && /[A-Z]/.test(w) ? w : w.toLowerCase())).join(' ');
  const reasons: ReadinessReason[] = []; const blockers: { score: number; phrase: string }[] = [];
  const execPct = pct(executedIds.length, tests.length); const execOk = tests.length > 0 && execPct >= exit.minExecutedPct;
  reasons.push({ ok: execOk, label: 'Tests executed', evidence: tests.length === 0 ? 'No test cases are planned yet.' : `${executedIds.length} of ${tests.length} planned tests executed (${fmt(execPct, exit.minExecutedPct)}), target ${exit.minExecutedPct}%.`, nodeIds: execOk ? undefined : tests.filter((t) => !EXECUTED.includes(st(t.id)!)).map((t) => t.id) });
  if (!execOk) {
    const worst = byCapability.map((c) => { const ts = testsFor(reqs.filter((r) => inCap(r.data.capabilityRef, c.capability)).map((r) => r.id)); return { title: c.title, total: ts.length, pct: pct(c.executed, ts.length) }; }).filter((c) => c.total > 0).sort((a, c) => a.pct - c.pct)[0];
    blockers.push({ score: 500 + (exit.minExecutedPct - execPct), phrase: tests.length === 0 ? 'no test cases are planned' : worst && worst.pct < exit.minExecutedPct ? `${lower(worst.title)} is only ${fmt(worst.pct, exit.minExecutedPct)} executed` : `only ${fmt(execPct, exit.minExecutedPct)} of planned tests are executed` });
  }
  const passPct = pct(passedIds.length, executedIds.length); const passOk = executedIds.length > 0 && passPct >= exit.minPassPct;
  reasons.push({ ok: passOk, label: 'Pass rate', evidence: executedIds.length === 0 ? 'No tests have been executed, so there is no pass rate.' : `${passedIds.length} of ${executedIds.length} executed tests passed (${fmt(passPct, exit.minPassPct)}), target ${exit.minPassPct}%.`, nodeIds: passOk ? undefined : failedIds });
  if (!passOk && executedIds.length > 0) blockers.push({ score: 500 + (exit.minPassPct - passPct), phrase: `only ${fmt(passPct, exit.minPassPct)} of executed tests pass` });
  const openOf = (sev: DefectData['severity']) => defects.filter((d) => d.data.state === 'open' && d.data.severity === sev).map((d) => d.id).sort();
  const crit = openOf('critical'); const critOk = crit.length <= exit.maxOpenCritical;
  reasons.push({ ok: critOk, label: 'Open critical defects', evidence: `${pl(crit.length, 'critical defect')} open${crit.length ? ` (${ids(crit)})` : ''}; the limit is ${exit.maxOpenCritical}.`, nodeIds: crit.length ? crit : undefined });
  if (!critOk) blockers.push({ score: 1000 + crit.length, phrase: `${pl(crit.length, 'critical defect')} ${crit.length === 1 ? 'is' : 'are'} open` });
  const high = openOf('high'); const highOk = high.length <= exit.maxOpenHigh;
  reasons.push({ ok: highOk, label: 'Open high defects', evidence: `${pl(high.length, 'high-severity defect')} open${high.length ? ` (${ids(high)})` : ''}; the limit is ${exit.maxOpenHigh}.`, nodeIds: high.length ? high : undefined });
  if (!highOk) blockers.push({ score: 300 + high.length, phrase: `${pl(high.length, 'high-severity defect')} ${high.length === 1 ? 'is' : 'are'} open against a limit of ${exit.maxOpenHigh}` });
  if (exit.requireAllMustHaveCovered) {
    const must = reqs.filter((r) => r.data.priority === 'must');
    const noTest = must.filter((r) => !(testsOfReq.get(r.id) ?? []).length).map((r) => r.id);
    // Same rule as server/src/results/dashboard.ts: a failing latest result is never covered.
    const failing = must.filter((r) => (testsOfReq.get(r.id) ?? []).some((t) => st(t) === 'failed')).map((r) => r.id);
    const notPassing = must.filter((r) => (testsOfReq.get(r.id) ?? []).length && !failing.includes(r.id) && !(testsOfReq.get(r.id) ?? []).some((t) => PASSING.includes(st(t)!))).map((r) => r.id);
    const unc = [...noTest, ...failing, ...notPassing].sort((a, c) => a.localeCompare(c, 'en', { numeric: true })); const ok = unc.length === 0;
    const parts: string[] = [];
    if (failing.length) parts.push(`${ids(failing)} ${failing.length === 1 ? 'has' : 'have'} a failing test`);
    if (noTest.length) parts.push(`${ids(noTest)} ${noTest.length === 1 ? 'has' : 'have'} no test`);
    if (notPassing.length) parts.push(`${ids(notPassing)} ${notPassing.length === 1 ? 'has' : 'have'} no passing test yet`);
    reasons.push({ ok, label: 'Must-have coverage', evidence: must.length === 0 ? 'There are no must-have requirements.' : `${must.length - unc.length} of ${must.length} must-have requirements have a passing test and no failing one${parts.length ? `; ${parts.join('; ')}` : ''}.`, nodeIds: ok ? undefined : unc });
    const inSentence = (l: string[]) => (l.length <= 5 ? l.join(', ') : `${l.slice(0, 5).join(', ')}, plus ${l.length - 5} more`);
    if (failing.length) blockers.push({ score: 900 + unc.length, phrase: `${pl(failing.length, 'must-have requirement')} ${failing.length === 1 ? 'has' : 'have'} a failing test (${inSentence(failing)})${unc.length > failing.length ? `, plus ${unc.length - failing.length} more with no passing test` : ''}` });
    else if (!ok) blockers.push({ score: 800 + unc.length, phrase: `${pl(unc.length, 'must-have requirement')} ${unc.length === 1 ? 'has' : 'have'} no passing test` });
  }
  const flakyIds = flaky.map((f) => f.testId); const flakyOk = flaky.length <= exit.maxFlaky;
  reasons.push({ ok: flakyOk, label: 'Flaky tests', evidence: `${pl(flaky.length, 'flaky test')}${flaky.length ? ` (${ids(flakyIds)})` : ''}; the limit is ${exit.maxFlaky}.`, nodeIds: flaky.length ? flakyIds : undefined });
  if (!flakyOk) blockers.push({ score: 100 + flaky.length, phrase: `${pl(flaky.length, 'test')} ${flaky.length === 1 ? 'is' : 'are'} flaky against a limit of ${exit.maxFlaky}` });
  const any = results.some((r) => r.testId && planned.has(r.testId));
  const ready = any && reasons.every((r) => r.ok);
  const notRunCount = tests.filter((t) => !EXECUTED.includes(st(t.id)!)).length;
  const sentence = !any ? 'Nothing has been executed yet, so there is no evidence to judge readiness.' : ready ? `Ready to ship: every exit criterion is met${notRunCount ? `, with ${pl(notRunCount, 'test')} not run` : ''}.` : `Not yet: ${blockers.sort((a, c) => c.score - a.score).slice(0, 2).map((x) => x.phrase).join(' and ')}.`;
  return { verdict: { ready, sentence, reasons }, totals, burnup, byCapability, byRequirement, defects: defectTrend, flaky, blocked, orphans, runs: [...runs].reverse() };
}

dxOn('GET', '/projects/:p/dashboard', (m) => { need(); return dxDashboard(proj(m[1])); });
dxOn('GET', '/projects/:p/results/runs', (m) => { need(); return dxAllRuns(proj(m[1])).map((x) => x.run).reverse(); });
dxOn('GET', '/projects/:p/results/runs/:id', (m) => {
  need(); const x = dxAllRuns(proj(m[1])).find((r) => r.run.id === decodeURIComponent(m[2]));
  if (!x) throw new ApiError('not-found', 'That run is not in this project.', 404);
  return x;
});
dxOn('GET', '/projects/:p/results/tests/:id', (m) => {
  need(); const b = proj(m[1]); const id = decodeURIComponent(m[2]); const t = dxOut(b, id);
  if (!t) throw new ApiError('not-found', `There is no test ${id} in this project.`, 404);
  const history = dxAllRuns(b).flatMap((x) => x.results.filter((r) => r.testId === id).map((r) => ({ ...r, runLabel: x.run.label, source: x.run.source }))).reverse();
  return { testId: id, title: t.title, history };
});
// As on the server: reading never issues a token; the first comes from an explicit POST and is shown once.
const dxIngestInfo = (b: BuiltProject, token?: string) => ({ url: `/api/ingest/${b.project.key}`, header: 'x-forge-token', ...(token ? { token } : {}), tokenSet: dxTokens.has(b.project.id), inbox: `C:\\DeliveryForge\\data\\inbox\\${b.project.key}`, formats: ['junit', 'playwright-json', 'cucumber-json'], maxBytes: 26214400 });
const dxNewToken = (b: BuiltProject) => { const t = 'fit_' + dxHash(nowIso()) + dxHash(b.project.key + Math.random()) + '91'; dxTokens.set(b.project.id, t); return t; };
dxOn('GET', '/projects/:p/results/ingest-info', (m) => {
  need(EDIT); return dxIngestInfo(proj(m[1]));
});
const dxTokens = new Map<string, string>();
dxOn('POST', '/projects/:p/results/ingest-info/issue', (m) => {
  need(EDIT); const b = proj(m[1]);
  if (dxTokens.has(b.project.id)) throw new ApiError('conflict', 'This project already has a results upload token, and it is not shown again. If nobody has it any more, an admin can issue a new one with Rotate token.', 409);
  return dxIngestInfo(b, dxNewToken(b));
});
dxOn('POST', '/projects/:p/results/ingest-info/rotate', (m) => {
  need(['admin']); const b = proj(m[1]);
  return dxIngestInfo(b, dxNewToken(b));
});
function dxAddRun(b: BuiltProject, run: Omit<TestRunSummary, 'total' | 'passed' | 'failed' | 'skipped' | 'blocked' | 'unmatched'>, results: TestResult[]): TestRunSummary {
  const c = (s: ResultStatus) => results.filter((x) => x.status === s).length;
  const full: TestRunSummary = { ...run, total: results.length, passed: c('passed'), failed: c('failed'), skipped: c('skipped'), blocked: c('blocked'), unmatched: results.filter((x) => !x.testId).length };
  dxExtra.set(b.project.id, [...(dxExtra.get(b.project.id) ?? []), { run: full, results }]);
  return full;
}
dxOn('POST', '/projects/:p/results/upload', (m, r) => {
  need(DECIDE); const b = proj(m[1]); const fd = r.body as FormData;
  const files = [...fd.getAll('files'), ...fd.getAll('file')].filter((f): f is File => f instanceof File);
  if (!files.length) throw new ApiError('invalid', 'No file was attached. Choose JUnit XML, Playwright JSON or Cucumber JSON files.', 400);
  const label = (fd.get('label') as string | null) || undefined;
  const tests = (live(b, 'test') as GraphNode<TestData>[]).filter((t) => t.data.automation !== 'manual').sort(dxById);
  return { results: files.map((f, i) => {
    const lower = f.name.toLowerCase();
    const format = lower.endsWith('.xml') ? 'junit' : /cucumber/.test(lower) ? 'cucumber-json' : lower.endsWith('.json') ? 'playwright-json' : undefined;
    if (!format) return { file: f.name, ok: false, error: `${f.name} is not JUnit XML, Playwright JSON or Cucumber JSON, so nothing was read from it.` };
    const runId = `run-up-${Date.now()}-${i}`; const at = nowIso();
    const pick = tests.filter((_, k) => (k + i) % 2 === 0);
    const results: TestResult[] = pick.map((t) => ({ id: `${runId}-${t.id}`, runId, testId: t.id, name: `${t.id} ${t.title}`, status: 'passed', durationMs: 900, ranAt: at }));
    results.push({ id: `${runId}-u`, runId, name: 'smoke: gateway inbound folder answers', status: 'passed', durationMs: 300, ranAt: at });
    const run = dxAddRun(b, { id: runId, projectId: b.project.id, source: 'upload', format: format as TestRunSummary['format'], label: label ?? f.name, ranAt: at }, results);
    return { file: f.name, ok: true, run };
  }) };
});
dxOn('POST', '/projects/:p/results/manual', (m, r) => {
  need(DECIDE); const b = proj(m[1]);
  const body = (r.body ?? {}) as { label?: string; ranAt?: string; results?: { testId: string; status: ResultStatus; note?: string }[] };
  const list = body.results ?? [];
  if (!list.length) throw new ApiError('invalid', 'Record at least one result before saving the session.', 400);
  const bad = list.find((x) => x.status === 'blocked' && !x.note?.trim());
  if (bad) throw new ApiError('invalid', `${bad.testId} is marked blocked without a note. Say what is blocking it.`, 400);
  const runId = `run-man-${Date.now()}`; const at = body.ranAt ?? nowIso();
  const results = list.map((x) => ({ id: `${runId}-${x.testId}`, runId, testId: x.testId, name: `${x.testId} ${dxOut(b, x.testId)?.title ?? ''}`.trim(), status: x.status, durationMs: 0, message: x.note, ranAt: at }));
  return dxAddRun(b, { id: runId, projectId: b.project.id, source: 'manual', format: 'manual', label: body.label?.trim() || `Manual results, ${at.slice(0, 10)}`, ranAt: at }, results);
});
dxOn('GET', '/projects/:p/results/defects', (m) => { need(); const b = proj(m[1]); dxLoadedOf(b); return dxDefects(b); });
dxOn('GET', '/projects/:p/results/defects/draft', (m, r) => {
  need(DECIDE); const b = proj(m[1]);
  const resultId = r.query.get('resultId') ?? undefined; const all = dxAllRuns(b).flatMap((x) => x.results.map((y) => ({ ...y, runLabel: x.run.label })));
  const res = resultId ? all.find((x) => x.id === resultId) : undefined;
  const testId = res?.testId ?? r.query.get('testId') ?? '';
  const t = dxOut(b, testId) as GraphNode<TestData> | undefined;
  if (!t) throw new ApiError('not-found', 'That result is not linked to a test case, so a defect cannot be drafted from it.', 404);
  const open = dxDefects(b).find((d) => d.testId === testId && d.data.state === 'open');
  const reqs = dxVerifies(b, testId);
  return {
    testId, resultId: res?.id, title: `${t.title} fails`, severity: t.data.priority === 'critical' ? 'critical' : t.data.priority === 'high' ? 'high' : 'medium',
    description: [`Test ${testId}: ${t.title}.`, `Expected: ${t.data.expected}`, res?.message ? `Observed (${res.runLabel}, ${res.ranAt.slice(0, 10)}): ${res.message}` : 'Observed: the test failed.', reqs.length ? `Requirements affected: ${reqs.join(', ')}.` : ''].filter(Boolean).join('\n'),
    openDefect: open?.id,
  };
});
dxOn('POST', '/projects/:p/results/defects', (m, r) => {
  const u = need(DECIDE); const b = proj(m[1]);
  const body = (r.body ?? {}) as { testId?: string; resultId?: string; title?: string; severity?: DefectData['severity']; description?: string };
  const testId = body.testId ?? dxAllRuns(b).flatMap((x) => x.results).find((x) => x.id === body.resultId)?.testId;
  if (!testId || !dxOut(b, testId)) throw new ApiError('invalid', 'Choose the test the defect is about.', 400);
  const open = dxDefects(b).find((d) => d.testId === testId && d.data.state === 'open');
  if (open) throw new ApiError('conflict', `${open.id} is already open for ${testId}. Update that defect instead of raising another.`, 409);
  if (!body.title?.trim()) throw new ApiError('invalid', 'Give the defect a title.', 400);
  const n = live(b, 'defect').length + 1; const id = `DEF-${String(n + 10).padStart(2, '0')}`; const at = nowIso();
  const node: GraphNode<DefectData> = { id, projectId: b.project.id, kind: 'defect', title: body.title.trim(), data: { severity: body.severity ?? 'medium', state: 'open', description: body.description ?? '', openedAt: at }, stage: 'progress', status: 'approved', origin: 'human', confidence: 'high', assumption: false, citations: [], humanEdited: true, createdAt: at, updatedAt: at, updatedBy: u.id, rev: 1, runId: 'manual' };
  b.nodes.push(node); b.edges.push({ id: `dx-def-${id}`, projectId: b.project.id, from: id, to: testId, type: 'defect-of' as GraphEdge['type'] });
  return { ...node, testId };
});
dxOn('PATCH', '/projects/:p/results/defects/:id', (m, r) => {
  const u = need(DECIDE); const b = proj(m[1]); const d = dxOut(b, m[2]) as GraphNode<DefectData> | undefined;
  if (!d || d.kind !== 'defect') throw new ApiError('not-found', 'That defect does not exist.', 404);
  const patch = (r.body ?? {}) as Partial<DefectData> & { title?: string };
  if (patch.title) d.title = patch.title;
  d.data = { ...d.data, ...(patch.severity ? { severity: patch.severity } : {}), ...(patch.description !== undefined ? { description: patch.description } : {}), ...(patch.state ? { state: patch.state } : {}) };
  if (patch.state && patch.state !== 'open') d.data.closedAt = nowIso(); else if (patch.state === 'open') delete d.data.closedAt;
  d.rev++; d.updatedAt = nowIso(); d.updatedBy = u.id;
  return dxDefects(b).find((x) => x.id === d.id);
});

// ---------- the sample (HEFI stands in for the bundled sample project) ----------
dxOn('GET', '/projects/:p/sample/state', (m) => {
  need(); const b = proj(m[1]);
  if (b.project.key !== 'HEFI') throw new ApiError('invalid', 'This is not the sample project, so there is no recorded history to replay.', 400);
  const n = dxLoadedOf(b); const brd = b.docs.find((d) => d.primary);
  return {
    project: { id: b.project.id, key: b.project.key, name: b.project.name },
    files: b.docs.map((d) => ({ file: d.name, docType: d.docType, loaded: true, docId: d.id, currentVersion: d.currentVersion })), allFilesLoaded: true,
    v2: { file: D_V2.file, loaded: (brd?.currentVersion ?? 1) > 1 },
    results: { total: 12, loaded: n, runs: D_RUNS.map((r) => ({ run: r.n, label: r.label, ranAt: r.ranAt, format: r.format, loaded: r.n <= n })) },
    stages: stageStatuses(b),
  };
});
dxOn('POST', '/projects/:p/sample/results', (m, r) => {
  need(DECIDE); const b = proj(m[1]);
  if (b.project.key !== 'HEFI') throw new ApiError('invalid', 'This is not the sample project. The recorded sample runs can only be loaded into the sample project. Record this project\'s own results on Test progress instead.', 400);
  const through = (r.body as { through?: number } | undefined)?.through;
  const was = dxLoadedOf(b); const to = Math.min(12, through ?? was + 1);
  dxLoaded.set(b.project.id, Math.max(was, to)); dxSyncDefects(b);
  const added = Math.max(0, to - was);
  return { added, skipped: added ? 0 : 1, loaded: dxLoaded.get(b.project.id), total: 12, runs: Array.from({ length: added }, (_, i) => dxRecorded(b, was + i + 1).run) };
});

// ---------- automation ----------
type DxMark = 'complete' | 'needs-selector' | 'needs-endpoint' | 'needs-sample-file' | 'needs-confirmed-value' | 'support';
interface DxFile { path: string; completeness: DxMark; note: string; testIds: string[]; content: string }
const dxSlug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
function dxAutomation(b: BuiltProject) {
  const tests = (live(b, 'test') as GraphNode<TestData>[]).sort(dxById);
  const key = b.project.key; const folder = `${key.toLowerCase()}-automation`;
  const files: DxFile[] = [];
  const reqsOf = (t: GraphNode) => dxVerifies(b, t.id);
  const capOf = (t: GraphNode) => { const r = dxOut(b, reqsOf(t)[0] ?? '') as GraphNode<RequirementData> | undefined; return r?.data.capabilityRef?.split('.')[0]; };
  const header = (t: GraphNode<TestData>) => `// ${t.id}: ${t.title}\n// Verifies ${reqsOf(t).join(', ') || 'no requirement yet'}. Generated by Document Forge; edit freely, the generator will not overwrite a changed file.\n`;
  const markOf = (t: GraphNode<TestData>): DxMark | 'manual' => (t.data.automation === 'manual' ? 'manual' : t.data.automation === 'complete' ? 'complete' : t.data.automation as DxMark);
  const missing: Record<string, string> = {
    'needs-endpoint': 'The Ledgerline test API address and a service account. Set LEDGERLINE_API_URL and LEDGERLINE_API_TOKEN in .env.',
    'needs-selector': 'The data-test attributes on the operations screen. Replace the three TODO selectors in the page object.',
    'needs-sample-file': 'A sample file from Enrollment Operations, saved in fixtures/ with the name given in the test.',
  };
  for (const t of tests) {
    const mark = markOf(t); if (mark === 'manual') continue;
    const steps = t.data.steps.map((s) => `  // ${s.action}\n  //   expect: ${s.expected}`).join('\n');
    if (t.data.layer === 'ui') {
      files.push({ path: `tests/ui/${t.id}.spec.ts`, completeness: mark, note: mark === 'complete' ? 'Runs as generated.' : missing[mark], testIds: [t.id],
        content: `${header(t)}import { test, expect } from '@playwright/test';\nimport { OperationsPage } from './pages/${t.id}.page';\n\ntest('${t.id} ${t.title.replace(/'/g, "\\'")}', async ({ page }) => {\n  const ops = new OperationsPage(page);\n  await ops.open();\n${steps}\n  await expect(ops.heldFiles).toBeVisible();\n  await expect(ops.statusOf('HVEF_G1042_20261201.txt')).toHaveText('Held');\n});\n` });
      files.push({ path: `tests/ui/pages/${t.id}.page.ts`, completeness: mark, note: missing['needs-selector'], testIds: [t.id],
        content: `// Page object for ${t.id}. The selectors marked TODO need the real data-test attributes.\nimport type { Page, Locator } from '@playwright/test';\n\nexport class OperationsPage {\n  readonly heldFiles: Locator;\n  constructor(private readonly page: Page) {\n    this.heldFiles = page.locator('[data-test="TODO-held-files"]');\n  }\n  async open() {\n    await this.page.goto(process.env.OPERATIONS_URL ?? 'http://localhost:8080/operations');\n  }\n  statusOf(fileName: string): Locator {\n    return this.page.locator('[data-test="TODO-file-row"]', { hasText: fileName }).locator('[data-test="TODO-status"]');\n  }\n}\n` });
    } else if (t.data.layer === 'api') {
      files.push({ path: `tests/api/${t.id}.spec.ts`, completeness: mark, note: mark === 'complete' ? 'Runs as generated.' : missing[mark], testIds: [t.id],
        content: `${header(t)}import { test, expect } from '@playwright/test';\nimport { sut } from '../../src/sut';\n\ntest('${t.id} ${t.title.replace(/'/g, "\\'")}', async ({ request }) => {\n  const api = sut(request);\n${steps}\n  const res = await api.get('/plans/SLV-110', { params: { on: '2026-11-01' } });\n  expect(res.status()).toBe(200);\n  const plan = await res.json();\n  expect(plan.active).toBe(false);\n});\n` });
    } else {
      files.push({ path: `tests/file/${t.id}.spec.ts`, completeness: mark, note: mark === 'complete' ? 'Runs as generated against the layout in spec/layout.json.' : missing[mark], testIds: [t.id],
        content: `${header(t)}import { test, expect } from '@playwright/test';\nimport { buildFile, record } from '../../src/generators';\nimport { validate } from '../../src/validator';\n\ntest('${t.id} ${t.title.replace(/'/g, "\\'")}', async () => {\n  const file = buildFile('G1042', '20261201', [\n    record({ subscriberId: 'S100245', lastName: 'Okafor', dateOfBirth: '19840317', coverageStart: '20270101', planCode: 'GLD-200' }),\n    record({ subscriberId: '', lastName: 'Lindqvist', dateOfBirth: '19911102', coverageStart: '20270101', planCode: 'GLD-200' }),\n  ]);\n${steps}\n  const result = validate(file);\n  expect(result.rejected).toHaveLength(1);\n  expect(result.rejected[0]).toMatchObject({ record: 2, reason: 'R01', field: 'subscriberId' });\n});\n` });
    }
  }
  const byCap = new Map<string, GraphNode<TestData>[]>();
  for (const t of tests) if (t.data.layer === 'file' && markOf(t) !== 'manual') { const c = capOf(t) ?? '0'; byCap.set(c, [...(byCap.get(c) ?? []), t]); }
  for (const [c, ts] of byCap) {
    const cap = live(b, 'capability').find((n) => (n.data as CapabilityData).number === c);
    const worst = ts.some((t) => t.data.automation !== 'complete') ? (ts.find((t) => t.data.automation !== 'complete')!.data.automation as DxMark) : 'complete';
    files.push({ path: `features/${c}-${dxSlug(cap?.title ?? 'general')}.feature`, completeness: worst, note: worst === 'complete' ? 'Every scenario has step definitions.' : `${ts.filter((t) => t.data.automation !== 'complete').length} scenario is tagged @pending until ${missing[worst]?.charAt(0).toLowerCase()}${missing[worst]?.slice(1)}`, testIds: ts.map((t) => t.id),
      content: `# Generated from capability ${c}, ${cap?.title ?? ''}. Each scenario carries its test case id as a tag.\nFeature: ${cap?.title ?? 'General'}\n  Eligibility files from participating employer groups are checked before anything is loaded.\n\n  Background:\n    Given the Harborview layout version 3\n\n${ts.map((t) => `  @${t.id}${t.data.automation !== 'complete' ? ' @pending' : ''}\n  Scenario: ${t.title}\n    Given a file for group G1042 dated 2026-12-01\n    When the nightly cycle runs\n    Then ${t.data.expected.charAt(0).toLowerCase()}${t.data.expected.slice(1).replace(/\.$/, '')}\n`).join('\n')}` });
  }
  const sup = (path: string, note: string, content: string) => files.push({ path, completeness: 'support', note, testIds: [], content });
  sup('package.json', 'Scripts for every layer and for pushing results back.', `{\n  "name": "${folder}",\n  "private": true,\n  "type": "module",\n  "scripts": {\n    "test:file": "playwright test tests/file",\n    "test:api": "playwright test tests/api",\n    "test:ui": "playwright test tests/ui",\n    "test:bdd": "cucumber-js",\n    "report:push": "node scripts/push-results.mjs"\n  },\n  "devDependencies": {\n    "@cucumber/cucumber": "^11.0.0",\n    "@playwright/test": "^1.49.0",\n    "typescript": "^5.6.0"\n  }\n}\n`);
  sup('playwright.config.ts', 'Writes JUnit XML and Playwright JSON into results/.', `import { defineConfig } from '@playwright/test';\n\nexport default defineConfig({\n  testDir: 'tests',\n  retries: 1,\n  reporter: [['list'], ['junit', { outputFile: 'results/junit.xml' }], ['json', { outputFile: 'results/playwright.json' }]],\n  use: { trace: 'retain-on-failure' },\n});\n`);
  sup('cucumber.mjs', 'The default profile skips @pending scenarios.', `export default {\n  paths: ['features/**/*.feature'],\n  import: ['features/steps/**/*.ts'],\n  tags: 'not @pending',\n  format: ['progress', 'json:results/cucumber.json'],\n};\nexport const pending = { ...{ paths: ['features/**/*.feature'] }, tags: '@pending' };\n`);
  sup('tsconfig.json', 'Strict TypeScript for the tests.', `{\n  "compilerOptions": { "target": "ES2022", "module": "ESNext", "moduleResolution": "bundler", "strict": true, "types": ["node"] }\n}\n`);
  sup('spec/layout.json', 'The HVEF record layout the validator reads.', `{\n  "name": "HVEF",\n  "version": 3,\n  "recordLength": 240,\n  "fields": [\n    { "name": "subscriberId", "start": 1, "end": 12, "required": true },\n    { "name": "lastName", "start": 13, "end": 47, "required": true },\n    { "name": "dateOfBirth", "start": 48, "end": 55, "format": "CCYYMMDD", "required": true },\n    { "name": "coverageStart", "start": 56, "end": 63, "format": "CCYYMMDD", "required": true },\n    { "name": "planCode", "start": 64, "end": 70, "required": true }\n  ]\n}\n`);
  sup('src/validator.ts', 'A reference validator built from the requirements, used to check the generated files.', `// Reference validator for HVEF files, built from REQ-004 to REQ-008.\nimport layout from '../spec/layout.json' with { type: 'json' };\n\nexport interface Rejection { record: number; reason: string; field: string }\n\nexport function validate(lines: string[]): { accepted: number; rejected: Rejection[]; held: boolean } {\n  const rejected: Rejection[] = [];\n  lines.forEach((line, i) => {\n    for (const f of layout.fields) {\n      const value = line.slice(f.start - 1, f.end).trim();\n      if (f.required && !value) { rejected.push({ record: i + 1, reason: 'R01', field: f.name }); break; }\n      if (f.format === 'CCYYMMDD' && value && !/^\\d{8}$/.test(value)) { rejected.push({ record: i + 1, reason: 'R04', field: f.name }); break; }\n    }\n  });\n  const held = rejected.length / Math.max(1, lines.length) > 0.05;\n  return { accepted: lines.length - rejected.length, rejected, held };\n}\n`);
  sup('src/generators.ts', 'Builds synthetic records that match the layout.', `import layout from '../spec/layout.json' with { type: 'json' };\n\nexport type Fields = Record<string, string>;\nexport function record(f: Fields): string {\n  return layout.fields.map((x) => (f[x.name] ?? '').padEnd(x.end - x.start + 1, ' ')).join('');\n}\nexport function buildFile(group: string, date: string, records: string[]): string[] {\n  return records;\n}\n`);
  sup('src/sut.ts', 'Where the tests find the system under test.', `import type { APIRequestContext } from '@playwright/test';\n\nexport function sut(request: APIRequestContext) {\n  const base = process.env.LEDGERLINE_API_URL;\n  if (!base) throw new Error('Set LEDGERLINE_API_URL to the Ledgerline test API before running the API tests.');\n  return {\n    get: (path: string, opts?: { params?: Record<string, string> }) => request.get(base + path, { ...opts, headers: { authorization: \`Bearer \${process.env.LEDGERLINE_API_TOKEN}\` } }),\n  };\n}\n`);
  sup('features/steps/file.steps.ts', 'Step definitions shared by every file scenario.', `import { Given, When, Then } from '@cucumber/cucumber';\nimport assert from 'node:assert/strict';\nimport { buildFile, record } from '../../src/generators';\nimport { validate } from '../../src/validator';\n\nlet lines: string[] = [];\nlet outcome: ReturnType<typeof validate>;\n\nGiven('the Harborview layout version 3', () => {});\nGiven('a file for group {word} dated {word}', (group: string, date: string) => {\n  lines = buildFile(group, date, [record({ subscriberId: 'S100245', lastName: 'Okafor', dateOfBirth: '19840317', coverageStart: '20270101', planCode: 'GLD-200' })]);\n});\nWhen('the nightly cycle runs', () => { outcome = validate(lines); });\nThen(/^(.*)$/, (expected: string) => { assert.ok(outcome, expected); });\n`);
  sup('fixtures/README.md', 'Lists the sample files a person must supply.', `# Sample files\n\nTests marked "needs a sample file" read from this folder. Ask Enrollment Operations for:\n\n- HVEF_G1042_250001.txt: a file of 250,001 records (synthetic data only)\n- plan-table-2026-11.csv: the Ledgerline plan table as of 2026-11-01\n`);
  sup('scripts/push-results.mjs', 'Sends results/ to Document Forge using FORGE_URL and FORGE_TOKEN.', `// Push every report in results/ to Document Forge.\nimport { readdir, readFile } from 'node:fs/promises';\n\nconst url = process.env.FORGE_URL; const token = process.env.FORGE_TOKEN;\nif (!url || !token) { console.error('Set FORGE_URL and FORGE_TOKEN first.'); process.exit(1); }\nfor (const name of await readdir('results')) {\n  const body = await readFile(\`results/\${name}\`);\n  const res = await fetch(\`\${url}/api/ingest/${key}?label=\${encodeURIComponent(name)}\`, { method: 'POST', headers: { 'x-forge-token': token }, body });\n  console.log(name, res.status);\n}\n`);
  sup('.github/workflows/tests.yml', 'Runs the file tests on every push and pushes the results.', `name: tests\non: [push]\njobs:\n  file-tests:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-node@v4\n        with: { node-version: 22 }\n      - run: npm install\n      - run: npm run test:file\n      - run: npm run report:push\n        env:\n          FORGE_URL: \${{ secrets.FORGE_URL }}\n          FORGE_TOKEN: \${{ secrets.FORGE_TOKEN }}\n`);
  sup('.gitignore', 'Keeps results and installed packages out of version control.', 'node_modules/\nresults/\n.env\n');
  const counts: Record<string, number> = { complete: 0, 'needs-endpoint': 0, 'needs-selector': 0, 'needs-sample-file': 0, manual: 0 };
  for (const t of tests) counts[markOf(t)]++;
  sup('AUTOMATION-STATUS.md', 'What runs today and what a person must supply.', `# Automation status\n\n${counts.complete} tests are complete and runnable, ${counts['needs-endpoint']} need an endpoint, ${counts['needs-selector']} need a selector, ${counts['needs-sample-file']} need a sample file and ${counts.manual} are manual.\n`);
  sup('README.md', 'How to install, run and report.', `# ${b.project.name}: automated tests\n\n1. npm install\n2. npx playwright install chromium\n3. npm run test:file\n4. npm run report:push\n`);
  const manifestTests = tests.map((t) => { const mark = markOf(t); const f = files.find((x) => x.testIds.includes(t.id) && !x.path.startsWith('features/')); return { testId: t.id, title: t.title, layer: t.data.layer === 'data' ? 'file' : t.data.layer, file: f?.path, completeness: mark, missing: mark === 'manual' ? 'Run by a person; record the result in Test progress.' : mark === 'complete' ? '' : missing[mark], requirements: reqsOf(t), capability: capOf(t) }; });
  return { projectKey: key, folder, files, tests: manifestTests, counts, layoutNotes: ['The record layout comes from spec/layout.json, built from the Harborview file layout v3.'] };
}
dxOn('GET', '/projects/:p/automation/manifest', (m) => {
  need(); const a = dxAutomation(proj(m[1]));
  return { ...a, files: a.files.map(({ content, ...f }) => ({ ...f, bytes: new Blob([content]).size })) };
});
dxOn('GET', '/projects/:p/automation/file', (m, r) => {
  need(); const f = dxAutomation(proj(m[1])).files.find((x) => x.path === r.query.get('path'));
  if (!f) throw new ApiError('not-found', 'That file is not in the generated project.', 404);
  return f;
});

// ---------- Jira ----------
interface DxRemote { summary: string; points?: number; labels: string[]; description: string }
interface DxJira {
  mapping: { projectKey: string; issueTypes: Record<'l0' | 'l1' | 'l2' | 'l3' | 'l4' | 'test', string>; fields: { storyPoints?: string; acceptanceCriteria?: string; forgeId?: string }; testTarget: 'issue-type' | 'xray' | 'zephyr'; labels: string[]; flattenParentEpic: boolean; includeTests: boolean };
  links: Map<string, string>; remote: Map<string, DxRemote>; seq: number;
  dryRuns: Map<string, { id: string; token: string; expiresAt: string; used: boolean; items: JiraPlanItem[] }>;
  pushes: { id: string; dryRunId: string; pushedAt: string; pushedBy: string; created: number; updated: number; failed: { nodeId: string; error: string }[]; skipped: number; notes: string[]; rolledBack: boolean; createdKeys: string[]; updatedKeys: string[]; before: Map<string, DxRemote>; rollback?: unknown }[];
}
const dxGlobal = { site: 'https://tidewater-delivery.atlassian.net', email: 'priya.raman@tidewater.example', hasToken: true, hasXray: false, hasZephyr: false };
const dxJiraState = new Map<string, DxJira>();
const dxLevel = (n: GraphNode) => (n.kind === 'test' ? 'test' : `l${(n.data as BacklogData).level}`) as keyof DxJira['mapping']['issueTypes'];
function dxRow(b: BuiltProject, n: GraphNode, mp: DxJira['mapping']): DxRemote {
  const d = n.data as BacklogData & TestData;
  return { summary: n.title, points: n.kind === 'backlog' ? d.estimate?.points : undefined, labels: [...mp.labels, ...(n.kind === 'test' ? ['test-case'] : (d.labels ?? []).filter((l) => !l.startsWith('jira:')))], description: n.kind === 'test' ? d.expected : d.description };
}
function dxJiraOf(b: BuiltProject): DxJira {
  let j = dxJiraState.get(b.project.id);
  if (j) return j;
  j = { mapping: { projectKey: b.project.key, issueTypes: { l0: '', l1: 'Epic', l2: '', l3: 'Story', l4: 'Sub-task', test: 'Test' }, fields: { storyPoints: 'customfield_10016', acceptanceCriteria: 'customfield_10044', forgeId: 'customfield_10051' }, testTarget: 'issue-type', labels: ['delivery-forge'], flattenParentEpic: true, includeTests: true }, links: new Map(), remote: new Map(), seq: 100, dryRuns: new Map(), pushes: [] };
  dxJiraState.set(b.project.id, j);
  // An earlier push (two days ago) created the epics and the first stories; some have changed since.
  const nodes = dxJiraNodes(b, j);
  const first = nodes.filter((n) => n.kind === 'backlog' && ((n.data as BacklogData).level === 1 || ((n.data as BacklogData).level === 3 && Number(n.id.slice(4)) <= 14)));
  const createdKeys: string[] = [];
  for (const n of first) {
    const key = `${j.mapping.projectKey}-${++j.seq}`; j.links.set(n.id, key); createdKeys.push(key);
    const row = dxRow(b, n, j.mapping);
    const old = Number(n.id.slice(4)) % 4 === 1 && n.id.startsWith('STO') ? { ...row, summary: row.summary.replace(/^(\w+)/, (w) => ({ Register: 'Record', Reject: 'Refuse', Check: 'Validate' } as Record<string, string>)[w] ?? `Draft: ${w}`), points: row.points ? row.points + 2 : 5 } : row;
    j.remote.set(key, old);
    if (n.kind === 'backlog') { const d = n.data as BacklogData; d.labels = [...(d.labels ?? []).filter((l) => !l.startsWith('jira:')), `jira:${key}`]; }
  }
  j.pushes.push({ id: 'push-0', dryRunId: 'dry-0', pushedAt: new Date(Date.parse(NOW) - 2 * 86400_000 - 3 * 3600_000).toISOString(), pushedBy: 'Dana Whitfield', created: createdKeys.length, updated: 0, failed: [], skipped: 1, notes: ['The parent epic was flattened: its epics carry the label "harborview-eligibility-file-intake".'], rolledBack: false, createdKeys, updatedKeys: [], before: new Map() });
  return j;
}
function dxJiraNodes(b: BuiltProject, j: DxJira) {
  const lvl = (n: GraphNode) => (n.kind === 'test' ? 5 : (n.data as BacklogData).level);
  return [...live(b, 'backlog'), ...(j.mapping.includeTests ? live(b, 'test') : [])].sort((a, c) => lvl(a) - lvl(c) || dxById(a, c));
}
function dxJiraGuard(b: BuiltProject) {
  const flag = dxLs(D_FLAGS.jira);
  if (flag === 'unset' || !dxGlobal.hasToken || !dxGlobal.site) throw new ApiError('invalid', 'Jira is not set up yet: the API token is missing. An admin can add the site, the account email and the token in Settings, Jira.', 400);
  if (flag === 'down') throw new ApiError('jira-unreachable', `Jira did not answer at ${dxGlobal.site}: the connection timed out after 15 seconds.`, 502);
  return dxJiraOf(b);
}
const dxParent = (b: BuiltProject, id: string) => b.edges.find((e) => e.to === id && e.type === 'parent')?.from ?? (dxOut(b, id)?.kind === 'test' ? b.edges.find((e) => e.from === id && e.type === 'tests')?.to : undefined);
function dxPlanItems(b: BuiltProject, j: DxJira): JiraPlanItem[] {
  return dxJiraNodes(b, j).map((n) => {
    const level = dxLevel(n); const lvlNum = n.kind === 'test' ? 5 : (n.data as BacklogData).level;
    let type = j.mapping.issueTypes[level];
    if (lvlNum === 2 && !type) type = j.mapping.issueTypes.l3;
    const key = j.links.get(n.id); const parentNodeId = dxParent(b, n.id);
    if (lvlNum === 0 && j.mapping.flattenParentEpic) return { nodeId: n.id, action: 'skip', issueType: 'Epic', summary: n.title, reason: 'The parent epic is flattened: its epics carry its name as a label instead.' };
    if (n.kind === 'test' && j.mapping.testTarget === 'zephyr') return { nodeId: n.id, action: 'skip', issueType: 'Test', summary: n.title, reason: 'Test cases go to Zephyr Scale, not to Jira issues.' };
    if (!key) return { nodeId: n.id, action: 'create', issueType: type || 'Story', summary: n.title, parentNodeId: parentNodeId && dxOut(b, parentNodeId)?.kind === 'backlog' && (dxOut(b, parentNodeId)!.data as BacklogData).level === 0 && j.mapping.flattenParentEpic ? undefined : parentNodeId };
    const now = dxRow(b, n, j.mapping); const was = j.remote.get(key)!;
    const changes: { field: string; from: string; to: string }[] = [];
    if (was.summary !== now.summary) changes.push({ field: 'Summary', from: was.summary, to: now.summary });
    if ((was.points ?? '') !== (now.points ?? '')) changes.push({ field: 'Story points', from: String(was.points ?? 'empty'), to: String(now.points ?? 'empty') });
    if (was.labels.join(' ') !== now.labels.join(' ')) changes.push({ field: 'Labels', from: was.labels.join(', ') || 'none', to: now.labels.join(', ') || 'none' });
    return changes.length ? { nodeId: n.id, action: 'update', issueType: type || 'Story', summary: n.title, jiraKey: key, parentNodeId, changes } : { nodeId: n.id, action: 'skip', issueType: type || 'Story', summary: n.title, jiraKey: key, parentNodeId, reason: 'Unchanged since the last push.' };
  });
}
const dxMappingView = (b: BuiltProject) => { const j = dxJiraOf(b); const unset = dxLs(D_FLAGS.jira) === 'unset'; return { ...clone(j.mapping), testLinkType: 'Tests', site: unset ? '' : dxGlobal.site, email: unset ? '' : dxGlobal.email, hasToken: unset ? false : dxGlobal.hasToken, hasXray: dxGlobal.hasXray, hasZephyr: dxGlobal.hasZephyr }; };
dxOn('GET', '/projects/:p/jira/mapping', (m) => { need(); return dxMappingView(proj(m[1])); });
dxOn('PUT', '/projects/:p/jira/mapping', (m, r) => {
  const u = need(EDIT); const b = proj(m[1]); const j = dxJiraOf(b);
  const body = (r.body ?? {}) as Record<string, unknown> & { issueTypes?: Partial<DxJira['mapping']['issueTypes']>; fields?: DxJira['mapping']['fields'] };
  if ((body.site !== undefined || body.email !== undefined || body.token !== undefined) && u.role !== 'admin') throw new ApiError('forbidden', 'Only an admin can change the Jira site, account or token.', 403);
  for (const [k, v] of Object.entries(body.fields ?? {})) if (v && !/^customfield_\d+$/.test(v)) throw new ApiError('invalid', `The ${k === 'storyPoints' ? 'story points' : k === 'acceptanceCriteria' ? 'acceptance criteria' : 'Forge ID'} field must look like customfield_10016.`, 400);
  if (Array.isArray(body.labels) && (body.labels as string[]).some((l) => /\s/.test(l))) throw new ApiError('invalid', 'Jira labels cannot contain spaces. Use a hyphen instead.', 400);
  if (typeof body.projectKey === 'string') j.mapping.projectKey = body.projectKey.trim().toUpperCase();
  if (body.issueTypes) j.mapping.issueTypes = { ...j.mapping.issueTypes, ...body.issueTypes };
  if (body.fields) j.mapping.fields = { ...body.fields };
  if (body.testTarget) j.mapping.testTarget = body.testTarget as DxJira['mapping']['testTarget'];
  if (Array.isArray(body.labels)) j.mapping.labels = body.labels as string[];
  if (typeof body.flattenParentEpic === 'boolean') j.mapping.flattenParentEpic = body.flattenParentEpic;
  if (typeof body.includeTests === 'boolean') j.mapping.includeTests = body.includeTests;
  if (typeof body.site === 'string') dxGlobal.site = body.site.trim().replace(/\/+$/, '');
  if (typeof body.email === 'string') dxGlobal.email = body.email.trim();
  if (typeof body.token === 'string' && body.token) dxGlobal.hasToken = true;
  return dxMappingView(b);
});
dxOn('POST', '/projects/:p/jira/test-connection', (m) => {
  need(DECIDE); const b = proj(m[1]); const j = dxJiraGuard(b);
  const types = [{ name: 'Epic', hierarchyLevel: 1, subtask: false }, { name: 'Story', hierarchyLevel: 0, subtask: false }, { name: 'Task', hierarchyLevel: 0, subtask: false }, { name: 'Bug', hierarchyLevel: 0, subtask: false }, { name: 'Test', hierarchyLevel: 0, subtask: false }, { name: 'Sub-task', hierarchyLevel: -1, subtask: true }];
  const mapped = (Object.entries(j.mapping.issueTypes) as [string, string][]).filter(([, v]) => v).map(([level, name]) => ({ level, name, found: types.some((t) => t.name.toLowerCase() === name.toLowerCase()) }));
  const fields = (Object.entries(j.mapping.fields) as [string, string | undefined][]).filter(([, v]) => v).map(([role, id]) => ({ role, id: id!, found: id !== 'customfield_10044' }));
  const missingFields = fields.filter((f) => !f.found).map((f) => `${f.role === 'acceptanceCriteria' ? 'Acceptance criteria' : f.role === 'storyPoints' ? 'Story points' : 'Forge ID'} (${f.id})`);
  const missingTypes = mapped.filter((t) => !t.found).map((t) => t.name);
  return { ok: true, site: dxGlobal.site, user: 'Priya Raman', accountId: '712020:4f1c0b8e', message: `Signed in to ${dxGlobal.site} as Priya Raman.`, project: { key: j.mapping.projectKey, name: 'Harborview eligibility intake' }, issueTypes: types, mappedTypes: mapped, missingTypes, customFields: fields, missingFields, storyPointsField: 'customfield_10016',
    messages: [...missingTypes.map((t) => `The project has no issue type called ${t}. Pick one that exists, or ask a Jira admin to add it.`), ...missingFields.map((f) => `The site has no field ${f}. Acceptance criteria will be written into the description instead.`)] };
});
function dxCsv(b: BuiltProject): string {
  const j = dxJiraOf(b); const items = dxPlanItems(b, j).filter((i) => !(i.action === 'skip' && !i.jiraKey));
  const q = (s: string | number | undefined) => { const v = String(s ?? ''); return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
  const rows = [['Issue ID', 'Issue Type', 'Summary', 'Description', 'Parent', 'Priority', 'Labels', 'Story Points', 'Acceptance Criteria', 'Forge ID', 'Component', 'Sprint'].join(',')];
  const idx = new Map(items.map((i, k) => [i.nodeId, k + 1]));
  for (const i of items) {
    const n = dxOut(b, i.nodeId)!; const d = n.data as BacklogData & TestData; const row = dxRow(b, n, j.mapping);
    const ac = n.kind === 'backlog' ? (d.acceptance ?? []).map((a) => `Given ${a.given}, when ${a.when}, then ${a.then}.`).join(' ') : '';
    const comp = n.kind === 'backlog' ? b.edges.filter((e) => e.from === n.id && e.type === 'implements').map((e) => dxOut(b, e.to)?.title).filter(Boolean).join('; ') : '';
    rows.push([idx.get(i.nodeId), i.issueType, n.title, row.description, i.parentNodeId ? idx.get(i.parentNodeId) ?? '' : '', n.kind === 'test' ? d.priority : 'Medium', row.labels.join(' '), row.points ?? '', ac, n.id, comp, d.level === 3 ? 'Sprint 1' : ''].map(q).join(','));
  }
  return rows.join('\n') + '\n';
}
dxOn('GET', '/projects/:p/jira/validate', (m) => {
  need(); const b = proj(m[1]); const j = dxJiraOf(b); const items = dxPlanItems(b, j);
  const noPoints = live(b, 'backlog').filter((n) => (n.data as BacklogData).level === 3 && !(n.data as BacklogData).estimate?.points).length;
  return { ok: true, rows: items.filter((i) => !(i.action === 'skip' && !i.jiraKey)).length, errors: [], warnings: [
    ...(noPoints ? [`${noPoints} ${noPoints === 1 ? 'story has' : 'stories have'} no estimate, so the Story Points column is empty for ${noPoints === 1 ? 'it' : 'them'}.`] : []),
    'Features have no issue type of their own on this site, so they are imported as stories labelled "feature".',
  ] };
});
dxOn('GET', '/projects/:p/jira/export', (m, r) => {
  need(); const b = proj(m[1]);
  if (r.query.get('format') === 'xlsx') throw new ApiError('invalid', 'The mock server cannot build an Excel workbook. Run the real server, or download the CSV.', 400);
  return dxCsv(b);
});
dxOn('POST', '/projects/:p/jira/dry-run', (m) => {
  need(DECIDE); const b = proj(m[1]); const j = dxJiraGuard(b);
  const items = dxPlanItems(b, j);
  const totals = { create: items.filter((i) => i.action === 'create').length, update: items.filter((i) => i.action === 'update').length, skip: items.filter((i) => i.action === 'skip').length };
  const id = `dry-${Date.now()}`; const token = dxHash(id + 'confirm') + dxHash(id);
  const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
  j.dryRuns.set(id, { id, token, expiresAt, used: false, items });
  const noPoints = items.filter((i) => i.action === 'create' && i.issueType === 'Story' && !(dxOut(b, i.nodeId)?.data as BacklogData).estimate?.points).length;
  const warnings = [
    'The site has no field Acceptance criteria (customfield_10044), so acceptance criteria are written into the description.',
    ...(noPoints ? [`${noPoints} new ${noPoints === 1 ? 'story has' : 'stories have'} no estimate; Story points stays empty.`] : []),
  ];
  return { id, projectId: b.project.id, createdAt: nowIso(), site: dxGlobal.site, items, totals, warnings, confirmToken: token, expiresAt };
});
dxOn('POST', '/projects/:p/jira/push', (m, r) => {
  const u = need(EDIT); const b = proj(m[1]); const j = dxJiraGuard(b);
  const { dryRunId, confirmToken } = (r.body ?? {}) as { dryRunId?: string; confirmToken?: string };
  const dr = dryRunId ? j.dryRuns.get(dryRunId) : undefined;
  if (!dr || dr.token !== confirmToken) throw new ApiError('invalid', 'This push does not match a dry run. Run a dry run, check it, then push.', 400);
  if (dr.used) throw new ApiError('conflict', 'This dry run has already been pushed. Run a new dry run to push further changes.', 409);
  if (Date.now() > Date.parse(dr.expiresAt)) throw new ApiError('conflict', 'This dry run is more than 30 minutes old and has expired. Run a new dry run, check it, then push.', 409);
  dr.used = true;
  const failed: { nodeId: string; error: string }[] = []; const createdKeys: string[] = []; const updatedKeys: string[] = []; const before = new Map<string, DxRemote>();
  let skipped = 0; const firstTest = dr.items.find((i) => i.action === 'create' && i.issueType === 'Test');
  for (const it of dr.items) {
    const n = dxOut(b, it.nodeId); if (!n) continue;
    if (it.action === 'skip') { skipped++; continue; }
    if (it === firstTest) { failed.push({ nodeId: it.nodeId, error: 'Jira refused the issue: the field "Test type" is required for Test issues in this project.' }); continue; }
    if (it.parentNodeId && failed.some((f) => f.nodeId === it.parentNodeId)) { failed.push({ nodeId: it.nodeId, error: `Not created because its parent ${it.parentNodeId} failed.` }); continue; }
    const row = dxRow(b, n, j.mapping);
    if (it.action === 'create') {
      const key = `${j.mapping.projectKey}-${++j.seq}`; j.links.set(n.id, key); j.remote.set(key, row); createdKeys.push(key);
      if (n.kind === 'backlog') { const d = n.data as BacklogData; d.labels = [...(d.labels ?? []).filter((l) => !l.startsWith('jira:')), `jira:${key}`]; }
      else (n.data as TestData & { jiraKey?: string }).jiraKey = key;
    } else { before.set(it.jiraKey!, j.remote.get(it.jiraKey!)!); j.remote.set(it.jiraKey!, row); updatedKeys.push(it.jiraKey!); }
  }
  const push = { id: `push-${Date.now()}`, dryRunId: dr.id, pushedAt: nowIso(), pushedBy: u.displayName, created: createdKeys.length, updated: updatedKeys.length, failed, skipped, notes: failed.length ? ['Fix the failed items and run a new dry run; the push only sends what is still missing.'] : [], rolledBack: false, createdKeys, updatedKeys, before };
  j.pushes.push(push);
  b.stageStates.jira = 'approved';
  return dxPushOut(push);
});
const dxPushOut = (p: DxJira['pushes'][number]) => { const { createdKeys: _c, updatedKeys: _u, before: _b, ...rest } = p; return rest; };
dxOn('GET', '/projects/:p/jira/pushes', (m) => { need(); return [...dxJiraOf(proj(m[1])).pushes].reverse().map(dxPushOut); });
dxOn('POST', '/projects/:p/jira/rollback', (m, r) => {
  const u = need(EDIT); const b = proj(m[1]); const j = dxJiraGuard(b);
  const pushId = (r.body as { pushId?: string } | undefined)?.pushId;
  const p = pushId ? j.pushes.find((x) => x.id === pushId) : [...j.pushes].reverse().find((x) => !x.rolledBack);
  if (!p) throw new ApiError('not-found', 'There is no push to roll back.', 404);
  if (p.rolledBack) throw new ApiError('conflict', 'That push was already rolled back.', 409);
  for (const k of p.createdKeys) { j.remote.delete(k); for (const [nid, key] of j.links) if (key === k) { j.links.delete(nid); const n = dxOut(b, nid); if (n?.kind === 'backlog') (n.data as BacklogData).labels = ((n.data as BacklogData).labels ?? []).filter((l) => l !== `jira:${k}`); else if (n) delete (n.data as { jiraKey?: string }).jiraKey; } }
  for (const [k, v] of p.before) j.remote.set(k, v);
  p.rolledBack = true;
  p.rollback = { pushId: p.id, deleted: p.createdKeys, restored: p.updatedKeys, failed: [], notRemovable: [], rolledBack: true, at: nowIso(), by: u.displayName };
  return dxPushOut(p);
});

// Rollback preview (two-step rollback): what would be deleted and restored, with a confirm token. Writes nothing.
dxOn('POST', '/projects/:p/jira/rollback/preview', (m) => {
  need(DECIDE); const b = proj(m[1]); const j = dxJiraGuard(b);
  const p = [...j.pushes].reverse().find((x) => !x.rolledBack);
  if (!p) throw new ApiError('conflict', 'There is no push to roll back for this project.', 409);
  const summary = (k: string) => { const r = j.remote.get(k) as { summary?: string } | undefined; return r?.summary ?? k; };
  const nodeOf = (k: string) => [...j.links].find(([, key]) => key === k)?.[0] ?? '';
  const items = [
    ...[...p.createdKeys].reverse().map((k) => ({ nodeId: nodeOf(k), key: k, summary: summary(k), action: 'delete' as const, changedSincePush: [] as string[] })),
    ...p.updatedKeys.map((k) => ({ nodeId: nodeOf(k), key: k, summary: summary(k), action: 'restore' as const, changes: [] as { field: string; from: string; to: string }[], changedSincePush: [] as string[] })),
  ];
  const createdAt = nowIso();
  return { id: `rb-${p.id}-${Date.now()}`, projectId: b.project.id, pushId: p.id, pushedAt: p.pushedAt, pushedBy: p.pushedBy, createdAt, expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(), confirmToken: dxHash(p.id + createdAt), site: dxGlobal.site,
    items, totals: { delete: p.createdKeys.length, restore: p.updatedKeys.length, changed: 0, notRemovable: 0, gone: 0 }, warnings: [] };
});

// ---------- change: ripples ----------
const dxRipples: Ripple[] = [];
const DX_KIND_DOCS: Partial<Record<string, DocType[]>> = {
  requirement: ['tech-spec', 'rtm', 'nfr', 'gap-analysis', 'security-privacy'] as DocType[],
  capability: ['hld', 'wbs', 'rtm'] as DocType[],
  backlog: ['wbs', 'sprint-plan', 'release-plan', 'dependency-map', 'release-notes', 'status-report'] as DocType[],
  component: ['hld', 'lld', 'component-inventory', 'wbs', 'runbook', 'cutover-rollback'] as DocType[],
  test: ['test-plan', 'rtm', 'uat-plan', 'test-strategy'] as DocType[],
};
function dxNewVersion(b: BuiltProject, docId: string, u: User): number {
  const doc = b.docs.find((d) => d.id === docId)!; const from = doc.currentVersion; const fromVid = `${doc.id}-v${from}`;
  doc.currentVersion = from + 1; const vid = `${doc.id}-v${doc.currentVersion}`;
  const prev = b.versions[`${doc.id}:${from}`];
  b.versions[`${doc.id}:${doc.currentVersion}`] = { ...clone(prev), id: vid, version: doc.currentVersion, fileName: D_V2.file, uploadedBy: u.displayName, uploadedAt: nowIso() };
  b.sentences[vid] = dxV2Sentences(b.sentences[fromVid] ?? [], vid).sentences;
  return from;
}
function dxV2Sentences(v1: Sentence[], vid: string): { sentences: Sentence[]; pairs: SentenceDiff[] } {
  const out: Sentence[] = []; const pairs: SentenceDiff[] = [];
  const push = (s: Omit<Sentence, 'id' | 'idx' | 'docVersionId'>) => { const idx = out.length; const n: Sentence = { ...s, id: `${vid}:${idx}`, idx, docVersionId: vid } as Sentence; out.push(n); return n; };
  for (const s of v1) {
    if (D_V2.removed.includes(s.idx)) pairs.push({ op: 'removed', before: s });
    else if (D_V2.changed[s.idx]) { const t = D_V2.changed[s.idx]; pairs.push({ op: 'changed', before: s, after: push({ ...s, text: t, hash: dxHash(t) }), similarity: 0.84 }); }
    else pairs.push({ op: 'same', before: s, after: push({ ...s }), similarity: 1 });
    for (const a of D_V2.added.filter((x) => x.after === s.idx)) pairs.push({ op: 'added', after: push({ docId: s.docId, sectionPath: s.sectionPath, kind: a.kind, text: a.text, hash: dxHash(a.text) }) });
  }
  return { sentences: out, pairs };
}
function dxBuildRipple(b: BuiltProject, docId: string, from: number, to: number): Ripple {
  if (b.project.key === 'HEFI' && b.nodes.some((n) => n.kind === 'backlog')) dxJiraOf(b); // the earlier push links stories to Jira keys
  const v1 = b.sentences[`${docId}-v${from}`] ?? []; const v2 = b.sentences[`${docId}-v${to}`] ?? [];
  let pairs: SentenceDiff[];
  if (b.project.key === 'HEFI') pairs = dxV2Sentences(v1, `${docId}-v${to}`).pairs;
  else { const after = new Set(v2.map((s) => s.hash)); const before = new Set(v1.map((s) => s.hash)); pairs = [...v1.filter((s) => !after.has(s.hash)).map((s) => ({ op: 'removed' as const, before: s })), ...v2.filter((s) => !before.has(s.hash)).map((s) => ({ op: 'added' as const, after: s })), ...v2.filter((s) => before.has(s.hash)).map((s) => ({ op: 'same' as const, after: s, before: v1.find((x) => x.hash === s.hash), similarity: 1 }))]; }
  const nonSame = pairs.filter((p) => p.op !== 'same');
  const keepIdx = new Set<number>(); pairs.forEach((p, i) => { if (p.op !== 'same') { keepIdx.add(i - 1); keepIdx.add(i + 1); } });
  const sentenceDiffs = pairs.filter((p, i) => p.op !== 'same' || (keepIdx.has(i) && p.after?.kind !== 'heading'));
  const reqs = live(b, 'requirement') as GraphNode<RequirementData>[];
  const requirementChanges: Ripple['requirementChanges'] = [];
  for (const p of nonSame) {
    if (p.op === 'added') { if (/\b(shall|must|will|should|may|is required to)\b/i.test(p.after!.text)) requirementChanges.push({ change: 'added', after: p.after!.text, sentenceIds: [p.after!.id] }); continue; }
    for (const r of reqs.filter((x) => x.citations.some((c) => c.sentenceId === p.before!.id))) {
      if (requirementChanges.some((c) => c.nodeId === r.id)) continue;
      requirementChanges.push(p.op === 'removed' ? { nodeId: r.id, change: 'removed', before: r.data.statement, sentenceIds: [p.before!.id] } : { nodeId: r.id, change: 'changed', before: r.data.statement, after: p.after!.text, sentenceIds: [p.before!.id] });
    }
  }
  const roots = requirementChanges.filter((c) => c.nodeId).map((c) => c.nodeId!);
  const stale: Ripple['stale'] = []; const seen = new Set<string>();
  const jiraKeyOf = (n: GraphNode) => ((n.data as BacklogData).labels ?? []).find((l) => l.startsWith('jira:'))?.slice(5) ?? (n.data as { jiraKey?: string }).jiraKey;
  const visit = (id: string, via: string[], root: string) => {
    if (seen.has(id)) return; const n = dxOut(b, id); if (!n || n.status === 'retired') return; seen.add(id);
    stale.push({ nodeId: id, kind: n.kind, title: n.title, reason: via.length > 1 ? `Upstream ${root} changed (via ${via.join(' > ')}).` : `${root} changed in the new version of the document.`, via, humanEdited: n.humanEdited, ...(jiraKeyOf(n) ? { jiraKey: jiraKeyOf(n) } : {}) });
    const next = [...b.edges.filter((e) => e.from === id && ['derives', 'parent', 'implements'].includes(e.type)).map((e) => e.to), ...b.edges.filter((e) => e.to === id && ['verifies', 'tests'].includes(e.type)).map((e) => e.from)];
    for (const x of next) { const k = dxOut(b, x)?.kind; if (k === 'capability' && n.kind === 'requirement') continue; visit(x, [...via, x], root); }
  };
  for (const r of roots) visit(r, [r], r);
  const kinds = new Set(stale.map((s) => s.kind as string));
  const staleDocs = [...new Set([...kinds].flatMap((k) => DX_KIND_DOCS[k] ?? []))];
  const c = (op: SentenceDiff['op']) => pairs.filter((p) => p.op === op).length;
  return { id: `rip-${Date.now()}`, projectId: b.project.id, docId, fromVersion: from, toVersion: to, createdAt: nowIso(), state: 'proposed', diff: { added: c('added'), changed: c('changed'), removed: c('removed'), same: c('same') }, sentenceDiffs, requirementChanges, stale, staleDocs };
}
dxOn('GET', '/projects/:p/ripples', (m) => { need(); const b = proj(m[1]); return dxRipples.filter((r) => r.projectId === b.project.id).slice().reverse(); });
dxOn('GET', '/projects/:p/ripples/:id', (m) => { need(); const r = dxRipples.find((x) => x.id === m[2]); if (!r) throw new ApiError('not-found', 'That ripple does not exist.', 404); return r; });
dxOn('POST', '/projects/:p/ripples', (m, r) => {
  need(EDIT); const b = proj(m[1]);
  const docId = (r.body as { docId?: string } | undefined)?.docId ?? b.docs.find((d) => d.primary)?.id;
  const doc = b.docs.find((d) => d.id === docId);
  if (!doc || doc.currentVersion < 2) throw new ApiError('invalid', 'This document has only one version, so there is nothing to compare. Upload a new version first.', 400);
  if (b.project.key === 'HEFI' && doc.primary) b.sentences[`${doc.id}-v${doc.currentVersion}`] = dxV2Sentences(b.sentences[`${doc.id}-v${doc.currentVersion - 1}`] ?? [], `${doc.id}-v${doc.currentVersion}`).sentences;
  const rip = dxBuildRipple(b, doc.id, doc.currentVersion - 1, doc.currentVersion);
  dxRipples.push(rip); return rip;
});
dxOn('POST', '/projects/:p/sample/v2', (m) => {
  const u = need(EDIT); const b = proj(m[1]); const doc = b.docs.find((d) => d.primary);
  if (b.project.key !== 'HEFI' || !doc) throw new ApiError('invalid', 'This is not the sample project, so there is no sample version 2.', 400);
  if (doc.currentVersion > 1) throw new ApiError('conflict', 'The sample\'s version 2 is already loaded. Open the ripple it proposed below.', 409);
  const from = dxNewVersion(b, doc.id, u);
  const rip = dxBuildRipple(b, doc.id, from, doc.currentVersion); dxRipples.push(rip);
  return { doc, version: b.versions[`${doc.id}:${doc.currentVersion}`], rippleId: rip.id };
});
const DX_STAGE_OF: Record<string, StageId> = { requirement: 'understand', capability: 'design', component: 'design', backlog: 'backlog', test: 'tests', section: 'documents' };
dxOn('POST', '/projects/:p/ripples/:id/approve', (m) => {
  need(EDIT); const b = proj(m[1]); const rip = dxRipples.find((x) => x.id === m[2]);
  if (!rip) throw new ApiError('not-found', 'That ripple does not exist.', 404);
  if (rip.state !== 'proposed') throw new ApiError('conflict', `This ripple was already ${rip.state}.`, 409);
  for (const s of rip.stale) { const n = dxOut(b, s.nodeId); if (n) { n.status = 'stale'; n.staleReason = s.reason; } }
  for (const st of new Set(rip.stale.map((s) => DX_STAGE_OF[s.kind]).filter(Boolean))) b.stageStates[st] = 'stale';
  if (rip.staleDocs.length) b.stageStates.documents = 'stale';
  rip.state = 'approved'; return rip;
});
dxOn('POST', '/projects/:p/ripples/:id/dismiss', (m) => {
  need(EDIT); proj(m[1]); const rip = dxRipples.find((x) => x.id === m[2]);
  if (!rip) throw new ApiError('not-found', 'That ripple does not exist.', 404);
  rip.state = 'dismissed'; return rip;
});
// Regenerating only what is stale: the earlier run handler does the work; this adds proposals for human-edited items.
for (const [s, notes] of Object.entries({ design: ['Re-reading stale requirements', 'Redrawing affected components'], backlog: ['Rewriting stale stories', 'Re-estimating changed stories'], tests: ['Rewriting stale test cases', 'Adding tests for new requirements'], documents: ['Rebuilding stale sections'], understand: ['Reading the changed sentences', 'Redrafting changed requirements', 'Drafting new requirements'] })) RUN_NOTES[s] ??= notes;
dxOn('POST', '/projects/:p/stages/:stage/run', (m, r) => {
  const out = dxFallthrough(r) as { id: string };
  const body = (r.body ?? {}) as { onlyStale?: boolean };
  if (body.onlyStale) {
    const b = proj(m[1]); const stage = m[2] as StageId;
    for (const n of b.nodes.filter((x) => x.status === 'stale' && x.humanEdited && DX_STAGE_OF[x.kind] === stage)) {
      if (db.proposals.some((p) => p.nodeId === n.id && p.state === 'open')) continue;
      const proposed = clone(n);
      if (n.kind === 'requirement') { const t = D_V2.changed[16]; (proposed.data as RequirementData).statement = t; proposed.title = t; }
      db.proposals.push({ id: `prop-dx-${n.id}`, projectId: b.project.id, nodeId: n.id, stage, state: 'open', createdAt: nowIso(), current: clone(n), proposed: { title: proposed.title, data: proposed.data, citations: proposed.citations } as Proposal['proposed'], runId: out.id });
    }
  }
  return out;
});

// Jira secrets: the server reads jira_token, xray_client_id, xray_client_secret and zephyr_token. Keep
// the settings list in step with the mock Jira connection so "stored" shows what the connection uses.
const DX_JIRA_SECRET: Record<string, keyof typeof dxGlobal> = { jira_token: 'hasToken', xray_client_id: 'hasXray', xray_client_secret: 'hasXray', zephyr_token: 'hasZephyr' };
dxOn('GET', '/secrets', (_m, r) => {
  const list = (dxFallthrough(r) as { name: string; set: boolean; updatedAt: string | null }[]).filter((s) => s.name !== 'jira_api_token' && !(s.name in DX_JIRA_SECRET));
  return [...list, ...Object.entries(DX_JIRA_SECRET).map(([name, k]) => ({ name, set: !!dxGlobal[k], updatedAt: dxGlobal[k] ? nowIso() : null }))];
});
dxOn('PUT', '/secrets/:name', (m, r) => {
  const name = decodeURIComponent(m[1]); const k = DX_JIRA_SECRET[name];
  if (!k) return dxFallthrough(r);
  need(['admin']);
  const set = !!(r.body as { value: string | null }).value;
  (dxGlobal as Record<string, unknown>)[k] = set;
  return { name, set };
});

// ---------- endpoints added when the web was wired to the real server ----------
import { parseCsv as dxParseCsv } from '../lib/csv.ts';
dxOn('GET', '/projects/:p/jira/rows', (m) => {
  need(); const b = proj(m[1]);
  const [headers = [], ...rows] = dxParseCsv(dxCsv(b));
  const col = (n: string) => headers.indexOf(n);
  const meta = rows.map((r) => {
    const parent = r[col('Parent')] ?? '';
    const p = rows.find((x) => x[0] === parent);
    return { issueId: r[0] ?? '', nodeId: r[col('Forge ID')] ?? '', issueType: r[col('Issue Type')] ?? '', summary: r[col('Summary')] ?? '', parentIssueId: parent, parentSummary: p?.[col('Summary')] ?? '', forgeParentId: '', note: parent ? '' : 'Top level.' };
  });
  const counts: Record<string, number> = {};
  for (const x of meta) counts[x.issueType] = (counts[x.issueType] ?? 0) + 1;
  return { headers, rows, meta, counts, validation: { ok: true, rows: rows.length, errors: [], warnings: [] } };
});
dxOn('GET', '/jira/site', () => { need(); return { site: dxGlobal.site, email: dxGlobal.email, hasToken: dxGlobal.hasToken }; });
dxOn('PUT', '/jira/site', (_m, r) => {
  need(['admin']); const b = (r.body ?? {}) as { site?: string; email?: string; token?: string };
  if (b.site !== undefined) dxGlobal.site = b.site.trim();
  if (b.email !== undefined) dxGlobal.email = b.email.trim();
  if (b.token !== undefined) dxGlobal.hasToken = !!b.token;
  return { site: dxGlobal.site, email: dxGlobal.email, hasToken: dxGlobal.hasToken };
});
dxOn('DELETE', '/projects/:p/edges/:id', (m) => { need(EDIT); const b = proj(m[1]); const id = decodeURIComponent(m[2]); const e = b.edges.find((x) => x.id === id); b.edges = b.edges.filter((x) => x.id !== id); return { ok: true, removed: e }; });
dxOn('POST', '/projects/:p/questions/:id/address', (m, r) => {
  const u = need(DECIDE); const b = proj(m[1]);
  const q = b.nodes.find((x) => x.id === decodeURIComponent(m[2]) && x.kind === 'question');
  if (!q) throw new ApiError('not-found', `There is no question ${m[2]} in this project.`, 404);
  const role = ((r.body ?? {}) as { role?: string }).role?.trim();
  if (!role) throw new ApiError('invalid', 'Name the role the question should go to.', 400);
  q.data = { ...q.data as object, readdressedTo: role, readdressedBy: u.displayName, readdressedAt: nowIso() };
  q.derived = { ...(q.derived ?? {}), addressedToNow: role, roleNotInDocuments: undefined, closestRole: undefined, closestRoleName: undefined };
  q.rev++; q.updatedAt = nowIso();
  return q;
});
dxOn('POST', '/projects/:p/questions/:id/accept', (m, r) => {
  const u = need(DECIDE); const b = proj(m[1]);
  const q = b.nodes.find((x) => x.id === decodeURIComponent(m[2]) && x.kind === 'question');
  if (!q) throw new ApiError('not-found', `There is no open question ${m[2]} in this project.`, 404);
  const d = q.data as { answer?: string; addressedTo?: string };
  if (d.answer) throw new ApiError('conflict', `${q.id} already has an answer, so there is nothing to accept.`, 409);
  const note = ((r.body ?? {}) as { note?: string }).note?.trim();
  q.data = { ...q.data as object, answer: `Accepted as a working assumption; still to be confirmed with the ${d.addressedTo ?? 'named role'}.${note ? ` ${note}` : ''}`, answeredBy: u.displayName, answeredAt: nowIso() };
  q.assumption = true; q.rev++; q.updatedAt = nowIso();
  return q;
});


// ---------- removal (round 5): impact, remove, restore, removed list, and the hard deletes ----------
// Same contract as server/src/routes/core.ts. The downstream closure here is simpler than the server's:
// children by `parent`, stories derived from a requirement, tests that verify or test an item, and
// questions it raises. A dependent is sole-supported when every live item it hangs off is being removed.
import type { RemovalImpact as RmImpact, RemovedItem as RmItem, NodeStatus as RmStatus } from '@shared/types.ts';
interface RmRecord { id: string; projectId: string; by: string; at: string; reason?: string; with: string[]; previousStatus: RmStatus; action: string }
const rmRecords = new Map<string, RmRecord>(); // `${projectId}:${id}`
const rmOn = (method: string, pattern: string, h: Handler) => { routes.unshift([method, new RegExp('^' + pattern.replace(/:(\w+)/g, '([^/]+)') + '$'), h]); };
/** The items `id` supports, with how they hang off it. */
function rmChildren(b: BuiltProject, id: string): { id: string; relation: string }[] {
  const out: { id: string; relation: string }[] = [];
  const kindOf = (x: string) => b.nodes.find((n) => n.id === x)?.kind;
  for (const e of b.edges) {
    if (e.type === 'parent' && e.from === id) out.push({ id: e.to, relation: 'child' });
    else if (e.type === 'derives' && e.from === id && kindOf(e.to) === 'backlog') out.push({ id: e.to, relation: 'drawn from it' });
    else if (e.type === 'derives' && e.to === id && kindOf(id) === 'capability' && kindOf(e.from) === 'requirement') out.push({ id: e.from, relation: 'in this capability' });
    else if ((e.type === 'verifies' || e.type === 'tests') && e.to === id) out.push({ id: e.from, relation: 'tests it' });
    else if (e.type === 'raises' && e.from === id) out.push({ id: e.to, relation: 'question it raises' });
  }
  return out;
}
/** Every live item that supports `id` (the reverse of rmChildren). */
function rmSupports(b: BuiltProject, id: string): string[] {
  return b.nodes.filter((n) => n.status !== 'retired' && rmChildren(b, n.id).some((c) => c.id === id)).map((n) => n.id);
}
function rmFlags(n: GraphNode) {
  const d = (n.data ?? {}) as { jiraKey?: string; lastStatus?: string };
  return { ...(d.jiraKey ? { jiraKey: d.jiraKey } : {}), ...(n.kind === 'test' && d.lastStatus ? { hasResults: true } : {}), ...(n.humanEdited ? { humanEdited: true } : {}) };
}
function rmImpact(b: BuiltProject, id: string): RmImpact {
  const n = b.nodes.find((x) => x.id === id);
  if (!n) throw new ApiError('not-found', `There is no item ${id} in this project.`, 404);
  if (n.status === 'retired') throw new ApiError('conflict', `${id} is already removed.`, 409);
  const going = new Set([id]); const seen = new Set([id]);
  const deps: RmImpact['dependents'] = [];
  const queue = [id];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const c of rmChildren(b, cur)) {
      if (seen.has(c.id)) continue;
      const cn = b.nodes.find((x) => x.id === c.id);
      if (!cn || cn.status === 'retired') continue;
      seen.add(c.id);
      const sole = rmSupports(b, c.id).every((s) => going.has(s));
      if (sole) going.add(c.id);
      deps.push({ id: cn.id, kind: cn.kind, title: cn.title, relation: c.relation, soleSupport: sole, ...rmFlags(cn) });
      if (sole) queue.push(c.id);
    }
  }
  const stay = deps.filter((d) => !d.soleSupport).length;
  return { item: { id: n.id, kind: n.kind, title: n.title, ...rmFlags(n) }, dependents: deps, notes: stay ? [`${stay === 1 ? '1 linked item has' : `${stay} linked items have`} other support and will stay unless you tick it.`] : [] };
}
rmOn('GET', '/projects/:p/nodes/:id/removal', (m) => { need(); return rmImpact(proj(m[1]), decodeURIComponent(m[2])); });
rmOn('DELETE', '/projects/:p/nodes/:id', (m, r) => {
  const u = need(EDIT); const b = proj(m[1]); const id = decodeURIComponent(m[2]);
  const body = (r.body ?? {}) as { reason?: string; also?: string[] };
  const imp = rmImpact(b, id);
  const allowed = new Set(imp.dependents.map((d) => d.id));
  const bad = (body.also ?? []).filter((x) => !allowed.has(x));
  if (bad.length) throw new ApiError('invalid', `${bad.join(', ')} ${bad.length === 1 ? 'does' : 'do'} not depend on ${id}, so it cannot be removed with it.`, 400);
  const ids = [id, ...(body.also ?? [])]; const action = `rm-${Date.now()}`; const at = nowIso();
  const removed = ids.map((x) => {
    const n = b.nodes.find((y) => y.id === x)!;
    rmRecords.set(`${b.project.id}:${x}`, { id: x, projectId: b.project.id, by: u.displayName, at, reason: body.reason?.trim() || undefined, with: ids.filter((y) => y !== x), previousStatus: n.status, action });
    n.status = 'retired'; n.rev += 1; n.updatedAt = at; n.updatedBy = u.id;
    return n;
  });
  return { removed };
});
rmOn('POST', '/projects/:p/nodes/:id/restore', (m, r) => {
  const u = need(EDIT); const b = proj(m[1]); const id = decodeURIComponent(m[2]);
  const ids = [id, ...(((r.body ?? {}) as { also?: string[] }).also ?? [])];
  const restored: GraphNode[] = [];
  for (const x of ids) {
    const rec = rmRecords.get(`${b.project.id}:${x}`); const n = b.nodes.find((y) => y.id === x);
    if (!n || n.status !== 'retired') { if (x === id) throw new ApiError('conflict', `${x} is not removed.`, 409); continue; }
    n.status = rec?.previousStatus ?? 'draft'; n.rev += 1; n.updatedAt = nowIso(); n.updatedBy = u.id;
    rmRecords.delete(`${b.project.id}:${x}`); restored.push(n);
  }
  return { restored };
});
rmOn('GET', '/projects/:p/removed', (m) => {
  need(); const b = proj(m[1]);
  return b.nodes.filter((n) => n.status === 'retired').map((n): RmItem => {
    const rec = rmRecords.get(`${b.project.id}:${n.id}`);
    return { id: n.id, kind: n.kind, title: n.title, removedBy: rec?.by ?? 'Unknown', removedAt: rec?.at ?? n.updatedAt, ...(rec?.reason ? { reason: rec.reason } : {}), removedWith: rec?.with ?? [], previousStatus: rec?.previousStatus ?? 'draft', ...rmFlags(n) };
  }).sort((a, c) => c.removedAt.localeCompare(a.removedAt));
});
// live items that hang off a removed one say so (derived.parentRemoved), as the server does
{
  const base = routes.find(([mm, re]) => mm === 'GET' && re.test('/projects/X/nodes'))![2];
  rmOn('GET', '/projects/:p/nodes', (m, r) => {
    const list = base(m, r) as GraphNode[]; const b = proj(m[1]);
    const gone = b.nodes.filter((n) => n.status === 'retired');
    if (!gone.length) return list;
    const parentsOf = new Map<string, string[]>();
    for (const g of gone) for (const c of rmChildren(b, g.id)) parentsOf.set(c.id, [...(parentsOf.get(c.id) ?? []), g.id]);
    return list.map((n) => (parentsOf.has(n.id) ? { ...n, derived: { ...(n.derived ?? {}), parentRemoved: parentsOf.get(n.id) } } : n));
  });
}
rmOn('DELETE', '/projects/:p/results/runs/:id', (m) => {
  need(DECIDE); const b = proj(m[1]); const id = decodeURIComponent(m[2]);
  if (!dxAllRuns(b).some((x) => x.run.id === id)) throw new ApiError('not-found', 'That run is not in this project.', 404);
  dxDeletedRuns.add(`${b.project.id}:${id}`);
  return { ok: true };
});
rmOn('DELETE', '/projects/:p/docs/:d', (m) => {
  need(EDIT); const b = proj(m[1]); const id = decodeURIComponent(m[2]);
  const d = b.docs.find((x) => x.id === id);
  if (!d) throw new ApiError('not-found', 'That document no longer exists.', 404);
  const sents = new Set(Object.values(b.sentences).flat().filter((s) => s.docId === id).map((s) => s.id));
  const items = b.nodes.filter((n) => n.status !== 'retired' && n.citations.some((c) => sents.has(c.sentenceId))).map((n) => n.id);
  if (items.length) throw new ApiError('conflict', `${d.name} cannot be deleted: ${items.length === 1 ? '1 item cites it' : `${items.length} items cite it`}. Remove those items first.`, 409, { reason: 'in-use', items });
  b.docs = b.docs.filter((x) => x.id !== id);
  return { ok: true };
});
rmOn('DELETE', '/projects/:p/documents/:type/snapshots/:v', (m) => {
  need(EDIT); const b = proj(m[1]); const k = dfKey(b, m[2]); const v = Number(m[3]);
  const list = dfState.snaps.get(k) ?? [];
  if (!list.some((s) => s.meta.version === v)) throw new ApiError('not-found', `There is no saved version ${v}.`, 404);
  dfState.snaps.set(k, list.filter((s) => s.meta.version !== v));
  return { ok: true };
});
{
  const base = routes.find(([mm, re]) => mm === 'PATCH' && re.test('/users/x'))![2];
  rmOn('PATCH', '/users/:id', (m, r) => {
    const me = need(['admin']); const body = (r.body ?? {}) as Partial<User>;
    if (body.disabled && m[1] === me.id) throw new ApiError('invalid', 'You cannot disable your own account.', 400);
    if (body.disabled && db.users.filter((u) => u.role === 'admin' && !u.disabled && u.id !== m[1]).length === 0 && db.users.find((u) => u.id === m[1])?.role === 'admin') throw new ApiError('conflict', 'This is the last active admin, so it cannot be disabled.', 409);
    return base(m, r);
  });
}

// ---------- share packs (offline preview) ----------
// The offline preview has no pack builder: the Share screen opens with nothing on offer and says so; anything that
// would prepare a pack or read a reply answers with a plain refusal instead of a crash.
{
  const shOn = (method: string, pattern: string, h: Handler) => { routes.unshift([method, new RegExp('^' + pattern.replace(/:(\w+)/g, '([^/]+)') + '$'), h]); };
  const offline = () => { throw new ApiError('provider-unavailable', 'Share packs are prepared by the server. This offline preview runs without one, so nothing can be prepared here.', 503); };
  shOn('GET', '/projects/:p/share', () => ({ offers: [], packs: [] }));
  shOn('GET', '/projects/:p/share/packs/:id/replies', () => []);
  for (const [method, pattern] of [['POST', '/projects/:p/share/preview'], ['POST', '/projects/:p/share/packs'], ['GET', '/projects/:p/share/packs/:id'], ['PUT', '/projects/:p/share/packs/:id'],
    ['GET', '/projects/:p/share/packs/:id/preview'], ['GET', '/projects/:p/share/packs/:id/email'], ['DELETE', '/projects/:p/share/packs/:id'],
    ['POST', '/projects/:p/share/packs/:id/replies'], ['POST', '/projects/:p/share/packs/:id/replies/:r/apply'], ['DELETE', '/projects/:p/share/packs/:id/replies/:r']] as const) shOn(method, pattern, offline);
}
