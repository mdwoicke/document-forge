// "Show me on the page": the set of items an Ask Forge answer points at, lit up on the screen that holds them
// while everything else dims. Separate from the trace store, which holds one item and is cleared on every screen change.
// The keyboard layer calls clearSpotlight() on Esc and askAbout() on Q; <Spotlight /> is mounted in the shell's overlays.
import { create } from 'zustand';
import type { AskAbout } from '@shared/ask.ts';
import { ASK_MAX_ABOUT_TEXT } from '@shared/ask.ts';
import { api } from '../api/client.ts';
import { kindOfId } from '../ask/ids.ts';
import { askAboutThis, titleAbout } from '../ask/store.ts';
import { useTrace } from '../store/trace.ts';
import { short, type SpotItem } from './logic.ts';

interface SpotlightState {
  active: boolean; ids: string[];
  items: SpotItem[];
  projectKey?: string; answerId?: string; question?: string;
  /** the item the previous and next buttons stand on */
  current?: string;
  /** a tab to press once the screen has drawn it */
  reveal?: [string, string];
  /** goes up each time the person is taken somewhere, so the new screen gets its own pulse and its own first item */
  round: number;
}
const OFF = { active: false, ids: [], items: [], projectKey: undefined, answerId: undefined, question: undefined, current: undefined, reveal: undefined };
export const useSpotlight = create<SpotlightState>(() => ({ ...OFF, round: 0 }));
export function clearSpotlight() { useSpotlight.setState(OFF); }

export function startSpotlight(o: { items: SpotItem[]; projectKey: string; answerId: string; question: string; reveal?: [string, string] }) {
  useSpotlight.setState((s) => ({ ...OFF, ...o, active: true, ids: o.items.map((i) => i.id), round: s.round + 1 }));
}
/** The person went to another screen that holds some of the same items. */
export function moveSpotlight(reveal?: [string, string]) { useSpotlight.setState((s) => ({ current: undefined, reveal, round: s.round + 1 })); }

// ---------- ask about what is on the page ----------

/** The project and screen in the address, e.g. #/p/HEFI/tests. */
function here(): { key: string; screen?: string } | undefined {
  const [, p, key, screen] = location.hash.replace(/^#/, '').split('?')[0].split('/');
  return p === 'p' && key ? { key: decodeURIComponent(key), ...(screen ? { screen } : {}) } : undefined;
}

/** The words selected in the work area or the source panel: never in a field, and never in the chat. */
export function selectedWords(): { text: string; range: Range } | undefined {
  const s = window.getSelection();
  if (!s || s.isCollapsed || !s.rangeCount) return undefined;
  const range = s.getRangeAt(0);
  const el = (n: Node) => (n instanceof Element ? n : n.parentElement);
  const ends = [el(range.startContainer), el(range.endContainer)];
  if (!ends.some((e) => e?.closest('.work-scroll, .source-body')) || ends.some((e) => e?.closest('[data-ask-panel], input, textarea, [contenteditable="true"]'))) return undefined;
  const text = s.toString().replace(/\s+/g, ' ').trim();
  return text.length >= 3 ? { text, range } : undefined;
}

export function askAboutWords(text: string): boolean {
  const at = here(); if (!at) return false;
  askAboutThis(at.key, { text: short(text, ASK_MAX_ABOUT_TEXT), ...(at.screen ? { screen: at.screen } : {}) });
  return true;
}
export function askAboutItem(id: string, title?: string): boolean {
  const at = here(); if (!at) return false;
  const about: AskAbout = { ids: [id], ...(at.screen ? { screen: at.screen } : {}) };
  askAboutThis(at.key, about, title);
  if (!title) void api.graph.node(at.key, id).then((n) => titleAbout(at.key, id, n.title), () => { /* the id alone is shown */ });
  return true;
}
/** The item whose trace is open. A traced source sentence has no id a person knows, so its words are asked about. */
export function askAboutTrace(): boolean {
  const { focusId, seed, trace } = useTrace.getState();
  if (!focusId) return false;
  const words = trace?.sentences.find((s) => s.id === focusId)?.text;
  if (words) return askAboutWords(words);
  if (!kindOfId(focusId)) return false;
  return askAboutItem(focusId, [...(trace?.upstream ?? []), ...(trace?.downstream ?? [])].flat().find((i) => i.id === focusId)?.title ?? seed?.title);
}

/** Open Ask Forge about the selected text, or the item that has the focus or the trace. Returns false when there is nothing to ask about. */
export function askAbout(): boolean {
  const words = selectedWords();
  if (words) { const done = askAboutWords(words.text); if (done) window.getSelection()?.removeAllRanges(); return done; }
  const id = (document.activeElement as HTMLElement | null)?.dataset?.traceId;
  return id && kindOfId(id) ? askAboutItem(id, useSpotlight.getState().items.find((i) => i.id === id)?.title) : askAboutTrace();
}
