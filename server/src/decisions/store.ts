// The decision trail's own tables (shared/decisions.ts), created idempotently: the proposals, and which meeting
// document versions were read and when. Proposals hold scrubbed sentences and placeholders only, never a name.
// A proposal is keyed by its kind, its item and the cited sentence's document and text hash, so the same proposal is
// never made twice, a dismissed one is never made again, and a new version of the transcript does not repeat them.
import type { DatabaseSync } from 'node:sqlite';
import type { Cite, DecisionKind, DecisionProposal } from '../../../shared/decisions.ts';
import type { Confidence, NodeKind } from '../../../shared/types.ts';

const ready = new WeakSet<DatabaseSync>();
export function ensureDecisionTables(db: DatabaseSync): void {
  if (ready.has(db)) return;
  db.exec(`
    create table if not exists decision_proposals (
      id text not null, project_id text not null, seq integer not null, key text not null,
      kind text not null, status text not null,
      target_id text, target_kind text, target_text text,
      summary text not null, proposed text not null, current text, addressed_to text, related_id text,
      cites text not null, meeting_date text, confidence text not null, found_by text not null, why text not null default '',
      created_at text not null, decided_at text, decided_by text, dismiss_reason text, accepted_text text,
      primary key (project_id, id)
    );
    create unique index if not exists decision_proposals_key on decision_proposals(project_id, key);
    create table if not exists decision_reads (
      project_id text not null, doc_id text not null, version integer not null, read_at text not null, reader text not null,
      primary key (project_id, doc_id)
    );
  `);
  ready.add(db);
}

export interface StoredProposal extends DecisionProposal { why: string }

interface Row {
  id: string; seq: number; key: string; kind: string; status: string; target_id: string | null; target_kind: string | null; target_text: string | null;
  summary: string; proposed: string; current: string | null; addressed_to: string | null; related_id: string | null; cites: string;
  meeting_date: string | null; confidence: string; found_by: string; why: string; created_at: string;
  decided_at: string | null; decided_by: string | null; dismiss_reason: string | null; accepted_text: string | null;
}
const opt = <T>(v: T | null): T | undefined => (v === null ? undefined : v);
function fromRow(r: Row): StoredProposal {
  const p: StoredProposal = {
    id: r.id, kind: r.kind as DecisionKind, status: r.status as DecisionProposal['status'],
    summary: r.summary, proposed: r.proposed, cites: JSON.parse(r.cites) as Cite[],
    confidence: r.confidence as Confidence, foundBy: r.found_by as DecisionProposal['foundBy'], why: r.why,
  };
  if (r.target_id) p.target = { id: r.target_id, kind: (r.target_kind ?? 'question') as NodeKind, text: r.target_text ?? '' };
  if (r.current !== null) p.current = r.current;
  if (r.addressed_to !== null) p.addressedTo = r.addressed_to;
  if (r.related_id !== null) p.relatedId = r.related_id;
  if (r.meeting_date !== null) p.meetingDate = r.meeting_date;
  if (r.decided_at !== null) p.decidedAt = r.decided_at;
  if (r.decided_by !== null) p.decidedBy = r.decided_by;
  if (r.dismiss_reason !== null) p.dismissReason = r.dismiss_reason;
  if (r.accepted_text !== null) p.acceptedText = opt(r.accepted_text);
  return p;
}

export function listProposals(db: DatabaseSync, projectId: string): StoredProposal[] {
  ensureDecisionTables(db);
  return (db.prepare('select * from decision_proposals where project_id = ? order by seq').all(projectId) as unknown as Row[]).map(fromRow);
}
export function getProposal(db: DatabaseSync, projectId: string, id: string): StoredProposal | undefined {
  ensureDecisionTables(db);
  const r = db.prepare('select * from decision_proposals where project_id = ? and id = ?').get(projectId, id) as unknown as Row | undefined;
  return r ? fromRow(r) : undefined;
}
export function hasKey(db: DatabaseSync, projectId: string, key: string): boolean {
  ensureDecisionTables(db);
  return !!db.prepare('select 1 from decision_proposals where project_id = ? and key = ?').get(projectId, key);
}
/** Items that already have a proposal waiting of this kind (no second one is made until it is decided). */
export function waitingTargets(db: DatabaseSync, projectId: string): Set<string> {
  ensureDecisionTables(db);
  const rows = db.prepare("select kind, target_id from decision_proposals where project_id = ? and status = 'proposed' and target_id is not null").all(projectId) as { kind: string; target_id: string }[];
  return new Set(rows.map((r) => `${r.kind}|${r.target_id}`));
}

export type NewProposal = Omit<StoredProposal, 'id' | 'status' | 'decidedAt' | 'decidedBy' | 'dismissReason' | 'acceptedText'> & { key: string };
/** Insert one proposal unless its key exists. Returns the new id, or undefined when it was a repeat. */
export function addProposal(db: DatabaseSync, projectId: string, p: NewProposal, now: string): string | undefined {
  ensureDecisionTables(db);
  if (hasKey(db, projectId, p.key)) return undefined;
  const seq = Number((db.prepare('select coalesce(max(seq), 0) + 1 as n from decision_proposals where project_id = ?').get(projectId) as { n: number }).n);
  const id = `DEC-${String(seq).padStart(3, '0')}`;
  db.prepare(`insert into decision_proposals (id, project_id, seq, key, kind, status, target_id, target_kind, target_text, summary, proposed, current, addressed_to, related_id,
      cites, meeting_date, confidence, found_by, why, created_at) values (?,?,?,?,?,'proposed',?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, projectId, seq, p.key, p.kind, p.target?.id ?? null, p.target?.kind ?? null, p.target?.text ?? null, p.summary, p.proposed,
      p.current ?? null, p.addressedTo ?? null, p.relatedId ?? null, JSON.stringify(p.cites), p.meetingDate ?? null, p.confidence, p.foundBy, p.why, now);
  return id;
}

export function decide(db: DatabaseSync, projectId: string, id: string, patch: { status: 'accepted' | 'dismissed'; by: string; at: string; reason?: string; acceptedText?: string }): void {
  ensureDecisionTables(db);
  db.prepare('update decision_proposals set status = ?, decided_at = ?, decided_by = ?, dismiss_reason = ?, accepted_text = ? where project_id = ? and id = ?')
    .run(patch.status, patch.at, patch.by, patch.reason ?? null, patch.acceptedText ?? null, projectId, id);
}

export function markRead(db: DatabaseSync, projectId: string, docId: string, version: number, at: string, reader: string): void {
  ensureDecisionTables(db);
  db.prepare('insert or replace into decision_reads (project_id, doc_id, version, read_at, reader) values (?,?,?,?,?)').run(projectId, docId, version, at, reader);
}
export function readsOf(db: DatabaseSync, projectId: string): Map<string, { version: number; at: string; reader: string }> {
  ensureDecisionTables(db);
  const rows = db.prepare('select doc_id, version, read_at, reader from decision_reads where project_id = ?').all(projectId) as { doc_id: string; version: number; read_at: string; reader: string }[];
  return new Map(rows.map((r) => [r.doc_id, { version: Number(r.version), at: r.read_at, reader: r.reader }]));
}
