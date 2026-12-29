// The tables of Quick-fire cards. The column is called project_id on purpose: deleting a project clears every table that
// has one (db/repo.ts deleteProject). A card is a proposal beside the graph: only a pick or an undo writes to a question.
import type { DatabaseSync } from 'node:sqlite';
import type { CardState, HeldStory, QuickCard } from '../../../shared/quickfire.ts';
import type { QuestionData, Role } from '../../../shared/types.ts';
import type { Draft } from './rules.ts';

/** What the card was dealt from. When any of it differs now, the card is out of date. */
export interface Basis { question?: { id: string; rev: number; createdAt: string }; requirements: { id: string; statement: string }[] }
export interface Content extends Draft { questionId?: string; question: string; why: string; requirementIds: string[]; origin: QuickCard['origin']; model?: string }
export interface PickRow {
  reading: 'A' | 'B'; byId: string; by: string; byRole: Role; at: string; questionId: string; added: boolean;
  /** the question as it was, for undo; absent when the pick added it */
  before?: { data: QuestionData; assumption: boolean };
  /** the question right after the pick: undo is only safe while it is still this one */
  rev: number; createdAt: string;
  /** the stories it held up, by the holds rule, the moment before */
  held: HeldStory[];
}
export interface FlagRow { byId: string; by: string; byRole: Role; at: string; note?: string }
export interface CardRow { id: string; key: string; state: Exclude<CardState, 'stale'>; content: Content; basis: Basis; pick?: PickRow; flag?: FlagRow; dealtAt: string }
export interface Refused { questionId: string; rev: number; createdAt: string; text: string }

export function ensureQuickfireTables(db: DatabaseSync): void {
  db.exec(`create table if not exists quickfire_cards (
    id text primary key, project_id text not null references projects(id) on delete cascade, card_key text not null, state text not null,
    content text not null, basis text not null, pick text, flag text, dealt_at text not null, unique (project_id, card_key));
  create table if not exists quickfire_refused (
    project_id text not null references projects(id) on delete cascade, question_id text not null, rev integer not null, created_at text not null, text text not null,
    primary key (project_id, question_id));
  create table if not exists quickfire_deals (project_id text primary key references projects(id) on delete cascade, at text not null)`);
}

type Raw = Record<string, string | number | null>;
const opt = (v: string | number | null) => (v ? JSON.parse(v as string) : undefined);

export function quickfireStore(db: DatabaseSync, projectId: string) {
  return {
    list: (): CardRow[] => (db.prepare('select * from quickfire_cards where project_id = ? order by rowid').all(projectId) as Raw[]).map((r) => ({
      id: r.id as string, key: r.card_key as string, state: r.state as CardRow['state'], content: JSON.parse(r.content as string), basis: JSON.parse(r.basis as string),
      pick: opt(r.pick), flag: opt(r.flag), dealtAt: r.dealt_at as string,
    })),
    /** Adds the card, or puts it in place of the one with the same key. */
    put(c: CardRow): void {
      db.prepare('delete from quickfire_cards where project_id = ? and card_key = ?').run(projectId, c.key);
      db.prepare('insert into quickfire_cards (id, project_id, card_key, state, content, basis, pick, flag, dealt_at) values (?,?,?,?,?,?,?,?,?)')
        .run(c.id, projectId, c.key, c.state, JSON.stringify(c.content), JSON.stringify(c.basis), c.pick ? JSON.stringify(c.pick) : null, c.flag ? JSON.stringify(c.flag) : null, c.dealtAt);
    },
    remove(id: string): void { db.prepare('delete from quickfire_cards where project_id = ? and id = ?').run(projectId, id); },
    refused: (): Refused[] => (db.prepare('select * from quickfire_refused where project_id = ?').all(projectId) as Raw[]).map((r) => ({ questionId: r.question_id as string, rev: r.rev as number, createdAt: r.created_at as string, text: r.text as string })),
    refuse(r: Refused): void { db.prepare('insert or replace into quickfire_refused (project_id, question_id, rev, created_at, text) values (?,?,?,?,?)').run(projectId, r.questionId, r.rev, r.createdAt, r.text); },
    dealtAt: (): string | undefined => (db.prepare('select at from quickfire_deals where project_id = ?').get(projectId) as { at: string } | undefined)?.at,
    markDealt(at: string): void { db.prepare('insert or replace into quickfire_deals (project_id, at) values (?,?)').run(projectId, at); },
  };
}
export type QuickfireStore = ReturnType<typeof quickfireStore>;
