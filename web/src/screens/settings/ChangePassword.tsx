// Change your own password: a small form used in the account menu's dialog and, for a first-run
// account that must choose a new password, on the sign-in page before anything else opens.
import { useState, type FormEvent } from 'react';
import { api, messageOf } from '../../api/client.ts';
import { useSession } from '../../store/session.ts';
import { toast } from '../../store/ui.ts';
import { Dialog } from '../../components/Dialog.tsx';
import { Button, Callout, Field } from '../../components/primitives.tsx';

const MIN = 10;

export function ChangePasswordForm({ forced, onDone, onCancel, cancelLabel = 'Cancel' }: { forced?: boolean; onDone: () => void; onCancel?: () => void; cancelLabel?: string }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!current) return setError('Enter your current password.');
    if (next.length < MIN) return setError(`The new password needs at least ${MIN} characters.`);
    if (next === current) return setError('Choose a new password that is different from the current one.');
    if (next !== again) return setError('The two new passwords do not match.');
    setBusy(true); setError(undefined);
    try {
      const r = await api.auth.changePassword(current, next);
      const user = r.user ?? (await api.auth.me());
      useSession.setState({ status: 'in', user });
      toast(r.firstRunFileDeleted
        ? 'Your password is changed. The first-run passwords file was deleted; reset the other first-run accounts in Users if they have not signed in yet.'
        : 'Your password is changed. Your other sessions were signed out.', 'green');
      onDone();
    } catch (err) {
      setError(messageOf(err));
    } finally { setBusy(false); }
  };

  return (
    <form onSubmit={submit} noValidate className="stack" style={{ gap: 16 }}>
      {forced && <Callout tone="amber"><b>Choose a new password to continue.</b> This account still has the password it was given when Document Forge was first started.</Callout>}
      {error && <Callout tone="red">{error}</Callout>}
      <Field label="Current password" htmlFor="pw-current">
        <input id="pw-current" className="input" type="password" autoComplete="current-password" autoFocus value={current} onChange={(e) => setCurrent(e.target.value)} />
      </Field>
      <Field label="New password" htmlFor="pw-next" hint={`At least ${MIN} characters.`}>
        <input id="pw-next" className="input" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
      </Field>
      <Field label="New password again" htmlFor="pw-again">
        <input id="pw-again" className="input" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
      </Field>
      <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
        {onCancel && <Button type="button" onClick={onCancel}>{cancelLabel}</Button>}
        <Button type="submit" variant="primary" disabled={busy}>{busy ? 'Saving…' : 'Change password'}</Button>
      </div>
    </form>
  );
}

export function ChangePasswordDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title="Change your password" description="Your other signed-in sessions are signed out when you save.">
      {open && <ChangePasswordForm onDone={onClose} onCancel={onClose} />}
    </Dialog>
  );
}
