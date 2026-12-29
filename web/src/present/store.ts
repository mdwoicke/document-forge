// Presenter mode: one switch the whole app reads. The keyboard layer (P) and the top bar button call
// togglePresenter(); <Presenter /> (mounted in the shell's overlays) draws the ring and covers private words.
// While it is on, the stage list and the source panel are folded without touching the person's saved choice:
// `rail` and `source` hold the folded state for the presentation only, and [ and ] flip those instead.
// This file also marks <html> and sets the text size, as soon as it loads: a reload in the middle of a screen
// share is masked before anything is drawn, and moving between pages never lifts the mask for a moment.
import { create } from 'zustand';
import { useUi } from '../store/ui.ts';
import { useSession } from '../store/session.ts';
import { clampStep, isPuttingBack, readOn, readStep, STEPS, writeOn, writeStep } from './steps.ts';

interface PresenterState { on: boolean; /** stage list folded, while presenting */ rail: boolean; /** source panel folded, while presenting */ source: boolean; /** text size, an index into STEPS */ step: number }
export const usePresenter = create<PresenterState>(() => ({ on: readOn(sessionStorage), rail: true, source: true, step: readStep(localStorage) }));
export function togglePresenter(on?: boolean) { usePresenter.setState({ on: on ?? !usePresenter.getState().on, rail: true, source: true }); }
export function togglePresentRail() { usePresenter.setState({ rail: !usePresenter.getState().rail }); }
export function togglePresentSource() { usePresenter.setState({ source: !usePresenter.getState().source }); }
export function setPresentStep(n: number) { const step = clampStep(n); writeStep(localStorage, step); usePresenter.setState({ step }); }

/** The panels as they should be drawn now: the presentation's own state while presenting, else the saved choice. */
export function useRailFolded() { const p = usePresenter((s) => (s.on ? s.rail : undefined)); const saved = useUi((s) => s.railCollapsed); return p ?? saved; }
export function useSourceFolded() { const p = usePresenter((s) => (s.on ? s.source : undefined)); const saved = useUi((s) => s.sourceFolded); return p ?? saved; }

// Many places open or fold a panel through the UI store (the palette, Ask Forge, "show it in the source").
// While presenting, those act on the presentation too, so none of them writes the saved choice.
const saved = { toggleRail: useUi.getState().toggleRail, toggleSource: useUi.getState().toggleSource };
let shownScreen: string | undefined;
/** The shell says which screen it has finished showing (see isPuttingBack). */
export function setShownScreen(screen: string | undefined) { shownScreen = screen; }
const presenting: typeof saved = {
  toggleRail: (v) => { usePresenter.setState({ rail: v ?? !usePresenter.getState().rail }); },
  toggleSource: (v) => {
    if (isPuttingBack(v, shownScreen, location.hash)) saved.toggleSource(v);
    else usePresenter.setState({ source: v === undefined ? !usePresenter.getState().source : !v });
  },
};

function apply({ on, step }: PresenterState) {
  const html = document.documentElement;
  if (on) { html.dataset.presenting = '1'; html.style.fontSize = `${STEPS[step]}%`; }
  else { delete html.dataset.presenting; html.style.fontSize = ''; }
  writeOn(sessionStorage, on);
  useUi.setState(on ? presenting : saved);
}
apply(usePresenter.getState());
usePresenter.subscribe((s, p) => { if (s.on !== p.on || s.step !== p.step) apply(s); });

// Signing out ends the presentation. A session that ran out does not (it leaves a way back in returnTo): signing in
// again in front of the same audience must not show the name.
useSession.subscribe((s, p) => { if (p.status === 'in' && s.status === 'anon' && !s.returnTo) togglePresenter(false); });
