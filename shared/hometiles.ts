// Pinned tiles on Home: the shared contract. A person pins one block of an Ask Forge answer and it becomes a tile on
// their own Home page. A block of a ready-made question is live (the question is run again each time Home loads); a
// block of any other answer is a dated snapshot. The client never sends content, only which block of which answer.
// Erasable TypeScript only (no enums, no namespaces): the server runs this file through type stripping.
import type { AskAnswer, AskBlock, AskRef } from './ask.ts';

export const MAX_TILES = 12;
export const MAX_TILE_TITLE = 80;
/** A tile is a glance, not a report: longer lists are cut and keep their full count. */
export const TILE_ROWS = 12;
export const TILE_ITEMS = 8;

export type TileSize = 'small' | 'wide';
export const PINNABLE = ['stats', 'bars', 'ring', 'stacked', 'line', 'stages', 'table', 'items'] as const;
export type PinnableBlock = Extract<AskBlock, { type: (typeof PINNABLE)[number] }>;
export const isPinnable = (b: AskBlock): b is PinnableBlock => (PINNABLE as readonly string[]).includes(b.type);

export interface HomeTile {
  id: string;
  /** What the tile is called: the person's own name for it, else the name of what it shows. */
  title: string;
  /** The person gave it a name of their own. */
  renamed: boolean;
  size: TileSize;
  source: 'live' | 'snapshot';
  /** The question the block came from. */
  question: string;
  block: PinnableBlock;
  refs: AskRef[];
  /** When the numbers in `block` were read. */
  asOf: string;
  /** A live tile that could not be refreshed shows its last copy. failed: the question could not be answered. gone: the answer no longer has this part. */
  stale?: 'failed' | 'gone';
  /** Which blocks of which answers this tile stands for (pinKey). */
  keys: string[];
}
/** GET /api/projects/:p/home/tiles */
export interface HomeTiles { projectKey: string; tiles: HomeTile[] }
/** GET /api/projects/:p/home/tiles/pins: only what the pin buttons need, with nothing run again. */
export interface TilePin { id: string; keys: string[] }
/** POST /api/projects/:p/home/tiles. `part` is the position of one number in a stats block. Pinning the same thing again returns the tile that is there. */
export interface PinRequest { answerId: string; blockIndex: number; part?: number }
/** PATCH /api/projects/:p/home/tiles/:id. An empty title goes back to the tile's own name. */
export interface TilePatch { title?: string; size?: TileSize }
/** PUT /api/projects/:p/home/tiles/order: every tile id, in the new order. */
export interface TileOrder { ids: string[] }
// DELETE /api/projects/:p/home/tiles/:id removes a tile; POST /api/projects/:p/home/tiles/:id/restore puts it back (Undo).

// ---------- which block is which ----------

const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** A title without its numbers, so "Open questions (12)" is still the same block when the count is 11. */
export const steadyTitle = (s: string | undefined) => plain((s ?? '').replace(/\d[\d.,]*/g, ' '));
const titleOf = (b: AskBlock): string | undefined => ('title' in b ? b.title : undefined);

/** A block's place in its answer: its type, its title, and its turn among blocks that share both. */
export function blockKey(blocks: AskBlock[], index: number): string {
  const b = blocks[index];
  const same = (x: AskBlock) => x.type === b.type && steadyTitle(titleOf(x)) === steadyTitle(titleOf(b));
  return `${b.type}|${steadyTitle(titleOf(b))}|${blocks.slice(0, index).filter(same).length}`;
}
/** The same block of the same ready-made question has the same key however often it is asked. Any other answer is one of a kind. */
export function pinKey(a: Pick<AskAnswer, 'id' | 'question' | 'mode' | 'blocks'>, index: number, part?: number): string {
  const b = a.blocks[index];
  const one = part !== undefined && b.type === 'stats' ? `|${b.items[part]?.label ?? part}` : '';
  return a.mode === 'instant' ? `q|${plain(a.question)}|${blockKey(a.blocks, index)}${one}` : `a|${a.id}|${index}${one}`;
}
