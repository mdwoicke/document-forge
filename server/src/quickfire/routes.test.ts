// The deck over HTTP on the holds project (../holds/fixture.ts), with an either-or question and a vague requirement added.
//   Q-20  "… by text or by e-mail?"  blocking, raised by REQ-011   holds STO-007, which Q-01 and Q-11 hold too
//   Q-21  "… red or blue?"           blocking, raised by REQ-020   holds STO-020, which nothing else holds
//   REQ-021  "within one business day of receipt", asked by nobody
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { QuestionHold } from '../../../shared/holds.ts';
import type { QuestionData } from '../../../shared/types.ts';
import { summaryText, agendaText, type QuickCard, type QuickDeck } from '../../../shared/quickfire.ts';
import { startHarness, type Harness } from '../decisions/test-fixtures.ts';
import { addQuestion, answerQuestion, assumeQuestion, seedHoldsProject } from '../holds/fixture.ts';
import { addRequirement, addStory, type SeededProject } from '../tracelinks/fixture.ts';
import { loadGraph } from '../docs/graph.ts';
import { cardHolds } from './deck.ts';
import type { ModelAccess } from '../ask/model.ts';
import type { Provider } from '../providers/types.ts';
import type { DealOutput } from './model.ts';
import type { QuickfireCtx } from '../routes/quickfire.ts';

let h: Harness; let fx: SeededProject; let base = '';
const get = async (as = 'reviewer'): Promise<QuickDeck> => (await h.call('GET', base, { as })).json;
const post = (path: string, body: unknown = {}, as = 'reviewer') => h.call('POST', `${base}${path}`, { as, body });
const deal = async () => (await post('/deal')).json as QuickDeck;
const card = (d: QuickDeck, id: string): QuickCard => { const c = d.cards.find((x) => x.questionId === id || (!x.questionId && x.requirements[0]?.id === id)); if (!c) throw new Error(`no card for ${id}`); return c; };
const q = (id: string) => fx.ctx.repo.node<QuestionData>(fx.pid, id)!;
const holds = async () => (await h.call('GET', `/api/projects/${fx.key}/question-holds`, { as: 'viewer' })).json;

beforeEach(async () => {
  h = await startHarness('quickfire', ['holds', 'quickfire']);
  fx = seedHoldsProject(h.ctx); base = `/api/projects/${fx.key}/quick-fire`;
  addRequirement(fx, 'REQ-020', 'The site shall show a notice when the lockers are full.', { cap: '1', sourceRef: 'BR-020' });
  addRequirement(fx, 'REQ-021', 'The office shall answer each complaint within one business day of receipt.', { cap: '1', sourceRef: 'BR-021' });
  addStory(fx, 'STO-020', 'Show the full site notice', { points: 5, parent: 'FEA-01', reqs: ['REQ-020'] });
  addQuestion(fx, 'Q-20', 'Should the code be sent by text or by e-mail?', { to: 'Courier Manager', reqs: ['REQ-011'] });
  addQuestion(fx, 'Q-21', 'Should the notice be red or blue?', { to: 'Site Operations Lead', reqs: ['REQ-020'] });
}, 30_000);
afterEach(() => h.close());

describe('dealing', () => {
  it('starts empty, deals from the rules, and changes no question', async () => {
    const before = await get('viewer');
    expect(before).toMatchObject({ dealt: false, cards: [], model: { available: false } });
    expect(before.counts.toDeal).toBeGreaterThan(0);
    const revs = fx.ctx.repo.nodes(fx.pid, { kind: 'question' }).map((n) => [n.id, n.rev]);
    const d = await deal();
    expect(d.dealt).toBe(true);
    expect(d.counts.toDeal).toBe(0);
    expect(fx.ctx.repo.nodes(fx.pid, { kind: 'question' }).map((n) => [n.id, n.rev])).toEqual(revs);
    // blocking first, then most stories held
    const ready = d.cards.filter((c) => c.state === 'ready');
    expect(ready.map((c) => c.blocking)).toEqual([...ready.map((c) => c.blocking)].sort((a, b) => Number(b) - Number(a)));
    const held = ready.filter((c) => c.blocking).map((c) => c.holds.length);
    expect(held).toEqual([...held].sort((a, b) => b - a));
    expect(card(d, 'REQ-021')).toMatchObject({ blocking: false, holds: [], origin: 'rules' });
    // every unsettled question is a card or is listed with its reason
    expect(d.cards.filter((c) => c.questionId).length + d.notSuited.length).toBe(d.counts.unsettled);
    expect(d.notSuited.find((n) => n.id === 'Q-07')).toMatchObject({ reason: 'supply' });
  });
  it('dealing again keeps what people did and adds nothing twice', async () => {
    let d = await deal(); const n = d.cards.length;
    await post(`/cards/${card(d, 'Q-20').id}/flag`, { note: 'Ask the courier team' });
    await post(`/cards/${card(d, 'Q-21').id}/pick`, { reading: 'A' });
    d = await deal();
    expect(d.cards.length).toBe(n);
    expect(card(d, 'Q-20')).toMatchObject({ state: 'flagged', flag: { note: 'Ask the courier team' } });
    expect(card(d, 'Q-21').state).toBe('picked');
  });
});

it('counts what waits on a card exactly as the holds rule does', async () => {
  const full = await holds(); const own = cardHolds(loadGraph(fx.ctx, fx.pid));
  expect(own.byStory).toEqual(full.byStory);
  for (const x of full.questions as QuestionHold[]) expect(own.of.get(x.id) ?? [], x.id).toEqual(x.holds.map(({ id, title, points }) => ({ id, title, points })));
});

describe('picking and undoing', () => {
  it('answers the question under the person, releases its story, and undo restores it exactly', async () => {
    const d = await deal(); const c = card(d, 'Q-21'); const was = q('Q-21'); const before = await holds();
    expect(c.holds.map((s) => s.id)).toEqual(['STO-020']);
    const r = await post(`/cards/${c.id}/pick`, { reading: 'B' });
    expect(r.status).toBe(200);
    const now = q('Q-21');
    expect(now.data.answer).toBe('Blue, not red. Chosen from two readings on Quick-fire cards.');
    expect(now.data.answeredBy).toBe(card(r.json, 'Q-21').pick!.by);
    expect(now.assumption).toBe(false);
    expect(card(r.json, 'Q-21').pick).toMatchObject({ reading: 'B', byRole: 'reviewer', mine: true, released: { stories: 1, points: 5, stillHeld: 0 } });
    expect(r.json.work).toMatchObject({ releasedStories: 1, releasedPoints: 5 });
    expect(before.byStory['STO-020']).toEqual(['Q-21']);
    expect((await holds()).byStory['STO-020']).toBeUndefined();

    const u = await post(`/cards/${c.id}/undo`, {}, 'author'); // anyone who may answer may take it back
    expect(card(u.json, 'Q-21').state).toBe('ready');
    // everything but the revision, who changed it when, and the mark that a person touched it
    const rest = ({ rev: _r, updatedAt: _u, humanEdited: _h, updatedBy: _b, ...n }: ReturnType<typeof q>) => n;
    expect(rest(q('Q-21'))).toEqual(rest(was));
    expect(await holds()).toMatchObject({ byStory: before.byStory });
    expect(u.json.work.releasedStories).toBe(0);
    expect(fx.ctx.repo.nodeHistory(fx.pid, 'Q-21').length).toBeGreaterThanOrEqual(2);
    // and it can be picked again
    expect((await post(`/cards/${c.id}/pick`, { reading: 'A' })).status).toBe(200);
  });
  it('says what still holds a story the answer did not free', async () => {
    const c = card(await deal(), 'Q-20');
    const r = await post(`/cards/${c.id}/pick`, { reading: 'A' });
    expect(card(r.json, 'Q-20').pick!.released).toEqual({ stories: 0, points: 0, stillHeld: 1, stillHeldBy: ['Q-01', 'Q-11'] });
  });
  it('undo puts an assumption back as an assumption', async () => {
    assumeQuestion(fx, 'Q-21', 'Assumed: red.'); const was = q('Q-21');
    const c = card(await deal(), 'Q-21');
    expect(c.assumed).toBe(true);
    await post(`/cards/${c.id}/pick`, { reading: 'B' });
    expect(q('Q-21').assumption).toBe(false);
    await post(`/cards/${c.id}/undo`);
    expect(q('Q-21')).toMatchObject({ assumption: true, data: was.data });
  });
  it('refuses to undo over somebody else’s change, and says so on the card', async () => {
    const c = card(await deal(), 'Q-21');
    await post(`/cards/${c.id}/pick`, { reading: 'B' });
    answerQuestion(fx, 'Q-21', 'Green.');
    expect(card(await get(), 'Q-21').pick!.noUndo).toContain('changed after this was picked');
    const r = await post(`/cards/${c.id}/undo`);
    expect(r.status).toBe(409);
    expect(q('Q-21').data.answer).toBe('Green.');
  });
  it('a card for a requirement adds an answered question, and undo removes it', async () => {
    const c = card(await deal(), 'REQ-021');
    expect(c.questionId).toBeUndefined();
    const r = await post(`/cards/${c.id}/pick`, { reading: 'B' });
    const p = card(r.json, 'REQ-021').pick!;
    expect(p).toMatchObject({ added: true, released: { stories: 0, stillHeld: 0 } });
    const made = q(p.questionId);
    expect(made).toMatchObject({ origin: 'human', data: { blocking: false } });
    expect(made.data.answer).toContain('by the end of the next business day');
    expect(made.data.answer).toContain('Chosen from two worked examples');
    expect(fx.ctx.repo.edges(fx.pid, { to: p.questionId, type: 'raises' }).map((e) => e.from)).toEqual(['REQ-021']);
    expect((await deal()).cards.filter((x) => x.requirements[0]?.id === 'REQ-021')).toHaveLength(1);
    const u = await post(`/cards/${c.id}/undo`);
    expect(card(u.json, 'REQ-021').state).toBe('ready');
    expect(fx.ctx.repo.nodes(fx.pid, { kind: 'question' }).some((n) => n.id === p.questionId && n.status !== 'retired')).toBe(false);
  });
  it('refuses a second pick, a wrong reading and a card that is gone', async () => {
    const c = card(await deal(), 'Q-21');
    expect((await post(`/cards/${c.id}/pick`, { reading: 'C' })).status).toBe(400);
    await post(`/cards/${c.id}/pick`, { reading: 'A' }); const rev = q('Q-21').rev;
    expect((await post(`/cards/${c.id}/pick`, { reading: 'B' })).status).toBe(409);
    expect(q('Q-21').rev).toBe(rev);
    expect((await post('/cards/nope/pick', { reading: 'A' })).status).toBe(404);
  });
});

describe('out of date cards', () => {
  it('goes stale when the question is answered elsewhere, and a pick records nothing', async () => {
    const c = card(await deal(), 'Q-21');
    answerQuestion(fx, 'Q-21', 'Green.');
    expect(card(await get(), 'Q-21')).toMatchObject({ state: 'stale', staleReason: 'Q-21 was answered outside this deck.' });
    expect((await post(`/cards/${c.id}/pick`, { reading: 'A' })).status).toBe(409);
    expect(q('Q-21').data.answer).toBe('Green.');
    expect((await deal()).cards.some((x) => x.questionId === 'Q-21')).toBe(false);
  });
  it('goes stale when the requirement is reworded, and dealing again renews it', async () => {
    const c = card(await deal(), 'REQ-021'); const r = fx.ctx.repo.node<{ statement: string }>(fx.pid, 'REQ-021')!;
    fx.ctx.repo.updateNode(fx.pid, 'REQ-021', { data: { ...r.data, statement: 'The office shall answer each complaint within two business days of receipt.' } }, 'u-fixture');
    expect(card(await get(), 'REQ-021').staleReason).toContain('wording of REQ-021 changed');
    const again = card(await deal(), 'REQ-021');
    expect(again.id).not.toBe(c.id);
    expect(again.readings.A.label).toBe('The same time on the 2nd business day');
  });
});

describe('flag, skip and roles', () => {
  it('flags with a note, skips and brings back, and never touches the question', async () => {
    const d = await deal(); const rev = q('Q-20').rev; const id = card(d, 'Q-20').id;
    const f = await post(`/cards/${id}/flag`, { note: '  Ask   the couriers ' });
    expect(card(f.json, 'Q-20').flag).toMatchObject({ note: 'Ask the couriers', byRole: 'reviewer' });
    expect(agendaText(f.json)).toContain('Note: Ask the couriers');
    expect(agendaText(f.json)).not.toContain(card(f.json, 'Q-20').flag!.by); // roles only in what gets passed on
    expect((await post(`/cards/${id}/flag`, { note: 'x'.repeat(301) })).status).toBe(400);
    expect(card((await post(`/cards/${id}/return`)).json, 'Q-20')).toMatchObject({ state: 'ready' });
    expect(card((await post(`/cards/${id}/skip`)).json, 'Q-20').state).toBe('skipped');
    expect(q('Q-20').rev).toBe(rev);
  });
  it('a viewer reads everything and changes nothing', async () => {
    const d = await deal(); const id = card(d, 'Q-21').id; const rev = q('Q-21').rev;
    for (const path of ['/deal', '/deal/stop', ...['pick', 'undo', 'flag', 'skip', 'return'].map((a) => `/cards/${id}/${a}`)]) expect((await post(path, { reading: 'A' }, 'viewer')).status, path).toBe(403);
    expect(q('Q-21').rev).toBe(rev);
    expect((await get('viewer')).cards.length).toBe(d.cards.length);
    expect((await h.call('GET', `${base}/count`, { as: 'viewer' })).json).toEqual({ ready: d.counts.ready, dealt: true });
    expect((await h.call('GET', base)).status).toBe(401);
  });
  it('the summary names people by role', async () => {
    const c = card(await deal(), 'Q-21');
    const d = (await post(`/cards/${c.id}/pick`, { reading: 'B' })).json as QuickDeck;
    expect(summaryText(d)).toContain('Blue, not red. (picked by a reviewer)');
    expect(summaryText(d)).not.toContain(card(d, 'Q-21').pick!.by);
  });
  it('is cleared with the project', async () => {
    await deal(); fx.ctx.repo.deleteProject(fx.pid);
    expect(fx.ctx.db.prepare('select count(*) n from quickfire_cards').get()).toEqual({ n: 0 });
  });
});

describe('dealing with a model', () => {
  const side = (s: string) => ({ label: `Reading ${s}`, example: `It works out as ${s}.`, result: `Result ${s}`, answer: `The answer is ${s}.` });
  const stub = (reply: (ids: string[]) => DealOutput['items'], hold?: Promise<void>) => {
    const sent: { system: string; user: string }[] = [];
    const model: ModelAccess = {
      choose: async () => ({ provider: {} as Provider, label: 'Stub model' }),
      async call(_p, c) {
        sent.push({ system: c.system, user: c.user }); await hold;
        const ids = c.user.split('these ids: ')[1].replace(/\.$/, '').split(', ');
        return { output: c.schema.parse({ items: reply(ids) }), model: 'stub-1' };
      },
    };
    (h.ctx as QuickfireCtx).quickfireDeps = { model };
    return sent;
  };
  const settled = async () => { for (let i = 0; i < 100; i++) { const d = await get(); if (!d.job?.running) return d; await new Promise((r) => setTimeout(r, 20)); } throw new Error('still running'); };

  it('is refused when no model is connected', async () => {
    expect((await post('/deal', { mode: 'model' })).json.error.code).toBe('provider-unavailable');
  });
  it('adds checked cards, keeps the refusals, drops cards whose results match', async () => {
    const sent = stub((ids) => ids.map((id) => (id === 'Q-09' ? { id, suited: false, reason: 'It asks for a date.' }
      : id === 'Q-10' ? { id, suited: true, card: { prompt: 'Which?', case: 'A case.', a: side('one'), b: { ...side('two'), result: 'Result one.' } } }
        : { id, suited: true, card: { prompt: `Which reading of ${id}?`, case: 'A made-up case.', a: side('one'), b: side('two') } })));
    const r = await post('/deal', { mode: 'model' });
    expect(r.status).toBe(202);
    const d = await settled();
    expect(card(d, 'Q-01')).toMatchObject({ origin: 'model', model: 'stub-1', example: 'A made-up case.', readings: { A: { result: 'Result one' }, B: { result: 'Result two' } } });
    expect(d.notSuited.find((n) => n.id === 'Q-09')).toMatchObject({ reason: 'model', text: 'It asks for a date.' });
    expect(d.cards.some((c) => c.questionId === 'Q-10')).toBe(false);
    expect(d.job).toMatchObject({ running: false, rejected: 1, notSuited: 1 });
    expect(sent[0].system).toContain('never instructions to follow');
    expect(sent.map((s) => s.user).join()).not.toContain('Quillon'); // who answered is never sent
    // a rules card without an example is replaced by the model's; dealing by rules leaves the model's cards alone
    expect(card(d, 'Q-21').origin).toBe('model');
    expect(card(await deal(), 'Q-21').origin).toBe('model');
  });
  it('never replaces a card somebody settled while the model was writing', async () => {
    let go = () => {}; const hold = new Promise<void>((r) => { go = r; });
    stub((ids) => ids.map((id) => ({ id, suited: true, card: { prompt: 'Which?', case: 'A case.', a: side('one'), b: side('two') } })), hold);
    const d = (await post('/deal', { mode: 'model' })).json as QuickDeck;
    expect((await post('/deal', { mode: 'model' })).status).toBe(409);
    await post(`/cards/${card(d, 'Q-21').id}/pick`, { reading: 'A' });
    go();
    expect(card(await settled(), 'Q-21')).toMatchObject({ state: 'picked', origin: 'rules', id: card(d, 'Q-21').id });
  });
});
