// Compare generations: the technical specification, current generation (the uploaded spec template's own text) against
// next generation (the drafted sections), one row per section with one handle across the whole list. Beside it, the
// "Changes only" list with plain-text copy for Word. Also readable without dragging: "Side by side" puts the two
// generations in two columns, and that is the layout on narrow screens. Contract: shared/generations.ts.
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as RPointerEvent } from 'react';
import type { DocBlock } from '@shared/types.ts';
import type { GenerationsView, GenSection } from '@shared/generations.ts';
import { api, messageOf } from '../../api/client.ts';
import { toast } from '../../store/ui.ts';
import { Button, Callout, Segmented, plural } from '../../components/primitives.tsx';
import { Icon } from '../../components/Icon.tsx';
import { ErrorState, Loading, Empty } from '../../components/states.tsx';
import {
  NOT_IN_TEMPLATE, SLIDER_LABEL, START_CUT, TAG_CHIP, allChangesText, changesOnly, clampCut, copiedMessage, countsText, cutAfterKey,
  cutAtPointer, cutText, questionChip, reqChangeText, type ChangeEntry,
} from './generations-logic.ts';
import '../../styles/generations.css';

type Layout = 'slider' | 'side';
const NARROW = '(max-width: 900px)';

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(NARROW).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(NARROW);
    if (!mq) return;
    const on = () => setNarrow(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return narrow;
}

/** Clipboard text, with a fallback for pages served over plain http on the network (no clipboard API there). */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* fall through */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch { return false; }
}

export default function Generations({ projectKey, onBack }: { projectKey: string; onBack: () => void }) {
  const [view, setView] = useState<GenerationsView>();
  const [err, setErr] = useState<string>();
  const [cut, setCut] = useState(START_CUT);
  const [layout, setLayout] = useState<Layout>('side');
  const narrow = useNarrow();
  const shown: Layout = narrow ? 'side' : layout;

  const load = useCallback(async () => {
    setErr(undefined);
    try {
      const v = await api.generations.techSpec(projectKey);
      // with no template there is nothing underneath: start with the next generation in full view
      if (!v.template) setCut(0);
      setView(v);
    } catch (e) { setErr(messageOf(e)); }
  }, [projectKey]);
  useEffect(() => { void load(); }, [load]);

  const changes = useMemo(() => (view ? changesOnly(view) : []), [view]);

  const copyOne = async (e: ChangeEntry) => {
    if (await copyText(e.text)) toast(copiedMessage({ heading: e.heading }), 'green');
    else toast('The browser did not allow copying here. Select the text in the section and copy it by hand.', 'neutral');
  };
  const copyAll = async () => {
    if (await copyText(allChangesText(changes))) toast(copiedMessage({ count: changes.length }), 'green');
    else toast('The browser did not allow copying here. Select the text in the sections and copy it by hand.', 'neutral');
  };

  const back = <button type="button" className="linklike small back" onClick={onBack}><Icon name="chevronLeft" size={14} /> Back to the specification</button>;
  if (err) return <div className="gen">{back}<ErrorState title="The generations could not be compared" message={err} onRetry={load} /></div>;
  if (!view) return <div className="gen">{back}<Loading lines={8} label="Loading both generations" /></div>;

  return (
    <div className="gen">
      <div className="gen-bar">{back}</div>
      <header className="gen-head">
        <span className="eyebrow">Technical specification</span>
        <h1>Compare generations</h1>
        <p className="muted">
          {view.template
            ? <>Each section of the current generation (the template <b>{view.template.name}</b>) on the left, and the next generation as drafted on the right.</>
            : <>The next generation as drafted, section by section.</>}
          {' '}{view.sections.length ? `${plural(view.sections.length, 'section')}: ${countsText(view)}.` : ''}
        </p>
        {view.sections.length > 0 && (
          <div className="row wrap gen-controls">
            <Segmented<Layout> label="Layout" value={shown} onChange={(v) => setLayout(v)}
              options={narrow ? [{ value: 'side', label: 'Side by side' }] : [{ value: 'side', label: 'Side by side' }, { value: 'slider', label: 'Slider' }]} />
            {narrow && <span className="xsmall muted">Side by side on a narrow screen.</span>}
            <a className="gen-jump" href="#gen-changes-h" onClick={(e) => { e.preventDefault(); document.getElementById('gen-changes-h')?.scrollIntoView({ block: 'start' }); }}>Changes only ({changes.length})</a>
          </div>
        )}
      </header>

      {!view.template && (
        <Callout icon="info">
          <b>No spec template was uploaded</b>, so there is no current generation to compare against and every section counts as new.
          The next generation and the list of changes are still below.
        </Callout>
      )}

      {!view.sections.length ? (
        <Empty icon="doc" title="No sections drafted yet" why="Run the Documents stage to draft the specification section by section; then the two generations can be compared here." />
      ) : (
        <div className="gen-grid">
          <SectionList view={view} cut={cut} setCut={setCut} layout={shown} />
          <ChangesList entries={changes} onCopy={copyOne} onCopyAll={copyAll} />
        </div>
      )}
    </div>
  );
}

// ---------- the slider list ----------

function SectionList({ view, cut, setCut, layout }: { view: GenerationsView; cut: number; setCut: (n: number) => void; layout: Layout }) {
  // the track spans exactly the width of each pair of layers, so the knob, the lines and the pointer agree
  const trackRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const at = (clientX: number) => {
    const box = trackRef.current?.getBoundingClientRect();
    if (box) setCut(cutAtPointer(clientX, box.left, box.width));
  };
  const down = (e: RPointerEvent<HTMLElement>) => {
    dragging.current = true;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    at(e.clientX);
  };
  const move = (e: RPointerEvent<HTMLElement>) => { if (dragging.current) at(e.clientX); };
  const up = (e: RPointerEvent<HTMLElement>) => { dragging.current = false; e.currentTarget.releasePointerCapture?.(e.pointerId); };
  const slider = layout === 'slider';
  // every row shows the one handle (a line with a knob in its label band); dragging any of them moves it, and nothing
  // outside the layers is covered
  const grip = { onPointerDown: down, onPointerMove: move, onPointerUp: up, onPointerCancel: up };
  const style = { '--cut': `${cut}%` } as CSSProperties;

  return (
    <section className={`gen-list ${slider ? 'is-slider' : 'is-side'}`} aria-label="Sections, current and next generation" style={style}>
      {slider && (
        <div className="gen-range">
          <span className="gen-end">Current generation</span>
          <input type="range" min={0} max={100} step={1} value={cut} aria-label={SLIDER_LABEL} aria-valuetext={cutText(cut)}
            onChange={(e) => setCut(clampCut(Number(e.target.value)))}
            onKeyDown={(e) => { const n = cutAfterKey(cut, e.key, e.shiftKey); if (n !== undefined) { e.preventDefault(); setCut(n); } }} />
          <span className="gen-end">Next generation</span>
        </div>
      )}
      {!slider && (
        <div className="gen-cols-head" aria-hidden="true"><span>Current generation</span><span>Next generation</span></div>
      )}
      <div className="gen-rows">
        {slider && (
          <div className="gen-track" ref={trackRef} aria-hidden="true" />
        )}
        {view.sections.map((s) => <SectionRow key={s.id} s={s} slider={slider} grip={grip} />)}
        {view.templateOnly.map((t) => (
          <article key={`tpl-${t.key}`} className="gen-row is-dropped">
            <div className="gen-row-head">
              <h2>{t.heading}</h2>
              <span className="gen-chip dropped">DROPPED</span>
            </div>
            <p className="small muted gen-note">In the current-generation template but not carried into the next generation.</p>
            <div className={`gen-layers${slider ? '' : ' side'}`}>
              {slider && <div className="gen-grip" aria-hidden="true" {...grip}><span className="gen-grip-knob"><Icon name="chevronLeft" size={11} /><Icon name="chevronRight" size={11} /></span></div>}
              <div className="gen-layer cur"><span className="gen-layer-label">Current</span>{t.current.length ? t.current.map((x, i) => <p key={i}>{x}</p>) : <p className="muted">The template has no text under this heading.</p>}</div>
              <div className="gen-layer next"><span className="gen-layer-label">Next</span><p className="muted">Not carried into the next generation.</p></div>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

const QUESTIONS_SHOWN = 8;

type Grip = Record<'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel', (e: RPointerEvent<HTMLElement>) => void>;

function SectionRow({ s, slider, grip }: { s: GenSection; slider: boolean; grip: Grip }) {
  const [allQs, setAllQs] = useState(false);
  const qs = allQs ? s.openQuestions : s.openQuestions.slice(0, QUESTIONS_SHOWN);
  return (
    <article className={`gen-row tag-${s.tag}`} aria-labelledby={`gen-h-${s.id}`}>
      <div className="gen-row-head">
        <h2 id={`gen-h-${s.id}`}>{s.heading}</h2>
        <span className={`gen-chip ${s.tag}`}>{TAG_CHIP[s.tag]}</span>
        {s.edited && <span className="gen-flag" title="A person edited this section after it was drafted"><Icon name="edit" size={12} /> Edited</span>}
        {s.stale && <span className="gen-flag amber" title="Items this section rests on changed after it was drafted">Out of date</span>}
      </div>
      {s.changeNote && <p className="gen-note">{s.changeNote}</p>}
      <div className={`gen-layers${slider ? '' : ' side'}`}>
        {slider && <div className="gen-grip" aria-hidden="true" {...grip}><span className="gen-grip-knob"><Icon name="chevronLeft" size={11} /><Icon name="chevronRight" size={11} /></span></div>}
        <div className="gen-layer cur">
          <span className="gen-layer-label">Current</span>
          {s.current.length ? s.current.map((x, i) => <p key={i}>{x}</p>) : <p className="gen-missing">{NOT_IN_TEMPLATE}</p>}
        </div>
        <div className="gen-layer next">
          <span className="gen-layer-label">Next</span>
          {s.next.length ? <Blocks blocks={s.next} /> : <p className="muted">No drafted text yet.</p>}
        </div>
      </div>
      {s.openQuestions.length > 0 && (
        <div className="gen-qs">
          <span className="xsmall muted">Open questions:</span>
          {qs.map((q) => {
            const c = questionChip(q);
            return (
              <span key={q.id} className="gen-q-host">
                <button type="button" className="gen-q" aria-describedby={`gen-q-${s.id}-${q.id}`}><Icon name="question" size={12} /> {c.label}</button>
                <span role="tooltip" id={`gen-q-${s.id}-${q.id}`} className="gen-q-tip">{c.detail}</span>
              </span>
            );
          })}
          {s.openQuestions.length > QUESTIONS_SHOWN && (
            <button type="button" className="gen-q-more" aria-expanded={allQs} onClick={() => setAllQs(!allQs)}>
              {allQs ? 'Show fewer' : `Show all ${s.openQuestions.length}`}
            </button>
          )}
        </div>
      )}
      {s.reasons.length > 0 && (
        <details className="gen-why">
          <summary>Why it moved <span className="muted">({plural(s.reasons.length, 'requirement')})</span></summary>
          <ul className="list-plain">
            {s.reasons.map((r) => (
              <li key={r.reqId}>
                <p><b className="mono">{r.reqId}</b> {r.statement}{reqChangeText(r) ? <span className="xsmall muted"> · {reqChangeText(r)}</span> : null}</p>
                {r.quote ? <blockquote>{r.quote}</blockquote> : <p className="xsmall muted">No source sentence is stored for this requirement.</p>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </article>
  );
}

/** The drafted section as plain document blocks (read-only). */
function Blocks({ blocks }: { blocks: DocBlock[] }) {
  return (
    <>
      {blocks.map((b) => {
        if (b.t === 'h') return b.level === 3 ? <h4 key={b.id}>{b.text}</h4> : <h3 key={b.id}>{b.text}</h3>;
        if (b.t === 'p') return <p key={b.id} className={b.assumption ? 'gen-assume' : undefined}>{b.text}</p>;
        if (b.t === 'callout') return <p key={b.id} className={`gen-callout${b.tone === 'question' || b.tone === 'assumption' ? ' amber' : ''}`}>{b.text}</p>;
        if (b.t === 'list') {
          const items = b.items.map((it, i) => <li key={i} className={it.assumption ? 'gen-assume' : undefined}>{it.text}</li>);
          return b.ordered ? <ol key={b.id}>{items}</ol> : <ul key={b.id}>{items}</ul>;
        }
        if (b.t === 'table') {
          return (
            <div key={b.id} className="gen-table-wrap">
              <table className="gen-table">
                <thead><tr>{b.columns.map((c, i) => <th key={i} scope="col">{c}</th>)}</tr></thead>
                <tbody>{b.rows.map((r, i) => <tr key={i} className={r.assumption ? 'gen-assume' : undefined}>{r.cells.map((c, k) => <td key={k}>{c}</td>)}</tr>)}</tbody>
              </table>
            </div>
          );
        }
        return null;
      })}
    </>
  );
}

// ---------- changes only ----------

function ChangesList({ entries, onCopy, onCopyAll }: { entries: ChangeEntry[]; onCopy: (e: ChangeEntry) => void; onCopyAll: () => void }) {
  return (
    <aside className="gen-changes" aria-labelledby="gen-changes-h">
      <div className="gen-changes-head">
        <h2 id="gen-changes-h">Changes only</h2>
        <Button size="sm" variant="primary" icon="copy" onClick={onCopyAll} disabled={!entries.length}>Copy all changes</Button>
      </div>
      <p className="xsmall muted">Changed and new sections, and template sections that were dropped. Copy gives plain text ready to paste into Word.</p>
      {entries.length ? (
        <ol className="list-plain gen-change-list">
          {entries.map((e) => (
            <li key={e.id} className="gen-change">
              <div className="gen-change-top">
                <b>{e.heading}</b>
                <span className={`gen-chip ${e.kind === 'section' ? e.tag : 'dropped'}`}>{e.kind === 'section' ? TAG_CHIP[e.tag] : 'DROPPED'}</span>
              </div>
              {e.kind === 'section' && e.changeNote && <p className="small">{e.changeNote}</p>}
              {e.kind === 'dropped' && <p className="small muted">Not carried into the next generation.</p>}
              <Button size="sm" icon="copy" onClick={() => onCopy(e)} aria-label={`Copy ${e.heading}`}>Copy</Button>
            </li>
          ))}
        </ol>
      ) : <p className="small muted">Every section is carried as it was. Nothing to copy.</p>}
    </aside>
  );
}
