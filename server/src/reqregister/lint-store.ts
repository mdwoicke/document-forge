// The Jira debt check's server side (design 4.2): the check of a project's register, cached in memory per project and
// revision, the gate, and the two small writes of the check (dismissals and the acknowledgement).
//
// checkRegister never writes. The Jira file builder calls checkRegister(db, pid).gate to refuse an export; the Forms
// builder calls checkRegister(db, pid).open to list open warnings per row. Rules only: no model is called.
import type { DatabaseSync } from 'node:sqlite';
import type { Finding, Gate, LintAck, LintDismissal } from '../../../shared/reqregister.ts';
import { lint, warningKeys } from '../../../shared/reqregister-lint.ts';
import { getRev, hasTable, loadRegister, sha256 } from './store.ts';

export interface CheckResult {
  /** Every finding, errors first. */
  findings: Finding[];
  /** Findings that are not dismissed: every error, and warnings without a dismissal. */
  open: Finding[];
  /** Dismissed findings that are still found, with who (role) and why. */
  dismissed: (Finding & { dismissal: LintDismissal })[];
  gate: Gate;
  /** The revision the check was made at. */
  rev: number;
  /** Live rows that are left out of Jira (skipped by the check, counted for the summary). */
  excluded: number;
  /** Rows the check looked at. */
  checked: number;
}

/** sha256 of the sorted keys of the open warnings, one per line. */
export function warningsHashOf(keys: string[]): string {
  return sha256([...keys].sort().join('\n'));
}

/**
 * The gate (design 4.2). Errors block; with no open warning it passes; open warnings need one acknowledgement bound to
 * their hash, and any change to the set of open warnings voids it.
 */
export function gateOf(open: Finding[], dismissedCount: number, ack: LintAck | null | undefined, warningsHash: string): Gate {
  const errors = open.filter((f) => f.severity === 'error').length;
  const warnings = open.filter((f) => f.severity === 'warning').length;
  const valid = !!ack && warnings > 0 && ack.warningsHash === warningsHash;
  const state = errors > 0 ? 'blocked' : warnings === 0 ? 'passes' : valid ? 'passes-with-warnings' : 'needs-acknowledging';
  const acknowledged = state === 'passes-with-warnings' ? { byRole: ack!.byRole, at: ack!.at } : null;
  return { state, errors, warnings, dismissed: dismissedCount, warningsHash, acknowledged };
}

// ---------------------------------------------------------------------------------------------------------------------
// Reads (never write)
// ---------------------------------------------------------------------------------------------------------------------

export function loadDismissals(db: DatabaseSync, projectId: string): Map<string, LintDismissal> {
  const out = new Map<string, LintDismissal>();
  if (!hasTable(db, 'reqreg_lint_dismissal')) return out;
  const rows = db.prepare('select finding_key, reason, by_role, at from reqreg_lint_dismissal where project_id = ?').all(projectId) as
    { finding_key: string; reason: string; by_role: string; at: string }[];
  for (const r of rows) out.set(r.finding_key, { key: r.finding_key, reason: r.reason, byRole: r.by_role, at: r.at });
  return out;
}

export function loadAck(db: DatabaseSync, projectId: string): LintAck | null {
  if (!hasTable(db, 'reqreg_lint_ack')) return null;
  const r = db.prepare('select warnings_hash, count, by_role, at from reqreg_lint_ack where project_id = ?').get(projectId) as
    { warnings_hash: string; count: number; by_role: string; at: string } | undefined;
  return r ? { warningsHash: r.warnings_hash, count: r.count, byRole: r.by_role, at: r.at } : null;
}

interface CacheEntry { rev: number; findings: Finding[]; excluded: number; checked: number }
const cache = new WeakMap<DatabaseSync, Map<string, CacheEntry>>();

/** The findings of a project's register at its current revision: computed once per revision, kept in memory. */
export function findingsOf(db: DatabaseSync, projectId: string): CacheEntry {
  const rev = getRev(db, projectId);
  let byProject = cache.get(db);
  if (!byProject) { byProject = new Map(); cache.set(db, byProject); }
  const hit = byProject.get(projectId);
  if (hit && hit.rev === rev) return hit;
  const reg = loadRegister(db, projectId);
  const findings = lint({ rows: reg.rows, capabilities: reg.capabilities, flows: reg.flows, featureByRow: reg.featureByRow, features: reg.features });
  const excluded = reg.rows.filter((r) => r.excluded).length;
  const entry: CacheEntry = { rev: reg.rev, findings, excluded, checked: reg.rows.length - excluded };
  byProject.set(projectId, entry);
  return entry;
}

/** Drops the cached check of a project (tests, and after writes that do not raise the revision). */
export function forgetCheck(db: DatabaseSync, projectId?: string): void {
  if (!projectId) { cache.delete(db); return; }
  cache.get(db)?.delete(projectId);
}

/** The check of a project's register: findings, open and dismissed ones, and the gate. Never writes. */
export function checkRegister(db: DatabaseSync, projectId: string): CheckResult {
  const { findings, rev, excluded, checked } = findingsOf(db, projectId);
  const dismissals = loadDismissals(db, projectId);
  const open: Finding[] = [];
  const dismissed: (Finding & { dismissal: LintDismissal })[] = [];
  for (const f of findings) {
    const d = f.dismissible ? dismissals.get(f.key) : undefined;
    if (d) dismissed.push({ ...f, dismissal: d });
    else open.push(f);
  }
  const keys = warningKeys(findings, new Set(dismissed.map((f) => f.key)));
  const gate = gateOf(open, dismissed.length, loadAck(db, projectId), warningsHashOf(keys));
  return { findings, open, dismissed, gate, rev, excluded, checked };
}

/** Open findings per row id, for screens that list a row's open warnings (Forms). */
export function openByRow(open: Finding[]): Map<string, Finding[]> {
  const m = new Map<string, Finding[]>();
  for (const f of open) for (const id of f.rowIds) { const a = m.get(id) ?? []; a.push(f); m.set(id, a); }
  return m;
}

// ---------------------------------------------------------------------------------------------------------------------
// Writes (callers wrap them in a transaction, raise the revision and audit)
// ---------------------------------------------------------------------------------------------------------------------

export function saveDismissal(db: DatabaseSync, projectId: string, key: string, reason: string, byRole: string, byUser: string, at: string): void {
  db.prepare(`insert into reqreg_lint_dismissal (project_id, finding_key, reason, by_role, by_user, at) values (?,?,?,?,?,?)
    on conflict(project_id, finding_key) do update set reason = excluded.reason, by_role = excluded.by_role, by_user = excluded.by_user, at = excluded.at`)
    .run(projectId, key, reason, byRole, byUser, at);
}

/** Returns true when a dismissal was removed. */
export function deleteDismissal(db: DatabaseSync, projectId: string, key: string): boolean {
  const r = db.prepare('delete from reqreg_lint_dismissal where project_id = ? and finding_key = ?').run(projectId, key);
  return Number(r.changes) > 0;
}

export function saveAck(db: DatabaseSync, projectId: string, warningsHash: string, count: number, byRole: string, byUser: string, at: string): void {
  db.prepare(`insert into reqreg_lint_ack (project_id, warnings_hash, count, by_role, by_user, at) values (?,?,?,?,?,?)
    on conflict(project_id) do update set warnings_hash = excluded.warnings_hash, count = excluded.count, by_role = excluded.by_role,
    by_user = excluded.by_user, at = excluded.at`)
    .run(projectId, warningsHash, count, byRole, byUser, at);
}
