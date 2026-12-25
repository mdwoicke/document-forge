// The Jira hierarchy profile (design 6.2): the default until a person saves, the checks on a saved profile, the level map
// with the label fallback, and a stored profile that no longer passes falling back to the default.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAX_SUBTASKS, MAX_SUBTASK_NAME, defaultProfile, type RegisterJiraProfile } from '../../../shared/reqregister.ts';
import { registerFixture, type RegisterFixture } from './fixture.ts';
import { changedFields, levelPlan, loadProfile, parseProfile, profileProblems, saveProfile, subtasksFor, typeLevels } from './profile.ts';
import { tableCounts } from './store.ts';

let fx: RegisterFixture;
beforeAll(() => { fx = registerFixture(); });
afterAll(() => fx?.close());

const def = (): RegisterJiraProfile => defaultProfile('VCDP', 'Veterans Community Dental Program');
const withP = (over: Partial<RegisterJiraProfile>) => ({ ...def(), ...over });

describe('defaults and loading', () => {
  it('uses the default until a person saves, and a read writes nothing', () => {
    const before = tableCounts(fx.ctx.db);
    const l = loadProfile(fx.ctx.db, fx.pid, fx.key, 'Register test');
    expect(l).toMatchObject({ saved: false, updatedAt: null, storedProblem: null });
    expect(l.profile).toEqual(defaultProfile(fx.key, 'Register test'));
    expect(l.profile.subtasks).toEqual({ dev: ['Development', 'QA', 'UAT'], config: ['Configuration', 'QA', 'UAT'], 'business-process': ['UAT'] });
    expect(tableCounts(fx.ctx.db)).toEqual(before);
  });
  it('reads a saved profile back, and falls back to the default when the stored one no longer passes', () => {
    const p = withP({ emptyEpics: false });
    saveProfile(fx.ctx.db, fx.pid, p, 'author', '2026-12-20T10:00:00.000Z');
    expect(loadProfile(fx.ctx.db, fx.pid, 'VCDP', 'x')).toMatchObject({ saved: true, updatedByRole: 'author', profile: { emptyEpics: false } });
    fx.ctx.db.prepare('update reqreg_profile set profile = ? where project_id = ?').run(JSON.stringify({ ...p, projectKey: 'lower' }), fx.pid);
    const l = loadProfile(fx.ctx.db, fx.pid, 'VCDP', 'x');
    expect(l.saved).toBe(false);
    expect(l.storedProblem).toMatch(/no longer passes the checks/);
    expect(l.profile.emptyEpics).toBe(true);
  });
});

describe('the checks on a saved profile', () => {
  it('passes the default', () => { expect(profileProblems(def())).toEqual([]); });
  it('refuses type names that are blank, too long or on two lines', () => {
    expect(profileProblems(withP({ epicType: '  ' })).join(' ')).toMatch(/cannot be blank/);
    expect(profileProblems(withP({ storyType: 'x'.repeat(61) })).join(' ')).toMatch(/at most 60/);
    expect(profileProblems(withP({ subtaskType: 'Sub\ntask' })).join(' ')).toMatch(/one line/);
  });
  it('keeps the sub-task lists within their limits', () => {
    expect(profileProblems(withP({ subtasks: { ...def().subtasks, dev: Array(MAX_SUBTASKS + 1).fill('A') } })).join(' ')).toMatch(/at most 8 names/);
    expect(profileProblems(withP({ subtasks: { ...def().subtasks, config: ['x'.repeat(MAX_SUBTASK_NAME + 1)] } })).join(' ')).toMatch(/at most 60/);
    expect(profileProblems(withP({ subtasks: { dev: [], config: [], 'business-process': [] } }))).toEqual([]);
  });
  it('refuses labels with spaces and a key not shaped like a Jira key', () => {
    expect(profileProblems(withP({ extraLabels: ['two words'] })).join(' ')).toMatch(/no spaces/);
    expect(profileProblems(withP({ extraLabels: ['-starts-with-dash'] })).join(' ')).toMatch(/starting with a letter or digit/);
    for (const k of ['vcdp', 'V', '1ABC', 'TOO_LONG_KEY', 'A-B']) expect(profileProblems(withP({ projectKey: k })).length, k).toBeGreaterThan(0);
    expect(profileProblems(withP({ projectKey: 'AB_12' }))).toEqual([]);
  });
  it('refuses two levels sharing a type, but lets a story and a feature anchor share one', () => {
    expect(profileProblems(withP({ epicType: 'Story' })).join(' ')).toMatch(/used for two levels/);
    expect(profileProblems(withP({ parentEpic: { mode: 'issue', type: 'epic' } })).join(' ')).toMatch(/used for two levels/);
    expect(profileProblems(withP({ parentEpic: { mode: 'label', type: 'Epic' } }))).toEqual([]); // a label has no type in the file
    expect(profileProblems(withP({ featureAnchorType: 'Story' }))).toEqual([]);
  });
  it('refuses a Solution field named like another column', () => {
    expect(profileProblems(withP({ solution: { as: 'field', fieldName: 'labels' } })).join(' ')).toMatch(/another column/);
  });
  it('trims names and drops repeated labels and synced types', () => {
    const r = parseProfile(withP({ epicType: '  Epic  ', extraLabels: ['a', 'a', 'b'], syncedTypes: ['Epic', 'epic', 'Initiative'] }));
    expect(r.ok && r.profile).toMatchObject({ epicType: 'Epic', extraLabels: ['a', 'b'], syncedTypes: ['Epic', 'Initiative'] });
  });
});

describe('the level map', () => {
  it('shifts levels down when a level is a label', () => {
    expect(levelPlan(def())).toEqual({ initiative: 3, parentEpic: 2, epic: 1, story: 0, subtask: -1 });
    expect(levelPlan(withP({ parentEpic: { mode: 'label', type: 'Parent Epic' } }))).toMatchObject({ initiative: 2, parentEpic: null });
    expect(levelPlan(withP({ initiative: { name: 'x', mode: 'label', type: 'Initiative' } }))).toMatchObject({ initiative: null, parentEpic: 2 });
    expect(typeLevels(def())).toEqual({ initiative: 3, 'parent epic': 2, epic: 1, story: 0, 'sub-task': -1 });
    expect(typeLevels(withP({ initiative: { name: 'x', mode: 'label', type: 'Initiative' }, parentEpic: { mode: 'label', type: 'Parent Epic' } }))).toEqual({ epic: 1, story: 0, 'sub-task': -1 });
  });
  it('gives sub-tasks per Solution and none for blank', () => {
    expect(subtasksFor(def(), 'business-process')).toEqual(['UAT']);
    expect(subtasksFor(def(), null)).toEqual([]);
  });
  it('names changed fields only, never values', () => {
    expect(changedFields(def(), withP({ emptyEpics: false, subtasks: { ...def().subtasks, dev: ['A'] } }))).toEqual(['emptyEpics', 'subtasks.dev']);
  });
});
