// Pinned tiles for VITE_MOCK=1, kept in memory: the same rules as the server, simplified (nothing is run again).
import { isPinnable, MAX_TILES, pinKey, TILE_ITEMS, TILE_ROWS, type HomeTile, type HomeTiles, type PinnableBlock, type PinRequest, type TilePatch, type TilePin } from '@shared/hometiles.ts';
import { ApiError } from '../../../api/client.ts';
import { thread } from '../../../ask/mock.ts';

type Kept = HomeTile & { own: string };
const kept: Record<string, Kept[]> = {};
const removed = new Map<string, { tile: Kept; at: number }>();
const mine = (key: string) => (kept[key] ??= []);
const find = (key: string, id: string) => { const t = mine(key).find((x) => x.id === id); if (!t) throw new ApiError('not-found', 'That tile is no longer on your Home page.', 404); return t; };
const cut = (b: PinnableBlock): PinnableBlock => (b.type === 'table' && b.rows.length > TILE_ROWS ? { ...b, rows: b.rows.slice(0, TILE_ROWS), total: b.total ?? b.rows.length }
  : b.type === 'items' && b.items.length > TILE_ITEMS ? { ...b, items: b.items.slice(0, TILE_ITEMS), total: b.total ?? b.items.length } : b);
let n = 0;

export async function list(key: string): Promise<HomeTiles> {
  for (const t of mine(key)) if (t.source === 'live') t.asOf = new Date().toISOString();
  return { projectKey: key, tiles: mine(key).map((t) => ({ ...t })) };
}
export const pins = async (key: string): Promise<TilePin[]> => mine(key).map((t) => ({ id: t.id, keys: t.keys }));
export async function pin(key: string, { answerId, blockIndex, part }: PinRequest): Promise<HomeTile> {
  const a = (await thread(key)).turns.find((t) => t.answer?.id === answerId)?.answer;
  if (!a) throw new ApiError('not-found', 'This answer is no longer in your conversation. Ask the question again, then pin it.', 404);
  const whole = a.blocks[blockIndex];
  if (!whole || !isPinnable(whole)) throw new ApiError('invalid', 'This part of the answer cannot be pinned. Pin a chart, a number, a table or a list.', 400);
  const k = pinKey(a, blockIndex, part);
  const already = mine(key).find((t) => t.keys.includes(k)); if (already) return { ...already };
  if (mine(key).length >= MAX_TILES) throw new ApiError('conflict', `You can have ${MAX_TILES} tiles on this project. Remove one from Home, then pin this.`, 409);
  const block = part !== undefined && whole.type === 'stats' ? { ...whole, items: [whole.items[part]] } : cut(whole);
  const own = part !== undefined && block.type === 'stats' ? block.items[0].label : ('title' in block && block.title) || (block.type === 'stages' ? 'Stages' : a.question);
  const wide = block.type === 'stats' ? block.items.length > 3 : ['table', 'line', 'stages', 'stacked'].includes(block.type);
  const t: Kept = { id: `tile-${++n}`, title: own, own, renamed: false, size: wide ? 'wide' : 'small', source: a.mode === 'instant' ? 'live' : 'snapshot', question: a.question, block, refs: a.refs, asOf: a.at, keys: [k] };
  mine(key).push(t);
  return { ...t };
}
export async function patch(key: string, id: string, p: TilePatch): Promise<HomeTile> {
  const t = find(key, id);
  if (p.size) t.size = p.size;
  if (p.title !== undefined) { t.renamed = !!p.title.trim(); t.title = p.title.trim() || t.own; }
  return { ...t };
}
export async function order(key: string, ids: string[]) { kept[key] = ids.map((id) => find(key, id)); }
export async function remove(key: string, id: string) { const tile = find(key, id); removed.set(id, { tile, at: mine(key).indexOf(tile) }); kept[key] = mine(key).filter((t) => t.id !== id); }
export async function restore(key: string, id: string): Promise<HomeTile> {
  const r = removed.get(id); if (!r) return { ...find(key, id) };
  mine(key).splice(r.at, 0, r.tile); removed.delete(id);
  return { ...r.tile };
}
