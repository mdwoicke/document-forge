// Project rewind: rebuilding an item as it stood at an earlier time. Pure: rows in, answers out.
// updateNode keeps the item as it was before each change, so the item at time T is the lowest-numbered kept revision
// written after T, or the item as it last stood when there is none. An item id can have had several holders (a stage
// that regenerates frees numbers for reuse), so each holder is its own Life, told apart by when it was created.
import type { GraphNode } from '../../../shared/types.ts';

export type Item = GraphNode<Record<string, unknown>>;
/** A kept revision: `item` is what stood until `at`, when `by` changed it. */
export interface Kept { rev: number; at: string; by: string; item: Item }

export interface Life {
  id: string;
  createdAt: string;
  /** Oldest first. */
  kept: Kept[];
  /** The item as it last stood: now, or when it was deleted. Missing for a holder known only from its history. */
  last?: Item;
  /** Deleted for good at this time (recorded). */
  endedAt?: string;
  /** Deleted at a time nobody recorded: the last moment it is known to have existed. */
  lastSeen?: string;
}

export interface HistoryRow { id: string; rev: number; at: string; by: string; item: Item }
export interface TombstoneRow { id: string; createdAt: string; deletedAt: string; item: Item; revisions: { rev: number; at: string; by: string; snapshot: Item }[] }

const byRev = (a: Kept, b: Kept) => a.rev - b.rev;

export function buildLives(nodes: Item[], history: HistoryRow[], tombstones: TombstoneRow[] = []): Life[] {
  const key = (id: string, createdAt: string) => `${id}\u0001${createdAt}`;
  const lives = new Map<string, Life>();
  for (const n of nodes) lives.set(key(n.id, n.createdAt), { id: n.id, createdAt: n.createdAt, kept: [], last: n });
  const buried = new Set<string>();
  for (const t of tombstones) {
    const k = key(t.id, t.createdAt);
    buried.add(k);
    lives.set(k, { id: t.id, createdAt: t.createdAt, endedAt: t.deletedAt, last: t.item, kept: t.revisions.map((r) => ({ rev: r.rev, at: r.at, by: r.by, item: r.snapshot })).sort(byRev) });
  }
  for (const h of history) {
    const created = h.item?.createdAt;
    if (!created) continue;
    const k = key(h.id, created);
    if (buried.has(k)) continue; // the tombstone carries this holder's revisions itself
    let life = lives.get(k);
    if (!life) { life = { id: h.id, createdAt: created, kept: [] }; lives.set(k, life); }
    life.kept.push({ rev: h.rev, at: h.at, by: h.by, item: h.item });
  }
  for (const l of lives.values()) {
    l.kept.sort(byRev);
    if (!l.last) l.lastSeen = l.kept[l.kept.length - 1].at;
  }
  return [...lives.values()];
}

/** The item as it stood at `at` (everything done at that instant included), or undefined when it was not there, or cannot be known to be. */
export function itemAt(l: Life, at: string): Item | undefined {
  if (l.createdAt > at) return undefined;
  if (l.endedAt !== undefined && l.endedAt <= at) return undefined;
  if (l.lastSeen !== undefined && l.lastSeen <= at) return undefined;
  for (const k of l.kept) if (k.at > at) return k.item;
  return l.last;
}

/** Removed by a person (kept, but out of the project) or not there at all. */
export const live = (n: Item | undefined): n is Item => !!n && n.status !== 'retired';
export const liveAt = (l: Life, at: string): Item | undefined => { const n = itemAt(l, at); return live(n) ? n : undefined; };
/** The item now: undefined once it is gone for good. */
export const itemNow = (l: Life): Item | undefined => (l.endedAt === undefined && l.lastSeen === undefined ? l.last : undefined);

/** When it left the project: deleted, or removed by a person and still removed. Undefined when it is there, or when nobody recorded it. */
export function removedAt(l: Life): string | undefined {
  if (l.endedAt) return l.endedAt;
  if (l.last?.status !== 'retired') return undefined;
  for (let i = l.kept.length - 1; i >= 0; i--) if (l.kept[i].item.status !== 'retired') return l.kept[i].at;
  return l.createdAt;
}

// ---------- links ----------
export interface EdgeRow { id: string; from: string; to: string; type: string; createdAt: string }
export interface EdgeEvent extends EdgeRow { op: 'add' | 'remove'; at: string }

/** The links as of `at`: those still there and made by then, and those recorded as removed only later. */
export function linksAt(edges: EdgeRow[], events: EdgeEvent[], at: string): EdgeRow[] {
  return [...edges.filter((e) => e.createdAt <= at), ...events.filter((e) => e.op === 'remove' && e.createdAt <= at && e.at > at)];
}
