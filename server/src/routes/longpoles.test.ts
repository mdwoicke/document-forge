// HTTP test for routes/longpoles.ts on a throwaway server (port 0): any signed-in role reads the long poles; the call
// saves nothing and agrees with the module.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeRepo, fakeCtx } from '../automation/test-support/fake-repo.ts';
import { seedEligibilityGraph } from '../automation/test-support/seed-graph.ts';
import type { BacklogData, Project, QuestionData } from '../../../shared/types.ts';
import type { LongPoles } from '../../../shared/longpole.ts';
import { loadGraph } from '../docs/graph.ts';
import { longPoles } from '../plan/longpoles.ts';
import { register } from './longpoles.ts';
import { register as registerPlan } from './plan.ts';

let dir: string; let server: Server; let base: string; let ctx: ReturnType<typeof fakeCtx>; let repo: FakeRepo; let project: Project;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'forge-longpoles-routes-'));
  repo = new FakeRepo();
  project = seedEligibilityGraph(repo);
  // the seed has no estimates: give every story one, and rest the first story on a blocking question
  const sts = repo.nodes<BacklogData>(project.id, { kind: 'backlog' }).filter((n) => n.data.level === 3);
  for (const s of sts) repo.updateNode<BacklogData>(project.id, s.id, { data: { ...s.data, estimate: { points: 3, reasoning: 'test' } } }, 'test');
  const req = repo.edges(project.id, { to: sts[0].id, type: 'derives' })[0].from;
  repo.createNode<QuestionData>(project.id, { id: 'Q-90', kind: 'question', title: 'Q?', stage: 'quality', data: { question: 'Which file layout?', addressedTo: 'Business Analyst', why: 'test', blocking: true } }, 'test');
  repo.addEdge(project.id, req, 'Q-90', 'raises');
  ctx = fakeCtx(repo, dir);
  const app = express();
  // the plan area first, as the app mounts it: /plan/long-poles must not be taken by a /plan route
  await registerPlan(app, ctx);
  await register(app, ctx);
  await new Promise<void>((r) => { server = app.listen(0, '127.0.0.1', () => r()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(dir, { recursive: true, force: true });
});

const get = (path: string, role?: string) => fetch(base + path, { headers: role ? { 'x-test-role': role } : {} });

describe('GET /api/projects/:p/plan/long-poles', () => {
  it('is open to a viewer and returns what the module computes', async () => {
    const res = await get('/api/projects/ELIG/plan/long-poles', 'viewer');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const lp = await res.json() as LongPoles;
    expect(lp).toEqual(JSON.parse(JSON.stringify(longPoles(loadGraph(ctx, project.id)))));
    expect(lp.poles.length).toBeGreaterThan(0);
    expect(lp.notes[0]).toBe('Sprints, not days. This is what the plan says; nothing here changes it.');
    expect(lp.plan.sprints.length).toBeGreaterThan(lp.plan.lastSprint);
    for (const p of lp.poles) expect(p.curve).toHaveLength(lp.plan.sprints.length);
  });
  it('needs a signed-in person', async () => {
    expect((await get('/api/projects/ELIG/plan/long-poles')).status).toBe(401);
  });
  it('says when the project does not exist', async () => {
    expect((await get('/api/projects/NOPE/plan/long-poles', 'viewer')).status).toBe(404);
  });
  it('changes nothing: the plan and the graph read the same afterwards', async () => {
    const plan = await (await get('/api/projects/ELIG/plan', 'viewer')).json();
    const nodes = JSON.stringify(repo.nodes(project.id));
    await get('/api/projects/ELIG/plan/long-poles', 'viewer');
    await get('/api/projects/ELIG/plan/long-poles', 'admin');
    expect(JSON.stringify(repo.nodes(project.id))).toBe(nodes);
    expect(await (await get('/api/projects/ELIG/plan', 'viewer')).json()).toEqual(plan);
  });
});
