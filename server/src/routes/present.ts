// Shared helpers for the route files: turn stored ids into what a person reads (display names), and add the
// fields the API derives at read time (a test's latest result, an audit entry's stage). Not an area: app.ts
// only mounts the names in DEFAULT_AREAS, so this file is imported, never registered.
import type { DatabaseSync } from 'node:sqlite';
import type { AuditEntry, GraphNode, NodeKind, StageId, StageStatus, TestData, QuestionData, RequirementData, NodeDerived } from '../../../shared/types.ts';
import { latestResults } from '../graph/trace.ts';
import { questionState, assumedValue, SOURCE_ANSWERER, PROVENANCE_TEXT } from '../docs/signals.ts';
import { DOC_TYPES } from '../docs/registry.ts';

/** user id -> display name, for every user (disabled ones included, so old entries still read well). */
export function displayNames(db: DatabaseSync): Map<string, string> {
  const out = new Map<string, string>();
  let rows: { id: string; username: string; display_name: string }[];
  try { rows = db.prepare('select id, username, display_name from users').all() as typeof rows; }
  catch { return out; } // a harness without the users table: callers fall back to the stored value
  for (const r of rows) {
    out.set(r.id, r.display_name || r.username);
    // older audit rows stored the username when no display name was passed
    if (!out.has(r.username)) out.set(r.username, r.display_name || r.username);
  }
  return out;
}

/** The display name for an id, or the id itself when it is not a user (a system actor, or a name already). */
export function nameOf(names: Map<string, string>, id: string | undefined): string | undefined {
  if (!id) return id;
  return names.get(id) ?? id;
}

/** Stages with no approval gate: they open once the documents are approved and never wait for approval. */
export const UNGATED_STAGES: StageId[] = ['plan', 'jira', 'automation', 'progress'];

/**
 * Stage statuses with `approvedBy` as the approver's display name rather than their user id, plus derived counts
 * the screens show as their headline: documents in the library, questions accepted as an assumption with no
 * value stated, and (on the intake row) how many items need a person.
 */
export function presentStages(db: DatabaseSync, stages: StageStatus[], projectId?: string): StageStatus[] {
  // callers that do not pass the project id still get the count: a stage's last run names its project
  const pid = projectId ?? projectOfRuns(db, stages);
  if (pid) stages = withAssumedCount(db, pid, stages);
  const names = displayNames(db);
  const quality = stages.find((s) => s.stage === 'quality');
  const understand = stages.find((s) => s.stage === 'understand');
  const awaiting = stages.filter((s) => s.state === 'awaiting-approval').length;
  const assumed = quality?.counts?.questionsAssumed ?? 0;
  return stages.map((s) => {
    const out: StageStatus = s.approvedBy ? { ...s, approvedBy: nameOf(names, s.approvedBy) } : { ...s };
    out.counts = { ...(s.counts ?? {}) };
    if (s.stage === 'documents' && s.state !== 'locked') out.counts.documents = DOC_TYPES.length;
    if (s.stage === 'intake') {
      // project-wide "needs a person": open questions, assumptions to confirm and stages waiting for approval
      out.counts.needsPerson = (quality?.counts?.questionsOpen ?? 0) + (understand?.counts?.assumptions ?? 0) + assumed + awaiting;
    }
    return out;
  });
}

function projectOfRuns(db: DatabaseSync, stages: StageStatus[]): string | undefined {
  const runId = stages.find((s) => s.lastRunId)?.lastRunId;
  if (!runId) return undefined;
  try { return (db.prepare('select project_id from runs where id = ?').get(runId) as { project_id?: string } | undefined)?.project_id; }
  catch { return undefined; }
}

/**
 * Adds questionsAssumed to the quality counts: questions accepted as an assumption that a person still has to confirm;
 * and questionsNoValue: blocking questions accepted with no stated assumption (still open for counting).
 */
export function withAssumedCount(db: DatabaseSync, projectId: string, stages: StageStatus[]): StageStatus[] {
  let n = 0;
  let noValue = 0;
  try {
    const rows = db.prepare("select data, assumption from nodes where project_id = ? and kind = 'question' and status <> 'retired'").all(projectId) as { data: string; assumption: number }[];
    for (const r of rows) {
      let d: QuestionData;
      try { d = JSON.parse(r.data) as QuestionData; } catch { continue; }
      const q = { data: d, assumption: !!r.assumption } as GraphNode<QuestionData>;
      if (questionState(q) === 'assumed') { n++; if (d.blocking && !assumedValue(q)) noValue++; }
    }
  } catch { return stages; }
  return stages.map((s) => (s.stage === 'quality' ? { ...s, counts: { ...(s.counts ?? {}), questionsAssumed: n, questionsNoValue: noValue } } : s));
}

const ACTION_STAGE: [RegExp, StageId][] = [
  [/^intake\./, 'intake'], [/^sample\.load/, 'intake'], [/^question\./, 'quality'], [/^document\./, 'documents'],
  [/^plan\./, 'plan'], [/^jira\./, 'jira'], [/^automation\./, 'automation'], [/^results\./, 'progress'], [/^defect\./, 'progress'],
];
const STAGES: StageId[] = ['intake', 'understand', 'quality', 'design', 'backlog', 'tests', 'documents', 'plan', 'jira', 'automation', 'progress'];
const KIND_STAGE: Partial<Record<NodeKind, StageId>> = {
  requirement: 'understand', question: 'quality', capability: 'design', component: 'design', interface: 'design', 'data-element': 'design',
  mapping: 'design', flow: 'design', term: 'design', risk: 'design', backlog: 'backlog', test: 'tests', section: 'documents', defect: 'progress',
};

/**
 * The stage an audit entry belongs to: stage.* actions name it as the target; node edits take the stage of the
 * node they touched; the rest follow the action's area. Undefined for project-wide actions (sign-in, users).
 */
export function auditStage(e: AuditEntry, nodeStage: (projectId: string, id: string) => StageId | undefined): StageId | undefined {
  if (/^stage\./.test(e.action) && e.target && (STAGES as string[]).includes(e.target)) return e.target as StageId;
  if (/^(node|edge)\./.test(e.action) && e.projectId && e.target) {
    const first = e.target.split(' ')[0];
    const s = nodeStage(e.projectId, first);
    if (s) return s;
  }
  for (const [re, st] of ACTION_STAGE) if (re.test(e.action)) return st;
  return undefined;
}

/** Audit entries with a display name for the person and the derived stage. */
export function presentAudit(db: DatabaseSync, entries: AuditEntry[], node: (projectId: string, id: string) => { kind: NodeKind; stage: StageId } | undefined): AuditEntry[] {
  const names = displayNames(db);
  const cache = new Map<string, StageId | undefined>();
  const nodeStage = (projectId: string, id: string) => {
    const k = `${projectId}\u0001${id}`;
    if (!cache.has(k)) { const n = node(projectId, id); cache.set(k, n ? n.stage ?? KIND_STAGE[n.kind] : undefined); }
    return cache.get(k);
  };
  return entries.map((e) => {
    const out: AuditEntry = { ...e, userName: names.get(e.userId) ?? nameOf(names, e.userName) ?? e.userName };
    const stage = auditStage(e, nodeStage);
    if (stage) out.stage = stage;
    return out;
  });
}

/**
 * Read-time additions to nodes, never stored: `lastStatus` and `lastRunAt` on tests from the latest matched result;
 * on questions, who answered as a display name ("From the source documents" for answers taken from the documents)
 * and what was assumed; on requirements, where the requirement comes from. Other nodes pass through.
 */
export function withLastStatus(db: DatabaseSync, projectId: string, nodes: GraphNode[]): GraphNode[] {
  return withDerived(db, projectId, withResults(db, projectId, nodes));
}

function withResults(db: DatabaseSync, projectId: string, nodes: GraphNode[]): GraphNode[] {
  if (!nodes.some((n) => n.kind === 'test')) return nodes;
  let latest: ReturnType<typeof latestResults>;
  try { latest = latestResults(db, projectId); } catch { return nodes; } // results tables not created yet
  if (!latest.size) return nodes;
  return nodes.map((n) => {
    if (n.kind !== 'test') return n;
    const r = latest.get(n.id);
    if (!r) return n;
    return { ...n, data: { ...(n.data as TestData), lastStatus: r.status, lastRunAt: r.ranAt } };
  });
}

/** Version ids of the project's primary source document. */
function primaryVersionIds(db: DatabaseSync, projectId: string): Set<string> {
  try {
    const rows = db.prepare('select v.id from source_doc_versions v join source_docs d on d.id = v.doc_id where d.project_id = ? and d.is_primary = 1').all(projectId) as { id: string }[];
    return new Set(rows.map((r) => r.id));
  } catch { return new Set(); }
}

function withDerived(db: DatabaseSync, projectId: string, nodes: GraphNode[]): GraphNode[] {
  const hasQ = nodes.some((n) => n.kind === 'question');
  const hasR = nodes.some((n) => n.kind === 'requirement');
  if (!hasQ && !hasR) return nodes;
  const names = hasQ ? displayNames(db) : new Map<string, string>();
  const primary = hasR ? primaryVersionIds(db, projectId) : new Set<string>();
  return nodes.map((n) => {
    const derived: NodeDerived = {};
    if (n.kind === 'question') {
      const q = n as GraphNode<QuestionData>;
      if (q.data?.answer) {
        const by = q.data.answeredBy;
        derived.answeredByName = by === SOURCE_ANSWERER ? 'From the source documents' : by ? nameOf(names, by) : undefined;
        if (derived.answeredByName && /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(derived.answeredByName)) derived.answeredByName = 'A former user';
        if (questionState(q) === 'assumed') {
          const v = assumedValue(q);
          if (v) derived.assumedValue = v; else derived.noValueStated = true;
        }
      }
    } else if (n.kind === 'requirement') {
      const r = n as GraphNode<RequirementData>;
      if (/^\s*it is assumed that\b/i.test(r.data?.statement ?? r.title)) derived.provenance = 'stated-assumption';
      else if (primary.size && r.citations?.length && !r.citations.some((c) => primary.has(c.sentenceId.slice(0, c.sentenceId.lastIndexOf(':'))))) derived.provenance = 'not-in-primary';
      if (derived.provenance) derived.provenanceText = PROVENANCE_TEXT[derived.provenance];
    }
    return Object.keys(derived).length ? { ...n, derived } : n;
  });
}
