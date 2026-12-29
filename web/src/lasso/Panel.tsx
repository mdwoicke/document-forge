// The panel beside a loop: the menu, the answer, sending it on, an opened pin, and the list of pins. It follows its
// items when the page scrolls and always stays whole inside the window.
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { LASSO_ACTIONS, LASSO_LABEL, LASSO_MAX_NOTE, placeNear, selectionWords, stepOf, TEXT_ONLY, type LassoAction, type LassoAnswer, type LassoItem, type LassoPin, type Pt } from '@shared/lasso.ts';
import type { AskAnswer } from '@shared/ask.ts';
import { messageOf } from '../api/client.ts';
import { useOpener } from '../ask/open.ts';
import { askAboutThis } from '../ask/store.ts';
import { Icon, type IconName } from '../components/Icon.tsx';
import { Button, Field } from '../components/primitives.tsx';
import { copyText } from '../lib/clipboard.ts';
import { stageMeta } from '../lib/stages.ts';
import { short } from '../showme/logic.ts';
import { useShowMe } from '../showme/go.ts';
import { toast } from '../store/ui.ts';
import { lassoApi } from './api.ts';
import { find, labelsFor, linkTo } from './dom.ts';
import { closeLasso, openPin, useLasso } from './store.ts';

const ICON: Record<LassoAction, IconName> = { tests: 'target', owners: 'users', open: 'question', estimate: 'rules' };
const day = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const an = (role: string) => `${/^[aeiou]/i.test(role) ? 'an' : 'a'} ${role}`;
const screenName = (path: string) => { const s = path.split(/[/?]/)[0]; return stageMeta(s)?.label ?? s.charAt(0).toUpperCase() + s.slice(1).replace(/-/g, ' '); };

interface Props { projectKey: string; first?: DOMRect; drawn: number; at: Pt; work: DOMRect; screen: string; reload(): Promise<LassoPin[]> }

export function Panel({ projectKey: key, first, drawn, at, work, screen, reload }: Props) {
  const { selection: sel, view, answer, busy, error, pin, fresh, pins, reveal } = useLasso();
  const nav = useNavigate(); const showMe = useShowMe(key); const opener = useOpener(key, []);
  const box = useRef<HTMLDivElement>(null); const titleId = useId();
  const before = useRef(document.activeElement as HTMLElement | null);

  // ---------- place ----------
  const from = useRef<{ sel: unknown; dx: number; dy: number }>(undefined);
  const place = () => {
    const el = box.current; if (!el) return;
    let p: Pt;
    if (at.x < 0) p = first ? { x: first.left + 60, y: first.bottom + 8 } : { x: work.left + 40, y: work.top + 60 };
    else {
      if (first && from.current?.sel !== sel) from.current = { sel, dx: at.x - first.left, dy: at.y - first.top };
      p = first && from.current ? { x: first.left + from.current.dx, y: first.top + from.current.dy } : at;
    }
    const q = placeNear(p, { w: el.offsetWidth, h: el.offsetHeight }, { w: window.innerWidth, h: window.innerHeight });
    el.style.left = `${q.x}px`; el.style.top = `${q.y}px`;
  };
  useLayoutEffect(place);

  // ---------- focus: in on opening and on each new view, back to where it was on closing ----------
  useEffect(() => { (box.current?.querySelector<HTMLElement>('[data-first]') ?? box.current)?.focus({ preventScroll: true }); }, [view, sel]);
  useEffect(() => () => { const a = document.activeElement; if (!a || a === document.body) before.current?.focus?.({ preventScroll: true }); }, []);

  // ---------- actions ----------
  const ask = async (action: LassoAction) => {
    if (!sel) return;
    useLasso.setState({ view: 'answer', busy: true, error: undefined, answer: undefined });
    try {
      const a = await lassoApi.answer(key, { action, ids: sel.ids, ...(sel.text ? { text: sel.text } : {}), screen: sel.path.split(/[/?]/)[0] });
      if (useLasso.getState().selection === sel) useLasso.setState({ answer: a, busy: false });
    } catch (e) { if (useLasso.getState().selection === sel) useLasso.setState({ error: messageOf(e), busy: false }); }
    box.current?.focus({ preventScroll: true });
  };
  const save = async (extra: { note?: string; forRole?: string }): Promise<LassoPin | undefined> => {
    if (!sel) return undefined;
    try {
      const p = await lassoApi.pin(key, { ids: sel.ids, path: sel.path, ...(sel.text ? { text: sel.text } : {}), ...(sel.tab ? { tab: sel.tab } : {}), ...(answer ? { action: answer.action } : {}), ...extra });
      await reload().catch(() => { useLasso.setState((s) => ({ pins: [...s.pins, p] })); });
      return p;
    } catch (e) { toast(messageOf(e), 'red'); return undefined; }
  };
  const pinIt = async () => { const p = await save({}); if (p) { openPin(p, at); toast(`Pinned as number ${p.n}. Everyone on this project can see it.`, 'green'); } };
  const copy = async (p: LassoPin) => { const ok = await copyText(linkTo(key, p)); toast(ok ? 'The link is copied. Nothing was emailed: paste it where the person will see it.' : 'The link could not be copied. Select it in the panel and copy it by hand.', ok ? 'green' : 'amber'); };
  const askForge = () => {
    if (!sel) return;
    const steps = sel.ids.flatMap((id) => stepOf(id) ?? []);
    const ids = [...new Set(sel.ids.map((id) => stepOf(id)?.flowId ?? id))];
    // a step is not an item of its own, so the question carries its flow and the words on the step
    const labels = sel.labels.length || !steps.length ? sel.labels : labelsFor(find(), sel.ids); // an opened pin: read them off the drawing
    const words = [steps.length && labels.length ? `The ${labels.length === 1 ? 'step' : 'steps'}: ${labels.join('; ')}` : '', sel.text ?? ''].filter(Boolean).join('. ');
    askAboutThis(key, { ...(ids.length ? { ids } : {}), ...(words ? { text: short(words, 600) } : {}), screen: sel.path.split(/[/?]/)[0], lasso: true }, selectionWords(sel.ids, sel.text));
    closeLasso();
  };
  const openItem = (i: LassoItem) => {
    const step = stepOf(i.id);
    if (step) nav(`/p/${encodeURIComponent(key)}/design?tab=flows&flow=${step.flowId}`); else opener.item(i.id, { kind: i.kind === 'step' ? undefined : i.kind, title: i.title });
  };
  const show = (items: LassoItem[], question: string) => showMe({ id: `lasso-${Date.now()}`, question, blocks: [], refs: items.filter((i) => i.kind !== 'step').map((i) => ({ id: i.id, kind: i.kind, title: i.title })) } as unknown as AskAnswer);

  const words = view === 'list' ? 'Pins on this project' : sel ? selectionWords(sel.ids, sel.text) : '';
  const away = sel && view !== 'list' && view !== 'menu' && drawn === 0 && !reveal;
  const elsewhere = !!sel && sel.path.split('?')[0] !== screen;
  const back = (label: string, to: 'menu' | 'answer') => <Button size="sm" variant="ghost" onClick={() => useLasso.setState({ view: to, ...(to === 'menu' ? { answer: undefined, error: undefined } : {}) })}>{label}</Button>;

  return (
    <div ref={box} className="lasso-panel" role="dialog" aria-labelledby={titleId} tabIndex={-1} data-testid="lasso-panel" data-view={view} data-no-trace="">
      <header>
        <div>
          <h2 id={titleId} data-testid="lasso-words">{words}</h2>
          {sel && sel.total > sel.ids.length && <p className="lasso-cap" role="note">The first {sel.ids.length} of {sel.total} items. Drag a smaller box to choose others.</p>}
        </div>
        <Button size="sm" variant="ghost" icon="close" iconOnly aria-label="Close" onClick={closeLasso} />
      </header>
      {away && <p className="lasso-away" role="status">{elsewhere ? `These items are on ${screenName(sel.path)}. ` : 'These items are not drawn on this view right now. '}
        {elsewhere && <button type="button" className="lasso-link" onClick={() => nav(`/p/${encodeURIComponent(key)}/${sel.path}`)}>Go back to them</button>}</p>}

      {view === 'menu' && sel && <Menu textOnly={!sel.ids.length} ask={(a) => void ask(a)} send={() => useLasso.setState({ view: 'send' })} forge={askForge} />}

      {view === 'answer' && (
        <>
          <div className="lasso-body" aria-live="polite" aria-busy={busy}>
            {busy && <p className="muted small">Reading the project.</p>}
            {error && <p className="lasso-error" role="alert">{error}</p>}
            {answer && <Answer a={answer} open={openItem} show={show} />}
          </div>
          <footer>
            {back('Back', 'menu')}
            <Button size="sm" icon="pin" disabled={!answer} onClick={() => void pinIt()}>Pin this answer</Button>
            <Button size="sm" disabled={!answer} onClick={() => useLasso.setState({ view: 'send' })}>Send it</Button>
            <Button size="sm" onClick={askForge}>Ask Forge</Button>
          </footer>
        </>
      )}

      {view === 'send' && <Send projectKey={key} back={back('Back', answer ? 'answer' : 'menu')} save={async (x) => { const p = await save(x); if (p) { openPin(p, at); await copy(p); } }} />}

      {view === 'pin' && pin && (
        <>
          <div className="lasso-body">
            <p className="lasso-by">Pin {pin.n}{pin.forRole && <>, for <b>{pin.forRole}</b></>}. Made by {pin.mine ? 'you' : an(pin.byRole)} on {day(pin.at)}.</p>
            {pin.note && <blockquote className="lasso-note">{pin.note}</blockquote>}
            {pin.text && !pin.ids.length && <p className="lasso-quote">{pin.text}</p>}
            {pin.answer && <><p className="lasso-asof" data-testid="lasso-asof">{fresh ? `As the project is now, ${day(fresh.at)}. The pin keeps its answer from ${day(pin.answer.at)}.` : `As of ${day(pin.answer.at)}`}</p><Answer a={fresh ?? pin.answer} open={openItem} show={show} /></>}
            {error && <p className="lasso-error" role="alert">{error}</p>}
            <Field label="Link to this pin" htmlFor={`${titleId}-l`}><input id={`${titleId}-l`} className="input" readOnly value={linkTo(key, pin)} data-testid="lasso-link" onFocus={(e) => e.currentTarget.select()} /></Field>
          </div>
          <footer>
            {pin.action && <Button size="sm" icon="refresh" disabled={busy} onClick={() => {
              useLasso.setState({ busy: true, error: undefined });
              lassoApi.answer(key, { action: pin.action!, ids: pin.ids }).then((a) => { if (useLasso.getState().pin === pin) useLasso.setState({ fresh: a, busy: false }); }, (e) => { if (useLasso.getState().pin === pin) useLasso.setState({ error: messageOf(e), busy: false }); });
            }}>Refresh</Button>}
            <Button size="sm" icon="copy" onClick={() => void copy(pin)}>Copy link</Button>
            <Button size="sm" onClick={askForge}>Ask Forge</Button>
            {pin.canRemove && <Button size="sm" variant="ghost" icon="trash" onClick={() => {
              lassoApi.unpin(key, pin.id).then(() => { useLasso.setState((s) => ({ pins: s.pins.filter((p) => p.id !== pin.id) })); closeLasso(); toast('The pin is removed for everyone.', 'neutral'); }, (e) => toast(messageOf(e), 'red'));
            }}>Remove</Button>}
          </footer>
        </>
      )}

      {view === 'list' && <List pins={pins} open={(p) => { closeLasso(); nav(`/p/${encodeURIComponent(key)}/${p.path}${p.path.includes('?') ? '&' : '?'}lasso=${encodeURIComponent(p.id)}`); }} />}
    </div>
  );
}

function Menu({ textOnly, ask, send, forge }: { textOnly: boolean; ask(a: LassoAction): void; send(): void; forge(): void }) {
  const list = useRef<HTMLDivElement>(null);
  const onKey = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!step && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const all = [...list.current!.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)')]; const i = all.indexOf(document.activeElement as HTMLElement);
    all[e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : (i + step + all.length) % all.length]?.focus();
  };
  const row = (id: string, icon: IconName, label: ReactNode, run: () => void, isFirst: boolean, off = false) => (
    <button key={id} type="button" role="menuitem" data-testid={`lasso-${id}`} data-first={isFirst || undefined} disabled={off} onClick={run}><Icon name={icon} />{label}</button>
  );
  return (
    <>
      {textOnly && <p className="lasso-away">{TEXT_ONLY}</p>}
      <div ref={list} className="lasso-menu" role="menu" aria-label="Ask about this selection" onKeyDown={onKey}>
        {!textOnly && LASSO_ACTIONS.map((a, i) => row(a, ICON[a], LASSO_LABEL[a], () => ask(a), i === 0))}
        {row('send', 'thread', 'Send it to someone', send, false)}
        {row('forge', 'sparkle', textOnly ? 'Ask Forge about these words' : 'Ask Forge about it', forge, textOnly)}
      </div>
    </>
  );
}

function Answer({ a, open, show }: { a: LassoAnswer; open(i: LassoItem): void; show(items: LassoItem[], question: string): void }) {
  return (
    <div className="lasso-answer" data-testid="lasso-answer">
      <h3>{a.title}</h3>
      <p className="lasso-head" data-testid="lasso-headline">{a.headline}</p>
      {a.totals.length > 1 && <dl className="lasso-totals">{a.totals.map((t) => <div key={t.label}><dd className="num">{t.value}</dd><dt>{t.label}</dt></div>)}</dl>}
      {a.groups.map((g) => (
        <section key={g.title} data-group={g.title}>
          <div className="lasso-gh"><h4>{g.title} <span className="num">{g.total}</span></h4>
            {g.items.some((i) => i.kind !== 'step') && <button type="button" className="lasso-link" onClick={() => show(g.items, `${a.title}: ${g.title}`)} aria-label={`Show me ${g.title} on the page`}>Show me</button>}</div>
          {g.note && <p className="xsmall muted">{g.note}</p>}
          <ul>{g.items.map((i) => (
            <li key={i.id}><button type="button" onClick={() => open(i)} data-lasso-item={i.id} {...(i.kind === 'step' ? {} : { 'data-move-id': i.id, 'data-move-title': i.title })} data-tone={i.tone}>
              <span className="id">{i.kind === 'step' ? `Step of ${stepOf(i.id)?.flowId}` : i.id}</span><span className="lasso-t">{i.title}</span>{i.note && <span className="lasso-n">{i.note}</span>}
            </button></li>))}</ul>
          {g.total > g.items.length && <p className="xsmall muted">The first {g.items.length} of {g.total} are listed.</p>}
        </section>
      ))}
      {a.notes.length > 0 && <ul className="lasso-notes" aria-label="What this rests on">{a.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
    </div>
  );
}

function Send({ projectKey, back, save }: { projectKey: string; back: ReactNode; save(x: { note?: string; forRole?: string }): Promise<void> }) {
  const id = useId();
  const [roles, setRoles] = useState<string[]>(); const [err, setErr] = useState('');
  const [role, setRole] = useState(''); const [note, setNote] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => { let live = true; lassoApi.roles(projectKey).then((r) => { if (live) setRoles(r.roles); }, (e) => { if (live) setErr(messageOf(e)); }); return () => { live = false; }; }, [projectKey]);
  return (
    <form className="lasso-form" onSubmit={(e) => { e.preventDefault(); if (busy || !role) return; setBusy(true); void save({ forRole: role, ...(note.trim() ? { note: note.trim() } : {}) }).finally(() => setBusy(false)); }}>
      <div className="lasso-body">
        <p className="small">This pins the selection for a role and copies a link to it. Nothing is emailed: you paste the link where the person will see it.</p>
        {err && <p className="lasso-error" role="alert">{err}</p>}
        <Field label="Who is it for" htmlFor={`${id}-r`}>
          <select id={`${id}-r`} className="select" data-first="" value={role} onChange={(e) => setRole(e.target.value)} data-testid="lasso-role">
            <option value="">{roles ? 'Choose a role' : 'Reading the roles'}</option>{roles?.map((r) => <option key={r}>{r}</option>)}
          </select>
        </Field>
        <Field label="Note (optional)" htmlFor={`${id}-n`}><textarea id={`${id}-n`} className="textarea" rows={3} maxLength={LASSO_MAX_NOTE} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
      <footer>{back}<Button size="sm" variant="primary" type="submit" disabled={!role || busy} data-testid="lasso-send-go">Pin and copy the link</Button></footer>
    </form>
  );
}

function List({ pins, open }: { pins: LassoPin[]; open(p: LassoPin): void }) {
  const [role, setRole] = useState('');
  const roles = useMemo(() => [...new Set(pins.flatMap((p) => p.forRole ?? []))].sort(), [pins]);
  const shown = pins.filter((p) => !role || p.forRole === role).slice().reverse();
  return (
    <div className="lasso-body">
      {roles.length > 0 && <select className="select" aria-label="Show pins for a role" data-first="" value={role} onChange={(e) => setRole(e.target.value)}><option value="">All pins</option>{roles.map((r) => <option key={r} value={r}>For {r}</option>)}</select>}
      {!shown.length && <p className="muted small">There are no pins here.</p>}
      <ul className="lasso-list">{shown.map((p) => (
        <li key={p.id}><button type="button" onClick={() => open(p)}><span className="num">{p.n}</span><span className="lasso-t">{p.action ? LASSO_LABEL[p.action] : 'Selection'}: {selectionWords(p.ids, p.text)}</span>
          <span className="lasso-n">{screenName(p.path)}{p.forRole ? `, for ${p.forRole}` : ''}, {day(p.at)}{p.note ? `. ${short(p.note, 80)}` : ''}</span></button></li>))}</ul>
    </div>
  );
}
