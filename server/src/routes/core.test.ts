// Core routes over real HTTP on port 0, with a temp data dir and FORGE_DEMO_PASSWORD.
import { test, expect, beforeAll, afterAll, describe } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp, type CoreCtx } from '../app.ts';
import { createLoginLimiter } from '../auth/users.ts';
import { INTERNAL_USE_NOTICE } from './core.ts';
import { exitCriteriaProblem } from '../results/exit-criteria.ts';

const PASSWORD = 'demo-password-for-tests';
let dir: string;
let server: Server;
let ctx: CoreCtx;
let close: () => void;
let base: string;
const jars: Record<string, string> = {};

async function call(method: string, path: string, opts: { as?: string; body?: unknown; raw?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.as && jars[opts.as]) headers.cookie = jars[opts.as];
  if (opts.body !== undefined || opts.raw !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + path, { method, headers, body: opts.raw ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined) });
  const text = await res.text();
  let json: any;
  try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: res.status, json, text, headers: res.headers };
}

async function login(username: string, password = PASSWORD) {
  const r = await call('POST', '/api/auth/login', { body: { username, password } });
  const cookie = r.headers.get('set-cookie');
  if (cookie) jars[username] = cookie.split(';')[0];
  return r;
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'forge-core-'));
  process.env.FORGE_DEMO_PASSWORD = PASSWORD;
  const made = await createApp({ dataDir: dir, areas: [], providers: false, quiet: true });
  ctx = made.ctx;
  close = made.close;
  server = made.app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => server.once('listening', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const u of ['admin', 'author', 'reviewer', 'viewer']) await login(u);
});

afterAll(async () => {
  delete process.env.FORGE_DEMO_PASSWORD;
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('auth', () => {
  test('login sets an httpOnly lax session cookie and /auth/me answers', async () => {
    const r = await call('POST', '/api/auth/login', { body: { username: 'author', password: PASSWORD } });
    expect(r.status).toBe(200);
    const cookie = r.headers.get('set-cookie')!;
    expect(cookie).toMatch(/^forge_sid=/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).toMatch(/Max-Age=43200/);
    expect(r.json.user).toMatchObject({ username: 'author', role: 'author' });
    expect(JSON.stringify(r.json)).not.toMatch(/password|hash/i);
    const me = await call('GET', '/api/auth/me', { as: 'author' });
    expect(me.json.user.username).toBe('author');
    expect(me.headers.get('set-cookie')).toMatch(/forge_sid=/); // sliding re-issue
  });

  test('unauthenticated requests get a 401 ApiError', async () => {
    const r = await call('GET', '/api/projects');
    expect(r.status).toBe(401);
    expect(r.json.error.code).toBe('unauthenticated');
  });

  test('wrong passwords are audited and slow later attempts; the right password still works (no lockout)', async () => {
    const waits: number[] = [];
    const saved = ctx.limiter;
    ctx.limiter = createLoginLimiter({ sleep: async (ms) => { waits.push(ms); } });
    try {
      for (let i = 0; i < 5; i++) {
        const r = await call('POST', '/api/auth/login', { body: { username: 'reviewer', password: 'nope' }, headers: { 'cf-connecting-ip': '203.0.113.9' } });
        expect(r.status).toBe(401);
        expect(r.json.error.message).toBe('The username or password is not correct.');
      }
      const ok = await call('POST', '/api/auth/login', { body: { username: 'reviewer', password: PASSWORD } });
      expect(ok.status).toBe(200);
      expect(waits).toEqual([1000, 2000]); // the 5th attempt and the correct one waited; nothing was refused
      // an unknown username answers the same way and is audited too
      expect((await call('POST', '/api/auth/login', { body: { username: 'no-such-person', password: 'nope' } })).json.error.message).toBe('The username or password is not correct.');
      const fails = ctx.repo.listAudit({ action: 'auth.fail', limit: 50 });
      expect(fails.length).toBe(6);
      // the server listens on loopback here, so CF-Connecting-IP is taken as the client address
      expect(fails.filter((f) => f.target === 'reviewer').every((f) => f.detail === 'Failed sign-in from 203.0.113.9.')).toBe(true);
      expect(fails.some((f) => f.target === 'no-such-person')).toBe(true);
      expect(JSON.stringify(fails)).not.toContain('nope');
      const asViewer = await call('GET', '/api/audit?limit=500', { as: 'viewer' });
      expect(asViewer.json.some((e: any) => e.action === 'auth.fail')).toBe(false); // admins only
      expect(JSON.stringify(asViewer.json)).not.toContain('203.0.113.9');
    } finally { ctx.limiter = saved; }
    // Other usernames are unaffected; the existing reviewer session still works.
    expect((await call('POST', '/api/auth/login', { body: { username: 'viewer', password: PASSWORD } })).status).toBe(200);
    expect((await call('GET', '/api/auth/me', { as: 'reviewer' })).status).toBe(200);
  });

  test('changing your password ends your other sessions and keeps this one', async () => {
    const first = jars.author;
    const second = (await call('POST', '/api/auth/login', { body: { username: 'author', password: PASSWORD } })).headers.get('set-cookie')!.split(';')[0];
    const same = await call('POST', '/api/auth/password', { as: 'author', body: { current: PASSWORD, next: PASSWORD } });
    expect(same.status).toBe(400);
    const r = await fetch(base + '/api/auth/password', { method: 'POST', headers: { cookie: second, 'content-type': 'application/json' }, body: JSON.stringify({ current: PASSWORD, next: 'a-new-author-password' }) });
    expect(r.status).toBe(200);
    expect((await fetch(base + '/api/auth/me', { headers: { cookie: second } })).status).toBe(200);
    expect((await fetch(base + '/api/auth/me', { headers: { cookie: first } })).status).toBe(401);
    // put it back for the other tests
    await fetch(base + '/api/auth/password', { method: 'POST', headers: { cookie: second, 'content-type': 'application/json' }, body: JSON.stringify({ current: 'a-new-author-password', next: PASSWORD }) });
    await login('author');
  });

  test('logout ends the session', async () => {
    await login('author');
    const jar = jars.author;
    await call('POST', '/api/auth/logout', { as: 'author' });
    const r = await fetch(base + '/api/auth/me', { headers: { cookie: jar } });
    expect(r.status).toBe(401);
    await login('author');
  });
});

describe('system', () => {
  test('GET /api/system: signed out it gives only what the sign-in page needs; signed in it adds version, LAN urls and QR', async () => {
    const r = await call('GET', '/api/system');
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ name: 'Document Forge', notice: INTERNAL_USE_NOTICE, lan: [], providers: [], signedIn: false });
    const asViewer = await call('GET', '/api/system', { as: 'viewer' });
    expect(asViewer.json.version).toBe('0.1.0');
    expect(asViewer.json.signedIn).toBe(true);
    expect(Array.isArray(asViewer.json.lan)).toBe(true);
    if (asViewer.json.lan.length) expect(asViewer.json.qrSvg).toMatch(/^<svg class="qr"/);
    expect(asViewer.json.areas).toBeUndefined();
    const asAdmin = await call('GET', '/api/system', { as: 'admin' });
    expect(asAdmin.json.areas).toEqual([]);
  });

  test('security headers on every response; HSTS and Secure cookies only behind an HTTPS proxy on this computer', async () => {
    for (const path of ['/api/system', '/some/page', '/api/nothing']) {
      const r = await call('GET', path);
      const csp = r.headers.get('content-security-policy')!;
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toMatch(/script-src 'self'( 'sha256-[A-Za-z0-9+/=]+')*;/);
      expect(r.headers.get('x-content-type-options')).toBe('nosniff');
      expect(r.headers.get('referrer-policy')).toBe('no-referrer');
      expect(r.headers.get('strict-transport-security')).toBeNull();
    }
    const plain = await call('POST', '/api/auth/login', { body: { username: 'viewer', password: PASSWORD } });
    expect(plain.headers.get('set-cookie')).not.toMatch(/Secure/);
    const tunnel = await call('POST', '/api/auth/login', { body: { username: 'viewer', password: PASSWORD }, headers: { 'x-forwarded-proto': 'https' } });
    expect(tunnel.headers.get('set-cookie')).toMatch(/; Secure/);
    expect(tunnel.headers.get('strict-transport-security')).toMatch(/max-age=/);
  });

  test('a changing API call from another website is refused; same-site and no-Origin calls pass', async () => {
    const host = new URL(base).host;
    const evil = await call('POST', '/api/projects', { as: 'admin', body: { name: 'Nope' }, headers: { origin: 'https://evil.example' } });
    expect(evil.status).toBe(403);
    expect(evil.json.error.message).toMatch(/another website/);
    expect((await call('POST', '/api/auth/logout', { headers: { origin: 'null' } })).status).toBe(403);
    expect((await call('POST', '/api/auth/login', { body: { username: 'viewer', password: PASSWORD }, headers: { origin: `http://${host}` } })).status).toBe(200);
    // behind the tunnel the public host arrives as X-Forwarded-Host
    expect((await call('POST', '/api/auth/login', { body: { username: 'viewer', password: PASSWORD }, headers: { origin: 'https://forge.example.com', 'x-forwarded-host': 'forge.example.com' } })).status).toBe(200);
    expect((await call('GET', '/api/projects', { as: 'admin', headers: { origin: 'https://evil.example' } })).status).toBe(200);
  });

  test('unknown API paths and bad JSON give ApiErrors', async () => {
    const nf = await call('GET', '/api/does-not-exist', { as: 'admin' });
    expect(nf.status).toBe(404);
    expect(nf.json.error.code).toBe('not-found');
    const bad = await call('POST', '/api/projects', { as: 'admin', raw: '{not json' });
    expect(bad.status).toBe(400);
    expect(bad.json.error.code).toBe('invalid');
  });
});

describe('users (admin only)', () => {
  test('admin can list, create and update users; others are forbidden', async () => {
    expect((await call('GET', '/api/users', { as: 'author' })).status).toBe(403);
    const list = await call('GET', '/api/users', { as: 'admin' });
    expect(list.json.map((u: any) => u.username)).toEqual(expect.arrayContaining(['admin', 'author', 'reviewer', 'viewer']));
    expect(JSON.stringify(list.json)).not.toMatch(/hash/i);
    const created = await call('POST', '/api/users', { as: 'admin', body: { username: 'dana', displayName: 'Dana Analyst', role: 'reviewer', password: 'a-long-password' } });
    expect(created.status).toBe(201);
    const up = await call('PATCH', `/api/users/${created.json.id}`, { as: 'admin', body: { role: 'author' } });
    expect(up.json.role).toBe('author');
    expect((await login('dana', 'a-long-password')).status).toBe(200);
    const dis = await call('PATCH', `/api/users/${created.json.id}`, { as: 'admin', body: { disabled: true } });
    expect(dis.json.disabled).toBe(true);
    expect((await call('GET', '/api/auth/me', { as: 'dana' })).status).toBe(401);
  });
});

describe('secrets', () => {
  const VALUE = 'jira-token-PLAINTEXT-ORCHID-9931';
  test('write-only: set, list names, never returned, never in the audit log or the db file', async () => {
    expect((await call('PUT', '/api/secrets/jira_api_token', { as: 'author', body: { value: VALUE } })).status).toBe(403);
    const put = await call('PUT', '/api/secrets/jira_api_token', { as: 'admin', body: { value: VALUE } });
    expect(put.status).toBe(200);
    expect(put.json).toEqual({ name: 'jira_api_token', set: true });
    expect(ctx.repo.getSecret('jira_api_token')).toBe(VALUE);
    const list = await call('GET', '/api/secrets', { as: 'admin' });
    expect(list.json.find((s: any) => s.name === 'jira_api_token').set).toBe(true);
    expect(list.json.find((s: any) => s.name === 'anthropic_api_key').set).toBe(false);
    const everything = [put.text, list.text, (await call('GET', '/api/audit', { as: 'admin' })).text, (await call('GET', '/api/system', { as: 'admin' })).text];
    for (const t of everything) expect(t).not.toContain(VALUE);
    ctx.db.exec('pragma wal_checkpoint(truncate)');
    for (const f of ['forge.db', 'forge.db-wal']) {
      const p = join(dir, f);
      if (existsSync(p)) expect(readFileSync(p).includes(Buffer.from(VALUE))).toBe(false);
    }
    const bad = await call('PUT', '/api/secrets/bad%20name', { as: 'admin', body: { value: 'x' } });
    expect(bad.status).toBe(400);
    const cleared = await call('PUT', '/api/secrets/jira_api_token', { as: 'admin', body: { value: null } });
    expect(cleared.json.set).toBe(false);
  });
});

describe('projects, stages, graph', () => {
  let key: string;
  test('roles on project routes; stage defaults', async () => {
    expect((await call('POST', '/api/projects', { as: 'viewer', body: { name: 'Nope' } })).status).toBe(403);
    expect((await call('POST', '/api/projects', { as: 'reviewer', body: { name: 'Nope' } })).status).toBe(403);
    const p = await call('POST', '/api/projects', { as: 'author', body: { name: 'Coastal Dental Referrals', key: 'CDR' } });
    expect(p.status).toBe(201);
    key = p.json.key;
    expect(key).toBe('CDR');
    expect((await call('GET', '/api/projects', { as: 'viewer' })).json.some((x: any) => x.key === 'CDR')).toBe(true);
    const st = await call('GET', `/api/projects/${key}/stages`, { as: 'viewer' });
    expect(st.json[0]).toMatchObject({ stage: 'intake', n: 1, state: 'ready' });
    expect(st.json[1]).toMatchObject({ stage: 'understand', state: 'locked' });
    const patched = await call('PATCH', `/api/projects/${key}`, { as: 'author', body: { settings: { sprintLengthDays: 5 } } });
    expect(patched.json.settings.sprintLengthDays).toBe(5);
    expect(patched.json.settings.velocityAssumption).toBe(34);
    expect((await call('GET', '/api/projects/NOPE', { as: 'viewer' })).status).toBe(404);
  });

  test('nodes: create, human patch keeps history, retire hides by default, viewer cannot write', async () => {
    const r = await call('POST', `/api/projects/${key}/nodes`, { as: 'author', body: { kind: 'requirement', title: 'Accept referrals', data: { statement: 'The portal shall accept referrals.', type: 'functional', priority: 'must', capabilityRef: '1.1' } } });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ id: 'REQ-001', origin: 'human', humanEdited: true, stage: 'understand' });
    expect((await call('PATCH', `/api/projects/${key}/nodes/REQ-001`, { as: 'viewer', body: { title: 'x' } })).status).toBe(403);
    const p = await call('PATCH', `/api/projects/${key}/nodes/REQ-001`, { as: 'author', body: { data: { priority: 'should' }, kind: 'test', rev: 99 } });
    expect(p.json.rev).toBe(2);
    expect(p.json.kind).toBe('requirement'); // not patchable
    expect(p.json.data).toMatchObject({ statement: 'The portal shall accept referrals.', priority: 'should' });
    const h = await call('GET', `/api/projects/${key}/nodes/REQ-001/history`, { as: 'viewer' });
    expect(h.json[0]).toMatchObject({ rev: 1, by: 'Author' });
    expect(h.json[0].snapshot.data.priority).toBe('must');
    expect((await call('PATCH', `/api/projects/${key}/nodes/REQ-001`, { as: 'author', body: {} })).status).toBe(400);

    await call('POST', `/api/projects/${key}/nodes`, { as: 'author', body: { kind: 'test', title: 'Referral accepted', data: { type: 'positive' } } });
    const e = await call('POST', `/api/projects/${key}/edges`, { as: 'author', body: { from: 'TC-0001', to: 'REQ-001', type: 'verifies' } });
    expect(e.status).toBe(201);
    expect((await call('POST', `/api/projects/${key}/edges`, { as: 'author', body: { from: 'TC-0001', to: 'REQ-404', type: 'verifies' } })).status).toBe(400);
    expect((await call('POST', `/api/projects/${key}/edges`, { as: 'author', body: { from: 'TC-0001', to: 'REQ-001', type: 'likes' } })).status).toBe(400);
    expect((await call('GET', `/api/projects/${key}/edges?type=verifies`, { as: 'viewer' })).json).toHaveLength(1);

    const t = await call('GET', `/api/projects/${key}/trace/TC-0001`, { as: 'viewer' });
    expect(t.json.upstream.map((c: any[]) => c.map((i) => i.id))).toEqual([['REQ-001'], ['TC-0001']]);
    expect((await call('GET', `/api/projects/${key}/trace/NOPE-1`, { as: 'viewer' })).status).toBe(404);
    const cov = await call('GET', `/api/projects/${key}/coverage`, { as: 'viewer' });
    expect(cov.json.rows[0]).toMatchObject({ requirements: 1, withTests: 1, withStories: 0 });

    const del = await call('DELETE', `/api/projects/${key}/edges/${e.json.id}`, { as: 'author' });
    expect(del.status).toBe(200);
    const ret = await call('DELETE', `/api/projects/${key}/nodes/TC-0001`, { as: 'author' });
    expect(ret.json.removed[0].status).toBe('retired');
    expect((await call('GET', `/api/projects/${key}/nodes?kind=test`, { as: 'viewer' })).json).toHaveLength(0);
    expect((await call('GET', `/api/projects/${key}/nodes?kind=test&includeRetired=1`, { as: 'viewer' })).json).toHaveLength(1);
    expect((await call('GET', `/api/projects/${key}/nodes?kind=widget`, { as: 'viewer' })).status).toBe(400);
  });

  test('questions are answered by reviewers, not viewers', async () => {
    const q = await call('POST', `/api/projects/${key}/nodes`, { as: 'author', body: { kind: 'question', title: 'Referral window', data: { question: 'How many days is a referral valid?', addressedTo: 'Referral Operations Lead', why: 'The BRD gives no limit.', blocking: true } } });
    expect(q.json.id).toBe('Q-01');
    expect((await call('POST', `/api/projects/${key}/questions/Q-01/answer`, { as: 'viewer', body: { answer: '90 days' } })).status).toBe(403);
    expect((await call('POST', `/api/projects/${key}/questions/Q-01/answer`, { as: 'admin', body: { answer: '' } })).status).toBe(400);
    expect((await call('POST', `/api/projects/${key}/questions/REQ-001/answer`, { as: 'admin', body: { answer: 'x' } })).status).toBe(404);
    // accepted as a working assumption first: the real answer that follows clears the assumption mark
    expect((await call('POST', `/api/projects/${key}/questions/Q-01/accept`, { as: 'admin', body: { note: 'Assumed: 60 days' } })).json.assumption).toBe(true);
    const a = await call('POST', `/api/projects/${key}/questions/Q-01/answer`, { as: 'admin', body: { answer: '90 days from issue.' } });
    expect(a.json.assumption).toBe(false);
    expect(a.status).toBe(200);
    expect(a.json.data).toMatchObject({ answer: '90 days from issue.', answeredBy: 'Admin', blocking: true });
    expect(a.json.data.answeredAt).toMatch(/^\d{4}-/);
    const st = await call('GET', `/api/projects/${key}/stages`, { as: 'viewer' });
    expect(st.json[2].counts).toMatchObject({ questions: 1, questionsAnswered: 1, blockingOpen: 0 });
  });

  test('audit lists mutations for the project, newest first', async () => {
    const a = await call('GET', `/api/audit?project=${key}`, { as: 'viewer' });
    const actions = a.json.map((e: any) => e.action);
    expect(actions[0]).toBe('question.answer');
    // the answer's length is logged, never its words
    expect(a.json[0].detail).toBe('Answer saved (19 characters).');
    expect(JSON.stringify(a.json)).not.toContain('90 days from issue');
    expect(actions).toEqual(expect.arrayContaining(['project.create', 'project.update', 'node.create', 'node.edit', 'edge.add', 'edge.remove', 'node.remove']));
    expect((await call('GET', '/api/audit?project=NOPE', { as: 'viewer' })).status).toBe(404);
  });

  test('project delete is admin only', async () => {
    expect((await call('DELETE', `/api/projects/${key}`, { as: 'author' })).status).toBe(403);
    expect((await call('DELETE', `/api/projects/${key}`, { as: 'admin' })).status).toBe(200);
    expect((await call('GET', `/api/projects/${key}`, { as: 'viewer' })).status).toBe(404);
  });
});

describe('first run without a demo password', () => {
  test('first-run accounts must change their password before anything else; the admin change deletes the credentials file', async () => {
    const dir2 = mkdtempSync(join(tmpdir(), 'forge-first-'));
    delete process.env.FORGE_DEMO_PASSWORD;
    const made = await createApp({ dataDir: dir2, areas: [], providers: false, quiet: true });
    process.env.FORGE_DEMO_PASSWORD = PASSWORD;
    const srv = made.app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => srv.once('listening', () => r()));
    const b2 = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    try {
      const file = join(dir2, 'first-run-credentials.txt');
      expect(existsSync(file)).toBe(true);
      const pw = made.ctx.firstRun!.accounts.find((a) => a.username === 'admin')!.password;
      const login2 = await fetch(b2 + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: pw }) });
      expect(login2.status).toBe(200);
      expect((await login2.json()).user.mustChangePassword).toBe(true);
      const cookie = login2.headers.get('set-cookie')!.split(';')[0];
      const get = (p: string) => fetch(b2 + p, { headers: { cookie } });
      expect((await get('/api/auth/me')).status).toBe(200);
      const blocked = await get('/api/projects');
      expect(blocked.status).toBe(403);
      expect((await blocked.json()).error.detail).toEqual({ passwordChangeRequired: true });
      expect((await (await get('/api/system')).json()).signedIn).toBe(false);
      const changed = await fetch(b2 + '/api/auth/password', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ current: pw, next: 'my-own-admin-password' }) });
      expect(changed.status).toBe(200);
      const body = await changed.json();
      expect(body.firstRunFileDeleted).toBe(true);
      expect(body.user.mustChangePassword).toBeUndefined();
      expect(existsSync(file)).toBe(false);
      expect((await get('/api/projects')).status).toBe(200);
    } finally {
      srv.closeAllConnections();
      await new Promise<void>((r) => srv.close(() => r()));
      made.close();
      rmSync(dir2, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});

describe('security follow-ups', () => {
  test('every API answer says Cache-Control: no-store', async () => {
    expect((await call('GET', '/api/auth/me', { as: 'viewer' })).headers.get('cache-control')).toBe('no-store');
    expect((await call('GET', '/api/auth/me')).headers.get('cache-control')).toBe('no-store'); // refusals too
    expect((await call('GET', '/api/no-such-endpoint', { as: 'viewer' })).headers.get('cache-control')).toBe('no-store');
  });

  test('admins see first-run accounts and can require a change at next sign-in, audited', async () => {
    expect((await call('GET', '/api/users/first-run', { as: 'author' })).status).toBe(403);
    const list = await call('GET', '/api/users/first-run', { as: 'admin' });
    expect(list.status).toBe(200);
    // these accounts still use the password in first-run-credentials.txt (the password is never shown)
    expect(list.json.accounts.map((a: any) => [a.username, a.reason])).toEqual([['admin', 'file'], ['author', 'file'], ['reviewer', 'file'], ['viewer', 'file']]);
    expect(list.text).not.toContain(PASSWORD);
    const made = await call('POST', '/api/users', { as: 'admin', body: { username: 'temp.person', role: 'viewer', password: 'temporary-password-1' } });
    expect((await call('POST', `/api/users/${made.json.id}/require-password-change`, { as: 'author' })).status).toBe(403);
    const r = await call('POST', `/api/users/${made.json.id}/require-password-change`, { as: 'admin' });
    expect(r.json.mustChangePassword).toBe(true);
    await login('temp.person', 'temporary-password-1');
    expect((await call('GET', '/api/projects', { as: 'temp.person' })).json.error.detail).toEqual({ passwordChangeRequired: true });
    const audit = await call('GET', '/api/audit', { as: 'admin' });
    expect(audit.json.find((e: any) => e.action === 'user.require-password-change')).toMatchObject({ target: 'temp.person', userName: 'Admin' });
  });
});

describe('audit for non-admins', () => {
  test('hides failed sign-ins and refused uploads, and every network address, from everyone but admins', async () => {
    await call('POST', '/api/auth/login', { body: { username: 'viewer', password: 'wrong-password-x' } });
    ctx.repo.audit({ userId: '', userName: 'system', action: 'ingest.fail', target: 'ELIG', detail: 'Results post refused from 203.0.113.9: wrong token.' });
    ctx.repo.audit({ userId: 'u', userName: 'Someone', action: 'other.thing', target: '::ffff:10.1.2.3', detail: 'Called from 2001:db8::1 and 198.51.100.7 at 10:00:00, then from ::1.' });
    for (const role of ['viewer', 'reviewer', 'author']) {
      const a = await call('GET', '/api/audit?limit=500', { as: role });
      const actions = a.json.map((e: any) => e.action);
      expect(actions).not.toContain('auth.fail');
      expect(actions).not.toContain('ingest.fail');
      expect(a.text).not.toMatch(/127\.0\.0\.1|203\.0\.113\.9|198\.51\.100\.7|2001:db8|10\.1\.2\.3/);
      expect(a.json.find((e: any) => e.action === 'other.thing').detail).toBe('Called from (address hidden) and (address hidden) at 10:00:00, then from (address hidden).');
    }
    const admin = await call('GET', '/api/audit?limit=500', { as: 'admin' });
    expect(admin.json.map((e: any) => e.action)).toEqual(expect.arrayContaining(['auth.fail', 'ingest.fail']));
    expect(admin.text).toContain('203.0.113.9');
  });
});

describe('exit criteria changes are audited (package APP)', () => {
  test('each changed exit criterion is written to the audit log with its old and new value', async () => {
    const made = await call('POST', '/api/projects', { as: 'author', body: { name: 'Lakeside Claims Feed', key: 'LCF' } });
    expect(made.status).toBe(201);
    const p = await call('PATCH', '/api/projects/LCF', { as: 'author', body: { settings: { exitCriteria: { minPassPct: 90, maxOpenHigh: 1 } } } });
    expect(p.status).toBe(200);
    expect(p.json.settings.exitCriteria).toMatchObject({ minPassPct: 90, maxOpenHigh: 1, minExecutedPct: 95, maxOpenCritical: 0 });
    const log = (await call('GET', '/api/audit?limit=500', { as: 'admin' })).json as { action: string; detail?: string; target?: string }[];
    const rows = log.filter((a) => a.action === 'project.exit-criteria' && a.target === 'LCF').map((a) => a.detail).sort();
    expect(rows).toEqual(['Open high defects (at most): 2 to 1', 'Pass rate of executed tests (at least, %): 95 to 90']);
    // a settings change that leaves the exit criteria alone adds no exit-criteria rows
    await call('PATCH', '/api/projects/LCF', { as: 'author', body: { settings: { sprintLengthDays: 5 } } });
    const after = ((await call('GET', '/api/audit?limit=500', { as: 'admin' })).json as { action: string; target?: string }[]).filter((a) => a.action === 'project.exit-criteria' && a.target === 'LCF');
    expect(after).toHaveLength(2);
  });
  test('the exit criteria validator (for the PATCH handler) names the first bad value', () => {
    expect(exitCriteriaProblem({ minPassPct: 90, maxOpenHigh: 0 })).toBeUndefined();
    expect(exitCriteriaProblem({ minPassPct: 120 })).toBe('Pass rate of executed tests (at least, %) must be a number from 0 to 100.');
    expect(exitCriteriaProblem({ maxFlaky: -1 })).toBe('Flaky tests (at most) must be a whole number, 0 or more.');
    expect(exitCriteriaProblem({ requireAllMustHaveCovered: 'yes' })).toMatch(/must be yes or no/);
  });
  test('a bad exit criterion sent straight to the server is refused and nothing is saved', async () => {
    const bad = await call('PATCH', '/api/projects/LCF', { as: 'author', body: { settings: { exitCriteria: { minPassPct: 500 } } } });
    expect(bad.status).toBe(400);
    const now = (await call('GET', '/api/projects/LCF', { as: 'author' })).json;
    expect(now.settings.exitCriteria.minPassPct).toBe(90);
  });
});
