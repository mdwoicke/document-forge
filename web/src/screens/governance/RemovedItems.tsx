// Governance, Removed items: every item a person removed from this project, who removed it, when, why
// and what went with it. Restore puts an item back with its previous status, and offers the items
// removed in the same action.
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { RemovedItem } from '@shared/types.ts';
import { api, messageOf } from '../../api/client.ts';
import { can, useRole } from '../../store/session.ts';
import { toast } from '../../store/ui.ts';
import { useOnGraphChange } from '../../store/removal.ts';
import { Button, plural } from '../../components/primitives.tsx';
import { Table, type Column } from '../../components/Table.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import { afterChange } from '../../components/RemoveDialog.tsx';
import { filterRemoved, kindWord, removedKinds, restoreLabel, restoreOffer } from '../../lib/removal.ts';

const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export function RemovedItemsTab({ projectKey, onCount }: { projectKey: string; onCount?: (n: number) => void }) {
  const role = useRole();
  const [rows, setRows] = useState<RemovedItem[]>();
  const [err, setErr] = useState<string>();
  const [kind, setKind] = useState('');
  const [q, setQ] = useState('');
  const [restoring, setRestoring] = useState<RemovedItem>();
  const load = useCallback(() => {
    setErr(undefined);
    api.graph.removed(projectKey).then((r) => { setRows(r); onCount?.(r.length); }).catch((e) => setErr(messageOf(e)));
  }, [projectKey, onCount]);
  useEffect(load, [load]);
  useOnGraphChange(load);

  const kinds = useMemo(() => removedKinds(rows ?? []), [rows]);
  const shown = useMemo(() => filterRemoved(rows ?? [], kind, q), [rows, kind, q]);
  if (err) return <ErrorState compact title="The removed items could not be loaded" message={err} onRetry={load} />;
  if (!rows) return <Loading lines={6} label="Loading the removed items" />;
  if (!rows.length) return <Empty icon="check" title="Nothing has been removed" why="When a person removes an item, it is listed here with who removed it, when and why, and it can be restored." />;
  const canRestore = can.edit(role);
  const cols: Column<RemovedItem>[] = [
    { key: 'id', header: 'ID', tight: true, sort: (r) => r.id, render: (r) => <span className="id">{r.id}</span> },
    { key: 'kind', header: 'Kind', tight: true, sort: (r) => r.kind, render: (r) => <span className="small nowrap">{kindWord(r.kind, r.id)}</span> },
    { key: 'title', header: 'Title', sort: (r) => r.title, render: (r) => <span className="small">{r.title}{r.jiraKey && <span className="xsmall muted"> · in Jira as {r.jiraKey}</span>}</span> },
    { key: 'by', header: 'Removed by', sort: (r) => r.removedBy, render: (r) => <span className="small nowrap">{r.removedBy}</span> },
    { key: 'at', header: 'When', tight: true, sort: (r) => r.removedAt, render: (r) => <span className="num small nowrap">{when(r.removedAt)}</span> },
    { key: 'reason', header: 'Reason', render: (r) => (r.reason ? <span className="small">{r.reason}</span> : <span className="muted small">None given</span>) },
    { key: 'with', header: 'Removed with', render: (r) => (r.removedWith.length ? <span className="id" title={r.removedWith.join(', ')}>{r.removedWith.length > 4 ? `${r.removedWith.slice(0, 4).join(', ')} +${r.removedWith.length - 4}` : r.removedWith.join(', ')}</span> : <span className="muted small">On its own</span>) },
    ...(canRestore ? [{ key: 'act', header: <span className="sr-only">Actions</span>, label: 'Actions', tight: true, render: (r: RemovedItem) => <Button size="sm" icon="restore" onClick={() => setRestoring(r)} aria-label={`Restore ${r.id}`}>Restore</Button> } as Column<RemovedItem>] : []),
  ];
  return (
    <div className="stack">
      <div className="row wrap audit-filters">
        <label className="small" htmlFor="rm-kind">Kind</label>
        <select id="rm-kind" className="select sm" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">Every kind</option>
          {kinds.map((k) => <option key={k} value={k}>{kindWord(k, '', 2).replace(/^./, (c) => c.toUpperCase())} ({rows.filter((r) => r.kind === k).length})</option>)}
        </select>
        <input className="input sm" style={{ maxWidth: 240 }} type="search" placeholder="Filter by id, title or reason" aria-label="Filter removed items" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="spacer" />
        <span className="small muted">{shown.length} of {plural(rows.length, 'removed item')}</span>
      </div>
      <Table rows={shown} columns={cols} rowKey={(r) => r.id} label="Removed items" initialSort={{ key: 'at', dir: 'desc' }}
        empty={<Empty icon="governance" title="Nothing matches these filters" why="Clear a filter to see more." />} />
      <p className="xsmall muted">A removed item drops out of every count, document, plan and export, and stays in the history. Restoring it puts it back with the status it had.</p>
      {restoring && <RestoreDialog projectKey={projectKey} row={restoring} offer={restoreOffer(restoring, rows)} onClose={() => setRestoring(undefined)} onDone={load} />}
    </div>
  );
}

function RestoreDialog({ projectKey, row, offer, onClose, onDone }: { projectKey: string; row: RemovedItem; offer: RemovedItem[]; onClose: () => void; onDone: () => void }) {
  const [ticked, setTicked] = useState<Set<string>>(() => new Set(offer.map((o) => o.id)));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const toggle = (id: string) => setTicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const go = async () => {
    setBusy(true); setErr(undefined);
    try {
      const also = offer.filter((o) => ticked.has(o.id)).map((o) => o.id);
      const r = await api.graph.restore(projectKey, row.id, also.length ? { also } : {});
      const ids = (r?.restored ?? []).map((n) => n.id);
      const back = ids.length ? ids : [row.id, ...also];
      onClose();
      toast(`${back.length === 1 ? back[0] : `${row.id} and ${plural(back.length - 1, 'item')}`} restored with the status ${back.length === 1 ? 'it' : 'they'} had before.`, 'green');
      afterChange(back, false);
      onDone();
    } catch (e) { setErr(messageOf(e)); } finally { setBusy(false); }
  };
  const n = offer.filter((o) => ticked.has(o.id)).length;
  return (
    <Dialog open onClose={onClose} title={`Restore ${row.id}`} description={`It comes back as ${row.previousStatus}, with its links and history.`}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" icon="restore" onClick={() => void go()} disabled={busy}>{restoreLabel(row.id, n)}</Button></>}>
      {err && <div className="callout red" role="alert">{err}</div>}
      <p className="small"><span className="id">{row.id}</span> {row.title}</p>
      <p className="xsmall muted">Removed by {row.removedBy}, {when(row.removedAt)}{row.reason ? `. Reason: ${row.reason}` : ''}.</p>
      {offer.length > 0 && (
        <fieldset className="rm-group">
          <legend>Removed in the same action: restore these too</legend>
          <ul className="list-plain rm-deps">
            {offer.map((o) => (
              <li key={o.id}><label className="check"><input type="checkbox" checked={ticked.has(o.id)} onChange={() => toggle(o.id)} /><span><span className="id">{o.id}</span> <span className="rm-kind">{kindWord(o.kind, o.id)}</span> {o.title}</span></label></li>
            ))}
          </ul>
        </fieldset>
      )}
    </Dialog>
  );
}
