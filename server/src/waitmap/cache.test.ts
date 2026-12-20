// The kept map: not built again while nothing changed, built again after each kind of change, and always the same answer.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Project } from '../../../shared/types.ts';
import type { WaitMap } from '../../../shared/waitmap.ts';
import { startHarness, type Harness } from '../decisions/test-fixtures.ts';
import { linkJira, retire, type LinksFixture, type SeededProject } from '../tracelinks/fixture.ts';
import { cacheStats, currentWaitMap } from './cache.ts';
import { moveDelivery, seedWaitMapProject, waitMapFixture } from './fixture.ts';
import { buildWaitMap } from './model.ts';
import { replaceDue } from './store.ts';

describe('over HTTP', () => {
  let h: Harness; let fx: SeededProject;
  beforeEach(async () => { h = await startHarness('waitmap-cache', ['waitmap']); fx = seedWaitMapProject(h.ctx); });
  afterEach(() => h.close());
  const call = (method: string, path: string, body?: unknown) => h.call(method, `/api/projects/${fx.key}/wait-map${path}`, { as: 'author', ...(body === undefined ? {} : { body }) });
  const file = () => fetch(`${h.base}/api/projects/${fx.key}/wait-map/export.csv`, { headers: { Cookie: h.jars.author } });
  const built = async (f: () => Promise<unknown>) => { const n = cacheStats.builds; await f(); return cacheStats.builds - n; };

  it('builds nothing for the alerts before there is a baseline, and once for every reader after', async () => {
    expect(await built(() => call('GET', '/alerts'))).toBe(0);
    expect(await built(async () => { await call('GET', ''); await call('GET', ''); await file(); })).toBe(1);
    await call('POST', '/baselines', {});
    expect(await built(async () => { for (const p of ['/alerts', '/alerts', '', '/alerts']) expect((await call('GET', p)).status).toBe(200); expect((await file()).status).toBe(200); })).toBe(0); // the write's own answer is kept
  });

  it('shows every write of this area in the next read', async () => {
    const read = async (): Promise<WaitMap> => (await call('GET', '')).json;
    const s = (await read()).links.find((l) => l.rule === 'component-order')!;
    const state = async () => (await read()).links.find((l) => l.id === s.id)!.state;
    await call('POST', '/links', { action: 'confirm', linkId: s.id }); expect(await state()).toBe('counted');
    await call('POST', '/links', { action: 'dismiss', linkId: s.id, reason: 'no' }); expect(await state()).toBe('dismissed');
    await call('POST', '/links', { action: 'reopen', linkId: s.id }); expect(await state()).toBe('suggested');
    await call('POST', '/links/add', { waiting: 'STO-001', on: { kind: 'delivery', label: 'Permit', date: '2027-01-20' }, reason: 'x' });
    const mine = async () => (await read()).items.find((i) => i.origin === 'person');
    expect(await mine()).toMatchObject({ date: '2027-01-20' });
    await call('POST', '/baselines', {}); expect((await read()).baseline).toBeDefined();
    const id = (await read()).links.find((l) => l.rule === 'person')!.id;
    await call('PUT', `/links/${encodeURIComponent(id)}/date`, { date: '2027-02-20', reason: 'x' }); expect(await mine()).toMatchObject({ date: '2027-02-20' });
    const a = (await read()).alerts.find((x) => x.kind === 'delivery-later')!; const before = (await call('GET', '/alerts')).json;
    await call('POST', '/alerts/ack', { key: a.key, fingerprint: a.fingerprint });
    expect((await call('GET', '/alerts')).json).toMatchObject({ open: before.open - 1, acknowledged: before.acknowledged + 1 });
    await call('POST', '/links', { action: 'remove', linkId: id }); expect(await mine()).toBeUndefined();
  });
});

describe('what makes it build again', () => {
  const NOW = new Date(2026, 11, 20, 12);
  let fx: LinksFixture;
  beforeEach(() => { fx = waitMapFixture(); });
  afterEach(() => fx.close());
  const sql = (q: string, ...a: string[]) => fx.ctx.db.prepare(q).run(...a);
  const changes: [string, (fx: LinksFixture) => void][] = [
    ['a story is edited', (f) => { f.ctx.repo.updateNode(f.pid, 'STO-001', { title: 'Another title' }, 'u'); }],
    ['a story is removed', (f) => { retire(f, 'STO-014'); }],
    ['an edge is added', (f) => { f.ctx.repo.addEdge(f.pid, 'STO-014', 'STO-001', 'depends-on'); }],
    ['an edge is removed', () => { sql("delete from edges where project_id = ? and from_id = 'STO-021' and to_id = 'STO-020'", fx.pid); }],
    ['the sprint length is changed', (f) => { const p = f.ctx.repo.getProject(f.pid)!; f.ctx.repo.updateProject(f.pid, { settings: { ...p.settings, sprintLengthDays: 5 } as Project['settings'] }); }],
    ['a document gets a new version', (f) => { moveDelivery(f, '1 March 2027'); }],
    ['a story gets a Jira issue', (f) => { linkJira(f, 'STO-001', 'FRG-1'); }],
    ['an account is added', () => { sql("insert into users (id, username, display_name, role, password_hash, created_at) values ('u-9','x','Courier Partner','viewer','x','2026-01-01')"); }],
    ['a due date is read', (f) => { linkJira(f, 'STO-001', 'FRG-1'); currentWaitMap(f.ctx, f.pid, NOW); replaceDue(f.ctx.db, f.pid, [{ nodeId: 'STO-001', jiraKey: 'FRG-1', due: '2027-01-02', readAt: '2026-12-20T10:00:00.000Z' }]); }],
  ];
  it.each(changes)('%s', (_, change) => {
    const before = currentWaitMap(fx.ctx, fx.pid, NOW); const n = cacheStats.builds;
    expect(currentWaitMap(fx.ctx, fx.pid, NOW)).toEqual(before); expect(cacheStats.builds).toBe(n);
    change(fx);
    const after = currentWaitMap(fx.ctx, fx.pid, NOW);
    expect(cacheStats.builds).toBeGreaterThan(n);
    expect(after).toEqual(buildWaitMap(fx.ctx, fx.pid, NOW)); expect(after).not.toEqual(before);
  });
  it('the day changes, not the hour', () => {
    currentWaitMap(fx.ctx, fx.pid, NOW); const n = cacheStats.builds;
    const evening = new Date(2026, 11, 20, 23, 59);
    expect(currentWaitMap(fx.ctx, fx.pid, evening).generatedAt).toBe(evening.toISOString()); expect(cacheStats.builds).toBe(n);
    expect(currentWaitMap(fx.ctx, fx.pid, new Date(2026, 11, 21, 0, 1)).today).toBe('2026-12-21'); expect(cacheStats.builds).toBe(n + 1);
  });
});
