// HTTP tests for routes/reqfeatures.ts on a throwaway server: every route with every role (401, 403), sign-off for a
// reviewer, a GET that never writes, stale revisions (409 with a plain message), confirm-all of the keys a person saw,
// audit entries without typed words, and the 5,000 row read.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from '../decisions/test-fixtures.ts';
import { makeRegisterProject, rid, seedLargeRegister, seedRegister } from '../reqregister/fixture.ts';
import { tableCounts } from '../reqregister/store.ts';
import type { FeaturesPage, FeatureWriteResult } from '../../../shared/reqregister-group.ts';
import type { AuditEntry } from '../../../shared/types.ts';

let h: Harness; let key: string; let pid: string; let base: string;

const get = async (as = 'viewer') => (await h.call('GET', base, { as })).json as FeaturesPage;
const call = (m: string, p: string, as: string, body?: unknown) => h.call(m, `${base}${p}`, { as, body });
const audit = () => h.ctx.repo.listAudit({ projectId: pid, limit: 1000 }).filter((a: AuditEntry) => a.action.startsWith('register.feature'));

beforeAll(async () => {
  h = await startHarness('reqfeat', ['reqregister', 'reqfeatures']);
  ({ key, pid } = makeRegisterProject(h.ctx, 'Dental features'));
  await seedRegister(h.ctx, pid);
  base = `/api/projects/${key}/register/features`;
}, 60_000);
afterAll(async () => { await h.close(); });

describe('who can do what', () => {
  const writes: [string, string, unknown][] = [
    ['POST', '', { name: 'x', rowIds: [rid(1)] }],
    ['POST', '/confirm-all', { keys: ['capability-x'] }],
    ['PATCH', '/F-1.1.1-01', { name: 'x', rev: 1 }],
    ['POST', '/F-1.1.1-01/rows', { add: [rid(2)] }],
    ['POST', '/merge', { into: 'F-1.1.1-01', from: ['F-1.1.1-02'] }],
    ['POST', '/F-1.1.1-01/split', { rowIds: [rid(1)], name: 'x' }],
    ['DELETE', '/F-1.1.1-01', {}],
  ];
  it('signed out gets 401 on every route', async () => {
    expect((await h.call('GET', base)).status).toBe(401);
    for (const [m, p, b] of writes) expect((await h.call(m, `${base}${p}`, { body: b })).status, `${m} ${p}`).toBe(401);
    expect((await h.call('PUT', `${base}/F-1.1.1-01/signoff`, { body: { state: 'sent' } })).status).toBe(401);
  });
  it('viewers and reviewers change no feature; a viewer cannot record sign-off either', async () => {
    const before = tableCounts(h.ctx.db);
    for (const as of ['viewer', 'reviewer']) for (const [m, p, b] of writes) expect((await call(m, p, as, b)).status, `${as} ${m} ${p}`).toBe(403);
    expect((await call('PUT', '/F-1.1.1-01/signoff', 'viewer', { state: 'sent' })).status).toBe(403);
    expect(tableCounts(h.ctx.db)).toEqual(before);
  });
  it('every role reads, and a GET never writes', async () => {
    const before = tableCounts(h.ctx.db);
    for (const as of ['viewer', 'reviewer', 'author', 'admin']) {
      const r = await h.call('GET', base, { as });
      expect(r.status).toBe(200);
      expect(r.json.proposals.length).toBeGreaterThan(0);
    }
    expect(tableCounts(h.ctx.db)).toEqual(before);
    expect((await h.call('GET', '/api/projects/NOPE/register/features', { as: 'viewer' })).status).toBe(404);
  });
});

describe('the feature path over HTTP', () => {
  let id = '';
  it('an author confirms a proposal the person saw with an edited name', async () => {
    const page = await get('author');
    const p = page.proposals.find((x) => x.rule === 'feature-column' && x.rowIds[0] === rid(1))!;
    expect(p.suggestedName).toBe('Unified enrollment intake');
    const r = await call('POST', '', 'author', { name: 'Single enrollment queue', rowIds: p.rowIds, fromProposal: p.key });
    expect(r.status).toBe(200);
    const out = r.json as FeatureWriteResult;
    expect(out.feature).toMatchObject({ id: 'F-1.1.1-01', name: 'Single enrollment queue', rowIds: [rid(1), rid(2), rid(3)] });
    expect(out.message).toMatch(/F-1\.1\.1-01 made with 3 rows/);
    id = out.feature!.id;
    const after = await get();
    expect(after.counts.features).toBe(1);
    expect(after.proposals.some((x) => x.key === p.key)).toBe(false);
  });
  it('a stale revision gives 409 with a plain message and changes nothing', async () => {
    const r = await call('PATCH', `/${id}`, 'author', { size: 'L', rev: 99 });
    expect(r).toMatchObject({ status: 409, json: { error: { message: expect.stringMatching(/changed after you opened it\. Nothing was changed/) } } });
    const ok = await call('PATCH', `/${id}`, 'author', { size: 'L', wave: 2, ownerRole: 'Enrollment product owner', rev: 1 });
    expect(ok.json.feature).toMatchObject({ size: 'L', wave: 2, ownerRole: 'Enrollment product owner', rev: 2 });
    expect((await call('PATCH', `/${id}`, 'author', { wave: -1, rev: 2 })).status).toBe(400);
    expect((await call('PATCH', `/${id}`, 'author', { rev: 2, colour: 'red' })).status).toBe(400);
  });
  it('a reviewer records the sign-off state; the role is served, never a name', async () => {
    const r = await call('PUT', `/${id}/signoff`, 'reviewer', { state: 'sent' });
    expect(r.status).toBe(200);
    expect(r.json.feature).toMatchObject({ signoff: 'sent', signoffSetByRole: 'reviewer' });
    expect(JSON.stringify(await get())).not.toMatch(/u-|displayName|userId/);
    expect((await call('PUT', `/${id}/signoff`, 'reviewer', { state: 'done' })).status).toBe(400);
  });
  it('rows, split, merge and delete, with refusals in plain words', async () => {
    expect((await call('POST', `/${id}/rows`, 'author', { remove: [rid(3)] })).json.feature.rowIds).toEqual([rid(1), rid(2)]);
    const bad = await call('POST', `/${id}/rows`, 'author', { add: [rid(9)] });
    expect(bad).toMatchObject({ status: 400, json: { error: { message: expect.stringMatching(/R-0009 is not a Dev row/) } } });
    expect((await call('POST', `/${id}/rows`, 'author', { add: [rid(3)] })).json.feature.rowIds).toEqual([rid(1), rid(2), rid(3)]);
    const split = await call('POST', `/${id}/split`, 'author', { rowIds: [rid(3)], name: 'Rejections' });
    expect(split.json.feature).toMatchObject({ id: 'F-1.1.1-02', rowIds: [rid(3)] });
    const merged = await call('POST', '/merge', 'author', { into: id, from: ['F-1.1.1-02'] });
    expect(merged.json.feature.rowIds).toEqual([rid(1), rid(2), rid(3)]);
    const missing = await call('DELETE', '/F-1.1.1-02', 'author', {});
    expect(missing).toMatchObject({ status: 404, json: { error: { message: expect.stringMatching(/deleted or merged/) } } });
    const twice = await call('POST', '', 'author', { name: 'x', rowIds: [rid(1)] });
    expect(twice).toMatchObject({ status: 409, json: { error: { message: expect.stringMatching(/already in feature F-1\.1\.1-01/) } } });
    expect((await call('DELETE', `/${id}`, 'admin', {})).status).toBe(200);
    expect((await get()).counts.features).toBe(0);
    // ids are not used again
    const again = await call('POST', '', 'author', { name: 'Again', rowIds: [rid(1)] });
    expect(again.json.feature.id).toBe('F-1.1.1-03');
  });
  it('confirm-all takes the keys the person saw and confirms only those still the same', async () => {
    const page = await get('author');
    const shown = page.proposals.filter((p) => p.anchor.startsWith('2.')).map((p) => p.key);
    expect(shown.length).toBeGreaterThan(2);
    const r = await call('POST', '/confirm-all', 'author', { keys: [...shown, 'tech-item-notthere'] });
    expect(r.status).toBe(200);
    expect(r.json.confirmed.length).toBe(shown.length);
    expect(r.json.skipped).toBe(1);
    expect(r.json.message).toMatch(/features made\. 1 proposal was left out/);
    const again = await call('POST', '/confirm-all', 'author', { keys: shown });
    expect(again.status).toBe(409);
  });
  it('the audit trail holds ids and counts, never the typed name or owner', async () => {
    const text = JSON.stringify(audit().map((a) => [a.action, a.target, a.detail]));
    for (const w of ['Single enrollment queue', 'Enrollment product owner', 'Rejections', 'Again']) expect(text).not.toContain(w);
    expect(text).toContain('F-1.1.1-01');
  });
});

describe('5,000 rows', () => {
  it('the read answers in budget', async () => {
    const big = makeRegisterProject(h.ctx, 'Large register');
    await seedLargeRegister(h.ctx, big.pid, 5000);
    const t0 = performance.now();
    const r = await h.call('GET', `/api/projects/${big.key}/register/features`, { as: 'viewer' });
    const ms = performance.now() - t0;
    expect(r.status).toBe(200);
    const bytes = JSON.stringify(r.json).length;
    console.log(`GET /features with 5,000 rows: ${ms.toFixed(0)} ms, ${(bytes / 1024).toFixed(0)} KB, ${r.json.proposals.length} proposals`);
    expect(ms).toBeLessThan(3000);
  }, 120_000);
});
