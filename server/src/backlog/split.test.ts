// "Watch it split" on the eligibility seed with a hierarchy (split-fixture.ts): the view's lights, summary and hints,
// the naming preview under all three presets, and the split, merge and move changes with their audit and links.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeCtx, type FakeRepo } from '../automation/test-support/fake-repo.ts';
import type { BacklogData, Project } from '../../../shared/types.ts';
import { loadGraph } from '../docs/graph.ts';
import { restoreItems } from '../graph/removal.ts';
import { seedSplitGraph } from './split-fixture.ts';
import { SplitError, mergeStories, moveStory, namingPreview, pluralWord, splitStory, splitView, storyCounts } from './split.ts';

const WHO = { id: 'u1', displayName: 'Ana Author' };
let dir: string; let repo: FakeRepo; let project: Project; let ctx: ReturnType<typeof fakeCtx>; let events: unknown[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forge-split-'));
  ({ repo, project } = seedSplitGraph());
  ctx = fakeCtx(repo, dir);
  events = [];
  ctx.on('graph.changed', (p) => events.push(p));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const g = () => loadGraph(ctx, project.id);
const edges = (type: string, at: { from?: string; to?: string }) => repo.edges(project.id, { ...at, type: type as never });
const light = (v: ReturnType<typeof splitView>, id: string, key: string) => v!.stories.find((s) => s.id === id)!.lights.find((l) => l.key === key)!;

describe('the view', () => {
  it('shows the one story behind REQ-001 with its parent chain, lights, summary and hint', () => {
    const v = splitView(g(), 'REQ-001')!;
    expect(v.requirement).toMatchObject({ id: 'REQ-001', priority: 'must' });
    expect(v.stories.map((s) => s.id)).toEqual(['STO-001']);
    const s = v.stories[0];
    expect(s.parent).toEqual({ id: 'FEA-01', title: 'Receive and check the file', level: 2 });
    expect(s.grandparent).toEqual({ id: 'EPC-01', title: 'Eligibility intake', level: 1 });
    expect(s.alsoServes).toEqual(['REQ-002', 'REQ-003']);
    expect(s.points).toBe(5);
    expect(s.lights.map((l) => l.key)).toEqual(['estimate', 'acceptance', 'invest', 'questions', 'tests']);
    expect(s.lights.map((l) => l.light)).toEqual(['green', 'green', 'green', 'red', 'green']);
    expect(light(v, 'STO-001', 'questions').label).toBe('Open blocking question Q-90');
    expect(light(v, 'STO-001', 'tests').label).toBe('5 tests');
    expect(v.summary).toBe('Carried by 1 story under 1 feature; 1 story is shared with REQ-002, REQ-003.');
    expect(v.hints).toEqual(['One story carries this whole requirement: consider splitting it.']);
    expect(v.parents.map((p) => p.id)).toEqual(['FEA-01', 'FEA-02']);
    expect(v.parents[0].parentTitle).toBe('Eligibility intake');
    expect(v.names.l3).toBe('Story');
  });
  it('marks red, amber and grey lights in plain words', () => {
    const v4 = splitView(g(), 'REQ-004')!;
    expect(light(v4, 'STO-002', 'questions')).toMatchObject({ light: 'amber', label: 'Rests on an assumption (Q-91)' });
    expect(light(v4, 'STO-002', 'invest')).toMatchObject({ light: 'amber', label: 'INVEST: not Testable' });
    const v9 = splitView(g(), 'REQ-009')!;
    expect(light(v9, 'STO-005', 'estimate')).toMatchObject({ light: 'red', label: 'Not estimated' });
    expect(light(v9, 'STO-005', 'invest')).toMatchObject({ light: 'grey', label: 'INVEST not checked' });
    expect(light(v9, 'STO-005', 'questions')).toMatchObject({ light: 'green', label: 'No open questions' });
    expect(light(v9, 'STO-005', 'acceptance')).toMatchObject({ light: 'green', label: '1 acceptance criterion' });
    // a story with more than six criteria and one with none
    const s = repo.node<BacklogData>(project.id, 'STO-005')!;
    const ac = Array.from({ length: 7 }, (_, i) => ({ given: `g${i}`, when: 'w', then: 't' }));
    repo.updateNode<BacklogData>(project.id, 'STO-005', { data: { ...s.data, acceptance: ac } }, 'test');
    const v = splitView(g(), 'REQ-009')!;
    expect(light(v, 'STO-005', 'acceptance')).toMatchObject({ light: 'amber', label: '7 acceptance criteria: more than 6' });
    expect(v.hints).toContain('STO-005 has 7 acceptance criteria: consider splitting it.');
    repo.updateNode<BacklogData>(project.id, 'STO-005', { data: { ...s.data, acceptance: [] } }, 'test');
    expect(light(splitView(g(), 'REQ-009'), 'STO-005', 'acceptance')).toMatchObject({ light: 'red', label: 'No acceptance criteria' });
    // a story with no test
    for (const e of edges('tests', { to: 'STO-005' })) repo.removeEdge(project.id, e.id);
    expect(light(splitView(g(), 'REQ-009'), 'STO-005', 'tests')).toMatchObject({ light: 'red', label: 'No tests' });
  });
  it('says when nothing carries a requirement, and is undefined for an unknown one', () => {
    for (const e of edges('derives', { from: 'REQ-010' })) repo.removeEdge(project.id, e.id);
    expect(splitView(g(), 'REQ-010')!.summary).toBe('No story carries this requirement yet.');
    expect(splitView(g(), 'REQ-999')).toBeUndefined();
    expect(splitView(g(), 'STO-001')).toBeUndefined();
  });
  it('counts requirements by how many stories they have', () => {
    expect(storyCounts(g())).toEqual({ requirements: 10, zero: 0, one: 10, twoToThree: 0, fourPlus: 0 });
  });
  it('makes plain plurals', () => {
    expect([pluralWord('Story', 2), pluralWord('Sub-task', 2), pluralWord('Feature', 1), pluralWord('Epic', 3)]).toEqual(['stories', 'sub-tasks', 'feature', 'epics']);
  });
});

describe('the naming preview', () => {
  it('relabels the crumbs and the Jira lines for each preset, and saves nothing', () => {
    const before = JSON.stringify(repo.nodes(project.id));
    const std = namingPreview(g(), 'standard', 'REQ-001');
    expect(std.names).toEqual({ l0: 'Initiative', l1: 'Epic', l2: 'Feature', l3: 'Story', l4: 'Sub-task' });
    expect(std.crumbs).toEqual(['Epic: Eligibility intake', 'Feature: Receive and check the file', 'Story: Receive the daily file over SFTP']);
    expect(std.jira).toEqual([
      'Initiative items are not sent to Jira as issues: each becomes a label on its Epic issues.',
      'Epic items become Epic issues in Jira.',
      'Feature items are not sent to Jira as issues: each story carries a feature label and sits directly under its Epic.',
      'Story items become Story issues in Jira.',
      'Sub-task items become Sub-task issues in Jira.',
    ]);
    const eaf = namingPreview(g(), 'epic-as-feature', 'REQ-005');
    expect(eaf.crumbs).toEqual(["Epic (the program's feature): Eligibility intake", 'Feature: Load and acknowledge', 'Story: Validate field values']);
    expect(eaf.jira[0]).toBe('Parent epic items are not sent to Jira as issues: each becomes a label on its Epic issues.');
    expect(eaf.jira[1]).toBe("Epic (the program's feature) items become Epic issues in Jira.");
    // the project's own names, and a Jira mapping with a Feature type and an Initiative above epics
    repo.updateProject(project.id, { settings: { ...project.settings, levelNames: { l0: 'Theme', l1: 'Program feature', l2: 'Capability slice', l3: 'Story', l4: 'Task' },
      jira: { projectKey: 'ELIG', issueTypes: { l0: 'Initiative', l1: 'Epic', l2: 'Feature', l3: 'Story', l4: 'Sub-task', test: 'Test' }, fields: {}, testTarget: 'issue-type', labels: [], flattenParentEpic: false } as never } });
    const own = namingPreview(g(), 'project');
    expect(own.names.l1).toBe('Program feature');
    expect(own.crumbs[0]).toBe('Program feature: Eligibility intake');
    expect(own.jira).toContain('Theme items become Initiative issues in Jira, above the Epic.');
    expect(own.jira).toContain('Capability slice items become Feature issues in Jira.');
    expect(JSON.stringify(repo.nodes(project.id))).toBe(before);
    expect(repo.audits).toHaveLength(0);
  });
});

describe('splitting a story', () => {
  it('moves the chosen criteria to a new story with the same links and one audit entry', () => {
    const r = splitStory(ctx, project.id, 'STO-001', { move: [1, 2], title: 'Reject bad files' }, WHO, 'REQ-002');
    expect(r.kept).toBe('STO-001');
    expect(r.created).toBe('STO-007');
    const kept = repo.node<BacklogData>(project.id, 'STO-001')!;
    const made = repo.node<BacklogData>(project.id, 'STO-007')!;
    expect(kept.data.acceptance.map((a) => a.then)).toEqual(['it is received']);
    expect(made.data.acceptance.map((a) => a.then)).toEqual(['it is rejected', 'it is rejected and the sender is told']);
    expect(made.title).toBe('Reject bad files');
    expect(made.data.level).toBe(3);
    expect(made.data.estimate).toBeUndefined();
    expect(made.data.invest).toBeDefined();
    expect(kept.data.invest?.testable).toBe(false); // one criterion left: the check is recomputed
    expect(kept.humanEdited && made.humanEdited).toBe(true);
    expect(edges('derives', { to: 'STO-007' }).map((e) => e.from).sort()).toEqual(['REQ-001', 'REQ-002', 'REQ-003']);
    expect(edges('implements', { from: 'STO-007' }).map((e) => e.to)).toEqual(['CMP-01']);
    expect(edges('parent', { to: 'STO-007' }).map((e) => e.from)).toEqual(['FEA-01']);
    expect(edges('tests', { to: 'STO-007' })).toHaveLength(0);
    expect(r.testsToCheck).toEqual(['TC-0001', 'TC-0002', 'TC-0003', 'TC-0020', 'TC-0023']);
    expect(r.view.requirement.id).toBe('REQ-002');
    expect(r.view.stories.map((s) => s.id)).toEqual(['STO-001', 'STO-007']);
    expect(repo.audits).toHaveLength(1);
    expect(repo.audits[0]).toMatchObject({ action: 'split.story', target: 'STO-001', projectId: project.id, userName: 'Ana Author' });
    expect(repo.audits[0].detail).toBe('Split STO-001 into STO-001 and STO-007: moved 2 of 3 acceptance criteria; copied 5 links; 5 tests on STO-001 to check.');
    expect(repo.audits[0].detail).not.toContain('Reject bad files');
    expect(events).toHaveLength(1);
    expect((events[0] as { ids: string[] }).ids).toEqual(expect.arrayContaining(['STO-001', 'STO-007']));
  });
  it('refuses moving none, all, or criteria that are not there, and changes nothing', () => {
    const before = JSON.stringify(repo.nodes(project.id));
    const err = (fn: () => unknown) => { try { fn(); } catch (e) { return e as SplitError; } return undefined; };
    expect(err(() => splitStory(ctx, project.id, 'STO-001', { move: [], title: 'x' }, WHO))?.message).toMatch(/at least one/);
    expect(err(() => splitStory(ctx, project.id, 'STO-001', { move: [0, 1, 2], title: 'x' }, WHO))?.message).toMatch(/Leave at least one/);
    expect(err(() => splitStory(ctx, project.id, 'STO-001', { move: [3], title: 'x' }, WHO))?.code).toBe('invalid');
    expect(err(() => splitStory(ctx, project.id, 'STO-002', { move: [0], title: 'x' }, WHO))?.message).toMatch(/Leave at least one/);
    expect(err(() => splitStory(ctx, project.id, 'FEA-01', { move: [0], title: 'x' }, WHO))?.code).toBe('invalid');
    expect(err(() => splitStory(ctx, project.id, 'STO-404', { move: [0], title: 'x' }, WHO))?.code).toBe('not-found');
    expect(JSON.stringify(repo.nodes(project.id))).toBe(before);
    expect(repo.audits).toHaveLength(0);
  });
});

describe('merging two stories', () => {
  it('keeps the first, moves criteria and links without duplicates, and retires the second', () => {
    const r = mergeStories(ctx, project.id, { keep: 'STO-002', absorb: 'STO-003', title: 'Validate records' }, WHO);
    expect(r).toMatchObject({ kept: 'STO-002', retired: 'STO-003' });
    const keep = repo.node<BacklogData>(project.id, 'STO-002')!;
    expect(keep.title).toBe('Validate records');
    expect(keep.data.acceptance).toHaveLength(2);
    expect(keep.data.description).toContain('validate field values');
    expect(keep.humanEdited).toBe(true);
    expect(keep.data.invest?.testable).toBe(true);
    expect(repo.node(project.id, 'STO-003')!.status).toBe('retired');
    // requirements and tests now point at the kept story; one implements link, not two; no self dependency
    expect(edges('derives', { to: 'STO-002' }).map((e) => e.from).sort()).toEqual(['REQ-004', 'REQ-005', 'REQ-006']);
    expect(edges('implements', { from: 'STO-002' })).toHaveLength(1);
    expect(edges('depends-on', { from: 'STO-002' })).toHaveLength(0);
    expect(edges('tests', { to: 'STO-002' }).map((e) => e.from)).toEqual(expect.arrayContaining(['TC-0007', 'TC-0008', 'TC-0009', 'TC-0010']));
    expect(repo.edges(project.id).filter((e) => e.from === 'STO-003' || e.to === 'STO-003').map((e) => `${e.from} ${e.type} ${e.to}`)).toEqual(['FEA-02 parent STO-003']);
    const keys = repo.edges(project.id).map((e) => `${e.from} ${e.type} ${e.to}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(ctx.db.prepare('select reason from removals where node_id = ?').get('STO-003')).toEqual({ reason: 'Merged into STO-002' });
    expect(repo.audits).toHaveLength(1);
    expect(repo.audits[0]).toMatchObject({ action: 'split.merge', target: 'STO-002' });
    expect(repo.audits[0].detail).not.toContain('Validate records');
    expect(r.view.requirement.id).toBe('REQ-004');
    expect(r.view.stories.map((s) => s.id)).toEqual(['STO-002']);
    expect(splitView(g(), 'REQ-005')!.stories.map((s) => s.id)).toEqual(['STO-002']);
    // the existing restore brings the story back, under its old parent, without the links that moved
    restoreItems(repo, ctx.db, project.id, 'STO-003', {}, 'Ana Author');
    // (the fake repo hands out live objects, so the removal row records 'retired' and restore falls back to draft;
    // the real repo records 'approved' and puts that back)
    expect(repo.node(project.id, 'STO-003')!.status).not.toBe('retired');
    expect(splitView(g(), 'REQ-005')!.stories.map((s) => s.id)).toEqual(['STO-002']);
    expect(edges('parent', { to: 'STO-003' }).map((e) => e.from)).toEqual(['FEA-02']);
    expect(edges('derives', { to: 'STO-003' })).toHaveLength(0);
  });
  it('refuses the same story twice, a removed story and an item that is not a story', () => {
    expect(() => mergeStories(ctx, project.id, { keep: 'STO-002', absorb: 'STO-002' }, WHO)).toThrow(/two different/);
    expect(() => mergeStories(ctx, project.id, { keep: 'STO-002', absorb: 'FEA-01' }, WHO)).toThrow(/not a story/);
    mergeStories(ctx, project.id, { keep: 'STO-002', absorb: 'STO-003' }, WHO);
    expect(() => mergeStories(ctx, project.id, { keep: 'STO-002', absorb: 'STO-003' }, WHO)).toThrow(/Restore it first/);
  });
});

describe('moving a story', () => {
  it('replaces the parent link and audits the move', () => {
    const v = moveStory(ctx, project.id, 'STO-002', { parent: 'FEA-02' }, WHO);
    expect(edges('parent', { to: 'STO-002' }).map((e) => e.from)).toEqual(['FEA-02']);
    expect(v.stories.find((s) => s.id === 'STO-002')!.parent?.id).toBe('FEA-02');
    expect(repo.audits).toEqual([expect.objectContaining({ action: 'split.move', target: 'STO-002', detail: 'Moved STO-002 from FEA-01 to FEA-02.' })]);
    expect(events).toHaveLength(1);
  });
  it('lets a story that hangs straight off an epic move to a feature and back', () => {
    for (const e of edges('parent', { to: 'STO-006' })) repo.removeEdge(project.id, e.id);
    repo.addEdge(project.id, 'EPC-01', 'STO-006', 'parent');
    const v = splitView(g(), 'REQ-010')!;
    expect(v.stories[0].parent).toMatchObject({ id: 'EPC-01', level: 1 });
    expect(v.parents.map((p) => p.id)).toEqual(['FEA-01', 'FEA-02', 'EPC-01']);
    moveStory(ctx, project.id, 'STO-006', { parent: 'FEA-02' }, WHO);
    expect(edges('parent', { to: 'STO-006' }).map((e) => e.from)).toEqual(['FEA-02']);
    moveStory(ctx, project.id, 'STO-006', { parent: 'EPC-01' }, WHO);
    expect(edges('parent', { to: 'STO-006' }).map((e) => e.from)).toEqual(['EPC-01']);
  });
  it('refuses a parent at the wrong level or the same parent', () => {
    expect(() => moveStory(ctx, project.id, 'STO-002', { parent: 'STO-001' }, WHO)).toThrow('A story goes under a feature or an epic; STO-001 is a story.');
    expect(() => moveStory(ctx, project.id, 'STO-002', { parent: 'FEA-01' }, WHO)).toThrow(/already under FEA-01/);
    expect(() => moveStory(ctx, project.id, 'STO-002', { parent: 'NOPE' }, WHO)).toThrow(/no backlog item NOPE/);
    expect(repo.audits).toHaveLength(0);
  });
});
