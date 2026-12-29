// A small button with a menu under it, used by the pin on a row of numbers and by each tile. Arrow keys move, Esc closes,
// and the focus goes back to the button.
import { forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Icon, type IconName } from '../../../components/Icon.tsx';
import { onEscape } from '../../../ask/keys.ts';

export interface MenuItem { id: string; label: string; icon?: IconName; run: () => void; /** a choice that can be on or off */ checked?: boolean; off?: boolean; danger?: boolean }
interface Props { label: string; icon: IconName; items: MenuItem[]; className?: string; pressed?: boolean; busy?: boolean; onOpen?: (open: boolean) => void }

export const Menu = forwardRef<HTMLButtonElement, Props>(function Menu({ label, icon, items, className = '', pressed, busy, onOpen }, ref) {
  const [open, setOpen] = useState(false);
  const host = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  useImperativeHandle(ref, () => button.current!);
  // the focus leaves the list before the list goes away, so it is never dropped on the page
  const close = (refocus = true) => { if (refocus) button.current?.focus({ preventScroll: true }); setOpen(false); };
  const rows = () => [...(list.current?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? [])];
  useLayoutEffect(() => { onOpen?.(open); if (open) { rows()[0]?.focus({ preventScroll: true }); list.current?.scrollIntoView({ block: 'nearest' }); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!host.current?.contains(e.target as Node)) close(false); };
    document.addEventListener('pointerdown', away, true);
    const free = onEscape(() => close()); // inside the chat, Esc closes this before it closes the chat
    return () => { document.removeEventListener('pointerdown', away, true); free(); };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key === 'Tab') { close(); return; }
    const all = rows(); const i = all.indexOf(document.activeElement as HTMLElement);
    const to = e.key === 'ArrowDown' ? (i + 1) % all.length : e.key === 'ArrowUp' ? (i - 1 + all.length) % all.length : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : -1;
    if (to >= 0) { e.preventDefault(); e.stopPropagation(); all[to]?.focus(); }
  };
  return (
    <span ref={host} className={`ht-menu-host ${open ? 'open' : ''}`}>
      <button ref={button} type="button" className={className} aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} aria-pressed={pressed} aria-busy={busy || undefined}
        onClick={() => setOpen((o) => !o)}><Icon name={icon} size={15} /></button>
      {open && (
        <div ref={list} id={id} className="ht-menu" role="menu" aria-label={label} onKeyDown={onKey}>
          {items.map((it) => (
            <button key={it.id} type="button" role={it.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={it.checked} disabled={it.off} className={it.danger ? 'danger' : ''} tabIndex={-1} onClick={() => { close(); it.run(); }}>
              {it.checked !== undefined ? <span className="tick" aria-hidden="true">{it.checked && <Icon name="check" size={13} />}</span> : it.icon && <Icon name={it.icon} size={14} />}<span>{it.label}</span>
            </button>
          ))}
        </div>
      )}
    </span>
  );
});
