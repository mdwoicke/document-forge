// Pure helpers behind the Exit criteria form, the sample-only controls and the Jira tab's last connection result.
import { describe, expect, it, beforeEach } from 'vitest';
import { EXIT_DEFAULTS, exitDraftChanged, exitDraftOf, exitSummary, isSampleProject, parseExitDraft } from '../../web/src/screens/progress/exitCriteria.ts';
import { forgetTests, lastTest, rememberTest, testedWhen } from '../../web/src/screens/jira/lastConnection.ts';

describe('isSampleProject', () => {
  it('is true only for the shipped sample, and only once the loaded project matches the address', () => {
    expect(isSampleProject({ key: 'HEFI', sample: true }, 'HEFI')).toBe(true);
    expect(isSampleProject({ key: 'VEEF', sample: false }, 'VEEF')).toBe(false);
    expect(isSampleProject({ key: 'VEEF' }, 'VEEF')).toBe(false);
    expect(isSampleProject(undefined, 'HEFI')).toBe(false);
    // the store still holds the sample while a real project's page opens
    expect(isSampleProject({ key: 'HEFI', sample: true }, 'VEEF')).toBe(false);
  });
});

describe('exit criteria form', () => {
  it('starts from the saved values, or the defaults', () => {
    expect(exitDraftOf()).toEqual({ minExecutedPct: '95', minPassPct: '95', maxOpenCritical: '0', maxOpenHigh: '2', maxFlaky: '3', requireAllMustHaveCovered: true });
    expect(exitDraftOf({ minPassPct: 90 }).minPassPct).toBe('90');
  });
  it('accepts percentages 0 to 100 and whole counts of 0 or more', () => {
    const ok = parseExitDraft({ ...exitDraftOf(), minExecutedPct: '100', minPassPct: '0', maxOpenHigh: '5', requireAllMustHaveCovered: false });
    expect(ok).toEqual({ ok: true, value: { ...EXIT_DEFAULTS, minExecutedPct: 100, minPassPct: 0, maxOpenHigh: 5, requireAllMustHaveCovered: false } });
  });
  it('refuses out-of-range or empty values with a plain reason', () => {
    expect(parseExitDraft({ ...exitDraftOf(), minPassPct: '101' })).toEqual({ ok: false, problem: 'Pass rate must be a percentage from 0 to 100.' });
    expect(parseExitDraft({ ...exitDraftOf(), minExecutedPct: '-1' })).toEqual({ ok: false, problem: 'Tests executed must be a percentage from 0 to 100.' });
    expect(parseExitDraft({ ...exitDraftOf(), minExecutedPct: '' })).toMatchObject({ ok: false });
    expect(parseExitDraft({ ...exitDraftOf(), maxOpenCritical: '-1' })).toEqual({ ok: false, problem: 'Open critical defects must be a whole number, 0 or more.' });
    expect(parseExitDraft({ ...exitDraftOf(), maxFlaky: '1.5' })).toEqual({ ok: false, problem: 'Flaky tests must be a whole number, 0 or more.' });
  });
  it('knows when something changed', () => {
    expect(exitDraftChanged(exitDraftOf(EXIT_DEFAULTS), EXIT_DEFAULTS)).toBe(false);
    expect(exitDraftChanged({ ...exitDraftOf(EXIT_DEFAULTS), maxOpenHigh: '3' }, EXIT_DEFAULTS)).toBe(true);
    expect(exitDraftChanged({ ...exitDraftOf(EXIT_DEFAULTS), requireAllMustHaveCovered: false }, EXIT_DEFAULTS)).toBe(true);
  });
  it('summarises the bar in plain words', () => {
    expect(exitSummary({ ...EXIT_DEFAULTS, maxOpenCritical: 1, requireAllMustHaveCovered: false })).toEqual([
      'at least 95% of tests executed', 'at least 95% of executed tests pass', 'at most 1 open critical defect',
      'at most 2 open high defects', 'at most 3 flaky tests', 'must-have coverage not required',
    ]);
  });
});

describe('last Jira connection test', () => {
  beforeEach(() => forgetTests());
  it('is empty until a test is remembered, then kept per project', () => {
    expect(lastTest('HEFI')).toBeUndefined();
    rememberTest('HEFI', { kind: 'down', message: 'unreachable' }, new Date('2026-12-14T15:41:00Z'));
    expect(lastTest('HEFI')).toEqual({ state: { kind: 'down', message: 'unreachable' }, at: '2026-12-14T15:41:00.000Z' });
    expect(lastTest('VEEF')).toBeUndefined();
  });
  it('says when it was tested', () => {
    const at = new Date(2026, 11, 14, 9, 41);
    expect(testedWhen(at.toISOString(), new Date(2026, 11, 14, 12, 0))).toBe('Last tested at 9:41 AM');
    expect(testedWhen(at.toISOString(), new Date(2026, 11, 15, 12, 0))).toBe('Last tested on Dec 14 at 9:41 AM');
  });
});
