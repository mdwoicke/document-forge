// Document Forge: the shared contract between server and web.
// Erasable TypeScript only (no enums, no namespaces, no parameter properties): the server runs
// these files directly through Node's built-in type stripping.

// ---------- identity ----------
export type Role = 'admin' | 'author' | 'reviewer' | 'viewer';
export interface User { id: string; username: string; displayName: string; role: Role; createdAt: string; disabled?: boolean; /** set on first-run accounts until they choose a new password */ mustChangePassword?: boolean }

// ---------- project ----------
export interface LevelNames { l0: string; l1: string; l2: string; l3: string; l4: string } // parent epic, epic, feature, story, subtask
export interface ProjectSettings {
  levelNames: LevelNames;                 // default Parent Epic / Epic / Feature / Story / Sub-task
  featureMeaning: 'sub-capability' | 'capability' | 'release-slice'; // what a "feature" is; default sub-capability
  raidLabel: string;                      // default "RAID"
  sprintLengthDays: number;               // working days: 2, 3, 5, 10, 15
  teamCapacityPerSprint: number;          // story points
  velocityAssumption: number;             // story points per sprint
  sprintStartDate: string;                // ISO date
  estimateScale: 'fibonacci' | 'tshirt';
  exitCriteria: ExitCriteria;
  jira?: JiraMapping;
}
export interface ExitCriteria {
  minExecutedPct: number;       // default 95
  minPassPct: number;           // default 95 of executed
  maxOpenCritical: number;      // default 0
  maxOpenHigh: number;          // default 2
  requireAllMustHaveCovered: boolean;
  maxFlaky: number;             // default 3
}
export interface Project {
  id: string; key: string; name: string; description: string;
  createdAt: string; updatedAt: string; createdBy: string;
  settings: ProjectSettings;
  sample?: boolean;
}

// ---------- source documents ----------
export type SourceDocType =
  | 'brd' | 'frd' | 'requirements-sheet' | 'spec-template' | 'file-layout'
  | 'current-state-flow' | 'companion-guide' | 'meeting-notes' | 'other';
export type SourceFormat = 'docx' | 'pdf' | 'xlsx' | 'md' | 'txt' | 'drawio' | 'vsdx' | 'csv' | 'vtt' | 'srt';
export interface SourceDoc {
  id: string; projectId: string; name: string; docType: SourceDocType; docTypeConfidence: number; // 0..1
  format: SourceFormat; currentVersion: number; createdAt: string; primary: boolean; // primary = the BRD/FRD driving the graph
}
export interface SourceDocVersion {
  id: string; docId: string; version: number; fileName: string; sha256: string; bytes: number;
  uploadedBy: string; uploadedAt: string;
  outline: OutlineNode[];        // detected heading structure
  sentenceCount: number;
  scrub: ScrubReport;
  parseWarnings: string[];
}
export interface OutlineNode { id: string; level: number; number?: string; title: string; firstSentence: number; lastSentence: number }
export interface Sentence {
  id: string;               // globally unique: `${docVersionId}:${idx}`; shown as S-<idx>
  docId: string; docVersionId: string; idx: number;
  sectionPath: string[];    // heading trail
  kind: 'prose' | 'list-item' | 'table-row' | 'heading' | 'cell' | 'shape';
  text: string;             // scrubbed text: what the model and the UI see
  hash: string;             // sha256 of normalised text
  table?: { row: number; headers: string[]; cells: string[] };
}
export interface ScrubFinding { category: 'ssn' | 'phone' | 'email' | 'dob' | 'member-id' | 'mrn' | 'name' | 'address' | 'npi' | 'account' | 'ip'; sentenceIdx: number; placeholder: string; preview: string /* masked, e.g. "***-**-1234" */ }
export interface ScrubReport {
  findings: ScrubFinding[]; counts: Record<string, number>; scrubbedAt: string;
  /** Scrub profile used: 1 = personal data only; 2 = also staff and stakeholder names. Missing means 1 (uploaded before profiles). */
  profile?: number;
  /** Set when the profile was pinned on purpose: the shipped sample keeps profile 1 so its recorded model calls replay. */
  pinnedFor?: 'sample';
  /** Profile 2: how many staff names were replaced in this version. */
  staffNamesReplaced?: number;
  /** Profile 2: true when the stakeholder reader failed on this version, so names it would have found were not removed. */
  staffCaptureFailed?: boolean;
}
/**
 * Whether staff names were removed from a document before any model call: 'removed', 'sample' (pinned to profile 1),
 * 'not-removed' (uploaded before name removal), 'failed' (profile 2, but the stakeholder reader failed on it).
 */
export type StaffNameStatus = 'removed' | 'sample' | 'not-removed' | 'failed';

// ---------- the project graph ----------
export type NodeKind =
  | 'requirement' | 'capability' | 'backlog' | 'component' | 'test' | 'risk' | 'question'
  | 'interface' | 'data-element' | 'mapping' | 'flow' | 'term' | 'section' | 'defect';
export type NodeStatus = 'draft' | 'approved' | 'stale' | 'retired';
export type Confidence = 'high' | 'medium' | 'low';
export type Origin = 'generated' | 'human' | 'imported' | 'heuristic';

export interface Citation { sentenceId: string; quote?: string }
export interface GraphNode<D = unknown> {
  id: string;                 // project-scoped display key: REQ-012, CAP-2.1, STO-031, TC-0104 ...
  projectId: string;
  kind: NodeKind;
  title: string;
  data: D;
  status: NodeStatus;
  origin: Origin;
  confidence: Confidence;
  assumption: boolean;        // true when no source sentence supports it: rendered amber everywhere
  citations: Citation[];
  humanEdited: boolean;       // set on any human edit; regeneration then needs a side-by-side diff
  staleReason?: string;
  stage: StageId;             // stage that produced it
  runId?: string;
  createdAt: string; updatedAt: string; updatedBy: string;
  rev: number;                // increments on every change; previous revs kept in node_history
  /** Added by the API on read, never stored: display names and flags derived from the graph. */
  derived?: NodeDerived;
  /** Served on removed items (status 'retired'): who removed it, when, why, and what went with it. */
  removal?: NodeRemoval;
}
/** How an item was removed. Removal is a soft delete: the item stays in the history and can be restored. */
export interface NodeRemoval {
  /** Display name of the person who removed it. */
  by: string;
  at: string;
  reason?: string;
  /** The other items removed in the same action. */
  with?: string[];
  /** The status it had before, restored by POST .../restore. */
  previousStatus?: NodeStatus;
}
/** Flags the removal dialog warns about. */
export interface RemovalFlags {
  /** Pushed to Jira: removing it here does not remove it there. */
  jiraKey?: string;
  /** Has recorded test results. */
  hasResults?: boolean;
  /** A person edited it. */
  humanEdited?: boolean;
}
/** GET /projects/:p/nodes/:id/removal: what removing an item would take with it. */
export interface RemovalImpact {
  item: { id: string; kind: NodeKind; title: string } & RemovalFlags;
  /**
   * The downstream closure, each item once, parent before child. soleSupport: removing the item (and the
   * sole-support items above it) leaves this one with no live support, so the dialog ticks it by default.
   */
  dependents: ({ id: string; kind: NodeKind; title: string; relation: string; soleSupport: boolean } & RemovalFlags)[];
  /** Plain sentences for the dialog (Jira, results, edited items, links that stay). */
  notes: string[];
}
/** GET /projects/:p/removed: one row per removed item, newest first. */
export interface RemovedItem {
  id: string; kind: NodeKind; title: string;
  /** Display name. */
  removedBy: string;
  removedAt: string;
  reason?: string;
  /** The other items removed in the same action (restore offers them too). */
  removedWith: string[];
  previousStatus: NodeStatus;
  jiraKey?: string;
}
export interface NodeDerived {
  /** Questions: who answered, as a person reads it ("From the source documents" for answers taken from the documents). */
  answeredByName?: string;
  /** Questions accepted as an assumption: what was assumed, or noValueStated when nobody said. */
  assumedValue?: string;
  noValueStated?: boolean;
  /** Requirements: an "It is assumed that" statement, or cited only from a supporting document. */
  provenance?: 'stated-assumption' | 'not-in-primary';
  provenanceText?: string;
  /** Requirements: the most the quality score may be shown as (60), and why; the stored score is unchanged. */
  scoreCap?: number;
  scoreCapReason?: string;
  /** Questions: the role the question is addressed to now (a person re-addressed it); absent when unchanged. */
  addressedToNow?: string;
  /** Questions: set when the role it is addressed to is named in none of the project's documents. */
  roleNotInDocuments?: boolean;
  /** The closest role the documents do name, and the person named for it, when there is one. */
  closestRole?: string;
  closestRoleName?: string;
  /** A live item that hangs off removed items (its parent, the requirement it derives from or verifies): their ids. Show "parent removed". */
  parentRemoved?: string[];
}
export type EdgeType =
  | 'derives'      // requirement -> capability|backlog|component|interface|data-element|mapping|flow|section (X is derived from requirement)
  | 'parent'       // backlog parent -> child, capability parent -> child
  | 'implements'   // backlog story -> component
  | 'verifies'     // test -> requirement
  | 'tests'        // test -> backlog story
  | 'depends-on'   // backlog|component -> backlog|component
  | 'raises'       // requirement -> question|risk
  | 'conflicts'    // requirement <-> requirement
  | 'duplicates'   // requirement <-> requirement
  | 'defect-of';   // defect -> test
export interface GraphEdge { id: string; projectId: string; from: string; to: string; type: EdgeType; note?: string }

// node payloads
export type RequirementType = 'functional' | 'non-functional' | 'business-rule' | 'data-element' | 'interface' | 'error-handling' | 'assumption' | 'constraint';
export type Moscow = 'must' | 'should' | 'could' | 'wont';
export interface QualityScore {
  ambiguity: number; testability: number; completeness: number; // 0..100, higher is better
  overall: number;
  issues: { dimension: 'ambiguity' | 'testability' | 'completeness' | 'conflict' | 'duplicate'; note: string; suggestion?: string }[];
}
export interface RequirementData {
  statement: string;           // atomic, one obligation
  type: RequirementType;
  priority: Moscow;
  capabilityRef?: string;      // capability map number, e.g. "2.1"
  sourceRef?: string;          // id used in the source (e.g. "BR-014")
  actor?: string;
  quality?: QualityScore;
  change?: 'added' | 'changed' | 'unchanged' | 'removed'; // against the previous primary doc version
  previousStatement?: string;
}
export interface CapabilityData { number: string; level: number; description: string }
export type BacklogLevel = 0 | 1 | 2 | 3 | 4;
export interface InvestCheck { independent: boolean; negotiable: boolean; valuable: boolean; estimable: boolean; small: boolean; testable: boolean; failures: string[] }
export interface BacklogData {
  level: BacklogLevel;
  description: string;                 // stories: "As a ..., I want ..., so that ..."
  acceptance: { given: string; when: string; then: string }[];
  estimate?: { points: number; reasoning: string };
  invest?: InvestCheck;
  workType?: 'receive' | 'validate' | 'transform' | 'load' | 'acknowledge' | 'error-handling' | 'reporting' | 'config' | 'process' | 'training' | 'access' | 'infrastructure' | 'other';
  sprint?: number;                     // assigned by the sprint planner
  rank?: number;
  labels?: string[];
}
export type ComponentType = 'code' | 'stored-procedure' | 'configuration' | 'business-process' | 'training' | 'access' | 'data' | 'infrastructure' | 'interface' | 'report';
export interface ComponentData { type: ComponentType; description: string; system: string; changeType: 'new' | 'changed' | 'reused' | 'retired'; effortDays?: number; sequence?: number; owner?: string }
export type TestType = 'positive' | 'negative' | 'boundary' | 'non-functional';
export type TestLayer = 'file' | 'api' | 'ui' | 'manual' | 'data';
export interface TestData {
  type: TestType; layer: TestLayer;
  preconditions: string[];
  steps: { action: string; expected: string }[];
  testData: string;
  expected: string;
  priority: 'critical' | 'high' | 'medium' | 'low';
  automation: 'complete' | 'needs-selector' | 'needs-endpoint' | 'needs-sample-file' | 'manual';
  uat?: boolean;
  /** Derived by the API from the latest matched result (never stored); absent when the test has not run. */
  lastStatus?: ResultStatus;
  lastRunAt?: string;
}
export interface RiskData { raidType: 'risk' | 'assumption' | 'issue' | 'dependency'; description: string; probability: 'low' | 'medium' | 'high'; impact: 'low' | 'medium' | 'high'; mitigation: string; owner: string }
export interface QuestionData { question: string; addressedTo: string /* a named role, e.g. "Enrollment Operations Lead" */; why: string; blocking: boolean; answer?: string; answeredBy?: string; answeredAt?: string;
  /** Set when a person re-addressed the question to another role (a role, never a person's name). addressedTo keeps the role the quality gate chose. */
  readdressedTo?: string; readdressedBy?: string; readdressedAt?: string }
export interface InterfaceData { direction: 'inbound' | 'outbound'; source: string; target: string; protocol: string; format: string; frequency: string; volume?: string; errorHandling: string; security: string; fileNamePattern?: string }
export interface DataElementData { name: string; description: string; dataType: string; length?: number; required: boolean; format?: string; allowedValues?: string[]; position?: { start: number; end: number }; record?: string; pii: boolean; rule?: string }
export interface MappingData { sourceSystem: string; sourceField: string; targetSystem: string; targetField: string; transformation: string; defaultValue?: string; rule?: string; changeFromCurrent?: 'new' | 'changed' | 'unchanged' | 'dropped' }
export interface FlowStep { id: string; lane: string; laneType: 'people' | 'process' | 'system'; label: string; kind: 'start' | 'step' | 'decision' | 'end' | 'error'; change: 'new' | 'changed' | 'unchanged'; next: { to: string; label?: string }[] }
export interface FlowData { description: string; steps: FlowStep[]; state: 'future' | 'current' }
export interface TermData { definition: string; aliases?: string[] }
// A drafted section of a document (technical specification sections, narrative paragraphs).
export interface SectionData { docType: DocType; sectionKey: string; heading: string; order: number; body: DocBlock[]; carried: 'new' | 'changed' | 'carried' /* vs the template/current-gen spec */; changeNote?: string /* one sentence: what changed against the prior generation */ }
export interface DefectData { severity: 'critical' | 'high' | 'medium' | 'low'; state: 'open' | 'fixed' | 'closed'; description: string; openedAt: string; closedAt?: string }

// ---------- pipeline ----------
export type StageId = 'intake' | 'understand' | 'quality' | 'design' | 'backlog' | 'tests' | 'documents' | 'plan' | 'jira' | 'automation' | 'progress';
export type StageState = 'locked' | 'ready' | 'running' | 'awaiting-approval' | 'approved' | 'stale' | 'error';
export interface StageStatus { stage: StageId; n: number; label: string; state: StageState; counts: Record<string, number>; lastRunId?: string; approvedBy?: string; approvedAt?: string; error?: string; staleCount?: number }
export interface AgentCard { stage: StageId; agentName: string; supportsRole: string; purpose: string; inputs: string[]; deliverables: string[]; promptVersion: string; humanGate: string }
export interface Run {
  id: string; projectId: string; stage: StageId; status: 'running' | 'succeeded' | 'failed' | 'cancelled';
  provider: string; model: string; promptVersion: string; mode: 'live' | 'replay' | 'heuristic';
  startedBy: string; startedAt: string; endedAt?: string;
  inputTokens?: number; outputTokens?: number; calls: number;
  progress: { done: number; total: number; note: string };
  error?: string; created: number; updated: number; flaggedAssumptions: number;
  /** Regenerated items that matched an item a person removed: the removed item was kept removed and the new one dropped. */
  stayedRemoved?: number;
}
export interface ProviderStatus { id: 'claude' | 'openai-compatible' | 'mock'; label: string; configured: boolean; reachable?: boolean; model?: string; detail: string; active: boolean }

// ---------- generated documents (views of the graph) ----------
export type DocType =
  | 'tech-spec' | 'hld' | 'lld' | 'icd' | 'data-dictionary' | 'source-to-target' | 'process-flows'
  | 'nfr' | 'security-privacy' | 'glossary' | 'wbs' | 'component-inventory'
  | 'test-strategy' | 'test-plan' | 'rtm' | 'uat-plan' | 'gap-analysis' | 'open-questions'
  | 'runbook' | 'cutover-rollback' | 'release-notes' | 'training-change'
  | 'dor-dod' | 'sprint-plan' | 'release-plan' | 'dependency-map' | 'raid' | 'raci' | 'ceremonies' | 'status-report' | 'stakeholder-update'
  /** Not one of the 31 generated documents: a share pack (shared/share.ts), built on demand for one audience. */
  | 'share-pack'
  /** Not among the 31 either, and not in DOC_TYPES: the traceability review package, the objective delivery report and the review gates, each built on demand. */
  | 'trace-review' | 'objective-report' | 'review-gates';
export interface DocMeta { type: DocType; title: string; group: 'Specification' | 'Design' | 'Planning' | 'Testing' | 'Release' | 'Scrum'; description: string; formats: ExportFormat[] }
export type ExportFormat = 'docx' | 'xlsx' | 'pdf' | 'md' | 'drawio' | 'csv';
export type DocBlock =
  | { id: string; t: 'h'; level: 1 | 2 | 3; text: string }
  | { id: string; t: 'p'; text: string; refs?: string[]; assumption?: boolean; confidence?: Confidence; edited?: boolean }
  | { id: string; t: 'list'; ordered?: boolean; items: { text: string; refs?: string[]; assumption?: boolean }[] }
  /**
   * Table layout hints the exporters honour (server/src/export):
   * - `wide: true` puts the table on a landscape page (Word: its own landscape section). Tables with more than
   *   8 columns go landscape anyway.
   * - `units[i]` (for example 'days', 'hours', 'points', '%') marks column i as numeric: put the bare number in the
   *   cell ("5") and Excel keeps it a number with that unit as its number format; Word, PDF and Markdown show "5 days".
   * - `sheet` names the Excel sheet; `xlsxExtra` adds columns that only the Excel sheet shows (too long for a page).
   */
  | { id: string; t: 'table'; /** A reply table of a share pack (shared/share.ts). */ reply?: import('./share.ts').ReplyTableHint; columns: string[]; rows: { cells: string[]; refs?: string[]; assumption?: boolean; tag?: string }[]; wide?: boolean; units?: (string | null)[]; sheet?: string /* short Excel sheet name for this table */; amber?: string /* what an amber row means in this table ("owner to be confirmed by the project manager"), said under the table */; amberMark?: string /* the short marker the Markdown export puts after an amber row's first cell ("to be confirmed"); "assumption" when unset */; xlsxExtra?: { columns: string[]; byId: Record<string, string[]> } /* columns only the Excel sheet shows: cells by each row's first cell */ }
  | { id: string; t: 'mermaid'; code: string; refs?: string[]; flowId?: string }
  | { id: string; t: 'callout'; tone: 'question' | 'assumption' | 'risk' | 'info'; text: string; refs?: string[]; rag?: 'red' | 'amber' | 'green' /* Word and PDF draw the box in this status colour, labelled Status */ };
export interface DocModel { type: DocType; /** Set on a share pack (shared/share.ts): the exporters draw it as the opening page. */ pack?: import('./share.ts').PackHeader; title: string; projectId: string; version: number; generatedAt: string; blocks: DocBlock[]; stale: boolean; staleRefs: string[]; stats: { cited: number; assumptions: number; edited: number }; /** Word and PDF: a title block on page one instead of a cover and contents page (short documents). */ compact?: boolean }
export interface DocSnapshot { id: string; docType: DocType; version: number; createdAt: string; createdBy: string; note: string }
/** A block as the documents API serves it: `edited` when a person changed it, and on a conflict the regenerated block beside the human one. */
export type ServedBlock = DocBlock & { edited?: boolean; conflict?: boolean; generated?: DocBlock; editedBy?: string; editedAt?: string };
export interface DocConflict { blockId: string; human: DocBlock; generated: DocBlock; editedBy: string; editedAt: string }
/** GET /projects/:p/documents: one summary per document type. */
export type DocSummary = DocMeta & { version: number; stale: boolean; staleRefs: string[]; stats: DocModel['stats']; conflicts: number };

// ---------- plan (GET /projects/:p/plan, POST /projects/:p/plan/replan) ----------
export interface PlannedStory { id: string; title: string; points: number; priority: Moscow; sprint: number; rank: number; dependsOn: string[]; assumption: boolean; /** false while a blocking question or conflict behind it is open */ ready?: boolean; /** a delivery from another party arrives on this date; the story starts on or after it */ notBefore?: string; /** what that delivery is */ waitsFor?: string }
export interface PlannedSprint { number: number; name: string; start: string; end: string; stories: PlannedStory[]; points: number; capacity: number; loadPct: number; /** points the sprint is planned to (the velocity, less year-end holiday days) */ target?: number; holidayNote?: string; /** capacity left after holidays */ availableCapacity?: number; holidays?: { date: string; name: string }[] }
/** A story whose acceptance needs time after go-live: it sits in the After go-live / hypercare lane, not in a sprint. */
export interface AfterGoLiveStory { id: string; title: string; points: number; priority: Moscow; reason: string; assumption: boolean; ready?: boolean }
/** A date the sources commit to, compared with the plan. */
export interface PlanTarget { kind: string; date: string; dateText?: string; sentence?: string; source?: string; refs?: string[]; planDate?: string; weeksLate: number; met: boolean }
export interface UnplaceableStory { id: string; title: string; reason: string }
export interface Milestone { key: 'build-complete' | 'sit' | 'uat' | 'cutover' | 'hypercare'; name: string; start: string; end: string; description: string }
export interface DependencyLink { from: string; fromTitle: string; to: string; toTitle: string; kind: 'story' | 'component' }
export interface SprintPlan {
  projectId: string;
  settings: { sprintLengthDays: number; teamCapacityPerSprint: number; velocityAssumption: number; sprintStartDate: string };
  sprints: PlannedSprint[];
  unplaceable: UnplaceableStory[];
  afterGoLive?: AfterGoLiveStory[];
  /** stories above 8 points: split before sprint planning */
  oversize?: { id: string; title: string; points: number }[];
  release: { milestones: Milestone[]; sprintCount: number; buildComplete?: string; goLive?: string };
  dependencies: DependencyLink[];
  /** Dates the sources commit to (go-live, cutover, parallel run, switch-off, deadline), compared with the plan. */
  targets?: PlanTarget[];
  /** Set when the plan misses a committed date: the gap and the options, in one plain paragraph. */
  gap?: string;
  criticalPath: { ids: string[]; points: number; sprintSpan: number };
  totals: { stories: number; placed: number; points: number; placedPoints: number; sprintsAtVelocity: number; afterGoLive?: number; afterGoLivePoints?: number };
  assumptions: string[];
  supportedSprintLengths?: number[];
}

// ---------- backlog signals (GET /projects/:p/plan/signals), derived at read time ----------
export interface StorySignal {
  /** The story's requirements rest on an unresolved conflict or a blocking question that is open or only accepted as an assumption. */
  restsOn?: {
    label: string; questionIds: string[]; requirements: string[];
    questions: { id: string; question: string; state: 'open' | 'assumed'; assumed?: string }[];
    conflicts: { requirement: string; other: string; note?: string; question?: string }[];
  };
  /** Stories in another epic whose title or description is at least 40% alike. */
  duplicateOf?: string[];
  /** Set when the story is above 8 points. */
  split?: string;
}
export interface BacklogSignals {
  stories: Record<string, StorySignal>;
  requirements: Record<string, { provenance?: 'stated-assumption' | 'not-in-primary'; provenanceText?: string; restsOn?: string }>;
}

// ---------- lineage (the trace thread) ----------
export interface TraceItem { id: string; kind: NodeKind | 'sentence' | 'jira' | 'result'; title: string; status?: string; detail?: string; href?: string }
export interface Trace { focus: string; upstream: TraceItem[][]; downstream: TraceItem[][]; sentences: Sentence[] } // columns ordered source -> focus -> outcomes

// ---------- change handling (ripple) ----------
export interface SentenceDiff { op: 'same' | 'changed' | 'added' | 'removed'; before?: Sentence; after?: Sentence; similarity?: number }
export interface Ripple {
  id: string; projectId: string; docId: string; fromVersion: number; toVersion: number; createdAt: string; state: 'proposed' | 'approved' | 'applied' | 'dismissed';
  diff: { added: number; changed: number; removed: number; same: number };
  sentenceDiffs: SentenceDiff[];        // only non-same entries plus a little context
  requirementChanges: {
    nodeId?: string; change: 'added' | 'changed' | 'removed'; before?: string; after?: string; sentenceIds: string[];
    /** The source row's own id (such as BR-002), when the sentence is a requirements table row. */
    ref?: string;
    /** The old and new source sentence without the table-row scaffolding ("Req ID: ...; Requirement:" and "; Priority: ..."): compare these like for like. */
    sourceBefore?: string; sourceAfter?: string;
    /** Plain-English reason: "Removed in version 2.", "New in version 2.", or which sentence was reworded. */
    reason?: string;
  }[];
  stale: { nodeId: string; kind: NodeKind; title: string; reason: string; via: string[]; humanEdited: boolean; jiraKey?: string }[];
  staleDocs: DocType[];
  /** Per stale document: how many of the items it draws on are stale (for added requirements, how many are new). */
  staleDocItems?: Partial<Record<DocType, number>>;
  /** Items not regenerated but worth a person's look: parents of stale items, shared components, questions a person answered. */
  review?: { nodeId: string; kind: NodeKind; title: string; reason: string; via: string[] }[];
  // ----- Added by GET /ripples and GET /ripples/:id at read time (never stored, never sent to a model). -----
  // `state` is served as 'applied' once the ripple is approved and every stage it touched has been run again
  // since the approval and is no longer stale; it stays 'approved' while regeneration is still to do.
  /** When the ripple was approved, and the approver's display name (never a user id). */
  approvedAt?: string;
  approvedBy?: string;
  /** When the last regeneration run for this ripple finished, once every touched stage has been run again. */
  appliedAt?: string;
  /** One entry per stage the ripple touched, in pipeline order: the first run of that stage after the approval. */
  regeneration?: RippleStageResult[];
  /** Live view of each entry in requirementChanges (same order): what the requirement says now and what is linked to it now. */
  live?: RippleLiveRequirement[];
  /** "Check by hand" items: knock-on effects found by deterministic checks, each with its reason. Not stale, not regenerated. */
  checkByHand?: RippleCheck[];
}
/** What a regeneration run did for one stage a ripple touched. */
export interface RippleStageResult {
  stage: StageId;
  /** waiting: not run since the approval; running; done: ran and the stage is no longer stale; failed: the last run failed. */
  status: 'waiting' | 'running' | 'done' | 'failed';
  runId?: string; startedAt?: string; endedAt?: string;
  /** Display name of the person who started the run. */
  by?: string;
  created: number; updated: number; removed: number;
  /** Items the run flagged as assumptions. */
  flagged: number;
  /** Changes to items a person had edited, still waiting for a decision (open proposals from this run). */
  conflictsWaiting: number;
}
/** A linked item as it stands now. */
export interface RippleLiveLink { id: string; kind: NodeKind; title: string; status: NodeStatus }
/** One requirement change as the graph stands now (not the snapshot taken when the ripple was proposed). */
export interface RippleLiveRequirement {
  /** The requirement(s) this change is about now: the changed one, or for a new source sentence the requirements drawn from it. */
  nodeIds: string[];
  /** false when the requirement is no longer in the graph (deleted or retired by the regeneration). */
  exists: boolean;
  /** The live statement of each requirement in nodeIds, in the same order. */
  statements: { nodeId: string; text: string; status: NodeStatus }[];
  stories: RippleLiveLink[];
  tests: RippleLiveLink[];
  /** Document sections that draw on the requirement. */
  sections: RippleLiveLink[];
}
/** A "Check by hand" item on a ripple. */
export interface RippleCheck {
  nodeId: string; kind: NodeKind; title: string;
  /** Plain-English reason, naming the requirement and the values involved. */
  reason: string;
  /**
   * removed-source: its source sentence or its trace target was removed in the new version;
   * number-mismatch: a requirement that details a changed one still states a different figure for the same unit;
   * old-value: its text still contains the old figure of a changed requirement;
   * traced: linked to a changed requirement (glossary term, epic or feature, test) but not regenerated.
   */
  rule: 'removed-source' | 'number-mismatch' | 'old-value' | 'traced';
  /** The changed or removed requirement (or its source id) behind the check. */
  about?: string;
  oldValue?: string; newValue?: string;
}

// ---------- Jira ----------
export interface JiraMapping {
  projectKey: string;
  issueTypes: Record<'l0' | 'l1' | 'l2' | 'l3' | 'l4' | 'test', string>; // Jira issue type name per level
  fields: { storyPoints?: string; acceptanceCriteria?: string; forgeId?: string }; // custom field ids, e.g. customfield_10016
  testTarget: 'issue-type' | 'xray' | 'zephyr';
  labels: string[];
}
export interface JiraPlanItem { nodeId: string; action: 'create' | 'update' | 'skip' | 'delete'; issueType: string; summary: string; parentNodeId?: string; jiraKey?: string; changes?: { field: string; from: string; to: string }[]; reason?: string }
export interface JiraDryRun { id: string; projectId: string; createdAt: string; site: string; items: JiraPlanItem[]; totals: { create: number; update: number; skip: number }; warnings: string[]; confirmToken: string }
export interface JiraPushResult { id: string; dryRunId: string; pushedAt: string; pushedBy: string; created: number; updated: number; failed: { nodeId: string; error: string }[]; rolledBack?: boolean }

// ---------- test results and readiness ----------
export type ResultStatus = 'passed' | 'failed' | 'skipped' | 'blocked' | 'flaky';
export interface TestRunSummary { id: string; projectId: string; source: 'upload' | 'watch' | 'post' | 'manual' | 'sample'; format: 'junit' | 'playwright-json' | 'cucumber-json' | 'manual'; label: string; ranAt: string; total: number; passed: number; failed: number; skipped: number; blocked: number; unmatched: number; /** 'reference' when the run tested the generated reference validator, not the system under test; absent or 'system' otherwise */ origin?: 'system' | 'reference' }
export interface TestResult { id: string; runId: string; testId?: string /* TC id when matched */; name: string; status: ResultStatus; durationMs: number; message?: string; ranAt: string }
export interface ReadinessReason {
  ok: boolean; label: string; evidence: string; nodeIds?: string[];
  /** Set when the criterion is met on paper but rests on something unconfirmed: show this count in amber, never a clean tick. */
  caution?: string;
}
export interface Dashboard {
  /** What the figures rest on: results from the user's system, the shipped reference run of the sample, or nothing yet. */
  evidence?: 'real' | 'sample' | 'none';
  /** Set when the figures are the shipped reference run: shown at the top of the progress screen. */
  notice?: string;
  /** Latest status per test case under the same rule as the totals (the documents read it). */
  testStatus?: Record<string, ResultStatus>;
  verdict: { ready: boolean; sentence: string; reasons: ReadinessReason[] };
  totals: { planned: number; executed: number; passed: number; failed: number; blocked: number; notRun: number; automated: number };
  burnup: { date: string; planned: number; executed: number; passed: number; target: number }[];
  byCapability: { capability: string; title: string; requirements: number; withStories: number; withTests: number; executed: number; passed: number; failed: number }[];
  byRequirement: { reqId: string; title: string; priority: Moscow; tests: number; passed: number; failed: number; notRun: number;
    /** Set when passes do not prove it yet: the open questions or unsettled conflicts behind it ("Q-25; conflicts with REQ-068"). */
    unconfirmed?: string;
    /** A stated assumption or an obligation on another party: shown apart, left out of must-have coverage. */
    group?: 'assumption' | 'third-party' }[];
  defects: { date: string; opened: number; closed: number; open: number }[];
  flaky: { testId: string; title: string; flips: number; lastStatuses: ResultStatus[] }[];
  blocked: { testId: string; title: string; reason: string }[];
  orphans: { requirementsWithoutTests: string[]; testsWithoutRequirement: string[] };
  runs: TestRunSummary[];
  /** Plain-English caveats on the evidence (reference-validator passes, unconfirmed values, untriaged failures, tests not run). */
  caveats?: DashboardCaveat[];
}
export interface DashboardCaveat { key: 'reference' | 'sample' | 'unconfirmed' | 'untriaged' | 'not-run' | 'unsettled' | 'no-value' | 'not-ours'; text: string; nodeIds?: string[] }

// ---------- audit, evals ----------
export interface AuditEntry { id: string; at: string; userId: string; userName: string; projectId?: string; action: string; target?: string; detail?: string; model?: string; promptVersion?: string; /** derived by GET /audit: the pipeline stage the action belongs to */ stage?: StageId }
export interface EvalCase { id: string; stage: StageId; name: string; description: string }
export interface EvalRun { id: string; ranAt: string; provider: string; model: string; promptVersions: Record<string, string>; scores: { caseId: string; score: number; max: number; notes: string[] }[]; total: number; max: number; previousTotal?: number }

// ---------- API envelope ----------
export interface ApiError { error: { code: 'unauthenticated' | 'forbidden' | 'not-found' | 'invalid' | 'conflict' | 'provider-unavailable' | 'jira-unreachable' | 'internal'; message: string; detail?: unknown } }

// ---------- stakeholders (GET /projects/:p/stakeholders), read from every uploaded document version ----------
export interface StakeholderMention {
  docId: string; docName: string; version: number; sentenceId: string; idx: number;
  /** Where in the document: "Sign-off table", "Revision history", "Attendees", "Action items" and so on. */
  source: string;
  /** The sentence as stored (scrubbed), so the source panel can open at it. */
  sentence: Sentence;
}
export interface StakeholderTie { kind: 'question' | 'approval' | 'action' | 'risk' | 'requirement'; id?: string; text: string }
export interface Stakeholder {
  /** Stable within one response. */
  key: string;
  /** The person's name for display; restored on this computer when the scrubber replaced it. Absent when unknown. */
  name?: string;
  /** 'named': a person is known; 'withheld': a person is named in the documents but the scrubber hid the name and it could not be restored; 'none': the role is named but no person is. */
  nameStatus: 'named' | 'withheld' | 'none';
  role?: string;
  organisation?: string;
  mentions: StakeholderMention[];
  /** Distinct places in the documents (a sentence repeated in a later version counts once). */
  places: number;
  documents: string[];
  ties: StakeholderTie[];
  /** Every role title this entry holds or is asked as, the display role first. */
  roles?: string[];
  /** For a person read from documents: the documents that give the name itself. `documents` also lists those that only name the role. */
  namedIn?: string[];
  /** Where the name comes from; absent means the documents (shared/stakeholder-edit.ts). */
  nameSource?: import('./stakeholder-edit.ts').StakeholderNameSource;
  /** What people recorded on Plan > Stakeholders about this row. */
  edit?: import('./stakeholder-edit.ts').StakeholderEditState;
}
export interface StakeholderRegister {
  stakeholders: Stakeholder[];
  documents: { id: string; name: string; staffNames?: StaffNameStatus; staffNamesReplaced?: number }[];
  /** Names the scrubber replaced that were restored from the local placeholder memory. */
  restored: number;
  /** Documents whose names were read before scrubbing (at upload, or read again from the file). */
  readDocs?: string[];
  /** Totals of what still needs a name. Absent from a register built without the edits table (unit fixtures). */
  gaps?: import('./stakeholder-edit.ts').StakeholderGaps;
  /** Entries people left out of the register. */
  hidden?: import('./stakeholder-edit.ts').StakeholderHidden[];
}
