// HTTP tests for routes/reqplan.ts on a throwaway server: every route with every role (401, 403), a GET that never
// writes, stale revisions (409), bad numbers refused, partial saves that leave starting numbers labelled as such, a
// feature's wave kept in step with the Features tab (same column, same rev), audit entries with ids and numbers only,
// and 500 features on 60 sprints in budget.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from '../decisions/test-fixtures.ts';
import { makeRegisterProject, seedRegister } from '../reqregister/fixture.ts';
import { tableCounts } from '../reqregister/store.ts';
import { confirmProposals, featuresPage, patchFeature } from '../reqregister/features.ts';
import { buildPlan, planOptions, type PlanPage } from '../../../shared/reqregister-plan.ts';
import type { AuditEntry } from '../../../shared/types.ts';

let h: Harness; let key: string; let pid: string; let base: string;
const ACTOR = { userId: 'u-test', role: 'author' };

const get = async (as = 'viewer') => (await h.call('GET', base, { as })).json as PlanPage;
const call = (m: string, p: string, as: string, body?: unknown) => h.call(m, `${base}${p}`, { as, body });
const audit = () => h.ctx.repo.listAudit({ projectId: pid, limit: 1000 }).filter((a: AuditEntry) => a.action.startsWith('register.plan'));

beforeAll(async () => {
  h = await startHarness('reqplan', ['reqregister', 'reqfeatures', 'reqplan']);
  ({ key, pid } = makeRegisterProject(h.ctx, 'Dental plan'));
  await seedRegister(h.ctx, pid);
  base = `/api/projects/${key}/register/plan`;
  // every proposal confirmed, then sizes on most features (one left unsized)
  const page = featuresPage(h.ctx.db, pid);
  confirmProposals(h.ctx, pid, ACTOR, page.proposals.map((p) => p.key));
  const sizes = ['M', 'L', 'S', 'XL', 'XS'] as const;
  const feats = featuresPage(h.ctx.db, pid).features;
  feats.slice(1).forEach((f, i) => patchFeature(h.ctx, pid, ACTOR, f.id, { size: sizes[i % sizes.length] }, f.rev));
}, 60_000);
afterAll(async () => { await h.close(); });

describe('a project with no register (review finding 5)', () => {
  it('refuses all four Plan writes with the same "needs a register" sentence and writes nothing; the GET stays harmless', async () => {
    const plain = makeRegisterProject(h.ctx, 'Ordinary project');
    const b = `/api/projects/${plain.key}/register/plan`;
    const before = tableCounts(h.ctx.db);
    const settingRows = () => (h.ctx.db.prepare('select count(*) as n from reqreg_setting where project_id = ?').get(plain.pid) as { n: number }).n;
    for (const [m, p, body] of [
      ['PUT', '/settings', { developers: 4, rev: 0 }],
      ['PUT', '/sizing', { sizing: { M: { low: 3, high: 5 } }, rev: 0 }],
      ['PUT', '/waves', { waves: [{ number: '1', wave: 1 }], rev: 0 }],
      ['PUT', '/features/F-1.1.1-01', { dayOne: true, rev: 1 }],
    ] as [string, string, unknown][]) {
      const r = await h.call(m, `${b}${p}`, { as: 'author', body });
      expect(r.status, p).toBe(404);
      expect((r.json as { error: { message: string } }).error.message, p).toBe('This project has no register yet. Import the register on Register > Set up first.');
    }
    expect(settingRows()).toBe(0);
    expect(tableCounts(h.ctx.db)).toEqual(before);
    expect((await h.call('GET', b, { as: 'viewer' })).status).toBe(200);
    expect(tableCounts(h.ctx.db)).toEqual(before);
  });
});

describe('who can do what', () => {
  const writes: [string, string, unknown][] = [
    ['PUT', '/settings', { developers: 4, rev: 0 }],
    ['PUT', '/sizing', { sizing: { M: { low: 3, high: 5 } }, rev: 0 }],
    ['PUT', '/waves', { waves: [{ number: '1', wave: 1 }], rev: 0 }],
    ['PUT', '/features/F-1.1.1-01', { dayOne: true, rev: 1 }],
  ];
  it('signed out gets 401 on every route', async () => {
    expect((await h.call('GET', base)).status).toBe(401);
    for (const [m, p, b] of writes) expect((await h.call(m, `${base}${p}`, { body: b })).status, `${m} ${p}`).toBe(401);
  });
  it('viewers and reviewers change nothing', async () => {
    const before = tableCounts(h.ctx.db);
    for (const as of ['viewer', 'reviewer']) for (const [m, p, b] of writes) expect((await call(m, p, as, b)).status, `${as} ${m} ${p}`).toBe(403);
    expect(tableCounts(h.ctx.db)).toEqual(before);
  });
  it('every role reads, and a GET never writes', async () => {
    const before = tableCounts(h.ctx.db);
    const revBefore = (await get()).rev;
    for (const as of ['viewer', 'reviewer', 'author', 'admin']) {
      const r = await h.call('GET', base, { as });
      expect(r.status).toBe(200);
      expect(r.json.features.length).toBeGreaterThan(3);
    }
    expect(tableCounts(h.ctx.db)).toEqual(before);
    expect((await get()).rev).toBe(revBefore);
    expect((await h.call('GET', '/api/projects/NOPE/register/plan', { as: 'viewer' })).status).toBe(404);
  });
});

describe('the read', () => {
  it('every number is a starting number until saved, and says so', async () => {
    const p = await get();
    expect(p.capacity.defaults).toEqual(['firstSprintStart', 'sprintWeeks', 'targetDate', 'developers', 'pointsPerDeveloper']);
    expect(p.sizing.defaults).toEqual(['XS', 'S', 'M', 'L', 'XL']);
    expect(p.capacity.updatedAt).toBeNull();
    expect(p.waves.every((w) => w.saved === null)).toBe(true);
    // level 1 and 2 in scope only: 1.2.2 and 1.3 are descoped on the synthetic map, 1.1.1 is level 3
    expect(p.waves.map((w) => w.number)).toEqual(['1', '1.1', '1.2', '2', '2.1', '2.2', '2.3', '3', '3.1', '3.2', '3.3']);
    expect(p.waves.find((w) => w.number === '1.2')).toMatchObject({ title: 'Member correspondence', default: 3 });
    expect(p.waves.find((w) => w.number === '3')).toMatchObject({ title: 'Claims and Reporting', default: 3 });
    expect(p.sprints.length).toBeGreaterThan(26);
    expect(p.calendar).toMatch(/year-end break/);
    const f = p.features.find((x) => x.id === 'F-1.1.1-01')!;
    expect(f).toMatchObject({ size: '', wave: 1, ownWave: null, waveSource: 'default', waveFrom: '1.1', dayOne: null });
    expect(JSON.stringify(p)).not.toMatch(/u-test|u-fixture|displayName|userId/);
  });
});

describe('saving', () => {
  it('settings: only the fields sent are saved; the rest stay starting numbers', async () => {
    const p = await get();
    const r = await call('PUT', '/settings', 'author', { firstSprintStart: '2027-01-04', targetDate: '2027-03-26', rev: p.rev });
    expect(r.status).toBe(200);
    expect(r.json.message).toBe('Saved: first sprint start 2027-01-04, target date 2027-03-26.');
    const after = await get();
    expect(after.rev).toBe(p.rev + 1);
    expect(after.capacity.defaults).toEqual(['sprintWeeks', 'developers', 'pointsPerDeveloper']);
    expect(after.capacity.value).toMatchObject({ firstSprintStart: '2027-01-04', targetDate: '2027-03-26', developers: 3 });
    expect(after.capacity.updatedByRole).toBe('author');
    expect(after.sprints[1].daysOff).toEqual([{ date: '2027-01-18', name: 'Martin Luther King Jr. Day' }]);
    expect(after.sprints).toHaveLength(6 + 26);
    // the same numbers again change nothing and raise no revision
    const same = await call('PUT', '/settings', 'author', { targetDate: '2027-03-26', rev: after.rev });
    expect(same.json).toMatchObject({ rev: after.rev, message: expect.stringMatching(/^Nothing changed/) });
  });
  it('a stale rev gives 409 and changes nothing', async () => {
    const p = await get();
    const before = tableCounts(h.ctx.db);
    for (const [path, body] of [['/settings', { developers: 9 }], ['/sizing', { sizing: { M: { low: 1, high: 2 } } }], ['/waves', { waves: [{ number: '1', wave: 2 }] }]] as const) {
      const r = await call('PUT', path, 'author', { ...body, rev: p.rev - 1 });
      expect(r, path).toMatchObject({ status: 409, json: { error: { message: expect.stringMatching(/changed after you opened it.*Nothing was changed/) } } });
    }
    const f = p.features.find((x) => x.id === 'F-1.1.1-01')!;
    expect((await call('PUT', '/features/F-1.1.1-01', 'author', { dayOne: false, rev: f.rev + 5 })).status).toBe(409);
    expect(tableCounts(h.ctx.db)).toEqual(before);
    expect((await get()).rev).toBe(p.rev);
  });
  it('bad numbers are refused with 400: negative, zero developers, target before start, low above high', async () => {
    const p = await get();
    const bad: [string, unknown, RegExp][] = [
      ['/settings', { developers: 0 }, /no developers there is no capacity/],
      ['/settings', { developers: -2 }, /whole number from 1/],
      ['/settings', { pointsPerDeveloper: -1 }, /above 0/],
      ['/settings', { sprintWeeks: 0 }, /1 to 6/],
      ['/settings', { targetDate: '2026-12-01' }, /after the first sprint starts/],
      ['/settings', { firstSprintStart: '2027-13-01' }, /real date/],
      ['/settings', { developers: 'four' }, /Send \{ rev \}/],
      ['/settings', { colour: 'red' }, /Send \{ rev \}/],
      ['/sizing', { sizing: { M: { low: 8, high: 5 } } }, /low number \(8\) is above the high number \(5\)/],
      ['/sizing', { sizing: { S: { low: -1, high: 2 } } }, /above 0/],
      ['/sizing', { sizing: { XXL: { low: 1, high: 2 } } }, /Send \{ sizing, rev \}/],
      ['/waves', { waves: [{ number: '1', wave: -1 }] }, /0 to 999/],
      ['/waves', { waves: [{ number: '1.1.1', wave: 1 }] }, /level 1 and level 2 capabilities only/],
      ['/waves', { waves: [{ number: '1.3', wave: 1 }] }, /descoped/],
      ['/waves', { waves: [{ number: '7', wave: 1 }] }, /no capability 7/],
    ];
    for (const [path, body, msg] of bad) {
      const r = await call('PUT', path, 'author', { ...(body as object), rev: p.rev });
      expect([400, 404], `${path} ${JSON.stringify(body)}`).toContain(r.status);
      expect(r.json.error.message, `${path} ${JSON.stringify(body)}`).toMatch(msg);
    }
    const f = p.features[0];
    expect((await call('PUT', `/features/${f.id}`, 'author', { wave: -3, rev: f.rev })).status).toBe(400);
    expect((await call('PUT', `/features/${f.id}`, 'author', { wave: 1.5, rev: f.rev })).status).toBe(400);
    expect((await call('PUT', `/features/${f.id}`, 'author', { rev: f.rev })).status).toBe(400);
    expect((await call('PUT', '/features/F-9.9-01', 'author', { dayOne: true, rev: 1 })).status).toBe(404);
    expect((await get()).rev).toBe(p.rev);
  });
  it('sizing and waves save partially; null puts a wave back to the starting one', async () => {
    let p = await get();
    expect((await call('PUT', '/sizing', 'author', { sizing: { M: { low: 3, high: 6 }, L: { low: 6, high: 10.5 } }, rev: p.rev })).json.message).toBe('Point ranges saved for M, L.');
    p = await get();
    expect(p.sizing.defaults).toEqual(['XS', 'S', 'XL']);
    expect(p.sizing.value.L).toEqual({ low: 6, high: 10.5 });
    expect((await call('PUT', '/waves', 'author', { waves: [{ number: '3', wave: 1 }, { number: '1.1', wave: 2 }], rev: p.rev })).json.message).toBe('Waves saved for 2 capabilities.');
    p = await get();
    expect(p.waves.find((w) => w.number === '3')).toMatchObject({ saved: 1, wave: 1, default: 3 });
    // a feature under 1.1 now takes wave 2 from 1.1, saved
    expect(p.features.find((x) => x.id === 'F-1.1.1-01')).toMatchObject({ wave: 2, waveSource: 'saved', waveFrom: '1.1' });
    expect((await call('PUT', '/waves', 'author', { waves: [{ number: '1.1', wave: null }], rev: p.rev })).status).toBe(200);
    p = await get();
    expect(p.waves.find((w) => w.number === '1.1')).toMatchObject({ saved: null, wave: 1 });
  });
  it("a feature's wave is the column the Features tab edits, under the same rev", async () => {
    let p = await get();
    const f = p.features.find((x) => x.id === 'F-1.1.1-01')!;
    const r = await call('PUT', `/features/${f.id}`, 'author', { wave: 4, dayOne: false, rev: f.rev });
    expect(r.json).toMatchObject({ featureRev: f.rev + 1, message: `Feature ${f.id} saved.` });
    const viaFeatures = (await h.call('GET', `/api/projects/${key}/register/features`, { as: 'viewer' })).json.features.find((x: any) => x.id === f.id);
    expect(viaFeatures).toMatchObject({ wave: 4, dayOne: false, rev: f.rev + 1 });
    // Features with the old rev is refused, with the new rev it is taken and Plan sees it
    expect((await h.call('PATCH', `/api/projects/${key}/register/features/${f.id}`, { as: 'author', body: { wave: 5, rev: f.rev } })).status).toBe(409);
    expect((await h.call('PATCH', `/api/projects/${key}/register/features/${f.id}`, { as: 'author', body: { wave: 5, rev: f.rev + 1 } })).status).toBe(200);
    p = await get();
    expect(p.features.find((x) => x.id === f.id)).toMatchObject({ ownWave: 5, wave: 5, waveSource: 'feature', dayOne: false, rev: f.rev + 2 });
    // and Plan with the rev it had before the Features change is refused
    expect((await call('PUT', `/features/${f.id}`, 'author', { wave: null, rev: f.rev + 1 })).status).toBe(409);
    expect((await call('PUT', `/features/${f.id}`, 'admin', { wave: null, rev: f.rev + 2 })).status).toBe(200);
  });
  it('confirming a what-if writes only its one setting', async () => {
    let p = await get();
    const before = p.capacity.defaults;
    expect((await call('PUT', '/settings', 'author', { deferNotDayOne: true, rev: p.rev })).json.message).toBe('Saved: defer features not needed on day one on.');
    p = await get();
    expect(p.capacity.defaults).toEqual(before);
    expect(p.capacity.value.deferNotDayOne).toBe(true);
    const plan = buildPlan(p.features, p.sprints, p.sizing.value, planOptions(p));
    expect(plan.deferred).toEqual(p.features.filter((f) => f.size && f.dayOne === false).map((f) => f.id).sort());
    expect(plan.notSized).toContain('F-1.1.1-01');
    expect((await call('PUT', '/settings', 'author', { developers: 5, rev: p.rev })).status).toBe(200);
    p = await get();
    expect(p.capacity.defaults).toEqual(['sprintWeeks', 'pointsPerDeveloper']);
  });
  it('the audit trail holds ids and numbers, never a name or typed text', async () => {
    const a = audit();
    expect(a.map((x) => x.action).sort()).toEqual(expect.arrayContaining(['register.plan-capacity', 'register.plan-sizing', 'register.plan-waves', 'register.plan-feature']));
    const text = JSON.stringify(a.map((x) => [x.action, x.target, x.detail]));
    expect(text).toContain('developers 5');
    expect(text).toContain('Feature F-1.1.1-01 changed on Plan: wave 4, day one no.');
    for (const f of (await get()).features) expect(text).not.toContain(f.name);
  });
});

describe('500 features on 60 sprints', () => {
  it('the read and the plan answer in budget', async () => {
    const big = makeRegisterProject(h.ctx, 'Large plan');
    await seedRegister(h.ctx, big.pid);
    const ins = h.ctx.db.prepare(`insert into reqreg_feature (project_id, id, anchor, seq, name, size, wave, day_one, created_at, updated_at)
      values (?,?,?,?,?,?,?,?,?,?)`);
    const anchors = ['1.1.1', '1.1.2', '2.1.1', '2.2.1', '2.3.1', '3.1.1', '3.2.1', '3.3.1'];
    const sizes = ['XS', 'S', 'M', 'L', 'XL', ''];
    for (let i = 0; i < 500; i++) {
      const a = anchors[i % anchors.length]; const seq = Math.floor(i / anchors.length) + 1;
      ins.run(big.pid, `F-${a}-${String(seq).padStart(2, '0')}`, a, seq, `Generated ${i}`, sizes[i % sizes.length], i % 7 === 0 ? 2 : null, i % 5 === 0 ? 0 : null, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z');
    }
    const url = `/api/projects/${big.key}/register/plan`;
    const s0 = (await h.call('GET', url, { as: 'author' })).json as PlanPage;
    // 60 sprints in all: the target at the end of sprint 34, then 26 more
    expect((await h.call('PUT', `${url}/settings`, { as: 'author', body: { firstSprintStart: '2027-01-04', sprintWeeks: 1, targetDate: '2027-08-27', rev: s0.rev } })).status).toBe(200);
    const t0 = performance.now();
    const r = await h.call('GET', url, { as: 'viewer' });
    const readMs = performance.now() - t0;
    const p = r.json as PlanPage;
    expect(p.features).toHaveLength(500);
    expect(p.sprints).toHaveLength(60);
    const t1 = performance.now();
    let plan = buildPlan(p.features, p.sprints, p.sizing.value, planOptions(p));
    for (let k = 1; k <= 20; k++) plan = buildPlan(p.features, p.sprints, p.sizing.value, { ...planOptions(p), developers: k });
    const planMs = (performance.now() - t1) / 21;
    console.log(`GET /plan with 500 features and 60 sprints: ${readMs.toFixed(0)} ms, ${(JSON.stringify(p).length / 1024).toFixed(0)} KB; one plan worked out in ${planMs.toFixed(2)} ms`);
    expect(plan.order.length + plan.notSized.length + plan.deferred.length).toBe(500);
    expect(readMs).toBeLessThan(2000);
    expect(planMs).toBeLessThan(50);
  }, 120_000);
});
