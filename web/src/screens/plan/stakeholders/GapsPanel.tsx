// "Roles with no named person": every row of the register that still needs a name, the most waiting first, filled in
// together and saved in one call, with Save or with Enter in a field. What is typed but not saved is held by the Plan
// screen, in memory only, so it is still here after a look at another tab. A reviewer or viewer reads the same list without inputs.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { StakeholderChange } from '@shared/stakeholder-edit.ts';
import type { Stakeholder, StakeholderRegister } from '@shared/types.ts';
import { messageOf } from '../../../api/client.ts';
import { Button } from '../../../components/primitives.tsx';
import { Icon } from '../../../components/Icon.tsx';
import { copyText } from '../../../lib/clipboard.ts';
import { RowControls } from './RowControls.tsx';
import { buildChanges, gapRows, gapSentence, gapsOf, noRoleText, requestText, savedText, serverRefusal, tagsOf, tiesText, type Draft, type FieldError } from './logic.ts';

export type Drafts = Record<string, Draft>;
export type SetDrafts = (next: (drafts: Drafts) => Drafts) => void;

export function GapsPanel({ reg, keys, projectName, canEdit, whyId, why, drafts, setDrafts, save, say }: {
  reg: StakeholderRegister; keys: Map<Stakeholder, string>; projectName: string; canEdit: boolean; whyId: string; why: string;
  drafts: Drafts; setDrafts: SetDrafts;
  save: (changes: StakeholderChange[], said: string) => Promise<void>; say: (text: string, focus?: boolean) => void;
}) {
  const [errors, setErrors] = useState<Record<string, FieldError>>({});
  const [failed, setFailed] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(0);
  const host = useRef<HTMLElement>(null);
  useEffect(() => { if (tried) (host.current?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? host.current?.querySelector<HTMLElement>('.stk-failed'))?.focus(); }, [tried]);

  const rows = gapRows(reg);
  if (!rows.length) return null;
  const keyed = rows.map((r) => ({ key: keys.get(r) ?? r.key, role: r.role }));
  const { changes } = buildChanges(keyed, drafts);

  const set = (key: string, d: Draft) => {
    setDrafts((all) => ({ ...all, [key]: d })); setFailed(undefined);
    setErrors(({ [key]: _gone, ...rest }) => rest);
  };
  const saveAll = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !changes.length) return;
    const built = buildChanges(keyed, drafts);
    setErrors(built.errors); setFailed(undefined);
    if (Object.keys(built.errors).length) { setTried((n) => n + 1); return; }
    setBusy(true);
    try {
      await save(built.changes, savedText(built.changes));
      setDrafts((all) => Object.fromEntries(Object.entries(all).filter(([k, d]) => !built.from.includes(k) || d !== drafts[k])));
    } catch (x) {
      const no = serverRefusal(messageOf(x));
      const key = no.at === undefined ? undefined : built.from[no.at];
      if (key) setErrors({ [key]: { field: no.field ?? 'role', message: no.message } });
      else setFailed(`Nothing was saved. ${no.message}`);
      setTried((n) => n + 1);
    } finally { setBusy(false); }
  };
  const copy = async () => {
    const ok = await copyText(requestText(projectName, rows));
    say(ok ? 'The request was copied: roles and counts, no names. Paste it into your own email or chat.' : 'The browser did not allow copying. Nothing was copied.');
  };

  const noRole = noRoleText(reg);
  return (
    <section ref={host} className="card stk-gaps" data-testid="sh-gaps" aria-labelledby="sh-gaps-h">
      <header className="stk-gaps-head">
        <h3 id="sh-gaps-h">Roles with no named person</h3>
        <p className="small">{gapSentence(gapsOf(reg))}{canEdit && ' Fill in the ones you know, then save once.'}</p>
        {noRole && <p className="small muted" data-testid="sh-no-role">{noRole}</p>}
        {!canEdit && <p id={whyId} className="small muted" data-testid="sh-why"><Icon name="lock" size={13} /> {why}</p>}
      </header>
      <form noValidate autoComplete="off" onSubmit={saveAll}>
        {/* the roles are written out because the narrow layout turns the cells into blocks, which would drop them */}
        <table role="table" className="table stk-table" aria-labelledby="sh-gaps-h">
          <thead role="rowgroup"><tr role="row"><th role="columnheader" scope="col">Role</th><th role="columnheader" scope="col">Routed to it</th><th role="columnheader" scope="col">Who holds it</th></tr></thead>
          <tbody role="rowgroup">
            {rows.map((r, i) => {
              const key = keyed[i].key; const tags = tagsOf(r).filter((t) => t.id !== 'asked');
              return (
                <tr key={key} role="row" data-testid="sh-gap-row">
                  <td role="cell" className="stk-role">
                    <b>{r.role}</b>
                    {r.organisation && <span className="xsmall muted">{r.organisation}</span>}
                    {r.nameStatus === 'withheld' && <span className="xsmall muted">Name withheld by scrubbing</span>}
                    {tags.map((t) => <span key={t.id} className={`xsmall ${t.tone === 'amber' ? 'amber-text' : 'muted'}`}>{t.text}</span>)}
                  </td>
                  <td role="cell" className="stk-ties small">{tiesText(r.ties) || <span className="muted">Nothing yet</span>}</td>
                  <td role="cell" className="stk-who">
                    {canEdit ? <RowControls row={r} reg={reg} draft={drafts[key]} error={errors[key]} onChange={(d) => set(key, d)} />
                      : <span className="small muted">{tagsOf(r).find((t) => t.id === 'asked')?.text ?? 'No name yet'}</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <footer className="stk-gaps-foot">
          {canEdit && <Button variant="primary" type="submit" data-testid="sh-save" disabled={!changes.length || busy}>{busy ? 'Saving' : `Save ${changes.length} ${changes.length === 1 ? 'change' : 'changes'}`}</Button>}
          <Button icon="copy" data-testid="sh-copy-request" title="Copies the roles and how much waits on each. No names." onClick={copy}>Copy a request for the names</Button>
          {failed && <p className="stk-err stk-failed" role="alert" tabIndex={-1}>{failed}</p>}
        </footer>
      </form>
    </section>
  );
}
