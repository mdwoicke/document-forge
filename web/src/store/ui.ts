// UI preferences and transient UI: theme, panel folding, overlays, toasts, and the "actions" registry
// that lets the current screen expose commands (approve, edit, make-requirement) to the keyboard layer
// and the command palette without the shell knowing about screens.
import { create } from 'zustand';
import type { SystemInfo } from '../api/contract.ts';

export type Theme = 'light' | 'dark';
export type ToastTone = 'neutral' | 'green' | 'red' | 'amber';
export interface Toast { id: number; text: string; tone: ToastTone; action?: { label: string; run: () => void } }

/** A command a screen offers while it is mounted. */
export interface ScreenAction { id: string; label: string; hint?: string; run: () => void; disabledReason?: string }

const read = <T,>(k: string, fallback: T): T => { try { const v = localStorage.getItem(k); return v === null ? fallback : (JSON.parse(v) as T); } catch { return fallback; } };
const write = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };

const systemTheme = (): Theme => (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
const savedTheme = (): Theme | null => { const t = localStorage.getItem('forge.theme'); return t === 'light' || t === 'dark' ? t : null; };
const narrow = () => window.innerWidth < 1180;

interface UiState {
  theme: Theme;
  themeFollowsSystem: boolean;
  railCollapsed: boolean;
  sourceFolded: boolean;
  sourceWidth: number;
  paletteOpen: boolean;
  helpOpen: boolean;
  toasts: Toast[];
  system?: SystemInfo;
  /** sentence picked in the source panel (for "Make this a requirement") */
  pickedSentence?: { id: string; text: string };
  actions: Record<string, ScreenAction>;
  /** the stage screen currently mounted, for "Approve this stage" */
  setTheme(t: Theme | 'system'): void;
  toggleTheme(): void;
  toggleRail(v?: boolean): void;
  toggleSource(v?: boolean): void;
  setSourceWidth(w: number): void;
  set(p: Partial<Pick<UiState, 'paletteOpen' | 'helpOpen' | 'system' | 'pickedSentence'>>): void;
  toast(text: string, tone?: ToastTone, action?: Toast['action']): void;
  dismissToast(id: number): void;
  registerAction(a: ScreenAction): () => void;
}

let toastId = 0;
export const useUi = create<UiState>((set, get) => ({
  // Dark is the default look; a saved choice wins.
  theme: savedTheme() ?? 'dark',
  themeFollowsSystem: false,
  railCollapsed: read('forge.railCollapsed', narrow()),
  sourceFolded: read('forge.sourceFolded', narrow()),
  sourceWidth: read('forge.sourceWidth', 380),
  paletteOpen: false,
  helpOpen: false,
  toasts: [],
  actions: {},
  setTheme(t) {
    if (t === 'system') { localStorage.removeItem('forge.theme'); set({ theme: systemTheme(), themeFollowsSystem: true }); }
    else { localStorage.setItem('forge.theme', t); set({ theme: t, themeFollowsSystem: false }); }
    document.documentElement.dataset.theme = get().theme;
  },
  toggleTheme() { get().setTheme(get().theme === 'dark' ? 'light' : 'dark'); },
  toggleRail(v) { const railCollapsed = v ?? !get().railCollapsed; write('forge.railCollapsed', railCollapsed); set({ railCollapsed }); },
  toggleSource(v) { const sourceFolded = v === undefined ? !get().sourceFolded : !v; write('forge.sourceFolded', sourceFolded); set({ sourceFolded }); },
  setSourceWidth(w) { const sourceWidth = Math.round(Math.max(300, Math.min(640, w))); write('forge.sourceWidth', sourceWidth); set({ sourceWidth }); },
  set(p) { set(p); },
  toast(text, tone = 'neutral', action) {
    const id = ++toastId;
    set({ toasts: [...get().toasts.slice(-3), { id, text, tone, action }] });
    // a toast with an action (Undo) stays long enough to reach it
    window.setTimeout(() => get().dismissToast(id), action ? 15000 : tone === 'red' ? 9000 : 5000);
  },
  dismissToast(id) { set({ toasts: get().toasts.filter((t) => t.id !== id) }); },
  registerAction(a) {
    set({ actions: { ...get().actions, [a.id]: a } });
    return () => { const { [a.id]: cur, ...rest } = get().actions; if (cur === a || cur?.run === a.run) set({ actions: rest }); };
  },
}));

// follow the system setting until the user picks a theme
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  const s = useUi.getState();
  if (s.themeFollowsSystem) { useUi.setState({ theme: systemTheme() }); document.documentElement.dataset.theme = systemTheme(); }
});
document.documentElement.dataset.theme = useUi.getState().theme;

export const toast = (text: string, tone?: ToastTone, action?: Toast['action']) => useUi.getState().toast(text, tone, action);
