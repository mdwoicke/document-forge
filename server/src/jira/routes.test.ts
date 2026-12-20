import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../../shared/types.ts';
import { jiraDeps, register } from '../routes/jira.ts';
import { type FakeJira, startFakeJira } from './fake-server.ts';
import { makeCtx } from './test-support.ts';

let fake: FakeJira, server: Server, base: string;
const ctx = makeCtx();
beforeAll(async () => {
  fake = await startFakeJira(0, { projects: ['FRG'] });
  ctx.repo.setSetting('jira.site', fake.url);
  ctx.repo.setSetting('jira.email', 'tester@example.test');
  ctx.repo.setSecret('jira_token', 'fake-token');
  // Role from a test header; the real requireRole comes from core.
  ctx.requireRole = (...roles: Role[]) => (req, res, next) => {
    const role = String(req.headers['x-role'] ?? 'viewer') as Role;
    if (roles.length && !roles.includes(role)) { res.status(403).json({ error: { code: 'forbidden', message: 'No.' } }); return; }
    (req as unknown as { role: Role }).role = role; next();
  };
  ctx.user = (req) => ({ id: 'u-' + (req as unknown as { role: Role }).role, username: 'x', displayName: 'X', role: (req as unknown as { role: Role }).role, createdAt: '' });
  Object.assign(jiraDeps, { sleep: async () => {} });
  const app = express();
  app.use(express.json());
  register(app, ctx);
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/projects/FRG/jira`;
});
afterAll(async () => { server.close(); await fake.close(); });

const call = (method: string, path: string, role: Role, body?: unknown) => fetch(base + path, { method, headers: { 'x-role': role, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });

describe('Jira routes', () => {
  it('GET mapping merges defaults and never returns the token', async () => {
    const r = await call('GET', '/mapping', 'viewer');
    const j = await r.json();
    expect(j).toMatchObject({ projectKey: 'FRG', site: fake.url, email: 'tester@example.test', hasToken: true, flattenParentEpic: true, issueTypes: { l1: 'Epic', l3: 'Story', l4: 'Sub-task' } });
    expect(JSON.stringify(j)).not.toContain('fake-token');
  });

  it('PUT mapping: authors edit the mapping, only admins change site credentials', async () => {
    expect((await call('PUT', '/mapping', 'reviewer', { labels: ['x'] })).status).toBe(403);
    const ok = await call('PUT', '/mapping', 'author', { labels: ['release-1'] });
    expect(ok.status).toBe(200);
    expect((await ok.json()).labels).toEqual(['release-1']);
    expect((await call('PUT', '/mapping', 'author', { token: 'new' })).status).toBe(403);
    expect((await call('PUT', '/mapping', 'author', { site: 'https://other.example.test' })).status).toBe(403);
    // Round-tripping the GET body (site, email, hasToken unchanged) is allowed for authors.
    const round = await (await call('GET', '/mapping', 'author')).json();
    expect((await call('PUT', '/mapping', 'author', round)).status).toBe(200);
    const bad = await call('PUT', '/mapping', 'author', { labels: ['has space'] });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.message).toMatch(/spaces/);
  });

  it('exports CSV with the validation header, and exposes the validation endpoint', async () => {
    const r = await call('GET', '/export?format=csv', 'viewer');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toMatch(/text\/csv/);
    const v = JSON.parse(r.headers.get('x-forge-validation')!);
    expect(v).toMatchObject({ ok: true, errors: 0 });
    const full = await (await call('GET', '/validate', 'viewer')).json();
    expect(full.ok).toBe(true);
    const x = await call('GET', '/export?format=xlsx', 'viewer');
    expect(x.headers.get('content-type')).toMatch(/spreadsheetml/);
  });

  it('enforces roles: reviewer may dry-run but not push; rollback needs a preview token and a reviewer or admin; audits each step', async () => {
    const dr = await (await call('POST', '/dry-run', 'reviewer')).json();
    expect(dr.totals.create).toBeGreaterThan(0);
    expect((await call('POST', '/push', 'reviewer', { dryRunId: dr.id, confirmToken: dr.confirmToken })).status).toBe(403);
    expect((await call('POST', '/push', 'viewer', { dryRunId: dr.id, confirmToken: dr.confirmToken })).status).toBe(403);
    const wrong = await call('POST', '/push', 'author', { dryRunId: dr.id, confirmToken: 'nope' });
    expect(wrong.status).toBe(403);
    const ok = await call('POST', '/push', 'author', { dryRunId: dr.id, confirmToken: dr.confirmToken });
    expect(ok.status).toBe(200);
    expect((await ok.json()).failed).toEqual([]);
    const pushes = await (await call('GET', '/pushes', 'viewer')).json();
    expect(pushes).toHaveLength(1);
    // Rollback is two steps: a preview that writes nothing, then a confirm with its token by a reviewer or admin.
    expect((await call('POST', '/rollback/preview', 'viewer')).status).toBe(403);
    const writes = fake.state.writes();
    const pv = await (await call('POST', '/rollback/preview', 'author')).json();
    expect(fake.state.writes()).toBe(writes);
    expect(pv.totals.delete).toBeGreaterThan(0);
    expect(pv.items.every((i: { action: string }) => i.action === 'delete')).toBe(true);
    expect(pv.confirmToken).toBeTruthy();
    expect((await call('POST', '/rollback', 'reviewer')).status).toBe(400); // no token
    expect((await call('POST', '/rollback', 'author', { rollbackId: pv.id, confirmToken: pv.confirmToken })).status).toBe(403);
    expect((await call('POST', '/rollback', 'reviewer', { rollbackId: pv.id, confirmToken: 'wrong' })).status).toBe(403);
    expect(fake.state.writes()).toBe(writes);
    const rb = await call('POST', '/rollback', 'reviewer', { rollbackId: pv.id, confirmToken: pv.confirmToken });
    expect((await rb.json()).rolledBack).toBe(true);
    expect((await call('POST', '/rollback', 'admin', { rollbackId: pv.id, confirmToken: pv.confirmToken })).status).toBe(409);
    const actions = (ctx.repo._audit as { action: string }[]).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['jira.dry-run', 'jira.push', 'jira.push-refused', 'jira.rollback-preview', 'jira.rollback-refused', 'jira.rollback']));
  });

  it('pins the full Jira role table (403 means refused by role; any other status means allowed)', async () => {
    // Bodies are empty or harmless, so a refusal can only come from the role check.
    const endpoints: [string, string, string, unknown?][] = [
      ['export', 'GET', '/export?format=csv'],
      ['validate', 'GET', '/validate'],
      ['read mapping', 'GET', '/mapping'],
      ['save mapping', 'PUT', '/mapping', {}],
      ['choose a Jira parent', 'PUT', '/parent-choice', { childId: 'NOPE-1' }],
      ['test connection', 'POST', '/test-connection'],
      ['dry run', 'POST', '/dry-run'],
      ['push', 'POST', '/push', {}],
      ['rollback preview', 'POST', '/rollback/preview', {}],
      ['rollback', 'POST', '/rollback', {}],
    ];
    const allowed: Record<string, Role[]> = {
      'export': ['viewer', 'author', 'reviewer', 'admin'],
      'validate': ['viewer', 'author', 'reviewer', 'admin'],
      'read mapping': ['viewer', 'author', 'reviewer', 'admin'],
      'save mapping': ['author', 'admin'],
      'choose a Jira parent': ['author', 'admin'],
      'test connection': ['author', 'reviewer', 'admin'],
      'dry run': ['author', 'reviewer', 'admin'],
      'push': ['author', 'admin'],
      'rollback preview': ['author', 'reviewer', 'admin'],
      'rollback': ['reviewer', 'admin'],
    };
    const got: Record<string, Role[]> = {};
    for (const [name, method, path, body] of endpoints) {
      got[name] = [];
      for (const role of ['viewer', 'author', 'reviewer', 'admin'] as Role[]) {
        const r = await call(method, path, role, body ?? (method === 'GET' ? undefined : {}));
        if (r.status !== 403) got[name].push(role);
      }
    }
    expect(got).toEqual(allowed);
  });

  it('audits connection tests and refused dry runs, with who and why, and never the token', async () => {
    const audit = ctx.repo._audit as { action: string; userName?: string; detail?: string }[];
    const from = audit.length;
    expect((await call('POST', '/test-connection', 'reviewer')).status).toBe(200);
    expect((await call('POST', '/test-connection', 'viewer')).status).toBe(403);
    expect((await call('POST', '/dry-run', 'viewer')).status).toBe(403);
    ctx.repo.setSecret('jira_token', null);
    expect((await call('POST', '/dry-run', 'author')).status).toBe(400);
    expect((await call('POST', '/test-connection', 'author')).status).toBe(400);
    ctx.repo.setSecret('jira_token', 'fake-token');
    const rows = audit.slice(from);
    expect(rows.map((a) => a.action)).toEqual(['jira.test-connection', 'jira.test-connection', 'jira.dry-run-refused', 'jira.dry-run-refused', 'jira.test-connection']);
    expect(rows[0].detail).toMatch(/^Connected to /);
    expect(rows[1].detail).toMatch(/Refused: Your role is viewer/);
    expect(rows[2].detail).toMatch(/Refused: Your role is viewer/);
    expect(rows[3].detail).toMatch(/Refused: Jira is not set up yet: the API token is missing/);
    expect(rows[4].detail).toMatch(/^Failed: Jira is not set up yet/);
    expect(rows.every((a) => a.userName === 'X')).toBe(true);
    expect(JSON.stringify(audit)).not.toContain('fake-token');
  });

  it('shows the plan warnings with their items in the preview, and stores a parent choice for an item with two parents', async () => {
    ctx.repo.addEdge('p1', 'STO-003', 'SUB-001', 'parent');
    try {
      const v = (await (await call('GET', '/rows', 'viewer')).json()).validation;
      const n = v.notices.find((x: { code: string }) => x.code === 'two-parents');
      expect(n.choice).toMatchObject({ childId: 'SUB-001', chosen: 'STO-001', why: 'first-linked' });
      expect(v.warnings).toContain(n.message);
      expect((await call('PUT', '/parent-choice', 'author', { childId: 'SUB-001', parentId: 'EPI-02' })).status).toBe(400);
      const r = await call('PUT', '/parent-choice', 'author', { childId: 'SUB-001', parentId: 'STO-003' });
      expect(r.status).toBe(200);
      const after = (await r.json()).notices.find((x: { code: string }) => x.code === 'two-parents');
      expect(after.choice).toMatchObject({ chosen: 'STO-003', why: 'person' });
      expect(after.choice.chosenBy).not.toBe('u-author'); // a name, never the raw user id
      expect((ctx.repo._audit as { action: string }[]).at(-1)!.action).toBe('jira.parent-choice');
      expect((await call('PUT', '/parent-choice', 'author', { childId: 'SUB-001', parentId: null })).status).toBe(200);
    } finally {
      ctx.repo.removeEdge('p1', ctx.repo._edges.at(-1)!.id);
    }
  });

  it('refuses a plain http Jira site that is not on this computer, and audits the old and new site but never the email or token', async () => {
    const site = (body: unknown) => fetch(base.replace(/\/api\/projects\/FRG\/jira$/, '/api/jira') + '/site', { method: 'PUT', headers: { 'x-role': 'admin', 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const bad = await site({ site: 'http://jira.example.test' });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.message).toMatch(/plain http, so the Jira API token would travel unencrypted/);
    expect((await call('PUT', '/mapping', 'admin', { site: 'http://jira.example.test' })).status).toBe(400);
    for (const local of ['http://localhost:4899', 'http://[::1]:4899']) expect((await site({ site: local })).status).toBe(200);
    expect((await site({ site: 'https://acme.atlassian.net' })).status).toBe(200);
    const ok = await site({ site: fake.url, email: 'secret-person@example.test', token: 'fake-token' });
    expect(ok.status).toBe(200);
    const last = (ctx.repo._audit as { action: string; detail: string }[]).at(-1)!;
    expect(last.action).toBe('jira.site');
    expect(last.detail).toBe(`Jira site: https://acme.atlassian.net to ${fake.url}. Account email changed. API token changed.`);
    expect(JSON.stringify(ctx.repo._audit)).not.toMatch(/secret-person|fake-token/);
    ctx.repo.setSetting('jira.email', 'tester@example.test');
    // A plain http site stored earlier: the connection test warns and sends nothing.
    ctx.repo.setSetting('jira.site', 'http://jira.example.test');
    const before = fake.state.log.length;
    const t = await call('POST', '/test-connection', 'admin');
    expect(t.status).toBe(400);
    expect((await t.json()).error.message).toMatch(/travel unencrypted.*Nothing was sent/);
    expect(fake.state.log.length).toBe(before);
    ctx.repo.setSetting('jira.site', fake.url);
  });

  it('records the warning count in the export audit entry', async () => {
    expect((await call('GET', '/export?format=csv', 'viewer')).status).toBe(200);
    const last = (ctx.repo._audit as { action: string; detail: string }[]).at(-1)!;
    expect(last.action).toBe('jira.export');
    expect(last.detail).toMatch(/^\d+ rows, 0 validation errors, \d+ warnings\.$/);
  });

  it('lets an admin set the Document Forge address used for trace links', async () => {
    const site = (path: string, role: Role, body?: unknown) => fetch(base.replace(/\/api\/projects\/FRG\/jira$/, '/api/jira') + path, { method: body ? 'PUT' : 'GET', headers: { 'x-role': role, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    expect((await (await call('GET', '/rows', 'viewer')).json()).traceIncluded).toBe(false);
    expect((await site('/site', 'author', { publicUrl: 'https://forge.example.test' })).status).toBe(403);
    expect((await site('/site', 'admin', { publicUrl: 'forge.example.test' })).status).toBe(400);
    const ok = await site('/site', 'admin', { publicUrl: 'https://forge.example.test/' });
    expect((await ok.json()).publicUrl).toBe('https://forge.example.test');
    const rows = await (await call('GET', '/rows', 'viewer')).json();
    expect(rows.traceIncluded).toBe(true);
    expect(rows.rows.flat().join(' ')).toContain('Trace: https://forge.example.test/#/p/FRG/trace/');
    await site('/site', 'admin', { publicUrl: '' });
  });

  it('answers jira-unreachable during an outage', async () => {
    fake.state.failMode = 'outage';
    const r = await call('POST', '/test-connection', 'reviewer');
    expect(r.status).toBe(502);
    expect((await r.json()).error.code).toBe('jira-unreachable');
    fake.state.failMode = 'none';
  });
});
