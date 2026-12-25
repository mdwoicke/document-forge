// Primitives. Colour props take meaning, not hue names chosen for looks:
//   tone="teal"  the active moment (primary action, current item)
//   tone="amber" a human needs to answer this
//   tone="red"   failure or conflict
//   tone="green" passed or approved
import { forwardRef, useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode, type KeyboardEvent } from 'react';
import { Icon, type IconName } from './Icon.tsx';
import { tabIntro } from '../lib/pageGuide.ts';

export type Tone = 'teal' | 'amber' | 'red' | 'green' | 'quiet' | 'neutral';

// ---------- Button ----------
export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'primary' | 'approve' | 'danger' | 'ghost';
  size?: 'md' | 'sm';
  icon?: IconName;
  iconOnly?: boolean;
  kbd?: string;
  /** When set, the button is disabled and the reason is shown as its tooltip and to screen readers. */
  disabledReason?: string;
}
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({ variant = 'default', size = 'md', icon, iconOnly, kbd, disabledReason, className, children, disabled, title, ...rest }, ref) {
  const cls = ['btn', variant !== 'default' && variant, size === 'sm' && 'sm', iconOnly && 'icon', className].filter(Boolean).join(' ');
  const off = disabled || !!disabledReason;
  const reasonId = useId();
  const btn = (
    <button ref={ref} type="button" className={cls} disabled={off} title={title ?? (iconOnly && typeof rest['aria-label'] === 'string' ? rest['aria-label'] : undefined)}
      aria-describedby={disabledReason ? reasonId : undefined} {...rest}>
      {icon && <Icon name={icon} />}
      {!iconOnly && children}
      {kbd && !iconOnly && <Kbd>{kbd}</Kbd>}
    </button>
  );
  if (!disabledReason) return btn;
  return <Tooltip text={disabledReason} id={reasonId}>{btn}</Tooltip>;
});

// ---------- Pill (a state) ----------
export function Pill({ tone = 'neutral', dot = true, children, title }: { tone?: Tone; dot?: boolean; children: ReactNode; title?: string }) {
  return <span className={`pill ${tone}`} title={title}>{dot && <span className="dot" aria-hidden="true" />}{children}</span>;
}

// ---------- Tag (a category or label) ----------
export function Tag({ tone, children, title }: { tone?: Exclude<Tone, 'quiet' | 'neutral'>; children: ReactNode; title?: string }) {
  return <span className={`tag ${tone ?? ''}`} title={title}>{children}</span>;
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

// ---------- Tooltip ----------
export function Tooltip({ text, children, below, id }: { text: string; children: ReactNode; below?: boolean; id?: string }) {
  return (
    <span className="tip-host">
      {children}
      <span role="tooltip" id={id} className={`tip ${below ? 'below' : ''}`}>{text}</span>
    </span>
  );
}

// ---------- Meter (0..100, higher is better unless invert) ----------
export function Meter({ value, label, showValue = true, tone, width }: { value: number; label: string; showValue?: boolean; tone?: 'teal'; width?: number }) {
  const v = Math.max(0, Math.min(100, Math.round(value)));
  const grade = tone ?? (v >= 75 ? 'good' : v >= 50 ? 'fair' : 'poor');
  return (
    <span className={`meter ${grade}`} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={v} aria-label={label} style={width ? { width } : undefined}>
      <span className="track"><span className="fill" style={{ width: `${v}%` }} /></span>
      {showValue && <span className="val">{v}</span>}
    </span>
  );
}

// ---------- Field ----------
export function Field({ label, hint, error, children, htmlFor }: { label: ReactNode; hint?: ReactNode; error?: string; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="field">
      {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span className="label">{label}</span>}
      {children}
      {error ? <span className="err" role="alert">{error}</span> : hint ? <span className="hint">{hint}</span> : null}
    </div>
  );
}

// ---------- Segmented (radio group) ----------
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  const move = (e: KeyboardEvent, i: number) => {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const next = options[(i + d + options.length) % options.length];
    onChange(next.value);
    const host = (e.currentTarget as HTMLElement).parentElement;
    requestAnimationFrame(() => (host?.querySelector('[aria-checked="true"]') as HTMLElement | null)?.focus());
  };
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o, i) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} tabIndex={o.value === value ? 0 : -1}
          onClick={() => onChange(o.value)} onKeyDown={(e) => move(e, i)}>{o.label}</button>
      ))}
    </div>
  );
}

// ---------- Tabs ----------
export interface TabDef<T extends string> { id: T; label: string; count?: number; countTone?: 'amber' }
export function Tabs<T extends string>({ tabs, value, onChange, label, idBase }: { tabs: TabDef<T>[]; value: T; onChange: (v: T) => void; label: string; idBase: string }) {
  const move = (e: KeyboardEvent, i: number) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); const t = e.key === 'Home' ? tabs[0] : tabs[tabs.length - 1]; onChange(t.id); focusTab(t.id); return; }
    if (!d) return;
    e.preventDefault();
    const t = tabs[(i + d + tabs.length) % tabs.length]; onChange(t.id); focusTab(t.id);
  };
  const focusTab = (id: string) => requestAnimationFrame(() => document.getElementById(`${idBase}-tab-${id}`)?.focus());

  // Tabs that do not fit go into a "More" menu; the selected tab always stays in the bar, fully visible.
  const host = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(tabs.length);
  const [menu, setMenu] = useState(false);
  const sig = tabs.map((t) => `${t.label}|${t.count ?? ''}`).join('/');
  useLayoutEffect(() => {
    const el = host.current; const r = ruler.current;
    if (!el || !r) return;
    const measure = () => {
      const widths = [...r.querySelectorAll<HTMLElement>('[data-w]')].map((b) => b.offsetWidth);
      const more = (r.querySelector<HTMLElement>('[data-more]')?.offsetWidth ?? 80);
      const gap = parseFloat(getComputedStyle(r).columnGap || '0') || 0;
      const avail = el.clientWidth;
      const total = widths.reduce((a, w) => a + w, 0) + gap * Math.max(0, widths.length - 1);
      if (total <= avail) { setFit(widths.length); return; }
      let used = more; let k = 0;
      for (const w of widths) { if (used + gap + w > avail) break; used += gap + w; k++; }
      setFit(Math.max(1, k));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [sig]);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent | globalThis.KeyboardEvent) => {
      if (e instanceof MouseEvent ? !host.current?.contains(e.target as Node) : e.key === 'Escape') setMenu(false);
    };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [menu]);
  const sel = Math.max(0, tabs.findIndex((t) => t.id === value));
  const shown = new Set(tabs.slice(0, fit).map((t) => t.id));
  if (!shown.has(value) && fit < tabs.length) { shown.delete(tabs[fit - 1]?.id); shown.add(tabs[sel].id); }
  const hidden = tabs.filter((t) => !shown.has(t.id));
  const body = (t: TabDef<T>) => <>{t.label}{t.count !== undefined && <span className={`count ${t.countTone ?? ''}`}>{t.count}</span>}</>;
  return (
    <div className="tabs-host" ref={host}>
      <div className="tabs" role="tablist" aria-label={label}>
        {tabs.map((t, i) => shown.has(t.id) && (
          <button key={t.id} id={`${idBase}-tab-${t.id}`} role="tab" type="button" aria-selected={t.id === value} aria-controls={`${idBase}-panel-${t.id}`}
            tabIndex={t.id === value ? 0 : -1} onClick={() => onChange(t.id)} onKeyDown={(e) => move(e, i)}>
            {body(t)}
          </button>
        ))}
      </div>
      {hidden.length > 0 && (
        <div className="tabs-more">
          <button type="button" className="tabs-more-btn" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)}
            title={`More views: ${hidden.map((t) => t.label).join(', ')}`}>
            More<span className="count">{hidden.length}</span><Icon name="chevronDown" size={12} />
          </button>
          {menu && (
            <div className="tabs-menu card" role="menu" aria-label={`More ${label.toLowerCase()}`}>
              {hidden.map((t) => (
                <button key={t.id} type="button" role="menuitem" onClick={() => { setMenu(false); onChange(t.id); focusTab(t.id); }}>{body(t)}</button>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="tabs tabs-ruler" ref={ruler} aria-hidden="true">
        {tabs.map((t) => <span key={t.id} role="presentation" data-w className="tab-like">{body(t)}</span>)}
        <span data-more className="tabs-more-btn">More<span className="count">9</span><Icon name="chevronDown" size={12} /></span>
      </div>
    </div>
  );
}
export function TabPanel({ idBase, id, children }: { idBase: string; id: string; children: ReactNode }) {
  const intro = tabIntro(idBase, id);
  return (
    <div className="tabpanel" role="tabpanel" id={`${idBase}-panel-${id}`} aria-labelledby={`${idBase}-tab-${id}`} tabIndex={-1}>
      {intro && <p className="tab-intro" data-testid="tab-intro">{intro}</p>}
      {children}
    </div>
  );
}

// ---------- Callout ----------
export function Callout({ tone, icon, children }: { tone?: 'amber' | 'red' | 'green'; icon?: IconName; children: ReactNode }) {
  return <div className={`callout ${tone ?? ''}`} role={tone === 'red' ? 'alert' : undefined}><Icon name={icon ?? (tone === 'amber' ? 'question' : tone === 'red' ? 'alert' : tone === 'green' ? 'check' : 'info')} /><div>{children}</div></div>;
}

// ---------- Stat ----------
export function Stat({ value, label, tone }: { value: ReactNode; label: string; tone?: 'amber' | 'red' | 'green' }) {
  return <div className={`stat ${tone ?? ''}`}><span className="v">{value}</span><span className="l">{label}</span></div>;
}

// ---------- Section ----------
export function Section({ title, aside, children, id }: { title: string; aside?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section className="section" aria-labelledby={id ? `${id}-h` : undefined} id={id}>
      <div className="section-head"><h2 id={id ? `${id}-h` : undefined}>{title}</h2>{aside && <span className="muted">{aside}</span>}</div>
      {children}
    </section>
  );
}

/** Page header for every screen: eyebrow (stage number), serif title, one-line lede, actions. */
export function PageHead({ eyebrow, title, lede, actions }: { eyebrow?: string; title: string; lede?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-head">
      <div className="titles">
        {eyebrow && <span className="eyebrow">{eyebrow}</span>}
        <h1>{title}</h1>
        {lede && <p className="lede">{lede}</p>}
      </div>
      {actions && <div className="actions">{actions}</div>}
    </header>
  );
}

export const confidenceTone = (c: string): Tone => (c === 'low' ? 'red' : 'neutral');
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
