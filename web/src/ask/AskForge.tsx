// Ask Forge: the floating project chat. Mounted once in the shell's overlays, on project pages and plain pages alike.
// Closed, it is a pill at the bottom right of the work area; open, a panel in the same corner (the whole screen on a
// phone). dock.ts decides where both go so the approval gate, the "Next" bar, the trace strip and the source panel stay
// free, and moves the toasts out of the way. It sits above the app's menus and below its dialogs (see ask.css).
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ASK_MAX_QUESTION } from '@shared/ask.ts';
import type { AskAbout } from '@shared/ask.ts';
import { Icon } from '../components/Icon.tsx';
import { Button } from '../components/primitives.tsx';
import { place, PHONE, type Dock } from './dock.ts';
import { AskMark, Header } from './Header.tsx';
import { onEscape } from './keys.ts';
import { kindOfId } from './ids.ts';
import { answerLead } from './plain.ts';
import { AllQuestions, Welcome, type AskFn } from './Questions.tsx';
import { closeAsk, dropAbout, followApp, loadProjects, loadTalk, openAsk, sendQuestion, setDraft, useAsk } from './store.ts';
import { Guard, Thread } from './Thread.tsx';
import { aboutWords, questionsAbout } from '../showme/logic.ts';
import './ask.css';
import '../styles/showme.css';

/** Follows the free part of the work area as the gate, the trace strip, the source panel and the window change. */
function useDock(wide: boolean, open: boolean): Dock | undefined {
  const [dock, setDock] = useState<Dock>();
  useLayoutEffect(() => {
    let frame = 0;
    const read = () => {
      const area = document.querySelector('.app > .work > .work-scroll')?.getBoundingClientRect();
      if (!area) return;
      const vw = document.documentElement.clientWidth, vh = window.innerHeight;
      const bars = [...document.querySelectorAll('.app > .work > .gate-slot, .app > .work > .gate')].map((e) => e.getBoundingClientRect().top);
      const strip = document.querySelector('.app > .work > .lineage:not(.size-full)');
      const traceHead = strip ? (strip.querySelector('.lineage-head') ?? strip).getBoundingClientRect().bottom : undefined;
      const next = place({ vw, vh, top: area.top, right: area.right, bottom: area.bottom, gateTop: Math.min(vh, ...bars), traceHead }, wide, open);
      setDock((d) => (JSON.stringify(d) === JSON.stringify(next) ? d : next));
      const root = document.documentElement.style;
      const t = next.toasts;
      root.setProperty('--ask-toast-right', `${t.right}px`);
      root.setProperty('--ask-toast-top', 'top' in t ? `${t.top}px` : 'auto');
      root.setProperty('--ask-toast-bottom', 'bottom' in t ? `${t.bottom}px` : 'auto');
      const v = window.visualViewport; // on a phone the keyboard takes part of the screen
      root.setProperty('--ask-vh', `${Math.round(v?.height ?? vh)}px`);
      root.setProperty('--ask-vt', `${Math.round(v?.offsetTop ?? 0)}px`);
    };
    const soon = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(read); };
    read();
    const work = document.querySelector('.app > .work');
    const sizes = new ResizeObserver(soon);
    const watch = () => { sizes.disconnect(); if (work) { sizes.observe(work); for (const c of work.children) sizes.observe(c); } };
    watch();
    const parts = new MutationObserver(() => { watch(); soon(); });
    if (work) parts.observe(work, { childList: true, attributes: true, subtree: false });
    window.addEventListener('resize', soon);
    window.visualViewport?.addEventListener('resize', soon);
    window.visualViewport?.addEventListener('scroll', soon);
    return () => {
      cancelAnimationFrame(frame); sizes.disconnect(); parts.disconnect(); window.removeEventListener('resize', soon);
      window.visualViewport?.removeEventListener('resize', soon); window.visualViewport?.removeEventListener('scroll', soon);
    };
  }, [wide, open]);
  return dock;
}

/** Set when the panel goes away with the focus in it, because the shell around it was swapped: the next one takes it back. */
let heldFocus = false;
/** Set by closing the panel: the pill that appears takes the focus. */
let toPill = false;

export function AskForge() {
  return <Guard fallback={null}><Widget /></Guard>;
}

function Widget() {
  const { key: appKey } = useParams();
  const open = useAsk((s) => s.open);
  const wide = useAsk((s) => s.wide);
  const dock = useDock(wide, open);
  useEffect(() => followApp(appKey), [appKey]);
  useEffect(() => {
    const el = document.documentElement;
    el.dataset.ask = open ? 'open' : 'closed';
    return () => { delete el.dataset.ask; };
  }, [open]);
  if (!dock) return null;
  return open ? <Panel dock={dock} appKey={appKey} /> : <Pill dock={dock} />;
}

function Pill({ dock }: { dock: Dock }) {
  const busy = useAsk((s) => !!s.running);
  const unread = useAsk((s) => s.unread);
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (toPill) { toPill = false; ref.current?.focus({ preventScroll: true }); } }, []);
  const state = busy ? 'An answer is on its way.' : unread ? 'A new answer is ready.' : '';
  return (
    <button ref={ref} type="button" className={`ask-pill ${busy ? 'busy' : unread ? 'unread' : ''}`} style={dock.pill} aria-haspopup="dialog" aria-expanded={false} data-testid="ask-pill"
      aria-label={`Ask Forge${state ? `. ${state}` : ''}`} title="Ask anything about a project" onClick={openAsk}>
      <AskMark /><span>Ask Forge</span>{(busy || unread) && <i className="mark" aria-hidden="true" />}
    </button>
  );
}

function Panel({ dock, appKey }: { dock: Dock; appKey?: string }) {
  const nav = useNavigate();
  const { motion, picked, projects, talks, running, failed, wide, nudge } = useAsk();
  const talk = picked ? talks[picked] : undefined;
  const project = projects?.find((p) => p.key === picked);
  const ready = !!project;
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const titleId = useId();
  const [inside, setInside] = useState(false);
  const [all, setAll] = useState(false);
  const { phone } = dock;

  // On a phone the keyboard would cover the ready-made questions, so there the panel takes the focus and the box waits for a tap.
  const toInput = useCallback(() => { (window.innerWidth <= PHONE ? root.current : input.current)?.focus({ preventScroll: true }); }, []);

  useEffect(() => { void loadProjects(); }, []);
  useEffect(() => { if (picked && ready) void loadTalk(picked); }, [picked, ready]);
  useEffect(() => { setAll(false); }, [picked]);
  // something on the page was picked to ask about: the box is next, whatever the chat was showing
  const nudged = useRef(nudge);
  useEffect(() => { if (nudged.current === nudge) return; nudged.current = nudge; setAll(false); toInput(); }, [nudge, toInput]);
  useEffect(() => onEscape(() => { toPill = true; closeAsk(); }), []);
  useLayoutEffect(() => {
    const el = root.current!;
    if (useAsk.getState().motion === 'in') toInput(); else if (heldFocus) el.focus({ preventScroll: true });
    heldFocus = false;
    // a pressed chip or button that goes away would drop the focus on the page, where a letter is a shortcut
    let held: Element | null = el.contains(document.activeElement) ? document.activeElement : null;
    const track = (e: FocusEvent) => { held = e.type === 'focusin' ? (e.target as Element) : e.relatedTarget && !el.contains(e.relatedTarget as Node) ? null : held; };
    const gone = new MutationObserver(() => { if (held && !held.isConnected && document.activeElement === document.body) { held = null; toInput(); } });
    const outside = (e: PointerEvent) => { if (!el.contains(e.target as Node)) held = null; };
    el.addEventListener('focusin', track); el.addEventListener('focusout', track); document.addEventListener('pointerdown', outside, true);
    gone.observe(el, { childList: true, subtree: true });
    return () => { heldFocus = el.contains(document.activeElement) && useAsk.getState().motion !== 'out'; if (el.contains(document.activeElement)) toPill = true; el.removeEventListener('focusin', track); el.removeEventListener('focusout', track); document.removeEventListener('pointerdown', outside, true); gone.disconnect(); };
  }, [toInput]);

  const run = running && running.key === picked ? running : undefined;
  const fail = picked ? failed[picked] : undefined;
  const turns = talk?.turns ?? [];
  const off = !!running || !ready;
  const busyWhy = run ? 'Answering. You can ask again when this one is done.' : running ? `Still answering your question about ${projects?.find((p) => p.key === running.key)?.name ?? running.key}.` : undefined;

  const ask = useCallback<AskFn>((question, id, about) => {
    const s = useAsk.getState();
    if (!s.picked || s.running) return;
    setAll(false); toInput();
    if (about) dropAbout(s.picked);
    void sendQuestion(s.picked, question, id, about);
  }, [toInput]);

  // said once, when it lands; not when an old conversation is opened
  const [news, setNews] = useState('');
  const seen = useRef(running);
  useEffect(() => {
    const before = seen.current; seen.current = running;
    if (running) setNews(running.step ?? 'Working on it');
    else if (before) { const f = failed[before.key]; const a = talks[before.key]?.turns?.at(-1)?.answer; setNews(f ? f.message : a ? `The answer is ready. ${answerLead(a)}` : ''); }
  }, [running]); // eslint-disable-line react-hooks/exhaustive-deps

  const onKeyDown = (e: KeyboardEvent) => {
    // keys.ts has already dealt with the listeners that run first; this one stops the rest. Ctrl+K still opens the palette.
    if (e.key === 'Tab' && phone && root.current) {
      const f = [...root.current.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input, textarea, summary, [tabindex="0"]')].filter((x) => x.offsetParent !== null);
      const edge = e.shiftKey ? f[0] : f[f.length - 1];
      if (f.length && (document.activeElement === edge || (e.shiftKey && document.activeElement === root.current))) { e.preventDefault(); (e.shiftKey ? f[f.length - 1] : f[0]).focus(); }
    }
    if (!e.ctrlKey && !e.metaKey && !(e.altKey && e.key === 'ArrowLeft')) e.stopPropagation();
  };

  const style = phone ? undefined : { right: dock.panel.right, bottom: dock.panel.bottom, width: dock.panel.width, height: dock.panel.height };
  const empty = !turns.length && !run && !fail;
  return (
    // The role: several screens and the global keys stand down whenever `[role="dialog"]` matches anything on the page,
    // because until now a dialog was always in the way. This panel stays open beside the work, so while the focus is
    // outside it the attribute carries a second, fallback role: still a dialog to a screen reader (the first role a
    // browser knows is the one used), but no match for that exact selector, and Esc goes on clearing the trace.
    <div ref={root} className={`ask-panel ${phone ? 'phone' : ''} ${wide && !phone ? 'wide' : ''} ${!phone && dock.panel.height < 400 ? 'short' : ''} ${motion ? `is-${motion}` : ''}`} style={style} role={inside || phone ? 'dialog' : 'dialog region'}
      aria-modal={phone || undefined} aria-labelledby={titleId} tabIndex={-1} data-ask-panel="" data-testid="ask-panel" onKeyDown={onKeyDown}
      onFocus={() => setInside(true)} onBlur={(e) => { if (!root.current?.contains(e.relatedTarget as Node)) setInside(false); }}
      onAnimationEnd={(e) => { if (e.target === e.currentTarget && motion === 'in') useAsk.setState({ motion: undefined }); }}>
      <Header titleId={titleId} appKey={appKey} phone={phone} canClear={!empty} onCleared={toInput} />
      <div className="ask-body">
        {all && talk?.suggest ? <AllQuestions suggest={talk.suggest} off={off} onAsk={ask} onBack={() => { setAll(false); toInput(); }} />
          : talk?.error && !talk.turns ? <div className="ask-fail red"><Icon name="alert" /><p>Your conversation could not be loaded. {talk.error}</p><Button size="sm" icon="refresh" onClick={() => void loadTalk(picked!)}>Try again</Button></div>
            : !ready || (talk?.turns === undefined && !run) ? (projects && !projects.length ? <Welcome off onAsk={ask} onAll={() => {}} onRetry={() => {}} onIntake={() => {}} /> : <Waiting />)
              : empty ? <Welcome project={project} suggest={talk?.suggest} error={talk?.suggestError} off={off} onAsk={ask} onAll={() => setAll(true)} onRetry={() => void loadTalk(picked!)} onIntake={() => { nav(`/p/${encodeURIComponent(picked!)}/intake`); if (phone) closeAsk(); }} />
                : <Thread key={picked} projectKey={picked!} turns={turns} run={run} fail={fail} off={off} onAsk={ask} />}
      </div>
      <Composer key={picked ?? 'none'} box={input} projectKey={picked} draft={talk?.draft ?? ''} about={talk?.about} aboutTitle={talk?.aboutTitle} why={!ready ? 'Choose a project first.' : busyWhy} notice={talk?.suggest?.model.available === false ? talk.suggest.model.notice ?? 'No model is connected, so typed questions show the closest data.' : undefined}
        onAsk={ask} showAll={!empty && !all && !!talk?.suggest?.groups.length} onAll={() => setAll(true)} />
      <div className="sr-only" aria-live="polite" data-testid="ask-live">{news}</div>
    </div>
  );
}

function Waiting() {
  return <div className="ask-wait" role="status" aria-label="Loading the conversation"><i className="sk" style={{ width: '70%' }} /><i className="sk" style={{ width: '92%' }} /><i className="sk" style={{ width: '58%' }} /><i className="sk block" /></div>;
}

function Composer({ box, projectKey, draft, about, aboutTitle, why, notice, onAsk, showAll, onAll }: { box: RefObject<HTMLTextAreaElement>; projectKey?: string; draft: string; about?: AskAbout; aboutTitle?: string; why?: string; notice?: string; onAsk: AskFn; showAll: boolean; onAll: () => void }) {
  const whyId = useId();
  const text = draft;
  const left = ASK_MAX_QUESTION - text.length;
  useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    const fit = () => { el.style.height = 'auto'; el.style.height = `${el.scrollHeight + 2}px`; }; // max-height in ask.css is five lines
    fit();
    let w = el.clientWidth;
    const ro = new ResizeObserver(() => { if (el.clientWidth !== w) { w = el.clientWidth; fit(); } });
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, box]);
  const send = () => { if (why || !text.trim() || !projectKey) return; setDraft(projectKey, ''); onAsk(text, undefined, about); };
  return (
    <form className="ask-form" onSubmit={(e) => { e.preventDefault(); send(); }}>
      {notice && <p className="ask-model-note"><Icon name="sparkOff" size={13} />{notice}</p>}
      {about && projectKey && (
        <>
          <div className="ask-about" data-testid="ask-about">
            <b>About</b><span className="what" title={about.text ?? aboutTitle}>{aboutWords(about)}{about.ids && aboutTitle ? ` ${aboutTitle}` : ''}</span>
            <Button size="sm" variant="ghost" icon="close" iconOnly aria-label="Ask about the whole project instead" onClick={() => { dropAbout(projectKey); box.current?.focus({ preventScroll: true }); }} />
          </div>
          {about.ids && <ul className="ask-chips" aria-label="Questions to ask about this">{questionsAbout(kindOfId(about.ids[0])).map((q) => <li key={q}><button type="button" className="ask-chip" disabled={!!why} onClick={() => onAsk(q, undefined, about)}>{q}</button></li>)}</ul>}
        </>
      )}
      <div className={`ask-box ${why ? 'off' : ''}`}>
        {/* read-only rather than disabled while an answer runs: a disabled box drops the focus, and then a letter is a shortcut */}
        <textarea ref={box} rows={1} value={text} maxLength={ASK_MAX_QUESTION} readOnly={!!why} aria-disabled={!!why} aria-label="Your question" aria-describedby={whyId} placeholder={why ? '' : about ? 'What do you want to know about this?' : 'Ask about this project'}
          onChange={(e) => projectKey && setDraft(projectKey, e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
        <button type="submit" className="ask-send" disabled={!!why || !text.trim()} aria-label="Send the question" title="Send (Enter)">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 13V3M3.5 7.5L8 3l4.5 4.5" /></svg>
        </button>
      </div>
      <p className="ask-hint">
        <span id={whyId}>{why ?? (left <= 150 ? `${left} character${left === 1 ? '' : 's'} left` : 'Enter to send, Shift+Enter for a new line')}</span>
        {showAll && <button type="button" className="ask-link" onClick={onAll}>All questions</button>}
      </p>
    </form>
  );
}
