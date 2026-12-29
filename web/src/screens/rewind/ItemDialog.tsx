// One item then and now: what changed, field by field, every version it went through, and its links at that moment.
import { useEffect, useState } from 'react';
import type { RewindItem, RewindItemDetail } from '@shared/rewind.ts';
import { messageOf } from '../../api/client.ts';
import { Dialog } from '../../components/Dialog.tsx';
import { Diff } from '../../components/Diff.tsx';
import { Callout, Tag } from '../../components/primitives.tsx';
import { ErrorState, Loading } from '../../components/states.tsx';
import { rewindApi } from './rewind-api.ts';
import { stamp } from './rewind-logic.ts';

export function ItemDialog({ projectKey, item, at, when, onClose }: { projectKey: string; item?: RewindItem; at?: string; /** "14 December 2026, 03:35:05", or "now" */ when: string; onClose: () => void }) {
  const [d, setD] = useState<RewindItemDetail>(); const [err, setErr] = useState<string>(); const [again, setAgain] = useState(0);
  const id = item?.id;
  useEffect(() => {
    if (!id) return;
    let on = true; setD(undefined); setErr(undefined);
    rewindApi.item(projectKey, id, at).then((x) => { if (on) setD(x); }, (e) => { if (on) setErr(messageOf(e)); });
    return () => { on = false; };
  }, [projectKey, id, at, again]);
  const changed = d?.fields.filter((f) => f.changed) ?? []; const same = d?.fields.filter((f) => !f.changed && f.then) ?? [];
  const list = (fields: typeof same) => <dl className="rw-fields">{fields.map((f) => <div key={f.label}><dt>{f.label}</dt><dd>{f.then}</dd></div>)}</dl>;
  return (
    <Dialog open={!!item} onClose={onClose} wide title={item ? `${item.id}: ${d?.titleThen ?? item.title}` : ''} description={at ? `As it stood on ${when}, beside the item today.` : 'As it stands now.'}>
      {err ? <ErrorState compact message={err} onRetry={() => setAgain((x) => x + 1)} /> : !d ? <Loading lines={5} label="Loading the item" /> : (
        <div className="stack rw-detail" data-testid="rw-detail">
          {d.mark === 'removed' && <Callout tone="amber" icon="info">This item is no longer in the project.{d.removedAt ? ` It was removed on ${stamp(d.removedAt)}.` : ''} Below is what it said then.</Callout>}
          {d.notes.map((n) => <p key={n} className="muted small">{n}</p>)}
          {at && d.mark === 'same' && <Callout tone="green">Nothing in this item has changed since then.</Callout>}
          {d.mark === 'changed' && (
            <section aria-labelledby="rw-diff-h">
              <h3 id="rw-diff-h">What is different today</h3>
              {changed.map((f) => (
                <div className="rw-pair" key={f.label} data-testid="rw-changed-field">
                  <h4>{f.label}</h4>
                  {f.then && f.now ? <Diff before={f.then} after={f.now} mode="side" beforeLabel="Then" afterLabel="Now" /> : (
                    <div className="diff side"><div><span className="eyebrow">Then</span>{f.then || <span className="muted">Nothing yet</span>}</div><div><span className="eyebrow">Now</span>{f.now || <span className="muted">Nothing any more</span>}</div></div>
                  )}
                </div>
              ))}
            </section>
          )}
          {d.mark === 'changed' ? !!same.length && <details className="rw-same"><summary>{same.length === 1 ? 'One field is the same today' : `${same.length} fields are the same today`}</summary>{list(same)}</details> : list(same)}
          <div className="rw-detail-cols">
            <section aria-labelledby="rw-rev-h">
              <h3 id="rw-rev-h">Every version</h3>
              <ol className="rw-revs">
                {d.revisions.map((r, i) => (
                  <li key={`${r.rev}-${r.at}`} className={r.then && at ? 'then' : ''} aria-current={r.then && at ? 'true' : undefined}>
                    <span className="small">{r.what.length ? r.what.join('. ') : 'Saved again with no visible change'}</span>
                    <span className="xsmall muted">{stamp(r.at)}{r.by ? `, ${r.by}` : ''}</span>
                    {at && r.then && <Tag tone="teal">Shown here</Tag>}
                    {i === d.revisions.length - 1 && d.mark !== 'removed' && <Tag>Today</Tag>}
                  </li>
                ))}
              </ol>
            </section>
            <section aria-labelledby="rw-link-h">
              <h3 id="rw-link-h">{at ? 'Links at that moment' : 'Links now'}</h3>
              {d.links.items.length ? (
                <ul className="list-plain rw-links">
                  {d.links.items.map((l, i) => <li key={`${l.relation}${l.id}${i}`}><span className="xsmall muted">{l.relation}</span> <span><b className="mono">{l.id}</b> {l.title}</span>{!l.still && <Tag tone="amber">Not linked today</Tag>}</li>)}
                </ul>
              ) : <p className="muted small">It had no links to other items.</p>}
              {at && !d.links.complete && <p className="xsmall muted">Links removed before the recording began cannot be shown, so this list may be short.</p>}
            </section>
          </div>
        </div>
      )}
    </Dialog>
  );
}
