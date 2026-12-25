// "Talk to the diagram", above the drawing of a future-state flow on Design > Flows: type a change in plain words, see it drawn as a
// proposal (added green, removed red and dashed, changed amber), tick the changes to keep, and accept or dismiss.
// Nothing changes until a person accepts; accepting updates the flow everywhere it appears (shared/flowedit.ts).
import { useCallback, useEffect, useId, useRef, useState, type RefObject } from 'react';
import type { FlowData, GraphNode } from '@shared/types.ts';
import { idClash } from '@shared/flowmermaid.ts';
import type { FlowProposal } from '@shared/flowedit.ts';
import { api, messageOf, MOCK, FLOWTALK_OFFLINE } from '../../api/client.ts';
import { can, useRole, whyNot } from '../../store/session.ts';
import { toast } from '../../store/ui.ts';
import { useTrace } from '../../store/trace.ts';
import { useRemoval } from '../../store/removal.ts';
import { Button } from '../../components/primitives.tsx';
import { Mermaid } from '../../components/Mermaid.tsx';
import { DiagramViewer, useViewer } from '../../components/viewer/DiagramViewer.tsx';
import {
  MAX_REQUEST, PLACEHOLDER, STATUS, acceptBody, acceptProblem, acceptToast, allTicked, countsText, currentOpen, documentsText, earlier,
  proposeProblem, readByText, sentenceRef, subsetNote, unreachableText, whenText,
} from './flowtalk-logic.ts';
import '../../styles/flowtalk.css';

export function FlowTalk({ projectKey, flow, onAccepted, id, open, onWaiting, ask, drafts, opener }: {
  projectKey: string; flow: GraphNode<FlowData>; onAccepted?: () => void; id?: string;
  /** folded away when false; in the viewer's full screen it is always open */
  open: boolean;
  /** the flow turned out to have a proposal that waits for a decision */
  onWaiting?: () => void;
  /** goes up each time the person asks for the box: it takes the focus */
  ask: number;
  /** text typed and not yet proposed, by flow, kept while another flow is on show */
  drafts: Map<string, string>;
  /** the button that opens the box: takes the focus when the box is folded away */
  opener?: RefObject<HTMLButtonElement | null>;
}) {
  const role = useRole();
  const canEdit = can.edit(role);
  const why = whyNot.edit(role);
  const [text, setText] = useState(() => drafts.get(flow.id) ?? '');
  useEffect(() => { drafts.set(flow.id, text); }, [drafts, flow.id, text]);
  const [busy, setBusy] = useState<'propose' | 'accept' | 'dismiss'>();
  const [list, setList] = useState<FlowProposal[]>([]);
  const [shown, setShown] = useState<FlowProposal>();
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const [err, setErr] = useState<string>();
  const box = useRef<HTMLTextAreaElement>(null);
  const uid = useId();
  const full = !!useViewer()?.full;
  const isOpen = open || full;
  const waiting = useRef(onWaiting);
  waiting.current = onWaiting;
  const told = useRef(false);

  const show = (p?: FlowProposal) => { setShown(p); setTicked(p ? allTicked(p) : new Set()); };
  const load = useCallback(async () => {
    try {
      const l = await api.flowTalk.list(projectKey, flow.id);
      setList(l);
      if (!told.current && currentOpen(l)) { told.current = true; waiting.current?.(); }
      setShown((cur) => {
        const keep = cur ? l.find((p) => p.id === cur.id) : undefined;
        const next = keep ?? currentOpen(l);
        if (next?.id !== cur?.id) setTicked(next ? allTicked(next) : new Set());
        return next;
      });
    } catch { /* the list is a convenience; the box still works */ }
  }, [projectKey, flow.id]);
  // reload when the flow itself changes (an accept here, or an edit elsewhere), so outdated proposals say so
  useEffect(() => { void load(); }, [load, flow.updatedAt]);

  const grow = () => { const t = box.current; if (t) { t.style.height = 'auto'; t.style.height = `${Math.min(t.scrollHeight, 220)}px`; } };
  useEffect(grow, [text, isOpen]);
  useEffect(() => {
    if (!ask) return;
    const raf = requestAnimationFrame(() => box.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [ask]);

  // Accept, Dismiss and Close leave the page with the proposal, and what is off while it works (the box too) loses the focus:
  // once the page has settled, focus goes to the box. Someone who has moved on in the meantime is left where they are.
  const [settled, setSettled] = useState(0);
  useEffect(() => {
    if (!settled) return;
    const a = document.activeElement;
    if (a && a !== document.body && a.isConnected) return;
    const t = box.current;
    if (t && !t.disabled && t.getClientRects().length) t.focus(); else opener?.current?.focus();
  }, [settled]); // eslint-disable-line react-hooks/exhaustive-deps
  const settle = () => setSettled((n) => n + 1);

  const problem = proposeProblem(text, canEdit, why);
  const propose = async () => {
    if (problem || busy) return;
    setBusy('propose'); setErr(undefined);
    try {
      const p = await api.flowTalk.propose(projectKey, flow.id, text.trim());
      setList((l) => [p, ...l.filter((x) => x.id !== p.id)]);
      show(p);
      setText('');
    } catch (e) { setErr(messageOf(e)); } finally { setBusy(undefined); settle(); }
  };

  const acceptIt = async (p: FlowProposal) => {
    setBusy('accept'); setErr(undefined);
    try {
      const r = await api.flowTalk.accept(projectKey, flow.id, p.id, acceptBody(p, ticked));
      toast(acceptToast(r, p.edits.length), 'green');
      setList((l) => l.map((x) => (x.id === p.id ? r.proposal : x)));
      show(undefined);
      useTrace.getState().invalidate();
      // the Design screen (and anything else listening) reloads the flow; pins are re-read for the new steps
      useRemoval.getState().changed([flow.id]);
      onAccepted?.();
    } catch (e) {
      const m = messageOf(e);
      setErr(m); toast(m, 'red');
      void load();
    } finally { setBusy(undefined); settle(); }
  };

  const dismissIt = async (p: FlowProposal) => {
    setBusy('dismiss'); setErr(undefined);
    try {
      await api.flowTalk.dismiss(projectKey, flow.id, p.id);
      setList((l) => l.map((x) => (x.id === p.id ? { ...x, status: 'dismissed' } : x)));
      show(undefined);
      toast('The proposal is dismissed. The flow is unchanged.', 'neutral');
    } catch (e) { setErr(messageOf(e)); } finally { setBusy(undefined); settle(); }
  };

  if (!isOpen) return null;
  const others = earlier(list, shown?.id);
  return (
    <section id={id} className="ft" aria-labelledby={`${uid}-h`}>
      <h4 id={`${uid}-h`} className="ft-title">Change this flow</h4>
      <p className="xsmall muted ft-lede">Say what should change in plain words. You see the change drawn first; nothing is saved until you accept it.</p>
      <div className="ft-ask">
        <label htmlFor={`${uid}-t`} className="sr-only">The change, in plain words</label>
        <textarea id={`${uid}-t`} ref={box} className="ft-input" rows={1} value={text} maxLength={MAX_REQUEST + 200} placeholder={PLACEHOLDER}
          disabled={!canEdit || busy === 'propose'} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void propose(); } }} />
        <Button variant="primary" icon="sparkle" onClick={() => void propose()} disabledReason={busy === 'propose' ? undefined : problem} disabled={busy === 'propose'}>
          {busy === 'propose' ? 'Reading…' : 'Propose'}
        </Button>
      </div>
      {MOCK && <p className="xsmall muted">{FLOWTALK_OFFLINE}</p>}
      {err && <p className="small ft-err" role="alert">{err}</p>}
      {shown && <ProposalPanel p={shown} ticked={ticked} setTicked={setTicked} busy={busy} canEdit={canEdit} why={why}
        onAccept={() => void acceptIt(shown)} onDismiss={() => void dismissIt(shown)} onClose={() => { show(undefined); settle(); }} />}
      {others.length > 0 && (
        <details className="ft-earlier">
          <summary className="small">Earlier proposals ({others.length})</summary>
          <ul>
            {others.map((p) => (
              <li key={p.id} className="ft-earlier-row">
                <span className={`ft-chip ${STATUS[p.status].tone}`}>{STATUS[p.status].label}</span>
                <q className="small">{p.text}</q>
                <span className="xsmall muted">{countsText(p.counts)} · {p.createdBy}, {whenText(p.createdAt)}</span>
                <Button size="sm" variant="ghost" onClick={() => show(p)}>Show</Button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function ProposalPanel({ p, ticked, setTicked, busy, canEdit, why, onAccept, onDismiss, onClose }: {
  p: FlowProposal; ticked: Set<number>; setTicked: (s: Set<number>) => void; busy?: string; canEdit: boolean; why: string;
  onAccept: () => void; onDismiss: () => void; onClose: () => void;
}) {
  const uid = useId();
  const open = p.status === 'open';
  const blocked = acceptProblem(p, ticked, canEdit, why);
  const note = subsetNote(p, ticked);
  const cut = unreachableText(p);
  // the proposal's picture draws the steps of both versions; steps that share a drawn id would be one box
  const clash = idClash([...new Set([...p.before.steps, ...p.after.steps].map((s) => s.id))].map((id) => ({ id }))) ?? idClash(p.before.steps);
  const toggle = (i: number) => { const s = new Set(ticked); if (s.has(i)) s.delete(i); else s.add(i); setTicked(s); };
  return (
    <div className="ft-panel" role="region" aria-labelledby={`${uid}-h`} data-testid="ft-proposal">
      <div className="ft-panel-head">
        <h5 id={`${uid}-h`}>Proposed change</h5>
        <span className={`ft-chip ${STATUS[p.status].tone}`}>{STATUS[p.status].label}</span>
        <span className="ft-chip quiet">{readByText(p.readBy)}</span>
        <span className="spacer" />
        <Button size="sm" variant="ghost" icon="close" iconOnly aria-label="Close the proposal" onClick={onClose} />
      </div>
      <blockquote className="ft-quote">{p.text}</blockquote>
      {p.edits.length > 0 ? (
        <fieldset className="ft-edits">
          <legend className="small">{open ? 'Changes to make (untick any you do not want)' : 'Changes'}</legend>
          {p.editText.map((line, i) => (
            <label key={i} className="ft-edit">
              <input type="checkbox" checked={ticked.has(i)} disabled={!open || !canEdit} onChange={() => toggle(i)} />
              <span className="small">{line}</span>
            </label>
          ))}
        </fieldset>
      ) : <p className="small">Nothing in the request could be turned into a change to the flow.</p>}
      {p.notUnderstood.length > 0 && (
        <div className="ft-amber" role="note">
          <b className="small">Not understood, so left out</b>
          <ul>{p.notUnderstood.map((t, i) => <li key={i} className="small">{t}</li>)}</ul>
          <span className="xsmall muted">Try “rename X to Y”, “add X after Y in the Z lane”, “move X to the Z lane”, “send X to Y” or “remove X”.</span>
        </div>
      )}
      {p.edits.length > 0 && (
        <>
          <div className="row wrap ft-legend" aria-label="How to read the drawing">
            <span className="small"><b>{countsText(p.counts)}</b></span>
            <span className="ft-key added">Added</span>
            <span className="ft-key removed">Removed</span>
            <span className="ft-key changed">Changed</span>
            <span className="xsmall muted">Dashed arrows are links the change takes away.</span>
          </div>
          {note && <p className="xsmall muted" style={{ margin: 0 }}>{note}</p>}
          <div className="ft-diagram">
            {clash ? <p className="small" style={{ margin: 0 }}>The change cannot be drawn, because {clash}. The changes are listed above.</p> : (
              <DiagramViewer variant="compact" label={`${p.flowTitle} with the proposed change`} contentKey={p.id} title={`${p.flowTitle}: proposed change`}>
                <Mermaid code={p.mermaid} label={`${p.flowTitle} with the proposed change: ${countsText(p.counts)}. The changes are listed above.`} />
              </DiagramViewer>
            )}
          </div>
          {cut && <p className="small ft-warn" role="alert">{cut}</p>}
          <p className="small" style={{ margin: 0 }}>{documentsText(p.documents)}</p>
          {p.support.length > 0 && (
            <div className="ft-support">
              <span className="xsmall muted">Source sentences that use the new wording</span>
              <ul>{p.support.map((s) => <li key={s.sentenceId} className="small"><span className="id">{sentenceRef(s.sentenceId)}</span> {s.text}</li>)}</ul>
            </div>
          )}
        </>
      )}
      {p.status !== 'open' && p.decidedBy && <p className="xsmall muted" style={{ margin: 0 }}>{STATUS[p.status].label} by {p.decidedBy}, {whenText(p.decidedAt ?? '')}.</p>}
      {open && (
        <div className="row ft-actions">
          <Button variant="approve" icon="check" onClick={onAccept} disabledReason={busy === 'accept' ? undefined : blocked} disabled={!!busy}>
            {busy === 'accept' ? 'Accepting…' : ticked.size && ticked.size < p.edits.length ? `Accept ${ticked.size} of ${p.edits.length}` : 'Accept'}
          </Button>
          <Button onClick={onDismiss} disabledReason={canEdit ? undefined : why} disabled={!!busy}>Dismiss</Button>
        </div>
      )}
    </div>
  );
}
