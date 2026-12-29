// The playground's own tables: the decision table rows, the saved members, and what the last draft said. Each has a
// project_id column, so deleting a project clears them (db/repo.ts deleteProject).
import type { DatabaseSync } from 'node:sqlite';
import type { Member, PlayCase, RuleOrigin, RuleStatus, SkippedRequirement } from '../../../shared/ruleplay.ts';
import type { FieldRule } from './fields.ts';

export interface StoredRule extends FieldRule {
  id: string; origin: RuleOrigin; status: RuleStatus; note?: string;
  /** The requirement's wording when the rule was drafted, or when a person last confirmed or edited it. */
  statement: string;
  confirmedBy?: string; confirmedAt?: string;
}
export interface StoredCase extends Omit<PlayCase, 'stillHolds'> { key: string }
export interface DraftMeta { draftedAt?: string; notes: string[]; skipped: SkippedRequirement[] }

export function ensureRuleplayTables(db: DatabaseSync): void {
  db.exec(`create table if not exists ruleplay_rules (
    project_id text not null references projects(id) on delete cascade, id text not null, position integer not null, data text not null, primary key (project_id, id))`);
  db.exec(`create table if not exists ruleplay_cases (
    project_id text not null references projects(id) on delete cascade, id text not null, case_key text not null, saved_at text not null, data text not null,
    primary key (project_id, id), unique (project_id, case_key))`);
  db.exec('create table if not exists ruleplay_meta (project_id text primary key references projects(id) on delete cascade, data text not null)');
}

type Row = { data: string };
const all = <T>(rows: unknown[]): T[] => (rows as Row[]).flatMap((r) => { try { return [JSON.parse(r.data) as T]; } catch { return []; } }); // an unreadable row is left out

export function ruleplayStore(db: DatabaseSync, projectId: string) {
  return {
    rules: (): StoredRule[] => all(db.prepare('select data from ruleplay_rules where project_id = ? order by position, id').all(projectId)),
    /** The whole table, in this order. */
    replaceRules(list: StoredRule[]): void {
      db.prepare('delete from ruleplay_rules where project_id = ?').run(projectId);
      const add = db.prepare('insert into ruleplay_rules (project_id, id, position, data) values (?,?,?,?)');
      list.forEach((r, i) => add.run(projectId, r.id, i, JSON.stringify(r)));
    },
    saveRule(r: StoredRule): void { db.prepare('update ruleplay_rules set data = ? where project_id = ? and id = ?').run(JSON.stringify(r), projectId, r.id); },
    cases: (): StoredCase[] => all(db.prepare('select data from ruleplay_cases where project_id = ? order by saved_at desc, rowid desc').all(projectId)),
    /** Adds a case, or gives back the one already saved under the same key. */
    addCase(c: StoredCase): { saved: StoredCase; added: boolean } {
      const had = all<StoredCase>(db.prepare('select data from ruleplay_cases where project_id = ? and case_key = ?').all(projectId, c.key))[0];
      if (had) return { saved: had, added: false };
      db.prepare('insert into ruleplay_cases (project_id, id, case_key, saved_at, data) values (?,?,?,?,?)').run(projectId, c.id, c.key, c.savedAt, JSON.stringify(c));
      return { saved: c, added: true };
    },
    updateCase(c: StoredCase): void { db.prepare('update ruleplay_cases set data = ? where project_id = ? and id = ?').run(JSON.stringify(c), projectId, c.id); },
    removeCase: (id: string): boolean => Number(db.prepare('delete from ruleplay_cases where project_id = ? and id = ?').run(projectId, id).changes) > 0,
    meta(): DraftMeta {
      const r = all<DraftMeta>(db.prepare('select data from ruleplay_meta where project_id = ?').all(projectId))[0];
      return { draftedAt: r?.draftedAt, notes: r?.notes ?? [], skipped: r?.skipped ?? [] };
    },
    setMeta(m: DraftMeta): void { db.prepare('insert into ruleplay_meta (project_id, data) values (?,?) on conflict(project_id) do update set data = excluded.data').run(projectId, JSON.stringify(m)); },
  };
}
export type RuleplayStore = ReturnType<typeof ruleplayStore>;
/** One key per member, so the same member is not saved twice by hand. */
export const memberKey = (m: Member) => `member:${JSON.stringify(Object.entries(m).sort(([a], [b]) => (a < b ? -1 : 1)))}`;
