// Pipeline and governance routes over real HTTP on port 0, with the real core app on a temp data dir.
import { test, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Run } from '../../../shared/types.ts';
import type { RunPreviewEvent } from '../../../shared/runpreview.ts';
import type { CompleteRequest, ProviderHub } from '../providers/types.ts';
import { createApp, type CoreCtx } from '../app.ts';
import { addDoc } from '../pipeline/testing/fake.ts';
import { BRD_V1, setupProject } from '../pipeline/testing/fixture.ts';

const PASSWORD = 'demo-password-for-tests';
let dir: string; let server: Server; let ctx: CoreCtx; let close: () => void; let base: string;
const jars: Record<string, string> = {};

async function call(method: string, path: string, opts: { as?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (opts.as && jars[opts.as]) headers.cookie = jars[opts.as];
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + path, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
  const text = await res.text();
  let json: any; try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: res.status, json, text };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'forge-pipeline-routes-'));
  process.env.FORGE_DEMO_PASSWORD = PASSWORD;
  const made = await createApp({ dataDir: dir, areas: ['pipeline', 'governance'], providers: false, quiet: true });
  ctx = made.ctx; close = made.close;
  expect(ctx.areas.filter((a) => a.state !== 'mounted')).toEqual([]);
  server = made.app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => server.once('listening', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const u of ['admin', 'author', 'reviewer', 'viewer']) {
    const res = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: u, password: PASSWORD }) });
    jars[u] = (res.headers.get('set-cookie') ?? '').split(';')[0];
  }
});

afterAll(async () => {
  delete process.env.FORGE_DEMO_PASSWORD;
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function waitDone(key: string, runId: string): Promise<Run> {
  for (let i = 0; i < 100; i++) {
    const r = await call('GET', `/api/projects/${key}/runs/${runId}`, { as: 'viewer' });
    if (r.json.status !== 'running') return r.json;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error('run did not finish');
}

test('run, watch, approve, ripple, cards and evals over HTTP', async () => {
  const project = setupProject(ctx.repo, 'Routes project');
  const key = project.key;

  expect((await call('POST', `/api/projects/${key}/stages/understand/run`, { as: 'author', body: {} })).json.error.message).toMatch(/locked until the Intake stage/);
  expect((await call('POST', `/api/projects/${key}/stages/intake/approve`, { as: 'viewer' })).status).toBe(403);
  expect((await call('POST', `/api/projects/${key}/stages/intake/approve`, { as: 'reviewer' })).status).toBe(200);
  expect((await call('POST', `/api/projects/${key}/stages/understand/run`, { as: 'reviewer', body: {} })).status).toBe(403);
  expect((await call('POST', `/api/projects/${key}/stages/nonsense/run`, { as: 'author', body: {} })).status).toBe(400);

  // No recordings for this document, so the default provider falls back to built-in rules (or the hub is absent and rules are asked for).
  const started = await call('POST', `/api/projects/${key}/stages/understand/run`, { as: 'author', body: { allowHeuristic: true } });
  expect(started.status, started.text).toBe(202);
  expect(started.json.stage).toBe('understand');
  const sse = await fetch(`${base}/api/projects/${key}/runs/${started.json.id}/events`, { headers: { cookie: jars.viewer } });
  expect(sse.headers.get('content-type')).toContain('text/event-stream');
  const stream = await sse.text(); // the stream ends when the run finishes
  expect(stream).toContain('event: run');
  const done = await waitDone(key, started.json.id);
  expect(done.status, done.error).toBe('succeeded');
  expect(stream).toContain('"status":"succeeded"');
  expect(done.mode).toBe('heuristic');
  expect((await call('GET', `/api/projects/${key}/runs/nope`, { as: 'viewer' })).status).toBe(404);
  expect((await call('POST', `/api/projects/${key}/stages/understand/approve`, { as: 'reviewer', body: {} })).status).toBe(200);
  const stages = (await call('GET', `/api/projects/${key}/stages`, { as: 'viewer' }));
  if (stages.status === 200) expect(stages.json.find((s: { stage: string }) => s.stage === 'quality').state).toBe('ready');

  // Change ripple: version 2 drops a sentence.
  addDoc(ctx.repo, project.id, { docId: 'docA', docType: 'brd', primary: true, version: 2, lines: BRD_V1.filter((l) => !l[1].includes('CCYYMMDD')) });
  const proposed = await call('POST', `/api/projects/${key}/ripples`, { as: 'author', body: {} });
  expect(proposed.status, proposed.text).toBe(201);
  expect(proposed.json.diff.removed).toBe(1);
  expect((await call('GET', `/api/projects/${key}/ripples`, { as: 'viewer' })).json).toHaveLength(1);
  expect((await call('GET', `/api/projects/${key}/ripples/${proposed.json.id}`, { as: 'viewer' })).json.id).toBe(proposed.json.id);
  const approved = await call('POST', `/api/projects/${key}/ripples/${proposed.json.id}/approve`, { as: 'author' });
  expect(approved.json.state).toBe('approved');
  expect((await call('POST', `/api/projects/${key}/ripples/${proposed.json.id}/dismiss`, { as: 'author' })).status).toBe(409);
  expect((await call('GET', `/api/projects/${key}/proposals`, { as: 'viewer' })).json).toEqual([]);

  const cards = await call('GET', '/api/agent-cards', { as: 'viewer' });
  expect(cards.json).toHaveLength(11);
  expect(cards.json.find((c: { stage: string }) => c.stage === 'backlog').promptVersion).toMatch(/^backlog@\d+$/); // the version moves as the prompt is tuned

  expect((await call('POST', '/api/evals/run', { as: 'author', body: { projectId: key } })).status).toBe(403);
  expect((await call('POST', '/api/evals/run', { as: 'admin', body: {} })).status).toBe(400);
  const ev = await call('POST', '/api/evals/run', { as: 'admin', body: { projectId: key } });
  expect(ev.status, ev.text).toBe(200);
  expect(ev.json.scores.length).toBeGreaterThanOrEqual(8);
  const list = await call('GET', `/api/evals?project=${key}`, { as: 'viewer' });
  expect(list.json.runs).toHaveLength(1);
  expect(list.json.cases.length).toBeGreaterThanOrEqual(8);
});

test('reopen takes an optional reason, kept in the audit log under the display name', async () => {
  const project = ctx.repo.createProject({ name: 'Reopen project', key: 'REOP' }, 'u-author');
  addDoc(ctx.repo, project.id, { docId: 'docR', name: 'Eligibility intake BRD', docType: 'brd', primary: true, lines: BRD_V1 });
  const key = project.key;
  const ap = await call('POST', `/api/projects/${key}/stages/intake/approve`, { as: 'reviewer' });
  expect(ap.status).toBe(200);
  expect(ap.json.find((s: { stage: string }) => s.stage === 'intake').approvedBy).toBe('Reviewer');
  expect((await call('POST', `/api/projects/${key}/stages/intake/reopen`, { as: 'reviewer', body: { reason: 42 } })).status).toBe(400);
  const r = await call('POST', `/api/projects/${key}/stages/intake/reopen`, { as: 'reviewer', body: { reason: '  The FRD is the primary document, not the BRD.  ' } });
  expect(r.status, r.text).toBe(200);
  expect(r.json.find((s: { stage: string }) => s.stage === 'intake').state).not.toBe('approved');
  const audit = await call('GET', `/api/audit?project=${key}&action=stage.reopen`, { as: 'viewer' });
  expect(audit.json[0]).toMatchObject({ detail: 'Sent back: The FRD is the primary document, not the BRD.', userName: 'Reviewer', stage: 'intake' });
});

/** The named frames of an event stream, in order. */
function framesOf(text: string): { event: string; data: any }[] {
  return text.split('\n\n').filter((f) => f.startsWith('event: ')).map((f) => {
    const [event, data] = f.split('\n');
    return { event: event.slice('event: '.length), data: JSON.parse(data.slice('data: '.length)) };
  });
}
const eventsUrl = (key: string, runId: string) => `${base}/api/projects/${key}/runs/${runId}/events`;

async function readyProject(name: string, key: string): Promise<string> {
  const project = ctx.repo.createProject({ name, key }, 'u-author');
  addDoc(ctx.repo, project.id, { docId: `doc-${key}`, name: 'Eligibility intake BRD', docType: 'brd', primary: true, lines: BRD_V1 });
  expect((await call('POST', `/api/projects/${key}/stages/intake/approve`, { as: 'reviewer' })).status).toBe(200);
  return project.id;
}

test('a stream opened after an instant run has ended gives the previews, then the final run, then closes', async () => {
  await readyProject('Late reader project', 'LATE');
  const started = await call('POST', '/api/projects/LATE/stages/understand/run', { as: 'author', body: { allowHeuristic: true } });
  expect(started.status, started.text).toBe(202);
  expect((await waitDone('LATE', started.json.id)).status).toBe('succeeded');
  const frames = framesOf(await (await fetch(eventsUrl('LATE', started.json.id), { headers: { cookie: jars.viewer } })).text());
  expect(frames.map((f) => (f.event === 'preview' ? f.data.type : f.event))).toEqual(['plan', 'reading', 'drafts', 'applied', 'run']);
  const previews = frames.slice(0, -1).map((f) => f.data as RunPreviewEvent);
  expect(previews.map((p) => p.seq)).toEqual([1, 2, 3, 4]);
  expect(frames.at(-1)!.data).toMatchObject({ id: started.json.id, status: 'succeeded', created: (previews[3] as Extract<RunPreviewEvent, { type: 'applied' }>).createdCount });
  expect(frames.at(-1)!.data).not.toHaveProperty('seq');
});

test('a stream opened in the middle of a slow run gives the earlier previews first, then the live ones', async () => {
  // More sentences than one request holds, so the run has two parts.
  const pid = await readyProject('Slow run project', 'SLOW');
  const lines = (n: number, section: string) => Array.from({ length: n }, (_, i): [string[], string] => [[section], `${section} sentence ${i}.`]);
  addDoc(ctx.repo, pid, { docId: 'doc-SLOW', docType: 'brd', primary: true, version: 2, lines: [...lines(300, '1 Intake'), ...lines(300, '2 Load')] });
  const waiting: (() => void)[] = [];
  const provider = {
    id: 'claude',
    complete: (req: CompleteRequest<unknown>) => new Promise((resolve) => {
      const n = waiting.length + 1;
      const output = req.schema.parse({ requirements: [{ statement: `The hub shall do step ${n}.`, type: 'functional', priority: 'must', capabilityRef: null, sourceRef: null, actor: null, cites: [n === 1 ? 'S-1' : 'S-301'], confidence: 'high' }] });
      waiting.push(() => resolve({ output, mode: 'live', provider: 'claude', model: 'test-model', inputTokens: 1, outputTokens: 1, cachedTokens: 0, durationMs: 1 }));
    }),
  };
  const core = ctx as unknown as { providers?: ProviderHub };
  const hubBefore = core.providers;
  const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); expect(ok()).toBe(true); };
  const on = ctx.on;
  let listening = 0;
  try {
    core.providers = { active: () => provider, statuses: async () => [], record: () => undefined } as unknown as ProviderHub;
    ctx.on = (topic, fn) => { const off = on(topic, fn); listening++; let open = true; return () => { if (open) listening--; open = false; off(); }; };
    const started = await call('POST', '/api/projects/SLOW/stages/understand/run', { as: 'author', body: {} });
    expect(started.status, started.text).toBe(202);
    await until(() => waiting.length === 1);
    waiting[0]();
    await until(() => waiting.length === 2);

    // Someone who leaves takes both of their listeners with them.
    const leaver = new AbortController();
    const left = await fetch(eventsUrl('SLOW', started.json.id), { headers: { cookie: jars.viewer }, signal: leaver.signal });
    expect(left.status).toBe(200);
    await until(() => listening === 2);
    leaver.abort();
    await until(() => listening === 0);

    const reader = (await fetch(eventsUrl('SLOW', started.json.id), { headers: { cookie: jars.viewer } })).body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const more = async () => { const { done, value } = await reader.read(); if (value) text += decoder.decode(value, { stream: true }); return !done; };
    while (framesOf(text.slice(0, text.lastIndexOf('\n\n') + 2)).length < 5) expect(await more()).toBe(true);
    const early = framesOf(text);
    expect(early.map((f) => (f.event === 'preview' ? f.data.type : `run ${f.data.status}`))).toEqual(['run running', 'plan', 'reading', 'drafts', 'reading']);
    expect(early[3].data).toMatchObject({ part: 1, of: 2, source: 'model', drafts: [{ title: 'The hub shall do step 1.', sentenceIds: ['doc-SLOWv2:1'] }] });
    expect(early[4].data).toMatchObject({ part: 2, of: 2, label: '300 sentences of section 2', sentences: 300 });
    expect(ctx.repo.nodes(pid)).toHaveLength(0);

    waiting[1]();
    while (await more()) { /* read to the end: the server closes the stream */ }
    const frames = framesOf(text);
    const previews = frames.filter((f) => f.event === 'preview').map((f) => f.data as RunPreviewEvent);
    expect(previews.map((p) => p.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(previews.slice(-2).map((p) => p.type)).toEqual(['drafts', 'applied']);
    expect(frames.at(-1)).toMatchObject({ event: 'run', data: { status: 'succeeded', created: 2 } });
    for (const f of frames.filter((x) => x.event === 'run')) { expect(f.data).toHaveProperty('progress'); expect(f.data).not.toHaveProperty('seq'); }
    expect(listening).toBe(0);
  } finally {
    ctx.on = on;
    core.providers = hubBefore;
  }
});

test('a run cut short by a restart is shown as failed by both run routes', async () => {
  const pid = await readyProject('Restart project', 'RSTR');
  for (const how of ['run', 'events'] as const) {
    // As a restart leaves it: saved as running, and not in this process.
    const id = `run_before_restart_${how}`;
    ctx.repo.saveRun({
      id, projectId: pid, stage: 'understand', status: 'running', provider: 'claude', model: 'pending', promptVersion: 'extract@2', mode: 'live', startedBy: 'u-author',
      startedAt: new Date().toISOString(), calls: 0, progress: { done: 0, total: 1, note: 'Working.' }, created: 0, updated: 0, flaggedAssumptions: 0,
    });
    ctx.repo.setStage(pid, 'understand', { state: 'running', lastRunId: id, error: undefined });
    const run: Run = how === 'run'
      ? (await call('GET', `/api/projects/RSTR/runs/${id}`, { as: 'viewer' })).json
      : framesOf(await (await fetch(eventsUrl('RSTR', id), { headers: { cookie: jars.viewer } })).text()).at(-1)!.data;
    expect(run, how).toMatchObject({ id, status: 'failed' });
    expect(run.error).toMatch(/Nothing was changed/);
    expect(ctx.repo.stages(pid).find((s) => s.stage === 'understand')!.state).toBe('error');
  }
});
