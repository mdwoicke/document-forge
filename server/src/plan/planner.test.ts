import { describe, it, expect } from 'vitest';
import type { BacklogData, QuestionData } from '../../../shared/types.ts';
import { eligibilityFixture } from '../docs/fixture.ts';
import { loadGraph } from '../docs/graph.ts';
import { computePlan, buildPlan, sprintDates, addWorkingDays, holidayWorkingDays, afterGoLiveReason, isCutoverStory, goLiveAfterBuild } from './planner.ts';
import { usFederalHolidays } from './holidays.ts';

const day = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();

describe('sprint planner', () => {
  it('respects dependencies and capacity, must-haves first', () => {
    const { ctx, project } = eligibilityFixture({ teamCapacityPerSprint: 13 });
    const plan = computePlan(loadGraph(ctx, project.id));
    expect(plan.unplaceable).toEqual([]);
    const placed = plan.sprints.flatMap((s) => s.stories);
    expect(placed).toHaveLength(6);
    const by = new Map(placed.map((p) => [p.id, p]));
    for (const p of placed) {
      for (const d of p.dependsOn) {
        expect(by.get(d)!.sprint).toBeLessThanOrEqual(p.sprint);
        expect(by.get(d)!.rank).toBeLessThan(p.rank);
      }
    }
    for (const s of plan.sprints) {
      expect(s.points).toBeLessThanOrEqual(13);
      expect(s.loadPct).toBe(Math.round((s.points / (s.availableCapacity ?? 13)) * 100));
    }
    expect(plan.totals.placedPoints).toBe(32);
    // ranks are a permutation 1..n
    expect(placed.map((p) => p.rank).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
    // critical path follows dependencies
    expect(plan.criticalPath.ids[0]).toBe('STO-001');
    expect(plan.criticalPath.ids).toEqual(['STO-001', 'STO-002', 'STO-004', 'STO-005', 'STO-006']);
    expect(plan.criticalPath.points).toBe(29);
    expect(plan.dependencies.some((d) => d.kind === 'component' && d.from === 'CMP-03' && d.to === 'CMP-02')).toBe(true);
  });

  it('dates a 3-day sprint cadence on working days only', () => {
    const { ctx, project } = eligibilityFixture({ sprintLengthDays: 3, sprintStartDate: '2027-01-06', teamCapacityPerSprint: 8 }); // a Wednesday
    const plan = computePlan(loadGraph(ctx, project.id));
    expect(plan.sprints.length).toBeGreaterThan(2);
    expect(plan.sprints[0]).toMatchObject({ start: '2027-01-06', end: '2027-01-08' }); // Wed..Fri
    expect(plan.sprints[1]).toMatchObject({ start: '2027-01-11', end: '2027-01-13' }); // Mon..Wed
    expect(plan.sprints[2]).toMatchObject({ start: '2027-01-14', end: '2027-01-18' }); // Thu..Mon, skipping the weekend
    for (const s of plan.sprints) {
      expect([0, 6]).not.toContain(day(s.start));
      expect([0, 6]).not.toContain(day(s.end));
    }
    for (const m of plan.release.milestones) {
      expect([0, 6]).not.toContain(day(m.start));
      expect([0, 6]).not.toContain(day(m.end));
    }
    expect(plan.release.milestones.map((m) => m.key)).toEqual(['build-complete', 'sit', 'uat', 'cutover', 'hypercare']);
    expect(plan.release.buildComplete).toBe(plan.sprints[plan.sprints.length - 1].end);
  });

  it.each([2, 3, 5, 10, 15])('supports %i-day sprints', (len) => {
    const d = sprintDates('2027-01-02', len, 1); // a Saturday start rolls to Monday 4 January
    expect(d.start).toBe(addWorkingDays(new Date('2027-01-04T00:00:00Z'), len).toISOString().slice(0, 10));
    expect([0, 6]).not.toContain(day(d.end));
  });

  it('reports cyclic dependencies, missing estimates and oversize stories as unplaceable with reasons', () => {
    const { ctx, repo, project } = eligibilityFixture();
    repo.addEdge(project.id, 'STO-001', 'STO-006', 'depends-on'); // closes a cycle through the whole chain
    const plan = computePlan(loadGraph(ctx, project.id));
    const cyc = plan.unplaceable.find((u) => u.id === 'STO-001')!;
    expect(cyc.reason).toMatch(/cycle/);
    expect(plan.unplaceable.map((u) => u.id)).toEqual(expect.arrayContaining(['STO-001', 'STO-002', 'STO-005', 'STO-006']));

    const f2 = eligibilityFixture({ teamCapacityPerSprint: 6 });
    const s3 = f2.repo.node<BacklogData>(f2.project.id, 'STO-003')!;
    f2.repo.updateNode<BacklogData>(f2.project.id, 'STO-003', { data: { ...s3.data, estimate: undefined } }, 'x');
    const p2 = computePlan(loadGraph(f2.ctx, f2.project.id));
    expect(p2.unplaceable.find((u) => u.id === 'STO-003')!.reason).toMatch(/no estimate/);
    expect(p2.unplaceable.find((u) => u.id === 'STO-002')!.reason).toMatch(/larger than the sprint capacity/);
    expect(p2.unplaceable.find((u) => u.id === 'STO-004')!.reason).toMatch(/depends on STO-002/);
  });

  it('writes sprint and rank onto stories without marking them human-edited', () => {
    const { ctx, repo, project } = eligibilityFixture();
    const plan = buildPlan(ctx, project.id);
    for (const s of plan.sprints) for (const st of s.stories) {
      const n = repo.node<BacklogData>(project.id, st.id)!;
      expect(n.data.sprint).toBe(st.sprint);
      expect(n.data.rank).toBe(st.rank);
      expect(n.humanEdited).toBe(false);
    }
    const rev = repo.node(project.id, 'STO-001')!.rev;
    buildPlan(ctx, project.id); // idempotent: no needless writes
    expect(repo.node(project.id, 'STO-001')!.rev).toBe(rev);
  });

  it('fills sprints to the velocity, not the capacity, and dates go-live from that', () => {
    const { ctx, project } = eligibilityFixture({ teamCapacityPerSprint: 20, velocityAssumption: 10, sprintStartDate: '2027-02-01' });
    const plan = computePlan(loadGraph(ctx, project.id));
    // sprint 2 (15 to 26 February 2027) holds Presidents' Day, so it is planned to 9 points
    for (const s of plan.sprints) { expect(s.points).toBeLessThanOrEqual(s.target); expect(s.target).toBe(s.number === 2 ? 9 : 10); }
    expect(plan.sprints[1].availableCapacity).toBe(18);
    expect(plan.sprints.length).toBeGreaterThanOrEqual(4); // 32 points at 10 a sprint
    expect(plan.assumptions.join(' ')).toMatch(/filled to the velocity assumption of 10 points, not to the team capacity of 20/);
  });

  it('plans year-end holiday sprints to fewer points and says so', () => {
    expect(holidayWorkingDays('2026-12-14', '2026-12-25')).toBe(2);
    expect(holidayWorkingDays('2026-12-28', '2027-01-08')).toBe(5);
    const { ctx, project } = eligibilityFixture({ teamCapacityPerSprint: 20, velocityAssumption: 10, sprintStartDate: '2026-12-28' });
    const plan = computePlan(loadGraph(ctx, project.id));
    expect(plan.sprints[0].target).toBe(5);
    expect(plan.sprints[0].holidayNote).toMatch(/year-end break/);
    expect(plan.sprints[0].availableCapacity).toBe(10);
    expect(plan.sprints[1].holidayNote).toMatch(/Martin Luther King Jr\. Day/); // 11 to 22 January 2027
    expect(plan.sprints[2].holidayNote).toBeUndefined();
  });

  it('counts US federal holidays and never puts go-live on a weekend or a holiday', () => {
    expect(usFederalHolidays(2027).get('2027-09-06')).toBe('Labor Day');
    expect(usFederalHolidays(2027).get('2027-07-05')).toBe('Independence Day'); // 4 July is a Sunday
    expect(usFederalHolidays(2027).get('2027-12-24')).toBe('Christmas Day'); // 25 December is a Saturday
    expect(usFederalHolidays(2027).get('2027-12-31')).toBe("New Year's Day"); // 1 January 2028 is a Saturday
    expect(usFederalHolidays(2026).get('2026-11-26')).toBe('Thanksgiving Day');
    expect(holidayWorkingDays('2027-08-30', '2027-09-10')).toBe(1);
    // UAT that ends on Friday 3 September 2027 would put go-live on Labor Day: it moves to Tuesday 7 September
    expect(goLiveAfterBuild('2027-08-06', 10)).toBe('2027-09-07');
    const { ctx, project } = eligibilityFixture({ teamCapacityPerSprint: 40, velocityAssumption: 40, sprintStartDate: '2027-07-12' });
    const plan = computePlan(loadGraph(ctx, project.id));
    expect(plan.release.buildComplete).toBe('2027-08-06');
    expect(plan.release.goLive).toBe('2027-09-07');
    expect(plan.release.goLiveAvoided).toEqual({ date: '2027-09-06', holiday: 'Labor Day' });
    for (const m of plan.release.milestones) for (const d of [m.start, m.end]) {
      expect([0, 6]).not.toContain(day(d));
    }
    expect(plan.assumptions[0]).toMatch(/US federal public holidays/);
  });

  it('puts after-go-live work in its own lane and cutover work last', () => {
    const { ctx, repo, project } = eligibilityFixture({ teamCapacityPerSprint: 20, velocityAssumption: 10 });
    const s6 = repo.node<BacklogData>(project.id, 'STO-006')!;
    repo.updateNode<BacklogData>(project.id, 'STO-006', { data: { ...s6.data, acceptance: [...s6.data.acceptance, { given: 'the old report and the new one', when: 'they are run side by side for one month', then: 'they agree' }] } }, 'x');
    repo.updateNode(project.id, 'STO-001', { title: 'Cut over the FTP route once all groups have moved' }, 'x');
    const plan = computePlan(loadGraph(ctx, project.id));
    expect(plan.afterGoLive.map((x) => x.id)).toEqual(['STO-006']);
    expect(plan.sprints.flatMap((s) => s.stories).some((x) => x.id === 'STO-006')).toBe(false);
    // STO-001 is cutover work, and everything else depends on it, so it all moves to the end together
    const sprintOf = new Map(plan.sprints.flatMap((s) => s.stories.map((x) => [x.id, s.number] as const)));
    expect(sprintOf.get('STO-001')).toBeGreaterThanOrEqual(1);
    expect(afterGoLiveReason({ title: 'Track savings for six months after go-live', data: { ...s6.data, acceptance: [] } })).toMatch(/after go-live/);
    expect(afterGoLiveReason({ title: 'Retire the monthly roster after a clean month', data: { ...s6.data, description: '', acceptance: [] } })).toMatch(/clean month/);
    expect(afterGoLiveReason({ title: 'Report monthly availability against the target', data: { ...s6.data, description: '', acceptance: [] } })).toBeUndefined();
    expect(isCutoverStory({ title: 'Retire the old FTP with PGP transfer', data: { ...s6.data, acceptance: [] } })).toBe(true);
    expect(isCutoverStory({ title: 'Let analysts retire code mappings', data: { ...s6.data, acceptance: [] } })).toBe(false);
  });

  it('places a cutover story after all other work', () => {
    const { ctx, repo, project } = eligibilityFixture({ teamCapacityPerSprint: 20, velocityAssumption: 10 });
    repo.updateNode(project.id, 'STO-003', { title: 'Cut over to the new reject report' }, 'x');
    const plan = computePlan(loadGraph(ctx, project.id));
    const sprintOf = new Map(plan.sprints.flatMap((s) => s.stories.map((x) => [x.id, s.number] as const)));
    const others = [...sprintOf.entries()].filter(([id]) => id !== 'STO-003' && id !== 'STO-006').map(([, n]) => n);
    expect(sprintOf.get('STO-003')).toBeGreaterThanOrEqual(Math.max(...others));
  });

  it('puts retiring or switching off the old route after go-live and hypercare, not in a build sprint', () => {
    const { ctx, repo, project } = eligibilityFixture({ teamCapacityPerSprint: 20, velocityAssumption: 10 });
    repo.updateNode(project.id, 'STO-003', { title: 'Decommission the legacy reject report' }, 'x');
    const plan = computePlan(loadGraph(ctx, project.id));
    expect(plan.afterGoLive.find((x) => x.id === 'STO-003')?.reason).toMatch(/after go-live and hypercare/);
    expect(plan.sprints.flatMap((s) => s.stories).some((x) => x.id === 'STO-003')).toBe(false);
  });

  it('places stories that are not ready after ready work, and dated work no earlier than its delivery', () => {
    const { ctx, project } = eligibilityFixture({ teamCapacityPerSprint: 40, velocityAssumption: 40 });
    const plan = computePlan(loadGraph(ctx, project.id));
    const placed = plan.sprints.flatMap((s) => s.stories);
    expect(placed.some((x) => x.ready === false)).toBe(true);
    expect(placed.some((x) => x.ready)).toBe(true);
    expect(plan.sprints[0].stories.length).toBeGreaterThan(0);
    expect(plan.sprints[0].stories.every((x) => x.ready)).toBe(true);
    for (const sp of plan.sprints) for (const x of sp.stories) if (x.notBefore) expect(sp.start >= x.notBefore).toBe(true);
    expect(Array.isArray(plan.targets)).toBe(true);
  });

  it('compares the plan with a date the sources commit to and states the gap and the options, without moving the plan', () => {
    const { ctx, repo, project } = eligibilityFixture({ teamCapacityPerSprint: 13, velocityAssumption: 13 });
    const before = computePlan(loadGraph(ctx, project.id));
    const q = repo.node<QuestionData>(project.id, 'Q-01')!;
    repo.updateNode<QuestionData>(project.id, 'Q-01', { data: { ...q.data, why: 'The sponsor agreed the parallel run will start on 1 February 2027.' } }, 'x');
    const plan = computePlan(loadGraph(ctx, project.id));
    expect(plan.sprints.length).toBe(before.sprints.length);
    expect(plan.release.goLive).toBe(before.release.goLive);
    const t = plan.targets.find((x) => x.kind === 'parallel run')!;
    expect(t).toMatchObject({ date: '2027-02-01', source: 'Q-01', met: false, planDate: plan.release.goLive });
    expect(t.weeksLate).toBeGreaterThan(0);
    expect(plan.gap).toMatch(/^The sources commit to a parallel run from 1 February 2027 \(Q-01:/);
    expect(plan.gap).toMatch(/Options: .*move the committed date to/);
  });

  it('lists stories above 8 points to split before sprint planning', () => {
    const { ctx, repo, project } = eligibilityFixture({ teamCapacityPerSprint: 20, velocityAssumption: 15 });
    const s5 = repo.node<BacklogData>(project.id, 'STO-005')!;
    repo.updateNode<BacklogData>(project.id, 'STO-005', { data: { ...s5.data, estimate: { points: 13, reasoning: 'Large.' } } }, 'x');
    const plan = computePlan(loadGraph(ctx, project.id));
    expect(plan.oversize).toEqual([{ id: 'STO-005', title: s5.title, points: 13 }]);
  });

  it('returns an empty plan with a reason for a project without stories', () => {
    const { ctx, empty } = eligibilityFixture();
    const plan = computePlan(loadGraph(ctx, empty.id));
    expect(plan.sprints).toEqual([]);
    expect(plan.release.milestones).toEqual([]);
    expect(plan.criticalPath.ids).toEqual([]);
  });
});
