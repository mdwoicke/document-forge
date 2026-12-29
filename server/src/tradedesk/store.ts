// The scope_trades table: every trade recorded on the desk, with who proposed it, who agreed and what became of it. The
// column is called project_id on purpose: deleting a project clears every table that has one (db/repo.ts deleteProject).
// Rows are never deleted by the desk, so the log is the record. An applied trade is also what the planner reads
// (heldStories, through loadGraph in docs/graph.ts): there is no second copy that could disagree with it.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Role, User } from '../../../shared/types.ts';
import { byId, heldReason, type DeskDate, type OddsBasis, type Person, type Trade, type TradeCounts, type TradeItem, type TradeState } from '../../../shared/tradedesk.ts';

export function ensureTradeTables(db: DatabaseSync): void {
  db.exec(`create table if not exists scope_trades (
    id text primary key, project_id text not null, number integer not null, state text not null,
    items text not null, stories text not null, date text not null, odds_before real not null, odds_after real not null,
    odds_basis text not null, counts text not null, note text,
    proposed_by text not null, proposed text not null, withdrawn text, applied text, undone text,
    unique (project_id, number))`);
  db.exec(`create table if not exists scope_trade_agreements (
    project_id text not null, trade_id text not null, user_id text not null, name text not null, role text not null, at text not null,
    primary key (trade_id, user_id))`);
}

export const personOf = (u: User, at = new Date().toISOString()): Person => ({ name: u.displayName, role: u.role, at });
/** A story of a trade, with when it was created: a story made anew under the same number is a different story. */
export interface TradedStory { id: string; born: string }
export interface NewTrade { items: TradeItem[]; stories: TradedStory[]; date: Trade['date']; oddsBefore: number; oddsAfter: number; oddsBasis: OddsBasis['kind']; counts: TradeCounts; note?: string }

type Raw = Record<string, string | number | null>;
const parse = <T>(v: string | number | null): T => JSON.parse(v as string) as T;

export function tradeStore(db: DatabaseSync, projectId: string) {
  ensureTradeTables(db);
  const agreements = (id: string, viewer?: string) => (db.prepare('select * from scope_trade_agreements where trade_id = ? and project_id = ? order by at, rowid').all(id, projectId) as Raw[])
    .map((r) => ({ name: r.name as string, role: r.role as Role, at: r.at as string, ...(viewer && r.user_id === viewer ? { you: true } : {}) }));
  const read = (r: Raw, viewer?: string): Trade => ({
    id: r.id as string, number: r.number as number, state: r.state as TradeState, items: parse(r.items), storyIds: parse<TradedStory[]>(r.stories).map((s) => s.id).sort(byId),
    date: parse<{ date: string; basis: DeskDate['basis']; label: string }>(r.date), oddsBefore: r.odds_before as number, oddsAfter: r.odds_after as number,
    oddsBasis: r.odds_basis as OddsBasis['kind'], counts: parse(r.counts), ...(r.note ? { note: r.note as string } : {}),
    proposed: parse(r.proposed), agreed: agreements(r.id as string, viewer),
    ...(r.withdrawn ? { withdrawn: parse<Person>(r.withdrawn) } : {}), ...(r.applied ? { applied: parse<Person>(r.applied) } : {}), ...(r.undone ? { undone: parse<Person>(r.undone) } : {}),
  });
  const row = (id: string) => db.prepare('select * from scope_trades where id = ? and project_id = ?').get(id, projectId) as Raw | undefined;
  const set = (id: string, state: TradeState, column: 'withdrawn' | 'applied' | 'undone' | undefined, by?: Person) => {
    db.prepare(`update scope_trades set state = ?${column ? `, ${column} = ?` : ''} where id = ? and project_id = ?`).run(...[state, ...(column ? [JSON.stringify(by)] : []), id, projectId]);
  };
  return {
    /** Newest first. `viewer` marks the caller's own agreement. */
    list: (viewer?: string): Trade[] => (db.prepare('select * from scope_trades where project_id = ? order by number desc').all(projectId) as Raw[]).map((r) => read(r, viewer)),
    get: (id: string, viewer?: string): Trade | undefined => { const r = row(id); return r && read(r, viewer); },
    stories: (id: string): TradedStory[] => { const r = row(id); return r ? parse(r.stories) : []; },
    add(t: NewTrade, u: User): string {
      const id = randomUUID();
      const n = (db.prepare('select max(number) as n from scope_trades where project_id = ?').get(projectId) as { n: number | null }).n ?? 0;
      db.prepare(`insert into scope_trades (id, project_id, number, state, items, stories, date, odds_before, odds_after, odds_basis, counts, note, proposed_by, proposed)
        values (?,?,?,'proposed',?,?,?,?,?,?,?,?,?,?)`)
        .run(id, projectId, n + 1, JSON.stringify(t.items), JSON.stringify(t.stories), JSON.stringify(t.date), t.oddsBefore, t.oddsAfter, t.oddsBasis, JSON.stringify(t.counts), t.note ?? null, u.id, JSON.stringify(personOf(u)));
      return id;
    },
    agree(id: string, u: User): void {
      const p = personOf(u);
      db.prepare('insert or ignore into scope_trade_agreements (project_id, trade_id, user_id, name, role, at) values (?,?,?,?,?,?)').run(projectId, id, u.id, p.name, p.role, p.at);
      if (row(id)?.state === 'proposed') set(id, 'agreed', undefined);
    },
    withdraw: (id: string, u: User) => set(id, 'withdrawn', 'withdrawn', personOf(u)),
    apply(id: string, u: User): void { set(id, 'applied', 'applied', personOf(u)); db.prepare('update scope_trades set undone = null where id = ? and project_id = ?').run(id, projectId); },
    undo(id: string, u: User): void { set(id, 'agreed', 'undone', personOf(u)); db.prepare('update scope_trades set applied = null where id = ? and project_id = ?').run(id, projectId); },
  };
}
export type TradeStore = ReturnType<typeof tradeStore>;

/** The day by the clock of the machine the app runs on: the stored time is UTC, whose day can be a day off in the evening. */
const localDay = (iso: string) => { const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10); };
/** Trade number behind each story an applied trade holds after go-live, with the reason the plan shows. */
export interface HeldStory { why: string; number: number }
/**
 * The stories applied trades hold after go-live. Empty when the project has none, and when the desk was never opened (the
 * table is not there yet): the plan is then exactly what it was. A story made anew since the trade is not held.
 */
export function heldStories(db: DatabaseSync, projectId: string, born: (id: string) => string | undefined): Map<string, HeldStory> {
  const out = new Map<string, HeldStory>();
  try {
    const rows = db.prepare(`select t.number, t.stories, min(a.at) as agreed from scope_trades t join scope_trade_agreements a on a.trade_id = t.id
      where t.project_id = ? and t.state = 'applied' group by t.id order by t.number`).all(projectId) as Raw[];
    for (const r of rows) for (const s of parse<TradedStory[]>(r.stories)) if (!out.has(s.id) && born(s.id) === s.born) out.set(s.id, { why: heldReason(localDay(r.agreed as string)), number: r.number as number });
  } catch { return new Map(); }
  return out;
}
