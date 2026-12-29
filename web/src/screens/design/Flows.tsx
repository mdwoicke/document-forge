// Design > Flows: one flow at a time, chosen from a list. Each flow is drawn in lanes inside the diagram viewer (fit,
// zoom, pan, full screen, map), with its pins on the steps, the box to change it above the drawing, the pin trays under
// it and the same steps as a table. The chosen flow is in the address (DesignScreen.tsx).
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as RKeyboardEvent, type ReactNode, type Ref } from 'react';
import type { FlowData, GraphNode } from '@shared/types.ts';
import type { FlowPins } from '@shared/pins.ts';
import { flowMermaid, flowNodeId, idClash } from '@shared/flowmermaid.ts';
import { api, messageOf, MOCK } from '../../api/client.ts';
import { toast } from '../../store/ui.ts';
import { Button, plural } from '../../components/primitives.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Empty, ErrorState } from '../../components/states.tsx';
import { RemoveButton } from '../../components/RemoveDialog.tsx';
import { DiagramViewer, useViewer, type ViewerHandle } from '../../components/viewer/DiagramViewer.tsx';
import { LaneDiagram, type EarlierResult } from '../../components/flow/LaneDiagram.tsx';
import { TraceTarget } from '../../trace/TraceTarget.tsx';
import { NodeFlags, cap1 } from './common.tsx';
import { PinPanel, PinStage, PinTrays, WholeFlowPin, usePinState, usePinsOverview } from './Pins.tsx';
import { emptyFlowPins, pinByStep } from './pins-logic.ts';
import { FlowTalk } from './FlowTalk.tsx';
import { browserSteps, drawingNote, hasPins, savePicture, stateWords, type PictureFormat } from './flow-download.ts';
import '../../styles/screens-design.css';
import '../../styles/pins.css';

type Flow = GraphNode<FlowData>;

// ---------- small marks, also used by the other Design tabs ----------
export function ReqIds({ ids }: { ids: string[] }) {
  if (!ids.length) return <span className="xsmall amber-text">no requirement</span>;
  return <span className="id">{ids.length > 3 ? `${ids.slice(0, 3).join(', ')} +${ids.length - 3}` : ids.join(', ')}</span>;
}
export function ChangeMark({ c }: { c: string }) {
  return <span className={`chg chg-${c}`}>{cap1(c)}</span>;
}

/** Mermaid flowchart text: one subgraph per lane (labelled with its type), NEW and CHANGED written into the label (shared/flowmermaid.ts). */
export function flowToMermaid(f: FlowData): string {
  return flowMermaid(f);
}

// ---------- which drawing ----------
type Drawing = 'lanes' | 'earlier';
const DRAWING_KEY = 'forge.flowDrawing';
const readDrawing = (): Drawing => { try { return sessionStorage.getItem(DRAWING_KEY) === 'earlier' ? 'earlier' : 'lanes'; } catch { return 'lanes'; } };
const keepDrawing = (d: Drawing) => { try { sessionStorage.setItem(DRAWING_KEY, d); } catch { /* private mode */ } };

export function Flows({ flows, reqsOf, projectKey, wanted, onPick }: {
  flows: Flow[]; reqsOf: (flowId: string) => string[]; projectKey: string;
  /** the flow named in the address, if any */
  wanted: string | null; onPick: (flowId: string) => void;
}) {
  const pins = usePinsOverview(projectKey);
  const flow = flows.find((f) => f.id === wanted) ?? flows[0];
  const [drawn, setDrawn] = useState<Drawing>(readDrawing);
  // a change typed but not yet proposed is kept while the person looks at another flow
  const drafts = useRef(new Map<string, string>());

  if (!flow) return <Empty icon="network" title="No flows yet" why="Flows are drawn for every process the requirements change. Re-run the stage to draw them." />;

  const move = (e: RKeyboardEvent<HTMLElement>) => {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if ((!d && e.key !== 'Home' && e.key !== 'End') || e.altKey || e.ctrlKey || e.metaKey) return;
    const all = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button'));
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    e.preventDefault();
    all[e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : (i + d + all.length) % all.length]?.focus();
  };
  return (
    <div className="stack" style={{ gap: 16 }}>
      <nav className="flow-list" aria-label="Flows" onKeyDown={move}>
        {flows.map((f) => (
          <button key={f.id} type="button" className="flow-pick" aria-current={f.id === flow.id ? 'true' : undefined} onClick={() => { if (f.id !== flow.id) onPick(f.id); }}>
            <span className="flow-pick-top"><span className="id">{f.id}</span> {stateWords(f.data.state)} · {plural(f.data.steps.length, 'step')}</span>
            <span className="flow-pick-title">{f.title}</span>
          </button>
        ))}
      </nav>
      <div className="row wrap flow-legend">
        <span className="xsmall muted">Read the diagram:</span>
        <span className="flow-key new">{drawn === 'lanes' ? 'NEW' : '[NEW]'} thick border</span>
        <span className="flow-key changed">{drawn === 'lanes' ? 'CHANGED' : '[CHANGED]'} dashed border</span>
        <span className="flow-key">unchanged, thin border</span>
        <span className="xsmall muted">{drawn === 'lanes'
          ? 'Each column is one party; time runs down. Rounded ends start and finish. Six-sided boxes are decisions. Dotted boxes that say "Error:" are errors.'
          : 'Rounded ends start and finish; diamonds are decisions; slanted boxes are errors.'}</span>
      </div>
      <FlowCard key={flow.id} f={flow} reqIds={reqsOf(flow.id)} projectKey={projectKey} drafts={drafts.current} onDrawn={setDrawn}
        fp={pins.byFlow ? (pins.byFlow.get(flow.id) ?? (flow.data.state === 'future' ? emptyFlowPins(flow.id, flow.title) : undefined)) : undefined}
        pinsErr={pins.err} pinsLoaded={!!pins.byFlow} onRetry={pins.reload} onPins={pins.update} />
    </div>
  );
}

function FlowCard({ f, reqIds, projectKey, drafts, onDrawn, fp, pinsErr, pinsLoaded, onRetry, onPins }: {
  f: Flow; reqIds: string[]; projectKey: string; drafts: Map<string, string>; onDrawn: (d: Drawing) => void;
  fp?: FlowPins; pinsErr?: string; pinsLoaded: boolean; onRetry: () => void; onPins: (fp: FlowPins) => void;
}) {
  const code = useMemo(() => flowToMermaid(f.data), [f.data]);
  const pst = usePinState();
  const pinOf = pinByStep(fp);
  const future = f.data.state === 'future';
  // impact pins belong to future-state flows; a current-state flow the server has nothing for shows none
  const showPins = future || !!fp;
  const byId = new Map(f.data.steps.map((s) => [s.id, s]));
  const nNew = f.data.steps.filter((s) => s.change === 'new').length, nChg = f.data.steps.filter((s) => s.change === 'changed').length;

  // ---------- the drawing: lanes, or the earlier one by choice or because lanes could not be drawn ----------
  const viewer = useRef<ViewerHandle>(null);
  const [choice, setChoice] = useState<Drawing>(readDrawing);
  const [failed, setFailed] = useState<string>();
  const kind: Drawing = choice === 'lanes' && !failed ? 'lanes' : 'earlier';
  useEffect(() => { onDrawn(kind); }, [kind]); // eslint-disable-line react-hooks/exhaustive-deps
  const refit = useRef(false);
  const choose = (d: Drawing) => { if (d === choice) return; refit.current = true; setChoice(d); keepDrawing(d); };
  const landed = useCallback(() => {
    if (!refit.current) return;
    refit.current = false; // the other drawing has another shape: start from its own opening view
    requestAnimationFrame(() => viewer.current?.fit());
  }, []);
  const start = f.data.steps.find((s) => s.kind === 'start') ?? f.data.steps[0];
  // the same order and numbers as the table
  const zoomSteps = useMemo(() => (idClash(f.data.steps) ? undefined : f.data.steps.map((s) => ({ id: flowNodeId(s.id), name: s.label }))), [f.data]);
  const label = `${f.title}: flow diagram. The same steps are listed in the table below${showPins ? ', with their pin numbers' : ''}.`;
  // steps that share a drawn id would be one box in the earlier drawing: no picture then, whichever drawing is chosen
  const clash = useMemo(() => idClash(f.data.steps), [f.data]);
  // how the earlier drawing of this very text went, so the words never say more than is on the screen
  const [earlier, setEarlier] = useState<{ code: string; is: EarlierResult }>();
  const diagram = (onRendered?: (el: HTMLElement) => void) => (clash
    ? <ErrorState title="This flow cannot be drawn" message={`A picture would show the wrong steps, because ${clash}. Every step is in the table below.`} compact />
    : <LaneDiagram flow={f.data} label={label} fallbackCode={code} forceFallback={choice === 'earlier'} onEarlier={(is) => setEarlier({ code, is })}
        onLayout={(_k, reason) => setFailed(reason)} onRendered={(el) => { onRendered?.(el); landed(); }} />
  );

  // ---------- the box to change the flow ----------
  const talkId = useId();
  const [talk, setTalk] = useState(false);
  const [ask, setAsk] = useState(0);
  const changeButton = useRef<HTMLButtonElement>(null);
  const noteWords = clash ? undefined : drawingNote(choice === 'lanes' ? failed : undefined, kind === 'earlier' && earlier?.code === code ? earlier.is : undefined);
  const note = noteWords ? <p className="lane-note small" role="status">{noteWords}</p> : undefined;
  const dock = future || note ? (
    <>
      {note}
      {future && <FlowTalk projectKey={projectKey} flow={f} onAccepted={onRetry} id={talkId} open={talk} onWaiting={() => setTalk(true)} ask={ask} drafts={drafts} opener={changeButton} />}
    </>
  ) : undefined;

  return (
    <>
      <TraceTarget as="section" id={f.id} kind="flow" title={f.title} assumption={f.assumption} className={`flow-card ${f.assumption ? 'is-assumed' : ''}`} aria-labelledby={`fl-${f.id}`}>
        <div className="flow-head">
          <div>
            <div className="row" style={{ gap: 8 }}><span className="id">{f.id}</span><span className="xsmall muted">{stateWords(f.data.state)}</span><NodeFlags n={f} compact /></div>
            <h3 id={`fl-${f.id}`} style={{ margin: '4px 0' }}>{f.title}</h3>
            <p className="small muted" style={{ margin: 0 }}>{f.data.description}</p>
            {showPins && <div className="pin-head"><WholeFlowPin fp={fp} st={pst} /></div>}
          </div>
          <div className="flow-facts xsmall">
            <span>{plural(f.data.steps.length, 'step')}</span><span>{nNew} new</span><span>{nChg} changed</span>
            <span><ReqIds ids={reqIds} /></span>
            <RemoveButton ids={f.id} />
          </div>
        </div>
        <DiagramViewer ref={viewer} label={`${f.title}: flow diagram`} contentKey={`${kind}:${f.updatedAt}`} steps={zoomSteps}
          anchor={start ? `g.node[data-id="${flowNodeId(start.id)}"], g.node[id*="-flowchart-${flowNodeId(start.id)}-"]` : undefined}
          title={<span className="flow-full-title"><span className="id">{f.id}</span> <span>{f.title}</span>{showPins && <WholeFlowPin fp={fp} st={pst} />}</span>}
          toolbar={(
            <>
              {future && <ChangeButton button={changeButton} open={talk} controls={talkId} onToggle={() => { if (!talk) setAsk((n) => n + 1); setTalk(!talk); }} onFocusBox={() => setAsk((n) => n + 1)} />}
              <DownloadMenu f={f} projectKey={projectKey} code={code} earlier={kind === 'earlier'} fp={showPins ? fp : undefined} />
              {!clash && <DrawingSwitch value={kind} failed={choice === 'lanes' ? failed : undefined} onChange={choose} />}
            </>
          )}
          dock={dock}
          aside={showPins ? <PinTrays fp={fp} st={pst} err={pinsLoaded ? undefined : pinsErr} onRetry={onRetry} /> : undefined}>
          {/* a key per choice: the pins of one drawing are never left standing over the other */}
          {showPins ? <PinStage key={choice} fp={fp} st={pst} flowTitle={f.title}>{diagram}</PinStage> : diagram()}
        </DiagramViewer>
        <details className="flow-steps" open>
          <summary className="small">Steps as a table</summary>
          <table className="table flow-table">
            <caption className="sr-only">Steps of {f.title}</caption>
            <thead><tr><th scope="col">Step</th>{showPins && <th scope="col">Pin</th>}<th scope="col">Lane</th><th scope="col">What happens</th><th scope="col">Change</th><th scope="col">Then</th></tr></thead>
            <tbody>
              {f.data.steps.map((s, i) => (
                <tr key={s.id} data-flow-step={flowNodeId(s.id)} className={s.kind === 'error' ? 'row-error' : undefined}>
                  <td className="num">{i + 1}</td>
                  {showPins && <td className="num">{pinOf.has(s.id) ? <span className={`pin-cell ${fp?.pins.find((p) => p.stepId === s.id)?.amber ? 'amber' : ''}`}>{pinOf.get(s.id)}</span> : <span className="sr-only">none</span>}</td>}
                  <td><span className="small">{s.lane}</span> <span className="xsmall muted">{s.laneType}</span></td>
                  <td><span className="small" data-step-label="">{s.kind === 'decision' ? 'Decision: ' : s.kind === 'error' ? 'Error: ' : s.kind === 'start' ? 'Start: ' : s.kind === 'end' ? 'End: ' : ''}{s.label}</span></td>
                  <td><ChangeMark c={s.change} /></td>
                  <td className="small">{s.next.length ? s.next.map((n) => `${n.label ? `${n.label}: ` : ''}step ${f.data.steps.indexOf(byId.get(n.to)!) + 1}`).join('; ') : <span className="muted">ends</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </TraceTarget>
      {/* outside the card, so a click on the words in the panel is not a click on the flow */}
      {showPins && <PinPanel fp={fp} st={pst} steps={f.data.steps} projectKey={projectKey} flowId={f.id} onChanged={onPins} />}
    </>
  );
}

// ---------- the viewer's toolbar ----------
/** Opens and closes the box above the drawing. In full screen the box is always in the side panel: the button goes to it. */
function ChangeButton({ button, open, controls, onToggle, onFocusBox }: { button: Ref<HTMLButtonElement>; open: boolean; controls: string; onToggle: () => void; onFocusBox: () => void }) {
  const v = useViewer();
  const on = open || !!v?.full;
  return (
    <Button ref={button} size="sm" icon="sparkle" aria-expanded={on} aria-controls={on ? controls : undefined}
      onClick={() => { if (v?.full) { v.openPanel(); onFocusBox(); } else onToggle(); }}>Change this flow</Button>
  );
}

function DrawingSwitch({ value, failed, onChange }: { value: Drawing; failed?: string; onChange: (d: Drawing) => void }) {
  const why = useId();
  const opts: { id: Drawing; label: string }[] = [{ id: 'lanes', label: 'Lanes' }, { id: 'earlier', label: 'Earlier drawing' }];
  const reason = failed ? `Lanes could not be drawn for this flow (${failed}).` : undefined;
  const move = (e: RKeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    if (reason) return;
    const next: Drawing = value === 'lanes' ? 'earlier' : 'lanes';
    onChange(next);
    e.currentTarget.querySelector<HTMLElement>(`[data-drawing="${next}"]`)?.focus();
  };
  return (
    <div className="segmented flow-switch" role="radiogroup" aria-label="Drawing" onKeyDown={move}>
      {opts.map((o) => {
        const off = o.id === 'lanes' && !!reason;
        return (
          <button key={o.id} type="button" role="radio" data-drawing={o.id} aria-checked={o.id === value} tabIndex={o.id === value ? 0 : -1}
            disabled={off} title={off ? reason : undefined} aria-describedby={off ? why : undefined} onClick={() => onChange(o.id)}>{o.label}</button>
        );
      })}
      {reason && <span id={why} className="sr-only">{reason}</span>}
    </div>
  );
}

function DownloadMenu({ f, projectKey, code, earlier, fp }: { f: Flow; projectKey: string; code: string; earlier: boolean; fp?: FlowPins }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pins, setPins] = useState(true);
  const host = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const pinNote = useId();
  const pinned = hasPins(fp);

  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (!host.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); button.current?.focus(); } };
    document.addEventListener('mousedown', off); document.addEventListener('keydown', esc, true);
    host.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus();
    return () => { document.removeEventListener('mousedown', off); document.removeEventListener('keydown', esc, true); };
  }, [open]);

  const close = () => { setOpen(false); button.current?.focus(); };
  const picture = async (format: PictureFormat) => {
    close();
    if (busy) return;
    setBusy(true);
    try {
      const name = await savePicture({ projectKey, flow: f, format, earlier, code, pins: pins ? fp : undefined }, await browserSteps());
      toast(`Downloaded ${name}`, 'green');
    } catch (e) { toast(messageOf(e), 'red'); } finally { setBusy(false); }
  };
  const drawio = (withPins: boolean) => {
    close();
    if (MOCK) { toast('The draw.io file is made by the server. This demo runs without one, so nothing was downloaded.', 'neutral'); return; }
    const a = document.createElement('a');
    const url = api.documents.exportUrl(projectKey, 'process-flows', 'drawio');
    a.href = withPins ? `${url}${url.includes('?') ? '&' : '?'}pins=1` : url;
    a.download = ''; document.body.appendChild(a); a.click(); a.remove();
  };
  const keys = (e: RKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Tab') { setOpen(false); return; }
    const d = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!d && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const all = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]'));
    const i = all.indexOf(document.activeElement as HTMLElement);
    all[e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : (i + d + all.length) % all.length]?.focus();
  };
  const item = (words: ReactNode, sub: string, run: () => void) => (
    <button type="button" role="menuitem" tabIndex={-1} onClick={run}>{words}<span className="xsmall muted">{sub}</span></button>
  );
  return (
    <div className="flow-menu-host" ref={host}>
      <Button ref={button} size="sm" icon="file" aria-haspopup="menu" aria-expanded={open} aria-busy={busy} onClick={() => setOpen((v) => !v)}>
        {busy ? 'Making the picture…' : 'Download'} <Icon name="chevronDown" size={12} />
      </Button>
      {open && (
        <div className="flow-menu" role="menu" aria-label="Download" onKeyDown={keys}>
          {item('SVG picture (this flow)', 'Sharp at any size, for slides and documents', () => void picture('svg'))}
          {item('PNG picture (this flow)', 'An image that opens anywhere', () => void picture('png'))}
          {pinned && (
            <button type="button" role="menuitemcheckbox" tabIndex={-1} aria-checked={pins && !earlier} aria-disabled={earlier || undefined} aria-describedby={earlier ? pinNote : undefined}
              onClick={() => { if (!earlier) setPins((v) => !v); }}>
              <span className="flow-menu-tick"><span className="flow-tick" aria-hidden="true">{pins && !earlier && <Icon name="check" size={12} />}</span>Include pins in the picture</span>
              <span id={pinNote} className="xsmall muted">{earlier ? 'Pins are not drawn on the earlier drawing' : 'Pin numbers only, not what is on them'}</span>
            </button>
          )}
          <div className="flow-menu-line" role="separator" />
          {item('draw.io file (all flows)', 'Every flow as an editable diagram', () => drawio(false))}
          {item('draw.io file with pins (all flows)', 'The same, with the pins and their items', () => drawio(true))}
        </div>
      )}
    </div>
  );
}
