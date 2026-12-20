// Test support for the question queue: the shared holds project ("Juniper Row Lockers", all invented; the table of its
// questions is in ../holds/fixture.ts) with its questions moved back in time, so every age has a known answer.
// Tests only. The app itself never changes a creation date or a history row.
import type { SeededProject } from '../tracelinks/fixture.ts';

/** The day the tests take as today: Wednesday 16 December 2026, at noon. */
export const NOW = new Date('2026-12-16T12:00:00.000Z');
export const at = (day: string) => `${day}T09:00:00.000Z`;

/** Move a question's creation, and the times of its changes (by the rev each one replaced), to the days given. */
export function backdate(fx: SeededProject, id: string, created: string, changes: Record<number, string> = {}): void {
  const { db } = fx.ctx;
  db.prepare('update nodes set created_at = ? where project_id = ? and id = ?').run(at(created), fx.pid, id);
  for (const r of db.prepare('select rev, snapshot from node_history where project_id = ? and id = ?').all(fx.pid, id) as { rev: number; snapshot: string }[]) {
    db.prepare('update node_history set snapshot = ?, at = ? where project_id = ? and id = ? and rev = ?')
      .run(JSON.stringify({ ...JSON.parse(r.snapshot), createdAt: at(created) }), at(changes[r.rev] ?? created), fx.pid, id, r.rev);
  }
}

/**
 * The ages used by the tests, counted to NOW (working days):
 *   Q-01 raised  3 Dec: 9        Q-02 raised 24 Nov: 15, assumed 10 Dec      Q-03 raised 1 Dec: 11, assumed 2 Dec
 *   Q-05 raised 16 Dec: 0        Q-06 raised 24 Nov: 15, re-addressed 14 Dec: 2
 *   Q-07 raised 14 Dec: 2        Q-09 no usable creation date                Q-10 raised 8 Dec: 6      Q-11 raised 8 Dec: 6
 */
export function ageQuestions(fx: SeededProject): void {
  backdate(fx, 'Q-01', '2026-12-03');
  backdate(fx, 'Q-02', '2026-11-24', { 1: '2026-12-10' });
  backdate(fx, 'Q-03', '2026-12-01', { 1: '2026-12-02' });
  backdate(fx, 'Q-04', '2026-12-01', { 1: '2026-12-02' });
  backdate(fx, 'Q-05', '2026-12-16');
  backdate(fx, 'Q-06', '2026-11-24', { 1: '2026-12-14' });
  backdate(fx, 'Q-07', '2026-12-14');
  fx.ctx.db.prepare("update nodes set created_at = '' where project_id = ? and id = 'Q-09'").run(fx.pid);
  backdate(fx, 'Q-10', '2026-12-08');
  backdate(fx, 'Q-11', '2026-12-08');
}
