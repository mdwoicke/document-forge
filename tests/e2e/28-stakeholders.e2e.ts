// Plan > Stakeholders on the sample: an author names people for roles nobody is named for, marks one as asked and links
// one, all kept over a reload; a viewer and a reviewer can only read; the audit log and the copied request hold no name;
// the CSV comes after its warning. A name already in the register stays typed, and Change is in view at 1024 wide.
// Every typed name is invented, and everything is cleared at the end.
// Relies on the sample project built by the earlier e2e files, so it only runs after 02-pipeline.
import { readFileSync } from 'node:fs';
import { test, expect, type Browser, type Page } from '@playwright/test';
import { api, getJson, KEY, postJson, stateFile } from './helpers.ts';
import type { Role } from './global-setup.ts';
import type { Stakeholder, StakeholderRegister } from '../../shared/types.ts';
import type { StakeholderChange } from '../../shared/stakeholder-edit.ts';

test.describe.configure({ mode: 'serial' });

const NAME = 'Perrin Vosslake'; const ORG = 'Lockerline Couriers'; const RENAMED = 'Perrin Vossbrook';
const EDITS = `/api/projects/${KEY}/stakeholders/edits`;
const register = async () => getJson<StakeholderRegister>(await api('viewer'), `/api/projects/${KEY}/stakeholders`);
const change = async (...changes: StakeholderChange[]) => postJson<StakeholderRegister>(await api('author'), EDITS, { changes });
const records = (r: StakeholderRegister) => [...new Set([
  ...r.stakeholders.flatMap((s) => [s.edit?.recordId, s.edit?.asked?.recordId, s.edit?.correction?.recordId, s.edit?.agrees?.recordId, s.edit?.linkBroken?.recordId]),
  ...(r.hidden ?? []).map((h) => h.recordId),
].filter((x): x is string => !!x))];
const shape = (r: StakeholderRegister) => r.stakeholders.map((s) => [s.nameStatus, s.name ?? '', s.role ?? '', s.ties.length]);

async function openTab(browser: Browser, role: Role, width = 1440): Promise<Page> {
  const context = await browser.newContext({ storageState: stateFile(role), permissions: ['clipboard-read', 'clipboard-write'], viewport: { width, height: 1000 } });
  const page = await context.newPage();
  await page.goto(`/#/p/${KEY}/plan?tab=update`);
  await expect(page.getByTestId('sh-register')).toBeVisible();
  return page;
}
const gapRow = (page: Page, role: string) => page.getByTestId('sh-gap-row').filter({ has: page.getByText(role, { exact: true }) });
const regRow = (page: Page, text: string) => page.getByTestId('sh-register').locator('tbody tr').filter({ hasText: text });

let before: StakeholderRegister;
let roles: string[];

test.beforeAll(async () => {
  before = await register();
  expect(records(before), 'the sample starts with nothing recorded').toEqual([]);
  roles = before.stakeholders.filter((s: Stakeholder) => s.nameStatus !== 'named' && s.role).map((s) => s.role!);
  expect(roles.length, 'unnamed roles in the sample').toBeGreaterThanOrEqual(4);
});
test.afterAll(async () => {
  const left = records(await register());
  if (left.length) await change(...left.map((recordId) => ({ op: 'remove' as const, recordId })));
});

test('an author fills in a name and marks a role as asked in one save, and both are there after a reload', async ({ browser }) => {
  const page = await openTab(browser, 'author');
  await expect(page.getByTestId('sh-gap-row')).toHaveCount(before.gaps!.unnamed);
  const save = page.getByTestId('sh-save');
  await expect(save).toBeDisabled();
  const name = gapRow(page, roles[0]).getByLabel(`Name for ${roles[0]}`);
  await name.fill('someone@example.test');
  await save.click();
  await expect(gapRow(page, roles[0]).getByRole('alert')).toContainText('Email addresses');
  await expect(name).toBeFocused();
  expect(records(await register())).toEqual([]);
  await name.fill(NAME);
  await gapRow(page, roles[0]).getByLabel(/^Organisation or team/).fill(ORG);
  await gapRow(page, roles[1]).getByLabel(/^Asked, no name yet/).check();
  await expect(save).toHaveText('Save 2 changes');
  await save.focus(); await page.keyboard.press('Enter');
  await expect(page.getByTestId('sh-said')).toHaveText('Saved: 1 name recorded, 1 role marked as asked.');
  await expect(page.getByTestId('sh-said')).toBeFocused();
  await page.reload();
  await expect(regRow(page, NAME).getByTestId('sh-tag')).toHaveText('Typed here');
  await expect(gapRow(page, roles[0])).toHaveCount(0);
  await expect(gapRow(page, roles[1])).toContainText(/Asked on \d+ \w+ \d{4}/);
  await page.locator('#sh-q').fill(NAME.toLowerCase());
  await expect(page.getByTestId('sh-register').locator('tbody tr')).toHaveCount(1);
  expect(page.url()).not.toContain('Perrin');
  await page.context().close();
});

test('a role linked to a person already in the register says whose role it is, and a typed name can be changed from the keyboard', async ({ browser }) => {
  const person = before.stakeholders.find((s) => s.nameStatus === 'named' && s.role
    && before.stakeholders.filter((o) => o.nameStatus === 'named' && o.role === s.role).length === 1)!;
  await change({ op: 'link', role: roles[2], toRole: person.role! });
  const page = await openTab(browser, 'author');
  await expect(page.getByTestId('sh-tag').filter({ hasText: `Same person as ${person.role}` })).toHaveCount(1);
  const button = page.getByRole('button', { name: `Change ${NAME}` });
  await button.focus(); await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Name', { exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(button).toBeFocused();
  await page.keyboard.press('Enter');
  await dialog.getByLabel('Name', { exact: true }).fill(RENAMED);
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: `Change ${RENAMED}` })).toBeFocused();
  await page.context().close();
});

test('a name already in the register is saved as typed, with Enter, and is still there after a look at another tab', async ({ browser }) => {
  const person = before.stakeholders.find((s) => s.nameStatus === 'named' && s.name && s.role)!;
  const role = roles[3];
  const page = await openTab(browser, 'author');
  const name = () => gapRow(page, role).getByLabel(`Name for ${role}`);
  await name().fill('Perrin');
  await expect(gapRow(page, role).getByTestId('sh-upload-note')).toHaveText('This form of name will not be removed from later uploads.');
  await name().fill(person.name!);
  await expect(gapRow(page, role).getByTestId('sh-upload-note')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Sprints' }).click();
  await expect(page.getByTestId('sh-register')).toHaveCount(0);
  await page.getByRole('button', { name: /^More/ }).click();
  await page.getByRole('menuitem', { name: 'Stakeholders' }).click();
  await expect(name()).toHaveValue(person.name!);
  await expect(page.getByTestId('sh-save')).toHaveText('Save 1 change');
  expect(page.url()).not.toContain(encodeURIComponent(person.name!));
  await name().focus(); await page.keyboard.press('Enter');
  await expect(page.getByTestId('sh-said')).toHaveText('Saved: 1 name recorded.');
  const row = (await register()).stakeholders.find((s) => s.role === role)!;
  expect([row.name, row.nameSource, row.edit?.linkedToRole]).toEqual([person.name, 'typed', undefined]);
  await change({ op: 'remove', recordId: row.edit!.recordId! });
  await page.context().close();
});

test('every Change button is in view at 1024 and 1440 wide, with the source panel open and folded', async ({ browser }) => {
  for (const width of [1024, 1440]) {
    const page = await openTab(browser, 'author', width);
    const look = () => page.getByTestId('sh-register').locator('.table-wrap').evaluate((wrap) => {
      const area = wrap.getBoundingClientRect();
      const buttons = [...wrap.querySelectorAll('[data-testid=sh-edit]')].map((b) => b.getBoundingClientRect());
      return { some: buttons.length > 0, sideways: wrap.scrollWidth - wrap.clientWidth, moved: wrap.scrollLeft, cut: buttons.filter((b) => b.left < area.left || b.right > Math.min(area.right, window.innerWidth)).length };
    });
    const fits = { some: true, sideways: 0, moved: 0, cut: 0 };
    expect(await look(), `${width}, as opened`).toEqual(fits);
    const folded = page.locator('aside.source.folded');
    const was = await folded.count();
    await page.keyboard.press(']');
    await expect(folded).toHaveCount(was ? 0 : 1);
    await expect.poll(look, { message: `${width}, source ${was ? 'open' : 'folded'}` }).toEqual(fits);
    await page.locator('.sh-register .sh-ties').evaluateAll((all) => all.forEach((d) => { (d as HTMLDetailsElement).open = true; }));
    expect((await look()).cut, `${width}, with every list open`).toBe(0);
    await page.context().close();
  }
});

test('a viewer and a reviewer read the register, see why they cannot change it, and the server refuses them', async ({ browser }) => {
  for (const role of ['viewer', 'reviewer'] as const) {
    const page = await openTab(browser, role);
    await expect(page.getByTestId('sh-why')).toContainText(`Your role is ${role}. Only an author or an admin can change this.`);
    await expect(page.getByTestId('sh-gaps').locator('input')).toHaveCount(0);
    await expect(page.getByTestId('sh-save')).toHaveCount(0);
    await expect(regRow(page, RENAMED)).toHaveCount(1);
    await expect(page.getByTestId('sh-edit').first()).toBeDisabled();
    await expect(page.locator('[data-testid=sh-edit]:enabled')).toHaveCount(0);
    const post = await (await api(role)).post(EDITS, { data: { changes: [{ op: 'asked', role: roles[0] }] } });
    expect(post.status(), role).toBe(403);
    await page.context().close();
  }
});

test('the copied request holds roles and counts and no name, and the audit log holds no typed value', async ({ browser }) => {
  const page = await openTab(browser, 'viewer');
  await page.getByTestId('sh-copy-request').click();
  await expect(page.getByTestId('sh-said')).toContainText('roles and counts, no names');
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toContain(`- ${roles[1]}`);
  for (const s of (await register()).stakeholders) if (s.name) expect(text).not.toContain(s.name);
  const audit = await getJson<{ action: string; detail?: string }[]>(await api('admin'), `/api/audit?project=${KEY}&action=stakeholders.edit`);
  const edits = audit.filter((a) => a.action === 'stakeholders.edit');
  expect(edits.length).toBeGreaterThanOrEqual(3);
  for (const no of ['Perrin', 'Voss', 'Lockerline', roles[0], roles[1]]) expect(JSON.stringify(edits)).not.toContain(no);
  await page.context().close();
});

test('the download warns first, and the file holds the typed name', async ({ browser }) => {
  const page = await openTab(browser, 'viewer');
  await page.getByTestId('sh-csv').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('This file holds real names.');
  const download = page.waitForEvent('download');
  await dialog.getByTestId('sh-download').click();
  const file = await download;
  expect(file.suggestedFilename()).toBe(`${KEY}-stakeholders.csv`);
  const csv = readFileSync(await file.path(), 'utf8');
  expect(csv).toContain(RENAMED);
  expect(csv).toContain('Typed here');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('sh-csv')).toBeFocused();
  await page.context().close();
});

test('a role can be left out and restored, and clearing everything gives the register back as it was', async ({ browser }) => {
  const page = await openTab(browser, 'author');
  const role = roles[roles.length - 1];
  await page.getByRole('button', { name: `Change ${role}`, exact: true }).click();
  await page.getByTestId('sh-do-hide').click();
  await expect(page.getByTestId('sh-said')).toHaveText('Saved: 1 entry left out of the register.');
  await expect(gapRow(page, role)).toHaveCount(0);
  await page.getByTestId('sh-left-out').locator('summary').click();
  await page.getByRole('button', { name: `Restore ${role}` }).click();
  await expect(gapRow(page, role)).toHaveCount(1);
  await page.getByRole('button', { name: `Change ${RENAMED}` }).click();
  await page.getByTestId('sh-do-clear').click();
  await expect(gapRow(page, roles[0])).toHaveCount(1);
  await page.context().close();
  await change(...records(await register()).map((recordId) => ({ op: 'remove' as const, recordId })));
  expect(shape(await register())).toEqual(shape(before));
});
