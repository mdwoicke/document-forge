import { test, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { openDb } from '../db/open.ts';
import { hashPassword, verifyPassword, randomPassword, loadSecretKey, seal, open } from './crypto.ts';
import { createUserStore, createLoginLimiter, bootstrapUsers, SESSION_TTL_MS, SESSION_MAX_MS, type UserStore } from './users.ts';

let dir: string;
let db: DatabaseSync;
let users: UserStore;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forge-auth-'));
  db = openDb(dir);
  users = createUserStore(db);
});
afterEach(() => {
  vi.useRealTimers();
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

test('scrypt hashes verify and differ per salt', () => {
  const h1 = hashPassword('correct horse battery');
  const h2 = hashPassword('correct horse battery');
  expect(h1).not.toBe(h2);
  expect(h1.startsWith('scrypt$')).toBe(true);
  expect(verifyPassword('correct horse battery', h1)).toBe(true);
  expect(verifyPassword('wrong', h1)).toBe(false);
  expect(verifyPassword('x', 'garbage')).toBe(false);
});

test('random passwords are 14 characters without look-alikes', () => {
  const p = randomPassword();
  expect(p).toHaveLength(14);
  expect(p).not.toMatch(/[0O1lI]/);
});

test('secret key is created once and AES-GCM round trips with tamper detection', () => {
  const k1 = loadSecretKey(dir);
  const k2 = loadSecretKey(dir);
  expect(k1.equals(k2)).toBe(true);
  expect(k1).toHaveLength(32);
  const s = seal(k1, 'token-value', 'jira_api_token');
  expect(open(k1, s, 'jira_api_token')).toBe('token-value');
  expect(() => open(k1, s, 'another_name')).toThrow(); // bound to its name
  expect(() => open(k1, { ...s, ciphertext: Buffer.from('zzzz').toString('base64') }, 'jira_api_token')).toThrow();
});

test('first run creates four accounts with random passwords and writes the credentials file once', () => {
  const fr = bootstrapUsers(users, dir);
  expect(fr?.accounts.map((a) => a.username)).toEqual(['admin', 'author', 'reviewer', 'viewer']);
  expect(new Set(fr!.accounts.map((a) => a.password)).size).toBe(4);
  const file = readFileSync(join(dir, 'first-run-credentials.txt'), 'utf8');
  for (const a of fr!.accounts) expect(file).toContain(a.password);
  expect(users.verify('admin', fr!.accounts[0].password)?.role).toBe('admin');
  expect(bootstrapUsers(users, dir)).toBeUndefined();
});

test('FORGE_DEMO_PASSWORD style bootstrap uses one password for all four', () => {
  const fr = bootstrapUsers(users, dir, 'demo-pass');
  expect(fr!.accounts.every((a) => a.password === 'demo-pass')).toBe(true);
  expect(users.verify('viewer', 'demo-pass')?.role).toBe('viewer');
  expect(existsSync(join(dir, 'first-run-credentials.txt'))).toBe(true);
});

test('sessions slide and expire; disabling a user ends its sessions', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-13T08:00:00Z'));
  const u = users.create({ username: 'casey', role: 'author', password: 'long-enough-pass' });
  const token = users.createSession(u.id);
  expect(users.session(token)?.username).toBe('casey');
  vi.setSystemTime(new Date(Date.now() + SESSION_TTL_MS - 60 * 60 * 1000)); // 11h later: still valid, and slides
  expect(users.session(token)?.username).toBe('casey');
  vi.setSystemTime(new Date(Date.now() + SESSION_TTL_MS - 60 * 60 * 1000)); // another 11h: valid because it slid
  expect(users.session(token)?.username).toBe('casey');
  vi.setSystemTime(new Date(Date.now() + SESSION_TTL_MS + 1000)); // idle past 12h
  expect(users.session(token)).toBeUndefined();

  const t2 = users.createSession(u.id);
  users.update(u.id, { disabled: true });
  expect(users.session(t2)).toBeUndefined();
  expect(users.verify('casey', 'long-enough-pass')).toBeUndefined();
  expect(users.session('not-a-token')).toBeUndefined();
});

test('the last active admin cannot be demoted or disabled', () => {
  const a = users.create({ username: 'root-admin', role: 'admin', password: 'long-enough-pass' });
  expect(() => users.update(a.id, { role: 'viewer' })).toThrow(/last active admin/);
  expect(() => users.update(a.id, { disabled: true })).toThrow(/last active admin/);
  users.create({ username: 'second-admin', role: 'admin', password: 'long-enough-pass' });
  expect(users.update(a.id, { role: 'viewer' }).role).toBe('viewer');
});

test('user validation', () => {
  expect(() => users.create({ username: 'x', role: 'author', password: 'long-enough-pass' })).toThrow(/username/);
  expect(() => users.create({ username: 'shorty', role: 'author', password: 'short' })).toThrow(/at least 10/);
  expect(() => users.create({ username: 'badrole', role: 'owner' as never, password: 'long-enough-pass' })).toThrow(/role/);
  users.create({ username: 'dup', role: 'author', password: 'long-enough-pass' });
  expect(() => users.create({ username: 'DUP', role: 'author', password: 'long-enough-pass' })).toThrow(/taken/);
});

test('login limiter: no lockout, exponential delay per username and per address, a global flood slows everyone', () => {
  let now = Date.parse('2026-12-13T08:00:00Z');
  const lim = createLoginLimiter({ now: () => now, globalPerMinute: 30, auditPerMinute: 40 });
  for (let i = 0; i < 3; i++) lim.fail('Admin', 'a1');
  expect(lim.delayFor('admin', 'a1')).toBe(0);            // three free failures
  lim.fail('admin', 'a2');
  expect(lim.delayFor('ADMIN', 'a9')).toBe(1000);         // then 1 s, 2 s, 4 s ... on any address
  lim.fail('admin', 'a3');
  expect(lim.delayFor('admin', 'a9')).toBe(2000);
  for (let i = 0; i < 20; i++) lim.fail('admin', 'a4');
  expect(lim.delayFor('admin', 'a9')).toBe(30_000);       // capped, never a refusal
  expect(lim.delayFor('author', 'a9')).toBe(0);           // other usernames are not slowed
  expect(lim.delayFor('author', 'a4')).toBe(30_000);      // but the noisy address is (20 failures > 10 free)
  lim.succeed('admin');
  expect(lim.delayFor('admin', 'a9')).toBe(0);
  // 25 failures so far in this minute; five more pass the global budget of 30 per minute
  for (let i = 0; i < 5; i++) lim.fail(`user${i}`, `b${i}`);
  expect(lim.delayFor('viewer', 'fresh')).toBe(2000);
  now += 61_000;
  expect(lim.delayFor('viewer', 'fresh')).toBe(0);
  now += 15 * 60 * 1000;                                  // counts are forgotten after 15 quiet minutes
  expect(lim.delayFor('author', 'a4')).toBe(0);
});

test('login limiter: audit flood cap, in-flight caps and bounded memory', () => {
  const now = Date.parse('2026-12-13T08:00:00Z');
  const lim = createLoginLimiter({ now: () => now, auditPerMinute: 3, maxInFlightPerClient: 2, maxInFlight: 3, maxKeys: 5 });
  expect([1, 2, 3, 4, 5].map((i) => lim.fail(`u${i}`, 'c'))).toEqual([
    { audit: true, floodStarted: false }, { audit: true, floodStarted: false }, { audit: true, floodStarted: false },
    { audit: false, floodStarted: true }, { audit: false, floodStarted: false },
  ]);
  expect(lim.begin('x')).toBe(true);
  expect(lim.begin('x')).toBe(true);
  expect(lim.begin('x')).toBe(false);                     // two attempts at once per address, waits included
  expect(lim.begin('y')).toBe(true);                      // other addresses are not affected by x waiting
  lim.end('x');
  expect(lim.begin('x')).toBe(true);
  expect([lim.beginCheck(), lim.beginCheck(), lim.beginCheck(), lim.beginCheck()]).toEqual([true, true, true, false]); // three password checks at once in total
  lim.endCheck();
  expect(lim.beginCheck()).toBe(true);
  for (let i = 0; i < 50; i++) lim.fail(`name${i}`, `addr${i}`);
  expect(lim.failures('name0')).toBe(0);                  // the oldest were dropped
  expect(lim.failures('name49')).toBe(1);
});

test('verifyAsync: right, wrong and unknown usernames, without blocking', async () => {
  users.create({ username: 'casey', role: 'author', password: 'long-enough-pass' });
  expect((await users.verifyAsync('casey', 'long-enough-pass'))?.username).toBe('casey');
  expect(await users.verifyAsync('casey', 'wrong-password')).toBeUndefined();
  expect(await users.verifyAsync('nobody-here', 'long-enough-pass')).toBeUndefined();
});

test('sessions end 7 days after sign-in however active they are', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-13T08:00:00Z'));
  const u = users.create({ username: 'casey', role: 'author', password: 'long-enough-pass' });
  const token = users.createSession(u.id);
  for (let h = 0; h < 7 * 24 - 2; h += 6) {
    vi.setSystemTime(new Date(Date.parse('2026-12-13T08:00:00Z') + h * 3600_000));
    expect(users.session(token)?.username).toBe('casey');
  }
  vi.setSystemTime(new Date(Date.parse('2026-12-13T08:00:00Z') + SESSION_MAX_MS + 1000));
  expect(users.session(token)).toBeUndefined();
});

test('changing a password ends the other sessions; an admin reset ends all of them', () => {
  const u = users.create({ username: 'casey', role: 'author', password: 'long-enough-pass' });
  const here = users.createSession(u.id);
  const elsewhere = users.createSession(u.id);
  users.setPassword(u.id, 'another-long-pass', here);
  expect(users.session(here)?.username).toBe('casey');
  expect(users.session(elsewhere)).toBeUndefined();
  users.update(u.id, { password: 'a-third-long-pass' });
  expect(users.session(here)).toBeUndefined();
});

test('random first-run accounts must change their password; demo-password accounts are not forced', () => {
  bootstrapUsers(users, dir);
  expect(users.list().every((x) => x.mustChangePassword)).toBe(true);
  const admin = users.byUsername('admin')!;
  users.setPassword(admin.id, 'brand-new-admin-pass');
  expect(users.get(admin.id)!.mustChangePassword).toBeUndefined();
  const dir2 = mkdtempSync(join(tmpdir(), 'forge-auth-'));
  const db2 = openDb(dir2);
  try {
    const u2 = createUserStore(db2);
    bootstrapUsers(u2, dir2, 'demo-pass');
    expect(u2.list().some((x) => x.mustChangePassword)).toBe(false);
  } finally { db2.close(); rmSync(dir2, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

test('an existing database gains the must-change column with existing accounts not forced', () => {
  const dir2 = mkdtempSync(join(tmpdir(), 'forge-auth-'));
  const db2 = openDb(dir2);
  try {
    db2.exec("insert into users (id, username, display_name, role, password_hash, created_at, disabled) values ('u1','old','Old','admin','x','2026-01-01T00:00:00Z',0)");
    // openDb's schema has no must_change_password column: the first store adds it; a second start leaves it be
    createUserStore(db2);
    const u2 = createUserStore(db2);
    expect(u2.byUsername('old')!.mustChangePassword).toBeUndefined();
  } finally { db2.close(); rmSync(dir2, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

test('FORGE_SECRET_KEY supplies the data key so it can live outside the data folder', () => {
  const key = Buffer.alloc(32, 7);
  const k = loadSecretKey(dir, key.toString('base64'));
  expect(k.equals(key)).toBe(true);
  expect(existsSync(join(dir, 'secret.key'))).toBe(false); // no key file is written when the variable is set
  expect(loadSecretKey(dir, key.toString('hex')).equals(key)).toBe(true);
  expect(() => loadSecretKey(dir, 'too-short')).toThrow(/32 bytes/);
  // an existing key file that differs is never silently replaced: its data would become unreadable
  const fileKey = loadSecretKey(dir, '');
  expect(() => loadSecretKey(dir, key.toString('base64'))).toThrow(/differs/);
  expect(loadSecretKey(dir, fileKey.toString('base64')).equals(fileKey)).toBe(true);
});

test('first-run accounts still on their first-run password are listed, and a change can be required', () => {
  const fr = bootstrapUsers(users, dir)!; // random passwords: forced
  expect(users.list().every((u) => u.mustChangePassword)).toBe(true);
  expect(users.firstRunAccounts(dir)).toEqual([]); // already forced, nothing to list
  // a folder from before forced change: the flag is off, the passwords are still the first-run ones
  db.exec('update users set must_change_password = 0');
  const listed = users.firstRunAccounts(dir);
  expect(listed.map((x) => [x.user.username, x.reason])).toEqual([['admin', 'file'], ['author', 'file'], ['reviewer', 'file'], ['viewer', 'file']]);
  // a changed password drops off the list
  users.setPassword(listed[1].user.id, 'a-brand-new-password');
  expect(users.firstRunAccounts(dir).map((x) => x.user.username)).toEqual(['admin', 'reviewer', 'viewer']);
  // without the credentials file, the audit log decides: no password change recorded means still first-run
  rmSync(join(dir, 'first-run-credentials.txt'));
  db.prepare("insert into audit (id, at, user_id, user_name, action, target) values ('a1', ?, ?, 'Author', 'auth.password', 'author')").run(new Date().toISOString(), listed[1].user.id);
  expect(users.firstRunAccounts(dir).map((x) => x.user.username)).toEqual(['admin', 'reviewer', 'viewer']);
  const u = users.requirePasswordChange(listed[0].user.id);
  expect(u.mustChangePassword).toBe(true);
  expect(users.firstRunAccounts(dir).map((x) => x.user.username)).toEqual(['reviewer', 'viewer']);
  expect(fr.accounts).toHaveLength(4);
});

test('accounts created with FORGE_DEMO_PASSWORD are listed as first-run', () => {
  bootstrapUsers(users, dir, 'demo-password-1');
  rmSync(join(dir, 'first-run-credentials.txt'));
  expect(users.firstRunAccounts(dir, 'demo-password-1').map((x) => x.reason)).toEqual(['demo', 'demo', 'demo', 'demo']);
});
