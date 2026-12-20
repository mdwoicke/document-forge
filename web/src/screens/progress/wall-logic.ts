// Pure helpers behind the test wall (TestWall.tsx): the words for each state, a tile's screen-reader label, the counts
// row, which tiles moved between two polls, when to announce, and the full-screen cycle through capability groups.
import type { TestWall, TileState, WallGroup, WallTile } from '@shared/wall.ts';

/** Legend order: the states a test lead looks for first. */
export const LEGEND: { state: TileState; label: string; hint: string }[] = [
  { state: 'passed', label: 'Passed', hint: 'The latest result from your system passed.' },
  { state: 'failed', label: 'Failed', hint: 'The latest result failed.' },
  { state: 'blocked', label: 'Blocked', hint: 'Someone could not run it, and said why.' },
  { state: 'flaky', label: 'Flaky', hint: 'It passes and fails by turns.' },
  { state: 'skipped', label: 'Skipped', hint: 'The latest run skipped it.' },
  { state: 'not-run', label: 'Not run', hint: 'No result yet.' },
  { state: 'reference', label: 'Reference only', hint: 'It passed only against the reference, not your system. Drawn hatched, never green.' },
];

const WORD: Record<TileState, string> = {
  passed: 'passed', failed: 'failed', blocked: 'blocked', flaky: 'flaky', skipped: 'skipped', 'not-run': 'not run', reference: 'passed against the reference only',
};
export const stateWord = (s: TileState) => WORD[s];
export const stateLabel = (s: TileState) => LEGEND.find((l) => l.state === s)!.label;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "TC-0104, Reject a short file: failed. Critical." plus what it was, when it changed since the day before. */
export function tileAria(t: WallTile): string {
  const base = `${t.testId}, ${t.title}: ${WORD[t.state]}. ${cap(t.priority)}.`;
  return t.changed ? `${base} Changed, was ${WORD[t.changed.from]}.` : base;
}

/** The counts row, in legend order, leaving out states nobody has: "12 passed · 2 failed · 40 not run". */
export function countsParts(counts: Record<TileState, number>): { state: TileState; n: number; text: string }[] {
  return LEGEND.filter((l) => counts[l.state] > 0).map((l) => ({ state: l.state, n: counts[l.state], text: l.state === 'reference' ? 'reference only' : WORD[l.state] }));
}

/** The group heading's summary: "12 tests, 10 passed". */
export function groupSummary(g: WallGroup): string {
  const n = g.tiles.length;
  const passed = g.counts.passed;
  return `${n} ${n === 1 ? 'test' : 'tests'}${passed ? `, ${passed} passed` : ''}${g.counts.failed ? `, ${g.counts.failed} failed` : ''}`;
}

export const verdictWord = (ready: boolean) => (ready ? 'READY' : 'NOT READY');

/** Map of test id to state, for comparing two polls. */
export function stateMap(w: TestWall | undefined): Map<string, TileState> {
  return new Map((w?.groups ?? []).flatMap((g) => g.tiles.map((t) => [t.testId, t.state] as const)));
}

/** Test ids whose state differs between two polls (new tests count; removed tests do not). */
export function movedTiles(prev: TestWall | undefined, next: TestWall): string[] {
  if (!prev) return [];
  const before = stateMap(prev);
  return [...stateMap(next)].filter(([id, s]) => before.has(id) && before.get(id) !== s).map(([id]) => id);
}

/** A new result landed: the latest run changed, or a tile changed state. `at` alone changes on every poll and says nothing. */
export function landed(prev: TestWall | undefined, next: TestWall): boolean {
  if (!prev) return false;
  return prev.latestRunId !== next.latestRunId || movedTiles(prev, next).length > 0;
}

/** The polite announcement when a new result lands. */
export function announcement(next: TestWall, moved: number): string {
  return `New results. ${moved ? `${moved} ${moved === 1 ? 'tile' : 'tiles'} changed. ` : ''}${next.changeLine}`;
}

/** The next capability group in the full-screen cycle (wraps). */
export const nextGroup = (i: number, n: number) => (n <= 0 ? 0 : (i + 1) % n);
export const CYCLE_MS = 8000;
export const POLL_MS = 15000;

/** "15 Dec, 09:40" in the viewer's time zone; empty for a test that has not run. */
export function fmtRun(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getDate()} ${d.toLocaleString('en-GB', { month: 'short' })}, ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export const SAMPLE_BANNER = 'These are the reference results shipped with the sample, not results from your system. Passes are drawn hatched.';
