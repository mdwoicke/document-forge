// <TraceTarget>: wrap anything that represents a graph node (a requirement row, a story card, a test,
// a document paragraph, a failed result). It gets one consistent affordance everywhere:
//   click or Enter  select it: the lineage strip opens, the source panel scrolls to its citations,
//                   unrelated items dim
//   T               same, from the keyboard while it has focus
//   Esc             (global) clears the trace
// Clicks that land on an interactive child (button, link, input, [data-no-trace]) are ignored, so rows
// can still hold their own controls.
import { createElement, useCallback, type HTMLAttributes, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { useTrace as useTraceStore, type TraceSeed } from '../store/trace.ts';

const INTERACTIVE = 'button, a, input, select, textarea, label, summary, [contenteditable="true"], [data-no-trace]';

export interface TraceTargetProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  id: string;
  kind?: TraceSeed['kind'];
  /** shown in the strip at once while the full lineage loads */
  title?: string;
  assumption?: boolean;
  as?: 'div' | 'tr' | 'li' | 'article' | 'span' | 'p' | 'section';
  children: ReactNode;
}

/** Hook form for custom elements: returns props to spread and the item's trace state. */
export function useTraceTarget(id: string, seed: TraceSeed = {}) {
  const inLineage = useTraceStore((s) => s.lineage.has(id));
  const isFocus = useTraceStore((s) => s.focusId === id);
  const select = useCallback(() => { void useTraceStore.getState().select(id, seed, { open: true }); }, [id, seed.kind, seed.title, seed.assumption]); // eslint-disable-line react-hooks/exhaustive-deps
  const props = {
    'data-trace-id': id,
    'data-nav': '',
    tabIndex: 0,
    onClick: (e: MouseEvent<HTMLElement>) => {
      const hit = (e.target as HTMLElement).closest(INTERACTIVE);
      if (hit && hit !== e.currentTarget && e.currentTarget.contains(hit)) return;
      if (window.getSelection()?.toString()) return; // the user is selecting text
      select();
    },
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === 'Enter' || e.key === 't' || e.key === 'T') { e.preventDefault(); select(); }
    },
  };
  return { props, inLineage, isFocus, select };
}

export function TraceTarget({ id, kind, title, assumption, as = 'div', className, children, onClick, onKeyDown, ...rest }: TraceTargetProps) {
  const { props, inLineage, isFocus } = useTraceTarget(id, { kind, title, assumption });
  const cls = ['trace-target', inLineage && 'in-lineage', isFocus && 'trace-focus', className].filter(Boolean).join(' ');
  return createElement(as, {
    ...rest, ...props, className: cls,
    'aria-describedby': isFocus ? 'lineage-live' : undefined,
    onClick: (e: MouseEvent<HTMLElement>) => { onClick?.(e); if (!e.defaultPrevented) props.onClick(e); },
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => { onKeyDown?.(e); if (!e.defaultPrevented) props.onKeyDown(e); },
  }, children);
}

/** The trace store, for screens: `const { focusId, select, clear } = useTrace()`. */
export { useTraceStore as useTrace };
