// Requirement river: one picture of the counted requirements flowing from their source sentences to stories, tests and
// results. Worked out from the same links and the same rules as the Traceability screen (shared/tracelinks.ts and
// shared/tracematrix.ts), so every number here is a number that screen shows. Nothing is stored and nothing is fetched:
// the Traceability screen calls riverOf() on the view it already holds.
//
// What flows is the counted requirement (in scope, not a stated assumption, not another party's obligation). A band's
// thickness is a number of requirements. Stories and tests that belong to no requirement are not in the flow: they
// are listed beside it (`asides`). Sentences that no requirement cites are not known to the links and are not shown.
// Erasable TypeScript only (no enums, no namespaces).
import type { HoleKind, TraceLinks } from './tracelinks.ts';
import { HOLE_TITLE, countsOf, leftOutReason, pendingReason, realHoles, testedAs, type StageReady, type TraceCounts } from './tracematrix.ts';

export type RiverStationId = 'source' | 'requirements' | 'stories' | 'tests' | 'results';
export const RIVER_STATIONS: RiverStationId[] = ['source', 'requirements', 'stories', 'tests', 'results'];
export const RIVER_STATION_TITLE: Record<RiverStationId, string> = {
  source: 'Source sentences', requirements: 'Requirements', stories: 'Stories', tests: 'Tests', results: 'Results',
};

/**
 * How a node or band is drawn.
 * - 'flow': carries on to the next station. Quiet neutral.
 * - 'gap': the stream stops here, or skips this station. Amber: a person has something to add.
 * - 'good': tested in a real run. Green.
 * - 'wait': has a real result and is not there yet. Neutral, darker.
 * - 'unknown': no real result yet. Hollow.
 */
export type RiverTone = 'flow' | 'gap' | 'good' | 'wait' | 'unknown';

/** The fixed node ids. A node whose count is 0 is left out of the river, except 'req.all'. */
export type RiverNodeId =
  | 'source.cited' | 'source.none' | 'req.all' | 'story.with' | 'story.none' | 'test.with' | 'test.none'
  | 'result.tested' | 'result.not-yet' | 'result.no-data';

export interface RiverNode {
  id: RiverNodeId;
  station: RiverStationId;
  /** "No story". */
  label: string;
  /** Requirements in it. */
  count: number;
  /** Their ids, in id order. */
  ids: string[];
  tone: RiverTone;
  /** The kind of hole this node is, when it is one: its count equals that tile on the Traceability screen. */
  hole?: HoleKind;
  /** One plain sentence: what being in this node means. */
  means: string;
}

/** A band between two nodes of neighbouring drawn stations. Never drawn with a count of 0. */
export interface RiverLink {
  /** `${from}>${to}` */
  id: string;
  from: RiverNodeId;
  to: RiverNodeId;
  count: number;
  ids: string[];
  /** 'gap' when it leaves or enters a gap node, else the tone of the node it enters. */
  tone: RiverTone;
}

export interface RiverStation {
  id: RiverStationId;
  title: string;
  /** Set when the stage that makes this station has not run: it is drawn as "not generated yet" and has no nodes. */
  pending?: string;
  /** Top to bottom. */
  nodes: RiverNodeId[];
}

/** Stories and tests outside the flow, listed beside the picture. */
export interface RiverAside {
  hole: Extract<HoleKind, 'story-no-test' | 'story-no-requirement' | 'test-no-requirement'>;
  label: string;
  count: number;
  ids: string[];
  /** Set when it cannot be judged yet. */
  pending?: string;
  note?: string;
}

export interface River {
  /** The counted requirements: the width of the river at 'req.all'. */
  total: number;
  /** Requirements left out of every count (Won't haves, assumptions, other parties' obligations). */
  leftOut: number;
  /** Distinct source sentences the counted requirements cite. */
  sentencesCited: number;
  stations: RiverStation[];
  nodes: RiverNode[];
  links: RiverLink[];
  asides: RiverAside[];
  /** The same figures the Traceability screen shows, for the test that the two agree. */
  counts: TraceCounts;
}

type NodeText = Pick<RiverNode, 'station' | 'label' | 'means' | 'tone' | 'hole'>;
/** Every node there can be, station by station, top to bottom: what carries on first, what is missing after it. */
const NODE: Record<RiverNodeId, NodeText> = {
  'source.cited': { station: 'source', tone: 'flow', label: 'Cites a sentence', means: 'Cites at least one sentence in the source documents.' },
  'source.none': { station: 'source', tone: 'gap', hole: 'requirement-no-source', label: 'No source sentence', means: 'Cites no sentence, so nothing in the source backs it.' },
  'req.all': { station: 'requirements', tone: 'flow', label: 'Counted', means: 'In the project now and in scope.' },
  'story.with': { station: 'stories', tone: 'flow', label: 'With a story', means: 'At least one backlog item builds it.' },
  'story.none': { station: 'stories', tone: 'gap', hole: 'requirement-no-story', label: 'No story', means: 'No backlog item builds it.' },
  'test.with': { station: 'tests', tone: 'flow', label: 'With a test', means: 'At least one test case verifies it.' },
  'test.none': { station: 'tests', tone: 'gap', hole: 'requirement-no-test', label: 'No test', means: 'No test case verifies it. The stream stops here.' },
  'result.tested': { station: 'results', tone: 'good', label: 'Tested', means: 'Every test passed in a real run and the value they check is agreed.' },
  'result.not-yet': { station: 'results', tone: 'wait', label: 'Not yet', means: 'Has a real result and is not there: a test failed, was blocked or has not run, or the value is not agreed.' },
  'result.no-data': { station: 'results', tone: 'unknown', label: 'No data', means: 'None of its tests has a real result yet. This is not zero and not a failure.' },
};
const NODE_IDS = Object.keys(NODE) as RiverNodeId[];
const ASIDES: RiverAside['hole'][] = ['story-no-test', 'story-no-requirement', 'test-no-requirement'];

/**
 * The river of a project. Pure: it reads the links and says who is in which stream. Every count is the number of ids
 * found here, never a copy of `counts`, so a test that compares the two proves something.
 */
export function riverOf(links: TraceLinks, ready: StageReady): River {
  const counts = countsOf(links, ready);
  const holes = realHoles(links, ready);
  const holeSet = (kind: HoleKind) => new Set(holes.filter((h) => h.kind === kind).map((h) => h.id));
  const counted = links.requirements.filter((r) => !leftOutReason(r)).sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
  const all = counted.map((r) => r.id);
  const noSource = holeSet('requirement-no-source');
  const noStory = holeSet('requirement-no-story');
  const noTest = holeSet('requirement-no-test');
  const stands = new Map(counted.map((r) => [r.id, testedAs(r)]));
  const storiesPending = pendingReason('requirement-no-story', ready);
  const testsPending = pendingReason('requirement-no-test', ready);
  const pending: Partial<Record<RiverStationId, string>> = {
    ...(storiesPending ? { stories: storiesPending } : {}), ...(testsPending ? { tests: testsPending, results: testsPending } : {}),
  };

  const tested = all.filter((id) => !noTest.has(id));
  const members: Record<RiverNodeId, string[]> = {
    'source.cited': all.filter((id) => !noSource.has(id)), 'source.none': all.filter((id) => noSource.has(id)),
    'req.all': all,
    'story.with': all.filter((id) => !noStory.has(id)), 'story.none': all.filter((id) => noStory.has(id)),
    'test.with': tested, 'test.none': all.filter((id) => noTest.has(id)),
    'result.tested': tested.filter((id) => stands.get(id) === 'yes'),
    'result.not-yet': tested.filter((id) => stands.get(id) === 'no'),
    'result.no-data': tested.filter((id) => stands.get(id) === 'no-data'),
  };
  const nodes: RiverNode[] = NODE_IDS
    .filter((id) => !pending[NODE[id].station] && (members[id].length || id === 'req.all'))
    .map((id) => ({ id, ...NODE[id], count: members[id].length, ids: members[id] }));
  const stations: RiverStation[] = RIVER_STATIONS.map((id) => ({
    id, title: RIVER_STATION_TITLE[id], ...(pending[id] ? { pending: pending[id] } : {}), nodes: nodes.filter((n) => n.station === id).map((n) => n.id),
  }));

  // bands join each drawn station to the next drawn one, so a station that has not been generated is passed by
  const drawn = stations.filter((s) => !s.pending);
  const at = (station: RiverStationId) => nodes.filter((n) => n.station === station);
  const bands: RiverLink[] = drawn.slice(1).flatMap((next, i) => at(drawn[i].id).flatMap((from) => at(next.id).flatMap((to) => {
    const inTo = new Set(to.ids);
    const ids = from.ids.filter((id) => inTo.has(id));
    return ids.length ? [{ id: `${from.id}>${to.id}`, from: from.id, to: to.id, count: ids.length, ids, tone: from.tone === 'gap' || to.tone === 'gap' ? 'gap' as const : to.tone }] : [];
  })));

  const asides: RiverAside[] = ASIDES.map((hole) => {
    const own = holes.filter((h) => h.kind === hole);
    const reason = pendingReason(hole, ready);
    // the same note as the tile on the Traceability screen (holeTiles in trace-logic.ts); a test holds the two together
    const via = hole === 'story-no-test' && !reason ? own.filter((h) => h.coveredViaRequirement).length : 0;
    return {
      hole, label: HOLE_TITLE[hole], count: own.length, ids: own.map((h) => h.id), ...(reason ? { pending: reason } : {}),
      ...(via ? { note: `${via} ${via === 1 ? 'has no test of its own, but a test case covers its requirement' : 'have no test of their own, but a test case covers their requirement'}` } : {}),
    };
  });

  return {
    total: all.length, leftOut: links.requirements.length - all.length,
    sentencesCited: new Set(counted.flatMap((r) => r.sources.map((s) => s.sentenceId))).size,
    stations, nodes, links: bands, asides, counts,
  };
}
