// Plan > Who waits on whom on the sample: nothing is compared before a baseline, an author saves one, a real change to the
// backlog moves a story others wait on, the alert says who waits and what it does to go-live, the message is copied, a
// reviewer acknowledges it, and it comes back when the same story moves again. Then the list, the waiting board and its drill by keyboard, the
// marks outside the page, and a viewer who can only read. Earlier files may change the backlog, so every item is picked
// from the API at run time and every figure is compared with the API, never with a constant.
// Relies on the sample project built by the earlier e2e files, so it only runs after 02-pipeline.
import { test, expect, type Browser, type Page } from '@playwright/test';
import { api, baseURL, getJson, KEY, postJson, stateFile } from './helpers.ts';
import type { Role } from './global-setup.ts';
import type { AlertSummary, MapItem, SlipAlert, WaitMap } from '../../shared/waitmap.ts';

test.describe.configure({ mode: 'serial' });

const BASE = `/api/projects/${KEY}/wait-map`;
const map = async () => getJson<WaitMap>(await api('viewer'), BASE);
const summary = async () => getJson<AlertSummary>(await api('viewer'), `${BASE}/alerts`);
const FIRST_VISIT = 'No baseline has been saved, so there is nothing to compare with yet.';

async function ready(page: Page) {
  await expect(page.getByTestId('wait-worked-out')).toContainText(/Worked out at \d\d:\d\d/);
}
async function open(browser: Browser, role: Role, path = `plan?tab=waits`, viewport = { width: 1440, height: 1000 }): Promise<Page> {
  const context = await browser.newContext({ storageState: stateFile(role), viewport });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL });
  const page = await context.newPage();
  await page.goto(`/#/p/${KEY}/${path}`);
  if (path.includes('tab=waits')) await ready(page);
  return page;
}

/** The story that moves, and two later ones of other epics it is made to wait on, one after the other. */
let moves: MapItem; let later: MapItem; let latest: MapItem;
let first: SlipAlert;
const key = () => `story-later:${moves.id}`;
const card = (page: Page) => page.locator(`[data-alert="${key()}"]`);
const edges: string[] = [];
async function waitOn(on: MapItem) {
  edges.push((await postJson<{ id: string }>(await api('author'), `/api/projects/${KEY}/edges`, { from: moves.id, to: on.id, type: 'depends-on' })).id);
}
const alert = async () => (await map()).alerts.find((a) => a.key === key());

// Put the backlog back for the files after this one. The baseline stays: there is nothing to delete it with.
test.afterAll(async () => {
  const author = await api('author');
  for (const id of edges) expect((await author.delete(`/api/projects/${KEY}/edges/${id}`)).ok()).toBe(true);
});

test('the first visit says there is nothing to compare with, and shows no all clear', async ({ browser }) => {
  const m = await map();
  expect(m.baseline).toBeUndefined();
  const stories = m.items.filter((i) => i.kind === 'story' && i.sprint);
  const counted = m.links.filter((l) => l.rule === 'depends-on');
  const waiters = (i: MapItem) => counted.filter((l) => l.on === i.id && stories.some((s) => s.id === l.waiting)).length;
  moves = stories.filter((i) => i.sprint! <= 4 && waiters(i) >= 2).sort((a, b) => waiters(b) - waiters(a))[0];
  const after = (sprint: number) => stories.filter((i) => i.group.epic !== moves.group.epic && i.sprint! > sprint).sort((a, b) => a.sprint! - b.sprint!)[0];
  later = after(moves.sprint! + 2); latest = after(later.sprint! + 3);
  expect([moves, later, latest].every(Boolean)).toBe(true);

  const page = await open(browser, 'author');
  await expect(page.getByRole('tab', { name: /^Who waits on whom/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('wait-baseline')).toContainText(FIRST_VISIT);
  await expect(page.getByTestId('wait-alert')).toHaveCount(0);
  await expect(page.getByTestId('wait-map')).not.toContainText(/all clear|nothing has moved/i);
  await expect(page.getByTestId('slip-badge')).toHaveCount(0);
  expect(await summary()).toEqual({ open: 0, acknowledged: 0, kinds: {} });
  await page.context().close();
});

test('an author saves the plan as the baseline; a reviewer cannot', async ({ browser }) => {
  expect((await (await api('reviewer')).post(`${BASE}/baselines`, { data: {} })).status()).toBe(403);
  const page = await open(browser, 'author');
  await page.getByRole('button', { name: 'Save the plan as the baseline' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox').fill('Plan agreed at the weekly review');
  await dialog.getByRole('button', { name: /^Save/ }).click();
  await expect(page.getByTestId('wait-baseline')).toContainText(/Compared with the plan saved on .* by an author/);
  await expect(page.getByTestId('wait-baseline')).toContainText('Plan agreed at the weekly review');
  expect((await map()).baseline?.savedRole).toBe('author');
  await page.context().close();
});

test('a story others wait on moves: the alert gives from, to, who waits and go-live, and the message is copied as sent', async ({ browser }) => {
  await waitOn(later);
  first = (await alert())!;
  expect(first).toBeTruthy();
  expect(first.waiting.length).toBeGreaterThanOrEqual(2);
  const page = await open(browser, 'author', `plan?tab=waits&item=${moves.id}`);
  const a = card(page);
  await expect(a).toBeVisible();
  for (const text of [first.what, first.from, first.to, first.next]) await expect(a).toContainText(text);
  await expect(a.getByTestId('wait-golive')).toContainText(first.goLive.line);
  for (const w of first.waiting.slice(0, 5)) await expect(a.getByTestId('wait-waiters')).toContainText(w.id);
  await a.getByRole('button', { name: /^Copy message/ }).click();
  await expect(page.getByText(/Message copied/).last()).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied.replace(/\r\n/g, '\n')).toBe(first.message.replace(/\r\n/g, '\n'));
  await page.context().close();
});

test('the rail, the tab and Role home show the count the server gives', async ({ browser }) => {
  const { open: n } = await summary();
  expect(n).toBeGreaterThan(0);
  const page = await open(browser, 'reviewer');
  await expect(page.getByTestId('slip-badge')).toContainText(String(n));
  await expect(page.getByRole('tab', { name: /^Who waits on whom/ })).toContainText(String(n));
  await page.goto(`/#/p/${KEY}/home`);
  await page.locator('.rh-chip').first().click(); // the notices show once a role is chosen
  await expect(page.getByTestId('slip-notice')).toContainText(`${n} ${n === 1 ? 'thing' : 'things'} that other work waits on`);
  await page.getByTestId('slip-notice').getByRole('link').click();
  await ready(page);
  await page.context().close();
});

test('a reviewer acknowledges it, and it comes back when the story moves again', async ({ browser }) => {
  const before = (await summary()).open;
  const page = await open(browser, 'reviewer', `plan?tab=waits&item=${moves.id}`);
  const acknowledge = async () => {
    await card(page).getByRole('button', { name: /^Acknowledge/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: /^Acknowledge/ }).click();
  };
  await acknowledge();
  await expect(page.getByTestId('wait-acknowledged')).toBeVisible();
  await expect(page.getByTestId('slip-badge')).toHaveCount(before > 1 ? 1 : 0);
  if (before > 1) await expect(page.getByTestId('slip-badge')).toContainText(String(before - 1));
  expect((await alert())?.ack?.role).toBe('reviewer');

  await waitOn(latest);
  const again = (await alert())!;
  expect(again.ack).toBeUndefined();
  expect(again.fingerprint).not.toBe(first.fingerprint);
  expect(again.ackedBefore?.role).toBe('reviewer');
  // what was read on the page is the old move: the server refuses it
  const stale = await (await api('reviewer')).post(`${BASE}/alerts/ack`, { data: { key: key(), fingerprint: first.fingerprint } });
  expect(stale.status()).toBe(409);
  await page.getByRole('button', { name: 'Reload', exact: true }).click();
  await expect(card(page).getByTestId('wait-acked-before')).toContainText(/Acknowledged by a reviewer .* It is open again/);
  await expect(card(page)).toContainText(again.to);
  await page.context().close();
});

test('an acknowledgement of something that moved while the page was open is refused, and the page shows the new move', async ({ browser }) => {
  const page = await open(browser, 'reviewer', `plan?tab=waits&item=${moves.id}`);
  const old = (await alert())!;
  // the page still shows the second move when the story goes back to where the first one left it
  expect((await (await api('author')).delete(`/api/projects/${KEY}/edges/${edges.pop()!}`)).ok()).toBe(true);
  expect((await alert())!.fingerprint).not.toBe(old.fingerprint);
  await card(page).getByRole('button', { name: /^Acknowledge/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^Acknowledge/ }).click();
  await expect(page.getByText(/changed after you opened the page.* Nothing was acknowledged/).last()).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('wait-acknowledged')).toBeVisible();
  await waitOn(latest);
  await page.context().close();
});

test('dates and status are read from Jira once stories are linked there, and the button is not offered before', async ({ browser }) => {
  const linked = (await map()).jira.linked; // 05-jira links the stories to the stand-in Jira
  const page = await open(browser, 'reviewer');
  const read = page.getByRole('button', { name: 'Read dates and status from Jira' });
  await expect(read).toHaveCount(linked ? 1 : 0);
  await expect(page.getByTestId('wait-jira')).toHaveCount(linked ? 1 : 0);
  if (linked) {
    const answer = page.waitForResponse((r) => r.url().endsWith('/wait-map/jira/read'));
    await read.click();
    const r = await answer;
    expect(r.status()).toBe(200);
    const { message, map: after } = (await r.json()) as { message: string; map: WaitMap };
    expect(after.jira.readAt).toBeTruthy();
    await expect(page.getByText(message).last()).toBeVisible();
    await expect(page.getByTestId('wait-jira')).toContainText(/Jira last read: .* at \d\d:\d\d/);
  }
  await page.context().close();
});

test('the list holds every link the server sends, fifty to a page, and the filters narrow it', async ({ browser }) => {
  const m = await map();
  const page = await open(browser, 'viewer');
  await page.getByRole('radio', { name: 'List' }).click();
  const count = page.getByTestId('wait-list-count');
  await expect(count).toHaveAttribute('data-found', String(m.links.length));
  await expect(page.getByTestId('wait-list').locator('[data-link]')).toHaveCount(Math.min(50, m.links.length));
  await page.getByTestId('wait-list').getByLabel('State').selectOption('suggested');
  await expect(count).toHaveAttribute('data-found', String(m.totals.suggested));
  await page.context().close();
});

test('the map opens a group and an item by keyboard, and Escape goes back up', async ({ browser }) => {
  const page = await open(browser, 'viewer', 'plan?tab=waits', { width: 1024, height: 900 });
  const title = page.locator(`[data-group="${moves.group.epic}"]`);
  await title.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('wait-map-group')).toBeVisible();
  const item = page.locator(`[data-item="${moves.id}"]`).first();
  await item.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('wait-map-item')).toContainText(moves.id);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('wait-map-group')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(title).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.context().close();
});

/** Different items that wait on each item through a counted link, worked out here from the links the API sends. */
function waitersOf(m: WaitMap): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const l of m.links) if (l.state === 'counted') out.set(l.on, (out.get(l.on) ?? new Set()).add(l.waiting));
  return out;
}

test('the board starts with what the most work waits on, and shows how many wait as the API has it', async ({ browser }) => {
  const m = await map();
  const waiters = waitersOf(m);
  const most = Math.max(...[...waiters.values()].map((w) => w.size));
  const page = await open(browser, 'viewer');
  const board = page.getByTestId('wait-holds');
  const rows = board.locator('.wm-hold');
  const first = rows.first();
  const id = (await first.getAttribute('data-item'))!;
  expect(waiters.get(id)?.size).toBe(most);
  await expect(first).toContainText(`${most} stories wait on it`);
  await expect(first).toContainText(m.items.find((i) => i.id === id)!.title);
  await expect(page.getByTestId('wait-short')).toContainText('The most work waits on');
  await expect(page.getByTestId('wait-short')).toContainText(`${most} stories`);
  await expect(rows).toHaveCount(Math.min(8, waiters.size));
  await expect(board).toContainText(`${Math.min(8, waiters.size)} of ${waiters.size} things that work waits on`);
  await board.getByTestId('wait-holds-more').click();
  await expect(rows).toHaveCount(Math.min(28, waiters.size));
  await expect(rows.nth(8)).toBeFocused();
  for (const row of await rows.all()) await expect(row).toContainText(new RegExp(`\\b${waiters.get((await row.getAttribute('data-item'))!)!.size} (story waits|stories wait) on it`));
  await page.context().close();
});

test('every line of every card counts the stories the API has, by epic and by system', async ({ browser }) => {
  const m = await map();
  const page = await open(browser, 'viewer');
  for (const [lens, label] of [['epic', 'By epic'], ['system', 'By system']] as const) {
    await page.getByRole('radio', { name: label }).click();
    const of = new Map(m.items.map((i) => [i.id, i.group[lens]]));
    const counted = m.links.filter((l) => l.state === 'counted');
    const cards = m.groups.filter((g) => g.lens === lens && g.kind === 'stories');
    await expect(page.locator('[data-work]')).toHaveCount(cards.length);
    for (const g of cards) {
      const card = page.locator(`[data-work="${g.id}"]`);
      const all = m.items.filter((i) => i.kind === 'story' && i.group[lens] === g.id).length;
      const mine = counted.filter((l) => of.get(l.waiting) === g.id);
      const on = new Set(mine.map((l) => of.get(l.on)!));
      await expect(card.locator('[data-line]')).toHaveCount(cards.length > 12 ? Math.min(2, on.size) : on.size);
      for (const line of await card.locator('[data-line]').all()) {
        const group = (await line.getAttribute('data-line'))!.split('|')[1];
        const waiting = new Set(mine.filter((l) => of.get(l.on) === group).map((l) => l.waiting)).size;
        if (group === g.id) {
          await expect(line).toContainText(`Waiting on other stories in this same ${lens}: ${waiting} of ${all}`);
          await expect(line.locator('.wm-bar-track')).toHaveCount(0);
        } else {
          await expect(line.locator('.wm-count')).toHaveText(`${waiting} of ${all} wait`);
          expect(await line.locator('.wm-bar-track > span').evaluate((e) => parseFloat((e as HTMLElement).style.width))).toBeCloseTo((100 * waiting) / all, 2);
        }
      }
      await expect(card).toContainText(`Not waiting on anything: ${all - new Set(mine.map((l) => l.waiting)).size} of ${all}`);
    }
  }
  await page.context().close();
});

test('In short stands above the alerts, its button puts the keyboard on them, and Open it opens the map from the list', async ({ browser }) => {
  const { open: n } = await summary();
  expect(n).toBeGreaterThan(0);
  const page = await open(browser, 'viewer');
  const short = page.getByTestId('wait-short');
  await expect(short).toContainText(`${n} ${n === 1 ? 'thing other work waits on has' : 'things other work waits on have'} moved since the plan was saved on`);
  await expect(short).toContainText('Next: read the alerts first.');
  expect((await short.boundingBox())!.y).toBeLessThan((await page.getByTestId('wait-alerts').boundingBox())!.y);
  await short.getByRole('button', { name: 'Read the alerts' }).click();
  await expect(page.locator('#wm-alerts-h')).toBeFocused();
  await expect(page.locator('#wm-alerts-h')).toBeInViewport();
  await page.getByRole('radio', { name: 'List' }).click();
  await short.getByRole('button', { name: /^Open it/ }).click();
  const opened = page.getByTestId('wait-map-item');
  await expect(opened).toBeVisible();
  const id = (await opened.getAttribute('data-item-open'))!;
  await page.keyboard.press('Escape');
  await expect(page.locator(`.wm-hold[data-item="${id}"]`)).toBeFocused();
  await page.context().close();
});

test('after Escape the keyboard is back on the row or the line item that was opened', async ({ browser }) => {
  const page = await open(browser, 'viewer');
  const row = page.locator('.wm-hold').nth(2);
  const id = (await row.getAttribute('data-item'))!;
  await row.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator(`[data-item-open="${id}"]`)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(row).toBeFocused();

  const card = page.locator(`[data-work="${moves.group.epic}"]`);
  const line = card.locator('[data-line]').first();
  await expect(line).toHaveAttribute('aria-expanded', 'false');
  await line.focus();
  await page.keyboard.press('Enter');
  await expect(line).toHaveAttribute('aria-expanded', 'true');
  const item = card.locator('[data-item]').first();
  const inside = (await item.getAttribute('data-item'))!;
  await item.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator(`[data-item-open="${inside}"]`)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator(`[data-group-open="${moves.group.epic}"]`)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(item).toBeFocused();
  await expect(line).toHaveAttribute('aria-expanded', 'true');
  await page.context().close();
});

test('opening a line never moves a card to the other column, and a narrow board has one column', async ({ browser }) => {
  const page = await open(browser, 'viewer');
  await page.evaluate(() => { localStorage.setItem('forge.sourceFolded', 'true'); localStorage.setItem('forge.railCollapsed', 'false'); });
  await page.reload();
  await ready(page);
  const cards = page.locator('[data-work]');
  const edges = () => cards.evaluateAll((all) => all.map((c) => [(c as HTMLElement).dataset.work, Math.round(c.getBoundingClientRect().left)] as const));
  await expect(cards.first()).toBeVisible();
  const before = await edges();
  const lefts = before.map(([, x]) => x);
  expect(new Set(lefts).size).toBe(2);
  expect(lefts).toEqual([...lefts].sort((a, b) => a - b)); // the left column's cards come first
  expect(before.map(([id]) => id)).toEqual((await map()).groups.filter((g) => g.lens === 'epic' && g.kind === 'stories').map((g) => g.id));
  const lines = page.locator('[data-line]');
  for (let k = 0; k < await lines.count(); k++) { await lines.nth(k).click(); expect(await edges()).toEqual(before); }
  await page.setViewportSize({ width: 1024, height: 900 });
  await expect.poll(async () => new Set((await edges()).map(([, x]) => x)).size).toBe(1);
  await page.context().close();
});

test('the board fits a small window beside the open source panel, and nothing of it is drawn with lines', async ({ browser }) => {
  const page = await open(browser, 'viewer', 'plan?tab=waits', { width: 1024, height: 900 });
  await page.evaluate(() => { localStorage.setItem('forge.sourceFolded', 'false'); localStorage.setItem('forge.railCollapsed', 'false'); });
  await page.reload();
  await ready(page);
  const view = page.getByTestId('wait-map-view');
  expect((await view.boundingBox())!.width).toBeLessThan(420);
  for (const label of ['By epic', 'By system']) {
    await page.getByRole('radio', { name: label }).click();
    for (const line of await page.locator('[data-line]').all()) await line.click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    // the page scrolls inside the shell, so the view and everything in it are measured too
    expect(await view.evaluate((v) => [v, ...v.querySelectorAll('*')].filter((e) => !e.matches('.sr-only') && e.getBoundingClientRect().right > v.getBoundingClientRect().right + 1).length)).toBe(0);
    await expect(view.locator('.wm-arrow, svg path')).toHaveCount(0);
  }
  await page.context().close();
});

test('a viewer reads and copies everything and can change nothing', async ({ browser }) => {
  const page = await open(browser, 'viewer');
  await expect(page.getByTestId('wait-viewer')).toContainText('A reviewer, author or admin');
  await expect(page.getByTestId('wait-alert').first().getByRole('button', { name: /^Copy message/ })).toBeVisible();
  await expect(page.getByTestId('wait-map').getByRole('button', { name: /^(Acknowledge|Confirm|Dismiss|Reopen|Remove|Add |Save the plan|Read dates)\b/ })).toHaveCount(0);
  await page.context().close();
  const viewer = await api('viewer'); const m = await map();
  const suggested = m.links.find((l) => l.state === 'suggested')!;
  for (const [path, data] of [['baselines', {}], ['links', { action: 'confirm', linkId: suggested.id }], ['alerts/ack', { key: key(), fingerprint: first.fingerprint }]] as const) {
    expect((await viewer.post(`${BASE}/${path}`, { data })).status(), path).toBe(403);
  }
});

test('a link a person added and then put in the backlog is one link, and what the person added can be removed on its own', async ({ browser }) => {
  const m = await map();
  const stories = m.items.filter((i) => i.kind === 'story' && i.sprint).sort((a, b) => a.sprint! - b.sprint!);
  const touched = new Set(m.links.filter((l) => l.state !== 'dismissed' && l.rule !== 'depends-on').flatMap((l) => [`${l.waiting}>${l.on}`]));
  const a = stories.find((i) => i.sprint! <= 3 && i.group.epic !== moves.group.epic)!;
  const b = stories.find((i) => i.sprint! > a.sprint! + 1 && i.group.epic !== a.group.epic && i.group.epic !== moves.group.epic && !touched.has(`${a.id}>${i.id}`))!;
  const page = await open(browser, 'author');
  await page.getByRole('radio', { name: 'List' }).click();
  await page.getByRole('button', { name: 'Add a link' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Which story waits?').fill(a.id);
  await dialog.getByLabel('Which story does it wait on?').fill(b.id);
  await dialog.getByLabel('How do you know?').fill('Agreed at refinement.');
  await dialog.getByRole('button', { name: 'Add the link' }).click();
  await expect(dialog).toHaveCount(0);
  const list = page.getByTestId('wait-list');
  await list.getByLabel('Where it comes from').selectOption('person');
  await list.getByRole('button', { name: `Add to the backlog: ${a.id} waiting on ${b.id}` }).click();
  await dialog.getByRole('button', { name: 'Add to the backlog' }).click();
  await expect(dialog).toHaveCount(0);

  const pair = async () => (await map()).links.filter((l) => l.waiting === a.id && l.on === b.id && l.state === 'counted');
  const author = await api('author');
  const made = (await getJson<{ id: string; from: string; to: string }[]>(author, `/api/projects/${KEY}/edges?type=depends-on`)).find((e) => e.from === a.id && e.to === b.id)!;
  edges.push(made.id);
  const [one, ...more] = await pair();
  expect(more).toEqual([]);
  expect(one.rule).toBe('depends-on');
  expect(one.also?.map((x) => x.rule)).toEqual(['person']);
  const also = list.locator(`[data-also="${one.also![0].id}"]`);
  await expect(also).toContainText(/Also added by a person, author, /);
  await also.getByRole('button', { name: /^Remove/ }).click();
  await dialog.getByRole('button', { name: 'Remove' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(also).toHaveCount(0);
  const [left] = await pair();
  expect(left.rule).toBe('depends-on');
  expect(left.also ?? []).toEqual([]);
  await page.context().close();
});

test('a name or a date the server refuses is said beside the field, and what was typed stays', async ({ browser }) => {
  const waiting = (await map()).items.find((i) => i.kind === 'story')!.id;
  const page = await open(browser, 'reviewer');
  await page.getByRole('button', { name: 'Add a link' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Which story waits?').fill(waiting);
  await dialog.getByRole('radio', { name: 'Organisation, system or role' }).click();
  await dialog.getByLabel('Name of the organisation, system or role').fill('--');
  await dialog.getByLabel('How do you know?').fill('Agreed at refinement.');
  await dialog.getByRole('button', { name: 'Add the link' }).click();
  const field = dialog.locator('.field', { has: page.getByLabel('Name of the organisation, system or role') });
  await expect(field.getByRole('alert')).toContainText('at least one letter or digit');
  await dialog.getByRole('radio', { name: 'A dated delivery' }).click();
  await dialog.getByLabel('What will be delivered?').fill('Signed code list');
  await dialog.getByLabel('Date it is due').fill('1999-01-01');
  await dialog.getByRole('button', { name: 'Add the link' }).click();
  const date = dialog.locator('.field', { has: page.getByLabel('Date it is due') });
  await expect(date.getByRole('alert')).toContainText('2000 to 2100');
  await expect(dialog.getByLabel('What will be delivered?')).toHaveValue('Signed code list');
  await page.context().close();
});
