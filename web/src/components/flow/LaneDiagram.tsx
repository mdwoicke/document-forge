// A process flow drawn in lanes (shared/flowlanes.ts lays it out, shared/flowlanes-svg.ts draws it). Colours are theme
// tokens, so a theme change needs no new drawing. When the layout cannot vouch for its own picture, the earlier Mermaid
// drawing is shown instead, and `onLayout` gets the reason, so the screen can say so next to the drawing.
import { useEffect, useId, useRef, useState } from 'react';
import type { FlowData } from '@shared/types.ts';
import { MARGIN, estimateWidth, layoutLanes, type LaneFailure, type LaneLayout, type Measure } from '@shared/flowlanes.ts';
import { LANE_TYPE_WORD, SCREEN_PALETTE, lanesSvg } from '@shared/flowlanes-svg.ts';
import { Mermaid, type DrawFailure } from '../Mermaid.tsx';
import { Loading } from '../states.tsx';
import '../../styles/lanes.css';

const FACE = '"IBM Plex Sans"';
const WEIGHTS = [400, 500, 600] as const;

/** Text widths in the real font; the built-in estimate where there is no canvas to measure with. */
async function screenMeasure(flow: FlowData): Promise<Measure> {
  // `ready` only covers fonts the page has already asked for, so ask for these first, with the flow's own letters (the
  // font comes in parts by alphabet). A part that fails to load falls back to the next font, as the drawing does.
  const words = (flow?.steps ?? []).map((s) => `${s.lane} ${s.label} ${(s.next ?? []).map((n) => n.label ?? '').join(' ')}`).join(' ') || 'a';
  await Promise.all(WEIGHTS.map((w) => document.fonts.load(`${w} 13px ${FACE}`, words).catch(() => [])));
  await document.fonts.ready;
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return estimateWidth;
  return (text, weight) => { ctx.font = `${weight} 13px ${FACE}, "Segoe UI", system-ui, sans-serif`; return ctx.measureText(text).width; };
}

/** The layout the screen is showing, for the download: measured with the real font. */
export async function measuredLayout(flow: FlowData): Promise<LaneLayout | LaneFailure> {
  return layoutLanes(flow, { measure: await screenMeasure(flow) });
}

/** How the earlier drawing went: it is on the page, or why there is none. */
export type EarlierResult = 'drawn' | DrawFailure;

/** `onRendered` is called with the figure each time a drawing lands in the page, as Mermaid does. `onEarlier` says how the
 *  earlier drawing went, whenever it is the one to show. */
export function LaneDiagram({ flow, label, onRendered, onLayout, onEarlier, forceFallback = false, fallbackCode }: {
  flow: FlowData; label: string; onRendered?: (el: HTMLElement) => void; onLayout?: (kind: 'lanes' | 'fallback', reason?: string) => void;
  onEarlier?: (r: EarlierResult) => void; forceFallback?: boolean; fallbackCode: string;
}) {
  const box = useRef<HTMLElement>(null);
  const cb = useRef({ onRendered, onLayout });
  cb.current = { onRendered, onLayout };
  const rid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const [drawn, setDrawn] = useState<{ flow: FlowData; layout: LaneLayout; svg: string } | { flow: FlowData; reason: string }>();

  useEffect(() => {
    if (forceFallback) return;
    let alive = true;
    measuredLayout(flow).catch((): LaneFailure => ({ ok: false, reason: 'the text could not be measured' })).then((l) => {
      if (!alive) return;
      setDrawn(l.ok ? { flow, layout: l, svg: lanesSvg(l, { palette: SCREEN_PALETTE, idPrefix: rid }).svg } : { flow, reason: l.reason });
    });
    return () => { alive = false; };
  }, [flow, forceFallback, rid]);

  useEffect(() => {
    if (forceFallback) { cb.current.onLayout?.('fallback'); return; }
    if (!drawn) return;
    if ('reason' in drawn) { cb.current.onLayout?.('fallback', drawn.reason); return; }
    cb.current.onLayout?.('lanes');
    if (box.current) cb.current.onRendered?.(box.current);
  }, [drawn, forceFallback]);

  if (forceFallback || (drawn && !('layout' in drawn))) {
    return <Mermaid code={fallbackCode} label={label} onRendered={(el) => { onEarlier?.('drawn'); onRendered?.(el); }} onFailed={onEarlier} />;
  }
  if (!drawn) return <Loading lines={4} label={`Drawing ${label}`} />;
  const l = drawn.layout;
  return (
    <figure ref={box} className="lane-box mermaid-box" role="img" aria-label={label}>
      <div className="lane-svg" dangerouslySetInnerHTML={{ __html: drawn.svg }} />
      {/* the same names again, over the drawing's own header: this strip stays at the top of the view while panning down */}
      <div className="lane-heads" data-dv-sticky="" aria-hidden="true" style={{ width: l.width, height: l.headerH - 8 }}>
        {l.lanes.map((k) => (
          <div key={k.index} className="lane-head" style={{ left: k.x, top: MARGIN, width: k.w, height: l.headerH - MARGIN - 8 }}>
            {k.nameLines.map((t, i) => <span key={i} className="lane-head-name">{t}</span>)}
            <span className="lane-head-type">{LANE_TYPE_WORD[k.type]}</span>
          </div>
        ))}
      </div>
    </figure>
  );
}
