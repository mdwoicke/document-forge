import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ASK_CATEGORY_TITLE } from '../../../../shared/ask.ts';
import { addRealRun, addReferenceRun, addSampleRun, allTests, linksFixture, type LinksFixture } from '../../tracelinks/fixture.ts';
import { CORE_DATASETS } from '../datasets/core.ts';
import type { AskEnv, AskParams } from '../types.ts';
import { CORE_RECIPES } from './core.ts';

let fx: LinksFixture;
beforeEach(() => { fx = linksFixture(); });
afterEach(() => fx.close());

function envOf(): AskEnv {
  const env = {
    ctx: fx.ctx, project: fx.ctx.repo.getProject(fx.pid)!, user: { id: 'u-fixture', email: '', displayName: 'Fixture', role: 'admin' }, now: new Date('2027-01-15T12:00:00Z'),
    data: async (id: string, p: AskParams = {}) => { const d = CORE_DATASETS.find((x) => x.id === id); if (!d) throw new Error(`no dataset ${id}`); return d.run(env, p); },
  } as unknown as AskEnv;
  return env;
}
const recipe = (id: string) => CORE_RECIPES.find((r) => r.id === id)!;
const words = async (id: string) => (await recipe(id).run(envOf())).blocks.map((b) => ('md' in b ? b.md : '')).join('\n');

describe('core recipes', () => {
  it('have unique ids and questions, short labels, known categories and starters 1 to 8', () => {
    expect(new Set(CORE_RECIPES.map((r) => r.id)).size).toBe(CORE_RECIPES.length);
    expect(new Set(CORE_RECIPES.map((r) => r.question)).size).toBe(CORE_RECIPES.length);
    const known = new Set(Object.keys(ASK_CATEGORY_TITLE));
    for (const r of CORE_RECIPES) { expect(r.label.length, r.label).toBeLessThanOrEqual(34); expect(known.has(r.category), r.id).toBe(true); expect(r.id.startsWith(`${r.category}.`), r.id).toBe(true); }
    expect(CORE_RECIPES.map((r) => r.starter).filter(Boolean).sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('answer every question, available or not, with a sentence, a source and follow-ups that exist', async () => {
    const asked = new Set(CORE_RECIPES.map((r) => r.question));
    for (const runs of [0, 1, 2]) {
      if (runs) addRealRun(fx, { 'TC-0001': 'passed', 'TC-0002': 'failed' });
      for (const r of CORE_RECIPES) {
        const out = await r.run(envOf());
        expect(out.blocks.some((b) => b.type === 'text' && b.md.trim()), r.id).toBe(true);
        expect(JSON.stringify(out.blocks), r.id).not.toMatch(/NaN|undefined|—|\[object/);
        expect(out.sources.length, r.id).toBeGreaterThan(0);
        expect(out.followUps!.length, r.id).toBeGreaterThanOrEqual(2);
        for (const f of out.followUps!) { expect(asked.has(f), f).toBe(true); expect(f).not.toBe(r.question); }
      }
    }
  });

  it('say the right numbers', async () => {
    expect(await words('trace.noTest')).toContain('1 of the 7 requirements we count has no test');
    expect(await words('trace.orphans')).toContain('1 test case and 1 story trace to no requirement');
    expect(await words('questions.open')).toContain('1 of the 1 question is still open, and 1 of those blocks work');
  });

  it('hide the test questions when the only run is of the reference validator', () => {
    addReferenceRun(fx, { 'TC-0004': 'failed' });
    for (const id of ['tests.latest', 'tests.failing', 'tests.trend', 'tests.unsteady']) expect(recipe(id).available!(envOf()), id).toBe(false);
  });

  it('hide the test questions until there are results, and never call sample results proof', async () => {
    expect(recipe('tests.failing').available!(envOf())).toBe(false);
    expect(await words('tests.ready')).toContain('Not yet');
    addSampleRun(fx, allTests('passed'));
    expect(recipe('tests.failing').available!(envOf())).toBe(true);
    expect(await words('tests.ready')).toContain('no evidence yet from your own system');
    expect(await words('overview.statusSummary')).toContain('only sample results are loaded');
  });
});
