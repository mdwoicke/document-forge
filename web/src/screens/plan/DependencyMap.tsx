// Plan > Dependencies: what sets the go-live date, and what happens if a story slips.
// Top to bottom: a one-sentence verdict, the chosen chain as one lane of readable cards under a sprint ruler (with
// counters that fan out what each card waits on and what waits on it), a what-if on every card, the ranked chains,
// an epic-by-sprint overview, problems in amber, and the same facts as a table. Clicking any story focuses it: a
// three-column neighbourhood with a depth stepper. All analysis comes from shared/depgraph.ts, the same code the
// server runs, so the browser can recompute a what-if at once. Nothing here is saved.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { analyseDependencies, whatIf, type DepChain, type DependencyView, type DepViewStory } from '@shared/depgraph.ts';
import { api, messageOf } from '../../api/client.ts';
import { Button, Segmented, Tag, plural } from '../../components/primitives.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Table, type Column } from '../../components/Table.tsx';
import { ErrorState, Loading, Empty } from '../../components/states.tsx';
import type { SprintPlan } from './types.ts';

const CARD_W = 208, CARD_GAP = 28, EMPTY_COL = 56, SMALL_H = 54, FAN_MAX = 5;
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const d = (iso?: string, year = false) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' }) : 'not set');

type Depth = '1' | '2' | 'all';

export function DependencyMap({ plan, projectKey }: { plan: SprintPlan; projectKey: string }) {
  const [view, setView] = useState<DependencyView>();
  const [err, setErr] = useState<string>();
  const load = useCallback(() => { setErr(undefined); api.plan.dependencies(projectKey).then(setView).catch((e) => setErr(messageOf(e))); }, [projectKey]);
  useEffect(() => { load(); }, [load, plan]);
  if (err) return <ErrorState compact title="The dependencies could not be loaded" message={err} onRetry={load} />;
  if (!view) return <Loading lines={6} label="Working out the dependency chains" />;
  if (!view.stories.length) return <Empty icon="network" title="There are no stories yet" why="Dependencies appear once the Backlog stage has stories. Approve it, with estimates, and the chains show here." />;
  return <DependencyExplorer view={view} plan={plan} />;
}

function DependencyExplorer({ view, plan }: { view: DependencyView; plan: SprintPlan }) {
  const byId = useMemo(() => new Map(view.stories.map((s) => [s.id, s] as const)), [view]);
  const epicIndex = useMemo(() => new Map(view.epics.map((e, i) => [e.id, i] as const)), [view]);
  const epicTitle = useCallback((id?: string) => (id ? view.epics.find((e) => e.id === id)?.title ?? id : 'No epic'), [view]);
  const [shifts, setShifts] = useState<Record<string, number>>({});
  const wi = useMemo(() => {
    const caps = new Map(view.sprints.map((s) => [s.number, s.capacity] as const));
    const fallback = plan.settings.teamCapacityPerSprint;
    return whatIf(view.nodes, view.edges, shifts, (n) => caps.get(n) ?? fallback);
  }, [view, shifts, plan]);
  const base = view.analysis;
  const after = wi.after;
  const active = Object.keys(shifts).length > 0;
  const [chainKey, setChainKey] = useState<string>();
  const chain: DepChain | undefined = (chainKey && base.chains.find((c) => c.ids.join('>') === chainKey)) || base.critical;
  const critKey = base.critical?.ids.join('>');
  const critWord = base.critical && base.critical.slack > 0 ? 'Longest' : 'Critical';
  const [focus, setFocus] = useState<string>();
  const [depth, setDepth] = useState<Depth>('1');
  const [fans, setFans] = useState<Record<string, { up?: boolean; down?: boolean }>>({});
  const [cell, setCell] = useState<{ epic?: string; sprint: number | 'agl' }>();
  const [play, setPlay] = useState<{ step: number; running: boolean }>();
  const [query, setQuery] = useState('');
  const [swap, setSwap] = useState(0);

  const sprintOf = (id: string): number | null => (wi.sprints[id] ?? byId.get(id)?.sprint ?? null);
  const goLiveBase = view.goLiveBySprint[base.lastSprint || view.sprintCount] ?? plan.release.goLive;
  const goLiveAfter = view.goLiveBySprint[after.lastSprint || view.sprintCount] ?? goLiveBase;
  const slackNow = (id: string) => after.slack[id];
  const goLiveMoved = after.lastSprint > base.lastSprint;

  const nudge = (id: string, by: number) => setShifts((s) => {
    const next = { ...s, [id]: (s[id] ?? 0) + by };
    if (!next[id]) delete next[id];
    return next;
  });
  const reset = () => setShifts({});
  const pickChain = (key: string) => { setChainKey(key); setFocus(undefined); setFans({}); setPlay(undefined); setSwap((n) => n + 1); };
  const focusStory = (id: string) => { setFocus(id); setPlay(undefined); setCell(undefined); };

  // Esc leaves the focused story
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape' && focus && !(e.target as HTMLElement)?.closest?.('input,textarea,[role=dialog]')) { setFocus(undefined); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focus]);

  // play the path, one story a step
  useEffect(() => {
    if (!play?.running || !chain) return;
    const t = window.setTimeout(() => setPlay((p) => (p ? (p.step + 1 >= chain.ids.length ? { step: p.step, running: false } : { step: p.step + 1, running: true }) : p)), reduced() ? 2600 : 1900);
    return () => window.clearTimeout(t);
  }, [play, chain]);

  // ---------- the verdict ----------
  // a chain is near go-live when the story it ends with is within one sprint (its first stories may be tight only because they also lead elsewhere)
  const nearOthers = (a: typeof base) => a.chains.filter((c) => endSlack(a, c) <= 1 && c.ids.join('>') !== a.critical?.ids.join('>')).length;
  const verdict = (() => {
    const c = base.critical;
    if (!c) return { big: `No story waits on another, so go-live on ${d(goLiveBase, true)} is set by the amount of work alone.`, small: `${plural(view.sprintCount, 'sprint')} at the planned velocity of ${Math.min(plan.settings.velocityAssumption, plan.settings.teamCapacityPerSprint)} points.` };
    const near = nearOthers(base);
    if (c.slack === 0) return {
      big: `Go-live on ${d(goLiveBase, true)} is set by ${c.ids[c.ids.length - 1]} (${byId.get(c.ids[c.ids.length - 1])?.title ?? 'a story'}) in sprint ${c.lastSprint}, which waits on ${c.ids[c.ids.length - 2]}.`,
      small: `It ends a chain of ${c.ids.length} stories (${c.points} points) in which no story has slack: a slip on any of them moves go-live. ` + (near ? `${plural(near, 'other chain')} ${near === 1 ? 'is' : 'are'} within one sprint of it.` : 'No other chain is within one sprint of it.'),
    };
    const nearAll = base.chains.filter((x) => endSlack(base, x) <= 1).length;
    return {
      big: `Go-live on ${d(goLiveBase, true)} is set by the amount of work, not by one chain: ${plural(view.sprintCount, 'sprint')} at ${Math.min(plan.settings.velocityAssumption, plan.settings.teamCapacityPerSprint)} points.`,
      small: `No chain without slack reaches the last sprint. The longest chain is ${c.ids.length} stories and ${c.points} points, ending in sprint ${c.lastSprint}; its first story can slip ${plural(c.slack, 'sprint')}, with everything after it, before go-live moves. ${nearAll ? `${plural(nearAll, 'chain')} ${nearAll === 1 ? 'is' : 'are'} within one sprint of go-live.` : 'No chain is within one sprint of go-live.'}`,
    };
  })();
  const over = wi.overloaded;
  const absorb = !active || !over.length || goLiveAfter !== goLiveBase ? undefined : over.length === 1 ? `sprint ${over[0].sprint} absorbs ${plural(over[0].over, 'extra point')}`
    : `sprints ${over.slice(0, -1).map((o) => o.sprint).join(', ')} and ${over[over.length - 1].sprint} absorb ${over.reduce((n, o) => n + o.over, 0)} extra points`;
  const whatIfLine = (() => {
    if (!active) return undefined;
    const newlyTight = after.chains.filter((c) => endSlack(after, c) === 0).length - base.chains.filter((c) => endSlack(base, c) === 0).length;
    const moves = `${plural(wi.moved.length, 'story', 'stories')} ${wi.moved.length === 1 ? 'moves' : 'move'}`;
    const crit = newlyTight > 0 ? `, ${plural(newlyTight, 'chain')} ${newlyTight === 1 ? 'becomes' : 'become'} critical` : '';
    if (goLiveAfter !== goLiveBase) return `Go-live moves from ${d(goLiveBase)} to ${d(goLiveAfter, true)}; ${moves}${crit}.`;
    return absorb ? `Go-live stays on ${d(goLiveBase, true)} only if ${absorb}; ${moves}${crit}.` : `Go-live stays on ${d(goLiveBase, true)}; ${moves}${crit}.`;
  })();

  // ---------- search ----------
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    const words = q.split(/\s+/);
    return view.stories.filter((s) => s.id.toLowerCase().includes(q) || words.every((w) => s.title.toLowerCase().includes(w))).slice(0, 8);
  }, [query, view]);

  const playing = play && chain ? chain.ids[play.step] : undefined;
  const playSentence = (() => {
    if (!play || !chain) return undefined;
    const id = chain.ids[play.step]; const next = chain.ids[play.step + 1];
    const s = byId.get(id)!; const sp = sprintOf(id);
    if (next) return `Sprint ${sp}: ${s.title} must finish before ${byId.get(next)!.title} can start.`;
    return `Sprint ${sp}: ${s.title} is the last story on this chain. ${after.lastSprint > (sp ?? 0) ? `Other work runs to sprint ${after.lastSprint}; go-live follows on ${d(goLiveAfter, true)}.` : `Go-live follows on ${d(goLiveAfter, true)}.`}`;
  })();

  return (
    <div className="stack depmap">
      <section className="dm-verdict" aria-live="polite">
        <p className="dm-big">{verdict.big}</p>
        <p className="dm-small">{verdict.small}</p>
        {whatIfLine && (
          <div className="dm-whatif card" role="status">
            <div className="row wrap">
              <b>What if: {whatIfLine}</b>
              <span className="spacer" />
              <Button size="sm" icon="refresh" onClick={reset}>Reset</Button>
            </div>
            {wi.moved.length > 0 && (
              <ul className="list-plain dm-moves">
                {wi.moved.slice(0, 12).map((m) => <li key={m.id}><button type="button" className="linklike" onClick={() => focusStory(m.id)}>{byId.get(m.id)?.title}</button> <span className="muted">sprint {m.from} to {m.to}</span></li>)}
                {wi.moved.length > 12 && <li className="muted">and {wi.moved.length - 12} more</li>}
              </ul>
            )}
            {wi.overloaded.length > 0 && (
              <ul className="list-plain dm-over">
                {wi.overloaded.map((o) => <li key={o.sprint}><Tag tone="amber">Over capacity</Tag> Sprint {o.sprint} would be {plural(o.over, 'point')} over its capacity of {o.capacity} ({o.points} points planned).</li>)}
              </ul>
            )}
            <p className="xsmall muted">A what-if is never saved. Stories that wait on a slipped story slip with it; sprint capacity is checked, but no story is moved to make room.</p>
          </div>
        )}
      </section>

      <div className="row wrap dm-tools">
        <div className="dm-search">
          <label className="sr-only" htmlFor="dm-q">Find a story</label>
          <Icon name="search" size={14} />
          <input id="dm-q" className="input sm" placeholder="Find a story by id or title" value={query} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && matches[0]) { focusStory(matches[0].id); setQuery(''); } if (e.key === 'Escape') setQuery(''); }}
            aria-controls="dm-q-list" aria-expanded={matches.length > 0} role="combobox" aria-autocomplete="list" />
          {matches.length > 0 && (
            <ul id="dm-q-list" className="dm-results card" role="listbox" aria-label="Matching stories">
              {matches.map((s) => <li key={s.id} role="option" aria-selected={false}><button type="button" onClick={() => { focusStory(s.id); setQuery(''); }}><span className="id">{s.id}</span> {s.title}</button></li>)}
            </ul>
          )}
        </div>
        <span className="spacer" />
        {!focus && chain && (
          <div className="dm-play row" role="group" aria-label="Play the chain"
            onKeyDown={(e) => {
              if (e.key === ' ' && (e.target as HTMLElement).tagName !== 'BUTTON') { e.preventDefault(); setPlay((p) => ({ step: p?.step ?? 0, running: !p?.running })); }
              if (e.key === 'ArrowRight') { e.preventDefault(); setPlay((p) => ({ step: Math.min(chain.ids.length - 1, (p?.step ?? -1) + 1), running: false })); }
              if (e.key === 'ArrowLeft') { e.preventDefault(); setPlay((p) => ({ step: Math.max(0, (p?.step ?? 1) - 1), running: false })); }
            }}>
            <Button size="sm" variant="ghost" icon="chevronLeft" iconOnly aria-label="Previous step" onClick={() => setPlay((p) => ({ step: Math.max(0, (p?.step ?? 1) - 1), running: false }))} />
            <Button size="sm" icon={play?.running ? undefined : 'play'} onClick={() => setPlay((p) => (p?.running ? { ...p, running: false } : { step: p && p.step + 1 < chain.ids.length ? p.step : 0, running: true }))}>{play?.running ? 'Pause' : 'Play the path'}</Button>
            <Button size="sm" variant="ghost" icon="chevronRight" iconOnly aria-label="Next step" onClick={() => setPlay((p) => ({ step: Math.min(chain.ids.length - 1, (p?.step ?? -1) + 1), running: false }))} />
            {play && <Button size="sm" variant="ghost" onClick={() => setPlay(undefined)}>Stop</Button>}
          </div>
        )}
        {!focus && Object.keys(fans).length > 0 && <Button size="sm" variant="ghost" onClick={() => setFans({})}>Collapse all</Button>}
      </div>
      {playSentence && <p className="dm-play-line" aria-live="polite">{playSentence}</p>}

      {focus && byId.get(focus) ? (
        <FocusView story={byId.get(focus)!} byId={byId} depth={depth} setDepth={setDepth} onFocus={focusStory}
          onBack={() => setFocus(undefined)} sprintOf={sprintOf} slackOf={slackNow} epicTitle={epicTitle} epicIndex={epicIndex}
          crumb={chain ? (chain.ids.join('>') === critKey ? (critWord === 'Critical' ? 'Critical path' : 'Longest chain') : 'Chosen chain') : 'Dependencies'} onNudge={nudge} goLiveMoved={goLiveMoved}
          lastSprint={after.lastSprint} />
      ) : chain ? (
        <HeroLane key={swap} chain={chain} isCritical={chain.ids.join('>') === critKey} byId={byId} sprintOf={sprintOf} slackOf={slackNow}
          baseSlack={base.slack} view={view} lastSprint={after.lastSprint} goLive={goLiveAfter} epicTitle={epicTitle} epicIndex={epicIndex}
          fans={fans} setFans={setFans} onFocus={focusStory} onNudge={nudge} shifts={shifts} playing={playing} critWord={critWord} goLiveMoved={goLiveMoved} absorb={absorb} />
      ) : (
        <p className="small muted">No story in a sprint waits on another, so there is no chain to show. Use the overview below to look through the plan.</p>
      )}

      <div className="dm-lower">
        <ChainList critWord={critWord} chains={base.chains} after={after} selected={chain?.ids.join('>')} critKey={critKey} byId={byId} onPick={pickChain} />
        <Overview view={view} sprintOf={sprintOf} lastSprint={Math.max(after.lastSprint, view.sprintCount)} chain={chain} near={after.chains.filter((c) => endSlack(after, c) <= 1 && c.ids.join('>') !== chain?.ids.join('>')).slice(0, 4)}
          epicIndex={epicIndex} cell={cell} setCell={setCell} onFocus={focusStory} playing={playing} />
      </div>

      <Problems view={view} byId={byId} onFocus={focusStory} />
      <DepTable view={view} byId={byId} sprintOf={sprintOf} slackOf={slackNow} critical={new Set(after.critical?.ids ?? [])} onFocus={focusStory} />
    </div>
  );
}

// ---------- a story card ----------
function EpicLine({ epic, title, index }: { epic?: string; title: string; index?: number }) {
  return <span className="dm-epic" title={title}><span className="dm-epic-bar" style={{ background: epic ? `var(--epic-${(index ?? 0) % 10})` : 'var(--line-strong)' }} aria-hidden="true" />{title}</span>;
}

/** The slack of the story a chain ends with: how close the chain itself comes to go-live. */
const endSlack = (a: { slack: Record<string, number> }, c: DepChain) => a.slack[c.ids[c.ids.length - 1]] ?? 0;

/** nowSets: go-live moved in the what-if and this story moved or now ends in the last sprint. */
function slackText(slack: number | undefined, nowSets: boolean): string {
  if (slack === undefined) return 'Not in a numbered sprint';
  if (slack === 0) return nowSets ? 'Go-live has moved: this story now sets it' : 'No slack: a slip moves go-live';
  return `Can slip ${plural(slack, 'sprint')} without moving go-live`;
}

interface LaneProps {
  chain: DepChain; isCritical: boolean; byId: Map<string, DepViewStory>; sprintOf: (id: string) => number | null; slackOf: (id: string) => number | undefined;
  baseSlack: Record<string, number>; view: DependencyView; lastSprint: number; goLive?: string; epicTitle: (id?: string) => string; epicIndex: Map<string, number>;
  fans: Record<string, { up?: boolean; down?: boolean }>; setFans: (f: Record<string, { up?: boolean; down?: boolean }>) => void;
  onFocus: (id: string) => void; onNudge: (id: string, by: number) => void; shifts: Record<string, number>; playing?: string; critWord: string; goLiveMoved: boolean;
  /** The extra load sprints must absorb for go-live to hold, when the what-if overloads them. */
  absorb?: string;
}

function HeroLane({ chain, isCritical, byId, sprintOf, slackOf, baseSlack, view, lastSprint, goLive, epicTitle, epicIndex, fans, setFans, onFocus, onNudge, shifts, playing, critWord, goLiveMoved, absorb }: LaneProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const cardRefs = useRef(new Map<string, HTMLDivElement>());
  const sprints = chain.ids.map((id) => sprintOf(id) ?? 0);
  const first = Math.min(...sprints, chain.firstSprint);
  const last = Math.max(...sprints, chain.lastSprint);
  // column widths: each sprint holds its chain cards side by side; empty sprints are narrow
  const cols: { n: number; x: number; w: number; ids: string[] }[] = [];
  let x = 0;
  for (let n = first; n <= last; n++) {
    const ids = chain.ids.filter((id) => sprintOf(id) === n);
    const w = ids.length ? ids.length * (CARD_W + CARD_GAP) : EMPTY_COL;
    cols.push({ n, x, w, ids }); x += w;
  }
  const flagX = x + 12;
  const width = flagX + 150;
  const pos = new Map<string, number>();
  for (const c of cols) c.ids.forEach((id, k) => pos.set(id, c.x + CARD_GAP / 2 + k * (CARD_W + CARD_GAP)));
  const upMax = Math.max(0, ...chain.ids.filter((id) => fans[id]?.up).map((id) => Math.min(FAN_MAX + 1, byId.get(id)!.waitsOn.length)));
  const downMax = Math.max(0, ...chain.ids.filter((id) => fans[id]?.down).map((id) => Math.min(FAN_MAX + 1, byId.get(id)!.waitedOnBy.length)));
  const RULER = 46, CARD_H = 214;
  const laneTop = RULER + 14 + upMax * (SMALL_H + 8);
  const height = laneTop + CARD_H + 16 + downMax * (SMALL_H + 8) + 8;
  const sprintMeta = new Map(view.sprints.map((s) => [s.number, s] as const));

  useEffect(() => {
    if (!playing) return;
    cardRefs.current.get(playing)?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: reduced() ? 'auto' : 'smooth' });
  }, [playing]);

  const move = (i: number, e: KeyboardEvent<HTMLDivElement>) => {
    const id = chain.ids[i];
    const go = (j: number) => { const t = cardRefs.current.get(chain.ids[j]); if (t) { e.preventDefault(); t.focus(); } };
    if (e.target !== e.currentTarget) return;
    if (e.key === 'ArrowRight' && i + 1 < chain.ids.length) go(i + 1);
    else if (e.key === 'ArrowLeft' && i > 0) go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(chain.ids.length - 1);
    else if (e.key === 'Enter') { e.preventDefault(); onFocus(id); }
    else if (e.key === ']') { e.preventDefault(); onNudge(id, 1); }
    else if (e.key === '[') { e.preventDefault(); onNudge(id, -1); }
  };

  return (
    <section className="dm-hero card" aria-labelledby="dm-hero-h">
      <div className="card-head">
        <h3 id="dm-hero-h">{isCritical ? (critWord === 'Critical' ? 'The critical path' : 'The longest chain') : 'The chosen chain'}</h3>
        <span className="muted small">{chain.ids.length} stories, {chain.points} points, sprints {chain.firstSprint} to {chain.lastSprint}. Each story waits for the one on its left.</span>
      </div>
      <div className="dm-lane-scroll" ref={scroller} role="group" aria-label={`${isCritical ? (critWord === 'Critical' ? 'Critical path' : 'Longest chain') : 'Chain'}: ${chain.ids.length} stories in order. Use the left and right arrow keys to move along it, Enter to focus a story, ] to slip it one sprint and [ to pull it in.`}>
        <div className="dm-lane" style={{ width, height }}>
          <div className="dm-ruler" style={{ width }}>
            {cols.map((c) => {
              const m = sprintMeta.get(c.n);
              return (
                <div key={c.n} className={`dm-tick${c.ids.length ? '' : ' empty'}`} style={{ left: c.x, width: c.w }}>
                  <b>{c.ids.length ? `Sprint ${c.n}` : `S${c.n}`}</b>
                  {c.ids.length > 0 && m && <span>{d(m.start)} to {d(m.end)}</span>}
                </div>
              );
            })}
            <div className="dm-tick flag" style={{ left: flagX, width: 140 }}><b>Go-live</b><span>{d(goLive, true)}</span></div>
          </div>
          {cols.map((c) => <div key={c.n} className="dm-colline" style={{ left: c.x + c.w, top: RULER, height: height - RULER }} aria-hidden="true" />)}
          <svg className="dm-links" width={width} height={height} aria-hidden="true">
            {chain.ids.slice(1).map((id, i) => {
              const a = pos.get(chain.ids[i])! + CARD_W; const b = pos.get(id)!;
              const y = laneTop + CARD_H / 2;
              return <path key={id} className={`dm-link${isCritical ? ' crit' : ''}`} d={`M${a} ${y} C ${a + 14} ${y}, ${b - 14} ${y}, ${b - 6} ${y}`} markerEnd="url(#dm-arrow)" />;
            })}
            <line className="dm-flagline" x1={flagX} x2={flagX} y1={RULER} y2={height} />
            <defs><marker id="dm-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0 L8 4 L0 8 z" className="dm-arrowhead" /></marker></defs>
          </svg>
          {chain.ids.map((id, i) => {
            const s = byId.get(id)!;
            const left = pos.get(id)!;
            const f = fans[id] ?? {};
            const slack = slackOf(id);
            const shifted = shifts[id] ?? 0;
            const moved = sprintOf(id) !== s.sprint;
            const withinSlack = shifted > 0 && (baseSlack[id] ?? 0) >= shifted;
            const nowSets = goLiveMoved && (moved || sprintOf(id) === lastSprint);
            return (
              <div key={id}>
                <div ref={(el) => { if (el) cardRefs.current.set(id, el); else cardRefs.current.delete(id); }}
                  className={`dm-card${isCritical ? ' crit' : ''}${playing === id ? ' playing' : ''}${moved ? ' moved' : ''}`}
                  style={{ left, top: laneTop, width: CARD_W, height: CARD_H }} tabIndex={0} onKeyDown={(e) => move(i, e)}
                  aria-label={`${s.title}, ${s.points} points, sprint ${sprintOf(id)}. ${slackText(slack, nowSets)}. Waits on ${s.waitsOn.length}; ${s.waitedOnBy.length} wait on it.`}>
                  <div className="dm-card-top">
                    <span className="id">{s.id}</span>
                    {isCritical && (slack === 0 ? <Tag title="No slack: a slip moves go-live">Critical</Tag> : <Tag title={`On the longest chain. ${slackText(slack, nowSets)}.`}>Longest</Tag>)}
                    <span className="spacer" />
                    <span className="dm-pts" title={`${s.points} points`}>{s.points} pts</span>
                  </div>
                  <button type="button" className="dm-title" onClick={() => onFocus(id)} tabIndex={-1} title={s.title}>{s.title}</button>
                  <EpicLine epic={s.epic} title={epicTitle(s.epic)} index={s.epic ? epicIndex.get(s.epic) : undefined} />
                  <span className="dm-sprint">{moved ? <>Sprint {s.sprint} <Icon name="arrowRight" size={11} /> <b>{sprintOf(id)}</b></> : `Sprint ${s.sprint}`}</span>
                  <span className={`dm-slack${slack === 0 ? ' tight' : ''}`}>{withinSlack ? (absorb ? `Slipped ${plural(shifted, 'sprint')}: go-live holds only if ${absorb}` : `Slipped ${plural(shifted, 'sprint')}: go-live does not move`) : slackText(slack, nowSets)}</span>
                  <div className="dm-whatif-btns">
                    <button type="button" className="dm-mini" onClick={() => onNudge(id, 1)} tabIndex={-1} aria-label={`Slip ${s.id} one sprint`}>Slip one sprint</button>
                    <button type="button" className="dm-mini" onClick={() => onNudge(id, -1)} tabIndex={-1} disabled={(sprintOf(id) ?? 1) <= 1} aria-label={`Pull ${s.id} in one sprint`}>Pull in one</button>
                  </div>
                  {s.waitsOn.length > 0 && <button type="button" className={`dm-count left${f.up ? ' on' : ''}`} aria-expanded={!!f.up} onClick={() => setFans({ ...fans, [id]: { ...f, up: !f.up } })} title="Show what this story waits on">waits on {s.waitsOn.length}</button>}
                  {s.waitedOnBy.length > 0 && <button type="button" className={`dm-count right${f.down ? ' on' : ''}`} aria-expanded={!!f.down} onClick={() => setFans({ ...fans, [id]: { ...f, down: !f.down } })} title="Show what waits on this story">{s.waitedOnBy.length} wait on this</button>}
                </div>
                {f.up && <Fan ids={s.waitsOn} byId={byId} left={left} bottom={laneTop - 8} dir="up" sprintOf={sprintOf} onFocus={onFocus} more={() => onFocus(id)} />}
                {f.down && <Fan ids={s.waitedOnBy} byId={byId} left={left} top={laneTop + CARD_H + 16} dir="down" sprintOf={sprintOf} onFocus={onFocus} more={() => onFocus(id)} />}
              </div>
            );
          })}
        </div>
      </div>
      <p className="xsmall muted dm-hint">Tab to the lane, then use the arrow keys to move along the chain. Enter focuses a story; ] slips it one sprint and [ pulls it in. Tab reaches the counters on a card's edges, which fan out what it waits on and what waits on it.</p>
    </section>
  );
}

function Fan({ ids, byId, left, top, bottom, dir, sprintOf, onFocus, more }: { ids: string[]; byId: Map<string, DepViewStory>; left: number; top?: number; bottom?: number; dir: 'up' | 'down'; sprintOf: (id: string) => number | null; onFocus: (id: string) => void; more: () => void }) {
  const shown = ids.slice(0, FAN_MAX);
  const style = dir === 'down' ? { left: left + 8, top } : { left: left + 8, top: (bottom ?? 0) - Math.min(ids.length, FAN_MAX + (ids.length > FAN_MAX ? 1 : 0)) * (SMALL_H + 8) };
  return (
    <ul className={`dm-fan ${dir}`} style={{ ...style, width: CARD_W - 16 }} aria-label={dir === 'up' ? 'What this story waits on' : 'What waits on this story'}>
      {shown.map((id) => {
        const s = byId.get(id);
        if (!s) return null;
        const sp = sprintOf(id);
        return (
          <li key={id}>
            <button type="button" className="dm-small-card" style={{ height: SMALL_H }} onClick={() => onFocus(id)}>
              <span className="dm-small-title">{s.title}</span>
              <span className="dm-small-meta">{s.id} · {sp ? `sprint ${sp}` : s.lane === 'after-go-live' ? 'after go-live' : 'not placed'} · {s.points} pts</span>
            </button>
          </li>
        );
      })}
      {ids.length > FAN_MAX && <li><button type="button" className="linklike small" onClick={more}>and {ids.length - FAN_MAX} more: focus to see all</button></li>}
    </ul>
  );
}

// ---------- focus plus context ----------
function FocusView({ story, byId, depth, setDepth, onFocus, onBack, sprintOf, slackOf, epicTitle, epicIndex, crumb, onNudge, goLiveMoved, lastSprint }: {
  story: DepViewStory; byId: Map<string, DepViewStory>; depth: Depth; setDepth: (d: Depth) => void; onFocus: (id: string) => void; onBack: () => void;
  sprintOf: (id: string) => number | null; slackOf: (id: string) => number | undefined; epicTitle: (id?: string) => string; epicIndex: Map<string, number>;
  crumb: string; onNudge: (id: string, by: number) => void; goLiveMoved: boolean; lastSprint: number;
}) {
  const levels = (dir: 'waitsOn' | 'waitedOnBy'): string[][] => {
    const max = depth === 'all' ? 99 : Number(depth);
    const seen = new Set([story.id]); const out: string[][] = [];
    let frontier = [story.id];
    for (let k = 0; k < max && frontier.length; k++) {
      const next: string[] = [];
      for (const id of frontier) for (const n of byId.get(id)?.[dir] ?? []) if (!seen.has(n)) { seen.add(n); next.push(n); }
      if (next.length) out.push(next.sort((a, b) => (sprintOf(a) ?? 999) - (sprintOf(b) ?? 999) || a.localeCompare(b, 'en', { numeric: true })));
      frontier = next;
    }
    return out;
  };
  const up = levels('waitsOn'); const down = levels('waitedOnBy');
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => { head.current?.focus(); }, [story.id]);
  const col = (title: string, groups: string[][], side: 'up' | 'down') => (
    <div className={`dm-fcol ${side}`}>
      <h4>{title} <span className="muted">({groups.flat().length})</span></h4>
      {groups.length === 0 && <p className="small muted">{side === 'up' ? 'Nothing. This story can start as soon as its sprint does.' : 'Nothing waits on this story.'}</p>}
      {groups.map((g, k) => (
        <div key={k} className="dm-flevel">
          {groups.length > 1 && <span className="xsmall muted">{k === 0 ? 'Directly' : `${k + 1} steps away`}</span>}
          <ul className="list-plain">
            {g.map((id) => {
              const s = byId.get(id)!;
              const sp = sprintOf(id);
              return (
                <li key={id}>
                  <button type="button" className={`dm-small-card${k === 0 ? ' direct' : ''}`} onClick={() => onFocus(id)}>
                    <span className="dm-small-title">{s.title}</span>
                    <span className="dm-small-meta">{s.id} · {s.points} pts · {sp ? `sprint ${sp}` : s.lane === 'after-go-live' ? 'after go-live' : 'not placed'}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
  const sp = sprintOf(story.id);
  const slack = slackOf(story.id);
  return (
    <section className="dm-focus card" aria-labelledby="dm-focus-h">
      <nav className="dm-crumb small" aria-label="Breadcrumb">
        <button type="button" className="linklike" onClick={onBack}>{crumb}</button>
        <Icon name="chevronRight" size={12} />
        <span aria-current="page">{story.title}</span>
        <span className="spacer" />
        <Segmented label="How far to look" value={depth} onChange={setDepth} options={[{ value: '1', label: '1 step' }, { value: '2', label: '2 steps' }, { value: 'all', label: 'All' }]} />
      </nav>
      <div className="dm-fgrid">
        {col('Waits on', up, 'up')}
        <div className="dm-fcentre">
          <h3 id="dm-focus-h" ref={head} tabIndex={-1}>{story.title}</h3>
          <p className="small"><span className="id">{story.id}</span> · {story.points} points · {sp ? `sprint ${sp}${sp !== story.sprint ? ` (planned ${story.sprint})` : ''}` : story.lane === 'after-go-live' ? 'after go-live' : 'not placed in a sprint'}</p>
          <EpicLine epic={story.epic} title={epicTitle(story.epic)} index={story.epic ? epicIndex.get(story.epic) : undefined} />
          <p className={`small dm-slack${slack === 0 ? ' tight' : ''}`}>{slackText(slack, goLiveMoved && (sprintOf(story.id) !== story.sprint || sprintOf(story.id) === lastSprint))}</p>
          {sp !== null && (
            <div className="row wrap">
              <Button size="sm" onClick={() => onNudge(story.id, 1)}>Slip one sprint</Button>
              <Button size="sm" onClick={() => onNudge(story.id, -1)} disabled={(sp ?? 1) <= 1}>Pull in one sprint</Button>
            </div>
          )}
          {sp !== null && lastSprint > 0 && <p className="xsmall muted">The plan's last sprint with work is sprint {lastSprint}.</p>}
          <p className="xsmall muted">Press Esc to go back.</p>
        </div>
        {col('Waits on this', down, 'down')}
      </div>
    </section>
  );
}

// ---------- the ranked chains ----------
function ChainList({ critWord, chains, after, selected, critKey, byId, onPick }: { critWord: string; chains: DepChain[]; after: ReturnType<typeof analyseDependencies>; selected?: string; critKey?: string; byId: Map<string, DepViewStory>; onPick: (key: string) => void }) {
  const [all, setAll] = useState(false);
  if (!chains.length) return null;
  const top = chains[0].points || 1;
  const shown = all ? chains : chains.slice(0, 8);
  const afterSlack = new Map(after.chains.map((c) => [c.ids.join('>'), c.slack] as const));
  return (
    <section className="dm-chains card" aria-labelledby="dm-chains-h">
      <div className="card-head"><h3 id="dm-chains-h">Longest chains</h3><span className="muted small">Select one to show it in the lane.</span></div>
      <ol className="list-plain">
        {shown.map((c) => {
          const key = c.ids.join('>');
          const slack = afterSlack.get(key) ?? c.slack;
          // its stories' slack runs from the first story's up to the last story's (how close the chain itself comes to go-live)
          const end = after.slack[c.ids[c.ids.length - 1]] ?? slack;
          return (
            <li key={key}>
              <button type="button" className={`dm-chain${key === selected ? ' on' : ''}`} aria-pressed={key === selected} onClick={() => onPick(key)}>
                <span className="dm-chain-ends">{byId.get(c.ids[0])?.title} <Icon name="arrowRight" size={11} /> {byId.get(c.ids[c.ids.length - 1])?.title}</span>
                <span className="dm-chain-bar" aria-hidden="true"><span style={{ width: `${Math.max(6, (c.points / top) * 100)}%` }} /></span>
                <span className="xsmall muted">{c.ids.length} stories · {c.points} points · sprints {c.firstSprint} to {c.lastSprint} · slack {end > slack ? `${slack} to ${plural(end, 'sprint')}` : plural(slack, 'sprint')}</span>
                <span className="dm-chain-tags">{key === critKey && <Tag>{critWord}</Tag>}{end <= 1 && key !== critKey && <Tag tone="amber">Near critical</Tag>}</span>
              </button>
            </li>
          );
        })}
      </ol>
      {chains.length > 8 && <Button size="sm" variant="ghost" onClick={() => setAll(!all)}>{all ? 'Show the top 8' : `Show all ${chains.length} chains`}</Button>}
    </section>
  );
}

// ---------- the whole plan at a glance ----------
function Overview({ view, sprintOf, lastSprint, chain, near, epicIndex, cell, setCell, onFocus, playing }: {
  view: DependencyView; sprintOf: (id: string) => number | null; lastSprint: number; chain?: DepChain; near: DepChain[]; epicIndex: Map<string, number>;
  cell?: { epic?: string; sprint: number | 'agl' }; setCell: (c?: { epic?: string; sprint: number | 'agl' }) => void; onFocus: (id: string) => void; playing?: string;
}) {
  const hasNoEpic = view.stories.some((s) => !s.epic);
  const rows: { id?: string; title: string }[] = [...view.epics.map((e) => ({ id: e.id as string | undefined, title: e.title })), ...(hasNoEpic ? [{ id: undefined, title: 'No epic' }] : [])];
  const hasAgl = view.stories.some((s) => s.lane === 'after-go-live');
  const colsN = lastSprint + (hasAgl ? 1 : 0);
  const colOf = (s: DepViewStory): number | undefined => { const sp = sprintOf(s.id); return sp ? sp - 1 : s.lane === 'after-go-live' ? lastSprint : undefined; };
  const rowOf = (s: DepViewStory) => rows.findIndex((r) => r.id === s.epic);
  const grid: { n: number; pts: number }[][] = rows.map(() => Array.from({ length: colsN }, () => ({ n: 0, pts: 0 })));
  for (const s of view.stories) { const c = colOf(s); const r = rowOf(s); if (c !== undefined && r >= 0 && grid[r][c]) { grid[r][c].n++; grid[r][c].pts += s.points; } }
  const maxPts = Math.max(1, ...grid.flat().map((g) => g.pts));
  const line = (c: DepChain) => c.ids.map((id) => { const s = view.stories.find((x) => x.id === id)!; return `${(colOf(s) ?? 0) + 0.5},${rowOf(s) + 0.5}`; }).join(' ');
  const picked = cell ? view.stories.filter((s) => s.epic === cell.epic && (cell.sprint === 'agl' ? s.lane === 'after-go-live' : sprintOf(s.id) === cell.sprint)) : [];
  const playingCell = playing ? view.stories.find((s) => s.id === playing) : undefined;
  return (
    <section className="dm-overview card" aria-labelledby="dm-ov-h">
      <div className="card-head"><h3 id="dm-ov-h">The whole plan at a glance</h3><span className="muted small">Epics by sprint. Darker cells hold more points. The bold line is the chain in the lane{near.length ? '; thin amber lines are chains within one sprint of go-live' : ''}.</span></div>
      <div className="dm-ov" style={{ ['--cols' as string]: colsN, ['--rows' as string]: rows.length }}>
        <div className="dm-ov-labels" aria-hidden="true">
          <span className="dm-ov-corner" />
          {rows.map((r, i) => <span key={i} className="dm-ov-label" title={r.title}><span className="dm-epic-bar" style={{ background: r.id ? `var(--epic-${(epicIndex.get(r.id) ?? 0) % 10})` : 'var(--line-strong)' }} /><span className="dm-ov-label-t">{r.title}</span></span>)}
        </div>
        <div className="dm-ov-body">
          <div className="dm-ov-head" aria-hidden="true">
            {Array.from({ length: colsN }, (_, c) => <span key={c}>{hasAgl && c === lastSprint ? 'After' : c + 1}</span>)}
          </div>
          <div className="dm-ov-cells" role="grid" aria-label={`${rows.length} epics by ${lastSprint} sprints${hasAgl ? ' and after go-live' : ''}`}>
            {rows.map((r, ri) => (
              <div key={ri} role="row" className="dm-ov-row">
                {grid[ri].map((g, c) => {
                  const sprint: number | 'agl' = hasAgl && c === lastSprint ? 'agl' : c + 1;
                  const on = cell && cell.epic === r.id && cell.sprint === sprint;
                  const play = playingCell && playingCell.epic === r.id && colOf(playingCell) === c;
                  return (
                    <button key={c} type="button" role="gridcell" className={`dm-ov-cell${g.n ? '' : ' empty'}${on ? ' on' : ''}${play ? ' playing' : ''}`}
                      style={g.n ? { ['--k' as string]: `${Math.round(12 + (g.pts / maxPts) * 58)}%` } : undefined}
                      aria-label={`${r.title}, ${sprint === 'agl' ? 'after go-live' : `sprint ${sprint}`}: ${plural(g.n, 'story', 'stories')}, ${g.pts} points`}
                      disabled={!g.n} onClick={() => setCell(on ? undefined : { epic: r.id, sprint })}>
                      {g.n ? <span>{g.n}</span> : null}
                    </button>
                  );
                })}
              </div>
            ))}
            <svg className="dm-ov-lines" viewBox={`0 0 ${colsN} ${rows.length}`} preserveAspectRatio="none" aria-hidden="true">
              {near.map((c) => <polyline key={c.ids.join('>')} className="near" points={line(c)} vectorEffect="non-scaling-stroke" />)}
              {chain && <polyline className="crit-halo" points={line(chain)} vectorEffect="non-scaling-stroke" />}
              {chain && <polyline className="crit" points={line(chain)} vectorEffect="non-scaling-stroke" />}
            </svg>
          </div>
        </div>
      </div>
      {cell && (
        <div className="dm-ov-pick">
          <h4 className="small">{rows.find((r) => r.id === cell.epic)?.title}, {cell.sprint === 'agl' ? 'after go-live' : `sprint ${cell.sprint}`}</h4>
          <ul className="list-plain">
            {picked.map((s) => <li key={s.id}><button type="button" className="linklike" onClick={() => onFocus(s.id)}><span className="id">{s.id}</span> {s.title}</button> <span className="xsmall muted">{s.points} pts</span></li>)}
          </ul>
        </div>
      )}
    </section>
  );
}

// ---------- problems ----------
function Problems({ view, byId, onFocus }: { view: DependencyView; byId: Map<string, DepViewStory>; onFocus: (id: string) => void }) {
  const back = view.analysis.backwards;
  const cycles = [...view.analysis.cycles, ...view.unplacedCycles.filter((c) => !view.analysis.cycles.some((x) => x.join() === c.join()))];
  if (!back.length && !cycles.length) return null;
  return (
    <section className="card amber-edge dm-problems" aria-labelledby="dm-pr-h">
      <div className="card-head"><h3 id="dm-pr-h">Dependencies to fix</h3><span className="muted small">A person needs to decide each of these.</span></div>
      <ul className="list-plain card-body">
        {back.map((b) => (
          <li key={`${b.before}>${b.after}`} className="amber-text">
            <b>Planned before what it waits on:</b> <button type="button" className="linklike" onClick={() => onFocus(b.after)}>{byId.get(b.after)?.title}</button> (sprint {byId.get(b.after)?.sprint}) waits on <button type="button" className="linklike" onClick={() => onFocus(b.before)}>{byId.get(b.before)?.title}</button> (sprint {byId.get(b.before)?.sprint}).
          </li>
        ))}
        {cycles.map((c) => <li key={c.join()} className="amber-text"><b>Dependency cycle:</b> {[...c, c[0]].join(', ')}. None of these can be planned until one dependency is removed.</li>)}
      </ul>
    </section>
  );
}

// ---------- the same facts as a table ----------
function DepTable({ view, byId, sprintOf, slackOf, critical, onFocus }: { view: DependencyView; byId: Map<string, DepViewStory>; sprintOf: (id: string) => number | null; slackOf: (id: string) => number | undefined; critical: Set<string>; onFocus: (id: string) => void }) {
  const rows = view.stories.filter((s) => s.waitsOn.length || s.waitedOnBy.length);
  const names = (ids: string[]) => ids.map((id) => byId.get(id)?.title ?? id).join('; ');
  const cols: Column<DepViewStory>[] = [
    { key: 'id', header: 'Story', tight: true, sort: (r) => r.id, render: (r) => <button type="button" className="linklike id" onClick={() => onFocus(r.id)}>{r.id}</button> },
    { key: 'title', header: 'Title', sort: (r) => r.title, render: (r) => r.title },
    { key: 'on', header: 'Waits on', render: (r) => <span className="small">{names(r.waitsOn) || 'Nothing'}</span> },
    { key: 'by', header: 'Is waited on by', render: (r) => <span className="small">{names(r.waitedOnBy) || 'Nothing'}</span> },
    { key: 'sprint', header: 'Sprint', tight: true, num: true, sort: (r) => sprintOf(r.id) ?? 999, render: (r) => sprintOf(r.id) ?? (r.lane === 'after-go-live' ? 'After go-live' : 'Not placed') },
    { key: 'slack', header: 'Slack', tight: true, num: true, sort: (r) => slackOf(r.id) ?? 999, render: (r) => { const s = slackOf(r.id); return s === undefined ? '' : plural(s, 'sprint'); } },
    { key: 'crit', header: 'Chain', tight: true, sort: (r) => (slackOf(r.id) === 0 ? 2 : critical.has(r.id) ? 1 : 0), render: (r) => (slackOf(r.id) === 0 ? 'Critical' : critical.has(r.id) ? 'Longest chain' : '') },
  ];
  return (
    <details className="dm-table">
      <summary>Show the dependencies as a table ({plural(rows.length, 'story', 'stories')} with a dependency)</summary>
      <Table rows={rows} columns={cols} rowKey={(r) => r.id} label="Story dependencies" initialSort={{ key: 'sprint', dir: 'asc' }} maxHeight={480}
        empty={<Empty icon="network" title="No dependencies" why="No story waits on another." />} />
    </details>
  );
}

