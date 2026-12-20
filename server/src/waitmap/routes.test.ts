// Who waits on whom over HTTP: who may do what, what is saved and audited, and Jira read through the bundled stand-in only.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { JiraReadAnswer, MapLink, WaitMap } from '../../../shared/waitmap.ts';
import { startHarness, type Harness } from '../decisions/test-fixtures.ts';
import { startFakeJira, type FakeJira } from '../jira/fake-server.ts';
import { addStory, linkJira, type SeededProject } from '../tracelinks/fixture.ts';
import { waitMapJira } from '../routes/waitmap.ts';
import { seedWaitMapProject, SOURCE_PERSON } from './fixture.ts';

let h: Harness; let fx: SeededProject; let fake: FakeJira;
const sent: { method: string; path: string }[] = [];
beforeAll(async () => {
  fake = await startFakeJira(0, { projects: ['FRG'] });
  waitMapJira.sleep = async () => undefined;
  waitMapJira.fetchImpl = (async (u: string | URL | Request, init?: RequestInit) => { sent.push({ method: init?.method ?? 'GET', path: new URL(String(u)).pathname }); return fetch(u, init); }) as typeof fetch;
});
afterAll(async () => { delete waitMapJira.sleep; delete waitMapJira.fetchImpl; await fake.close(); });
beforeEach(async () => { h = await startHarness('waitmap', ['waitmap']); fx = seedWaitMapProject(h.ctx); sent.length = 0; });
afterEach(() => h.close());

const call = (method: string, path: string, as?: string, body?: unknown) => h.call(method, `/api/projects/${fx.key}/wait-map${path}`, { ...(as ? { as } : {}), ...(body === undefined ? {} : { body }) });
const read = async (): Promise<WaitMap> => (await call('GET', '', 'viewer')).json;
const csv = async (as?: string) => { const r = await fetch(`${h.base}/api/projects/${fx.key}/wait-map/export.csv`, { headers: as ? { Cookie: h.jars[as] } : {} }); return { status: r.status, type: r.headers.get('content-type'), name: r.headers.get('content-disposition'), text: await r.text() }; };
const audits = () => (h.ctx.db.prepare("select action, target, detail from audit where action like 'waitmap.%' order by rowid").all() as { action: string; target: string; detail: string }[]);
const stored = () => ['links', 'baselines', 'acks', 'jira_due'].map((t) => (h.ctx.db.prepare(`select count(*) n from waitmap_${t}`).get() as { n: number }).n);
const of = (m: WaitMap, rule: string, waiting: string): MapLink => m.links.find((l) => l.rule === rule && l.waiting === waiting)!;
const delivery = { waiting: 'STO-001', on: { kind: 'delivery', label: 'Gate permit ZEBRAWORD', party: 'Harbour Council', date: '2027-01-20' }, reason: 'Agreed on a call MANGOWORD' };
const WRITES: [string, string, unknown][] = [
  ['POST', '/baselines', {}], ['POST', '/links', { action: 'confirm', linkId: 'x' }], ['POST', '/links/add', delivery], ['PUT', '/links/x/date', { date: '2027-02-01', reason: 'x' }],
  ['POST', '/links/bulk-confirm', { rule: 'component-order', on: 'x' }], ['POST', '/alerts/ack', { key: 'x', fingerprint: 'x' }], ['POST', '/jira/read', undefined],
];

describe('who may do what', () => {
  it('needs a sign-in everywhere', async () => {
    for (const p of ['', '/alerts', '/baselines']) expect((await call('GET', p)).status).toBe(401);
    expect((await csv()).status).toBe(401);
    for (const [m, p, b] of WRITES) expect((await call(m, p, undefined, b)).status).toBe(401);
  });
  it('lets a viewer read everything and change nothing', async () => {
    for (const p of ['', '/alerts', '/baselines']) expect((await call('GET', p, 'viewer')).status).toBe(200);
    expect((await csv('viewer')).status).toBe(200);
    for (const [m, p, b] of WRITES) expect((await call(m, p, 'viewer', b)).status).toBe(403);
    expect(stored()).toEqual([0, 0, 0, 0]);
  });
  it('lets a reviewer decide, but only an author or admin save the baseline', async () => {
    expect((await call('POST', '/baselines', 'reviewer', {})).status).toBe(403);
    expect((await call('POST', '/links/add', 'reviewer', delivery)).status).toBe(200);
    expect((await call('POST', '/baselines', 'author', {})).status).toBe(200);
    expect((await call('POST', '/baselines', 'admin')).status).toBe(200);
  });
  it('answers 404 for a project that is not there', async () => {
    expect((await h.call('GET', '/api/projects/NOPE/wait-map', { as: 'viewer' })).status).toBe(404);
  });
});

it('a read writes nothing, and only the file is audited', async () => {
  await read(); await call('GET', '/alerts', 'viewer'); await call('GET', '/baselines', 'viewer');
  expect(stored()).toEqual([0, 0, 0, 0]); expect(audits()).toEqual([]);
  const f = await csv('viewer');
  expect(f.type).toContain('text/csv'); expect(f.name).toMatch(/JROW-who-waits-on-whom-\d{4}-\d\d-\d\d\.csv/);
  expect(audits().map((a) => a.action)).toEqual(['waitmap.export']);
});

describe('a real slip, from the baseline to the acknowledgement and back', () => {
  it('alerts, closes, and opens again when the date moves again', async () => {
    const added: WaitMap = (await call('POST', '/links/add', 'reviewer', delivery)).json;
    const l = of(added, 'person', 'STO-001');
    expect(l).toMatchObject({ basis: 'person', state: 'counted', inPlan: false, decided: { role: 'reviewer', action: 'add' } });
    const put = (date: string) => call('PUT', `/links/${encodeURIComponent(l.id)}/date`, 'reviewer', { date, reason: 'Council is late KIWIWORD' });
    const base: WaitMap = (await call('POST', '/baselines', 'author', { note: 'Agreed PLUMWORD' })).json;
    expect(base.baseline).toMatchObject({ savedRole: 'author', note: 'Agreed PLUMWORD' });
    expect(base.alerts.filter((a) => a.against === 'baseline')).toEqual([]);
    const own = (m: WaitMap) => m.alerts.find((a) => a.kind === 'delivery-later')!;
    const a = own((await put('2027-02-03')).json);
    expect(a).toMatchObject({ from: '20 Jan 2027', to: '3 Feb 2027' });
    expect((await call('GET', '/alerts', 'viewer')).json).toMatchObject({ open: expect.any(Number), kinds: { 'delivery-later': 1 } });

    const body = { key: a.key, fingerprint: a.fingerprint, note: 'Told them PEARWORD' };
    const acked: WaitMap = (await call('POST', '/alerts/ack', 'reviewer', body)).json;
    expect(own(acked).ack).toMatchObject({ role: 'reviewer', note: 'Told them PEARWORD' });
    expect((await call('GET', '/alerts', 'viewer')).json.kinds['delivery-later']).toBeUndefined();
    expect((await call('POST', '/alerts/ack', 'reviewer', body)).status).toBe(200); // again: nothing changes
    const again = own((await put('2027-02-20')).json);
    expect(again.ack).toBeUndefined(); expect(again.ackedBefore).toMatchObject({ role: 'reviewer' });
    expect((await call('POST', '/alerts/ack', 'reviewer', body)).status).toBe(409); // the page was old
    expect((await call('POST', '/alerts/ack', 'reviewer', { ...body, key: 'story-later:none' })).status).toBe(404);

    const log = audits();
    expect(log.map((x) => x.action)).toEqual(['waitmap.link-add', 'waitmap.baseline-save', 'waitmap.delivery-date', 'waitmap.alert-ack', 'waitmap.delivery-date']);
    expect(log[2].detail).toContain('from 2027-01-20 to 2027-02-03');
    for (const word of ['ZEBRAWORD', 'MANGOWORD', 'KIWIWORD', 'PLUMWORD', 'PEARWORD', 'Harbour', 'Council']) expect(JSON.stringify(log)).not.toContain(word);
  });
});

describe('deciding about links', () => {
  const act = (body: object, as = 'reviewer') => call('POST', '/links', as, body);
  it('confirms, changes its mind, reopens, and audits each once', async () => {
    const id = of(await read(), 'component-order', 'STO-004').id;
    expect(of((await act({ action: 'confirm', linkId: id })).json, 'component-order', 'STO-004').state).toBe('counted');
    expect((await act({ action: 'confirm', linkId: id })).status).toBe(200);
    expect((await act({ action: 'dismiss', linkId: id })).status).toBe(400);
    expect(of((await act({ action: 'dismiss', linkId: id, reason: 'FIGWORD' })).json, 'component-order', 'STO-004')).toMatchObject({ state: 'dismissed', reason: 'FIGWORD' });
    const open = of((await act({ action: 'reopen', linkId: id })).json, 'component-order', 'STO-004');
    expect(open.state).toBe('suggested'); expect(open.decided).toBeUndefined();
    expect((await act({ action: 'reopen', linkId: id })).status).toBe(409);
    expect(audits().map((a) => a.action)).toEqual(['waitmap.link-confirm', 'waitmap.link-dismiss', 'waitmap.link-reopen']);
    expect(JSON.stringify(audits())).not.toContain('FIGWORD');
  });
  it('refuses to dismiss what is not a suggestion, and says where to change it', async () => {
    const m = await read();
    const r = await act({ action: 'dismiss', linkId: of(m, 'depends-on', 'STO-002').id, reason: 'no' });
    expect(r.status).toBe(409); expect(r.json.error.message).toContain('Backlog screen');
    expect((await act({ action: 'remove', linkId: of(m, 'component-order', 'STO-004').id })).status).toBe(409);
    expect((await act({ action: 'confirm', linkId: 'nope' })).status).toBe(404);
    expect((await act({ action: 'burn', linkId: 'x' })).status).toBe(400);
  });
  it('confirms all suggestions of one rule on one item, with one audit line', async () => {
    addStory(fx, 'STO-040', 'Second settings page', { points: 1, parent: 'FEA-01' });
    h.ctx.repo.addEdge(fx.pid, 'STO-040', 'CMP-01', 'implements');
    const m: WaitMap = (await call('POST', '/links/bulk-confirm', 'reviewer', { rule: 'component-order', on: 'STO-006' })).json;
    expect(m.links.filter((l) => l.rule === 'component-order' && l.on === 'STO-006').map((l) => l.state)).toEqual(['counted', 'counted']);
    expect(m.links.filter((l) => l.rule !== 'component-order' && l.basis === 'suggested').every((l) => l.state === 'suggested')).toBe(true);
    expect(audits()).toMatchObject([{ action: 'waitmap.bulk-confirm', detail: '2 suggestions confirmed in one go.' }]);
    expect((await call('POST', '/links/bulk-confirm', 'reviewer', { rule: 'component-order', on: 'STO-006' })).status).toBe(409);
    expect((await call('POST', '/links/bulk-confirm', 'reviewer', { rule: 'depends-on', on: 'STO-001' })).status).toBe(400);
  });
});

describe('adding links', () => {
  const add = (waiting: string, on: object, reason = 'why') => call('POST', '/links/add', 'reviewer', { waiting, on, reason });
  it('refuses a circle, a double, itself, and a story that is not there', async () => {
    expect((await add('STO-001', { kind: 'story', id: 'STO-005' })).status).toBe(409); // STO-005 waits on it already
    expect((await add('STO-002', { kind: 'story', id: 'STO-001' })).status).toBe(409);
    expect((await add('STO-001', { kind: 'story', id: 'STO-001' })).status).toBe(400);
    expect((await add('STO-001', { kind: 'story', id: 'STO-999' })).status).toBe(404);
    expect((await add('STO-999', { kind: 'story', id: 'STO-001' })).status).toBe(404);
    expect((await add('STO-004', { kind: 'story', id: 'STO-006' })).json.error.message).toContain('Confirm the suggestion instead');
    expect((await add('STO-001', { kind: 'story', id: 'STO-004' }, '')).status).toBe(400);
    expect((await add('STO-001', { kind: 'story', id: 'STO-004' }, 'x'.repeat(501))).status).toBe(400);
    expect(stored()[0]).toBe(0);
  });
  it('adds a story and a party, uses the party that is there, and removes a link again', async () => {
    const m: WaitMap = (await add('STO-006', { kind: 'story', id: 'STO-014' })).json;
    expect(of(m, 'person', 'STO-006')).toMatchObject({ on: 'STO-014', inPlan: false, planned: 'before' });
    const p: WaitMap = (await add('STO-001', { kind: 'party', name: 'the courier partner' })).json;
    expect(of(p, 'person', 'STO-001').on).toBe(of(p, 'obligation', 'STO-023').on);
    const id = of(p, 'person', 'STO-001').id;
    expect((await call('POST', '/links', 'reviewer', { action: 'confirm', linkId: id })).status).toBe(409);
    expect(of((await call('POST', '/links', 'reviewer', { action: 'remove', linkId: id })).json, 'person', 'STO-001')).toBeUndefined();
    expect(audits().map((a) => a.action)).toEqual(['waitmap.link-add', 'waitmap.link-add', 'waitmap.link-remove']);
  });
  it('can take back a link that is told on the backlog link of the same two stories', async () => {
    await add('STO-014', { kind: 'story', id: 'STO-001' });
    h.ctx.repo.addEdge(fx.pid, 'STO-014', 'STO-001', 'depends-on');
    const id = of(await read(), 'depends-on', 'STO-014').also![0].id;
    const m: WaitMap = (await call('POST', '/links', 'reviewer', { action: 'remove', linkId: id })).json;
    expect(of(m, 'depends-on', 'STO-014').also).toBeUndefined();
    expect((await add('STO-014', { kind: 'story', id: 'STO-001' })).status).toBe(409);
  });
  it('refuses a person as a party, an impossible date, and a second date for one delivery', async () => {
    for (const name of [SOURCE_PERSON, 'Wrenfield', 'tbd']) expect((await add('STO-001', { kind: 'party', name })).status).toBe(400);
    expect((await add('STO-001', { kind: 'delivery', label: 'Permit', party: SOURCE_PERSON, date: '2027-01-20' })).status).toBe(400);
    expect((await add('STO-001', { kind: 'delivery', label: 'Permit', date: '2027-02-30' })).status).toBe(400);
    expect((await add('STO-001', { kind: 'delivery', label: 'Permit', date: '2027-01-20' })).status).toBe(200);
    expect((await add('STO-004', { kind: 'delivery', label: 'permit', date: '2027-01-21' })).status).toBe(409);
    const m: WaitMap = (await add('STO-004', { kind: 'delivery', label: 'permit', date: '2027-01-20' })).json;
    expect(m.items.filter((i) => i.origin === 'person')).toHaveLength(1);
    const id = encodeURIComponent(of(m, 'person', 'STO-004').id);
    const moved: WaitMap = (await call('PUT', `/links/${id}/date`, 'reviewer', { date: '2027-03-01', reason: 'late' })).json;
    expect(moved.items.filter((i) => i.origin === 'person')).toMatchObject([{ date: '2027-03-01' }]);
    expect((await call('PUT', `/links/${id}/date`, 'reviewer', { date: '2027-03-01', reason: 'late' })).status).toBe(409);
    expect((await call('PUT', `/links/${id}/date`, 'reviewer', { date: '2027-04-01' })).status).toBe(400);
    expect((await call('PUT', `/links/${encodeURIComponent(of(m, 'dated-delivery', 'STO-020').id)}/date`, 'reviewer', { date: '2027-04-01', reason: 'x' })).status).toBe(409);
  });
});

describe('what a person types for a party or a delivery', () => {
  const add = (on: object, waiting = 'STO-001') => call('POST', '/links/add', 'reviewer', { waiting, on, reason: 'why' });
  const permit = (more: object) => add({ kind: 'delivery', label: 'Permit', date: '2027-01-20', ...more });
  it('refuses a person nobody has named before, and says how to go on', async () => {
    for (const name of ['Jordan Blakely', 'Dr. Susan Okonkwo', 'Jor\u200bdan Blakely']) {
      const r = await add({ kind: 'party', name });
      expect(r.status).toBe(400); expect(r.json.error.message).toMatch(/Name an organisation, a system or a role, never a person\..*"the"/);
      expect((await permit({ party: name })).status).toBe(400);
    }
    expect(stored()[0]).toBe(0);
    const m: WaitMap = (await add({ kind: 'party', name: 'the Amber Fennel' })).json;
    expect(m.items.find((i) => i.title === 'Amber Fennel')).toMatchObject({ kind: 'party', partyKind: 'organisation' });
  });
  it('refuses a name with no letter or digit and trims what cannot be seen', async () => {
    for (const name of ['!!', '\u200b\u200b\u200b', ' \u2060 \ufeff', '\u3164\u3164']) {
      expect((await add({ kind: 'party', name })).status).toBe(400);
      expect((await add({ kind: 'delivery', label: name, date: '2027-01-20' })).status).toBe(400);
    }
    expect((await permit({ party: '\u200b' })).status).toBe(400);
    const m: WaitMap = (await add({ kind: 'party', name: '\u200bHarbour\u00a0 Council\ufeff' })).json;
    expect(m.items.find((i) => i.id === of(m, 'person', 'STO-001').on)!.title).toBe('Harbour Council');
    const same: WaitMap = (await add({ kind: 'party', name: 'harbour council' }, 'STO-004')).json;
    expect(of(same, 'person', 'STO-004').on).toBe(of(same, 'person', 'STO-001').on);
  });
  it('takes dates from 2000 to 2100 only, on adding and on changing', async () => {
    for (const date of ['1999-12-31', '2101-01-01', '0001-01-01', '9999-12-31']) expect((await permit({ date })).status).toBe(400);
    const id = encodeURIComponent(of((await permit({ date: '2000-01-01' })).json, 'person', 'STO-001').id);
    const put = (date: string) => call('PUT', `/links/${id}/date`, 'reviewer', { date, reason: 'x' });
    expect((await put('2101-01-01')).status).toBe(400); expect((await put('1999-12-31')).status).toBe(400);
    expect((await put('2100-12-31')).status).toBe(200);
  });
  it("takes one of the solution's own systems as a system, and calls nothing outside", async () => {
    const m: WaitMap = (await add({ kind: 'party', name: 'Gate Cloud' })).json;
    expect(m.items.find((i) => i.id === of(m, 'person', 'STO-001').on)).toMatchObject({ title: 'Gate Cloud', partyKind: 'system', ownSystem: true });
    expect(m.items.filter((i) => i.ownSystem)).toHaveLength(1);
    expect(JSON.stringify(m) + (await csv('viewer')).text).not.toMatch(/outside/i);
  });
});

describe('circles', () => {
  const add = (waiting: string, on: string) => call('POST', '/links/add', 'reviewer', { waiting, on: { kind: 'story', id: on }, reason: 'why' });
  it('refuses to confirm a suggestion that would close one', async () => {
    const l = of(await read(), 'component-order', 'STO-004');
    expect((await add('STO-006', 'STO-004')).status).toBe(200);
    const r = await call('POST', '/links', 'reviewer', { action: 'confirm', linkId: l.id });
    expect(r.status).toBe(409); expect(r.json.error.message).toBe('STO-006 already waits on STO-004, directly or through other stories, so confirming this would make a circle.');
    expect(of(await read(), 'component-order', 'STO-004').state).toBe('suggested');
    expect(audits().map((a) => a.action)).toEqual(['waitmap.link-add']);
  });
  it('skips those in one go and says how many and why', async () => {
    addStory(fx, 'STO-040', 'Second settings page', { points: 1, parent: 'FEA-01' });
    h.ctx.repo.addEdge(fx.pid, 'STO-040', 'CMP-01', 'implements');
    await add('STO-006', 'STO-004');
    const go = () => call('POST', '/links/bulk-confirm', 'reviewer', { rule: 'component-order', on: 'STO-006' });
    const m: WaitMap = (await go()).json;
    expect(of(m, 'component-order', 'STO-040').state).toBe('counted'); expect(of(m, 'component-order', 'STO-004').state).toBe('suggested');
    expect(m.bulk).toEqual({ confirmed: 1, skipped: 1, message: '1 suggestion confirmed. 1 left as a suggestion, because confirming it would make a circle: STO-004.' });
    expect(audits().at(-1)!.detail).toBe('1 suggestion confirmed in one go. 1 left out, because it would make a circle.');
    expect((await read()).bulk).toBeUndefined();
    const again = await go();
    expect(again.status).toBe(409); expect(again.json.error.message).toContain('circle');
    expect(audits()).toHaveLength(2);
  });
});

it('opens an acknowledged date again when it went back and out again, and when more work waits on it', async () => {
  const l = of((await call('POST', '/links/add', 'reviewer', delivery)).json, 'person', 'STO-001');
  await call('POST', '/baselines', 'author', {});
  const put = async (date: string) => (await call('PUT', `/links/${encodeURIComponent(l.id)}/date`, 'reviewer', { date, reason: 'x' })).json as WaitMap;
  const own = (m: WaitMap) => m.alerts.find((a) => a.kind === 'delivery-later')!;
  const ack = async (a: { key: string; fingerprint: string }) => own((await call('POST', '/alerts/ack', 'reviewer', { key: a.key, fingerprint: a.fingerprint })).json);
  expect((await ack(own(await put('2027-02-03')))).ack).toBeDefined();
  await put('2027-01-20');
  const out = own(await put('2027-02-03'));
  expect(out.ack).toBeUndefined(); expect(out.ackedBefore).toBeDefined();
  expect((await ack(out)).ack).toBeDefined();
  const more = own((await call('POST', '/links/add', 'reviewer', { ...delivery, waiting: 'STO-004', on: { ...delivery.on, date: '2027-02-03' } })).json);
  expect(more.ack).toBeUndefined(); expect(more.ackedBefore).toBeDefined();
});

it('refuses a baseline note that is not JSON, instead of dropping it', async () => {
  const send = (body: string | undefined, type?: string) => fetch(`${h.base}/api/projects/${fx.key}/wait-map/baselines`, { method: 'POST', headers: { Cookie: h.jars.author, ...(type ? { 'Content-Type': type } : {}) }, body });
  for (const [body, type] of [['note=Agreed', 'application/x-www-form-urlencoded'], ['Agreed', 'text/plain'], ['{"note":"x"}', 'text/plain'], ['{"note":', 'application/json']]) expect((await send(body, type)).status).toBe(400);
  expect(stored()[1]).toBe(0);
  expect((await send(undefined)).status).toBe(200);
});

it('answers with a half-broken baseline', async () => {
  await call('POST', '/baselines', 'author', {});
  h.ctx.db.prepare("update waitmap_baselines set snapshot = json_set(snapshot, '$.deliveries', json('{\"x\":null}'), '$.holds', json('{\"STO-001\":null}'))").run();
  for (const p of ['', '/alerts']) expect((await call('GET', p, 'viewer')).status).toBe(200);
  expect((await csv('viewer')).status).toBe(200);
});

describe('reading Jira', () => {
  const admin = (path: string, body: unknown) => fetch(fake.url + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const setUp = async () => {
    fake.state.reset();
    for (const n of [1, 2]) fake.state.issues.set(`FRG-${n}`, { id: String(n), key: `FRG-${n}`, projectKey: 'FRG', fields: { summary: `Story ${n}`, issuetype: { id: '1', name: 'Story' } }, properties: {} });
    h.ctx.repo.setSetting('jira.site', fake.url); h.ctx.repo.setSetting('jira.email', 'tester@example.test'); h.ctx.repo.setSecret('jira_token', 'fake-token');
    linkJira(fx, 'STO-001', 'FRG-1'); linkJira(fx, 'STO-002', 'FRG-2');
    await admin('/__duedate', { keys: ['FRG-1'], duedate: '2027-01-08' });
  };
  const pull = () => call('POST', '/jira/read', 'reviewer');

  it('reads in one search, writes nothing to Jira, and alerts when a due date moves', async () => {
    await setUp();
    const r = await pull(); const first = r.json as JiraReadAnswer;
    expect(r.status).toBe(200);
    expect(first.message).toMatch(/1 has a due date\. Nothing was changed in Jira\.$/);
    expect(first.map.jira).toMatchObject({ linked: 2, readAt: expect.any(String) });
    expect(sent).toHaveLength(1); expect(sent[0].path).toContain('/search');
    const issues = JSON.stringify([...fake.state.issues]);
    await call('POST', '/baselines', 'author', {});
    await admin('/__duedate', { keys: ['FRG-1'], duedate: '2027-03-30' });
    const before = JSON.stringify([...fake.state.issues]);
    const second = (await pull()).json as JiraReadAnswer;
    expect(second.map.alerts.map((a) => a.kind)).toEqual(expect.arrayContaining(['jira-due-later', 'jira-due-after-sprint']));
    expect(JSON.stringify([...fake.state.issues])).toBe(before); expect(issues.length).toBeGreaterThan(0);
    expect(audits().filter((a) => a.action === 'waitmap.jira-read')).toHaveLength(2);
  });
  it('forgets a date Jira no longer has, without an alert', async () => {
    await setUp(); await pull(); await call('POST', '/baselines', 'author', {});
    await admin('/__duedate', { keys: ['FRG-1'], duedate: null });
    const m = ((await pull()).json as JiraReadAnswer).map;
    expect(m.alerts.filter((a) => a.kind.startsWith('jira-'))).toEqual([]);
  });
  it('says plainly when Jira is not set up, and keeps what it had', async () => {
    linkJira(fx, 'STO-001', 'FRG-1');
    const r = await pull();
    expect(r.status).toBe(400); expect(r.json.error.message).toContain('Nothing was changed');
    expect(stored()[3]).toBe(0);
    expect(audits()).toMatchObject([{ action: 'waitmap.jira-read', detail: expect.stringContaining('Failed') }]);
  });
  it('keeps what it had when Jira cannot be reached', async () => {
    await setUp(); const was = ((await pull()).json as JiraReadAnswer).map.jira.readAt;
    const good = waitMapJira.fetchImpl; waitMapJira.fetchImpl = (async () => { throw new TypeError('fetch failed'); }) as typeof fetch;
    try {
      const r = await pull();
      expect(r.status).toBeGreaterThanOrEqual(400); expect(r.json.error.code).toBe('jira-unreachable');
      expect((await read()).jira.readAt).toBe(was);
    } finally { waitMapJira.fetchImpl = good; }
  });
  it('has nothing to ask when no story is linked', async () => {
    const r = await pull();
    expect(sent).toEqual([]); expect([200, 400]).toContain(r.status);
  });
});

it('refuses a baseline when there is no plan', async () => {
  const p = h.ctx.repo.createProject({ name: 'Empty Row', key: 'EMPTY', description: 'x' }, 'u');
  const r = await h.call('POST', `/api/projects/${p.key}/wait-map/baselines`, { as: 'author', body: {} });
  expect(r.status).toBe(409); expect(r.json.error.message).toContain('no sprint forecast');
});
