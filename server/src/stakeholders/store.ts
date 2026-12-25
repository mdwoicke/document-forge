// Names of stakeholders read from a document BEFORE it is scrubbed. With scrub profile 2 (every upload since staff
// names were added to the scrubber) these names are also replaced in the stored sentences and so in everything sent to
// a model. Documents scrubbed with profile 1 (uploaded earlier, and the shipped sample) still hold staff names in their
// stored text; the register says so per document. Rules for this table: names, roles and organisations are encrypted
// at rest with the data key (FORGE_SECRET_KEY or data/secret.key), stay on this machine, are shown only to signed-in
// users, are never logged or audited, and nothing in server/src/pipeline or server/src/providers reads this table
// (store.test.ts checks that). The unscrubbed text itself is not kept.
import type { DatabaseSync } from 'node:sqlite';
import type { Sentence } from '../../../shared/types.ts';
import type { Ctx } from '../context.ts';
import { loadSecretKey, open, seal } from '../auth/crypto.ts';
import { extractStakeholders, type CapturedName } from './extract.ts';

const TABLE = 'stakeholder_capture';
const keys = new Map<string, Buffer>();
/** The data key, also used for what people type on Plan > Stakeholders (edits-store.ts). */
export const keyFor = (dataDir: string) => keys.get(dataDir) ?? keys.set(dataDir, loadSecretKey(dataDir)).get(dataDir)!;
const aad = (projectId: string, docId: string) => `stakeholder-name:${projectId}:${docId}`;
const fieldAad = (field: 'role' | 'organisation', projectId: string, docId: string) => `stakeholder-${field}:${projectId}:${docId}`;
const ENC = 'enc1:';
/** Role and organisation are stored as "enc1:<iv>.<tag>.<ciphertext>". */
function sealField(key: Buffer, value: string | undefined, field: 'role' | 'organisation', projectId: string, docId: string): string | null {
  if (value == null) return null;
  const s = seal(key, value, fieldAad(field, projectId, docId));
  return `${ENC}${s.iv}.${s.tag}.${s.ciphertext}`;
}
/** Plain text from rows written before these fields were encrypted is returned as it is (and encrypted on next start). */
function openField(key: Buffer, stored: unknown, field: 'role' | 'organisation', projectId: string, docId: string): string | undefined {
  if (stored == null) return undefined;
  const v = String(stored);
  if (!v.startsWith(ENC)) return v;
  const [iv, tag, ciphertext] = v.slice(ENC.length).split('.');
  return open(key, { iv, tag, ciphertext }, fieldAad(field, projectId, docId));
}
const migrated = new WeakSet<object>();
/** Encrypt role and organisation in rows written before they were encrypted. Runs once per database connection. */
function encryptPlainFields(db: DatabaseSync, key: Buffer, force = false): void {
  if (migrated.has(db) && !force) return;
  migrated.add(db);
  const rows = db.prepare(`select rowid, project_id, doc_id, role, organisation from ${TABLE} where (role is not null and role not like 'enc1:%') or (organisation is not null and organisation not like 'enc1:%')`).all() as Record<string, string | number | null>[];
  const upd = db.prepare(`update ${TABLE} set role = ?, organisation = ? where rowid = ?`);
  for (const r of rows) {
    const p = String(r.project_id); const d = String(r.doc_id);
    const role = r.role == null ? null : String(r.role).startsWith(ENC) ? String(r.role) : sealField(key, String(r.role), 'role', p, d);
    const org = r.organisation == null ? null : String(r.organisation).startsWith(ENC) ? String(r.organisation) : sealField(key, String(r.organisation), 'organisation', p, d);
    upd.run(role, org, Number(r.rowid));
  }
}

export function ensureCaptureTable(db: DatabaseSync): void {
  db.exec(`create table if not exists ${TABLE} (
    project_id text not null, doc_id text not null, version integer not null, sentence_id text not null, idx integer not null,
    name_iv text not null, name_tag text not null, name_ct text not null,
    role text, organisation text, source text not null, captured_at text not null
  )`);
  db.exec(`create index if not exists ${TABLE}_doc on ${TABLE} (project_id, doc_id)`);
  // which document versions have been read, so a document with no names in it does not ask to be uploaded again
  db.exec(`create table if not exists ${TABLE}_read (project_id text not null, doc_id text not null, version integer not null, read_at text not null, primary key (project_id, doc_id, version))`);
}

/**
 * Read the named people in one document version from its unscrubbed sentences, in memory. Pure: the caller
 * decides where the result goes. Only named people are kept; roles without a name come from the stored text later.
 */
export function captureNames(doc: { id: string; name: string; version: number; sentences: Sentence[] }): CapturedName[] {
  const reg = extractStakeholders({ docs: [{ id: doc.id, name: doc.name, versions: [{ version: doc.version, sentences: doc.sentences }] }], memory: {} });
  const out: CapturedName[] = [];
  for (const s of reg.stakeholders) {
    if (s.nameStatus !== 'named' || !s.name) continue;
    for (const m of s.mentions) out.push({ docId: doc.id, version: doc.version, sentenceId: m.sentenceId, idx: m.idx, name: s.name, role: s.role, organisation: s.organisation, source: m.source });
  }
  return out;
}

/** Encrypt any plain role or organisation left by an earlier build. Called when the server starts (routes/plan.ts). */
export function encryptStoredFields(ctx: Pick<Ctx, 'db' | 'dataDir'>): void {
  ensureCaptureTable(ctx.db);
  encryptPlainFields(ctx.db, keyFor(ctx.dataDir), true);
}

/** Replace what is stored for one document version. */
export function saveCaptured(ctx: Pick<Ctx, 'db' | 'dataDir'>, projectId: string, docId: string, version: number, names: CapturedName[], now = new Date().toISOString()): void {
  ensureCaptureTable(ctx.db);
  const key = keyFor(ctx.dataDir);
  encryptPlainFields(ctx.db, key);
  ctx.db.prepare(`delete from ${TABLE} where project_id = ? and doc_id = ? and version = ?`).run(projectId, docId, version);
  ctx.db.prepare(`insert or replace into ${TABLE}_read (project_id, doc_id, version, read_at) values (?,?,?,?)`).run(projectId, docId, version, now);
  const ins = ctx.db.prepare(`insert into ${TABLE} (project_id, doc_id, version, sentence_id, idx, name_iv, name_tag, name_ct, role, organisation, source, captured_at) values (?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (const n of names) {
    const s = seal(key, n.name, aad(projectId, docId));
    ins.run(projectId, docId, version, n.sentenceId, n.idx, s.iv, s.tag, s.ciphertext, sealField(key, n.role, 'role', projectId, docId), sealField(key, n.organisation, 'organisation', projectId, docId), n.source, now);
  }
}

/** Everything captured for a project, names decrypted. Rows that fail to decrypt (a replaced key) are skipped. */
export function loadCaptured(ctx: Pick<Ctx, 'db' | 'dataDir'>, projectId: string): CapturedName[] {
  ensureCaptureTable(ctx.db);
  const key = keyFor(ctx.dataDir);
  encryptPlainFields(ctx.db, key);
  const rows = ctx.db.prepare(`select * from ${TABLE} where project_id = ? order by doc_id, version, idx`).all(projectId) as Record<string, string | number | null>[];
  const out: CapturedName[] = [];
  for (const r of rows) {
    try {
      const name = open(key, { iv: String(r.name_iv), tag: String(r.name_tag), ciphertext: String(r.name_ct) }, aad(projectId, String(r.doc_id)));
      out.push({ docId: String(r.doc_id), version: Number(r.version), sentenceId: String(r.sentence_id), idx: Number(r.idx), name,
        role: openField(key, r.role, 'role', projectId, String(r.doc_id)), organisation: openField(key, r.organisation, 'organisation', projectId, String(r.doc_id)), source: String(r.source) });
    } catch { /* unreadable with this key */ }
  }
  return out;
}

/** Documents (and versions) that have had their names read. */
export function capturedDocs(ctx: Pick<Ctx, 'db'>, projectId: string): { docId: string; version: number }[] {
  ensureCaptureTable(ctx.db);
  return ctx.db.prepare(`select doc_id as docId, version from ${TABLE}_read where project_id = ?`).all(projectId) as { docId: string; version: number }[];
}
