import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AskBlock } from '../../../../shared/ask.ts';
import { addRealRun, addReferenceRun, addRequirement, addSampleRun, addStory, allTests, linksFixture, retire, type LinksFixture } from '../../tracelinks/fixture.ts';
import type { AskEnv, AskParams } from '../types.ts';
import { CORE_DATASETS } from './core.ts';
import { inSectionNamed, kindFilter, termsOf } from './core/snap.ts';

let fx: LinksFixture;
beforeEach(() => { fx = linksFixture(); });
afterEach(() => fx.close());

function envOf(): AskEnv {
  const env = {
    ctx: fx.ctx, project: fx.ctx.repo.getProject(fx.pid)!, user: { id: 'u-fixture', email: '', displayName: 'Fixture', role: 'admin' }, now: new Date('2027-01-15T12:00:00Z'),
    data: async (id: string, p: AskParams = {}) => CORE_DATASETS.find((d) => d.id === id)!.run(env, p),
  } as unknown as AskEnv;
  return env;
}
const read = (id: string, p?: AskParams) => envOf().data(id, p);
const sum = (b: AskBlock | undefined) => (b && 'data' in b ? b.data.reduce((t, x) => t + x.value, 0) : -1);
const idsOf = (b: AskBlock | undefined) => (b?.type === 'items' ? b.items.map((i) => i.id) : []);

describe('core datasets', () => {
  it('have unique ids and say what they read', () => {
    expect(new Set(CORE_DATASETS.map((d) => d.id)).size).toBe(CORE_DATASETS.length);
    for (const d of CORE_DATASETS) { expect(d.describe.length, d.id).toBeGreaterThan(60); expect(d.describe, d.id).toMatch(/Params:|no params/); }
  });

  it('never throw, with nothing, nonsense or good params, before and after test runs', async () => {
    const tries: AskParams[] = [{}, { q: 'locker' }, { q: '???' }, { ids: ['REQ-001', 'STO-001', 'TC-0001', 'Q-01', 'CAP-1'] }, { ids: ['nope'] }, { kind: 'banana', status: 'odd', groupBy: 'odd', doc: 'odd', since: 'odd', limit: -4 }, { limit: 99999 }];
    for (const runs of [false, true]) {
      if (runs) addRealRun(fx, { 'TC-0001': 'passed', 'TC-0002': 'failed' });
      for (const d of CORE_DATASETS) for (const p of tries) {
        const r = await read(d.id, p);
        expect(r.text.trim(), `${d.id} ${JSON.stringify(p)}`).not.toBe('');
        expect(r.text, d.id).not.toMatch(/NaN|\[object|—/);
        expect(r.text.length, d.id).toBeLessThan(16000);
        expect(typeof (d.available?.(envOf()) ?? true)).toBe('boolean');
      }
    }
  });

  it('count live items only, and every split adds up to the whole', async () => {
    for (const groupBy of ['status', 'type', 'priority', 'confidence', 'capability', 'document', 'assumption']) {
      const r = await read('items.count', { kind: 'requirements', groupBy });
      expect(sum(r.visuals?.main), groupBy).toBe(10);
    }
    expect((await read('items.list', { ids: [], kind: 'requirement' })).text).not.toContain('REQ-009');
    expect((await read('items.detail', { ids: ['REQ-009'] })).text).toContain('was removed');
  });

  it('coverage leaves out the same requirements as the coverage map', async () => {
    const r = await read('trace.gaps');
    expect(idsOf(r.visuals?.noTest)).toEqual(['REQ-003']);
    expect(idsOf(r.visuals?.noBacklog)).toEqual(['REQ-002']);
    expect(r.text).toContain("1 won't-have, 1 stated as an assumption and 1 that another party must meet are left out");
    const o = await read('trace.orphans');
    expect(idsOf(o.visuals?.tests)).toEqual(['TC-0006']);
    expect(idsOf(o.visuals?.stories)).toEqual(['STO-004']);
  });

  it('sees a change to the project on the next question', async () => {
    expect(idsOf((await read('trace.gaps')).visuals?.noTest)).toEqual(['REQ-003']);
    addRequirement(fx, 'REQ-020', 'Lockers shall open within two seconds.');
    expect(idsOf((await read('trace.gaps')).visuals?.noTest)).toEqual(['REQ-003', 'REQ-020']);
    retire(fx, 'REQ-020');
    expect(idsOf((await read('trace.gaps')).visuals?.noTest)).toEqual(['REQ-003']);
  });

  it('find ids written another way and say which ids do not exist', async () => {
    const r = await read('items.detail', { ids: ['req-1', 'REQ-777'] });
    expect(r.label).toContain('REQ-001');
    expect(r.text).toContain('No live item in this project has the id REQ-777');
    expect(r.visuals?.quote1).toMatchObject({ type: 'quote', docName: 'Juniper Row BRD.docx' });
  });

  it('draw a trace Mermaid can read', async () => {
    addStory(fx, 'STO-020', 'Use "smart" [locks]; (all | none) #1', { reqs: ['REQ-001'] });
    const b = (await read('trace.item', { ids: ['REQ-001'] })).visuals?.chart;
    expect(b?.type).toBe('mermaid');
    const code = (b as { code: string }).code;
    expect(code).toContain('STO-020: Use smart locks');
    expect(code.startsWith('flowchart LR')).toBe(true);
    for (const l of code.split('\n').filter((x) => /^\s+n\d+\["/.test(x))) expect(l).toMatch(/^ {2}n\d+\["[^"[\]{}()<>|#;]*"\]$/);
  });

  it('calls a question open, not approved, and shows a test result only from the evidence', async () => {
    expect((await read('questions.list', { status: 'open' })).text).toContain('Q-01 [Open, blocking]');
    expect((await read('tests.readiness')).text).toContain('Not ready');
    addSampleRun(fx, allTests('passed'));
    const s = await read('tests.readiness');
    expect(s.text).toContain('says nothing about whether your own system is ready');
    addRealRun(fx, { 'TC-0001': 'failed' });
    const f = await read('tests.failing');
    expect(f.label).toBe('Failing tests (1)');
    expect(f.text).not.toContain('reference run');
  });

  it('splits the counted requirements by result without counting any twice', async () => {
    addRealRun(fx, { 'TC-0001': 'passed', 'TC-0002': 'passed', 'TC-0004': 'failed' });
    const r = await read('trace.coverage');
    expect(sum(r.visuals?.results)).toBe(sum(r.visuals?.tests));
    expect(sum(r.visuals?.tests)).toBe(7);
  });

  it('does not take a run of the reference validator for a test run', async () => {
    addReferenceRun(fx, { 'TC-0003': 'passed', 'TC-0004': 'failed', 'TC-0007': 'passed' });
    expect((await read('tests.latestRun')).empty).toBe(true);
    expect((await read('tests.trend')).empty).toBe(true);
    expect((await read('tests.failing')).label).toBe('Failing tests (0)');
  });

  it('says when a status does not exist, rather than only that nothing matched', async () => {
    expect((await read('items.list', { kind: 'requirement', status: 'sparkly' })).text).toContain('"sparkly" is not a status in this app');
  });

  it('keeps a diagram readable when a name is hidden in it', async () => {
    fx.ctx.repo.audit({ userId: 'u-1', userName: 'Odalys Brandt', projectId: fx.pid, action: 'node.edit' });
    addRequirement(fx, 'REQ-022', 'Odalys Brandt shall sign the handover.');
    const code = ((await read('trace.item', { ids: ['REQ-022'] })).visuals!.chart as { code: string }).code;
    expect(code).not.toContain('Odalys');
    expect(code).toContain('["REQ-022: a named person shall sign the handover"]');
  });

  it('keep the names of people out of the text a model reads', async () => {
    fx.ctx.repo.audit({ userId: 'u-1', userName: 'Odalys Brandt', projectId: fx.pid, action: 'stage.approve', target: 'design', detail: 'from 10.1.2.3' });
    fx.ctx.repo.audit({ userId: 'u-1', userName: 'Odalys Brandt', projectId: fx.pid, action: 'stakeholders.view' });
    addRequirement(fx, 'REQ-021', 'Odalys Brandt shall approve each locker site.');
    for (const id of ['project.stages', 'activity.recent']) {
      const r = await read(id);
      expect(r.text, id).not.toMatch(/Odalys|10\.1\.2\.3|stakeholder/i);
      expect(JSON.stringify(r.visuals), id).toContain('Odalys Brandt');
    }
    const r = await read('items.detail', { ids: ['REQ-021'] });
    expect(r.text + JSON.stringify([r.visuals, r.refs, r.label])).not.toContain('Odalys');
  });

  it('never read the tables of accounts, sign-ins, secrets or settings, and write nothing', async () => {
    const seen: string[] = []; const db = fx.ctx.db; const changes = () => Number((db.prepare('select total_changes() n').get() as { n: number }).n); const before = changes(); const real = db.prepare.bind(db);
    db.prepare = ((sql: string) => { seen.push(sql); return real(sql); }) as typeof db.prepare;
    for (const d of CORE_DATASETS) await read(d.id, { ids: ['REQ-001'], q: 'locker' });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.filter((q) => /\b(from|join|into|update)\s+(users|sessions|secrets|settings)\b/i.test(q))).toEqual([]);
    db.prepare = real;
    expect(changes()).toBe(before);
  });
});

describe('reading what was asked', () => {
  it('knows the kinds by their everyday names', () => {
    expect(kindFilter('stories').kind).toBe('backlog');
    expect(kindFilter('test cases').kind).toBe('test');
    expect(kindFilter('capabilities').kind).toBe('capability');
    expect(kindFilter('non-functional requirements')).toMatchObject({ kind: 'requirement' });
    expect(kindFilter('banana').bad).toContain('not a kind of item');
  });
  it('drops question words and matches word endings', () => {
    expect(termsOf('What happens when files are rejected?')).toEqual(['file', 'reject']);
    expect(termsOf('the of')).toEqual(['the', 'of']);
  });
  it('reads a section number as a number', () => {
    expect(inSectionNamed(['3. Scope', '3.2 Out of scope'], 'section 3')).toBe(true);
    expect(inSectionNamed(['4. Rules', '4.3 Dates'], '3')).toBe(false);
    expect(inSectionNamed(['4. Rules', '4.3 Dates'], 'dates')).toBe(true);
  });
});
