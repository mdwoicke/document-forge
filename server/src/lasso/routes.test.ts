// Lasso over HTTP: who may ask, pin and remove, what is refused, and that nothing in the project itself changes.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from '../decisions/test-fixtures.ts';
import { seedLinksProject, type SeededProject } from '../tracelinks/fixture.ts';
import type { LassoPin } from '../../../shared/lasso.ts';

let h: Harness; let fx: SeededProject;
const url = (t: string) => `/api/projects/${fx.key}/lasso${t}`;
const pin = (as: string, body: Record<string, unknown> = {}) => h.call('POST', url('/pins'), { as, body: { action: 'tests', ids: ['REQ-001'], path: 'understand', ...body } });
const pins = async (as = 'viewer') => (await h.call('GET', url('/pins'), { as })).json.pins as LassoPin[];
beforeAll(async () => { h = await startHarness('lasso', ['lasso']); fx = seedLinksProject(h.ctx); }, 30_000);
afterAll(async () => { await h.close(); });
beforeEach(() => { h.ctx.db.exec('delete from lasso_pins'); });

describe('asking', () => {
  it('needs a signed-in person and a known project', async () => {
    for (const [m, t] of [['POST', '/answer'], ['GET', '/roles'], ['GET', '/pins'], ['POST', '/pins'], ['DELETE', '/pins/x']]) expect((await h.call(m, url(t), m === 'POST' ? { body: {} } : {})).status, `${m} ${t}`).toBe(401);
    expect((await h.call('GET', '/api/projects/NOPE/lasso/pins', { as: 'viewer' })).status).toBe(404);
  });
  it('answers a viewer, and refuses a selection it cannot read', async () => {
    const r = await h.call('POST', url('/answer'), { as: 'viewer', body: { action: 'tests', ids: ['REQ-001'], screen: 'understand' } });
    expect([r.status, r.json.groups[0].total]).toEqual([200, 2]);
    const words = await h.call('POST', url('/answer'), { as: 'viewer', body: { action: 'tests', ids: [], text: 'some words' } });
    expect([words.status, words.json.error.message]).toEqual([400, 'Drag a box around items, or ask Forge about these words.']);
    for (const body of [{ action: 'delete', ids: ['REQ-001'] }, { action: 'tests', ids: ['<b>'] }, { action: 'tests', ids: Array(41).fill('REQ-001') }, {}]) expect((await h.call('POST', url('/answer'), { as: 'viewer', body })).status).toBe(400);
  });
});

describe('pins', () => {
  it('works the answer out itself, and shows the pin to everyone by role', async () => {
    expect((await pin('viewer', { answer: { headline: 'made up' } })).status).toBe(400);
    const made = await pin('viewer', { note: 'Please look', forRole: 'Site Operations Lead', path: 'design?tab=flows&flow=FLW-01', tab: 'q-tab-scores' });
    expect(made.status).toBe(201);
    const [p] = await pins('reviewer');
    expect(p).toMatchObject({ n: 1, ids: ['REQ-001'], note: 'Please look', forRole: 'Site Operations Lead', byRole: 'viewer', mine: false, canRemove: false, path: 'design?tab=flows&flow=FLW-01' });
    expect(p.answer?.headline).toMatch(/2 test cases cover/);
    expect(Object.keys(p)).not.toContain('userId');
  });
  it('refuses an empty pin, another address and a role the project does not name', async () => {
    for (const body of [{ action: undefined, ids: [] }, { path: 'https://example.com' }, { path: '/p/OTHER/tests' }, { path: 'x"y' }, { forRole: 'Somebody Else' }, { note: 'x'.repeat(501) }]) expect((await pin('viewer', body)).status, JSON.stringify(body)).toBe(400);
    expect(await pins()).toEqual([]);
  });
  it('keeps words without an answer', async () => { expect((await pin('viewer', { action: undefined, ids: [], text: 'A passage' })).status).toBe(201); });
  it('lets only its maker or an admin remove it', async () => {
    const id = (await pin('author')).json.id;
    for (const as of ['viewer', 'reviewer']) expect((await h.call('DELETE', url(`/pins/${id}`), { as })).status).toBe(403);
    expect(await pins()).toHaveLength(1);
    expect((await h.call('DELETE', url(`/pins/${id}`), { as: 'author' })).status).toBe(200);
    expect((await h.call('DELETE', url(`/pins/${id}`), { as: 'author' })).status).toBe(404);
    const other = (await pin('viewer')).json.id;
    expect((await h.call('DELETE', url(`/pins/${other}`), { as: 'admin' })).status).toBe(200);
  });
  it('never changes the items of the project', async () => {
    const before = JSON.stringify([h.ctx.repo.nodes(fx.pid), h.ctx.repo.edges(fx.pid)]);
    for (const action of ['tests', 'owners', 'open', 'estimate']) expect((await pin('viewer', { action })).status).toBe(201);
    expect(JSON.stringify([h.ctx.repo.nodes(fx.pid), h.ctx.repo.edges(fx.pid)])).toBe(before);
  });
  it('goes away with its project', async () => {
    const p = await h.call('POST', '/api/projects', { as: 'admin', body: { name: 'Short lived' } });
    await h.call('POST', `/api/projects/${p.json.key}/lasso/pins`, { as: 'admin', body: { ids: [], text: 'words', path: 'intake' } });
    h.ctx.repo.deleteProject(p.json.id);
    expect((h.ctx.db.prepare('select count(*) as c from lasso_pins').get() as { c: number }).c).toBe(0);
  });
});
