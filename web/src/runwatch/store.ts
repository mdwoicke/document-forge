// The run being watched, shared by the run card (which follows the run), the tray inside it and the painter.
// All rules are in logic.ts; this only holds the state.
import { create } from 'zustand';
import type { Run } from '@shared/types.ts';
import type { RunPreviewEvent } from '@shared/runpreview.ts';
import { begin, draftCount, fold, IDLE, land, reset, type WatchState } from './logic.ts';

interface WatchStore extends WatchState {
  begin(projectKey: string, run: Pick<Run, 'id' | 'stage'>): void;
  preview(e: RunPreviewEvent): void;
  link(live: boolean): void;
  /** This run ended and saved. Like fail and leave, it does nothing for a run that is not the one watched. */
  land(runId: string): void;
  /** This run failed. Returns how many drafts were lost. */
  fail(runId: string): number;
  /** The screen that follows this run has closed. With no run named: whichever run is watched. */
  leave(runId?: string): void;
  setPick(key?: string): void;
  togglePin(key: string): void;
}

/** A field a transition leaves out must be cleared, not kept: zustand merges what it is given. */
const CLEAR = { projectKey: undefined, runId: undefined, stage: undefined, parts: undefined, readingLabel: undefined, readingAt: undefined, returned: undefined, pick: undefined, pinned: undefined, applied: undefined };

export const useRunWatch = create<WatchStore>((set, get) => ({
  ...IDLE,
  begin: (projectKey, run) => set({ ...CLEAR, ...begin(get(), projectKey, run, Date.now()) }),
  preview: (e) => set(fold(get(), e)),
  link: (live) => { if (get().live && get().linkLost === live) set({ linkLost: !live }); },
  land: (runId) => { if (get().live && get().runId === runId) set({ ...CLEAR, ...land(get()) }); },
  fail: (runId) => { const s = get(); if (!s.live || s.runId !== runId) return 0; set({ ...CLEAR, ...reset(s) }); return draftCount(s); },
  leave: (runId) => { const s = get(); if (s.live && (!runId || s.runId === runId)) set({ ...CLEAR, ...reset(s) }); },
  setPick: (pick) => { if (get().pick !== pick) set({ pick }); },
  togglePin: (key) => set({ pinned: get().pinned === key ? undefined : key }),
}));
