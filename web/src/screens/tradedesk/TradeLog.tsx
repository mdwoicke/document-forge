// The trade log: every trade recorded on this project, what it moved, what it did to the odds, who proposed it and who
// agreed. Nothing is ever taken off the list.
import { chanceWords, count, longDay, percentWords, type Person, type Trade, type TradeState } from '@shared/tradedesk.ts';
import type { Role } from '@shared/types.ts';
import { Button, Pill, type Tone } from '../../components/primitives.tsx';
import { can, whyNot } from '../../store/session.ts';
import type { TradeAction } from './tradedesk-api.ts';

const STATE: Record<TradeState, { word: string; tone: Tone }> = {
  proposed: { word: 'Proposed', tone: 'amber' }, agreed: { word: 'Agreed', tone: 'green' }, applied: { word: 'In the plan', tone: 'teal' }, withdrawn: { word: 'Withdrawn', tone: 'quiet' },
};
const ROLE: Record<Role, string> = { admin: 'admin', author: 'author', reviewer: 'reviewer', viewer: 'viewer' };
/** The day and the time on the reader's own clock: the stored time is UTC, and its day can be tomorrow's. */
const when = (iso: string) => `${new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}, ${new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
const who = (p: Person) => `${p.name} (${ROLE[p.role]})`;

export function TradeLog({ trades, role, busy, onAct, onShow }: { trades: Trade[]; role?: Role; busy?: string; onAct(t: Trade, a: TradeAction): void; onShow(t: Trade): void }) {
  return (
    <section className="td-log" aria-labelledby="td-log-h" data-testid="td-log">
      <h2 id="td-log-h">Trades on record</h2>
      <p className="muted small">What was traded, and who agreed. A withdrawn trade stays on the list.</p>
      {!trades.length && <p className="td-log-none muted">No trade has been recorded yet. Move cards across the line until the odds are right, then record the trade.</p>}
      <ol>
        {trades.map((t) => {
          const mine = t.agreed.some((a) => a.you); const s = STATE[t.state]; const open = t.state === 'proposed' || t.state === 'agreed';
          return (
            <li key={t.id} className={`td-trade ${t.state}`} data-testid="td-trade" data-state={t.state}>
              <div className="td-trade-head">
                <h3>Trade {t.number}</h3><Pill tone={s.tone}>{s.word}</Pill>
                <span className="td-trade-odds">Odds from <b>{percentWords(t.oddsBefore)}</b> to <b>{percentWords(t.oddsAfter)}</b> <span className="muted small">{chanceWords(t.oddsAfter).toLowerCase()} for {longDay(t.date.date)}{t.oddsBasis === 'estimate' ? ', an estimate' : ''}</span></span>
              </div>
              <p className="small">Moved after go-live: {count(t.counts.requirements, 'requirement')}, with {count(t.counts.stories, 'story', 'stories')}, {count(t.counts.points, 'point')} and {count(t.counts.tests, 'test')}. {count(t.counts.sections, 'document section')} would need rewording.</p>
              <details className="small"><summary>The requirements</summary>
                <ul className="td-names">{t.items.map((i) => <li key={i.id} data-trace-id={i.id}><span className="id">{i.id}</span> <span className="ellipsis">{i.title}</span>{i.priority === 'must' && <span className="td-prio must">Must</span>}</li>)}</ul>
              </details>
              {t.note && <p className="td-trade-note">{t.note}</p>}
              <ul className="td-people small">
                <li>Proposed by {who(t.proposed)} on {when(t.proposed.at)}</li>
                {t.agreed.map((a) => <li key={a.at + a.name} data-testid="td-agreed"><b>Agreed</b> by {who(a)} on {when(a.at)}</li>)}
                {!t.agreed.length && open && <li className="muted">Nobody has agreed yet.</li>}
                {t.applied && <li>Applied to the plan by {who(t.applied)} on {when(t.applied.at)}</li>}
                {t.undone && <li>Taken out of the plan by {who(t.undone)} on {when(t.undone.at)}</li>}
                {t.withdrawn && <li>Withdrawn by {who(t.withdrawn)} on {when(t.withdrawn.at)}</li>}
              </ul>
              <div className="td-trade-acts">
                {t.state !== 'applied' && <Button size="sm" onClick={() => onShow(t)}>Show on the board</Button>}
                {open && !mine && <Button size="sm" variant="approve" icon="check" disabled={!!busy} disabledReason={can.decide(role) ? undefined : `Your role is ${role ?? 'unknown'}. Only a reviewer, author or admin can agree to a trade.`} onClick={() => onAct(t, 'agree')}>I agree</Button>}
                {t.state === 'agreed' && <Button size="sm" variant="primary" disabled={!!busy} disabledReason={can.edit(role) ? undefined : whyNot.edit(role)} onClick={() => onAct(t, 'apply')}>Apply to the plan</Button>}
                {t.state === 'applied' && <Button size="sm" icon="restore" disabled={!!busy} disabledReason={can.edit(role) ? undefined : whyNot.edit(role)} onClick={() => onAct(t, 'undo')}>Undo: take it out of the plan</Button>}
                {open && <Button size="sm" variant="ghost" disabled={!!busy} disabledReason={can.edit(role) ? undefined : whyNot.edit(role)} onClick={() => onAct(t, 'withdraw')}>Withdraw</Button>}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
