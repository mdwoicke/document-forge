// One search, two readers: the status read as Objectives uses it, and the same read asked for the due date as well.
// Against the bundled stand-in for Jira only, never a real site.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startFakeJira, type FakeJira } from '../jira/fake-server.ts';
import { linkJira, linksFixture, type LinksFixture } from '../tracelinks/fixture.ts';
import { readBuildStatus, type IssueRow } from './jira-status.ts';
import { ensureObjectiveTables } from './store.ts';

let fake: FakeJira;
let fx: LinksFixture;
const bodies: { fields?: string[] }[] = [];
const deps = {
  sleep: async () => undefined,
  fetchImpl: (async (u: string | URL | Request, init?: RequestInit) => { if (init?.body) bodies.push(JSON.parse(String(init.body))); return fetch(u, init); }) as typeof fetch,
};
const admin = (path: string, body: unknown) => fetch(fake.url + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const stored = () => fx.ctx.db.prepare('select node_id, category from objective_jira_status where project_id = ? order by node_id').all(fx.pid).map((r) => ({ ...r }));

beforeAll(async () => { fake = await startFakeJira(0, { projects: ['FRG'] }); });
afterAll(() => fake.close());
beforeEach(async () => {
  bodies.length = 0;
  fake.state.reset();
  for (const n of [1, 2]) fake.state.issues.set(`FRG-${n}`, { id: String(n), key: `FRG-${n}`, projectKey: 'FRG', fields: { summary: `Story ${n}`, issuetype: { id: '1', name: 'Story' } }, properties: {} });
  fx = linksFixture();
  ensureObjectiveTables(fx.ctx.db);
  fx.ctx.repo.setSetting('jira.site', fake.url);
  fx.ctx.repo.setSetting('jira.email', 'tester@example.test');
  fx.ctx.repo.setSecret('jira_token', 'fake-token');
  linkJira(fx, 'STO-001', 'FRG-1'); linkJira(fx, 'STO-002', 'FRG-2'); linkJira(fx, 'STO-003', 'FRG-9');
  await admin('/__status', { keys: ['FRG-1'], status: 'Done' });
  await admin('/__duedate', { keys: ['FRG-1'], duedate: '2027-02-05' });
});
afterEach(() => fx.close());

describe('readBuildStatus', () => {
  it('asks for the status only when nothing more is wanted', async () => {
    await readBuildStatus(fx.ctx, fx.pid, deps);
    expect(bodies.map((b) => b.fields)).toEqual([['status']]);
  });

  it('brings the due date in the same one search, and gives the same result and the same stored statuses', async () => {
    const plain = await readBuildStatus(fx.ctx, fx.pid, deps);
    const before = stored();
    bodies.length = 0;
    let rows: IssueRow[] = [];
    const out = await readBuildStatus(fx.ctx, fx.pid, deps, undefined, { fields: ['duedate'], onRows: (r) => { rows = r; } });
    expect(bodies.map((b) => b.fields)).toEqual([['status', 'duedate']]);
    expect(out).toEqual(plain);
    expect(stored()).toEqual(before);
    expect(rows.map((r) => [r.nodeId, r.jiraKey, r.issue ? r.issue.fields?.duedate : 'no issue']).sort())
      .toEqual([['STO-001', 'FRG-1', '2027-02-05'], ['STO-002', 'FRG-2', null], ['STO-003', 'FRG-9', 'no issue']]);
  });

  it('saves neither when the caller cannot store its part', async () => {
    const boom = { fields: ['duedate'], onRows: () => { throw new Error('could not store'); } };
    await expect(readBuildStatus(fx.ctx, fx.pid, deps, undefined, boom)).rejects.toThrow('could not store');
    expect(stored()).toEqual([]);
  });

  it('does not call back when no story is linked', async () => {
    fx.ctx.db.prepare('delete from jira_links').run();
    let called = false;
    expect((await readBuildStatus(fx.ctx, fx.pid, deps, undefined, { fields: ['duedate'], onRows: () => { called = true; } })).asked).toBe(0);
    expect(called).toBe(false);
  });
});

describe('the stand-in for Jira', () => {
  it('keeps due dates out of everything but a read that asks for them by name, and forgets them on a reset', async () => {
    expect(JSON.stringify(fake.state.snapshot())).not.toContain('2027-02-05');
    expect((await admin('/__duedate', { keys: ['FRG-1'], duedate: 'soon' })).status).toBe(400);
    await admin('/__duedate', { keys: ['FRG-1'], duedate: null });
    expect(fake.state.dueDates.size).toBe(0);
    await admin('/__duedate', { duedate: '2027-03-01' });
    expect(fake.state.dueDates.size).toBe(2);
    fake.state.reset();
    expect(fake.state.dueDates.size).toBe(0);
  });
});
