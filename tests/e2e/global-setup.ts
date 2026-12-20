// Before any spec: the provider is set to mock (no model is called), the Jira site points at the bundled
// fake Jira, and each role signs in once so specs start from a saved session (the login limiter would
// lock a username that signs in over and over).
import { request, type FullConfig } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { E2E } from '../../playwright.config.ts';

export const ROLES = ['admin', 'author', 'reviewer', 'viewer'] as const;
export type Role = (typeof ROLES)[number];
export const stateFile = (role: Role) => join(process.env.FORGE_E2E_DATA!, 'auth', `${role}.json`);

export default async function globalSetup(_config: FullConfig) {
  const baseURL = `http://localhost:${E2E.port}`;
  mkdirSync(join(process.env.FORGE_E2E_DATA!, 'auth'), { recursive: true });
  for (const role of ROLES) {
    const ctx = await request.newContext({ baseURL });
    const r = await ctx.post('/api/auth/login', { data: { username: role, password: E2E.password } });
    if (!r.ok()) throw new Error(`${role} could not sign in: ${r.status()} ${await r.text()}`);
    if (role === 'admin') {
      const p = await ctx.put('/api/settings/provider', { data: { active: 'mock' } });
      if (!p.ok()) throw new Error(`The provider could not be set to mock: ${await p.text()}`);
      const s = await ctx.put('/api/jira/site', { data: { site: `http://127.0.0.1:${E2E.jiraPort}`, email: 'e2e@tidewater.example', token: 'fake-token' } });
      if (!s.ok()) throw new Error(`The Jira site could not be set: ${await s.text()}`);
    }
    await ctx.storageState({ path: stateFile(role) });
    await ctx.dispose();
  }
}
