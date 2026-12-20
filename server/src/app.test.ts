import { test, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { createApp, mountAreas, parseCookies, ROOT_DIR } from './app.ts';
import type { Ctx } from './context.ts';

const dirs: string[] = [];
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

test('mountAreas mounts good areas and logs and skips broken ones', async () => {
  const dir = tmp('forge-areas-');
  writeFileSync(join(dir, 'good.mjs'), "export function register(app) { app.get('/api/good', (_q, r) => r.json({ ok: true })); }");
  writeFileSync(join(dir, 'syntax.mjs'), 'export function register( {');
  writeFileSync(join(dir, 'throws.mjs'), "export function register() { throw new Error('boom'); }");
  writeFileSync(join(dir, 'noexport.mjs'), 'export const x = 1;');
  const app = express();
  const lines: string[] = [];
  const out = await mountAreas(app, {} as Ctx, pathToFileURL(dir + '/'), ['good', 'syntax', 'throws', 'noexport', 'absent'], (l) => lines.push(l), '.mjs');
  expect(out.map((a) => [a.name, a.state])).toEqual([['good', 'mounted'], ['syntax', 'failed'], ['throws', 'failed'], ['noexport', 'failed'], ['absent', 'missing']]);
  expect(lines).toHaveLength(3);
  expect(lines.every((l) => l.startsWith('[areas] routes/'))).toBe(true);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => server.once('listening', () => r()));
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/good`);
  expect(await res.json()).toEqual({ ok: true });
  await new Promise<void>((r) => server.close(() => r()));
});

test('parseCookies', () => {
  expect(parseCookies('a=1; forge_sid=abc%3D; empty=')).toEqual({ a: '1', forge_sid: 'abc=', empty: '' });
  expect(parseCookies(undefined)).toEqual({});
});

test('createApp: data dir files, ctx helpers, event bus, SPA or build notice, close', async () => {
  const dir = tmp('forge-app-');
  process.env.FORGE_DEMO_PASSWORD = 'app-test-password';
  const { app, ctx, close } = await createApp({ dataDir: join(dir, 'data'), areas: [], providers: false, quiet: true });
  delete process.env.FORGE_DEMO_PASSWORD;
  try {
    expect(existsSync(join(dir, 'data', 'forge.db'))).toBe(true);
    expect(existsSync(join(dir, 'data', 'secret.key'))).toBe(true);
    expect(existsSync(join(dir, 'data', 'first-run-credentials.txt'))).toBe(true);
    expect(ctx.firstRun?.accounts).toHaveLength(4);
    expect(ctx.rootDir).toBe(ROOT_DIR);

    const got: unknown[] = [];
    const off = ctx.on('graph.changed', (p) => got.push(p));
    ctx.emit('graph.changed', { n: 1 });
    off();
    ctx.emit('graph.changed', { n: 2 });
    expect(got).toEqual([{ n: 1 }]);

    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((r) => server.once('listening', () => r()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // ctx.h turns thrown coded errors into ApiErrors and anything else into a 500 (tested on a bare router).
    const app2 = express();
    app2.get('/coded', ctx.h(() => { throw Object.assign(new Error('That is not allowed here.'), { code: 'conflict' }); }));
    app2.get('/boom', ctx.h(async () => { throw new Error('internal detail that must not leak'); }));
    const s2 = app2.listen(0, '127.0.0.1');
    await new Promise<void>((r) => s2.once('listening', () => r()));
    const b2 = `http://127.0.0.1:${(s2.address() as AddressInfo).port}`;
    const coded = await fetch(b2 + '/coded');
    expect(coded.status).toBe(409);
    expect((await coded.json()).error).toEqual({ code: 'conflict', message: 'That is not allowed here.' });
    const origError = console.error;
    console.error = () => {};
    const boom = await fetch(b2 + '/boom');
    console.error = origError;
    expect(boom.status).toBe(500);
    expect(await boom.text()).not.toContain('must not leak');

    const page = await fetch(base + '/some/client/route');
    expect(page.status).toBe(200);
    const html = await page.text();
    if (existsSync(join(ROOT_DIR, 'web', 'dist', 'index.html'))) expect(html).toMatch(/<html/i);
    else expect(html).toContain('npm run build');
    const api404 = await fetch(base + '/api/nothing/here');
    expect(api404.status).toBe(404);
    expect((await api404.json()).error.code).toBe('not-found');

    await new Promise<void>((r) => server.close(() => r()));
    await new Promise<void>((r) => s2.close(() => r()));
  } finally {
    close();
  }
  // A second start on the same data dir does not create accounts again.
  const again = await createApp({ dataDir: join(dir, 'data'), areas: [], providers: false, quiet: true });
  expect(again.ctx.firstRun).toBeUndefined();
  again.close();
});
