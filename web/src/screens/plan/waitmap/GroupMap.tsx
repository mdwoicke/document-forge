// The map of Plan > Who waits on whom. It never starts from every story: first the waiting board (what holds up the most
// work, then what each epic or system is waiting for), then one group opened into three columns, then one item and what
// is around it. Escape goes back up, and the keyboard returns to what was opened. Suggestions are kept apart and are in
// no count.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { MapGroup, MapItem, MapLink, WaitMap } from '@shared/waitmap.ts';
import { Icon } from '../../../components/Icon.tsx';
import { Button, Segmented } from '../../../components/primitives.tsx';
import {
  dealCards, holdUps, inShort, itemMeta, KIND_SHAPE, kindWord, levels, lineShape, neighbours, openGroup, plural, workRows,
  type Dir, type HoldRow, type Lens, type MapIndex, type WorkLine, type WorkRow,
} from './waitmap-logic.ts';
import { ItemName, LinkLine, Moved, type Act } from './parts.tsx';

/** What is open: nothing (the board), a group, or an item (with the group it was opened from, when there was one).
 *  `from` finds what was pressed on the board, so that the keyboard can go back to it. */
export interface Spot { group?: string; item?: string; from?: string }
type Depth = '1' | '2' | 'all';
/** What a person opened on the board. It is kept here, so it is still open when they come back from a group or an item. */
interface BoardState { rows: number; lines: string[]; cards: string[] }
const ROWS = 8;
const MORE = 20;
const FOLD_PAST = 12;
const FOLDED = 2;

export function GroupMap({ map, ix, lens, spot, setSpot, act }: { map: WaitMap; ix: MapIndex; lens: Lens; spot: Spot; setSpot: (s: Spot) => void; act: Act }) {
  const groups = useMemo(() => map.groups.filter((g) => g.lens === lens), [map, lens]);
  const group = groups.find((g) => g.id === spot.group);
  const item = spot.item ? ix.item.get(spot.item) : undefined;
  const back = useRef<string[]>();
  const host = useRef<HTMLDivElement>(null);
  const [board, setBoard] = useState<BoardState>({ rows: ROWS, lines: [], cards: [] });

  // the first of these that is on the board: what was pressed, the row of the item, the title of the group, any title
  const toTop = () => {
    back.current = [spot.from, spot.item && `.wm-hold[data-item="${CSS.escape(spot.item)}"]`, spot.group && `[data-group="${CSS.escape(spot.group)}"]`, '[data-group]'].filter((s): s is string => !!s);
    setSpot({});
  };
  const up = () => {
    if (item && group) { back.current = [`[data-item="${CSS.escape(item.id)}"]`]; setSpot({ group: group.id, from: spot.from }); } else toTop();
  };
  // Escape goes up one level, unless a field or a dialog is using it
  const upRef = useRef(up);
  upRef.current = up;
  const deep = !!(item || group);
  useEffect(() => {
    if (!deep) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || (e.target as HTMLElement)?.closest?.('input,textarea,select,[role=dialog]')) return;
      upRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [deep]);
  // coming back up, the keyboard is on what was opened
  useEffect(() => {
    if (!back.current) return;
    const el = back.current.map((s) => host.current?.querySelector<HTMLElement>(s)).find(Boolean);
    back.current = undefined;
    const closed = el?.closest('details');
    if (closed) closed.open = true;
    el?.focus();
  }, [spot]);

  return (
    <div ref={host} className="wm-map" data-testid="wait-map-view">
      {item ? <ItemView key={item.id} id={item.id} group={group} ix={ix} act={act} onPick={(id) => setSpot({ ...spot, item: id })} onUp={up} onTop={toTop} />
        : group ? <GroupView key={group.id} map={map} ix={ix} lens={lens} group={group} onPick={(id) => setSpot({ group: group.id, item: id, from: spot.from })} onUp={up} act={act} restoring={!!back.current} />
          : <Board map={map} ix={ix} lens={lens} state={board} setState={setBoard} onOpen={setSpot} />}
    </div>
  );
}

// ---------- the waiting board ----------
interface BoardProps { map: WaitMap; ix: MapIndex; lens: Lens; state: BoardState; setState: (s: BoardState) => void; onOpen: (s: Spot) => void }

function Board({ map, ix, lens, state, setState, onOpen }: BoardProps) {
  const holds = useMemo(() => holdUps(map, ix, lens), [map, ix, lens]);
  const work = useMemo(() => workRows(map, ix, lens), [map, ix, lens]);
  return (
    <div className="wm-board" data-testid="wait-map-overview">
      {holds.length > 0 && <Holds holds={holds} ix={ix} lens={lens} state={state} setState={setState} onOpen={onOpen} />}
      {/* with no link of any kind the page has said so already, above the map */}
      {!holds.length && map.links.length > 0 && <p className="small">Nothing waits on anything yet: {map.totals.suggested > 0 ? 'there are only suggestions, and a suggestion is not counted until a person confirms it.' : 'every suggestion was dismissed.'}</p>}
      <Work work={work} ix={ix} lens={lens} state={state} setState={setState} onOpen={onOpen} />
    </div>
  );
}

/** What moved, what holds up the most and what to do next. The page shows it above the alerts, over the map and the list alike. */
export function Short({ map, ix, lens, onShow }: { map: WaitMap; ix: MapIndex; lens: Lens; onShow: (id: string) => void }) {
  const { key = '' } = useParams();
  const { moved, most, next } = useMemo(() => inShort(map, ix, holdUps(map, ix, lens)), [map, ix, lens]);
  const toAlerts = () => { const h = document.getElementById('wm-alerts-h'); h?.focus(); h?.scrollIntoView({ block: 'start' }); };
  return (
    <section className={`card wm-short${moved.alerts ? ' alert' : ''}`} aria-labelledby="wm-short-h" data-testid="wait-short">
      <h3 id="wm-short-h">In short</h3>
      <p>{moved.alerts && <span className="wm-flag" aria-hidden="true">» </span>}{moved.text}{moved.alerts && <> <button type="button" className="wm-link underline" onClick={toAlerts}>Read the alerts</button></>}</p>
      {most && <p>{most.text} <button type="button" className="wm-link underline" aria-label={`Open it: ${ix.item.get(most.item)?.title}`} onClick={() => onShow(most.item)}>Open it</button></p>}
      {next && <p>{next.text}{next.question && <> <Link to={`/p/${key}/questions?item=${encodeURIComponent(next.question)}`}>See the question</Link></>}</p>}
    </section>
  );
}

/** How many, as a length. The count in words always stands beside it, so it is not read out. */
function Bar({ n, of }: { n: number; of: number }) {
  return <span className="wm-bar-track" aria-hidden="true"><span style={{ width: `${(100 * n) / of}%` }} /></span>;
}
/** The word that says a click opens something. It is part of the button it stands in. */
const Open = () => <span className="wm-go">Open<span aria-hidden="true">{'\u00a0›'}</span></span>;
/** The kind as a shape and a word, the id of a story or a question, and the whole title. */
function Naming({ i }: { i: MapItem }) {
  const word = kindWord(i);
  return (
    <span className="wm-naming">
      <span className="wm-kind"><span aria-hidden="true">{KIND_SHAPE[i.kind]}</span>{word !== i.title && ` ${word}`}{(i.kind === 'story' || i.kind === 'question') && <> <span className="id">{i.id}</span></>}</span>{' '}
      <b>{i.title}</b>
    </span>
  );
}
function Facts({ i }: { i: MapItem }) {
  return <>{i.kind !== 'party' && <span className="xsmall muted">{itemMeta(i).join(' · ')}</span>} <Moved i={i} /></>;
}
/** Moves the keyboard to the first of the things a button has just added, after they are drawn. */
const focusSoon = (find: () => HTMLElement | null | undefined) => window.setTimeout(() => find()?.focus(), 0);

function Holds({ holds, ix, lens, state, setState, onOpen }: { holds: HoldRow[] } & Omit<BoardProps, 'map'>) {
  const list = useRef<HTMLOListElement>(null);
  const left = holds.length - state.rows;
  const more = () => { const at = state.rows; setState({ ...state, rows: at + MORE }); focusSoon(() => list.current?.children[at]?.querySelector('button')); };
  return (
    <section className="card wm-holds" aria-labelledby="wm-holds-h" data-testid="wait-holds">
      <h4 id="wm-holds-h">What holds up the most work</h4>
      <p className="small muted">The longest bar is the thing the most stories wait on. A role or an organisation named here is where the work waits, not who is at fault. Suggestions are not counted. Open a row to see the stories that wait and the sentence behind each link.</p>
      <ol className="list-plain" ref={list}>
        {holds.slice(0, state.rows).map((h) => {
          const i = ix.item.get(h.id)!;
          return (
            <li key={h.id}>
              <button type="button" className="wm-hold" data-item={h.id} onClick={() => onOpen({ item: h.id, from: `.wm-hold[data-item="${CSS.escape(h.id)}"]` })}>
                <span className="wm-text"><Naming i={i} /> <Facts i={i} /></span>{' '}
                <Bar n={h.waiting} of={holds[0].waiting} />{' '}
                <span className="wm-count"><b>{h.stories ? plural(h.waiting, 'story waits', 'stories wait') : plural(h.waiting, 'item waits', 'items wait')} on it</b>{h.groups > 0 && <> <span className="xsmall muted">in {plural(h.groups, lens)}</span></>} <Open /></span>
              </button>
            </li>
          );
        })}
      </ol>
      {holds.length > ROWS && (
        <p className="small wm-more">
          {left > 0 && <Button size="sm" data-testid="wait-holds-more" onClick={more}>Show {Math.min(MORE, left)} more</Button>}
          <span className="muted">{Math.min(state.rows, holds.length)} of {holds.length} things that work waits on</span>
        </p>
      )}
    </section>
  );
}

function Work({ work, ix, lens, state, setState, onOpen }: { work: WorkRow[] } & Omit<BoardProps, 'map'>) {
  const fold = work.length > FOLD_PAST ? FOLDED : Infinity;
  const columns = useMemo(() => dealCards(work, fold), [work, fold]);
  return (
    <section className="wm-works" aria-labelledby="wm-work-h" data-testid="wait-work">
      <h4 id="wm-work-h">{lens === 'epic' ? 'What each epic is waiting for' : 'What the work in each system is waiting for'}</h4>
      <p className="small muted">Each bar is the share of its stories that wait. One story can wait on more than one thing, so the lines do not add up.</p>
      {/* one list for a screen reader; the two columns are only where its cards stand */}
      <div role="list" className="wm-work-grid">
        {columns.map((cards, k) => (
          <div key={k} role="presentation" className="wm-work-col">
            {cards.map((w) => <WorkCard key={w.group.id} w={w} ix={ix} lens={lens} state={state} setState={setState} onOpen={onOpen} shown={state.cards.includes(w.group.id) ? Infinity : fold} />)}
          </div>
        ))}
      </div>
    </section>
  );
}

function WorkCard({ w, shown, ix, lens, state, setState, onOpen }: { w: WorkRow; shown: number } & Omit<BoardProps, 'map'>) {
  const { group } = w;
  const list = useRef<HTMLUListElement>(null);
  const hidden = w.lines.length - shown;
  const rest = () => { setState({ ...state, cards: [...state.cards, group.id] }); focusSoon(() => list.current?.children[shown]?.querySelector('button')); };
  return (
    <div role="listitem" className="card wm-work" data-work={group.id}>
      <div className="wm-work-head">
        <h5><button type="button" className="wm-link" data-group={group.id} onClick={() => onOpen({ group: group.id, from: `[data-group="${CSS.escape(group.id)}"]` })}>{group.title} <Open /></button></h5>
        <span className="small muted">{plural(w.stories, 'story', 'stories')}</span>
        {group.alerts > 0 && <span className="small wm-flag"><span aria-hidden="true">»</span> {plural(group.alerts, 'alert')} inside</span>}
      </div>
      {w.lines.length > 0 && <ul className="list-plain wm-work-lines" ref={list}>{w.lines.slice(0, shown).map((l) => <Line key={l.on} w={w} l={l} ix={ix} state={state} setState={setState} onOpen={onOpen} />)}</ul>}
      {hidden > 0 && <button type="button" className="wm-link small underline wm-rest" aria-label={`Show the other ${hidden}: ${group.title}`} onClick={rest}>Show the other {hidden}</button>}
      <p className="small muted wm-free">Not waiting on anything: {w.free} of {w.stories}</p>
      {w.suggested > 0 && <p className="small wm-unsure"><span aria-hidden="true">◌</span> {plural(w.suggested, 'suggestion')}, not counted. Open the {lens} to read {w.suggested === 1 ? 'it' : 'them'}.</p>}
    </div>
  );
}

function Line({ w, l, ix, state, setState, onOpen }: { w: WorkRow; l: WorkLine } & Omit<BoardProps, 'map' | 'lens'>) {
  const id = `${w.group.id}|${l.on}`;
  const open = state.lines.includes(id);
  const here = `[data-line="${CSS.escape(id)}"]`;
  return (
    <li>
      <button type="button" className={`wm-wait${l.own ? ' own' : ''}`} data-line={id} aria-expanded={open} onClick={() => setState({ ...state, lines: open ? state.lines.filter((x) => x !== id) : [...state.lines, id] })}>
        {/* stories that wait on their own epic or system matter least here: words only, no bar */}
        <span className="wm-text"><span>{!l.own && <><span className="wm-kind" aria-hidden="true">{lineShape(l)}</span> </>}{l.title}{l.own && `: ${l.stories}\u00a0of\u00a0${w.stories}`}</span>{l.movedLater && <> <span className="wm-flag"><span aria-hidden="true">»</span> something here moved later</span></>}</span>{' '}
        {!l.own && <><Bar n={l.stories} of={w.stories} />{' '}<span className="wm-count">{l.stories} of {w.stories} wait</span>{' '}</>}
        <span className="wm-go">{open ? 'hide' : 'show'}</span>
      </button>
      {open && (
        <ul className="list-plain wm-items">
          {l.items.map((x) => {
            const i = ix.item.get(x.id)!;
            return (
              <li key={x.id}>
                <button type="button" className="wm-item" data-item={x.id} onClick={() => onOpen({ group: w.group.id, item: x.id, from: `${here} + ul [data-item="${CSS.escape(x.id)}"]` })}>
                  <Naming i={i} /> <Facts i={i} /> <span className="xsmall muted">{plural(x.stories, 'story here waits', 'stories here wait')} on it</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

function Crumb({ trail, here, onUp }: { trail: { text: string; go: () => void }[]; here: string; onUp: () => void }) {
  return (
    <nav className="wm-crumb small" aria-label="Where you are in the overview">
      {trail.map((t) => <span key={t.text} className="row"><button type="button" className="wm-link underline" onClick={t.go}>{t.text}</button><Icon name="chevronRight" size={12} /></span>)}
      <span aria-current="page">{here}</span>
      <span className="spacer" />
      <button type="button" className="wm-link underline" onClick={onUp}>Back (Esc)</button>
    </nav>
  );
}

/** One item as a button: opening it shows what is around it. */
function ItemCard({ id, ix, onPick, direct }: { id: string; ix: MapIndex; onPick: (id: string) => void; direct?: boolean }) {
  const i = ix.item.get(id);
  if (!i) return null;
  const on = neighbours(ix, id, 'waitsOn').length;
  const by = neighbours(ix, id, 'waitedOnBy').length;
  return (
    <li>
      <button type="button" className={`wm-item ${i.kind}${direct ? ' direct' : ''}`} data-item={i.id} onClick={() => onPick(i.id)}>
        <span className="wm-item-title">{i.kind === 'story' || i.kind === 'question' ? <span className="id">{i.id}</span> : <span className="xsmall muted">{kindWord(i)}:</span>} {i.title}</span>
        {i.kind !== 'party' && <span className="xsmall muted">{itemMeta(i).join(' · ')}</span>}
        <span className="xsmall muted">{[on ? `waits on ${on}` : '', by ? `${by} ${by === 1 ? 'waits' : 'wait'} on it` : ''].filter(Boolean).join(' · ') || 'no counted links'}</span>
        <Moved i={i} />
      </button>
    </li>
  );
}
function Cards({ ids, ix, onPick, none }: { ids: string[]; ix: MapIndex; onPick: (id: string) => void; none: string }) {
  if (!ids.length) return <p className="small muted">{none}</p>;
  return <ul className="list-plain wm-items">{ids.map((id) => <ItemCard key={id} id={id} ix={ix} onPick={onPick} />)}</ul>;
}

function Suggested({ links, ix, act }: { links: MapLink[]; ix: MapIndex; act: Act }) {
  if (!links.length) return null;
  return (
    <details className="wm-suggested">
      <summary className="small"><span aria-hidden="true">◌</span> Suggestions, not counted ({links.length})</summary>
      <ul className="list-plain wm-lines">{links.map((l) => <LinkLine key={l.id} l={l} ix={ix} act={act} />)}</ul>
    </details>
  );
}

// ---------- one group ----------
function GroupView({ map, ix, lens, group, onPick, onUp, act, restoring }: {
  map: WaitMap; ix: MapIndex; lens: Lens; group: MapGroup; onPick: (id: string) => void; onUp: () => void; act: Act; restoring: boolean;
}) {
  const g = useMemo(() => openGroup(map, ix, lens, group.id), [map, ix, lens, group.id]);
  const head = useRef<HTMLHeadingElement>(null);
  // arriving from the board, the keyboard starts at the heading; coming back from an item, GroupMap puts it on that item
  useEffect(() => { if (!restoring) head.current?.focus(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <section className="card wm-open" aria-labelledby="wm-open-h" data-testid="wait-map-group" data-group-open={group.id}>
      <Crumb trail={[{ text: 'All groups', go: onUp }]} here={group.title} onUp={onUp} />
      <h3 id="wm-open-h" ref={head} tabIndex={-1}>{group.title}</h3>
      <div className="wm-cols">
        <div><h4>What it waits on <span className="muted">({g.before.length})</span></h4><Cards ids={g.before} ix={ix} onPick={onPick} none="Nothing outside this group." /></div>
        <div>
          <h4>In this group <span className="muted">({g.own.length + g.unlinked.length})</span></h4>
          <Cards ids={g.own} ix={ix} onPick={onPick} none="No item here has a counted link." />
          {g.unlinked.length > 0 && (
            <details className="wm-unlinked"><summary className="small">Waiting on nothing, with nothing waiting on them ({g.unlinked.length})</summary><Cards ids={g.unlinked} ix={ix} onPick={onPick} none="" /></details>
          )}
        </div>
        <div><h4>What waits on it <span className="muted">({g.after.length})</span></h4><Cards ids={g.after} ix={ix} onPick={onPick} none="Nothing outside this group." /></div>
      </div>
      <Suggested links={g.suggested} ix={ix} act={act} />
    </section>
  );
}

// ---------- one item ----------
function ItemView({ id, group, ix, act, onPick, onUp, onTop }: { id: string; group?: MapGroup; ix: MapIndex; act: Act; onPick: (id: string) => void; onUp: () => void; onTop: () => void }) {
  const [depth, setDepth] = useState<Depth>('1');
  const i = ix.item.get(id)!;
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => { head.current?.focus(); }, []);
  const links = (dir: Dir, state: MapLink['state']) => (ix[dir].get(id) ?? []).filter((l) => l.state === state);
  const suggested = [...links('waitsOn', 'suggested'), ...links('waitedOnBy', 'suggested')];
  const why = [...links('waitsOn', 'counted'), ...links('waitedOnBy', 'counted')];
  const inGraph = i.kind === 'story' || i.kind === 'question';
  const side = (title: string, dir: Dir, none: string) => {
    const steps = levels(ix, id, dir, depth === 'all' ? Infinity : Number(depth));
    return (
      <div>
        <h4>{title} <span className="muted">({steps.flat().length})</span></h4>
        {!steps.length && <p className="small muted">{none}</p>}
        {steps.map((ids, k) => (
          <div key={k} className="wm-step">
            {steps.length > 1 && <span className="xsmall muted">{k === 0 ? 'Directly' : `${k + 1} steps away`}</span>}
            <ul className="list-plain wm-items">{ids.map((x) => <ItemCard key={x} id={x} ix={ix} onPick={onPick} direct={k === 0} />)}</ul>
          </div>
        ))}
      </div>
    );
  };
  return (
    <section className="card wm-open" aria-labelledby="wm-item-h" data-testid="wait-map-item" data-item-open={id}>
      <Crumb trail={[{ text: 'All groups', go: onTop }, ...(group ? [{ text: group.title, go: onUp }] : [])]} here={inGraph ? i.id : i.title} onUp={onUp} />
      <div className="row wrap">
        <span className="small" aria-hidden="true">How far to look</span>
        <Segmented label="How far to look" value={depth} onChange={setDepth} options={[{ value: '1', label: '1 step' }, { value: '2', label: '2 steps' }, { value: 'all', label: 'All' }]} />
      </div>
      <div className="wm-cols">
        {side('It waits on', 'waitsOn', i.kind === 'story' ? 'Nothing. It can start when its sprint does.' : 'Nothing.')}
        <div className="wm-centre">
          <span className="xsmall muted">{kindWord(i)}</span>
          <h3 id="wm-item-h" ref={head} tabIndex={-1}>{i.title}</h3>
          {i.kind !== 'party' && <p className="small">{inGraph && <span className="id">{i.id} </span>}{itemMeta(i).join(' · ')}</p>}
          {i.systems && i.systems.length > 0 && <p className="xsmall muted">Built in {i.systems.join(', ')}</p>}
          {i.jiraKey && <p className="xsmall muted">In Jira as {i.jiraKey}</p>}
          <Moved i={i} />
          {inGraph && <p className="small"><ItemName i={i} id={i.id} label="Show its full trace" /></p>}
        </div>
        {side('Waits on it', 'waitedOnBy', 'Nothing waits on it.')}
      </div>
      {why.length > 0 && (
        <details className="wm-why" open><summary className="small">Where these links come from ({why.length})</summary>
          <ul className="list-plain wm-lines">{why.map((l) => <LinkLine key={l.id} l={l} ix={ix} act={act} />)}</ul></details>
      )}
      <Suggested links={suggested} ix={ix} act={act} />
    </section>
  );
}
