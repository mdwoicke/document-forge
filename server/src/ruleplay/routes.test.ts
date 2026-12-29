// The playground over HTTP: roles, a draft that never touches a person's decision, conflict cases, and the model path with a stub.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DraftResult, PlayRule, Playground, Trouble } from '../../../shared/ruleplay.ts';
import type { Provider } from '../providers/types.ts';
import { startHarness, type Harness } from '../decisions/test-fixtures.ts';
import { HEFI, HEFI_ELEMENTS } from './fixture.ts';
import { checkModelDraft, ModelDraft, worthSending } from './draft-model.ts';

let h: Harness; let key = ''; let pid = ''; let n = 0;
const url = (tail = '') => `/api/projects/${key}/ruleplay${tail}`;
const get = async (as = 'viewer') => (await h.call('GET', url(), { as })).json as Playground;
const draft = async (by = 'rules') => (await h.call('POST', url('/draft'), { as: 'author', body: { by } })).json as DraftResult;
const patch = (id: string, body: unknown, as = 'author') => h.call('PATCH', url(`/rules/${id}`), { as, body });
const rule = (p: Playground, req: string) => p.rules.find((r) => r.requirementId === req) as PlayRule;
const audits = () => (h.ctx.db.prepare("select count(*) as n from audit where action like 'ruleplay.%'").get() as { n: number }).n;
const reword = (id: string, statement: string) => { const r = h.ctx.repo.node<{ statement: string }>(pid, id)!; h.ctx.repo.updateNode(pid, id, { data: { ...r.data, statement } }, 'test', { human: true }); };
const CLASH = { 'coverage-effective-date': 120, 'maintenance-type-code': 'change' };

beforeAll(async () => { h = await startHarness('ruleplay', ['core', 'ruleplay']); }, 60_000);
afterAll(async () => { await h.close(); });
beforeEach(async () => {
  const p = (await h.call('POST', '/api/projects', { as: 'admin', body: { name: `Play ${++n}` } })).json; key = p.key; pid = p.id;
  for (const r of HEFI) h.ctx.repo.createNode(pid, { id: r.id, kind: 'requirement', title: r.statement, data: { statement: r.statement, type: r.type, priority: 'must' }, stage: 'understand' }, 'test');
  HEFI_ELEMENTS.forEach((e) => h.ctx.repo.createNode(pid, { kind: 'data-element', title: e.name, data: e, stage: 'design' }, 'test'));
  h.ctx.repo.createNode(pid, { id: 'Q-19', kind: 'question', title: 'q', data: { question: 'Which date?', addressedTo: 'Operations Lead', why: '', blocking: true }, stage: 'quality' }, 'test');
  h.ctx.repo.addEdge(pid, 'REQ-023', 'Q-19', 'raises'); h.ctx.repo.addEdge(pid, 'REQ-018', 'REQ-068', 'conflicts', '5% or 10%');
});

describe('who may do what', () => {
  it('a viewer reads and searches, and changes nothing', async () => {
    await draft(); const before = audits(); const id = rule(await get(), 'REQ-023').id;
    expect((await h.call('GET', url())).status).toBe(401);
    expect((await h.call('POST', url('/find-trouble'), { as: 'viewer', body: {} })).status).toBe(200);
    for (const as of ['viewer', 'reviewer']) {
      expect((await h.call('POST', url('/draft'), { as, body: {} })).status).toBe(403);
      expect((await h.call('POST', url('/cases'), { as, body: { member: {} } })).status).toBe(403);
      expect((await h.call('DELETE', url('/cases/x'), { as })).status).toBe(403);
      expect((await patch(id, { action: 'dismiss' }, as)).status).toBe(403);
      expect((await patch(id, { action: 'edit', when: [], outcome: 'accept' }, as)).status).toBe(403);
    }
    expect((await patch(id, { action: 'confirm' }, 'viewer')).status).toBe(403); expect(audits()).toBe(before);
    const ok = await patch(id, { action: 'confirm' }, 'reviewer'); expect(ok.status).toBe(200);
    expect(rule(ok.json, 'REQ-023')).toMatchObject({ status: 'confirmed', confirmedBy: 'a reviewer' }); expect(audits()).toBe(before + 1);
  });
});

describe('drafting', () => {
  it('says what is missing before there are requirements or rules', async () => {
    expect(await get()).toMatchObject({ state: 'not-drafted', rules: [], fields: [] });
    const p = (await h.call('POST', '/api/projects', { as: 'admin', body: { name: 'Empty' } })).json; const was = key; key = p.key;
    expect((await get()).state).toBe('no-requirements'); expect((await h.call('POST', url('/draft'), { as: 'author', body: {} })).status).toBe(409); key = was;
  });
  it('proposes everything and confirms nothing', async () => {
    const d = await draft(); const p = d.playground;
    expect(p.counts).toMatchObject({ drafted: 18, confirmed: 0, proposed: 18, changed: 0 }); expect(p.state).toBe('ready');
    expect(rule(p, 'REQ-023').questions).toEqual([{ id: 'Q-19', question: 'Which date?' }]);
    expect(rule(p, 'REQ-018').knownConflicts).toEqual([{ requirementId: 'REQ-068', note: '5% or 10%' }]);
    expect(p.notes[0]).toContain('with no model');
  });
  it('drafting again keeps what a person confirmed, edited or dismissed, word for word', async () => {
    const p = (await draft()).playground; const [a, b, c] = ['REQ-023', 'REQ-030', 'REQ-027'].map((r) => rule(p, r));
    await patch(a.id, { action: 'confirm' }); await patch(b.id, { action: 'edit', when: [{ field: 'coverage-termination-date', op: '<', value: 5 }], outcome: 'review', note: 'Agreed on the call' }); await patch(c.id, { action: 'dismiss' });
    const before = await get(); const d = await draft(); expect(d.kept).toBe(3);
    for (const r of ['REQ-023', 'REQ-030', 'REQ-027']) expect(rule(d.playground, r)).toEqual(rule(before, r));
    expect(rule(d.playground, 'REQ-030')).toMatchObject({ origin: 'person', status: 'proposed', outcome: 'review', note: 'Agreed on the call' });
    expect(new Set(d.playground.rules.map((r) => r.id)).size).toBe(d.playground.rules.length); expect(d.playground.rules).toHaveLength(p.rules.length);
  });
  it('a reworded or removed requirement stops its confirmed rule from deciding, and says so', async () => {
    const p = (await draft()).playground; for (const r of ['REQ-023', 'REQ-030']) await patch(rule(p, r).id, { action: 'confirm' });
    reword('REQ-023', 'The system shall reject any record whose coverage effective date is more than 60 days after the date the file is processed.');
    h.ctx.repo.updateNode(pid, 'REQ-030', { status: 'retired' }, 'test');
    const q = await get(); expect(rule(q, 'REQ-023')).toMatchObject({ changed: 'reworded', status: 'confirmed', confirmedStatement: expect.stringContaining('90 days') }); expect(rule(q, 'REQ-030').changed).toBe('removed');
    expect(q.counts).toMatchObject({ confirmed: 0, changed: 2 });
    expect(rule((await draft()).playground, 'REQ-023').when[0].value).toBe(90); // still the person's rule
    expect((await patch(rule(q, 'REQ-023').id, { action: 'confirm', statement: 'old words' })).status).toBe(409);
    expect((await patch(rule(q, 'REQ-030').id, { action: 'confirm' })).status).toBe(409);
    expect(rule((await patch(rule(q, 'REQ-023').id, { action: 'reopen' })).json, 'REQ-023').changed).toBeUndefined();
    expect(rule((await draft()).playground, 'REQ-023').when[0].value).toBe(60);
  });
  it('refuses an edit that does not fit the form', async () => {
    const p = (await draft()).playground; const id = rule(p, 'REQ-023').id; const edit = (when: unknown, outcome: unknown = 'reject') => patch(id, { action: 'edit', when, outcome });
    for (const w of [[], [{ field: 'nope', op: '>', value: 1 }], [{ field: 'coverage-effective-date', op: 'in', value: 1 }], [{ field: 'coverage-effective-date', op: '>', value: '90' }], [{ field: 'maintenance-type-code', op: '=', value: 'zzz' }], [{ field: 'size-of-the-file', op: '>', value: 2 }]]) expect((await edit(w)).status, JSON.stringify(w)).toBe(400);
    expect((await edit([{ field: 'coverage-effective-date', op: '>', value: 30 }], 'maybe')).status).toBe(400); expect((await patch('nope', { action: 'confirm' })).status).toBe(404);
    const wide = await patch(id, { action: 'edit', when: [{ field: 'coverage-effective-date', op: '>', value: 400 }], outcome: 'reject', confirm: true });
    expect(wide.json.fields.find((f: { key: string }) => f.key === 'coverage-effective-date').max).toBe(800); expect(rule(wide.json, 'REQ-023').status).toBe('confirmed');
  });
});

describe('members and trouble', () => {
  const confirm = async (...reqs: string[]) => { const p = (await draft()).playground; for (const r of reqs) await patch(rule(p, r).id, { action: 'confirm' }); };
  const save = (member: unknown, extra = {}) => h.call('POST', url('/cases'), { as: 'author', body: { member, ...extra } });
  it('saves a conflict once for each pair of rules, with the outcome the server worked out', async () => {
    await confirm('REQ-023', 'REQ-062');
    const a = await save({ ...CLASH, outcome: 'accept' }, { auto: true }); expect(a.status).toBe(201);
    expect(a.json.playground.cases[0]).toMatchObject({ conflict: true, outcome: 'reject', auto: true, stillHolds: true, savedBy: 'an author' }); expect(a.json.playground.cases[0].explanation).toContain('REQ-023 rejects and REQ-062 accepts');
    const b = await save({ ...CLASH, 'coverage-effective-date': 150 }, { auto: true }); expect(b.status).toBe(200); expect(b.json.playground.cases).toHaveLength(1); expect(b.json.playground.cases[0].member['coverage-effective-date']).toBe(120);
    expect((await save({}, { auto: true })).status).toBe(409); expect((await save({ 'coverage-effective-date': 9999 })).status).toBe(400);
    const hand = await save({ 'coverage-effective-date': 91 }, { note: ' By hand ' });
    expect(hand.json.playground.cases[0]).toMatchObject({ conflict: false, outcome: 'reject', note: 'By hand' });
    // the rule moves: the old case no longer holds, and the next conflict takes its place
    await patch(rule(await get(), 'REQ-023').id, { action: 'edit', when: [{ field: 'coverage-effective-date', op: '>', value: 130 }], outcome: 'reject', confirm: true });
    const old = (await get()).cases.find((c) => c.conflict)!; expect(old.stillHolds).toBe(false);
    const again = (await save({ ...CLASH, 'coverage-effective-date': 150 }, { auto: true })).json.playground.cases.filter((c: { conflict: boolean }) => c.conflict); expect(again).toHaveLength(1); expect(again[0]).toMatchObject({ id: old.id, stillHolds: true });
    expect((await h.call('DELETE', url(`/cases/${old.id}`), { as: 'author' })).json.cases).toHaveLength(1);
  });
  it('raises a conflict as one question for both requirements', async () => {
    await confirm('REQ-023', 'REQ-062'); const id = (await save(CLASH, { auto: true })).json.playground.cases[0].id;
    expect((await h.call('POST', url(`/cases/${id}/question`), { as: 'viewer', body: {} })).status).toBe(403);
    const r = await h.call('POST', url(`/cases/${id}/question`), { as: 'author', body: {} }); expect(r.status).toBe(201);
    const q = h.ctx.repo.node<{ question: string; addressedTo: string; blocking: boolean }>(pid, r.json.questionId)!; expect(q.data).toMatchObject({ addressedTo: 'Operations Lead', blocking: false }); expect(q.data.question).toContain('Which one applies?'); expect(q.humanEdited).toBe(true);
    expect(h.ctx.repo.edges(pid, { to: q.id, type: 'raises' }).map((e) => e.from).sort()).toEqual(['REQ-023', 'REQ-062']); expect((await h.call('POST', url(`/cases/${id}/question`), { as: 'author', body: {} })).status).toBe(409);
  });
  it('find trouble uses confirmed rules only', async () => {
    const run = async () => (await h.call('POST', url('/find-trouble'), { as: 'viewer', body: {} })).json as Trouble;
    await confirm('REQ-023'); const one = await run(); expect(one.conflicts).toEqual([]); expect(one.gaps.length).toBeGreaterThan(0);
    await patch(rule(await get(), 'REQ-062').id, { action: 'confirm' }); expect((await run()).conflicts.map((c) => c.requirements)).toEqual([['REQ-023', 'REQ-062']]);
  });
  it('goes away with the project', async () => {
    await confirm('REQ-023'); await save({}); h.ctx.repo.deleteProject(pid);
    for (const t of ['rules', 'cases', 'meta']) expect(h.ctx.db.prepare(`select count(*) as n from ruleplay_${t} where project_id = ?`).get(pid)).toEqual({ n: 0 });
  });
});

describe('the model', () => {
  it('is not offered while the provider is the offline one', async () => {
    expect((await h.call('GET', url('/model'), { as: 'viewer' })).json).toMatchObject({ available: false });
    expect((await h.call('POST', url('/draft'), { as: 'author', body: { by: 'model' } })).status).toBe(503);
  });
  it('keeps only rows it can prove against the documents', () => {
    const send = worthSending(HEFI).map((r) => ({ r, source: [] })); expect(send.length).toBeGreaterThan(10);
    const eff = { key: 'eff', label: 'Effective date', type: 'date-offset' as const, unit: null, reference: 'the date the file is processed', falseLabel: null, options: null };
    const row = (requirementId: string, value: number | string, field = 'eff') => ({ requirementId, scope: 'member' as const, outcome: 'reject' as const, when: [{ field, op: '>' as const, value }], note: null });
    const out = checkModelDraft(ModelDraft.parse({ fields: [eff], rules: [row('REQ-023', 90), row('REQ-023', 45), row('REQ-999', 90), row('REQ-023', 90, 'gone'), row('REQ-023', 'ninety')] }), send);
    expect(out.rules).toHaveLength(1); expect(out.dropped).toBe(4); expect(out.rules[0]).toMatchObject({ when: [{ field: 'eff', op: '>', value: 90 }], fields: [{ key: 'eff', scope: 'member' }] });
  });
  it('drafts proposals through a connected model, and leaves confirmed rules alone', async () => {
    const reply = { fields: [{ key: 'gap', label: 'Days ahead', type: 'date-offset', unit: null, reference: 'processing', falseLabel: null, options: null }], rules: ['REQ-023', 'REQ-061'].map((requirementId) => ({ requirementId, scope: 'member', outcome: 'review', when: [{ field: 'gap', op: '>', value: requirementId === 'REQ-023' ? 90 : 60 }], note: null })) };
    const stub = { id: 'claude', status: async () => ({ id: 'claude', label: 'Stub', configured: true, active: true, detail: '' }), complete: async (r: { schema: { parse(x: unknown): unknown } }) => ({ output: r.schema.parse(reply), model: 'stub' }) } as unknown as Provider;
    const g = await startHarness('ruleplay-model', []); const { register } = await import('../routes/ruleplay.ts'); const express = (await import('express')).default;
    try {
      const app = express(); app.use(express.json()); const user = { id: 'u', username: 'a', displayName: 'A', role: 'author' as const, createdAt: '' };
      const ctx = { ...h.ctx, requireRole: () => (_q: unknown, _s: unknown, next: () => void) => next(), user: () => user, ruleplayProviders: { claude: () => stub, openai: () => stub } };
      h.ctx.repo.setSetting('provider.active', 'claude'); await register(app, ctx as never); const s = app.listen(0, '127.0.0.1'); await new Promise((r) => s.once('listening', r)); const at = `http://127.0.0.1:${(s.address() as { port: number }).port}${url()}`;
      const p = (await draft()).playground; await patch(rule(p, 'REQ-023').id, { action: 'confirm' });
      expect(await (await fetch(`${at}/model`)).json()).toMatchObject({ available: true });
      const d = await (await fetch(`${at}/draft`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ by: 'model' }) })).json() as DraftResult; s.closeAllConnections(); s.close();
      expect(d).toMatchObject({ added: 1, kept: 1 }); expect(rule(d.playground, 'REQ-061')).toMatchObject({ origin: 'model', status: 'proposed', outcome: 'review' }); expect(rule(d.playground, 'REQ-023')).toMatchObject({ origin: 'rules', status: 'confirmed', outcome: 'reject' }); expect(rule(d.playground, 'REQ-030').origin).toBe('rules');
    } finally { h.ctx.repo.setSetting('provider.active', 'mock'); await g.close(); }
  });
});
