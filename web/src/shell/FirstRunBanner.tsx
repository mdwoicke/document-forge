// A standing notice for admins, on every page, while any account still signs in with a first-run password (one
// written to first-run-credentials.txt, or a demo password, never changed). It goes away when each account has a
// new password or is required to choose one; it cannot be dismissed in the browser (the server setting
// FORGE_HIDE_FIRST_RUN_BANNER=1 hides it; the Users and roles page still lists the accounts). Existing accounts are never forced to change
// on their own: scripts and people may rely on them, so the admin decides (Settings, Users and roles).
import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import type { FirstRunAccount } from '../api/client.ts';
import { api } from '../api/client.ts';
import { useSession } from '../store/session.ts';
import { usePresenter } from '../present/store.ts';

/** Fired by the Users settings page after it requires a change, so the banner updates without a page change. */
export const FIRST_RUN_CHANGED = 'forge:first-run-changed';

export function FirstRunBanner() {
  const admin = useSession((s) => s.user?.role === 'admin');
  const presenting = usePresenter((s) => s.on);
  const loc = useLocation();
  const [accounts, setAccounts] = useState<FirstRunAccount[]>([]);
  useEffect(() => {
    if (!admin) { setAccounts([]); return; }
    let live = true;
    const load = () => api.users.firstRun().then((r) => { if (live) setAccounts(r.bannerHidden ? [] : r.accounts); }).catch(() => {});
    void load();
    window.addEventListener(FIRST_RUN_CHANGED, load);
    return () => { live = false; window.removeEventListener(FIRST_RUN_CHANGED, load); };
  }, [admin, loc.pathname]);
  // it names accounts, so it is not shown during a screen share
  if (presenting) return null;
  // the Users and roles page shows the same list with a button per account, so the banner steps aside there
  if (!admin || accounts.length === 0 || loc.pathname === '/settings/users') return null;
  const names = accounts.map((a) => a.username).join(', ');
  return (
    <div className="callout amber first-run-banner" role="region" aria-label="Accounts on first-run passwords">
      <p>
        <b>{accounts.length === 1 ? 'One account still uses its first-run password' : `${accounts.length} accounts still use their first-run passwords`}: {names}.</b>{' '}
        Anyone who has read the first-run passwords file can sign in as {accounts.length === 1 ? 'it' : 'them'}.{' '}
        Ask each person to choose a new password, or require it in <a href="#/settings/users">Settings, Users and roles</a>.
      </p>
    </div>
  );
}
