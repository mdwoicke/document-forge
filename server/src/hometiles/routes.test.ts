// Pinned tiles over HTTP, with ready-made questions this test controls. The answers are put in the saved conversation directly.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startHarness, type Harness } from '../decisions/test-fixtures.ts';
import type { AskAnswer, AskBlock } from '../../../shared/ask.ts';
import type { HomeTile } from '../../../shared/hometiles.ts';
import type { Recipe } from '../ask/types.ts';
import { saveTurns } from '../ask/threads.ts';
import type { AskCtx } from '../routes/ask.ts';

let h: Harness; let key = ''; let pid = '';
let runs: string[] = []; let broken = false; let gone = false; let count = 3;
const blocks = (): AskBlock[] => [
  { type: 'text', md: 'Here.' },
  { type: 'stats', items: [{ label: 'Open', value: String(count) }, { label: 'Closed', value: '9' }] },
  { type: 'bars', title: `Open (${count})`, data: [{ label: 'A', value: count, ref: 'REQ-001' }] },
];
const recipe = (id: string): Recipe => ({
  id, category: 'overview', label: `Chip ${id}`, question: `What about ${id}?`,
  run: () => { runs.push(id); if (broken) throw new Error('boom'); return { blocks: gone ? [blocks()[0]] : blocks(), refs: [{ id: 'REQ-001', kind: 'requirement', title: 'First' }, { id: 'REQ-002', kind: 'requirement', title: 'Second' }], sources: ['x'] }; },
});
const recipes = [recipe('one'), recipe('two')];
let n = 0;
/** Puts an answer in a person's conversation and gives its id back. */
function said(over: Partial<AskAnswer> = {}, as = 'viewer', project = pid): string {
  const id = `ans-${++n}`;
  const a: AskAnswer = { id, question: 'What about one?', blocks: blocks(), refs: [{ id: 'REQ-001', kind: 'requirement', title: 'First' }], followUps: [], mode: 'instant', sources: [], durationMs: 1, at: '2026-12-24T14:05:00.000Z', ...over };
  const user = (h.ctx.db.prepare('select id from users where username = ?').get(as) as { id: string }).id;
  saveTurns(h.ctx.db, project, user, [{ id, role: 'assistant', answer: a, at: a.at }]);
  return id;
}
const url = (tail = '') => `/api/projects/${key}/home/tiles${tail}`;
const pin = (answerId: string, blockIndex: number, part?: number, as = 'viewer') => h.call('POST', url(), { as, body: { answerId, blockIndex, part } });
const tiles = async (as = 'viewer') => (await h.call('GET', url(), { as })).json.tiles as HomeTile[];

beforeAll(async () => {
  h = await startHarness('hometiles', ['hometiles']);
  const p = await h.call('POST', '/api/projects', { as: 'admin', body: { name: 'Tiles test' } });
  key = p.json.key; pid = p.json.id;
  (h.ctx as AskCtx).askDeps = { recipes, datasets: [] };
}, 30_000);
afterAll(async () => { await h.close(); });
beforeEach(() => {
  runs = []; broken = false; gone = false; count = 3;
  h.ctx.db.exec('delete from home_tiles'); h.ctx.db.exec('delete from ask_turns');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('pinning', () => {
  it('needs a signed-in person and a known project', async () => {
    for (const [m, t] of [['GET', ''], ['GET', '/pins'], ['POST', ''], ['PUT', '/order'], ['PATCH', '/x'], ['DELETE', '/x'], ['POST', '/x/restore']]) expect((await h.call(m, url(t), m === 'GET' ? {} : { body: {} })).status, `${m} ${t}`).toBe(401);
    expect((await h.call('GET', '/api/projects/NOPE/home/tiles', { as: 'viewer' })).status).toBe(404);
  });
  it('takes the block from the saved answer, not from the request', async () => {
    const r = await h.call('POST', url(), { as: 'viewer', body: { answerId: said(), blockIndex: 2, block: { type: 'bars', title: 'Forged', data: [] } } });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ title: 'Open (3)', source: 'live', size: 'small', renamed: false, refs: [{ id: 'REQ-001' }] });
    expect(JSON.stringify(await tiles())).not.toContain('Forged');
  });
  it('says so when the answer is gone, is another person\'s, or the block cannot be pinned', async () => {
    const r = await pin('nope', 1);
    expect(r.status).toBe(404); expect(r.json.error.message).toContain('Ask the question again, then pin it.');
    expect((await pin(said({}, 'author'), 1)).status).toBe(404);
    const id = said();
    for (const [i, part] of [[0], [9], [-1], [1, 7], [2, 0]]) expect((await pin(id, i, part)).status, `${i} ${part}`).toBe(400);
    expect((await h.call('POST', url(), { as: 'viewer', body: { answerId: id, blockIndex: '1' } })).status).toBe(400);
  });
  it('gives back the same tile for the same thing, however the question was put', async () => {
    const first = await pin(said(), 2);
    count = 8;
    const again = await pin(said({ question: 'what about ONE' }), 2);
    expect(again.status).toBe(200); expect(again.json.id).toBe(first.json.id);
    expect((await pin(said({ question: 'Chip one' }), 2)).json.id).toBe(first.json.id);
    expect((await pin(said(), 1, 0)).status).toBe(201);
    expect((await h.call('GET', url('/pins'), { as: 'viewer' })).json).toHaveLength(2);
    expect(runs).toEqual([]);
  });
  it('stops at 12, including through Undo', async () => {
    const ids = [];
    for (let i = 0; i < 12; i++) ids.push((await pin(said({ mode: 'model' }), 2)).json.id);
    const r = await pin(said({ mode: 'model' }), 2);
    expect(r.status).toBe(409); expect(r.json.error.message).toContain('12 tiles');
    await h.call('DELETE', url(`/${ids[0]}`), { as: 'viewer' });
    expect((await pin(said({ mode: 'model' }), 2)).status).toBe(201);
    expect((await h.call('POST', url(`/${ids[0]}/restore`), { as: 'viewer' })).status).toBe(409);
  });
});

describe('fresh blocks', () => {
  it('runs each ready-made question once and shows the new numbers, with no turn and no audit entry', async () => {
    await pin(said(), 2); await pin(said(), 1, 0); await pin(said({ question: 'What about two?' }), 1);
    const before = h.ctx.db.prepare('select (select count(*) from ask_turns) as t, (select count(*) from audit) as a').get();
    count = 5;
    const list = await tiles();
    expect(runs).toEqual(['one', 'two']);
    expect(list.map((t) => t.title)).toEqual(['Open (5)', 'Open', 'Chip two']);
    expect(list[1].block).toEqual({ type: 'stats', items: [{ label: 'Open', value: '5' }] });
    expect(list.every((t) => !t.stale && t.asOf > '2026-12-24T14:05:00.000Z')).toBe(true);
    expect(h.ctx.db.prepare('select (select count(*) from ask_turns) as t, (select count(*) from audit) as a').get()).toEqual(before);
  });
  it('a typed answer stays as it was', async () => {
    await pin(said({ mode: 'model', question: 'Typed' }), 2);
    count = 5;
    expect((await tiles())[0]).toMatchObject({ source: 'snapshot', title: 'Open (3)', asOf: '2026-12-24T14:05:00.000Z' });
    expect(runs).toEqual([]);
  });
  it('shows the last copy, with its date, when the question fails or no longer has the part', async () => {
    await pin(said(), 2);
    count = 6; const good = (await tiles())[0];
    count = 7; broken = true;
    expect((await tiles())[0]).toMatchObject({ stale: 'failed', title: 'Open (6)', asOf: good.asOf });
    broken = false; gone = true;
    expect((await tiles())[0]).toMatchObject({ stale: 'gone', title: 'Open (6)', asOf: good.asOf });
    gone = false; (h.ctx as AskCtx).askDeps = { recipes: [], datasets: [] };
    expect((await tiles())[0]).toMatchObject({ stale: 'failed', title: 'Open (6)' });
    (h.ctx as AskCtx).askDeps = { recipes, datasets: [] };
    expect((await tiles())[0].stale).toBeUndefined();
  });
});

describe('one person\'s own set', () => {
  it('nobody else sees or changes it', async () => {
    const id = (await pin(said(), 2)).json.id;
    expect(await tiles('admin')).toEqual([]);
    expect((await h.call('GET', url('/pins'), { as: 'admin' })).json).toEqual([]);
    expect((await h.call('PATCH', url(`/${id}`), { as: 'admin', body: { title: 'x' } })).status).toBe(404);
    expect((await h.call('DELETE', url(`/${id}`), { as: 'admin' })).status).toBe(404);
    expect((await h.call('PUT', url('/order'), { as: 'admin', body: { ids: [id] } })).status).toBe(409);
    await h.call('DELETE', url(`/${id}`), { as: 'viewer' });
    expect((await h.call('POST', url(`/${id}/restore`), { as: 'admin' })).status).toBe(404);
  });
  it('is renamed, resized, reordered, removed and brought back as it was', async () => {
    const a = (await pin(said(), 2)).json.id; const b = (await pin(said(), 1)).json.id; const c = (await pin(said(), 1, 1)).json.id;
    expect((await h.call('PATCH', url(`/${b}`), { as: 'viewer', body: { title: '  My   row ', size: 'wide' } })).json).toMatchObject({ title: 'My row', renamed: true, size: 'wide' });
    expect((await h.call('PATCH', url(`/${b}`), { as: 'viewer', body: { size: 'huge' } })).status).toBe(400);
    expect((await h.call('PATCH', url(`/${b}`), { as: 'viewer', body: { title: 'x'.repeat(81) } })).status).toBe(400);
    expect((await h.call('PUT', url('/order'), { as: 'viewer', body: { ids: [c, b, a] } })).status).toBe(200);
    for (const ids of [[c, b], [c, b, b], [c, b, 'x'], [c, b, a, a]]) expect((await h.call('PUT', url('/order'), { as: 'viewer', body: { ids } })).status).toBe(409);
    expect((await h.call('PUT', url('/order'), { as: 'viewer', body: { ids: 'x' } })).status).toBe(400);
    await h.call('DELETE', url(`/${b}`), { as: 'viewer' });
    expect((await tiles()).map((t) => t.id)).toEqual([c, a]);
    expect((await h.call('POST', url(`/${b}/restore`), { as: 'viewer' })).json).toMatchObject({ title: 'My row', size: 'wide' });
    expect((await tiles()).map((t) => t.id)).toEqual([c, b, a]);
    expect((await h.call('PATCH', url(`/${b}`), { as: 'viewer', body: { title: ' ' } })).json).toMatchObject({ title: 'Chip one', renamed: false });
  });
  it('goes away with the project', async () => {
    const p = (await h.call('POST', '/api/projects', { as: 'admin', body: { name: 'Short lived' } })).json;
    const id = said({}, 'viewer', p.id);
    expect((await h.call('POST', `/api/projects/${p.key}/home/tiles`, { as: 'viewer', body: { answerId: id, blockIndex: 1 } })).status).toBe(201);
    h.ctx.repo.deleteProject(p.id);
    expect(h.ctx.db.prepare('select count(*) as n from home_tiles where project_id = ?').get(p.id)).toEqual({ n: 0 });
  });
});
