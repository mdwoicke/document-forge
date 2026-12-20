// Drives a Document Forge project through the pipeline over HTTP, the way a person would in the app:
// run each model stage, follow the run to completion, approve the gate, move on.
//
//   node scripts/drive.ts --base http://localhost:4850 --user admin --password <pw> --project HEFI
//        [--provider mock|claude] [--through tests|documents] [--no-approve] [--load-sample] [--reset]
//        [--reuse-recordings] [--expect-replay] [--v2] [--v2-through <stage>] [--results [n]]
//
// --load-sample loads the shipped sample first (--reset deletes and reloads it). --reuse-recordings makes a live
// provider serve exact recorded matches before calling the model (re-recording runs). --expect-replay fails
// unless every model run is a replay with no rule-based drafting. --v2 then uploads BRD v2, approves the
// ripple and regenerates the stale items only. --results loads the recorded test results (all, or runs 1..n).
// Every failure exits with code 1 and says what failed.
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export const MODEL_STAGES = ['understand', 'quality', 'design', 'backlog', 'tests', 'documents'] as const;
export type ModelStage = typeof MODEL_STAGES[number];

export interface DriveOptions {
  base: string;
  user: string;
  password: string;
  project: string;
  provider?: 'mock' | 'claude';
  /** Claude settings applied when provider is claude (transport cli by default). */
  claude?: { transport?: 'cli' | 'api' | 'auto'; cliModel?: string; timeoutMs?: number };
  reuseRecordings?: boolean;
  /** Last stage to run (default documents). */
  through?: ModelStage;
  /** With v2: regenerate the stale items only up to this stage (default: every stage). */
  v2Through?: ModelStage;
  /** false: leave the last stage run waiting for approval (earlier gates are still approved). */
  approve?: boolean;
  /** Load the sample project first; 'reset' deletes and reloads it. */
  loadSample?: boolean | 'reset';
  /** Fail unless every model run is a replay and nothing is drafted by rules. */
  expectReplay?: boolean;
  /** Upload BRD v2 after the first pass, approve the ripple and regenerate the stale items. */
  v2?: boolean;
  /** With v2: make one human edit to a story under BR-027 first (default true). */
  v2Edit?: boolean;
  /** With v2: upload this file as the next version of the primary document instead of the shipped sample v2. */
  v2File?: string;
  /** With v2: the source requirement id whose first story gets the human edit (default BR-027). */
  v2EditRef?: string;
  /** Load recorded test results: true = all runs, a number = runs 1..n. */
  results?: boolean | number;
  pollMs?: number;
  /** Longest a single run may take before the driver gives up (default 3 hours). */
  runTimeoutMs?: number;
  log?: (line: string) => void;
}

export interface StageRunReport {
  stage: string; pass: 'v1' | 'v2'; runId: string; status: string; mode: string; model: string; calls: number;
  created: number; updated: number; flaggedAssumptions: number; seconds: number; note: string;
  inputTokens?: number; outputTokens?: number;
}

export interface DriveSummary {
  projectId: string;
  projectKey: string;
  runs: StageRunReport[];
  counts: Record<string, number>;
  ripple?: { id: string; requirementChanges: unknown[]; stale: { nodeId: string; kind: string }[] };
  results?: { loaded: number; total: number };
  /** The node a person edited before BRD v2 was loaded. */
  humanEdited?: string;
}

interface Run {
  id: string; status: string; mode: string; model: string; calls: number; created: number; updated: number; flaggedAssumptions: number;
  error?: string; progress?: { done: number; total: number; note?: string }; inputTokens?: number; outputTokens?: number;
}

export class DriveError extends Error {}

/** A small cookie-keeping JSON client. */
export class Client {
  base: string;
  cookie = '';
  constructor(base: string) { this.base = base.replace(/\/+$/, ''); }
  async req<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    const send = () => fetch(this.base + path, {
      method,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(this.cookie ? { cookie: this.cookie } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    // A read that fails at the network level (the server was busy laying out a large export) is retried.
    let res: Response | undefined;
    for (let attempt = 0; ; attempt++) {
      try { res = await send(); break; } catch (e) {
        if (method !== 'GET' || attempt >= 8) throw e;
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      }
    }
    const set = res.headers.getSetCookie?.() ?? [];
    for (const c of set) {
      const pair = c.split(';')[0];
      if (pair.includes('=') && !/=\s*$/.test(pair)) this.cookie = pair;
    }
    const text = await res.text();
    let json: unknown;
    try { json = text ? JSON.parse(text) : undefined; } catch { json = text; }
    if (!res.ok) {
      const msg = (json as { error?: { message?: string } })?.error?.message ?? text.slice(0, 300);
      throw new DriveError(`${method} ${path} failed with HTTP ${res.status}: ${msg}`);
    }
    return json as T;
  }
  /** GET a binary download: the body bytes and the response headers. */
  async raw(path: string): Promise<{ body: Buffer; headers: Headers }> {
    const res = await fetch(this.base + path, { headers: this.cookie ? { cookie: this.cookie } : {} });
    const body = Buffer.from(await res.arrayBuffer());
    if (!res.ok) {
      let msg = body.toString('utf8').slice(0, 300);
      try { msg = (JSON.parse(msg) as { error?: { message?: string } }).error?.message ?? msg; } catch { /* keep the text */ }
      throw new DriveError(`GET ${path} failed with HTTP ${res.status}: ${msg}`);
    }
    return { body, headers: res.headers };
  }
  get<T = unknown>(path: string) { return this.req<T>('GET', path); }
  post<T = unknown>(path: string, body: unknown = {}) { return this.req<T>('POST', path, body); }
  put<T = unknown>(path: string, body: unknown = {}) { return this.req<T>('PUT', path, body); }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function drive(opts: DriveOptions): Promise<DriveSummary> {
  const log = opts.log ?? ((l: string) => console.log(l));
  const c = new Client(opts.base);
  await c.post('/api/auth/login', { username: opts.user, password: opts.password });
  log(`Signed in to ${opts.base} as ${opts.user}.`);

  if (opts.provider) {
    const body: Record<string, unknown> = { active: opts.provider, reuseRecordings: opts.reuseRecordings === true };
    if (opts.provider === 'claude') body.claude = { transport: opts.claude?.transport ?? 'cli', ...(opts.claude?.cliModel ? { cliModel: opts.claude.cliModel } : {}), ...(opts.claude?.timeoutMs ? { timeoutMs: opts.claude.timeoutMs } : {}) };
    await c.put('/api/settings/provider', body);
    log(`Provider set to ${opts.provider}${opts.reuseRecordings ? ' (recordings reused where the request is identical)' : ''}.`);
  }

  let key = opts.project;
  if (opts.loadSample) {
    const p = await c.post<{ id: string; key: string; created: boolean; docs: unknown[] }>('/api/projects/sample', { reset: opts.loadSample === 'reset' });
    key = p.key;
    log(`Sample project ${p.key} ${p.created ? 'loaded' : 'already loaded'} with ${p.docs.length} documents.`);
  }
  const project = await c.get<{ id: string; key: string }>(`/api/projects/${encodeURIComponent(key)}`);
  const P = `/api/projects/${encodeURIComponent(project.key)}`;
  const runs: StageRunReport[] = [];
  const approve = opts.approve !== false;

  const stages = await c.get<{ stage: string; state: string }[]>(`${P}/stages`);
  const intake = stages.find((s) => s.stage === 'intake');
  // Intake has to be confirmed before anything can run, so it is approved even with --no-approve.
  if (intake?.state === 'awaiting-approval') {
    await c.post(`${P}/stages/intake/approve`);
    log('Intake approved.');
  }

  const runOne = async (stage: string, pass: 'v1' | 'v2', onlyStale: boolean): Promise<StageRunReport> => {
    const t0 = Date.now();
    log(`${stage}${onlyStale ? ' (stale items only)' : ''}: starting.`);
    let run = await c.post<Run>(`${P}/stages/${stage}/run`, onlyStale ? { onlyStale: true } : {});
    let lastNote = '';
    const limit = opts.runTimeoutMs ?? 3 * 60 * 60 * 1000;
    while (run.status === 'running') {
      if (Date.now() - t0 > limit) throw new DriveError(`${stage} did not finish within ${Math.round(limit / 60000)} minutes.`);
      await sleep(opts.pollMs ?? 2000);
      run = await c.get<Run>(`${P}/runs/${run.id}`);
      const note = run.progress?.note ?? '';
      if (note && note !== lastNote) { log(`  ${stage}: ${note} [${Math.round((Date.now() - t0) / 1000)}s]`); lastNote = note; }
    }
    const report: StageRunReport = {
      stage, pass, runId: run.id, status: run.status, mode: run.mode, model: run.model, calls: run.calls, created: run.created, updated: run.updated,
      flaggedAssumptions: run.flaggedAssumptions, seconds: Math.round((Date.now() - t0) / 100) / 10, note: run.progress?.note ?? '',
      inputTokens: run.inputTokens, outputTokens: run.outputTokens,
    };
    runs.push(report);
    if (run.status !== 'succeeded') throw new DriveError(`${stage} failed: ${run.error ?? 'no reason was given'}`);
    log(`${stage}: ${run.mode}, ${run.calls} call(s), ${run.created} created, ${run.updated} updated, ${run.flaggedAssumptions} flagged, ${report.seconds}s. ${report.note}`);
    if (opts.expectReplay && run.calls > 0 && run.mode !== 'replay') throw new DriveError(`${stage} ran in ${run.mode} mode, but every model run was expected to replay a recording.`);
    if (opts.expectReplay && /built-in rules/.test(report.note)) throw new DriveError(`${stage} drafted part of its output with built-in rules, but every step was expected to replay a recording.`);
    return report;
  };

  const approveGate = async (stage: string) => {
    await c.post(`${P}/stages/${stage}/approve`, stage === 'quality' ? { acceptOpenQuestions: true } : {});
    log(`${stage}: approved${stage === 'quality' ? ' (open questions accepted as assumptions)' : ''}.`);
  };

  const through = opts.through ?? 'documents';
  const last = MODEL_STAGES.indexOf(through);
  for (const stage of MODEL_STAGES.slice(0, last + 1)) {
    const st = (await c.get<{ stage: string; state: string }[]>(`${P}/stages`)).find((s) => s.stage === stage)?.state;
    if (st === 'approved') { log(`${stage}: already approved, skipped.`); continue; }
    await runOne(stage, 'v1', false);
    // --no-approve leaves the last stage waiting for a person; earlier gates must be approved to go on.
    if (approve || stage !== through) await approveGate(stage);
  }
  if (last === MODEL_STAGES.length - 1 && approve) {
    const plan = await c.post<{ totals: { placed: number; stories: number }; sprints: unknown[] }>(`${P}/plan/replan`);
    log(`Plan: ${plan.totals.placed} of ${plan.totals.stories} stories placed in ${plan.sprints.length} sprints.`);
  }

  const summary: DriveSummary = { projectId: project.id, projectKey: project.key, runs, counts: {} };

  if (opts.results) {
    const r = await c.post<{ added: number; loaded: number; total: number }>(`${P}/sample/results`, typeof opts.results === 'number' ? { through: opts.results } : {});
    summary.results = { loaded: r.loaded, total: r.total };
    log(`Results: ${r.added} run(s) added, ${r.loaded} of ${r.total} loaded.`);
  }

  if (opts.v2) {
    // One human edit first, so the regeneration has to propose beside it instead of overwriting it: the first story
    // derived from the processing-time requirement (source BR-027), which version 2 rewords.
    if (opts.v2Edit !== false) {
      const all = await c.get<{ id: string; kind: string; title: string; humanEdited: boolean; data: { level?: number; sourceRef?: string; description?: string } }[]>(`${P}/nodes`);
      const reqIds = new Set(all.filter((n) => n.kind === 'requirement' && n.data.sourceRef === (opts.v2EditRef ?? 'BR-027')).map((n) => n.id));
      const edges = await c.get<{ from: string; to: string; type: string }[]>(`${P}/edges`);
      const storyIds = new Set(edges.filter((e) => e.type === 'derives' && reqIds.has(e.from)).map((e) => e.to));
      const story = all.filter((n) => n.kind === 'backlog' && n.data.level === 3 && storyIds.has(n.id))
        .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }))[0];
      if (story && !story.humanEdited) {
        await c.req('PATCH', `${P}/nodes/${story.id}`, { title: `${story.title} (agreed with Enrollment Operations)`, data: { description: `${story.data.description ?? ''} Reviewed by the product owner before version 2 of the BRD arrived.`.trim() } });
        log(`Human edit: ${story.id} retitled and its description extended, before BRD v2.`);
        summary.humanEdited = story.id;
      }
    }
    let up: { rippleId?: string; rippleError?: string };
    if (opts.v2File) {
      const docs = await c.get<{ id: string; primary: boolean }[]>(`${P}/docs`);
      const primary = docs.find((d) => d.primary);
      if (!primary) throw new DriveError('The project has no primary document to upload a new version of.');
      const { readFileSync } = await import('node:fs');
      const { basename } = await import('node:path');
      const form = new FormData();
      form.append('file', new Blob([readFileSync(opts.v2File)]), basename(opts.v2File));
      form.append('docId', primary.id);
      const res = await fetch(`${c.base}${P}/docs`, { method: 'POST', headers: { cookie: c.cookie }, body: form });
      if (!res.ok) throw new DriveError(`Uploading ${basename(opts.v2File)} failed: ${res.status} ${await res.text()}`);
      up = await res.json() as { rippleId?: string; rippleError?: string };
    } else {
      up = await c.post<{ rippleId?: string; rippleError?: string }>(`${P}/sample/v2`);
    }
    if (!up.rippleId) throw new DriveError(`BRD v2 was uploaded but no change ripple was proposed${up.rippleError ? `: ${up.rippleError}` : '.'}`);
    const ripple = await c.get<{ id: string; requirementChanges: unknown[]; stale: { nodeId: string; kind: string }[] }>(`${P}/ripples/${up.rippleId}`);
    log(`Ripple ${ripple.id}: ${ripple.requirementChanges.length} requirement change(s), ${ripple.stale.length} item(s) would go stale.`);
    summary.ripple = ripple;
    await c.post(`${P}/ripples/${ripple.id}/approve`);
    log('Ripple approved.');
    // Intake has a new version waiting for confirmation.
    const st = (await c.get<{ stage: string; state: string }[]>(`${P}/stages`));
    if (st.find((s) => s.stage === 'intake')?.state === 'awaiting-approval') await c.post(`${P}/stages/intake/approve`);
    const v2Last = MODEL_STAGES.indexOf(opts.v2Through ?? 'documents');
    for (const stage of MODEL_STAGES.slice(0, v2Last + 1)) {
      await runOne(stage, 'v2', true);
      await approveGate(stage);
    }
    if (v2Last === MODEL_STAGES.length - 1) await c.post(`${P}/plan/replan`);
  }

  const nodes = await c.get<{ kind: string; status: string; origin: string; assumption: boolean; data: { level?: number } }[]>(`${P}/nodes`);
  const counts: Record<string, number> = {};
  for (const n of nodes) {
    if (n.status === 'retired') continue;
    const k = n.kind === 'backlog' ? ['backlog-parent', 'epic', 'feature', 'story', 'subtask'][n.data.level ?? 3] ?? 'backlog' : n.kind;
    counts[k] = (counts[k] ?? 0) + 1;
    if (n.assumption) counts['(assumptions)'] = (counts['(assumptions)'] ?? 0) + 1;
    if (n.origin === 'heuristic') counts['(heuristic)'] = (counts['(heuristic)'] ?? 0) + 1;
  }
  summary.counts = counts;
  log('Summary: ' + ['requirement', 'question', 'risk', 'capability', 'component', 'interface', 'data-element', 'mapping', 'flow', 'term', 'epic', 'feature', 'story', 'subtask', 'test', 'section', '(assumptions)', '(heuristic)']
    .map((k) => `${counts[k] ?? 0} ${k}`).join(', ') + '.');
  if (opts.expectReplay && counts['(heuristic)']) throw new DriveError(`${counts['(heuristic)']} item(s) were drafted by built-in rules, but every step was expected to replay a recording.`);
  return summary;
}

// ---------- command line ----------
function parseArgs(argv: string[]): DriveOptions {
  const o: Partial<DriveOptions> & Record<string, unknown> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = argv[++i]; if (v === undefined) throw new DriveError(`${a} needs a value.`); return v; };
    switch (a) {
      case '--base': o.base = val(); break;
      case '--user': o.user = val(); break;
      case '--password': o.password = val(); break;
      case '--project': o.project = val(); break;
      case '--provider': { const v = val(); if (v !== 'mock' && v !== 'claude') throw new DriveError('--provider is mock or claude.'); o.provider = v; break; }
      case '--v2-through': { const v = val() as ModelStage; if (!MODEL_STAGES.includes(v)) throw new DriveError(`--v2-through is one of ${MODEL_STAGES.join(', ')}.`); o.v2Through = v; o.v2 = true; break; }
      case '--through': { const v = val() as ModelStage; if (!MODEL_STAGES.includes(v)) throw new DriveError(`--through is one of ${MODEL_STAGES.join(', ')}.`); o.through = v; break; }
      case '--no-approve': o.approve = false; break;
      case '--load-sample': o.loadSample = o.loadSample === 'reset' ? 'reset' : true; break;
      case '--reset': o.loadSample = 'reset'; break;
      case '--reuse-recordings': o.reuseRecordings = true; break;
      case '--expect-replay': o.expectReplay = true; break;
      case '--v2': o.v2 = true; break;
      case '--v2-file': o.v2File = val(); o.v2 = true; break;
      case '--v2-edit-ref': o.v2EditRef = val(); break;
      case '--no-v2-edit': o.v2Edit = false; break;
      case '--results': { const n = Number(argv[i + 1]); if (argv[i + 1] && Number.isInteger(n)) { o.results = n; i++; } else o.results = true; break; }
      case '--cli-model': o.claude = { ...(o.claude ?? {}), cliModel: val() }; break;
      case '--claude-timeout-min': o.claude = { ...(o.claude ?? {}), timeoutMs: Number(val()) * 60_000 }; break;
      default: throw new DriveError(`Unknown option ${a}.`);
    }
  }
  o.password ??= process.env.FORGE_DEMO_PASSWORD;
  o.project ??= 'HEFI';
  for (const k of ['base', 'user', 'password'] as const) if (!o[k]) throw new DriveError(`--${k} is required.`);
  return o as DriveOptions;
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  const t0 = Date.now();
  let opts: DriveOptions;
  try { opts = parseArgs(process.argv.slice(2)); } catch (e) { console.error((e as Error).message); process.exit(2); }
  drive(opts).then((s) => {
    console.log(`\nDone in ${Math.round((Date.now() - t0) / 1000)}s.`);
    console.log(JSON.stringify({ runs: s.runs, counts: s.counts, ripple: s.ripple ? { id: s.ripple.id, requirementChanges: s.ripple.requirementChanges.length, stale: s.ripple.stale.length } : undefined, results: s.results }, null, 2));
  }).catch((e) => {
    console.error(`\nDRIVE FAILED: ${(e as Error).message}`);
    process.exit(1);
  });
}
