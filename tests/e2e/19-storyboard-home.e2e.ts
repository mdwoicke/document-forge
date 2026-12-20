// Storyboard and role home: play the storyboard, step it by keyboard, download the PowerPoint slides, then open the
// role home, choose a role, see what waits on it, and land on home when the project is opened again. The chosen role
// lives in this test's own browser storage (each test gets a fresh context) and is removed at the end, so specs 01-18
// land where they always did on a rerun. Relies on the sample project built by the earlier e2e files.
import { test, expect } from '@playwright/test';
import { api, getJson, KEY, stateFile } from './helpers.ts';
import type { HomeRole, RoleHome, Storyboard } from '../../shared/storyboard.ts';

test.use({ storageState: stateFile('reviewer'), acceptDownloads: true });

test('step through the storyboard by keyboard and download the slides', async ({ page }) => {
  const ctx = await api('reviewer');
  const sb = await getJson<Storyboard>(ctx, `/api/projects/${KEY}/storyboard`);
  expect(sb.frames).toHaveLength(11);
  const total = sb.frames.length + 1;

  await page.goto(`/#/p/${KEY}/storyboard`);
  await expect(page.getByRole('heading', { name: 'What the agents do' })).toBeVisible();
  const counter = page.locator('.sb-counter b');
  await expect(counter).toHaveText(`1 of ${total}`);

  await page.locator('.sb-strip').focus();
  await page.keyboard.press('ArrowRight');
  await expect(counter).toHaveText(`2 of ${total}`);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(counter).toHaveText(`4 of ${total}`);
  const current = page.locator('.sb-frame.current');
  await expect(current).toContainText(sb.frames[2].title);
  await expect(current.getByRole('link', { name: /Open this stage/ })).toHaveAttribute('href', new RegExp(`/p/${KEY}/${sb.frames[2].stage}`));
  await page.keyboard.press('ArrowLeft');
  await expect(counter).toHaveText(`3 of ${total}`);
  await page.keyboard.press('End');
  await expect(counter).toHaveText(`${total} of ${total}`);

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Download slides (PowerPoint)' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe(`${KEY}-storyboard.pptx`);
  const file = await download.path();
  expect(file).toBeTruthy();
  const { readFileSync } = await import('node:fs');
  const bytes = readFileSync(file!);
  expect(bytes.subarray(0, 2).toString('latin1')).toBe('PK'); // a zip, as every .pptx is
  expect(bytes.length).toBeGreaterThan(5000);
});

test('choose a role, see what waits on it, and land on home next time', async ({ page }) => {
  const ctx = await api('reviewer');
  const me = await getJson<{ user: { id: string } }>(ctx, '/api/auth/me');
  const roleKey = `forge.home.role.${me.user.id}.${KEY}`;
  const roles = await getJson<HomeRole[]>(ctx, `/api/projects/${KEY}/home/roles`);
  expect(roles.length).toBeGreaterThan(0);
  const role = [...roles].sort((a, b) => b.waiting - a.waiting)[0];
  const home = await getJson<RoleHome>(ctx, `/api/projects/${KEY}/home?role=${encodeURIComponent(role.role)}`);

  try {
    // no role chosen yet: opening the project lands where it always did, not on home
    await page.goto(`/#/p/${KEY}`);
    await page.waitForURL(new RegExp(`#/p/${KEY}/(?!home)[a-z-]+`));

    await page.goto(`/#/p/${KEY}/home`);
    await expect(page.getByRole('heading', { name: 'What is your role on this project?' })).toBeVisible();
    await page.locator('.rh-chip').filter({ has: page.getByText(role.role, { exact: true }) }).click();
    await expect(page.getByRole('heading', { level: 1, name: role.role })).toBeVisible();

    await expect(page.locator('.rh-headline')).toHaveText(home.headline);
    await expect(page.getByRole('heading', { name: 'Waiting on you' })).toBeVisible();
    if (home.waiting.length) {
      const first = page.locator('.rh-wait li').first();
      await expect(first).toContainText(home.waiting[0].id);
      await expect(first.getByRole('link')).toBeVisible();
    } else {
      await expect(page.locator('.rh-headline')).toHaveText('Nothing waits on you right now.');
    }
    expect(await page.evaluate((k) => localStorage.getItem(k), roleKey)).toBe(role.role);

    // the role is remembered: opening the project again lands on home with the same role
    await page.goto(`/#/p/${KEY}`);
    await page.reload();
    await page.waitForURL(new RegExp(`#/p/${KEY}/home`));
    await expect(page.locator('.rh-headline')).toHaveText(home.headline);
  } finally {
    await page.evaluate((k) => localStorage.removeItem(k), roleKey).catch(() => undefined);
  }
});
