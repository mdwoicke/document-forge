// Where the pill and the panel go. The pill stays inside the scrolling part of the work area, so it never lies over the
// bars pinned under it (approval gate, "Next" bar, trace strip). The open panel spans the window's height, from just
// under the top bar to the bottom, and stays left of the source panel on the right.
export interface Room {
  vw: number; vh: number;
  /** the scrolling part of the work area: its top, right and bottom edges in the window */
  top: number; right: number; bottom: number;
  /** bottom edge of the app's top bar; 0 when there is none */
  head: number;
}
export interface Dock { phone: boolean; pill: { right: number; bottom: number }; panel: { right: number; bottom: number; width: number; height: number }; toasts: { right: number; bottom: number } | { right: number; top: number } }

export const PHONE = 640;
const PILL_H = 38, GAP = 16, WIDTH = 420, WIDE = 760, LEAST = 300, TOAST_W = 380;

export function place(r: Room, wide: boolean, open: boolean): Dock {
  const phone = r.vw <= PHONE;
  // an enlarged trace can leave a slot only a little taller than the pill: centre the pill in it
  const lift = Math.max(2, Math.min(GAP, (r.bottom - r.top - PILL_H) / 2));
  const edge = phone ? 10 : 20; // clear of the scroll bar
  const pill = { right: Math.max(8, r.vw - r.right + edge), bottom: Math.max(8, r.vh - r.bottom + lift) };

  const width = Math.min(wide ? WIDE : WIDTH, r.vw - 2 * GAP);
  // where the work area is narrower than the panel, the panel moves right until its left edge is in the window
  const right = Math.max(GAP, Math.min(r.vw - r.right + GAP, r.vw - GAP - width));
  // the window's full height under the top bar, with a small gap above and below
  let height = r.vh - r.head - 2 * GAP;
  let bottom = GAP;
  if (height < LEAST) { height = Math.min(LEAST, r.vh - 2 * 8); bottom = Math.min(bottom, r.vh - 8 - height); }
  const panel = { right, bottom, width, height };

  let toasts: Dock['toasts'];
  if (phone && open) toasts = { right: 12, top: 64 };
  else if (!open) toasts = { right: Math.min(pill.right, Math.max(8, r.vw - TOAST_W - 20)), bottom: pill.bottom + PILL_H + 10 };
  else if (r.vw - right - width - 12 >= TOAST_W + 12) toasts = { right: right + width + 12, bottom };
  else toasts = { right: GAP, top: 60 };
  return { phone, pill, panel, toasts };
}
