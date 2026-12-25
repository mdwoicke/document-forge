// Pure logic of Register > Check: the gate banner's words, sections per rule (errors first), windowing of long lists,
// what each role may do and why not. Tested in tests/web/register-check-logic.test.ts.
import { LINT_RULES, type Finding, type Gate, type LintRule } from '../../../../shared/reqregister.ts';
import { RULE_ACTION, RULE_MEANING, RULE_TITLE, type CheckReport, type CheckRowRef } from '../../../../shared/reqregister-lint.ts';

export type { CheckReport, CheckRowRef };

export type Role = 'admin' | 'author' | 'reviewer' | 'viewer';

export interface CheckSection {
  rule: LintRule;
  title: string;
  meaning: string;
  action: string;
  severity: 'error' | 'warning';
  findings: Finding[];
  /** Rows named by the section's findings. */
  rowCount: number;
}

/** One section per rule that has findings, errors first, each in the rule order of the contract. */
export function sectionsOf(open: Finding[]): CheckSection[] {
  const by = new Map<LintRule, Finding[]>();
  for (const f of open) { const a = by.get(f.rule) ?? []; a.push(f); by.set(f.rule, a); }
  const out: CheckSection[] = [];
  for (const sev of ['error', 'warning'] as const) {
    for (const rule of LINT_RULES) {
      const fs = by.get(rule);
      if (!fs?.length || fs[0].severity !== sev) continue;
      out.push({
        rule, title: RULE_TITLE[rule], meaning: RULE_MEANING[rule], action: RULE_ACTION[rule], severity: sev, findings: fs,
        rowCount: new Set(fs.flatMap((f) => f.rowIds)).size,
      });
    }
  }
  return out;
}

const n = (k: number, one: string, many = `${one}s`) => `${k.toLocaleString('en-GB')} ${k === 1 ? one : many}`;

export type BannerTone = 'red' | 'amber' | 'green';
export interface BannerText { tone: BannerTone; title: string; detail: string; shape: string }

/** The banner's words (design 4.2). Colour is never the only signal: each state has its own words and shape. */
export function bannerText(g: Gate): BannerText {
  const dismissed = g.dismissed ? ` ${n(g.dismissed, 'finding is', 'findings are')} dismissed with a reason.` : '';
  switch (g.state) {
    case 'blocked':
      return {
        tone: 'red', shape: 'blocked',
        title: `Blocked: ${n(g.errors, 'error')} must be fixed before the Jira file can be made`,
        detail: `${g.warnings ? `There ${g.warnings === 1 ? 'is' : 'are'} also ${n(g.warnings, 'warning')} to look at. ` : ''}Fix the errors below first.${dismissed}`,
      };
    case 'needs-acknowledging':
      return {
        tone: 'amber', shape: 'warning',
        title: `Passes with ${n(g.warnings, 'warning')}, not yet acknowledged`,
        detail: `No errors. Someone with the reviewer, author or admin role must acknowledge the warnings before the Jira file can be made. Any change to the warnings asks again.${dismissed}`,
      };
    case 'passes-with-warnings':
      return {
        tone: 'amber', shape: 'warning',
        title: `Passes with ${n(g.warnings, 'warning')}`,
        detail: `The warnings were acknowledged${g.acknowledged ? ` by the ${g.acknowledged.byRole} role on ${dateOnly(g.acknowledged.at)}` : ''}. The Jira file can be made. Any change to the warnings asks again.${dismissed}`,
      };
    case 'passes':
      return { tone: 'green', shape: 'passes', title: 'Passes', detail: `No errors and no open warnings. The Jira file can be made.${dismissed}` };
  }
}

export function dateOnly(iso: string | null | undefined): string {
  return iso ? iso.slice(0, 10) : 'an unknown date';
}

// ---------- roles ----------

export const canFix = (role: Role | undefined) => role === 'admin' || role === 'author';
export const canDismiss = canFix;
export const canAcknowledge = (role: Role | undefined) => role === 'admin' || role === 'author' || role === 'reviewer';

/** Why a control is disabled for this role, or undefined when it is allowed. */
export function whyNot(action: 'fix' | 'dismiss' | 'acknowledge', role: Role | undefined): string | undefined {
  if (action === 'acknowledge') return canAcknowledge(role) ? undefined : 'Only the reviewer, author or admin roles can acknowledge warnings. You can read the check.';
  if (canFix(role)) return undefined;
  return action === 'fix'
    ? 'Only the author or admin roles can fix rows. You can read the check and download it.'
    : 'Only the author or admin roles can dismiss or put back a finding.';
}

// ---------- windowing ----------

export const PAGE = 50;

/** The first `shown` items and how many are left. */
export function windowed<T>(items: T[], shown: number): { items: T[]; more: number; next: number } {
  const k = Math.max(0, Math.min(items.length, shown));
  const more = items.length - k;
  return { items: items.slice(0, k), more, next: Math.min(PAGE, more) };
}

// ---------- links and words ----------

export const rowHref = (projectKey: string, rowId: string) => `#/p/${encodeURIComponent(projectKey)}/register/rows/${encodeURIComponent(rowId)}`;

export const MAX_REASON = 500;

/** A dismissal reason is 1 to 500 characters after trimming. */
export function reasonProblem(reason: string): string | undefined {
  const t = reason.trim();
  if (!t) return 'Say why this finding does not need fixing.';
  if (t.length > MAX_REASON) return `The reason is ${t.length} characters; at most ${MAX_REASON}.`;
  return undefined;
}

/** The label of a section's fix button, or undefined when the rule has none on this screen. */
export function fixLabel(f: Finding): string | undefined {
  if (!f.fix) return undefined;
  if (f.fix.kind === 'normalise') return `Normalise ${n(f.fix.count, 'row')}`;
  if (f.fix.kind === 'set-solution') return f.fix.count === 1 ? 'Set the row typed this way to' : `Set all ${n(f.fix.count, 'row')} typed this way to`;
  return undefined;
}

/** What the page says after a fix, for the live region. */
export function fixResult(kind: 'normalise' | 'set-solution' | 'exclude' | 'move' | 'dismiss' | 'restore' | 'acknowledge', count: number, gate: Gate): string {
  const head = {
    normalise: `Solution spelling normalised on ${n(count, 'row')}.`,
    'set-solution': `Solution set on ${n(count, 'row')}.`,
    exclude: `${n(count, 'row')} left out of Jira.`,
    move: `${n(count, 'row')} moved.`,
    dismiss: 'Finding dismissed.',
    restore: 'Finding put back.',
    acknowledge: `${n(count, 'warning')} acknowledged.`,
  }[kind];
  return `${head} The check ran again: ${bannerText(gate).title}.`;
}

export const countWords = (k: number, one: string, many?: string) => n(k, one, many);
