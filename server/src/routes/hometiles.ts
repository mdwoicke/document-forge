// Pinned tiles on Home (shared/hometiles.ts). Any signed-in person builds their own set on each project, and every
// route reads and writes only the caller's own tiles.
import { randomUUID } from 'node:crypto';
import type { Express, Request, Response } from 'express';
import type { Project } from '../../../shared/types.ts';
import { isPinnable, MAX_TILE_TITLE, MAX_TILES, pinKey, type HomeTiles, type PinRequest, type TilePin } from '../../../shared/hometiles.ts';
import { DATASETS } from '../ask/datasets/index.ts';
import { makeEnv, recipeFor } from '../ask/engine.ts';
import { RECIPES } from '../ask/recipes/index.ts';
import { ensureThreadTables, loadTurns } from '../ask/threads.ts';
import type { AskEnv, Recipe } from '../ask/types.ts';
import { normalise } from '../ask/validate.ts';
import { cutBlock, firstSize, onePart, refsFor, wantOf } from '../hometiles/pick.ts';
import { freshTiles, toTile } from '../hometiles/refresh.ts';
import { ensureTileTable, tileStore, type TileRow, type TileStore } from '../hometiles/store.ts';
import type { AskCtx } from './ask.ts';

const FULL = `You can have ${MAX_TILES} tiles on this project. Remove one from Home, then pin this.`;
const GONE = 'That tile is no longer on your Home page.';
const ASK_AGAIN = 'This answer is no longer in your conversation. Ask the question again, then pin it.';

/** The ready-made question an answer came from. The chat also accepts the short text of its button as the question. */
const recipeOf = (env: AskEnv, question: string, recipes: Recipe[]) => recipeFor(env, { question }, recipes)
  ?? recipes.find((r) => normalise(r.question) === normalise(question)) ?? recipes.find((r) => normalise(r.label) === normalise(question));

export function register(app: Express, ctx: AskCtx): void {
  ensureThreadTables(ctx.db);
  ensureTileTable(ctx.db);
  const any = ctx.requireRole();
  const recipes = () => ctx.askDeps?.recipes ?? RECIPES;
  const envFor = (req: Request, project: Project) => makeEnv(ctx, project, ctx.user(req), ctx.askDeps?.datasets ?? DATASETS);
  const base = '/api/projects/:p/home/tiles';
  /** A route about one person's tiles on one project. */
  const mine = (fn: (req: Request, res: Response, store: TileStore, project: Project) => unknown) => ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    return fn(req, res, tileStore(ctx.db, project.id, ctx.user(req).id), project);
  });

  app.get(base, any, mine(async (req, res, store, project) => {
    res.json({ projectKey: project.key, tiles: await freshTiles(envFor(req, project), recipes(), store.list(), store) } satisfies HomeTiles);
  }));

  app.get(`${base}/pins`, any, mine((_req, res, store) => { res.json(store.list().map((t) => ({ id: t.id, keys: t.keys })) satisfies TilePin[]); }));

  app.post(base, any, mine((req, res, store, project) => {
    const b = (req.body ?? {}) as Partial<Record<keyof PinRequest, unknown>>;
    if (typeof b.answerId !== 'string' || !Number.isInteger(b.blockIndex) || (b.part !== undefined && !Number.isInteger(b.part))) return ctx.fail(res, 'invalid', 'Choose which part of the answer to pin.');
    const index = b.blockIndex as number; const part = b.part as number | undefined;
    const a = loadTurns(ctx.db, project.id, ctx.user(req).id).find((t) => t.role === 'assistant' && t.answer?.id === b.answerId)?.answer;
    if (!a) return ctx.fail(res, 'not-found', ASK_AGAIN);
    const whole = a.blocks[index];
    if (!whole || !isPinnable(whole)) return ctx.fail(res, 'invalid', 'This part of the answer cannot be pinned. Pin a chart, a number, a table or a list.');
    if (part !== undefined && (whole.type !== 'stats' || !whole.items[part])) return ctx.fail(res, 'invalid', 'That number is not in this answer. Choose one that is.');

    const recipe = a.mode === 'instant' ? recipeOf(envFor(req, project), a.question, recipes()) : undefined;
    if (a.mode === 'instant' && !recipe) return ctx.fail(res, 'conflict', 'This ready-made question has changed since you asked it. Ask it again, then pin it.');
    // a ready-made question has one key for its full words and one for its short text, so the pin shows as pressed for both
    const keys = [...new Set([pinKey(a, index, part), ...(recipe ? [recipe.question, recipe.label].map((question) => pinKey({ ...a, question }, index, part)) : [])])];
    const have = store.list();
    const already = have.find((t) => t.keys.some((k) => keys.includes(k)));
    if (already) { res.json(toTile(already)); return; }
    if (have.length >= MAX_TILES) return ctx.fail(res, 'conflict', FULL);

    const want = wantOf(a.blocks, index, part);
    const block = cutBlock(want.part !== undefined ? onePart(whole, want.part)! : whole);
    const row: Omit<TileRow, 'projectId' | 'userId' | 'position'> = {
      id: randomUUID(), title: null, size: firstSize(block), block, refs: refsFor(block, a.refs), keys, asOf: a.at,
      source: recipe ? { kind: 'live', recipeId: recipe.id, question: recipe.question, asked: recipe.label, want } : { kind: 'snapshot', question: a.question, want },
    };
    store.add(row);
    res.status(201).json(toTile(store.get(row.id)!));
  }));

  app.put(`${base}/order`, any, mine((req, res, store) => {
    const ids = (req.body as { ids?: unknown } | undefined)?.ids;
    if (!Array.isArray(ids) || !ids.every((i) => typeof i === 'string')) return ctx.fail(res, 'invalid', 'Send every tile in its new order.');
    const have = new Set(store.list().map((t) => t.id));
    if (ids.length !== have.size || new Set(ids).size !== ids.length || !ids.every((i) => have.has(i))) return ctx.fail(res, 'conflict', 'Your tiles changed in another window, so this order was not saved. Refresh your tiles and try again.');
    ctx.repo.transaction(() => store.order(ids));
    res.json({ ids });
  }));

  app.patch(`${base}/:id`, any, mine((req, res, store) => {
    const t = store.get(String(req.params.id)); if (!t) return ctx.fail(res, 'not-found', GONE);
    const b = (req.body ?? {}) as { title?: unknown; size?: unknown };
    if (b.title !== undefined && typeof b.title !== 'string') return ctx.fail(res, 'invalid', 'Type a name for the tile.');
    if (b.size !== undefined && b.size !== 'small' && b.size !== 'wide') return ctx.fail(res, 'invalid', 'A tile is either small or wide.');
    const title = b.title === undefined ? t.title : (b.title as string).replace(/\s+/g, ' ').trim() || null;
    if (title && title.length > MAX_TILE_TITLE) return ctx.fail(res, 'invalid', `That name is ${title.length} characters long. Shorten it to ${MAX_TILE_TITLE} or fewer.`);
    store.edit(t.id, title, (b.size as TileRow['size'] | undefined) ?? t.size);
    res.json(toTile(store.get(t.id)!));
  }));

  app.delete(`${base}/:id`, any, mine((req, res, store) => {
    const t = store.get(String(req.params.id)); if (!t) return ctx.fail(res, 'not-found', GONE);
    store.remove(t.id);
    res.json({ id: t.id });
  }));

  app.post(`${base}/:id/restore`, any, mine((req, res, store) => {
    const id = String(req.params.id);
    const here = store.get(id); if (here) { res.json(toTile(here)); return; }
    const t = store.getRemoved(id); if (!t) return ctx.fail(res, 'not-found', 'This tile was removed too long ago to bring back. Pin it again from Ask Forge.');
    const have = store.list();
    if (have.some((x) => x.keys.some((k) => t.keys.includes(k)))) return ctx.fail(res, 'conflict', 'This is already on your Home page.');
    if (have.length >= MAX_TILES) return ctx.fail(res, 'conflict', FULL);
    store.restore(id);
    res.json(toTile(store.get(id)!));
  }));
}
