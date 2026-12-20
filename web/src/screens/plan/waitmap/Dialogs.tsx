// The dialogs of Plan > Who waits on whom: save a baseline, a note or a reason, change a date, add a link, and the
// confirmations that say what will change. Each one waits for the server before it closes.
import { useId, useState, type ReactNode } from 'react';
import type { MapItem, WaitMap } from '@shared/waitmap.ts';
import { Dialog } from '../../../components/Dialog.tsx';
import { Button, Field, Segmented } from '../../../components/primitives.tsx';
import type { NewOn } from './waitmap-api.ts';
import { ANY_PARTY, findStory, isDay, refusedField } from './waitmap-logic.ts';

export const MAX_TEXT = 500;
const MAX_NAME = 80;

/** One text box with a button. `required` keeps the button off until something is typed. */
export function TextDialog({ title, description, children, label, hint, button, required, busy, onClose, onSave }: {
  title: string; description?: ReactNode; children?: ReactNode; label: string; hint?: string; button: string; required?: boolean; busy: boolean; onClose: () => void; onSave: (text: string) => void;
}) {
  const id = useId();
  const [text, setText] = useState('');
  const v = text.trim();
  return (
    <Dialog open onClose={onClose} title={title} description={description}
      footer={<><Button onClick={onClose}>Cancel</Button><span className="spacer" /><Button variant="primary" disabled={busy || (required && !v)} onClick={() => onSave(v)}>{button}</Button></>}>
      <div className="stack">
        {children}
        <Field label={label} htmlFor={id} hint={hint}><textarea id={id} className="textarea" rows={3} maxLength={MAX_TEXT} value={text} onChange={(e) => setText(e.target.value)} /></Field>
      </div>
    </Dialog>
  );
}

/** A question with no text to type. */
export function ConfirmDialog({ title, children, button, busy, onClose, onYes }: { title: string; children: ReactNode; button: string; busy: boolean; onClose: () => void; onYes: () => void }) {
  return (
    <Dialog open onClose={onClose} title={title} footer={<><Button onClick={onClose}>Cancel</Button><span className="spacer" /><Button variant="primary" disabled={busy} onClick={onYes}>{button}</Button></>}>
      <div className="stack">{children}</div>
    </Dialog>
  );
}

/** The message, to copy by hand when the browser does not allow copying. */
export function MessageDialog({ text, onClose }: { text: string; onClose: () => void }) {
  const id = useId();
  return (
    <Dialog open onClose={onClose} title="Copy the message" description="The browser did not allow copying. Select the text and copy it yourself." footer={<><span className="spacer" /><Button onClick={onClose}>Close</Button></>}>
      <Field label="Message" htmlFor={id}><textarea id={id} className="textarea" rows={12} readOnly value={text} onFocus={(e) => e.currentTarget.select()} /></Field>
    </Dialog>
  );
}

export function DateDialog({ item, refused, busy, onClose, onSave }: { item: MapItem; refused?: string; busy: boolean; onClose: () => void; onSave: (date: string, reason: string) => void }) {
  const id = useId();
  const [date, setDate] = useState(item.date ?? '');
  const [reason, setReason] = useState('');
  const ok = isDay(date) && date !== item.date && !!reason.trim();
  return (
    <Dialog open onClose={onClose} title="Change the delivery date" description={item.title}
      footer={<><Button onClick={onClose}>Cancel</Button><span className="spacer" /><Button variant="primary" disabled={busy || !ok} onClick={() => onSave(date, reason.trim())}>Save the date</Button></>}>
      <div className="stack">
        <Field label="New date" htmlFor={`${id}-d`} error={refused} hint="A later date than the saved plan raises an alert for everyone who waits on it."><input id={`${id}-d`} type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Why did it change?" htmlFor={`${id}-r`}><textarea id={`${id}-r`} className="textarea" rows={2} maxLength={MAX_TEXT} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Dialog>
  );
}

export function AddLinkDialog({ map, refused, busy, onClose, onSave }: { map: WaitMap; refused?: string; busy: boolean; onClose: () => void; onSave: (waiting: string, on: NewOn, reason: string) => void }) {
  const id = useId();
  const [waiting, setWaiting] = useState('');
  const [kind, setKind] = useState<NewOn['kind']>('story');
  const [onStory, setOnStory] = useState('');
  const [name, setName] = useState('');
  const [label, setLabel] = useState('');
  const [party, setParty] = useState('');
  const [date, setDate] = useState('');
  const [reason, setReason] = useState('');
  const w = findStory(map, waiting);
  const s = findStory(map, onStory);
  const at = refusedField(refused, kind, { label, date });
  const same = !!w && !!s && w.id === s.id;
  const on: NewOn | undefined = kind === 'story' ? (s && !same ? { kind, id: s.id } : undefined)
    : kind === 'party' ? (name.trim() ? { kind, name: name.trim() } : undefined)
      : label.trim() && isDay(date) ? { kind, label: label.trim(), ...(party.trim() ? { party: party.trim() } : {}), date } : undefined;
  const stories = map.items.filter((i) => i.kind === 'story');
  const parties = map.items.filter((i) => i.kind === 'party' && i.partyKind !== 'not-named');
  return (
    <Dialog open onClose={onClose} title="Add a link" description="Use this when you know of something the documents and the backlog do not say. It counts at once."
      footer={<><Button onClick={onClose}>Cancel</Button><span className="spacer" /><Button variant="primary" disabled={busy || !w || !on || !reason.trim()} onClick={() => w && on && onSave(w.id, on, reason.trim())}>Add the link</Button></>}>
      <div className="stack">
        <Field label="Which story waits?" htmlFor={`${id}-w`} hint="Type an id or pick from the list." error={waiting.trim() && !w ? 'No story has that id.' : undefined}>
          <input id={`${id}-w`} className="input" list={`${id}-stories`} value={waiting} onChange={(e) => setWaiting(e.target.value)} autoComplete="off" /></Field>
        <Field label="What does it wait on?" error={at === 'other' ? refused : undefined}><Segmented label="What does it wait on?" value={kind} onChange={setKind} options={[{ value: 'story', label: 'Another story' }, { value: 'party', label: ANY_PARTY }, { value: 'delivery', label: 'A dated delivery' }]} /></Field>
        {kind === 'story' && (
          <Field label="Which story does it wait on?" htmlFor={`${id}-s`} error={same ? 'A story cannot wait on itself.' : onStory.trim() && !s ? 'No story has that id.' : at === 'story' ? refused : undefined}>
            <input id={`${id}-s`} className="input" list={`${id}-stories`} value={onStory} onChange={(e) => setOnStory(e.target.value)} autoComplete="off" /></Field>
        )}
        {kind === 'party' && (
          <Field label="Name of the organisation, system or role" htmlFor={`${id}-p`} error={at === 'party' ? refused : undefined} hint="An organisation, a system or a role, never a person's name.">
            <input id={`${id}-p`} className="input" list={`${id}-parties`} maxLength={MAX_NAME} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" /></Field>
        )}
        {kind === 'delivery' && (
          <>
            <Field label="What will be delivered?" htmlFor={`${id}-l`} error={at === 'label' ? refused : undefined}><input id={`${id}-l`} className="input" maxLength={MAX_NAME} value={label} onChange={(e) => setLabel(e.target.value)} autoComplete="off" /></Field>
            <Field label="Who delivers it? (optional)" htmlFor={`${id}-dp`} error={at === 'party' ? refused : undefined} hint="An organisation, a system or a role, never a person's name."><input id={`${id}-dp`} className="input" list={`${id}-parties`} maxLength={MAX_NAME} value={party} onChange={(e) => setParty(e.target.value)} autoComplete="off" /></Field>
            <Field label="Date it is due" htmlFor={`${id}-d`} error={at === 'date' ? refused : undefined}><input id={`${id}-d`} type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          </>
        )}
        <Field label="How do you know?" htmlFor={`${id}-r`} hint="One sentence. It is shown as the reason for the link."><textarea id={`${id}-r`} className="textarea" rows={2} maxLength={MAX_TEXT} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <datalist id={`${id}-stories`}>{stories.map((i) => <option key={i.id} value={`${i.id} ${i.title}`} />)}</datalist>
        <datalist id={`${id}-parties`}>{parties.map((i) => <option key={i.id} value={i.title} />)}</datalist>
      </div>
    </Dialog>
  );
}
