// Backlog > Watch it split: opened from the Backlog screen, a requirement's stories show as cards with five readiness
// lights, the naming switch relabels the crumbs and the "In Jira" lines, and an author splits a story (the new card
// appears) and then undoes it from the toast, which merges it back, so later specs see the backlog as it was. Relies on
// the sample project built by the earlier e2e files, so it only runs in the full suite.
import { test, expect } from '@playwright/test';
import { api, getJson, KEY, openScreen, stateFile } from './helpers.ts';
import type { GraphNode } from '../../shared/types.ts';
import type { SplitView } from '../../shared/split.ts';

test.use({ storageState: stateFile('author') });

test('watch a requirement split, switch the names, split a story and undo it', async ({ page }) => {
  const ctx = await api('author');
  const reqs = await getJson<GraphNode[]>(ctx, `/api/projects/${KEY}/nodes?kind=requirement`);
  let view: SplitView | undefined;
  for (const r of reqs) {
    const v = await getJson<SplitView>(ctx, `/api/projects/${KEY}/split/${r.id}`);
    if (v.stories.some((s) => s.acceptance.length >= 2)) { view = v; break; }
  }
  test.skip(!view, 'The sample has no story with two or more acceptance criteria.');
  const v = view!;
  const story = v.stories.find((s) => s.acceptance.length >= 2)!;

  // the entry on the Backlog screen opens the view
  await openScreen(page, 'backlog');
  await page.getByRole('button', { name: 'Watch it split', exact: true }).first().click();
  await expect(page).toHaveURL(new RegExp(`#/p/${KEY}/backlog/split/REQ-`));
  await expect(page.getByRole('heading', { name: 'Watch it split', level: 1 })).toBeVisible();

  // the requirement and its cards, each with five lights in words
  await page.goto(`/#/p/${KEY}/backlog/split/${v.requirement.id}`);
  await expect(page.getByLabel(`Requirement ${v.requirement.id}`)).toContainText(v.requirement.statement.slice(0, 40));
  await expect(page.getByTestId('ws-summary')).toHaveText(v.summary);
  await expect(page.locator('.ws-card')).toHaveCount(v.stories.length);
  const card = page.locator(`.ws-card[data-story-id="${story.id}"]`);
  await expect(card.locator('.ws-light')).toHaveCount(5);
  for (const l of story.lights) await expect(card.locator(`.ws-light.${l.light}`).filter({ hasText: l.label })).toBeVisible();

  // the naming switch relabels the Jira lines (and the crumbs, when the story sits under an epic)
  await page.getByRole('radio', { name: 'Epic as feature' }).click();
  await expect(page.locator('.ws-jira')).toContainText("Epic (the program's feature) items become");
  if (story.parent?.level === 1 || story.grandparent?.level === 1) await expect(card.getByTestId('ws-crumb')).toContainText("Epic (the program's feature):");
  await page.getByRole('radio', { name: 'Standard names' }).click();
  await expect(page.locator('.ws-jira')).toContainText('Initiative items');
  if (story.parent?.level === 1 || story.grandparent?.level === 1) await expect(card.getByTestId('ws-crumb')).toContainText('Epic:');
  await page.getByRole('radio', { name: "This project's names" }).click();

  // split: move the last criterion to a new story; the new card appears
  await card.getByRole('button', { name: 'Split', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('.ws-ac-row input').last().check();
  await dialog.getByLabel(/Title of the new/).fill('E2E split check');
  await expect(dialog.locator('.ws-pcard')).toHaveCount(2);
  await dialog.getByRole('button', { name: 'Save the split' }).click();
  const toastEl = page.locator('.toast.green').last();
  await expect(toastEl).toContainText(`Split ${story.id}:`);
  await expect(page.locator('.ws-card')).toHaveCount(v.stories.length + 1);
  await expect(page.locator('.ws-card .ws-title', { hasText: 'E2E split check' })).toBeVisible();

  // undo from the toast merges it back, so the backlog reads as before
  await toastEl.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.toast.green').last()).toContainText('back into');
  await expect(page.locator('.ws-card')).toHaveCount(v.stories.length);
  const after = await getJson<SplitView>(ctx, `/api/projects/${KEY}/split/${v.requirement.id}`);
  expect(after.stories.map((s) => s.id)).toEqual(v.stories.map((s) => s.id));
  expect(after.stories.find((s) => s.id === story.id)!.acceptance).toHaveLength(story.acceptance.length);
});
