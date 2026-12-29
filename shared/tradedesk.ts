// Scope trading desk: requirements on either side of a go-live line, the odds of hitting a date, and the record of what
// was traded and who agreed. Shared by the server and the browser: both run the functions below, so a drag needs no
// round trip and the odds on the screen are the odds the server records.
//
// API (under /api/projects/:p):
//   GET  /tradedesk                      -> Desk         (any signed-in role)
//   POST /tradedesk/check                -> PlanCheck    (any role; reads only: the planner's own dates for a draft)
//   POST /tradedesk/trades               -> TradeSaved   (author, admin)
//   POST /tradedesk/trades/:id/agree     -> TradeSaved   (reviewer, author, admin)
//   POST /tradedesk/trades/:id/withdraw  -> TradeSaved   (author, admin)
//   POST /tradedesk/trades/:id/apply     -> TradeSaved   (author, admin; an agreed trade only)
//   POST /tradedesk/trades/:id/undo      -> TradeSaved   (author, admin; an applied trade only)
//
// The rule everything follows: a story is often needed by several requirements, so it crosses the line only when every
// requirement that needs it is across. Counts and odds are taken from the stories that really cross, never from adding
// up cards. Erasable TypeScript only (no enums, no parameter properties).
import type { Moscow, Role } from './types.ts';

// ---------------------------------------------------------------- the desk

export type Side = 'before' | 'after';

export interface DeskStory {
  id: string; title: string; points: number;
  /** The sprint the plan has it in; absent when it is after go-live or not placed. */
  sprint?: number;
  /** Where the plan has it today. A story the plan cannot place yet is still before go-live, and is not in the odds. */
  side: Side;
  /** In a sprint, so its points are part of the work the odds are about. */
  counted: boolean;
  /** Requirements with a card that need it. */
  owners: string[];
  /** Stories it depends on. */
  needs: string[];
}
export interface DeskTest { id: string; owners: string[]; stories: string[] }
export interface DeskSection { key: string; doc: string; section: string }
export interface DeskCard {
  id: string; title: string; statement: string; priority?: Moscow;
  group: { id: string; title: string };
  /** A stated assumption or an obligation on another party, as Traceability marks it. */
  aside?: 'assumption' | 'third-party';
  side: Side;
  /** Set when every story of it is already after go-live in the plan: it cannot be dragged back. */
  fixed?: { why: string; tradeNumber?: number };
  stories: string[]; tests: string[];
  /** Keys of the document sections that state it. */
  sections: string[];
}
/** One sprint of the calendar: what the plan would fill it with, and the go-live that follows if it is the last one. */
export interface DeskSprint { number: number; end: string; target: number; goLive: string }

/** What the spread rests on. */
export type OddsBasis =
  | { kind: 'throughput'; /** points finished in each finished sprint, oldest first */ samples: number[]; perSprint: number }
  | { kind: 'estimate'; perSprint: number; /** the part of its planned points the plan really fills, 0 to 1 */ fill: number };

export interface DeskDate {
  key: string; date: string;
  /** committed: a go-live, cutover, parallel run or deadline in the sources. plan: the plan's own go-live. chosen: typed on the desk. */
  basis: 'committed' | 'plan' | 'chosen';
  label: string;
  source?: string; sentence?: string; met?: boolean; weeksLate?: number;
}

export interface Person { name: string; role: Role; at: string }
export interface TradeItem { id: string; title: string; priority?: Moscow; from: Side; to: Side }
export type TradeState = 'proposed' | 'agreed' | 'withdrawn' | 'applied';
export interface TradeCounts { requirements: number; stories: number; points: number; tests: number; sections: number }
export interface Trade {
  id: string; number: number; state: TradeState;
  items: TradeItem[]; storyIds: string[];
  date: { date: string; basis: DeskDate['basis']; label: string };
  oddsBefore: number; oddsAfter: number; oddsBasis: OddsBasis['kind'];
  counts: TradeCounts; note?: string;
  proposed: Person;
  agreed: (Person & { you?: boolean })[];
  withdrawn?: Person; applied?: Person;
  /** Who took it out of the plan again, after it had been applied. */
  undone?: Person;
}

export interface Desk {
  projectKey: string; generatedAt: string;
  plan: { goLive?: string; sprintCount: number; points: number; notPlaced: number };
  cards: DeskCard[]; stories: DeskStory[]; tests: DeskTest[]; sections: DeskSection[];
  calendar: DeskSprint[]; basis: OddsBasis;
  dates: DeskDate[];
  /** Key of the date the desk opens on. */
  openOn: string;
  /** Plain sentences about the date, the odds and what is not counted. */
  notes: string[];
  trades: Trade[];
}
export interface TradeBody { moved: string[]; date: string; note?: string }
export interface TradeSaved { trade: Trade; desk: Desk }
export interface PlanCheck { goLive?: string; sprintCount: number; points: number }

export const MAX_NOTE = 600;
export const DEFAULT_GOAL = 0.8;
export const GOALS = [0.5, 0.6, 0.7, 0.8, 0.9];

// ---------------------------------------------------------------- wording

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
export const byId = (a: string, b: string) => collator.compare(a, b);
export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
/** "REQ-1, REQ-2 and REQ-3", or the first few "and 9 others". */
export function listIds(ids: string[], show = 4): string {
  if (ids.length > show + 1) return `${ids.slice(0, show).join(', ')} and ${ids.length - show} others`;
  return ids.length < 2 ? ids.join('') : `${ids.slice(0, -1).join(', ')} and ${ids[ids.length - 1]}`;
}
export function longDay(iso: string): string {
  return new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}
/** To the nearest 5%: the model does not know more than that. */
export function percentWords(odds: number): string {
  if (odds < 0.05) return 'under 5%';
  if (odds > 0.95) return 'over 95%';
  return `about ${Math.round(odds * 20) * 5}%`;
}
const CHANCES: [number, string][] = [[1 / 20, '1 in 20'], [1 / 10, '1 in 10'], [3 / 20, '3 in 20'], [1 / 5, '1 in 5'], [1 / 4, '1 in 4'], [3 / 10, '3 in 10'], [1 / 3, '1 in 3'], [2 / 5, '2 in 5'], [9 / 20, '9 in 20'], [1 / 2, '1 in 2'], [11 / 20, '11 in 20'], [3 / 5, '3 in 5'], [2 / 3, '2 in 3'], [7 / 10, '7 in 10'], [3 / 4, '3 in 4'], [4 / 5, '4 in 5'], [17 / 20, '17 in 20'], [9 / 10, '9 in 10'], [19 / 20, '19 in 20']];
export function chanceWords(odds: number): string {
  if (odds < 0.05) return 'Less than 1 in 20';
  if (odds > 0.95) return 'Better than 19 in 20';
  const near = Math.round(odds * 20) / 20; // the same rounding as the percentage, so that the two never disagree
  return `About ${CHANCES.reduce((best, c) => (Math.abs(c[0] - near) < Math.abs(best[0] - near) ? c : best))[1]}`;
}
export const ESTIMATE_LABEL = 'Estimate: no finished sprints are recorded yet, so the spread is assumed.';
export const basisLabel = (b: OddsBasis) => (b.kind === 'estimate' ? ESTIMATE_LABEL : `From the team's last ${count(b.samples.length, 'finished sprint')}.`);
export const NOT_YET = 'Moving a card changes nothing in the plan, Jira or the documents. The plan changes only when an agreed trade is applied. Jira and the documents stay as they are until someone sends the change to Jira and builds the documents again.';
export const PRIORITY_WORD: Record<Moscow, string> = { must: 'Must', should: 'Should', could: 'Could', wont: "Won't" };
export const heldReason = (agreedOn: string) => `Moved after go-live by the trade agreed on ${longDay(agreedOn)}.`;

/** "How this is worked out", in plain words. */
export function oddsExplained(b: OddsBasis): string[] {
  const how = b.kind === 'throughput'
    ? `Each run plays the project forward one sprint at a time. For every sprint it draws one of the team's ${count(b.samples.length, 'finished sprint')} at random and adds the points finished in it. A sprint with holidays counts for proportionally less.`
    : `No sprint has finished yet, so nobody knows the team's real pace. Each run first picks a pace for the whole project, anywhere from ${Math.round(PACE.low * 100)}% to ${Math.round(PACE.high * 100)}% of the planned velocity of ${b.perSprint} points a sprint, and then lets each sprint land up to ${Math.round((SWING.high - 1) * 100)}% above or below that. These ranges are assumed. They are not measured.`;
  return [
    `The odds come from ${TRIALS.toLocaleString('en-US')} simulated runs of the project. The percentage is how many of them finish all the work before go-live in time for the date, leaving room for integration and acceptance testing.`,
    how,
    ...(b.kind === 'estimate' ? [`Holidays are already taken out of each sprint. The plan fills ${Math.round(b.fill * 100)}% of the points it could, because of dependencies and delivery dates, and the runs assume the same.`] : []),
    'The same runs are used every time, so the odds change only when the work, the date or the plan changes.',
    'What it leaves out: the order dependencies force on the work, who is available, dated deliveries from other parties, and new work that turns up later. After a trade is applied, the Plan screen gives the exact dates.',
    'A story that several requirements need stays before go-live until all of them have moved. So the counts are of what really crosses, and can be lower than the figures on the cards.',
  ];
}

// ---------------------------------------------------------------- the odds

export const TRIALS = 4000;
const SEED = 20270104;
/** The team's pace over the whole project, against the planned velocity. Even on both sides, so that the middle run is the plan. */
export const PACE = { low: 0.75, high: 1.25 };
/** Each sprint around that pace. */
export const SWING = { low: 0.8, high: 1.2 };
export const MIN_SAMPLES = 3;

/** A small seeded generator (mulberry32): the same numbers on every machine. */
function random(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Odds {
  /** Sprints that can end in time for the date. */
  sprints: number;
  /** The part of the runs that finish `points` in time, 0 to 1. */
  of(points: number): number;
  /** The most work that can stay before go-live with at least these odds. */
  most(goal: number): number;
}

/** How many sprints can be built in with testing done and go-live on or before the date. */
export const sprintsBy = (calendar: DeskSprint[], date: string) => calendar.filter((s) => s.goLive <= date).length;

export function oddsModel(calendar: DeskSprint[], basis: OddsBasis, sprints: number): Odds {
  const n = Math.min(sprints, calendar.length);
  if (n < 1) return { sprints: 0, of: () => 0, most: () => 0 };
  const next = random(SEED);
  const done = new Float64Array(TRIALS);
  for (let t = 0; t < TRIALS; t++) {
    let sum = 0;
    if (basis.kind === 'throughput') {
      for (let i = 0; i < n; i++) sum += basis.samples[Math.floor(next() * basis.samples.length)] * (calendar[i].target / basis.perSprint);
    } else {
      // the paces are spread evenly over the runs, so the answer does not lean on how a few draws fell
      const pace = PACE.low + ((t + 0.5) / TRIALS) * (PACE.high - PACE.low);
      for (let i = 0; i < n; i++) sum += calendar[i].target * basis.fill * pace * (SWING.low + next() * (SWING.high - SWING.low));
    }
    done[t] = sum;
  }
  done.sort();
  return {
    sprints: n,
    of(points) { // the first run that finishes at least this much; every later one does too
      let lo = 0; let hi = TRIALS;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (done[mid] >= points) hi = mid; else lo = mid + 1; }
      return (TRIALS - lo) / TRIALS;
    },
    most: (goal) => done[Math.max(0, TRIALS - Math.ceil(goal * TRIALS))],
  };
}

/**
 * The part of its planned points a plan really fills. Chosen so that a team working exactly to plan finishes in exactly
 * the sprint the plan ends in: the dial and the Plan screen then never disagree about which side of even a date is on.
 */
export function fillOf(sprints: { target: number; points: number }[]): number {
  const n = sprints.length;
  if (!n) return 1;
  const sum = (k: number, f: 'target' | 'points') => sprints.slice(0, k).reduce((a, s) => a + s[f], 0);
  const whole = sum(n, 'target') ? sum(n, 'points') / sum(n, 'target') : 1;
  const early = n > 1 && sum(n - 1, 'target') ? sum(n - 1, 'points') / sum(n - 1, 'target') : 0;
  return Math.min(1, Math.max(whole, early));
}

// ---------------------------------------------------------------- what crosses the line

export interface DeskIndex {
  desk: Desk;
  cards: Map<string, DeskCard>; stories: Map<string, DeskStory>;
  /** Story id -> the stories that depend on it. */
  neededBy: Map<string, string[]>;
  points: number;
}
export function indexDesk(desk: Desk): DeskIndex {
  const neededBy = new Map<string, string[]>();
  for (const s of desk.stories) for (const n of s.needs) (neededBy.get(n) ?? neededBy.set(n, []).get(n)!).push(s.id);
  return {
    desk, neededBy, cards: new Map(desk.cards.map((c) => [c.id, c])), stories: new Map(desk.stories.map((s) => [s.id, s])),
    points: desk.stories.reduce((a, s) => a + (s.side === 'before' && s.counted ? s.points : 0), 0),
  };
}

/** Stories that cross for a set of moved requirements: all their requirements are across. A story no requirement claims follows what it depends on. */
export function crossing(ix: DeskIndex, moved: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  if (!moved.size) return out;
  const loose: DeskStory[] = [];
  for (const s of ix.desk.stories) {
    if (s.side !== 'before') continue;
    if (!s.owners.length) loose.push(s);
    else if (s.owners.every((o) => moved.has(o))) out.add(s.id);
  }
  for (let grew = loose.length > 0; grew;) {
    grew = false;
    for (const s of loose) if (!out.has(s.id) && s.needs.some((n) => out.has(n))) { out.add(s.id); grew = true; }
  }
  return out;
}

export interface Position { stories: Set<string>; counts: TradeCounts; /** points still to finish before go-live */ left: number }
export function positionOf(ix: DeskIndex, moved: ReadonlySet<string>): Position {
  const stories = crossing(ix, moved);
  let points = 0;
  for (const id of stories) { const s = ix.stories.get(id)!; if (s.counted) points += s.points; }
  const across = (req: string) => moved.has(req) || ix.cards.get(req)?.side === 'after';
  const tests = ix.desk.tests.filter((t) => t.owners.some((o) => moved.has(o)) && t.owners.every(across) && t.stories.every((s) => stories.has(s) || ix.stories.get(s)?.side === 'after')).length;
  const sections = new Set([...moved].flatMap((id) => ix.cards.get(id)?.sections ?? [])).size;
  return { stories, counts: { requirements: moved.size, stories: stories.size, points, tests, sections }, left: ix.points - points };
}

/** One dependency that would break: `story` stays before go-live but needs `on`, which would cross. */
export interface Snag { story: string; on: string }
export function snags(ix: DeskIndex, moved: ReadonlySet<string>): Snag[] {
  const over = crossing(ix, moved);
  const out: Snag[] = [];
  for (const on of over) for (const story of ix.neededBy.get(on) ?? []) if (!over.has(story) && ix.stories.get(story)?.side === 'before') out.push({ story, on });
  return out.sort((a, b) => byId(a.story, b.story) || byId(a.on, b.on));
}

/** The requirements that have to move so that `add` can: everything whose stories depend on what crosses, and so on. */
export function closure(ix: DeskIndex, moved: ReadonlySet<string>, add: Iterable<string>): Set<string> {
  const out = new Set([...moved, ...add]);
  for (;;) {
    const size = out.size;
    for (const s of snags(ix, out)) for (const o of ix.stories.get(s.story)!.owners) out.add(o);
    if (out.size === size) return out;
  }
}

/** The requirements that have to come back with `back`, so that no story is left waiting on one after go-live. */
export function returning(ix: DeskIndex, moved: ReadonlySet<string>, back: Iterable<string>): Set<string> {
  const out = new Set(back);
  for (;;) {
    const left = new Set([...moved].filter((id) => !out.has(id)));
    const snag = snags(ix, left)[0];
    if (!snag) return out;
    // a story no requirement claims crossed because of something it depends on: that is what has to come back
    let on = ix.stories.get(snag.on)!; const over = crossing(ix, left); const seen = new Set<string>();
    while (!on.owners.length && !seen.has(on.id)) { seen.add(on.id); on = ix.stories.get(on.needs.find((n) => over.has(n))!)!; }
    const owner = [...on.owners].sort(byId).find((o) => left.has(o));
    if (!owner) return new Set([...out, ...left]); // cannot happen; taking everything back is always safe
    out.add(owner);
  }
}

export interface Hold { story: string; on: string; requirements: string[]; sentence: string }
/** Why a card resists: the stories that stay before go-live and depend on what would cross with it. */
export function holdsOn(ix: DeskIndex, moved: ReadonlySet<string>, ids: string[]): Hold[] {
  const after = new Set([...moved, ...ids]);
  const mine = ids.length === 1 ? 'this requirement' : 'the cards you are moving';
  return snags(ix, after).map(({ story, on }) => {
    const owners = [...ix.stories.get(story)!.owners].filter((o) => !after.has(o)).sort(byId);
    const claimed = ix.stories.get(on)!.owners.some((o) => ids.includes(o));
    return { story, on, requirements: owners, sentence: `${story} of ${listIds(owners, 2)} depends on ${on}${claimed ? ` of ${mine}` : ', which would move too'}.` };
  });
}
/** Why a card cannot come back alone. */
export function holdsBack(ix: DeskIndex, moved: ReadonlySet<string>, ids: string[]): Hold[] {
  const left = new Set([...moved].filter((id) => !ids.includes(id)));
  return snags(ix, left).map(({ story, on }) => {
    const owners = [...ix.stories.get(on)!.owners].filter((o) => left.has(o)).sort(byId);
    return { story, on, requirements: owners, sentence: `${story} would come back, but it depends on ${on}${owners.length ? ` of ${listIds(owners, 2)}` : ''}, which is after go-live.` };
  });
}

/** Stories of a card that would not cross with it, because requirements still before go-live need them too. */
export function sharedWith(ix: DeskIndex, moved: ReadonlySet<string>, id: string): { stories: string[]; requirements: string[] } {
  const mine = (ix.cards.get(id)?.stories ?? []).map((s) => ix.stories.get(s)!).filter((s) => s.side === 'before' && s.owners.some((o) => o !== id && !moved.has(o)));
  return { stories: mine.map((s) => s.id), requirements: [...new Set(mine.flatMap((s) => s.owners))].filter((o) => o !== id && !moved.has(o)).sort(byId) };
}

/** Why a set of requirements cannot be recorded as a trade, or undefined. */
export function tradeProblem(ix: DeskIndex, moved: string[]): string | undefined {
  if (!moved.length) return 'Move at least one requirement after go-live first.';
  for (const id of moved) {
    const c = ix.cards.get(id);
    if (!c) return `${id} is not on the desk any more. Load the desk again.`;
    if (c.side === 'after') return `${id} is already after go-live in the plan.`;
  }
  const set = new Set(moved);
  const s = snags(ix, set)[0];
  if (s) return `${s.story} would stay before go-live, but it depends on ${s.on}, which would move. Move ${listIds([...ix.stories.get(s.story)!.owners].filter((o) => !set.has(o)))} too.`;
  if (!crossing(ix, set).size) return 'Nothing goes with this yet: every story of these requirements is also needed by a requirement that stays before go-live.';
  return undefined;
}

// ---------------------------------------------------------------- suggested trades

export type SuggestKind = 'fewest' | 'priority' | 'tests';
export interface Suggestion {
  kind: SuggestKind; title: string; why: string;
  moved: string[]; counts: TradeCounts; odds: number; reaches: boolean;
  /** How many of them are must-haves. */
  musts: number;
}
export interface Suggestions {
  /** already: the goal is met today. none: no trade gets there. */
  state: 'found' | 'already' | 'none';
  message: string; trades: Suggestion[];
}
const TITLES: Record<SuggestKind, string> = { fewest: 'Fewest requirements', priority: 'Least important first', tests: 'Fewest tests given up' };

interface Search { ix: DeskIndex; need: number; cost(moved: ReadonlySet<string>): number; allowed(id: string): boolean }
const isMust = (ix: DeskIndex, id: string) => ix.cards.get(id)?.priority === 'must';

/** Drop what the trade does not need: anything that can come back (with what must come back with it) and still leave enough. */
function trim(s: Search, from: Set<string>): Set<string> {
  let best = from;
  for (let again = true; again;) {
    again = false;
    for (const id of [...best].sort((a, b) => Number(isMust(s.ix, b)) - Number(isMust(s.ix, a)) || byId(b, a))) {
      const back = returning(s.ix, best, [id]);
      const left = new Set([...best].filter((x) => !back.has(x)));
      if (positionOf(s.ix, left).counts.points >= s.need && s.cost(left) <= s.cost(best)) { best = left; again = true; break; }
    }
  }
  return best;
}

/** Take the bundle that gives most for its cost until there is enough, remembering every bundle that would finish it. */
function search(s: Search, start: Set<string> = new Set()): { moved: Set<string>; reaches: boolean } {
  let moved = start; let best: Set<string> | undefined;
  const starts = [...s.ix.desk.cards.filter((c) => c.side === 'before').map((c) => [c.id]), ...s.ix.desk.stories.filter((x) => x.side === 'before' && x.owners.length > 1).map((x) => x.owners)];
  for (let step = 0; step < 60; step++) {
    const have = positionOf(s.ix, moved).counts.points; const paid = s.cost(moved);
    if (have >= s.need) { if (!best || paid < s.cost(best)) best = moved; break; }
    let pick: { set: Set<string>; score: number } | undefined;
    const seen = new Set<string>();
    for (const add of starts) {
      if (add.every((id) => moved.has(id))) continue;
      const set = closure(s.ix, moved, add);
      const key = [...set].sort(byId).join();
      if (seen.has(key)) continue;
      seen.add(key);
      if ([...set].some((id) => !moved.has(id) && !s.allowed(id))) continue;
      const got = positionOf(s.ix, set).counts.points;
      if (got <= have) continue;
      const price = s.cost(set);
      if (got >= s.need && (!best || price < s.cost(best))) best = set;
      const score = (Math.min(got, s.need) - have) / Math.max(1e-6, price - paid);
      if (!pick || score > pick.score) pick = { set, score };
    }
    if (!pick) break;
    moved = pick.set;
  }
  return best ? { moved: trim(s, best), reaches: true } : { moved, reaches: false };
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((x) => b.has(x));

/** Three different trades from the plan as it stands that reach the goal while giving up little, each safe for its dependencies. */
export function suggestTrades(ix: DeskIndex, odds: Odds, goal: number): Suggestions {
  const start = odds.of(ix.points);
  if (start >= goal) return { state: 'already', message: `The odds are already ${percentWords(start)}, so nothing has to be given up for ${Math.round(goal * 100)}%.`, trades: [] };
  if (!odds.sprints) return { state: 'none', message: 'No trade reaches this date. Even one sprint followed by integration and acceptance testing ends after it, however little is built.', trades: [] };
  const need = ix.points - odds.most(goal);
  const base = { ix, need };
  const musts = (m: ReadonlySet<string>) => [...m].filter((id) => isMust(ix, id)).length;
  const rank = (id: string) => ({ could: 1, wont: 1, should: 4, must: 1000 }[ix.cards.get(id)?.priority ?? 'should']);
  const run = (kind: SuggestKind, banned: ReadonlySet<string>): { moved: Set<string>; reaches: boolean } => {
    const ok = (id: string) => !banned.has(id);
    if (kind === 'fewest') return search({ ...base, allowed: ok, cost: (m) => m.size + musts(m) * 1e-3 });
    if (kind === 'tests') return search({ ...base, allowed: ok, cost: (m) => positionOf(ix, m).counts.tests + m.size * 1e-2 });
    const cost = (m: ReadonlySet<string>) => [...m].reduce((a, id) => a + rank(id), 0);
    const gentle = search({ ...base, cost, allowed: (id) => ok(id) && !isMust(ix, id) });
    return gentle.reaches ? gentle : search({ ...base, cost, allowed: ok }, gentle.moved);
  };
  const found: { kind: SuggestKind; moved: Set<string>; reaches: boolean }[] = [];
  const taken = (m: ReadonlySet<string>) => found.some((f) => sameSet(f.moved, m));
  for (const kind of ['fewest', 'priority', 'tests'] as const) {
    let r: { moved: Set<string>; reaches: boolean } | undefined = run(kind, new Set());
    if (taken(r.moved)) {
      // the same trade won twice: look for the next best by leaving out one of its cards at a time
      const others = [...r.moved].sort(byId).slice(0, 8).map((id) => run(kind, new Set([id]))).filter((x) => x.moved.size && !taken(x.moved));
      const size = (x: { moved: Set<string>; reaches: boolean }) => (x.reaches ? 0 : 1e6) + (kind === 'tests' ? positionOf(ix, x.moved).counts.tests : x.moved.size);
      r = others.sort((a, b) => size(a) - size(b))[0];
    }
    if (r?.moved.size) found.push({ kind, ...r });
  }
  const reached = found.filter((f) => f.reaches);
  const trades = (reached.length ? reached : found).map((f): Suggestion => {
    const p = positionOf(ix, f.moved); const m = musts(f.moved);
    const gives = `${count(p.counts.requirements, 'requirement')} and ${count(p.counts.points, 'point')} of work`;
    const why = f.kind === 'priority'
      ? m ? `The should-haves and could-haves are not enough on their own, so ${count(m, 'must-have')} ${m === 1 ? 'has' : 'have'} to go too. It gives up ${gives}.` : `No must-have is given up. It gives up ${gives}.`
      : f.kind === 'tests' ? `${count(p.counts.tests, 'test')} ${p.counts.tests === 1 ? 'goes' : 'go'} with it. It gives up ${gives}${m ? `, with ${count(m, 'must-have')}` : ''}.`
        : `The shortest list this search found: ${gives}${m ? `, with ${count(m, 'must-have')}` : ''}.`;
    return { kind: f.kind, title: TITLES[f.kind], why, moved: [...f.moved].sort(byId), counts: p.counts, odds: odds.of(p.left), reaches: f.reaches, musts: m };
  });
  const g = `${Math.round(goal * 100)}%`;
  return reached.length
    ? { state: 'found', trades, message: trades.length === 3 ? `Three trades that bring the odds to at least ${g}.` : `Only ${count(trades.length, 'different trade')} ${trades.length === 1 ? 'brings' : 'bring'} the odds to at least ${g}.` }
    : { state: 'none', trades, message: `No trade reaches ${g} for this date. ${trades.length ? 'This is the closest each approach gets.' : 'There is nothing left to move.'}` };
}
