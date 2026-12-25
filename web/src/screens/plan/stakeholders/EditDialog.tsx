// One register row: fill in a role nobody is named for, change or clear a name typed here, settle a conflict with a
// document, or correct what was read from a document. The source document is never changed. Saves one call, then closes.
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { StakeholderChange } from '@shared/stakeholder-edit.ts';
import type { Stakeholder, StakeholderRegister } from '@shared/types.ts';
import { queueDate } from '@shared/questionqueue.ts';
import { messageOf } from '../../../api/client.ts';
import { Button, Callout, Field } from '../../../components/primitives.tsx';
import { Dialog } from '../../../components/Dialog.tsx';
import { NAMES_LIST, PRIVATE_INPUT, RowControls } from './RowControls.tsx';
import {
  brokenLinkText, changeError, conflictText, correctChange, correctionText, documentName, draftChange, EMPTY_DRAFT, rowKind, savedText, serverRefusal, tiesText, updateChange, uploadNote,
  type Draft, type Field as FieldName, type FieldError,
} from './logic.ts';

type Save = (changes: StakeholderChange[], said: string) => Promise<void>;
interface Props { row: Stakeholder; reg: StakeholderRegister; save: Save; onClose: () => void }

export function EditDialog(p: Props) {
  const kind = rowKind(p.row);
  return kind === 'unnamed' ? <UnnamedDialog {...p} /> : kind === 'recorded' ? <RecordedDialog {...p} /> : <DocumentDialog {...p} />;
}

/** Saving, its refusals and closing, the same for the three dialogs. `at` in the error is the change that was refused. */
function useSave({ save, onClose }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<FieldError & { at: number }>();
  const [failed, setFailed] = useState<string>();
  const [tried, setTried] = useState(0);
  const host = useRef<HTMLFormElement>(null);
  useEffect(() => { if (tried) (host.current?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? host.current?.querySelector<HTMLElement>('.stk-failed'))?.focus(); }, [tried]);
  const run = async (changes: StakeholderChange[]) => {
    if (busy || !changes.length) return;
    setError(undefined); setFailed(undefined);
    const errors = changes.map(changeError);
    const bad = errors.findIndex(Boolean);
    if (bad >= 0) { setError({ ...errors[bad]!, at: bad }); setTried((n) => n + 1); return; }
    setBusy(true);
    try { await save(changes, savedText(changes)); onClose(); }
    catch (e) {
      const no = serverRefusal(messageOf(e));
      if (no.at !== undefined && no.field) setError({ at: no.at, field: no.field, message: no.message });
      else setFailed(`Nothing was saved. ${no.message}`);
      setTried((n) => n + 1); setBusy(false);
    }
  };
  return { busy, error, failed, host, run, clear: () => { setError(undefined); setFailed(undefined); } };
}
type Saver = ReturnType<typeof useSave>;

function Frame({ title, description, s, onClose, onSave, canSave, label = 'Save', children }: {
  title: string; description?: ReactNode; s: Saver; onClose: () => void; onSave: () => void; canSave: boolean; label?: string; children: ReactNode;
}) {
  const id = useId();
  return (
    <Dialog open onClose={onClose} title={title} description={description} footer={(
      <>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" form={id} data-testid="sh-dialog-save" disabled={!canSave || s.busy}>{s.busy ? 'Saving' : label}</Button>
      </>
    )}>
      <form id={id} ref={s.host} className="stk-form" data-testid="sh-dialog" noValidate autoComplete="off" onSubmit={(e: FormEvent) => { e.preventDefault(); if (canSave) onSave(); }}>
        {children}
        {s.failed && <p className="stk-err stk-failed" role="alert" tabIndex={-1}>{s.failed}</p>}
      </form>
    </Dialog>
  );
}

interface Other { id: string; label: string; what: string; run: () => void }
/** Other things to do with the row, each one saved at once, with what it does beside the button. */
function Others({ items, busy }: { items: Other[]; busy: boolean }) {
  if (!items.length) return null;
  return (
    <ul className="list-plain stk-others" aria-label="Other choices">
      {items.map((x) => <li key={x.id}><Button size="sm" data-testid={`sh-do-${x.id}`} disabled={busy} onClick={x.run}>{x.label}</Button><span className="small muted">{x.what}</span></li>)}
    </ul>
  );
}

function TextField({ label, hint, value, onChange, error, list, note }: { label: string; hint?: string; note?: string; value: string; onChange: (v: string) => void; error?: string; list?: boolean }) {
  const id = useId();
  const below = hint || note ? <span id={`${id}-h`}>{hint}{hint && note && ' '}{note && <span data-testid="sh-upload-note">{note}</span>}</span> : undefined;
  return (
    <Field label={label} hint={below} error={error} htmlFor={id}>
      <input id={id} className="input" {...PRIVATE_INPUT} list={list ? NAMES_LIST : undefined} value={value} aria-invalid={!!error} aria-describedby={below && !error ? `${id}-h` : undefined} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

function UnnamedDialog(p: Props) {
  const { row, reg, onClose } = p;
  const s = useSave(p);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const role = row.role ?? ''; const asked = row.edit?.asked;
  const change = draftChange(role, draft);
  const others: Other[] = [];
  if (asked) others.push({ id: 'clear-asked', label: 'Clear the asked mark', what: `Recorded on ${queueDate(asked.at)}.`, run: () => void s.run([{ op: 'remove', recordId: asked.recordId }]) });
  others.push({ id: 'hide', label: 'Leave this role out of the register', what: 'For a role nobody holds. You can put it back from "Left out" below the table.', run: () => void s.run([{ op: 'hide', role }]) });
  return (
    <Frame title={`Who is the ${role}?`} description={tiesText(row.ties) ? `Waiting on this role: ${tiesText(row.ties)}.` : 'Nothing is routed to this role yet.'} s={s} onClose={onClose} canSave={!!change} onSave={() => { if (change) void s.run([change]); }}>
      <RowControls row={row} reg={reg} draft={draft} error={s.error} onChange={(d) => { setDraft(d); s.clear(); }} />
      <Others busy={s.busy} items={others} />
    </Frame>
  );
}

function RecordedDialog(p: Props) {
  const { row, onClose } = p;
  const s = useSave(p);
  const e = row.edit ?? {}; const linked = row.nameSource === 'linked'; const role = row.role ?? '';
  const [name, setName] = useState(row.name ?? '');
  const [organisation, setOrganisation] = useState(row.organisation ?? '');
  const [another, setAnother] = useState('');
  const update = linked ? undefined : updateChange(row, name, organisation);
  const changes: StakeholderChange[] = [...(update ? [update] : []), ...(another.trim() && role ? [{ op: 'name' as const, role, name: another.trim() }] : [])];
  const errorFor = (op: 'update' | 'name', field: FieldName) => (s.error && changes[s.error.at]?.op === op && s.error.field === field ? s.error.message : undefined);
  const recordId = e.recordId;
  const remove = () => { if (recordId) void s.run([{ op: 'remove', recordId }]); };
  const setBy = e.setAt ? ` on ${queueDate(e.setAt)}` : '';
  return (
    <Frame title={role || 'Change this entry'} s={s} onClose={onClose} canSave={!!changes.length} onSave={() => void s.run(changes)}
      description={linked ? `${row.name} holds this role as the same person as ${e.linkedToRole ?? 'another role'}. Linked here${setBy}.` : e.linkBroken ? brokenLinkText(e.linkBroken.toRole) : `This name was typed here${setBy}. No document was changed.`}>
      {e.conflict && (
        <Callout tone="amber" icon="alert">
          <p>{conflictText(row)} The name {linked ? 'linked' : 'typed'} here is <b>{row.name}</b>.</p>
          <p className="xsmall muted">Named in: {e.conflict.documents.join(', ')}.</p>
          <div className="row wrap stk-conflict-acts">
            <Button size="sm" data-testid="sh-do-both" disabled={s.busy} onClick={() => { if (recordId) void s.run([{ op: 'both', recordId }]); }}>Both hold this role</Button>
            <Button size="sm" data-testid="sh-do-clear" disabled={s.busy} onClick={remove}>{linked ? 'Remove the link' : 'Remove the name typed here'}</Button>
          </div>
        </Callout>
      )}
      {e.orphan && <Callout>Nothing in the project names this role now. The name stays until you clear it.</Callout>}
      {!linked && (
        <>
          <TextField label="Name" list value={name} note={uploadNote(name)} error={errorFor('update', 'name')} onChange={(v) => { setName(v); s.clear(); }} />
          <TextField label="Organisation or team (optional)" value={organisation} error={errorFor('update', 'organisation')} onChange={(v) => { setOrganisation(v); s.clear(); }} />
        </>
      )}
      {role && <TextField label="Another person who holds this role (optional)" list hint="They get their own row. Both names are kept." value={another} note={uploadNote(another)} error={errorFor('name', 'name')} onChange={(v) => { setAnother(v); s.clear(); }} />}
      {!e.conflict && recordId && (
        <Others busy={s.busy} items={[{
          id: 'clear', label: linked ? 'Remove the link' : 'Clear the name', run: remove,
          what: linked ? 'The role goes back to what the documents say.' : 'The name is deleted, and the role goes back to what the documents say.',
        }]} />
      )}
    </Frame>
  );
}

const BLANK = 'Leave blank to keep what the document reads.';
function DocumentDialog(p: Props) {
  const { row, onClose } = p;
  const s = useSave(p);
  const { correction, agrees } = row.edit ?? {};
  const [v, setV] = useState({ name: row.name ?? '', role: row.role ?? '', organisation: row.organisation ?? '' });
  const change = correctChange(row, v);
  const set = (f: FieldName) => (x: string) => { setV((o) => ({ ...o, [f]: x })); s.clear(); };
  const err = (f: FieldName) => (s.error?.field === f ? s.error.message : undefined);
  const others: Other[] = [];
  if (correction) others.push({ id: 'uncorrect', label: 'Go back to what the document reads', what: 'Deletes the correction.', run: () => void s.run([{ op: 'remove', recordId: correction.recordId }]) });
  if (agrees) others.push({ id: 'clear-copy', label: 'Remove the copy typed here', what: 'The document names this person too, so nothing changes on screen.', run: () => void s.run([{ op: 'remove', recordId: agrees.recordId }]) });
  others.push({ id: 'hide', label: 'Leave this entry out of the register', what: 'For a phrase that was read as a person. You can put it back from "Left out" below the table.', run: () => void s.run([{ op: 'hide', documentName: documentName(row) }]) });
  return (
    <Frame title="Correct what was read from the document" label="Save the correction" s={s} onClose={onClose} canSave={!!change} onSave={() => { if (change) void s.run([change]); }}
      description="The source document is not changed. The register and the documents built from it show your correction.">
      {correction && <p className="small muted">Corrected here on {queueDate(correction.at)}. {correctionText(row)}.</p>}
      <TextField label="Name" value={v.name} note={v.name.trim() === documentName(row) ? undefined : uploadNote(v.name)} error={err('name')} onChange={set('name')} />
      <TextField label="Role or title" hint={BLANK} value={v.role} error={err('role')} onChange={set('role')} />
      <TextField label="Organisation or team" hint={BLANK} value={v.organisation} error={err('organisation')} onChange={set('organisation')} />
      <Others busy={s.busy} items={others} />
    </Frame>
  );
}
