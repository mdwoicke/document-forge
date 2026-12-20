// Global keyboard layer. Single-key shortcuts are ignored while typing in a field.
// Every shortcut here is listed in SHORTCUTS, which the help overlay (`?`) renders.
import { useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { STAGES } from '../lib/stages.ts';
import { useUi } from '../store/ui.ts';
import { useTrace } from '../store/trace.ts';
import { runBack } from './navigation.ts';

export const SHORTCUTS: { group: string; items: { keys: string[]; does: string }[] }[] = [
  { group: 'Anywhere', items: [
    { keys: ['Ctrl', 'K'], does: 'Command palette: go anywhere, find any item, run an action' },
    { keys: ['?'], does: 'This list of shortcuts' },
    { keys: ['Esc'], does: 'Close the open overlay, or clear the trace' },
    { keys: ['Alt', '←'], does: 'Go back to the page you came from (the "Back to" button in the top bar)' },
    { keys: ['['], does: 'Collapse or expand the stage list' },
    { keys: [']'], does: 'Fold or open the source panel' },
  ] },
  { group: 'Stages', items: [
    { keys: ['Alt', '1 … 9'], does: 'Go to stages 1 to 9' },
    { keys: ['Alt', '0'], does: 'Go to stage 10, Automation' },
    { keys: ['Alt', '-'], does: 'Go to stage 11, Test progress' },
    { keys: ['Alt', 'N'], does: 'Go to the next stage, once this one is approved or has no approval step' },
    { keys: ['A'], does: 'Approve the current stage (when your role allows it)' },
  ] },
  { group: 'Lists and the trace', items: [
    { keys: ['J'], does: 'Next item' },
    { keys: ['K'], does: 'Previous item' },
    { keys: ['↑', '↓'], does: 'Move within a table' },
    { keys: ['Enter'], does: 'Select the item and open its trace' },
    { keys: ['T'], does: 'Open the trace of the focused item' },
    { keys: ['X'], does: 'Make the open trace taller, or back to a strip' },
    { keys: ['Shift', 'X'], does: 'Show the open trace full screen, or back' },
    { keys: ['E'], does: 'Edit the focused item' },
  ] },
  { group: 'Source panel', items: [
    { keys: ['Enter'], does: 'Pick the focused sentence' },
    { keys: ['←', '→'], does: 'Resize, when the panel edge has focus' },
  ] },
];

export const isTyping = (el: Element | null) => !!el && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el as HTMLElement).isContentEditable);

function moveInList(dir: 1 | -1) {
  const scope = document.querySelector('.work-scroll');
  if (!scope) return;
  const items = Array.from(scope.querySelectorAll<HTMLElement>('[data-nav]')).filter((el) => el.offsetParent !== null);
  if (!items.length) return;
  const i = items.indexOf(document.activeElement as HTMLElement);
  const next = items[i < 0 ? (dir > 0 ? 0 : items.length - 1) : Math.max(0, Math.min(items.length - 1, i + dir))];
  next.focus();
  next.scrollIntoView({ block: 'nearest' });
}

export function useGlobalKeys() {
  const nav = useNavigate();
  const { key } = useParams();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const ui = useUi.getState();
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); ui.set({ paletteOpen: !ui.paletteOpen, helpOpen: false }); return; }
      if (e.key === 'Escape') {
        if (ui.paletteOpen || ui.helpOpen) { ui.set({ paletteOpen: false, helpOpen: false }); return; }
        if (document.querySelector('[role="dialog"]')) return; // dialogs handle their own Esc
        if (useTrace.getState().focusId) { useTrace.getState().clear(); return; }
        if (ui.pickedSentence) ui.set({ pickedSentence: undefined });
        return;
      }
      if (ui.paletteOpen || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      // Alt+Left: our Back (it skips the page's own steps and never leaves the app); stop the browser's too
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key === 'ArrowLeft' && !isTyping(document.activeElement)) { e.preventDefault(); runBack(nav); return; }
      if (e.altKey && !e.ctrlKey && !e.metaKey && key) {
        const m = /^Digit(\d)$/.exec(e.code);
        const n = m ? (m[1] === '0' ? 10 : Number(m[1])) : e.code === 'Minus' ? 11 : 0;
        if (n) { e.preventDefault(); const st = STAGES[n - 1]; if (st) nav(`/p/${key}/${st.id}`); return; }
        if (e.code === 'KeyN') { const a = ui.actions['next-stage']; if (a) { e.preventDefault(); a.run(); } return; }
      }
      if (e.ctrlKey || e.metaKey || e.altKey || isTyping(document.activeElement)) return;
      switch (e.key) {
        case '?': e.preventDefault(); ui.set({ helpOpen: true }); break;
        case '[': e.preventDefault(); ui.toggleRail(); break;
        case ']': e.preventDefault(); ui.toggleSource(); break;
        case 'j': case 'J': e.preventDefault(); moveInList(1); break;
        case 'k': case 'K': e.preventDefault(); moveInList(-1); break;
        case 'a': case 'A': {
          const a = ui.actions.approve;
          if (!a) return;
          e.preventDefault();
          if (a.disabledReason) ui.toast(a.disabledReason, 'neutral'); else a.run();
          break;
        }
        case 't': case 'T': {
          // T on a non-target (e.g. after clicking elsewhere) re-opens the strip for the focused trace
          if (!(document.activeElement as HTMLElement)?.dataset?.traceId) useTrace.getState().openStrip();
          break;
        }
        case 'x': case 'X': {
          const a = ui.actions[e.shiftKey ? 'trace.full' : 'trace.expand'];
          if (a) { e.preventDefault(); a.run(); }
          break;
        }
        case 'e': case 'E': {
          const a = ui.actions.edit;
          if (a && !(document.activeElement as HTMLElement)?.closest?.('[data-row]')) { e.preventDefault(); a.run(); }
          break;
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [key, nav]);
}

/** Register a screen action while a component is mounted (palette + shortcuts). */
export function useScreenAction(id: string, label: string, run: () => void, opts: { hint?: string; disabledReason?: string; enabled?: boolean } = {}) {
  useEffect(() => {
    if (opts.enabled === false) return;
    return useUi.getState().registerAction({ id, label, run, hint: opts.hint, disabledReason: opts.disabledReason });
  }, [id, label, run, opts.hint, opts.disabledReason, opts.enabled]);
}
