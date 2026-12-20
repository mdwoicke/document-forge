// HTTP test for routes/wall.ts on a throwaway server (port 0): any signed-in role reads the wall; a new result shows.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeRepo, fakeCtx } from '../automation/test-support/fake-repo.ts';
import { seedEligibilityGraph } from '../automation/test-support/seed-graph.ts';
import type { Project } from '../../../shared/types.ts';
import type { TestWall } from '../../../shared/wall.ts';
import { recordManualResults } from '../results/ingest.ts';
import { register } from './wall.ts';

let dir: string; let server: Server; let base: string; let ctx: ReturnType<typeof fakeCtx>; let project: Project;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'forge-wall-routes-'));
  const repo = new FakeRepo();
  project = seedEligibilityGraph(repo);
  ctx = fakeCtx(repo, dir);
  const app = express();
  await register(app, ctx);
  await new Promise<void>((r) => { server = app.listen(0, '127.0.0.1', () => r()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(dir, { recursive: true, force: true });
});

const get = (path: string, role?: string) => fetch(base + path, { headers: role ? { 'x-test-role': role } : {} });

describe('GET /api/projects/:p/wall', () => {
  it('is open to a viewer and starts empty', async () => {
    const res = await get('/api/projects/ELIG/wall', 'viewer');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const w = await res.json() as TestWall;
    expect(w.evidence).toBe('none');
    expect(w.total).toBe(24);
    expect(w.changeLine).toBe('Nothing has run yet.');
    expect(w.groups.at(-1)!.key).toBe('Not linked to a capability');
  });
  it('needs a signed-in person', async () => {
    expect((await get('/api/projects/ELIG/wall')).status).toBe(401);
  });
  it('says when the project does not exist', async () => {
    expect((await get('/api/projects/NOPE/wall', 'viewer')).status).toBe(404);
  });
  it('shows a new result with a new latest run id', async () => {
    const before = await (await get('/api/projects/ELIG/wall', 'viewer')).json() as TestWall;
    const run = recordManualResults(ctx, project, 'tester', { ranAt: '2026-12-15T09:00:00Z', results: [{ testId: 'TC-0004', status: 'failed', note: 'Rejected the wrong record.' }] });
    const after = await (await get('/api/projects/ELIG/wall', 'viewer')).json() as TestWall;
    expect(after.latestRunId).toBe(run.id);
    expect(after.latestRunId).not.toBe(before.latestRunId);
    expect(after.evidence).toBe('real');
    const t = after.groups.flatMap((g) => g.tiles).find((x) => x.testId === 'TC-0004')!;
    expect(t).toMatchObject({ state: 'failed', message: 'Rejected the wrong record.', priority: 'high' });
    expect(after.verdict.ready).toBe(false);
  });
});
