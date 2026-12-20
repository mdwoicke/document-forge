// HTTP tests for routes/gates.ts on a throwaway server: the four roles, every action, the audit trail, and what is
// refused.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Harness } from '../decisions/test-fixtures.ts';
import { seedLinksProject, type SeededProject } from '../tracelinks/fixture.ts';
import type { AuditEntry, BacklogData } from '../../../shared/types.ts';
import type { GateRow, GatesReport } from '../../../shared/gates.ts';

let h: Harness; let fx: SeededProject; let base: string;
beforeAll(async () => { h = await startHarness('gates', ['gates']); fx = seedLinksProject(h.ctx); base = `/api/projects/${fx.key}/gates`; });
afterAll(async () => { await h.close(); });

const get = async () => (await h.call('GET', base, { as: 'viewer' })).json as GatesReport;
const row = (r: GatesReport, typeId: string, itemId: string): GateRow | undefined => r.rows.find((x) => x.typeId === typeId && x.itemId === itemId);
const flag = (as: string, body: unknown) => h.call('POST', `${base}/flags`, { as, body });
const audit = () => h.ctx.repo.listAudit({ projectId: fx.pid }).filter((a: AuditEntry) => a.action.startsWith('gates.'));

describe('who can do what', () => {
  it('reading and the CSV need a signed-in person, any role', async () => {
    expect((await h.call('GET', base)).status).toBe(401);
    expect((await h.call('GET', `${base}/export.csv`)).status).toBe(401);
    for (const as of ['viewer', 'reviewer', 'author', 'admin']) expect((await h.call('GET', base, { as })).status).toBe(200);
    const csv = await fetch(`${h.base}${base}/export.csv`, { headers: { Cookie: h.jars.viewer } });
    expect(csv.headers.get('content-type')).toContain('text/csv');
    expect(csv.headers.get('content-disposition')).toMatch(/attachment; filename="JROW-review-gates-\d{4}-\d\d-\d\d\.csv"/);
    expect(await csv.text()).toContain('placeholder');
    expect((await h.call('GET', '/api/projects/NOPE/gates', { as: 'viewer' })).status).toBe(404);
  });
  it('a viewer decides nothing, a reviewer sets no lead time, and nothing is written', async () => {
    const body = { itemId: 'STO-002', typeId: 'security', action: 'confirm' };
    expect((await flag('viewer', body)).status).toBe(403);
    expect((await h.call('POST', `${base}/flags/bulk-confirm`, { as: 'viewer', body: { typeId: 'security' } })).status).toBe(403);
    for (const as of ['viewer', 'reviewer']) expect((await h.call('PUT', `${base}/types/security`, { as, body: { leadDays: 5 } })).status).toBe(403);
    expect(audit()).toEqual([]);
    expect((await get()).types.every((t) => !t.leadConfirmed)).toBe(true);
  });
});

describe('flags', () => {
  it('confirm, dismiss with a reason, reopen: each audited, with no name in the answer', async () => {
    const hash = row(await get(), 'security', 'STO-002')!.textHash;
    const c = await flag('reviewer', { itemId: 'STO-002', typeId: 'security', action: 'confirm', textHash: hash, expectedState: 'suggested' });
    expect(c.status).toBe(200);
    expect(row(c.json, 'security', 'STO-002')).toMatchObject({ state: 'confirmed', decidedRole: 'reviewer' });
    const stored = h.ctx.db.prepare('select decided_by, decided_by_name from gate_flags').get() as { decided_by: string; decided_by_name: string };
    expect(stored.decided_by_name).toBeTruthy();
    expect(JSON.stringify(c.json)).not.toContain(stored.decided_by_name);
    expect(JSON.stringify(c.json)).not.toContain(stored.decided_by);

    expect((await flag('reviewer', { itemId: 'STO-002', typeId: 'security', action: 'dismiss', expectedState: 'confirmed' })).status).toBe(400);
    const d = await flag('author', { itemId: 'STO-002', typeId: 'security', action: 'dismiss', expectedState: 'confirmed', reason: 'Reviewed with the platform' });
    expect(row(d.json, 'security', 'STO-002')).toMatchObject({ state: 'dismissed', reason: 'Reviewed with the platform', decidedRole: 'author' });
    const o = await flag('admin', { itemId: 'STO-002', typeId: 'security', action: 'reopen', expectedState: 'dismissed' });
    expect(row(o.json, 'security', 'STO-002')!.state).toBe('suggested');
    expect((await flag('admin', { itemId: 'STO-002', typeId: 'security', action: 'reopen', expectedState: 'suggested' })).status).toBe(409);
    expect(audit().map((a) => a.action)).toEqual(['gates.flag-reopen', 'gates.flag-dismiss', 'gates.flag-confirm']);
    expect(audit()[1]).toMatchObject({ target: 'STO-002', detail: 'Security review dismissed: Reviewed with the platform.' });
  });
  it('add one the rules missed, with a reason, and take it away again', async () => {
    const body = { itemId: 'STO-006', typeId: 'legal', action: 'add' };
    expect((await flag('reviewer', body)).status).toBe(400);
    const a = await flag('reviewer', { ...body, reason: 'The landlord must agree' });
    expect(row(a.json, 'legal', 'STO-006')).toMatchObject({ state: 'confirmed', origin: 'person', hits: [] });
    expect((await flag('reviewer', { ...body, reason: 'Again' })).status).toBe(409);
    expect(audit()[0]).toMatchObject({ action: 'gates.flag-add', target: 'STO-006' });
    const o = await flag('reviewer', { ...body, action: 'reopen', expectedState: 'confirmed' });
    expect(row(o.json, 'legal', 'STO-006')).toBeUndefined();
  });
  it('refuses a pair that is not on the page, a requirement that has stories, unknown values and old text', async () => {
    expect((await flag('author', { itemId: 'STO-006', typeId: 'security', action: 'confirm', expectedState: 'suggested' })).status).toBe(404);
    expect((await flag('author', { itemId: 'REQ-003', typeId: 'legal', action: 'add', reason: 'x' })).status).toBe(404);
    expect((await flag('author', { itemId: 'STO-009', typeId: 'legal', action: 'add', reason: 'x' })).status).toBe(404);
    expect((await flag('author', { itemId: 'STO-002', typeId: 'astrology', action: 'confirm' })).status).toBe(400);
    expect((await flag('author', { itemId: 'STO-002', typeId: 'security', action: 'destroy' })).status).toBe(400);
    expect((await flag('author', { itemId: 'STO-002', typeId: 'security', action: 'confirm', expectedState: 'suggested', textHash: 'old' })).status).toBe(409);
    expect(row(await get(), 'security', 'STO-002')!.state).toBe('suggested');
  });
  it('confirms what was seen of one type in one go, audited once, and leaves changed text for a person', async () => {
    const add = (id: string, title: string) => h.ctx.repo.createNode<BacklogData>(fx.pid, { id, kind: 'backlog', stage: 'backlog', title, status: 'approved', data: { level: 3, description: '', acceptance: [], estimate: { points: 1, reasoning: 'x' } } }, 'u-fixture');
    add('STO-060', 'Rotate the password'); add('STO-061', 'Renew the certificate'); add('STO-062', 'Check the password');
    await flag('reviewer', { itemId: 'STO-061', typeId: 'security', action: 'dismiss', expectedState: 'suggested', reason: 'Not ours' });
    h.ctx.repo.updateNode(fx.pid, 'STO-061', { title: 'Renew the TLS certificate' }, 'u-fixture');
    const seen = (await get()).rows.filter((x) => x.typeId === 'security' && x.itemId !== 'STO-062').map((x) => ({ itemId: x.itemId, textHash: x.textHash }));
    const n = audit().length;
    const r = await h.call('POST', `${base}/flags/bulk-confirm`, { as: 'reviewer', body: { typeId: 'security', seen } });
    expect(r.status).toBe(200);
    const st = (id: string) => row(r.json, 'security', id)!.state;
    expect([st('STO-002'), st('STO-060'), st('STO-061'), st('STO-062')]).toEqual(['confirmed', 'confirmed', 'suggested', 'suggested']);
    expect(audit()).toHaveLength(n + 1);
    expect(audit()[0]).toMatchObject({ action: 'gates.bulk-confirm', target: 'security', detail: 'Security review: 2 suggestions confirmed in one go.' });
    expect(row(r.json, 'privacy', 'STO-002')!.state).toBe('suggested');
    const all = await h.call('POST', `${base}/flags/bulk-confirm`, { as: 'author', body: { typeId: 'security' } });
    expect(row(all.json, 'security', 'STO-062')!.state).toBe('confirmed');
    expect((await h.call('POST', `${base}/flags/bulk-confirm`, { as: 'author', body: { typeId: 'security' } })).status).toBe(409);
  });
});

describe('two people on the same flag', () => {
  const at = { itemId: 'STO-002', typeId: 'privacy' };
  const now = async () => row(await get(), 'privacy', 'STO-002')!;
  it('a stale page never overwrites a decision: 409, a plain message, nothing written', async () => {
    expect((await flag('author', { ...at, action: 'confirm', expectedState: 'suggested' })).status).toBe(200);
    const kept = await now(); const n = audit().length;
    for (const body of [{ ...at, action: 'dismiss', reason: 'Not needed', expectedState: 'suggested' }, { ...at, action: 'confirm', expectedState: 'suggested' }, { ...at, action: 'reopen', expectedState: 'dismissed' }]) {
      const r = await flag('reviewer', body);
      expect(r.status).toBe(409);
      expect(r.json.error).toMatchObject({ code: 'conflict', message: 'The privacy review for STO-002 was confirmed by an author after you opened this page. Nothing was changed. The page has been refreshed.' });
    }
    expect(await now()).toEqual(kept);
    expect(audit()).toHaveLength(n);
  });
  it('an action that does not say what was on the page is refused', async () => {
    const n = audit().length;
    for (const action of ['confirm', 'dismiss', 'reopen']) expect((await flag('reviewer', { ...at, action, reason: 'x' })).status).toBe(400);
    expect((await now()).state).toBe('confirmed');
    expect(audit()).toHaveLength(n);
  });
  it('confirming twice or dismissing twice keeps the first decision and writes one audit entry', async () => {
    const kept = await now(); const n = audit().length;
    expect((await flag('reviewer', { ...at, action: 'confirm', expectedState: 'confirmed' })).status).toBe(200);
    expect(await now()).toEqual(kept);
    expect(audit()).toHaveLength(n);
    // a change of mind from the page as it is now is allowed
    expect((await flag('reviewer', { ...at, action: 'dismiss', reason: 'Covered last year', expectedState: 'confirmed' })).status).toBe(200);
    const gone = await now();
    expect(gone).toMatchObject({ state: 'dismissed', reason: 'Covered last year', decidedRole: 'reviewer' });
    expect((await flag('author', { ...at, action: 'dismiss', reason: 'Another reason', expectedState: 'dismissed' })).status).toBe(200);
    expect(await now()).toEqual(gone);
    expect(audit()).toHaveLength(n + 1);
  });
  it('says so when someone put it back', async () => {
    await flag('author', { ...at, action: 'reopen', expectedState: 'dismissed' });
    const r = await flag('reviewer', { ...at, action: 'confirm', expectedState: 'dismissed' });
    expect(r.status).toBe(409);
    expect(r.json.error.message).toContain('was put back to suggested after you opened this page');
  });
});

describe('lead times and review types', () => {
  it('saving the same number confirms it, with the role and the date', async () => {
    const r = await h.call('PUT', `${base}/types/privacy`, { as: 'author', body: { leadDays: 10 } });
    expect(r.status).toBe(200);
    expect(r.json.types.find((t: { id: string }) => t.id === 'privacy')).toMatchObject({ leadDays: 10, leadConfirmed: true, leadSetByRole: 'author' });
    expect(audit()[0]).toMatchObject({ action: 'gates.lead-time', target: 'privacy', detail: 'Privacy review lead time set to 10 working days (was 10 working days, placeholder, not confirmed).' });
  });
  it('switching a type off does not confirm its number, hides it and blocks decisions on it', async () => {
    const r = await h.call('PUT', `${base}/types/database`, { as: 'admin', body: { enabled: false } });
    expect(r.json.types.find((t: { id: string }) => t.id === 'database')).toMatchObject({ enabled: false, leadConfirmed: false });
    expect(r.json.rows.some((x: GateRow) => x.typeId === 'database')).toBe(false);
    expect(audit()[0]).toMatchObject({ action: 'gates.type', detail: 'Database review switched off for this project.' });
    expect((await flag('admin', { itemId: 'STO-005', typeId: 'database', action: 'confirm', expectedState: 'suggested' })).status).toBe(409);
    expect((await h.call('POST', `${base}/flags/bulk-confirm`, { as: 'admin', body: { typeId: 'database' } })).status).toBe(409);
  });
  it('takes whole working days from 0 to 250 only', async () => {
    for (const leadDays of [-1, 251, 2.5, '10', null]) expect((await h.call('PUT', `${base}/types/legal`, { as: 'author', body: { leadDays } })).status).toBe(400);
    expect((await h.call('PUT', `${base}/types/legal`, { as: 'author', body: {} })).status).toBe(400);
    expect((await h.call('PUT', `${base}/types/astrology`, { as: 'author', body: { leadDays: 5 } })).status).toBe(404);
    for (const leadDays of [0, 250]) expect((await h.call('PUT', `${base}/types/legal`, { as: 'author', body: { leadDays } })).status).toBe(200);
  });
});
