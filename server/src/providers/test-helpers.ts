// Tiny fake Ctx for provider tests: in-memory SQLite plus stub settings and secrets.
import { DatabaseSync } from 'node:sqlite';
import type { Ctx } from '../context.ts';

export interface FakeCtx extends Ctx { settings: Map<string, unknown>; secrets: Map<string, string> }

export function fakeCtx(opts: { rootDir?: string; settings?: Record<string, unknown>; secrets?: Record<string, string> } = {}): FakeCtx {
  const settings = new Map<string, unknown>(Object.entries(opts.settings ?? {}));
  const secrets = new Map<string, string>(Object.entries(opts.secrets ?? {}));
  const audits: unknown[] = [];
  const repo = {
    getSetting: <T>(k: string, fallback: T): T => (settings.has(k) ? (settings.get(k) as T) : fallback),
    setSetting: (k: string, v: unknown) => { settings.set(k, v); },
    getSecret: (n: string) => secrets.get(n),
    setSecret: (n: string, v: string | null) => { if (v === null) secrets.delete(n); else secrets.set(n, v); },
    hasSecret: (n: string) => secrets.has(n),
    audit: (e: unknown) => { audits.push(e); },
    audits,
  };
  return {
    db: new DatabaseSync(':memory:'),
    repo: repo as unknown as Ctx['repo'],
    dataDir: opts.rootDir ?? '.',
    rootDir: opts.rootDir ?? '/nonexistent-forge-root',
    port: 0,
    settings, secrets,
  } as unknown as FakeCtx;
}
