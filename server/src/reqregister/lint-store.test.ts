// Tests for the check's server side (lint-store.ts): the gate of design 4.2, the acknowledgement bound to the hash of
// the open warnings, dismissals, the cache per revision, "a read never writes", and the 5,000 row budget.
import { describe, expect, it } from 'vitest';
import type { Finding, LintAck } from '../../../shared/reqregister.ts';
import { registerFixture, seedLargeRegister, seedRegister } from './fixture.ts';
import { bumpRev, loadRegister, tableCounts } from './store.ts';
import { jaccard, lint, lintTokens } from '../../../shared/reqregister-lint.ts';
import { checkRegister, findingsOf, forgetCheck, gateOf, openByRow, saveAck, saveDismissal, deleteDismissal, warningsHashOf } from './lint-store.ts';

const f = (key: string, severity: 'error' | 'warning'): Finding => ({ key, rule: severity === 'error' ? 'requirement-blank' : 'new-for-new-blank', severity, rowIds: ['R-0001'], message: '', dismissible: false });
const ack = (warningsHash: string): LintAck => ({ warningsHash, count: 1, byRole: 'reviewer', at: '2026-12-20T10:00:00.000Z' });

describe('gateOf', () => {
  it('errors block, whatever the warnings and the acknowledgement', () => {
    const g = gateOf([f('a', 'error'), f('b', 'warning')], 0, ack('h'), 'h');
    expect(g).toMatchObject({ state: 'blocked', errors: 1, warnings: 1, acknowledged: null });
  });
  it('no open warning passes', () => {
    expect(gateOf([], 2, null, warningsHashOf([]))).toMatchObject({ state: 'passes', errors: 0, warnings: 0, dismissed: 2 });
  });
  it('open warnings need an acknowledgement bound to their hash', () => {
    const h = warningsHashOf(['b']);
    expect(gateOf([f('b', 'warning')], 0, null, h).state).toBe('needs-acknowledging');
    expect(gateOf([f('b', 'warning')], 0, ack(h), h)).toMatchObject({ state: 'passes-with-warnings', acknowledged: { byRole: 'reviewer' } });
    expect(gateOf([f('b', 'warning')], 0, ack('other'), h).state).toBe('needs-acknowledging');
  });
  it('the hash does not depend on order', () => {
    expect(warningsHashOf(['b', 'a'])).toBe(warningsHashOf(['a', 'b']));
    expect(warningsHashOf(['a'])).not.toBe(warningsHashOf(['a', 'b']));
  });
});

describe('checkRegister on the synthetic register', () => {
  it('blocks with the planted errors, never writes, and caches per revision', async () => {
    const fx = registerFixture();
    try {
      await seedRegister(fx.ctx, fx.pid);
      const before = tableCounts(fx.ctx.db, fx.pid);
      const c = checkRegister(fx.ctx.db, fx.pid);
      expect(tableCounts(fx.ctx.db, fx.pid)).toEqual(before);
      expect(c.gate).toMatchObject({ state: 'blocked', errors: 9 });
      expect(c.checked).toBe(62);
      expect(c.open.length).toBe(c.findings.length);
      expect(findingsOf(fx.ctx.db, fx.pid)).toBe(findingsOf(fx.ctx.db, fx.pid)); // same object: cached
      const first = findingsOf(fx.ctx.db, fx.pid);
      bumpRev(fx.ctx.db, fx.pid);
      expect(findingsOf(fx.ctx.db, fx.pid)).not.toBe(first);
      const byRow = openByRow(c.open);
      expect(byRow.get('R-0038')!.map((x) => x.rule)).toEqual(expect.arrayContaining(['person-name', 'capability-partly-struck']));
    } finally { fx.close(); }
  });

  it('a dismissal moves a dismissible finding out of the open list and changes the warnings hash; restoring puts it back', async () => {
    const fx = registerFixture();
    try {
      await seedRegister(fx.ctx, fx.pid);
      const c0 = checkRegister(fx.ctx.db, fx.pid);
      const dup = c0.open.find((x) => x.rule === 'near-duplicate')!;
      saveDismissal(fx.ctx.db, fx.pid, dup.key, 'Both rows are needed', 'author', 'u1', '2026-12-20T10:00:00.000Z');
      const c1 = checkRegister(fx.ctx.db, fx.pid);
      expect(c1.open.some((x) => x.key === dup.key)).toBe(false);
      expect(c1.dismissed.map((x) => x.key)).toEqual([dup.key]);
      expect(c1.dismissed[0].dismissal).toMatchObject({ byRole: 'author', reason: 'Both rows are needed' });
      expect(c1.gate.dismissed).toBe(1);
      expect(c1.gate.warnings).toBe(c0.gate.warnings - 1);
      expect(c1.gate.warningsHash).not.toBe(c0.gate.warningsHash);
      // A dismissal of a finding that cannot be dismissed is ignored.
      const blank = c0.open.find((x) => x.rule === 'new-for-new-blank')!;
      saveDismissal(fx.ctx.db, fx.pid, blank.key, 'no', 'author', 'u1', '2026-12-20T10:00:00.000Z');
      expect(checkRegister(fx.ctx.db, fx.pid).open.some((x) => x.key === blank.key)).toBe(true);
      expect(deleteDismissal(fx.ctx.db, fx.pid, dup.key)).toBe(true);
      expect(checkRegister(fx.ctx.db, fx.pid).gate.warningsHash).toBe(c0.gate.warningsHash);
    } finally { fx.close(); }
  });

  it('an acknowledgement stands while the open warnings stay the same and is void after any change to them', async () => {
    const fx = registerFixture();
    try {
      await seedRegister(fx.ctx, fx.pid);
      // Clear the errors the way a person would: leave the error rows out of Jira.
      const errs = checkRegister(fx.ctx.db, fx.pid).open.filter((x) => x.severity === 'error').flatMap((x) => x.rowIds);
      const upd = fx.ctx.db.prepare('update reqreg_row set excluded = 1 where project_id = ? and id = ?');
      for (const id of errs) upd.run(fx.pid, id);
      bumpRev(fx.ctx.db, fx.pid);
      const c = checkRegister(fx.ctx.db, fx.pid);
      expect(c.gate.state).toBe('needs-acknowledging');
      saveAck(fx.ctx.db, fx.pid, c.gate.warningsHash!, c.gate.warnings, 'reviewer', 'u2', '2026-12-20T11:00:00.000Z');
      expect(checkRegister(fx.ctx.db, fx.pid).gate).toMatchObject({ state: 'passes-with-warnings', warnings: c.gate.warnings, acknowledged: { byRole: 'reviewer' } });
      // A change that leaves the warnings as they are keeps it.
      bumpRev(fx.ctx.db, fx.pid);
      expect(checkRegister(fx.ctx.db, fx.pid).gate.state).toBe('passes-with-warnings');
      // Fill New for new system on one row: one warning goes, the acknowledgement is void.
      fx.ctx.db.prepare("update reqreg_row set new_for_new = 'Yes' where project_id = ? and id = 'R-0034'").run(fx.pid);
      bumpRev(fx.ctx.db, fx.pid);
      expect(checkRegister(fx.ctx.db, fx.pid).gate.state).toBe('needs-acknowledging');
    } finally { fx.close(); }
  });

  it('is never stale across an import or a replacement', async () => {
    const fx = registerFixture();
    try {
      expect(checkRegister(fx.ctx.db, fx.pid).findings).toEqual([]);
      await seedRegister(fx.ctx, fx.pid);
      const first = checkRegister(fx.ctx.db, fx.pid);
      expect(first.gate).toMatchObject({ state: 'blocked', errors: 9 });
      // A replacement with the hostile rows added: the check follows at once.
      await seedRegister(fx.ctx, fx.pid, { hostile: true });
      const second = checkRegister(fx.ctx.db, fx.pid);
      expect(second.rev).toBeGreaterThan(first.rev);
      expect(second.checked).toBeGreaterThan(first.checked);
    } finally { fx.close(); }
  });

  it('a project with no register passes with nothing found and writes nothing', () => {
    const fx = registerFixture();
    try {
      const before = tableCounts(fx.ctx.db);
      const c = checkRegister(fx.ctx.db, fx.pid);
      expect(c.findings).toEqual([]);
      expect(c.gate.state).toBe('passes');
      expect(tableCounts(fx.ctx.db)).toEqual(before);
    } finally { fx.close(); }
  });
});

describe('budget', () => {
  // Integration fix: measured about 0.8 s alone; the ceiling is 15 s so a loaded machine (the whole suite in parallel)
  // does not fail it. Growth is proven apart, against the cost of comparing every pair on the same machine (below).
  it('checks 5,000 rows within a loaded-machine ceiling of 15 s (cold, no cache; measured about 0.8 s alone)', async () => {
    const fx = registerFixture();
    try {
      await seedLargeRegister(fx.ctx, fx.pid, 5000);
      forgetCheck(fx.ctx.db);
      const t0 = performance.now();
      const c = checkRegister(fx.ctx.db, fx.pid);
      const ms = performance.now() - t0;
      console.log(`[budget] check of 5,000 rows: ${Math.round(ms)} ms, ${c.findings.length} findings`);
      expect(c.checked).toBe(5000);
      expect(ms).toBeLessThan(15_000);
      // The pair rule stopped and said so.
      expect(c.findings.some((x) => x.rule === 'near-duplicate' && x.rowIds.length === 0)).toBe(true);
      expect(c.findings.filter((x) => x.rule === 'near-duplicate' && x.rowIds.length === 2).length).toBeLessThanOrEqual(2000);
      const t1 = performance.now();
      checkRegister(fx.ctx.db, fx.pid);
      expect(performance.now() - t1).toBeLessThan(ms);

      // The whole check (every rule) against the Jaccard of every pair of rows (12.5 million, estimated from 500 rows
      // against all 5,000, times 5), the best of two runs each, taken in turn so load slows both alike. A check that
      // compared every pair would cost at least the whole reference (share 1 or more); measured share about 0.4.
      const reg = loadRegister(fx.ctx.db, fx.pid);
      const sets = reg.rows.map((r) => new Set(lintTokens(r.requirement)));
      const whole = () => { const t = performance.now(); lint({ rows: reg.rows, capabilities: reg.capabilities, flows: reg.flows, featureByRow: reg.featureByRow, features: reg.features }); return performance.now() - t; };
      const allPairs = () => {
        const t = performance.now(); let sum = 0;
        for (let i = 0; i < 500; i++) for (const s of sets) sum += jaccard(sets[i], s);
        expect(sum).toBeGreaterThan(0);
        return (performance.now() - t) * 5;
      };
      let a = Infinity; let b = Infinity;
      for (let k = 0; k < 2; k++) { a = Math.min(a, whole()); b = Math.min(b, allPairs()); }
      console.log(`[budget] check of 5,000 rows ${a.toFixed(0)} ms; every pair (estimated) ${b.toFixed(0)} ms; share ${(a / b).toFixed(2)}`);
      expect(a / b).toBeLessThan(0.8);
    } finally { fx.close(); }
  }, 90_000);
});

describe('the check is given the features (finding 12)', () => {
  it('a feature anchored on a descoped capability names its rows', async () => {
    const fx = registerFixture();
    try {
      await seedRegister(fx.ctx, fx.pid);
      const db = fx.ctx.db;
      db.prepare("insert into reqreg_feature (project_id, id, anchor, seq, name, created_at, updated_at) values (?, 'F-1.3.1-01', '1.3.1', 1, 'Portal', 'x', 'x')").run(fx.pid);
      db.prepare("insert into reqreg_feature_row (project_id, row_id, feature_id) values (?, 'R-0018', 'F-1.3.1-01')").run(fx.pid);
      bumpRev(db, fx.pid);
      const hit = checkRegister(db, fx.pid).findings.filter((x) => x.rule === 'feature-anchor-descoped');
      expect(hit.map((x) => x.rowIds)).toEqual([['R-0018']]);
      expect(hit[0].message).toMatch(/1\.3\.1, which is descoped with 1\.3/);
    } finally { fx.close(); }
  });
});
