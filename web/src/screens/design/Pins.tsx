// Impact pins on a future-state flow: a numbered pin on each step that has work, a gap or a question hanging off it,
// the whole-flow pin (0) for items no one step clearly owns, four trays under the diagram, and a panel per pin where
// an author, reviewer or admin can move an item. Placements are suggestions or a person's choice; the screen says which.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { FlowStep } from '@shared/types.ts';
import type { FlowPin, FlowPins, PinItem, PinTray } from '@shared/pins.ts';
import { api, messageOf } from '../../api/client.ts';
import { can, useRole } from '../../store/session.ts';
import { toast } from '../../store/ui.ts';
import { useTrace } from '../../store/trace.ts';
import { Button, plural } from '../../components/primitives.tsx';
import { Drawer } from '../../components/Dialog.tsx';
import { useViewer } from '../../components/viewer/DiagramViewer.tsx';
import {
  PIN_TRAYS, PIN_TRAY_LABEL, SET_ASIDE, bodyFor, canReset, currentValue, highlight, itemsShowing, kindWord, moveOptions, pinAria,
  pinByStep, placementTag, resetLabel, shapeMatches, toggleTray, trayEntries, visiblePins, WHOLE_FLOW_TITLE, wholeFlowLabel, type PinChoice, type StepRef,
} from './pins-logic.ts';

/** State for one flow card's pins: which trays show, what is chosen, which pin's panel is open. */
export function usePinState() {
  const [trays, setTrays] = useState<Set<PinTray>>(() => new Set(PIN_TRAYS));
  const [choice, setChoice] = useState<PinChoice>(null);
  const [panel, setPanel] = useState<number | null>(null);
  return { trays, setTrays, choice, setChoice, panel, setPanel };
}
export type PinState = ReturnType<typeof usePinState>;

// ---------- pins on the diagram ----------
interface Spot { n: number; left: number; top: number }

/**
 * Wraps the drawn diagram and lays the step pins over it, at the top-right corner of each step's shape. It sits in the
 * viewer's stage, so the pins move with the drawing. Positions are in the drawing's own px, so zoom and pan need no new
 * measure: only a new drawing (first draw, theme re-draw) or a new size does.
 */
export function PinStage({ fp, st, flowTitle, children }: { fp?: FlowPins; st: PinState; flowTitle: string; children: (onRendered: (el: HTMLElement) => void) => ReactNode }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [fig, setFig] = useState<HTMLElement>();
  const [drawn, setDrawn] = useState(0);
  const [spots, setSpots] = useState<Spot[]>([]);
  const onRendered = useCallback((el: HTMLElement) => { setFig(el); setDrawn((d) => d + 1); }, []);
  const pins = fp ? visiblePins(fp, st.trays).filter((p) => p.stepId !== null) : [];
  const pinKey = pins.map((p) => `${p.n}:${p.stepId}`).join('|');

  const measure = useCallback(() => {
    const w = wrap.current;
    if (!w || !fig || !fig.isConnected) { setSpots([]); return; }
    const wr = w.getBoundingClientRect();
    const k = wr.width / (w.offsetWidth || 1) || 1; // how much the viewer has scaled the drawing right now
    const shapes = Array.from(fig.querySelectorAll<SVGGElement>('g.node'));
    const out: Spot[] = [];
    for (const p of pins) {
      const g = shapes.find((s) => shapeMatches(s.getAttribute('data-id'), s.id, p.stepId as string));
      if (!g) continue;
      const r = g.getBoundingClientRect();
      out.push({ n: p.n, left: (r.right - wr.left) / k, top: (r.top - wr.top) / k });
    }
    setSpots(out);
  }, [fig, pinKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => { measure(); }, [measure, drawn]);
  useEffect(() => {
    if (!fig || !wrap.current) return;
    let raf = 0;
    const later = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(measure); };
    const ro = new ResizeObserver(later);
    ro.observe(wrap.current); ro.observe(fig);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
  }, [fig, measure]);

  const hl = highlight(fp, st.choice);
  const byN = new Map(pins.map((p) => [p.n, p]));
  return (
    <div ref={wrap} className="pin-stage">
      {children(onRendered)}
      {spots.length > 0 && (
        <div className="pin-layer" role="group" aria-label={`Pins on ${flowTitle}`}>
          {spots.map((s) => {
            const p = byN.get(s.n);
            if (!p) return null; // the pins changed since the last measure; the next one catches up
            return <PinButton key={p.stepId} pin={p} st={st} lit={hl.pins.has(p.n)} style={{ left: s.left, top: s.top }} />;
          })}
        </div>
      )}
    </div>
  );
}

function PinButton({ pin, st, lit, style, children, className = '', title }: { pin: FlowPin; st: PinState; lit: boolean; style?: CSSProperties; children?: ReactNode; className?: string; title?: string }) {
  return (
    <button type="button" className={`pin ${pin.amber ? 'amber' : ''} ${lit ? 'lit' : ''} ${className}`} style={style} title={title}
      data-pin-n={pin.n} aria-label={pinAria(pin)} aria-pressed={lit} aria-haspopup="dialog"
      onClick={() => { st.setChoice({ pin: pin.n }); st.setPanel(pin.n); }}>
      {children ?? pin.n}
    </button>
  );
}

/** The whole-flow pin (0), shown in the flow's header, and in the viewer's title in full screen. */
export function WholeFlowPin({ fp, st }: { fp?: FlowPins; st: PinState }) {
  const p = fp?.pins.find((x) => x.stepId === null);
  if (!p || !itemsShowing(p, st.trays).length) return null;
  const lit = highlight(fp, st.choice).pins.has(p.n);
  return <PinButton pin={p} st={st} lit={lit} className="pin-whole" title={WHOLE_FLOW_TITLE}>{wholeFlowLabel(p)}</PinButton>;
}

// ---------- trays ----------
/** A pin's button on a flow card. Pin 0 is there twice in full screen: the one that can be seen is in the viewer's title. */
const pinOn = (card: Element | null | undefined, n: number | null) => (card?.querySelector('.dv-full') ?? card)?.querySelector<HTMLElement>(`.pin[data-pin-n="${n}"]`);

/** Like a bookmark: bring the item's pin on the diagram into view and make it pulse once. The viewer pans to it, and
 *  the page scrolls to the viewer. Pin 0 is the whole-flow pin in the flow's header. */
function goToPin(from: HTMLElement, n: number, reveal?: (el: Element) => void) {
  const target = pinOn(from.closest('.flow-card'), n);
  if (!target) return;
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  // the pin is drawn after the choice re-renders; wait a frame so it sits where it will be lit
  requestAnimationFrame(() => {
    const view = target.closest('.dv-view');
    if (view) reveal?.(target);
    if (!target.closest('.dv-full')) (view ?? target).scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
    target.classList.remove('ping');
    void target.offsetWidth;
    target.classList.add('ping');
    window.setTimeout(() => target.classList.remove('ping'), 1800);
  });
}

export function PinTrays({ fp, st, err, onRetry }: { fp?: FlowPins; st: PinState; err?: string; onRetry: () => void }) {
  const viewer = useViewer();
  if (err) return (
    <div className="pin-note small" role="status">
      <span className="muted">Impact pins could not be loaded: {err}</span> <Button size="sm" variant="ghost" onClick={onRetry}>Try again</Button>
    </div>
  );
  if (!fp) return <div className="pin-note xsmall muted" role="status">Loading impact pins…</div>;
  const total = PIN_TRAYS.reduce((a, t) => a + fp.counts[t], 0);
  if (!total && !fp.setAside.length) return <div className="pin-note xsmall muted">Nothing is pinned to this flow yet: no story, question, risk, component or mapping is tied to it.</div>;
  const entries = trayEntries(fp);
  const hl = highlight(fp, st.choice);
  const pick = (id: string, n: number, from: HTMLElement) => {
    const off = !!st.choice && 'item' in st.choice && st.choice.item === id;
    st.setChoice(off ? null : { item: id });
    if (!off) goToPin(from, n, viewer?.reveal);
  };
  return (
    <div className="pin-trays-wrap">
      <div className="row wrap pin-filters" role="group" aria-label="Show trays">
        <span className="xsmall muted">Show:</span>
        {PIN_TRAYS.map((t) => (
          <button key={t} type="button" className={`pin-chip ${st.trays.has(t) ? 'on' : ''}`} aria-pressed={st.trays.has(t)}
            onClick={() => st.setTrays((s) => toggleTray(s, t))}>
            {PIN_TRAY_LABEL[t]} <span className="pin-count">{fp.counts[t]}</span>
          </button>
        ))}
        <span className="xsmall muted pin-summary">
          {plural(fp.placed, 'item')} on a step, {fp.unplaced} on the whole flow{fp.byPerson ? `, ${fp.byPerson} placed by a person` : ''}. Placements on steps are suggestions until a person places them.
        </span>
        {st.choice && <Button size="sm" variant="ghost" onClick={() => st.setChoice(null)}>Clear the choice</Button>}
      </div>
      <div className="pin-trays">
        {PIN_TRAYS.filter((t) => st.trays.has(t)).map((t) => (
          <section key={t} className="pin-tray" aria-labelledby={`tray-${fp.flowId}-${t}`}>
            <h4 id={`tray-${fp.flowId}-${t}`}>{PIN_TRAY_LABEL[t]} <span className="pin-count">{entries[t].length}</span></h4>
            {entries[t].length === 0 ? <p className="xsmall muted">Nothing here.</p> : (
              <ul>
                {entries[t].map(({ n, item }) => (
                  <li key={`${n}-${item.id}`}>
                    <button type="button" className={`pin-item ${hl.items.has(item.id) ? 'lit' : ''} ${item.noSource ? 'amber' : ''}`} aria-pressed={hl.items.has(item.id)}
                      onClick={(e) => pick(item.id, n, e.currentTarget)} aria-label={`Pin ${n}, ${item.id}: ${item.title}${item.noSource ? '. No source sentence behind this' : ''}`}>
                      <span className={`pin-dot ${item.noSource ? 'amber' : ''}`} aria-hidden="true">{n}</span>
                      <span className="id">{item.id}</span>
                      <span className="pin-item-title">{item.title}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
      {fp.setAside.length > 0 && (
        <details className="pin-aside">
          <summary className="small">Set aside ({fp.setAside.length})</summary>
          <p className="xsmall muted">A person said these are not about this flow, so they carry no pin.</p>
          <ul>
            {fp.setAside.map((i) => <li key={i.id} className="small"><span className="id">{i.id}</span> {i.title} <span className="xsmall muted">· {placementTag(i).label}</span></li>)}
          </ul>
        </details>
      )}
    </div>
  );
}

// ---------- the pin panel ----------
export function PinPanel({ fp, st, steps, projectKey, flowId, onChanged }: {
  fp?: FlowPins; st: PinState; steps: FlowStep[]; projectKey: string; flowId: string; onChanged: (fp: FlowPins) => void;
}) {
  const pin = st.panel === null ? undefined : fp?.pins.find((p) => p.n === st.panel);
  const lastPin = useRef<number | null>(null);
  if (st.panel !== null) lastPin.current = st.panel;
  const close = () => st.setPanel(null);

  // when the pin that opened the panel is gone (its last item moved), put focus somewhere sensible
  const wasOpen = useRef(false);
  useEffect(() => {
    if (st.panel !== null) { wasOpen.current = true; return; }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    const n = lastPin.current;
    const raf = requestAnimationFrame(() => {
      const a = document.activeElement;
      if (a && a !== document.body && a.isConnected) return;
      const card = document.getElementById(`fl-${flowId}`)?.closest('.flow-card');
      const target = pinOn(card, n) ?? pinOn(card, 0) ?? card?.querySelector<HTMLElement>('.dv-full > .dv-view') ?? document.getElementById(`fl-${flowId}`);
      if (target) { if (!target.hasAttribute('tabindex') && target.tagName === 'H3') target.tabIndex = -1; target.focus(); }
    });
    return () => cancelAnimationFrame(raf);
  }, [st.panel, flowId]);

  // the pin vanished under an open panel (its last item moved away): close it
  useEffect(() => { if (st.panel !== null && fp && !pin) st.setPanel(null); }, [st.panel, fp, pin]); // eslint-disable-line react-hooks/exhaustive-deps

  const title = !pin ? 'Pin' : pin.stepId === null ? `Pin 0: the whole flow` : `Pin ${pin.n}: ${pin.stepLabel}`;
  return (
    <Drawer open={!!pin} onClose={close} title={title}>
      {pin && <PinPanelBody pin={pin} pinOf={pinByStep(fp)} st={st} steps={steps} projectKey={projectKey} flowId={flowId} onChanged={onChanged} close={close} />}
    </Drawer>
  );
}

function PinPanelBody({ pin, pinOf, st, steps, projectKey, flowId, onChanged, close }: { pin: FlowPin; pinOf: ReadonlyMap<string, number>; st: PinState; steps: FlowStep[]; projectKey: string; flowId: string; onChanged: (fp: FlowPins) => void; close: () => void }) {
  const role = useRole();
  const mayChange = can.decide(role);
  const [busy, setBusy] = useState<string>();
  const refs: StepRef[] = steps.map((s) => ({ id: s.id, label: s.label }));
  const options = moveOptions(refs, pinOf);
  const where = pin.stepId; // null for the whole flow

  const run = async (item: PinItem, act: () => Promise<FlowPins>, done: string) => {
    setBusy(item.id);
    try { onChanged(await act()); toast(done, 'green'); }
    catch (e) { toast(messageOf(e), 'red'); }
    finally {
      setBusy(undefined);
      // the moved item's card leaves this pin, taking focus with it: keep focus inside the panel
      requestAnimationFrame(() => { const a = document.activeElement; if (!a || a === document.body || !a.isConnected) document.querySelector<HTMLElement>('.drawer[role="dialog"]')?.focus(); });
    }
  };
  const move = (item: PinItem, value: string) => {
    const step = refs.findIndex((s) => bodyFor(value).stepId === s.id);
    const label = value === SET_ASIDE ? 'set aside as not about this flow' : step >= 0 ? `moved to step ${step + 1}` : 'moved to the whole flow';
    void run(item, () => api.pins.place(projectKey, flowId, item.id, bodyFor(value)), `${item.id} ${label}.`);
  };
  const reset = (item: PinItem) => void run(item, () => api.pins.reset(projectKey, flowId, item.id), `${item.id} is back where it was suggested.`);
  const open = (item: PinItem) => { close(); void useTrace.getState().select(item.id, { kind: item.kind, title: item.title, assumption: item.noSource }, { open: true }); };

  return (
    <div className="stack pin-panel" style={{ gap: 16 }}>
      <p className="small muted" style={{ margin: 0 }}>
        {pin.stepId === null
          ? 'These items concern this flow, but no one step was a clear match. A person can place them on a step.'
          : <>Items that may touch this step{pin.lane ? <> in the {pin.lane} lane</> : null}. Each one says why it sits here.</>}
      </p>
      {PIN_TRAYS.filter((t) => pin.items.some((i) => i.tray === t)).map((t) => (
        <section key={t} className="stack" style={{ gap: 8 }} aria-label={`${PIN_TRAY_LABEL[t]} items`}>
          <h3 className="pin-panel-tray">{PIN_TRAY_LABEL[t]} <span className="pin-count">{pin.items.filter((i) => i.tray === t).length}</span></h3>
          {pin.items.filter((i) => i.tray === t).map((item) => {
            const tag = placementTag(item);
            const lit = st.choice && 'item' in st.choice && st.choice.item === item.id;
            return (
              <article key={item.id} className={`pin-card ${item.noSource ? 'amber' : ''} ${lit ? 'lit' : ''}`}>
                <div className="row wrap" style={{ gap: 6 }}>
                  <span className="id">{item.id}</span>
                  <span className="xsmall muted">{kindWord(item.kind)}</span>
                  <span className={`tag pin-tag ${tag.tone}`}>{tag.label}</span>
                  {item.kind === 'question' && item.open && <span className="tag amber">Open</span>}
                  {item.kind === 'question' && item.blocking && <span className="tag red">Blocking</span>}
                  <span className="spacer" />
                  <Button size="sm" variant="ghost" onClick={() => open(item)} aria-label={`Trace ${item.id}`}>Trace</Button>
                </div>
                <h4 className="pin-card-title">{item.title}</h4>
                {item.detail && <p className="small" style={{ margin: 0 }}>{item.detail}</p>}
                {item.noSource && <p className="xsmall amber-text pin-nosource" style={{ margin: 0 }}>No source sentence behind this</p>}
                <p className="xsmall muted" style={{ margin: 0 }}><span className="pin-why-label">Why here: </span>{item.why}</p>
                {item.reqIds.length > 0 && <p className="xsmall" style={{ margin: 0 }}><span className="muted">Requirements: </span><span className="id">{item.reqIds.join(', ')}</span></p>}
                {mayChange && (
                  <div className="row wrap pin-move" style={{ gap: 8 }}>
                    <label className="xsmall muted" htmlFor={`mv-${flowId}-${item.id}`}>Move to</label>
                    <select id={`mv-${flowId}-${item.id}`} className="select pin-select" value={currentValue(where)} disabled={busy === item.id}
                      onChange={(e) => move(item, e.target.value)}>
                      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                    {canReset(item) && <Button size="sm" variant="ghost" disabled={busy === item.id} onClick={() => reset(item)}>{resetLabel(item, refs)}</Button>}
                  </div>
                )}
              </article>
            );
          })}
        </section>
      ))}
      {!mayChange && <p className="xsmall muted" style={{ margin: 0 }}>Your role is {role ?? 'unknown'}. Only a reviewer, author or admin can move an item.</p>}
    </div>
  );
}

// ---------- loading every flow's pins at once ----------
/** One request for every flow's pins; a flow card asks again only for its own flow after a change. */
export function usePinsOverview(projectKey: string) {
  const [byFlow, setByFlow] = useState<Map<string, FlowPins>>();
  const [err, setErr] = useState<string>();
  const load = useCallback(async () => {
    try { setErr(undefined); const ov = await api.pins.overview(projectKey); setByFlow(new Map(ov.flows.map((f) => [f.flowId, f]))); }
    catch (e) { setErr(messageOf(e)); }
  }, [projectKey]);
  useEffect(() => { void load(); }, [load]);
  const update = useCallback((fp: FlowPins) => setByFlow((m) => new Map(m ?? []).set(fp.flowId, fp)), []);
  return { byFlow, err, reload: load, update };
}
