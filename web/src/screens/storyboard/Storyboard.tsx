// Storyboard playback (#/p/KEY/storyboard): the project as a film strip, one frame per pipeline stage after a title
// frame. Each frame says who owns the stage, which agent works beside them, what went in and came out (with real
// examples), and the human gate. Play advances every 6 seconds and pauses while the pointer or keyboard focus is on the
// strip; it never moves on its own when the system asks for reduced motion. Arrow keys step. Slides download as
// PowerPoint or PDF. Everything comes from GET /storyboard (contract in shared/storyboard.ts).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import type { StoryFrame, Storyboard as Board } from '@shared/storyboard.ts';
import { api, messageOf } from '../../api/client.ts';
import { Button, PageHead } from '../../components/primitives.tsx';
import { ErrorState, Loading } from '../../components/states.tsx';
import { Icon } from '../../components/Icon.tsx';
import {
  ADVANCE_MS, advances, autoNext, counterText, frameBadge, frameNote, keyStep, passedText, routeOf, slidesOf, startIndex, stepTo, type Slide,
} from './storyboard-logic.ts';
import '../../styles/storyboard.css';

const prefersReduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const isTyping = (el: Element | null) => !!el && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el as HTMLElement).isContentEditable);

export default function Storyboard() {
  const { key = '' } = useParams();
  const loc = useLocation();
  const [sb, setSb] = useState<Board>();
  const [err, setErr] = useState<string>();
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [reduced, setReduced] = useState(prefersReduced);
  const strip = useRef<HTMLDivElement>(null);
  const fromScroll = useRef(false);

  const load = useCallback(() => {
    setErr(undefined);
    api.storyboard.get(key).then((b) => { setSb(b); setIndex(startIndex(loc.search, b.frames.length + 1)); }).catch((e) => setErr(messageOf(e)));
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const m = matchMedia('(prefers-reduced-motion: reduce)');
    const on = () => { setReduced(m.matches); if (m.matches) setPlaying(false); };
    m.addEventListener?.('change', on);
    return () => m.removeEventListener?.('change', on);
  }, []);

  const slides = useMemo<Slide[]>(() => (sb ? slidesOf(sb) : []), [sb]);
  const total = slides.length;

  // bring the current frame into view (no smooth scroll when the system asks for less motion)
  useEffect(() => {
    if (fromScroll.current) { fromScroll.current = false; return; }
    const el = strip.current?.children[index] as HTMLElement | undefined;
    if (!el || !strip.current) return;
    strip.current.scrollTo({ left: el.offsetLeft - (strip.current.clientWidth - el.clientWidth) / 2, behavior: reduced ? 'auto' : 'smooth' });
  }, [index, reduced, total]);

  // a person scrolling the strip by hand moves the counter with it
  const onScroll = useCallback(() => {
    const s = strip.current;
    if (!s) return;
    const mid = s.scrollLeft + s.clientWidth / 2;
    let best = 0; let dist = Infinity;
    Array.from(s.children).forEach((c, i) => { const el = c as HTMLElement; const d = Math.abs(el.offsetLeft + el.clientWidth / 2 - mid); if (d < dist) { dist = d; best = i; } });
    setIndex((cur) => { if (cur !== best) fromScroll.current = true; return best; });
  }, []);
  useEffect(() => {
    const s = strip.current;
    if (!s) return;
    let t = 0;
    const h = () => { window.clearTimeout(t); t = window.setTimeout(onScroll, 120); };
    s.addEventListener('scroll', h, { passive: true });
    return () => { s.removeEventListener('scroll', h); window.clearTimeout(t); };
  }, [onScroll, total]);

  // play: one frame every six seconds while nothing holds the strip; stops at the last frame
  const moving = advances({ playing, hovered, focused, reducedMotion: reduced });
  useEffect(() => {
    if (!moving || !total) return;
    const t = window.setTimeout(() => { const n = autoNext(index, total); setIndex(n.index); setPlaying(n.playing); }, ADVANCE_MS);
    return () => window.clearTimeout(t);
  }, [moving, index, total]);

  const go = useCallback((step: 'next' | 'prev' | 'first' | 'last') => setIndex((i) => stepTo(i, total, step)), [total]);
  const toggle = useCallback(() => {
    if (reduced) return;
    if (playing) { setPlaying(false); return; }
    if (index >= total - 1) setIndex(0); // playing again from the end starts over
    setPlaying(true);
  }, [reduced, playing, index, total]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const typing = isTyping(document.activeElement);
      // Space on a focused button presses it; only treat it as play/pause when focus is on the strip or the page
      const onControl = document.activeElement instanceof HTMLButtonElement || document.activeElement instanceof HTMLAnchorElement;
      const step = keyStep({ key: e.key, altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, typing });
      if (!step || (step === 'toggle' && onControl)) return;
      e.preventDefault();
      if (step === 'toggle') toggle(); else go(step);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, toggle]);

  useEffect(() => { document.title = `Storyboard · ${sb?.project.name ?? key} · Document Forge`; }, [sb, key]);

  if (err) return <ErrorState title="The storyboard could not be loaded" message={err} onRetry={load} />;
  if (!sb) return <Loading variant="page" label="Loading the storyboard" />;

  const current = slides[index];
  const label = current?.kind === 'frame' ? `${current.frame.number}. ${current.frame.title}` : 'Title';
  return (
    <div className="storyboard">
      <PageHead eyebrow="Storyboard" title="What the agents do"
        lede="One frame per stage: who owns it, the agent beside them, what went in and came out, and the human gate. Every number and example comes from this project."
        actions={<>
          <a className="btn" href={api.storyboard.exportUrl(key, 'pptx')} download><Icon name="file" />Download slides (PowerPoint)</a>
          <a className="btn" href={api.storyboard.exportUrl(key, 'pdf')} download><Icon name="doc" />Download PDF</a>
        </>} />

      <div className="sb-controls" role="group" aria-label="Storyboard controls">
        <Button variant="primary" icon={playing ? 'minimize' : 'play'} onClick={toggle} aria-pressed={playing}
          disabledReason={reduced ? 'Your system asks for less motion, so the frames do not move on their own. Step with the arrow keys or the buttons.' : undefined}>
          {playing ? 'Pause' : 'Play'}
        </Button>
        <Button icon="chevronLeft" iconOnly aria-label="Previous frame" onClick={() => go('prev')} disabled={index === 0} />
        <span className="sb-counter" aria-live="polite" aria-atomic="true"><b>{counterText(index, total)}</b><span className="sr-only">: {label}</span></span>
        <Button icon="chevronRight" iconOnly aria-label="Next frame" onClick={() => go('next')} disabled={index >= total - 1} />
        <span className="small muted sb-hint">{playing && !moving ? 'Paused while you look' : 'Arrow keys step; Space plays and pauses'}</span>
      </div>

      <div ref={strip} className="sb-strip" role="region" aria-roledescription="film strip" aria-label={`Storyboard of ${sb.project.name}`} tabIndex={0}
        onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false); }}>
        {slides.map((s, i) => (
          <section key={s.kind === 'frame' ? s.frame.stage : 'title'} className={`sb-frame ${i === index ? 'current' : ''} ${s.kind}`} aria-roledescription="frame"
            aria-label={`${i + 1} of ${total}: ${s.kind === 'frame' ? `${s.frame.number}. ${s.frame.title}` : 'Title'}`} aria-hidden={i === index ? undefined : true}
            onClick={() => { if (i !== index) setIndex(i); }}>
            {s.kind === 'title' ? <TitleFrame sb={sb} /> : <StageFrame f={s.frame} active={i === index} />}
          </section>
        ))}
      </div>

      <ol className="sb-dots" aria-label="Jump to a frame">
        {slides.map((s, i) => (
          <li key={i}><button type="button" className={`sb-dot ${i === index ? 'on' : ''} ${s.kind === 'frame' ? frameBadge(s.frame).tone : ''}`} aria-current={i === index ? 'step' : undefined}
            aria-label={s.kind === 'frame' ? `${s.frame.number}. ${s.frame.title}: ${frameBadge(s.frame).text}` : 'Title frame'} onClick={() => setIndex(i)}>
            {s.kind === 'frame' ? s.frame.number : <Icon name="play" size={10} />}
          </button></li>
        ))}
      </ol>
    </div>
  );
}

function TitleFrame({ sb }: { sb: Board }) {
  const approved = sb.frames.filter((f) => frameBadge(f).tone === 'green').length;
  return (
    <div className="sb-title">
      <span className="eyebrow">Storyboard</span>
      <h2>{sb.project.name}</h2>
      <p className="sb-sub">What the agents do, one stage at a time.</p>
      <p className="sb-summary">{sb.summary}</p>
      <ol className="sb-mini" aria-label="The eleven stages">
        {sb.frames.map((f) => <li key={f.stage} className={frameBadge(f).tone}><span className="n">{f.number}</span>{f.title}</li>)}
      </ol>
      <p className="small muted">{approved} {approved === 1 ? 'stage is' : 'stages are'} approved. Press Play, or step with the arrow keys.</p>
    </div>
  );
}

function StageFrame({ f, active }: { f: StoryFrame; active: boolean }) {
  const badge = frameBadge(f);
  const passed = passedText(f);
  const note = frameNote(f);
  const notRun = badge.text === 'Not run yet';
  return (
    <div className="sb-stage">
      <header className="sb-head">
        <span className="sb-num" aria-hidden="true">{f.number}</span>
        <h2>{f.title}</h2>
        <span className={`sb-badge ${badge.tone}`}>{badge.text}</span>
      </header>
      <p className="sb-purpose">{f.purpose}</p>
      <div className="sb-body">
        <dl className="sb-dl">
          <dt>Owner</dt><dd>{f.owner}</dd>
          <dt>Agent</dt><dd>{f.agent}</dd>
          <dt>In</dt><dd><ul>{f.inputs.slice(0, 4).map((t, i) => <li key={i}>{t}</li>)}</ul></dd>
          <dt>Out</dt><dd><ul>{f.outputs.slice(0, 5).map((t, i) => <li key={i}>{t}</li>)}</ul>{notRun && <span className="small muted">What it will make once it runs.</span>}</dd>
        </dl>
        <div className="sb-examples">
          <h3>Examples from this project</h3>
          {f.examples.length ? (
            <ul>{f.examples.map((e) => <li key={e.id}><span className="sb-chip">{e.id}</span><span>{e.text}</span></li>)}</ul>
          ) : <p className="small muted">{notRun ? 'None yet: this stage has not run on this project.' : 'No items to show for this stage.'}</p>}
        </div>
      </div>
      <footer className="sb-gate">
        <Icon name="shield" size={16} />
        <div>
          <p><b>Human gate.</b> {f.gate}</p>
          {(passed || f.state === 'awaiting-approval' || note) && (
            <p className={`small ${badge.tone === 'amber' ? 'amber-text' : 'muted'}`}>
              {passed ? `${passed}.` : f.state === 'awaiting-approval' ? 'Waiting for approval.' : ''}{note ? ` ${note}` : ''}
            </p>
          )}
        </div>
        <Link className="btn sm" to={routeOf(f.link)} tabIndex={active ? undefined : -1}>Open this stage<Icon name="arrowRight" /></Link>
      </footer>
    </div>
  );
}
