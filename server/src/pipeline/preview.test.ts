import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PREVIEW_KEEP_MS, PREVIEW_MAX_DRAFTS, PREVIEW_MAX_IDS, PREVIEW_MAX_SENTENCES, runPreviewChannel, type PreviewDraft, type RunPreviewEvent } from '../../../shared/runpreview.ts';
import { emptyRefs, type Chunk } from './common.ts';
import { citedBy, openPreview, previewsOf, requirementSpan, safely, toDrafts } from './preview.ts';
import { fakeCtx } from './testing/fake.ts';
import { setupProject } from './testing/fixture.ts';
import type { Ctx } from '../context.ts';

const draft = (n: number): PreviewDraft => ({ key: `p1-${n}`, kind: 'test', title: `Draft ${n}`, sentenceIds: [], fromIds: [], assumption: true });
const drafts = (n: number) => Array.from({ length: n }, (_, i) => draft(i + 1));
const NOTHING = { created: [], updated: [], createdCount: 0, updatedCount: 0, removedCount: 0, sentenceIds: [] };

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(() => { vi.useRealTimers(); warn.mockRestore(); });

describe('the preview feed', () => {
  it('numbers events from 1 with no gaps, holds them, and sends each on its own channel only', () => {
    const ctx = fakeCtx();
    const feed = openPreview(ctx, { id: 'run_feed', stage: 'tests' });
    feed.plan([{ label: 'requirement REQ-001', sentences: 0, items: 1 }]);
    feed.reading(1, 1, { label: 'requirement REQ-001', sentenceIds: [], itemIds: ['REQ-001'] });
    feed.drafts(1, 1, 'model', 12, drafts(2));
    feed.applied({ ...NOTHING, created: ['TC-0001'], createdCount: 1 });
    const held = previewsOf('run_feed');
    expect(held.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(held.map((e) => e.type)).toEqual(['plan', 'reading', 'drafts', 'applied']);
    expect(held.every((e) => e.runId === 'run_feed' && e.stage === 'tests' && !Number.isNaN(Date.parse(e.at)))).toBe(true);
    expect(ctx.events.map((e) => e.topic)).toEqual(Array(4).fill(runPreviewChannel('run_feed')));
    expect(ctx.events.map((e) => e.payload)).toEqual(held);
    expect(previewsOf('run_nobody_knows')).toEqual([]);
    feed.close();
  });

  it('holds at most PREVIEW_MAX_DRAFTS drafts of a run and counts the rest as more', () => {
    const feed = openPreview(fakeCtx(), { id: 'run_cap', stage: 'tests' });
    feed.drafts(1, 3, 'model', 1, drafts(PREVIEW_MAX_DRAFTS - 10));
    feed.drafts(2, 3, 'model', 1, drafts(25));
    feed.drafts(3, 3, 'model', 1, drafts(4));
    const seen = previewsOf('run_cap').map((e) => (e.type === 'drafts' ? [e.drafts.length, e.more] : []));
    expect(seen).toEqual([[PREVIEW_MAX_DRAFTS - 10, 0], [10, 15], [0, 4]]);
    feed.close();
  });

  it('cuts long id lists but keeps the whole counts', () => {
    const ids = Array.from({ length: PREVIEW_MAX_IDS + 7 }, (_, i) => `x${i}`);
    const feed = openPreview(fakeCtx(), { id: 'run_ids', stage: 'understand' });
    feed.reading(1, 1, { label: 'a lot', sentenceIds: ids, itemIds: ids });
    feed.applied({ ...NOTHING, created: ids, createdCount: ids.length, sentenceIds: ids });
    const [reading, applied] = previewsOf('run_ids') as [Extract<RunPreviewEvent, { type: 'reading' }>, Extract<RunPreviewEvent, { type: 'applied' }>];
    expect([reading.sentenceIds.length, reading.sentences, reading.itemIds.length, reading.items]).toEqual([PREVIEW_MAX_IDS, ids.length, PREVIEW_MAX_IDS, ids.length]);
    expect([applied.created.length, applied.createdCount, applied.sentenceIds.length]).toEqual([PREVIEW_MAX_IDS, ids.length, PREVIEW_MAX_IDS]);
    feed.close();
  });

  it('keeps the previews of a finished run for a while, then drops them', () => {
    vi.useFakeTimers();
    const feed = openPreview(fakeCtx(), { id: 'run_close', stage: 'tests' });
    feed.plan([]);
    feed.close();
    feed.close();
    vi.advanceTimersByTime(PREVIEW_KEEP_MS - 1);
    expect(previewsOf('run_close')).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(previewsOf('run_close')).toEqual([]);
  });

  it('never throws when a listener does, leaves no gap, and says so once', () => {
    const ctx = { ...fakeCtx(), emit: () => { throw new Error('the listener broke'); } } as unknown as Ctx;
    const feed = openPreview(ctx, { id: 'run_throw', stage: 'tests' });
    expect(() => { feed.plan([]); feed.drafts(1, 1, 'rules', 1, drafts(1)); feed.applied(NOTHING); feed.close(); }).not.toThrow();
    expect(previewsOf('run_throw').map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/^\[preview\] .*the listener broke/);
  });

  it('gives the fallback when work outside the feed fails', () => {
    expect(safely('A test', () => { throw new Error('no'); }, 'fallback')).toBe('fallback');
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('toDrafts', () => {
  function setup() {
    const ctx = fakeCtx();
    const pid = setupProject(ctx.repo).id;
    const node = (id: string, kind: 'requirement' | 'component', sentenceIds: string[], status: 'draft' | 'retired' = 'draft') =>
      ctx.repo.createNode(pid, { id, kind, title: id, data: {}, stage: 'understand', status, citations: sentenceIds.map((sentenceId) => ({ sentenceId })) }, 'u');
    node('REQ-001', 'requirement', ['s1', 's2']);
    node('REQ-002', 'requirement', ['s2', 's3']);
    node('REQ-003', 'requirement', ['gone'], 'retired');
    node('REQ-004', 'requirement', Array.from({ length: 9 }, (_, i) => `many${i}`));
    node('CMP-01', 'component', ['c1']);
    const refs = emptyRefs();
    refs.sentences.set('S-12', { id: 'docAv1:12', text: 'Twelve.' });
    refs.sentences.set('B:S-4', { id: 'docBv1:4', text: 'Four.' });
    refs.nodes.add('REQ-900');
    const chunk: Chunk = { chunkKey: 'all', user: '', input: {}, refs };
    return { ctx, pid, chunk };
  }

  it('resolves cite labels in any spelling, drops unknown ones, and names each sentence once', () => {
    const { ctx, pid, chunk } = setup();
    const [d] = toDrafts(ctx, pid, 3, chunk, [{ kind: 'requirement', title: '  Reject\n the record.  ', cites: ['[s-12]', 'S-12', 'b: S-4', 'S-999'], fromIds: ['REQ-001'] }]);
    expect(d).toEqual({ key: 'p3-1', kind: 'requirement', title: 'Reject the record.', sentenceIds: ['docAv1:12', 'docBv1:4'], fromIds: ['REQ-001'], assumption: false });
  });

  it('keeps only ids that exist, and takes their sentences when the draft cites none', () => {
    const { ctx, pid, chunk } = setup();
    const [a, b, c, d] = toDrafts(ctx, pid, 1, chunk, [
      { kind: 'test', title: 'a', fromIds: [' req-001 ', 'REQ-002', 'REQ-001', 'REQ-404', 'REQ-900', 'CMP-01'] },
      { kind: 'test', title: 'b', fromIds: ['CMP-01'] },
      { kind: 'test', title: 'c', fromIds: ['REQ-004'] },
      { kind: 'test', title: 'd', fromIds: ['REQ-003'] },
    ]);
    // Requirements come before other items, as when the Writer saves it.
    expect(a).toMatchObject({ fromIds: ['REQ-001', 'REQ-002', 'REQ-900', 'CMP-01'], sentenceIds: ['s1', 's2', 's3'], inherited: true, assumption: false });
    expect(b).toMatchObject({ sentenceIds: ['c1'], inherited: true });
    expect(c.sentenceIds).toHaveLength(PREVIEW_MAX_SENTENCES);
    expect(d.sentenceIds).toEqual([]);
    expect(d.inherited).toBeUndefined();
    expect(d.assumption).toBe(false);
  });

  it('flags a draft with nothing behind it, and one the stage calls an assumption', () => {
    const { ctx, pid, chunk } = setup();
    const [none, forced] = toDrafts(ctx, pid, 1, chunk, [
      { kind: 'component', title: 'none', cites: ['S-500'], fromIds: ['REQ-404'] },
      { kind: 'risk', title: 'forced', fromIds: ['REQ-001'], forceAssumption: true },
    ]);
    expect(none).toMatchObject({ sentenceIds: [], fromIds: [], assumption: true });
    expect(forced).toMatchObject({ sentenceIds: [], fromIds: ['REQ-001'], assumption: true });
  });

  it('reads only, and gives no drafts instead of throwing', () => {
    const { ctx, pid, chunk } = setup();
    const before = JSON.stringify([...ctx.repo.nodeMap]);
    toDrafts(ctx, pid, 1, chunk, [{ kind: 'test', title: 'a', fromIds: ['REQ-001'] }]);
    expect(JSON.stringify([...ctx.repo.nodeMap])).toBe(before);
    expect(toDrafts(ctx, pid, 1, chunk, [{ kind: 'test', title: undefined as unknown as string }])).toEqual([]);
    expect(citedBy(ctx, pid, ['REQ-001', 'REQ-002', 'REQ-404'])).toEqual(['s1', 's2', 's3']);
  });
});

it('names a run of requirements', () => {
  expect(requirementSpan(['REQ-013', 'REQ-014', 'REQ-024'])).toBe('requirements REQ-013 to REQ-024');
  expect(requirementSpan(['REQ-013'])).toBe('requirement REQ-013');
});
