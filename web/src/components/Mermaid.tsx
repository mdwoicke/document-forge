// <Mermaid>: lazy-loads mermaid on first use, themes it from the CSS tokens, re-renders when the
// theme changes, and shows a plain error state (with the source) if the diagram cannot be drawn.
import { useEffect, useId, useRef, useState } from 'react';
import { useUi } from '../store/ui.ts';
import { ErrorState, Loading } from './states.tsx';
import { diagramForTheme } from '../lib/diagramTheme.ts';

type MermaidApi = typeof import('mermaid')['default'];
let loader: Promise<MermaidApi> | null = null;
const load = () => (loader ??= import('mermaid').then((m) => m.default));

const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** `onRendered`, when given, is called with the figure each time a drawing (or a theme re-draw) lands in the page. */
export function Mermaid({ code, label, onRendered }: { code: string; label: string; onRendered?: (container: HTMLElement) => void }) {
  const theme = useUi((s) => s.theme);
  const box = useRef<HTMLElement>(null);
  const cb = useRef(onRendered);
  cb.current = onRendered;
  const rid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const [svg, setSvg] = useState<string>();
  const [err, setErr] = useState<string>();
  const [n, setN] = useState(0);

  useEffect(() => {
    let alive = true;
    setErr(undefined);
    load().then(async (mermaid) => {
      mermaid.initialize({
        startOnLoad: false, securityLevel: 'strict', theme: 'base', fontFamily: 'IBM Plex Sans, sans-serif',
        themeVariables: {
          background: token('--surface'), primaryColor: token('--surface'), primaryTextColor: token('--ink'), primaryBorderColor: token('--line-strong') || token('--muted'),
          lineColor: token('--muted'), secondaryColor: token('--paper'), tertiaryColor: token('--paper'), textColor: token('--ink'),
          noteBkgColor: token('--paper'), noteTextColor: token('--ink'), edgeLabelBackground: token('--surface'), fontSize: '13px',
        },
      });
      try {
        const out = await mermaid.render(`mmd-${rid}-${n}`, diagramForTheme(code, theme === 'dark', token('--paper') || undefined, token('--ink') || undefined));
        if (alive) setSvg(out.svg);
      } catch (e) {
        if (alive) setErr(e instanceof Error ? e.message : String(e));
      }
    }).catch(() => alive && setErr('The diagram library could not be loaded.'));
    return () => { alive = false; };
  }, [code, theme, n, rid]);
  useEffect(() => { if (svg && box.current) cb.current?.(box.current); }, [svg]);

  if (err) return <ErrorState title="This diagram could not be drawn" message="The diagram text has a mistake the drawing library could not read. The text is shown below so it can be corrected." detail={err} onRetry={() => setN(n + 1)} compact />;
  if (!svg) return <Loading lines={4} label={`Drawing ${label}`} />;
  return <figure ref={box} className="mermaid-box" role="img" aria-label={label} style={{ margin: 0 }} dangerouslySetInnerHTML={{ __html: svg }} />;
}
