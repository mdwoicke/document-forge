// Route additions made while wiring the web app to the real server: nodes created with their edges,
// INVEST recomputed on edit, derived test status, per-question "accept as assumption", display names
// and stage on audit entries, coverage orphan tests, the Jira rows preview and the Jira site settings.
import { test, expect, beforeAll, afterAll, describe } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../app.ts';

const PASSWORD = 'demo-password-for-tests';
let dir: string;
let server: Server;
let close: () => void;
let base: string;
const jars: Record<string, string> = {};
const key = 'WIR';

async function call(method: string, path: string, opts: { as?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (opts.as && jars[opts.as]) headers.cookie = jars[opts.as];
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + path, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
  const text = await res.text();
  let json: any;
  try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: res.status, json, text };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'forge-wiring-'));
  process.env.FORGE_DEMO_PASSWORD = PASSWORD;
  const made = await createApp({ dataDir: dir, areas: ['jira', 'results'], providers: false, quiet: true });
  close = made.close;
  server = made.app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => server.once('listening', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const u of ['admin', 'author', 'reviewer', 'viewer']) {
    const res = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: u, password: PASSWORD }) });
    jars[u] = (res.headers.get('set-cookie') ?? '').split(';')[0];
  }
  const p = await call('POST', '/api/projects', { as: 'author', body: { name: 'Wiring checks', key } });
  expect(p.status, p.text).toBe(201);
});

afterAll(async () => {
  delete process.env.FORGE_DEMO_PASSWORD;
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const story = (title: string, extra: Record<string, unknown> = {}) => ({
  kind: 'backlog', title, stage: 'backlog',
  data: { level: 3, description: 'As an analyst, I want to see each file, so that nothing is lost.', acceptance: [{ given: 'a file', when: 'it arrives', then: 'it is logged' }, { given: 'a bad file', when: 'it arrives', then: 'it is rejected' }], estimate: { points: 3 }, ...extra },
});

describe('nodes', () => {
  test('POST /nodes creates the item and its edges in one call; a bad edge creates nothing', async () => {
    const req = await call('POST', `/api/projects/${key}/nodes`, { as: 'author', body: { kind: 'requirement', title: 'Log every file', data: { statement: 'The system shall log every inbound file.', type: 'functional', priority: 'must', capabilityRef: '1' } } });
    expect(req.status).toBe(201);
    const s = await call('POST', `/api/projects/${key}/nodes`, { as: 'author', body: { ...story('Log each inbound file'), edges: [{ from: req.json.id, type: 'derives' }] } });
    expect(s.status, s.text).toBe(201);
    expect(s.json.edges).toHaveLength(1);
    expect(s.json.edges[0]).toMatchObject({ from: req.json.id, to: s.json.id, type: 'derives' });

    const before = (await call('GET', `/api/projects/${key}/nodes?kind=backlog`, { as: 'viewer' })).json.length;
    const bad = await call('POST', `/api/projects/${key}/nodes`, { as: 'author', body: { ...story('Never made'), edges: [{ from: 'REQ-404', type: 'derives' }] } });
    expect(bad.status).toBe(400);
    const bad2 = await call('POST', `/api/projects/${key}/nodes`, { as: 'author', body: { ...story('Never made'), edges: [{ from: req.json.id, type: 'likes' }] } });
    expect(bad2.status).toBe(400);
    expect((await call('GET', `/api/projects/${key}/nodes?kind=backlog`, { as: 'viewer' })).json).toHaveLength(before);

    const t = await call('POST', `/api/projects/${key}/nodes`, { as: 'author', body: { kind: 'test', title: 'File is logged', stage: 'tests', data: { type: 'positive', layer: 'manual', automation: 'manual', steps: [] }, edges: [{ to: req.json.id, type: 'verifies' }] } });
    expect(t.status, t.text).toBe(201);
    expect(t.json.edges[0]).toMatchObject({ from: t.json.id, to: req.json.id, type: 'verifies' });
  });

  test('PATCH on a story recomputes INVEST on the server and ignores a client-sent one', async () => {
    const s = await call('POST', `/api/projects/${key}/nodes`, { as: 'author', body: story('Show the file history') });
    const id = s.json.id;
    const p1 = await call('PATCH', `/api/projects/${key}/nodes/${id}`, { as: 'author', body: { data: { estimate: { points: 13 }, invest: { independent: true, negotiable: true, valuable: true, estimable: true, small: true, testable: true, failures: [] } } } });
    expect(p1.status, p1.text).toBe(200);
    expect(p1.json.data.invest.small).toBe(false);
    expect(p1.json.data.invest.failures.join(' ')).toMatch(/Small/);
    const p2 = await call('PATCH', `/api/projects/${key}/nodes/${id}`, { as: 'author', body: { title: 'Store the history in a SQL table' } });
    expect(p2.json.data.invest.negotiable).toBe(false);
    const p3 = await call('PATCH', `/api/projects/${key}/nodes/${id}`, { as: 'author', body: { title: 'Show the file history', data: { estimate: { points: 5 } } } });
    expect(p3.json.data.invest.failures).toEqual([]);
  });

  test('tests carry lastStatus from their latest result, and clients cannot write it', async () => {
    const t = (await call('GET', `/api/projects/${key}/nodes?kind=test`, { as: 'viewer' })).json[0];
    expect(t.data.lastStatus).toBeUndefined();
    const m = await call('POST', `/api/projects/${key}/results/manual`, { as: 'reviewer', body: { label: 'UAT day 1', results: [{ testId: t.id, status: 'failed', note: 'Not logged' }] } });
    expect(m.status, m.text).toBe(201);
    const after = await call('GET', `/api/projects/${key}/nodes/${t.id}`, { as: 'viewer' });
    expect(after.json.data.lastStatus).toBe('failed');
    expect(after.json.data.lastRunAt).toMatch(/^\d{4}-/);
    const p = await call('PATCH', `/api/projects/${key}/nodes/${t.id}`, { as: 'author', body: { data: { lastStatus: 'passed', expected: 'The file is logged.' } } });
    expect(p.status).toBe(200);
    expect((await call('GET', `/api/projects/${key}/nodes/${t.id}`, { as: 'viewer' })).json.data.lastStatus).toBe('failed');
  });
});

describe('coverage', () => {
  test('lists tests that verify no live requirement as orphans', async () => {
    const o = await call('POST', `/api/projects/${key}/nodes`, { as: 'author', body: { kind: 'test', title: 'Unlinked check', stage: 'tests', data: { type: 'positive', layer: 'manual', automation: 'manual', steps: [] } } });
    const cov = await call('GET', `/api/projects/${key}/coverage`, { as: 'viewer' });
    expect(cov.status).toBe(200);
    expect(cov.json.orphanTests.map((x: { testId: string }) => x.testId)).toEqual([o.json.id]);
    expect(cov.json.orphanTests[0].reason).toBeTruthy();
  });
});

describe('questions', () => {
  test('one question can be accepted as an assumption by a reviewer, once', async () => {
    const q = await call('POST', `/api/projects/${key}/nodes`, { as: 'author', body: { kind: 'question', title: 'Retention', stage: 'quality', data: { question: 'How long are files kept?', addressedTo: 'Data Owner', why: 'Not stated.', blocking: true } } });
    expect((await call('POST', `/api/projects/${key}/questions/${q.json.id}/accept`, { as: 'viewer', body: {} })).status).toBe(403);
    expect((await call('POST', `/api/projects/${key}/questions/REQ-001/accept`, { as: 'reviewer', body: {} })).status).toBe(404);
    const a = await call('POST', `/api/projects/${key}/questions/${q.json.id}/accept`, { as: 'reviewer', body: { note: 'Assume seven years.' } });
    expect(a.status, a.text).toBe(200);
    expect(a.json.assumption).toBe(true);
    expect(a.json.data.answer).toMatch(/working assumption.*Data Owner.*Assume seven years\./);
    expect(a.json.data.answeredBy).toBe('Reviewer');
    expect((await call('POST', `/api/projects/${key}/questions/${q.json.id}/accept`, { as: 'reviewer', body: {} })).status).toBe(409);
    const st = await call('GET', `/api/projects/${key}/stages`, { as: 'viewer' });
    expect(st.json.find((s: { stage: string }) => s.stage === 'quality').counts.blockingOpen).toBe(0);
  });
});

describe('audit', () => {
  test('entries carry the display name and the stage they belong to', async () => {
    const a = await call('GET', `/api/audit?project=${key}`, { as: 'viewer' });
    const accept = a.json.find((e: { action: string }) => e.action === 'question.accept');
    expect(accept).toMatchObject({ userName: 'Reviewer', stage: 'quality' });
    const edit = a.json.find((e: { action: string; target?: string }) => e.action === 'node.edit' && e.target?.startsWith('STO-'));
    expect(edit).toMatchObject({ userName: 'Author', stage: 'backlog' });
    const manual = a.json.find((e: { action: string }) => e.action === 'results.manual');
    expect(manual?.stage).toBe('progress');
  });
});

describe('jira', () => {
  test('the rows preview matches the export columns', async () => {
    const r = await call('GET', `/api/projects/${key}/jira/rows`, { as: 'viewer' });
    expect(r.status, r.text).toBe(200);
    expect(r.json.headers).toEqual(expect.arrayContaining(['Issue ID', 'Issue Type', 'Summary', 'Parent']));
    expect(r.json.rows.length).toBe(r.json.meta.length);
    expect(r.json.validation).toMatchObject({ rows: r.json.rows.length });
    for (const row of r.json.rows) expect(row).toHaveLength(r.json.headers.length);
    expect(Object.values(r.json.counts as Record<string, number>).reduce((a, b) => a + b, 0)).toBe(r.json.rows.length);
  });

  test('the site is read by anyone and changed only by an admin; the token stays write-only', async () => {
    expect((await call('GET', '/api/jira/site', { as: 'viewer' })).json).toMatchObject({ site: '', hasToken: false });
    expect((await call('PUT', '/api/jira/site', { as: 'author', body: { site: 'https://x.atlassian.net' } })).status).toBe(403);
    expect((await call('PUT', '/api/jira/site', { as: 'admin', body: { site: 'https://x.atlassian.net', colour: 'blue' } })).status).toBe(400);
    const put = await call('PUT', '/api/jira/site', { as: 'admin', body: { site: 'https://tidewater.atlassian.net/', email: ' analyst@tidewater.example ', token: 'secret-value' } });
    expect(put.status, put.text).toBe(200);
    expect(put.json).toEqual({ site: 'https://tidewater.atlassian.net', email: 'analyst@tidewater.example', hasToken: true, publicUrl: '' });
    expect(put.text).not.toContain('secret-value');
    const map = await call('GET', `/api/projects/${key}/jira/mapping`, { as: 'viewer' });
    expect(map.json).toMatchObject({ site: 'https://tidewater.atlassian.net', email: 'analyst@tidewater.example', hasToken: true });
    const clear = await call('PUT', '/api/jira/site', { as: 'admin', body: { token: '' } });
    expect(clear.json.hasToken).toBe(false);
    const a = await call('GET', '/api/audit?action=jira.site', { as: 'viewer' });
    expect(a.json[0].detail).not.toContain('secret-value');
  });
});
