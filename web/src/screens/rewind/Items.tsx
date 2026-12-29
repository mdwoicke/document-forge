// The items in the project at the chosen moment: one chip per kind, a search, "only what changed since", and rows that
// open the item then and now.
import { useEffect, useState } from 'react';
import type { NodeKind } from '@shared/types.ts';
import type { RewindItem, RewindItems } from '@shared/rewind.ts';
import { messageOf } from '../../api/client.ts';
import { Icon } from '../../components/Icon.tsx';
import { Button, Section, Tag } from '../../components/primitives.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import { ItemDialog } from './ItemDialog.tsx';
import { rewindApi } from './rewind-api.ts';
import { num } from './rewind-logic.ts';

const STATUS: Record<string, string> = { draft: 'Draft', 'in-review': 'In review', approved: 'Approved', rejected: 'Rejected', stale: 'Out of date', retired: 'Removed' };

export function Items({ projectKey, at, when, playing, version }: { projectKey: string; at?: string; when: string; playing: boolean; version: number }) {
  const [kind, setKind] = useState<NodeKind>(); const [q, setQ] = useState(''); const [only, setOnly] = useState(false);
  const [page, setPage] = useState<RewindItems>(); const [err, setErr] = useState<string>(); const [busy, setBusy] = useState(true);
  const [open, setOpen] = useState<RewindItem>(); const [again, setAgain] = useState(0);
  const onlyChanged = only && !!at;
  // the list follows once the slider rests: it would only flicker during a play-through
  useEffect(() => {
    if (playing) { setBusy(true); return; }
    let on = true; setBusy(true);
    const t = setTimeout(() => {
      rewindApi.items(projectKey, at, { kind, q: q.trim(), onlyChanged }).then((x) => { if (on) { setPage(x); setErr(undefined); setBusy(false); } }, (e) => { if (on) { setErr(messageOf(e)); setBusy(false); } });
    }, 180);
    return () => { on = false; clearTimeout(t); };
  }, [projectKey, at, kind, q, onlyChanged, playing, version, again]);
  const [moreBusy, setMoreBusy] = useState(false);
  const more = async () => {
    if (!page) return;
    setMoreBusy(true);
    try {
      const next = await rewindApi.items(projectKey, at, { kind, q: q.trim(), onlyChanged, offset: page.items.length });
      setPage((now) => (now === page ? { ...next, items: [...page.items, ...next.items] } : now));
    } catch (e) { setErr(messageOf(e)); } finally { setMoreBusy(false); }
  };
  const all = page?.kinds.reduce((n, k) => n + k.n, 0) ?? 0;
  const chips = page ? (kind && !page.kinds.some((k) => k.kind === kind) ? [...page.kinds, { kind, label: kind, n: 0 }] : page.kinds) : [];
  return (
    <Section id="rw-items" title={at ? 'Items at that moment' : 'Items now'} aside={page && !busy ? `${num(page.total)} ${page.total === 1 ? 'item' : 'items'}` : undefined}>
      <div className="rw-tools">
        <label className="rw-search"><Icon name="search" /><span className="sr-only">Search the items at that moment</span><input className="input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by number or title" /></label>
        <label className={`rw-only ${at ? '' : 'off'}`}><input type="checkbox" checked={onlyChanged} disabled={!at} onChange={(e) => setOnly(e.target.checked)} /> Only what changed since</label>
      </div>
      <div className={`rw-chips ${busy ? 'busy' : ''}`} role="group" aria-label="Kind of item">
        <button type="button" className="rw-chip" aria-pressed={!kind} onClick={() => setKind(undefined)}>All <span className="tnum">{num(all)}</span></button>
        {chips.map((k) => <button key={k.kind} type="button" className="rw-chip" aria-pressed={kind === k.kind} onClick={() => setKind(kind === k.kind ? undefined : k.kind)}>{k.label} <span className="tnum">{num(k.n)}</span></button>)}
      </div>
      {err ? <ErrorState compact message={err} onRetry={() => setAgain((x) => x + 1)} /> : !page ? (playing ? <p className="muted small">The list appears when the play-through rests.</p> : <Loading lines={6} label="Loading the items" />)
        : !page.items.length ? <Empty title="Nothing here at that moment" why={q || kind || onlyChanged ? 'No item matches these filters at that moment. Clear them to see everything the project held.' : 'The project held no items yet. Move the slider to the right to see them arrive.'} />
          : (
            <>
              <ul className={`rw-rows ${busy ? 'busy' : ''}`} aria-busy={busy} data-testid="rw-rows">
                {page.items.map((i) => (
                  <li key={`${i.id}${i.title}`}>
                    <button type="button" className="rw-row" data-nav onClick={() => setOpen(i)}>
                      <span className="mono">{i.id}</span><span className="t">{i.title}</span><span className="s small muted">{STATUS[i.status] ?? i.status}</span>
                      <span className="m">{i.mark === 'changed' ? <Tag tone="teal" title={i.changes.join(', ')}>Changed: {i.changes.slice(0, 2).join(', ').toLowerCase()}{i.changes.length > 2 ? ` and ${i.changes.length - 2} more` : ''}</Tag> : i.mark === 'removed' ? <Tag tone="red">Removed since</Tag> : at ? <span className="xsmall muted">Same today</span> : null}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {page.items.length < page.total && <p className="rw-more"><Button onClick={() => void more()} disabled={busy || moreBusy}>Show more</Button> <span className="muted small">Showing {num(page.items.length)} of {num(page.total)}</span></p>}
            </>
          )}
      <ItemDialog projectKey={projectKey} item={open} at={at} when={when} onClose={() => setOpen(undefined)} />
    </Section>
  );
}
