// The person's tiles, shared by the pin buttons in the chat and the tiles on Home, so a pin shows in both at once.
// Changes show at once and are put back, with a message, when the server refuses them.
import { create } from 'zustand';
import type { AskAnswer } from '@shared/ask.ts';
import { pinKey, type HomeTile, type TilePatch, type TilePin } from '@shared/hometiles.ts';
import { messageOf } from '../../../api/client.ts';
import { useSession } from '../../../store/session.ts';
import { toast } from '../../../store/ui.ts';
import { tilesApi } from './tiles-api.ts';
import { freshOver, inOrder } from './tiles-logic.ts';

interface Board { tiles?: HomeTile[]; pins?: TilePin[]; loading?: boolean; error?: string; loadedAt?: number }
export const useTiles = create<{ boards: Record<string, Board> }>(() => ({ boards: {} }));
const board = (key: string): Board => useTiles.getState().boards[key] ?? {};
const put = (key: string, patch: Partial<Board>) => useTiles.setState((s) => ({ boards: { ...s.boards, [key]: { ...s.boards[key], ...patch } } }));
const pinsOf = (tiles: HomeTile[]): TilePin[] => tiles.map(({ id, keys }) => ({ id, keys }));
/** Set the tiles and with them what the pin buttons show. */
const show = (key: string, tiles: HomeTile[]) => put(key, { tiles, pins: pinsOf(tiles) });

let person = 0;
/** counts the person's own changes, so a slow read never undoes one */
let changes = 0;
/** saves go out one at a time, in the order they were made */
let line: Promise<unknown> = Promise.resolve();
const inLine = <T,>(run: () => Promise<T>): Promise<T> => { const next = line.then(run, run); line = next.catch(() => undefined); return next; };
/** Do a change for whoever is signed in now; nothing is shown if someone else is by the time it is done. */
const forMe = async <T,>(run: () => Promise<T>): Promise<{ ok?: T; bad?: string } | undefined> => {
  const me = person;
  try { const ok = await inLine(run); return me === person ? { ok } : undefined; } catch (e) { return me === person ? { bad: messageOf(e) } : undefined; }
};

export async function loadTiles(key: string): Promise<void> {
  if (board(key).loading) return;
  const me = person; const at = changes; const first = !board(key).tiles;
  put(key, { loading: true, error: undefined });
  try {
    await line; // a change on its way is saved before the tiles are read
    const got = await tilesApi.list(key);
    if (me !== person) return;
    const now = board(key).tiles;
    show(key, at === changes || !now ? got.tiles : freshOver(now, got.tiles));
    put(key, { loading: false, loadedAt: Date.now() });
    if (first && at !== changes) void loadTiles(key);
  } catch (e) { if (me === person) put(key, { loading: false, error: messageOf(e), loadedAt: Date.now() }); }
}

const asked = new Set<string>();
/** What is pinned already, for the buttons. Asked once per project, however many blocks are on screen. */
export function loadPins(key: string): void {
  if (asked.has(key) || board(key).pins) return;
  asked.add(key);
  const me = person; const at = changes;
  tilesApi.pins(key).then((pins) => { if (me === person && !board(key).pins && at === changes) put(key, { pins }); }, () => { /* the buttons still work: pinning twice gives the same tile back */ })
    .finally(() => asked.delete(key));
}

export async function pinBlock(key: string, a: AskAnswer, blockIndex: number, part: number | undefined, openHome: () => void): Promise<void> {
  const r = await forMe(() => tilesApi.pin(key, { answerId: a.id, blockIndex, ...(part === undefined ? {} : { part }) }));
  if (!r) return;
  if (!r.ok) { toast(r.bad!, 'red'); return; }
  changes++;
  const t = r.ok; const b = board(key);
  const keys = [...new Set([...t.keys, pinKey(a, blockIndex, part)])];
  put(key, { pins: [...(b.pins ?? []).filter((p) => p.id !== t.id), { id: t.id, keys }], ...(b.tiles ? { tiles: b.tiles.some((x) => x.id === t.id) ? b.tiles : [...b.tiles, t] } : {}) });
  toast('Pinned to Home', 'green', { label: 'Open Home', run: openHome });
}

export async function removeTile(key: string, id: string): Promise<void> {
  const before = board(key); const tile = before.tiles?.find((t) => t.id === id);
  const drop = () => { const b = board(key); put(key, { ...(b.pins ? { pins: b.pins.filter((p) => p.id !== id) } : {}), ...(b.tiles ? { tiles: b.tiles.filter((t) => t.id !== id) } : {}) }); };
  /** back where it was, among whatever is there now */
  const back = () => {
    const b = board(key); const pin = before.pins?.find((p) => p.id === id);
    if (pin && b.pins && !b.pins.some((p) => p.id === id)) put(key, { pins: [...b.pins, pin] });
    if (tile && b.tiles && !b.tiles.some((t) => t.id === id)) { const tiles = [...b.tiles]; tiles.splice(before.tiles!.indexOf(tile), 0, tile); put(key, { tiles }); return tiles.map((t) => t.id); }
    return undefined;
  };
  changes++; drop();
  const r = await forMe(() => tilesApi.remove(key, id));
  if (!r) return;
  if (r.bad) { back(); toast(`The tile was not removed. ${r.bad}`, 'red'); void loadTiles(key); return; }
  toast(tile ? `"${tile.title}" was removed from Home` : 'Removed from Home', 'neutral', { label: 'Undo', run: () => void undo() });
  const undo = async () => {
    const u = await forMe(() => tilesApi.restore(key, id));
    if (!u) return;
    if (u.bad) { toast(u.bad, 'red'); return; }
    changes++;
    const ids = back();
    if (ids) void forMe(() => tilesApi.order(key, ids)); // others may have moved since; if this fails the tile is still back
  };
}

export async function patchTile(key: string, id: string, patch: TilePatch): Promise<string | undefined> {
  const was = board(key).tiles?.find((t) => t.id === id);
  const edit = (p: Partial<HomeTile>) => put(key, { tiles: board(key).tiles?.map((t) => (t.id === id ? { ...t, ...p } : t)) });
  changes++;
  if (patch.size) edit({ size: patch.size });
  const r = await forMe(() => tilesApi.patch(key, id, patch));
  if (!r) return undefined;
  if (r.bad) { if (was && patch.size) edit({ size: was.size }); return r.bad; }
  if (patch.title !== undefined) edit({ title: r.ok!.title, renamed: r.ok!.renamed });
  return undefined;
}

export async function saveOrder(key: string, ids: string[]): Promise<void> {
  const was = board(key).tiles; if (!was) return;
  const mine = ++changes;
  show(key, inOrder(was, ids));
  const r = await forMe(() => tilesApi.order(key, ids));
  if (!r?.bad) return;
  // a later change has its own save, which says for itself whether it worked
  if (mine === changes) show(key, inOrder(board(key).tiles ?? was, was.map((t) => t.id)));
  toast(`The new order was not saved, so the tiles are back where they were. ${r.bad}`, 'red');
  void loadTiles(key);
}

// Another person signing in on the same page must not see this one's tiles.
useSession.subscribe((s, p) => {
  if (s.user?.id === p.user?.id || !p.user) return;
  person++; asked.clear();
  useTiles.setState({ boards: {} });
});
