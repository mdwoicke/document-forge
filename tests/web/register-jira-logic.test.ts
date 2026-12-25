// Pure logic of Register > Jira file: the five levels in words with "as a label", why a download is off, the synced
// warning and its confirmation, who may switch shared Jira mode, the profile checks, and the sub-task list moves.
import { describe, expect, it } from 'vitest';
import { defaultProfile, type RegisterJiraProfile } from '../../shared/reqregister.ts';
import {
  addItem, copyProfile, downloadBlockReason, fileNameOf, labelProblem, leftOutLines, levelCountWords, levelLines, moveItem, pageLabel,
  previewBlockedText, profileProblems, removeItem, rowLabels, sameProfile, sharedSwitchReason, splitList, subtaskSentence, syncedConfirmLabel, syncedTotal,
  syncedWarning, verbatimLines, type JiraFileState, type Refusal,
} from '../../web/src/screens/register/jirafile-logic.ts';

const profile = (fn: (p: RegisterJiraProfile) => void = () => {}) => { const p = defaultProfile('VCDP', 'Harbour Plan'); fn(p); return p; };
const counts = { initiatives: 1, parentEpics: 3, epics: 8, emptyEpics: 0, featureAnchors: 0, stories: 56, subtasks: 150 };

describe('levels', () => {
  it('lists five levels in order with counts and types', () => {
    const ls = levelLines({ profile: profile(), counts, labelCounts: { initiative: 0, parentEpic: 0 } });
    expect(ls.map((l) => l.id)).toEqual(['initiative', 'parent-epic', 'epic', 'story', 'subtask']);
    expect(ls.map((l) => l.count)).toEqual([1, 3, 8, 56, 150]);
    expect(ls.every((l) => !l.asLabel)).toBe(true);
    expect(levelCountWords(ls[0])).toBe('1 initiative');
    expect(levelCountWords(ls[3])).toBe('56 stories');
  });
  it('says "as a label" when a level is a label, with the label count', () => {
    const p = profile((x) => { x.initiative.mode = 'label'; x.parentEpic.mode = 'label'; });
    const ls = levelLines({ profile: p, counts: { ...counts, initiatives: 0, parentEpics: 0 }, labelCounts: { initiative: 1, parentEpic: 3 } });
    expect(ls[0].asLabel && ls[1].asLabel).toBe(true);
    expect(ls[0].type).toBeNull();
    expect(levelCountWords(ls[1])).toBe('3 labels, as a label');
    expect(ls[1].detail).toMatch(/label/);
  });
  it('mentions empty epics and feature anchors', () => {
    const ls = levelLines({ profile: profile(), counts: { ...counts, emptyEpics: 2, featureAnchors: 1 }, labelCounts: { initiative: 0, parentEpic: 0 } });
    expect(ls[2].detail).toMatch(/2 epics have no stories/);
    expect(ls[2].detail).toMatch(/1 feature anchor/);
  });
  it('left out lines keep only reasons with rows', () => {
    const z = { count: 0, ids: [] as string[] };
    const lines = leftOutLines({ leftOut: { excluded: { count: 2, ids: ['R-0001', 'R-0002'] }, blank: z, descoped: { count: 1, ids: ['R-0009'] }, 'no-capability': z, 'not-on-map': z, 'top-level': z, 'no-epic': z } });
    expect(lines.map((l) => l.reason)).toEqual(['excluded', 'descoped']);
    expect(lines[0].words).toMatch(/left out/);
  });
});

describe('rows left out, word for word and the refused preview (fix round B)', () => {
  const z = { count: 0, ids: [] as string[] };
  it('says rows a person left out are a decision, with the count', () => {
    const lines = leftOutLines({ leftOut: { excluded: { count: 2, ids: ['R-0001', 'R-0002'] }, blank: z, descoped: z, 'no-capability': z, 'not-on-map': z, 'top-level': z, 'no-epic': { count: 1, ids: ['R-0003'] } } });
    expect(lines[0].words).toBe("rows left out by a person's decision");
    expect(leftOutLines({ leftOut: { excluded: { count: 1, ids: ['R-0001'] }, blank: z, descoped: z, 'no-capability': z, 'not-on-map': z, 'top-level': z, 'no-epic': z } })[0].words).toBe("row left out by a person's decision");
    expect(lines[1].reason).toBe('no-epic');
  });
  it('lists the no-format rows as a note and the ones that may differ as a warning, with their ids', () => {
    expect(verbatimLines({ verbatim: { noformat: z, mayDiffer: z, otherMayDiffer: 0 } })).toEqual([]);
    const v = verbatimLines({ verbatim: { noformat: { count: 60, ids: Array.from({ length: 50 }, (_, i) => `R-${i}`) }, mayDiffer: { count: 1, ids: ['R-0009'] }, otherMayDiffer: 2 } });
    expect(v.map((x) => [x.id, x.tone])).toEqual([['noformat', 'blue'], ['mayDiffer', 'amber'], ['other', 'amber']]);
    expect(v[0].text).toMatch(/^60 requirements hold a backslash, .* no-format block/);
    expect(v[0].more).toBe(10);
    expect(v[1].text).toMatch(/^1 row may not show word for word/);
    expect(v[1].ids).toEqual(['R-0009']);
    expect(v[2].text).toMatch(/2 other issues/);
  });
  const r = (code: Refusal['code'], message = `m-${code}`): Refusal => ({ code, message });
  it('the preview waits for the check, but not for the synced confirmation or the Excel cap', () => {
    expect(previewBlockedText({ refusals: [] })).toBeUndefined();
    expect(previewBlockedText({ refusals: [r('synced'), r('excel-too-big')] })).toBeUndefined();
    expect(previewBlockedText({ refusals: [r('gate-blocked', 'Errors first.'), r('left-out', 'Two rows.')] })).toBe('The preview appears when the check passes. Errors first. Two rows.');
  });
  it('the Excel cap holds only the Excel button', () => {
    expect(downloadBlockReason({ refusals: [r('excel-too-big', 'Use the CSV.')] }, false, false, 'csv')).toBeUndefined();
    expect(downloadBlockReason({ refusals: [r('excel-too-big', 'Use the CSV.')] }, false, false, 'xlsx')).toBe('Use the CSV.');
  });
});

describe('downloads', () => {
  const r = (code: Refusal['code'], message = `m-${code}`): Refusal => ({ code, message });
  it('is off while loading, with a reason', () => {
    expect(downloadBlockReason(null, false)).toMatch(/loading/);
  });
  it('joins refusal messages', () => {
    expect(downloadBlockReason({ refusals: [r('gate-blocked', 'Errors first.'), r('validation', 'Fix the tree.')] }, false)).toBe('Errors first. Fix the tree.');
  });
  it('the synced refusal falls away when ticked, others stay', () => {
    expect(downloadBlockReason({ refusals: [r('synced')] }, false)).toBe('m-synced');
    expect(downloadBlockReason({ refusals: [r('synced')] }, true)).toBeUndefined();
    expect(downloadBlockReason({ refusals: [r('synced'), r('gate-unacknowledged')] }, true)).toBe('m-gate-unacknowledged');
  });
  it('unsaved profile changes block the download', () => {
    expect(downloadBlockReason({ refusals: [] }, false, true)).toMatch(/not saved/);
    expect(downloadBlockReason({ refusals: [] }, false, false)).toBeUndefined();
  });
  it('synced words', () => {
    const hits = [{ type: 'Epic', count: 8 }, { type: 'Initiative', count: 1 }];
    expect(syncedTotal(hits)).toBe(9);
    expect(syncedConfirmLabel(hits)).toBe('I know these 9 issues will sync');
    expect(syncedConfirmLabel([{ type: 'Epic', count: 1 }])).toBe('I know these 1 issue will sync');
    expect(syncedWarning(hits)).toMatch(/Epic \(8\), Initiative \(1\)/);
    expect(syncedWarning(hits)).toMatch(/not a block/);
  });
  it('file name', () => {
    expect(fileNameOf('VCDP', 'csv')).toBe('vcdp-register-jira.csv');
  });
});

describe('shared Jira mode', () => {
  it('on: only an admin may switch it off', () => {
    expect(sharedSwitchReason('admin', true)).toBeUndefined();
    expect(sharedSwitchReason('author', true)).toMatch(/Only an admin/);
    expect(sharedSwitchReason('viewer', true)).toMatch(/viewer/);
  });
  it('off: an author or admin may switch it on', () => {
    expect(sharedSwitchReason('author', false)).toBeUndefined();
    expect(sharedSwitchReason('admin', false)).toBeUndefined();
    expect(sharedSwitchReason('reviewer', false)).toMatch(/author or an admin/);
    expect(sharedSwitchReason(undefined, false)).toMatch(/unknown/);
  });
  it('team label checks', () => {
    expect(labelProblem('team-claims')).toBeUndefined();
    expect(labelProblem('')).toMatch(/blank/);
    expect(labelProblem('team claims')).toMatch(/spaces/);
    expect(labelProblem('-x')).toMatch(/starts with/);
    expect(labelProblem('a"b')).toMatch(/only letters/);
  });
});

describe('profile checks', () => {
  it('the default passes', () => {
    expect(profileProblems(profile())).toEqual([]);
  });
  it('catches a bad key, blank names and a blank field name', () => {
    const p = profile((x) => { x.projectKey = 'v1'; x.epicType = ' '; x.solution.as = 'field'; x.solution.fieldName = ''; });
    const ps = profileProblems(p);
    expect(ps.some((m) => /project key/.test(m))).toBe(true);
    expect(ps.some((m) => /Epic type cannot be blank/.test(m))).toBe(true);
    expect(ps.some((m) => /Solution field name/.test(m))).toBe(true);
  });
  it('two levels with one type is a problem, story and anchor may share', () => {
    expect(profileProblems(profile((x) => { x.featureAnchorType = x.storyType; }))).toEqual([]);
    const ps = profileProblems(profile((x) => { x.epicType = 'Story'; }));
    expect(ps.some((m) => /used for two levels/.test(m))).toBe(true);
    // a level written as a label does not count
    expect(profileProblems(profile((x) => { x.initiative.mode = 'label'; x.initiative.type = 'Epic'; }))).toEqual([]);
  });
  it('sub-task lists and extra labels', () => {
    const ps = profileProblems(profile((x) => { x.subtasks.dev = Array.from({ length: 9 }, (_, i) => `t${i}`); x.extraLabels = ['ok', 'not ok']; }));
    expect(ps.some((m) => /at most 8/.test(m))).toBe(true);
    expect(ps.some((m) => /Extra label "not ok"/.test(m))).toBe(true);
  });
  it('copy and compare', () => {
    const a = profile();
    const b = copyProfile(a);
    expect(sameProfile(a, b)).toBe(true);
    b.subtasks.config.push('Review');
    expect(sameProfile(a, b)).toBe(false);
    expect(a.subtasks.config).not.toContain('Review');
  });
  it('splitList drops blanks', () => {
    expect(splitList(' Epic, ,Initiative ,')).toEqual(['Epic', 'Initiative']);
  });
});

describe('sub-task lists', () => {
  it('moves up and down, and ignores moves past the ends', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c']);
    expect(moveItem(['a', 'b', 'c'], 2, 1)).toEqual(['a', 'c', 'b']);
    expect(moveItem(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
    expect(moveItem(['a', 'b'], 1, 2)).toEqual(['a', 'b']);
  });
  it('removes', () => {
    expect(removeItem(['a', 'b', 'c'], 1)).toEqual(['a', 'c']);
  });
  it('adds with checks', () => {
    expect(addItem(['a'], ' b ')).toEqual({ list: ['a', 'b'] });
    expect(addItem(['a'], '  ').problem).toMatch(/Type a name/);
    expect(addItem(Array.from({ length: 8 }, () => 'x'), 'y').problem).toMatch(/at most 8/);
    expect(addItem([], 'x'.repeat(61)).problem).toMatch(/at most 60/);
  });
  it('sentence', () => {
    expect(subtaskSentence('dev', ['Development', 'QA'])).toBe('Each Dev story gets 2 sub-tasks: Development, QA.');
    expect(subtaskSentence('config', [])).toBe('Config stories get no sub-tasks.');
  });
});

describe('preview helpers', () => {
  it('page label', () => {
    expect(pageLabel(0, 50, 16887)).toBe('Rows 1 to 50 of 16,887');
    expect(pageLabel(0, 0, 0)).toBe('No rows');
  });
  it('labels across the Labels columns', () => {
    expect(rowLabels(['Issue ID', 'Labels', 'Labels', 'Labels'], ['1', 'team-x', 'solution-dev', ''])).toEqual(['team-x', 'solution-dev']);
  });
});

describe('offline preview (invented data)', () => {
  it('the state and the rows agree, and nothing blocks the preview', async () => {
    const { previewState, previewRows } = await import('../../web/src/screens/register/jirafile-api.ts');
    const s: JiraFileState = previewState('DEMO');
    const page = previewRows(0, 50);
    expect(page.total).toBe(s.issues);
    expect(page.rows).toHaveLength(page.total);
    expect(page.kinds).toHaveLength(page.rows.length);
    for (const r of page.rows) expect(r).toHaveLength(page.headers.length);
    const n = (k: string) => page.kinds.filter((x) => x === k).length;
    expect([n('initiative'), n('parent-epic'), n('epic'), n('feature'), n('story'), n('subtask')])
      .toEqual([s.counts.initiatives, s.counts.parentEpics, s.counts.epics, s.counts.featureAnchors, s.counts.stories, s.counts.subtasks]);
    expect(page.kinds[0]).toBe('initiative');
    expect(downloadBlockReason(s, false)).toBeUndefined();
    expect(levelLines(s).map((l) => l.count)).toEqual([1, 1, 1, 1, 3]);
    // paging
    expect(previewRows(5, 50).rows).toHaveLength(page.total - 5);
    expect(previewRows(5, 50).kinds[0]).toBe(page.kinds[5]);
  });
});
