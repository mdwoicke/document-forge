// Watch the run draft: how the preview events of a run add up, what the run card says, and which sentences are marked.
import { describe, expect, it } from 'vitest';
import type { PreviewDraft, RunPreviewEvent } from '../../shared/runpreview.ts';
import { backing, begin, clockText, draftCount, fold, IDLE, kindWord, land, lostLine, marksOf, moreLine, readingLine, reset, savedLine, SHOW_AFTER_MS, staggerMs, trayShown, trayTitle, type WatchState } from '../../web/src/runwatch/logic.ts';
import { useRunWatch } from '../../web/src/runwatch/store.ts';

const T0 = Date.parse('2026-12-25T10:00:00.000Z');
const at = (ms: number) => new Date(T0 + ms).toISOString();
const draft = (key: string, over: Partial<PreviewDraft> = {}): PreviewDraft => ({ key, kind: 'requirement', title: `Title ${key}`, sentenceIds: [], fromIds: [], assumption: false, ...over });
type Body = RunPreviewEvent extends infer E ? E extends RunPreviewEvent ? Omit<E, 'seq' | 'runId' | 'stage' | 'at'> : never : never;
const ev = (seq: number, body: Body, ms = seq * 10, runId = 'run-1') => ({ seq, runId, stage: 'understand', at: at(ms), ...body }) as RunPreviewEvent;
const started = () => begin(IDLE, 'DEMO', { id: 'run-1', stage: 'understand' }, T0);
const play = (events: RunPreviewEvent[], from: WatchState = started()) => events.reduce(fold, from);

const plan = ev(1, { type: 'plan', parts: [{ label: 'one', sentences: 3, items: 0 }, { label: 'two', sentences: 2, items: 0 }] });
const read1 = ev(2, { type: 'reading', part: 1, of: 2, label: '3 sentences of section 1', sentenceIds: ['s1', 's2', 's3'], sentences: 3, itemIds: [], items: 0 });
const got1 = ev(3, { type: 'drafts', part: 1, of: 2, source: 'model', ms: 5, more: 0, drafts: [draft('p1-1', { sentenceIds: ['s1', 's2'] }), draft('p1-2', { sentenceIds: ['s2'] })] });
const read2 = ev(4, { type: 'reading', part: 2, of: 2, label: '2 sentences of section 2', sentenceIds: ['s2', 's4'], sentences: 2, itemIds: [], items: 0 });
const got2 = ev(5, { type: 'drafts', part: 2, of: 2, source: 'model', ms: 5, more: 4, drafts: [draft('p2-1', { sentenceIds: ['s4'] })] });
const applied = ev(6, { type: 'applied', created: ['REQ-001'], updated: ['REQ-002'], createdCount: 1, updatedCount: 1, removedCount: 0, sentenceIds: ['s1'] });

describe('fold', () => {
  it('a plan and a reading set the part that is out', () => {
    const s = play([plan, read1]);
    expect(s).toMatchObject({ part: 1, of: 2, readingLabel: '3 sentences of section 1', readingAt: at(20), readingSentences: ['s1', 's2', 's3'] });
    expect(s.parts).toHaveLength(2);
  });
  it('drafts end the reading, add up, and cite each sentence once', () => {
    const one = play([plan, read1, got1]);
    expect(one.readingLabel).toBeUndefined();
    expect(one.readingAt).toBeUndefined();
    expect(one.readingSentences).toEqual([]);
    expect(one.returned).toBe('Part 1 of 2 returned 2 drafts. 2 so far.');
    const two = play([read2, got2], one);
    expect(two.drafts.map((d) => [d.key, d.part])).toEqual([['p1-1', 1], ['p1-2', 1], ['p2-1', 2]]);
    expect(two.cited).toEqual(['s1', 's2', 's4']);
    expect(two.more).toBe(4);
    expect(draftCount(two)).toBe(7);
    expect(two.returned).toBe('Part 2 of 2 returned 5 drafts. 7 so far.');
  });
  it('a preview sent again, or one of another run, changes nothing', () => {
    const s = play([plan, read1, got1]);
    expect(play([plan, read1, got1], s)).toBe(s);
    expect(fold(s, ev(9, { type: 'plan', parts: [] }, 90, 'run-2'))).toBe(s);
    expect(fold(IDLE, plan)).toBe(IDLE);
  });
  it('a new event clears the dropped-connection line', () => {
    expect(fold({ ...play([plan]), linkLost: true }, read1).linkLost).toBe(false);
  });
  it('drafts made before the watch began come in together', () => {
    const late = begin(IDLE, 'DEMO', { id: 'run-1', stage: 'understand' }, T0 + 5000);
    expect(play([plan, read1, got1], late).drafts.map((d) => d.delayMs)).toEqual([0, 0]);
    expect(play([plan, read1, got1]).drafts.map((d) => d.delayMs)).toEqual([0, 60]);
  });
});

describe('the end of a run', () => {
  it('landing keeps what was saved and drops every draft and mark', () => {
    const s = land(play([plan, read1, got1, read2, got2, applied]));
    expect(s).toMatchObject({ live: false, drafts: [], cited: [], readingSentences: [], more: 0, landRound: 1 });
    expect(s.applied?.created).toEqual(['REQ-001']);
    expect(marksOf(s).size).toBe(0);
  });
  it('a run that ends with no word of what it saved clears the same and plays no landing', () => {
    expect(land(play([plan, read1, got1]))).toMatchObject({ live: false, drafts: [], landRound: 0, applied: undefined });
  });
  it('a failure clears the drafts, and a new run starts empty', () => {
    const s = play([plan, read1, got1]);
    expect(reset(s)).toEqual(IDLE);
    const again = begin(s, 'DEMO', { id: 'run-1', stage: 'understand' }, T0);
    expect(again).toMatchObject({ live: true, seq: 0, drafts: [] });
    expect(again.parts).toBeUndefined();
  });
  it('the shared state really forgets a run, and only the run it is told about', () => {
    const w = () => useRunWatch.getState();
    w().begin('DEMO', { id: 'run-1', stage: 'understand' });
    for (const e of [plan, read1, got1]) w().preview(e);
    w().setPick('p1-1'); w().togglePin('p1-2'); w().link(false);
    w().land('run-0'); w().leave('run-0');
    expect(w().fail('run-0')).toBe(0);
    expect(w()).toMatchObject({ live: true, linkLost: true, pick: 'p1-1' });
    expect(w().fail('run-1')).toBe(2);
    expect(w()).toMatchObject({ live: false, linkLost: false, drafts: [], cited: [], runId: undefined, parts: undefined, returned: undefined, pick: undefined, pinned: undefined });
    w().begin('DEMO', { id: 'run-2', stage: 'understand' });
    w().preview({ ...plan, runId: 'run-2' }); w().preview({ ...applied, runId: 'run-2' });
    w().land('run-2');
    expect(w()).toMatchObject({ live: false, landRound: 1 });
    expect(w().applied?.createdCount).toBe(1);
    w().begin('DEMO', { id: 'run-3', stage: 'understand' });
    expect(w().applied).toBeUndefined();
  });
});

describe('when the drafts are listed', () => {
  const s = play([plan, read1, got1]);
  it('only once the run has been watched long enough', () => {
    expect(trayShown(s, T0 + SHOW_AFTER_MS - 1)).toBe(false);
    expect(trayShown(s, T0 + SHOW_AFTER_MS)).toBe(true);
  });
  it('not with no drafts, and not after the run', () => {
    expect(trayShown(play([plan, read1]), T0 + 60_000)).toBe(false);
    expect(trayShown(land(s), T0 + 60_000)).toBe(false);
  });
  it('a part never takes over 1.2 seconds to come in', () => {
    for (const n of [1, 2, 20, 21, 300, 1500]) expect(staggerMs(n - 1, n)).toBeLessThanOrEqual(1200);
    expect(staggerMs(3, 10)).toBe(180);
    expect(staggerMs(0, 0)).toBe(0);
  });
});

describe('marks', () => {
  it('pointed at wins over cited, cited wins over being read', () => {
    const s = play([plan, read1, got1, read2]);
    expect([...marksOf(s)]).toEqual([['s2', 'cited'], ['s4', 'reading'], ['s1', 'cited']]);
    expect(marksOf({ ...s, pick: 'p1-2' }).get('s2')).toBe('pick');
    expect(marksOf({ ...s, pinned: 'p1-1' }).get('s1')).toBe('pick');
    expect(marksOf({ ...s, pick: 'p1-2', pinned: 'p1-1' }).get('s1')).toBe('cited');
  });
});

describe('words', () => {
  it('the reading line for one part and for many', () => {
    const base = { readingLabel: '258 sentences of the primary document', part: 1, of: 1, readingSentences: ['s1'] };
    expect(readingLine(base)).toBe('Reading 258 sentences of the primary document. The whole answer arrives at once, so drafts appear when it is done. The sentences are marked in the source panel.');
    expect(readingLine(base, false)).toBe('Reading 258 sentences of the primary document. The whole answer arrives at once, so drafts appear when it is done.');
    expect(readingLine({ readingLabel: 'requirements REQ-013 to REQ-024', part: 2, of: 10, readingSentences: [] })).toBe('Reading requirements REQ-013 to REQ-024. Part 2 of 10.');
    expect(readingLine({ ...base, readingLabel: undefined })).toBeUndefined();
  });
  it('the clock', () => {
    expect(clockText(at(0), T0 + 65_400)).toBe('1:05');
    expect(clockText(at(5000), T0)).toBe('0:00');
  });
  it('counts read as English', () => {
    expect(trayTitle(12)).toBe('12 drafts so far');
    expect(trayTitle(1)).toBe('1 draft so far');
    expect(moreLine(4)).toBe('and 4 more that are not listed here');
    expect(lostLine(12)).toBe(' None of the 12 drafts were saved.');
    expect(lostLine(0)).toBe('');
    expect(savedLine({ createdCount: 3, updatedCount: 2 })).toBe('Saved. 3 new and 2 changed.');
  });
  it('what stands behind a draft', () => {
    expect(backing(draft('a', { sentenceIds: ['s1', 's2'] }))).toBe('2 sentences');
    expect(backing(draft('a', { sentenceIds: ['s1'] }))).toBe('1 sentence');
    expect(backing(draft('a', { sentenceIds: ['1', '2', '3', '4', '5', '6'] }))).toBe('6 or more sentences');
    expect(backing(draft('a', { sentenceIds: ['s1'], inherited: true, fromIds: ['REQ-012', 'REQ-014'] }))).toBe('from REQ-012, REQ-014');
    expect(backing(draft('a', { fromIds: ['R1', 'R2', 'R3', 'R4', 'R5'] }))).toBe('from R1, R2, R3 +2');
    expect(backing(draft('a', { assumption: true }))).toBe('No source');
    expect(kindWord('backlog')).toBe('Epic or story');
  });
});
