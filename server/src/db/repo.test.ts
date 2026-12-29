import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { openDb } from './open.ts';
import { createRepo, type CoreRepo } from './repo.ts';
import { loadSecretKey } from '../auth/crypto.ts';
import type { RequirementData, BacklogData, QuestionData } from '../../../shared/types.ts';

let dir: string;
let db: DatabaseSync;
let repo: CoreRepo;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forge-repo-'));
  db = openDb(dir);
  repo = createRepo(db, { secretKey: loadSecretKey(dir) });
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const req = (statement: string, extra: Partial<RequirementData> = {}): RequirementData => ({ statement, type: 'functional', priority: 'must', ...extra });

describe('projects', () => {
  test('create, read by id or key, update settings, delete', () => {
    const p = repo.createProject({ name: 'Northwind Enrollment Modernisation' }, 'u1');
    expect(p.key).toBe('NEM');
    expect(repo.getProject(p.id)?.name).toBe('Northwind Enrollment Modernisation');
    expect(repo.getProject('nem')?.id).toBe(p.id);
    expect(p.settings.levelNames).toEqual({ l0: 'Parent Epic', l1: 'Epic', l2: 'Feature', l3: 'Story', l4: 'Sub-task' });
    expect(p.settings.featureMeaning).toBe('sub-capability');
    expect(p.settings.teamCapacityPerSprint).toBe(40);
    expect(p.settings.velocityAssumption).toBe(34);
    expect(p.settings.exitCriteria).toEqual({ minExecutedPct: 95, minPassPct: 95, maxOpenCritical: 0, maxOpenHigh: 2, requireAllMustHaveCovered: true, maxFlaky: 3 });

    const second = repo.createProject({ name: 'Northwind Enrollment Migration' }, 'u1');
    expect(second.key).toBe('NEM2');
    expect(() => repo.createProject({ name: 'X', key: 'NEM' }, 'u1')).toThrow(/already used/);

    const up = repo.updateProject(p.id, { name: 'Renamed', settings: { exitCriteria: { maxFlaky: 5 } } as never });
    expect(up.name).toBe('Renamed');
    expect(up.settings.exitCriteria.maxFlaky).toBe(5);
    expect(up.settings.exitCriteria.minPassPct).toBe(95);

    repo.createNode(p.id, { kind: 'requirement', title: 'R', data: req('R'), stage: 'understand' }, 'u1');
    repo.audit({ userId: 'u1', projectId: p.id, action: 'project.update' });
    repo.deleteProject(p.id);
    expect(repo.getProject(p.id)).toBeUndefined();
    expect(repo.nodes(p.id)).toHaveLength(0);
    expect(repo.listAudit({ projectId: p.id })).toHaveLength(1); // audit trail outlives the project
  });
});

describe('stages', () => {
  test('a new project has intake ready and the rest locked, numbered and labelled', () => {
    const p = repo.createProject({ name: 'Stage Check' }, 'u1');
    const st = repo.stages(p.id);
    expect(st.map((s) => s.stage)).toEqual(['intake', 'understand', 'quality', 'design', 'backlog', 'tests', 'documents', 'plan', 'jira', 'automation', 'progress']);
    expect(st.map((s) => s.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(st[2].label).toBe('Quality gate');
    expect(st[10].label).toBe('Test progress');
    expect(st[0].state).toBe('ready');
    expect(st.slice(1).every((s) => s.state === 'locked')).toBe(true);
  });

  test('setStage patches and clears fields; counts and staleCount come from nodes', () => {
    const p = repo.createProject({ name: 'Stage Counts' }, 'u1');
    repo.setStage(p.id, 'understand', { state: 'error', error: 'The model did not answer.' });
    expect(repo.stages(p.id)[1].error).toBe('The model did not answer.');
    repo.setStage(p.id, 'understand', { state: 'awaiting-approval', error: undefined, lastRunId: 'run-1' });
    const s1 = repo.stages(p.id)[1];
    expect(s1.state).toBe('awaiting-approval');
    expect(s1.error).toBeUndefined();
    expect(s1.lastRunId).toBe('run-1');

    repo.createNode(p.id, { kind: 'requirement', title: 'A', data: req('A'), stage: 'understand' }, 'u1');
    const b = repo.createNode(p.id, { kind: 'requirement', title: 'B', data: req('B'), stage: 'understand', assumption: true }, 'u1');
    repo.createNode<QuestionData>(p.id, { kind: 'question', title: 'Q', data: { question: 'Which?', addressedTo: 'Operations Lead', why: 'unclear', blocking: true }, stage: 'quality' }, 'u1');
    repo.createNode<QuestionData>(p.id, { kind: 'question', title: 'Q2', data: { question: 'Who?', addressedTo: 'Operations Lead', why: 'unclear', blocking: false, answer: 'Them' }, stage: 'quality' }, 'u1');
    repo.updateNode(p.id, b.id, { status: 'stale', staleReason: 'Source changed' }, 'u1');
    const st = repo.stages(p.id);
    expect(st[1].counts).toMatchObject({ requirements: 2, assumptions: 1 });
    expect(st[1].staleCount).toBe(1);
    expect(st[2].counts).toMatchObject({ questions: 2, questionsOpen: 1, questionsAnswered: 1, blockingOpen: 1 });
  });
});

describe('ids', () => {
  test('nextId prefixes and padding per kind', () => {
    const p = repo.createProject({ name: 'Ids' }, 'u1');
    expect(repo.nextId(p.id, 'requirement')).toBe('REQ-001');
    expect(repo.nextId(p.id, 'capability', { number: '2.1' })).toBe('CAP-2.1');
    expect(repo.nextId(p.id, 'backlog', { level: 0 })).toBe('EPI-01');
    repo.createNode(p.id, { kind: 'backlog', title: 'Parent', data: { level: 0, description: '', acceptance: [] }, stage: 'backlog' }, 'u1');
    expect(repo.nextId(p.id, 'backlog', { level: 1 })).toBe('EPI-02'); // levels 0 and 1 share EPI
    expect(repo.nextId(p.id, 'backlog', { level: 2 })).toBe('FEA-01');
    expect(repo.nextId(p.id, 'backlog', { level: 3 })).toBe('STO-001');
    expect(repo.nextId(p.id, 'backlog', { level: 4 })).toBe('SUB-001');
    expect(repo.nextId(p.id, 'component')).toBe('CMP-01');
    expect(repo.nextId(p.id, 'test')).toBe('TC-0001');
    expect(repo.nextId(p.id, 'risk')).toBe('RSK-01');
    expect(repo.nextId(p.id, 'question')).toBe('Q-01');
    expect(repo.nextId(p.id, 'interface')).toBe('IF-01');
    expect(repo.nextId(p.id, 'data-element')).toBe('DE-001');
    expect(repo.nextId(p.id, 'mapping')).toBe('MAP-001');
    expect(repo.nextId(p.id, 'flow')).toBe('FLW-01');
    expect(repo.nextId(p.id, 'term')).toBe('TRM-01');
    expect(repo.nextId(p.id, 'section', { docType: 'tech-spec' })).toBe('SEC-tech-spec-01');
    expect(repo.nextId(p.id, 'section', { docType: 'hld' })).toBe('SEC-hld-01');
    expect(repo.nextId(p.id, 'defect')).toBe('DEF-01');
  });

  test('createNode allocates after the highest existing key, capability ids come from the number', () => {
    const p = repo.createProject({ name: 'Alloc' }, 'u1');
    const a = repo.createNode(p.id, { kind: 'requirement', title: 'A', data: req('A'), stage: 'understand' }, 'u1');
    expect(a.id).toBe('REQ-001');
    repo.createNode(p.id, { id: 'REQ-010', kind: 'requirement', title: 'B', data: req('B'), stage: 'understand' }, 'u1');
    expect(repo.createNode(p.id, { kind: 'requirement', title: 'C', data: req('C'), stage: 'understand' }, 'u1').id).toBe('REQ-011');
    expect(() => repo.createNode(p.id, { id: 'REQ-010', kind: 'requirement', title: 'D', data: req('D'), stage: 'understand' }, 'u1')).toThrow(/already exists/);
    const cap = repo.createNode(p.id, { kind: 'capability', title: 'Receive files', data: { number: '1.2', level: 2, description: '' }, stage: 'design' }, 'u1');
    expect(cap.id).toBe('CAP-1.2');
    // Regeneration deletes nodes; their numbers are reused, matching the pipeline's expectations.
    repo.deleteNode(p.id, 'REQ-011');
    expect(repo.nextId(p.id, 'requirement')).toBe('REQ-011');
    // Ids are project scoped.
    const other = repo.createProject({ name: 'Other' }, 'u1');
    expect(repo.nextId(other.id, 'requirement')).toBe('REQ-001');
  });
});

describe('nodes, citations, edges, history', () => {
  test('round trip with citations, filters, and history on every update', () => {
    const p = repo.createProject({ name: 'Graph' }, 'u1');
    const n = repo.createNode<RequirementData>(p.id, {
      kind: 'requirement', title: 'Validate member id', data: req('The hub shall reject a member id that is not 11 digits.', { capabilityRef: '1.2' }),
      citations: [{ sentenceId: 'v1:4', quote: 'not 11 digits' }, { sentenceId: 'v1:5' }], stage: 'understand', confidence: 'high',
    }, 'u1');
    expect(n).toMatchObject({ rev: 1, status: 'draft', origin: 'generated', humanEdited: false, assumption: false });
    expect(n.citations).toEqual([{ sentenceId: 'v1:4', quote: 'not 11 digits' }, { sentenceId: 'v1:5' }]);
    expect(repo.nodes(p.id, { kind: 'requirement', q: '11 digits' })).toHaveLength(1);
    expect(repo.nodes(p.id, { kind: ['test', 'backlog'] })).toHaveLength(0);
    expect(repo.nodes(p.id, { ids: [n.id] })[0].id).toBe(n.id);

    const gen = repo.updateNode(p.id, n.id, { confidence: 'medium' }, 'pipeline');
    expect(gen.rev).toBe(2);
    expect(gen.humanEdited).toBe(false);

    const edited = repo.updateNode<RequirementData>(p.id, n.id, { title: 'Reject bad member ids', data: { ...n.data, priority: 'should' } }, 'Alex Author', { human: true });
    expect(edited.rev).toBe(3);
    expect(edited.humanEdited).toBe(true);
    expect(edited.updatedBy).toBe('Alex Author');
    expect(edited.data.priority).toBe('should');
    expect(edited.citations).toHaveLength(2);
    const hist = repo.nodeHistory(p.id, n.id);
    expect(hist.map((h) => h.rev)).toEqual([2, 1]);
    expect(hist[0].snapshot.title).toBe('Validate member id');
    expect(hist[0].by).toBe('Alex Author');
  });

  test('edges are idempotent and deleteNode removes its edges and citations', () => {
    const p = repo.createProject({ name: 'Edges' }, 'u1');
    const r = repo.createNode(p.id, { kind: 'requirement', title: 'R', data: req('R'), stage: 'understand', citations: [{ sentenceId: 's:1' }] }, 'u1');
    const s = repo.createNode<BacklogData>(p.id, { kind: 'backlog', title: 'S', data: { level: 3, description: '', acceptance: [] }, stage: 'backlog' }, 'u1');
    const e1 = repo.addEdge(p.id, r.id, s.id, 'derives');
    const e2 = repo.addEdge(p.id, r.id, s.id, 'derives', 'note');
    expect(e2.id).toBe(e1.id);
    expect(e2.note).toBe('note');
    expect(repo.edges(p.id, { from: r.id })).toHaveLength(1);
    expect(repo.edges(p.id, { type: ['verifies'] })).toHaveLength(0);
    repo.deleteNode(p.id, r.id);
    expect(repo.edges(p.id)).toHaveLength(0);
    expect(db.prepare('select count(*) n from citations').get()).toEqual({ n: 0 });
  });
});

describe('transactions', () => {
  test('nested transactions roll back to the savepoint and the outer one commits', () => {
    const p = repo.createProject({ name: 'Tx' }, 'u1');
    repo.transaction(() => {
      repo.createNode(p.id, { kind: 'term', title: 'kept', data: { definition: 'x' }, stage: 'design' }, 'u1');
      expect(() => repo.transaction(() => {
        repo.createNode(p.id, { kind: 'term', title: 'dropped', data: { definition: 'y' }, stage: 'design' }, 'u1');
        throw new Error('inner failure');
      })).toThrow('inner failure');
    });
    expect(repo.nodes(p.id).map((n) => n.title)).toEqual(['kept']);
    expect(() => repo.transaction(() => {
      repo.createNode(p.id, { kind: 'term', title: 'outer', data: { definition: 'z' }, stage: 'design' }, 'u1');
      throw new Error('outer failure');
    })).toThrow('outer failure');
    expect(repo.nodes(p.id)).toHaveLength(1);
  });
});

describe('docs and sentences', () => {
  test('save a document version with sentences', () => {
    const p = repo.createProject({ name: 'Docs' }, 'u1');
    repo.saveDoc({ id: 'd1', projectId: p.id, name: 'Eligibility BRD.docx', docType: 'brd', docTypeConfidence: 0.9, format: 'docx', currentVersion: 1, createdAt: new Date().toISOString(), primary: true });
    repo.saveDocVersion({
      id: 'd1v1', docId: 'd1', version: 1, fileName: 'Eligibility BRD.docx', sha256: 'abc', bytes: 10, uploadedBy: 'u1', uploadedAt: new Date().toISOString(),
      outline: [], sentenceCount: 1, scrub: { findings: [], counts: {}, scrubbedAt: new Date().toISOString() }, parseWarnings: [],
    }, [{ id: 'd1v1:0', docId: 'd1', docVersionId: 'd1v1', idx: 0, sectionPath: ['Scope'], kind: 'prose', text: 'The hub shall accept files.', hash: 'h' }], join(dir, 'raw.docx'));
    expect(repo.primaryDoc(p.id)?.id).toBe('d1');
    expect(repo.sentences('d1v1')[0].sectionPath).toEqual(['Scope']);
    expect(repo.sentence('d1v1:0')?.text).toBe('The hub shall accept files.');
    expect(repo.rawPath('d1v1')).toBe(join(dir, 'raw.docx'));
    expect(repo.getDocVersion('d1', 1)?.fileName).toBe('Eligibility BRD.docx');
    expect(repo.stages(p.id)[0].counts).toMatchObject({ documents: 1, sentences: 1 });
  });
});

describe('settings and secrets', () => {
  test('settings round trip', () => {
    expect(repo.getSetting('provider.active', 'mock')).toBe('mock');
    repo.setSetting('provider.active', 'claude');
    expect(repo.getSetting('provider.active', 'mock')).toBe('claude');
  });

  test('secrets are encrypted at rest and decrypt only with the key', () => {
    const plaintext = 'sk-test-ZEBRA-4711-plaintext-marker';
    repo.setSecret('anthropic_api_key', plaintext);
    expect(repo.hasSecret('anthropic_api_key')).toBe(true);
    expect(repo.getSecret('anthropic_api_key')).toBe(plaintext);
    const row = db.prepare('select * from secrets').get() as Record<string, string>;
    expect(JSON.stringify(row)).not.toContain(plaintext);
    db.exec('pragma wal_checkpoint(truncate)');
    for (const f of ['forge.db', 'forge.db-wal']) {
      const path = join(dir, f);
      if (existsSync(path)) expect(readFileSync(path).includes(Buffer.from(plaintext))).toBe(false);
    }
    // A different key cannot read it.
    const other = createRepo(db, { secretKey: Buffer.alloc(32, 7) });
    expect(other.getSecret('anthropic_api_key')).toBeUndefined();
    repo.setSecret('anthropic_api_key', null);
    expect(repo.hasSecret('anthropic_api_key')).toBe(false);
    expect(() => repo.setSecret('bad name!', 'x')).toThrow(/secret name/);
  });
});

describe('recording for Project rewind', () => {
  type R = Record<string, any>;
  const tombs = (pid: string) => db.prepare('select * from node_tombstones where project_id = ? order by seq').all(pid) as R[];
  const log = (pid: string) => (db.prepare('select * from edge_history where project_id = ? order by seq').all(pid) as R[]).map((r) => `${r.op} ${r.from_id} ${r.type} ${r.to_id}`);

  test('a deleted item leaves its last state and its own revisions, and a reused number leaves its own', () => {
    const p = repo.createProject({ name: 'Rewind Tombstones' }, 'u1');
    const a = repo.createNode(p.id, { kind: 'requirement', title: 'First holder', data: req('A'), stage: 'understand' }, 'u1');
    repo.updateNode(p.id, a.id, { title: 'First holder, reworded' }, 'u2');
    repo.deleteNode(p.id, a.id);
    const [t] = tombs(p.id);
    expect(t).toMatchObject({ id: a.id, created_at: a.createdAt });
    expect(t.deleted_at >= a.createdAt).toBe(true);
    expect(JSON.parse(t.snapshot)).toMatchObject({ title: 'First holder, reworded', rev: 2 });
    expect(JSON.parse(t.revisions).map((h: R) => [h.rev, h.by, h.snapshot.title])).toEqual([[1, 'u2', 'First holder']]);
    // the snapshot column of node_history is untouched, and deleting something that is not there records nothing
    expect(repo.nodeHistory(p.id, a.id)).toHaveLength(1);
    repo.deleteNode(p.id, 'REQ-999');
    expect(tombs(p.id)).toHaveLength(1);
    const until = Date.now() + 3; while (Date.now() < until) { /* a later millisecond, as a real regeneration has */ }
    const again = repo.createNode(p.id, { kind: 'requirement', title: 'Second holder', data: req('B'), stage: 'understand' }, 'u1');
    expect(again.id).toBe(a.id);
    repo.deleteNode(p.id, a.id);
    expect(tombs(p.id).map((x) => JSON.parse(x.snapshot).title)).toEqual(['First holder, reworded', 'Second holder']);
    expect(JSON.parse(tombs(p.id)[1].revisions)).toEqual([]);
  });

  test('links are noted once when made and once when removed, by hand or with their item', () => {
    const p = repo.createProject({ name: 'Rewind Links' }, 'u1');
    const mk = (title: string) => repo.createNode(p.id, { kind: 'requirement', title, data: req(title), stage: 'understand' }, 'u1').id;
    const [a, b, c] = [mk('A'), mk('B'), mk('C')];
    const e = repo.addEdge(p.id, a, b, 'conflicts');
    repo.addEdge(p.id, a, b, 'conflicts', 'a note'); // already there: no second row
    repo.addEdge(p.id, b, c, 'duplicates');
    repo.removeEdge(p.id, 'no-such-link');
    repo.removeEdge(p.id, e.id);
    repo.deleteNode(p.id, c);
    expect(log(p.id)).toEqual([`add ${a} conflicts ${b}`, `add ${b} duplicates ${c}`, `remove ${a} conflicts ${b}`, `remove ${b} duplicates ${c}`]);
    const [add, , rem] = db.prepare('select * from edge_history where project_id = ? order by seq').all(p.id) as R[];
    expect(rem.edge_id).toBe(add.edge_id);
    expect(rem.created_at).toBe(add.at);
  });

  test('a rolled back change records nothing, and deleting the project clears both tables', () => {
    const p = repo.createProject({ name: 'Rewind Rollback' }, 'u1');
    const a = repo.createNode(p.id, { kind: 'requirement', title: 'A', data: req('A'), stage: 'understand' }, 'u1').id;
    expect(() => repo.transaction(() => { repo.addEdge(p.id, a, a, 'conflicts'); repo.deleteNode(p.id, a); throw new Error('stop'); })).toThrow('stop');
    expect(repo.node(p.id, a)).toBeDefined();
    expect([tombs(p.id).length, log(p.id).length]).toEqual([0, 0]);
    repo.addEdge(p.id, a, a, 'conflicts');
    repo.deleteNode(p.id, a);
    expect([tombs(p.id).length, log(p.id).length]).toEqual([1, 2]);
    repo.deleteProject(p.id);
    expect([tombs(p.id).length, log(p.id).length]).toEqual([0, 0]);
  });
});
