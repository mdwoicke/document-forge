// Removing and restoring items, and deleting test runs, source documents, snapshots; disabling users. Real HTTP on port 0.
import { test, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp, type CoreCtx } from '../app.ts';
import { addDoc } from '../pipeline/testing/fake.ts';
import { BRD_V1 } from '../pipeline/testing/fixture.ts';
import { insertRun, ensureResultTables } from '../results/store.ts';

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
  dir = mkdtempSync(join(tmpdir(), 'forge-removal-routes-'));
  process.env.FORGE_DEMO_PASSWORD = PASSWORD;
  const made = await createApp({ dataDir: dir, areas: ['intake', 'documents', 'results', 'plan', 'jira'], providers: false, quiet: true });
  ctx = made.ctx; close = made.close;
  server = made.app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => server.once('listening', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const u of ['admin', 'author', 'reviewer', 'viewer']) {
    const res = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: u, password: PASSWORD }) });
    jars[u] = (res.headers.get('set-cookie') ?? '').split(';')[0];
  }
}, 30_000);

afterAll(async () => {
  delete process.env.FORGE_DEMO_PASSWORD;
  server?.closeAllConnections();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  close?.();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

/** REQ-001 (cites the BRD) -> STO-001 (only from REQ-001), STO-002 (also from REQ-002); TC-0001 verifies REQ-001 and tests STO-001. */
function seed(key: string) {
  const p = ctx.repo.createProject({ name: `Removal ${key}`, key }, 'u-author');
  addDoc(ctx.repo, p.id, { docId: `${key}-brd`, name: 'BRD', docType: 'brd', primary: true, lines: BRD_V1 });
  addDoc(ctx.repo, p.id, { docId: `${key}-notes`, name: 'Notes', docType: 'meeting-notes', lines: [[['Notes'], 'The team met on Tuesday.'], [['Notes'], 'Nothing was decided.']] });
  addDoc(ctx.repo, p.id, { docId: `${key}-guide`, name: 'Guide', docType: 'companion-guide', lines: [[['Guide'], 'Files arrive daily.']] });
  const node = (id: string, kind: any, title: string, data: unknown, stage: any, citations: { sentenceId: string }[] = []) =>
    ctx.repo.createNode(p.id, { id, kind, title, data, stage, status: 'approved', citations }, 'Author');
  node('REQ-001', 'requirement', 'Process within one day', { statement: 'The hub shall process updates within one business day.', type: 'functional', priority: 'must' }, 'understand', [{ sentenceId: `${key}-brdv1:3` }]);
  node('REQ-002', 'requirement', 'Reject bad ids', { statement: 'The hub shall reject a record with a bad member id.', type: 'functional', priority: 'must' }, 'understand', [{ sentenceId: `${key}-guidev1:0` }]);
  node('STO-001', 'backlog', 'Process updates', { level: 3, description: 'As an analyst, I want updates processed, so that members are current.', acceptance: [], estimate: { points: 3, reasoning: 'x' } }, 'backlog');
  node('STO-002', 'backlog', 'Validate ids', { level: 3, description: 'As an analyst, I want ids checked, so that bad rows are caught.', acceptance: [], estimate: { points: 5, reasoning: 'x' } }, 'backlog');
  node('TC-0001', 'test', 'Processed in a day', { type: 'positive', layer: 'file', preconditions: [], steps: [], testData: '', expected: 'done', priority: 'high', automation: 'manual' }, 'tests');
  node('TC-0002', 'test', 'Bad id rejected', { type: 'negative', layer: 'file', preconditions: [], steps: [], testData: '', expected: 'rejected', priority: 'high', automation: 'manual' }, 'tests');
  ctx.repo.addEdge(p.id, 'REQ-001', 'STO-001', 'derives');
  ctx.repo.addEdge(p.id, 'REQ-001', 'STO-002', 'derives');
  ctx.repo.addEdge(p.id, 'REQ-002', 'STO-002', 'derives');
  ctx.repo.addEdge(p.id, 'TC-0001', 'REQ-001', 'verifies');
  ctx.repo.addEdge(p.id, 'TC-0001', 'STO-001', 'tests');
  ctx.repo.addEdge(p.id, 'TC-0002', 'REQ-002', 'verifies');
  return p;
}

test('impact, remove with dependents, removed list, parent removed, restore', async () => {
  const p = seed('RMV');
  const base0 = `/api/projects/RMV`;
  const impact = await call('GET', `${base0}/nodes/REQ-001/removal`, { as: 'viewer' });
  expect(impact.status, impact.text).toBe(200);
  expect(impact.json.item).toMatchObject({ id: 'REQ-001', kind: 'requirement' });
  const dep = Object.fromEntries(impact.json.dependents.map((d: any) => [d.id, d.soleSupport]));
  expect(dep).toEqual({ 'STO-001': true, 'STO-002': false, 'TC-0001': true });
  expect(impact.json.notes.join(' ')).toContain('It stays in the history and can be restored.');

  const before = (await call('GET', `${base0}/stages`, { as: 'viewer' })).json;
  expect((await call('DELETE', `${base0}/nodes/REQ-001`, { as: 'viewer', body: {} })).status).toBe(403);
  expect((await call('DELETE', `${base0}/nodes/REQ-001`, { as: 'author', body: { also: ['REQ-002'] } })).status).toBe(400);
  const rm = await call('DELETE', `${base0}/nodes/REQ-001`, { as: 'author', body: { also: ['STO-001', 'TC-0001'], reason: 'Out of scope for release 1' } });
  expect(rm.status, rm.text).toBe(200);
  expect(rm.json.removed.map((n: any) => n.id)).toEqual(['REQ-001', 'STO-001', 'TC-0001']);
  expect(rm.json.removed.every((n: any) => n.status === 'retired' && n.removal.by === 'Author')).toBe(true);
  expect((await call('DELETE', `${base0}/nodes/REQ-001`, { as: 'author', body: {} })).status).toBe(409);

  const live = (await call('GET', `${base0}/nodes`, { as: 'viewer' })).json.map((n: any) => n.id);
  expect(live).toEqual(expect.not.arrayContaining(['REQ-001', 'STO-001', 'TC-0001']));
  const sto2 = (await call('GET', `${base0}/nodes/STO-002`, { as: 'viewer' })).json;
  expect(sto2.derived.parentRemoved).toEqual(['REQ-001']);
  const after = (await call('GET', `${base0}/stages`, { as: 'viewer' })).json;
  const count = (s: any[], stage: string, k: string) => s.find((x) => x.stage === stage).counts[k];
  expect(count(after, 'understand', 'requirements')).toBe(count(before, 'understand', 'requirements') - 1);
  expect(count(after, 'backlog', 'stories')).toBe(count(before, 'backlog', 'stories') - 1);
  expect(count(after, 'tests', 'tests')).toBe(count(before, 'tests', 'tests') - 1);

  const removed = await call('GET', `${base0}/removed`, { as: 'viewer' });
  expect(removed.json.map((r: any) => r.id).sort()).toEqual(['REQ-001', 'STO-001', 'TC-0001']);
  const req = removed.json.find((r: any) => r.id === 'REQ-001');
  expect(req).toMatchObject({ removedBy: 'Author', reason: 'Out of scope for release 1', previousStatus: 'approved', kind: 'requirement' });
  expect(req.removedWith.sort()).toEqual(['STO-001', 'TC-0001']);

  // Audit: one row naming every id, no titles.
  const audit = (await call('GET', `/api/audit?project=RMV&action=node.remove`, { as: 'viewer' })).json;
  expect(audit).toHaveLength(1);
  expect(audit[0].detail).toContain('REQ-001 (requirement) and 2 linked items: STO-001, TC-0001');
  expect(audit[0].detail).not.toContain('Process within one day');

  // Restore with what went with it.
  expect((await call('POST', `${base0}/nodes/REQ-002/restore`, { as: 'author', body: {} })).status).toBe(409);
  const rs = await call('POST', `${base0}/nodes/REQ-001/restore`, { as: 'author', body: { also: req.removedWith } });
  expect(rs.status, rs.text).toBe(200);
  expect(rs.json.restored.map((n: any) => [n.id, n.status])).toEqual([['REQ-001', 'approved'], ['STO-001', 'approved'], ['TC-0001', 'approved']]);
  expect((await call('GET', `${base0}/removed`, { as: 'viewer' })).json).toEqual([]);
  expect((await call('GET', `${base0}/stages`, { as: 'viewer' })).json.map((s: any) => s.counts)).toEqual(before.map((s: any) => s.counts));
  expect((await call('GET', `/api/audit?project=RMV&action=node.restore`, { as: 'viewer' })).json).toHaveLength(1);

  // Old callers: no body removes the one item. A PATCH to 'retired' is listed too.
  expect((await call('DELETE', `${base0}/nodes/TC-0002`, { as: 'author' })).json.removed[0].id).toBe('TC-0002');
  await call('PATCH', `${base0}/nodes/STO-002`, { as: 'author', body: { status: 'retired' } });
  expect((await call('GET', `${base0}/removed`, { as: 'viewer' })).json.map((r: any) => r.id).sort()).toEqual(['STO-002', 'TC-0002']);
  await call('PATCH', `${base0}/nodes/STO-002`, { as: 'author', body: { status: 'draft' } });
  expect((await call('GET', `${base0}/removed`, { as: 'viewer' })).json.map((r: any) => r.id)).toEqual(['TC-0002']);
  expect(p.id).toBeTruthy();
});

test('source documents: refused while cited or primary with live requirements; otherwise deleted with every version', async () => {
  const p = seed('DOCS');
  const docs = (await call('GET', '/api/projects/DOCS/docs', { as: 'viewer' })).json;
  expect(docs).toHaveLength(3);
  const guide = await call('DELETE', '/api/projects/DOCS/docs/DOCS-guide', { as: 'author' });
  expect(guide.status).toBe(409);
  expect(guide.json.error.detail).toMatchObject({ reason: 'in-use', items: ['REQ-002'] });
  expect(guide.json.error.message).toContain('1 live item cites this document');
  const brd = await call('DELETE', '/api/projects/DOCS/docs/DOCS-brd', { as: 'author' });
  expect(brd.status).toBe(409);
  expect(brd.json.error.detail.reason).toBe('primary');
  expect((await call('DELETE', '/api/projects/DOCS/docs/DOCS-notes', { as: 'viewer' })).status).toBe(403);
  const ok = await call('DELETE', '/api/projects/DOCS/docs/DOCS-notes', { as: 'author' });
  expect(ok.status, ok.text).toBe(200);
  expect(ok.json).toEqual({ ok: true });
  expect((await call('GET', '/api/projects/DOCS/docs', { as: 'viewer' })).json).toHaveLength(2);
  expect(ctx.repo.listDocVersions('DOCS-notes')).toEqual([]);
  expect(ctx.repo.sentence('DOCS-notesv1:0')).toBeUndefined();
  // Once the citing requirement is removed, the guide can go.
  await call('DELETE', '/api/projects/DOCS/nodes/REQ-002', { as: 'author' });
  expect((await call('DELETE', '/api/projects/DOCS/docs/DOCS-guide', { as: 'author' })).status).toBe(200);
  // Restoring an item whose cited document is gone: it comes back with its stored quotes; reads do not fail.
  expect((await call('POST', '/api/projects/DOCS/nodes/REQ-002/restore', { as: 'author', body: {} })).status).toBe(200);
  expect((await call('GET', '/api/projects/DOCS/nodes/REQ-002', { as: 'viewer' })).json.status).toBe('approved');
  expect((await call('GET', '/api/projects/DOCS/trace/REQ-002', { as: 'viewer' })).status).toBe(200);
  expect((await call('GET', '/api/projects/DOCS/documents/rtm', { as: 'viewer' })).status).toBe(200);
  expect((await call('GET', '/api/projects/DOCS/documents/rtm/export?format=md', { as: 'viewer' })).status).toBe(200);
  // The primary document: remove every live requirement, delete it, restore one.
  for (const id of ['REQ-001', 'REQ-002']) expect((await call('DELETE', `/api/projects/DOCS/nodes/${id}`, { as: 'author' })).status).toBe(200);
  expect((await call('DELETE', '/api/projects/DOCS/docs/DOCS-brd', { as: 'author' })).status).toBe(200);
  expect((await call('POST', '/api/projects/DOCS/nodes/REQ-001/restore', { as: 'author', body: {} })).status).toBe(200);
  expect((await call('GET', '/api/projects/DOCS/trace/REQ-001', { as: 'viewer' })).status).toBe(200);
  expect((await call('GET', '/api/projects/DOCS/documents/rtm/export?format=md', { as: 'viewer' })).status).toBe(200);
  expect((await call('GET', '/api/projects/DOCS/stages', { as: 'viewer' })).status).toBe(200);
  const audit = (await call('GET', '/api/audit?project=DOCS&action=intake.doc-delete', { as: 'viewer' })).json;
  expect(audit).toHaveLength(3);
  expect(JSON.stringify(audit)).not.toContain('Notes');
  expect(p.id).toBeTruthy();
});

test('a test run can be deleted by reviewers; the dashboard recomputes', async () => {
  const p = seed('RUNS');
  ensureResultTables(ctx.db);
  const run = insertRun(ctx.db, { projectId: p.id, source: 'upload', format: 'junit', label: 'nightly.xml', ranAt: '2027-01-05T10:00:00Z' }, [
    { testId: 'TC-0001', name: 'TC-0001', status: 'passed', durationMs: 5 }, { testId: 'TC-0002', name: 'TC-0002', status: 'failed', durationMs: 5 },
  ]);
  const ref = insertRun(ctx.db, { projectId: p.id, source: 'sample', format: 'junit', label: 'reference.xml', ranAt: '2027-01-04T10:00:00Z', origin: 'reference' }, [
    { testId: 'TC-0001', name: 'TC-0001', status: 'passed', durationMs: 5 },
  ]);
  const d1 = (await call('GET', '/api/projects/RUNS/dashboard', { as: 'viewer' })).json;
  expect(d1.totals.executed).toBe(2);
  expect((await call('DELETE', `/api/projects/RUNS/results/runs/${run.id}`, { as: 'viewer' })).status).toBe(403);
  const del = await call('DELETE', `/api/projects/RUNS/results/runs/${run.id}`, { as: 'reviewer' });
  expect(del.status, del.text).toBe(200);
  expect((await call('DELETE', `/api/projects/RUNS/results/runs/${run.id}`, { as: 'reviewer' })).status).toBe(404);
  const d2 = (await call('GET', '/api/projects/RUNS/dashboard', { as: 'viewer' })).json;
  expect(d2.totals.executed).toBeLessThan(2);
  expect(d2.runs.map((r: any) => r.id)).toEqual([ref.id]);
  expect((await call('DELETE', `/api/projects/RUNS/results/runs/${ref.id}`, { as: 'author' })).status).toBe(200);
  const d3 = (await call('GET', '/api/projects/RUNS/dashboard', { as: 'viewer' })).json;
  expect(d3.totals.executed).toBe(0);
  expect(d3.evidence).toBe('none');
  const audit = (await call('GET', '/api/audit?project=RUNS&action=results.run-delete', { as: 'viewer' })).json;
  expect(audit).toHaveLength(2);
  expect(JSON.stringify(audit)).not.toContain('nightly.xml');
});

test('a saved snapshot can be deleted, and its number is not reused', async () => {
  seed('SNAP');
  const s1 = await call('POST', '/api/projects/SNAP/documents/rtm/snapshots', { as: 'author', body: { note: 'first' } });
  expect(s1.status, s1.text).toBe(201);
  expect((await call('DELETE', '/api/projects/SNAP/documents/rtm/snapshots/1', { as: 'viewer' })).status).toBe(403);
  expect((await call('DELETE', '/api/projects/SNAP/documents/rtm/snapshots/1', { as: 'author' })).json).toEqual({ ok: true });
  expect((await call('GET', '/api/projects/SNAP/documents/rtm/snapshots/1', { as: 'viewer' })).status).toBe(404);
  expect((await call('DELETE', '/api/projects/SNAP/documents/rtm/snapshots/1', { as: 'author' })).status).toBe(404);
  const s2 = await call('POST', '/api/projects/SNAP/documents/rtm/snapshots', { as: 'author', body: {} });
  expect(s2.json.version).toBe(2);
});

test('users: an admin cannot disable their own account; others can be disabled and enabled', async () => {
  const users = (await call('GET', '/api/users', { as: 'admin' })).json;
  const admin = users.find((u: any) => u.username === 'admin');
  const author = users.find((u: any) => u.username === 'author');
  const self = await call('PATCH', `/api/users/${admin.id}`, { as: 'admin', body: { disabled: true } });
  expect(self.status).toBe(400);
  expect(self.json.error.message).toContain('cannot disable your own account');
  expect((await call('PATCH', `/api/users/${author.id}`, { as: 'author', body: { disabled: true } })).status).toBe(403);
  expect((await call('PATCH', `/api/users/${author.id}`, { as: 'admin', body: { disabled: true } })).json.disabled).toBe(true);
  expect((await call('GET', '/api/auth/me', { as: 'author' })).status).toBe(401);
  expect((await call('PATCH', `/api/users/${author.id}`, { as: 'admin', body: { disabled: false } })).json.disabled).toBeFalsy();
  // Disabling ended the author's sessions: sign in again for the tests after this one.
  const res = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'author', password: PASSWORD }) });
  jars.author = (res.headers.get('set-cookie') ?? '').split(';')[0];
});

test('jira: a removed item that is in Jira is named in the plan, never pushed', async () => {
  const p = seed('JIRA');
  ctx.db.prepare('insert into jira_links (project_id, node_id, jira_key) values (?, ?, ?)').run(p.id, 'STO-001', 'ELIG-7');
  expect((await call('DELETE', '/api/projects/JIRA/nodes/STO-001', { as: 'admin' })).status).toBe(200);
  const v = await call('GET', '/api/projects/JIRA/jira/validate', { as: 'viewer' });
  expect(v.status, v.text).toBe(200);
  const notice = v.json.notices.find((n: any) => n.code === 'removed-in-forge');
  expect(notice.message).toContain('STO-001 is ELIG-7');
  expect(notice.message).toContain('Remove it in Jira, or use Jira rollback');
  const rows = await call('GET', '/api/projects/JIRA/jira/rows', { as: 'viewer' });
  expect(rows.json.meta.map((m: any) => m.nodeId)).not.toContain('STO-001');
});
