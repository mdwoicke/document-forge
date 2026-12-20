import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { Ctx } from '../context.ts';
import { makeProviderHub } from './index.ts';
import { providerRoutes } from './routes.ts';
import type { Provider } from './types.ts';
import { fakeCtx, type FakeCtx } from './test-helpers.ts';

const stubClaude: Provider = {
  id: 'claude',
  async status() { return { id: 'claude', label: 'Claude (stub)', configured: false, detail: 'stub', active: false }; },
  async complete() { throw new Error('not used'); },
};

let server: Server | undefined;
afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

async function start(role: 'admin' | 'viewer') {
  const ctx = fakeCtx({ secrets: { openai_api_key: 'sk-secret-value' } }) as FakeCtx;
  const user = { id: 'u1', username: 'pat', displayName: 'Pat Example', role, createdAt: '' };
  Object.assign(ctx, {
    requireRole: (...roles: string[]) => (_req: unknown, res: express.Response, next: () => void) =>
      roles.length && !roles.includes(role) ? res.status(403).json({ error: { code: 'forbidden', message: 'Admins only.' } }) : next(),
    user: () => user,
    fail: (res: express.Response, code: string, message: string, detail?: unknown) => res.status(code === 'invalid' ? 400 : 500).json({ error: { code, message, detail } }),
    h: (fn: express.RequestHandler) => (req: express.Request, res: express.Response, next: express.NextFunction) => Promise.resolve(fn(req, res, next)).catch(next),
  } satisfies Partial<Ctx>);
  const hub = makeProviderHub(ctx, { providers: { claude: stubClaude }, skipSampleImport: true });
  const app = express();
  app.use(express.json());
  providerRoutes(app, ctx, hub);
  await new Promise<void>((r) => { server = app.listen(0, '127.0.0.1', () => r()); });
  const base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  return { ctx, base };
}

describe('provider settings routes', () => {
  it('GET returns the active id, statuses and settings, with secrets only as presence flags', async () => {
    const { base } = await start('viewer');
    const res = await fetch(`${base}/api/settings/provider`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.active).toBe('mock');
    expect(body.statuses.map((s: { id: string }) => s.id)).toEqual(['claude', 'openai-compatible', 'mock']);
    expect(body.settings.claude).toMatchObject({ transport: 'cli', model: 'claude-opus-5-5', cliModel: 'opus' });
    expect(body.secrets).toEqual({ anthropic_api_key: false, openai_api_key: true });
    expect(JSON.stringify(body)).not.toContain('sk-secret-value');
  });

  it('PUT saves valid settings as admin and audits the change', async () => {
    const { base, ctx } = await start('admin');
    const res = await fetch(`${base}/api/settings/provider`, {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ active: 'openai-compatible', openai: { baseUrl: 'https://llm.example.test/v1/', model: 'gpt-test', azure: false } }),
    });
    expect(res.status).toBe(200);
    expect(ctx.settings.get('provider.active')).toBe('openai-compatible');
    expect(ctx.settings.get('provider.openai.baseUrl')).toBe('https://llm.example.test/v1');
    expect((await res.json()).active).toBe('openai-compatible');
    expect((ctx.repo as unknown as { audits: { action: string }[] }).audits[0].action).toBe('settings.provider');
  });

  it('PUT rejects unknown keys, secrets and unsafe values', async () => {
    const { base, ctx } = await start('admin');
    for (const body of [{ openai: { apiKey: 'sk-x' } }, { active: 'other' }, { claude: { cliModel: 'opus && del' } }, { openai: { baseUrl: 'ftp://x' } }]) {
      const res = await fetch(`${base}/api/settings/provider`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      expect(res.status).toBe(400);
      expect((await res.json()).error.message).toMatch(/were not saved/);
    }
    expect(ctx.settings.size).toBe(0);
  });

  it('PUT is admin only', async () => {
    const { base } = await start('viewer');
    const res = await fetch(`${base}/api/settings/provider`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"active":"mock"}' });
    expect(res.status).toBe(403);
  });
});
