// HTTP test for routes/split.ts on a throwaway server (port 0): any signed-in role reads the view and the naming
// preview and nothing changes; an author or admin splits, merges and moves; a viewer or reviewer gets 403.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeCtx, type FakeRepo } from '../automation/test-support/fake-repo.ts';
import type { BacklogData, Project } from '../../../shared/types.ts';
import type { MergeResult, NamingPreview, SplitResult, SplitView } from '../../../shared/split.ts';
import { loadGraph } from '../docs/graph.ts';
import { splitView } from '../backlog/split.ts';
import { seedSplitGraph } from '../backlog/split-fixture.ts';
import { register } from './split.ts';

let dir: string; let server: Server; let base: string; let ctx: ReturnType<typeof fakeCtx>; let repo: FakeRepo; let project: Project;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'forge-split-routes-'));
  ({ repo, project } = seedSplitGraph());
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

const call = (method: string, path: string, role?: string, body?: unknown) => fetch(base + path, {
  method, headers: { ...(role ? { 'x-test-role': role } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
  body: body !== undefined ? JSON.stringify(body) : undefined,
});
const P = '/api/projects/ELIG/split';
const snapshot = () => JSON.stringify([repo.nodes(project.id), repo.edges(project.id), repo.audits.length]);

describe('reading', () => {
  it('serves the view to a viewer, the same as the module builds it, and changes nothing', async () => {
    const before = snapshot();
    const res = await call('GET', `${P}/REQ-001`, 'viewer');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const v = await res.json() as SplitView;
    expect(v).toEqual(JSON.parse(JSON.stringify(splitView(loadGraph(ctx, project.id), 'REQ-001'))));
    expect(v.stories[0].lights.map((l) => l.light)).toEqual(['green', 'green', 'green', 'red', 'green']);
    const pv = await call('POST', `${P}/preview-names`, 'viewer', { preset: 'epic-as-feature', reqId: 'REQ-001' });
    expect(pv.status).toBe(200);
    expect((await pv.json() as NamingPreview).crumbs[0]).toBe("Epic (the program's feature): Eligibility intake");
    expect(snapshot()).toBe(before);
  });
  it('needs a signed-in person, a known project and requirement, and a known preset', async () => {
    expect((await call('GET', `${P}/REQ-001`)).status).toBe(401);
    expect((await call('GET', '/api/projects/NOPE/split/REQ-001', 'viewer')).status).toBe(404);
    expect((await call('GET', `${P}/REQ-404`, 'viewer')).status).toBe(404);
    expect((await call('POST', `${P}/preview-names`, 'viewer', { preset: 'fancy' })).status).toBe(400);
  });
});

describe('changing', () => {
  it('refuses a viewer and a reviewer', async () => {
    const before = snapshot();
    for (const role of ['viewer', 'reviewer']) {
      expect((await call('POST', `${P}/stories/STO-001/split`, role, { move: [1], title: 'x' })).status).toBe(403);
      expect((await call('POST', `${P}/merge`, role, { keep: 'STO-002', absorb: 'STO-003' })).status).toBe(403);
      expect((await call('POST', `${P}/stories/STO-002/move`, role, { parent: 'FEA-02' })).status).toBe(403);
    }
    expect(snapshot()).toBe(before);
  });
  it('validates bodies and says why', async () => {
    expect((await call('POST', `${P}/stories/STO-001/split`, 'author', { move: [], title: 'x' })).status).toBe(400);
    expect((await call('POST', `${P}/stories/STO-001/split`, 'author', { move: [0], title: '  ' })).status).toBe(400);
    const all = await call('POST', `${P}/stories/STO-001/split`, 'author', { move: [0, 1, 2], title: 'x' });
    expect(all.status).toBe(400);
    expect((await all.json()).error.message).toMatch(/Leave at least one acceptance criterion on STO-001/);
    expect((await call('POST', `${P}/stories/STO-404/split`, 'author', { move: [0], title: 'x' })).status).toBe(404);
    expect((await call('POST', `${P}/merge`, 'author', { keep: 'STO-002' })).status).toBe(400);
    expect((await call('POST', `${P}/stories/STO-002/move`, 'author', { parent: 'STO-003' })).status).toBe(400);
    expect(repo.audits).toHaveLength(0);
  });
  it('splits, moves and merges for an author, returning the view of ?req', async () => {
    const s = await call('POST', `${P}/stories/STO-001/split?req=REQ-003`, 'author', { move: [2], title: 'Tell the sender about an empty file' });
    expect(s.status).toBe(201);
    const sr = await s.json() as SplitResult;
    expect(sr).toMatchObject({ kept: 'STO-001', created: 'STO-007' });
    expect(sr.view.requirement.id).toBe('REQ-003');
    expect(sr.view.stories.map((x) => x.id)).toEqual(['STO-001', 'STO-007']);
    expect(repo.node<BacklogData>(project.id, 'STO-007')!.data.acceptance).toHaveLength(1);

    const m = await call('POST', `${P}/stories/STO-007/move?req=REQ-003`, 'admin', { parent: 'FEA-02' });
    expect(m.status).toBe(200);
    expect((await m.json() as SplitView).stories.find((x) => x.id === 'STO-007')!.parent?.id).toBe('FEA-02');

    const g = await call('POST', `${P}/merge?req=REQ-001`, 'author', { keep: 'STO-001', absorb: 'STO-007' });
    expect(g.status).toBe(200);
    const mr = await g.json() as MergeResult;
    expect(mr).toMatchObject({ kept: 'STO-001', retired: 'STO-007' });
    expect(mr.view.stories.map((x) => x.id)).toEqual(['STO-001']);
    expect(repo.node<BacklogData>(project.id, 'STO-001')!.data.acceptance).toHaveLength(3);
    expect(repo.audits.map((a) => a.action)).toEqual(['split.story', 'split.move', 'split.merge']);
  });
});
