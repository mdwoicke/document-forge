import { useUi } from '../store/ui.ts';
import { Button } from './primitives.tsx';

export function Toasts() {
  const toasts = useUi((s) => s.toasts);
  const dismiss = useUi((s) => s.dismissToast);
  return (
    <div className="toasts" role="region" aria-label="Notifications">
      <div aria-live="polite" className="sr-only">{toasts.map((t) => t.text).join('. ')}</div>
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.tone}`} role={t.tone === 'red' ? 'alert' : 'status'}>
          <p>{t.text}</p>
          {t.action && <Button size="sm" onClick={() => { t.action!.run(); dismiss(t.id); }}>{t.action.label}</Button>}
          <Button size="sm" variant="ghost" iconOnly icon="close" aria-label="Dismiss" onClick={() => dismiss(t.id)} />
        </div>
      ))}
    </div>
  );
}
