// Test support for anything about questions holding stories: the question queue, the map of who waits on whom and the
// shared core itself. It is the trace links project ("Juniper Row Lockers", all invented, on the REAL database in a
// temporary folder; see ../tracelinks/fixture.ts) with more questions and stories. Reuse the helpers of that file
// (addStory, addRequirement, retire, linkJira ...) to add to it, and addQuestion below.
//
//   1. Pure functions:   const fx = holdsFixture();   buildHolds(fx.ctx, fx.pid);   fx.close();
//   2. Over HTTP:        const h = await startHarness('queue', ['holds', 'questionqueue']);   const fx = seedHoldsProject(h.ctx);
//                        await h.call('GET', `/api/projects/${fx.key}/question-holds`, { as: 'viewer' });   await h.close();
//
// Sprints are 10 working days from 4 Jan 2027, 8 points each. The questions:
//
//   id     state                  blocking  role now                               raised by         holds
//   Q-01   open                   yes       Site Operations Lead                   REQ-011           STO-007
//   Q-02   assumed, no value      yes       Site Operations Leads (same role)      REQ-001           STO-001
//   Q-03   assumed, with a value  yes       Privacy Officer                        REQ-010           STO-005 (through feature FEA-02)
//   Q-04   answered               yes       Privacy Officer                        REQ-003           nothing
//   Q-05   open                   no        Courier Manager                        REQ-005           nothing (relates to STO-003)
//   Q-06   open                   yes       Privacy Officer, was Business Analyst  REQ-003, REQ-005  STO-002, STO-003
//   Q-07   open                   yes       none                                   no requirement    nothing
//   Q-08   retired                yes       Courier Manager                        REQ-001           left out everywhere
//   Q-09   open                   yes       Courier Manager                        REQ-012           STO-010 (after go-live)
//   Q-10   open                   yes       Site Operations Lead                   REQ-013           STO-011 (no estimate, so not placed), STO-012
//   Q-11   open                   yes       Courier Manager                        REQ-011, REQ-014  STO-007 (Q-01 holds it too), STO-014, STO-015
// REQ-014 derives both FEA-03 and its story STO-014. The trace links then list only STO-014 for it, while STO-015, the
// other story of FEA-03, still rests on it: Q-11 holds STO-015 but does not list it as related.
// The re-addressing, the answer and the two assumptions are made as a change to a saved question, as the app does, so
// those questions have a history row with the version before it.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Ctx } from '../context.ts';
import type { QuestionData } from '../../../shared/types.ts';
import { addRequirement, addStory, linksFixture, retire, seedLinksProject, type LinksFixture, type SeededProject } from '../tracelinks/fixture.ts';
import { loadSecretKey } from '../auth/crypto.ts';
import { openDb } from '../db/open.ts';
import { createRepo } from '../db/repo.ts';

const BY = 'u-fixture';
/** A distinctive invented name on every answer and re-addressing, so a test can assert that no name leaves an API. */
export const FIXTURE_PERSON = 'Quillon Featherby';

/** A question, raised by the requirements in `reqs`. */
export function addQuestion(fx: SeededProject, id: string, question: string, o: { to?: string; blocking?: boolean; reqs?: string[]; why?: string; cites?: string[] } = {}): void {
  const { repo } = fx.ctx;
  repo.createNode<QuestionData>(fx.pid, {
    id, kind: 'question', stage: 'quality', title: question, status: 'approved', citations: (o.cites ?? []).map((sentenceId) => ({ sentenceId })),
    data: { question, addressedTo: o.to ?? '', why: o.why ?? 'The BRD does not say.', blocking: o.blocking ?? true },
  }, BY);
  for (const r of o.reqs ?? []) repo.addEdge(fx.pid, r, id, 'raises');
}

/** Change a saved question the way the app's routes do: the version before it goes to the history. */
function change(fx: SeededProject, id: string, data: Partial<QuestionData>, assumption?: boolean): void {
  const q = fx.ctx.repo.node<QuestionData>(fx.pid, id);
  if (!q) throw new Error(`There is no question ${id}.`);
  fx.ctx.repo.updateNode<QuestionData>(fx.pid, id, { data: { ...q.data, ...data }, ...(assumption === undefined ? {} : { assumption }) }, BY);
}
export const answerQuestion = (fx: SeededProject, id: string, answer: string, at = '2026-12-10T09:00:00.000Z') =>
  change(fx, id, { answer, answeredBy: FIXTURE_PERSON, answeredAt: at }, false);
/** Accept as a working assumption; leave `value` out for "no value stated". */
export const assumeQuestion = (fx: SeededProject, id: string, value?: string, at = '2026-12-10T09:00:00.000Z') => {
  const q = fx.ctx.repo.node<QuestionData>(fx.pid, id);
  const who = q?.data.readdressedTo || q?.data.addressedTo || 'named role';
  change(fx, id, { answer: `Accepted as a working assumption; still to be confirmed with the ${who}.${value ? ` ${value}` : ''}`, answeredBy: FIXTURE_PERSON, answeredAt: at }, true);
};
export const readdressQuestion = (fx: SeededProject, id: string, role: string, at = '2026-12-10T09:00:00.000Z') =>
  change(fx, id, { readdressedTo: role, readdressedBy: FIXTURE_PERSON, readdressedAt: at });

/** Add the questions and stories described above to a seeded trace links project. */
function addHolds<T extends SeededProject>(fx: T): T {
  addRequirement(fx, 'REQ-012', 'The locker hub shall replace the paper collection desk.', { cap: '2', sourceRef: 'BR-012' });
  addRequirement(fx, 'REQ-013', 'The locker hub shall text the resident when a parcel arrives.', { cap: '1', sourceRef: 'BR-013' });
  addRequirement(fx, 'REQ-014', 'The locker hub shall show couriers their trips.', { cap: '2', sourceRef: 'BR-014' });
  addStory(fx, 'FEA-03', 'Courier trips', { level: 2, parent: 'EPI-01', reqs: ['REQ-014'] });
  addStory(fx, 'STO-010', 'Retire the paper collection desk', { points: 3, parent: 'FEA-01', reqs: ['REQ-012'] });
  addStory(fx, 'STO-011', 'Choose the text message wording', { parent: 'FEA-01', reqs: ['REQ-013'] });
  addStory(fx, 'STO-012', 'Text the resident on arrival', { points: 3, parent: 'FEA-01', reqs: ['REQ-013'] });
  addStory(fx, 'STO-014', 'List the trips of a day', { points: 2, parent: 'FEA-03', reqs: ['REQ-014'] });
  addStory(fx, 'STO-015', 'Show one trip', { points: 2, parent: 'FEA-03' });

  addQuestion(fx, 'Q-02', 'How many digits does a locker code have?', { to: 'Site Operations Leads', reqs: ['REQ-001'] });
  addQuestion(fx, 'Q-03', 'How long is the opening history kept?', { to: 'Privacy Officer', reqs: ['REQ-010'] });
  addQuestion(fx, 'Q-04', 'Which data counts as personal?', { to: 'Privacy Officer', reqs: ['REQ-003'] });
  addQuestion(fx, 'Q-05', 'What colour is the full site notice?', { to: 'Courier Manager', blocking: false, reqs: ['REQ-005'] });
  addQuestion(fx, 'Q-06', 'May a courier see the name of a resident?', { to: 'Business Analyst', reqs: ['REQ-003', 'REQ-005'] });
  addQuestion(fx, 'Q-07', 'Who pays for a damaged locker?');
  addQuestion(fx, 'Q-08', 'Is a paper code allowed?', { to: 'Courier Manager', reqs: ['REQ-001'] });
  addQuestion(fx, 'Q-09', 'When can the collection desk close?', { to: 'Courier Manager', reqs: ['REQ-012'] });
  addQuestion(fx, 'Q-10', 'Which languages are the text messages in?', { to: 'Site Operations Lead', reqs: ['REQ-013'] });
  addQuestion(fx, 'Q-11', 'Can a courier see the trips of another courier?', { to: 'Courier Manager', reqs: ['REQ-011', 'REQ-014'] });

  assumeQuestion(fx, 'Q-02');
  assumeQuestion(fx, 'Q-03', 'Assumed: 90 days.');
  answerQuestion(fx, 'Q-04', 'Name, phone number and flat number.');
  readdressQuestion(fx, 'Q-06', 'Privacy Officer');
  retire(fx, 'Q-08');
  return fx;
}

/** The project above inside any Ctx with the real repo (startHarness for routes). */
export const seedHoldsProject = (ctx: Ctx): SeededProject => addHolds(seedLinksProject(ctx));
/** The project above in its own temporary database. Call close() when done. */
export const holdsFixture = (): LinksFixture => addHolds(linksFixture());
/** A project with nothing in it: no source, no stories, no questions, no plan settings beyond the defaults. */
export function emptyFixture(): LinksFixture {
  const dir = mkdtempSync(join(tmpdir(), 'forge-holds-'));
  const db = openDb(dir);
  const repo = createRepo(db, { secretKey: loadSecretKey(dir) });
  const noHttp = (): never => { throw new Error('emptyFixture has no HTTP layer.'); };
  const p = repo.createProject({ name: 'Empty Row', key: 'EMPTY', description: 'An invented project with nothing in it.' }, BY);
  const ctx: Ctx = { db, repo, dataDir: dir, rootDir: dir, port: 0, requireRole: noHttp, user: noHttp, fail: noHttp, project: noHttp, h: noHttp, emit: () => undefined, on: () => () => undefined };
  return { ctx, pid: p.id, key: p.key, close: () => { db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } };
}
