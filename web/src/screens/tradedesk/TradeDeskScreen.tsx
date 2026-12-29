// Scope trading desk (#/p/KEY/tradedesk): requirements on either side of the go-live line, and a dial with the odds of
// hitting the date. Moving cards is a draft that lives only in this browser until a person records it as a trade.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  basisLabel, byId, chanceWords, closure, count, crossing, DEFAULT_GOAL, GOALS, holdsBack, holdsOn, indexDesk, listIds, longDay, MAX_NOTE, NOT_YET, oddsExplained, oddsModel, percentWords,
  positionOf, returning, sharedWith, snags, sprintsBy, suggestTrades, type Desk, type DeskIndex, type Hold, type PlanCheck, type Side, type Suggestions, type Trade,
} from '@shared/tradedesk.ts';
import { messageOf } from '../../api/client.ts';
import { Dialog } from '../../components/Dialog.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Button, PageHead } from '../../components/primitives.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import { useOnGraphChange } from '../../store/removal.ts';
import { can, useRole, whyNot } from '../../store/session.ts';
import { toast } from '../../store/ui.ts';
import { useCount, useStill } from '../rewind/motion.ts';
import { Board, Names, type CardFacts } from './Board.tsx';
import { Dial } from './Dial.tsx';
import { TradeLog } from './TradeLog.tsx';
import { deskApi, type TradeAction } from './tradedesk-api.ts';
import '../../styles/tradedesk.css';

/** Drafts by project, kept while the app is open so that following a link and coming back loses nothing. */
const drafts = new Map<string, { moved: string[]; date?: string }>();
const NONE: ReadonlySet<string> = new Set();

type Ask = { ids: string[]; to: Side; result: Set<string> } & (
  | { kind: 'held' | 'back'; holds: Hold[]; extra: string[] }
  | { kind: 'must' } | { kind: 'nothing'; with: string[]; stories: string[] } | { kind: 'fixed' });

export default function TradeDeskScreen() {
  const key = useParams().key ?? '';
  const [desk, setDesk] = useState<Desk>(); const [err, setErr] = useState<string>();
  const load = useCallback(() => { setErr(undefined); deskApi.desk(key).then(setDesk, (e) => setErr(messageOf(e))); }, [key]);
  useEffect(() => { load(); }, [load]);
  useOnGraphChange(load);
  const head = <PageHead title="Scope trading desk" lede="Move requirements across the go-live line and watch the odds of hitting the date. When the trade is right, record it and have people agree to it." />;
  if (err && !desk) return <div className="stack td">{head}<ErrorState message={err} onRetry={load} /></div>;
  if (!desk || desk.projectKey !== key) return <div className="stack td">{head}<Loading variant="page" label="Laying out the desk" /></div>;
  if (!desk.cards.length || !desk.dates.length) {
    return <div className="stack td">{head}<Empty icon="rules" title="Nothing to trade yet" why="The desk needs requirements with estimated stories in a sprint plan. Draft the backlog, estimate the stories, and they appear here." action={<Link className="btn primary" to={`/p/${key}/backlog`}>Go to Backlog</Link>} />
      {desk.trades.length > 0 && <TradeLog trades={desk.trades} onAct={() => undefined} onShow={() => undefined} />}</div>;
  }
  return <div className="stack td" data-testid="tradedesk">{head}<DeskBoard key={key} projectKey={key} desk={desk} setDesk={setDesk} reload={load} /></div>;
}

function DeskBoard({ projectKey, desk, setDesk, reload }: { projectKey: string; desk: Desk; setDesk(d: Desk): void; reload(): void }) {
  const role = useRole(); const still = useStill();
  const ix = useMemo(() => indexDesk(desk), [desk]);
  const kept = drafts.get(projectKey);
  const first = desk.dates.find((d) => d.key === desk.openOn) ?? desk.dates[0];
  const [date, setDate] = useState(kept?.date ?? first.date); const [other, setOther] = useState(!desk.dates.some((d) => d.date === (kept?.date ?? first.date)));
  const [goal, setGoal] = useState(DEFAULT_GOAL);
  const [draft, setDraft] = useState<ReadonlySet<string>>(() => new Set(kept?.moved ?? []));
  const [preview, setPreview] = useState<ReadonlySet<string>>();
  const [picked, setPicked] = useState<ReadonlySet<string>>(NONE); const [shaking, setShaking] = useState<ReadonlySet<string>>(NONE);
  const [ask, setAsk] = useState<Ask>(); const [said, setSaid] = useState('');
  const [offer, setOffer] = useState<Suggestions | 'working'>(); const [recording, setRecording] = useState(false); const [note, setNote] = useState(''); const [busy, setBusy] = useState<string>();

  // a draft made on an older desk: cards that are gone or already across are dropped, and one that no longer holds together is cleared
  const moved = useMemo(() => {
    const here = new Set([...draft].filter((id) => ix.cards.get(id)?.side === 'before'));
    return snags(ix, here).length ? NONE : here;
  }, [draft, ix]);
  useEffect(() => { drafts.set(projectKey, { moved: [...moved], date }); }, [projectKey, moved, date]);

  const model = useMemo(() => oddsModel(desk.calendar, desk.basis, sprintsBy(desk.calendar, date)), [desk, date]);
  const shown = preview ?? moved;
  const pos = useMemo(() => positionOf(ix, shown), [ix, shown]);
  const start = model.of(ix.points); const odds = model.of(pos.left);
  const facts = useMemo(() => {
    const out = new Map<string, CardFacts>();
    const across = crossing(ix, moved);
    for (const c of desk.cards) {
      const mine = c.stories.map((s) => ix.stories.get(s)!).filter((s) => across.has(s.id) || (s.side === 'before' && s.owners.every((o) => o === c.id || moved.has(o))));
      out.set(c.id, { holds: c.side === 'before' && !moved.has(c.id) ? holdsOn(ix, moved, [c.id]).length : 0, ownStories: mine.length, ownPoints: mine.reduce((a, s) => a + (s.counted ? s.points : 0), 0) });
    }
    return out;
  }, [ix, desk, moved]);
  const musts = [...moved].filter((id) => ix.cards.get(id)?.priority === 'must').length;

  // ---- the planner's own answer for the draft, a moment after the cards settle ----
  const [check, setCheck] = useState<{ of: string; r: PlanCheck }>();
  const draftKey = [...moved].sort(byId).join();
  useEffect(() => {
    if (!draftKey) return;
    let on = true;
    const t = setTimeout(() => { deskApi.check(projectKey, draftKey.split(',')).then((r) => { if (on) setCheck({ of: draftKey, r }); }, () => { /* the odds stand on their own; the plan line just stays away */ }); }, 350);
    return () => { on = false; clearTimeout(t); };
  }, [projectKey, draftKey, desk]);
  const planGoLive = !draftKey ? desk.plan.goLive : check?.of === draftKey ? check.r.goLive : undefined;

  // ---- moving ----
  const shake = (ids: string[]) => { setShaking(new Set(ids)); setTimeout(() => setShaking(NONE), 420); };
  const focusCard = (id: string) => requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector<HTMLElement>(`.td [data-card="${CSS.escape(id)}"]`)?.focus({ preventScroll: false })));
  const settle = (next: ReadonlySet<string>, ids: string[], to: Side) => {
    setDraft(next); setPreview(undefined); setAsk(undefined); setPicked(NONE);
    const p = positionOf(ix, next); const n = Math.abs(next.size - moved.size);
    setSaid(`${n === 1 ? ids[0] : count(n, 'requirement')} ${to === 'after' ? 'moved after go-live' : 'back before go-live'}. The odds are ${percentWords(model.of(p.left))}.`);
    if (ids.length) focusCard(ids[0]);
  };
  const probe = (ids: string[], to: Side): boolean => {
    if (!ids.length || ids.some((id) => ix.cards.get(id)?.side === 'after')) return false;
    if ((to === 'after' ? holdsOn(ix, moved, ids) : holdsBack(ix, moved, ids)).length) return false;
    setPreview(to === 'after' ? new Set([...moved, ...ids]) : new Set([...moved].filter((id) => !ids.includes(id))));
    return true;
  };
  const request = (asked: string[], to: Side) => {
    const fixed = asked.filter((id) => ix.cards.get(id)?.side === 'after');
    if (fixed.length) { shake(fixed); setPreview(undefined); setAsk({ kind: 'fixed', ids: fixed, to, result: new Set(moved) }); return; }
    const ids = asked.filter((id) => (to === 'after' ? !moved.has(id) : moved.has(id)));
    if (!ids.length) { setPreview(undefined); return; }
    if (to === 'before') {
      const back = returning(ix, moved, ids); const result = new Set([...moved].filter((id) => !back.has(id)));
      const extra = [...back].filter((id) => !ids.includes(id)).sort(byId);
      if (extra.length) { shake(ids); setPreview(undefined); setAsk({ kind: 'back', ids, to, result, extra, holds: holdsBack(ix, moved, ids) }); return; }
      settle(result, ids, to); return;
    }
    const result = closure(ix, moved, ids); const extra = [...result].filter((id) => !moved.has(id) && !ids.includes(id)).sort(byId);
    if (extra.length) { shake(ids); setPreview(undefined); setAsk({ kind: 'held', ids, to, result, extra, holds: holdsOn(ix, moved, ids) }); return; }
    if (crossing(ix, result).size === crossing(ix, moved).size) {
      const s = ids.map((id) => sharedWith(ix, result, id)); const others = [...new Set(s.flatMap((x) => x.requirements))].sort(byId);
      setPreview(undefined); setAsk({ kind: 'nothing', ids, to, result, with: others, stories: [...new Set(s.flatMap((x) => x.stories))].sort(byId) }); return;
    }
    if (ids.some((id) => ix.cards.get(id)?.priority === 'must')) { setPreview(result); setAsk({ kind: 'must', ids, to, result }); return; }
    settle(result, ids, to);
  };
  const cancel = () => { const id = ask?.ids[0]; setAsk(undefined); setPreview(undefined); if (id) focusCard(id); };
  // the board keeps one set of handlers, so that a hundred cards are not drawn again on every move
  const latest = useRef(request); latest.current = request;
  const onAsk = useCallback((ids: string[], to: Side) => latest.current(ids, to), []);
  const onPick = useCallback((ids: string[], on: boolean) => setPicked((s) => { const n = new Set(s); for (const id of ids) if (on) n.add(id); else n.delete(id); return n; }), []);

  // ---- suggestions ----
  const suggest = () => { setOffer('working'); setTimeout(() => setOffer(suggestTrades(ix, model, goal)), 30); };
  useEffect(() => { setOffer(undefined); }, [desk, date, goal]);
  const lay = (ids: string[], what: string) => {
    const next = new Set(ids.filter((id) => ix.cards.get(id)?.side === 'before'));
    if (!next.size || snags(ix, next).length) { toast('The backlog has changed, so this trade cannot be laid out as it was.', 'red'); return; }
    setDraft(next); setPreview(undefined); setAsk(undefined); setPicked(NONE);
    setSaid(`${what} is on the board. The odds are ${percentWords(model.of(positionOf(ix, next).left))}.`);
  };

  // ---- writing ----
  const run = async (what: string, call: () => Promise<{ desk: Desk; trade: Trade }>, done: (t: Trade) => string) => {
    setBusy(what);
    try { const r = await call(); setDesk(r.desk); toast(done(r.trade), 'green'); return true; }
    catch (e) { toast(messageOf(e), 'red'); reload(); return false; } finally { setBusy(undefined); }
  };
  const record = async () => {
    if (await run('record', () => deskApi.record(projectKey, { moved: [...moved], date, ...(note.trim() ? { note: note.trim() } : {}) }), (t) => `Trade ${t.number} is on record. It now needs people to agree.`)) { setRecording(false); setNote(''); setDraft(NONE); }
  };
  const act = (t: Trade, a: TradeAction) => void run(t.id, () => deskApi.act(projectKey, t.id, a), (n) => ({
    agree: `You agreed to trade ${n.number}.`, withdraw: `Trade ${n.number} is withdrawn.`, apply: `Trade ${n.number} is in the plan. The Plan screen shows its stories after go-live.`, undo: `Trade ${n.number} is out of the plan again.`,
  })[a]);
  const show = (t: Trade) => { setDate(t.date.date); setOther(!desk.dates.some((d) => d.date === t.date.date)); lay(t.items.map((i) => i.id), `Trade ${t.number}`); window.requestAnimationFrame(() => document.querySelector('.td-top')?.scrollIntoView({ block: 'start', behavior: still ? 'auto' : 'smooth' })); };

  const room = pos.left - model.most(goal); // points still too many for the goal
  const last = desk.calendar[desk.calendar.length - 1].goLive;
  const chosen = desk.dates.find((d) => d.date === date);
  const pct = `${Math.round(goal * 100)}%`;
  return (
    <>
      <p id="td-keys" className="sr-only">Press M to move this card across the go-live line, Space to tick it, Enter to trace it.</p>
      <p className="sr-only" role="status" aria-live="polite">{said}</p>
      <section className={`td-top ${preview ? 'live' : ''}`} aria-label="The odds">
        <div className="td-gauge">
          <Dial odds={odds} start={start} goal={goal} moving={!!preview} />
          <p className={`td-basis ${desk.basis.kind}`} data-testid="td-basis"><Icon name="info" size={13} /> {basisLabel(desk.basis)}</p>
        </div>
        <div className="td-read">
          <div className="td-date">
            <label htmlFor="td-date-sel" className="eyebrow">Odds of going live by</label>
            <span className="td-date-row">
              <select id="td-date-sel" className="input" value={other ? 'other' : chosen?.key ?? 'other'} onChange={(e) => { const d = desk.dates.find((x) => x.key === e.target.value); setOther(!d); if (d) setDate(d.date); }}>
                {desk.dates.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
                <option value="other">Another date</option>
              </select>
              {other && <input className="input" type="date" aria-label="The date to hit" value={date} max={last} onChange={(e) => { if (/^\d{4}-\d{2}-\d{2}$/.test(e.target.value) && e.target.value <= last) setDate(e.target.value); }} />}
            </span>
          </div>
          <p className="td-odds" data-testid="td-odds">{percentWords(odds)}</p>
          <p className="td-chance"><b>{chanceWords(odds)}</b>{moved.size || preview ? <span className="muted"> It started at {percentWords(start)}.</span> : ''}</p>
          <p className="small td-room" data-testid="td-room">{!model.sprints ? 'No sprint can finish early enough for this date, once testing is counted.' : room > 0.5 ? <><b className="tnum">{Math.ceil(room)}</b> more points have to cross for {pct}.</> : <><Icon name="check" size={13} /> This reaches {pct}{room <= -1 ? `, with ${count(Math.floor(-room), 'point')} to spare` : ''}.</>}</p>
          <p className="small muted td-plan" data-testid="td-plan">{preview ? 'Let go to see the date the planner gives.' : planGoLive ? <>At exactly the planned velocity, the planner puts go-live on <b>{longDay(planGoLive)}</b>{planGoLive === date ? ', this very date' : planGoLive < date ? ', before this date' : ', after this date'}.</> : moved.size ? 'Asking the planner for the exact date.' : ''}</p>
        </div>
        <Counters c={pos.counts} still={still} />
        <div className="td-bar" data-testid="td-bar">
          <span className="grow small">{moved.size ? <><b>{count(moved.size, 'requirement')} moved</b>{musts > 0 && <span className="amber-text">, {count(musts, 'must-have')} among them</span>}. A draft, only in this browser.</> : 'Drag a card across the go-live line. The dial moves as it crosses.'}</span>
          {moved.size > 0 && <><Button variant="primary" onClick={() => setRecording(true)} disabledReason={can.edit(role) ? undefined : `${whyNot.edit(role)} You can still move cards and watch the odds.`}>Record this trade</Button><Button variant="ghost" onClick={() => { setDraft(NONE); setAsk(undefined); setPreview(undefined); setSaid('Every card is back where the plan has it.'); }}>Reset</Button></>}
          <span className="td-goal small"><label htmlFor="td-goal">Goal</label><select id="td-goal" className="input sm" value={goal} onChange={(e) => setGoal(Number(e.target.value))}>{GOALS.map((g) => <option key={g} value={g}>{Math.round(g * 100)}%</option>)}</select></span>
          <Button icon="sparkle" onClick={suggest} disabled={offer === 'working'}>{offer === 'working' ? 'Working it out' : 'Suggest'}</Button>
        </div>
      </section>

      {offer && offer !== 'working' && (
        <section className="td-offers" aria-label="Suggested trades" data-testid="td-offers">
          <header><p><b>{offer.message}</b> <span className="muted small">Worked out by rules from the plan as it stands, not from your draft. No model is used.</span></p><Button iconOnly icon="close" variant="ghost" aria-label="Close the suggestions" onClick={() => setOffer(undefined)} /></header>
          <div className="td-offer-row">
            {offer.trades.map((s) => (
              <article key={s.kind} className="td-offer" data-testid="td-offer" data-odds={s.odds} data-moved={s.moved.join(',')}>
                <h3>{s.title}</h3>
                <p className="td-offer-odds">{percentWords(s.odds)}{!s.reaches && <span className="amber-text small"> below the goal</span>}</p>
                <p className="small">{s.why}</p>
                <p className="xsmall muted">{listIds(s.moved, 6)}</p>
                <dl className="tnum"><div><dt>Stories</dt><dd>{s.counts.stories}</dd></div><div><dt>Tests</dt><dd>{s.counts.tests}</dd></div><div><dt>Must-haves</dt><dd className={s.musts ? 'amber-text' : ''}>{s.musts}</dd></div></dl>
                <Button size="sm" onClick={() => { lay(s.moved, s.title); setOffer(undefined); }} aria-label={`Try it: ${s.title}`}>Try it</Button>
              </article>
            ))}
          </div>
        </section>
      )}

      <div className="td-notes small">
        {desk.notes.filter((_, i) => i > 0 || date === first.date).map((n) => <p key={n}>{n}</p>)}
        <p className="muted">{NOT_YET}</p>
      </div>

      <div className="td-stage">
        <Board ix={ix} moved={moved} facts={facts} date={date} picked={picked} onPick={onPick} probe={probe} endProbe={() => setPreview(undefined)} ask={onAsk} shaking={shaking} />
        {ask && <AskPanel ask={ask} ix={ix} onCancel={cancel} onGo={(next) => settle(next, ask.ids, ask.to)} />}
      </div>

      <details className="td-how"><summary>How this is worked out</summary><ul>{oddsExplained(desk.basis).map((l) => <li key={l}>{l}</li>)}</ul></details>
      <TradeLog trades={desk.trades} role={role} busy={busy} onAct={act} onShow={show} />

      <Dialog open={recording} onClose={() => setRecording(false)} title="Record this trade" description={`${count(moved.size, 'requirement')} to move after go-live, for ${longDay(date)}.`}
        footer={<><Button onClick={() => setRecording(false)}>Cancel</Button><span className="spacer" /><Button variant="primary" onClick={() => void record()} disabled={busy === 'record' || note.trim().length > MAX_NOTE}>{busy === 'record' ? 'Recording' : 'Record the trade'}</Button></>}>
        <div className="stack">
          <p>The odds go from <b>{percentWords(start)}</b> to <b>{percentWords(odds)}</b>. {count(pos.counts.stories, 'story', 'stories')}, {count(pos.counts.points, 'point')} and {count(pos.counts.tests, 'test')} go with it, and {count(pos.counts.sections, 'document section')} would need rewording.</p>
          <Names ix={ix} ids={[...moved].sort(byId)} />
          <div className="field"><label htmlFor="td-note">Why this trade, in a sentence or two</label><textarea id="td-note" className="input" rows={3} value={note} maxLength={MAX_NOTE} onChange={(e) => setNote(e.target.value)} /><span className="hint">Everyone who opens the desk can read it, with your name and role.</span></div>
          <p className="small muted">Recording changes nothing in the plan. People agree to it first, and then an author or an admin can apply it.</p>
        </div>
      </Dialog>
    </>
  );
}

function Counters({ c, still }: { c: { requirements: number; stories: number; points: number; tests: number; sections: number }; still: boolean }) {
  return (
    <div className="td-counts" role="group" aria-label="Going with it" data-testid="td-counts">
      <span className="eyebrow">Going with it</span>
      <Tick n={c.stories} one="story" many="stories" still={still} /><Tick n={c.points} one="point" still={still} /><Tick n={c.tests} one="test" still={still} /><Tick n={c.sections} one="document section" many="document sections" still={still} />
    </div>
  );
}
function Tick({ n, one, many = `${one}s`, still }: { n: number; one: string; many?: string; still: boolean }) {
  const v = useCount(n, still ? 0 : 380);
  return <span className={`td-tick ${n ? '' : 'zero'}`}><b className="tnum" aria-hidden="true">{v}</b><span className="sr-only" data-count={one}>{n}</span><span>{n === 1 ? one : many}</span></span>;
}

/** Why a card does not simply move, and the ways on. It takes the focus, and Escape leaves everything as it was. */
function AskPanel({ ask, ix, onCancel, onGo }: { ask: Ask; ix: DeskIndex; onCancel(): void; onGo(next: Set<string>): void }) {
  const box = useRef<HTMLDivElement>(null);
  const cancel = useRef(onCancel); cancel.current = onCancel;
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel.current(); } };
    document.addEventListener('keydown', esc, true);
    return () => document.removeEventListener('keydown', esc, true);
  }, [ask]);
  const one = ask.ids.length === 1; const name = one ? ask.ids[0] : count(ask.ids.length, 'card'); const it = one ? 'it' : 'them';
  const mustIds = [...ask.ids, ...('extra' in ask ? ask.extra : [])].filter((id) => ix.cards.get(id)?.priority === 'must');
  const others = 'extra' in ask ? ask.extra : [];
  const group = ask.kind === 'nothing' ? closure(ix, ask.result, ask.with) : undefined;
  return (
    <div className={`td-ask ${ask.kind}`} role="alertdialog" aria-labelledby="td-ask-h" aria-describedby="td-ask-b" ref={box} data-testid="td-ask" data-kind={ask.kind}>
      <h3 id="td-ask-h">
        <Icon name={ask.kind === 'must' ? 'alert' : 'lock'} size={16} />
        {ask.kind === 'held' ? `${name} cannot move on ${one ? 'its' : 'their'} own` : ask.kind === 'back' ? `${name} cannot come back on ${one ? 'its' : 'their'} own` : ask.kind === 'fixed' ? `${name} ${one ? 'stays' : 'stay'} after go-live` : ask.kind === 'must' ? (one ? 'This is a must-have' : `${count(mustIds.length, 'must-have')} among these cards`) : 'Nothing would go with it'}
      </h3>
      <div id="td-ask-b" className="td-ask-body">
        {(ask.kind === 'held' || ask.kind === 'back') && <>
          <ul className="td-why">{ask.holds.slice(0, 4).map((h) => <li key={h.story + h.on}>{h.sentence}</li>)}{ask.holds.length > 4 && <li className="muted">{count(ask.holds.length - 4, 'more link', 'more links')} like these.</li>}</ul>
          <p className="small">{ask.kind === 'held' ? `So ${count(others.length, 'other requirement has', 'other requirements have')} to move with ${it}${mustIds.length ? `, and ${mustIds.length === ask.ids.length + others.length ? (mustIds.length === 2 ? 'both are' : `all ${mustIds.length} are`) : `${mustIds.length} of the ${ask.ids.length + others.length} ${mustIds.length === 1 ? 'is' : 'are'}`} ${mustIds.length === 1 ? 'a must-have' : 'must-haves'}` : ''}:` : `So ${count(others.length, 'other requirement has', 'other requirements have')} to come back with ${it}:`}</p>
          <Names ix={ix} ids={others} show={5} />
        </>}
        {ask.kind === 'must' && <><Names ix={ix} ids={mustIds} show={4} /><p className="small">The sources say the release needs {one ? 'this' : 'these'}. Going live without {it} is a decision for people to make on purpose.</p></>}
        {ask.kind === 'nothing' && <p className="small">{listIds(ask.stories, 3)} {ask.stories.length === 1 ? 'is' : 'are'} also needed by {listIds(ask.with, 4)}, so {ask.stories.length === 1 ? 'it stays' : 'they stay'} before go-live and the odds do not change.</p>}
        {ask.kind === 'fixed' && <>{ask.ids.slice(0, 3).map((id) => <p key={id} className="small">{ix.cards.get(id)?.fixed?.why}</p>)}{ask.ids.some((id) => ix.cards.get(id)?.fixed?.tradeNumber) && <p className="small">To bring it back, take trade {ix.cards.get(ask.ids[0])?.fixed?.tradeNumber} out of the plan in the list below.</p>}</>}
      </div>
      <div className="td-ask-acts">
        {ask.kind === 'held' && <Button variant="primary" onClick={() => onGo(ask.result)}>Move {it} together with {others.length > 3 ? `${others.length} others` : listIds(others)}</Button>}
        {ask.kind === 'back' && <Button variant="primary" onClick={() => onGo(ask.result)}>Bring {it} back with {others.length > 3 ? `${others.length} others` : listIds(others)}</Button>}
        {ask.kind === 'must' && <Button variant="primary" onClick={() => onGo(ask.result)}>Move {it} after go-live anyway</Button>}
        {ask.kind === 'nothing' && group && <><Button variant="primary" onClick={() => onGo(group)}>Move {count(group.size - (ask.result.size - ask.ids.length), 'requirement')} together</Button><Button onClick={() => onGo(ask.result)}>Move only {name}</Button></>}
        <Button onClick={onCancel}>{ask.kind === 'fixed' ? 'Close' : 'Cancel'}</Button>
      </div>
    </div>
  );
}
