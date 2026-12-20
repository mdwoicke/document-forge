import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError, messageOf, MOCK } from '../api/client.ts';
import type { SystemInfo } from '../api/contract.ts';
import { useSession } from '../store/session.ts';
import { useUi } from '../store/ui.ts';
import { Button, Callout, Field } from '../components/primitives.tsx';
import { Icon, Logo } from '../components/Icon.tsx';
import { ChangePasswordForm } from './settings/ChangePassword.tsx';

export default function Login() {
  const nav = useNavigate();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ kind: 'creds' | 'server' | 'missing'; text: string }>();
  const [sys, setSys] = useState<SystemInfo>();
  /** A first-run account signed in and must choose a new password before anything else opens. */
  const [mustChange, setMustChange] = useState(false);
  const theme = useUi((s) => s.theme);

  const goOn = () => {
    const back = useSession.getState().returnTo;
    useSession.setState({ returnTo: undefined });
    nav(back && back.startsWith('#/') && !back.startsWith('#/login') ? back.slice(1) : '/projects', { replace: true });
  };

  useEffect(() => {
    document.title = 'Sign in · Document Forge';
    api.system.get().then((s) => { setSys(s); useUi.getState().set({ system: s }); }).catch(() => {});
    api.auth.me().then((u) => {
      if (u.mustChangePassword) { useSession.setState({ status: 'in', user: u }); setMustChange(true); }
      else nav('/projects', { replace: true });
    }).catch(() => {});
  }, [nav]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) { setError({ kind: 'missing', text: !username.trim() ? 'Enter your username.' : 'Enter your password.' }); return; }
    setBusy(true); setError(undefined);
    try {
      const user = await useSession.getState().login(username.trim(), password);
      if (user.mustChangePassword) { setPassword(''); setMustChange(true); return; }
      goOn();
    } catch (err) {
      const code = err instanceof ApiError ? err.code : 'internal';
      setError({ kind: code === 'unauthenticated' || code === 'invalid' ? 'creds' : 'server', text: messageOf(err) });
    } finally { setBusy(false); }
  };

  const lan = sys?.lan?.[0];
  return (
    <div className="login">
      <main className="login-card card" aria-labelledby="login-title">
        <div className="login-brand"><Logo size={32} /><div><h1 id="login-title">Document Forge</h1><p className="muted small">From a BRD to a delivery package, one approved stage at a time.</p></div></div>
        {mustChange ? <ChangePasswordForm forced onDone={goOn} cancelLabel="Sign out" onCancel={() => { setMustChange(false); void useSession.getState().logout(); }} /> : (
        <form onSubmit={submit} noValidate className="stack" style={{ gap: 16 }}>
          {error?.kind === 'server' && <Callout tone="red"><b>The server could not sign you in.</b> {error.text}</Callout>}
          {error?.kind === 'creds' && <Callout tone="red">{error.text}</Callout>}
          <Field label="Username" htmlFor="u" error={error?.kind === 'missing' && !username.trim() ? error.text : undefined}>
            <input id="u" className="input" autoComplete="username" autoFocus value={username} onChange={(e) => setUsername(e.target.value)} aria-invalid={error?.kind === 'creds' || (error?.kind === 'missing' && !username.trim())} />
          </Field>
          <Field label="Password" htmlFor="pw" error={error?.kind === 'missing' && username.trim() && !password ? error.text : undefined}
            hint="Ask your admin if you have forgotten it. Passwords for the first users are in data/first-run-credentials.txt on the host computer.">
            <input id="pw" className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} aria-invalid={error?.kind === 'creds'} />
          </Field>
          <Button type="submit" variant="primary" disabled={busy} style={{ width: '100%', height: 36 }}>{busy ? 'Signing in…' : 'Sign in'}</Button>
        </form>
        )}
        <hr className="hairline" />
        <div className="login-foot">
          <p className="notice"><Icon name="shield" />{sys?.notice?.replace(/\.$/, '') ?? 'Internal delivery use only'}. Every stage is approved by a person and every action is logged.</p>
          {lan && <p className="muted small"><Icon name="network" size={13} /> Teammates on the same network can open <span className="mono">{lan}</span>. The connection is plain HTTP, so use it only on a trusted network.</p>}
          {MOCK && <p className="muted xsmall">Mock data: sign in as admin, author, reviewer or viewer with any password.</p>}
        </div>
      </main>
      <span className="sr-only">Theme: {theme}</span>
    </div>
  );
}
