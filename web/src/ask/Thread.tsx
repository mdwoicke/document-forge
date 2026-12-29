// The conversation: one exchange per question, with its answer, its progress or what went wrong.
import { Component, memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { AskAbout, AskAnswer, AskTurn } from '@shared/ask.ts';
import { Icon } from '../components/Icon.tsx';
import { Button } from '../components/primitives.tsx';
import { copyText } from '../lib/clipboard.ts';
import { Blocks } from './Blocks.tsx';
import { ShowMeButton } from '../showme/ShowMeButton.tsx';
import { aboutWords } from '../showme/logic.ts';
import { useOpener } from './open.ts';
import { answerText } from './plain.ts';
import type { AskFn } from './Questions.tsx';
import { stopAnswer, tryAgain, type Failed, type Running } from './store.ts';

/** An answer that cannot be drawn must not take the page down with it. */
export class Guard extends Component<{ children: ReactNode; fallback: ReactNode }, { bad: boolean }> {
  state = { bad: false };
  static getDerivedStateFromError() { return { bad: true }; }
  render() { return this.state.bad ? this.props.fallback : this.props.children; }
}

const took = (ms: number) => (ms < 1000 ? 'in under a second' : `in ${Math.round(ms / 1000)} second${Math.round(ms / 1000) === 1 ? '' : 's'}`);
const when = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}, ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`; };
export const modeText = (a: AskAnswer) => (a.mode === 'instant' ? 'Answered from the project data' : a.mode === 'model' ? `Written by ${a.model ?? 'the model'} from the project data` : 'Model not connected: showing the closest data');

const Answer = memo(function Answer({ answer: a, projectKey, off, onAsk }: { answer: AskAnswer; projectKey: string; off: boolean; onAsk: AskFn }) {
  const open = useOpener(projectKey, a.refs);
  const [copied, setCopied] = useState<'yes' | 'no'>();
  useEffect(() => { if (!copied) return; const t = window.setTimeout(() => setCopied(undefined), 2000); return () => clearTimeout(t); }, [copied]);
  const places = a.refs.filter((r) => (r.kind === 'screen' || r.kind === 'doc') && r.route).slice(0, 4);
  return (
    <div className="ask-answer" data-testid="ask-answer">
      {a.notice && <p className="ask-notice"><Icon name="info" size={14} />{a.notice}</p>}
      <Guard fallback={<p className="ask-none">This answer could not be drawn. Copy it below to read it as text.</p>}><Blocks answer={a} projectKey={projectKey} open={open} /></Guard>
      {places.length > 0 && <p className="ask-places">{places.map((r) => <button key={r.id} type="button" className="ask-link" onClick={() => open.route(r.route!)}>Open {r.title}<Icon name="arrowRight" size={12} /></button>)}</p>}
      {a.followUps.length > 0 && (
        <ul className="ask-chips next" aria-label="Questions to ask next">{a.followUps.slice(0, 3).map((f) => <li key={f}><button type="button" className="ask-chip" disabled={off} onClick={() => onAsk(f)}>{f}</button></li>)}</ul>
      )}
      <div className="ask-foot">
        <details>
          <summary><Icon name="chevronRight" size={12} />How I got this</summary>
          <div className="ask-how">
            <p>{modeText(a)}, {took(a.durationMs)}.</p>
            {a.sources.length > 0 && <><p>What was read:</p><ul>{a.sources.map((s, i) => <li key={i}>{s}</li>)}</ul></>}
            {when(a.at) && <p className="muted">{when(a.at)}</p>}
          </div>
        </details>
        <ShowMeButton answer={a} projectKey={projectKey} />
        <Button size="sm" variant="ghost" icon={copied === 'yes' ? 'check' : 'copy'} onClick={() => void copyText(answerText(a)).then((ok) => setCopied(ok ? 'yes' : 'no'))} aria-label="Copy the answer as text"><span aria-live="polite">{copied === 'yes' ? 'Copied' : copied === 'no' ? 'Not copied' : 'Copy'}</span></Button>
      </div>
    </div>
  );
});

function Progress({ run }: { run: Running }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const s = Math.max(0, Math.floor((now - run.startedAt) / 1000));
  return (
    <div className="ask-progress" data-testid="ask-progress">
      <span className="spin" aria-hidden="true" /><span className="step">{run.step ?? 'Working on it'}</span><span className="num muted" aria-label={`${s} seconds so far`}>{s} s</span>
      <Button size="sm" onClick={stopAnswer}>Stop</Button>
    </div>
  );
}

interface Exchange { user?: string; about?: AskAbout; answers: AskAnswer[]; run?: Running; fail?: Failed }
export function exchanges(turns: AskTurn[], run?: Running, fail?: Failed): Exchange[] {
  const out: Exchange[] = [];
  for (const t of turns) {
    if (t.role === 'user') out.push({ user: t.text ?? '', about: t.about, answers: [] });
    else if (t.answer) { if (!out.length) out.push({ answers: [] }); out[out.length - 1].answers.push(t.answer); }
  }
  if (run) out.push({ user: run.question, about: run.about, answers: [], run });
  else if (fail) out.push({ user: fail.question, about: fail.about, answers: [], fail });
  return out;
}

export function Thread({ projectKey, turns, run, fail, off, onAsk }: { projectKey: string; turns: AskTurn[]; run?: Running; fail?: Failed; off: boolean; onAsk: AskFn }) {
  const list = exchanges(turns, run, fail);
  const last = useRef<HTMLElement>(null);
  // The newest question is put at the top with a full view of room under it, so the answer arrives below it and nothing moves.
  const [asked, setAsked] = useState(!!run);
  // It stays there while a diagram further up is still being drawn and changes height, until the person scrolls or presses something.
  const thread = useRef<HTMLDivElement>(null);
  const scroller = () => thread.current?.closest('.ask-body'); // looked up, because the panel's own ref is not set yet when this mounts with it
  const pinned = useRef(true);
  const goal = useRef(-1);
  const toLast = (smooth: boolean) => {
    const box = scroller(); const el = last.current; if (!box || !el) return;
    goal.current = el.offsetTop - 12;
    box.scrollTo({ top: goal.current, behavior: smooth ? 'smooth' : 'auto' });
  };
  useLayoutEffect(() => {
    toLast(false);
    const box = scroller()!;
    const free = () => { pinned.current = false; };
    const acts = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;
    for (const a of acts) box.addEventListener(a, free, { passive: true });
    const ro = new ResizeObserver(() => { if (pinned.current && last.current && last.current.offsetTop - 12 !== goal.current) toLast(false); });
    ro.observe(thread.current!);
    return () => { ro.disconnect(); for (const a of acts) box.removeEventListener(a, free); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const started = run?.startedAt;
  const first = useRef(true);
  useLayoutEffect(() => { if (started) { setAsked(true); pinned.current = true; } }, [started]);
  useEffect(() => { if (first.current) { first.current = false; return; } if (started) toLast(!window.matchMedia('(prefers-reduced-motion: reduce)').matches); }, [started]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div ref={thread} className="ask-thread">
      {list.map((x, i) => {
        const end = i === list.length - 1;
        return (
          <section key={i} ref={end ? last : undefined} className={`ask-ex ${end && asked ? 'live' : ''}`} aria-label={x.user ? `Question: ${x.user}` : 'Answer'}>
            {x.about && <p className="ask-me-about" title={x.about.text} data-testid="ask-turn-about">About {aboutWords(x.about)}</p>}
            {x.user !== undefined && <p className="ask-me">{x.user}</p>}
            {x.answers.map((a) => <Answer key={a.id} answer={a} projectKey={projectKey} off={off} onAsk={onAsk} />)}
            {x.run && <Progress run={x.run} />}
            {x.fail && (
              <div className={`ask-fail ${x.fail.stopped ? '' : 'red'}`} data-testid="ask-fail">
                <Icon name={x.fail.stopped ? 'info' : 'alert'} /><p>{x.fail.message}</p><Button size="sm" icon="refresh" disabled={off} onClick={() => tryAgain(projectKey)}>Try again</Button>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
