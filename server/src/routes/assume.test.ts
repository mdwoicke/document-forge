// Model-drafted assumptions: a draft is stored beside the question, never changes it, sends only the question and the
// requirement statements, and is dropped once the question is answered.
import { test, expect, beforeAll, afterAll, describe } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp, type CoreCtx } from '../app.ts';
import type { CompleteRequest, Provider, ProviderHub } from '../providers/types.ts';
import { ProviderUnavailable } from '../providers/types.ts';
import { cleanOutput } from '../graph/assume.ts';

const PASSWORD = 'demo-password-for-tests';
let dir: string, server: Server, base: string, ctx: CoreCtx, close: () => void;
const jars: Record<string, string> = {};
const seen: CompleteRequest<unknown>[] = [];
let reply: unknown = { canAssume: true, assumption: 'Assumed: Hold the file for up to 4 hours, then reject it.', basis: 'REQ-002 is the later, more specific rule.', requirementIds: ['REQ-002', 'REQ-999'] };
let providerId: Provider['id'] = 'claude';
let fail = false;

async function call(method: string, path: string, opts: { as?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = { Origin: base };
  if (opts.as) headers.Cookie = jars[opts.as];
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined, headers: res.headers };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'forge-assume-'));
  process.env.FORGE_DEMO_PASSWORD = PASSWORD;
  const made = await createApp({ dataDir: dir, areas: ['assume'], providers: false, quiet: true });
  ctx = made.ctx; close = made.close;
  const stub: Provider = {
    get id() { return providerId; },
    status: async () => ({ id: 'claude', label: 'Stub', configured: true, active: true } as never),
    async complete<T>(req: CompleteRequest<T>) {
      seen.push(req as CompleteRequest<unknown>);
      if (fail) throw new ProviderUnavailable('The CLI is not signed in.');
      return { output: req.schema.parse(reply), mode: 'live' as const, provider: 'claude', model: 'stub-model', inputTokens: 1, outputTokens: 1, cachedTokens: 0, durationMs: 1 };
    },
  } as Provider;
  ctx.providers = { active: () => stub, statuses: async () => [], record: () => undefined } as ProviderHub;
  server = made.app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => server.once('listening', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const u of ['admin', 'viewer']) {
    const r = await call('POST', '/api/auth/login', { body: { username: u, password: PASSWORD } });
    jars[u] = (r.headers.get('set-cookie') ?? '').split(';')[0];
  }
});
afterAll(async () => {
  delete process.env.FORGE_DEMO_PASSWORD;
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('drafted assumptions', () => {
  let key = '';
  test('set up a project with two requirements and three questions', async () => {
    const p = await call('POST', '/api/projects', { as: 'admin', body: { name: 'Assume test' } });
    key = p.json.key;
    for (const s of ['The system shall reject an out-of-sequence file.', 'The system shall hold an out-of-sequence file for 4 hours.']) {
      await call('POST', `/api/projects/${key}/nodes`, { as: 'admin', body: { kind: 'requirement', title: s, data: { statement: s, type: 'functional', priority: 'must' } } });
    }
    for (const n of [1, 2, 3]) {
      const q = await call('POST', `/api/projects/${key}/nodes`, { as: 'admin', body: { kind: 'question', title: `Q${n}`, data: { question: 'Reject (REQ-001) or hold (REQ-002)?', addressedTo: 'Operations Manager', why: 'The design differs.', blocking: true, answeredBy: 'Pat Example' } } });
      expect(q.status).toBe(201);
    }
    ctx.repo.addEdge(p.json.id, 'REQ-001', 'Q-01', 'raises');
    // Q-02 was accepted with nothing stated; Q-03 gets a real answer
    expect((await call('POST', `/api/projects/${key}/questions/Q-02/accept`, { as: 'admin', body: {} })).status).toBe(200);
    expect((await call('POST', `/api/projects/${key}/questions/Q-03/answer`, { as: 'admin', body: { answer: 'Hold.' } })).status).toBe(200);
  });

  test('a draft is stored beside the question and the question is unchanged', async () => {
    const before = (await call('GET', `/api/projects/${key}/nodes/Q-01`, { as: 'admin' })).json;
    const d = await call('POST', `/api/projects/${key}/questions/Q-01/draft`, { as: 'admin' });
    expect(d.status).toBe(201);
    expect(d.json).toMatchObject({ nodeId: 'Q-01', canAssume: true, text: 'Hold the file for up to 4 hours, then reject it.', requirementIds: ['REQ-002'], model: 'stub-model' });
    const after = (await call('GET', `/api/projects/${key}/nodes/Q-01`, { as: 'admin' })).json;
    expect(after.rev).toBe(before.rev);
    expect(after.data.answer).toBeUndefined();
    const list = (await call('GET', `/api/projects/${key}/question-drafts`, { as: 'viewer' })).json;
    expect(list.drafts.map((x: { nodeId: string }) => x.nodeId)).toEqual(['Q-01']);
    expect(list.pending).toBe(1); // Q-02 still wants one
    expect(list.unavailable).toBeUndefined();
  });

  test('only the question, why, role and requirement statements are sent', () => {
    const sent = seen[0];
    expect(sent.task).toBe('assume');
    expect(sent.user).toContain('REQ-001: The system shall reject an out-of-sequence file.');
    expect(sent.user).toContain('REQ-002: The system shall hold an out-of-sequence file for 4 hours.');
    expect(sent.user).toContain('Addressed to: Operations Manager');
    expect(sent.user).not.toContain('Pat Example');
    expect(sent.system).not.toContain('Pat Example');
  });

  test('drafting again sends the earlier suggestion, so it is a different request', async () => {
    const n = seen.length;
    expect((await call('POST', `/api/projects/${key}/questions/Q-01/draft`, { as: 'admin' })).status).toBe(201);
    expect(seen[n].user).not.toBe(seen[0].user);
    expect(seen[n].user).toContain('An earlier suggestion, which the reviewer asked to replace: Hold the file for up to 4 hours, then reject it.');
  });

  test('a viewer cannot draft; an answered question is refused; an unknown one is not found', async () => {
    expect((await call('POST', `/api/projects/${key}/questions/Q-02/draft`, { as: 'viewer' })).status).toBe(403);
    expect((await call('POST', `/api/projects/${key}/questions/Q-03/draft`, { as: 'admin' })).status).toBe(409);
    expect((await call('POST', `/api/projects/${key}/questions/Q-77/draft`, { as: 'admin' })).status).toBe(404);
  });

  test('"no basis" is kept as such, with no text to approve', async () => {
    reply = { canAssume: false, assumption: '', basis: 'The role must supply the threshold.', requirementIds: [] };
    const d = await call('POST', `/api/projects/${key}/questions/Q-02/draft`, { as: 'admin' });
    expect(d.json).toMatchObject({ canAssume: false, text: '', basis: 'The role must supply the threshold.' });
    expect((await call('DELETE', `/api/projects/${key}/questions/Q-02/draft`, { as: 'admin' })).json.ok).toBe(true);
    expect((await call('GET', `/api/projects/${key}/question-drafts`, { as: 'admin' })).json.drafts).toHaveLength(1);
  });

  test('drafting for all runs in the background and reports progress', async () => {
    reply = { canAssume: true, assumption: 'Reject the file.', basis: 'Safest.', requirementIds: ['REQ-001'] };
    const r = await call('POST', `/api/projects/${key}/question-drafts/run`, { as: 'admin', body: {} });
    expect(r.status).toBe(202);
    expect(r.json.total).toBe(1);
    await expect.poll(async () => (await call('GET', `/api/projects/${key}/question-drafts`, { as: 'admin' })).json.job.running).toBe(false);
    const list = (await call('GET', `/api/projects/${key}/question-drafts`, { as: 'admin' })).json;
    expect(list.drafts.map((x: { nodeId: string }) => x.nodeId)).toEqual(['Q-01', 'Q-02']);
    expect(list.job).toMatchObject({ total: 1, done: 1, failed: 0 });
  });

  test('approving goes through accept, records the person, and drops the draft', async () => {
    const d = (await call('GET', `/api/projects/${key}/question-drafts`, { as: 'admin' })).json.drafts.find((x: { nodeId: string }) => x.nodeId === 'Q-02');
    const a = await call('POST', `/api/projects/${key}/questions/Q-02/accept`, { as: 'admin', body: { note: `Assumed: ${d.text}` } });
    expect(a.status).toBe(200);
    expect(a.json.data.answer).toContain('Assumed: Reject the file.');
    expect(a.json.data.answeredBy).not.toBe('stub-model');
    expect((await call('GET', `/api/projects/${key}/question-drafts`, { as: 'admin' })).json.drafts.map((x: { nodeId: string }) => x.nodeId)).toEqual(['Q-01']);
  });

  test('with no model connected nothing is drafted and the reason is plain', async () => {
    providerId = 'mock';
    const r = await call('POST', `/api/projects/${key}/questions/Q-01/draft`, { as: 'admin' });
    expect(r.status).toBe(503);
    expect(r.json.error.message).toMatch(/offline mock/);
    expect((await call('GET', `/api/projects/${key}/question-drafts`, { as: 'admin' })).json.unavailable).toMatch(/offline mock/);
    providerId = 'claude'; fail = true;
    const f = await call('POST', `/api/projects/${key}/questions/Q-01/draft`, { as: 'admin' });
    expect(f.status).toBe(503);
    expect(f.json.error.message).toMatch(/not signed in/);
    fail = false;
  });

  test('output is tidied: lead-in removed, unknown ids dropped, empty text means no assumption', () => {
    expect(cleanOutput({ canAssume: true, assumption: ' Assumption:  Use  7 years. ', basis: 'b', requirementIds: ['REQ-1', 'REQ-1', 'X'] }, ['REQ-1'])).toEqual({ canAssume: true, text: 'Use 7 years.', basis: 'b', requirementIds: ['REQ-1'] });
    expect(cleanOutput({ canAssume: true, assumption: '  ', basis: 'b', requirementIds: [] }, []).canAssume).toBe(false);
  });
});
