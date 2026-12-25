// Keeps the chat's keys in the chat. The app has single-key shortcuts ("a" approves a stage) on the window, and some
// screens listen on the window in the capture phase, before anything inside the page sees the key. So this listener is
// also on the window, in the capture phase, and is added when this file loads: that is before any screen mounts, and
// listeners on one target run in the order they were added.
import { isTyping } from '../shell/keyboard.ts';

/** What Esc does inside the chat, newest last: an open list or question closes before the panel does. */
const escapes: (() => void)[] = [];
export function onEscape(run: () => void): () => void {
  escapes.push(run);
  return () => { const i = escapes.lastIndexOf(run); if (i >= 0) escapes.splice(i, 1); };
}

const PASS = new Set(['Enter', ' ', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Shift', 'Control', 'Alt', 'Meta']);

function onKey(e: KeyboardEvent) {
  const t = e.target as Element | null;
  if (!t?.closest?.('[data-ask-panel]')) return;
  if (e.key === 'Escape') {
    if (e.isComposing) return;
    e.stopImmediatePropagation(); e.preventDefault();
    escapes[escapes.length - 1]?.();
    return;
  }
  if (e.ctrlKey || e.metaKey || isTyping(t) || PASS.has(e.key)) return;
  e.stopImmediatePropagation();
}
if (typeof window !== 'undefined') window.addEventListener('keydown', onKey, true);
