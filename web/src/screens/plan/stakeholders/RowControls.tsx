// The controls that fill in one role with no named person: a name, an organisation, a suggested person to confirm, or
// "asked, no name yet". Used by every row of the panel and by the dialog of one row. Nothing is saved from here.
import { useEffect, useId, useRef } from 'react';
import type { Stakeholder, StakeholderRegister } from '@shared/types.ts';
import { queueDate } from '@shared/questionqueue.ts';
import { Button } from '../../../components/primitives.tsx';
import { Icon } from '../../../components/Icon.tsx';
import { EMPTY_DRAFT, knownPerson, uploadNote, type Draft, type FieldError } from './logic.ts';

/** The pick list of names already in the register, drawn once by the tab. */
export const NAMES_LIST = 'sh-known-names';
/** Typed names stay out of the browser's own form history and its online spell check. */
export const PRIVATE_INPUT = { autoComplete: 'off', autoCorrect: 'off', spellCheck: false, 'data-1p-ignore': true, 'data-lpignore': 'true' } as const;

export function RowControls({ row, reg, draft = EMPTY_DRAFT, error, onChange }: {
  row: Stakeholder; reg: StakeholderRegister; draft?: Draft; error?: FieldError; onChange: (d: Draft) => void;
}) {
  const id = useId();
  const host = useRef<HTMLDivElement>(null);
  // "Use" and "Undo" replace each other: keep the keyboard where the person was
  const move = useRef<string>();
  useEffect(() => {
    if (!move.current) return;
    (host.current?.querySelector<HTMLElement>(move.current) ?? host.current?.querySelector<HTMLElement>('input'))?.focus();
    move.current = undefined;
  }, [draft.link]);
  const role = row.role ?? '';
  const asked = row.edit?.asked;
  const err = (f: FieldError['field']) => (error?.field === f ? error.message : undefined);
  const general = error && error.field !== 'name' && error.field !== 'organisation' ? error.message : undefined;
  const note = uploadNote(draft.name);
  // the person typed, when the register has them under another role: a choice, never applied by itself
  const suggestions = row.edit?.suggestions ?? [];
  const typed = knownPerson(reg, row, draft.name);
  const known = typed && !suggestions.some((s) => s.name === typed.name) ? typed : undefined;
  const use = (link: { role: string; name: string }) => { move.current = '[data-undo]'; onChange({ ...draft, asked: false, link }); };

  if (draft.link) {
    return (
      <div ref={host} className="stk-controls">
        <p className="stk-picked"><Icon name="check" size={14} /> <span>Same person as {draft.link.role}: <b>{draft.link.name}</b>. Not saved yet.</span>
          <Button size="sm" variant="ghost" data-undo="" aria-label={`Undo the choice for ${role}`} onClick={() => { move.current = '[data-use]'; onChange({ ...draft, link: undefined }); }}>Undo</Button></p>
        {error && <p className="stk-err stk-failed" role="alert" tabIndex={-1}>{error.message}</p>}
      </div>
    );
  }
  return (
    <div ref={host} className="stk-controls">
      <div className="stk-inputs">
        <div className="stk-input">
          <label htmlFor={`${id}-n`} className="xsmall">Name<span className="sr-only"> for {role}</span></label>
          <input id={`${id}-n`} className="input sm" list={NAMES_LIST} {...PRIVATE_INPUT} value={draft.name} aria-invalid={!!err('name')} aria-describedby={err('name') ? `${id}-ne` : note ? `${id}-nn` : undefined}
            onChange={(e) => onChange({ ...draft, name: e.target.value, asked: e.target.value.trim() ? false : draft.asked })} />
          {err('name') && <span id={`${id}-ne`} className="stk-err" role="alert">{err('name')}</span>}
          {note && !err('name') && <span id={`${id}-nn`} className="xsmall muted" data-testid="sh-upload-note">{note}</span>}
        </div>
        <div className="stk-input">
          <label htmlFor={`${id}-o`} className="xsmall">Organisation or team<span className="sr-only"> for {role}</span> <span className="muted">(optional)</span></label>
          <input id={`${id}-o`} className="input sm" {...PRIVATE_INPUT} value={draft.organisation} aria-invalid={!!err('organisation')} aria-describedby={err('organisation') ? `${id}-oe` : undefined}
            onChange={(e) => onChange({ ...draft, organisation: e.target.value })} />
          {err('organisation') && <span id={`${id}-oe`} className="stk-err" role="alert">{err('organisation')}</span>}
        </div>
        {asked ? <p className="small muted stk-asked">Asked on {queueDate(asked.at)}, no name yet.</p> : (
          <label className="check stk-asked">
            <input type="checkbox" checked={draft.asked} disabled={!!draft.name.trim()} onChange={(e) => onChange({ ...draft, asked: e.target.checked })} />
            <span>Asked, no name yet<span className="sr-only"> for {role}</span></span>
          </label>
        )}
      </div>
      {general && <p className="stk-err stk-failed" role="alert" tabIndex={-1}>{general}</p>}
      {known && (
        <p className="stk-suggest small">
          <span><b>{known.name}</b> is in the register as {known.role}. <span className="muted">If this is the same person, choose them here. Otherwise the name is saved as typed.</span></span>
          <Button size="sm" data-use="" data-testid="sh-use-known" aria-label={`Use ${known.name}, ${known.role}, for ${role}`} onClick={() => use(known)}>Use {known.name}, {known.role}</Button>
        </p>
      )}
      {suggestions.map((s) => (
        <p key={`${s.role}:${s.name}`} className="stk-suggest small">
          <span>Possibly the same role as {s.role}, held by <b>{s.name}</b>. <span className="muted">{s.why}</span></span>
          <Button size="sm" data-use="" data-testid="sh-suggest" aria-label={`Use ${s.name} for ${role}`} onClick={() => use({ role: s.role, name: s.name })}>Use {s.name}</Button>
        </p>
      ))}
    </div>
  );
}
