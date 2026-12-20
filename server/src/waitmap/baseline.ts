// The plan as a person saved it, to compare with later. Only POST /baselines writes one; the newest is the one compared
// with. A stored baseline that cannot be read is treated as absent, with a note, never as an error.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { BaselineInfo, BaselineSnapshot } from '../../../shared/waitmap.ts';
import type { User } from '../../../shared/types.ts';
import { ensureWaitMapTables } from './store.ts';

interface Raw { id: string; saved_at: string; saved_role: string; note: string | null }
const info = (r: Raw): BaselineInfo => ({ id: r.id, savedAt: r.saved_at, savedRole: r.saved_role, ...(r.note ? { note: r.note } : {}) });

/** Newest first. */
export function listBaselines(db: DatabaseSync, projectId: string): BaselineInfo[] {
  ensureWaitMapTables(db);
  return (db.prepare('select id, saved_at, saved_role, note from waitmap_baselines where project_id = ? order by saved_at desc, rowid desc').all(projectId) as unknown as Raw[]).map(info);
}

export function saveBaseline(db: DatabaseSync, projectId: string, snapshot: BaselineSnapshot, by: User, note?: string, at = new Date().toISOString()): BaselineInfo {
  ensureWaitMapTables(db);
  const id = randomUUID();
  db.prepare('insert into waitmap_baselines (id, project_id, saved_at, saved_by, saved_by_name, saved_role, note, snapshot) values (?,?,?,?,?,?,?,?)')
    .run(id, projectId, at, by.id, by.displayName, by.role, note ?? null, JSON.stringify(snapshot));
  return { id, savedAt: at, savedRole: by.role, ...(note ? { note } : {}) };
}

const Story = z.object({ sprint: z.number().nullable(), lane: z.enum(['sprint', 'after-go-live', 'not-placed']), born: z.string().optional() });
const Delivery = z.object({ label: z.string(), date: z.string(), party: z.string().optional(), parts: z.array(z.string()).optional() });
const Sprint = z.object({ number: z.number(), start: z.string(), end: z.string() });
const Question = z.object({ born: z.string(), hash: z.string() });
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * A snapshot with every part present, whatever an older version of the app stored. Undefined when it is not one.
 * Entries that do not fit are left out one by one and named in `unread`, so nothing is made up about them.
 */
export function readSnapshot(text: string): { snapshot: BaselineSnapshot; unread: Set<string> } | undefined {
  let s: unknown;
  try { s = JSON.parse(text); } catch { return undefined; }
  if (!isObject(s) || !isObject(s.plan) || !isObject(s.stories)) return undefined;
  const unread = new Set<string>();
  const one = <T>(name: string, schema: z.ZodType<T>, v: unknown, none: T): T => {
    if (v === undefined) return none;
    const r = schema.safeParse(v);
    if (!r.success) unread.add(name);
    return r.success ? r.data : none;
  };
  const list = <T>(name: string, schema: z.ZodType<T>, v: unknown): T[] => {
    if (v !== undefined && !Array.isArray(v)) unread.add(name);
    return (Array.isArray(v) ? v : []).flatMap((x) => { const r = schema.safeParse(x); if (!r.success) unread.add(name); return r.success ? [r.data] : []; });
  };
  const record = <T>(name: string, schema: z.ZodType<T>, v: unknown): Record<string, T> => {
    if (v !== undefined && !isObject(v)) unread.add(name);
    return Object.fromEntries(Object.entries(isObject(v) ? v : {}).flatMap(([id, x]) => { const r = schema.safeParse(x); if (!r.success) unread.add(`${name}:${id}`); return r.success ? [[id, r.data] as const] : []; }));
  };
  const p = s.plan; const jira = one<Record<string, unknown>>('jira', z.record(z.string(), z.unknown()), s.jira, {});
  const readAt = one('jira:readAt', z.string(), jira.readAt, '');
  return {
    snapshot: {
      plan: {
        goLive: one('plan:goLive', z.string(), p.goLive, ''), lastSprint: one('plan:lastSprint', z.number(), p.lastSprint, 0), sprintStartDate: one('plan:sprintStartDate', z.string(), p.sprintStartDate, ''),
        sprintLengthDays: one('plan:sprintLengthDays', z.number(), p.sprintLengthDays, 0), sprints: list('plan:sprints', Sprint, p.sprints),
      },
      stories: record('stories', Story, s.stories), deliveries: record('deliveries', Delivery, s.deliveries), holds: record('holds', z.array(z.string()), s.holds),
      ...(s.questions === undefined ? {} : { questions: record('questions', Question, s.questions) }),
      jira: { ...(readAt ? { readAt } : {}), due: record('jira:due', z.string(), jira.due) }, links: list('links', z.string(), s.links),
    },
    unread,
  };
}

export function newestBaseline(db: DatabaseSync, projectId: string): { info: BaselineInfo; snapshot?: BaselineSnapshot; unread?: Set<string> } | undefined {
  ensureWaitMapTables(db);
  const r = db.prepare('select id, saved_at, saved_role, note, snapshot from waitmap_baselines where project_id = ? order by saved_at desc, rowid desc limit 1').get(projectId) as (Raw & { snapshot: string }) | undefined;
  if (!r) return undefined;
  return { info: info(r), ...readSnapshot(r.snapshot) };
}
