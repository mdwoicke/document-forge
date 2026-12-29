// Fresh blocks for a person's tiles. Live tiles run their ready-made question again, one question after another, each
// question once, all reading through one environment so the datasets they share are read once. No model, no saved
// conversation, no audit entry. A tile that cannot be refreshed keeps its last copy and says so.
import type { AskBlock, AskRef } from '../../../shared/ask.ts';
import type { HomeTile } from '../../../shared/hometiles.ts';
import { recipeFor } from '../ask/engine.ts';
import type { AskEnv, Recipe } from '../ask/types.ts';
import { cutBlock, ownTitle, pickBlock, refsFor } from './pick.ts';
import type { TileRow, TileStore } from './store.ts';

export function toTile(r: TileRow, stale?: HomeTile['stale']): HomeTile {
  const s = r.source;
  return {
    id: r.id, title: r.title ?? ownTitle(r.block, s.kind === 'live' ? s.asked : s.question, s.want.part), renamed: r.title !== null, size: r.size, source: s.kind, question: s.question,
    block: r.block, refs: r.refs, asOf: r.asOf, ...(stale ? { stale } : {}), keys: r.keys,
  };
}

type Ran = { blocks: AskBlock[]; refs: AskRef[]; at: string } | undefined;

export async function freshTiles(env: AskEnv, recipes: Recipe[], rows: TileRow[], store: TileStore): Promise<HomeTile[]> {
  const ran = new Map<string, Ran>();
  const run = async (id: string, question: string): Promise<Ran> => {
    if (ran.has(id)) return ran.get(id);
    let out: Ran;
    try {
      const recipe = recipeFor(env, { question, suggestionId: id }, recipes);
      if (recipe) { const r = await recipe.run(env); out = { blocks: r.blocks.filter(Boolean), refs: r.refs ?? [], at: new Date().toISOString() }; }
    } catch (e) { console.warn(`[hometiles] ${id}: ${(e as Error)?.message ?? String(e)}`); }
    ran.set(id, out);
    await new Promise<void>((r) => setImmediate(r)); // let other requests through between questions
    return out;
  };
  const tiles: HomeTile[] = [];
  for (const row of rows) {
    if (row.source.kind === 'snapshot') { tiles.push(toTile(row)); continue; }
    const got = await run(row.source.recipeId, row.source.question);
    const found = got && pickBlock(got.blocks, row.source.want);
    if (!got || !found) { tiles.push(toTile(row, got ? 'gone' : 'failed')); continue; }
    const block = cutBlock(found);
    const refs = refsFor(block, got.refs);
    store.keepCopy(row.id, block, refs, got.at);
    tiles.push(toTile({ ...row, block, refs, asOf: got.at }));
  }
  return tiles;
}
