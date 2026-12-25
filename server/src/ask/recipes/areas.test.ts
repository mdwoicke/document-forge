// The ready-made feature-area questions: each answers from its datasets alone, on an empty and on a full project.
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_AREAS } from '../../app.ts';
import type { Ctx } from '../../context.ts';
import { startHarness } from '../../decisions/test-fixtures.ts';
import { FIXTURE_PERSON } from '../../holds/fixture.ts';
import { makeRegisterProject, seedRegister } from '../../reqregister/fixture.ts';
import { SOURCE_PERSON, seedWaitMapProject } from '../../waitmap/fixture.ts';
import { AREA_DATASETS } from '../datasets/areas.ts';
import type { AskEnv, RecipeOutput } from '../types.ts';
import { AREA_RECIPES } from './areas.ts';

const byId = new Map(AREA_DATASETS.map((d) => [d.id, d]));
function envFor(ctx: Ctx, pid: string): AskEnv {
  const env: AskEnv = {
    ctx, project: ctx.repo.listProjects().find((p) => p.id === pid)!, now: new Date('2026-12-24T15:00:00Z'),
    user: { id: 'u-test', username: 'viewer', displayName: 'Viewer', role: 'viewer' } as AskEnv['user'],
    data: async (id, params = {}) => { const d = byId.get(id); if (!d) throw new Error(`unknown dataset ${id}`); return d.run(env, params); },
  };
  return env;
}
const questions = new Set(AREA_RECIPES.map((r) => r.question));
/** A person the project knows, written into the titles of stories and questions that the answers print. */
function nameInTitles(ctx: Ctx, pid: string): void {
  for (const n of ctx.repo.nodes(pid)) if (n.kind === 'backlog') ctx.repo.updateNode(pid, n.id, { title: `${n.title} for ${SOURCE_PERSON}` }, 'u-test');
}
async function runAll(ctx: Ctx, pid: string) {
  const env = envFor(ctx, pid);
  const before = ctx.db.prepare('select total_changes() n').get();
  const out = new Map<string, { offered: boolean; answer: RecipeOutput }>();
  for (const r of AREA_RECIPES) {
    const answer = await r.run(env);
    expect(answer.blocks[0]?.type, r.id).toBe('text');
    expect(answer.blocks.length, r.id).toBeLessThanOrEqual(12);
    expect(answer.sources?.length, r.id).toBeGreaterThan(0);
    expect(answer.followUps?.length ?? 0, r.id).toBeLessThanOrEqual(3);
    for (const q of answer.followUps ?? []) { expect(questions.has(q), q).toBe(true); expect(q).not.toBe(r.question); }
    out.set(r.id, { offered: r.available?.(env) ?? true, answer });
  }
  expect(ctx.db.prepare('select total_changes() n').get()).toEqual(before);
  return out;
}

let close: (() => unknown) | undefined;
async function app() { const h = await startHarness('ask-recipes', DEFAULT_AREAS); close = () => h.close(); return h; }
afterEach(async () => { await close?.(); close = undefined; });

describe('feature-area recipes', () => {
  it('have their own ids, short labels and at most three starters from rank 20 up', () => {
    expect(new Set(AREA_RECIPES.map((r) => r.id)).size).toBe(AREA_RECIPES.length);
    expect(questions.size).toBe(AREA_RECIPES.length);
    for (const r of AREA_RECIPES) { expect(r.label.length, r.id).toBeLessThanOrEqual(34); expect(r.question.length, r.id).toBeLessThan(120); }
    const starters = AREA_RECIPES.flatMap((r) => (r.starter === undefined ? [] : [r.starter]));
    expect(starters.length).toBeLessThanOrEqual(3);
    expect(Math.min(...starters)).toBeGreaterThanOrEqual(20);
  });

  it('are hidden on an empty project, and still answer in words', async () => {
    const { ctx } = await app();
    const out = await runAll(ctx, makeRegisterProject(ctx, 'Empty test').pid);
    for (const id of ['plan.sprintPlan', 'plan.onHold', 'changes.recent', 'people.packs', 'requirements.register']) expect(out.get(id)!.offered, id).toBe(false);
  }, 60_000);

  it('answer a full project with a picture and no person\'s name', async () => {
    const fx = seedWaitMapProject((await app()).ctx);
    nameInTitles(fx.ctx, fx.pid);
    const out = await runAll(fx.ctx, fx.pid);
    for (const id of ['plan.sprintPlan', 'plan.onHold', 'people.waitingOn']) { expect(out.get(id)!.offered, id).toBe(true); expect(out.get(id)!.answer.blocks.length, id).toBeGreaterThan(1); }
    const all = JSON.stringify([...out.values()]);
    for (const n of [FIXTURE_PERSON, SOURCE_PERSON]) expect(all.includes(n)).toBe(false);
  }, 60_000);

  it('answer from a requirements register', async () => {
    const { ctx } = await app();
    const fx = { ctx, ...makeRegisterProject(ctx) };
    await seedRegister(fx.ctx, fx.pid);
    const out = await runAll(fx.ctx, fx.pid);
    expect(out.get('requirements.register')!.offered).toBe(true);
    expect(out.get('requirements.register')!.answer.blocks.length).toBeGreaterThan(1);
  }, 60_000);
});
