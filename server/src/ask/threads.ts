// The saved conversations: one thread per person and project. The column is called project_id on purpose:
// deleting a project clears every table that has one (db/repo.ts deleteProject), and the foreign key backs that up.
import type { DatabaseSync } from 'node:sqlite';
import type { AskTurn } from '../../../shared/ask.ts';

export const MAX_TURNS = 60;

export function ensureThreadTables(db: DatabaseSync): void {
  db.exec(`create table if not exists ask_turns (
    seq integer primary key,
    project_id text not null references projects(id) on delete cascade,
    user_id text not null,
    turn text not null)`);
  db.exec('create index if not exists ask_turns_thread on ask_turns(project_id, user_id, seq)');
}

export function loadTurns(db: DatabaseSync, projectId: string, userId: string): AskTurn[] {
  const rows = db.prepare('select turn from ask_turns where project_id = ? and user_id = ? order by seq').all(projectId, userId) as { turn: string }[];
  const out: AskTurn[] = [];
  for (const r of rows) { try { out.push(JSON.parse(r.turn) as AskTurn); } catch { /* an unreadable turn is left out */ } }
  return out;
}

/** Add turns and keep the newest MAX_TURNS of the thread. Call inside a transaction. */
export function saveTurns(db: DatabaseSync, projectId: string, userId: string, turns: AskTurn[]): void {
  const ins = db.prepare('insert into ask_turns (project_id, user_id, turn) values (?, ?, ?)');
  for (const t of turns) ins.run(projectId, userId, JSON.stringify(t));
  db.prepare(`delete from ask_turns where project_id = ? and user_id = ? and seq not in
    (select seq from ask_turns where project_id = ? and user_id = ? order by seq desc limit ?)`).run(projectId, userId, projectId, userId, MAX_TURNS);
}

export function clearTurns(db: DatabaseSync, projectId: string, userId: string): void {
  db.prepare('delete from ask_turns where project_id = ? and user_id = ?').run(projectId, userId);
}
