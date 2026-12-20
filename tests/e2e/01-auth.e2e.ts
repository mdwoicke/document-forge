// Sign-in and role gating.
import { test, expect } from '@playwright/test';
import { E2E, stateFile } from './helpers.ts';

test('sign in: a wrong password is refused in plain words, the right one opens the projects', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/#\/login/);
  await page.locator('#u').fill('viewer');
  await page.locator('#pw').fill('not-the-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toContainText(/password/i);
  await page.locator('#pw').fill(E2E.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/#\/projects/);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});

test.describe('a viewer', () => {
  test.use({ storageState: stateFile('viewer') });
  test('cannot load the sample or open admin settings, and is told why', async ({ page }) => {
    await page.goto('/#/projects');
    const load = page.getByRole('button', { name: 'Load the sample project' }).first();
    await expect(load).toBeDisabled();
    await expect(load).toHaveAttribute('aria-describedby', /.+/);
    await page.goto('/#/settings/users');
    await expect(page.getByText('Users and roles is for admins')).toBeVisible();
    await page.goto('/#/settings/provider');
    await expect(page.getByText(/is for admins/)).toBeVisible();
  });
});

test.describe('an admin', () => {
  test.use({ storageState: stateFile('admin') });
  test('sees the users and the provider settings', async ({ page }) => {
    await page.goto('/#/settings/users');
    await expect(page.getByRole('table')).toContainText('reviewer');
    await page.goto('/#/settings/provider');
    // The Claude transport offers the signed-in command as the default and the API key as the alternative.
    await expect(page.getByText('Signed-in claude command (default)')).toBeVisible();
    await expect(page.getByText('API key', { exact: true })).toBeVisible();
  });
});
