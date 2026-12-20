// What has moved since the saved plan: one card per alert with exactly what the server says, then the closed lists of
// what was acknowledged, what moved without touching anything that waits, and the other changes. The app sends nothing:
// a person copies the message. "Nothing has moved" is said only when there is a baseline to compare with.
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { SlipAlert, WaitMap } from '@shared/waitmap.ts';
import { Icon } from '../../../components/Icon.tsx';
import { Button } from '../../../components/primitives.tsx';
import { ackedAlerts, an, dayText, openAlerts, plural, waiterSprints, type MapIndex } from './waitmap-logic.ts';
import { Fold, SlipMark } from './parts.tsx';

const SHOWN = 5;
const CARDS = 2; // the alerts stand above the overview, so a long list must not push it out of sight

export function Alerts({ map, ix, decide, busy, onCopy, onAck, onShow, highlight }: {
  map: WaitMap; ix: MapIndex; decide: boolean; busy: boolean; onCopy: (a: SlipAlert) => void; onAck: (a: SlipAlert) => void; onShow: (id: string) => void; highlight?: string;
}) {
  const open = openAlerts(map);
  const acked = ackedAlerts(map);
  const [every, setEvery] = useState(false);
  // a re-plan can move many things at once: the rest open with one button, and at once when a link points at one of them
  const all = every || open.findIndex((a) => a.itemId === highlight) >= CARDS;
  if (!map.baseline) return null;
  const card = (a: SlipAlert) => <Card key={a.key} a={a} known={ix.item.has(a.itemId)} question={ix.item.get(a.itemId)?.kind === 'question' || a.kind.startsWith('question-')} decide={decide} busy={busy} onCopy={onCopy} onAck={onAck} onShow={onShow} lit={highlight === a.itemId} />;
  return (
    <section className="stack wm-alerts" aria-labelledby="wm-alerts-h" data-testid="wait-alerts">
      <h3 id="wm-alerts-h" tabIndex={-1}>{open.length ? `${plural(open.length, 'alert')}: something that other work waits on has moved` : 'Nothing that other work waits on has moved since the baseline.'}</h3>
      {open.length > 0 && <p className="small muted">Tell the people who wait. The app sends nothing by itself: copy the message and send it yourself{decide ? ', then acknowledge the alert.' : '.'}</p>}
      {open.length > 0 && <ul className="list-plain wm-cards">{(all ? open : open.slice(0, CARDS)).map(card)}</ul>}
      {!all && open.length > CARDS && <div><Button size="sm" onClick={() => setEvery(true)}>Show all {open.length} alerts</Button></div>}
      {acked.length > 0 && <Fold title="Acknowledged" count={acked.length} testid="wait-acknowledged"><ul className="list-plain wm-cards">{acked.map(card)}</ul></Fold>}
      {map.quiet.length > 0 && (
        <Fold title="Moved, but nothing that waits on it is affected" count={map.quiet.length} testid="wait-quiet">
          <ul className="wm-plain small">{map.quiet.map((q) => <li key={`${q.itemId}-${q.what}`}><b>{q.title}</b>: {q.what}</li>)}</ul>
        </Fold>
      )}
      {map.otherChanges.length > 0 && (
        <Fold title="Other changes since the baseline" count={map.otherChanges.length} testid="wait-other"><ul className="wm-plain small">{map.otherChanges.map((c, i) => <li key={i}>{c.text}</li>)}</ul></Fold>
      )}
    </section>
  );
}

function Card({ a, known, question, decide, busy, onCopy, onAck, onShow, lit }: {
  a: SlipAlert; known: boolean; question: boolean; decide: boolean; busy: boolean; onCopy: (a: SlipAlert) => void; onAck: (a: SlipAlert) => void; onShow: (id: string) => void; lit: boolean;
}) {
  const { key = '' } = useParams();
  const [all, setAll] = useState(false);
  const waiting = all ? a.waiting : a.waiting.slice(0, SHOWN);
  return (
    <li className={`card wm-alert${a.ack ? ' acked' : ''}${lit ? ' lit' : ''}`} data-alert={a.key} data-testid="wait-alert" tabIndex={-1}>
      <div className="wm-alert-head">
        <SlipMark kind={a.kind} />
        {/* the sentence below names the item already: its title is the heading only when it does not */}
        <h4 className={a.what.includes(a.title) ? 'sr-only' : undefined}>{a.title}</h4>
        <span className="xsmall muted">{a.against === 'baseline' ? 'Compared with the saved plan' : 'Compared with the plan as it is now'}</span>
      </div>
      {a.ackedBefore && <p className="small wm-note" data-testid="wait-acked-before"><Icon name="info" /> Acknowledged by {an(a.ackedBefore.role)} on {dayText(a.ackedBefore.at)}. It is open again: it moved since, or more work waits on it now.</p>}
      <p className="wm-what">{a.what}</p>
      <dl className="wm-facts small">
        {a.from && <div><dt>From</dt><dd>{a.from}</dd></div>}
        {a.to && <div><dt>To</dt><dd>{a.to}</dd></div>}
        <div><dt>Go-live</dt><dd data-testid="wait-golive" className={a.goLive.moved ? 'moved' : undefined}>{a.goLive.line}</dd></div>
        <div><dt>What to do next</dt><dd>{a.next}</dd></div>
      </dl>
      {a.waiting.length > 0 && (
        <div className="small">
          <b>Who waits on it ({a.waiting.length})</b>
          <ul className="list-plain wm-waiters" data-testid="wait-waiters">
            {waiting.map((w) => (
              <li key={w.id}>
                <span>{w.kind === 'story' && <span className="id">{w.id} </span>}{w.title}</span>
                {waiterSprints(w) && <span className="muted">{waiterSprints(w)}</span>}
                {w.groups.length > 0 && <span className="xsmall muted">{[...new Set(w.groups)].join(', ')}</span>}
              </li>
            ))}
          </ul>
          {a.waiting.length > SHOWN && <button type="button" className="wm-link xsmall underline" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `and ${a.waiting.length - SHOWN} more`}</button>}
        </div>
      )}
      {a.ack && <p className="xsmall muted">Acknowledged by {an(a.ack.role)} on {dayText(a.ack.at)}{a.ack.note ? `: "${a.ack.note}"` : ''}</p>}
      <div className="row wrap">
        <Button size="sm" icon="copy" aria-label={`Copy message: ${a.title}`} onClick={() => onCopy(a)}>Copy message</Button>
        {decide && !a.ack && <Button size="sm" icon="check" disabled={busy} aria-label={`Acknowledge: ${a.title}`} onClick={() => onAck(a)}>Acknowledge</Button>}
        {known && <Button size="sm" variant="ghost" icon="network" aria-label={`Show what waits on it: ${a.title}`} onClick={() => onShow(a.itemId)}>Show what waits on it</Button>}
        {question && <Link className="small" to={`/p/${key}/questions?item=${encodeURIComponent(a.itemId)}`}>See the question</Link>}
      </div>
    </li>
  );
}
