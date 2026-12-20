// HTTP tests for routes/questionqueue.ts on a throwaway server: the four roles, what is audited, what is refused, and
// that reading writes nothing.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from '../decisions/test-fixtures.ts';
import { FIXTURE_PERSON, seedHoldsProject } from '../holds/fixture.ts';
import type { SeededProject } from '../tracelinks/fixture.ts';
import type { QuestionQueue } from '../../../shared/questionqueue.ts';

let h: Harness; let fx: SeededProject; let base: string;
beforeAll(async () => { h = await startHarness('queue', ['holds', 'questionqueue']); fx = seedHoldsProject(h.ctx); base = `/api/projects/${fx.key}/question-queue`; });
afterAll(async () => { await h.close(); });

const get = async (as = 'viewer') => (await h.call('GET', base, { as })).json as QuestionQueue;
const audit = () => h.ctx.repo.listAudit({ projectId: fx.pid }).filter((a) => a.action.startsWith('questionqueue.'));
const csv = async (query = '') => {
  const r = await fetch(`${h.base}${base}/export.csv${query}`, { headers: { Cookie: h.jars.viewer } });
  return { type: r.headers.get('content-type'), name: r.headers.get('content-disposition'), rows: (await r.text()).trimEnd().split('\r\n') };
};
const put = (as: string | undefined, body: unknown) => h.call('PUT', `${base}/follow-up`, { as, body });

describe('reading', () => {
  it('needs a signed-in person, any role, and an existing project', async () => {
    expect((await h.call('GET', base)).status).toBe(401);
    expect((await h.call('GET', `${base}/export.csv`)).status).toBe(401);
    for (const as of ['viewer', 'reviewer', 'author', 'admin']) expect((await h.call('GET', base, { as })).status).toBe(200);
    expect((await h.call('GET', '/api/projects/NOPE/question-queue', { as: 'viewer' })).status).toBe(404);
    const r = await fetch(`${h.base}${base}`, { headers: { Cookie: h.jars.viewer } });
    expect(r.headers.get('cache-control')).toBe('no-store');
  });
  it('writes nothing', async () => {
    const tables = (h.ctx.db.prepare("select name from sqlite_master where type = 'table' and name <> 'sessions' order by name").all() as { name: string }[]).map((t) => t.name);
    const rows = () => JSON.stringify(tables.map((t) => [t, h.ctx.db.prepare(`select * from "${t}"`).all()]));
    expect(tables).toContain('question_queue_settings');
    const before = rows();
    await get();
    expect(rows() === before).toBe(true);
  });
  it('the CSV takes a role in any spelling, is audited with the count only, and names nobody', async () => {
    const all = await csv();
    expect(all.type).toContain('text/csv');
    expect(all.name).toMatch(/attachment; filename="JROW-questions-\d{4}-\d\d-\d\d\.csv"/);
    expect(all.rows.join()).not.toContain(FIXTURE_PERSON);
    expect(all.rows).toHaveLength(10);
    expect((await csv('?role=privacy%20officers')).rows).toHaveLength(3);
    expect((await csv('?role=(no-role)')).rows).toHaveLength(2);
    expect(audit().map((a) => a.detail).sort()).toEqual(['Question list exported (1 question).', 'Question list exported (2 questions).', 'Question list exported (9 questions).']);
  });
});

describe('the follow-up time', () => {
  it('only an author or admin sets it, in whole days from 1 to 60', async () => {
    expect((await put(undefined, { days: 7 })).status).toBe(401);
    for (const as of ['viewer', 'reviewer']) expect((await put(as, { days: 7 })).status).toBe(403);
    for (const bad of [{}, { days: 0 }, { days: 61 }, { days: 2.5 }, { days: '7' }, { days: 7, by: 'x' }]) expect((await put('author', bad)).status, JSON.stringify(bad)).toBe(400);
    expect((await get()).followUp).toEqual({ days: 5, confirmed: false });
    expect(audit().some((a) => a.action === 'questionqueue.follow-up')).toBe(false);
  });
  it('saving it confirms it, with the role and the day, and is audited', async () => {
    const r = await put('author', { days: 7 });
    expect(r.json).toMatchObject({ days: 7, confirmed: true, setByRole: 'author' });
    expect((await get()).followUp).toEqual(r.json);
    expect((await put('admin', { days: 7 })).json).toMatchObject({ days: 7, setByRole: 'admin' });
    expect(audit().filter((a) => a.action === 'questionqueue.follow-up').map((a) => a.detail).sort())
      .toEqual(['Follow-up time set to 7 working days (was 5, a placeholder).', 'Follow-up time set to 7 working days (was 7).']);
    const name = (h.ctx.db.prepare('select set_by_name as n from question_queue_settings').get() as { n: string }).n;
    expect(name).toBeTruthy();
    expect(Object.keys((await get()).followUp).sort()).toEqual(['confirmed', 'days', 'setAt', 'setByRole']);
  });
});

describe('answering with the existing route', () => {
  it('takes the question off the queue, and accepting one keeps it', async () => {
    const before = await get();
    expect((await h.call('POST', `/api/projects/${fx.key}/questions/Q-05/accept`, { as: 'reviewer', body: { note: 'Assumed: red.' } })).status).toBe(200);
    expect((await get()).items.find((x) => x.id === 'Q-05')).toMatchObject({ state: 'assumed' });
    expect((await h.call('POST', `/api/projects/${fx.key}/questions/Q-05/answer`, { as: 'reviewer', body: { answer: 'Red.' } })).status).toBe(200);
    const after = await get();
    expect(after.items.some((x) => x.id === 'Q-05')).toBe(false);
    expect(after.totals.answered).toBe(before.totals.answered + 1);
  });
});
