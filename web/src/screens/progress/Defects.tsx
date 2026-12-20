// Failures and defects: the latest failed results (each opens its trace), one-click defect drafts from a
// failure, and the defect list with close and reopen.
import { useEffect, useState } from 'react';
import type { TestResult, TestRunSummary, DefectData } from '@shared/types.ts';
import { api, messageOf, type DefectDraft, type DefectNode } from '../../api/client.ts';
import { can, useRole, whyNot } from '../../store/session.ts';
import { toast } from '../../store/ui.ts';
import { Button, Field, Tag } from '../../components/primitives.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { Empty } from '../../components/states.tsx';
import { TraceTarget } from '../../trace/TraceTarget.tsx';
import { RemoveButton } from '../../components/RemoveDialog.tsx';

export type FailedResult = TestResult & { runLabel: string };
const SEV: DefectData['severity'][] = ['critical', 'high', 'medium', 'low'];
const sevTone = (s: DefectData['severity']) => (s === 'critical' || s === 'high' ? 'red' : s === 'medium' ? 'amber' : undefined);
export const fmtWhen = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** The failed results of the most recent runs, newest first, one per test. */
export async function loadFailures(key: string, runs: TestRunSummary[]): Promise<FailedResult[]> {
  const recent = runs.filter((r) => r.failed > 0).slice(0, 3);
  const details = await Promise.all(recent.map((r) => api.results.run(key, r.id)));
  const seen = new Set<string>(); const out: FailedResult[] = [];
  for (const d of details) for (const r of d.results) {
    if (r.status !== 'failed') continue;
    const k = r.testId ?? r.name; if (seen.has(k)) continue; seen.add(k);
    out.push({ ...r, runLabel: d.run.label });
  }
  return out;
}

export function FailureList({ items, defects, onRaise }: { items: FailedResult[]; defects: DefectNode[]; onRaise: (r: FailedResult) => void }) {
  const role = useRole();
  if (!items.length) return <Empty icon="check" title="No failures in the recent runs" why="The last three runs with results have no failed test. Failures appear here with their message as soon as a run reports one." />;
  return (
    <ul className="fail-list list-plain">
      {items.map((r) => {
        const open = defects.find((d) => d.testId === r.testId && d.data.state === 'open');
        const body = (
          <>
            <div className="row">
              <span className="fail-mark" aria-hidden="true">F</span>
              <span className="id">{r.testId ?? 'no test id'}</span>
              <b className="ellipsis">{r.name.replace(/^TC-\d+\s*/, '')}</b>
              <span className="spacer" />
              {open
                ? <Tag tone={sevTone(open.data.severity) as never}>{open.id} open</Tag>
                : r.testId && <Button size="sm" icon="alert" onClick={() => onRaise(r)} disabledReason={can.decide(role) ? undefined : whyNot.decide(role)}>Raise defect</Button>}
            </div>
            {r.message && <p className="fail-msg">{r.message}</p>}
            <p className="xsmall muted">{r.runLabel}, {fmtWhen(r.ranAt)}</p>
          </>
        );
        return r.testId
          ? <TraceTarget key={r.id} id={r.testId} kind="test" title={r.name} as="li" className="fail-item">{body}</TraceTarget>
          : <li key={r.id} className="fail-item">{body}</li>;
      })}
    </ul>
  );
}

export function DefectList({ projectKey, defects, onChange }: { projectKey: string; defects: DefectNode[]; onChange: () => void }) {
  const role = useRole();
  const [busy, setBusy] = useState<string>();
  const sorted = [...defects].sort((a, b) => Number(b.data.state === 'open') - Number(a.data.state === 'open') || SEV.indexOf(a.data.severity) - SEV.indexOf(b.data.severity));
  const setState = async (d: DefectNode, state: DefectData['state']) => {
    setBusy(d.id);
    try { await api.results.updateDefect(projectKey, d.id, { state }); toast(`${d.id} is ${state === 'open' ? 'open again' : state}.`, 'green'); onChange(); }
    catch (e) { toast(messageOf(e), 'red'); }
    finally { setBusy(undefined); }
  };
  if (!defects.length) return <Empty icon="check" title="No defects raised" why="Raise a defect from a failed result; it is linked to the test and counts against the exit criteria until it is closed." />;
  return (
    <ul className="defect-list list-plain">
      {sorted.map((d) => (
        <TraceTarget key={d.id} id={d.id} kind={'defect' as never} title={d.title} as="li" className={`defect ${d.data.state}`}>
          <div className="row">
            <span className="id">{d.id}</span>
            <Tag tone={sevTone(d.data.severity) as never}>{d.data.severity}</Tag>
            <b className="ellipsis">{d.title}</b>
            <span className="spacer" />
            <span className="xsmall muted">{d.data.state === 'open' ? `open since ${fmtWhen(d.data.openedAt)}` : `${d.data.state} ${d.data.closedAt ? fmtWhen(d.data.closedAt) : ''}`}</span>
            {d.data.state === 'open'
              ? <Button size="sm" onClick={() => void setState(d, 'closed')} disabled={busy === d.id} disabledReason={can.decide(role) ? undefined : whyNot.decide(role)}>Close</Button>
              : <Button size="sm" variant="ghost" onClick={() => void setState(d, 'open')} disabled={busy === d.id} disabledReason={can.decide(role) ? undefined : whyNot.decide(role)}>Reopen</Button>}
            <RemoveButton ids={d.id} />
          </div>
          {d.testId && <p className="xsmall muted">Against {d.testId}. {d.data.description.split('\n')[0]}</p>}
        </TraceTarget>
      ))}
    </ul>
  );
}

/** The prefilled defect draft: edit, then save. */
export function DefectDialog({ projectKey, from, onClose, onSaved }: { projectKey: string; from?: { resultId?: string; testId?: string }; onClose: () => void; onSaved: () => void }) {
  const [draft, setDraft] = useState<DefectDraft>();
  const [err, setErr] = useState<string>();
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setDraft(undefined); setErr(undefined);
    if (!from) return;
    api.results.defectDraft(projectKey, from).then(setDraft, (e) => setErr(messageOf(e)));
  }, [projectKey, from]);
  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const d = await api.results.raiseDefect(projectKey, { testId: draft.testId, resultId: draft.resultId, title: draft.title, severity: draft.severity, description: draft.description });
      toast(`${d.id} raised against ${draft.testId}. It counts against the exit criteria until it is closed.`, 'green');
      onSaved(); onClose();
    } catch (e) { toast(messageOf(e), 'red'); }
    finally { setSaving(false); }
  };
  return (
    <Dialog open={!!from} onClose={onClose} title="Raise a defect" description="Drafted from the failed result. Check the wording, then save."
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" onClick={() => void save()} disabled={!draft || !!draft.openDefect || saving || !draft.title.trim()}>Save defect</Button></>}>
      {err && <p className="err small">{err}</p>}
      {!draft && !err && <p className="muted small">Drafting from the failure...</p>}
      {draft && (
        <div className="stack">
          {draft.openDefect && <p className="callout amber small">{draft.openDefect} is already open for {draft.testId}. Update that defect instead of raising another.</p>}
          <Field label="Title" htmlFor="def-title"><input id="def-title" className="input" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} autoFocus /></Field>
          <Field label="Severity" htmlFor="def-sev" hint="Critical and high defects count against the exit criteria.">
            <select id="def-sev" className="select" value={draft.severity} onChange={(e) => setDraft({ ...draft, severity: e.target.value as DefectData['severity'] })}>
              {SEV.map((s) => <option key={s} value={s}>{s.charAt(0).toUpperCase() + s.slice(1)}</option>)}
            </select>
          </Field>
          <Field label="Description" htmlFor="def-desc"><textarea id="def-desc" className="input" rows={6} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} /></Field>
          <p className="xsmall muted">Linked to {draft.testId}{draft.resultId ? ' and the failed result' : ''}. Only one defect per test can be open at a time.</p>
        </div>
      )}
    </Dialog>
  );
}
