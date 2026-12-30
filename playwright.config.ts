// End-to-end suite: the built web app against the real server, with the provider set to mock (no model
// is called) and a fresh data folder per run. `npm run e2e` (it points at tests/e2e/playwright.config.ts,
// which re-exports this file). Build the web app first: `cd web; npm run build`.
import { defineConfig } from '@playwright/test';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
/** A port from the environment, so several people can run the suite at once; the default when it is not set. */
const portFrom = (name: string, fallback: number) => Number(process.env[name]) || fallback;
export const E2E = {
  port: portFrom('FORGE_E2E_PORT', 4878),
  jiraPort: portFrom('FORGE_E2E_JIRA_PORT', 4877),
  password: 'e2e-demo-password',
  sampleKey: 'HEFI',
  root: ROOT,
};
// One data folder per run, shared by the main process and the workers it starts.
process.env.FORGE_E2E_DATA ??= mkdtempSync(join(tmpdir(), 'forge-e2e-'));

/** Playwright's own Chromium when it is installed, else the newest headless shell already on this machine (nothing is downloaded). */
function chromiumPath(): string | undefined {
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH || join(process.env.LOCALAPPDATA ?? join(process.env.HOME ?? '', '.cache'), 'ms-playwright');
  if (!existsSync(root)) return undefined;
  const want = readdirSync(root).filter((d) => d.startsWith('chromium_headless_shell-')).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  for (const d of want) {
    for (const exe of [join(root, d, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe'), join(root, d, 'chrome-linux', 'headless_shell'), join(root, d, 'chrome-headless-shell-linux64', 'chrome-headless-shell')]) {
      if (existsSync(exe)) return exe;
    }
  }
  return undefined;
}
const node = 'node --experimental-strip-types --experimental-sqlite --disable-warning=ExperimentalWarning';

export default defineConfig({
  testDir: join(ROOT, 'tests', 'e2e'),
  testMatch: /.*\.e2e\.ts$/,
  outputDir: join(process.env.FORGE_E2E_DATA, 'results'),
  globalSetup: join(ROOT, 'tests', 'e2e', 'global-setup.ts'),
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${E2E.port}`,
    viewport: { width: 1440, height: 900 },
    trace: 'off',
    screenshot: 'off',
    video: 'off',
    acceptDownloads: true,
    launchOptions: { executablePath: process.env.FORGE_E2E_CHROMIUM || chromiumPath() },
  },
  webServer: [
    {
      command: `${node} server/src/index.ts --data "${join(process.env.FORGE_E2E_DATA, 'data')}"`,
      cwd: ROOT,
      url: `http://localhost:${E2E.port}/api/system`,
      timeout: 180_000,
      reuseExistingServer: false,
      stdout: 'ignore',
      stderr: 'pipe',
      env: { FORGE_PORT: String(E2E.port), FORGE_DEMO_PASSWORD: E2E.password, ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', ...(process.env.FORGE_WEB_DIST ? { FORGE_WEB_DIST: process.env.FORGE_WEB_DIST } : {}) },
    },
    {
      command: `${node} server/src/jira/fake-server.ts --port ${E2E.jiraPort} --project ${E2E.sampleKey}`,
      cwd: ROOT,
      port: E2E.jiraPort,
      timeout: 60_000,
      reuseExistingServer: false,
      stdout: 'ignore',
      stderr: 'pipe',
    },
  ],
});
