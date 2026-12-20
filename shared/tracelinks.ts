// The one set of links that Traceability, Review gates and Objectives count from: every requirement with its source
// sentences, stories, tests and test state, every story and test, and the holes between them. Built live from the
// graph by server/src/tracelinks/links.ts; served by GET /api/projects/:p/trace-links. Nothing here is stored.
// Erasable TypeScript only (no enums, no parameter properties).
import type { Moscow, NodeStatus, ResultStatus } from './types.ts';

/**
 * What the test figures rest on.
 * - 'real': at least one planned test has a result that is neither the shipped sample run nor a reference validator result.
 * - 'reference-only': results exist, but every one is the sample's reference run or the generated reference validator.
 * - 'none': no planned test has a result.
 */
export type Evidence = 'real' | 'reference-only' | 'none';
export type Tri = 'yes' | 'no' | 'no-data';

/** A cited sentence, with the document it is in. `section` is the heading trail joined with " > ". */
export interface LinkSource { sentenceId: string; docId: string; docName: string; version: number; idx: number; section: string; text: string; primary: boolean }

export interface LinkTest {
  id: string; title: string; uat: boolean; layer: string;
  /** Latest real result (resultView in docs/renderers/testing-common.ts). Absent: not run in a real run. */
  status?: ResultStatus;
  /** When that real result was recorded; absent with `status`. */
  ranAt?: string;
  /** The latest reference or sample result, set aside and never counted. Can be present beside a real `status`. */
  referenceSetAside?: ResultStatus;
  /** Live level 3 stories the test is linked to (edge 'tests'). */
  stories: string[];
  /** Live requirements the test verifies. */
  requirements: string[];
  jiraKey?: string;
}

export interface LinkStory {
  id: string; title: string; points?: number; level: number;
  /** Live requirements it derives from, directly or through its feature or epic. */
  requirements: string[];
  /** Live tests linked to the story itself (edge 'tests'). */
  tests: string[];
  /** True when it has no test of its own but every requirement behind it has at least one test. */
  coveredViaRequirement: boolean;
  jiraKey?: string;
  status: NodeStatus;
}

export interface LinkRequirement {
  id: string; title: string; statement: string; sourceRef?: string; priority?: Moscow;
  capability?: { id: string; number: string; title: string };
  /** A stated assumption or an obligation on another party (graph/unsettled.ts): shown apart, left out of totals and holes. */
  group?: 'assumption' | 'third-party';
  /** Won't have: left out of totals and holes. */
  outOfScope: boolean;
  /** Its cited sentences. A citation whose sentence is no longer stored is left out. */
  sources: LinkSource[];
  /** Level 3 stories (a sub-task is shown as its story). */
  stories: string[];
  tests: string[]; uatTests: string[];
  /** traceStatus in docs/renderers/testing-common.ts: key, label and why, unchanged. */
  trace: { key: string; label: string; why?: string };
  /** 'no-data' when the project has no real results, or when none of this requirement's own tests has a real result. 'no' needs at least one real result. */
  tested: Tri;
  accepted: Tri | 'no-uat-test';
  /** What keeps it unsettled: "Q-25; conflicts with REQ-068". */
  unsettled?: string;
  status: NodeStatus;
  /** Why it is marked stale, when it is. */
  stale?: string;
}

export type HoleKind = 'requirement-no-story' | 'requirement-no-test' | 'story-no-test' | 'story-no-requirement' | 'test-no-requirement' | 'requirement-no-source';
export interface Hole {
  kind: HoleKind; id: string; title: string;
  /** One sentence for a person. */
  why: string;
  /** 'story-no-test' only. */
  coveredViaRequirement?: boolean;
}

export interface TraceLinks {
  projectKey: string; generatedAt: string; evidence: Evidence;
  /** How many live tests have only reference or sample results, all set aside. */
  referenceSetAside: number;
  requirements: LinkRequirement[]; stories: LinkStory[]; tests: LinkTest[]; holes: Hole[];
  /**
   * requirements, withStories, withTests, tested and accepted count in-scope requirements outside the two groups.
   * outOfScope counts the Won't-haves and separate the requirements in the two groups. `tested` and `accepted` are 0
   * when evidence is not 'real': read `evidence` first and say "no data", never 0.
   */
  totals: { requirements: number; outOfScope: number; separate: number; withStories: number; withTests: number; tested: number; accepted: number; stories: number; storiesWithTests: number; tests: number };
}
