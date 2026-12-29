// Beside the deck: what was settled here (with who, when and Undo), what is for discussion, what was skipped, and the
// questions that do not suit a card. Everything stays listed, so every choice can be taken back later.
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { agendaText, reasonLabel, refOf, releasedText, type QuickCard, type QuickDeck } from '@shared/quickfire.ts';
import { Button, Tag } from '../../components/primitives.tsx';
import { copyText } from '../../lib/clipboard.ts';
import { toast } from '../../store/ui.ts';

export const when = (iso: string) => {
  const d = new Date(iso); const t = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? `today at ${t}` : `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })} at ${t}`;
};
export async function copy(text: string, what: string) { if (await copyText(text)) toast(`${what} copied.`, 'green'); else toast(`${what} could not be copied. Your browser blocked it.`, 'red'); }

export function Side({ deck, projectKey, no, busy, onUndo, onReturn }: { deck: QuickDeck; projectKey: string; no?: string; busy: boolean; onUndo(c: QuickCard): void; onReturn(c: QuickCard): void }) {
  const of = (s: QuickCard['state']) => deck.cards.filter((c) => c.state === s);
  const settled = of('picked'); const flagged = of('flagged'); const skipped = of('skipped'); const stale = of('stale');
  const link = (c: QuickCard) => { const id = c.questionId ?? c.pick?.questionId; return id ? <Link className="id" to={`/p/${projectKey}/questions?item=${id}`}>{id}</Link> : <span className="id">{refOf(c)}</span>; };
  const back = (c: QuickCard) => <Button size="sm" icon="restore" disabledReason={no} disabled={busy} onClick={() => onReturn(c)} aria-label={`Put ${refOf(c)} back in the deck`}>Put back</Button>;
  return (
    <aside className="qf-side" aria-label="What happened to the cards">
      <Group title="Settled in this deck" n={settled.length} open testid="qf-settled" empty="Nothing yet. Every answer you pick is listed here and can be undone at any time.">
        {settled.map((c) => <li key={c.id} data-trace-id={c.pick!.questionId} data-testid="qf-settled-item">
          <p className="qf-li-top">{link(c)}<strong>{c.readings[c.pick!.reading].label}</strong></p>
          <p className="xsmall">{c.prompt}</p>
          <p className="xsmall muted" data-testid="qf-who">Picked by {c.pick!.by} ({c.pick!.byRole}), {when(c.pick!.at)}. {releasedText(c.pick!.released, c.pick!.added)}</p>
          {c.pick!.noUndo ? <p className="xsmall qf-check">{c.pick!.noUndo}</p>
            : <Button size="sm" icon="restore" disabledReason={no} disabled={busy} onClick={() => onUndo(c)} aria-label={`Undo the answer to ${refOf(c)}`}>Undo</Button>}
        </li>)}
      </Group>
      <Group title="For discussion" n={flagged.length} open testid="qf-flagged" empty="Flag a card when it needs a conversation first."
        action={flagged.length > 0 && <Button size="sm" icon="copy" onClick={() => void copy(agendaText(deck), 'The agenda')} data-testid="qf-agenda">Copy for the agenda</Button>}>
        {flagged.map((c) => <li key={c.id} data-trace-id={c.questionId ?? c.requirements[0]?.id}>
          <p className="qf-li-top">{link(c)}<span>{c.prompt}</span></p>
          {c.flag?.note && <p className="qf-note">{c.flag.note}</p>}
          <p className="xsmall muted">Flagged by {c.flag?.by} ({c.flag?.byRole}), {c.flag ? when(c.flag.at) : ''}.</p>
          {c.staleReason ? <p className="xsmall qf-check">{c.staleReason}</p> : back(c)}
        </li>)}
      </Group>
      {skipped.length > 0 && <Group title="Skipped for now" n={skipped.length} open testid="qf-skipped">
        {skipped.map((c) => <li key={c.id} data-trace-id={c.questionId ?? c.requirements[0]?.id}><p className="qf-li-top">{link(c)}<span>{c.prompt}</span></p>{back(c)}</li>)}
      </Group>}
      {stale.length > 0 && <Group title="Out of date" n={stale.length} open testid="qf-stale">
        {stale.map((c) => <li key={c.id} data-trace-id={c.questionId ?? c.requirements[0]?.id}><p className="qf-li-top">{link(c)}<span>{c.staleReason}</span></p></li>)}
        <li className="xsmall muted">Deal again to renew these cards.</li>
      </Group>}
      {deck.notSuited.length > 0 && <Group title="Not suited to a card" n={deck.notSuited.length} testid="qf-not-suited">
        <li className="xsmall muted">These still need an answer. A card would not help, so answer them on the <Link to={`/p/${projectKey}/questions`}>Questions screen</Link>.</li>
        {deck.notSuited.map((q) => <li key={q.id} data-trace-id={q.id}>
          <p className="qf-li-top"><Link className="id" to={`/p/${projectKey}/questions?item=${q.id}`}>{q.id}</Link><strong>{reasonLabel(q.reason)}</strong>{q.blocking && <Tag tone="amber">Blocking</Tag>}</p>
          <p className="xsmall">{q.question}</p><p className="xsmall muted">{q.text}</p>
        </li>)}
      </Group>}
    </aside>
  );
}

function Group({ title, n, open = false, empty, action, children, testid }: { title: string; n: number; open?: boolean; empty?: string; action?: ReactNode; children: ReactNode; testid: string }) {
  const [shown, setShown] = useState(open);
  return (
    <section className="qf-group" data-testid={testid}>
      <div className="qf-group-head"><h2><button type="button" aria-expanded={shown} onClick={() => setShown(!shown)}>{title} <span className="qf-n">{n}</span></button></h2>{shown && action}</div>
      {shown && (n ? <ul>{children}</ul> : <p className="xsmall muted">{empty}</p>)}
    </section>
  );
}
