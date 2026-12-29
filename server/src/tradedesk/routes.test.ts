// The desk over HTTP: who may do what, the states a trade goes through, and the plan before and after it is applied.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Desk, Trade } from '../../../shared/tradedesk.ts';
import { startHarness, type Harness } from '../decisions/test-fixtures.ts';
import { seedLinksProject, addStory, type SeededProject } from '../tracelinks/fixture.ts';

let h: Harness; let fx: SeededProject; let base: string;
beforeAll(async () => { h = await startHarness('tradedesk', ['tradedesk', 'plan']); fx = seedLinksProject(h.ctx); base = `/api/projects/${fx.key}/tradedesk`; });
afterAll(async () => { await h.close(); });
const get = async (as = 'viewer') => (await h.call('GET', base, { as })).json as Desk;
const post = (path: string, as: string, body?: unknown) => h.call('POST', `${base}${path}`, { as, body });
const plan = async () => (await h.call('GET', `/api/projects/${fx.key}/plan`, { as: 'viewer' })).json as { afterGoLive?: { id: string; reason: string }[]; release: { goLive?: string } };
const propose = async (moved: string[], note?: string) => { const d = await get(); return post('/trades', 'author', { moved, date: d.dates[0].date, ...(note ? { note } : {}) }); };

describe('scope trading desk routes', () => {
  it('needs a signed-in person, and lets every role read and try a draft', async () => {
    expect((await h.call('GET', base)).status).toBe(401);
    for (const as of ['admin', 'author', 'reviewer', 'viewer']) expect((await h.call('GET', base, { as })).status).toBe(200);
    const r = await post('/check', 'viewer', { moved: ['REQ-011'] });
    expect(r.status).toBe(200); expect(r.json.points).toBe((await get()).plan.points - 3);
    expect((await post('/check', 'viewer', { moved: 'REQ-011' })).status).toBe(400);
  });
  it('lets only an author or an admin record a trade', async () => {
    const d = await get(); const body = { moved: ['REQ-011'], date: d.dates[0].date };
    for (const as of ['viewer', 'reviewer']) expect((await post('/trades', as, body)).status).toBe(403);
    expect((await get()).trades).toEqual([]);
  });
  it('checks what it is sent', async () => {
    const date = (await get()).dates[0].date;
    expect((await post('/trades', 'author', { moved: ['REQ-005'], date })).json.error.message).toMatch(/Move REQ-010 too/);
    expect((await post('/trades', 'author', { moved: ['REQ-011'], date: '2027-02-31' })).status).toBe(400);
    expect((await post('/trades', 'author', { moved: ['REQ-011'], date: '2099-01-01' })).status).toBe(400);
    expect((await post('/trades', 'author', { moved: ['REQ-011'], date, note: 'x'.repeat(601) })).status).toBe(400);
  });
  it('goes from proposed to agreed to the plan and back, and keeps the record', async () => {
    const before = await plan();
    const made = await propose(['REQ-011'], 'Nobody asked for this in the pilot.');
    expect(made.status).toBe(201);
    const t = made.json.trade as Trade;
    expect(t).toMatchObject({ number: 1, state: 'proposed', note: 'Nobody asked for this in the pilot.', storyIds: ['STO-007'], agreed: [] });
    expect(t.oddsAfter).toBeGreaterThan(t.oddsBefore);
    expect(t.proposed.role).toBe('author');

    expect((await post(`/trades/${t.id}/apply`, 'author')).status).toBe(409);
    expect((await post(`/trades/${t.id}/agree`, 'viewer')).status).toBe(403);
    const agreed = (await post(`/trades/${t.id}/agree`, 'reviewer')).json.trade as Trade;
    expect(agreed.state).toBe('agreed'); expect(agreed.agreed).toEqual([expect.objectContaining({ role: 'reviewer', you: true })]);
    expect((await post(`/trades/${t.id}/agree`, 'reviewer')).status).toBe(409);
    expect((await post(`/trades/${t.id}/agree`, 'admin')).json.trade.agreed).toHaveLength(2);
    expect((await get('viewer')).trades[0].agreed.some((a) => a.you)).toBe(false);
    expect(await plan()).toEqual(before);

    for (const as of ['viewer', 'reviewer']) expect((await post(`/trades/${t.id}/apply`, as)).status).toBe(403);
    const applied = await post(`/trades/${t.id}/apply`, 'author');
    expect(applied.json.trade.state).toBe('applied');
    expect((applied.json.desk as Desk).cards.find((c) => c.id === 'REQ-011')).toMatchObject({ side: 'after', fixed: { tradeNumber: 1 } });
    expect((await plan()).afterGoLive).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'STO-007', reason: expect.stringMatching(/^Moved after go-live by the trade agreed on /) })]));
    expect((await post(`/trades/${t.id}/withdraw`, 'author')).status).toBe(409);

    expect((await post(`/trades/${t.id}/undo`, 'reviewer')).status).toBe(403);
    expect((await post(`/trades/${t.id}/undo`, 'author')).json.trade).toMatchObject({ state: 'agreed', undone: { role: 'author' } });
    expect(await plan()).toEqual(before);

    expect((await post(`/trades/${t.id}/withdraw`, 'author')).json.trade.state).toBe('withdrawn');
    expect((await post(`/trades/${t.id}/agree`, 'admin')).status).toBe(409);
    expect((await get()).trades).toHaveLength(1);
    const actions = (h.ctx.db.prepare("select action from audit where action like 'tradedesk.%' order by rowid").all() as { action: string }[]).map((a) => a.action);
    expect(actions).toEqual(['tradedesk.propose', 'tradedesk.agree', 'tradedesk.agree', 'tradedesk.apply', 'tradedesk.undo', 'tradedesk.withdraw']);
  });
  it('will not apply a trade when the backlog has changed since', async () => {
    const t = (await propose(['REQ-006'])).json.trade as Trade;
    await post(`/trades/${t.id}/agree`, 'reviewer');
    addStory(fx, 'STO-050', 'Show holiday hours', { points: 2, parent: 'FEA-01', reqs: ['REQ-006'] });
    const r = await post(`/trades/${t.id}/apply`, 'author');
    expect(r.status).toBe(409); expect(r.json.error.message).toMatch(/^The backlog has changed/);
    expect((await get()).trades.find((x) => x.id === t.id)!.state).toBe('agreed');
  });
  it('does not find a trade of another project', async () => { expect((await post('/trades/nope/agree', 'admin')).status).toBe(404); });
});
