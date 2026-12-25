// Ask Forge over HTTP with fake datasets, recipes and a fake model: no real model or CLI is ever started.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startHarness, type Harness } from '../decisions/test-fixtures.ts';
import type { AskAnswer, AskEvent, AskTurn } from '../../../shared/ask.ts';
import type { Dataset, Recipe } from '../ask/types.ts';
import type { CompleteRequest, Provider } from '../providers/types.ts';
import type { StageStatus } from '../../../shared/types.ts';
import { STAGE_ORDER } from '../pipeline/common.ts';
import { makeModelAccess } from '../ask/model.ts';
import { standing } from '../ask/profile.ts';
import type { AskCtx, AskDeps } from './ask.ts';

let h: Harness;
let key = '';
let pid = '';
let seen: CompleteRequest<unknown>[] = [];
let calls: { id: string; params: unknown }[] = [];
type Reply = unknown | ((req: CompleteRequest<unknown>) => unknown | Promise<unknown>);
let plan: Reply; let write: Reply;
let configured = true; let statusCalls = 0;

const nulls = { q: null, ids: null, kind: null, status: null, groupBy: null, doc: null, since: null, limit: null };
const provider: Provider = {
  id: 'claude',
  async status() { statusCalls++; return { id: 'claude', label: 'Fake Claude', configured, model: 'fake', detail: '', active: false }; },
  async complete<T>(req: CompleteRequest<T>) {
    seen.push(req as CompleteRequest<unknown>);
    const r = req.task === 'ask-plan' ? plan : write;
    const out = typeof r === 'function' ? await (r as (q: unknown) => unknown)(req) : r;
    return { output: req.schema.parse(out), mode: 'live' as const, provider: 'claude', model: 'fake-model', inputTokens: 1, outputTokens: 1, cachedTokens: 0, durationMs: 1 };
  },
};
const ds = (id: string, over: Partial<Dataset> = {}): Dataset => ({
  id, title: `Title ${id}`, describe: `About ${id}.`,
  run: (_e, params) => { calls.push({ id, params }); return { label: `Label ${id}`, text: `Facts of ${id}: 3 items, REQ-001`, visuals: { none: undefined as never, main: { type: 'bars', title: `Chart ${id}`, data: [{ label: 'A', value: 3 }] } }, refs: [{ id: 'REQ-001', kind: 'requirement', title: 'First' }] }; }, ...over,
});
const datasets: Dataset[] = [
  ds('graph.counts'), ds('graph.items'), ds('search.everything'),
  ds('hidden', { available: () => false }), ds('brokenCheck', { available: () => { throw new Error('nope'); } }),
  ds('broken', { run: () => { throw new Error('boom'); } }), ds('huge', { run: () => ({ label: 'Huge', text: 'x'.repeat(20_000) }) }),
];
const recipe = (id: string, over: Partial<Recipe> = {}): Recipe => ({
  id, category: 'overview', label: `Chip ${id}`, question: `What about ${id}?`,
  run: async (env) => { const d = await env.data('graph.counts'); return { blocks: [{ type: 'text', md: `Recipe ${id}` }, d.visuals!.main], refs: d.refs, followUps: ['Next?'], sources: [d.label] }; }, ...over,
});
const recipes: Recipe[] = [
  recipe('t.one', { category: 'tests', starter: 5 }), ...[9, 8, 7, 6, 4, 1].map((n) => recipe(`o.${n}`, { starter: n })),
  recipe('plain'), recipe('off', { available: () => false }), recipe('fails', { run: () => { throw new Error('bad recipe'); } }),
];
const use = (over: Partial<AskDeps> = {}) => {
  const c = h.ctx as AskCtx;
  h.ctx.repo.setSetting('provider.active', 'claude');
  c.askDeps = { datasets, recipes, model: makeModelAccess(h.ctx, { claude: () => provider, openai: () => provider }), pingMs: 10_000, ...over };
};
const post = (body: unknown, as = 'viewer', signal?: AbortSignal) => fetch(`${h.base}/api/projects/${key}/ask`, { method: 'POST', signal, headers: { Origin: h.base, Cookie: h.jars[as] ?? '', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
async function ask(question: string, over: { suggestionId?: string; as?: string } = {}) {
  const res = await post({ question, suggestionId: over.suggestionId }, over.as);
  const raw = await res.text();
  expect(raw.endsWith('\n')).toBe(true);
  const events = raw.trimEnd().split('\n').map((l) => JSON.parse(l) as AskEvent);
  const last = events[events.length - 1];
  return { res, events, last, answer: last.type === 'answer' ? last.answer : (undefined as unknown as AskAnswer) };
}
const turns = async (as = 'viewer') => (await h.call('GET', `/api/projects/${key}/ask/thread`, { as })).json.turns as AskTurn[];
const audits = () => h.ctx.db.prepare("select user_name, detail, model from audit where action = 'ask.question' and project_id = ? order by rowid").all(pid) as { detail: string; model: string | null }[];
const gate = () => { let open = () => {}; const p = new Promise<void>((r) => { open = r; }); return { p, open }; };

beforeAll(async () => {
  h = await startHarness('ask', ['ask']);
  const p = await h.call('POST', '/api/projects', { as: 'admin', body: { name: 'Ask test' } });
  key = p.json.key; pid = p.json.id;
  await h.call('POST', `/api/projects/${key}/nodes`, { as: 'admin', body: { kind: 'requirement', title: 'First', data: { statement: 'First', type: 'functional', priority: 'must' } } });
}, 30_000);
afterAll(async () => { await h.close(); });
beforeEach(() => {
  seen = []; calls = []; configured = true; statusCalls = 0;
  plan = { intent: 'data', reply: null, picks: [{ id: 'graph.counts', ...nulls, status: 'draft', limit: 5 }] };
  write = { blocks: [{ type: 'text', md: 'There are 3 items, such as REQ-001.' }, { type: 'visual', dataset: 1, key: 'main' }], ids: ['REQ-001', 'REQ-404'], followUps: ['One?', 'Two?', 'Three?', 'Four?'] };
  h.ctx.db.exec('delete from ask_turns');
  h.ctx.db.exec("delete from audit where action = 'ask.question'");
  use();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('signing in, projects and suggestions', () => {
  it('every route needs a signed-in person; an unknown project is a 404', async () => {
    for (const [m, p] of [['GET', '/api/ask/projects'], ['GET', `/api/projects/${key}/ask/suggestions`], ['GET', `/api/projects/${key}/ask/thread`], ['DELETE', `/api/projects/${key}/ask/thread`], ['POST', `/api/projects/${key}/ask`]]) {
      expect((await h.call(m, p, m === 'POST' ? { body: { question: 'x' } } : {})).status, `${m} ${p}`).toBe(401);
    }
    expect((await h.call('POST', '/api/projects/NOPE/ask', { as: 'viewer', body: { question: 'x' } })).status).toBe(404);
  });

  it('lists projects with counts and where they stand', async () => {
    const list = (await h.call('GET', '/api/ask/projects', { as: 'viewer' })).json;
    expect(list.find((p: { key: string }) => p.key === key)).toMatchObject({ name: 'Ask test', docs: 0, items: 1, sample: false, standing: 'No source documents yet' });
    const dates = list.map((p: { updatedAt: string }) => p.updatedAt);
    expect(dates).toEqual([...dates].sort().reverse());
  });

  it('groups available questions in category order, picks six starters, and caches the model check', async () => {
    const get = () => h.call('GET', `/api/projects/${key}/ask/suggestions`, { as: 'viewer' });
    const s = (await get()).json;
    expect(s.starters.map((x: { id: string }) => x.id)).toEqual(['o.1', 'o.4', 't.one', 'o.6', 'o.7', 'o.8']);
    expect(s.groups.map((g: { category: string }) => g.category)).toEqual(['overview', 'tests']);
    expect(JSON.stringify(s)).not.toContain('"off"');
    expect(s.model).toEqual({ available: true, label: 'Fake Claude, fake' });
    await get();
    expect(statusCalls).toBe(1);
  });

  it('says when no model is connected', async () => {
    configured = false;
    const s = (await h.call('GET', `/api/projects/${key}/ask/suggestions`, { as: 'viewer' })).json;
    expect(s.model.available).toBe(false);
    expect(s.model.notice).toMatch(/ready-made questions still work/i);
  });

  it('refuses a bad body with a plain JSON error', async () => {
    for (const question of ['', '   ', undefined, 5, 'x'.repeat(1001)]) {
      const r = await h.call('POST', `/api/projects/${key}/ask`, { as: 'viewer', body: { question } });
      expect(r.status).toBe(400);
      expect(r.json.error.code).toBe('invalid');
    }
  });
});

describe('where a project stands', () => {
  it('counts only the stages that need an approval', () => {
    const st = (approved: number) => STAGE_ORDER.map((stage, i) => ({ stage, n: i + 1, label: stage, state: i < approved ? 'approved' : 'ready', counts: {} }) as StageStatus);
    expect(standing(st(6), 1)).toBe('6 of 7 stages approved, now at documents');
    expect(standing(st(7), 1)).toBe('All 7 approval stages approved');
    expect(standing(st(7), 0)).toBe('No source documents yet');
  });
});

describe('ready-made questions', () => {
  it('runs the recipe with no model call, and streams it', async () => {
    const { res, events, answer } = await ask('What about t.one?', { suggestionId: 't.one' });
    expect(res.headers.get('content-type')).toBe('application/x-ndjson; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(res.headers.get('x-accel-buffering')).toBe('no');
    expect(events.map((e) => e.type)).toEqual(['status', 'answer']);
    expect(answer).toMatchObject({ mode: 'instant', sources: ['Label graph.counts'], followUps: ['Next?'] });
    expect(answer.model).toBeUndefined();
    expect(seen).toHaveLength(0);
  });
  it('matches a typed question whatever its case and punctuation', async () => {
    expect((await ask('  what about T.ONE ')).answer.mode).toBe('instant');
  });
  it('an unknown or failing ready-made question is answered like a typed one', async () => {
    expect((await ask('Anything', { suggestionId: 'gone' })).answer.mode).toBe('model');
    expect((await ask('What about fails?', { suggestionId: 'fails' })).answer.mode).toBe('model');
  });
});

describe('typed questions', () => {
  it('plans, reads and writes, and checks what the model wrote', async () => {
    plan = { intent: 'data', reply: null, picks: [
      { id: 'made.up', ...nulls }, { id: 'graph.counts', ...nulls, status: 'draft', limit: 5 }, { id: 'graph.counts', ...nulls, status: 'draft', limit: 5 },
      { id: 'hidden', ...nulls }, { id: 'broken', ...nulls }, { id: 'graph.items', ...nulls, ids: ['REQ-001'] }] };
    write = { blocks: [{ type: 'text', md: 'There are 3 items, such as REQ-001 and REQ-404.' }, { type: 'visual', dataset: 2, key: 'main' }, { type: 'visual', dataset: 3, key: 'main' }, { type: 'visual', dataset: 1, key: 'bad' }], ids: ['REQ-404'], followUps: ['One?', 'Two?', 'Three?', 'Four?'] };
    const { events, answer } = await ask('How many drafts are there?');
    expect(events.filter((e) => e.type === 'status').map((e) => (e as { step: string }).step)).toEqual(['plan', 'read', 'write']);
    expect(calls).toEqual([{ id: 'graph.counts', params: { status: 'draft', limit: 5 } }, { id: 'graph.items', params: { ids: ['REQ-001'] } }]);
    expect(answer).toMatchObject({ mode: 'model', model: 'fake-model', sources: ['Label graph.counts', 'Label graph.items'], followUps: ['One?', 'Two?', 'Three?'] });
    // the failed dataset does not take a number: 2 is graph.items
    expect(answer.blocks.map((b) => (b.type === 'bars' ? b.title : b.type))).toEqual(['text', 'Chart graph.items']);
    expect(answer.refs.map((r) => r.id)).toEqual(['REQ-001']);
    const [p, w] = seen;
    expect([p.task, w.task, p.stage]).toEqual(['ask-plan', 'ask-answer', 'quality']);
    expect(p.user).toContain('graph.counts | Title graph.counts');
    expect(p.user).toContain('Project: Ask test');
    expect(p.user).not.toMatch(/hidden|brokenCheck/);
    expect(w.user).toContain('# Dataset 2: Label graph.items');
    expect(w.user).toContain('key "main": bar chart "Chart graph.items"');
    expect(w.user).toContain('"Title broken" could not be read');
    expect(p.system).not.toContain(key);
  });

  it('cuts long data and says so', async () => {
    plan = { intent: 'data', reply: null, picks: [{ id: 'huge', ...nulls }] };
    const { answer } = await ask('Everything?');
    expect(answer.notice).toMatch(/more to read/);
    expect(seen[1].user).toContain('first 16000 of 20000 characters');
  });

  it('searches when the plan names nothing usable', async () => {
    plan = { intent: 'data', reply: null, picks: [] };
    await ask('Where is SFTP mentioned?');
    expect(calls).toEqual([{ id: 'search.everything', params: { q: 'Where is SFTP mentioned?' } }]);
  });

  it('answers chat and unrelated questions with the short reply and no data', async () => {
    for (const intent of ['chat', 'unrelated']) {
      plan = { intent, reply: `Reply for ${intent}.`, picks: [] };
      const { answer } = await ask(`Something ${intent}`);
      expect(answer).toMatchObject({ mode: 'model', blocks: [{ type: 'text', md: `Reply for ${intent}.` }], sources: [] });
      expect(answer.followUps).toHaveLength(3);
    }
    expect(calls).toHaveLength(0);
    expect(seen).toHaveLength(2);
  });

  it('sends the earlier turns so a follow-up can be understood', async () => {
    await ask('How many drafts are there?');
    await ask('And the approved ones?');
    expect(seen[2].user).toContain('Person: How many drafts are there?');
    expect(seen[2].user).toContain('Answer: There are 3 items, such as REQ-001. / Chart graph.counts: A 3');
  });
});

describe('when no model can answer', () => {
  it('shows what a search finds and says why', async () => {
    configured = false;
    const { answer } = await ask('Tell me about files');
    expect(answer.mode).toBe('fallback');
    expect(answer.notice).toMatch(/No model is connected/);
    use({ recipes: [...recipes, recipe('late', { label: 'Files', question: 'Which files are late?' })] });
    expect((await ask('Tell me about files')).answer.followUps[0]).toBe('Which files are late?');
    calls.splice(1);
    expect(answer.blocks.map((b) => b.type)).toEqual(['text', 'bars']);
    expect(calls).toEqual([{ id: 'search.everything', params: { q: 'Tell me about files' } }]);
    expect(seen).toHaveLength(0);
  });
  it('still answers a greeting, and copes with no search dataset', async () => {
    configured = false;
    expect((await ask('Hello!')).answer.blocks).toHaveLength(1);
    use({ datasets: [] });
    expect((await ask('Tell me about files')).answer.blocks[0]).toMatchObject({ type: 'text', md: expect.stringMatching(/could not find anything/) });
  });
  it('falls back when the plan call fails, and shows the data already read when the write call fails', async () => {
    plan = () => { throw new Error('CLI gone'); };
    const a = (await ask('Tell me about files')).answer;
    expect(a).toMatchObject({ mode: 'fallback', sources: ['Label search.everything'] });
    expect(a.notice).toMatch(/could not be reached.*closest matches/);
    plan = { intent: 'data', reply: null, picks: [{ id: 'graph.items', ...nulls }] };
    write = () => { throw new Error('CLI gone'); };
    const b = (await ask('Tell me about files')).answer;
    expect(b).toMatchObject({ mode: 'fallback', sources: ['Label graph.items'] });
    expect(JSON.stringify(b)).not.toContain('CLI gone');
  });
  it('stops waiting for a model that never answers', async () => {
    use({ model: makeModelAccess(h.ctx, { claude: () => provider, openai: () => provider }, { timeoutMs: 50 }) });
    plan = () => new Promise(() => {});
    expect((await ask('Tell me about files')).answer.mode).toBe('fallback');
  });
  it('mock is never asked: the Claude provider is used instead, and an unconfigured endpoint is passed over', async () => {
    const off: Provider = { ...provider, id: 'openai-compatible', status: async () => ({ id: 'openai-compatible', label: 'x', configured: false, detail: '', active: true }) };
    h.ctx.repo.setSetting('provider.active', 'openai-compatible');
    try {
      expect((await makeModelAccess(h.ctx, { claude: () => provider, openai: () => off }).choose()).provider?.id).toBe('claude');
      const on: Provider = { ...off, status: async () => ({ id: 'openai-compatible', label: 'x', configured: true, detail: '', active: true }) };
      expect((await makeModelAccess(h.ctx, { claude: () => provider, openai: () => on }).choose()).provider?.id).toBe('openai-compatible');
    } finally { h.ctx.repo.setSetting('provider.active', 'mock'); }
    // offline replay means no model at all
    expect((await makeModelAccess(h.ctx, { claude: () => provider, openai: () => off }).choose()).provider).toBeUndefined();
  });
});

describe('streaming, limits and stopping', () => {
  it('pings while it works', async () => {
    use({ pingMs: 15 });
    plan = async () => { await new Promise((r) => setTimeout(r, 120)); return { intent: 'chat', reply: 'Hi.', picks: [] }; };
    const { events } = await ask('Hi there you');
    expect(events.filter((e) => e.type === 'ping').length).toBeGreaterThan(1);
    expect(events.filter((e) => e.type === 'answer' || e.type === 'error')).toHaveLength(1);
    expect(events[events.length - 1].type).toBe('answer');
  });

  it('one answer per person and two on the server; ready-made questions still answer when the model is busy', async () => {
    const g = gate();
    plan = async () => { await g.p; return { intent: 'chat', reply: 'Hi.', picks: [] }; };
    const one = ask('Slow one', { as: 'viewer' });
    const two = ask('Slow two', { as: 'author' });
    await vi.waitFor(() => expect(seen).toHaveLength(2));
    const again = await h.call('POST', `/api/projects/${key}/ask`, { as: 'viewer', body: { question: 'Another' } });
    expect([again.status, again.json.error.code]).toEqual([409, 'conflict']);
    expect(again.json.error.message).toMatch(/still working on your last question/);
    const third = await h.call('POST', `/api/projects/${key}/ask`, { as: 'reviewer', body: { question: 'Another' } });
    expect(third.status).toBe(409);
    expect(third.json.error.message).toMatch(/Two other questions/);
    expect((await ask('What about plain?', { suggestionId: 'plain', as: 'reviewer' })).answer.mode).toBe('instant');
    // a ready-made question that fails has no room to turn to the model
    expect((await ask('What about fails?', { suggestionId: 'fails', as: 'reviewer' })).last).toMatchObject({ type: 'error', message: expect.stringMatching(/Two other questions/) });
    g.open();
    await Promise.all([one, two]);
    expect((await ask('Another', { as: 'reviewer' })).answer.mode).toBe('model');
  });

  it('closing the connection stops the model call, saves nothing and frees the place', async () => {
    let signal: AbortSignal | undefined;
    plan = (req: CompleteRequest<unknown>) => { signal = req.signal; return new Promise(() => {}); };
    const stop = new AbortController();
    const res = await post({ question: 'Never mind' }, 'viewer', stop.signal);
    await vi.waitFor(() => expect(signal).toBeDefined());
    expect(signal!.aborted).toBe(false);
    stop.abort();
    await res.text().catch(() => undefined);
    await vi.waitFor(() => expect(signal!.aborted).toBe(true));
    plan = { intent: 'chat', reply: 'Hi.', picks: [] };
    await vi.waitFor(async () => { const r = await post({ question: 'Again' }); await r.text(); expect(r.status).toBe(200); });
    expect((await turns()).filter((t) => t.text === 'Never mind')).toHaveLength(0);
    expect(audits().some((a) => a.detail.includes('Never mind'))).toBe(false);
  });

  it('a failure inside the stream becomes one error line and saves nothing', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    use({ model: { choose: async () => { throw new Error('secret detail'); }, call: async () => { throw new Error('no'); } } });
    const { last, events } = await ask('Tell me about files');
    expect(events).toHaveLength(1);
    expect(last).toMatchObject({ type: 'error', message: expect.stringMatching(/Ask again/) });
    expect(JSON.stringify(last)).not.toContain('secret detail');
    expect(await turns()).toHaveLength(0);
    err.mockRestore();
  });
});

describe('the conversation', () => {
  it('is saved per person, audited, trimmed to 60 turns and cleared', async () => {
    const { last } = await ask('How many drafts are there?');
    if (last.type !== 'answer') throw new Error('answer expected');
    expect(await turns()).toEqual([last.userTurn, last.assistantTurn]);
    expect(await turns('author')).toEqual([]);
    expect(audits()).toEqual([expect.objectContaining({ model: 'fake-model', detail: 'Asked a question in Ask Forge. Answered by a model (fake-model) from 1 source.' })]);
    for (let i = 0; i < 31; i++) await ask('What about plain?', { suggestionId: 'plain' });
    const kept = await turns();
    expect(kept).toHaveLength(60);
    expect(kept[0].role).toBe('user');
    expect(kept.some((t) => t.text === 'How many drafts are there?')).toBe(false);
    expect((await h.call('DELETE', `/api/projects/${key}/ask/thread`, { as: 'viewer' })).json).toEqual({ projectKey: key, turns: [] });
    expect(await turns()).toEqual([]);
  });

  it('goes when its project is deleted, and other projects keep theirs', async () => {
    await ask('What about plain?', { suggestionId: 'plain' });
    const p = (await h.call('POST', '/api/projects', { as: 'admin', body: { name: 'Goes away' } })).json;
    const r = await h.call('POST', `/api/projects/${p.key}/ask`, { as: 'viewer', body: { question: 'x', suggestionId: 'plain' } }).catch(() => undefined);
    expect(r).toBeUndefined(); // two JSON lines are not one JSON body
    const count = () => (h.ctx.db.prepare('select count(*) as n from ask_turns where project_id = ?').get(p.id) as { n: number }).n;
    expect(count()).toBe(2);
    expect((await h.call('DELETE', `/api/projects/${p.key}`, { as: 'admin' })).status).toBe(200);
    expect(count()).toBe(0);
    expect(await turns()).toHaveLength(2);
  });
});
