// FORGE_WEB_DIST: a private server can serve a test build of the web app; nothing changes when it is not set.
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp, inlineScriptHashes, ROOT_DIR, webDistDir } from './app.ts';

const DEFAULT = join(ROOT_DIR, 'web', 'dist');
let dir: string; let before: string | undefined;
beforeEach(() => { before = process.env.FORGE_WEB_DIST; delete process.env.FORGE_WEB_DIST; dir = mkdtempSync(join(tmpdir(), 'forge-webdist-')); });
afterEach(() => { if (before === undefined) delete process.env.FORGE_WEB_DIST; else process.env.FORGE_WEB_DIST = before; rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

it('uses web/dist unless the variable names a folder with an index.html', () => {
  const said: string[] = [];
  expect(webDistDir((l) => said.push(l))).toBe(DEFAULT);
  expect(said).toEqual([]);
  process.env.FORGE_WEB_DIST = dir;
  expect(webDistDir((l) => said.push(l))).toBe(DEFAULT);
  expect(said[0]).toContain('has no index.html');
  writeFileSync(join(dir, 'index.html'), '<html></html>');
  expect(webDistDir()).toBe(dir);
});

it('serves that folder, with its own inline script allowed', async () => {
  const html = '<html><script>window.testBuild = 1;</script></html>';
  writeFileSync(join(dir, 'index.html'), html);
  process.env.FORGE_WEB_DIST = dir;
  const made = await createApp({ dataDir: join(dir, 'data'), areas: [], providers: false, quiet: true });
  const server = made.app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => server.once('listening', () => r()));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    expect(await res.text()).toBe(html);
    expect(res.headers.get('content-security-policy')).toContain(inlineScriptHashes(html)[0]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    made.close();
  }
});
