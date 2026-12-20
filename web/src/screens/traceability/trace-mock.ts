// The offline preview's matrix, loaded only with VITE_MOCK=1. It reads the preview's own invented project, so a row's
// trace opens on the same items. A simple reading of the links, for looking at the screen: the real one is
// server/src/tracelinks/links.ts.
import type { BacklogData, RequirementData, TestData } from '@shared/types.ts';
import type { Hole, LinkRequirement, LinkStory, LinkTest, TraceLinks } from '@shared/tracelinks.ts';
import { countsOf, stageReady, type TraceMatrixView } from '@shared/tracematrix.ts';
import { graph, intake, projects } from '../../api/client.ts';

const MEANINGS: TraceMatrixView['meanings'] = {
  'not-run': ['Not run', 'Tests exist but at least one has no real result yet (a reference result does not count).'],
  'not-covered': ['Not covered', 'No test verifies the requirement yet.'],
  'out-of-scope': ['Out of scope', "A Won't-have requirement for this release."],
};

export async function mockView(p: string): Promise<TraceMatrixView> {
  const [reqs, items, testNodes, edges, stages, docs] = await Promise.all([
    graph.nodes<RequirementData>(p, { kind: 'requirement' }), graph.nodes<BacklogData>(p, { kind: 'backlog' }), graph.nodes<TestData>(p, { kind: 'test' }),
    graph.edges(p), projects.stages(p), intake.docs(p),
  ]);
  const doc = docs.find((d) => d.primary) ?? docs[0];
  const sentences = new Map((doc ? await intake.sentences(p, doc.id, doc.currentVersion) : []).map((s) => [s.id, s]));
  const live = <T extends { status: string }>(list: T[]) => list.filter((n) => n.status !== 'retired');
  const storyNodes = live(items).filter((n) => n.data.level === 3);
  const from = (type: string, a: string) => edges.filter((e) => e.type === type && e.from === a).map((e) => e.to);
  const to = (type: string, b: string) => edges.filter((e) => e.type === type && e.to === b).map((e) => e.from);
  const storyIds = new Set(storyNodes.map((s) => s.id));
  const testIds = new Set(live(testNodes).map((t) => t.id));
  const reqIds = new Set(live(reqs).map((r) => r.id));

  const requirements = live(reqs).map((r): LinkRequirement => {
    const stories = from('derives', r.id).filter((id) => storyIds.has(id));
    const tests = to('verifies', r.id).filter((id) => testIds.has(id));
    const key = r.data.priority === 'wont' ? 'out-of-scope' : tests.length ? 'not-run' : 'not-covered';
    return {
      id: r.id, title: r.title, statement: r.data.statement ?? r.title, priority: r.data.priority, outOfScope: r.data.priority === 'wont',
      sources: r.citations.flatMap((c) => {
        const s = sentences.get(c.sentenceId);
        return s && doc ? [{ sentenceId: s.id, docId: doc.id, docName: doc.name, version: doc.currentVersion, idx: s.idx, section: s.sectionPath.join(' > '), text: s.text, primary: true }] : [];
      }),
      stories, tests, uatTests: [], trace: { key, label: MEANINGS[key][0] }, tested: 'no-data', accepted: 'no-uat-test', status: r.status,
    };
  });
  const withTest = new Set(requirements.filter((r) => r.tests.length).map((r) => r.id));
  const stories = storyNodes.map((s): LinkStory => {
    const behind = to('derives', s.id).filter((id) => reqIds.has(id));
    const own = to('tests', s.id).filter((id) => testIds.has(id));
    return { id: s.id, title: s.title, level: 3, requirements: behind, tests: own, coveredViaRequirement: !own.length && behind.length > 0 && behind.every((id) => withTest.has(id)), status: s.status };
  });
  const tests = live(testNodes).map((t): LinkTest => ({
    id: t.id, title: t.title, uat: !!t.data.uat, layer: t.data.layer, stories: from('tests', t.id).filter((id) => storyIds.has(id)), requirements: from('verifies', t.id).filter((id) => reqIds.has(id)),
  }));

  const counted = requirements.filter((r) => !r.outOfScope);
  const holes: Hole[] = [
    ...counted.filter((r) => !r.stories.length).map((r): Hole => ({ kind: 'requirement-no-story', id: r.id, title: r.title, why: 'No story builds this requirement yet.' })),
    ...counted.filter((r) => !r.tests.length).map((r): Hole => ({ kind: 'requirement-no-test', id: r.id, title: r.title, why: 'No test case verifies this requirement yet.' })),
    ...stories.filter((s) => !s.tests.length).map((s): Hole => ({ kind: 'story-no-test', id: s.id, title: s.title, coveredViaRequirement: s.coveredViaRequirement, why: s.coveredViaRequirement ? 'No test of its own; a test case covers its requirement.' : 'No test is linked to this story.' })),
    ...stories.filter((s) => !s.requirements.length).map((s): Hole => ({ kind: 'story-no-requirement', id: s.id, title: s.title, why: 'No live requirement leads to this story.' })),
    ...tests.filter((t) => !t.requirements.length).map((t): Hole => ({ kind: 'test-no-requirement', id: t.id, title: t.title, why: 'It verifies no requirement in the project.' })),
  ];
  const links: TraceLinks = {
    projectKey: p, generatedAt: new Date().toISOString(), evidence: 'none', referenceSetAside: 0, requirements, stories, tests, holes,
    totals: {
      requirements: counted.length, outOfScope: requirements.length - counted.length, separate: 0,
      withStories: counted.filter((r) => r.stories.length).length, withTests: counted.filter((r) => r.tests.length).length,
      tested: 0, accepted: 0, stories: stories.length, storiesWithTests: stories.filter((s) => s.tests.length).length, tests: tests.length,
    },
  };
  const ready = stageReady(links, stages);
  const since = { id: 'TP-001', builtAt: '2026-12-10T09:40:00.000Z' };
  const counts = countsOf(links, ready);
  return {
    links, ready, meanings: MEANINGS,
    packages: [{ ...since, builtByRole: 'author', counts, holeCount: holes.length, manifestSha: '5f1c'.repeat(16) }],
    lastDelta: { since, opened: [], closed: [], before: counts, after: counts, notes: [] },
  };
}
