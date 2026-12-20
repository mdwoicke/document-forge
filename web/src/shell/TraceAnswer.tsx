// Answer a question from inside the trace panel: the same actions as the question card on the Quality
// gate (save an answer, accept as a working assumption, change an answer, send to another role), so a
// person who lands on an open question while tracing does not have to leave the trace to close it.
import { useEffect, useState } from 'react';
import type { GraphNode, QuestionData } from '@shared/types.ts';
import { api, messageOf } from '../api/client.ts';
import { Button, Tag } from '../components/primitives.tsx';
import { can, useRole, whyNot } from '../store/session.ts';
import { toast } from '../store/ui.ts';
import { useTrace } from '../store/trace.ts';
import { useRemoval } from '../store/removal.ts';
import { useProject } from '../store/project.ts';
import { AssumptionChoices } from '../components/AssumptionChoices.tsx';
import { addChoice } from '../lib/assumption.ts';
import { DraftSuggestion } from '../components/DraftSuggestion.tsx';

type Q = GraphNode<QuestionData & { acceptedAsAssumption?: boolean }>;
const ACCEPTED = /^Accepted as (a working |an )?assumption/i;

/** What the panel calls the question's state. */
export function answerState(q: Pick<Q, 'assumption' | 'data'>): 'open' | 'assumed' | 'answered' {
  const a = q.data.answer?.trim();
  if (!a) return 'open';
  return q.assumption || q.data.acceptedAsAssumption || ACCEPTED.test(a) ? 'assumed' : 'answered';
}
/** True when the question was accepted as an assumption without saying what is assumed. */
export function noValueStated(q: Pick<Q, 'assumption' | 'data'>): boolean {
  if (answerState(q) !== 'assumed') return false;
  const m = /^Accepted as (?:a working |an )?assumption[^;.]*(?:;\s*still to be confirmed(?: with the [^.]*)?)?\.?\s*(.*)$/is.exec((q.data.answer ?? '').trim());
  return !!m && !m[1].replace(/^assumed:\s*/i, '').trim();
}
const roleOf = (q: Q) => q.derived?.addressedToNow ?? q.data.readdressedTo ?? q.data.addressedTo ?? 'named role';

export function TraceAnswer({ projectKey, id, onOpenInStage, onClose }: { projectKey: string; id: string; onOpenInStage: () => void; onClose?: () => void }) {
  const role = useRole();
  const reason = can.decide(role) ? undefined : whyNot.answer(role);
  const [q, setQ] = useState<Q | undefined>();
  const [err, setErr] = useState<string | undefined>();
  const [text, setText] = useState('');
  const [editing, setEditing] = useState(false);
  const [newRole, setNewRole] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    setQ(undefined); setErr(undefined); setText(''); setEditing(false); setNewRole(undefined);
    api.graph.node<QuestionData>(projectKey, id).then((n) => { if (live) setQ(n as Q); }).catch((e) => { if (live) setErr(messageOf(e)); });
    return () => { live = false; };
  }, [projectKey, id]);

  /** After a save: show the new state here, redraw the trace, and reload the page and counts underneath. */
  const saved = (n: Q, message: string, tone: 'green' | 'neutral') => {
    setQ((cur) => ({ ...(cur as Q), ...n, derived: n.derived ?? cur?.derived }));
    setText(''); setEditing(false); setNewRole(undefined);
    toast(message, tone);
    useTrace.getState().invalidate();
    useRemoval.getState().changed([id]);
    void useProject.getState().refreshStages();
  };
  const run = async (fn: () => Promise<void>) => { setBusy(true); try { await fn(); } catch (e) { toast(messageOf(e), 'red'); } finally { setBusy(false); } };
  const save = () => run(async () => saved(await api.graph.answer(projectKey, id, { answer: text.trim() }) as Q, `Answer to ${id} saved.`, 'green'));
  const accept = () => run(async () => {
    const n = await api.graph.acceptQuestion(projectKey, id, `Assumed: ${text.trim().replace(/^assumed:\s*/i, '')}`) as Q;
    saved(n, `${id} is accepted as a working assumption. Its requirements stay amber until the ${roleOf(n)} confirms.`, 'neutral');
  });
  const approve = (suggestion: string) => run(async () => {
    const n = await api.graph.acceptQuestion(projectKey, id, `Assumed: ${suggestion.trim()}`) as Q;
    saved(n, `${id} is accepted on the suggested assumption. Its requirements stay amber until the ${roleOf(n)} confirms.`, 'neutral');
  });
  const readdress = () => run(async () => saved(await api.graph.readdressQuestion(projectKey, id, (newRole ?? '').trim()) as Q, `${id} now goes to the ${(newRole ?? '').trim()}.`, 'green'));

  if (err) return <div className="lineage-answer" role="group" aria-label={`Answer ${id}`}><p className="small" style={{ color: 'var(--red)', margin: 0 }}>Could not load {id}. {err}</p></div>;
  if (!q) return <div className="lineage-answer" aria-busy="true"><span className="sk" style={{ width: '40%' }} /></div>;

  const state = answerState(q);
  const noValue = noValueStated(q);
  const form = state === 'open' || editing || noValue;
  const by = q.derived?.answeredByName ?? (q.data.answeredBy === 'source-documents' ? 'From the source documents' : /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(q.data.answeredBy ?? '') ? 'A team member' : q.data.answeredBy ?? 'Answered');
  return (
    <div className="lineage-answer" role="group" aria-label={`Answer ${id}`} data-no-trace>
      <div className="la-head">
        <span className="id">{id}</span>
        {state === 'open' && (q.data.blocking ? <Tag tone="amber">blocking, needs an answer</Tag> : <Tag>needs an answer</Tag>)}
        {state === 'assumed' && <Tag tone="amber">{noValue ? 'accepted as an assumption, nothing stated' : 'accepted as an assumption'}</Tag>}
        {state === 'answered' && <Tag tone="green">answered</Tag>}
        <span className="small muted">For the {roleOf(q)}</span>
        <span className="spacer" />
        {newRole === undefined && <Button size="sm" variant="ghost" onClick={() => setNewRole('')} disabledReason={reason}>Send to another role</Button>}
        <Button size="sm" variant="ghost" onClick={onOpenInStage}>Open in Quality gate</Button>
        {onClose && <Button size="sm" variant="ghost" icon="close" iconOnly onClick={onClose} aria-label={`Hide the answer form for ${id}`} title="Hide this form" />}
      </div>
      <p className="la-q">{q.data.question}</p>
      {q.data.why && <p className="small muted" style={{ margin: 0 }}>{q.data.why}</p>}
      {newRole !== undefined && (
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <input className="input" style={{ minWidth: 240, flex: 1 }} value={newRole} onChange={(e) => setNewRole(e.target.value)} aria-label={`Role to send ${id} to`} placeholder="Role, for example Executive Sponsor (a role, not a person's name)" autoFocus />
          <Button size="sm" variant="primary" disabled={busy || !newRole.trim()} onClick={readdress}>Send to this role</Button>
          <Button size="sm" onClick={() => setNewRole(undefined)}>Cancel</Button>
        </div>
      )}
      {!form && (
        <div className="q-answered">
          <p className="small" style={{ margin: 0 }}><b>{by}:</b> {q.data.answer}</p>
          <div className="row" style={{ marginTop: 6 }}>
            <span className="spacer" />
            <Button size="sm" onClick={() => { setText(state === 'answered' ? q.data.answer ?? '' : ''); setEditing(true); }} disabledReason={reason}>{state === 'assumed' ? 'Replace with the real answer' : 'Change the answer'}</Button>
          </div>
        </div>
      )}
      {form && (
        <div className="q-answer">
          <label className="sr-only" htmlFor={`trace-ans-${id}`}>Answer to {id}</label>
          <textarea id={`trace-ans-${id}`} className="textarea" rows={3} value={text} onChange={(e) => setText(e.target.value)} disabled={!!reason}
            placeholder={reason ?? (noValue ? `Say what the team assumes (for example "5% of records"), or give the ${roleOf(q)}'s answer` : `Answer for the ${roleOf(q)}, paste their reply, or write what the team will assume`)} />
          {(state === 'open' || noValue) && <DraftSuggestion projectKey={projectKey} id={id} disabledReason={reason} onApprove={approve} onEdit={(t) => setText(t)} />}
          {!reason && <AssumptionChoices projectKey={projectKey} id={id} question={q.data.question} nothingStated={noValue} onUse={(c) => setText((t) => addChoice(t, c))} />}
          <div className="row">
            <span className="small muted">Saving updates every screen, document and count that waits on this question.</span>
            <span className="spacer" />
            {editing && <Button size="sm" onClick={() => { setEditing(false); setText(''); }}>Cancel</Button>}
            {(state === 'open' || noValue) && (
              <Button size="sm" onClick={accept} disabled={busy || !text.trim()} disabledReason={reason ?? (text.trim() ? undefined : 'Write what the team will assume first, for example "5% of records".')}
                title={`Go ahead on a working assumption: the text above is recorded as what is assumed. The question stays on record for the ${roleOf(q)} to confirm.`}>{noValue ? 'Record what is assumed' : 'Accept as assumption'}</Button>
            )}
            <Button size="sm" variant="primary" onClick={save} disabled={busy || !text.trim()} disabledReason={reason}>Save answer</Button>
          </div>
        </div>
      )}
    </div>
  );
}
