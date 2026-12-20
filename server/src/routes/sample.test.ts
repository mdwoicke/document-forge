// The sample-only routes refuse every project but the shipped sample (package APP, feature-critic item 1).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeRepo, fakeCtx } from '../automation/test-support/fake-repo.ts';
import { register as registerSample, NOT_SAMPLE_RESULTS, NOT_SAMPLE_V2 } from './sample.ts';
import { listRuns, ensureResultTables } from '../results/store.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
let dir: string; let server: Server; let base: string; let ctx: ReturnType<typeof fakeCtx>;
let realId: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'forge-sample-'));
  const repo = new FakeRepo();
  realId = repo.createProject({ name: 'Valley Employer Enrollment Feed', key: 'REAL' }, 'u1').id;
  repo.createProject({ name: 'Harborview Eligibility File Intake', key: 'HEFI', sample: true }, 'u1');
  ctx = fakeCtx(repo, dir, ROOT);
  const app = express();
  app.use(express.json());
  registerSample(app, ctx);
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(dir, { recursive: true, force: true });
});

const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: { 'x-test-role': 'admin', 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('sample-only routes', () => {
  it('refuse to load the recorded runs into a real project, and load nothing', async () => {
    const res = await post('/api/projects/REAL/sample/results', { through: 12 });
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toBe(NOT_SAMPLE_RESULTS);
    ensureResultTables(ctx.db);
    expect(listRuns(ctx.db, realId)).toHaveLength(0);
  });
  it("refuse the sample's version 2 and the sample state on a real project", async () => {
    const v2 = await post('/api/projects/REAL/sample/v2');
    expect(v2.status).toBe(400);
    expect((await v2.json()).error.message).toBe(NOT_SAMPLE_V2);
    const st = await fetch(`${base}/api/projects/REAL/sample/state`, { headers: { 'x-test-role': 'viewer' } });
    expect(st.status).toBe(400);
    expect((await st.json()).error.message).toMatch(/not the sample project/);
  });
  it('still load the recorded runs into the sample project', async () => {
    const res = await post('/api/projects/HEFI/sample/results', { through: 2 });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ added: 2, loaded: 2, total: 12 });
    const st = await fetch(`${base}/api/projects/HEFI/sample/state`, { headers: { 'x-test-role': 'viewer' } });
    expect(st.status).toBe(200);
    expect((await st.json()).results).toMatchObject({ loaded: 2, total: 12 });
  });
});
