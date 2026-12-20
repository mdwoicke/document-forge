import { describe, it, expect } from 'vitest';
import type { DocBlock, GraphNode, RiskData, CapabilityData, BacklogData } from '../../../../shared/types.ts';
import { eligibilityFixture } from '../fixture.ts';
import { loadGraph } from '../graph.ts';
import { renderFromGraph } from '../registry.ts';
import { computePlan } from '../../plan/planner.ts';
import { findDates, dateKind, readerText, measurementPeriod, externalMilestones } from './plan-facts.ts';

type Table = Extract<DocBlock, { t: 'table' }>;
const table = (blocks: DocBlock[], idPart: string) => blocks.find((b): b is Table => b.t === 'table' && b.id.includes(idPart))!;
const text = (blocks: DocBlock[]) => blocks.map((b) => (b.t === 'table' ? b.rows.map((r) => r.cells.join(' ')).join('\n') : 'text' in b ? b.text : b.t === 'list' ? b.items.map((i) => i.text).join('\n') : '')).join('\n');

/** The eligibility fixture with a sub-capability, a dated supplier delivery and a duplicate story in another epic. */
function richFixture(settings: Record<string, unknown> = {}) {
  const f = eligibilityFixture({ teamCapacityPerSprint: 13, velocityAssumption: 13, sprintStartDate: '2027-01-04', ...settings });
  const pid = f.project.id;
  const base = f.repo.nodeList.find((n) => n.id === 'CAP-1')!;
  f.repo.nodeList.push({ ...base, id: 'CAP-1.1', title: 'Validate member records', data: { number: '1.1', level: 2, description: 'Check each record.' } as CapabilityData } as GraphNode);
  f.repo.addEdge(pid, 'CAP-1', 'CAP-1.1', 'parent');
  f.repo.addEdge(pid, 'REQ-003', 'CAP-1.1', 'derives');
  const risk = f.repo.nodeList.find((n) => n.id === 'RSK-03')!;
  f.repo.nodeList.push({ ...risk, id: 'RSK-04', title: 'Validation code list from the clearinghouse', data: { raidType: 'dependency', description: 'The clearinghouse is due to supply the validation code list by 15 March 2027.', probability: 'medium', impact: 'high', mitigation: 'Track the delivery. Treat REQ-003 as met by c6 and c7.', owner: 'Project manager' } as RiskData } as GraphNode);
  f.repo.addEdge(pid, 'REQ-003', 'RSK-04', 'raises');
  const sto = f.repo.nodeList.find((n) => n.id === 'STO-001')! as GraphNode<BacklogData>;
  const epic = f.repo.nodeList.find((n) => n.id === 'EPI-01')!;
  f.repo.nodeList.push({ ...epic, id: 'EPI-02', title: 'Second intake' } as GraphNode);
  f.repo.nodeList.push({ ...sto, id: 'STO-007', data: { ...sto.data, estimate: { points: 2, reasoning: 'Small.' } } } as GraphNode);
  f.repo.addEdge(pid, 'EPI-02', 'STO-007', 'parent');
  f.repo.addEdge(pid, 'REQ-001', 'STO-007', 'derives');
  return { ...f, g: loadGraph(f.ctx, pid) };
}

describe('planning facts', () => {
  it('finds days, quarters and year ends, and tells arrivals from deadlines', () => {
    expect(findDates('NVCA will supply the code list by 1 February 2027.').map((d) => d.date)).toEqual(['2027-02-01']);
    expect(findDates('from the second quarter of 2027')[0]).toMatchObject({ date: '2027-04-01', until: '2027-06-30' });
    expect(findDates('due by the end of 2027')[0].date).toBe('2027-12-31');
    expect(findDates('In 2027 the plan will begin moving; mid-2027 a new group arrives.')).toEqual([]);
    expect(dateKind('NVCA will supply the code list by 1 February 2027.')).toBe('available');
    expect(dateKind('The FTP transfer must be retired by 31 December 2027.')).toBe('deadline');
    expect(readerText('Agree acceptance criteria. Treat REQ-015 as met by c6 and c7.')).toBe('Agree acceptance criteria.');
    expect(measurementPeriod({ title: 'Retire the roster after a clean month', data: { description: '', acceptance: [] } as unknown as BacklogData })).toMatchObject({ months: 1 });
  });

  it('turns a dated RAID dependency into an external milestone linked to the stories that need it', () => {
    const { g } = richFixture();
    const { dated, undated } = externalMilestones(g, '2027-01-04');
    const m = dated.find((x) => x.date === '2027-03-15')!;
    expect(m.kind).toBe('available');
    expect(m.owner).toBe('Project Manager'); // shown as the RAID log shows the owner (raidOwner)
    expect(m.stories).toContain('STO-002');
    expect(undated.map((u) => u.id)).toContain('DEP-03');
  });
});

describe('work breakdown structure', () => {
  it('numbers from the capability hierarchy, rolls points and days up to a total that adds up, and flags duplicates', () => {
    const { g } = richFixture();
    const plan = computePlan(g);
    const m = renderFromGraph(g, 'wbs');
    const t = table(m.blocks, 'table:wbs');
    expect(t.columns).toEqual(['WBS', 'ID', 'Work item', 'Level', 'Type', 'Story points', 'Effort (days)', 'Sequence', 'Depends on']);
    const byTitle = (s: string) => t.rows.find((r) => r.cells[2].startsWith(s))!;
    expect(byTitle('Receive and validate eligibility files').cells[0]).toBe('1');
    expect(byTitle('Validate member records').cells.slice(0, 4)).toEqual(['1.1', 'CAP-1.1', 'Validate member records', 'Sub-capability']);
    // no row cites its own id as its source
    for (const r of t.rows) if (r.cells[1]) expect(r.refs ?? []).not.toContain(r.cells[1]);
    expect(byTitle('Eligibility record validator').cells[0]).toBe('1.1.1');
    expect(byTitle('Validate each member record').cells[0]).toBe('1.1.1.1');
    // every number column is a plain number, and the total equals the plan's points
    const total = t.rows[t.rows.length - 1];
    expect(total.cells[2]).toBe('Total');
    expect(Number(total.cells[5])).toBe(plan.totals.points);
    expect(Number(total.cells[6])).toBe(15);
    const top = t.rows.filter((r) => /^\d+$/.test(r.cells[0]));
    expect(top.reduce((a, r) => a + Number(r.cells[5]), 0)).toBe(plan.totals.points);
    for (const r of t.rows) for (const c of [r.cells[5], r.cells[6]]) expect(c === '' || /^\d+$/.test(c)).toBe(true);
    expect(text(m.blocks)).not.toMatch(/Not sequenced|\b1 days\b|\bpoints\b.*\bdays\b.*Estimate/);
    // the duplicate is flagged, not listed silently twice
    const dup = t.rows.find((r) => r.cells[2].includes('possible duplicate of'))!;
    expect(dup.assumption).toBe(true);
    expect(dup.cells[2]).toMatch(/possible duplicate of [\d.]+ STO-00[17]/);
  });
});

describe('sprint plan', () => {
  it('gives every sprint a goal, marks stories that are not ready or wait for a delivery, and states the real slack', () => {
    const { g } = richFixture();
    const m = renderFromGraph(g, 'sprint-plan');
    const all = text(m.blocks);
    const plan = computePlan(g);
    for (const s of plan.sprints) expect(m.blocks.some((b) => b.t === 'p' && b.id.includes(`sprint:${s.number}:goal`) && /^Sprint goal: (?:by the sprint review|once its blocking questions|no work can start)/.test(b.text))).toBe(true);
    // STO-003 rests on blocking question Q-01; STO-002 waits for the code list due 15 March 2027
    const rows = m.blocks.filter((b): b is Table => b.t === 'table' && /table:sprint:\d/.test(b.id)).flatMap((b) => b.rows);
    expect(rows.find((r) => r.cells[1] === 'STO-003')!.cells[6]).toMatch(/Starts only when Q-01 is answered/);
    const s2 = rows.find((r) => r.cells[1] === 'STO-002')!;
    // STO-002 needs the code list due 15 March 2027, so it is placed in a sprint that starts on or after that date
    expect(s2.cells[6]).toMatch(/15 March 2027/);
    const s2Sprint = plan.sprints.find((sp) => sp.stories.some((x) => x.id === 'STO-002'))!;
    expect(s2Sprint.start >= '2027-03-15').toBe(true);
    // sprint 1 holds only ready work when ready work exists
    if (plan.sprints.flatMap((sp) => sp.stories).some((x) => x.ready)) expect(plan.sprints[0].stories.every((x) => x.ready)).toBe(true);
    expect(all).toMatch(/placed but at risk/);
    expect(all).not.toMatch(/A slip on any of these stories moves the build-complete date\./);
    expect(all).toMatch(/Go-live is planned for \w+day \d{4}-\d{2}-\d{2}, a working day/);
    expect(all).toMatch(/US federal public holidays/);
  });

  it('shows holiday capacity as reduced capacity, not as low load', () => {
    const { g } = richFixture({ sprintStartDate: '2026-12-28' });
    const m = renderFromGraph(g, 'sprint-plan');
    const first = table(m.blocks, 'table:summary').rows[0];
    expect(first.cells[6]).toMatch(/^\d+ of 13 \(holidays\)$/);
  });
});

describe('release plan', () => {
  it('lists dated external milestones, undated dependencies in amber, go/no-go criteria, and each story once', () => {
    const { g } = richFixture();
    const m = renderFromGraph(g, 'release-plan');
    const all = text(m.blocks);
    const ext = table(m.blocks, 'table:external');
    expect(ext.rows.some((r) => r.cells[0] === '2027-03-15' && r.cells[2] === 'Arrives')).toBe(true);
    const tbc = ext.rows.find((r) => r.cells[0].startsWith('Date to be confirmed by Database Administrator'))!;
    expect(tbc.assumption).toBe(true);
    const gng = table(m.blocks, 'table:go-no-go');
    expect(gng.rows.map((r) => r.cells[0])).toEqual(expect.arrayContaining(['Test cases executed', 'Must-have requirements covered by a test', 'Blocking questions answered and conflicts resolved']));
    expect(all).not.toMatch(/c6 and c7/);
    const sprints = table(m.blocks, 'table:sprints');
    for (const r of sprints.rows) {
      const ids: string[] = r.cells.join(' ').match(/STO-\d+/g) ?? [];
      expect(r.refs ?? []).toEqual([]);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });
});

describe('plan package: sprint and release timelines', () => {
  const mermaids = (blocks: DocBlock[], key: string) => blocks.filter((b): b is Extract<DocBlock, { t: 'mermaid' }> => b.t === 'mermaid' && b.id.includes(key));

  it('opens the sprint plan with a timeline of sprint columns, epic spans and go-live, and shades overloaded sprints', () => {
    const { g } = richFixture();
    const m = renderFromGraph(g, 'sprint-plan');
    const pics = mermaids(m.blocks, ':timeline');
    expect(pics.length).toBeGreaterThan(0);
    const first = m.blocks.findIndex((b) => b.t === 'mermaid');
    const capacity = m.blocks.findIndex((b) => b.t === 'h' && /Capacity/.test(b.text));
    expect(capacity).toBeGreaterThan(0);
    expect(first).toBeLessThan(capacity);
    const code = pics.map((p) => p.code).join('\n');
    expect(code).toMatch(/subgraph c1\["Sprint 1"\]/);
    expect(code).toMatch(/EPI-01 [^"]*<br\/>S\d+ to S\d+, \d+ pts/);
    expect(pics[pics.length - 1].code).toMatch(/golive\(\["Go-live /);
    for (const p of pics) expect(p.code.split('\n').filter((l) => /^\s+subgraph c\d+/.test(l)).length).toBeLessThanOrEqual(5);
    // the sprints table shades sprints above the velocity assumption or the capacity left, and says so
    const t = table(m.blocks, 'sprint-plan:table:summary');
    expect(t.amber).toMatch(/above the velocity assumption/);
    for (const r of t.rows) expect(!!r.assumption).toBe(Number(r.cells[4]) > 13);
  });

  it('draws the release milestones on one timeline with the go/no-go decision as a question with labelled exits', () => {
    const { g } = richFixture();
    const m = renderFromGraph(g, 'release-plan');
    const [pic] = mermaids(m.blocks, ':timeline');
    expect(pic).toBeDefined();
    expect(pic.code).toMatch(/gng\{"Every go\/no-go criterion met[^"]*\?"\}/);
    expect(pic.code).toMatch(/gng -->\|Yes\| gl/);
    expect(pic.code).toMatch(/gng -->\|No\| hold/);
    expect(pic.code).toMatch(/Build complete/);
    const lead = m.blocks[m.blocks.indexOf(pic) - 1];
    expect(lead.t).toBe('p');
  });
});
