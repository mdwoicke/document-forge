// Pure logic of Register > Check: sections per rule with errors first, the banner's words for each gate state, who may
// do what and why not, windowing of long lists, row links, reasons, and the offline preview's invented check.
import { describe, expect, it } from 'vitest';
import type { Finding, Gate } from '../../shared/reqregister.ts';
import {
  PAGE, bannerText, canAcknowledge, canDismiss, canFix, fixLabel, fixResult, reasonProblem, rowHref, sectionsOf, whyNot, windowed,
} from '../../web/src/screens/register/check-logic.ts';
import { preview } from '../../web/src/screens/register/check-api.ts';

const f = (rule: Finding['rule'], severity: Finding['severity'], rowIds: string[], extra: Partial<Finding> = {}): Finding => ({ key: `${rule}:${rowIds.join('-')}`, rule, severity, rowIds, message: 'm', dismissible: false, ...extra });
const gate = (state: Gate['state'], extra: Partial<Gate> = {}): Gate => ({ state, errors: 0, warnings: 0, dismissed: 0, warningsHash: 'h', acknowledged: null, ...extra });

describe('sectionsOf', () => {
  it('one section per rule, errors first, each in the order of the rules, with row counts', () => {
    const s = sectionsOf([
      f('new-for-new-blank', 'warning', ['R-0003']), f('requirement-blank', 'error', ['R-0001']),
      f('near-duplicate', 'warning', ['R-0001', 'R-0002']), f('near-duplicate', 'warning', ['R-0002', 'R-0004']), f('solution-unknown', 'error', ['R-0005', 'R-0006']),
    ]);
    expect(s.map((x) => x.rule)).toEqual(['requirement-blank', 'solution-unknown', 'near-duplicate', 'new-for-new-blank']);
    expect(s.map((x) => x.severity)).toEqual(['error', 'error', 'warning', 'warning']);
    expect(s[2]).toMatchObject({ rowCount: 3, title: 'Near-duplicates' });
    expect(s[2].findings).toHaveLength(2);
    expect(s[0].meaning.length).toBeGreaterThan(20);
    expect(sectionsOf([])).toEqual([]);
  });
});

describe('bannerText', () => {
  it('blocked is red with the error count', () => {
    const b = bannerText(gate('blocked', { errors: 9, warnings: 3 }));
    expect(b).toMatchObject({ tone: 'red', title: 'Blocked: 9 errors must be fixed before the Jira file can be made' });
    expect(b.detail).toMatch(/also 3 warnings/);
    expect(bannerText(gate('blocked', { errors: 1 })).title).toBe('Blocked: 1 error must be fixed before the Jira file can be made');
  });
  it('needs acknowledging and passes with warnings are amber; passes is green', () => {
    expect(bannerText(gate('needs-acknowledging', { warnings: 12 }))).toMatchObject({ tone: 'amber', title: 'Passes with 12 warnings, not yet acknowledged' });
    const p = bannerText(gate('passes-with-warnings', { warnings: 1, acknowledged: { byRole: 'reviewer', at: '2026-12-20T10:00:00Z' } }));
    expect(p).toMatchObject({ tone: 'amber', title: 'Passes with 1 warning' });
    expect(p.detail).toMatch(/by the reviewer role on 2026-12-20/);
    expect(bannerText(gate('passes'))).toMatchObject({ tone: 'green', title: 'Passes' });
    expect(bannerText(gate('passes', { dismissed: 2 })).detail).toMatch(/2 findings are dismissed/);
  });
  it('each state has its own shape, so colour is not the only signal, and no em dash', () => {
    const shapes = new Set((['blocked', 'needs-acknowledging', 'passes'] as const).map((s) => bannerText(gate(s, { errors: 1, warnings: 1 })).shape));
    expect(shapes.size).toBe(3);
    for (const s of ['blocked', 'needs-acknowledging', 'passes-with-warnings', 'passes'] as const) {
      const b = bannerText(gate(s, { errors: 2, warnings: 2 }));
      expect(`${b.title} ${b.detail}`).not.toMatch(/\u2014/);
    }
  });
});

describe('roles', () => {
  it('fix and dismiss: author and admin; acknowledge: reviewer too; reasons for the others', () => {
    expect([canFix('admin'), canFix('author'), canFix('reviewer'), canFix('viewer'), canFix(undefined)]).toEqual([true, true, false, false, false]);
    expect(canDismiss('reviewer')).toBe(false);
    expect([canAcknowledge('reviewer'), canAcknowledge('viewer')]).toEqual([true, false]);
    expect(whyNot('fix', 'author')).toBeUndefined();
    expect(whyNot('fix', 'reviewer')).toMatch(/author or admin/);
    expect(whyNot('dismiss', 'viewer')).toMatch(/dismiss/);
    expect(whyNot('acknowledge', 'reviewer')).toBeUndefined();
    expect(whyNot('acknowledge', 'viewer')).toMatch(/reviewer, author or admin/);
  });
});

describe('windowing, links and words', () => {
  it('shows 50 at a time', () => {
    const items = Array.from({ length: 123 }, (_, i) => i);
    expect(windowed(items, PAGE)).toMatchObject({ more: 73, next: 50 });
    expect(windowed(items, PAGE).items).toHaveLength(50);
    expect(windowed(items, 100)).toMatchObject({ more: 23, next: 23 });
    expect(windowed(items, 150)).toMatchObject({ more: 0 });
  });
  it('links a row to the Rows tab', () => {
    expect(rowHref('REG 1', 'R-0001')).toBe('#/p/REG%201/register/rows/R-0001');
  });
  it('a reason is 1 to 500 characters', () => {
    expect(reasonProblem('  ')).toMatch(/Say why/);
    expect(reasonProblem('x'.repeat(501))).toMatch(/at most 500/);
    expect(reasonProblem('A system, not a person')).toBeUndefined();
  });
  it('fix labels and results', () => {
    expect(fixLabel(f('solution-spelling', 'warning', ['R-1', 'R-2'], { fix: { kind: 'normalise', count: 8 } }))).toBe('Normalise 8 rows');
    expect(fixLabel(f('solution-unknown', 'error', ['R-1'], { fix: { kind: 'set-solution', fromText: 'TBD', count: 1 } }))).toBe('Set the row typed this way to');
    expect(fixLabel(f('solution-unknown', 'error', ['R-1', 'R-2'], { fix: { kind: 'set-solution', fromText: 'TBD', count: 2 } }))).toBe('Set all 2 rows typed this way to');
    expect(fixLabel(f('new-for-new-blank', 'warning', ['R-1']))).toBeUndefined();
    expect(fixResult('normalise', 8, gate('blocked', { errors: 6 }))).toBe('Solution spelling normalised on 8 rows. The check ran again: Blocked: 6 errors must be fixed before the Jira file can be made.');
  });
});

describe('the offline preview', () => {
  it('is a small invented check with errors, warnings and a dismissed finding', () => {
    const p = preview();
    expect(p.hasRegister).toBe(true);
    expect(p.gate.state).toBe('blocked');
    expect(p.open.filter((x) => x.severity === 'error')).toHaveLength(p.gate.errors);
    expect(p.open.filter((x) => x.severity === 'warning')).toHaveLength(p.gate.warnings);
    expect(p.dismissed).toHaveLength(1);
    for (const x of [...p.open, ...p.dismissed]) for (const id of x.rowIds) expect(p.rows[id]).toBeTruthy();
  });
});
