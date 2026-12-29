// The loop and what it holds. The keyboard layer calls holdLasso() on L and toggleLasso() on Shift+L; <Lasso /> does the
// rest. Sticky mode is never saved: a new visit always starts with the lasso put away.
import { create } from 'zustand';
import type { LassoAnswer, LassoPin } from '@shared/lasso.ts';

export interface Selection {
  ids: string[]; text?: string;
  /** Everything the loop caught, when that is more than it may carry. */
  total: number;
  /** The words of the caught steps, for a question to Ask Forge. */
  labels: string[];
  /** The address it was drawn on, after the project: "design?tab=flows". */
  path: string; tab?: string;
}
export type View = 'menu' | 'answer' | 'send' | 'pin' | 'list';

interface LassoState {
  /** There is a project screen to lasso on. */
  ready: boolean;
  held: boolean; sticky: boolean;
  selection?: Selection;
  view?: View;
  /** The point the panel belongs to, in the window, when it opened. */
  at: { x: number; y: number };
  answer?: LassoAnswer; busy: boolean; error?: string;
  pin?: LassoPin;
  /** An answer worked out again for an open pin. The pin keeps its own. */
  fresh?: LassoAnswer;
  pins: LassoPin[];
  /** Goes up when the panel should bring its items into view. */
  reveal: number;
}
const SHUT = { selection: undefined, view: undefined, answer: undefined, busy: false, error: undefined, pin: undefined, fresh: undefined };
export const useLasso = create<LassoState>(() => ({ ready: false, held: false, sticky: false, at: { x: 0, y: 0 }, busy: false, pins: [], reveal: 0 }));
const { getState: get, setState: set } = useLasso;

export function holdLasso(): boolean { if (!get().ready) return false; set({ held: true }); return true; }
export function toggleLasso(): boolean { if (!get().ready) return false; set((s) => ({ sticky: !s.sticky })); return true; }
export const closeLasso = () => set(SHUT);
export const resetLasso = (ready: boolean) => set({ ...SHUT, ready, held: false, sticky: false, pins: [] });
export const openSelection = (selection: Selection, at: { x: number; y: number }) => set({ ...SHUT, selection, at, view: 'menu' });
export const openPin = (pin: LassoPin, at: { x: number; y: number }, bringIntoView = false) => set((s) => ({
  ...SHUT, pin, at, view: 'pin', reveal: s.reveal + (bringIntoView ? 1 : 0),
  selection: { ids: pin.ids, text: pin.text, total: pin.ids.length, labels: [], path: pin.path, tab: pin.tab },
}));
