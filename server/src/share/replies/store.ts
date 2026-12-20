// Imported replies on record, so a review survives a refresh. Only what came back is stored (the reply text, the
// choice, notes from reading the file, unmatched text) and when each row was recorded; how each item stands in the
// graph is worked out again on every read.
import { randomBytes } from 'node:crypto';
import type { Ctx } from '../../context.ts';
import type { ReplyImport, ReplyRow, SharePack } from '../../../../shared/share.ts';
import type { ParseResult } from './common.ts';
import { itemNow } from './state.ts';

export interface StoredRow { ref: string; reply: string; choice?: string; notes: string[]; missing?: boolean; appliedAt?: string; appliedBy?: string }
export interface StoredImport {
  id: string; projectId: string; packId: string; source: ReplyImport['source']; fileName?: string;
  importedAt: string; importedBy: string; rows: StoredRow[]; unmatched: string[];
}

export function ensureReplyTable(ctx: Ctx): void {
  ctx.db.exec(`create table if not exists share_reply_imports (
    project_id text not null, id text not null, pack_id text not null, source text not null, file_name text,
    imported_at text not null, imported_by text not null, rows text not null, unmatched text not null,
    primary key (project_id, id))`);
}

interface Row { project_id: string; id: string; pack_id: string; source: string; file_name: string | null; imported_at: string; imported_by: string; rows: string; unmatched: string }
const fromRow = (r: Row): StoredImport => ({
  id: r.id, projectId: r.project_id, packId: r.pack_id, source: r.source as ReplyImport['source'], ...(r.file_name ? { fileName: r.file_name } : {}),
  importedAt: r.imported_at, importedBy: r.imported_by, rows: JSON.parse(r.rows) as StoredRow[], unmatched: JSON.parse(r.unmatched) as string[],
});

/** One stored row per pack item, in the pack's order: what came back, or a blank row when the item did not. */
export function rowsFrom(pack: SharePack, parsed: ParseResult): StoredRow[] {
  return pack.items.map((it) => {
    const f = parsed.found.get(it.ref);
    if (!f) return { ref: it.ref, reply: '', notes: [], missing: true };
    return { ref: it.ref, reply: f.reply, ...(f.choice ? { choice: f.choice } : {}), notes: f.warnings };
  });
}

export function saveImport(ctx: Ctx, imp: Omit<StoredImport, 'id'>): StoredImport {
  ensureReplyTable(ctx);
  const id = `RI-${randomBytes(5).toString('hex')}`;
  ctx.db.prepare('insert into share_reply_imports (project_id, id, pack_id, source, file_name, imported_at, imported_by, rows, unmatched) values (?,?,?,?,?,?,?,?,?)')
    .run(imp.projectId, id, imp.packId, imp.source, imp.fileName ?? null, imp.importedAt, imp.importedBy, JSON.stringify(imp.rows), JSON.stringify(imp.unmatched));
  return { ...imp, id };
}

export function getImport(ctx: Ctx, projectId: string, packId: string, id: string): StoredImport | undefined {
  ensureReplyTable(ctx);
  const r = ctx.db.prepare('select * from share_reply_imports where project_id = ? and upper(pack_id) = upper(?) and id = ?').get(projectId, packId, id) as Row | undefined;
  return r ? fromRow(r) : undefined;
}

export function listImports(ctx: Ctx, projectId: string, packId: string): StoredImport[] {
  ensureReplyTable(ctx);
  return (ctx.db.prepare('select * from share_reply_imports where project_id = ? and upper(pack_id) = upper(?) order by imported_at desc').all(projectId, packId) as unknown as Row[]).map(fromRow);
}

export function updateRows(ctx: Ctx, imp: StoredImport): void {
  ctx.db.prepare('update share_reply_imports set rows = ? where project_id = ? and id = ?').run(JSON.stringify(imp.rows), imp.projectId, imp.id);
}

export function deleteImport(ctx: Ctx, projectId: string, packId: string, id: string): boolean {
  ensureReplyTable(ctx);
  return Number(ctx.db.prepare('delete from share_reply_imports where project_id = ? and upper(pack_id) = upper(?) and id = ?').run(projectId, packId, id).changes) > 0;
}

/** The import as the API serves it: each row with how its item stands now. */
export function present(ctx: Ctx, pack: SharePack, imp: StoredImport): ReplyImport {
  const rows: ReplyRow[] = pack.items.map((it) => {
    const s = imp.rows.find((r) => r.ref === it.ref) ?? { ref: it.ref, reply: '', notes: [], missing: true };
    const now = itemNow(ctx.repo, pack.projectId, it);
    const notes = [...s.notes];
    if (s.missing) notes.unshift('This item did not come back in the reply.');
    if (now.warning && !s.appliedAt) notes.push(now.warning);
    return {
      ref: it.ref, itemKind: it.itemKind, prompt: it.prompt, state: now.state,
      ...(now.current ? { current: now.current } : {}),
      reply: s.reply, ...(s.choice ? { choice: s.choice } : {}),
      ...(notes.length ? { warning: notes.join(' ') } : {}),
      ...(s.appliedAt ? { appliedAt: s.appliedAt } : {}),
    };
  });
  return { id: imp.id, packId: imp.packId, source: imp.source, ...(imp.fileName ? { fileName: imp.fileName } : {}), importedAt: imp.importedAt, importedBy: imp.importedBy, rows, unmatched: imp.unmatched };
}
