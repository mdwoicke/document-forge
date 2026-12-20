// The one Remove dialog, used by every screen and by the trace panel. It shows the item, what depends on
// it (items with no other support start ticked), warnings for Jira, results and a person's edits, an
// optional reason, and a confirm button that names the counts. After the removal a toast offers Undo,
// which restores the same ids. Mounted once in the shell; opened with requestRemove() from store/removal.ts.
import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, messageOf } from '../api/client.ts';
import { useRemoval, requestRemove } from '../store/removal.ts';
import { useTrace } from '../store/trace.ts';
import { useProject } from '../store/project.ts';
import { can, useRole } from '../store/session.ts';
import { toast } from '../store/ui.ts';
import { Dialog } from './Dialog.tsx';
import { Button, Callout, type ButtonProps } from './primitives.tsx';
import {
  combineImpacts, confirmLabel, dependentReason, flagWarnings, initialTicks, kindWord, planRemoval, removedMessage, restoredMessage, runRemoval, runUndo,
  type CombinedImpact, type RemovalApi,
} from '../lib/removal.ts';

const removalApi: RemovalApi = { removal: api.graph.removal, remove: api.graph.remove, restore: api.graph.restore };

/** After a removal or a restore: the trace, the stage counts and every mounted screen catch up. */
export function afterChange(ids: string[], removedNow: boolean) {
  const t = useTrace.getState();
  if (removedNow && t.focusId && ids.includes(t.focusId)) t.clear();
  else t.invalidate();
  void useProject.getState().refreshStages();
  useRemoval.getState().changed(ids);
}

export function RemoveDialogHost() {
  const req = useRemoval((s) => s.request);
  const { key = '' } = useParams();
  if (!req || !key) return null;
  return <RemoveDialogBody key={req.ids.join(',')} projectKey={key} ids={req.ids} onDone={req.onDone} />;
}

function RemoveDialogBody({ projectKey, ids, onDone }: { projectKey: string; ids: string[]; onDone?: (removed: string[]) => void }) {
  const [impact, setImpact] = useState<CombinedImpact>();
  const [err, setErr] = useState<string>();
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const close = () => useRemoval.getState().close();

  useEffect(() => {
    let live = true;
    Promise.all(ids.map((id) => api.graph.removal(projectKey, id)))
      .then((imps) => { if (!live) return; const c = combineImpacts(imps); setImpact(c); setTicked(initialTicks(c)); })
      .catch((e) => { if (live) setErr(messageOf(e)); });
    return () => { live = false; };
  }, [projectKey, ids]);

  const sole = useMemo(() => impact?.dependents.filter((d) => d.soleSupport) ?? [], [impact]);
  const stay = useMemo(() => impact?.dependents.filter((d) => !d.soleSupport) ?? [], [impact]);
  const warnings = useMemo(() => {
    if (!impact) return [];
    const ticks = impact.dependents.filter((d) => ticked.has(d.id));
    return [...new Set([...impact.items.flatMap(flagWarnings), ...ticks.flatMap(flagWarnings), ...impact.notes.filter((n) => !/stays in the history and can be restored/i.test(n))])];
  }, [impact, ticked]);

  const toggle = (id: string) => setTicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const confirm = async () => {
    if (!impact) return;
    setBusy(true); setErr(undefined);
    try {
      const outcome = await runRemoval(removalApi, projectKey, planRemoval(impact, ticked), reason);
      close();
      afterChange(outcome.removed, true);
      onDone?.(outcome.removed);
      const msg = outcome.failed ? `${removedMessage(outcome.calls.map((c) => c.id), outcome.removed)} ${outcome.failed.id} was not removed: ${messageOf(outcome.failed.error)}` : removedMessage(ids, outcome.removed);
      toast(msg, outcome.failed ? 'red' : 'neutral', {
        label: 'Undo',
        run: () => {
          runUndo(removalApi, projectKey, outcome).then((back) => {
            toast(restoredMessage(ids, back), 'green');
            afterChange(back, false);
            onDone?.([]);
          }, (e) => toast(messageOf(e), 'red'));
        },
      });
    } catch (e) {
      setErr(messageOf(e));
      // part of a bulk removal may have gone through: let the screens catch up
      afterChange([], false);
    } finally { setBusy(false); }
  };

  const single = ids.length === 1;
  const first = impact?.items[0];
  const title = single ? `Remove ${ids[0]}` : `Remove ${ids.length} ${impact ? kindWord(impact.items[0].kind, impact.items[0].id, ids.length) : 'items'}`;
  return (
    <Dialog open onClose={close} wide={!!impact && impact.dependents.length > 0} title={title}
      description="Removing keeps a full record. It stays in the history and can be restored from Governance, Removed items."
      footer={<>
        <Button onClick={close}>Cancel</Button>
        <Button variant="danger" icon="trash" onClick={() => void confirm()} disabled={!impact || busy}>{impact ? confirmLabel(impact.items, ticked.size) : 'Remove'}</Button>
      </>}>
      {err && <Callout tone="red" icon="alert">{err}</Callout>}
      {!impact && !err && <p className="muted small" aria-live="polite">Checking what depends on {single ? ids[0] : 'these items'}…</p>}
      {impact && (
        <>
          <ul className="list-plain rm-items" aria-label={single ? 'Item to remove' : 'Items to remove'}>
            {impact.items.map((i) => (
              <li key={i.id}><span className="id">{i.id}</span><span className="rm-kind">{kindWord(i.kind, i.id)}</span><span className="rm-title">{i.title}</span></li>
            ))}
          </ul>
          {warnings.length > 0 && (
            <Callout tone="amber" icon="alert">
              <ul className="list-plain rm-warn">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>
            </Callout>
          )}
          {impact.dependents.length === 0 && <p className="small muted">Nothing else depends on {single ? first?.id : 'these items'}. Only {single ? 'it is' : 'they are'} removed.</p>}
          {sole.length > 0 && (
            <fieldset className="rm-group">
              <legend>Supported only by {single ? first?.id : 'these items'}: removed with {single ? 'it' : 'them'} unless you untick</legend>
              <DepList deps={sole} ticked={ticked} toggle={toggle} />
            </fieldset>
          )}
          {stay.length > 0 && (
            <fieldset className="rm-group">
              <legend>Also linked, will stay: tick one to remove it too</legend>
              <DepList deps={stay} ticked={ticked} toggle={toggle} />
            </fieldset>
          )}
          <label className="rm-reason">
            <span className="small">Reason <span className="muted">(optional)</span></span>
            <input className="input" type="text" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: duplicate of REQ-014"
              onKeyDown={(e) => { if (e.key === 'Enter' && !busy) { e.preventDefault(); void confirm(); } }} />
          </label>
        </>
      )}
    </Dialog>
  );
}

function DepList({ deps, ticked, toggle }: { deps: CombinedImpact['dependents']; ticked: Set<string>; toggle: (id: string) => void }) {
  return (
    <ul className="list-plain rm-deps">
      {deps.map((d) => (
        <li key={d.id}>
          <label className="check">
            <input type="checkbox" checked={ticked.has(d.id)} onChange={() => toggle(d.id)} aria-describedby={`rm-why-${d.id}`} />
            <span className="rm-dep">
              <span><span className="id">{d.id}</span> <span className="rm-kind">{kindWord(d.kind, d.id)}</span> {d.title}</span>
              <span id={`rm-why-${d.id}`} className="xsmall muted">{dependentReason(d)}{ticked.has(d.id) ? '' : d.soleSupport ? ' Unticked: it stays, with its parent shown as removed.' : ''}</span>
            </span>
          </label>
        </li>
      ))}
    </ul>
  );
}

/** A Remove control that only people who can edit see. Icon-only by default, for row actions. */
export function RemoveButton({ ids, onDone, label, size = 'sm', variant = 'ghost', iconOnly = true, ...rest }: { ids: string | string[]; onDone?: (removed: string[]) => void; label?: string } & Omit<ButtonProps, 'onClick'>) {
  const role = useRole();
  if (!can.edit(role)) return null;
  const list = Array.isArray(ids) ? ids : [ids];
  const name = label ?? (list.length === 1 ? `Remove ${list[0]}` : `Remove ${list.length} items`);
  return (
    <Button size={size} variant={variant} icon="trash" iconOnly={iconOnly} aria-label={name} title={name} data-no-trace
      onClick={(e) => { e.stopPropagation(); requestRemove(list, onDone); }} {...rest}>{iconOnly ? undefined : (label ?? 'Remove')}</Button>
  );
}
