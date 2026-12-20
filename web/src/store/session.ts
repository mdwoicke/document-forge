import { create } from 'zustand';
import type { Role, User } from '@shared/types.ts';
import { api, setUnauthenticatedHandler } from '../api/client.ts';

interface SessionState {
  status: 'unknown' | 'anon' | 'in';
  user?: User;
  /** where to go after signing in (set when a 401 interrupts) */
  returnTo?: string;
  check(): Promise<void>;
  login(username: string, password: string): Promise<User>;
  logout(): Promise<void>;
}

export const useSession = create<SessionState>((set, get) => ({
  status: 'unknown',
  async check() {
    try { const user = await api.auth.me(); set({ status: 'in', user }); }
    catch { set({ status: 'anon', user: undefined, returnTo: location.hash.startsWith('#/login') ? get().returnTo : location.hash }); }
  },
  async login(username, password) {
    const user = await api.auth.login(username, password);
    set({ status: 'in', user });
    return user;
  },
  async logout() {
    try { await api.auth.logout(); } finally { set({ status: 'anon', user: undefined, returnTo: undefined }); location.hash = '#/login'; }
  },
}));

setUnauthenticatedHandler(() => {
  const { status } = useSession.getState();
  const here = location.hash;
  useSession.setState({ status: 'anon', user: undefined, returnTo: status === 'in' && !here.startsWith('#/login') ? here : useSession.getState().returnTo });
  if (!here.startsWith('#/login')) location.hash = '#/login';
});

// ---------- role helpers (SPEC section 4) ----------
export const can = {
  edit: (r?: Role) => r === 'admin' || r === 'author',
  decide: (r?: Role) => r === 'admin' || r === 'author' || r === 'reviewer',
  admin: (r?: Role) => r === 'admin',
};
/** Plain reason shown beside a disabled control. */
export const whyNot = {
  edit: (r?: Role) => `Your role is ${r ?? 'unknown'}. Only an author or an admin can change this.`,
  decide: (r?: Role) => `Your role is ${r ?? 'unknown'}. Only a reviewer, author or admin can approve or send back.`,
  admin: (r?: Role) => `Your role is ${r ?? 'unknown'}. Only an admin can change settings.`,
  answer: (r?: Role) => `Your role is ${r ?? 'unknown'}. Only a reviewer, author or admin can answer questions.`,
};
export const useRole = () => useSession((s) => s.user?.role);
