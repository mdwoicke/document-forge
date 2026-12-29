// Words, order and hit-testing for the tiles on Home. Pure, so it can be tested without a page.
import type { HomeTile } from '@shared/hometiles.ts';

const read = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? undefined : d; };
/** "24 Dec", with the year when it is not this one. The browser's own time zone. */
export function dayText(iso: string, now = new Date()): string {
  const d = read(iso);
  return d ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) }) : 'an earlier day';
}
/** "24 Dec, 14:05" */
export function stamp(iso: string, now = new Date()): string {
  const d = read(iso);
  return d ? `${dayText(iso, now)}, ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : dayText(iso, now);
}

export interface Freshness { badge: string; tone: 'green' | 'neutral' | 'amber'; text: string }
export function freshness(t: Pick<HomeTile, 'source' | 'stale' | 'asOf'>, now = new Date()): Freshness {
  if (t.source === 'snapshot') return { badge: 'Snapshot', tone: 'neutral', text: `Snapshot from ${stamp(t.asOf, now)}. Typed answers do not update.` };
  if (t.stale === 'failed') return { badge: 'Not refreshed', tone: 'amber', text: `Could not refresh this tile. Showing the copy from ${dayText(t.asOf, now)}.` };
  if (t.stale === 'gone') return { badge: 'Not refreshed', tone: 'amber', text: `The answer no longer has this part. Showing the copy from ${dayText(t.asOf, now)}.` };
  return { badge: 'Live', tone: 'green', text: `Updated ${stamp(t.asOf, now)}` };
}

/** The list with `id` taken out and put in at `to`. */
export function moveTo(ids: string[], id: string, to: number): string[] {
  if (!ids.includes(id)) return ids;
  const rest = ids.filter((x) => x !== id);
  rest.splice(Math.max(0, Math.min(rest.length, to)), 0, id);
  return rest;
}
/** Tiles in the order of `ids`; any not named there keep their place at the end. */
export function inOrder<T extends { id: string }>(tiles: T[], ids: string[]): T[] {
  const at = (t: T) => { const i = ids.indexOf(t.id); return i < 0 ? ids.length : i; };
  return [...tiles].sort((a, b) => at(a) - at(b));
}
export const movedText = (title: string, ids: string[], id: string) => `${title} moved to place ${ids.indexOf(id) + 1} of ${ids.length}.`;

/** New numbers for the tiles that are here now, when the person changed something while they were being read. */
export function freshOver(now: HomeTile[], got: HomeTile[]): HomeTile[] {
  return now.map((t) => { const g = got.find((x) => x.id === t.id); return g ? { ...g, size: t.size, renamed: t.renamed, title: t.renamed ? t.title : g.renamed ? t.title : g.title } : t; });
}

export interface Box { id: string; left: number; top: number; width: number; height: number }
/** Where a dragged tile would go with the pointer at x, y: the id of the tile under it, "end" past the last one, or nothing. */
export function dropAt(boxes: Box[], dragged: string, x: number, y: number): string | undefined {
  const hit = boxes.find((b) => x >= b.left && x <= b.left + b.width && y >= b.top && y <= b.top + b.height);
  if (hit) return hit.id === dragged ? undefined : hit.id;
  const last = boxes[boxes.length - 1];
  if (!last || last.id === dragged) return undefined;
  return y > last.top + last.height || (y >= last.top && x > last.left + last.width) ? 'end' : undefined;
}
