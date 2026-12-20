// Pure helpers behind the test wall: state words, the tile's screen-reader label, the counts row, which tiles moved
// between two polls, when a new result has landed, and the full-screen cycle.
import { describe, expect, it } from 'vitest';
import type { TestWall, TileState, WallTile } from '../../shared/wall.ts';
import {
  LEGEND, announcement, countsParts, fmtRun, groupSummary, landed, movedTiles, nextGroup, stateLabel, stateWord, tileAria, verdictWord,
} from '../../web/src/screens/progress/wall-logic.ts';

const zero = (): Record<TileState, number> => ({ passed: 0, failed: 0, blocked: 0, flaky: 0, skipped: 0, 'not-run': 0, reference: 0 });
const t = (testId: string, state: TileState, extra: Partial<WallTile> = {}): WallTile => ({ testId, title: `Title ${testId}`, state, priority: 'medium', storyIds: [], reqIds: [], ...extra });
const wall = (tiles: WallTile[], extra: Partial<TestWall> = {}): TestWall => {
  const counts = zero();
  for (const x of tiles) counts[x.state]++;
  return {
    evidence: 'real', verdict: { ready: false, sentence: 'Not yet.' }, groups: [{ key: '1 Receive', title: 'Receive', tiles, counts }], counts, total: tiles.length,
    moved: { passed: 0, failed: 0, newlyRun: 0, total: 0 }, changeLine: 'No change since 14 Dec.', at: '2026-12-15T10:00:00Z', latestRunId: 'r1', ...extra,
  };
};

describe('words', () => {
  it('names every state in the legend, with reference never called a plain pass', () => {
    expect(LEGEND.map((l) => l.state)).toEqual(['passed', 'failed', 'blocked', 'flaky', 'skipped', 'not-run', 'reference']);
    expect(stateWord('not-run')).toBe('not run');
    expect(stateWord('reference')).toBe('passed against the reference only');
    expect(stateLabel('reference')).toBe('Reference only');
    expect(verdictWord(true)).toBe('READY');
    expect(verdictWord(false)).toBe('NOT READY');
  });
  it('labels a tile the way a screen reader should say it', () => {
    expect(tileAria(t('TC-0104', 'failed', { title: 'Reject a short file', priority: 'critical' }))).toBe('TC-0104, Reject a short file: failed. Critical.');
    expect(tileAria(t('TC-0002', 'passed', { changed: { from: 'failed', at: '2026-12-15T09:00:00Z' } }))).toBe('TC-0002, Title TC-0002: passed. Medium. Changed, was failed.');
  });
  it('builds the counts row in legend order and leaves out states nobody has', () => {
    const c = { ...zero(), passed: 12, 'not-run': 40, failed: 2, reference: 3 };
    expect(countsParts(c).map((p) => `${p.n} ${p.text}`)).toEqual(['12 passed', '2 failed', '40 not run', '3 reference only']);
  });
  it('sums a group up for its heading', () => {
    const w = wall([t('TC-1', 'passed'), t('TC-2', 'failed'), t('TC-3', 'not-run')]);
    expect(groupSummary(w.groups[0])).toBe('3 tests, 1 passed, 1 failed');
    expect(groupSummary({ ...w.groups[0], tiles: [t('TC-1', 'not-run')], counts: { ...zero(), 'not-run': 1 } })).toBe('1 test');
  });
});

describe('live refresh', () => {
  it('finds the tiles that changed between two polls', () => {
    const a = wall([t('TC-1', 'not-run'), t('TC-2', 'passed'), t('TC-3', 'failed')]);
    const b = wall([t('TC-1', 'failed'), t('TC-2', 'passed'), t('TC-3', 'passed'), t('TC-4', 'passed')], { latestRunId: 'r2' });
    expect(movedTiles(undefined, b)).toEqual([]);
    expect(movedTiles(a, b)).toEqual(['TC-1', 'TC-3']);
  });
  it('says a result landed when the latest run or a tile changed, never on the time alone', () => {
    const a = wall([t('TC-1', 'passed')]);
    expect(landed(undefined, a)).toBe(false);
    expect(landed(a, { ...a, at: '2026-12-15T10:00:15Z' })).toBe(false);
    expect(landed(a, { ...a, latestRunId: 'r2' })).toBe(true);
    expect(landed(a, wall([t('TC-1', 'failed')]))).toBe(true);
  });
  it('announces the change line politely', () => {
    const w = wall([t('TC-1', 'passed')], { changeLine: 'Since 14 Dec: 1 more passed.' });
    expect(announcement(w, 1)).toBe('New results. 1 tile changed. Since 14 Dec: 1 more passed.');
    expect(announcement(w, 0)).toBe('New results. Since 14 Dec: 1 more passed.');
  });
});

describe('full screen', () => {
  it('cycles through the groups and wraps', () => {
    expect(nextGroup(0, 3)).toBe(1);
    expect(nextGroup(2, 3)).toBe(0);
    expect(nextGroup(0, 0)).toBe(0);
  });
  it('formats a run time and leaves a missing one empty', () => {
    expect(fmtRun()).toBe('');
    expect(fmtRun('not a date')).toBe('');
    expect(fmtRun('2026-12-15T09:05:00Z')).toMatch(/^\d{1,2} Dec, \d\d:05$/);
  });
});
