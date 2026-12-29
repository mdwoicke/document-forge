// Choosing, naming and cutting the block a tile shows. Pure functions, no database.
import type { AskBlock, AskRef } from '../../../shared/ask.ts';
import { blockKey, isPinnable, steadyTitle, TILE_ITEMS, TILE_ROWS, type PinnableBlock, type TileSize } from '../../../shared/hometiles.ts';

/** What was pinned, kept so the same block can be found when the question is run again. */
export interface Want {
  type: PinnableBlock['type']; title?: string;
  /** blockKey at the time of pinning */
  key: string;
  /** turn among the blocks of the same type */
  nth: number;
  /** titles of the answer's other blocks of this type: a tile never slides over to one of those */
  others: string[];
  /** the label of the one number that was pinned */
  part?: string;
}

const titleOf = (b: AskBlock): string | undefined => ('title' in b ? b.title : undefined);

export function wantOf(blocks: AskBlock[], index: number, part?: number): Want {
  const b = blocks[index] as PinnableBlock;
  const title = titleOf(b);
  return {
    type: b.type, ...(title ? { title } : {}), key: blockKey(blocks, index), nth: blocks.slice(0, index).filter((x) => x.type === b.type).length,
    others: blocks.filter((x, i) => i !== index && x.type === b.type).map((x) => titleOf(x)).filter((t): t is string => !!t),
    ...(b.type === 'stats' && part !== undefined ? { part: b.items[part].label } : {}),
  };
}

/** The one number of a stats block, by its label. Never by position: another number under the same name would be wrong. */
export function onePart(b: AskBlock, label: string): PinnableBlock | undefined {
  if (b.type !== 'stats') return undefined;
  const near = b.items.filter((i) => steadyTitle(i.label) === steadyTitle(label));
  const it = b.items.find((i) => i.label === label) ?? (near.length === 1 ? near[0] : undefined);
  return it && { type: 'stats', items: [it] };
}

/** The pinned block in a fresh answer: by type and title, then by its turn among blocks of its type. */
export function pickBlock(blocks: AskBlock[], want: Want): PinnableBlock | undefined {
  const alike = blocks.filter((b): b is PinnableBlock => b.type === want.type && isPinnable(b));
  if (want.part !== undefined) {
    for (const b of [alike[want.nth], ...alike]) { const one = b && onePart(b, want.part); if (one) return one; }
    return undefined;
  }
  const exact = want.title ? alike.filter((b) => titleOf(b) === want.title) : [];
  if (exact.length === 1) return exact[0];
  // one of its neighbours, whose title may carry a count that has changed since
  const other = (b: AskBlock) => want.others.some((o) => o === titleOf(b) || (steadyTitle(o) === steadyTitle(titleOf(b)) && steadyTitle(o) !== steadyTitle(want.title)));
  const keyed = blocks.find((_, i) => blockKey(blocks, i) === want.key);
  const found = keyed && !other(keyed) ? (keyed as PinnableBlock) : alike[want.nth];
  return found && !other(found) ? found : undefined;
}

/** Cut to what a tile shows, with the full count kept. */
export function cutBlock(b: PinnableBlock): PinnableBlock {
  if (b.type === 'table' && b.rows.length > TILE_ROWS) return { ...b, rows: b.rows.slice(0, TILE_ROWS), total: b.total ?? b.rows.length };
  if (b.type === 'items' && b.items.length > TILE_ITEMS) return { ...b, items: b.items.slice(0, TILE_ITEMS), total: b.total ?? b.items.length };
  return b;
}
/** Only the links the block itself mentions. */
export function refsFor(b: PinnableBlock, refs: AskRef[] = []): AskRef[] {
  const said = JSON.stringify(b);
  return [...new Map(refs.filter((r) => said.includes(JSON.stringify(r.id).slice(1, -1))).map((r) => [r.id, r])).values()].slice(0, 60);
}

/** What a tile is called until the person renames it. `asked` names the question, for blocks with no title of their own. */
export function ownTitle(b: PinnableBlock, asked: string, part?: string): string {
  if (part !== undefined && b.type === 'stats') return b.items[0]?.label ?? part;
  return titleOf(b)?.trim() || (b.type === 'stages' ? 'Stages' : asked);
}
export function firstSize(b: PinnableBlock): TileSize {
  if (b.type === 'stats') return b.items.length > 3 ? 'wide' : 'small';
  if (b.type === 'table') return b.columns.length > 2 ? 'wide' : 'small';
  return b.type === 'line' || b.type === 'stages' || b.type === 'stacked' ? 'wide' : 'small';
}
