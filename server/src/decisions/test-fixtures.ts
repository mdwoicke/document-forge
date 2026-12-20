// Synthetic data and a small app harness for the decision trail tests. Every name, company and programme here is
// invented ("Jordan Pike", "Sam Ortiz", "Riley Chen", "Morgan Hale", "Avery Quinlan").
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp, type CoreCtx } from '../app.ts';
import type { CompleteRequest, Provider, ProviderHub } from '../providers/types.ts';

export const NAMES = ['Jordan Pike', 'Sam Ortiz', 'Riley Chen', 'Morgan Hale', 'Avery Quinlan'];
/** Every form a name could leak in: full, first, last, capitals. */
export const NAME_FORMS = [...new Set(NAMES.flatMap((n) => [n, n.toUpperCase(), ...n.split(' ').filter((w) => w.length > 3)]))];

export const VTT = `WEBVTT

NOTE Weekly eligibility intake sync, 9 December 2026

1
00:00:05.000 --> 00:00:09.000
<v Jordan Pike>Morning everyone, can you all hear me?</v>

2
00:00:10.000 --> 00:00:18.000
<v Sam Ortiz>Yes. Let's start with the acknowledgement window for inbound eligibility files.</v>

3
00:14:32.120 --> 00:14:40.000
<v Jordan Pike>We agreed the acknowledgement file goes back within 30 minutes of receipt, not 2 hours.</v>

4
00:15:01.000 --> 00:15:12.000
<v Sam Ortiz>Thanks Jordan. On duplicate member records in the same file, we will reject the duplicate member record and keep the first one.</v>

5
00:16:00.000 --> 00:16:10.000
<v.loud Riley Chen>For the termination date format of each member record, I'm not sure yet; I need to check with the employer group team.</v>

6
00:17:00.000 --> 00:17:05.000
<v Sam Ortiz>Okay, see you all Thursday then, same time.</v>
`;

/** The same people in a plain text transcript: capitals with times, a one-word label, and a first name in running text. */
export const TXT = `Follow-up call, 10 December 2026

SAM ORTIZ  10:02
Riley, did the employer group team come back on anything?

Riley: Not yet, still waiting on them for the termination date format.

AVERY QUINLAN  10:04
I can chase that. Jordan Pike asked for the acknowledgement numbers too.

Riley: Thanks Avery, that helps a lot.

SAM ORTIZ  10:06
Good, let's leave it there for today.
`;

/** Earlier notes that name Morgan Hale with a role, so the register knows it. */
export const NOTES_MD = `# Kickoff notes

Attendees: Morgan Hale (Data Lead), Sam Ortiz

## Discussion

The team reviewed the intake scope.
`;

export const VTT_WITH_ROLE = `WEBVTT

00:00:01.000 --> 00:00:05.000
<v Morgan Hale>We agreed duplicate member records are rejected and the first record is kept.</v>

00:00:06.000 --> 00:00:09.000
<v Sam Ortiz>Thanks Morgan, I'll update the tracker.</v>
`;

export const PASSWORD = 'demo-password-for-tests';

export interface Harness {
  ctx: CoreCtx; base: string; dir: string; jars: Record<string, string>;
  seen: CompleteRequest<unknown>[];
  setProvider(id: Provider['id'] | undefined, reply?: unknown): void;
  call(method: string, path: string, opts?: { as?: string; body?: unknown }): Promise<{ status: number; json: any }>;
  upload(key: string, name: string, content: string, as?: string): Promise<{ status: number; json: any }>;
  close(): Promise<void>;
}

export async function startHarness(prefix: string, areas: string[] = ['intake', 'decisions']): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), `forge-${prefix}-`));
  process.env.FORGE_DEMO_PASSWORD = PASSWORD;
  const made = await createApp({ dataDir: dir, areas, providers: false, quiet: true });
  const ctx = made.ctx;
  const seen: CompleteRequest<unknown>[] = [];
  let reply: unknown = { proposals: [] };
  const stub = (id: Provider['id']): Provider => ({
    id,
    status: async () => ({ id, label: 'Stub', configured: true, active: true } as never),
    async complete<T>(req: CompleteRequest<T>) {
      seen.push(req as CompleteRequest<unknown>);
      return { output: req.schema.parse(reply), mode: id === 'mock' ? 'replay' as const : 'live' as const, provider: id, model: 'stub-model', inputTokens: 1, outputTokens: 1, cachedTokens: 0, durationMs: 1 };
    },
  } as Provider);
  const server: Server = made.app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => server.once('listening', () => r()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const jars: Record<string, string> = {};
  const call = async (method: string, path: string, opts: { as?: string; body?: unknown } = {}) => {
    const headers: Record<string, string> = { Origin: base };
    if (opts.as) headers.Cookie = jars[opts.as];
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(base + path, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : undefined };
  };
  for (const u of ['admin', 'author', 'reviewer', 'viewer']) {
    const res = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: PASSWORD }) });
    jars[u] = (res.headers.get('set-cookie') ?? '').split(';')[0];
  }
  return {
    ctx, base, dir, jars, seen, call,
    setProvider(id, r) { if (r !== undefined) reply = r; ctx.providers = id ? { active: () => stub(id), statuses: async () => [], record: () => undefined } as ProviderHub : undefined; },
    async upload(key, name, content, as = 'author') {
      const fd = new FormData();
      fd.append('file', new Blob([content]), name);
      const res = await fetch(`${base}/api/projects/${key}/docs`, { method: 'POST', body: fd, headers: { Origin: base, Cookie: jars[as] } });
      return { status: res.status, json: await res.json() };
    },
    async close() {
      delete process.env.FORGE_DEMO_PASSWORD;
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      made.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

/** A project with the questions and requirements the synthetic meetings talk about. */
export async function seedProject(h: Harness, name = 'Decision trail test'): Promise<{ key: string; id: string }> {
  const p = await h.call('POST', '/api/projects', { as: 'admin', body: { name } });
  const key = p.json.key as string;
  const node = (body: unknown) => h.call('POST', `/api/projects/${key}/nodes`, { as: 'admin', body });
  const req = (s: string, actor?: string) => node({ kind: 'requirement', title: s, data: { statement: s, type: 'functional', priority: 'must', ...(actor ? { actor } : {}) } });
  await req('The system shall return an acknowledgement file within 2 hours of receipt of the inbound eligibility file.', 'Integration Platform Lead');
  await req('The system shall validate the termination date format of each member record in the eligibility file.', 'Enrollment Operations Manager');
  await req('The system shall encrypt every outbound file with the agreed key.');
  const q = (question: string, addressedTo: string) => node({ kind: 'question', title: question, data: { question, addressedTo, why: 'The design depends on it.', blocking: true } });
  await q('How soon must the acknowledgement file be returned after an inbound eligibility file is received?', 'Integration Platform Lead');
  await q('What should happen to duplicate member records in the same eligibility file?', 'Enrollment Operations Manager');
  await q('Which encryption standard applies to the SFTP transfer?', 'Security Officer');
  return { key, id: p.json.id as string };
}

/**
 * Every readable text value in every table of the database, for a leak check. Encrypted values, hashes and keys
 * (one long run with no spaces) are left out: random bytes are not text and could spell a short name by chance.
 */
export function dumpDatabase(ctx: CoreCtx): string {
  const tables = (ctx.db.prepare("select name from sqlite_master where type = 'table'").all() as { name: string }[]).map((t) => t.name);
  const out: string[] = [];
  for (const t of tables) {
    for (const row of ctx.db.prepare(`select * from "${t}"`).all() as Record<string, unknown>[]) {
      for (const v of Object.values(row)) if (typeof v === 'string' && !/^\S{20,}$/.test(v)) out.push(`${t}: ${v}`);
    }
  }
  return out.join('\n');
}

/** The name forms found in a text, matched as whole words. */
export function leaks(text: string): string[] {
  return NAME_FORMS.filter((n) => new RegExp(`(?<![A-Za-z])${n}(?![A-Za-z])`).test(text));
}
