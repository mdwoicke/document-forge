// The rewind routes on the shipped sample, over real HTTP. The project is taken through a new source version while the
// true state is written down after every step; the rewind must then give each of those states back.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { StageId } from '../../../shared/types.ts';
import type { RewindItemDetail, RewindItems, RewindState, RewindTimeline } from '../../../shared/rewind.ts';
import { createApp, type CoreCtx } from '../app.ts';

const PASSWORD = 'demo-password-for-tests';
let dir: string; let server: Server; let ctx: CoreCtx; let close: () => void; let base: string; let pid: string;
const jars: Record<string, string> = {};
async function call<T = any>(method: string, path: string, body?: unknown, as: string | undefined = 'admin'): Promise<{ status: number; json: T }> {
  const res = await fetch(base + path, { method, headers: { ...(as ? { cookie: jars[as] } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json() as T };
}
const get = async <T,>(tail: string) => (await call<T>('GET', `/api/projects/HEFI/rewind/${tail}`)).json;
const ok = async (method: string, path: string, body?: unknown) => { const r = await call(method, path, body); expect(r.status, `${path} ${JSON.stringify(r.json).slice(0, 300)}`).toBeLessThan(300); return r.json; };
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Truth { step: string; at: string; stages: string[]; items: Map<string, { title: string; status: string; data: string }>; links: number; docs: string[] }
const truths: Truth[] = [];
async function note(step: string) {
  await pause(4);
  const items = new Map(ctx.repo.nodes(pid).filter((n) => n.status !== 'retired').map((n) => [n.id, { title: n.title, status: n.status, data: JSON.stringify(n.data) }]));
  truths.push({
    step, at: new Date().toISOString(), stages: ctx.repo.stages(pid).map((s) => s.state), items,
    links: ctx.repo.edges(pid).filter((e) => items.has(e.from) && items.has(e.to)).length, docs: ctx.repo.listDocs(pid).map((d) => `${d.name} ${d.currentVersion}`),
  });
  await pause(4);
}
async function run(stage: StageId, onlyStale = false) {
  const r = await ok('POST', `/api/projects/HEFI/stages/${stage}/run`, { onlyStale, allowHeuristic: true });
  for (let i = 0; i < 600; i++) { const s = await ok('GET', `/api/projects/HEFI/runs/${r.id ?? r.runId ?? r.run?.id}`); if (s.status !== 'running') { expect(s.status, s.error).toBe('succeeded'); break; } await pause(20); }
  await note(`${stage} run`);
  await ok('POST', `/api/projects/HEFI/stages/${stage}/approve`, { acceptOpenQuestions: true });
  await note(`${stage} approved`);
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'forge-rewind-'));
  process.env.FORGE_DEMO_PASSWORD = PASSWORD;
  const made = await createApp({ dataDir: dir, quiet: true });
  ctx = made.ctx; close = made.close;
  ctx.repo.setSetting('provider.active', 'mock');
  server = made.app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => server.once('listening', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const u of ['admin', 'viewer']) {
    const res = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: u, password: PASSWORD }) });
    jars[u] = (res.headers.get('set-cookie') ?? '').split(';')[0];
  }
  pid = (await ok('POST', '/api/projects/sample', {})).id;
  await note('uploaded');
  await ok('POST', '/api/projects/HEFI/stages/intake/approve', {});
  await note('intake approved');
  for (const s of ['understand', 'quality', 'design', 'backlog', 'tests', 'documents'] as StageId[]) await run(s);
  await ok('POST', '/api/projects/HEFI/sample/results', { through: 2 });
  await note('results');
  const req = ctx.repo.nodes(pid, { kind: 'requirement' })[5].id;
  await ok('PATCH', `/api/projects/HEFI/nodes/${req}`, { title: 'Reworded by a person' });
  await note('edit');
  const v2 = await ok('POST', '/api/projects/HEFI/sample/v2', {});
  await note('version 2');
  await ok('POST', `/api/projects/HEFI/ripples/${v2.rippleId}/approve`, {});
  await note('ripple approved');
  await run('understand', true); await run('quality', true); await run('design');
  // a deletion that is sure to happen, whatever the runs did: an item with links goes for good
  const linked = ctx.repo.edges(pid)[0].from;
  ctx.repo.deleteNode(pid, linked);
  await note(`deleted ${linked}`);
}, 180_000);

afterAll(async () => {
  delete process.env.FORGE_DEMO_PASSWORD;
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('rewind over HTTP', () => {
  it('gives back the stages, items, links and documents noted after every step', async () => {
    expect(truths.length).toBeGreaterThan(20);
    for (const t of truths) {
      const s = await get<RewindState>(`state?at=${t.at}`);
      expect(s.stages.map((x) => x.state), t.step).toEqual(t.stages);
      expect(s.itemsThen, t.step).toBe(t.items.size);
      expect(s.links, t.step).toMatchObject({ then: t.links, complete: true });
      expect(s.docs.map((d) => `${d.name} ${d.version}`).sort(), t.step).toEqual([...t.docs].sort());
      const page = await get<RewindItems>(`items?at=${t.at}&limit=200`);
      expect(page.total, t.step).toBe(t.items.size);
      for (const i of page.items) expect([i.title, i.status], `${t.step} ${i.id}`).toEqual([t.items.get(i.id)?.title, t.items.get(i.id)?.status]);
    }
  });

  it('replays to exactly the stages table for now', async () => {
    const now = await get<RewindState>('state');
    // a moment before now, so that this is the replay itself and not today's table read back
    const s = await get<RewindState>(`state?at=${new Date(Date.now() - 1).toISOString()}`);
    expect([now.isNow, s.isNow]).toEqual([true, false]);
    expect(s.stages.map((x) => x.state)).toEqual(ctx.repo.stages(pid).map((x) => x.state));
    expect(s.stages.some((x) => x.state === 'unknown')).toBe(false);
    expect(s.since).toEqual({ added: 0, changed: 0, statusOnly: 0, removed: 0, approvals: 0, runs: 0 });
    expect(s.caveats).toEqual([]);
  });

  it('lists the moments in order, from the creation to now, with totals that agree with the state', async () => {
    const t = await get<RewindTimeline>('timeline');
    expect(t.moments[0].title).toBe('The sample project was created');
    expect(t.moments[1]).toMatchObject({ kind: 'upload', title: '8 source documents were uploaded' });
    expect(t.moments.map((m) => m.title)).toContain('Design approved by Admin');
    expect(t.moments.at(-1)!.kind).toBe('now');
    expect(t.recordingSince <= t.moments[0].at).toBe(true);
    for (const m of t.moments) expect((await get<RewindState>(`state?at=${m.at}`)).itemsThen, m.title).toBe(m.total);
    // dates written on the documents and test runs are earlier than the project; they count from when they came in
    expect((await get<RewindState>(`state?at=${t.moments[0].at}`)).docs).toEqual([]);
    expect((await get<RewindState>(`state?at=${t.moments[1].at}`)).results.runs).toBe(0);
  });

  it('shows an item then and now, and an item that is gone', async () => {
    const before = truths.find((t) => t.step === 'results')!;
    const edited = (await get<RewindItems>(`items?at=${before.at}&show=changed&limit=200`)).items;
    expect(edited.every((i) => i.mark !== 'same')).toBe(true);
    const id = [...truths.find((t) => t.step === 'edit')!.items].find(([, v]) => v.title === 'Reworded by a person')![0];
    const d = await get<RewindItemDetail>(`item/${id}?at=${before.at}`);
    expect(d.titleThen).toBe(before.items.get(id)!.title);
    expect(d.fields[0]).toMatchObject({ label: 'Title', then: before.items.get(id)!.title, changed: true });
    expect(d.revisions.filter((r) => r.then)).toHaveLength(1);
    const end = truths.at(-1)!; const gone = end.step.split(' ')[1]; const prior = truths.at(-2)!;
    const g = await get<RewindItemDetail>(`item/${gone}?at=${prior.at}`);
    expect(g).toMatchObject({ mark: 'removed', titleThen: prior.items.get(gone)!.title });
    expect(g.titleNow).toBeUndefined();
    expect(g.removedAt! > prior.at).toBe(true);
    expect(g.links.items.length).toBeGreaterThan(0);
    expect(g.links.items.every((l) => !l.still)).toBe(true);
    expect((await call('GET', `/api/projects/HEFI/rewind/item/${gone}?at=${end.at}`)).status).toBe(404);
  });

  it('pages, filters and searches', async () => {
    const all = await get<RewindItems>('items?kind=test&limit=3&offset=2');
    expect(all.items).toHaveLength(3);
    expect(all.items.every((i) => i.kind === 'test')).toBe(true);
    expect(all.kinds.length).toBeGreaterThan(5);
    const one = await get<RewindItems>(`items?q=${all.items[0].id.toLowerCase()}`);
    expect(one.items.map((i) => i.id)).toContain(all.items[0].id);
  });

  it('is open to a viewer, closed to others, and refuses what is not a time or a kind', async () => {
    const path = '/api/projects/HEFI/rewind/state';
    expect((await call('GET', path, undefined, 'viewer')).status).toBe(200);
    expect((await call('GET', path, undefined, '')).status).toBe(401);
    expect((await call('GET', `${path}?at=yesterday`)).status).toBe(400);
    expect((await call('GET', '/api/projects/HEFI/rewind/items?kind=nonsense')).status).toBe(400);
    expect((await call('GET', '/api/projects/NOPE/rewind/timeline')).status).toBe(404);
  });
});
