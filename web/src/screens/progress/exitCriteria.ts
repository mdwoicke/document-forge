// Pure helpers behind the Exit criteria form and the sample-only controls on Test progress and Change.
// The same rules as server/src/results/exit-criteria.ts: percentages 0 to 100, counts whole and 0 or more.
import type { ExitCriteria, Project } from '@shared/types.ts';

export const EXIT_DEFAULTS: ExitCriteria = { minExecutedPct: 95, minPassPct: 95, maxOpenCritical: 0, maxOpenHigh: 2, requireAllMustHaveCovered: true, maxFlaky: 3 };

/** The form's text fields, as typed. */
export type ExitDraft = { minExecutedPct: string; minPassPct: string; maxOpenCritical: string; maxOpenHigh: string; maxFlaky: string; requireAllMustHaveCovered: boolean };

export function exitDraftOf(e?: Partial<ExitCriteria>): ExitDraft {
  const x = { ...EXIT_DEFAULTS, ...(e ?? {}) };
  return { minExecutedPct: String(x.minExecutedPct), minPassPct: String(x.minPassPct), maxOpenCritical: String(x.maxOpenCritical), maxOpenHigh: String(x.maxOpenHigh), maxFlaky: String(x.maxFlaky), requireAllMustHaveCovered: x.requireAllMustHaveCovered };
}

const PCT: [keyof ExitDraft, string][] = [['minExecutedPct', 'Tests executed'], ['minPassPct', 'Pass rate']];
const COUNT: [keyof ExitDraft, string][] = [['maxOpenCritical', 'Open critical defects'], ['maxOpenHigh', 'Open high defects'], ['maxFlaky', 'Flaky tests']];

/** The criteria to save, or the first problem in plain words. */
export function parseExitDraft(d: ExitDraft): { ok: true; value: ExitCriteria } | { ok: false; problem: string } {
  const num = (s: string) => (s.trim() === '' ? NaN : Number(s.trim()));
  for (const [k, label] of PCT) {
    const v = num(d[k] as string);
    if (!Number.isFinite(v) || v < 0 || v > 100) return { ok: false, problem: `${label} must be a percentage from 0 to 100.` };
  }
  for (const [k, label] of COUNT) {
    const v = num(d[k] as string);
    if (!Number.isInteger(v) || v < 0) return { ok: false, problem: `${label} must be a whole number, 0 or more.` };
  }
  return {
    ok: true,
    value: {
      minExecutedPct: num(d.minExecutedPct), minPassPct: num(d.minPassPct),
      maxOpenCritical: num(d.maxOpenCritical), maxOpenHigh: num(d.maxOpenHigh), maxFlaky: num(d.maxFlaky),
      requireAllMustHaveCovered: d.requireAllMustHaveCovered,
    },
  };
}

/** True when the draft differs from what is saved. */
export function exitDraftChanged(d: ExitDraft, saved?: Partial<ExitCriteria>): boolean {
  const s = exitDraftOf(saved);
  return (Object.keys(s) as (keyof ExitDraft)[]).some((k) => String(d[k]).trim() !== String(s[k]));
}

/** One line for the summary above the verdict, for example "95% executed · 95% pass · 0 critical ...". */
export function exitSummary(e?: Partial<ExitCriteria>): string[] {
  const x = { ...EXIT_DEFAULTS, ...(e ?? {}) };
  return [
    `at least ${x.minExecutedPct}% of tests executed`,
    `at least ${x.minPassPct}% of executed tests pass`,
    `at most ${x.maxOpenCritical} open critical ${x.maxOpenCritical === 1 ? 'defect' : 'defects'}`,
    `at most ${x.maxOpenHigh} open high ${x.maxOpenHigh === 1 ? 'defect' : 'defects'}`,
    `at most ${x.maxFlaky} flaky ${x.maxFlaky === 1 ? 'test' : 'tests'}`,
    x.requireAllMustHaveCovered ? 'every must-have requirement covered' : 'must-have coverage not required',
  ];
}

/**
 * Whether the sample-only controls (recorded runs, the sample's version 2) belong on this screen: only for the
 * shipped sample project, and only once the loaded project is the one in the address.
 */
export function isSampleProject(project: Pick<Project, 'key' | 'sample'> | undefined, key: string): boolean {
  return !!project && project.key === key && project.sample === true;
}
