// Share packs on the small hand-made eligibility graph: what is offered to whom, what each pack contains, that a
// saved pack keeps its items after the graph changes, wording edits (and what cannot be edited), the email text and
// the .eml draft. No model calls.
import { describe, it, expect } from 'vitest';
import { eligibilityFixture, PROJECT_ID } from '../docs/fixture.ts';
import { loadGraph } from '../docs/graph.ts';
import type { QuestionData } from '../../../shared/types.ts';
import type { PackModel, SharePack } from '../../../shared/share.ts';
import { ensureDraftTable } from '../graph/assume.ts';
import { packOffers } from './offers.ts';
import { applyEdits, buildPack, packModel, candidates, ShareError } from './build.ts';
import { createPack, getPack, listPacks, setPackStatus, deletePack, updatePack } from './store.ts';
import { packEmail, packEml } from './email.ts';
import { pairRef } from './decisions.ts';

const NOW = '2027-01-10T09:00:00.000Z';
const fresh = () => {
  const f = eligibilityFixture();
  return { ...f, g: () => loadGraph(f.ctx, PROJECT_ID) };
};
const build = (g: ReturnType<typeof loadGraph>, kind: SharePack['kind'], audienceKey: string, extra: Partial<Parameters<typeof buildPack>[1]> = {}) =>
  buildPack(g, { kind, audienceKey, ref: 'ELIG-PK-001', projectName: 'Eligibility File Intake', projectId: PROJECT_ID, date: NOW, replyBy: '2027-01-20', ...extra });
const textOf = (m: PackModel) => JSON.stringify(m);
/** Everything a reader sees: the opening and the text of every block. */
const visible = (m: PackModel) => JSON.stringify([m.pack, m.title, m.blocks.map((b) => (b.t === 'table' ? [b.columns, b.rows.map((r) => r.cells)] : b.t === 'list' ? b.items.map((i) => i.text) : 'text' in b ? b.text : ''))]);
const tables = (m: PackModel) => m.blocks.filter((b) => b.t === 'table');
const replyTables = (m: PackModel) => tables(m).filter((b) => b.t === 'table' && b.reply);
/** Words a stakeholder should never see in a pack. */
const JARGON = /\b(node|graph|stage|gate|heuristic|stale)\b/i;

function acceptWithValue(f: ReturnType<typeof fresh>, id: string, value: string) {
  const q = f.repo.node<QuestionData>(PROJECT_ID, id)!;
  f.repo.updateNode<QuestionData>(PROJECT_ID, id, { data: { ...q.data, answer: `Accepted as a working assumption; still to be confirmed with the ${q.data.addressedTo}. ${value}`, answeredBy: 'Pat Example', answeredAt: NOW }, assumption: true }, 'Pat Example', { human: true });
}

describe('offers', () => {
  it('lists every kind, with only the audiences that have something to ask', () => {
    const f = fresh();
    const offers = packOffers(f.g());
    expect(offers.map((o) => o.kind)).toEqual(['combined', 'questions', 'assumptions', 'decisions', 'wording', 'partner']);
    const q = offers.find((o) => o.kind === 'questions')!;
    // Q-04 is answered: the Integration Platform Lead has nothing to answer
    expect(q.audiences.map((a) => a.label)).toEqual(['Enrollment Operations Lead', 'Information Security Officer']);
    expect(q.audiences[0]).toMatchObject({ key: 'role:enrollment-operations-lead', kind: 'role', items: 2, blocking: 1 });
    expect(offers.find((o) => o.kind === 'assumptions')!.audiences).toEqual([]);
    expect(offers.find((o) => o.kind === 'decisions')!.audiences).toEqual([{ key: 'author', label: 'Requirements author', kind: 'author', items: 2, blocking: 1 }]);
    expect(offers.find((o) => o.kind === 'wording')!.audiences).toEqual([{ key: 'author', label: 'Requirements author', kind: 'author', items: 1, blocking: 0 }]);
    const partner = offers.find((o) => o.kind === 'partner')!;
    expect(partner.audiences.length).toBeGreaterThan(0);
    expect(partner.audiences.every((a) => a.kind === 'party' && a.key.startsWith('party:'))).toBe(true);
  });

  it('moves a question accepted with a stated value to the assumptions pack, and keeps one accepted with nothing stated as a question', () => {
    const f = fresh();
    acceptWithValue(f, 'Q-01', 'Files with more than 5% failed records are rejected.');
    const q2 = f.repo.node<QuestionData>(PROJECT_ID, 'Q-02')!;
    f.repo.updateNode<QuestionData>(PROJECT_ID, 'Q-02', { data: { ...q2.data, answer: 'Accepted as a working assumption at the quality gate; still to be confirmed.' }, assumption: true }, 'x');
    const g = f.g();
    expect(candidates(g, 'questions').find((c) => c.label === 'Enrollment Operations Lead')!.items.map((i) => i.ref)).toEqual(['Q-02']);
    const a = candidates(g, 'assumptions');
    expect(a.map((c) => [c.label, c.items.map((i) => i.ref)])).toEqual([['Enrollment Operations Lead', ['Q-01']]]);
  });
});

describe('pack builders', () => {
  it('questions: one row per question with ref, blocking mark, plain question, why, requirements and an empty answer box', () => {
    const f = fresh();
    const { model, items, audienceLabel } = build(f.g(), 'questions', 'role:enrollment-operations-lead');
    expect(audienceLabel).toBe('Enrollment Operations Lead');
    expect(items.map((i) => [i.ref, i.itemKind, i.nodeIds, i.revs.length])).toEqual([['Q-01', 'question', ['Q-01'], 1], ['Q-02', 'question', ['Q-02'], 1]]);
    expect(model.type).toBe('share-pack');
    expect(model.pack).toMatchObject({ ref: 'ELIG-PK-001', kind: 'questions', preparedFor: 'Enrollment Operations Lead', replyBy: '2027-01-20', date: '2027-01-10' });
    expect(model.pack.howToReply.length).toBeGreaterThanOrEqual(3);
    expect(model.pack.howToReply.length).toBeLessThanOrEqual(4);
    const [t] = replyTables(model);
    if (t.t !== 'table') throw new Error('no table');
    expect(t.reply).toEqual({ refColumn: 0, answerColumns: [4] });
    expect(t.rows.map((r) => r.cells[0])).toEqual(['Q-01', 'Q-02']);
    expect(t.rows[0].cells[1]).toBe('Yes');
    expect(t.rows[0].cells[2]).toMatch(/set share of its records fail validation\? Why it matters:/);
    expect(t.rows[0].cells[3]).toMatch(/^REQ-008.*: The intake service shall write rejected records/);
    expect(t.rows.every((r) => r.cells[4] === '' && !r.refs && !r.assumption)).toBe(true);
    const last = model.blocks.slice(-2);
    expect(last[0]).toMatchObject({ t: 'h', text: 'What happens next' });
    expect(visible(model)).not.toMatch(JARGON);
  });

  it('assumptions: the recorded assumption, what it affects, Confirm or Correct, and a correction box', () => {
    const f = fresh();
    acceptWithValue(f, 'Q-01', 'Files with more than 5% failed records are rejected.');
    const { model, items } = build(f.g(), 'assumptions', 'role:enrollment-operations-lead');
    expect(items.map((i) => [i.ref, i.itemKind])).toEqual([['Q-01', 'assumption']]);
    const [t] = replyTables(model);
    if (t.t !== 'table') throw new Error('no table');
    expect(t.reply).toEqual({ refColumn: 0, answerColumns: [5], choiceColumn: 4, choices: ['Confirm', 'Correct'] });
    expect(t.rows[0].cells[2]).toBe('Files with more than 5% failed records are rejected.');
    expect(t.rows[0].cells[3]).toMatch(/Requirements affected: REQ-008/);
    // the person who accepted it is never named
    expect(textOf(model)).not.toMatch(/Pat Example/);
  });

  it('decisions: the two statements as options A and B with where each comes from, tick A, B or Neither', () => {
    const f = fresh();
    const { model, items } = build(f.g(), 'decisions', 'author');
    expect(items.map((i) => [i.ref, i.nodeIds])).toEqual([['REQ-004/REQ-005', ['REQ-004', 'REQ-005']], ['REQ-008/REQ-011', ['REQ-008', 'REQ-011']]]);
    expect(items[0].options!.map((o) => o.label)).toEqual(['A', 'B']);
    expect(items[0].revs).toHaveLength(2);
    const [t] = replyTables(model);
    if (t.t !== 'table') throw new Error('no table');
    expect(t.reply).toMatchObject({ refColumn: 0, choiceColumn: 4, choices: ['A', 'B', 'Neither'], answerColumns: [5] });
    expect(t.rows[0].cells[2]).toMatch(/^REQ-004.*: The intake service shall reject a member record whose date of birth/);
    expect(t.rows[0].cells[1]).toMatch(/say different things/);
    expect(t.rows[1].cells[1]).toMatch(/appear to say the same thing/);
    expect(pairRef('REQ-011', 'REQ-008')).toBe('REQ-008/REQ-011');
  });

  it('combined: one role gets its questions, assumptions and decisions in one pack, each in its own reply table', () => {
    const f = fresh();
    f.repo.addEdge(PROJECT_ID, 'REQ-004', 'Q-02', 'raises');
    acceptWithValue(f, 'Q-01', 'Reject the file when more than 5% of records fail.');
    const offer = packOffers(f.g()).find((o) => o.kind === 'combined')!;
    // only roles: the author's decisions and wording, and parties, stay in their own packs
    expect(offer.audiences.every((a) => a.kind === 'role')).toBe(true);
    const eol = offer.audiences.find((a) => a.key === 'role:enrollment-operations-lead')!;
    expect(eol.sections).toEqual({ questions: 1, assumptions: 1, decisions: 1 });
    const { model, items } = build(f.g(), 'combined', 'role:enrollment-operations-lead');
    expect(items.map((i) => [i.ref, i.itemKind])).toEqual([['Q-01', 'assumption'], ['Q-02', 'question'], ['REQ-004/REQ-005', 'decision']]);
    expect(replyTables(model).map((b) => b.id)).toEqual(['share-pack:table:questions', 'share-pack:table:assumptions', 'share-pack:table:decisions']);
    expect(model.pack.title).toBe('Everything we need from the Enrollment Operations Lead');
    expect(model.pack.figures?.map((x) => x.label)).toEqual(['Questions', 'Assumptions', 'Decisions', 'Blocking']);
    // the same rows, in the same words, as the single-kind packs
    const single = build(f.g(), 'questions', 'role:enrollment-operations-lead').model;
    const row = (m: PackModel, id: string) => (m.blocks.find((b) => b.id === id) as Extract<PackModel['blocks'][number], { t: 'table' }>).rows.map((r) => r.cells);
    expect(row(model, 'share-pack:table:questions')).toEqual(row(single, 'share-pack:table:questions'));
    expect(visible(model)).not.toMatch(JARGON);
  });

  it('offers say which items are already in a pack not yet closed', () => {
    const f = fresh();
    const g = f.g();
    const { items } = build(g, 'questions', 'role:enrollment-operations-lead');
    const pack = createPack(f.ctx, { projectId: PROJECT_ID, kind: 'questions', audienceKey: 'role:enrollment-operations-lead', audienceLabel: 'Enrollment Operations Lead', title: 't', items, createdBy: 'Test' });
    const aud = packOffers(g, listPacks(f.ctx, PROJECT_ID)).find((o) => o.kind === 'combined')!.audiences.find((a) => a.key === 'role:enrollment-operations-lead')!;
    expect(aud.alreadyOut).toEqual(items.map((i) => ({ ref: i.ref, packId: pack.id })));
    setPackStatus(f.ctx, PROJECT_ID, pack.id, 'closed');
    const after = packOffers(g, listPacks(f.ctx, PROJECT_ID)).find((o) => o.kind === 'combined')!.audiences.find((a) => a.key === 'role:enrollment-operations-lead')!;
    expect(after.alreadyOut).toBeUndefined();
  });

  it('decisions go to the role that owns the question both sides raised', () => {
    const f = fresh();
    f.repo.addEdge(PROJECT_ID, 'REQ-004', 'Q-02', 'raises');
    const c = candidates(f.g(), 'decisions');
    expect(c.map((x) => [x.label, x.items.map((i) => i.ref)])).toEqual([['Enrollment Operations Lead', ['REQ-004/REQ-005']], ['Requirements author', ['REQ-008/REQ-011']]]);
  });

  it('wording: current wording, proposed wording, Accept or Correct, for the author', () => {
    const f = fresh();
    const { model, items } = build(f.g(), 'wording', 'author');
    expect(items.map((i) => [i.ref, i.itemKind, i.prompt])).toEqual([['REQ-005', 'wording', 'State the plan types the rule applies to.']]);
    expect(model.pack.preparedFor).toBe('Requirements author');
    const [t] = replyTables(model);
    if (t.t !== 'table') throw new Error('no table');
    expect(t.reply).toMatchObject({ choices: ['Accept', 'Correct'], choiceColumn: 4, answerColumns: [5] });
    expect(t.rows[0].cells[1]).toMatch(/where appropriate/);
  });

  it('partner: the interfaces with one party, what we assume about each, and the questions for them', () => {
    const f = fresh();
    const g = f.g();
    const party = candidates(g, 'partner').find((c) => c.items.some((i) => i.ref === 'IF-02'))!;
    const { model, items } = build(g, 'partner', party.key);
    expect(items.filter((i) => i.itemKind === 'assumption').map((i) => i.ref)).toEqual(['IF-01', 'IF-02']);
    const reply = replyTables(model);
    expect(reply.length).toBeGreaterThanOrEqual(1);
    const assumed = reply[0];
    if (assumed.t !== 'table') throw new Error('no table');
    expect(assumed.reply).toMatchObject({ refColumn: 0, choices: ['Confirm', 'Correct'] });
    // IF-02 is not described in the source documents
    expect(assumed.rows.find((r) => r.cells[0] === 'IF-02')!.cells[2]).toMatch(/do not describe this exchange/);
    const info = tables(model).find((b) => !(b.t === 'table' && b.reply));
    if (!info || info.t !== 'table') throw new Error('no interfaces table');
    expect(info.columns).toEqual(['Ref', 'Interface', 'Direction', 'What is exchanged', 'How and when', 'Change in this project']);
    // REQ-001 derives IF-01 and raises nothing; REQ-002 derives IF-02 and raises the answered Q-04: no questions
    expect(items.some((i) => i.itemKind === 'question')).toBe(false);
  });

  it('refuses an audience with nothing to ask and refs not on offer', () => {
    const f = fresh();
    expect(() => build(f.g(), 'assumptions', 'role:enrollment-operations-lead')).toThrow(ShareError);
    expect(() => build(f.g(), 'questions', 'role:enrollment-operations-lead', { refs: ['Q-03'] })).toThrow(/not on offer/);
    expect(build(f.g(), 'questions', 'role:enrollment-operations-lead', { refs: ['q-02'] }).items.map((i) => i.ref)).toEqual(['Q-02']);
  });

  it('gives the same block ids for the same inputs', () => {
    const f = fresh();
    const a = build(f.g(), 'questions', 'role:enrollment-operations-lead').model.blocks.map((b) => b.id);
    const b = build(f.g(), 'questions', 'role:enrollment-operations-lead').model.blocks.map((b) => b.id);
    expect(a).toEqual(b);
    expect(a).toEqual(['share-pack:h:intro', 'share-pack:p:intro', 'share-pack:table:questions', 'share-pack:h:next', 'share-pack:p:next']);
  });

  it('never includes a model-drafted suggestion', () => {
    const f = fresh();
    ensureDraftTable(f.ctx);
    f.ctx.db.prepare(`insert into question_drafts values (?, 'Q-01', 1, 'DRAFT-MARKER-ZZ9 hold for 4 hours', 'DRAFT-BASIS-ZZ9', '[]', 'claude', 'stub', ?, 'Test admin')`).run(PROJECT_ID, NOW);
    f.ctx.db.prepare(`insert into question_drafts values (?, 'Q-02', 1, 'DRAFT-MARKER-ZZ9 all plans', 'DRAFT-BASIS-ZZ9', '[]', 'claude', 'stub', ?, 'Test admin')`).run(PROJECT_ID, NOW);
    // Q-01 has both a recorded assumption and a draft: only the recorded one goes out
    acceptWithValue(f, 'Q-01', 'RECORDED-VALUE-ZZ9');
    f.repo.addEdge(PROJECT_ID, 'REQ-001', 'Q-02', 'raises');
    const g = f.g();
    expect(candidates(g, 'assumptions').map((c) => c.items.map((i) => i.ref))).toEqual([['Q-01']]);
    expect(candidates(g, 'partner').some((c) => c.items.some((i) => i.ref === 'Q-02'))).toBe(true);
    let seenRecorded = false;
    for (const kind of ['questions', 'assumptions', 'decisions', 'wording', 'partner'] as const) {
      for (const c of candidates(g, kind)) {
        const { model, items } = build(g, kind, c.key);
        const pack = { id: 'ELIG-PK-001', projectId: PROJECT_ID, kind, audienceKey: c.key, audienceLabel: c.label, title: model.pack.title, items, createdAt: NOW, createdBy: 'x', status: 'prepared' } as SharePack;
        const mail = packEmail(pack, model);
        const eml = packEml(mail, Buffer.from('docx bytes')).toString('utf8');
        for (const s of [textOf(model), JSON.stringify(items), JSON.stringify(mail), eml, Buffer.from(eml.split('base64\r\n\r\n')[1] ?? '', 'base64').toString('utf8')]) expect(s).not.toMatch(/DRAFT-(MARKER|BASIS)-ZZ9/);
        if (textOf(model).includes('RECORDED-VALUE-ZZ9')) seenRecorded = true;
      }
    }
    expect(seenRecorded).toBe(true);
  });
});

describe('store', () => {
  it('numbers packs per project and never reuses a deleted number', () => {
    const f = fresh();
    const g = f.g();
    const mk = () => {
      const b = build(g, 'questions', 'role:enrollment-operations-lead');
      return createPack(f.ctx, { projectId: PROJECT_ID, kind: 'questions', audienceKey: 'role:enrollment-operations-lead', audienceLabel: b.audienceLabel, title: b.model.pack.title, items: b.items, createdBy: 'Test admin' });
    };
    expect(mk().id).toBe('ELIG-PK-001');
    expect(mk().id).toBe('ELIG-PK-002');
    expect(deletePack(f.ctx, PROJECT_ID, 'elig-pk-002')).toBe(true);
    expect(mk().id).toBe('ELIG-PK-003');
    expect(listPacks(f.ctx, PROJECT_ID).map((p) => p.id)).toEqual(['ELIG-PK-003', 'ELIG-PK-001']);
    expect(getPack(f.ctx, PROJECT_ID, 'ELIG-PK-001')!.status).toBe('prepared');
    expect(setPackStatus(f.ctx, PROJECT_ID, 'ELIG-PK-001', 'closed')!.status).toBe('closed');
    expect(getPack(f.ctx, 'other', 'ELIG-PK-001')).toBeUndefined();
    expect(updatePack(f.ctx, PROJECT_ID, 'ELIG-PK-001', { replyBy: '2027-02-01', edits: { blocks: { 'share-pack:p:intro': 'Hi.' } }, by: 'Test admin' })).toMatchObject({ replyBy: '2027-02-01', edits: { blocks: { 'share-pack:p:intro': 'Hi.' } }, editedBy: 'Test admin' });
    expect(updatePack(f.ctx, PROJECT_ID, 'ELIG-PK-001', { edits: {} })!.edits).toBeUndefined();
  });

  it('keeps a saved pack the same after a question in it is answered', () => {
    const f = fresh();
    const b = build(f.g(), 'questions', 'role:enrollment-operations-lead');
    const pack = createPack(f.ctx, { projectId: PROJECT_ID, kind: 'questions', audienceKey: 'role:enrollment-operations-lead', audienceLabel: b.audienceLabel, title: b.model.pack.title, items: b.items, createdBy: 'Test admin' });
    const before = JSON.stringify(pack.items);
    const q = f.repo.node<QuestionData>(PROJECT_ID, 'Q-01')!;
    f.repo.updateNode<QuestionData>(PROJECT_ID, 'Q-01', { data: { ...q.data, answer: 'Reject above 5%.', answeredBy: 'Test admin', answeredAt: NOW } }, 'Test admin', { human: true });
    const g = f.g();
    // no longer on offer, but the saved pack still carries and shows it
    expect(candidates(g, 'questions').find((c) => c.label === 'Enrollment Operations Lead')!.items.map((i) => i.ref)).toEqual(['Q-02']);
    const saved = getPack(f.ctx, PROJECT_ID, pack.id)!;
    expect(JSON.stringify(saved.items)).toBe(before);
    const model = packModel(g, saved, 'Eligibility File Intake');
    const [t] = replyTables(model);
    if (t.t !== 'table') throw new Error('no table');
    expect(t.rows.map((r) => r.cells[0])).toEqual(['Q-01', 'Q-02']);
    // a removed item is shown from its snapshot
    f.repo.deleteNode(PROJECT_ID, 'Q-02');
    const m2 = packModel(f.g(), saved, 'Eligibility File Intake');
    const t2 = replyTables(m2)[0];
    if (t2.t !== 'table') throw new Error('no table');
    expect(t2.rows[1].cells[0]).toBe('Q-02');
    expect(t2.rows[1].cells[2]).toBe(saved.items[1].prompt);
  });
});

describe('edits', () => {
  const base = () => build(fresh().g(), 'questions', 'role:enrollment-operations-lead').model;

  it('applies header, block and cell edits and refuses protected cells and stale keys', () => {
    const m = base();
    const { model, ignored } = applyEdits(m, {
      header: { title: 'Two questions for you', ask: 'Please answer these two.', note: 'Thanks.' },
      blocks: { 'share-pack:p:intro': 'Two short questions.', 'share-pack:p:gone': 'x', 'share-pack:table:questions': 'not text' },
      cells: {
        'share-pack:table:questions:Q-01:2': 'Reworded question.',
        'share-pack:table:questions:Q-01:0': 'Q-99',
        'share-pack:table:questions:Q-01:4': 'pre-filled answer',
        'share-pack:table:questions:Q-77:2': 'no such row',
        'share-pack:table:questions:Q-01:9': 'no such column',
        'share-pack:table:gone:Q-01:2': 'no such table',
      },
    });
    expect(model.pack).toMatchObject({ title: 'Two questions for you', ask: 'Please answer these two.', note: 'Thanks.' });
    expect(model.title).toBe('Two questions for you');
    expect(model.blocks.find((b) => b.id === 'share-pack:p:intro')).toMatchObject({ text: 'Two short questions.' });
    const t = model.blocks.find((b) => b.id === 'share-pack:table:questions');
    if (!t || t.t !== 'table') throw new Error('no table');
    expect(t.rows[0].cells[2]).toBe('Reworded question.');
    expect(t.rows[0].cells[0]).toBe('Q-01');
    expect(t.rows[0].cells[4]).toBe('');
    expect(ignored.sort()).toEqual([
      'share-pack:p:gone', 'share-pack:table:gone:Q-01:2', 'share-pack:table:questions',
      'share-pack:table:questions:Q-01:0', 'share-pack:table:questions:Q-01:4', 'share-pack:table:questions:Q-01:9', 'share-pack:table:questions:Q-77:2',
    ].sort());
    // the generated model is untouched
    expect(m.pack.title).not.toBe('Two questions for you');
  });

  it('refuses the choice column of a tick table', () => {
    const f = fresh();
    const m = build(f.g(), 'decisions', 'author').model;
    const { ignored } = applyEdits(m, { cells: { 'share-pack:table:decisions:REQ-004/REQ-005:4': 'A', 'share-pack:table:decisions:REQ-004/REQ-005:1': 'Which?' } });
    expect(ignored).toEqual(['share-pack:table:decisions:REQ-004/REQ-005:4']);
  });

  it('an empty edit set gives the generated wording back', () => {
    const m = base();
    expect(applyEdits(m, {}).model).toEqual(m);
  });
});

describe('email', () => {
  const made = () => {
    const f = fresh();
    const b = build(f.g(), 'questions', 'role:enrollment-operations-lead', { from: 'Business Analyst' });
    const pack = createPack(f.ctx, { projectId: PROJECT_ID, kind: 'questions', audienceKey: 'role:enrollment-operations-lead', audienceLabel: b.audienceLabel, title: b.model.pack.title, items: b.items, createdBy: 'Test admin', replyBy: '2027-01-20', from: 'Business Analyst' });
    return { pack, model: packModel(f.g(), pack, 'Eligibility File Intake') };
  };

  it('carries the reference in the subject and says what, how many, how many block, by when and how to reply', () => {
    const { pack, model } = made();
    const e = packEmail(pack, model);
    expect(e.subject).toBe('[ELIG-PK-001] Questions for the Enrollment Operations Lead - Eligibility File Intake');
    expect(e.body).toMatch(/It covers 2 questions, 1 of which is holding up work/);
    expect(e.body).toMatch(/by Wednesday, 20 January 2027/);
    expect(e.body).toMatch(/keep the reference numbers/);
    expect(e.body).toMatch(/Business Analyst\n?$/);
    expect(e.body).not.toMatch(/Test admin/);
    expect(e.attachmentName).toBe('ELIG-PK-001-Questions-for-the-Enrollment-Operations-Lead.docx');
    expect(e.mailto.startsWith('mailto:?subject=')).toBe(true);
    expect(decodeURIComponent(e.mailto.split('body=')[1])).toBe(e.body);
    expect(decodeURIComponent(e.mailto.split('subject=')[1].split('&body=')[0])).toBe(e.subject);
  });

  it('writes an unsent .eml draft with no recipient and the Word file attached', () => {
    const { pack, model } = made();
    const e = packEmail(pack, model);
    const docx = Buffer.from('PK\u0003\u0004 pretend word file '.repeat(20));
    const eml = packEml(e, docx).toString('utf8');
    const head = eml.split('\r\n\r\n')[0];
    expect(head).toMatch(/^X-Unsent: 1\r\n/);
    expect(head).toMatch(/\r\nSubject: \[ELIG-PK-001\]/);
    expect(head).toMatch(/Content-Type: multipart\/mixed; boundary="/);
    expect(head).not.toMatch(/^(To|From|Cc|Bcc):/im);
    expect(eml.replace(/\r\n/g, '')).not.toMatch(/\n/);
    expect(eml.split('\r\n').every((l) => l.length <= 998)).toBe(true);
    const parts = eml.split(/--[^\r\n]*ForgePack[^\r\n]*\r\n/);
    const text = parts.find((p) => p.startsWith('Content-Type: text/plain'))!;
    expect(Buffer.from(text.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString('utf8')).toBe(e.body.replace(/\n/g, '\r\n'));
    const att = parts.find((p) => p.includes('Content-Disposition: attachment'))!;
    expect(att).toMatch(/filename="ELIG-PK-001-Questions-for-the-Enrollment-Operations-Lead\.docx"/);
    const b64 = att.split('\r\n\r\n')[1].trim();
    expect(b64.split('\r\n').every((l) => l.length <= 76)).toBe(true);
    expect(Buffer.from(b64.replace(/\r\n/g, ''), 'base64').equals(docx)).toBe(true);
  });
});
