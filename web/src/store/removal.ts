// Opens the one shared Remove dialog from anywhere (a row, a drawer, the trace panel) and tells every
// screen when the graph changed through a removal, a restore or an Undo, so the screen underneath
// reloads even when the action started somewhere else.
import { useEffect, useRef } from 'react';
import { create } from 'zustand';

export interface RemoveRequest {
  ids: string[];
  /** Called after a removal, and again after its Undo, once the server answered. */
  onDone?: (removed: string[]) => void;
}

interface RemovalState {
  request?: RemoveRequest;
  /** Bumped after every removal, restore and Undo. */
  version: number;
  /** The ids changed by the last removal or restore. */
  last: string[];
  open(ids: string[], onDone?: RemoveRequest['onDone']): void;
  close(): void;
  changed(ids: string[]): void;
}

export const useRemoval = create<RemovalState>((set, get) => ({
  version: 0, last: [],
  open(ids, onDone) { if (ids.length) set({ request: { ids, onDone } }); },
  close() { set({ request: undefined }); },
  changed(ids) { set({ version: get().version + 1, last: ids }); },
}));

/** Open the Remove dialog for one or several items. */
export const requestRemove = (ids: string | string[], onDone?: RemoveRequest['onDone']) => useRemoval.getState().open(Array.isArray(ids) ? ids : [ids], onDone);

/** Run `reload` whenever items are removed or restored anywhere (not on mount). */
export function useOnGraphChange(reload: (ids: string[]) => void) {
  const version = useRemoval((s) => s.version);
  const first = useRef(version);
  const fn = useRef(reload);
  fn.current = reload;
  useEffect(() => { if (version !== first.current) fn.current(useRemoval.getState().last); }, [version]);
}
