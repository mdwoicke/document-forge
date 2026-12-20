// Pure helpers for the Automation screen's file list: how wide it may be, and how a long name is split so
// it can be shortened in the middle (the start and the file extension stay readable).

export const TREE_MIN = 200;
export const TREE_DEFAULT = 360;
/** The code preview keeps at least this much room next to the file list. */
export const VIEWER_MIN = 480;

/** Clamp the file list width to the space the split has: never under TREE_MIN, and leave VIEWER_MIN for the code. */
export function clampTreeWidth(w: number, containerW: number): number {
  const max = Math.max(TREE_MIN, containerW - VIEWER_MIN);
  return Math.round(Math.max(TREE_MIN, Math.min(w, max)));
}

/**
 * Split a name into a head that may be cut with an ellipsis and a tail that always shows, so
 * "2-2-record-level-validation.feature" can read "2-2-record-lev…validation.feature". Short names stay whole.
 */
export function splitMiddle(name: string, tail = 16): { head: string; tail: string } {
  if (name.length <= tail + 4) return { head: name, tail: '' };
  return { head: name.slice(0, name.length - tail), tail: name.slice(name.length - tail) };
}
