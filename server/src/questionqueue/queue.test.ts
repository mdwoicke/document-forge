// The whole queue on the holds fixture with fixed ages: grouping, counts against the shared core and Role home, packs,
// sections, the follow-up placeholder, the CSV and the rule that no person is named.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FIXTURE_PERSON, addQuestion, answerQuestion, assumeQuestion, emptyFixture, holdsFixture, readdressQuestion } from '../holds/fixture.ts';
import { addSourceDoc, retire, type LinksFixture } from '../tracelinks/fixture.ts';
import type { User } from '../../../shared/types.ts';
import { buildHolds } from '../holds/holds.ts';
import { homeData, homeRoles, sameRole } from '../home/home.ts';
import { createPack, deletePack, setPackStatus } from '../share/store.ts';
import { askedLines, followUpMark, followUpText, holdsText, NO_ROLE_KEY, openText, type QuestionQueue } from '../../../shared/questionqueue.ts';
import { ageQuestions, at, backdate, NOW } from './fixture.ts';
import { QUEUE_CSV_HEADERS, queueCsv } from './export.ts';
import { buildQueue, isRole } from './queue.ts';
import { ensureQueueTable, readFollowUp, saveFollowUp } from './store.ts';

let fx: LinksFixture;
beforeEach(() => { fx = holdsFixture(); ageQuestions(fx); });
afterEach(() => fx.close());
const queue = () => buildQueue(fx.ctx, fx.pid, NOW);
const item = (q: QuestionQueue, id: string) => q.items.find((x) => x.id === id)!;
const person = (role: User['role']) => ({ id: 'u1', displayName: FIXTURE_PERSON, role }) as User;

const pack = (ids: string[], o: { role?: string; kind?: 'questions' | 'partner' | 'decisions'; created?: string; replyBy?: string } = {}) => {
  const role = o.role ?? 'Site Operations Lead'; const kind = o.kind ?? 'questions';
  const p = createPack(fx.ctx, {
    projectId: fx.pid, kind, audienceKey: kind === 'partner' ? 'party:courier-partner' : `role:${role.toLowerCase().replace(/ /g, '-')}`, audienceLabel: role,
    title: `For ${FIXTURE_PERSON}`, note: FIXTURE_PERSON, from: FIXTURE_PERSON, createdBy: FIXTURE_PERSON, ...(o.replyBy ? { replyBy: o.replyBy } : {}),
    items: ids.map((id) => ({ ref: id, itemKind: kind === 'decisions' ? 'decision' as const : 'question' as const, nodeIds: [id], revs: [1], prompt: 'x' })),
  });
  fx.ctx.db.prepare('update share_packs set created_at = ? where id = ?').run(at(o.created ?? '2026-12-15'), p.id);
  return p.id;
};
const exportPack = (id: string, day: string) =>
  fx.ctx.db.prepare("insert into audit (id, at, user_id, user_name, project_id, action, target) values (?,?,?,?,?,'share.pack-export',?)").run(`a-${id}-${day}`, at(day), 'u', FIXTURE_PERSON, fx.pid, id);

describe('the list', () => {
  it('has every open and assumed live question, oldest first and undated last', () => {
    const q = queue();
    expect(q.items.map((x) => [x.id, x.clock.openSince.workingDays])).toEqual([
      ['Q-02', 15], ['Q-06', 15], ['Q-03', 11], ['Q-01', 9], ['Q-10', 6], ['Q-11', 6], ['Q-07', 2], ['Q-05', 0], ['Q-09', undefined],
    ]);
    expect(item(q, 'Q-04')).toBeUndefined(); // answered
    expect(item(q, 'Q-08')).toBeUndefined(); // retired
    expect(q.today).toBe('2026-12-16');
    expect(q.work).toBe('planned');
  });
  it('agrees with the shared holds core on every count and story', () => {
    const q = queue(); const h = buildHolds(fx.ctx, fx.pid);
    expect(q.totals).toMatchObject({
      open: h.totals.open, assumed: h.totals.assumed, answered: h.totals.answered, blocking: h.totals.blockingUnanswered, holding: h.totals.holding, storiesHeld: h.totals.storiesHeld,
    });
    for (const x of q.items) {
      const c = h.questions.find((y) => y.id === x.id)!;
      expect([x.holds, x.holdsPlanned, x.related, x.pole]).toEqual([c.holds, c.holdsPlanned.length, c.related.length, c.pole]);
    }
  });
  it('agrees with Role home on the questions and assumptions of every role', () => {
    const q = queue(); const { g, candidates } = homeData(fx.ctx, fx.pid);
    const ids = new Set(q.items.map((i) => i.id));
    for (const r of homeRoles(g, candidates)) {
      const home = candidates.filter((c) => ids.has(c.item.id) && c.roles.some((y) => sameRole(y, r.role))).map((c) => c.item.kind);
      const group = q.roles.find((y) => y.names!.includes(r.role));
      expect([group?.open ?? 0, group?.assumed ?? 0], r.role).toEqual([home.filter((k) => k === 'question').length, home.filter((k) => k === 'assumption').length]);
    }
    expect(q.roles.reduce((n, r) => n + r.open + r.assumed, 0)).toBe(q.items.length);
  });
  it('groups roles alphabetically, one group for two spellings, and keeps a group for no role', () => {
    const q = queue();
    expect(q.roles.map((r) => [r.label, r.open, r.assumed, r.oldestWorkingDays, r.undated])).toEqual([
      ['Courier Manager', 3, 0, 6, 1], ['Privacy Officer', 1, 1, 15, 0], ['Site Operations Lead', 2, 1, 15, 0], ['No role named', 1, 0, 2, 0],
    ]);
    expect(q.roles.at(-1)!.key).toBe(NO_ROLE_KEY);
    expect(q.items.filter((x) => isRole(x, q, 'site operations leads')).map((x) => x.id)).toEqual(['Q-02', 'Q-01', 'Q-10']);
    expect(q.items.filter((x) => isRole(x, q, NO_ROLE_KEY)).map((x) => x.id)).toEqual(['Q-07']);
  });
  it('shows the first role only when the question moved, and what it holds in words', () => {
    const q = queue();
    expect(item(q, 'Q-06')).toMatchObject({ role: 'Privacy Officer', firstRole: 'Business Analyst', clock: { withRoleSince: { basis: 're-addressed', workingDays: 2 } } });
    expect(item(q, 'Q-01').firstRole).toBeUndefined();
    expect(holdsText(item(q, 'Q-05'), q.work)).toBe('Not blocking: no work is held. Relates to 1 story.');
    expect(holdsText(item(q, 'Q-07'), q.work)).toBe('No story waits on it.');
    expect(holdsText(item(q, 'Q-09'), q.work)).toBe('Holds up 1 story. Only behind stories after go-live.');
    expect(holdsText(item(q, 'Q-10'), q.work)).toMatch(/^Holds up 2 stories, the first in sprint \d+ \(1 not in a sprint\)\.$/);
    expect(holdsText(item(q, 'Q-01'), 'no-plan')).toBe('Holds up 1 story. There is no sprint forecast yet.');
  });
});

describe('source sections', () => {
  it('uses the question\'s own sentence first, then those of its requirements, in document order', () => {
    const [own] = addSourceDoc(fx, { docId: 'notes', name: 'Kickoff notes.md', docType: 'meeting-notes', lines: [{ path: ['Open points', 'Lockers'], text: 'The fee for a damaged locker is open.' }] });
    addQuestion(fx, 'Q-20', 'What is the fee?', { to: 'Courier Manager', reqs: ['REQ-001'], cites: [own] });
    const q = queue(); const x = item(q, 'Q-20');
    expect(x.section).toBe('Open points > Lockers');
    expect(x.sources[0]).toMatchObject({ via: 'question', docName: 'Kickoff notes.md', version: 1, sentenceId: own });
    expect(x.sources.length).toBeGreaterThan(1);
    expect(x.sources.slice(1).every((s) => s.via === 'requirement')).toBe(true);
    expect(item(q, 'Q-07')).toMatchObject({ section: '', sources: [] });
    expect(q.sections.at(-1)!.label).toBe('No source section');
    // the primary document comes first, whatever order the questions are in
    const docs = q.sections.map((s) => s.docName);
    expect(docs.lastIndexOf('Juniper Row BRD.docx')).toBeGreaterThanOrEqual(0);
    expect(docs.indexOf('Kickoff notes.md')).toBeGreaterThan(docs.lastIndexOf('Juniper Row BRD.docx'));
    expect(q.sections.reduce((n, s) => n + s.open + s.assumed, 0)).toBe(q.items.length);
  });
});

describe('packs', () => {
  it('prepared, exported, reply date passed, and never "sent"', () => {
    expect(item(queue(), 'Q-01')).toMatchObject({ asked: 'not-in-a-pack', packs: [] });
    expect(askedLines(item(queue(), 'Q-01'))).toEqual(['Not in a pack yet. The owner may not have seen it.']);
    const id = pack(['Q-01', 'Q-10'], { created: '2026-12-08', replyBy: '2026-12-11' });
    expect(item(queue(), 'Q-01').asked).toBe('in-a-pack');
    exportPack(id, '2026-12-08'); exportPack(id, '2026-12-09');
    const x = item(queue(), 'Q-01');
    expect(x).toMatchObject({ asked: 'exported', packs: [{ id, exportedAt: '2026-12-09', replyByPassed: true }] });
    expect(askedLines(x)).toEqual([`In pack ${id}, prepared 8 Dec 2026, last exported 9 Dec 2026. Reply was asked for by 11 Dec 2026.`]);
    expect(queue().totals).toMatchObject({ replyByPassed: 2, notInAPack: 7 });
  });
  it('a reply-by date of today has not passed, and a pack with a reply is not waited on', () => {
    const id = pack(['Q-01'], { replyBy: '2026-12-16' });
    expect(item(queue(), 'Q-01').packs[0].replyByPassed).toBeUndefined();
    setPackStatus(fx.ctx, fx.pid, id, 'reply-imported');
    expect(item(queue(), 'Q-01').asked).toBe('reply-imported');
    expect(askedLines(item(queue(), 'Q-01'))[0]).toContain('A reply was imported, and this question is still not settled.');
  });
  it('a closed pack, a pack for a role it moved from and a pack from before it was reopened are history', () => {
    setPackStatus(fx.ctx, fx.pid, pack(['Q-01']), 'closed');
    pack(['Q-06'], { role: 'Business Analyst', created: '2026-12-02' });
    answerQuestion(fx, 'Q-10', 'English.');
    fx.ctx.repo.updateNode(fx.pid, 'Q-10', { data: { question: 'Which languages?', addressedTo: 'Site Operations Lead', why: '', blocking: true } }, 'u');
    backdate(fx, 'Q-10', '2026-12-01', { 1: '2026-12-04', 2: '2026-12-14' });
    pack(['Q-10'], { created: '2026-12-02' });
    const q = queue();
    for (const [id, past, words] of [['Q-01', 'closed', 'It is closed.'], ['Q-06', 'other-audience', 'Also in a pack for Business Analyst: '], ['Q-10', 'before-reopened', 'before the question was reopened']] as const) {
      expect(item(q, id), id).toMatchObject({ asked: 'not-in-a-pack', packs: [{ past }] });
      expect(askedLines(item(q, id)).join(' ')).toContain(words);
    }
  });
  it('only a pack for the role it is with now counts as asked: a partner pack is listed and changes nothing', () => {
    const before = queue().totals.notInAPack;
    const id = pack(['Q-11', 'Q-01'], { kind: 'partner', role: 'Courier Partner' });
    const x = item(queue(), 'Q-11');
    expect(x).toMatchObject({ asked: 'not-in-a-pack', packs: [{ past: 'other-audience' }] });
    expect(askedLines(x)).toEqual(['Not in a pack for this role now. The owner may not have seen it.', `Also in a pack for Courier Partner: ${id}, prepared 15 Dec 2026, not exported yet.`]);
    expect(queue().totals.notInAPack).toBe(before);
    // a partner whose name reads like the role is still an outside party
    pack(['Q-01'], { kind: 'partner', role: 'Site Operations Lead' });
    expect(item(queue(), 'Q-01').asked).toBe('not-in-a-pack');
    // the pack that does ask comes first, in any spelling of the role
    const own = pack(['Q-01'], { role: 'Site Operations Leads' });
    expect(item(queue(), 'Q-01').asked).toBe('in-a-pack');
    expect(askedLines(item(queue(), 'Q-01'))[0]).toContain(`In pack ${own}`);
  });
  it('a decision pack, a deleted pack and one older than the question do not count', () => {
    pack(['Q-01'], { kind: 'decisions' });
    deletePack(fx.ctx, fx.pid, pack(['Q-10']));
    pack(['Q-05'], { role: 'Courier Manager', created: '2026-12-01' });
    const q = queue();
    for (const id of ['Q-01', 'Q-10', 'Q-05']) expect(item(q, id), id).toMatchObject({ asked: 'not-in-a-pack', packs: [] });
  });
});

describe('the follow-up time', () => {
  it('is a placeholder until saved, reading it writes nothing, and saving the same number confirms it', () => {
    const tables = () => (fx.ctx.db.prepare('select count(*) as n from sqlite_master').get() as { n: number }).n;
    const before = tables();
    expect(readFollowUp(fx.ctx.db, fx.pid)).toEqual({ days: 5, confirmed: false });
    expect(tables()).toBe(before);
    ensureQueueTable(fx.ctx.db);
    queue();
    expect((fx.ctx.db.prepare('select count(*) as n from question_queue_settings').get() as { n: number }).n).toBe(0);
    const f = saveFollowUp(fx.ctx.db, fx.pid, 5, person('author'), NOW);
    expect(f).toEqual({ days: 5, confirmed: true, setByRole: 'author', setAt: '2026-12-16' });
    expect([followUpText(f), followUpMark(f)]).toEqual(['5 working days, set by an author on 16 Dec 2026', 'Follow up']);
  });
  it('marks by the time with this role, and says placeholder', () => {
    const q = queue();
    // Q-06 is 15 days old but came to its role 2 days ago; Q-09 has no date
    expect(q.items.filter((x) => x.pastFollowUp).map((x) => x.id)).toEqual(['Q-02', 'Q-03', 'Q-01', 'Q-10', 'Q-11']);
    expect(item(q, 'Q-06').pastFollowUp).toBe(false);
    expect(item(q, 'Q-09').pastFollowUp).toBeUndefined();
    expect([followUpText(q.followUp), followUpMark(q.followUp)]).toEqual(['5 working days, a placeholder, not confirmed', 'Follow up (placeholder)']);
  });
  it('exactly the follow-up time is not past it', () => {
    ensureQueueTable(fx.ctx.db);
    saveFollowUp(fx.ctx.db, fx.pid, 6, person('admin'), NOW);
    expect(item(queue(), 'Q-10').pastFollowUp).toBe(false);
    expect(queue().totals.pastFollowUp).toBe(3);
  });
});

/** One CSV line into its cells (every cell is quoted). */
const cells = (line: string) => [...line.matchAll(/"((?:[^"]|"")*)"/g)].map((m) => m[1].replace(/""/g, '"'));

describe('the CSV', () => {
  it('has one row per question, the same numbers, and "placeholder" in the cells that rest on it', () => {
    addQuestion(fx, 'Q-21', '=SUM(A1) is what?', { blocking: false });
    backdate(fx, 'Q-21', '2026-12-16');
    const q = queue(); const lines = queueCsv(q).slice(1).trimEnd().split('\r\n').map(cells);
    expect(lines[0]).toEqual(QUEUE_CSV_HEADERS);
    expect(lines).toHaveLength(q.items.length + 1);
    const get = (id: string, h: string) => lines.find((l) => l[0] === id)![QUEUE_CSV_HEADERS.indexOf(h)];
    expect([get('Q-01', 'Open since'), get('Q-01', 'Working days open'), get('Q-01', 'Calendar days open')]).toEqual(['2026-12-03', '9', '13']);
    expect([get('Q-09', 'Open since'), get('Q-09', 'Working days open'), get('Q-09', 'Follow up')]).toEqual(['Not recorded', 'Not known', 'Not known']);
    expect([get('Q-01', 'Follow up'), get('Q-05', 'Follow up'), get('Q-01', 'Follow-up time (working days)'), get('Q-01', 'Follow-up time confirmed')])
      .toEqual(['Follow up (placeholder)', 'No (placeholder)', '5 (placeholder)', 'No, placeholder']);
    expect(get('Q-21', 'Question')).toBe("'=SUM(A1) is what?");
    expect(get('Q-01', 'Latest safe answer date')).toBe(item(q, 'Q-01').pole!.latestSafe.date);
  });
});

describe('guardrails', () => {
  it('names no person in the queue or the CSV, and has no field that could', () => {
    exportPack(pack(['Q-01', 'Q-02', 'Q-06']), '2026-12-15');
    ensureQueueTable(fx.ctx.db);
    saveFollowUp(fx.ctx.db, fx.pid, 7, person('author'), NOW);
    const q = queue(); const out = JSON.stringify(q) + queueCsv(q);
    expect(item(q, 'Q-01').packs).toHaveLength(1);
    for (const word of FIXTURE_PERSON.split(' ')) expect(out).not.toContain(word);
    expect(out).not.toMatch(/answeredBy|readdressedBy|createdBy|editedBy|updatedBy|setByName|"by"/);
    expect(QUEUE_CSV_HEADERS.join(' ')).not.toMatch(/answered|person|name|average/i);
    expect(queueCsv(q)).not.toMatch(/\b(sent|late|overdue)\b/i);
  });
});

const SOURCE = 'Thessaly Wrenfield'; const ACCOUNT = 'Odalys Finchcombe';
describe('names the project knows', () => {
  beforeEach(() => {
    addSourceDoc(fx, { docId: 'doc-kick', name: 'Kickoff notes.docx', docType: 'other', lines: [{ path: ['Kickoff'], text: `Attendees: ${SOURCE} (Courier Liaison)` }] });
    fx.ctx.db.prepare("insert into users (id, username, display_name, role, password_hash, created_at) values ('u-1','rev',?,'reviewer','x','2026-01-01')").run(ACCOUNT);
  });
  it('are replaced by the role in every text, the CSV and the copied lines', () => {
    const [own] = addSourceDoc(fx, { docId: 'n2', name: `Call with ${SOURCE}.md`, docType: 'other', lines: [{ path: [`Notes from ${SOURCE}`], text: 'The fee is open.' }] });
    addQuestion(fx, 'Q-30', `Did ${SOURCE} agree the fee with Finchcombe?`, { to: SOURCE, why: `${ACCOUNT} asked for it.`, cites: [own], reqs: ['REQ-001'] });
    fx.ctx.db.prepare("update nodes set title = ? where project_id = ? and id = 'REQ-001'").run(`Fee as ${SOURCE} wrote it`, fx.pid);
    readdressQuestion(fx, 'Q-30', 'Privacy Officer');
    pack(['Q-30'], { role: SOURCE });
    const q = queue(); const x = item(q, 'Q-30');
    expect(x).toMatchObject({ question: 'Did [Courier Liaison] agree the fee with [a named person]?', why: '[a named person] asked for it.', role: 'Privacy Officer', firstRole: 'Courier Liaison', section: 'Notes from [Courier Liaison]' });
    expect(x.packs[0].audience).toBe('Courier Liaison');
    expect(q.sections.some((s) => s.key === x.sectionKey)).toBe(true);
    const out = JSON.stringify(q) + queueCsv(q) + askedLines(x).join();
    for (const w of [...SOURCE.split(' '), ...ACCOUNT.split(' ')]) expect(out.toLowerCase(), w).not.toContain(w.toLowerCase());
  });
  it('never make a group of their own: filed under the person\'s role, or under no role', () => {
    addQuestion(fx, 'Q-31', 'By a named person?', { to: SOURCE });
    addQuestion(fx, 'Q-32', 'By their role?', { to: 'Courier Liaison' });
    addQuestion(fx, 'Q-33', 'By an account?', { to: ACCOUNT });
    addQuestion(fx, 'Q-34', 'Name and role?', { to: `${ACCOUNT}, Privacy Officer` });
    const q = queue();
    expect(q.roles.map((r) => r.label)).toEqual(['Courier Liaison', 'Courier Manager', 'Privacy Officer', 'Site Operations Lead', 'No role named']);
    expect(q.roles[0]).toMatchObject({ open: 2, names: ['Courier Liaison'] });
    expect(['Q-31', 'Q-33', 'Q-34'].map((id) => item(q, id).role)).toEqual(['Courier Liaison', '', 'Privacy Officer']);
    expect(item(q, 'Q-33').roleKey).toBe(NO_ROLE_KEY);
  });
});

describe('days near midnight', () => {
  const late = new Date(2026, 11, 16, 23, 30); const after = new Date(2026, 11, 17, 0, 10);
  it('the evening is still today: no tomorrow in a date, an age, a pack or a saved number', () => {
    const id = pack(['Q-01'], { replyBy: '2026-12-16' });
    fx.ctx.db.prepare('update share_packs set created_at = ? where id = ?').run(new Date(2026, 11, 16, 23, 20).toISOString(), id);
    fx.ctx.db.prepare("update nodes set created_at = ? where project_id = ? and id = 'Q-05'").run(new Date(2026, 11, 16, 8, 0).toISOString(), fx.pid);
    ensureQueueTable(fx.ctx.db); saveFollowUp(fx.ctx.db, fx.pid, 5, person('author'), late);
    const q = buildQueue(fx.ctx, fx.pid, late);
    expect(q.today).toBe('2026-12-16');
    expect(followUpText(q.followUp)).toContain('on 16 Dec 2026');
    expect(item(q, 'Q-05').clock.openSince).toEqual({ at: '2026-12-16', basis: 'created', workingDays: 0, calendarDays: 0 });
    expect(openText(item(q, 'Q-05').clock)).toBe('Open less than 1 working day, since 16 Dec 2026');
    expect(item(q, 'Q-01').packs[0]).toMatchObject({ preparedAt: '2026-12-16' });
    expect(q.totals.replyByPassed).toBe(0);
    const next = buildQueue(fx.ctx, fx.pid, after);
    expect([next.today, next.totals.replyByPassed, item(next, 'Q-05').clock.openSince.calendarDays]).toEqual(['2026-12-17', 1, 1]);
  });
});

describe('history rows that are not a question', () => {
  it('count as missing: the age is not known, and nothing fails', () => {
    for (const bad of ['null', '7', '[]', '"x"', '{}', '{"data":null}', '{"data":[]}', '{"data":{"question":"x","answer":5}}', 'not json']) {
      fx.ctx.db.prepare("update node_history set snapshot = ? where project_id = ? and id = 'Q-02'").run(bad, fx.pid);
      const q = queue();
      expect(item(q, 'Q-02').clock.openSince, bad).toEqual({ basis: 'not-recorded' });
      expect(openText(item(q, 'Q-02').clock)).toBe('Open since: not recorded. Age not known');
    }
  });
});

describe('thin projects', () => {
  it('an empty project gives empty lists', () => {
    const e = emptyFixture();
    try {
      expect(buildQueue(e.ctx, e.pid, NOW)).toMatchObject({ items: [], roles: [], sections: [], work: 'no-backlog', totals: { open: 0, storiesHeld: 0, answered: 0 }, qualityRuns: { count: 0 } });
    } finally { e.close(); }
  });
  it('questions before there is a backlog: listed, holding nothing, and it says why', () => {
    for (const s of fx.ctx.repo.nodes(fx.pid, { kind: 'backlog' })) if (s.status !== 'retired') retire(fx, s.id);
    const q = queue();
    expect(q.work).toBe('no-backlog');
    expect(q.totals).toMatchObject({ holding: 0, storiesHeld: 0 });
    expect(holdsText(item(q, 'Q-01'), q.work)).toContain('The backlog has not been generated yet');
  });
  it('all answered: nothing listed, and the total says so', () => {
    for (const x of queue().items) answerQuestion(fx, x.id, 'Yes.');
    expect(queue()).toMatchObject({ items: [], totals: { open: 0, assumed: 0, answered: 10 } });
  });
  it('says when the quality gate ran more than once', () => {
    const run = (id: string, day: string, status: string) =>
      fx.ctx.db.prepare("insert into runs (id, project_id, stage, status, started_at, data) values (?,?,'quality',?,?,'{}')").run(id, fx.pid, status, at(day));
    run('r1', '2026-12-01', 'succeeded'); run('r2', '2026-12-12', 'failed');
    expect(queue().notes.join(' ')).not.toContain('ran again');
    run('r3', '2026-12-10', 'succeeded');
    expect(queue()).toMatchObject({ qualityRuns: { count: 2, lastAt: '2026-12-10' } });
    expect(queue().notes[0]).toBe('The quality gate ran again on 10 Dec 2026. A question it wrote again under a new id starts from that day.');
  });
  it('a change made through the app moves the right clock', () => {
    readdressQuestion(fx, 'Q-01', 'Privacy Officer'); assumeQuestion(fx, 'Q-05');
    backdate(fx, 'Q-01', '2026-12-03', { 1: '2026-12-15' }); backdate(fx, 'Q-05', '2026-12-10', { 1: '2026-12-15' });
    const q = queue();
    expect(openText(item(q, 'Q-01').clock)).toBe('Open 9 working days, since 3 Dec 2026');
    expect(item(q, 'Q-01').clock.withRoleSince).toMatchObject({ basis: 're-addressed', workingDays: 1 });
    expect(item(q, 'Q-05')).toMatchObject({ state: 'assumed', clock: { assumedSince: { workingDays: 1 }, openSince: { workingDays: 4 } } });
  });
});
