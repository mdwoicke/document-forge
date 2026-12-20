// What the question queue stores and reads beside the graph: one follow-up time per project, kept only once a person
// saves it, and the facts about packs and quality gate runs that other parts of the app already record. Who saved the
// number is kept for the audit trail only: readers get the role and the date, never the name.
import type { DatabaseSync } from 'node:sqlite';
import type { Ctx } from '../context.ts';
import type { User } from '../../../shared/types.ts';
import { DEFAULT_FOLLOW_UP_DAYS, type FollowUp } from '../../../shared/questionqueue.ts';
import { dayOf, type HistoryRow } from './clock.ts';

const hasTable = (db: DatabaseSync, name: string) => !!db.prepare("select name from sqlite_master where type = 'table' and name = ?").get(name);

/** Called once, when the routes are registered. */
export function ensureQueueTable(db: DatabaseSync): void {
  db.exec(`create table if not exists question_queue_settings (
    project_id text primary key, follow_up_days integer not null,
    set_by text not null, set_by_name text not null, set_role text not null, set_at text not null)`);
}

/** The saved number, or the placeholder. Never writes. */
export function readFollowUp(db: DatabaseSync, projectId: string): FollowUp {
  const r = hasTable(db, 'question_queue_settings')
    ? db.prepare('select follow_up_days, set_role, set_at from question_queue_settings where project_id = ?').get(projectId) as { follow_up_days: number; set_role: string; set_at: string } | undefined
    : undefined;
  return r ? { days: r.follow_up_days, confirmed: true, setByRole: r.set_role, setAt: dayOf(r.set_at) } : { days: DEFAULT_FOLLOW_UP_DAYS, confirmed: false };
}

/** Saving a number confirms it, even when it is the placeholder's own. */
export function saveFollowUp(db: DatabaseSync, projectId: string, days: number, user: User, now = new Date()): FollowUp {
  db.prepare(`insert into question_queue_settings (project_id, follow_up_days, set_by, set_by_name, set_role, set_at) values (?,?,?,?,?,?)
    on conflict (project_id) do update set follow_up_days = excluded.follow_up_days, set_by = excluded.set_by, set_by_name = excluded.set_by_name,
      set_role = excluded.set_role, set_at = excluded.set_at`).run(projectId, days, user.id, user.displayName, user.role, now.toISOString());
  return readFollowUp(db, projectId);
}

const textOrNone = (v: unknown) => v === undefined || v === null || typeof v === 'string';
/** A saved state the clock can read: an object with the question's own data. Anything else counts as a missing row. */
function isQuestion(s: unknown): s is HistoryRow['snapshot'] {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return false;
  const d = (s as { data?: unknown }).data as Record<string, unknown> | undefined;
  return !!d && typeof d === 'object' && !Array.isArray(d) && typeof d.question === 'string'
    && [d.answer, d.addressedTo, d.readdressedTo, d.answeredAt, (s as { createdAt?: unknown }).createdAt].every(textOrNone);
}

/** The history of every question still in the project, in one read. Who made a change is not read. */
export function questionHistory(db: DatabaseSync, projectId: string): Map<string, HistoryRow[]> {
  const rows = db.prepare(`select h.id, h.rev, h.snapshot, h.at from node_history h join nodes n on n.project_id = h.project_id and n.id = h.id
    where h.project_id = ? and n.kind = 'question' order by h.id, h.rev`).all(projectId) as { id: string; rev: number; snapshot: string; at: string }[];
  const out = new Map<string, HistoryRow[]>();
  for (const r of rows) {
    let snapshot: unknown;
    try { snapshot = JSON.parse(r.snapshot); } catch { continue; } // an unreadable row counts as a missing one
    if (!isQuestion(snapshot)) continue;
    (out.get(r.id) ?? out.set(r.id, []).get(r.id)!).push({ rev: Number(r.rev), snapshot, at: r.at });
  }
  return out;
}

/** Pack id -> when it was last exported, from the audit trail. */
export function packExports(db: DatabaseSync, projectId: string): Map<string, string> {
  const rows = db.prepare("select target, max(at) as at from audit where project_id = ? and action = 'share.pack-export' and target is not null group by target").all(projectId) as { target: string; at: string }[];
  return new Map(rows.map((r) => [r.target, r.at]));
}

/** Pack id -> when a reply to it was last imported. */
export function packReplies(db: DatabaseSync, projectId: string): Map<string, string> {
  if (!hasTable(db, 'share_reply_imports')) return new Map();
  const rows = db.prepare('select pack_id, max(imported_at) as at from share_reply_imports where project_id = ? group by pack_id').all(projectId) as { pack_id: string; at: string }[];
  return new Map(rows.map((r) => [r.pack_id, r.at]));
}

/** Finished runs of the quality stage. */
export function qualityRuns(ctx: Ctx, projectId: string): { count: number; lastAt?: string } {
  const r = ctx.db.prepare("select count(*) as n, max(started_at) as at from runs where project_id = ? and stage = 'quality' and status = 'succeeded'").get(projectId) as { n: number; at: string | null };
  return { count: Number(r.n), ...(r.at ? { lastAt: dayOf(r.at) } : {}) };
}
