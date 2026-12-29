// Presenter mode's visible parts. <Presenter />, mounted once in the shell's overlays, draws the pointer ring, covers
// private words, offers the palette action and says when presenting starts and ends. <PresentPill />, mounted at the
// foot of the work area, is the "Presenting" pill with the text size and Leave. The switch itself is in store.ts.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../api/client.ts';
import { Button } from '../components/primitives.tsx';
import { Icon } from '../components/Icon.tsx';
import { useScreenAction } from '../shell/keyboard.ts';
import { useSession } from '../store/session.ts';
import { useUi } from '../store/ui.ts';
import { coverPrivate } from './cover.ts';
import { privatePattern, privateWords, STEPS } from './steps.ts';
import { setPresentStep, togglePresenter, usePresenter } from './store.ts';
import '../styles/present.css';

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const QUIET_AFTER = 4000;

/** A ring that follows the pointer, above everything, with a short pulse on a click. Not drawn for touch. */
function useRing(on: boolean) {
  useEffect(() => {
    if (!on) return;
    const ring = document.createElement('div');
    ring.className = 'present-ring'; ring.setAttribute('aria-hidden', 'true'); ring.hidden = true;
    ring.append(document.createElement('span'));
    // an element shown full screen (the Test wall) hides everything outside it, so the ring moves into it
    const house = () => (document.fullscreenElement ?? document.body).append(ring);
    house();
    const move = (e: PointerEvent) => {
      ring.hidden = e.pointerType === 'touch';
      ring.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`;
    };
    const press = (e: PointerEvent) => {
      move(e);
      if (ring.hidden || reduced()) return;
      (ring.firstElementChild as HTMLElement).animate([{ transform: 'scale(1)' }, { transform: 'scale(.66)', offset: 0.35 }, { transform: 'scale(1.3)', offset: 0.7 }, { transform: 'scale(1)' }], { duration: 320, easing: 'ease-out' });
    };
    const leave = () => { ring.hidden = true; };
    window.addEventListener('pointermove', move, true); window.addEventListener('pointerdown', press, true);
    document.documentElement.addEventListener('pointerleave', leave); document.addEventListener('fullscreenchange', house);
    return () => {
      window.removeEventListener('pointermove', move, true); window.removeEventListener('pointerdown', press, true);
      document.documentElement.removeEventListener('pointerleave', leave); document.removeEventListener('fullscreenchange', house);
      ring.remove();
    };
  }, [on]);
}

function usePrivateWords(on: boolean) {
  const user = useSession((s) => s.user);
  const system = useUi((s) => s.system);
  const [jira, setJira] = useState<(string | undefined)[]>([]);
  useEffect(() => {
    if (!on) return;
    let live = true;
    api.jira.site().then((j) => { if (live) setJira([j.site, j.email, j.publicUrl]); }, () => undefined);
    return () => { live = false; };
  }, [on]);
  const words = privateWords([user?.displayName, user?.username, ...(system?.lan ?? []), ...jira]).join('\n');
  // before the browser paints: this is mounted again on the way between a project and the plain pages
  useLayoutEffect(() => (on ? coverPrivate(privatePattern(words ? words.split('\n') : [])) : undefined), [on, words]);
}

export function Presenter() {
  const on = usePresenter((s) => s.on);
  const [said, setSaid] = useState('');
  const was = useRef(on);
  useRing(on);
  usePrivateWords(on);
  const run = useCallback(() => togglePresenter(), []);
  useScreenAction('present', on ? 'Leave presenter mode' : 'Presenter mode', run, { hint: 'P' });
  useEffect(() => {
    if (was.current === on) return; // said on a change only, not each time a page opens
    was.current = on;
    setSaid(on ? 'Presenter mode is on. Account details are hidden and the text is larger. Press P to leave.' : 'Presenter mode is off.');
  }, [on]);
  return <div className="sr-only" role="status" aria-live="polite" data-testid="present-status">{said}</div>;
}

export function PresentPill() {
  const { on, step } = usePresenter();
  const [quiet, setQuiet] = useState(false);
  const pill = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!on) return;
    setQuiet(false);
    const t = window.setTimeout(() => setQuiet(true), QUIET_AFTER);
    return () => clearTimeout(t);
  }, [on, step]);
  if (!on) return null;
  const leave = () => { togglePresenter(false); document.querySelector<HTMLElement>('.present-btn')?.focus(); };
  // the size button that has just reached its end is disabled, so the focus moves to the other one
  const size = (n: number) => { setPresentStep(n); if (n === 0 || n === STEPS.length - 1) pill.current?.querySelector<HTMLElement>(`[data-size='${n === 0 ? 'up' : 'down'}']`)?.focus(); };
  return (
    <div className="present-slot">
      <div ref={pill} className={`present-pill ${quiet ? 'quiet' : ''}`} role="group" aria-label="Presenter mode">
        <Icon name="present" /><b>Presenting</b>
        <span className="present-size" role="group" aria-label={`Text size, ${STEPS[step]} percent`}>
          <Button size="sm" variant="ghost" data-size="down" aria-label="Smaller text" title="Smaller text" disabled={step === 0} onClick={() => size(step - 1)}>A-</Button>
          <span className="num" aria-live="polite">{STEPS[step]}%</span>
          <Button size="sm" variant="ghost" data-size="up" aria-label="Larger text" title="Larger text" disabled={step === STEPS.length - 1} onClick={() => size(step + 1)}>A+</Button>
        </span>
        <Button size="sm" onClick={leave} title="Leave presenter mode (P)">Leave</Button>
      </div>
    </div>
  );
}
