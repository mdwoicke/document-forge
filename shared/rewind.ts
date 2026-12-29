// Project rewind: the shared contract for the read-only screen that shows the project as it stood at an earlier moment.
// The slider moves over moments (things that happened), not over calendar days. Nothing here changes anything.
// Erasable TypeScript only (no enums, no namespaces): the server runs this file through type stripping.
import type { NodeKind, NodeStatus, SourceDocType, StageId, StageState } from './types.ts';

// ---------- the timeline ----------

export type MomentKind = 'upload' | 'run' | 'approval' | 'edit' | 'change' | 'results' | 'plan' | 'other' | 'now';

export const MOMENT_KIND_WORD: Record<MomentKind, string> = {
  upload: 'Upload', run: 'Stage run', approval: 'Approval', edit: 'Edit by a person', change: 'Change to the source',
  results: 'Test results', plan: 'Plan', other: 'Other', now: 'Now',
};

/** One stop of the slider. A burst (a run's start, its writes and its finish) is one moment. */
export interface RewindMoment {
  /** The stop's own time, unique in the timeline. The state "at" a moment includes everything the moment did. */
  at: string;
  /** When the burst began; the same as `at` for a single event. */
  from: string;
  kind: MomentKind;
  /** Plain words: "Understand finished: 212 requirements drafted". */
  title: string;
  /** A few plain sentences or names behind the title: the files uploaded, what an approval accepted. */
  lines: string[];
  who?: string;
  stage?: StageId;
  /** Items written since the moment before this one. `removed` counts only removals whose time is known. */
  added: number;
  changed: number;
  removed: number;
  /** `added`, by kind of item. */
  addedKinds: Partial<Record<NodeKind, number>>;
  /** Items in the project once this moment was over. */
  total: number;
}

/** GET /api/projects/:p/rewind/timeline. Oldest first; the first is the project's creation and the last is Now. */
export interface RewindTimeline {
  projectKey: string;
  moments: RewindMoment[];
  /** From this time on, removed items and links are recorded. Before it they were not, and cannot be shown. */
  recordingSince: string;
}

// ---------- the project as of a moment ----------

/** "unknown" where the records cannot say: never a guess. */
export type RewindStageState = StageState | 'unknown';
export interface RewindStage { stage: StageId; n: number; label: string; state: RewindStageState; approvedBy?: string; approvedAt?: string }

export interface RewindKindCount { kind: NodeKind; label: string; then: number; now: number }

export interface RewindDoc {
  id: string;
  /** Absent when the document was deleted later: its name is not kept. */
  name?: string;
  docType?: SourceDocType;
  version: number;
  /** The newest version now; 0 when the document has been deleted since. */
  versionNow: number;
  uploadedAt: string;
  uploadedBy?: string;
}

export interface RewindResults {
  /** Test runs brought into the project by then, and now. */
  runs: number;
  runsNow: number;
  latest?: { label: string; ranAt: string; total: number; passed: number; failed: number };
}

/** What happened after the moment, up to now. Items are counted once each. */
export interface RewindSince { added: number; changed: number; /** of `changed`: only the approval status moved */ statusOnly: number; removed: number; approvals: number; runs: number }

/** GET /api/projects/:p/rewind/state?at=ISO. Without `at`: now. */
export interface RewindState {
  at: string;
  isNow: boolean;
  headline: string;
  stages: RewindStage[];
  kinds: RewindKindCount[];
  itemsThen: number;
  itemsNow: number;
  docs: RewindDoc[];
  results: RewindResults;
  links: { then: number; now: number; /** false when links removed before recording began may be missing */ complete: boolean };
  since: RewindSince;
  /** What this answer cannot show, in plain words. Empty when it is complete. */
  caveats: string[];
}

// ---------- items ----------

export type RewindMark = 'same' | 'changed' | 'removed';
export interface RewindItem {
  id: string; kind: NodeKind; title: string; status: NodeStatus;
  mark: RewindMark;
  /** What is different now, in a few plain words: ["Title", "Status"]. Empty unless `mark` is "changed". */
  changes: string[];
}
/** GET /api/projects/:p/rewind/items?at=&kind=&q=&show=&limit=&offset= */
export interface RewindItems {
  at: string;
  total: number;
  offset: number;
  items: RewindItem[];
  /** Per kind, with the search and `show` applied but not the kind itself (for the chips). */
  kinds: { kind: NodeKind; label: string; n: number }[];
}

export interface RewindField { label: string; then: string; now?: string; changed: boolean }
export interface RewindLink { id: string; title: string; relation: string; /** in the project now as well */ still: boolean }
export interface RewindRevision {
  rev: number;
  /** When this wording came in. */
  at: string;
  by?: string;
  /** What it changed from the one before: ["Status: draft to approved"]. The first says "Created". */
  what: string[];
  /** The revision that was current at the moment asked about. */
  then: boolean;
}
/** GET /api/projects/:p/rewind/item/:id?at=ISO: the item then beside the item now. */
export interface RewindItemDetail {
  id: string; kind: NodeKind; at: string;
  mark: RewindMark;
  titleThen: string;
  titleNow?: string;
  removedAt?: string;
  /** Changed fields first. */
  fields: RewindField[];
  revisions: RewindRevision[];
  links: { items: RewindLink[]; complete: boolean };
  /** Anything the comparison should say plainly, such as a number that was used again for another item. */
  notes: string[];
}

export const REWIND_PAGE = 50;
export const REWIND_MAX_PAGE = 200;
export const REWIND_KINDS: { kind: NodeKind; one: string; label: string }[] = [
  { kind: 'requirement', one: 'requirement', label: 'Requirements' },
  { kind: 'question', one: 'question', label: 'Questions' },
  { kind: 'risk', one: 'risk', label: 'Risks' },
  { kind: 'capability', one: 'capability', label: 'Capabilities' },
  { kind: 'component', one: 'component', label: 'Components' },
  { kind: 'interface', one: 'interface', label: 'Interfaces' },
  { kind: 'data-element', one: 'data element', label: 'Data elements' },
  { kind: 'mapping', one: 'mapping', label: 'Mappings' },
  { kind: 'flow', one: 'flow', label: 'Flows' },
  { kind: 'term', one: 'glossary term', label: 'Glossary terms' },
  { kind: 'backlog', one: 'backlog item', label: 'Backlog items' },
  { kind: 'test', one: 'test case', label: 'Test cases' },
  { kind: 'section', one: 'document section', label: 'Document sections' },
  { kind: 'defect', one: 'defect', label: 'Defects' },
];
export const kindLabel = (k: NodeKind): string => REWIND_KINDS.find((x) => x.kind === k)?.label ?? k;
export const kindCount = (k: NodeKind, n: number): string => {
  const w = REWIND_KINDS.find((x) => x.kind === k);
  return `${n.toLocaleString('en-US')} ${n === 1 ? (w?.one ?? k) : (w?.label.toLowerCase() ?? k)}`;
};
