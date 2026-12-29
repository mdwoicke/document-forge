// The SQLite implementation of the Repo contract in server/src/context.ts.
import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { Repo, NewNode, NodeFilter } from '../context.ts';
import type {
  Project, SourceDoc, SourceDocVersion, Sentence, GraphNode, GraphEdge, NodeKind, EdgeType, StageId,
  StageStatus, StageState, Run, AuditEntry, Citation, ProjectSettings, BacklogData, QuestionData, TestData,
} from '../../../shared/types.ts';
import { b } from './open.ts';
import { STAGES, ID_FORMAT, BACKLOG_FORMAT, defaultProjectSettings, mergeSettings } from './defaults.ts';
import { seal, open as unseal } from '../auth/crypto.ts';
import { buildTrace } from '../graph/trace.ts';
import { planProject } from '../automation/plan-all.ts';

type Row = Record<string, any>;
const now = () => new Date().toISOString();
const json = <T>(s: unknown, fallback: T): T => {
  if (typeof s !== 'string' || !s) return fallback;
  try { return JSON.parse(s) as T; } catch { return fallback; }
};

export interface AuditQuery { projectId?: string; limit?: number; before?: string; action?: string }
export interface CoreRepo extends Repo {
  listAudit(q: AuditQuery): AuditEntry[];
  secretNames(): { name: string; updatedAt: string }[];
}

export class RepoError extends Error {
  code: 'not-found' | 'conflict' | 'invalid';
  constructor(code: 'not-found' | 'conflict' | 'invalid', message: string) {
    super(message);
    this.code = code;
  }
}

function rowToProject(r: Row): Project {
  const settings = mergeSettings(defaultProjectSettings(), json<Partial<ProjectSettings>>(r.settings, {}));
  const p: Project = {
    id: r.id, key: r.key, name: r.name, description: r.description ?? '',
    createdAt: r.created_at, updatedAt: r.updated_at, createdBy: r.created_by, settings,
  };
  if (r.sample) p.sample = true;
  return p;
}

function rowToDoc(r: Row): SourceDoc {
  return {
    id: r.id, projectId: r.project_id, name: r.name, docType: r.doc_type, docTypeConfidence: r.doc_type_confidence,
    format: r.format, currentVersion: r.current_version, createdAt: r.created_at, primary: !!r.is_primary,
  };
}

function rowToVersion(r: Row): SourceDocVersion {
  return {
    id: r.id, docId: r.doc_id, version: r.version, fileName: r.file_name, sha256: r.sha256, bytes: r.bytes,
    uploadedBy: r.uploaded_by, uploadedAt: r.uploaded_at, outline: json(r.outline, []), sentenceCount: r.sentence_count,
    scrub: json(r.scrub, { findings: [], counts: {}, scrubbedAt: r.uploaded_at }), parseWarnings: json(r.parse_warnings, []),
  };
}

function rowToSentence(r: Row): Sentence {
  const s: Sentence = {
    id: r.id, docId: r.doc_id, docVersionId: r.doc_version_id, idx: r.idx, sectionPath: json(r.section_path, []),
    kind: r.kind, text: r.text, hash: r.hash,
  };
  if (r.table_json) s.table = json(r.table_json, undefined);
  return s;
}

function rowToEdge(r: Row): GraphEdge {
  const e: GraphEdge = { id: r.id, projectId: r.project_id, from: r.from_id, to: r.to_id, type: r.type };
  if (r.note) e.note = r.note;
  return e;
}

function rowToAudit(r: Row): AuditEntry {
  const e: AuditEntry = { id: r.id, at: r.at, userId: r.user_id, userName: r.user_name, action: r.action };
  if (r.project_id) e.projectId = r.project_id;
  if (r.target) e.target = r.target;
  if (r.detail) e.detail = r.detail;
  if (r.model) e.model = r.model;
  if (r.prompt_version) e.promptVersion = r.prompt_version;
  return e;
}

/** Derive a project key from its name: initials, upper case, 2 to 6 characters. */
function keyFromName(name: string): string {
  const words = name.replace(/[^A-Za-z0-9 ]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  let key = words.length >= 2 ? words.map((w) => w[0]).join('') : (words[0] ?? 'PRJ').slice(0, 4);
  key = key.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  if (!/^[A-Z]/.test(key)) key = 'P' + key;
  if (key.length < 2) key = (key + 'PRJ').slice(0, 3);
  return key;
}

export function createRepo(db: DatabaseSync, opts: { secretKey: Buffer }): CoreRepo {
  const q = (sql: string) => db.prepare(sql);
  let depth = 0;

  function transaction<T>(fn: () => T): T {
    const sp = `sp_${depth}`;
    if (depth === 0) db.exec('begin immediate'); else db.exec(`savepoint ${sp}`);
    depth++;
    try {
      const out = fn();
      depth--;
      if (depth === 0) db.exec('commit'); else db.exec(`release ${sp}`);
      return out;
    } catch (err) {
      depth--;
      if (depth === 0) db.exec('rollback'); else { db.exec(`rollback to ${sp}`); db.exec(`release ${sp}`); }
      throw err;
    }
  }

  // ---------- projects ----------
  function getProject(idOrKey: string): Project | undefined {
    const r = q('select * from projects where id = ? or key = ? collate nocase').get(idOrKey, idOrKey) as Row | undefined;
    return r ? rowToProject(r) : undefined;
  }

  function createProject(input: { name: string; key?: string; description?: string; sample?: boolean }, by: string): Project {
    const name = (input.name ?? '').trim();
    if (!name) throw new RepoError('invalid', 'A project needs a name.');
    let key = (input.key ?? '').trim().toUpperCase();
    if (key) {
      if (!/^[A-Z][A-Z0-9]{1,9}$/.test(key)) throw new RepoError('invalid', 'A project key is 2 to 10 letters or digits and starts with a letter, for example ELIG.');
      if (getProject(key)) throw new RepoError('conflict', `The project key ${key} is already used by another project.`);
    } else {
      const base = keyFromName(name);
      key = base;
      for (let i = 2; getProject(key); i++) key = `${base}${i}`;
    }
    const id = randomUUID();
    const at = now();
    return transaction(() => {
      q('insert into projects (id, key, name, description, created_at, updated_at, created_by, settings, sample) values (?,?,?,?,?,?,?,?,?)')
        .run(id, key, name, input.description ?? '', at, at, by, JSON.stringify(defaultProjectSettings()), b(!!input.sample));
      const ins = q('insert into stages (project_id, stage, state) values (?,?,?)');
      for (const s of STAGES) ins.run(id, s.stage, s.stage === 'intake' ? 'ready' : 'locked');
      return getProject(id)!;
    });
  }

  function updateProject(id: string, patch: Partial<Pick<Project, 'name' | 'description' | 'settings'>>): Project {
    const p = getProject(id);
    if (!p) throw new RepoError('not-found', 'That project does not exist.');
    const name = patch.name !== undefined ? String(patch.name).trim() : p.name;
    if (!name) throw new RepoError('invalid', 'A project needs a name.');
    const settings = mergeSettings(p.settings, patch.settings as Partial<ProjectSettings> | undefined);
    q('update projects set name = ?, description = ?, settings = ?, updated_at = ? where id = ?')
      .run(name, patch.description !== undefined ? String(patch.description) : p.description, JSON.stringify(settings), now(), p.id);
    return getProject(p.id)!;
  }

  function deleteProject(id: string): void {
    const p = getProject(id);
    if (!p) return;
    transaction(() => {
      const docIds = (q('select id from source_docs where project_id = ?').all(p.id) as Row[]).map((r) => r.id as string);
      for (const d of docIds) {
        q('delete from sentences where doc_id = ?').run(d);
        q('delete from source_doc_versions where doc_id = ?').run(d);
      }
      q('delete from test_results where run_id in (select id from test_runs where project_id = ?)').run(p.id);
      // Every table (including other areas' tables) that carries a project_id column.
      const tables = (q("select name from sqlite_master where type = 'table' and name not like 'sqlite_%'").all() as Row[]).map((r) => r.name as string);
      for (const t of tables) {
        if (t === 'projects' || t === 'audit') continue; // the audit trail outlives the project
        const cols = (db.prepare(`pragma table_info("${t.replace(/"/g, '""')}")`).all() as Row[]).map((c) => c.name);
        if (cols.includes('project_id')) db.prepare(`delete from "${t.replace(/"/g, '""')}" where project_id = ?`).run(p.id);
      }
      q("delete from settings where key like 'doc-snapshot-deleted-high:' || ? || ':%'").run(p.id); // snapshot numbers kept after a snapshot delete
      q('delete from projects where id = ?').run(p.id);
    });
  }

  // ---------- source documents ----------
  function saveDoc(doc: SourceDoc): void {
    transaction(() => {
      if (doc.primary) q('update source_docs set is_primary = 0 where project_id = ? and id <> ?').run(doc.projectId, doc.id);
      q(`insert into source_docs (id, project_id, name, doc_type, doc_type_confidence, format, current_version, created_at, is_primary)
         values (?,?,?,?,?,?,?,?,?)
         on conflict(id) do update set name = excluded.name, doc_type = excluded.doc_type, doc_type_confidence = excluded.doc_type_confidence,
           format = excluded.format, current_version = excluded.current_version, is_primary = excluded.is_primary`)
        .run(doc.id, doc.projectId, doc.name, doc.docType, doc.docTypeConfidence ?? 0, doc.format, doc.currentVersion ?? 0, doc.createdAt ?? now(), b(!!doc.primary));
    });
  }

  function saveDocVersion(v: SourceDocVersion, sentences: Sentence[], rawPath: string): void {
    transaction(() => {
      q(`insert into source_doc_versions (id, doc_id, version, file_name, sha256, bytes, uploaded_by, uploaded_at, outline, sentence_count, scrub, parse_warnings, raw_path)
         values (?,?,?,?,?,?,?,?,?,?,?,?,?)
         on conflict(id) do update set file_name = excluded.file_name, sha256 = excluded.sha256, bytes = excluded.bytes, outline = excluded.outline,
           sentence_count = excluded.sentence_count, scrub = excluded.scrub, parse_warnings = excluded.parse_warnings, raw_path = excluded.raw_path`)
        .run(v.id, v.docId, v.version, v.fileName, v.sha256, v.bytes, v.uploadedBy, v.uploadedAt ?? now(), JSON.stringify(v.outline ?? []),
          v.sentenceCount ?? sentences.length, JSON.stringify(v.scrub ?? { findings: [], counts: {}, scrubbedAt: now() }), JSON.stringify(v.parseWarnings ?? []), b(rawPath));
      q('delete from sentences where doc_version_id = ?').run(v.id);
      const ins = q('insert into sentences (id, doc_id, doc_version_id, idx, section_path, kind, text, hash, table_json) values (?,?,?,?,?,?,?,?,?)');
      for (const s of sentences) {
        ins.run(s.id, s.docId ?? v.docId, s.docVersionId ?? v.id, s.idx, JSON.stringify(s.sectionPath ?? []), s.kind, s.text, s.hash, s.table ? JSON.stringify(s.table) : null);
      }
      q('update source_docs set current_version = max(current_version, ?) where id = ?').run(v.version, v.docId);
    });
  }

  // ---------- graph ----------
  function citationsFor(projectId: string, ids: string[]): Map<string, Citation[]> {
    const map = new Map<string, Citation[]>();
    if (!ids.length) return map;
    const rows = ids.length > 40
      ? q('select node_id, sentence_id, quote from citations where project_id = ? order by node_id, ord').all(projectId) as Row[]
      : ids.flatMap((id) => q('select node_id, sentence_id, quote from citations where project_id = ? and node_id = ? order by ord').all(projectId, id) as Row[]);
    for (const r of rows) {
      const c: Citation = { sentenceId: r.sentence_id };
      if (r.quote) c.quote = r.quote;
      const list = map.get(r.node_id) ?? [];
      list.push(c);
      map.set(r.node_id, list);
    }
    return map;
  }

  function rowToNode<D>(r: Row, cites: Citation[]): GraphNode<D> {
    const n: GraphNode<D> = {
      id: r.id, projectId: r.project_id, kind: r.kind, title: r.title, data: json<D>(r.data, {} as D),
      status: r.status, origin: r.origin, confidence: r.confidence, assumption: !!r.assumption, citations: cites,
      humanEdited: !!r.human_edited, stage: r.stage, createdAt: r.created_at, updatedAt: r.updated_at, updatedBy: r.updated_by, rev: r.rev,
    };
    if (r.stale_reason) n.staleReason = r.stale_reason;
    if (r.run_id) n.runId = r.run_id;
    return n;
  }

  function nodes<D = unknown>(projectId: string, filter: NodeFilter = {}): GraphNode<D>[] {
    const where = ['project_id = ?'];
    const args: (string | number)[] = [projectId];
    const inList = (col: string, v: string | string[] | undefined) => {
      if (v === undefined) return;
      const list = Array.isArray(v) ? v : [v];
      if (!list.length) { where.push('0'); return; }
      where.push(`${col} in (${list.map(() => '?').join(',')})`);
      args.push(...list);
    };
    inList('kind', filter.kind);
    inList('status', filter.status);
    inList('id', filter.ids);
    if (filter.stage) { where.push('stage = ?'); args.push(filter.stage); }
    if (filter.q && filter.q.trim()) {
      const like = `%${filter.q.trim().replace(/[%_\\]/g, (m) => '\\' + m)}%`;
      where.push("(id like ? escape '\\' or title like ? escape '\\' or data like ? escape '\\')");
      args.push(like, like, like);
    }
    const rows = q(`select * from nodes where ${where.join(' and ')} order by kind, id`).all(...args) as Row[];
    const cites = citationsFor(projectId, rows.map((r) => r.id));
    return rows.map((r) => rowToNode<D>(r, cites.get(r.id) ?? []));
  }

  function node<D = unknown>(projectId: string, id: string): GraphNode<D> | undefined {
    const r = q('select * from nodes where project_id = ? and id = ?').get(projectId, id) as Row | undefined;
    if (!r) return undefined;
    return rowToNode<D>(r, citationsFor(projectId, [id]).get(id) ?? []);
  }

  /** The counter prefix and padding for a kind, or undefined for keys that are not counted (CAP-<number>). */
  function idFormat(kind: NodeKind, data?: unknown): { prefix: string; pad: number } | undefined {
    const d = (data ?? {}) as Record<string, unknown>;
    if (kind === 'backlog') return BACKLOG_FORMAT[Number(d.level ?? 3)] ?? BACKLOG_FORMAT[3];
    if (kind === 'capability') return d.number ? undefined : { prefix: 'CAP', pad: 2 };
    if (kind === 'section') {
      const dt = String(d.docType ?? 'doc').replace(/[^A-Za-z0-9-]/g, '') || 'doc';
      return { prefix: `SEC-${dt}`, pad: 2 };
    }
    return ID_FORMAT[kind as keyof typeof ID_FORMAT];
  }

  function maxExisting(projectId: string, prefix: string): number {
    const rows = q('select id from nodes where project_id = ? and id like ?').all(projectId, `${prefix}-%`) as Row[];
    const re = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')}-(\\d+)$`);
    let max = 0;
    for (const r of rows) {
      const m = re.exec(r.id);
      if (m) max = Math.max(max, Number(m[1]));
    }
    return max;
  }

  /**
   * Next display key: one more than the highest existing key with that prefix in the project.
   * Matches the pipeline's test fake: numbers freed by deleteNode (stage regeneration) are reused,
   * so a regenerated stage keeps REQ-001, REQ-002 ... rather than starting after the old ones.
   */
  function nextId(projectId: string, kind: NodeKind, data?: unknown): string {
    const fmt = idFormat(kind, data);
    if (!fmt) {
      // Capability keys come from the capability map number: CAP-2.1.
      const num = String((data as { number?: unknown }).number).trim().replace(/[^A-Za-z0-9.]/g, '');
      let id = `CAP-${num}`;
      for (let i = 2; node(projectId, id); i++) id = `CAP-${num}-${i}`;
      return id;
    }
    return `${fmt.prefix}-${String(maxExisting(projectId, fmt.prefix) + 1).padStart(fmt.pad, '0')}`;
  }

  function writeCitations(projectId: string, id: string, citations: Citation[] | undefined): void {
    q('delete from citations where project_id = ? and node_id = ?').run(projectId, id);
    const ins = q('insert into citations (project_id, node_id, sentence_id, quote, ord) values (?,?,?,?,?)');
    (citations ?? []).forEach((c, i) => { if (c && c.sentenceId) ins.run(projectId, id, c.sentenceId, b(c.quote), i); });
  }

  function createNode<D>(projectId: string, n: NewNode<D>, by: string): GraphNode<D> {
    return transaction(() => {
      const id = n.id ?? nextId(projectId, n.kind, n.data);
      if (node(projectId, id)) throw new RepoError('conflict', `An item with the id ${id} already exists in this project.`);
      const at = now();
      q(`insert into nodes (project_id, id, kind, title, data, status, origin, confidence, assumption, human_edited, stale_reason, stage, run_id, rev, created_at, updated_at, updated_by)
         values (?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?)`)
        .run(projectId, id, n.kind, n.title ?? '', JSON.stringify(n.data ?? {}), n.status ?? 'draft', n.origin ?? 'generated', n.confidence ?? 'medium',
          b(!!n.assumption), b(n.origin === 'human'), null, n.stage, b(n.runId), at, at, by);
      writeCitations(projectId, id, n.citations);
      return node<D>(projectId, id)!;
    });
  }

  function updateNode<D>(projectId: string, id: string, patch: Partial<Pick<GraphNode<D>, 'title' | 'data' | 'status' | 'confidence' | 'assumption' | 'citations' | 'staleReason'>>, by: string, opts: { human?: boolean } = {}): GraphNode<D> {
    return transaction(() => {
      const cur = node<D>(projectId, id);
      if (!cur) throw new RepoError('not-found', `There is no item ${id} in this project.`);
      const at = now();
      q('insert or replace into node_history (project_id, id, rev, snapshot, at, by) values (?,?,?,?,?,?)')
        .run(projectId, id, cur.rev, JSON.stringify(cur), at, by);
      const staleReason = 'staleReason' in patch ? patch.staleReason : cur.staleReason;
      q(`update nodes set title = ?, data = ?, status = ?, confidence = ?, assumption = ?, human_edited = ?, stale_reason = ?, rev = rev + 1, updated_at = ?, updated_by = ?
         where project_id = ? and id = ?`)
        .run(patch.title ?? cur.title, JSON.stringify(patch.data !== undefined ? patch.data : cur.data), patch.status ?? cur.status,
          patch.confidence ?? cur.confidence, b(patch.assumption ?? cur.assumption), b(opts.human ? true : cur.humanEdited),
          b(staleReason), at, by, projectId, id);
      if (patch.citations) writeCitations(projectId, id, patch.citations);
      return node<D>(projectId, id)!;
    });
  }

  /** Project rewind: note a link made or removed. Only ever called inside the transaction that changes the edges table. */
  function noteEdge(e: Row, op: 'add' | 'remove', at: string): void {
    q('insert into edge_history (project_id, edge_id, from_id, to_id, type, op, created_at, at) values (?,?,?,?,?,?,?,?)')
      .run(e.project_id, e.id, e.from_id, e.to_id, e.type, op, e.created_at, at);
  }

  function deleteNode(projectId: string, id: string): void {
    transaction(() => {
      // Project rewind: keep the item as it last stood, with its own revisions, and note the links that go with it.
      const at = now();
      const last = node(projectId, id);
      if (last) {
        const revisions = nodeHistory(projectId, id).filter((h) => h.snapshot.createdAt === last.createdAt);
        q('insert into node_tombstones (project_id, id, snapshot, revisions, created_at, deleted_at) values (?,?,?,?,?,?)')
          .run(projectId, id, JSON.stringify(last), JSON.stringify(revisions), last.createdAt, at);
      }
      for (const e of q('select * from edges where project_id = ? and (from_id = ? or to_id = ?)').all(projectId, id, id) as Row[]) noteEdge(e, 'remove', at);
      q('delete from citations where project_id = ? and node_id = ?').run(projectId, id);
      q('delete from edges where project_id = ? and (from_id = ? or to_id = ?)').run(projectId, id, id);
      q('delete from nodes where project_id = ? and id = ?').run(projectId, id);
    });
  }

  function nodeHistory(projectId: string, id: string) {
    return (q('select rev, snapshot, at, by from node_history where project_id = ? and id = ? order by rev desc').all(projectId, id) as Row[])
      .map((r) => ({ rev: r.rev as number, snapshot: json<GraphNode>(r.snapshot, {} as GraphNode), at: r.at as string, by: r.by as string }));
  }

  function edges(projectId: string, filter: { from?: string; to?: string; type?: EdgeType | EdgeType[] } = {}): GraphEdge[] {
    const where = ['project_id = ?'];
    const args: string[] = [projectId];
    if (filter.from) { where.push('from_id = ?'); args.push(filter.from); }
    if (filter.to) { where.push('to_id = ?'); args.push(filter.to); }
    if (filter.type) {
      const list = Array.isArray(filter.type) ? filter.type : [filter.type];
      if (!list.length) return [];
      where.push(`type in (${list.map(() => '?').join(',')})`);
      args.push(...list);
    }
    return (q(`select * from edges where ${where.join(' and ')} order by created_at, rowid`).all(...args) as Row[]).map(rowToEdge);
  }

  function addEdge(projectId: string, from: string, to: string, type: EdgeType, note?: string): GraphEdge {
    const existing = q('select * from edges where project_id = ? and from_id = ? and to_id = ? and type = ?').get(projectId, from, to, type) as Row | undefined;
    if (existing) {
      if (note !== undefined && note !== existing.note) q('update edges set note = ? where id = ?').run(b(note), existing.id);
      return rowToEdge({ ...existing, note: note ?? existing.note });
    }
    const id = randomUUID();
    const at = now();
    return transaction(() => {
      q('insert into edges (id, project_id, from_id, to_id, type, note, created_at) values (?,?,?,?,?,?,?)').run(id, projectId, from, to, type, b(note), at);
      const row = q('select * from edges where id = ?').get(id) as Row;
      noteEdge(row, 'add', at);
      return rowToEdge(row);
    });
  }

  function removeEdge(projectId: string, edgeId: string): void {
    transaction(() => {
      const row = q('select * from edges where project_id = ? and id = ?').get(projectId, edgeId) as Row | undefined;
      if (!row) return;
      noteEdge(row, 'remove', now());
      q('delete from edges where project_id = ? and id = ?').run(projectId, edgeId);
    });
  }

  // ---------- stages ----------
  // The rail's automated count uses the live classification (the one the Automation screen and dashboard use), cached
  // until the project's nodes or edges change.
  const autoCache = new Map<string, { key: string; n: number }>();
  function automatedCount(projectId: string, stored: () => number): number {
    const f = q('select count(*) n, max(updated_at) u, sum(rev) r from nodes where project_id = ?').get(projectId) as Row;
    const e = q('select count(*) n from edges where project_id = ?').get(projectId) as Row;
    const key = `${f.n}|${f.u}|${f.r}|${e.n}`;
    const hit = autoCache.get(projectId);
    if (hit?.key === key) return hit.n;
    let n: number;
    try {
      const p = getProject(projectId);
      if (!p) return stored();
      n = [...planProject(repo as unknown as Repo, p.id, p.key).plans.values()].filter((x) => x.completeness === 'complete').length;
    } catch { return stored(); }
    autoCache.set(projectId, { key, n });
    return n;
  }

  const LIVE_EDGES = `select count(*) n from edges e
    join nodes a on a.project_id = e.project_id and a.id = e.from_id and a.status <> 'retired'
    join nodes z on z.project_id = e.project_id and z.id = e.to_id and z.status <> 'retired'
    where e.project_id = ?`;
  function stageCounts(projectId: string): { counts: Record<StageId, Record<string, number>>; stale: Record<string, number> } {
    const all = q("select kind, data, status, assumption, stage from nodes where project_id = ? and status <> 'retired'").all(projectId) as Row[];
    const c = (pred: (r: Row & { d: any }) => boolean) => parsed.filter(pred).length;
    const parsed: (Row & { d: any })[] = all.map((r) => ({ ...r, d: json<any>(r.data, {}) }));
    const kind = (k: NodeKind) => (r: Row) => r.kind === k;
    const backlogLevel = (lv: number[]) => (r: Row & { d: BacklogData }) => r.kind === 'backlog' && lv.includes(Number(r.d.level));
    const one = (sql: string, ...a: string[]) => Number(((q(sql).get(...a) as Row | undefined) ?? {}).n ?? 0);
    const stale: Record<string, number> = {};
    for (const r of parsed) if (r.status === 'stale') stale[r.stage] = (stale[r.stage] ?? 0) + 1;
    const questions = parsed.filter((r) => r.kind === 'question') as (Row & { d: QuestionData })[];
    const tests = parsed.filter((r) => r.kind === 'test') as (Row & { d: TestData })[];
    const stories = parsed.filter(backlogLevel([3]));
    const counts: Record<StageId, Record<string, number>> = {
      intake: {
        documents: one('select count(*) n from source_docs where project_id = ?', projectId),
        sentences: one(`select count(*) n from sentences s join source_docs d on d.id = s.doc_id
                        join source_doc_versions v on v.id = s.doc_version_id and v.version = d.current_version where d.project_id = ?`, projectId),
      },
      understand: { requirements: c(kind('requirement')), assumptions: c((r) => r.kind === 'requirement' && !!r.assumption) },
      quality: {
        questions: questions.length,
        questionsOpen: questions.filter((r) => !r.d.answer).length,
        questionsAnswered: questions.filter((r) => !!r.d.answer).length,
        blockingOpen: questions.filter((r) => !r.d.answer && r.d.blocking).length,
        // Links between live items only: a removed requirement's conflicts no longer count.
        conflicts: one(`${LIVE_EDGES} and e.type = 'conflicts'`, projectId),
        duplicates: one(`${LIVE_EDGES} and e.type = 'duplicates'`, projectId),
      },
      design: {
        capabilities: c(kind('capability')), components: c(kind('component')), interfaces: c(kind('interface')),
        dataElements: c(kind('data-element')), mappings: c(kind('mapping')), flows: c(kind('flow')), risks: c(kind('risk')), terms: c(kind('term')),
      },
      backlog: {
        epics: c(backlogLevel([0, 1])), features: c(backlogLevel([2])), stories: stories.length, subtasks: c(backlogLevel([4])),
        points: stories.reduce((s, r) => s + (Number(r.d.estimate?.points) || 0), 0),
      },
      tests: {
        tests: tests.length,
        positive: tests.filter((r) => r.d.type === 'positive').length,
        negative: tests.filter((r) => r.d.type === 'negative').length,
        boundary: tests.filter((r) => r.d.type === 'boundary').length,
        nonFunctional: tests.filter((r) => r.d.type === 'non-functional').length,
      },
      documents: { sections: c(kind('section')) },
      plan: { stories: stories.length, planned: stories.filter((r) => r.d.sprint !== undefined && r.d.sprint !== null).length },
      jira: { linked: one(`select count(*) n from jira_links j join nodes n on n.project_id = j.project_id and n.id = j.node_id where j.project_id = ? and n.status <> 'retired'`, projectId) },
      automation: { tests: tests.length, automated: automatedCount(projectId, () => tests.filter((r) => r.d.automation === 'complete').length) },
      progress: {
        runs: one('select count(*) n from test_runs where project_id = ?', projectId),
        results: one(`select count(*) n from test_results r left join test_runs t on t.id = r.run_id
                       where coalesce(r.project_id, t.project_id) = ?`, projectId),
        defectsOpen: parsed.filter((r) => r.kind === 'defect' && r.d.state === 'open').length,
      },
    };
    return { counts, stale };
  }

  function stages(projectId: string): StageStatus[] {
    const rows = new Map((q('select * from stages where project_id = ?').all(projectId) as Row[]).map((r) => [r.stage as string, r]));
    const { counts, stale } = stageCounts(projectId);
    return STAGES.map((s) => {
      const r = rows.get(s.stage);
      const st: StageStatus = { stage: s.stage, n: s.n, label: s.label, state: (r?.state ?? (s.stage === 'intake' ? 'ready' : 'locked')) as StageState, counts: counts[s.stage], staleCount: stale[s.stage] ?? 0 };
      if (r?.last_run_id) st.lastRunId = r.last_run_id;
      if (r?.approved_by) st.approvedBy = r.approved_by;
      if (r?.approved_at) st.approvedAt = r.approved_at;
      if (r?.error) st.error = r.error;
      return st;
    });
  }

  function setStage(projectId: string, stage: StageId, patch: Partial<Pick<StageStatus, 'state' | 'approvedBy' | 'approvedAt' | 'error' | 'lastRunId'>>): void {
    transaction(() => {
      q("insert into stages (project_id, stage, state) values (?, ?, 'locked') on conflict do nothing").run(projectId, stage);
      const cols: [string, keyof typeof patch][] = [['state', 'state'], ['approved_by', 'approvedBy'], ['approved_at', 'approvedAt'], ['error', 'error'], ['last_run_id', 'lastRunId']];
      for (const [col, k] of cols) {
        if (k in patch) q(`update stages set ${col} = ? where project_id = ? and stage = ?`).run(b(patch[k]), projectId, stage);
      }
    });
  }

  // ---------- secrets ----------
  const SECRET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

  const repo: CoreRepo = {
    listProjects: () => (q('select * from projects order by created_at').all() as Row[]).map(rowToProject),
    getProject, createProject, updateProject, deleteProject,

    listDocs: (projectId) => (q('select * from source_docs where project_id = ? order by created_at, rowid').all(projectId) as Row[]).map(rowToDoc),
    getDoc: (projectId, docId) => { const r = q('select * from source_docs where project_id = ? and id = ?').get(projectId, docId) as Row | undefined; return r ? rowToDoc(r) : undefined; },
    primaryDoc: (projectId) => { const r = q('select * from source_docs where project_id = ? and is_primary = 1').get(projectId) as Row | undefined; return r ? rowToDoc(r) : undefined; },
    saveDoc, saveDocVersion,
    getDocVersion: (docId, version) => { const r = q('select * from source_doc_versions where doc_id = ? and version = ?').get(docId, version) as Row | undefined; return r ? rowToVersion(r) : undefined; },
    listDocVersions: (docId) => (q('select * from source_doc_versions where doc_id = ? order by version').all(docId) as Row[]).map(rowToVersion),
    sentences: (docVersionId) => (q('select * from sentences where doc_version_id = ? order by idx').all(docVersionId) as Row[]).map(rowToSentence),
    sentence: (sentenceId) => { const r = q('select * from sentences where id = ?').get(sentenceId) as Row | undefined; return r ? rowToSentence(r) : undefined; },
    rawPath: (docVersionId) => { const r = q('select raw_path from source_doc_versions where id = ?').get(docVersionId) as Row | undefined; return r?.raw_path ?? undefined; },

    nodes, node, nextId, createNode, updateNode, deleteNode, nodeHistory, edges, addEdge, removeEdge,
    trace: (projectId, id) => buildTrace(repo, db, projectId, id),

    stages, setStage,
    saveRun: (run: Run) => {
      q(`insert into runs (id, project_id, stage, status, started_at, data) values (?,?,?,?,?,?)
         on conflict(id) do update set status = excluded.status, data = excluded.data`)
        .run(run.id, run.projectId, run.stage, run.status, run.startedAt ?? now(), JSON.stringify(run));
    },
    getRun: (id) => { const r = q('select data from runs where id = ?').get(id) as Row | undefined; return r ? json<Run | undefined>(r.data, undefined) : undefined; },

    getSetting: <T>(key: string, fallback: T): T => {
      const r = q('select value from settings where key = ?').get(key) as Row | undefined;
      return r ? json<T>(r.value, fallback) : fallback;
    },
    setSetting: (key, value) => {
      if (value === undefined) { q('delete from settings where key = ?').run(key); return; }
      q('insert into settings (key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(key, JSON.stringify(value));
    },
    getSecret: (name) => {
      const r = q('select iv, tag, ciphertext from secrets where name = ?').get(name) as Row | undefined;
      if (!r) return undefined;
      try { return unseal(opts.secretKey, { iv: r.iv, tag: r.tag, ciphertext: r.ciphertext }, name); } catch { return undefined; }
    },
    setSecret: (name, value) => {
      if (!SECRET_NAME.test(name)) throw new RepoError('invalid', 'A secret name is 1 to 64 letters, digits, dots, dashes or underscores.');
      if (value === null || value === '') { q('delete from secrets where name = ?').run(name); return; }
      const s = seal(opts.secretKey, value, name);
      q(`insert into secrets (name, iv, tag, ciphertext, updated_at) values (?,?,?,?,?)
         on conflict(name) do update set iv = excluded.iv, tag = excluded.tag, ciphertext = excluded.ciphertext, updated_at = excluded.updated_at`)
        .run(name, s.iv, s.tag, s.ciphertext, now());
    },
    hasSecret: (name) => !!q('select 1 from secrets where name = ?').get(name),
    secretNames: () => (q('select name, updated_at from secrets order by name').all() as Row[]).map((r) => ({ name: r.name, updatedAt: r.updated_at })),

    audit: (e) => {
      let userName = e.userName;
      if (!userName) {
        const u = q('select username from users where id = ?').get(e.userId) as Row | undefined;
        userName = u?.username ?? e.userId;
      }
      q('insert into audit (id, at, user_id, user_name, project_id, action, target, detail, model, prompt_version) values (?,?,?,?,?,?,?,?,?,?)')
        .run(randomUUID(), now(), e.userId, userName!, b(e.projectId), e.action, b(e.target), b(e.detail), b(e.model), b(e.promptVersion));
    },
    listAudit: ({ projectId, limit = 200, before, action }) => {
      const where: string[] = [];
      const args: (string | number)[] = [];
      if (projectId) { where.push('project_id = ?'); args.push(projectId); }
      if (before) { where.push('at < ?'); args.push(before); }
      if (action) { where.push('action = ?'); args.push(action); }
      args.push(Math.max(1, Math.min(1000, limit)));
      return (q(`select * from audit ${where.length ? 'where ' + where.join(' and ') : ''} order by at desc, rowid desc limit ?`).all(...args) as Row[]).map(rowToAudit);
    },
    transaction,
  };
  return repo;
}
