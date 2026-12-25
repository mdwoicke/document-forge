// <Mermaid>: lazy-loads mermaid on first use, themes it from the CSS tokens, re-renders when the
// theme changes, and shows a plain error state (with the source) if the diagram cannot be drawn.
import { useEffect, useId, useRef, useState } from 'react';
import { useUi } from '../store/ui.ts';
import { ErrorState, Loading } from './states.tsx';
import { diagramForTheme } from '../lib/diagramTheme.ts';

type MermaidApi = typeof import('mermaid')['default'];
let loader: Promise<MermaidApi> | null = null;
const load = () => (loader ??= import('mermaid').then((m) => m.default));

/** Mermaid keeps one set of settings for the whole page, so a drawing sets them and is made before the next one starts. */
let turn: Promise<unknown> = Promise.resolve();
const inTurn = <T,>(make: () => Promise<T>): Promise<T> => { const mine = turn.then(make, make); turn = mine.catch(() => undefined); return mine; };

/** `large`: more text or more links than the library draws. `text`: it could not read the text. */
export type DrawFailure = 'large' | 'text';
export class DrawError extends Error {
  readonly why: DrawFailure;
  constructor(why: DrawFailure, message: string) { super(message); this.why = why; }
}
/** The longest text that is drawn. Past its own limit Mermaid draws a box saying so and calls it a success, so the limit
 *  is checked here, and Mermaid's is set out of reach. */
const MAX_TEXT = 50_000;
const LIMITS = { maxTextSize: MAX_TEXT * 4 };
/** The SVG text of a drawing. Throws a DrawError when there is none: an error picture is never handed on as a drawing. */
async function draw(mermaid: MermaidApi, id: string, code: string): Promise<string> {
  if (code.length > MAX_TEXT) throw new DrawError('large', `The diagram text has ${code.length.toLocaleString('en-US')} characters and ${MAX_TEXT.toLocaleString('en-US')} can be drawn at most.`);
  try {
    const out = await mermaid.render(id, code);
    if (out.diagramType === 'error') throw new Error('The drawing library could not read the text.');
    return out.svg;
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (/^Edge limit exceeded/.test(m)) throw new DrawError('large', 'The diagram has more links than the 500 that can be drawn.');
    throw new DrawError('text', m);
  } finally { document.getElementById(`d${id}`)?.remove(); } // Mermaid leaves its work area behind when it fails
}

const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** The light theme's colours (tokens.css), for a drawing that leaves the app whatever theme the screen has. */
const LIGHT = { paper: '#F3F6F7', surface: '#FFFFFF', ink: '#102230', muted: '#4D6170' };
let lightCount = 0;
/**
 * The SVG text of a drawing in light colours with plain text labels (no HTML inside), for a download. It has not been
 * cleaned: pass it through sanitizeSvg (components/viewer/export.ts) before it is used. Throws a DrawError when it cannot be drawn.
 */
export async function renderMermaidLight(code: string): Promise<string> {
  const mermaid = await load();
  return inTurn(async () => {
    mermaid.initialize({
      ...LIMITS, startOnLoad: false, securityLevel: 'strict', theme: 'base', fontFamily: 'IBM Plex Sans, sans-serif', htmlLabels: false, flowchart: { htmlLabels: false },
      themeVariables: {
        background: LIGHT.surface, primaryColor: LIGHT.surface, primaryTextColor: LIGHT.ink, primaryBorderColor: LIGHT.muted,
        lineColor: LIGHT.muted, secondaryColor: LIGHT.paper, tertiaryColor: LIGHT.paper, textColor: LIGHT.ink,
        noteBkgColor: LIGHT.paper, noteTextColor: LIGHT.ink, edgeLabelBackground: LIGHT.surface, fontSize: '13px',
      },
    });
    return draw(mermaid, `mmd-light-${++lightCount}`, diagramForTheme(code, false));
  });
}

/** `onRendered`, when given, is called with the figure each time a drawing (or a theme re-draw) lands in the page;
 *  `onFailed` when there is no drawing and the error state shows instead. */
export function Mermaid({ code, label, onRendered, onFailed }: { code: string; label: string; onRendered?: (container: HTMLElement) => void; onFailed?: (why: DrawFailure) => void }) {
  const theme = useUi((s) => s.theme);
  const box = useRef<HTMLElement>(null);
  const cb = useRef({ onRendered, onFailed });
  cb.current = { onRendered, onFailed };
  const rid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const [svg, setSvg] = useState<string>();
  const [err, setErr] = useState<DrawError>();
  const [n, setN] = useState(0);

  useEffect(() => {
    let alive = true;
    setErr(undefined);
    load().then((mermaid) => inTurn(async () => {
      if (!alive) return;
      mermaid.initialize({
        ...LIMITS, startOnLoad: false, securityLevel: 'strict', theme: 'base', fontFamily: 'IBM Plex Sans, sans-serif',
        themeVariables: {
          background: token('--surface'), primaryColor: token('--surface'), primaryTextColor: token('--ink'), primaryBorderColor: token('--line-strong') || token('--muted'),
          lineColor: token('--muted'), secondaryColor: token('--paper'), tertiaryColor: token('--paper'), textColor: token('--ink'),
          noteBkgColor: token('--paper'), noteTextColor: token('--ink'), edgeLabelBackground: token('--surface'), fontSize: '13px',
        },
      });
      try {
        const out = await draw(mermaid, `mmd-${rid}-${n}`, diagramForTheme(code, theme === 'dark', token('--paper') || undefined, token('--ink') || undefined));
        if (alive) setSvg(out);
      } catch (e) {
        // the last drawing goes too, so the next one counts as new even when it is the same
        if (alive) { setSvg(undefined); setErr(e instanceof DrawError ? e : new DrawError('text', String(e))); }
      }
    })).catch(() => alive && setErr(new DrawError('text', 'The diagram library could not be loaded.')));
    return () => { alive = false; };
  }, [code, theme, n, rid]);
  useEffect(() => { if (svg && box.current) cb.current.onRendered?.(box.current); }, [svg]);
  useEffect(() => { if (err) cb.current.onFailed?.(err.why); }, [err]);

  if (err?.why === 'large') return <ErrorState title="This diagram could not be drawn" message="It is too large for the drawing library." detail={err.message} compact />;
  if (err) return <ErrorState title="This diagram could not be drawn" message="The diagram text has a mistake the drawing library could not read. The text is shown below so it can be corrected." detail={err.message} onRetry={() => setN(n + 1)} compact />;
  if (!svg) return <Loading lines={4} label={`Drawing ${label}`} />;
  return <figure ref={box} className="mermaid-box" role="img" aria-label={label} style={{ margin: 0 }} dangerouslySetInnerHTML={{ __html: svg }} />;
}
