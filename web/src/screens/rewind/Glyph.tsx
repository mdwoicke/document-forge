// The mark of each kind of moment on the timeline: a shape and a colour of its own, never colour alone.
import type { MomentKind } from '@shared/rewind.ts';

const SHAPE: Record<MomentKind, React.ReactNode> = {
  upload: <><rect x="2.5" y="2.5" width="11" height="11" rx="1.5" /><path className="cut" d="M8 11V5.4M5.6 7.6 8 5.2l2.4 2.4" /></>,
  run: <><circle cx="8" cy="8" r="6" /><path className="cut fill" d="M6.6 5.4v5.2L10.8 8z" /></>,
  approval: <><path d="M8 1.4 13.7 4.7v6.6L8 14.6 2.3 11.3V4.7z" /><path className="cut" d="m5.4 8.2 1.9 1.9 3.4-3.9" /></>,
  edit: <path d="M8 1.6 14.4 8 8 14.4 1.6 8z" />,
  change: <><path d="M8 1.8 15 14H1z" /><path className="cut" d="M8 6.4v3.6M8 11.9v.2" /></>,
  plan: <path className="open" d="M2.8 4h10.4M2.8 8h7.2M2.8 12h9" />,
  results: <path className="open" d="M3.6 13.4V8.6M8 13.4V3M12.4 13.4V6" />,
  other: <circle className="open" cx="8" cy="8" r="3.4" />,
  now: <rect x="5.4" y="1.4" width="5.2" height="13.2" rx="2.6" />,
};
export function Glyph({ kind, size = 16 }: { kind: MomentKind; size?: number }) {
  return <svg className={`rw-glyph ${kind}`} viewBox="0 0 16 16" width={size} height={size} aria-hidden="true" focusable="false">{SHAPE[kind]}</svg>;
}
