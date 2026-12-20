// Shared helpers for the e2e specs: a signed-in API context per role and a few page waits.
import { expect, request, type APIRequestContext, type Page } from '@playwright/test';
import { E2E } from '../../playwright.config.ts';
import { stateFile, type Role } from './global-setup.ts';

export { E2E, stateFile };
export const KEY = E2E.sampleKey;
export const baseURL = `http://localhost:${E2E.port}`;

export async function api(role: Role = 'admin'): Promise<APIRequestContext> {
  return request.newContext({ baseURL, storageState: stateFile(role) });
}

export async function getJson<T = any>(ctx: APIRequestContext, path: string): Promise<T> {
  const r = await ctx.get(path);
  expect(r.ok(), `${path}: ${r.status()} ${await r.text()}`).toBeTruthy();
  return r.json() as Promise<T>;
}

export async function postJson<T = any>(ctx: APIRequestContext, path: string, data: unknown = {}): Promise<T> {
  const r = await ctx.post(path, { data });
  expect(r.ok(), `${path}: ${r.status()} ${await r.text()}`).toBeTruthy();
  return r.json() as Promise<T>;
}

/** Open a project screen and wait for its heading. */
export async function openScreen(page: Page, screen: string) {
  await page.goto(`/#/p/${KEY}/${screen}`);
  await expect(page.locator('main h1, .work h1').first()).toBeVisible();
}

/** The approve button of the stage gate in the footer. */
export const gateApprove = (page: Page) => page.locator('.gate .acts').getByRole('button', { name: /approve|confirm/i });

/** Stage state from the API. */
export async function stageState(ctx: APIRequestContext, stage: string): Promise<string> {
  const st = await getJson<{ stage: string; state: string }[]>(ctx, `/api/projects/${KEY}/stages`);
  return st.find((s) => s.stage === stage)?.state ?? 'missing';
}
