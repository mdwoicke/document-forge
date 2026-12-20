// Users, sessions, login rate limiting and first-run accounts.
import type { DatabaseSync } from 'node:sqlite';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { User, Role } from '../../../shared/types.ts';
import { hashPassword, verifyPassword, verifyPasswordAsync, randomPassword } from './crypto.ts';

type Row = Record<string, any>;
export const ROLES: Role[] = ['admin', 'author', 'reviewer', 'viewer'];
export const SESSION_COOKIE = 'forge_sid';
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
/** A session ends 7 days after sign-in however active it is. */
export const SESSION_MAX_MS = 7 * 24 * 60 * 60 * 1000;
export const MIN_PASSWORD = 10;

function rowToUser(r: Row): User {
  const u: User = { id: r.id, username: r.username, displayName: r.display_name, role: r.role, createdAt: r.created_at };
  if (r.disabled) u.disabled = true;
  if (r.must_change_password) u.mustChangePassword = true;
  return u;
}
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export class AuthError extends Error {
  code: 'invalid' | 'conflict' | 'not-found';
  constructor(code: 'invalid' | 'conflict' | 'not-found', message: string) { super(message); this.code = code; }
}

export function createUserStore(db: DatabaseSync) {
  const q = (sql: string) => db.prepare(sql);
  // Added after the first release: existing databases get the column with 0, so their accounts are not forced.
  if (!(db.prepare('pragma table_info(users)').all() as Row[]).some((c) => c.name === 'must_change_password')) {
    db.exec('alter table users add column must_change_password integer not null default 0');
  }

  const store = {
    list(): User[] { return (q('select * from users order by created_at, username').all() as Row[]).map(rowToUser); },
    get(id: string): User | undefined { const r = q('select * from users where id = ?').get(id) as Row | undefined; return r ? rowToUser(r) : undefined; },
    byUsername(username: string): User | undefined { const r = q('select * from users where username = ?').get(username) as Row | undefined; return r ? rowToUser(r) : undefined; },
    count(): number { return Number((q('select count(*) n from users').get() as Row).n); },
    activeAdmins(): number { return Number((q("select count(*) n from users where role = 'admin' and disabled = 0").get() as Row).n); },

    create(input: { username: string; displayName?: string; role: Role; password: string }, opts: { skipPasswordPolicy?: boolean; mustChangePassword?: boolean } = {}): User {
      const username = String(input.username ?? '').trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,31}$/.test(username)) throw new AuthError('invalid', 'A username is 2 to 32 letters, digits, dots, dashes or underscores.');
      if (!ROLES.includes(input.role)) throw new AuthError('invalid', 'The role must be admin, author, reviewer or viewer.');
      if (typeof input.password !== 'string' || !input.password || (!opts.skipPasswordPolicy && input.password.length < MIN_PASSWORD)) throw new AuthError('invalid', `A password needs at least ${MIN_PASSWORD} characters.`);
      if (store.byUsername(username)) throw new AuthError('conflict', `The username ${username} is already taken.`);
      const id = randomUUID();
      q('insert into users (id, username, display_name, role, password_hash, created_at, disabled, must_change_password) values (?,?,?,?,?,?,0,?)')
        .run(id, username, (input.displayName ?? '').trim() || username, input.role, hashPassword(input.password), new Date().toISOString(), opts.mustChangePassword ? 1 : 0);
      return store.get(id)!;
    },

    update(id: string, patch: { displayName?: string; role?: Role; disabled?: boolean; password?: string }): User {
      const u = store.get(id);
      if (!u) throw new AuthError('not-found', 'That user does not exist.');
      if (patch.role !== undefined && !ROLES.includes(patch.role)) throw new AuthError('invalid', 'The role must be admin, author, reviewer or viewer.');
      const losesAdmin = u.role === 'admin' && !u.disabled && ((patch.role !== undefined && patch.role !== 'admin') || patch.disabled === true);
      if (losesAdmin && store.activeAdmins() <= 1) throw new AuthError('conflict', 'This is the last active admin account. Make another user an admin first.');
      if (patch.displayName !== undefined) q('update users set display_name = ? where id = ?').run(String(patch.displayName).trim() || u.username, id);
      if (patch.role !== undefined) q('update users set role = ? where id = ?').run(patch.role, id);
      if (patch.disabled !== undefined) {
        q('update users set disabled = ? where id = ?').run(patch.disabled ? 1 : 0, id);
        if (patch.disabled) q('delete from sessions where user_id = ?').run(id);
      }
      if (patch.password !== undefined) store.setPassword(id, patch.password);
      return store.get(id)!;
    },

    /**
     * Set a new password and clear the change-on-first-sign-in flag. Every session of the user ends,
     * except the one whose token is `keepToken` (the person changing their own password).
     */
    setPassword(id: string, password: string, keepToken?: string): void {
      if (typeof password !== 'string' || password.length < MIN_PASSWORD) throw new AuthError('invalid', `A password needs at least ${MIN_PASSWORD} characters.`);
      q('update users set password_hash = ?, must_change_password = 0 where id = ?').run(hashPassword(password), id);
      if (keepToken) q('delete from sessions where user_id = ? and id <> ?').run(id, sha(keepToken));
      else q('delete from sessions where user_id = ?').run(id);
    },

    /** The user when the password matches and the account is enabled. */
    verify(username: string, password: string): User | undefined {
      const r = q('select * from users where username = ?').get(String(username ?? '')) as Row | undefined;
      if (!r) { verifyPassword(String(password ?? ''), DUMMY_HASH); return undefined; } // same work either way
      if (!verifyPassword(String(password ?? ''), r.password_hash) || r.disabled) return undefined;
      return rowToUser(r);
    },

    /**
     * The same check without blocking the server: scrypt runs on the thread pool. An unknown username
     * costs one scrypt against a fixed dummy hash, the same work as a known one.
     */
    async verifyAsync(username: string, password: string): Promise<User | undefined> {
      const r = q('select * from users where username = ?').get(String(username ?? '')) as Row | undefined;
      const ok = await verifyPasswordAsync(String(password ?? ''), r ? r.password_hash : DUMMY_HASH);
      if (!r || !ok || r.disabled) return undefined;
      return rowToUser(r);
    },

    /** Make the user choose a new password at their next sign-in (and on their next request if signed in now). */
    requirePasswordChange(id: string): User {
      const u = store.get(id);
      if (!u) throw new AuthError('not-found', 'That user does not exist.');
      q('update users set must_change_password = 1 where id = ?').run(id);
      return store.get(id)!;
    },

    /**
     * The first-run accounts (admin, author, reviewer, viewer) that still use their first-run password and are not yet
     * asked to change it. Checked against data/first-run-credentials.txt when it still exists and against
     * FORGE_DEMO_PASSWORD; otherwise an account counts when the audit log shows no password change or reset for it.
     * Errs toward listing an account. Password checks are cached per stored hash.
     */
    firstRunAccounts(dataDir: string, demoPassword?: string): { user: User; reason: 'file' | 'demo' | 'never-changed' }[] {
      const file = join(dataDir, FIRST_RUN_FILE);
      const fromFile = new Map<string, string>();
      if (existsSync(file)) {
        try {
          for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
            const m = /^(\S+)\s+(\S+)\s+\((admin|author|reviewer|viewer)\)\s*$/.exec(line.trim());
            if (m) fromFile.set(m[1], m[2]);
          }
        } catch { /* unreadable: fall back to the audit log */ }
      }
      const changed = (u: User) => {
        try {
          return !!q("select 1 from audit where (action = 'auth.password' and user_id = ?) or (action = 'user.update' and target = ? and detail like '%password%') limit 1").get(u.id, u.username);
        } catch { return false; }
      };
      const out: { user: User; reason: 'file' | 'demo' | 'never-changed' }[] = [];
      for (const r of q('select * from users order by created_at, username').all() as Row[]) {
        const u = rowToUser(r);
        if (!ROLES.includes(u.username as Role) || u.disabled || u.mustChangePassword) continue;
        const matches = (pw: string | undefined) => {
          if (!pw) return false;
          const k = `${r.password_hash}|${sha(pw)}`;
          if (!firstRunCache.has(k)) firstRunCache.set(k, verifyPassword(pw, r.password_hash));
          return firstRunCache.get(k)!;
        };
        if (matches(fromFile.get(u.username))) out.push({ user: u, reason: 'file' });
        else if (matches(demoPassword)) out.push({ user: u, reason: 'demo' });
        else if (!fromFile.has(u.username) && !changed(u)) out.push({ user: u, reason: 'never-changed' });
      }
      return out;
    },

    checkPassword(id: string, password: string): boolean {
      const r = q('select password_hash from users where id = ?').get(id) as Row | undefined;
      return !!r && verifyPassword(String(password ?? ''), r.password_hash);
    },

    // ---------- sessions ----------
    createSession(userId: string): string {
      const token = randomBytes(32).toString('base64url');
      q('insert into sessions (id, user_id, created_at, expires_at) values (?,?,?,?)').run(sha(token), userId, new Date().toISOString(), Date.now() + SESSION_TTL_MS);
      return token;
    },
    /** Resolve a session token, sliding its expiry (12 hours idle, never past 7 days from sign-in). */
    session(token: string | undefined): User | undefined {
      if (!token) return undefined;
      const id = sha(token);
      const r = q('select s.expires_at, s.created_at as session_created_at, u.* from sessions s join users u on u.id = s.user_id where s.id = ?').get(id) as Row | undefined;
      if (!r) return undefined;
      const nowMs = Date.now();
      const started = Date.parse(r.session_created_at);
      const hardEnd = Number.isFinite(started) ? started + SESSION_MAX_MS : 0;
      if (r.expires_at < nowMs || hardEnd <= nowMs || r.disabled) { q('delete from sessions where id = ?').run(id); return undefined; }
      const next = Math.min(nowMs + SESSION_TTL_MS, hardEnd);
      if (next - r.expires_at > 60_000) q('update sessions set expires_at = ? where id = ?').run(next, id);
      return rowToUser(r);
    },
    endSession(token: string | undefined): void { if (token) q('delete from sessions where id = ?').run(sha(token)); },
    purgeExpired(): void {
      q('delete from sessions where expires_at < ?').run(Date.now());
      q('delete from sessions where created_at < ?').run(new Date(Date.now() - SESSION_MAX_MS).toISOString());
    },
  };
  return store;
}
export type UserStore = ReturnType<typeof createUserStore>;

const DUMMY_HASH = hashPassword('not-a-real-password');
const firstRunCache = new Map<string, boolean>();

export interface LoginLimiterOptions {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Failures per username before any delay, then base, 2x base, 4x base ... up to max. */
  freeUserFailures?: number; userBaseMs?: number; userMaxMs?: number;
  /** The same per client address (more free failures: several people can share an address). */
  freeClientFailures?: number; clientBaseMs?: number; clientMaxMs?: number;
  /** Failed sign-ins per minute across everyone before every attempt waits an extra globalDelayMs. */
  globalPerMinute?: number; globalDelayMs?: number;
  /** Failure counts are forgotten this long after the last failure. */
  forgetMs?: number;
  /** Most usernames or addresses remembered; the oldest are dropped first. */
  maxKeys?: number;
  /** Sign-in attempts in progress (waiting included) per client, and password checks running at once in total. More are refused, not queued. */
  maxInFlightPerClient?: number; maxInFlight?: number;
  /** Failed sign-ins per minute written to the audit log one by one; past this they are counted. */
  auditPerMinute?: number;
}

/**
 * Login throttling without lockout. Each failure for a username, and from a client address, makes the
 * next attempt for it wait longer (exponential, capped), and a flood of failures from anywhere slows
 * every attempt. A correct password is never refused because of earlier failures; it only waits.
 */
export function createLoginLimiter(opts: LoginLimiterOptions = {}) {
  const o = {
    now: () => Date.now(), sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
    freeUserFailures: 3, userBaseMs: 1000, userMaxMs: 30_000,
    freeClientFailures: 10, clientBaseMs: 1000, clientMaxMs: 30_000,
    globalPerMinute: 60, globalDelayMs: 2000, forgetMs: 15 * 60 * 1000, maxKeys: 10_000,
    maxInFlightPerClient: 4, maxInFlight: 32, auditPerMinute: 100,
    ...opts,
  };
  type Entry = { n: number; at: number };
  const userFails = new Map<string, Entry>();
  const clientFails = new Map<string, Entry>();
  const recentFails: number[] = [];
  const inFlight = new Map<string, number>();
  let inFlightTotal = 0;
  const key = (username: string) => String(username ?? '').trim().toLowerCase().slice(0, 64);
  const count = (m: Map<string, Entry>, k: string) => {
    const e = m.get(k);
    if (!e) return 0;
    if (o.now() - e.at >= o.forgetMs) { m.delete(k); return 0; }
    return e.n;
  };
  const bump = (m: Map<string, Entry>, k: string) => {
    const n = count(m, k) + 1;
    m.delete(k);
    m.set(k, { n, at: o.now() });
    while (m.size > o.maxKeys) m.delete(m.keys().next().value!);
  };
  const backoff = (n: number, free: number, base: number, max: number) => (n <= free ? 0 : Math.min(max, base * 2 ** (n - free - 1)));
  const lastMinute = () => {
    const cut = o.now() - 60_000;
    while (recentFails.length && recentFails[0] <= cut) recentFails.shift();
    return recentFails.length;
  };
  return {
    sleep: o.sleep,
    /** Reserve a slot for one sign-in attempt from this client, held while it waits; false when it has too many. Call end() after. */
    begin(client: string): boolean {
      if ((inFlight.get(client) ?? 0) >= o.maxInFlightPerClient) return false;
      inFlight.set(client, (inFlight.get(client) ?? 0) + 1);
      return true;
    },
    end(client: string): void {
      const n = (inFlight.get(client) ?? 1) - 1;
      if (n > 0) inFlight.set(client, n); else inFlight.delete(client);
    },
    /** Reserve one of the password-check slots (held only while scrypt runs, never while waiting). */
    beginCheck(): boolean {
      if (inFlightTotal >= o.maxInFlight) return false;
      inFlightTotal++;
      return true;
    },
    endCheck(): void { inFlightTotal = Math.max(0, inFlightTotal - 1); },
    /** How long this attempt waits before the password is checked. */
    delayFor(username: string, client: string): number {
      const own = Math.max(
        backoff(count(userFails, key(username)), o.freeUserFailures, o.userBaseMs, o.userMaxMs),
        backoff(count(clientFails, client), o.freeClientFailures, o.clientBaseMs, o.clientMaxMs),
      );
      return own + (lastMinute() >= o.globalPerMinute ? o.globalDelayMs : 0);
    },
    /** Record a failure. `audit` says whether to log it one by one; `floodStarted` is true once per flood. */
    fail(username: string, client: string): { audit: boolean; floodStarted: boolean } {
      bump(userFails, key(username));
      bump(clientFails, client);
      const n = lastMinute();
      if (recentFails.length < Math.max(o.globalPerMinute, o.auditPerMinute) + 10) recentFails.push(o.now());
      return { audit: n < o.auditPerMinute, floodStarted: n === o.auditPerMinute };
    },
    /** A successful sign-in clears the username's count (not the address's). */
    succeed(username: string): void { userFails.delete(key(username)); },
    failures(username: string): number { return count(userFails, key(username)); },
  };
}
export type LoginLimiter = ReturnType<typeof createLoginLimiter>;

export interface FirstRun { path: string; accounts: { username: string; role: Role; password: string }[] }

export const FIRST_RUN_FILE = 'first-run-credentials.txt';

/**
 * On an empty users table, create admin/author/reviewer/viewer and write their passwords to
 * data/first-run-credentials.txt. Random first-run passwords must be changed at first sign-in;
 * a FORGE_DEMO_PASSWORD (tests and the drive script) is not forced.
 */
export function bootstrapUsers(users: UserStore, dataDir: string, demoPassword?: string): FirstRun | undefined {
  if (users.count() > 0) return undefined;
  const accounts = ROLES.map((role) => ({ username: role, role, password: demoPassword || randomPassword(14) }));
  for (const a of accounts) users.create({ username: a.username, displayName: a.role[0].toUpperCase() + a.role.slice(1), role: a.role, password: a.password }, { skipPasswordPolicy: true, mustChangePassword: !demoPassword });
  mkdirSync(dataDir, { recursive: true });
  const path = join(dataDir, FIRST_RUN_FILE);
  const lines = [
    'Document Forge first-run accounts',
    `Created ${new Date().toISOString()}. Each account must choose a new password at its first sign-in. This file is deleted when the admin changes the admin password.`,
    '',
    ...accounts.map((a) => `${a.username.padEnd(10)} ${a.password}   (${a.role})`),
    '',
  ];
  writeFileSync(path, lines.join('\r\n'), { mode: 0o600 });
  return { path, accounts };
}
