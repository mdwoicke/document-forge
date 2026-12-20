// Pure helpers behind Backlog > Watch it split: crumbs under each set of names, light words, the split and merge
// previews and their checks, move targets, the requirement search and the toast wording.
import { describe, expect, it } from 'vitest';
import type { SplitStory, SplitView } from '../../shared/split.ts';
import {
  CRUMB_SEP, LIGHT_MARK, LIGHT_WORD, PRESET_OPTIONS, crumbOf, criterionText, filterRequirements, levelWord, mergePreview, mergeProblem, mergeToast,
  moveTargets, moveToast, readiness, sameNames, splitPreview, splitProblem, splitToast, splitUndoToast,
} from '../../web/src/screens/backlog/split-logic.ts';

const STD = { l0: 'Initiative', l1: 'Epic', l2: 'Feature', l3: 'Story', l4: 'Sub-task' };
const EAF = { l0: 'Parent epic', l1: "Epic (the program's feature)", l2: 'Feature', l3: 'Story', l4: 'Sub-task' };
const ac = (n: number) => Array.from({ length: n }, (_, i) => ({ given: `g${i}`, when: `w${i}`, then: `t${i}` }));
function story(over: Partial<SplitStory> = {}): SplitStory {
  return {
    id: 'STO-001', title: 'Receive the file', description: 'As a clerk...', acceptance: ac(3), points: 5,
    parent: { id: 'FEA-01', title: 'Receive and check', level: 2 }, grandparent: { id: 'EPC-01', title: 'Intake', level: 1 },
    alsoServes: ['REQ-002'], tests: 2, edited: false,
    lights: [
      { key: 'estimate', light: 'green', label: 'Estimated: 5 points' }, { key: 'acceptance', light: 'green', label: '3 acceptance criteria' },
      { key: 'invest', light: 'grey', label: 'INVEST not checked' }, { key: 'questions', light: 'red', label: 'Open blocking question Q-1' },
      { key: 'tests', light: 'green', label: '2 tests' },
    ],
    ...over,
  };
}

describe('names and crumbs', () => {
  it('offers the three presets in order', () => {
    expect(PRESET_OPTIONS.map((o) => o.label)).toEqual(['Standard names', 'Epic as feature', "This project's names"]);
  });
  it('relabels the same chain under each set of names', () => {
    expect(crumbOf(story(), STD).join(CRUMB_SEP)).toBe('Epic: Intake › Feature: Receive and check › Story: Receive the file');
    expect(crumbOf(story(), EAF)[0]).toBe("Epic (the program's feature): Intake");
    expect(crumbOf(story({ parent: undefined, grandparent: undefined }), STD)).toEqual(['Story: Receive the file']);
    expect(levelWord(STD, 9)).toBe('Sub-task');
    expect(sameNames(STD, { ...STD, l3: ' story ' })).toBe(true);
    expect(sameNames(STD, EAF)).toBe(false);
  });
  it('says each light in words and with a mark, not colour alone', () => {
    expect(readiness(story())).toBe('3 of 5 lights green');
    expect(new Set(Object.values(LIGHT_MARK)).size).toBe(4);
    expect(LIGHT_WORD.red).toBe('not ready');
    expect(criterionText({ given: 'a file ', when: 'it lands', then: 'it is read' })).toBe('Given a file, when it lands, then it is read');
  });
});

describe('split', () => {
  it('previews the two cards and blocks moving none or all', () => {
    const s = story();
    const [kept, made] = splitPreview(s, new Set([1, 2]), 'Reject bad files');
    expect(kept.acceptance.map((a) => a.then)).toEqual(['t0']);
    expect(made.acceptance.map((a) => a.then)).toEqual(['t1', 't2']);
    expect(made.title).toBe('Reject bad files');
    expect(splitPreview(s, new Set(), '  ')[1].title).toBe('New story');
    expect(splitProblem(s, new Set(), 'x')).toBe('Tick at least one acceptance criterion to move.');
    expect(splitProblem(s, new Set([0, 1, 2]), 'x')).toBe('Leave at least one acceptance criterion on STO-001.');
    expect(splitProblem(s, new Set([0]), ' ')).toBe('Give the new story a title.');
    expect(splitProblem(s, new Set([0]), 'ok')).toBeUndefined();
    expect(splitProblem(story({ acceptance: ac(1) }), new Set([0]), 'ok')).toMatch(/only one acceptance criterion/);
  });
});

describe('merge and move', () => {
  it('previews the merged card first', () => {
    const keep = story();
    const absorb = story({ id: 'STO-002', title: 'Check the file', acceptance: ac(2), alsoServes: ['REQ-003', 'REQ-002'], tests: 1 });
    const m = mergePreview(keep, absorb);
    expect(m.id).toBe('STO-001');
    expect(m.title).toBe('Receive the file');
    expect(m.acceptance).toHaveLength(5);
    expect(m.alsoServes).toEqual(['REQ-002', 'REQ-003']);
    expect(m.tests).toBe(3);
    expect(m.note).toMatch(/^STO-002 is removed/);
    expect(mergePreview(keep, absorb, 'Take in the file').title).toBe('Take in the file');
    expect(mergeProblem(keep, keep)).toBe('Choose two different stories.');
    expect(mergeProblem(keep, undefined)).toBe('Choose two stories.');
    expect(mergeProblem(keep, absorb)).toBeUndefined();
  });
  it('lists every parent but the current one', () => {
    const view: Pick<SplitView, 'parents'> = { parents: [{ id: 'FEA-01', title: 'Receive', level: 2, parentTitle: 'Intake' }, { id: 'FEA-02', title: 'Load', level: 2 }] };
    expect(moveTargets(view, story())).toEqual([{ id: 'FEA-02', label: 'FEA-02 · Load' }]);
    expect(moveTargets(view, story({ parent: undefined })).map((t) => t.label)).toEqual(['FEA-01 · Receive (in Intake)', 'FEA-02 · Load']);
    const mixed: Pick<SplitView, 'parents'> = { parents: [...view.parents, { id: 'EPC-01', title: 'Intake', level: 1 }] };
    expect(moveTargets(mixed, story(), STD).map((t) => t.label)).toEqual(['Feature: FEA-02 \u00b7 Load', 'Epic: EPC-01 \u00b7 Intake']);
  });
});

describe('the requirement picker', () => {
  const reqs = [
    { id: 'REQ-001', statement: 'Accept the daily file' }, { id: 'REQ-010', statement: 'Return an acknowledgement for every file' },
    { id: 'REQ-011', statement: 'Load accepted records within one business day' },
  ];
  it('matches every word in the id or statement, id matches first', () => {
    expect(filterRequirements(reqs, '').map((r) => r.id)).toEqual(['REQ-001', 'REQ-010', 'REQ-011']);
    expect(filterRequirements(reqs, 'file').map((r) => r.id)).toEqual(['REQ-001', 'REQ-010']);
    expect(filterRequirements(reqs, 'business  day').map((r) => r.id)).toEqual(['REQ-011']);
    expect(filterRequirements(reqs, 'req-01').map((r) => r.id)).toEqual(['REQ-010', 'REQ-011']);
    expect(filterRequirements(reqs, 'nothing like this')).toEqual([]);
    expect(filterRequirements(reqs, '', 1)).toHaveLength(1);
  });
});

describe('what the screen says after a change', () => {
  it('names the new story, the tests to check and how a merge comes back', () => {
    expect(splitToast({ kept: 'STO-1', created: 'STO-9', testsToCheck: [] })).toBe('Split STO-1: STO-9 now holds the criteria you moved.');
    expect(splitToast({ kept: 'STO-1', created: 'STO-9', testsToCheck: ['TC-1'] })).toBe('Split STO-1: STO-9 now holds the criteria you moved. Test TC-1 still checks STO-1: relink any that test the moved criteria.');
    expect(splitToast({ kept: 'STO-1', created: 'STO-9', testsToCheck: ['A', 'B', 'C', 'D', 'E', 'F'] })).toContain('Tests A, B, C, D and 2 more still check STO-1');
    expect(splitUndoToast({ kept: 'STO-1', created: 'STO-9' })).toBe('Merged STO-9 back into STO-1. STO-9 is listed under Removed items.');
    expect(mergeToast({ kept: 'STO-1', retired: 'STO-2' })).toBe('Merged STO-2 into STO-1. There is no undo here: STO-2 can be restored from Removed items, but its links stay with STO-1.');
    expect(moveToast('STO-1', 'FEA-02')).toBe('Moved STO-1 under FEA-02.');
  });
});
