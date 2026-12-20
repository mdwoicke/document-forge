// Traceability (#/p/KEY/traceability): the live matrix and the dated review package built from it. The links, their
// counts and the holes come from shared/tracelinks.ts; this file adds what the screen and the package must agree on:
// which holes are real yet, how two states are compared, and what every figure means.
//
// API (under /api/projects/:p):
//   GET  /trace-matrix               -> TraceMatrixView   (any signed-in role)
//   GET  /trace-matrix/packages/:id  -> PackageDetail     (any signed-in role)
//   POST /trace-matrix/packages      -> the zip itself    (author or admin; header X-Package-Id names the record)
//
// The zip is not kept on the server. The record keeps its counts, the ids of its holes and the SHA-256 of its
// manifest.json, and manifest.json holds the SHA-256 of every other file in the zip.
// Erasable TypeScript only (no enums, no parameter properties).
import type { Role, StageState } from './types.ts';
import type { Evidence, Hole, HoleKind, LinkRequirement, TraceLinks } from './tracelinks.ts';

export const HOLE_KINDS: HoleKind[] = ['requirement-no-story', 'requirement-no-test', 'story-no-test', 'story-no-requirement', 'test-no-requirement', 'requirement-no-source'];

export const HOLE_TITLE: Record<HoleKind, string> = {
  'requirement-no-story': 'Requirements with no story',
  'requirement-no-test': 'Requirements with no test',
  'story-no-test': 'Stories with no test',
  'story-no-requirement': 'Stories that trace to no requirement',
  'test-no-requirement': 'Tests that verify no requirement',
  'requirement-no-source': 'Requirements with no source sentence',
};

/** Whether each stage has made anything yet. Before it has, its missing items are "not generated yet", not holes. */
export interface StageReady { requirements: boolean; backlog: boolean; tests: boolean }

const RAN: StageState[] = ['awaiting-approval', 'approved', 'stale'];
/** A stage counts as generated when it has finished a run, or when its items exist anyway (added by hand). */
export function stageReady(links: Pick<TraceLinks, 'requirements' | 'stories' | 'tests'>, stages: { stage: string; state: StageState }[]): StageReady {
  const ran = (id: string) => RAN.includes(stages.find((s) => s.stage === id)?.state ?? 'locked');
  return {
    requirements: links.requirements.length > 0 || ran('understand'),
    backlog: links.stories.length > 0 || ran('backlog'),
    tests: links.tests.length > 0 || ran('tests'),
  };
}

/** Why a kind of hole cannot be judged yet, or undefined when it can. */
export function pendingReason(kind: HoleKind, ready: StageReady): string | undefined {
  if (kind === 'requirement-no-source') return undefined;
  if (kind !== 'requirement-no-test' && kind !== 'test-no-requirement' && !ready.backlog) return 'The backlog has not been generated yet';
  if (kind !== 'requirement-no-story' && kind !== 'story-no-requirement' && !ready.tests) return 'The test cases have not been generated yet';
  return undefined;
}

/** The holes to show, count and store: without the kinds whose stage has not run yet. */
export const realHoles = (links: Pick<TraceLinks, 'holes'>, ready: StageReady): Hole[] => links.holes.filter((h) => !pendingReason(h.kind, ready));

/**
 * The reason as shown here. The links say a requirement "is tested by" a test case that may never have run; on a page
 * where Tested means passed in a real run, that reads as a claim, so it says "covered by".
 */
export const holeWhy = (h: Pick<Hole, 'why'>): string => h.why.replace(/\b(is|are) tested by\b/, '$1 covered by');

/** An item can be in two kinds of hole at once, so a hole is named by both. */
export interface HoleRef { kind: HoleKind; id: string }
export const holeKey = (h: HoleRef): string => `${h.kind}:${h.id}`;

/**
 * Where a requirement stands on testing. The links say 'no' for a requirement that no test verifies once the project has
 * any real run; here it is its own answer, because "not yet" means it has a real result and is not there.
 */
export type TestedAs = LinkRequirement['tested'] | 'no-test';
export const testedAs = (r: Pick<LinkRequirement, 'tested' | 'tests'>): TestedAs => (r.tests.length ? r.tested : 'no-test');

/**
 * The figures of one moment, over the counted requirements. `tested` and `accepted` are null when not one of them has a
 * real result: never 0. The fields after them say where the rest stand; with the first they add up to `requirements`.
 * A package built before they were counted apart does not have them.
 */
export interface TraceCounts {
  requirements: number; outOfScope: number; separate: number; withStories: number; withTests: number;
  tested: number | null; accepted: number | null;
  /** At least one real result, and not there. */
  testedNotYet?: number; acceptedNotYet?: number;
  /** Has tests (or acceptance tests), none of them with a real result. */
  testedNoData?: number; acceptedNoData?: number;
  testedNoTest?: number; acceptedNoTest?: number;
  stories: number; storiesWithTests: number; tests: number;
  evidence: Evidence; referenceSetAside: number;
  holes: Record<HoleKind, number>;
  /** Of the stories with no test, how many have requirements that each have a test case (run or not). */
  coveredViaRequirement: number;
  ready: StageReady;
}

export function countsOf(links: TraceLinks, ready: StageReady): TraceCounts {
  const holes = realHoles(links, ready);
  const counted = links.requirements.filter((r) => !leftOutReason(r));
  const tested = (as: TestedAs) => counted.filter((r) => testedAs(r) === as).length;
  const accepted = (as: LinkRequirement['accepted']) => counted.filter((r) => r.accepted === as).length;
  return {
    ...links.totals,
    tested: tested('yes') + tested('no') ? tested('yes') : null, testedNotYet: tested('no'), testedNoData: tested('no-data'), testedNoTest: tested('no-test'),
    accepted: accepted('yes') + accepted('no') ? accepted('yes') : null, acceptedNotYet: accepted('no'), acceptedNoData: accepted('no-data'), acceptedNoTest: accepted('no-uat-test'),
    evidence: links.evidence, referenceSetAside: links.referenceSetAside,
    holes: Object.fromEntries(HOLE_KINDS.map((k) => [k, holes.filter((h) => h.kind === k).length])) as Record<HoleKind, number>,
    coveredViaRequirement: holes.filter((h) => h.kind === 'story-no-test' && h.coveredViaRequirement).length,
    ready,
  };
}

/** How a hole went away: filled, its item left the counts, or its item was removed. */
export type ClosedHow = 'filled' | 'left-out' | 'removed';
export const CLOSED_TEXT: Record<ClosedHow, string> = {
  filled: 'The missing link is there now.', 'left-out': 'The item is now left out of the counts.', removed: 'The item is no longer in the project.',
};
/** What changed between a package and a later moment. `notes` says when the two cannot be compared like for like. */
export interface PackageDelta {
  since: { id: string; builtAt: string };
  opened: HoleRef[];
  closed: (HoleRef & { how: ClosedHow })[];
  before: TraceCounts; after: TraceCounts;
  notes: string[];
}

export function deltaOf(prev: { id: string; builtAt: string; counts: TraceCounts; holes: HoleRef[] }, links: TraceLinks, ready: StageReady): PackageDelta {
  const now = realHoles(links, ready);
  const was = new Set(prev.holes.map(holeKey));
  const is = new Set(now.map(holeKey));
  const reqs = new Map(links.requirements.map((r) => [r.id, r]));
  const ids = new Set([...links.requirements, ...links.stories, ...links.tests].map((x) => x.id));
  const how = (h: HoleRef): ClosedHow => {
    if (!ids.has(h.id)) return 'removed';
    const r = reqs.get(h.id);
    return r && (r.outOfScope || r.group) ? 'left-out' : 'filled';
  };
  const notes: string[] = [];
  const before = prev.counts.ready;
  if (before.backlog !== ready.backlog) notes.push(ready.backlog ? 'The backlog was generated after that package, so its holes are new here.' : 'There is no backlog now, so holes that need one are not counted.');
  if (before.tests !== ready.tests) notes.push(ready.tests ? 'The test cases were generated after that package, so their holes are new here.' : 'There are no test cases now, so holes that need them are not counted.');
  return {
    since: { id: prev.id, builtAt: prev.builtAt },
    opened: now.filter((h) => !was.has(holeKey(h))).map(({ kind, id }) => ({ kind, id })),
    // a hole that cannot be judged now has not been closed: the note above says so
    closed: prev.holes.filter((h) => !is.has(holeKey(h)) && !pendingReason(h.kind, ready)).map(({ kind, id }) => ({ kind, id, how: how({ kind, id }) })),
    before: prev.counts, after: countsOf(links, ready), notes,
  };
}

/** One built package, as the history lists it. */
export interface PackageRecord {
  id: string; builtAt: string;
  /** The role of the person who built it. Their name is in the package and the audit log. */
  builtByRole: Role;
  counts: TraceCounts;
  holeCount: number;
  /** SHA-256 of the package's manifest.json. */
  manifestSha: string;
  /** Holes opened and closed against the package before it; absent on the first. */
  change?: { since: string; opened: number; closed: number };
}
export interface PackageDetail extends PackageRecord { holes: HoleRef[] }

/** GET /trace-matrix */
export interface TraceMatrixView {
  links: TraceLinks;
  ready: StageReady;
  /** What each trace status means: key to [name, meaning], in the order to show them. */
  meanings: Record<string, [string, string]>;
  /** Newest first. */
  packages: PackageRecord[];
  /** The newest package against the project now; absent when there is no package. */
  lastDelta?: PackageDelta;
}

// ---------- wording used on the screen and in the package ----------

export function evidenceLine(evidence: Evidence): string {
  if (evidence === 'real') return 'Only results from real test runs are counted. Sample and reference results, and results for tests with no script that can run yet, are set aside. A requirement has no data until one of its own tests has a real result.';
  if (evidence === 'reference-only') return "Only the sample's reference run exists. It is not counted, so nothing here shows as tested.";
  return 'No test results yet, so there is no data for tested or accepted.';
}

export const TESTED_WORD: Record<TestedAs, string> = { yes: 'Tested', no: 'Not yet', 'no-data': 'No data', 'no-test': 'No test' };
export const ACCEPTED_WORD: Record<LinkRequirement['accepted'], string> = { yes: 'Accepted', no: 'Not yet', 'no-data': 'No data', 'no-uat-test': 'No acceptance test' };

/** Why a requirement is in no count, or undefined when it is counted. */
export function leftOutReason(r: Pick<LinkRequirement, 'outOfScope' | 'group'>): string | undefined {
  if (r.outOfScope) return "Won't have: not part of this release";
  if (r.group === 'assumption') return 'A stated assumption: something to confirm, not something to build';
  if (r.group === 'third-party') return 'An obligation on another party: they deliver it, so this project has no story or test for it';
  return undefined;
}

/** What every figure means, in the order they are met. */
export const DEFINITIONS: [string, string][] = [
  ['Requirement counted', "A requirement that is in the project now and in scope. Won't-have requirements, stated assumptions and obligations on another party are listed apart and are in no count. Removed items are left out everywhere."],
  ['Source sentence', 'The sentence in the source documents that the requirement cites, with the document, its version and the section.'],
  ['With a story', 'Counted requirements that at least one backlog item builds.'],
  ['With a test', 'Counted requirements that at least one test case verifies.'],
  ['Tested', 'Counted requirements whose status is Verified: every test passed in a real run, and the value the tests check is agreed. A pass that rests on an open question or an unconfirmed value is not counted.'],
  ['Accepted', 'Counted requirements whose acceptance tests all passed in a real run. A requirement with no acceptance test is counted apart.'],
  ['Not yet', 'At least one of its tests (for Accepted, its acceptance tests) has a real result, and the requirement is not there: a test failed, was blocked or has not run, or the value it checks is not agreed.'],
  ['No data', 'None of its tests (for Accepted, its acceptance tests) has a real result yet. It does not mean zero and it does not mean failed.'],
  ['Counts in manifest.json', 'tested, testedNotYet, testedNoData and testedNoTest add up to the requirements counted, and so do the four for accepted. A null tested or accepted means no counted requirement has a real result.'],
  ['Real test run', "A run of this project's own tests. The sample's shipped run and results from the generated reference checker are set aside and never counted."],
  [HOLE_TITLE['requirement-no-story'], 'Counted requirements that no backlog item builds.'],
  [HOLE_TITLE['requirement-no-test'], 'Counted requirements that no test case verifies.'],
  [HOLE_TITLE['story-no-test'], 'Stories with no test case linked to the story itself. Some have a requirement that a test case covers, and they are marked so. That says a test exists, not that it has passed.'],
  [HOLE_TITLE['story-no-requirement'], 'Stories that no requirement leads to, directly or through their feature or epic.'],
  [HOLE_TITLE['test-no-requirement'], 'Test cases that check no requirement in the project.'],
  [HOLE_TITLE['requirement-no-source'], 'Counted requirements that cite no sentence in the source documents.'],
];

/** "19 Dec 2026, 15:08 UTC": the same words wherever the reader is. */
export function stampText(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]} ${d.getUTCFullYear()}, ${two(d.getUTCHours())}:${two(d.getUTCMinutes())} UTC`;
}

/** Requirements with a story, or with a test: a count only once the stage that makes them has run. */
export const linkedText = (c: TraceCounts, what: 'story' | 'test'): string => {
  if (what === 'story') return c.ready.backlog ? String(c.withStories) : 'Not known yet';
  return c.ready.tests ? String(c.withTests) : 'Not known yet';
};

/**
 * "3 tested, 2 not yet, 100 no data". "No data" alone when not one counted requirement has a real result. A part that is
 * zero is left out. An older package kept only the first number, so it is shown with nothing said about the rest.
 */
export function standParts(c: TraceCounts, what: 'tested' | 'accepted'): string[] {
  const yes = c[what];
  if (yes === null) return ['No data'];
  const [notYet, noData, noTest] = what === 'tested' ? [c.testedNotYet, c.testedNoData, c.testedNoTest] : [c.acceptedNotYet, c.acceptedNoData, c.acceptedNoTest];
  if (noData === undefined) return yes ? [`${yes} ${what}`] : ['Not recorded'];
  const parts: [number | undefined, string][] = [[yes, what], [notYet, 'not yet'], [noData, 'no data'], [noTest, what === 'tested' ? 'with no test' : 'with no acceptance test']];
  return parts.filter(([n]) => n).map(([n, word]) => `${n} ${word}`);
}
export const standText = (c: TraceCounts, what: 'tested' | 'accepted'): string => standParts(c, what).join(', ');

/** "105 counted. 17 more are listed separately: 10 assumptions or obligations on other parties and 7 Won't haves." */
export function countedLine(c: Pick<TraceCounts, 'requirements' | 'outOfScope' | 'separate'>): string {
  const apart = c.outOfScope + c.separate;
  if (!apart) return `${c.requirements} counted. None are left out.`;
  const parts = [
    ...(c.separate ? [`${c.separate} ${c.separate === 1 ? 'assumption or obligation on another party' : 'assumptions or obligations on other parties'}`] : []),
    ...(c.outOfScope ? [`${c.outOfScope} Won't ${c.outOfScope === 1 ? 'have' : 'haves'}`] : []),
  ];
  return `${c.requirements} counted. ${apart} more ${apart === 1 ? 'is' : 'are'} listed separately: ${parts.join(' and ')}.`;
}

const LABELLED = /^[A-Z][A-Za-z0-9 ()/.,'-]{0,40}:\s/;
/**
 * A source sentence as a person reads it. A row of a requirements table is stored as "Req ID: BR-001; Requirement: The
 * system shall ...; Priority: Must": only the requirement text is kept, as on the Change screen (pipeline/ripple.ts). A
 * row with no such column stays whole, so nothing is guessed away. Prose passes through.
 */
export function readableSource(text: string): string {
  const parts = text.split(/;\s+(?=[A-Z][A-Za-z0-9 ()/.,'-]{0,40}:\s)/);
  if (parts.length < 2 || !parts.every((x) => LABELLED.test(x))) return text;
  const body = parts.find((x) => /^(requirement|description|statement|rule):/i.test(x));
  return body?.slice(body.indexOf(':') + 1).trim() || text;
}
