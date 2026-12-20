// Capability coverage heat map: per capability, how many requirements have stories, tests and
// passing results, with the requirement ids behind every gap.
import type { DatabaseSync } from 'node:sqlite';
import type { Repo } from '../context.ts';
import type { RequirementData, CapabilityData, Moscow, TestData } from '../../../shared/types.ts';
import { naturalCompare } from './lineage.ts';
import { latestSystemStatus } from '../results/dashboard.ts';
import { GROUP_LABEL, requirementGroup, unsettledRequirements, type RequirementGroup } from './unsettled.ts';

/** 'unconfirmed': every test passes, but the requirement rests on an open question or an unsettled conflict. */
export type RequirementCoverageState = 'no-tests' | 'not-run' | 'in-progress' | 'passed' | 'unconfirmed' | 'failed';

export interface CoverageRequirement {
  reqId: string; title: string; priority?: Moscow;
  stories: string[]; tests: string[];
  executed: number; passed: number; failed: number; notRun: number;
  state: RequirementCoverageState;
  /** Why passes do not prove it yet ("Q-25", "conflicts with REQ-068"); set with state 'unconfirmed' or whenever something is unsettled. */
  unconfirmed?: string;
  unconfirmedBy?: string[];
  /** A stated assumption or an obligation on another party: shown in its own group, left out of must-have coverage. */
  group?: RequirementGroup;
}

/** Field names follow Dashboard.byCapability, plus gap lists and the per-requirement breakdown. */
export interface CoverageRow {
  capability: string;          // capability number, or "" for requirements without a known capability
  capabilityId?: string;       // CAP-2.1
  title: string;
  requirements: number; withStories: number; withTests: number;
  executed: number; passed: number; failed: number; notRun: number;
  /** Requirements whose tests all pass but which rest on something unsettled (not counted in passed). */
  unconfirmed: number;
  result: 'empty' | RequirementCoverageState;
  gaps: { noStory: string[]; noTest: string[]; notRun: string[]; failed: string[]; unconfirmed: string[] };
  /** Set on the rows that hold stated assumptions or obligations on other parties instead of a capability. */
  group?: RequirementGroup;
  items: CoverageRequirement[];
  /** Won't-have requirements: out of scope, not tested. Left out of every count, gap and item above. */
  outOfScope: { reqId: string; title: string }[];
}

/** A test case that verifies no live requirement, so no coverage row can count it. */
export interface OrphanTest { testId: string; title: string; reason: string }

export interface Coverage {
  rows: CoverageRow[];
  totals: Omit<CoverageRow, 'capability' | 'capabilityId' | 'title' | 'items' | 'result' | 'gaps' | 'outOfScope' | 'group'> & { outOfScope: number; /** requirements in the assumption and other-party groups, left out of the sums above */ separate: number };
  orphanTests: OrphanTest[];
}

const EXECUTED = new Set(['passed', 'failed', 'flaky']);
const PASSING = new Set(['passed', 'flaky']);

export function coverage(repo: Repo, db: DatabaseSync, projectId: string): Coverage {
  const live = repo.nodes(projectId).filter((n) => n.status !== 'retired');
  const byId = new Map(live.map((n) => [n.id, n] as const));
  const caps = live.filter((n) => n.kind === 'capability')
    .sort((a, b) => naturalCompare(String((a.data as CapabilityData).number ?? a.id), String((b.data as CapabilityData).number ?? b.id)));
  const capByNumber = new Map(caps.map((c) => [String((c.data as CapabilityData).number ?? ''), c] as const));
  const edges = repo.edges(projectId, { type: ['derives', 'verifies'] });
  // Same latest status as the readiness verdict: system runs only, a later skip does not undo a result.
  const latest = latestSystemStatus(db, projectId, (id) => (byId.get(id)?.data as { layer?: TestData['layer'] } | undefined)?.layer);
  const parentEdges = new Map<string, string[]>();
  for (const e of repo.edges(projectId, { type: 'parent' })) parentEdges.set(e.from, [...(parentEdges.get(e.from) ?? []), e.to]);

  const rows = new Map<string, CoverageRow>();
  const blank = (capability: string, title: string, capabilityId?: string): CoverageRow => {
    const r: CoverageRow = {
      capability, title, requirements: 0, withStories: 0, withTests: 0, executed: 0, passed: 0, failed: 0, notRun: 0, unconfirmed: 0,
      result: 'empty', gaps: { noStory: [], noTest: [], notRun: [], failed: [], unconfirmed: [] }, items: [], outOfScope: [],
    };
    if (capabilityId) r.capabilityId = capabilityId;
    return r;
  };
  for (const c of caps) {
    const num = String((c.data as CapabilityData).number ?? '');
    rows.set(c.id, blank(num, c.title, c.id));
  }
  const UNASSIGNED = '__unassigned__';
  const unsettled = unsettledRequirements(live, repo.edges(projectId, { type: ['raises', 'conflicts'] }));

  for (const req of live.filter((n) => n.kind === 'requirement')) {
    const d = (req.data ?? {}) as RequirementData;
    let cap = d.capabilityRef ? capByNumber.get(String(d.capabilityRef)) : undefined;
    if (!cap) {
      const viaEdge = edges.find((e) => e.type === 'derives' && e.from === req.id && byId.get(e.to)?.kind === 'capability');
      if (viaEdge) cap = byId.get(viaEdge.to);
    }
    const group = requirementGroup(req as never);
    const key = group ? `__group__${group}` : cap ? cap.id : UNASSIGNED;
    if (!rows.has(key)) { const b = blank('', group ? GROUP_LABEL[group] : 'Requirements without a capability'); if (group) b.group = group; rows.set(key, b); }
    const row = rows.get(key)!;
    if (d.priority === 'wont') { row.outOfScope.push({ reqId: req.id, title: req.title }); continue; }

    // Stories (level 3 or 4) derived from the requirement; failing that, stories under a derived epic or feature.
    const level = (id: string) => Number((byId.get(id)?.data as { level?: unknown } | undefined)?.level ?? 3);
    const derived = edges.filter((e) => e.type === 'derives' && e.from === req.id && byId.get(e.to)?.kind === 'backlog').map((e) => e.to);
    let stories = derived.filter((id) => level(id) >= 3);
    if (!stories.length && derived.length) {
      const seen = new Set<string>(derived);
      const queue = [...derived];
      while (queue.length) {
        const id = queue.shift()!;
        for (const e of parentEdges.get(id) ?? []) {
          if (seen.has(e) || byId.get(e)?.kind !== 'backlog') continue;
          seen.add(e);
          if (level(e) >= 3) stories.push(e); else queue.push(e);
        }
      }
      stories = [...new Set(stories)];
    }
    const tests = edges.filter((e) => e.type === 'verifies' && e.to === req.id && byId.get(e.from)?.kind === 'test').map((e) => e.from);
    let executed = 0, passed = 0, failed = 0, notRun = 0;
    for (const t of tests) {
      const r = latest.get(t);
      if (!r || !EXECUTED.has(r.status)) { notRun++; continue; }
      executed++;
      if (PASSING.has(r.status)) passed++; else failed++;
    }
    const u = unsettled.get(req.id);
    const state: RequirementCoverageState = !tests.length ? 'no-tests' : failed ? 'failed' : passed === tests.length ? (u ? 'unconfirmed' : 'passed') : executed ? 'in-progress' : 'not-run';
    const item: CoverageRequirement = { reqId: req.id, title: req.title, stories, tests, executed, passed, failed, notRun, state };
    if (d.priority) item.priority = d.priority;
    if (u) { item.unconfirmed = u.why; item.unconfirmedBy = [...u.questions, ...u.conflicts]; }
    if (group) item.group = group;
    row.items.push(item);
    row.requirements++;
    if (stories.length) row.withStories++; else row.gaps.noStory.push(req.id);
    if (tests.length) row.withTests++; else row.gaps.noTest.push(req.id);
    if (executed) row.executed++;
    if (state === 'passed') row.passed++;
    if (state === 'unconfirmed') { row.unconfirmed++; row.gaps.unconfirmed.push(req.id); }
    if (state === 'failed') { row.failed++; row.gaps.failed.push(req.id); }
    if (state === 'not-run' || state === 'in-progress') { row.notRun++; row.gaps.notRun.push(req.id); }
  }

  for (const row of rows.values()) {
    if (!row.requirements) { row.result = 'empty'; continue; }
    row.result = row.failed ? 'failed' : row.passed === row.requirements ? 'passed' : row.passed + row.unconfirmed === row.requirements ? 'unconfirmed' : row.withTests === 0 ? 'no-tests' : row.executed ? 'in-progress' : 'not-run';
  }

  const rank = (k: string) => (k.startsWith('__group__') ? 2 : k === UNASSIGNED ? 1 : 0);
  const list = [...rows.entries()].sort((a, b) => rank(a[0]) - rank(b[0])).map(([, r]) => r);
  const sums = { requirements: 0, withStories: 0, withTests: 0, executed: 0, passed: 0, failed: 0, notRun: 0, unconfirmed: 0 };
  for (const r of list) if (!r.group) for (const k of Object.keys(sums) as (keyof typeof sums)[]) sums[k] += r[k];
  const totals = { ...sums, outOfScope: list.reduce((n, r) => n + r.outOfScope.length, 0), separate: list.filter((r) => r.group).reduce((n, r) => n + r.requirements, 0) };

  const orphanTests: OrphanTest[] = [];
  for (const t of live.filter((n) => n.kind === 'test').sort((a, b) => naturalCompare(a.id, b.id))) {
    const targets = edges.filter((e) => e.type === 'verifies' && e.from === t.id).map((e) => e.to);
    if (targets.some((id) => byId.get(id)?.kind === 'requirement')) continue;
    orphanTests.push({
      testId: t.id, title: t.title,
      reason: targets.length ? `It verifies ${targets.join(', ')}, which ${targets.length === 1 ? 'is' : 'are'} retired or not a requirement.` : 'It is not linked to any requirement.',
    });
  }
  return { rows: list, totals, orphanTests };
}
