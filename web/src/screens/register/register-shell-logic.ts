// Pure logic of the Register screen's frame: the nine tabs, which one an address opens, and the default.
// Tested in tests/web/register-shell-logic.test.ts.

export type RegisterTabId = 'setup' | 'rows' | 'check' | 'features' | 'flows' | 'plan' | 'jira' | 'forms' | 'baseline';

export interface RegisterTabDef { id: RegisterTabId; label: string; testId: string; countKey?: string }

/** In the order of the work (design.md sections 1 and 13.0). The wave 2 tabs (Flows, Plan, Baseline) carry no count. */
export const REGISTER_TABS: readonly RegisterTabDef[] = [
  { id: 'setup', label: 'Set up', testId: 'register-setup' },
  { id: 'rows', label: 'Rows', testId: 'register-rows', countKey: 'rows' },
  { id: 'check', label: 'Check', testId: 'register-check' }, // the summary carries no finding count; the Check tab shows its own
  { id: 'features', label: 'Features', testId: 'register-features', countKey: 'features' },
  { id: 'flows', label: 'Flows', testId: 'register-flows' },
  { id: 'plan', label: 'Plan', testId: 'register-plan' },
  { id: 'jira', label: 'Jira file', testId: 'register-jira' },
  { id: 'forms', label: 'Feature forms', testId: 'register-forms', countKey: 'features' },
  { id: 'baseline', label: 'Baseline', testId: 'register-baseline' },
];

export const REGISTER_LEDE = 'A requirements register is a reviewed spreadsheet in which each row is one requirement. This lane takes its rows to a Jira file and to feature forms word for word. Nothing here is drafted by a model.';

/**
 * What the Register page says when the project has no register: 'intake' (go to Intake and import one) unless the
 * server said a register cannot be imported here (canImport false: the project already has documents or generated
 * items), then 'own-project' with the server's reason. A summary without the field (offline preview, an older server,
 * no answer) reads as 'intake'.
 */
export function emptyRegisterState(summary: { canImport?: unknown; whyNot?: unknown; [more: string]: unknown } | undefined): { kind: 'intake' } | { kind: 'own-project'; why: string } {
  if (summary?.canImport !== false) return { kind: 'intake' };
  const why = typeof summary.whyNot === 'string' && summary.whyNot.trim() ? summary.whyNot : OWN_PROJECT_FALLBACK;
  return { kind: 'own-project', why };
}
export const OWN_PROJECT_FALLBACK = 'This project already has documents or generated items. A register needs a project of its own: make a new project and import it there.';

/**
 * What the source pane says on a register project that has no primary document: the register workbook's file name and
 * where rows are cited. Undefined for any other project (the pane keeps its usual words).
 */
export function registerSourceLines(summary: { exists?: boolean; pendingImport?: boolean; mode?: { register?: boolean }; fileName?: unknown } | undefined): { title: string; line: string } | undefined {
  if (!summary || !(summary.exists || summary.pendingImport || summary.mode?.register)) return undefined;
  const name = typeof summary.fileName === 'string' && summary.fileName.trim() ? summary.fileName : 'Requirements register';
  return { title: name, line: REGISTER_SOURCE_LINE };
}
export const REGISTER_SOURCE_LINE = 'Rows are cited by sheet and row number on Register > Rows.';

export function isRegisterTab(s: unknown): s is RegisterTabId {
  return typeof s === 'string' && REGISTER_TABS.some((t) => t.id === s);
}

/** The tab a person lands on with no tab in the address: Set up while an import waits or there are no rows, else Rows. */
export function defaultRegisterTab(summary: { pendingImport?: boolean; counts?: Record<string, number | undefined> } | undefined): RegisterTabId {
  if (!summary) return 'setup';
  const rows = summary.counts?.rows ?? 0;
  return summary.pendingImport || !(rows > 0) ? 'setup' : 'rows';
}

/** The tab to show for the `:sub` part of the address. An unknown or missing tab gives the default. */
export function tabFromRoute(sub: string | undefined, summary: Parameters<typeof defaultRegisterTab>[0]): RegisterTabId {
  return isRegisterTab(sub) ? sub : defaultRegisterTab(summary);
}

/** The tab a key press moves to, or undefined when the key does not move between tabs. */
export function tabAfterKey(current: RegisterTabId, key: string): RegisterTabId | undefined {
  const i = REGISTER_TABS.findIndex((t) => t.id === current);
  const n = REGISTER_TABS.length;
  if (key === 'Home') return REGISTER_TABS[0].id;
  if (key === 'End') return REGISTER_TABS[n - 1].id;
  if (key === 'ArrowRight') return REGISTER_TABS[(i + 1 + n) % n].id;
  if (key === 'ArrowLeft') return REGISTER_TABS[(i - 1 + n) % n].id;
  return undefined;
}

/** The count shown on a tab, or undefined when the summary does not have it (never 0 standing in for unknown). */
export function tabCount(tab: RegisterTabDef, counts: Record<string, number | undefined> | undefined): number | undefined {
  if (!tab.countKey || !counts) return undefined;
  const v = counts[tab.countKey];
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

export const registerHref = (projectKey: string, tab: RegisterTabId) => `#/p/${encodeURIComponent(projectKey)}/register/${tab}`;
export const registerPath = (projectKey: string, tab: RegisterTabId) => `/p/${encodeURIComponent(projectKey)}/register/${tab}`;

/** The stages that ask a model (server/src/pipeline/engine.ts STAGE_DEFS). A register project has them switched off. */
export const MODEL_STAGES: readonly string[] = ['understand', 'quality', 'design', 'backlog', 'tests', 'documents'];
export const isModelStage = (screen: string | undefined) => !!screen && MODEL_STAGES.includes(screen);
