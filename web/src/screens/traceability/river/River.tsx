// Requirement river: the River tab of Traceability. Draws riverOf() (shared/river.ts) over the view the screen already
// holds, so its numbers are the screen's numbers. The picture and the table say the same thing and choose the same
// streams; choosing one lists its requirements underneath. Positions come from layout.ts, words from river-logic.ts.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import type { HoleKind } from '@shared/tracelinks.ts';
import { countedLine, evidenceLine, type TraceMatrixView } from '@shared/tracematrix.ts';
import { riverOf, type River as RiverData } from '@shared/river.ts';
import { Button } from '../../../components/primitives.tsx';
import { TraceTarget } from '../../../trace/TraceTarget.tsx';
import { layoutRiver, orientFor } from './layout.ts';
import { asideText, bandName, dimmed, heading, legend, nodeName, pickOf, requirements, shareText, stationTitle, type Pick } from './river-logic.ts';
import '../../../styles/river.css';

export interface RiverProps {
  view: TraceMatrixView;
  /** Show the rows of one kind of hole on the tab that lists them (the same as pressing its tile). */
  onSee: (kind: HoleKind) => void;
}
type View = 'picture' | 'table';
const KEPT = 'forge.river.view';
const FIRST = 40;
const readView = (): View => { try { return sessionStorage.getItem(KEPT) === 'table' ? 'table' : 'picture'; } catch { return 'picture'; } };

export function River({ view, onSee }: RiverProps) {
  const river = useMemo(() => riverOf(view.links, view.ready), [view.links, view.ready]);
  const [look, setLook] = useState<View>(readView);
  const [chosen, setChosen] = useState<string>();
  const pick = pickOf(river, chosen);
  const choose = useCallback((id: string) => setChosen((was) => (was === id ? undefined : id)), []);
  const show = (v: View) => { setLook(v); try { sessionStorage.setItem(KEPT, v); } catch { /* private mode */ } };
  // Esc clears the choice while the picture or the table has the focus, and then does nothing else
  const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape' && pick) { e.stopPropagation(); e.preventDefault(); setChosen(undefined); } };

  if (!river.total) return <p className="muted" data-testid="river">No requirement is counted yet. {countedLine(river.counts)}</p>;
  const waiting = river.stations.filter((s) => s.pending);
  const noResults = river.counts.tested === null && !waiting.some((s) => s.id === 'results');
  return (
    <div className="rv" data-testid="river">
      <div className="rv-head">
        <p className="small muted">{river.total} counted {river.total === 1 ? 'requirement' : 'requirements'}, from source to result</p>
        <div className="rv-switch" role="group" aria-label="How to show the river">
          <Button size="sm" aria-pressed={look === 'picture'} onClick={() => show('picture')}>Picture</Button>
          <Button size="sm" aria-pressed={look === 'table'} onClick={() => show('table')}>Table</Button>
        </div>
      </div>
      <div onKeyDown={onKeyDown}>
        {look === 'picture' ? <Picture river={river} chosen={pick && chosen} onChoose={choose} /> : <Tables river={river} chosen={pick && chosen} onChoose={choose} />}
      </div>
      <div className="rv-under">
        {look === 'picture' && (
          <ul className="rv-legend" aria-label="What the colours mean">
            {legend(river).map(([tone, word]) => <li key={tone}><span className={`rv-key ${tone}`} aria-hidden="true" />{word}</li>)}
          </ul>
        )}
        <p className="small muted" data-testid="river-caption">Each band is a number of requirements. {countedLine(river.counts)}</p>
        {noResults && <p className="small muted">{evidenceLine(view.links.evidence)}</p>}
        {look === 'picture' && waiting.length > 0 && (
          <ul className="rv-waiting small muted">{waiting.map((s) => <li key={s.id}><b>{s.title}</b>: {s.pending}.</li>)}</ul>
        )}
      </div>
      <Beside river={river} onSee={onSee} />
      <p className="sr-only" role="status" data-testid="river-said">{pick ? `${requirements((pick.node ?? pick.link).count)} listed.` : ''}</p>
      <Chosen key={chosen ?? ''} river={river} view={view} pick={pick} onSee={onSee} />
    </div>
  );
}

/** The card's inner width and the root text size, kept up to date. Undefined until the card has been measured. */
function useRoom() {
  const host = useRef<HTMLDivElement>(null);
  const rem = useRef<HTMLSpanElement>(null);
  const [room, setRoom] = useState<{ width: number; scale: number }>();
  useLayoutEffect(() => {
    const el = host.current, one = rem.current;
    if (!el || !one) return;
    const measure = () => {
      const width = Math.floor(el.clientWidth), scale = one.getBoundingClientRect().width / 16 || 1;
      if (width) setRoom((was) => (was && was.width === width && was.scale === scale ? was : { width, scale }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el); ro.observe(one); // presenter mode changes the text size without changing the card
    return () => ro.disconnect();
  }, []);
  return { host, rem, room };
}

function Picture({ river, chosen, onChoose }: { river: RiverData; chosen?: string; onChoose: (id: string) => void }) {
  const { host, rem, room } = useRoom();
  const at = useMemo(() => room && layoutRiver(river, { width: room.width, scale: room.scale, orient: orientFor(room.width, room.scale) }), [river, room]);
  const button = (id: string, name: string) => ({
    role: 'button', tabIndex: 0, 'aria-pressed': chosen === id, 'aria-label': name, onClick: () => onChoose(id),
    onKeyDown: (e: KeyboardEvent) => { if ((e.key === 'Enter' || e.key === ' ') && !e.altKey && !e.ctrlKey && !e.metaKey) { e.preventDefault(); if (!e.repeat) onChoose(id); } },
  });
  const state = (id: string) => `${chosen === id ? ' on' : ''}${dimmed(river, chosen, id) ? ' dim' : ''}`;
  return (
    <div className="card rv-card">
      <div ref={host} className="rv-room">
        <span ref={rem} className="rv-rem" aria-hidden="true" />
        {at && (
          <svg className="rv-svg" data-orient={at.orient} viewBox={`0 0 ${at.width} ${at.height}`} width={at.width} height={at.height} role="group" aria-label={`Requirement river: ${river.total} counted ${river.total === 1 ? 'requirement' : 'requirements'}`}>
            {at.pending.map((p) => <rect key={p.station} className="rv-pending" x={p.x} y={p.y} width={p.w} height={p.h} rx={3} aria-hidden="true" />)}
            {river.stations.map((st, k) => (
              <g key={st.id} style={{ '--k': k } as CSSProperties}>
                {at.bars.filter((b) => b.station === st.id).map((b) => (
                  <g key={b.id} className={`rv-node ${b.tone}${state(b.id)}`} data-node={b.id} {...button(b.id, nodeName(river, river.nodes.find((n) => n.id === b.id)!))}>
                    <rect className="rv-hit" x={b.x - 5} y={b.y - 5} width={b.w + 10} height={b.h + 10} />
                    <path className="rv-bar" d={b.d} />
                    <rect className="rv-ring" x={b.x - 3} y={b.y - 3} width={b.w + 6} height={b.h + 6} rx={5} />
                  </g>
                ))}
                {at.bands.filter((b) => st.nodes.includes(b.from)).map((b) => (
                  <g key={b.id} className={`rv-band ${b.tone}${state(b.id)}`} data-band={b.id} {...button(b.id, bandName(river, river.links.find((l) => l.id === b.id)!))}>
                    <path className="rv-hit" d={b.d} />
                    <g className="rv-flow"><path className="rv-fill" d={b.d} /><path className="rv-edge" d={b.edges} /></g>
                  </g>
                ))}
              </g>
            ))}
            {/* words last, so no band covers them; a click on a label is a click on its bar */}
            <g aria-hidden="true">
              {at.swatches.map((s) => <rect key={s.node} className={`rv-swatch ${s.tone}${dimmed(river, chosen, s.node) ? ' dim' : ''}`} x={s.x} y={s.y} width={s.w} height={s.h} rx={2} />)}
              {at.texts.map((t) => (
                <text key={t.key} x={t.x} y={t.y} data-count={t.kind === 'count' ? t.node : undefined} onClick={t.node && (() => onChoose(t.node!))}
                  className={`rv-t ${t.kind}${t.thin ? ' thin' : ''}${t.node ? ` of-node${dimmed(river, chosen, t.node) ? ' dim' : ''}` : ''}`}>{t.text}</text>
              ))}
            </g>
          </svg>
        )}
      </div>
    </div>
  );
}

function Tables({ river, chosen, onChoose }: { river: RiverData; chosen?: string; onChoose: (id: string) => void }) {
  const node = new Map(river.nodes.map((n) => [n.id, n]));
  const list = (id: string, name: string) => <Button size="sm" aria-pressed={chosen === id} aria-label={`List them: ${name}`} onClick={() => onChoose(id)}>List them</Button>;
  return (
    <div className="stack">
      <div className="table-wrap">
        <table className="table rv-table">
          <caption>The river as a table</caption>
          <thead><tr><th scope="col">Station</th><th scope="col">Stream</th><th scope="col" className="num">Requirements</th><th scope="col" className="num">Share of counted</th><th scope="col">What it means</th><th scope="col"><span className="sr-only">List</span></th></tr></thead>
          <tbody>
            {river.stations.flatMap((s) => (s.nodes.length ? s.nodes.map((id, i) => {
              const n = node.get(id)!;
              return (
                <tr key={id} data-node={id} className={chosen === id ? 'rv-on' : undefined}>
                  {i === 0 && <th scope="row" rowSpan={s.nodes.length}>{s.title}</th>}
                  <td className={n.tone === 'gap' ? 'rv-gap' : undefined}>{n.label}{n.tone === 'gap' && <span className="xsmall"> (a gap)</span>}</td>
                  <td className="num" data-count={id}>{n.count}</td><td className="num">{shareText(n.count, river.total)}</td>
                  <td>{n.means}</td><td>{list(id, `${s.title}, ${n.label}`)}</td>
                </tr>
              );
            }) : [
              <tr key={s.id}><th scope="row">{s.title}</th><td colSpan={5} className="muted">{s.pending ? `Not generated yet. ${s.pending}.` : 'Nothing reaches here yet.'}</td></tr>,
            ]))}
          </tbody>
        </table>
      </div>
      {river.links.length > 0 && (
        <div className="table-wrap">
          <table className="table rv-table">
            <caption>Between stations</caption>
            <thead><tr><th scope="col">From</th><th scope="col">To</th><th scope="col" className="num">Requirements</th><th scope="col"><span className="sr-only">List</span></th></tr></thead>
            <tbody>
              {river.links.map((l) => {
                const from = node.get(l.from)!, to = node.get(l.to)!;
                return (
                  <tr key={l.id} data-band={l.id} className={chosen === l.id ? 'rv-on' : undefined}>
                    <td>{stationTitle(river, from)}, {from.label}</td><td>{stationTitle(river, to)}, {to.label}</td><td className="num">{l.count}</td><td>{list(l.id, `from ${from.label} to ${to.label}`)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Beside({ river, onSee }: { river: RiverData; onSee: (kind: HoleKind) => void }) {
  const none = river.asides.every((a) => !a.pending && !a.count);
  return (
    <section className="rv-beside" aria-labelledby="rv-beside-h">
      <h3 id="rv-beside-h">Beside the river</h3>
      {none ? <p className="small muted">No story or test sits outside the flow.</p> : (
        <ul>
          {river.asides.map((a) => (
            <li key={a.hole}>
              <button type="button" className={`rv-chip${a.count && !a.pending ? ' some' : ''}`} data-aside={a.hole} disabled={!!a.pending} title={a.pending} onClick={() => onSee(a.hole)}>{asideText(a)}</button>
              {(a.pending ?? a.note) && <span className="xsmall muted">{a.pending ?? a.note}.</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The requirements of the chosen stream. Keyed by the choice, so a new choice starts at the first rows again. */
function Chosen({ river, view, pick, onSee }: { river: RiverData; view: TraceMatrixView; pick?: Pick; onSee: (kind: HoleKind) => void }) {
  const [all, setAll] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const req = useMemo(() => new Map(view.links.requirements.map((r) => [r.id, r])), [view.links]);
  // the button that shows the rest goes away, so the focus moves to the first row it added
  useEffect(() => { if (all) list.current?.querySelectorAll<HTMLElement>('[data-trace-id]')[FIRST]?.focus(); }, [all]);
  const of = pick?.node ?? pick?.link;
  const hole = pick?.node?.hole;
  return (
    <section className="card card-pad rv-list" aria-label="Requirements in the chosen stream" data-testid="river-list">
      {!pick || !of ? <p className="muted">Choose a stream to list its requirements. Streams drawn in amber stop early or skip a station: those are the gaps.</p> : (
        <>
          <div className="rv-list-head">
            <h3>{heading(river, pick)}</h3>
            {hole && <Button size="sm" onClick={() => onSee(hole)}>See these rows in the matrix</Button>}
          </div>
          <p className="small muted">{pick.node ? pick.node.means : `${pick.from.label}: ${pick.from.means} ${pick.to.label}: ${pick.to.means}`}</p>
          <ul ref={list} className="rv-rows">
            {(all ? of.ids : of.ids.slice(0, FIRST)).map((id) => (
              <TraceTarget key={id} as="li" id={id} kind="requirement" title={req.get(id)?.title}><span className="id">{id}</span><span>{req.get(id)?.statement}</span></TraceTarget>
            ))}
          </ul>
          {!all && of.count > FIRST && <div><Button size="sm" onClick={() => setAll(true)}>Show all {of.count}</Button></div>}
        </>
      )}
    </section>
  );
}
