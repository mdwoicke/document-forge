// HTTP tests for routes/results.ts and routes/automation.ts on a throwaway server (port 0).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { mkdtempSync, rmSync, readFileSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import JSZip from 'jszip';
import { FakeRepo, fakeCtx } from '../automation/test-support/fake-repo.ts';
import { seedEligibilityGraph } from '../automation/test-support/seed-graph.ts';
import { register as registerResults } from '../routes/results.ts';
import { register as registerAutomation } from '../routes/automation.ts';
import { stopInboxWatcher } from './ingest.ts';
import { createLoginLimiter } from '../auth/users.ts';
import { generateProject, writeProject } from '../automation/generate.ts';

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
let dir: string; let server: Server; let base: string; let ctx: ReturnType<typeof fakeCtx>; let projectId: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'forge-routes-'));
  const repo = new FakeRepo();
  projectId = seedEligibilityGraph(repo).id;
  ctx = fakeCtx(repo, dir);
  const app = express();
  await registerResults(app, ctx);
  await registerAutomation(app, ctx);
  stopInboxWatcher(); // the poll is tested directly; keep this test free of timers
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()); });
  const addr = server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(dir, { recursive: true, force: true });
});

const as = (role: string, init: RequestInit = {}): RequestInit => ({ ...init, headers: { 'x-test-role': role, ...(init.headers ?? {}) } });
const jsonPost = (role: string, body: unknown, method = 'POST'): RequestInit => as(role, { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });

describe('automation routes', () => {
  it('serves the manifest with completeness marks', async () => {
    const res = await fetch(`${base}/api/projects/ELIG/automation/manifest`, as('viewer'));
    expect(res.status).toBe(200);
    const m = await res.json();
    expect(m.folder).toBe('ELIG-automation');
    expect(m.counts).toEqual({ complete: 13, 'needs-sample-file': 1, 'needs-endpoint': 4, 'needs-selector': 3, manual: 3 });
    expect(m.files.find((f: { path: string }) => f.path === 'tests/file/TC-0004.spec.ts')).toMatchObject({ completeness: 'complete', testIds: ['TC-0004'] });
  });
  it('serves one file and explains a missing one', async () => {
    const ok = await fetch(`${base}/api/projects/ELIG/automation/file?path=${encodeURIComponent('src/sut.ts')}`, as('viewer'));
    expect((await ok.json()).content).toContain('export async function sut');
    const missing = await fetch(`${base}/api/projects/ELIG/automation/file?path=nope.ts`, as('viewer'));
    expect(missing.status).toBe(404);
    expect((await missing.json()).error.message).toBe('The generated project has no file called nope.ts.');
  });
  it('downloads a zip with the project folder at its root', async () => {
    const res = await fetch(`${base}/api/projects/ELIG/automation/download`, as('viewer'));
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="ELIG-automation.zip"');
    const zip = await JSZip.loadAsync(Buffer.from(await res.arrayBuffer()));
    expect(Object.keys(zip.files)).toContain('ELIG-automation/tests/file/TC-0001.spec.ts');
    expect(await zip.file('ELIG-automation/package.json')!.async('string')).toContain('@cucumber/cucumber');
  });
  it('needs a signed-in user', async () => {
    expect((await fetch(`${base}/api/projects/ELIG/automation/manifest`)).status).toBe(401);
  });
});

describe('results routes', () => {
  let token: string;
  it('shows ingest info to admins and authors only, and reading it never issues a token', async () => {
    expect((await fetch(`${base}/api/projects/ELIG/results/ingest-info`, as('reviewer'))).status).toBe(403);
    for (let i = 0; i < 2; i++) {
      const info = await (await fetch(`${base}/api/projects/ELIG/results/ingest-info`, as('author'))).json();
      expect(info).toMatchObject({ url: '/api/ingest/ELIG', header: 'x-forge-token', tokenSet: false });
      expect(info.token).toBeUndefined();
    }
    expect((ctx.repo as FakeRepo).audits.some((a) => a.action === 'results.token-issue')).toBe(false);
  });
  it('issues the first token only from the explicit POST, once, audited, and makes the inbox folder', async () => {
    expect((await fetch(`${base}/api/projects/ELIG/results/ingest-info/issue`, as('reviewer', { method: 'POST' }))).status).toBe(403);
    const res = await fetch(`${base}/api/projects/ELIG/results/ingest-info/issue`, as('author', { method: 'POST' }));
    expect(res.status).toBe(201);
    const info = await res.json();
    expect(info.token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(info.tokenSet).toBe(true);
    token = info.token;
    expect(existsSync(join(dir, 'inbox', 'ELIG'))).toBe(true);
    const issued = (ctx.repo as FakeRepo).audits.filter((a) => a.action === 'results.token-issue');
    expect(issued).toHaveLength(1);
    expect(JSON.stringify(issued)).not.toContain(token);
    const again = await fetch(`${base}/api/projects/ELIG/results/ingest-info/issue`, as('admin', { method: 'POST' }));
    expect(again.status).toBe(409);
    expect((await again.json()).error.message).toMatch(/already has a results upload token.*Rotate token/);
  });
  it('rejects a POST without the right token and accepts one with it', async () => {
    const bad = await fetch(`${base}/api/ingest/ELIG`, { method: 'POST', body: fx('junit-nested.xml'), headers: { 'x-forge-token': 'wrong' } });
    expect(bad.status).toBe(401);
    const unknown = await fetch(`${base}/api/ingest/NOPE`, { method: 'POST', body: fx('junit-nested.xml'), headers: { 'x-forge-token': token } });
    expect(unknown.status).toBe(401);
    const ok = await fetch(`${base}/api/ingest/ELIG?label=CI%20build%2042`, { method: 'POST', body: fx('junit-nested.xml'), headers: { 'x-forge-token': token, 'content-type': 'application/xml' } });
    expect(ok.status).toBe(201);
    expect(await ok.json()).toMatchObject({ source: 'post', label: 'CI build 42', total: 8, unmatched: 2, origin: 'system' });
    const ref = await fetch(`${base}/api/ingest/ELIG?origin=reference`, { method: 'POST', body: fx('junit-nested.xml'), headers: { 'x-forge-token': token } });
    expect(ref.status).toBe(201);
    expect(await ref.json()).toMatchObject({ source: 'post', origin: 'reference' });
    const json = await fetch(`${base}/api/ingest/ELIG`, { method: 'POST', body: fx('playwright-mixed.json'), headers: { 'x-forge-token': token, 'content-type': 'application/json' } });
    expect(json.status).toBe(201);
    const junk = await fetch(`${base}/api/ingest/ELIG`, { method: 'POST', body: 'not a report', headers: { 'x-forge-token': token } });
    expect(junk.status).toBe(400);
    expect((await junk.json()).error.message).toBe('The report is neither XML nor valid JSON.');
    // refusals and unreadable reports are audited, without the token
    const fails = (ctx.repo as FakeRepo).audits.filter((a) => a.action === 'ingest.fail');
    expect(fails.map((a) => a.detail)).toEqual([
      expect.stringMatching(/refused from .*: wrong token\.$/), expect.stringMatching(/refused from .*: no such project\.$/), expect.stringMatching(/could not be read as a report/),
    ]);
    expect(JSON.stringify(fails)).not.toContain(token);
  });
  it('shows the token only when it is issued; later reads say one exists', async () => {
    const info = await (await fetch(`${base}/api/projects/ELIG/results/ingest-info`, as('admin'))).json();
    expect(info.token).toBeUndefined();
    expect(info.tokenSet).toBe(true);
    const rotated = await (await fetch(`${base}/api/projects/ELIG/results/ingest-info/rotate`, as('admin', { method: 'POST' }))).json();
    expect(rotated.token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    const old = await fetch(`${base}/api/ingest/ELIG`, { method: 'POST', body: fx('junit-nested.xml'), headers: { 'x-forge-token': token } });
    expect(old.status).toBe(401);
    token = rotated.token;
  });
  it('accepts several uploaded files and reports each one', async () => {
    const form = new FormData();
    form.append('label', 'Sprint 3');
    form.append('files', new Blob([fx('cucumber-background-outline.json')]), 'cucumber.json');
    form.append('files', new Blob(['garbage']), 'notes.txt');
    const res = await fetch(`${base}/api/projects/ELIG/results/upload`, as('reviewer', { method: 'POST', body: form }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.results[0]).toMatchObject({ file: 'cucumber.json', ok: true, run: { label: 'Sprint 3 (cucumber.json)', total: 6 } });
    expect(body.results[1]).toMatchObject({ file: 'notes.txt', ok: false, error: 'notes.txt: The report is neither XML nor valid JSON.' });
    expect((await fetch(`${base}/api/projects/ELIG/results/upload`, as('viewer', { method: 'POST', body: form }))).status).toBe(403);
  });
  it('takes manual results from reviewers and enforces the blocked note', async () => {
    expect((await fetch(`${base}/api/projects/ELIG/results/manual`, jsonPost('viewer', { results: [{ testId: 'TC-0022', status: 'passed' }] }))).status).toBe(403);
    const bad = await fetch(`${base}/api/projects/ELIG/results/manual`, jsonPost('reviewer', { results: [{ testId: 'TC-0022', status: 'blocked' }] }));
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.message).toBe('Row 1: say what is blocking TC-0022 in the note.');
    const ok = await fetch(`${base}/api/projects/ELIG/results/manual`, jsonPost('reviewer', { label: 'UAT', results: [{ testId: 'TC-0022', status: 'passed' }] }));
    expect(ok.status).toBe(201);
  });
  it('lists runs, shows a run, a test history and the dashboard', async () => {
    const runs = await (await fetch(`${base}/api/projects/ELIG/results/runs`, as('viewer'))).json();
    expect(runs.length).toBeGreaterThanOrEqual(4);
    const one = await (await fetch(`${base}/api/projects/ELIG/results/runs/${runs[0].id}`, as('viewer'))).json();
    expect(one.run.id).toBe(runs[0].id);
    expect(Array.isArray(one.results)).toBe(true);
    const history = await (await fetch(`${base}/api/projects/ELIG/results/tests/TC-0004`, as('viewer'))).json();
    expect(history.history.map((h: { status: string }) => h.status)).toEqual(expect.arrayContaining(['failed', 'passed']));
    expect((await fetch(`${base}/api/projects/ELIG/results/tests/REQ-001`, as('viewer'))).status).toBe(404);
    const dash = await (await fetch(`${base}/api/projects/ELIG/dashboard`, as('viewer'))).json();
    expect(dash.totals.planned).toBe(24);
    expect(dash.verdict.sentence).toMatch(/^Not yet: /);
  });
  it('raises a defect from a failure in one click and closes it', async () => {
    const draft = await (await fetch(`${base}/api/projects/ELIG/results/defects/draft?testId=TC-0008`, as('reviewer'))).json();
    expect(draft.title).toBe('TC-0008 fails: Effective Date in the wrong format is rejected');
    const created = await fetch(`${base}/api/projects/ELIG/results/defects`, jsonPost('reviewer', { testId: 'TC-0008' }));
    expect(created.status).toBe(201);
    const defect = await created.json();
    expect(defect).toMatchObject({ kind: 'defect', data: { state: 'open', severity: 'medium' } });
    const again = await fetch(`${base}/api/projects/ELIG/results/defects`, jsonPost('reviewer', { testId: 'TC-0008' }));
    expect(again.status).toBe(409);
    const closed = await fetch(`${base}/api/projects/ELIG/results/defects/${defect.id}`, jsonPost('reviewer', { state: 'closed' }, 'PATCH'));
    expect((await closed.json()).data.state).toBe('closed');
    const list = await (await fetch(`${base}/api/projects/ELIG/results/defects`, as('viewer'))).json();
    expect(list).toEqual([expect.objectContaining({ id: defect.id, testId: 'TC-0008' })]);
  });
  it('the generated push script sends Playwright and Cucumber reports with the token', async () => {
    const proj = generateProject(ctx, projectId);
    const work = join(dir, 'push');
    writeProject(proj, work);
    mkdirSync(join(work, 'reports'), { recursive: true });
    writeFileSync(join(work, 'reports', 'playwright.json'), fx('generated-playwright.json'));
    writeFileSync(join(work, 'reports', 'junit.xml'), fx('generated-junit.xml'));
    writeFileSync(join(work, 'reports', 'cucumber.json'), fx('generated-cucumber.json'));
    const before = (await (await fetch(`${base}/api/projects/ELIG/results/runs`, as('viewer'))).json()).length;
    const out = await new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
      execFile(process.execPath, [join(work, 'scripts', 'push-results.mjs')], { env: { ...process.env, FORGE_URL: base, FORGE_TOKEN: token } }, (err, stdout, stderr) => resolve({ code: err ? (err as { code?: number }).code ?? 1 : 0, stdout, stderr }));
    });
    expect(out.stderr).toBe('');
    expect(out.code).toBe(0);
    expect(out.stdout).toContain('playwright.json: run');
    expect(out.stdout).toContain('cucumber.json: run');
    expect(out.stdout).not.toContain('junit.xml'); // same run as playwright.json, so not sent twice
    const runs = await (await fetch(`${base}/api/projects/ELIG/results/runs`, as('viewer'))).json();
    expect(runs.length).toBe(before + 2);
    const labels = runs.filter((r: { label: string }) => r.label.endsWith('.json')).map((r: { label: string; unmatched: number }) => [r.label, r.unmatched]);
    expect(labels).toEqual(expect.arrayContaining([['playwright.json', 0], ['cucumber.json', 0]]));
  });
});

describe('results post throttling', () => {
  it('goes through the sign-in limiter: repeated wrong tokens make the next attempt wait', async () => {
    const waits: number[] = [];
    const limiter = createLoginLimiter({ sleep: async (ms) => { waits.push(ms); }, userBaseMs: 1000 });
    const repo = new FakeRepo();
    seedEligibilityGraph(repo);
    const c = Object.assign(fakeCtx(repo, dir), { limiter, clientAddress: () => '203.0.113.9' });
    const app = express();
    await registerResults(app, c);
    stopInboxWatcher();
    const srv = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/api/ingest/ELIG`;
    try {
      for (let i = 0; i < 5; i++) expect((await fetch(url, { method: 'POST', body: 'x', headers: { 'x-forge-token': `wrong-${i}` } })).status).toBe(401);
      expect(waits).toEqual([1000]); // the fifth attempt waited: three free failures, then backoff
      expect(repo.audits.filter((a) => a.action === 'ingest.fail')).toHaveLength(5);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});
