// Watch the run draft. The first two tests stand in for a slow model: the run, its state and its event stream are
// stubbed in the browser, so nothing of the sample project is run again (later specs read it). The last test runs a
// stage for real on a small project of its own, where the built-in rules answer at once.
import { test, expect, type Page } from '@playwright/test';
import type { GraphNode, Run, Sentence } from '../../shared/types.ts';
import type { PreviewDraft, RunPreviewEvent } from '../../shared/runpreview.ts';
import { KEY, api, getJson, openScreen, stateFile } from './helpers.ts';
import { createProject } from './register-helpers.ts';

test.use({ storageState: stateFile('author') });

const LOST = 'The live connection dropped. Trying again. The drafts below may be behind.';
type Body = RunPreviewEvent extends infer E ? E extends RunPreviewEvent ? Omit<E, 'seq' | 'runId' | 'stage' | 'at'> : never : never;

/** A run of Understand whose stream says what the test tells it to. */
class StubRun {
  run: Run;
  body = '';
  /** How often the stream was opened. */
  opened = 0;
  private seq = 0;
  private ending = false;
  private held: (() => void)[] = [];
  constructor(id: string) {
    this.run = {
      id, projectId: 'stub', stage: 'understand', status: 'running', provider: 'claude', model: 'stub', promptVersion: 'v1', mode: 'live', startedBy: 'author', startedAt: new Date().toISOString(),
      calls: 2, progress: { done: 2, total: 3, note: 'Working on section 3 (3 of 3).' }, created: 0, updated: 0, flaggedAssumptions: 0,
    };
    this.say(this.run);
  }
  say(run: Run) { this.body += `event: run\ndata: ${JSON.stringify(run)}\n\n`; }
  preview(b: Body) {
    const e = { seq: ++this.seq, runId: this.run.id, stage: 'understand', at: new Date().toISOString(), ...b };
    this.body += `event: preview\ndata: ${JSON.stringify(e)}\n\n`;
  }
  /** The last frame of the run: whoever was kept waiting gets the whole stream now. */
  end(run: Run) { this.say(run); this.ending = true; this.held.splice(0).forEach((go) => go()); }
  /** Two parts have come back with three drafts between them, and the third part is out. */
  twoPartsBack(s: string[]) {
    const d = (key: string, title: string, over: Partial<PreviewDraft>): PreviewDraft => ({ key, kind: 'requirement', title, sentenceIds: [], fromIds: [], assumption: false, ...over });
    const reading = (part: number, ids: string[]) => this.preview({ type: 'reading', part, of: 3, label: `${ids.length} sentences of section ${part}`, sentenceIds: ids, sentences: ids.length, itemIds: [], items: 0 });
    this.preview({ type: 'plan', parts: [1, 2, 3].map((n) => ({ label: `section ${n}`, sentences: 2, items: 0 })) });
    reading(1, s.slice(0, 2));
    this.preview({ type: 'drafts', part: 1, of: 3, source: 'model', ms: 900, more: 0, drafts: [d('p1-1', 'The intake service shall accept one file for each sender each day.', { sentenceIds: [s[0]] }), d('p1-2', 'A file that arrives twice shall be refused.', { assumption: true })] });
    reading(2, s.slice(2, 4));
    this.preview({ type: 'drafts', part: 2, of: 3, source: 'model', ms: 900, more: 0, drafts: [d('p2-1', 'The service shall keep a record of every file it refuses, with the reason and the time.', { sentenceIds: [s[2]] })] });
    reading(3, s.slice(4, 6));
  }
  async install(page: Page) {
    const base = `/api/projects/${KEY}`;
    await page.route((u) => u.pathname === `${base}/runs/${this.run.id}`, (r) => r.fulfill({ json: this.run }));
    await page.route((u) => u.pathname === `${base}/runs/${this.run.id}/events`, async (r) => {
      // the first two connections drop at once; later ones wait for the end, so the card holds still to be looked at
      if (++this.opened > 2 && !this.ending) await new Promise<void>((go) => this.held.push(go));
      await r.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }, body: this.body }).catch(() => undefined); // the page may have closed while it waited
    });
  }
}

/** Six sentences of the sample's primary document to point at. */
async function sample() {
  const ctx = await api('viewer');
  const docs = await getJson<{ id: string; primary: boolean; currentVersion: number }[]>(ctx, `/api/projects/${KEY}/docs`);
  const doc = docs.find((d) => d.primary)!;
  const list = await getJson<Sentence[]>(ctx, `/api/projects/${KEY}/docs/${doc.id}/versions/${doc.currentVersion}/sentences`);
  await ctx.dispose();
  return list.filter((s) => s.kind !== 'heading').slice(0, 6).map((s) => s.id);
}
const sid = (page: Page, id: string) => page.locator(`.source-body [data-sid="${id}"]`);
const rows = (page: Page) => page.locator('.run-card .rwd-row');

test('a slow run lists its drafts as not saved, marks their sentences, and clears both when it ends or fails', async ({ page }) => {
  const s = await sample();
  // every colour wash of a saved row, by item id
  await page.addInitScript(() => {
    const w = window as unknown as { washes: string[] }; w.washes = [];
    const real = Element.prototype.animate;
    Element.prototype.animate = function (...a) { if ((a[1] as KeyframeAnimationOptions)?.duration === 1100) w.washes.push((this as HTMLElement).dataset.traceId ?? 'sentence'); return real.apply(this, a); };
  });
  const good = new StubRun('run_stub_1'), bad = new StubRun('run_stub_2');
  good.twoPartsBack(s); bad.twoPartsBack(s);
  await good.install(page); await bad.install(page);
  let now = good;
  await page.route((u) => u.pathname === `/api/projects/${KEY}/stages/understand/run`, (r) => r.fulfill({ status: 202, json: now.run }));

  await openScreen(page, 'understand');
  await expect(page.locator('.work-scroll [data-trace-id^="REQ-"]').first()).toBeVisible();
  // two rows in view while no card is above them, as when the run has ended: only rows in view are washed
  const reqs = await page.locator('.work-scroll').evaluate((box) => {
    const b = box.getBoundingClientRect();
    return [...box.querySelectorAll<HTMLElement>('[data-trace-id^="REQ-"]')].filter((el) => { const r = el.getBoundingClientRect(); return r.height > 0 && r.top < b.bottom && r.bottom > b.top; }).slice(0, 2).map((el) => el.dataset.traceId!);
  });
  expect(reqs).toHaveLength(2);

  await page.getByRole('button', { name: 'Re-run', exact: true }).click();
  const card = page.locator('.run-card');
  await expect(rows(page)).toHaveCount(3);
  await expect(card.getByText('3 drafts so far', { exact: true })).toBeVisible();
  await expect(card.getByText('Not saved yet', { exact: true })).toBeVisible();
  await expect(card.getByText('Reading 2 sentences of section 3. Part 3 of 3. The sentences are marked in the source panel.')).toBeVisible();
  await expect(card.locator('.rwd-clock')).toHaveText(/^Waiting for the answer: \d+:\d\d$/);
  await expect(rows(page).nth(0)).toContainText('1 sentence');
  await expect(rows(page).nth(1)).toContainText('No source');
  await expect(sid(page, s[0])).toHaveAttribute('data-watch', 'cited');
  await expect(sid(page, s[4])).toHaveAttribute('data-watch', 'reading');

  // the stubbed stream ends at once: it says so, opens again, and nothing is listed twice
  await expect(card.getByText(LOST)).toBeVisible();
  await expect.poll(() => good.opened).toBeGreaterThan(1);
  await expect(rows(page)).toHaveCount(3);

  await rows(page).nth(2).hover();
  await expect(sid(page, s[2])).toHaveAttribute('data-watch', 'pick');
  await rows(page).nth(0).click();
  await expect(rows(page).nth(0)).toHaveAttribute('aria-pressed', 'true');
  await expect(sid(page, s[0])).toHaveAttribute('data-watch', 'pick');
  await expect(sid(page, s[0])).toBeInViewport();

  // it ends: what it saved is washed in the list, and every draft and mark is gone
  good.preview({ type: 'applied', created: [reqs[0]], updated: [reqs[1]], createdCount: 1, updatedCount: 1, removedCount: 0, sentenceIds: [s[0]] });
  good.end({ ...good.run, status: 'succeeded', endedAt: new Date().toISOString() });
  await expect(card).toHaveCount(0);
  await expect(page.getByText('Not saved yet')).toHaveCount(0);
  await expect(page.locator('[data-watch]')).toHaveCount(0);
  await expect(page.getByText('Saved. 1 new and 1 changed.')).toBeAttached();
  await expect.poll(() => page.evaluate(() => (window as unknown as { washes: string[] }).washes)).toEqual(expect.arrayContaining([reqs[0], reqs[1], 'sentence']));

  // the same again, and this time it fails
  now = bad;
  await page.getByRole('button', { name: 'Re-run', exact: true }).click();
  await expect(rows(page)).toHaveCount(3);
  bad.end({ ...bad.run, status: 'failed', endedAt: new Date().toISOString(), error: 'The Understand stage failed: the model stopped. Nothing was changed.' });
  await expect(page.locator('.toast.red')).toContainText('Nothing was changed. None of the 3 drafts were saved.');
  await expect(card).toHaveCount(0);
  await expect(page.locator('[data-watch]')).toHaveCount(0);
});

test('a screen opened while its stage is running follows that run, and leaving it takes the marks away', async ({ page }) => {
  const s = await sample();
  const stub = new StubRun('run_stub_3');
  stub.twoPartsBack(s);
  await stub.install(page);
  await page.route((u) => u.pathname === `/api/projects/${KEY}/stages`, async (r) => {
    const res = await r.fetch();
    const list = await res.json() as { stage: string }[];
    await r.fulfill({ response: res, json: list.map((x) => (x.stage === 'understand' ? { ...x, state: 'running', lastRunId: stub.run.id } : x)) });
  });
  await openScreen(page, 'understand');
  await expect(rows(page)).toHaveCount(3);
  await expect(page.locator('.run-card').getByText('Not saved yet', { exact: true })).toBeVisible();
  await expect(page.locator('[data-watch]').first()).toBeAttached();
  await page.goto(`/#/p/${KEY}/tests`);
  await expect(page.locator('.run-card')).toHaveCount(0);
  await expect(page.locator('[data-watch]')).toHaveCount(0);
});

test('an instant run never shows an unsaved draft, and its stream carries the previews before the final run', async ({ page }) => {
  const key = await createProject('Run watch e2e');
  const author = await api('author'), reviewer = await api('reviewer');
  const text = ['Business requirements for the parcel desk', '', 'The clerk shall record every parcel within one hour of its arrival.', 'The desk shall send a notice to the receiver on the same day.', 'The desk must keep each record for two years.', 'The system shall refuse a parcel with no receiver name.'].join('\n\n');
  const up = await author.post(`/api/projects/${key}/docs`, { multipart: { docType: 'brd', file: { name: 'parcel-desk-brd.txt', mimeType: 'text/plain', buffer: Buffer.from(text) } } });
  expect(up.status(), await up.text()).toBe(201);
  const ok = await reviewer.post(`/api/projects/${key}/stages/intake/approve`, { data: {} });
  expect(ok.ok(), await ok.text()).toBeTruthy();

  // watched all the way through, not looked at afterwards
  await page.addInitScript(() => {
    const w = window as unknown as { sawUnsaved: boolean }; w.sawUnsaved = false;
    new MutationObserver(() => { if (document.body?.textContent?.includes('Not saved yet')) w.sawUnsaved = true; }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  await page.goto(`/#/p/${key}/understand`);
  await page.getByRole('button', { name: 'Draft requirements', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Re-run', exact: true })).toBeVisible();
  await expect(page.locator('.work-scroll [data-trace-id^="REQ-"]').first()).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { sawUnsaved: boolean }).sawUnsaved)).toBe(false);
  await expect(page.locator('[data-watch]')).toHaveCount(0);

  const runId = (await getJson<{ stage: string; lastRunId?: string }[]>(author, `/api/projects/${key}/stages`)).find((x) => x.stage === 'understand')!.lastRunId!;
  const stream = await (await author.get(`/api/projects/${key}/runs/${runId}/events`)).text();
  const frames = stream.split('\n\n').filter((f) => f.startsWith('event: ')).map((f) => ({ event: /^event: (.*)$/m.exec(f)![1], data: JSON.parse(/^data: (.*)$/m.exec(f)![1]) }));
  expect(frames.at(-1)).toMatchObject({ event: 'run', data: { id: runId, status: 'succeeded' } });
  const previews = frames.slice(0, -1);
  expect(previews.map((f) => f.event)).toEqual(previews.map(() => 'preview'));
  expect(previews.map((f) => f.data.type)).toEqual(['plan', 'reading', 'drafts', 'applied']);
  const ids = (await getJson<GraphNode[]>(author, `/api/projects/${key}/nodes?kind=requirement`)).map((n) => n.id);
  expect(ids.length).toBeGreaterThan(0);
  expect(previews.at(-1)!.data.created).toEqual(expect.arrayContaining(ids));
  await author.dispose(); await reviewer.dispose();
});
