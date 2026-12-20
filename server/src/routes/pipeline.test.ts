// Pipeline and governance routes over real HTTP on port 0, with the real core app on a temp data dir.
import { test, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Run } from '../../../shared/types.ts';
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
