import { Fragment, useEffect, useState } from 'react';
import type { Role, User } from '@shared/types.ts';
import { api, messageOf, type FirstRunAccount } from '../../api/client.ts';
import { useSession } from '../../store/session.ts';
import { toast } from '../../store/ui.ts';
import { FIRST_RUN_CHANGED } from '../../shell/FirstRunBanner.tsx';
import { Button, Field, Section } from '../../components/primitives.tsx';
import { Table, type Column } from '../../components/Table.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { ErrorState, Loading } from '../../components/states.tsx';

const ROLES: { v: Role; does: string }[] = [
  { v: 'admin', does: 'Everything, including users, provider keys, Jira credentials and evaluations.' },
  { v: 'author', does: 'Uploads, generates and edits; approves stages; pushes to Jira.' },
  { v: 'reviewer', does: 'Reads everything; approves or sends back stages; answers questions; Jira dry-run.' },
  { v: 'viewer', does: 'Reads everything. Cannot change anything.' },
];

const FIRST_RUN_WHY: Record<FirstRunAccount['reason'], string> = {
  file: 'Its password still matches the first-run passwords file.',
  demo: 'Its password is still the one set when the server was started.',
  'never-changed': 'No password change is recorded for it.',
};

export default function UsersSettings() {
  const me = useSession((s) => s.user);
  const [users, setUsers] = useState<User[]>();
  const [err, setErr] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ username: '', displayName: '', role: 'author' as Role, password: '' });
  const [formErr, setFormErr] = useState<string>();
  const [firstRun, setFirstRun] = useState<FirstRunAccount[]>([]);
  const [disabling, setDisabling] = useState<User>();
  const load = async () => {
    try { setErr(undefined); setUsers(await api.users.list()); } catch (e) { setErr(messageOf(e)); }
    try { setFirstRun((await api.users.firstRun()).accounts); } catch { setFirstRun([]); }
  };
  const requireChange = async (a: FirstRunAccount) => {
    try {
      const n = await api.users.requirePasswordChange(a.id);
      setUsers((l) => l?.map((x) => (x.id === a.id ? n : x)));
      setFirstRun((l) => l.filter((x) => x.id !== a.id));
      window.dispatchEvent(new Event(FIRST_RUN_CHANGED));
      toast(`${a.displayName} must choose a new password at the next sign-in.`, 'neutral');
    } catch (e) { toast(messageOf(e), 'red'); }
  };
  useEffect(() => { void load(); }, []);

  const patch = async (u: User, p: Partial<User>) => {
    try { const n = await api.users.update(u.id, p); setUsers((l) => l?.map((x) => (x.id === u.id ? n : x))); toast(`${u.displayName} updated.`, 'neutral'); }
    catch (e) { toast(messageOf(e), 'red'); }
  };
  const create = async () => {
    if (!/^[a-z][a-z0-9._-]{2,31}$/.test(form.username)) { setFormErr('The username is 3 to 32 lower-case letters, digits, dots, dashes or underscores, starting with a letter.'); return; }
    if (form.password.length < 10) { setFormErr('The first password must be at least 10 characters. The user can change it after signing in.'); return; }
    try { const u = await api.users.create(form); setUsers((l) => [...(l ?? []), u]); setAdding(false); setForm({ username: '', displayName: '', role: 'author', password: '' }); toast(`${u.displayName} can now sign in as ${u.username}.`, 'green'); }
    catch (e) { setFormErr(messageOf(e)); }
  };

  if (err) return <ErrorState title="Users could not be loaded" message={err} onRetry={load} />;
  if (!users) return <Loading lines={4} label="Loading users" />;
  const cols: Column<User>[] = [
    { key: 'name', header: 'Name', sort: (u) => u.displayName, render: (u) => <><b>{u.displayName}</b> {u.id === me?.id && <span className="muted small">(you)</span>}<div className="id">{u.username}</div></> },
    { key: 'role', header: 'Role', sort: (u) => u.role, render: (u) => (
      <select className="select sm" style={{ width: 'auto' }} aria-label={`Role of ${u.displayName}`} value={u.role} disabled={u.id === me?.id} title={u.id === me?.id ? 'You cannot change your own role.' : undefined} onChange={(e) => patch(u, { role: e.target.value as Role })}>
        {ROLES.map((r) => <option key={r.v} value={r.v}>{r.v}</option>)}
      </select>
    ) },
    { key: 'state', header: 'Access', render: (u) => u.disabled ? <span className="tag red">disabled</span> : <span className="tag green">active</span> },
    { key: 'act', header: <span className="sr-only">Actions</span>, tight: true, render: (u) => u.id === me?.id ? null : <Button size="sm" variant={u.disabled ? 'default' : 'danger'} onClick={() => (u.disabled ? void patch(u, { disabled: false }) : setDisabling(u))}>{u.disabled ? 'Enable' : 'Disable'}</Button> },
  ];
  return (
    <div className="stack" style={{ gap: 32 }} data-present-users>
      <p className="muted">Who can sign in to this Document Forge, and what each person may do. A role applies to every project.</p>
      {firstRun.length > 0 && (
        <div className="callout amber" role="region" aria-label="Accounts on first-run passwords"><div className="stack" style={{ flex: 1, minWidth: 0 }}>
          <p><b>These accounts still use their first-run passwords: {firstRun.map((a) => a.username).join(', ')}.</b> Anyone who has read the first-run passwords file can sign in as them. Ask each person to choose a new password, or require it below.</p>
          <ul className="list-plain">
            {firstRun.map((a) => (
              <li key={a.id} className="row">
                <span><b>{a.displayName}</b> <span className="id">{a.username}</span> <span className="xsmall muted">{FIRST_RUN_WHY[a.reason]}</span></span>
                <span className="spacer" />
                <Button size="sm" onClick={() => void requireChange(a)}>Require a change at next sign-in</Button>
              </li>
            ))}
          </ul>
        </div></div>
      )}
      <Section title="Users" aside={`${users.length} accounts`}>
        <div className="row"><span className="spacer" /><Button variant="primary" icon="plus" onClick={() => { setAdding(true); setFormErr(undefined); }}>Add user</Button></div>
        <Table<User> label="Users" rows={users} columns={cols} rowKey={(u) => u.id} initialSort={{ key: 'name', dir: 'asc' }} />
      </Section>
      <Section title="What each role can do">
        <dl className="dl roles">{ROLES.map((r) => <Fragment key={r.v}><dt><span className="tag">{r.v}</span></dt><dd>{r.does}</dd></Fragment>)}</dl>
      </Section>
      <Dialog open={!!disabling} onClose={() => setDisabling(undefined)} title={disabling ? `Disable ${disabling.displayName}` : 'Disable the account'}
        description="Accounts are disabled, not deleted, because the audit log names the people who did each thing."
        footer={<><Button onClick={() => setDisabling(undefined)}>Cancel</Button><Button variant="danger" onClick={async () => { const u = disabling!; setDisabling(undefined); await patch(u, { disabled: true }); }}>Disable the account</Button></>}>
        {disabling && <p className="small">{disabling.displayName} ({disabling.username}) can no longer sign in, and any session they have open ends now. Their name stays on everything they did. You can enable the account again at any time. The last admin cannot be disabled.</p>}
      </Dialog>
      <Dialog open={adding} onClose={() => setAdding(false)} title="Add a user" description="Give the person their username and first password in person or by phone, not by email."
        footer={<><Button onClick={() => setAdding(false)}>Cancel</Button><Button variant="primary" onClick={create}>Add user</Button></>}>
        {formErr && <div className="callout red" role="alert">{formErr}</div>}
        <Field label="Display name" htmlFor="nu-name"><input id="nu-name" className="input" value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} autoFocus /></Field>
        <Field label="Username" htmlFor="nu-user"><input id="nu-user" className="input mono" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value.toLowerCase() })} autoComplete="off" /></Field>
        <Field label="Role" htmlFor="nu-role"><select id="nu-role" className="select" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>{ROLES.map((r) => <option key={r.v} value={r.v}>{r.v}: {r.does}</option>)}</select></Field>
        <Field label="First password" htmlFor="nu-pw" hint="At least 10 characters."><input id="nu-pw" className="input" type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
      </Dialog>
    </div>
  );
}
