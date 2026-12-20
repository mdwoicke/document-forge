// The one set of links behind Traceability, Review gates and Objectives (shared/tracelinks.ts). A pure read, no model.
// Nothing is re-derived here: the stories and tests of a requirement come from coverage(), test state from traceStatus
// and resultView, the evidence mode from the dashboard, and the two groups and open doubts from graph/unsettled.ts.
import type { Ctx } from '../context.ts';
import type { BacklogData, GraphNode, RequirementData, ResultStatus, TestData, TestResult } from '../../../shared/types.ts';
import type { Evidence, Hole, LinkRequirement, LinkSource, LinkStory, LinkTest, TraceLinks, Tri } from '../../../shared/tracelinks.ts';
import { byNodeId, capabilityOf, loadGraph, requirementsOf, type Graph } from '../docs/graph.ts';
import { storiesOf, testsOf } from '../docs/renderers/common.ts';
import { resultView, traceStatus } from '../docs/renderers/testing-common.ts';
import { coverage, type CoverageRequirement } from '../graph/coverage.ts';
import { unsettledRequirements } from '../graph/unsettled.ts';
import { latest, latestSystemStatus, perRun, resultEvidence } from '../results/dashboard.ts';
import { listRuns, projectResultsWithOrigin } from '../results/store.ts';

const sortIds = (ids: Iterable<string>) => [...new Set(ids)].sort((a, b) => byNodeId({ id: a }, { id: b }));
const levelOf = (n: GraphNode | undefined) => Number((n?.data as { level?: unknown } | undefined)?.level ?? 3);
const isStory = (n: GraphNode | undefined) => n?.kind === 'backlog' && levelOf(n) === 3;

function hasTable(ctx: Ctx, name: string): boolean {
  return !!ctx.db.prepare("select name from sqlite_master where type = 'table' and name = ?").get(name);
}

/** Tests with a stored result, split by the dashboard's evidence rule; `setAside` holds the latest sample or reference status. */
function storedResults(ctx: Ctx, projectId: string, g: Graph): { real: Set<string>; setAside: Map<string, ResultStatus> } {
  const real = new Set<string>();
  if (!hasTable(ctx, 'test_runs') || !hasTable(ctx, 'test_results')) return { real, setAside: new Map() };
  const sourceOf = new Map(listRuns(ctx.db, projectId).map((r) => [r.id, r.source as string]));
  const aside: TestResult[] = [];
  for (const { origin, ...r } of projectResultsWithOrigin(ctx.db, projectId)) {
    const t = r.testId ? g.get<TestData>(r.testId) : undefined;
    if (t?.kind !== 'test') continue;
    if (resultEvidence({ origin, source: sourceOf.get(r.runId) }, t.data?.layer) === 'real') real.add(t.id); else aside.push(r);
  }
  const setAside = new Map<string, ResultStatus>();
  for (const [id, points] of perRun(aside, new Set(aside.map((r) => r.testId!)))) { const p = latest(points); if (p) setAside.set(id, p.status); }
  return { real, setAside };
}

/**
 * Every requirement, story and test of a project with the links between them, and the holes.
 *
 * Two things a caller should know:
 * - A requirement that derives both a story and that story's epic lists only the story (coverage's rule), while the other
 *   stories under the epic still name the requirement. So a story's `requirements` can hold a requirement that does not
 *   list the story; every story a requirement lists does name it back.
 * - totals.withStories is coverage's count. A requirement whose only backlog link is a sub-task with no live story above
 *   it counts there, and has no hole, though its `stories` list is empty.
 */
export function buildLinks(ctx: Ctx, projectId: string, g: Graph = loadGraph(ctx, projectId)): TraceLinks {
  const pid = g.project.id;
  const cov = coverage(ctx.repo, ctx.db, pid);
  const jira = new Map<string, string>();
  if (hasTable(ctx, 'jira_links')) {
    for (const l of ctx.db.prepare('select node_id, jira_key from jira_links where project_id = ?').all(pid) as { node_id: string; jira_key: string }[]) jira.set(l.node_id, l.jira_key);
  }
  const withJira = (id: string) => (jira.has(id) ? { jiraKey: jira.get(id)! } : {});

  // ---------- evidence ----------
  const stored = storedResults(ctx, pid, g);
  const mode = g.dashboard?.()?.evidence;
  // The dashboard says 'none' when only reference validator results exist; results do exist then, and none of them count.
  const evidence: Evidence = mode === 'real' ? 'real' : mode === 'sample' || stored.setAside.size ? 'reference-only' : 'none';

  // ---------- tests ----------
  const testNodes = g.kind<TestData>('test');
  const views = new Map(testNodes.map((t) => [t.id, resultView(g, t)]));
  // Only for the date of a real result that is older than the latest reference one.
  const systemLatest = evidence === 'real' ? latestSystemStatus(ctx.db, pid, (id) => g.get<TestData>(id)?.data?.layer) : new Map<string, { ranAt: string }>();
  const tests: LinkTest[] = testNodes.map((t) => {
    const status = views.get(t.id)!.status;
    const last = g.results.get(t.id);
    const lastIsReal = !!last && resultEvidence({ origin: last.runOrigin, source: last.runSource }, t.data?.layer) === 'real';
    const ranAt = status ? (lastIsReal ? last.ranAt : systemLatest.get(t.id)?.ranAt) : undefined;
    const aside = stored.setAside.get(t.id);
    return {
      id: t.id, title: t.title, uat: !!t.data?.uat, layer: t.data?.layer ?? 'manual',
      ...(status ? { status } : {}), ...(ranAt ? { ranAt } : {}), ...(aside ? { referenceSetAside: aside } : {}),
      stories: g.out(t.id, 'tests').filter(isStory).map((s) => s.id),
      requirements: g.out(t.id, 'verifies').filter((r) => r.kind === 'requirement').map((r) => r.id),
      ...withJira(t.id),
    };
  });

  // ---------- requirements ----------
  const covered = new Map<string, { item: CoverageRequirement; capabilityId?: string }>();
  for (const row of cov.rows) for (const item of row.items) covered.set(item.reqId, { item, capabilityId: row.capabilityId });
  const unsettled = unsettledRequirements(g.nodes, g.edges);
  const docs = new Map(ctx.repo.listDocs(pid).map((d) => [d.id, { doc: d, versions: new Map(ctx.repo.listDocVersions(d.id).map((v) => [v.id, v.version])) }]));
  const sourcesOf = (r: GraphNode): LinkSource[] => [...new Set(r.citations.map((c) => c.sentenceId))].flatMap((id) => {
    const s = ctx.repo.sentence(id);
    const d = s && docs.get(s.docId);
    if (!s || !d) return [];
    return [{
      sentenceId: s.id, docId: s.docId, docName: d.doc.name, version: d.versions.get(s.docVersionId) ?? d.doc.currentVersion,
      idx: s.idx, section: s.sectionPath.join(' > '), text: s.text, primary: !!d.doc.primary,
    }];
  });
  /** A sub-task stands for the story above it; one with no live story above it is left out. */
  const asStory = (id: string): string[] => (isStory(g.get(id)) ? [id] : g.in(id, 'parent').filter(isStory).map((s) => s.id));

  const requirements: LinkRequirement[] = g.kind<RequirementData>('requirement').map((r) => {
    const hit = covered.get(r.id);
    // coverage() lists a Won't-have by id only, so its links are read from the graph for display.
    const stories = sortIds((hit?.item.stories ?? storiesOf(g, r.id).map((s) => s.id)).flatMap(asStory));
    const testIds = sortIds(hit?.item.tests ?? testsOf(g, r.id).map((t) => t.id));
    const uatTests = testIds.filter((id) => g.get<TestData>(id)?.data?.uat);
    const trace = traceStatus(g, r);
    // No data is per requirement: a real result somewhere else in the project says nothing about this one.
    const ran = (ids: string[]) => ids.some((id) => !!views.get(id)?.status);
    const tested: Tri = evidence !== 'real' ? 'no-data' : trace.key === 'passing' ? 'yes' : testIds.length && !ran(testIds) ? 'no-data' : 'no';
    const accepted: LinkRequirement['accepted'] = !uatTests.length ? 'no-uat-test' : evidence !== 'real' || !ran(uatTests) ? 'no-data'
      : uatTests.every((id) => views.get(id)?.status === 'passed') ? 'yes' : 'no';
    const cap = (hit?.capabilityId ? g.get(hit.capabilityId) : undefined) ?? capabilityOf(g, r);
    const u = unsettled.get(r.id);
    const d = r.data;
    return {
      id: r.id, title: r.title, statement: d?.statement ?? r.title,
      ...(d?.sourceRef ? { sourceRef: d.sourceRef } : {}), ...(d?.priority ? { priority: d.priority } : {}),
      ...(cap ? { capability: { id: cap.id, number: String((cap.data as { number?: unknown } | undefined)?.number ?? ''), title: cap.title } } : {}),
      ...(hit?.item.group ? { group: hit.item.group } : {}),
      outOfScope: !hit, sources: sourcesOf(r), stories, tests: testIds, uatTests,
      trace: { key: trace.key, label: trace.label, ...(trace.why ? { why: trace.why } : {}) },
      tested, accepted, ...(u ? { unsettled: u.why } : {}),
      status: r.status, ...(r.status === 'stale' ? { stale: r.staleReason || 'Its source changed.' } : {}),
    };
  });

  // ---------- stories ----------
  const listedBy = new Map<string, string[]>();
  for (const r of requirements) for (const s of r.stories) (listedBy.get(s) ?? listedBy.set(s, []).get(s)!).push(r.id);
  const testsOfReq = new Map(requirements.map((r) => [r.id, r.tests]));
  const testsOfStory = new Map<string, string[]>();
  for (const t of tests) for (const s of t.stories) (testsOfStory.get(s) ?? testsOfStory.set(s, []).get(s)!).push(t.id);
  const stories: LinkStory[] = g.kind<BacklogData>('backlog').filter(isStory).map((s) => {
    const reqs = sortIds([...requirementsOf(g, s.id).map((r) => r.id), ...(listedBy.get(s.id) ?? [])]);
    const own = testsOfStory.get(s.id) ?? [];
    const points = s.data?.estimate?.points;
    return {
      id: s.id, title: s.title, ...(typeof points === 'number' ? { points } : {}), level: 3, requirements: reqs, tests: own,
      coveredViaRequirement: !own.length && reqs.length > 0 && reqs.every((id) => testsOfReq.get(id)?.length),
      ...withJira(s.id), status: s.status,
    };
  });

  // ---------- holes ----------
  const holes: Hole[] = [];
  const counted = requirements.filter((r) => !r.outOfScope && !r.group);
  const noStory = new Set(cov.rows.filter((row) => !row.group).flatMap((row) => row.gaps.noStory));
  const noTest = new Set(cov.rows.filter((row) => !row.group).flatMap((row) => row.gaps.noTest));
  for (const r of counted) if (noStory.has(r.id)) holes.push({ kind: 'requirement-no-story', id: r.id, title: r.title, why: 'No story builds this requirement yet.' });
  for (const r of counted) if (noTest.has(r.id)) holes.push({ kind: 'requirement-no-test', id: r.id, title: r.title, why: 'No test case verifies this requirement yet.' });
  for (const s of stories) {
    if (s.tests.length) continue;
    const via = sortIds(s.requirements.flatMap((id) => testsOfReq.get(id) ?? []));
    const some = `${via.slice(0, 3).join(', ')}${via.length > 3 ? ` and ${via.length - 3} more` : ''}`;
    holes.push({
      kind: 'story-no-test', id: s.id, title: s.title, coveredViaRequirement: s.coveredViaRequirement,
      why: s.coveredViaRequirement ? `No test of its own; ${s.requirements.length === 1 ? 'its requirement is' : 'its requirements are'} tested by ${some}.`
        : !s.requirements.length ? 'No test is linked to this story, and it traces to no requirement.'
          : via.length ? 'No test is linked to this story, and at least one requirement behind it has no test.'
            : `No test is linked to this story or to ${s.requirements.length === 1 ? 'the requirement' : 'any requirement'} behind it.`,
    });
  }
  for (const s of stories) if (!s.requirements.length) holes.push({ kind: 'story-no-requirement', id: s.id, title: s.title, why: 'No live requirement leads to this story, directly or through its feature or epic.' });
  for (const t of cov.orphanTests) holes.push({ kind: 'test-no-requirement', id: t.testId, title: t.title, why: t.reason });
  for (const r of counted) if (!g.get(r.id)!.citations.length) holes.push({ kind: 'requirement-no-source', id: r.id, title: r.title, why: 'It cites no sentence in the source documents.' });

  return {
    projectKey: g.project.key, generatedAt: new Date().toISOString(), evidence,
    referenceSetAside: tests.filter((t) => t.referenceSetAside && !stored.real.has(t.id)).length,
    requirements, stories, tests, holes,
    totals: {
      requirements: cov.totals.requirements, outOfScope: cov.totals.outOfScope, separate: cov.totals.separate,
      withStories: cov.totals.withStories, withTests: cov.totals.withTests,
      tested: counted.filter((r) => r.tested === 'yes').length, accepted: counted.filter((r) => r.accepted === 'yes').length,
      stories: stories.length, storiesWithTests: stories.filter((s) => s.tests.length).length, tests: tests.length,
    },
  };
}
