// Test support for the trace links and the three features that count from them (Traceability, Review gates, Objectives).
// A small project on the REAL database and repo, in a temporary folder. Every name, company and system is invented:
// "Juniper Row Lockers", a parcel locker service.
//
// Two ways to use it:
//
//   1. Pure functions (no server):
//        let fx: LinksFixture;
//        beforeEach(() => { fx = linksFixture(); });  afterEach(() => fx.close());
//        buildLinks(fx.ctx, fx.pid);   computePlan(loadGraph(fx.ctx, fx.pid));
//      fx.ctx has db, repo, dataDir, emit and on. requireRole, user, fail, project and h throw: use way 2 for routes.
//
//   2. Routes over HTTP, with the four roles signed in (startHarness is in ../decisions/test-fixtures.ts):
//        const h = await startHarness('gates', ['gates']);          // area names = files in server/src/routes
//        const fx = seedLinksProject(h.ctx);                        // the same project, inside that server
//        await h.call('GET', `/api/projects/${fx.key}/gates`, { as: 'viewer' });   ...   await h.close();
//
// What is in it (sprints of 10 working days from 4 Jan 2027, 8 points each):
//   REQ-001  must    STO-001            TC-0001, TC-0002 (UAT)    tested and accepted once its tests pass
//   REQ-002  should  no story           TC-0003
//   REQ-003  must    STO-002            no test                   STO-002 has no test, and its requirement has none
//   REQ-004  won't   no story, no test                            out of scope
//   REQ-005  must    STO-003            TC-0004                   STO-003 has no test of its own; its requirement has
//   REQ-006  could   STO-006            TC-0005                   cites no source sentence
//   REQ-007  group 'assumption'    ("It is assumed that ..."), no story, no test
//   REQ-008  group 'third-party'   (an obligation on the Courier Partner), no story, no test
//   REQ-010  must    STO-005 (through feature FEA-02)   TC-0007   the requirement derives the feature, not the story
//   REQ-011  must    STO-007            TC-0008 (UAT)             rests on the open blocking question Q-01
//   STO-004  derives from no requirement, and has no test
//   TC-0006  verifies no requirement (an orphan)
//   SUB-001  a sub-task of STO-001 (never in the matrix)
//   REQ-009, STO-009, TC-0009  retired, and linked to each other
// REQ-001 to REQ-005, REQ-010 and REQ-011 are in CAP-1 or CAP-2. TC-0003 and TC-0007 are data layer tests and
// TC-0004 is a file layer test, so a 'reference' run is set aside for them as the validator's; every other test is 'manual'.
// The primary document "Juniper Row BRD.docx" (type brd) has an objectives table (OBJ-1 to OBJ-3) in section 1.2, a
// requirements section per capability, and OBJ-1 named in the sentence REQ-001 cites.
//
// Helpers (each takes the project first):
//   results   addRealRun, addSampleRun, addReferenceRun (fx, { 'TC-0001': 'passed' }, ranAt?), and allTests('passed')
//   items     addRequirement, addStory, addTest, addSourceDoc, retire, linkJira
// For example addRealRun(fx, allTests('passed')) passes everything; addSampleRun(fx, allTests('passed')) proves nothing.
import { mkdtempSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Ctx } from '../context.ts';
import type {
  BacklogData, CapabilityData, GraphNode, QuestionData, RequirementData, ResultStatus, Sentence, SourceDocType, TestData, TestRunSummary,
} from '../../../shared/types.ts';
import { loadSecretKey } from '../auth/crypto.ts';
import { openDb } from '../db/open.ts';
import { createRepo } from '../db/repo.ts';
import { ensureResultTables, insertRun } from '../results/store.ts';

export const FIXTURE_KEY = 'JROW';
const BY = 'u-fixture';

/** A seeded project. Every helper below takes one. */
export interface SeededProject { ctx: Ctx; pid: string; key: string }
export interface LinksFixture extends SeededProject { close(): void }

/** A fresh seeded project in its own temporary database. Call close() when done. */
export function linksFixture(): LinksFixture {
  const dir = mkdtempSync(join(tmpdir(), 'forge-links-'));
  const db = openDb(dir);
  const repo = createRepo(db, { secretKey: loadSecretKey(dir) });
  const noHttp = (): never => { throw new Error('linksFixture has no HTTP layer. Use startHarness and seedLinksProject for routes.'); };
  const ctx: Ctx = {
    db, repo, dataDir: dir, rootDir: dir, port: 0,
    requireRole: noHttp, user: noHttp, fail: noHttp, project: noHttp, h: noHttp,
    emit: () => undefined, on: () => () => undefined,
  };
  return { ...seedLinksProject(ctx), close: () => { db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } };
}

type Line = { path: string[]; text: string; kind?: Sentence['kind']; table?: Sentence['table'] };

/**
 * Save a document version made of lines. Sentence ids are `${docId}-v${version}:${position}`. The same docId with a
 * higher version is a new version of that document.
 */
export function addSourceDoc(fx: SeededProject, d: { docId: string; name: string; docType: SourceDocType; primary?: boolean; version?: number; lines: Line[] }): string[] {
  const { repo } = fx.ctx;
  const version = d.version ?? 1;
  const vid = `${d.docId}-v${version}`;
  const at = '2026-12-01T09:00:00.000Z';
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  const sentences: Sentence[] = d.lines.map((l, idx) => ({
    id: `${vid}:${idx}`, docId: d.docId, docVersionId: vid, idx, sectionPath: l.path, kind: l.kind ?? 'prose', text: l.text,
    hash: sha(l.text.trim().toLowerCase().replace(/\s+/g, ' ')), ...(l.table ? { table: l.table } : {}),
  }));
  const had = repo.getDoc(fx.pid, d.docId);
  repo.saveDoc({
    id: d.docId, projectId: fx.pid, name: d.name, docType: d.docType, docTypeConfidence: 1, format: 'docx', currentVersion: version,
    createdAt: had?.createdAt ?? at, primary: d.primary ?? had?.primary ?? false,
  });
  repo.saveDocVersion({
    id: vid, docId: d.docId, version, fileName: d.name, sha256: sha(d.lines.map((l) => l.text).join('\n')), bytes: 1000, uploadedBy: BY, uploadedAt: at,
    outline: [], sentenceCount: sentences.length, scrub: { findings: [], counts: {}, scrubbedAt: at }, parseWarnings: [],
  }, sentences, '');
  return sentences.map((s) => s.id);
}

export function addRequirement(fx: SeededProject, id: string, statement: string, o: { priority?: RequirementData['priority']; cap?: string; type?: RequirementData['type']; actor?: string; sourceRef?: string; cites?: string[]; status?: GraphNode['status'] } = {}): void {
  fx.ctx.repo.createNode<RequirementData>(fx.pid, {
    id, kind: 'requirement', stage: 'understand', title: statement.replace(/\.$/, ''), status: o.status ?? 'approved', citations: (o.cites ?? []).map((sentenceId) => ({ sentenceId })),
    data: { statement, type: o.type ?? 'functional', priority: o.priority ?? 'must', ...(o.cap ? { capabilityRef: o.cap } : {}), ...(o.actor ? { actor: o.actor } : {}), ...(o.sourceRef ? { sourceRef: o.sourceRef } : {}) },
  }, BY);
}

/** A backlog item. `reqs` derive it, `parent` is its epic, feature or story, `deps` are stories it waits on. */
export function addStory(fx: SeededProject, id: string, title: string, o: { level?: BacklogData['level']; points?: number; parent?: string; reqs?: string[]; deps?: string[]; description?: string; acceptance?: BacklogData['acceptance']; status?: GraphNode['status'] } = {}): void {
  const { repo } = fx.ctx;
  repo.createNode<BacklogData>(fx.pid, {
    id, kind: 'backlog', stage: 'backlog', title, status: o.status ?? 'approved',
    data: { level: o.level ?? 3, description: o.description ?? `${title}.`, acceptance: o.acceptance ?? [], ...(o.points === undefined ? {} : { estimate: { points: o.points, reasoning: 'Fixture estimate.' } }) },
  }, BY);
  if (o.parent) repo.addEdge(fx.pid, o.parent, id, 'parent');
  for (const r of o.reqs ?? []) repo.addEdge(fx.pid, r, id, 'derives');
  for (const d of o.deps ?? []) repo.addEdge(fx.pid, id, d, 'depends-on');
}

/** A test case. `reqs` are verified by it and `stories` are linked to it. */
export function addTest(fx: SeededProject, id: string, title: string, o: { uat?: boolean; layer?: TestData['layer']; reqs?: string[]; stories?: string[]; expected?: string; status?: GraphNode['status'] } = {}): void {
  const { repo } = fx.ctx;
  const layer = o.layer ?? 'manual';
  repo.createNode<TestData>(fx.pid, {
    id, kind: 'test', stage: 'tests', title, status: o.status ?? 'approved',
    data: {
      type: 'positive', layer, preconditions: [], steps: [{ action: 'Do it.', expected: 'It works.' }], testData: 'Synthetic parcel.', expected: o.expected ?? 'It works.',
      priority: 'high', automation: layer === 'manual' ? 'manual' : 'needs-sample-file', ...(o.uat ? { uat: true } : {}),
    },
  }, BY);
  for (const r of o.reqs ?? []) repo.addEdge(fx.pid, id, r, 'verifies');
  for (const s of o.stories ?? []) repo.addEdge(fx.pid, id, s, 'tests');
}

/** Retire an item (a soft delete, as the app does). */
export function retire(fx: SeededProject, id: string): void { fx.ctx.repo.updateNode(fx.pid, id, { status: 'retired' }, BY); }

/** Link an item to an invented Jira issue. */
export function linkJira(fx: SeededProject, nodeId: string, jiraKey: string): void {
  fx.ctx.db.prepare('insert into jira_links (project_id, node_id, jira_key, jira_id, pushed_hash) values (?,?,?,?,?)').run(fx.pid, nodeId, jiraKey, null, null);
}

function addRun(fx: SeededProject, run: Pick<TestRunSummary, 'source' | 'format' | 'label' | 'origin'>, results: Record<string, ResultStatus>, ranAt: string): TestRunSummary {
  ensureResultTables(fx.ctx.db);
  return insertRun(fx.ctx.db, { projectId: fx.pid, ranAt, ...run }, Object.entries(results).map(([testId, status]) => ({ testId, name: testId, status, durationMs: 5 })));
}
/**
 * A REAL run, recorded by a tester: `addRealRun(fx, { 'TC-0001': 'passed' })`. It is stored as manual entry on purpose:
 * resultView ignores a posted script result for a test whose script cannot run yet, but always counts a tester's.
 */
export const addRealRun = (fx: SeededProject, results: Record<string, ResultStatus>, ranAt = '2027-01-12T10:00:00.000Z') =>
  addRun(fx, { source: 'manual', format: 'manual', label: 'Tester run' }, results, ranAt);
/** The shipped SAMPLE run (source 'sample'): never evidence. */
export const addSampleRun = (fx: SeededProject, results: Record<string, ResultStatus>, ranAt = '2027-01-11T10:00:00.000Z') =>
  addRun(fx, { source: 'sample', format: 'junit', label: 'Sample run' }, results, ranAt);
/** A REFERENCE validator run (origin 'reference'): set aside for the file and data tests (TC-0003, TC-0004, TC-0007). The other tests have no script that can run, so no status comes from a posted result: use addRealRun.
 * The dashboard still counts such a result as real, so a run over one of them turns `evidence` to 'real' with nothing tested. */
export const addReferenceRun = (fx: SeededProject, results: Record<string, ResultStatus>, ranAt = '2027-01-11T11:00:00.000Z') =>
  addRun(fx, { source: 'post', format: 'junit', label: 'Reference validator run', origin: 'reference' }, results, ranAt);

export const LIVE_TESTS = ['TC-0001', 'TC-0002', 'TC-0003', 'TC-0004', 'TC-0005', 'TC-0006', 'TC-0007', 'TC-0008'];
/** `allTests('passed')`: the same status for every live test, for the run helpers. */
export const allTests = (status: ResultStatus): Record<string, ResultStatus> => Object.fromEntries(LIVE_TESTS.map((id) => [id, status]));

/** Create the project described at the top of this file inside any Ctx with the real repo. */
export function seedLinksProject(ctx: Ctx): SeededProject {
  const { repo } = ctx;
  const p = repo.createProject({ name: 'Juniper Row Lockers', key: FIXTURE_KEY, description: 'An invented parcel locker service.' }, BY);
  repo.updateProject(p.id, { settings: { ...p.settings, sprintStartDate: '2027-01-04', sprintLengthDays: 10, velocityAssumption: 8, teamCapacityPerSprint: 8 } });
  const fx: SeededProject = { ctx, pid: p.id, key: p.key };

  const OBJ = ['1 Introduction', '1.2 Business Objectives'];
  const HEAD = ['No.', 'Objective', 'Measure'];
  const objective = (row: number, ...cells: string[]): Line => ({ path: OBJ, kind: 'table-row', text: cells.join(' | '), table: { row, headers: HEAD, cells } });
  const S = addSourceDoc(fx, {
    docId: 'doc-brd', name: 'Juniper Row BRD.docx', docType: 'brd', primary: true,
    lines: [
      { path: OBJ, kind: 'heading', text: '1.2 Business Objectives' },
      objective(1, 'OBJ-1', 'Let residents collect parcels from a locker without staff', '90% of parcels collected without staff'),
      objective(2, 'OBJ-2', 'Tell couriers about full lockers before they travel', 'No wasted courier trips'),
      objective(3, 'OBJ-3', 'Keep resident personal data safe', 'No reportable data incident'),
      { path: ['2 Collection'], kind: 'heading', text: '2 Collection' },
      { path: ['2 Collection'], text: 'The locker hub shall open a locker when the resident enters a valid code (OBJ-1).' },
      { path: ['2 Collection'], text: 'The locker hub shall show the resident which locker holds the parcel.' },
      { path: ['2 Collection'], text: 'The locker hub shall encrypt resident personal data in transit and at rest.' },
      { path: ['2 Collection'], text: 'The locker hub will not support refrigerated parcels in this release.' },
      { path: ['3 Courier'], kind: 'heading', text: '3 Courier' },
      { path: ['3 Courier'], text: 'The locker hub shall tell the courier when every locker at a site is full.' },
      { path: ['3 Courier'], text: 'It is assumed that every site has power and a network connection.' },
      { path: ['3 Courier'], text: 'The Courier Partner must issue a delivery manifest for every trip.' },
      { path: ['3 Courier'], text: 'The locker hub shall keep an audit log of every locker opening in the hub database.' },
      { path: ['3 Courier'], text: 'The locker hub shall release a parcel that nobody collects.' },
    ],
  });

  const capability = (number: string, title: string) => repo.createNode<CapabilityData>(p.id, { id: `CAP-${number}`, kind: 'capability', stage: 'design', title, status: 'approved', data: { number, level: 1, description: title } }, BY);
  capability('1', 'Collect a parcel');
  capability('2', 'Serve the courier');

  addRequirement(fx, 'REQ-001', 'The locker hub shall open a locker when the resident enters a valid code.', { cap: '1', sourceRef: 'BR-001', cites: [S[5]] });
  addRequirement(fx, 'REQ-002', 'The locker hub shall show the resident which locker holds the parcel.', { cap: '1', priority: 'should', sourceRef: 'BR-002', cites: [S[6]] });
  addRequirement(fx, 'REQ-003', 'The locker hub shall encrypt resident personal data in transit and at rest.', { cap: '1', type: 'non-functional', sourceRef: 'BR-003', cites: [S[7]] });
  addRequirement(fx, 'REQ-004', 'The locker hub shall support refrigerated parcels.', { cap: '1', priority: 'wont', sourceRef: 'BR-004', cites: [S[8]] });
  addRequirement(fx, 'REQ-005', 'The locker hub shall tell the courier when every locker at a site is full.', { cap: '2', sourceRef: 'BR-005', cites: [S[10]] });
  addRequirement(fx, 'REQ-006', 'The locker hub shall show its opening hours.', { priority: 'could' });
  addRequirement(fx, 'REQ-007', 'It is assumed that every site has power and a network connection.', { type: 'assumption', cites: [S[11]] });
  addRequirement(fx, 'REQ-008', 'The Courier Partner must issue a delivery manifest for every trip.', { type: 'constraint', actor: 'Courier Partner', cites: [S[12]] });
  addRequirement(fx, 'REQ-009', 'The locker hub shall print a paper receipt.', { cap: '1', status: 'retired' });
  addRequirement(fx, 'REQ-010', 'The locker hub shall keep an audit log of every locker opening in the hub database.', { cap: '2', sourceRef: 'BR-010', cites: [S[13]] });
  addRequirement(fx, 'REQ-011', 'The locker hub shall release a parcel that nobody collects.', { cap: '2', sourceRef: 'BR-011', cites: [S[14]] });
  repo.createNode<QuestionData>(p.id, {
    id: 'Q-01', kind: 'question', stage: 'quality', title: 'How long is a parcel kept?', status: 'approved',
    data: { question: 'How long is a parcel kept before it is released?', addressedTo: 'Site Operations Lead', why: 'The BRD gives no limit.', blocking: true },
  }, BY);
  repo.addEdge(p.id, 'REQ-011', 'Q-01', 'raises');

  addStory(fx, 'EPI-01', 'Locker service', { level: 1 });
  addStory(fx, 'FEA-01', 'Collection', { level: 2, parent: 'EPI-01' });
  addStory(fx, 'FEA-02', 'Opening history', { level: 2, parent: 'EPI-01', reqs: ['REQ-010'] });
  addStory(fx, 'STO-001', 'Open a locker with a code', { points: 5, parent: 'FEA-01', reqs: ['REQ-001'] });
  addStory(fx, 'STO-002', 'Encrypt resident data', { points: 3, parent: 'FEA-01', reqs: ['REQ-003'], deps: ['STO-001'] });
  addStory(fx, 'STO-003', 'Warn the courier about a full site', { points: 5, parent: 'FEA-01', reqs: ['REQ-005'], deps: ['STO-002'] });
  addStory(fx, 'STO-004', 'Tidy the settings page', { points: 2, parent: 'FEA-01' });
  addStory(fx, 'STO-005', 'Record each opening', { points: 5, parent: 'FEA-02', deps: ['STO-003'] });
  addStory(fx, 'STO-006', 'Show opening hours', { points: 1, parent: 'FEA-01', reqs: ['REQ-006'] });
  addStory(fx, 'STO-007', 'Release an uncollected parcel', { points: 3, parent: 'FEA-01', reqs: ['REQ-011'], deps: ['STO-001'] });
  addStory(fx, 'STO-009', 'Print a receipt', { points: 2, parent: 'FEA-01', reqs: ['REQ-009', 'REQ-001'], status: 'retired' });
  addStory(fx, 'SUB-001', 'Add the code keypad', { level: 4, parent: 'STO-001' });

  addTest(fx, 'TC-0001', 'A valid code opens the locker', { reqs: ['REQ-001'], stories: ['STO-001'] });
  addTest(fx, 'TC-0002', 'A resident collects a parcel alone', { uat: true, reqs: ['REQ-001'], stories: ['STO-001'] });
  addTest(fx, 'TC-0003', 'The locker number is stored with the parcel', { layer: 'data', reqs: ['REQ-002'] });
  addTest(fx, 'TC-0004', 'The full site notice names the site', { layer: 'file', reqs: ['REQ-005'] });
  addTest(fx, 'TC-0005', 'Opening hours are shown', { reqs: ['REQ-006'], stories: ['STO-006'] });
  addTest(fx, 'TC-0006', 'The screen dims at night', {});
  addTest(fx, 'TC-0007', 'Each opening is written to the log', { layer: 'data', reqs: ['REQ-010'], stories: ['STO-005'] });
  addTest(fx, 'TC-0008', 'An uncollected parcel is released', { uat: true, reqs: ['REQ-011'], stories: ['STO-007'] });
  addTest(fx, 'TC-0009', 'A receipt is printed', { reqs: ['REQ-009', 'REQ-001'], stories: ['STO-009', 'STO-001'], status: 'retired' });
  return fx;
}
