import { test, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { openDb } from '../db/open.ts';
import { createRepo, type CoreRepo } from '../db/repo.ts';
import { loadSecretKey } from '../auth/crypto.ts';
import { coverage } from './coverage.ts';
import type { Trace, RequirementData } from '../../../shared/types.ts';

// A small hand-built graph for an invented payer, "Harbourline Dental Plan":
//   sentences S-0, S-1  ->  REQ-001 (cap 1.1), REQ-002 (cap 1.1), REQ-003 (cap 2.1)
//   CAP-1.1, CAP-2.1;  EPI-01 -parent-> STO-001 -parent-> SUB-001;  STO-002
//   REQ-001 -derives-> STO-001;  REQ-001 -derives-> EPI-01;  STO-001 -implements-> CMP-01
//   TC-0001 -verifies-> REQ-001, TC-0001 -tests-> STO-001;  TC-0002 -verifies-> REQ-002
//   DEF-01 -defect-of-> TC-0001;  jira link STO-001 = HDP-12;  results: TC-0001 failed then passed, TC-0002 failed
let dir: string;
let db: DatabaseSync;
let repo: CoreRepo;
let pid: string;

const cols = (t: Trace, side: 'upstream' | 'downstream') => t[side].map((c) => c.map((i) => i.id));

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'forge-graph-'));
  db = openDb(dir);
  repo = createRepo(db, { secretKey: loadSecretKey(dir) });
  const p = repo.createProject({ name: 'Harbourline Eligibility', key: 'HDP' }, 'u1');
  pid = p.id;
  repo.saveDoc({ id: 'd1', projectId: pid, name: 'Harbourline BRD.docx', docType: 'brd', docTypeConfidence: 1, format: 'docx', currentVersion: 1, createdAt: '2026-12-01T00:00:00Z', primary: true });
  repo.saveDocVersion({
    id: 'v1', docId: 'd1', version: 1, fileName: 'Harbourline BRD.docx', sha256: 'x', bytes: 1, uploadedBy: 'u1', uploadedAt: '2026-12-01T00:00:00Z',
    outline: [], sentenceCount: 2, scrub: { findings: [], counts: {}, scrubbedAt: '2026-12-01T00:00:00Z' }, parseWarnings: [],
  }, [
    { id: 'v1:0', docId: 'd1', docVersionId: 'v1', idx: 0, sectionPath: ['Intake'], kind: 'prose', text: 'The hub shall receive a weekly eligibility file.', hash: 'a' },
    { id: 'v1:1', docId: 'd1', docVersionId: 'v1', idx: 1, sectionPath: ['Validation'], kind: 'prose', text: 'Member ids must be 11 digits.', hash: 'b' },
  ], 'raw');

  const R = (id: string, cap: string | undefined, cite: string[]) => repo.createNode<RequirementData>(pid, {
    id, kind: 'requirement', title: id, data: { statement: id, type: 'functional', priority: 'must', capabilityRef: cap }, stage: 'understand',
    citations: cite.map((sentenceId) => ({ sentenceId })),
  }, 'u1');
  R('REQ-001', '1.1', ['v1:0', 'missing:9']);
  R('REQ-002', '1.1', ['v1:1']);
  R('REQ-003', '2.1', []);
  repo.createNode(pid, { kind: 'capability', title: 'Receive eligibility', data: { number: '1.1', level: 2, description: '' }, stage: 'design' }, 'u1');
  repo.createNode(pid, { kind: 'capability', title: 'Report rejects', data: { number: '2.1', level: 2, description: '' }, stage: 'design' }, 'u1');
  const bl = (level: number, title: string) => repo.createNode(pid, { kind: 'backlog', title, data: { level, description: '', acceptance: [] }, stage: 'backlog' }, 'u1').id;
  const epi = bl(1, 'Eligibility intake');
  const sto = bl(3, 'Receive the weekly file');
  const sub = bl(4, 'Configure the SFTP folder');
  const sto2 = bl(3, 'Unrelated story under the same epic');
  repo.createNode(pid, { kind: 'component', title: 'SFTP landing zone', data: { type: 'infrastructure', description: '', system: 'Hub', changeType: 'new' }, stage: 'design' }, 'u1');
  const test = (title: string) => repo.createNode(pid, { kind: 'test', title, data: { type: 'positive', layer: 'file', preconditions: [], steps: [], testData: '', expected: '', priority: 'high', automation: 'complete' }, stage: 'tests' }, 'u1').id;
  const tc1 = test('Weekly file is received');
  const tc2 = test('Ten-digit member id is rejected');
  repo.createNode(pid, { kind: 'defect', title: 'File not picked up', data: { severity: 'high', state: 'open', description: '', openedAt: '2026-12-02' }, stage: 'progress' }, 'u1');

  repo.addEdge(pid, epi, sto, 'parent');
  repo.addEdge(pid, epi, sto2, 'parent');
  repo.addEdge(pid, sto, sub, 'parent');
  repo.addEdge(pid, 'REQ-001', sto, 'derives');
  repo.addEdge(pid, 'REQ-001', epi, 'derives');
  repo.addEdge(pid, sto, 'CMP-01', 'implements');
  repo.addEdge(pid, tc1, 'REQ-001', 'verifies');
  repo.addEdge(pid, tc1, sto, 'tests');
  repo.addEdge(pid, tc2, 'REQ-002', 'verifies');
  repo.addEdge(pid, 'DEF-01', tc1, 'defect-of');
  repo.addEdge(pid, 'REQ-001', 'REQ-002', 'conflicts'); // never walked
  db.prepare('insert into jira_links (project_id, node_id, jira_key, jira_id, pushed_hash) values (?,?,?,?,?)').run(pid, sto, 'HDP-12', '10012', 'h');
  const ins = db.prepare('insert into test_results (id, run_id, project_id, test_id, name, status, duration_ms, message, ran_at) values (?,?,?,?,?,?,?,?,?)');
  ins.run('r1', 'run1', pid, tc1, 'x', 'failed', 10, 'timeout', '2026-12-03T10:00:00Z');
  ins.run('r2', 'run2', pid, tc1, 'x', 'passed', 10, null, '2026-12-04T10:00:00Z');
  // The results area's insert: no project_id on the row, the project comes from test_runs.
  db.prepare("insert into test_runs (id, project_id, source, format, label, ran_at) values ('run2', ?, 'upload', 'junit', 'nightly', '2026-12-04T10:00:00Z')").run(pid);
  db.prepare('insert into test_results (id, run_id, test_id, name, status, duration_ms, message, ran_at) values (?,?,?,?,?,?,?,?)')
    .run('r3', 'run2', tc2, 'y', 'failed', 10, 'accepted', '2026-12-04T10:00:00Z');
});

afterAll(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

test('trace from a requirement: sentences, then the focus, then outcomes in column order', () => {
  const t = repo.trace(pid, 'REQ-001');
  expect(t.focus).toBe('REQ-001');
  expect(cols(t, 'upstream')).toEqual([['v1:0'], ['REQ-001']]); // missing sentence skipped
  expect(t.sentences.map((s) => s.idx)).toEqual([0]);
  expect(t.upstream[0][0]).toMatchObject({ kind: 'sentence', title: 'The hub shall receive a weekly eligibility file.' });
  const down = cols(t, 'downstream');
  expect(down[0]).toEqual(['EPI-01', 'STO-001', 'STO-002', 'SUB-001']);
  expect(down[1]).toEqual(['CMP-01']);
  expect(down[2]).toEqual(['TC-0001']);
  expect(down[3]).toEqual(['DEF-01']);
  expect(down[4]).toEqual(['HDP-12']);
  expect(t.downstream[5]).toEqual([expect.objectContaining({ id: 'r2', kind: 'result', status: 'passed' })]);
  expect(down.flat()).not.toContain('REQ-002'); // conflicts edge not walked
});

test('trace from a story goes to its own requirement, not through its epic', () => {
  const t = repo.trace(pid, 'STO-001');
  expect(cols(t, 'upstream')).toEqual([['v1:0'], ['REQ-001'], ['STO-001']]);
  const down = cols(t, 'downstream');
  expect(down).toEqual([['SUB-001'], ['CMP-01'], ['TC-0001'], ['DEF-01'], ['HDP-12'], ['r2']]);
  expect(t.upstream[2][0].detail).toBe('Story');
});

test('trace from a test and from a defect reaches the requirement and the cited sentence', () => {
  const t = repo.trace(pid, 'TC-0001');
  expect(cols(t, 'upstream')).toEqual([['v1:0'], ['REQ-001'], ['STO-001'], ['TC-0001']]);
  expect(cols(t, 'downstream')).toEqual([['DEF-01'], ['HDP-12'], ['r2']]);

  const d = repo.trace(pid, 'DEF-01');
  expect(cols(d, 'upstream')).toEqual([['v1:0'], ['REQ-001'], ['STO-001'], ['TC-0001'], ['DEF-01']]);
  expect(cols(d, 'downstream')).toEqual([['HDP-12'], ['r2']]);
});

test('trace from a subtask climbs through its parent story', () => {
  const t = repo.trace(pid, 'SUB-001');
  expect(cols(t, 'upstream')).toEqual([['v1:0'], ['REQ-001'], ['STO-001'], ['SUB-001']]);
});

test('trace of an unknown id throws', () => {
  expect(() => repo.trace(pid, 'REQ-999')).toThrow(/no item REQ-999/);
});

test('coverage per capability with gap lists', () => {
  const c = coverage(repo, db, pid);
  expect(c.rows.map((r) => r.capability)).toEqual(['1.1', '2.1']);
  const [a, b] = c.rows;
  // REQ-001 passes, but it conflicts with REQ-002 and nothing settles that: passing, but unconfirmed.
  expect(a).toMatchObject({ capabilityId: 'CAP-1.1', title: 'Receive eligibility', requirements: 2, withStories: 1, withTests: 2, executed: 2, passed: 0, unconfirmed: 1, failed: 1, result: 'failed' });
  expect(a.gaps).toEqual({ noStory: ['REQ-002'], noTest: [], notRun: [], failed: ['REQ-002'], unconfirmed: ['REQ-001'] });
  expect(a.items.find((i) => i.reqId === 'REQ-001')).toMatchObject({ state: 'unconfirmed', unconfirmed: 'conflicts with REQ-002', stories: ['STO-001'], tests: ['TC-0001'] });
  expect(b).toMatchObject({ requirements: 1, withStories: 0, withTests: 0, result: 'no-tests' });
  expect(b.gaps.noTest).toEqual(['REQ-003']);
  expect(c.totals).toMatchObject({ requirements: 3, withStories: 1, withTests: 2, passed: 0, unconfirmed: 1, failed: 1, separate: 0 });
});

test('retired requirements drop out of coverage; unknown capability refs are bucketed', () => {
  repo.createNode<RequirementData>(pid, { id: 'REQ-050', kind: 'requirement', title: 'orphan', data: { statement: 'x', type: 'functional', priority: 'could', capabilityRef: '9.9' }, stage: 'understand' }, 'u1');
  repo.createNode<RequirementData>(pid, { id: 'REQ-051', kind: 'requirement', title: 'retired', data: { statement: 'x', type: 'functional', priority: 'could', capabilityRef: '2.1' }, stage: 'understand', status: 'retired' }, 'u1');
  // A requirement linked only to a feature counts the stories under that feature.
  const fea = repo.createNode(pid, { kind: 'backlog', title: 'Reject reporting', data: { level: 2, description: '', acceptance: [] }, stage: 'backlog' }, 'u1').id;
  const st = repo.createNode(pid, { kind: 'backlog', title: 'Send the reject file', data: { level: 3, description: '', acceptance: [] }, stage: 'backlog' }, 'u1').id;
  repo.addEdge(pid, fea, st, 'parent');
  repo.addEdge(pid, 'REQ-050', fea, 'derives');
  const c = coverage(repo, db, pid);
  const last = c.rows[c.rows.length - 1];
  expect(last).toMatchObject({ capability: '', requirements: 1, withStories: 1 });
  expect(last.items[0].stories).toEqual([st]);
  expect(last.gaps.noTest).toEqual(['REQ-050']);
  expect(c.rows.find((r) => r.capability === '2.1')?.requirements).toBe(1);
});

test("won't-have requirements are out of scope: no gap, no count, listed apart", () => {
  repo.createNode<RequirementData>(pid, { id: 'REQ-060', kind: 'requirement', title: 'Paper files', data: { statement: 'Paper files are out of scope.', type: 'constraint', priority: 'wont', capabilityRef: '1.1' }, stage: 'understand' }, 'u1');
  const before = coverage(repo, db, pid).rows.find((r) => r.capability === '1.1')!;
  expect(before.items.map((i) => i.reqId)).not.toContain('REQ-060');
  expect(before.gaps.noTest).not.toContain('REQ-060');
  expect(before.requirements).toBe(2);
  expect(before.outOfScope).toEqual([{ reqId: 'REQ-060', title: 'Paper files' }]);
  expect(coverage(repo, db, pid).totals.outOfScope).toBe(1);
});
