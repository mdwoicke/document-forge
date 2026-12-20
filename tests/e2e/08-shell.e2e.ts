// The shell: command palette and keyboard, theme toggle, and accessibility by assertion (landmarks,
// labels, visible focus) without an axe dependency.
import { test, expect } from '@playwright/test';
import { KEY, openScreen, stateFile } from './helpers.ts';

test.use({ storageState: stateFile('viewer') });

test('the command palette opens with Ctrl+K and navigates', async ({ page }) => {
  await openScreen(page, 'intake');
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette).toBeVisible();
  await page.keyboard.type('Backlog');
  await expect(palette.getByRole('option').first()).toContainText(/Backlog/i);
  await page.keyboard.press('Enter');
  await expect(palette).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`#/p/${KEY}/backlog`));
  // ? lists the shortcuts.
  await page.locator('main').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Shift+?');
  await expect(page.getByRole('dialog', { name: /keyboard/i })).toBeVisible();
  await page.keyboard.press('Escape');
});

test('the theme toggle switches and remembers the theme', async ({ page }) => {
  await openScreen(page, 'design');
  const html = page.locator('html');
  const start = await html.getAttribute('data-theme');
  const other = start === 'dark' ? 'light' : 'dark';
  await page.getByRole('button', { name: `Switch to the ${other} theme` }).click();
  await expect(html).toHaveAttribute('data-theme', other);
  await page.reload();
  await expect(html).toHaveAttribute('data-theme', other);
  await page.getByRole('button', { name: `Switch to the ${start} theme` }).click();
  await expect(html).toHaveAttribute('data-theme', start!);
});

for (const screen of ['quality', 'backlog', 'documents', 'progress']) {
  test(`accessibility basics on ${screen}: landmarks, names and visible focus`, async ({ page }) => {
    await openScreen(page, screen);
    await expect(page.locator('main#main')).toHaveCount(1);
    await expect(page.getByRole('navigation').first()).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    const unnamed = await page.evaluate(() => {
      const visible = (el: Element) => { const r = (el as HTMLElement).getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden'; };
      const named = (el: Element) => {
        const h = el as HTMLElement;
        if (h.getAttribute('aria-label')?.trim() || h.getAttribute('title')?.trim()) return true;
        const by = h.getAttribute('aria-labelledby');
        if (by && by.split(' ').some((id) => document.getElementById(id)?.textContent?.trim())) return true;
        if ('labels' in h && (h as HTMLInputElement).labels?.length) return true;
        if (el.closest('label')) return true;
        return el.matches('button, a') && !!h.textContent?.trim();
      };
      return [...document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea')]
        .filter(visible).filter((el) => !named(el)).map((el) => el.outerHTML.slice(0, 120));
    });
    expect(unnamed).toEqual([]);
    // Tab moves focus onto something with a visible focus ring.
    await page.locator('body').press('Tab');
    await page.keyboard.press('Tab');
    const ring = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return 'nothing focused';
      const s = getComputedStyle(el);
      return (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || (s.boxShadow && s.boxShadow !== 'none') ? 'ok' : `no ring on ${el.outerHTML.slice(0, 80)}`;
    });
    expect(ring).toBe('ok');
  });
}
