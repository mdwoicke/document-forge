// Quick-fire cards (#/p/KEY/quickfire): vague requirements one at a time, each with two readings tried on the same made-up
// case. Pick one, flag it for discussion or skip it, and the next card slides in. Every answer can be undone here, at once
// or later. The rules for cards, answers and undo are the server's (server/src/quickfire); this screen only shows them.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { refOf, releasedText, summaryText, workText, type QuickCard, type QuickDeck, type ReadingKey } from '@shared/quickfire.ts';
import { messageOf } from '../../api/client.ts';
import { Button, Callout, PageHead, plural } from '../../components/primitives.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import { isTyping } from '../../shell/keyboard.ts';
import { useOnGraphChange } from '../../store/removal.ts';
import { can, useRole, whyNot } from '../../store/session.ts';
import { useTrace } from '../../store/trace.ts';
import { useUi } from '../../store/ui.ts';
import { Card, KeyHints, type Leaving } from './Card.tsx';
import { copy, Side } from './Side.tsx';
import { quickfireApi, type CardAct } from './quickfire-api.ts';
import '../../styles/quickfire.css';

/** How long a card is on screen before it can be picked. */
const ARM_MS = 700;
const LEAVE_MS = 200;
const STRIP_MS = 9000;
const LEDE = 'Each card shows one vague requirement tried on the same case in two ways. Pick the one that is right.';
const wait = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });

export default function QuickFireScreen() {
  const key = useParams().key ?? '';
  return <Deck key={key} projectKey={key} />;
}

interface Last { cardId: string; act: CardAct; text: string }

function Deck({ projectKey: key }: { projectKey: string }) {
  const role = useRole(); const no = can.decide(role) ? undefined : whyNot.answer(role);
  const [deck, setDeck] = useState<QuickDeck>(); const [err, setErr] = useState<string>(); const [said, setSaid] = useState('');
  const [busy, setBusy] = useState(false); const [leaving, setLeaving] = useState<Leaving>(); const [flagging, setFlagging] = useState(false);
  const [currentId, setCurrentId] = useState<string>(); const [last, setLast] = useState<Last>(); const [strip, setStrip] = useState(false);
  const cardRef = useRef<HTMLElement>(null); const endRef = useRef<HTMLHeadingElement>(null); const main = useRef<HTMLDivElement>(null);

  // ---- the newest request wins: a slow reload must not put back the deck from before a pick ----
  const asked = useRef(0); const shown = useRef(0); const working = useRef(false);
  const take = useCallback(async (call: () => Promise<QuickDeck>) => {
    const n = ++asked.current; const d = await call();
    if (n > shown.current) { shown.current = n; setDeck(d); }
    return d;
  }, []);
  const load = useCallback(async () => { try { await take(() => quickfireApi.deck(key)); setErr(undefined); } catch (e) { setErr(messageOf(e)); } }, [key, take]);
  useEffect(() => { void load(); }, [load]);
  useOnGraphChange(() => { if (!working.current) void load(); });
  const running = !!deck?.job?.running;
  useEffect(() => { if (!running) return; const t = setInterval(() => { if (!working.current) void load(); }, 1500); return () => clearInterval(t); }, [running, load]);

  const ready = deck?.cards.filter((c) => c.state === 'ready') ?? [];
  // the place is kept by position when a card leaves, so the next one takes it
  const spot = useRef(0); const found = ready.findIndex((c) => c.id === currentId);
  const at = found >= 0 ? found : Math.min(spot.current, Math.max(0, ready.length - 1));
  spot.current = at; const card = ready[at] as QuickCard | undefined;

  const [armedId, setArmedId] = useState<string>();
  useEffect(() => { setFlagging(false); setArmedId(undefined); if (!card) return; const t = setTimeout(() => setArmedId(card.id), ARM_MS); return () => clearTimeout(t); }, [card?.id]);
  const armed = !!card && armedId === card.id;
  useEffect(() => { if (!strip) return; const t = setTimeout(() => setStrip(false), STRIP_MS); return () => clearTimeout(t); }, [strip, last]);

  // after an action the keys must keep working, so the focus goes to the card that came in, or to the end of the deck
  const refocus = useRef(false);
  useEffect(() => { if (!refocus.current || busy) return; refocus.current = false; (cardRef.current ?? endRef.current)?.focus({ preventScroll: true }); });

  const act = async (c: QuickCard, what: CardAct, o: { reading?: ReadingKey; note?: string; out?: Leaving; show?: boolean } = {}) => {
    if (no || working.current) return;
    working.current = true; setBusy(true); setErr(undefined); if (o.out) setLeaving(o.out);
    try {
      const n = ++asked.current;
      const [d] = await Promise.all([quickfireApi.act(key, c.id, what, { reading: o.reading, note: o.note }), o.out ? wait(LEAVE_MS) : undefined]);
      shown.current = Math.max(shown.current, n); setDeck(d); useTrace.getState().invalidate();
      setCurrentId(o.show ? c.id : undefined);
      const now = d.cards.find((x) => x.id === c.id); const ref = c.questionId ?? now?.pick?.questionId ?? refOf(c);
      const text = what === 'pick' && now?.pick ? `${ref} answered: ${c.readings[now.pick.reading].label}. ${releasedText(now.pick.released, now.pick.added)}`
        : what === 'undo' ? `The answer to ${ref} was undone. ${c.pick?.added ? 'The question it had added was removed.' : 'The question is as it was before.'}`
          : what === 'flag' ? `${ref} is flagged for discussion. The question was not changed.` : what === 'skip' ? `${ref} was skipped for now.` : `${ref} is back in the deck.`;
      setLast({ cardId: c.id, act: what, text }); setStrip(true); setSaid(text);
    } catch (e) {
      setErr(messageOf(e)); setSaid(messageOf(e));
      try { await take(() => quickfireApi.deck(key)); } catch { /* the message above already says what went wrong */ }
    } finally { working.current = false; refocus.current = true; setLeaving(undefined); setFlagging(false); setBusy(false); }
  };
  const pick = (r: ReadingKey) => { if (card && armed) void act(card, 'pick', { reading: r, out: r }); };
  const undoable = last && last.act !== 'undo' && last.act !== 'return' ? deck?.cards.find((c) => c.id === last.cardId && (last.act === 'pick' ? c.state === 'picked' && !c.pick?.noUndo : c.state === (last.act === 'flag' ? 'flagged' : 'skipped'))) : undefined;
  const undoLast = () => { if (undoable) void act(undoable, last!.act === 'pick' ? 'undo' : 'return', { show: true }); else setSaid('There is nothing to undo.'); };

  const deal = async (mode: 'rules' | 'model') => {
    if (no || working.current) return;
    working.current = true; setBusy(true); setErr(undefined);
    try { const d = await take(() => quickfireApi.deal(key, mode)); setSaid(mode === 'model' ? 'The model is drafting cards.' : `${plural(d.counts.ready, 'card')} in the deck.`); refocus.current = true; } catch (e) { setErr(messageOf(e)); setSaid(messageOf(e)); } finally { working.current = false; setBusy(false); }
  };

  // ---- keys: only while the deck, or nothing at all, has the focus ----
  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || !card && e.key.toLowerCase() !== 'u') return;
    const el = document.activeElement; const inDeck = !!el && !!main.current?.contains(el);
    if (isTyping(el) || !(inDeck || !el || el === document.body || el.id === 'main') || useUi.getState().paletteOpen || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
    if (e.repeat && (e.key === 'Enter' || e.key === ' ') && el?.closest('.qf-choice')) { e.preventDefault(); e.stopImmediatePropagation(); return; }
    const k = e.key.toLowerCase();
    const run = k === '1' || k === 'arrowleft' ? () => pick('A') : k === '2' || k === 'arrowright' ? () => pick('B') : k === 'f' ? () => setFlagging(true) : k === 's' ? () => { if (card) void act(card, 'skip', { out: 'aside' }); } : k === 'u' ? undoLast : undefined;
    if (!run) return;
    e.preventDefault(); e.stopImmediatePropagation();
    // a key held down is one press: it must not answer the next card too
    if (e.repeat) return;
    if (no) { setSaid(no); return; }
    if (!working.current) run();
  };
  const keyRef = useRef(onKey); keyRef.current = onKey;
  useEffect(() => { const f = (e: KeyboardEvent) => keyRef.current(e); window.addEventListener('keydown', f, true); return () => window.removeEventListener('keydown', f, true); }, []);

  if (!deck) return <div className="stack qf"><PageHead title="Quick-fire cards" lede={LEDE} />{err ? <ErrorState message={err} onRetry={() => void load()} /> : <Loading variant="page" label="Loading the cards" />}</div>;

  const { counts, work, model, job } = deck; const any = counts.dealt > 0;
  const modelBtn = model.available && !running && model.questions > 0 && <Button icon="sparkle" disabledReason={no} disabled={busy} onClick={() => void deal('model')} data-testid="qf-deal-model" title={`Asks ${model.label ?? 'the model'} to draft examples for ${plural(model.questions, 'question')}. No question is changed.`}>Deal with the model</Button>;
  const dealBtn = (primary: boolean) => <Button variant={primary ? 'primary' : 'default'} icon={primary ? 'sparkle' : 'refresh'} disabledReason={no} disabled={busy} onClick={() => void deal('rules')} data-testid="qf-deal">{primary ? 'Deal the cards' : counts.toDeal ? `Deal ${counts.toDeal} more` : 'Deal again'}</Button>;
  const browse = (d: 1 | -1) => { const c = ready[at + d]; if (c) setCurrentId(c.id); };

  return (
    <div className="stack qf" data-testid="quickfire">
      <PageHead title="Quick-fire cards" lede={LEDE} actions={deck.dealt ? <>{modelBtn}{dealBtn(false)}</> : undefined} />
      <p className="sr-only" role="status" aria-live="polite" data-testid="qf-said">{said}</p>
      {any && <Progress deck={deck} />}
      {job && (job.running || job.error || job.done > 0) && <JobNote deck={deck} no={no} onStop={() => void take(() => quickfireApi.stop(key)).catch((e) => setErr(messageOf(e)))} />}
      {err && <Callout tone="red">{err} <Button size="sm" onClick={() => void load()}>Reload the deck</Button></Callout>}
      <div className="qf-cols">
        <div className="qf-main" ref={main}>
          {any && <div className="qf-row">
            {strip && last ? <div className="qf-strip" data-testid="qf-strip"><span>{last.text}</span>{undoable && <Button size="sm" icon="restore" kbd="U" disabledReason={no} disabled={busy} onClick={undoLast} data-testid="qf-undo">Undo</Button>}</div> : card && !no && <KeyHints />}
          </div>}
          {!deck.dealt ? (
            <Empty icon="sparkle" title="No cards dealt yet" why={counts.toDeal ? `The rules found ${plural(counts.toDeal, 'card')} in this project's open questions and requirements. Dealing them changes nothing until you pick an answer.` : 'The rules found no question or requirement here with two clear readings.'} action={dealBtn(true)} secondary={modelBtn} />
          ) : card ? (
            <>
              <Card key={card.id} ref={cardRef} card={card} projectKey={key} place={`Card ${at + 1} of ${ready.length}`} armed={armed} busy={busy} leaving={leaving} modelOn={model.available} no={no} flagging={flagging}
                onPick={pick} onFlagging={(open) => { setFlagging(open); if (!open) refocus.current = true; }} onFlag={(note) => void act(card, 'flag', { note, out: 'aside' })} onSkip={() => void act(card, 'skip', { out: 'aside' })} />
              {ready.length > 1 && <div className="qf-browse"><Button size="sm" variant="ghost" icon="arrowLeft" disabled={at === 0 || busy} onClick={() => browse(-1)} aria-label="Look at the card before">Before</Button><Button size="sm" variant="ghost" icon="arrowRight" disabled={at >= ready.length - 1 || busy} onClick={() => browse(1)} aria-label="Look at the next card" data-testid="qf-next">Next</Button></div>}
            </>
          ) : any ? (
            <section className="qf-end" data-testid="qf-finish">
              <h2 ref={endRef} tabIndex={-1}>That is the whole deck</h2>
              <dl>
                <div><dt>Settled</dt><dd>{counts.picked}</dd></div><div><dt>For discussion</dt><dd>{counts.flagged}</dd></div><div><dt>Skipped</dt><dd>{counts.skipped}</dd></div>
              </dl>
              <p data-testid="qf-finish-work">{workText(work, counts.picked)}</p>
              {deck.notSuited.length > 0 && <p className="muted">{plural(deck.notSuited.length, 'question')} did not suit a card and still {deck.notSuited.length === 1 ? 'needs' : 'need'} an answer.</p>}
              <div className="actions"><Button variant="primary" icon="copy" onClick={() => void copy(summaryText(deck), 'The summary')} data-testid="qf-summary">Copy summary</Button><Link className="btn" to={`/p/${key}/questions`}>Open the Questions screen</Link></div>
              <p className="xsmall muted">The summary names people by role.</p>
            </section>
          ) : (
            <Empty icon="question" title="Nothing here suits a card" why="No open question or requirement has two clear readings, so there is nothing to pick between." action={<Link className="btn" to={`/p/${key}/questions`}>Open the Questions screen</Link>} secondary={modelBtn} />
          )}
        </div>
        <Side deck={deck} projectKey={key} no={no} busy={busy} onUndo={(c) => void act(c, 'undo', { show: true })} onReturn={(c) => void act(c, 'return', { show: true })} />
      </div>
    </div>
  );
}

function Progress({ deck: { counts, work } }: { deck: QuickDeck }) {
  const share = (n: number, of: number) => (of ? `${(n / of) * 100}%` : '0%');
  return (
    <div className="qf-progress" data-testid="qf-progress">
      <div>
        <p><strong data-testid="qf-settled-count">{counts.picked} of {counts.dealt}</strong> settled{counts.flagged > 0 && `, ${counts.flagged} for discussion`}{counts.skipped > 0 && `, ${counts.skipped} skipped`}</p>
        <div className="qf-bar" role="progressbar" aria-label="Cards settled" aria-valuemin={0} aria-valuemax={counts.dealt} aria-valuenow={counts.picked}><span style={{ width: share(counts.picked, counts.dealt) }} /></div>
      </div>
      <div>
        <p><strong>Blocked work</strong> <span data-testid="qf-released">{workText(work, counts.picked)}</span></p>
        {work.heldStories > 0 && <div className="qf-bar work" role="progressbar" aria-label="Stories released" aria-valuemin={0} aria-valuemax={work.heldStories} aria-valuenow={work.releasedStories}><span style={{ width: share(work.releasedStories, work.heldStories) }} /></div>}
      </div>
    </div>
  );
}

function JobNote({ deck, no, onStop }: { deck: QuickDeck; no?: string; onStop(): void }) {
  const j = deck.job!;
  if (j.running) return <Callout icon="sparkle">The model is reading {plural(j.total, 'question')}: {j.done} done, {plural(j.dealt, 'card')} drafted. You can carry on with the deck meanwhile. <Button size="sm" disabledReason={no} disabled={j.stopped} onClick={onStop}>Stop</Button></Callout>;
  const got = `The model drafted ${plural(j.dealt, 'card')} and found ${plural(j.notSuited, 'question')} not suited.${j.rejected ? ` ${plural(j.rejected, 'reply', 'replies')} did not pass the checks and ${j.rejected === 1 ? 'was' : 'were'} left out.` : ''}`;
  return <Callout tone={j.error ? 'amber' : undefined}>{j.stopped ? 'Stopped. ' : ''}{j.error ? `${j.error} ` : ''}{got}</Callout>;
}
