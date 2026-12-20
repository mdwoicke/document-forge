// Share packs on record. A pack is a snapshot: the items it asks (with node revisions) are stored when it is made, so
// the pack stays the same after the graph changes. Ids are "<project key>-PK-<running number>", per project.
import type { Ctx } from '../context.ts';
import type { PackEdits, PackItem, PackKind, PackStatus, SharePack } from '../../../shared/share.ts';

export function ensurePackTable(ctx: Ctx): void {
  ctx.db.exec(`create table if not exists share_packs (
    project_id text not null, id text not null, seq integer not null, kind text not null,
    audience_key text not null, audience_label text not null, title text not null,
    reply_by text, note text, sender text, items text not null,
    created_at text not null, created_by text not null, status text not null,
    primary key (project_id, id))`);
  // the last number handed out per project, so a deleted pack's reference is never given to a new pack
  ctx.db.exec('create table if not exists share_pack_seq (project_id text primary key, last integer not null)');
  const cols = new Set((ctx.db.prepare('pragma table_info(share_packs)').all() as { name: string }[]).map((c) => c.name));
  for (const c of ['edits', 'edited_at', 'edited_by']) if (!cols.has(c)) ctx.db.exec(`alter table share_packs add column ${c} text`);
}

interface Row {
  project_id: string; id: string; seq: number; kind: string; audience_key: string; audience_label: string; title: string;
  reply_by: string | null; note: string | null; sender: string | null; items: string;
  created_at: string; created_by: string; status: string; edits: string | null; edited_at: string | null; edited_by: string | null;
}

const fromRow = (r: Row): SharePack => ({
  id: r.id, projectId: r.project_id, kind: r.kind as PackKind, audienceKey: r.audience_key, audienceLabel: r.audience_label,
  title: r.title, ...(r.reply_by ? { replyBy: r.reply_by } : {}), ...(r.note ? { note: r.note } : {}), ...(r.sender ? { from: r.sender } : {}),
  items: JSON.parse(r.items) as PackItem[],
  ...(r.edits ? { edits: JSON.parse(r.edits) as PackEdits } : {}), ...(r.edited_at ? { editedAt: r.edited_at } : {}), ...(r.edited_by ? { editedBy: r.edited_by } : {}),
  createdAt: r.created_at, createdBy: r.created_by, status: r.status as PackStatus,
});

export interface NewPack {
  projectId: string; kind: PackKind; audienceKey: string; audienceLabel: string; title: string;
  replyBy?: string; note?: string; from?: string; items: PackItem[]; createdBy: string;
  /** Wording changes made in the preview before saving. */
  edits?: PackEdits;
}

/** Store a new pack with the next running number for its project. */
export function createPack(ctx: Ctx, input: NewPack): SharePack {
  ensurePackTable(ctx);
  const project = ctx.repo.getProject(input.projectId);
  const key = project?.key ?? 'PRJ';
  const counted = ctx.db.prepare('select last from share_pack_seq where project_id = ?').get(input.projectId) as { last: number } | undefined;
  const stored = ctx.db.prepare('select max(seq) as m from share_packs where project_id = ?').get(input.projectId) as { m: number | null } | undefined;
  const seq = Math.max(counted?.last ?? 0, stored?.m ?? 0) + 1;
  ctx.db.prepare('insert into share_pack_seq (project_id, last) values (?, ?) on conflict(project_id) do update set last = excluded.last').run(input.projectId, seq);
  const id = `${key}-PK-${String(seq).padStart(3, '0')}`;
  const createdAt = new Date().toISOString();
  ctx.db.prepare(`insert into share_packs (project_id, id, seq, kind, audience_key, audience_label, title, reply_by, note, sender, items, created_at, created_by, status)
    values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    input.projectId, id, seq, input.kind, input.audienceKey, input.audienceLabel, input.title,
    input.replyBy ?? null, input.note ?? null, input.from ?? null, JSON.stringify(input.items), createdAt, input.createdBy, 'prepared',
  );
  if (input.edits && hasEdits(input.edits)) {
    ctx.db.prepare('update share_packs set edits = ?, edited_at = ?, edited_by = ? where project_id = ? and id = ?')
      .run(JSON.stringify(input.edits), createdAt, input.createdBy, input.projectId, id);
  }
  return getPack(ctx, input.projectId, id)!;
}

/** True when an edit set changes anything. */
export function hasEdits(e?: PackEdits): boolean {
  return !!e && (Object.keys(e.header ?? {}).length + Object.keys(e.blocks ?? {}).length + Object.keys(e.cells ?? {}).length) > 0;
}

export interface PackPatch {
  title?: string; items?: PackItem[]; status?: PackStatus;
  /** null clears the field. */
  replyBy?: string | null; note?: string | null; from?: string | null;
  /** Replaces the stored edits whole; {} (or null) goes back to the generated wording. */
  edits?: PackEdits | null;
  /** Who made the change (recorded with edits). */
  by?: string;
}

/** Change a saved pack. Returns the updated pack, or undefined when there is no such pack. */
export function updatePack(ctx: Ctx, projectId: string, id: string, patch: PackPatch): SharePack | undefined {
  ensurePackTable(ctx);
  const p = getPack(ctx, projectId, id);
  if (!p) return undefined;
  const sets: string[] = [];
  const vals: (string | null)[] = [];
  const set = (col: string, v: string | null) => { sets.push(`${col} = ?`); vals.push(v); };
  if (patch.title !== undefined) set('title', patch.title);
  if (patch.items !== undefined) set('items', JSON.stringify(patch.items));
  if (patch.status !== undefined) set('status', patch.status);
  if (patch.replyBy !== undefined) set('reply_by', patch.replyBy || null);
  if (patch.note !== undefined) set('note', patch.note || null);
  if (patch.from !== undefined) set('sender', patch.from || null);
  if (patch.edits !== undefined) {
    const keep = patch.edits && hasEdits(patch.edits);
    set('edits', keep ? JSON.stringify(patch.edits) : null);
    set('edited_at', new Date().toISOString());
    set('edited_by', patch.by ?? null);
  }
  if (sets.length) ctx.db.prepare(`update share_packs set ${sets.join(', ')} where project_id = ? and id = ?`).run(...vals, projectId, p.id);
  return getPack(ctx, projectId, p.id);
}

/** A pack by id (case-insensitive), or undefined. */
export function getPack(ctx: Ctx, projectId: string, id: string): SharePack | undefined {
  ensurePackTable(ctx);
  const r = ctx.db.prepare('select * from share_packs where project_id = ? and upper(id) = upper(?)').get(projectId, id) as Row | undefined;
  return r ? fromRow(r) : undefined;
}

/** Every pack of a project, newest first. */
export function listPacks(ctx: Ctx, projectId: string): SharePack[] {
  ensurePackTable(ctx);
  return (ctx.db.prepare('select * from share_packs where project_id = ? order by seq desc').all(projectId) as unknown as Row[]).map(fromRow);
}

/** Change a pack's status. Returns the updated pack, or undefined when there is no such pack. */
export function setPackStatus(ctx: Ctx, projectId: string, id: string, status: PackStatus): SharePack | undefined {
  ensurePackTable(ctx);
  const p = getPack(ctx, projectId, id);
  if (!p) return undefined;
  ctx.db.prepare('update share_packs set status = ? where project_id = ? and id = ?').run(status, projectId, p.id);
  return getPack(ctx, projectId, p.id);
}

/** Remove a pack. Returns false when there was none. Its running number is never reused. */
export function deletePack(ctx: Ctx, projectId: string, id: string): boolean {
  ensurePackTable(ctx);
  const p = getPack(ctx, projectId, id);
  if (!p) return false;
  ctx.db.prepare('delete from share_packs where project_id = ? and id = ?').run(projectId, p.id);
  return true;
}
