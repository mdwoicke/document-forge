// A confirm for the few things that are deleted for good (a test run, an uploaded document, a saved
// document version). Everything else is removed with the Remove dialog and can be restored.
import { useState, type ReactNode } from 'react';
import { messageOf } from '../api/client.ts';
import { Dialog } from './Dialog.tsx';
import { Button, Callout } from './primitives.tsx';

export interface DeleteDialogProps {
  open: boolean;
  title: string;
  /** What will be deleted, in a sentence or two. */
  children?: ReactNode;
  confirmLabel: string;
  /** Runs the delete. Throw to keep the dialog open with the message; `onRefused` may handle it instead. */
  onConfirm: () => Promise<void>;
  onClose: () => void;
  /** What to show for a refusal (for example a link to the items in the way); the plain message when it returns nothing. */
  onRefused?: (e: unknown) => ReactNode | undefined;
}

export function DeleteDialog({ open, title, children, confirmLabel, onConfirm, onClose, onRefused }: DeleteDialogProps) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ReactNode>();
  const close = () => { setErr(undefined); onClose(); };
  const go = async () => {
    setBusy(true); setErr(undefined);
    try { await onConfirm(); setErr(undefined); }
    catch (e) { setErr(onRefused?.(e) ?? messageOf(e)); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onClose={close} title={title} description="This cannot be undone."
      footer={<><Button onClick={close}>Cancel</Button><Button variant="danger" icon="trash" onClick={() => void go()} disabled={busy}>{confirmLabel}</Button></>}>
      {children}
      {err && <Callout tone="red" icon="alert">{err}</Callout>}
    </Dialog>
  );
}
