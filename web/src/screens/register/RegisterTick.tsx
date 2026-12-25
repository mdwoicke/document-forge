// Intake's way into the register lane: the tick box "This workbook is a requirements register" and what happens to
// the next file while it is ticked. Kept here so the Intake screen only gains a few lines; with the box unticked
// Intake uploads exactly as before.
import { useId, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { messageOf } from '../../api/client.ts';
import { toast } from '../../store/ui.ts';
import { importRegister, registerFilesProblem } from './register-mode.ts';
import { registerPath } from './register-shell-logic.ts';
import '../../styles/register.css';

export const REGISTER_TICK_LABEL = 'This workbook is a requirements register';
export const REGISTER_TICK_HELP = 'Each row is kept word for word as one requirement. Nothing is rewritten and no model reads it.';

export function useRegisterIntake(projectKey: string, editReason: string | undefined) {
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState<string>();
  const nav = useNavigate();
  /** Sends the files to the register lane, or refuses them with a plain message. Never falls back to the ordinary upload. */
  const send = async (files: File[]) => {
    if (!files.length || busy) return;
    if (editReason) { toast(editReason); return; }
    const problem = registerFilesProblem(files.map((f) => f.name));
    if (problem) { toast(problem, 'amber'); return; }
    setBusy(files[0].name);
    try {
      await importRegister(projectKey, files[0]);
      setOn(false);
      toast('The workbook was read. Check the sheets and columns on Set up; nothing is imported until you confirm.', 'green');
      nav(registerPath(projectKey, 'setup'));
    } catch (e) {
      toast(`The register was not read. ${messageOf(e)}`, 'red');
    } finally { setBusy(undefined); }
  };
  return { on, setOn, busy, send };
}

export function RegisterTick({ on, onChange, editReason, busy }: { on: boolean; onChange: (on: boolean) => void; editReason?: string; busy?: string }) {
  const id = useId();
  const off = !!editReason;
  return (
    <div className="register-intake-tick" data-testid="register-intake-tick">
      <label htmlFor={id} className={off ? 'off' : undefined} title={editReason}>
        <input id={id} type="checkbox" checked={on && !off} disabled={off || !!busy} onChange={(e) => onChange(e.target.checked)}
          aria-describedby={`${id}-help`} />
        {REGISTER_TICK_LABEL}
      </label>
      <p className="help" id={`${id}-help`}>
        {REGISTER_TICK_HELP}{on && !off ? ' Choose or drop one Excel workbook (.xlsx); it opens on Register, Set up.' : ''}
        {off ? ` ${editReason}` : ''}
      </p>
      <span className="sr-only" aria-live="polite">{busy ? `Reading the register ${busy}` : ''}</span>
    </div>
  );
}
