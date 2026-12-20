// Exit criteria: the bar the readiness verdict on Test progress is measured against (ProjectSettings.exitCriteria).
// Shared by the PATCH /api/projects/:p audit (each change written with its old and new value) and the tests.
import type { ExitCriteria } from '../../../shared/types.ts';

export const EXIT_DEFAULTS: ExitCriteria = { minExecutedPct: 95, minPassPct: 95, maxOpenCritical: 0, maxOpenHigh: 2, requireAllMustHaveCovered: true, maxFlaky: 3 };

/** Plain names for the audit log, in the order the form shows them. */
export const EXIT_LABELS: Record<keyof ExitCriteria, string> = {
  minExecutedPct: 'Tests executed (at least, %)',
  minPassPct: 'Pass rate of executed tests (at least, %)',
  maxOpenCritical: 'Open critical defects (at most)',
  maxOpenHigh: 'Open high defects (at most)',
  requireAllMustHaveCovered: 'Every must-have requirement covered',
  maxFlaky: 'Flaky tests (at most)',
};

const show = (v: unknown) => (typeof v === 'boolean' ? (v ? 'yes' : 'no') : v === undefined ? 'not set' : String(v));

/** One line per exit criterion whose value changed, "label: old to new". Empty when nothing changed. */
export function exitCriteriaChanges(before: Partial<ExitCriteria> | undefined, after: Partial<ExitCriteria> | undefined): string[] {
  const a = { ...EXIT_DEFAULTS, ...(before ?? {}) };
  const b = { ...EXIT_DEFAULTS, ...(after ?? {}) };
  return (Object.keys(EXIT_LABELS) as (keyof ExitCriteria)[])
    .filter((k) => a[k] !== b[k])
    .map((k) => `${EXIT_LABELS[k]}: ${show(a[k])} to ${show(b[k])}`);
}

/** Why a set of exit criteria cannot be saved, or undefined when it can: percentages 0 to 100, counts whole and 0 or more. */
export function exitCriteriaProblem(e: Partial<Record<keyof ExitCriteria, unknown>>): string | undefined {
  for (const k of ['minExecutedPct', 'minPassPct'] as const) {
    const v = e[k];
    if (v === undefined) continue;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100) return `${EXIT_LABELS[k]} must be a number from 0 to 100.`;
  }
  for (const k of ['maxOpenCritical', 'maxOpenHigh', 'maxFlaky'] as const) {
    const v = e[k];
    if (v === undefined) continue;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) return `${EXIT_LABELS[k]} must be a whole number, 0 or more.`;
  }
  if (e.requireAllMustHaveCovered !== undefined && typeof e.requireAllMustHaveCovered !== 'boolean') return `${EXIT_LABELS.requireAllMustHaveCovered} must be yes or no.`;
  return undefined;
}
