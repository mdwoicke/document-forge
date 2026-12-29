// The person's pinned tiles at the top of Home (screens/home/RoleHome.tsx). Each tile is one block of an Ask Forge answer,
// drawn as the chat draws it, so its bars, slices and ids still open the items behind them.
import { Component, useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { MAX_TILE_TITLE, type HomeTile } from '@shared/hometiles.ts';
import { One } from '../../../ask/Blocks.tsx';
import { useOpener } from '../../../ask/open.ts';
import { openAsk } from '../../../ask/store.ts';
import { Dialog } from '../../../components/Dialog.tsx';
import { Icon } from '../../../components/Icon.tsx';
import { Button, Field, Pill } from '../../../components/primitives.tsx';
import { toast } from '../../../store/ui.ts';
import { Menu } from './Menu.tsx';
import { freshness, movedText, moveTo } from './tiles-logic.ts';
import { loadTiles, patchTile, removeTile, saveOrder, useTiles } from './tiles-store.ts';
import { useDragOrder } from './useDragOrder.ts';
import '../../../styles/hometiles.css';

const AGAIN_MS = 60_000;

/** A tile that cannot be drawn must not take Home down with it. */
class Guard extends Component<{ children: ReactNode; fallback: ReactNode; /** new content is worth another try */ of?: unknown }, { bad: boolean }> {
  state = { bad: false };
  static getDerivedStateFromError() { return { bad: true }; }
  componentDidUpdate(before: { of?: unknown }) { if (this.state.bad && before.of !== this.props.of) this.setState({ bad: false }); }
  render() { return this.state.bad ? this.props.fallback : this.props.children; }
}

export function HomeTiles({ projectKey }: { projectKey: string }) {
  return <Guard key={projectKey} fallback={<p className="ht-line">Your tiles could not be shown. Reload the page to try again.</p>}><Tiles projectKey={projectKey} /></Guard>;
}

function Tiles({ projectKey: key }: { projectKey: string }) {
  const { tiles, loading, error } = useTiles((s) => s.boards[key]) ?? {};
  const [say, setSay] = useState('');
  const [naming, setNaming] = useState<HomeTile>();
  const grid = useRef<HTMLUListElement>(null);
  const toFocus = useRef<string>();

  useEffect(() => {
    void loadTiles(key);
    const back = () => { if (document.visibilityState === 'visible' && Date.now() - (useTiles.getState().boards[key]?.loadedAt ?? 0) >= AGAIN_MS) void loadTiles(key); };
    window.addEventListener('focus', back); document.addEventListener('visibilitychange', back);
    return () => { window.removeEventListener('focus', back); document.removeEventListener('visibilitychange', back); };
  }, [key]);

  const list = tiles ?? [];
  const ids = list.map((t) => t.id);
  const reorder = useCallback((order: string[], id: string) => {
    const t = useTiles.getState().boards[key]?.tiles?.find((x) => x.id === id);
    if (t) setSay(movedText(t.title, order, id));
    void saveOrder(key, order);
  }, [key]);
  const drag = useDragOrder(grid, ids, list.map((t) => `${t.id}:${t.size}`).join(), reorder);
  // a tile that changes place can lose the focus: its menu button takes it back
  useLayoutEffect(() => { if (toFocus.current) { grid.current?.querySelector<HTMLElement>(`[data-tile="${toFocus.current}"] .ht-more`)?.focus(); toFocus.current = undefined; } });

  const move = (t: HomeTile, by: number) => { toFocus.current = t.id; reorder(moveTo(ids, t.id, ids.indexOf(t.id) + by), t.id); };
  const resize = async (t: HomeTile) => {
    const size = t.size === 'wide' ? 'small' : 'wide';
    toFocus.current = t.id; setSay(`${t.title} is now ${size}.`);
    const bad = await patchTile(key, t.id, { size }); if (bad) toast(`The size was not saved. ${bad}`, 'red');
  };
  const remove = (t: HomeTile) => {
    const i = ids.indexOf(t.id); const next = ids[i + 1] ?? ids[i - 1];
    if (next) toFocus.current = next; else window.setTimeout(() => document.querySelector<HTMLElement>('.ht-line .btn')?.focus(), 0);
    void removeTile(key, t.id);
  };
  const refresh = async () => { await loadTiles(key); setSay(useTiles.getState().boards[key]?.error ? '' : 'Your tiles are up to date.'); };

  if (!tiles) {
    return error
      ? <p className="ht-line" id="home-tiles" role="alert"><Icon name="alert" size={15} /><span>Your tiles could not be loaded. {error}</span><Button size="sm" icon="refresh" onClick={() => void loadTiles(key)}>Try again</Button></p>
      : <p className="ht-line" id="home-tiles" role="status">Loading your tiles</p>;
  }
  if (!list.length) {
    return <p className="ht-line" id="home-tiles" data-testid="home-tiles-empty"><Icon name="pin" size={15} /><span>Pin a chart or a number from any Ask Forge answer and it shows here.</span><Button size="sm" onClick={openAsk}>Open Ask Forge</Button></p>;
  }
  return (
    <section className="ht" id="home-tiles" aria-labelledby="ht-title" data-testid="home-tiles">
      <div className="ht-top">
        <h2 id="ht-title">Your tiles</h2>
        {error && <span className="ht-bad" role="alert">Your tiles could not be refreshed. {error}</span>}
        <Button size="sm" variant="ghost" icon="refresh" aria-disabled={loading || undefined} onClick={() => { if (!loading) void refresh(); }}>{loading ? 'Refreshing' : 'Refresh'}</Button>
      </div>
      <div className="ht-room">
        <ul ref={grid} className={`ht-grid ${drag.heldId ? 'dragging' : ''}`}>
          {list.map((t, i) => (
            <li key={t.id} data-tile={t.id} className={`ht-tile ${t.size} ${drag.heldId === t.id ? 'held' : ''}`} style={drag.place(t.id)}>
              <Tile tile={t} projectKey={key} grip={list.length > 1 ? drag.onPointerDown(t.id) : undefined} first={i === 0} last={i === list.length - 1}
                onRename={() => setNaming(t)} onSize={() => void resize(t)} onMove={(by) => move(t, by)} onRemove={() => remove(t)} />
            </li>
          ))}
        </ul>
      </div>
      <div className="sr-only" aria-live="polite" data-testid="home-tiles-live">{say}</div>
      {naming && <Rename tile={naming} projectKey={key} onClose={() => setNaming(undefined)} />}
    </section>
  );
}

interface TileProps { tile: HomeTile; projectKey: string; grip?: ReturnType<ReturnType<typeof useDragOrder>['onPointerDown']>; first: boolean; last: boolean; onRename: () => void; onSize: () => void; onMove: (by: number) => void; onRemove: () => void }
function Tile({ tile: t, projectKey, grip, first, last, onRename, onSize, onMove, onRemove }: TileProps) {
  const open = useOpener(projectKey, t.refs);
  const [menu, setMenu] = useState(false);
  const f = freshness(t);
  const unit = 'unit' in t.block && t.block.unit !== '%' ? t.block.unit : undefined;
  // the tile's own heading says it already
  const said = t.block.type === 'stats' && t.block.items.length === 1 && t.block.items[0].label === t.title;
  return (
    <article className={`card ht-card ${menu ? 'menu-open' : ''} ${said ? 'said' : ''}`} aria-label={t.title}>
      <header>
        {/* moving by keyboard is in the menu, so the handle is for the pointer alone */}
        {grip && <span className="ht-grip" onPointerDown={grip} title="Drag to move" aria-hidden="true"><Icon name="grip" size={16} /></span>}
        <h3 title={t.question}>{t.title}{unit && <span className="muted">, {unit}</span>}</h3>
        <Menu className="ht-more" icon="chevronDown" label={`Options for ${t.title}`} onOpen={setMenu} items={[
          { id: 'rename', label: 'Rename', run: onRename },
          { id: 'size', label: t.size === 'wide' ? 'Make small' : 'Make wide', run: onSize },
          { id: 'earlier', label: 'Move earlier', off: first, run: () => onMove(-1) },
          { id: 'later', label: 'Move later', off: last, run: () => onMove(1) },
          { id: 'remove', label: 'Remove', danger: true, run: onRemove },
        ]} />
      </header>
      <div className="ht-body" data-block={t.block.type}>
        <Guard of={t.block} fallback={<p className="muted small">This tile could not be drawn. Remove it and pin the answer again.</p>}><One block={t.block} projectKey={projectKey} refs={t.refs} open={open} /></Guard>
      </div>
      <footer><Pill tone={f.tone}>{f.badge}</Pill><span>{f.text}</span></footer>
    </article>
  );
}

function Rename({ tile, projectKey, onClose }: { tile: HomeTile; projectKey: string; onClose: () => void }) {
  const [title, setTitle] = useState(tile.title);
  const [bad, setBad] = useState<string>();
  const [busy, setBusy] = useState(false);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (title.trim() === tile.title) { onClose(); return; }
    setBusy(true);
    const no = await patchTile(projectKey, tile.id, { title });
    setBusy(false);
    if (no) setBad(no); else onClose();
  };
  return (
    <Dialog open onClose={onClose} title="Rename this tile" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="ht-rename" disabled={busy}>Save</Button></>}>
      <form id="ht-rename" onSubmit={(e) => void save(e)}>
        <Field label="Name" htmlFor="ht-name" error={bad} hint="Leave it empty to go back to the name it came with.">
          <input id="ht-name" className="input" value={title} maxLength={MAX_TILE_TITLE} onChange={(e) => setTitle(e.target.value)} onFocus={(e) => e.target.select()} />
        </Field>
      </form>
    </Dialog>
  );
}
