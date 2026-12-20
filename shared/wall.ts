// Test wall: one tile per test case, grouped by capability, made for a screen in the team room. Shared by the server
// and the web app.
//
// API (under /api/projects/:key):
//   GET /wall   -> TestWall   (any signed-in role)
//
// Honesty rules (the app's evidence rule): a tile is green only when the latest matched result from the team's own
// system passed. A pass that rests on the shipped reference run of the sample, or on a reference validator, is
// 'reference' and drawn hatched, never green. Figures and the verdict are the dashboard's own (GET /dashboard), so the
// wall and the Test progress screen can never disagree.
import type { ResultStatus } from './types.ts';

export type TileState = 'passed' | 'failed' | 'blocked' | 'flaky' | 'skipped' | 'not-run' | 'reference';

export interface WallTile {
  testId: string;                 // TC-0104
  title: string;
  state: TileState;
  /** The raw latest status behind a 'reference' tile (it passed, but only against the reference). */
  rawStatus?: ResultStatus;
  priority: 'critical' | 'high' | 'medium' | 'low';
  lastRunAt?: string;
  /** The latest result's message for a failed or blocked test, clipped to one line. */
  message?: string;
  storyIds: string[];
  reqIds: string[];
  /** Set when the tile changed state since the start of the previous calendar day of results (see TestWall.since). */
  changed?: { from: TileState; at: string };
}

export interface WallGroup {
  /** Capability number and title ("2.1 Receive the file"), or "Not linked to a capability". */
  key: string;
  title: string;
  tiles: WallTile[];
  counts: Record<TileState, number>;
}

export interface TestWall {
  /** 'real': results from the team's system; 'sample': the shipped reference run only; 'none': nothing has run. */
  evidence: 'real' | 'sample' | 'none';
  verdict: { ready: boolean; sentence: string };
  groups: WallGroup[];
  counts: Record<TileState, number>;
  total: number;
  /** The daily change line: compared with the state at `since` (the start of the latest results day before today's). */
  since?: string;
  moved: { passed: number; failed: number; newlyRun: number; total: number };
  /** One sentence for the screen, e.g. "Since yesterday: 12 more passed, 2 newly failed." */
  changeLine: string;
  /** When this view was computed; the screen refreshes on its own. */
  at: string;
  /** The id of the latest run, so the screen can tell when a new result has landed. */
  latestRunId?: string;
}
