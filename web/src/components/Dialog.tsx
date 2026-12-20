// <Dialog> and <Drawer>: modal, focus-trapped, Esc closes, focus returns to the opener.
import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button } from './primitives.tsx';

/** Open modals, newest last: only the top one answers Esc and Tab, so a dialog opened from a drawer closes alone. */
const stack: object[] = [];

function useModal(open: boolean, onClose: () => void) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const me = {};
    stack.push(me);
    const opener = document.activeElement as HTMLElement | null;
    const t = requestAnimationFrame(() => {
      const el = box.current?.querySelector<HTMLElement>('[autofocus], input, textarea, select, button:not([data-close])') ?? box.current;
      el?.focus();
    });
    const key = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== me) return;
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); return; }
      if (e.key !== 'Tab' || !box.current) return;
      const f = Array.from(box.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])'));
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', key, true);
    return () => { cancelAnimationFrame(t); document.removeEventListener('keydown', key, true); const i = stack.indexOf(me); if (i >= 0) stack.splice(i, 1); if (opener?.isConnected) opener.focus(); };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return box;
}

export interface DialogProps { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean; description?: ReactNode }
export function Dialog({ open, onClose, title, children, footer, wide, description }: DialogProps) {
  const box = useModal(open, onClose);
  if (!open) return null;
  return createPortal(
    <div className="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} className={`dialog ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby="dlg-title" tabIndex={-1}>
        <div className="dialog-head">
          <div style={{ flex: 1, minWidth: 0 }}>
            <h2 id="dlg-title">{title}</h2>
            {description && <p className="muted small" style={{ marginTop: 4 }}>{description}</p>}
          </div>
          <Button iconOnly icon="close" variant="ghost" aria-label="Close" data-close onClick={onClose} />
        </div>
        <div className="dialog-body">{children}</div>
        {footer && <div className="dialog-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function Drawer({ open, onClose, title, children, footer }: Omit<DialogProps, 'wide'>) {
  const box = useModal(open, onClose);
  if (!open) return null;
  return createPortal(
    <>
      <div className="drawer-scrim" onMouseDown={onClose} />
      <div ref={box} className="drawer" role="dialog" aria-modal="true" aria-labelledby="drw-title" tabIndex={-1}>
        <div className="dialog-head"><h2 id="drw-title">{title}</h2><Button iconOnly icon="close" variant="ghost" aria-label="Close" data-close onClick={onClose} /></div>
        <div className="dialog-body" style={{ flex: 1 }}>{children}</div>
        {footer && <div className="dialog-foot">{footer}</div>}
      </div>
    </>,
    document.body,
  );
}
