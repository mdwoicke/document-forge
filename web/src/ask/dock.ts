// Where the pill and the panel go. Both stay inside the scrolling part of the work area, so they never lie over the
// bars pinned under it (approval gate, "Next" bar, trace strip) or over the source panel on the right.
export interface Room {
  vw: number; vh: number;
  /** the scrolling part of the work area: its top, right and bottom edges in the window */
  top: number; right: number; bottom: number;
  /** top edge of the approval gate or "Next" bar; the window's bottom when there is none */
  gateTop: number;
  /** bottom of the trace strip's own header when a strip is open */
  traceHead?: number;
}
export interface Dock { phone: boolean; pill: { right: number; bottom: number }; panel: { right: number; bottom: number; width: number; height: number }; toasts: { right: number; bottom: number } | { right: number; top: number } }

export const PHONE = 640;
const PILL_H = 38, GAP = 16, WIDTH = 420, WIDE = 760, TALL = 640, TALL_WIDE = 760, LEAST = 300, TOAST_W = 380;

export function place(r: Room, wide: boolean, open: boolean): Dock {
  const phone = r.vw <= PHONE;
  // an enlarged trace can leave a slot only a little taller than the pill: centre the pill in it
  const lift = Math.max(2, Math.min(GAP, (r.bottom - r.top - PILL_H) / 2));
  const edge = phone ? 10 : 20; // clear of the scroll bar
  const pill = { right: Math.max(8, r.vw - r.right + edge), bottom: Math.max(8, r.vh - r.bottom + lift) };

  const width = Math.min(wide ? WIDE : WIDTH, r.vw - 2 * GAP);
  // where the work area is narrower than the panel, the panel moves right until its left edge is in the window
  const right = Math.max(GAP, Math.min(r.vw - r.right + GAP, r.vw - GAP - width));
  // above the trace strip when that leaves enough height, else over its cards, below its header and above the gate
  let floor = r.bottom, ceil = r.top;
  if (floor - ceil - 2 * GAP < LEAST && r.traceHead !== undefined) { floor = r.gateTop; if (floor - r.traceHead - 2 * GAP >= LEAST) ceil = r.traceHead; }
  let height = Math.min(wide ? TALL_WIDE : TALL, floor - ceil - 2 * GAP);
  let bottom = r.vh - floor + GAP;
  if (height < LEAST) { height = Math.min(LEAST, r.vh - 2 * 8); bottom = Math.min(bottom, r.vh - 8 - height); }
  const panel = { right, bottom, width, height };

  let toasts: Dock['toasts'];
  if (phone && open) toasts = { right: 12, top: 64 };
  else if (!open) toasts = { right: Math.min(pill.right, Math.max(8, r.vw - TOAST_W - 20)), bottom: pill.bottom + PILL_H + 10 };
  else if (r.vw - right - width - 12 >= TOAST_W + 12) toasts = { right: right + width + 12, bottom };
  else toasts = { right: GAP, top: 60 };
  return { phone, pill, panel, toasts };
}
