// How long a question has been open, worked out only from what the database can prove. Pure: the node, its history and
// `now` are given.
//
// node_history holds one snapshot per change: the state BEFORE the change, stamped with the time OF the change. So the
// version with rev k was in force from the time on the row of rev k - 1 (or from the creation, for rev 1) until the
// time on its own row. The current node is the last version.
//
// Two things the rows can hide:
// - An id can be used again. The highest question can be deleted by a regeneration and the next new question gets its
//   number, while the history of the deleted one stays. Rows from before this question was created are left out.
// - A row can be missing. Then nothing older than the gap is proven, and a start that lies behind it is "not recorded".
import type { GraphNode, QuestionData } from '../../../shared/types.ts';
import type { Clock, ClockDate, DateBasis } from '../../../shared/questionqueue.ts';
import { questionState } from '../docs/signals.ts';
import { businessDaysUntil, localToday } from '../gates/dates.ts';
import { questionRole, sameRole } from '../home/home.ts';

type Question = GraphNode<QuestionData>;
export interface HistoryRow { rev: number; snapshot: Question; at: string }

/** The calendar day of a saved time where the server runs, as localToday() gives today, so an evening is not yet tomorrow. */
export const dayOf = (iso: string) => (iso.length === 10 ? iso : localToday(new Date(iso)));

/** A date the app could have written: it can be read, is not before 2000 and is not after today. */
export function usable(at: string | undefined, now: Date): string | undefined {
  const t = at ? Date.parse(at) : NaN;
  if (Number.isNaN(t) || t < Date.UTC(2000, 0, 1) || dayOf(at!) > localToday(now)) return undefined;
  return at!.length === 10 ? at : new Date(t).toISOString();
}

/** Working days after the start day, up to and including today: a question raised today is 0. */
export function clockDate(at: string | undefined, basis: DateBasis, now: Date): ClockDate {
  const ok = usable(at, now);
  if (!ok) return { basis: 'not-recorded' };
  const from = dayOf(ok); const today = localToday(now);
  return { at: ok, basis, workingDays: businessDaysUntil(from, today), calendarDays: Math.round((Date.parse(today) - Date.parse(from)) / 86400000) };
}

/** The same role, with two questions that name no role counted as the same. */
export const sameOwner = (a: string, b: string) => (a || b ? a === b || sameRole(a, b) : true);

const wording = (q: Question) => (q.data?.question ?? q.title ?? '').replace(/\s+/g, ' ').trim();

/** One version and when it came into force. `from` is absent when that is not known. */
interface Version { q: Question; from?: string }

/** The versions from the current one back, stopping at the first gap (the last one then has no `from`). */
function versionsBack(q: Question, history: HistoryRow[]): Version[] {
  const born = Date.parse(q.createdAt ?? '');
  const own = history.filter((h) => h.rev < q.rev && (Number.isNaN(born) || (Date.parse(h.at) >= born && !(Date.parse(h.snapshot?.createdAt ?? '') < born))));
  const byRev = new Map(own.map((h) => [h.rev, h]));
  const versions: Version[] = [];
  let cur: Question = q;
  for (let rev = q.rev; ; rev--) {
    if (rev <= 1) { versions.push({ q: cur, from: q.createdAt }); return versions; }
    const before = byRev.get(rev - 1);
    if (!before) { versions.push({ q: cur }); return versions; }
    versions.push({ q: cur, from: before.at });
    cur = before.snapshot;
  }
}

/** The clock of a question that is open or only assumed. `history` in any order. `roleName` turns a stored role into the one shown. */
export function questionClock(q: Question, history: HistoryRow[], now: Date, roleName: (role: string) => string = (r) => r): Clock {
  const versions = versionsBack(q, history);
  /** Index of the oldest version in the unbroken run, from the current one back, for which `same` holds. */
  const runBack = (same: (v: Question) => boolean, limit = versions.length - 1) => {
    let i = 0;
    while (i < limit && same(versions[i + 1].q)) i++;
    return i;
  };
  // an assumption is not settled, so only an answered version ends the open spell
  const spell = runBack((v) => questionState(v) !== 'answered');
  const reopened = spell < versions.length - 1;
  const openSince = clockDate(versions[spell].from, reopened ? 'reopened' : 'created', now);

  const owner = roleName(questionRole(q));
  const own = runBack((v) => sameOwner(roleName(questionRole(v)), owner), spell);
  const withRoleSince = own === spell ? { ...openSince } : clockDate(versions[own].from, 're-addressed', now);

  let assumedSince: ClockDate | undefined;
  if (questionState(q) === 'assumed') {
    const first = versions[runBack((v) => questionState(v) === 'assumed', spell)];
    // behind a gap, the date saved with the acceptance itself is the next best proof
    assumedSince = clockDate(first.from ?? first.q.data?.answeredAt, 'assumed', now);
  }

  const reworded = versions.findIndex((v, i) => i < versions.length - 1 && wording(v.q) !== wording(versions[i + 1].q));
  const wordingChangedAt = reworded < 0 ? undefined : usable(versions[reworded].from, now);
  const raisedAt = usable(q.createdAt, now);
  return {
    ...(raisedAt ? { raisedAt } : {}), openSince, withRoleSince, ...(assumedSince ? { assumedSince } : {}),
    ...(wordingChangedAt ? { wordingChangedAt } : {}), reopened,
  };
}
