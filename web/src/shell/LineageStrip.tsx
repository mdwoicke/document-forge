// The lineage strip: source sentence > requirement > capability/story > component > test > Jira > result,
// as connected chips with one teal thread through the focused path. Docked under the work, above the
// gate. Each chip navigates. Esc (global) or the close button clears the trace.
// Three sizes: the short strip, a taller panel (X, the expand button, or drag the top edge) that shows
// every card with its full text, and full screen (Shift+X). The chosen size is kept for the session.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as RKeyboardEvent, type PointerEvent as RPointerEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { StageId, TraceItem } from '@shared/types.ts';
import { useTrace, bucket, LINEAGE_COLUMNS, type LineageColumn } from '../store/trace.ts';
import { useUi } from '../store/ui.ts';
import { Button } from '../components/primitives.tsx';
import { stageOfKind, STAGES } from '../lib/stages.ts';
import { useProject } from '../store/project.ts';
import { rememberTrace, TRACE_SIZE_EVENT } from './navigation.ts';
import { rowText } from '../screens/change/rowText.ts';
import { RemoveButton } from '../components/RemoveDialog.tsx';
import { TraceAnswer } from './TraceAnswer.tsx';
import { askAboutTrace } from '../showme/store.ts';

/** Trace items that are graph items a person can remove (not sentences, Jira issues or results). */
const REMOVABLE = new Set(['requirement', 'capability', 'backlog', 'component', 'test', 'risk', 'question', 'interface', 'data-element', 'mapping', 'flow', 'term', 'section', 'defect']);

const statusTone = (i: TraceItem): string => {
  const s = (i.status ?? '').toLowerCase();
  if (s === 'assumption') return 'amber';
  if (i.kind === 'result') return s === 'passed' ? 'green' : s === 'failed' || s === 'blocked' ? 'red' : '';
  return '';
};
const NEXT_STAGE: Partial<Record<LineageColumn, string>> = { story: 'Backlog (stage 5)', component: 'Design (stage 4)', test: 'Test cases (stage 6)', jira: 'Jira (stage 9)', result: 'Test progress (stage 11)' };
/** The stage that makes each column's items, and what to call an item when that stage has run but nothing is linked. */
const MADE_BY: Partial<Record<LineageColumn, { stage: StageId; none: string }>> = { story: { stage: 'backlog', none: 'No story linked' }, component: { stage: 'design', none: 'No component linked' }, test: { stage: 'tests', none: 'No test linked' }, jira: { stage: 'jira', none: 'Not pushed to Jira' }, result: { stage: 'progress', none: 'No result yet' } };
/** Short column labels that fit the strip; the accessible names stay the full ones. */
const SHORT: Partial<Record<LineageColumn, string>> = { source: 'Source', story: 'Story', jira: 'Jira', result: 'Result' };

export type TraceSize = 'strip' | 'tall' | 'full';
const SIZE_KEY = 'forge.traceSize';
const MIN_H = 160;
/** Below this window width an expanded trace folds the source panel to make room. */
const NARROW = 1440;
function readSize(): { mode: TraceSize; h?: number } {
  try { const v = JSON.parse(sessionStorage.getItem(SIZE_KEY) ?? 'null'); if (v && (v.mode === 'strip' || v.mode === 'tall' || v.mode === 'full')) return { mode: v.mode, h: typeof v.h === 'number' ? v.h : undefined }; } catch { /* private mode */ }
  return { mode: 'strip' };
}
/** Clamp a tall-panel height to the work area: at least MIN_H, and leave room for the page above. */
export const clampTraceHeight = (h: number, workH: number) => Math.round(Math.max(MIN_H, Math.min(h, Math.max(MIN_H, workH - 56))));

export function LineageStrip() {
  const { key } = useParams();
  const nav = useNavigate();
  const { focusId, trace, seed, loading, error, stripOpen, focusSentence } = useTrace();
  const cols = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLElement>(null);
  const [paths, setPaths] = useState<{ thread: string; branches: string[]; h: number; w: number }>({ thread: '', branches: [], h: 0, w: 0 });
  const [size, setSizeState] = useState(readSize);
  // While a question is answered, its flow chart can be popped out: the chart alone, full screen, with the answer form
  // kept (and anything typed in it) behind. It is not a saved size: going back returns to the size the panel had.
  const [popped, setPopped] = useState(false);
  const mode: TraceSize = popped ? 'full' : size.mode;
  // The question being answered in the panel: a question card the person clicked, or the focused item when it is
  // a question (null = the person hid the form).
  const [answering, setAnswering] = useState<string | null | undefined>(undefined);
  useEffect(() => { setAnswering(undefined); setPopped(false); }, [focusId, stripOpen]);
  const workH = () => (box.current?.parentElement?.clientHeight ?? window.innerHeight);
  const setSize = useCallback((next: { mode: TraceSize; h?: number }) => {
    setSizeState((cur) => { const v = { mode: next.mode, h: next.h ?? cur.h }; try { sessionStorage.setItem(SIZE_KEY, JSON.stringify(v)); } catch { /* private mode */ } return v; });
  }, []);
  useEffect(() => { const on = () => setSizeState(readSize()); window.addEventListener(TRACE_SIZE_EVENT, on); return () => window.removeEventListener(TRACE_SIZE_EVENT, on); }, []);
  const tallH = clampTraceHeight(size.h ?? Math.round(workH() * 0.72), workH());
  const buckets = bucket(trace, focusId, seed);
  const stages = useProject((s) => s.stages);
  const sentenceById = new Map((trace?.sentences ?? []).map((x) => [x.id, x]));
  const hasRun = (st?: StageId) => { const x = stages.find((y) => y.stage === st)?.state; return x === 'approved' || x === 'stale' || x === 'awaiting-approval'; };
  const noSource = !loading && trace && buckets.source.length === 0;

  // draw the thread after layout; redraw on resize
  useLayoutEffect(() => {
    const host = cols.current; if (!host) return;
    const draw = () => {
      const box = host.getBoundingClientRect();
      const rel = (el: Element) => { const r = el.getBoundingClientRect(); return { l: r.left - box.left + host.scrollLeft, r: r.right - box.left + host.scrollLeft, y: r.top - box.top + host.scrollTop + r.height / 2 }; };
      const colEls = Array.from(host.querySelectorAll<HTMLElement>('.lineage-col'));
      const anchors: { l: number; r: number; y: number }[][] = colEls.map((c) => Array.from(c.querySelectorAll('.chip')).map(rel));
      const main: ({ l: number; r: number; y: number } | undefined)[] = colEls.map((c) => { const el = c.querySelector('.chip.focus') ?? c.querySelector('.chip'); return el ? rel(el) : undefined; });
      const curve = (a: { r: number; y: number }, b: { l: number; y: number }) => { const dx = Math.max(16, (b.l - a.r) / 2); return `M${a.r},${a.y} C${a.r + dx},${a.y} ${b.l - dx},${b.y} ${b.l},${b.y}`; };
      let thread = ''; let prev: { l: number; r: number; y: number } | undefined; const branches: string[] = [];
      main.forEach((m, i) => {
        if (!m) return;
        if (prev) { thread += curve(prev, m) + ' '; for (const other of anchors[i]) if (other !== undefined && Math.abs(other.y - m.y) > 1) branches.push(curve(prev, other)); }
        prev = m;
      });
      // the drawing covers the columns' own height, so a collapse does not leave a stretched scroll area
      const contentH = colEls.reduce((m, c) => Math.max(m, c.offsetTop + c.offsetHeight), 0);
      setPaths({ thread: thread.trim(), branches, h: contentH, w: host.scrollWidth });
    };
    draw();
    const ro = new ResizeObserver(draw); ro.observe(host);
    host.querySelectorAll('.lineage-col').forEach((c) => ro.observe(c));
    return () => ro.disconnect();
  }, [trace, focusId, loading, stripOpen, mode, tallH, answering]);

  const open = !!focusId && stripOpen;
  const toggleTall = useCallback(() => { if (popped) setPopped(false); else setSize({ mode: mode === 'strip' ? 'tall' : 'strip' }); }, [mode, popped, setSize]);
  const toggleFull = useCallback(() => { if (popped) setPopped(false); else setSize({ mode: mode === 'full' ? 'tall' : 'full' }); }, [mode, popped, setSize]);
  const backRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLButtonElement>(null);
  const wasPopped = useRef(false);
  useEffect(() => {
    if (popped) backRef.current?.focus(); else if (wasPopped.current) popRef.current?.focus();
    wasPopped.current = popped;
  }, [popped]);
  useEffect(() => {
    if (!open) return;
    const ui = useUi.getState();
    const offA = ui.registerAction({ id: 'trace.expand', label: mode === 'strip' ? 'Make the trace taller' : 'Shrink the trace to a strip', hint: 'X', run: toggleTall });
    const offB = ui.registerAction({ id: 'trace.full', label: mode === 'full' ? 'Leave full screen trace' : 'Show the trace full screen', hint: 'Shift X', run: toggleFull });
    return () => { offA(); offB(); };
  }, [open, mode, toggleTall, toggleFull]);

  // An expanded trace needs the width: on a narrow screen the open source panel folds to its slim tab while the
  // trace is expanded, and opens again when the trace shrinks or closes (unless the person changed it meanwhile).
  // The fold is not saved as the person's own choice.
  const foldedByUs = useRef(false);
  // Esc in full screen leaves full screen first; a second Esc closes the trace (keyboard.ts)
  useEffect(() => {
    if (mode !== 'full' || !focusId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || useUi.getState().paletteOpen || document.querySelector('[role="dialog"]')) return;
      e.stopImmediatePropagation(); e.preventDefault(); if (popped) setPopped(false); else setSize({ mode: 'tall' });
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [mode, popped, focusId, setSize]);
  useEffect(() => {
    const wantRoom = open && mode !== 'strip' && window.innerWidth < NARROW;
    const ui = useUi.getState();
    if (wantRoom && !ui.sourceFolded) { foldedByUs.current = true; useUi.setState({ sourceFolded: true }); }
    if (!wantRoom && foldedByUs.current) {
      foldedByUs.current = false;
      if (useUi.getState().sourceFolded) useUi.setState({ sourceFolded: false });
    }
  }, [open, mode]);
  useEffect(() => useUi.subscribe((s, p) => { if (foldedByUs.current && p.sourceFolded && !s.sourceFolded) foldedByUs.current = false; }), []);
  useEffect(() => () => { if (foldedByUs.current) { foldedByUs.current = false; useUi.setState({ sourceFolded: false }); } }, []);

  // drag the top edge to resize; arrows do the same from the keyboard
  const startDrag = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const y0 = e.clientY; const h0 = mode === 'strip' ? (box.current?.offsetHeight ?? MIN_H) : tallH;
    const app = document.querySelector('.app'); app?.classList.add('resizing');
    const move = (ev: PointerEvent) => setSize({ mode: 'tall', h: clampTraceHeight(h0 + (y0 - ev.clientY), workH()) });
    const up = () => { app?.classList.remove('resizing'); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  const keyResize = (e: RKeyboardEvent<HTMLDivElement>) => {
    const base = mode === 'strip' ? (box.current?.offsetHeight ?? MIN_H) : tallH;
    const step = e.shiftKey ? 120 : 40;
    if (e.key === 'ArrowUp') { e.preventDefault(); setSize({ mode: 'tall', h: clampTraceHeight(base + step, workH()) }); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); const h = base - step; if (h < MIN_H) setSize({ mode: 'strip' }); else setSize({ mode: 'tall', h: clampTraceHeight(h, workH()) }); }
    else if (e.key === 'Home') { e.preventDefault(); setSize({ mode: 'strip' }); }
    else if (e.key === 'End') { e.preventDefault(); setSize({ mode: 'tall', h: clampTraceHeight(10000, workH()) }); }
  };

  if (!focusId || !stripOpen) return null;

  const go = (i: TraceItem, opts: { leave?: boolean } = {}) => {
    // A question is answered here, in the trace; its form has a button that opens the Quality gate instead.
    if (i.kind === 'question' && !opts.leave) { setPopped(false); setAnswering(i.id); return; }
    // Back from the page this card opens returns to this diagram, as it is now
    const dest = i.kind === 'sentence' ? undefined : i.href ? (i.href.startsWith('#/') ? i.href.slice(1).split('?')[0] : undefined) : `/p/${key}/${stageOfKind(i.kind)}`;
    if (dest && focusId && dest !== window.location.hash.slice(1).split('?')[0]) rememberTrace({ id: focusId, seed, size: { mode: size.mode, h: size.h } });
    if (popped) setPopped(false);
    if (size.mode === 'full') setSize({ mode: 'tall' }); // the page it opens should not stay hidden behind the trace
    if (i.kind === 'sentence') { useTrace.getState().focusCitation(i.id); useUi.getState().toggleSource(true); return; }
    if (i.href) { if (i.href.startsWith('#/')) nav(i.href.slice(1)); else if (i.href.startsWith('#')) location.hash = i.href; else window.open(i.href, '_blank', 'noopener'); return; }
    const stage = stageOfKind(i.kind);
    nav(`/p/${key}/${stage}`);
    if (i.kind !== 'jira' && i.kind !== 'result') void useTrace.getState().select(i.id, { kind: i.kind, title: i.title, assumption: i.status === 'assumption' });
  };

  const focusItem = Object.values(buckets).flat().find((i) => i.id === focusId);
  const answerId = answering === null ? undefined : answering ?? ((focusItem?.kind ?? seed?.kind) === 'question' ? focusId : undefined);
  const answerItem: TraceItem | undefined = answerId ? Object.values(buckets).flat().find((i) => i.id === answerId) ?? ({ id: answerId, kind: 'question', title: seed?.title ?? answerId } as TraceItem) : undefined;
  const total = Object.values(buckets).reduce((n, c) => n + c.length, 0);
  const pathLen = paths.thread ? 3000 : 0;

  return (
    <section ref={box} className={`lineage size-${mode}${mode !== 'strip' ? ' expanded' : ''}${answerItem ? ' asking' : ''}${popped ? ' popped' : ''}`} aria-label="Lineage of the focused item"
      style={mode === 'tall' ? { height: tallH } : undefined}>
      {mode !== 'full' && (
        <div className="lineage-resize" role="separator" aria-orientation="horizontal" tabIndex={0}
          aria-label="Resize the trace. Up and Down arrows change its height; Home returns it to a strip."
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={mode === 'strip' ? 0 : Math.round((tallH / Math.max(1, workH())) * 100)}
          onPointerDown={startDrag} onKeyDown={keyResize} onDoubleClick={toggleTall} />
      )}
      <div id="lineage-live" className="sr-only" aria-live="polite">
        {loading ? `Tracing ${focusId}` : error ? `Could not trace ${focusId}. ${error}` : `${focusId} traced: ${total} linked items. ${buckets.source.length} source sentences.`}
      </div>
      <div className="lineage-head">
        <span className="eyebrow">Trace</span>
        <span className="id" style={{ color: 'var(--teal)' }}>{focusId}</span>
        <span className="focus-t" title={focusItem?.title ?? seed?.title}>{focusItem?.title ?? seed?.title}</span>
        {error && <span className="small" style={{ color: 'var(--red)' }}>{error}</span>}
        {popped ? (
          <Button ref={backRef} size="sm" icon="minimize" kbd="Esc" onClick={() => setPopped(false)}>Back to the question</Button>
        ) : (
          <>
            {answerItem && <Button ref={popRef} size="sm" icon="maximize" onClick={() => setPopped(true)} title="Show the flow chart on its own, full screen. What you typed is kept.">Pop out flow chart</Button>}
            <Button size="sm" variant="ghost" icon={mode === 'strip' ? 'growUp' : 'shrinkDown'} kbd="X" onClick={toggleTall} aria-pressed={mode !== 'strip'}
              aria-label={mode === 'strip' ? 'Expand the trace to show every card' : 'Collapse the trace to a strip'}>{mode === 'strip' ? 'Expand' : 'Collapse'}</Button>
            <Button size="sm" variant="ghost" icon={mode === 'full' ? 'minimize' : 'maximize'} onClick={toggleFull} aria-pressed={mode === 'full'}
              aria-label={mode === 'full' ? 'Exit full screen' : 'Full screen trace'} title={mode === 'full' ? 'Leave full screen (Esc or Shift X)' : 'Full screen (Shift X)'}>{mode === 'full' ? 'Exit full screen' : 'Full screen'}</Button>
          </>
        )}
        {!popped && ((focusItem?.kind ?? seed?.kind) === 'sentence' || REMOVABLE.has(focusItem?.kind ?? seed?.kind ?? '')) && (
          <Button size="sm" variant="ghost" icon="question" iconOnly={!!answerItem} aria-label="Ask about this" title="Ask Forge about this item (Q)"
            onClick={() => { if (mode === 'full') setSize({ mode: 'tall' }); /* the chat would open behind it */ askAboutTrace(); }}>Ask about this</Button>
        )}
        {REMOVABLE.has(focusItem?.kind ?? seed?.kind ?? '') && (
          <RemoveButton ids={focusId} iconOnly={false} label="Remove" aria-label={`Remove ${focusId}`} title={`Remove ${focusId}, with a preview of what depends on it`} />
        )}
        <Button size="sm" variant="ghost" icon="close" kbd={mode === 'full' ? undefined : 'Esc'} onClick={() => useTrace.getState().clear()} aria-label="Close the trace">Close</Button>
      </div>
      <div className="lineage-ask"><div className="lineage-body">
      {answerItem && key && <div className="lineage-form" hidden={popped}><TraceAnswer projectKey={key} id={answerItem.id} onOpenInStage={() => go(answerItem, { leave: true })} onClose={() => setAnswering(null)} /></div>}
      <div className="lineage-cols" ref={cols} aria-busy={loading}
        style={{ gridTemplateColumns: LINEAGE_COLUMNS.map((c) => (buckets[c.key].length || (c.key === 'source' && noSource) || loading ? 'minmax(128px, 1.5fr)' : 'minmax(88px, 0.8fr)')).join(' ') }}>
        <svg className="lineage-svg" width={paths.w || '100%'} height={paths.h || '100%'} aria-hidden="true">
          {paths.branches.map((d, i) => <path key={i} className="branch" d={d} />)}
          {paths.thread && <path key={`${focusId}-${paths.thread.length}`} className="thread" d={paths.thread} style={{ ['--len' as string]: pathLen }} />}
        </svg>
        {LINEAGE_COLUMNS.map((c) => {
          const items = buckets[c.key];
          return (
            <div key={c.key} className={`lineage-col ${items.length ? '' : 'empty'}`} role="list" aria-label={c.label}>
              <span className="eyebrow" title={c.label}>{SHORT[c.key] ?? c.label}</span>
              {c.key === 'source' && noSource && (
                <div className="chip amber" role="listitem"><span className="cid">Assumption</span><span className="ct">Not stated in the source</span></div>
              )}
              {loading && !items.length && <div className="chip" aria-hidden="true"><span className="sk" style={{ width: '60%' }} /><span className="sk" style={{ width: '90%', marginTop: 4 }} /></div>}
              {items.map((i) => {
                const isFocus = i.id === focusId || (i.kind === 'sentence' && i.id === focusSentence);
                const tone = statusTone(i);
                // Server sentence detail is "S-24, <document>, <section>"; a result's title starts with its test id.
                const label = i.kind === 'sentence' ? (i.detail?.split(',')[0] ?? i.id) : i.kind === 'result' ? (i.title.split(' ')[0] || i.id) : i.id;
                const status = i.kind === 'sentence' || !i.status || /^(approved|draft)$/i.test(i.status) ? undefined : i.status;
                // A requirements-table row shows its requirement text, with the row id (BR-001) as a small tag.
                const row = i.kind === 'sentence' ? rowText(sentenceById.get(i.id) ?? { text: i.title }) : undefined;
                const doc = i.kind === 'sentence' ? i.detail?.split(',')[1]?.trim() : undefined;
                return (
                  <button key={i.id} type="button" role="listitem" data-move-id={i.id} data-move-title={i.title} className={`chip ${isFocus ? 'focus' : ''} ${tone}`}
                    onClick={() => go(i)} title={doc ? `${i.title} (${doc})` : i.title}
                    aria-label={`${c.label} ${label}: ${i.title}${i.status ? `, ${i.status}` : ''}. ${i.kind === 'sentence' ? 'Show in the source panel.' : i.kind === 'question' ? 'Answer it here.' : `Open in ${STAGES.find((s) => s.id === stageOfKind(i.kind))?.label ?? 'its stage'}.`}`}>
                    <span className="cid"><b>{label}</b>{row?.ref && <span className="cst">{row.ref}</span>}{status && <span className="cst">{status}</span>}</span>
                    <span className="ct">{row ? row.text : i.title}</span>
                  </button>
                );
              })}
              {!loading && !items.length && !(c.key === 'source' && noSource) && (
                <span className="none" title={NEXT_STAGE[c.key] ? `Made in ${NEXT_STAGE[c.key]}` : undefined}>{MADE_BY[c.key] && hasRun(MADE_BY[c.key]!.stage) ? MADE_BY[c.key]!.none : NEXT_STAGE[c.key] ? `Not yet: ${NEXT_STAGE[c.key]}` : 'None linked'}</span>
              )}
            </div>
          );
        })}
      </div>
      </div></div>
    </section>
  );
}
