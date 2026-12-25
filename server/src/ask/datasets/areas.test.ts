// Every feature-area dataset, on an empty project, a full fixture project and one with a register: nothing throws,
// nothing is written, no person's name comes out, and the numbers are the ones the screens get from their own routes.
import { afterEach, describe, expect, it } from 'vitest';
import type { AskBlock } from '../../../../shared/ask.ts';
import { DEFAULT_AREAS } from '../../app.ts';
import type { Ctx } from '../../context.ts';
import { startHarness } from '../../decisions/test-fixtures.ts';
import { FIXTURE_PERSON } from '../../holds/fixture.ts';
import { removeItems } from '../../graph/removal.ts';
import { makeRegisterProject, seedBaseline, seedFlows, seedRegister } from '../../reqregister/fixture.ts';
import { addSourceDoc } from '../../tracelinks/fixture.ts';
import { SOURCE_PERSON, seedWaitMapProject } from '../../waitmap/fixture.ts';
import type { AskEnv, AskParams, DatasetResult } from '../types.ts';
import { AREA_DATASETS } from './areas.ts';
import { holdsOf } from './areas/waiting.ts';
import { changesOf } from './areas/changes.ts';
import { planOf } from './areas/plan.ts';

const NOW = new Date('2026-12-24T15:00:00Z');
const byId = new Map(AREA_DATASETS.map((d) => [d.id, d]));
function envFor(ctx: Ctx, pid: string): AskEnv {
  const env: AskEnv = {
    ctx, project: ctx.repo.listProjects().find((p) => p.id === pid)!, now: NOW,
    user: { id: 'u-test', username: 'viewer', displayName: 'Viewer', role: 'viewer' } as AskEnv['user'],
    data: async (id, params = {}) => byId.get(id)!.run(env, params),
  };
  return env;
}
const ODD: AskParams[] = [{}, { limit: 0 }, { limit: 99_999 }, { status: 'zzz' }, { kind: 'zzz' }, { ids: ['ZZZ-1'] }, { since: 'not a date' }, { q: 'zzzqq' }];
const footprint = (ctx: Ctx) => ({ schema: ctx.db.prepare('select type, name, sql from sqlite_master order by name').all(), changes: ctx.db.prepare('select total_changes() n').get() });

/** A person the project knows, written into the titles of stories and questions that the answers print. */
function nameInTitles(ctx: Ctx, pid: string): void {
  for (const n of ctx.repo.nodes(pid)) if (n.kind === 'backlog') ctx.repo.updateNode(pid, n.id, { title: `${n.title} for ${SOURCE_PERSON}` }, 'u-test');
}
function checkBlock(at: string, b: AskBlock): void {
  if (b.type === 'table') {
    const keys = b.columns.map((c) => c.key);
    expect(b.rows.length, at).toBeGreaterThan(0);
    expect(b.rows.length, at).toBeLessThanOrEqual(40);
    for (const r of b.rows) for (const k of Object.keys(r)) expect(keys, at).toContain(k);
  }
  if (b.type === 'stacked') for (const s of b.series) expect(s.values.length, at).toBe(b.categories.length);
  if (b.type === 'line') for (const s of b.series) expect(s.values.length, at).toBe(b.x.length);
  if (b.type === 'ring') expect(b.data.length, at).toBeLessThanOrEqual(6);
  if (b.type === 'mermaid') expect(b.code.length, at).toBeLessThanOrEqual(6000);
}
async function runAll(ctx: Ctx, pid: string): Promise<Map<string, DatasetResult>> {
  const before = footprint(ctx);
  const plain = new Map<string, DatasetResult>();
  for (const d of AREA_DATASETS) for (const p of ODD) {
    const env = envFor(ctx, pid);
    d.available?.(env);
    const r = await d.run(env, p);
    const at = `${d.id} ${JSON.stringify(p)}`;
    expect(r.text.trim(), at).not.toBe('');
    expect(r.text.length, at).toBeLessThanOrEqual(16_000);
    expect(r.text, at).not.toMatch(/\u2014|\u2192|\[object|\bNaN\b/);
    for (const [k, b] of Object.entries(r.visuals ?? {})) checkBlock(`${at} ${k}`, b);
    if (p === ODD[0]) plain.set(d.id, r);
  }
  expect(footprint(ctx)).toEqual(before);
  return plain;
}

// the real app, with every area mounted, so the tables are the ones a running server has
let close: (() => unknown) | undefined;
async function app() { const h = await startHarness('ask-areas', DEFAULT_AREAS); close = () => h.close(); return h; }
afterEach(async () => { await close?.(); close = undefined; });

describe('feature-area datasets', () => {
  it('have their own ids and say what they read', () => {
    expect(byId.size).toBe(AREA_DATASETS.length);
    for (const d of AREA_DATASETS) expect(d.describe.length, d.id).toBeGreaterThan(60);
  });

  it('say plainly that an empty project has nothing, and write nothing', async () => {
    const { ctx } = await app();
    const out = await runAll(ctx, makeRegisterProject(ctx, 'Empty test').pid);
    for (const id of ['plan.sprints', 'waiting.holds', 'jira.pushes', 'share.packs', 'register.rows', 'changes.ripples']) expect(out.get(id)!.empty, id).toBe(true);
  }, 60_000);

  it('answer from a full project without a person\'s name and without writing', async () => {
    const fx = seedWaitMapProject((await app()).ctx);
    nameInTitles(fx.ctx, fx.pid);
    const out = await runAll(fx.ctx, fx.pid);
    expect(out.get('plan.sprints')!.empty).toBeFalsy();
    expect(out.get('waiting.holds')!.empty).toBeFalsy();
    const all = JSON.stringify([...out.values()]);
    for (const n of [FIXTURE_PERSON, SOURCE_PERSON]) expect(all.includes(n)).toBe(false);
  }, 60_000);

  it('leave removed items out of everything but the removed list', async () => {
    const { ctx } = await app();
    const fx = seedWaitMapProject(ctx);
    const env0 = envFor(ctx, fx.pid);
    const req = ctx.repo.node(fx.pid, 'REQ-020')!;
    ctx.repo.updateNode(fx.pid, 'REQ-020', { data: { ...(req.data as object), quality: { overall: 40, issues: [] } } as never }, 'u-test');
    const gone = [planOf(env0).sprints[0].stories[0].id, 'TC-0001', 'REQ-020'];
    for (const id of gone) expect(ctx.repo.node(fx.pid, id), id).toBeTruthy();
    const seen = async () => { const out = new Map<string, string>(); for (const d of AREA_DATASETS) out.set(d.id, JSON.stringify(await d.run(envFor(ctx, fx.pid), { limit: 40 }))); return out; };
    const before = await seen();
    for (const id of gone) expect([...before.values()].some((t) => t.includes(id)), `${id} is shown before it is removed`).toBe(true);
    for (const id of gone) removeItems(ctx.repo, ctx.db, fx.pid, id, {}, 'u-test');
    for (const [id, t] of await seen()) for (const x of gone) if (id !== 'changes.removed') expect(t.includes(x), `${id} still shows ${x}`).toBe(false);
    expect((await envFor(ctx, fx.pid).data('changes.removed')).text).toContain(gone[0]);
  }, 60_000);

  it('count a newer document version that has no entry in the change list', async () => {
    const { ctx } = await app();
    const fx = seedWaitMapProject(ctx);
    const env = envFor(ctx, fx.pid);
    const listed = ctx.db.prepare('select count(*) n from doc_changes where project_id = ?').get(fx.pid) as { n: number };
    const base = changesOf(env).length;
    const doc = ctx.repo.listDocs(fx.pid)[0];
    addSourceDoc(fx, { docId: doc.id, name: doc.name, docType: doc.docType, version: doc.currentVersion + 1, lines: [{ path: ['Scope'], text: 'The page opens on time.' }] });
    const r = await envFor(ctx, fx.pid).data('changes.documents');
    expect(listed.n).toBe(0);
    expect(r.empty).toBeFalsy();
    expect(r.label).toContain(`(${base + 1})`);
    expect(r.text).toContain('No change review was recorded');
  }, 60_000);

  it('read a register, its flows and its baseline', async () => {
    const { ctx } = await app();
    const fx = { ctx, ...makeRegisterProject(ctx) };
    const seeded = await seedRegister(fx.ctx, fx.pid);
    seedFlows(fx.ctx, fx.pid); await seedBaseline(fx.ctx, fx.pid);
    const out = await runAll(fx.ctx, fx.pid);
    expect(out.get('register.rows')!.empty).toBeFalsy();
    expect(`${out.get('register.rows')!.label} ${out.get('register.rows')!.text}`).toContain(String(seeded.rows));
    for (const id of ['register.check', 'register.flows', 'register.baseline']) expect(out.get(id)!.empty, id).toBeFalsy();
  }, 60_000);

  it('give the numbers the screens get from their own routes', async () => {
    const h = await app();
    const fx = seedWaitMapProject(h.ctx);
    const env = envFor(h.ctx, fx.pid);
    const get = async (p: string) => { const r = await h.call('GET', `/api/projects/${fx.key}${p}`, { as: 'viewer' }); expect(r.status, p).toBe(200); return r.json; };
    const plan = await get('/plan');
    expect(planOf(env).release).toEqual(plan.release);
    expect((await env.data('plan.sprints')).text).toContain(`${plan.totals.placed} of ${plan.totals.stories}`);
    expect(JSON.parse(JSON.stringify(holdsOf(env).totals))).toEqual((await get('/question-holds')).totals);
    const poles = await get('/plan/long-poles');
    expect((await env.data('plan.longPoles')).label).toContain(String(poles.poles.length));
    const queue = await get('/question-queue');
    expect((await env.data('waiting.questionQueue')).text).toContain(`${queue.totals.open} open and ${queue.totals.assumed} assumed`);
    const jira = await get('/jira/rows');
    expect((await env.data('jira.status')).label).toContain(String(jira.meta.length));
  }, 60_000);
});
