// Pure logic of Register > Jira file (design 6.6): the answer types of routes/reqjira.ts, the five levels of the tree in
// words, why a download is not possible now, the profile checks the screen shows before saving (the server checks again),
// and the list moves of the sub-task templates. Tested in tests/web/register-jira-logic.test.ts.
//
// The answer types mirror server/src/routes/reqjira.ts and server/src/reqregister/jira-file.ts, which the web app does
// not import; keep them in step.
import {
  MAX_SUBTASKS, MAX_SUBTASK_NAME, SOLUTION_LABEL, type Gate, type RegisterJiraProfile, type RegisterModeInfo, type SolutionValue,
} from '../../../../shared/reqregister.ts';

export interface LevelCounts { initiatives: number; parentEpics: number; epics: number; emptyEpics: number; featureAnchors: number; stories: number; subtasks: number }
export interface SolutionCounts { dev: number; config: number; 'business-process': number; blank: number; unknown: number }
export interface SyncedHit { type: string; count: number }
export interface JqlLine { id: string; title: string; jql: string; note?: string }
export type RefusalCode = 'no-register' | 'gate-blocked' | 'gate-unacknowledged' | 'left-out' | 'too-long' | 'validation' | 'nothing' | 'excel-too-big' | 'synced';
export interface Refusal { code: RefusalCode; message: string; ids?: string[] }
export interface IdList { count: number; ids: string[] }
export type LeftOutReason = 'excluded' | 'blank' | 'descoped' | 'no-capability' | 'not-on-map' | 'top-level' | 'no-epic';

export interface JiraFileState {
  hasRegister: boolean;
  rev: number;
  profile: RegisterJiraProfile;
  profileSaved: boolean;
  profileUpdatedAt: string | null;
  profileUpdatedByRole: string | null;
  profileStoredProblem: string | null;
  mode: RegisterModeInfo;
  defaultTeamLabel: string;
  gate: Gate;
  counts: LevelCounts;
  bySolution: SolutionCounts;
  labelCounts: { initiative: number; parentEpic: number };
  leftOut: Record<LeftOutReason, { count: number; ids: string[] }>;
  featuresLeftOut: { id: string; reason: string }[];
  /** Stories in a {noformat} block, stories that may not show word for word, and other issues that may not. */
  verbatim: { noformat: IdList; mayDiffer: IdList; otherMayDiffer: number };
  tooLong: { issueId: string; rowId: string; length: number }[];
  excelMax: number;
  syncedHits: SyncedHit[];
  jql: JqlLine[];
  validation: { ok: boolean; errorCount: number; errors: { row: number; issueId: string; code: string; message: string }[]; warnings: string[] };
  refusals: Refusal[];
  issues: number;
}

export type NodeKind = 'initiative' | 'parent-epic' | 'epic' | 'feature' | 'story' | 'subtask';
export interface JiraRowsPage { headers: string[]; rows: string[][]; kinds: NodeKind[]; total: number; offset: number; limit: number; rev: number }

export const PREVIEW_PAGE = 50;

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

export const LEFT_OUT_WORDS: Record<LeftOutReason, string> = {
  excluded: 'left out of Jira by a person',
  blank: 'the requirement is blank',
  descoped: 'under a descoped capability with no decision yet',
  'no-capability': 'no capability',
  'not-on-map': 'a capability number that is not on the map',
  'top-level': 'on a level 1 capability, so it has no epic',
  'no-epic': 'its level 2 capability is not on the map',
};

export const KIND_WORDS: Record<NodeKind, string> = {
  initiative: 'Initiative', 'parent-epic': 'Parent Epic', epic: 'Epic', feature: 'Feature anchor', story: 'Story', subtask: 'Sub-task',
};

// ---------------------------------------------------------------------------------------------------------------------
// The tree in five levels
// ---------------------------------------------------------------------------------------------------------------------

export interface LevelLine {
  id: 'initiative' | 'parent-epic' | 'epic' | 'story' | 'subtask';
  name: string;
  /** The Jira issue type the file writes, or null when the level is a label. */
  type: string | null;
  count: number;
  asLabel: boolean;
  /** One plain sentence under the count. */
  detail: string;
}

export function levelLines(s: Pick<JiraFileState, 'profile' | 'counts' | 'labelCounts'>): LevelLine[] {
  const p = s.profile;
  const c = s.counts;
  const initLabel = p.initiative.mode === 'label';
  const peLabel = p.parentEpic.mode === 'label';
  return [
    {
      id: 'initiative', name: 'Initiative', type: initLabel ? null : p.initiative.type, asLabel: initLabel,
      count: initLabel ? s.labelCounts.initiative : c.initiatives,
      detail: initLabel ? 'Written as a label on every epic and story, not as an issue.' : `"${p.initiative.name}", one issue at the top.`,
    },
    {
      id: 'parent-epic', name: 'Parent Epic', type: peLabel ? null : p.parentEpic.type, asLabel: peLabel,
      count: peLabel ? s.labelCounts.parentEpic : c.parentEpics,
      detail: peLabel ? 'Written as a label parent-epic-<number> on every epic and story; epics have no parent epic.' : 'One per level 1 capability in scope that has an epic below it.',
    },
    {
      id: 'epic', name: 'Epic', type: p.epicType, asLabel: false, count: c.epics,
      detail: `One per level 2 capability in scope${c.emptyEpics ? `; ${plural(c.emptyEpics, 'epic has', 'epics have')} no stories yet` : ''}${c.featureAnchors ? `. ${plural(c.featureAnchors, 'feature anchor')} of type ${p.featureAnchorType} sit under their epic` : ''}.`,
    },
    {
      id: 'story', name: 'Story', type: p.storyType, asLabel: false, count: c.stories,
      detail: 'One per register row that is in scope and not left out of Jira, word for word.',
    },
    {
      id: 'subtask', name: 'Sub-task', type: p.subtaskType, asLabel: false, count: c.subtasks,
      detail: "From the template of the story's Solution; none when Solution is blank.",
    },
  ];
}

/** "1 epic" or "8 epics, as a label" for the count beside a level. */
export function levelCountWords(l: LevelLine): string {
  const nouns: Record<LevelLine['id'], [string, string]> = {
    initiative: ['initiative', 'initiatives'], 'parent-epic': ['parent epic', 'parent epics'], epic: ['epic', 'epics'],
    story: ['story', 'stories'], subtask: ['sub-task', 'sub-tasks'],
  };
  const [one, many] = nouns[l.id];
  if (l.asLabel) return `${plural(l.count, 'label')}, as a label`;
  return plural(l.count, one, many);
}

export function leftOutLines(s: Pick<JiraFileState, 'leftOut'>): { reason: LeftOutReason; words: string; count: number; ids: string[] }[] {
  return (Object.keys(LEFT_OUT_WORDS) as LeftOutReason[])
    .map((reason) => ({ reason, words: LEFT_OUT_WORDS[reason], count: s.leftOut?.[reason]?.count ?? 0, ids: s.leftOut?.[reason]?.ids ?? [] }))
    .filter((x) => x.count > 0)
    .map((x) => (x.reason === 'excluded' ? { ...x, words: `${x.count === 1 ? 'row' : 'rows'} left out by a person's decision` } : x));
}

/** The word for word notes of the file, each with the rows it names (links to Rows). Empty when every row is plain. */
export function verbatimLines(s: Pick<JiraFileState, 'verbatim'>): { id: 'noformat' | 'mayDiffer' | 'other'; tone: 'blue' | 'amber'; text: string; ids: string[]; more: number }[] {
  const v = s.verbatim;
  if (!v) return [];
  const out: ReturnType<typeof verbatimLines> = [];
  if (v.noformat.count) {
    out.push({ id: 'noformat', tone: 'blue', ids: v.noformat.ids, more: v.noformat.count - v.noformat.ids.length,
      text: `${plural(v.noformat.count, 'requirement')} ${v.noformat.count === 1 ? 'holds' : 'hold'} a backslash, a line that starts like a heading, the emoticon :P or :D, or an HTML entity, so ${v.noformat.count === 1 ? 'it is' : 'they are'} written in a no-format block: Jira shows ${v.noformat.count === 1 ? 'it' : 'them'} word for word in a monospaced box.` });
  }
  if (v.mayDiffer.count) {
    out.push({ id: 'mayDiffer', tone: 'amber', ids: v.mayDiffer.ids, more: v.mayDiffer.count - v.mayDiffer.ids.length,
      text: `${plural(v.mayDiffer.count, 'row')} may not show word for word in Jira: a backslash, :P, :D or an HTML entity in the requirement (next to the word {noformat}) or in a register cell of the "From the register" list cannot be escaped there. The Register text sheet of the Excel file holds the exact text.` });
  }
  if (v.otherMayDiffer) {
    out.push({ id: 'other', tone: 'amber', ids: [], more: 0, text: `${plural(v.otherMayDiffer, 'other issue')} (a feature, capability or sub-task name with a backslash, :P, :D or an entity) may not show word for word. The Hierarchy check sheet names ${v.otherMayDiffer === 1 ? 'it' : 'them'}.` });
  }
  return out;
}

/** The preview is refused while the file is: its message (the server sends the same words). */
export function previewBlockedText(s: Pick<JiraFileState, 'refusals'>): string | undefined {
  const left = s.refusals.filter((r) => r.code !== 'synced' && r.code !== 'excel-too-big');
  if (!left.length) return undefined;
  return `The preview appears when the check passes. ${left.map((r) => r.message).join(' ')}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Downloads
// ---------------------------------------------------------------------------------------------------------------------

export const syncedTotal = (hits: SyncedHit[]) => hits.reduce((a, h) => a + h.count, 0);

export function syncedConfirmLabel(hits: SyncedHit[]): string {
  const n = syncedTotal(hits);
  return `I know these ${n} ${n === 1 ? 'issue' : 'issues'} will sync`;
}

export function syncedWarning(hits: SyncedHit[]): string {
  const n = syncedTotal(hits);
  return `This file would create ${plural(n, 'issue')} of a type you marked as synced to the roadmap tool: ${hits.map((h) => `${h.type} (${h.count})`).join(', ')}. They will appear in the roadmap tool after the import. This is a warning, not a block.`;
}

/**
 * Why Download CSV (or Download Excel) is disabled now, or undefined when it is not. The synced refusal falls away
 * once the person ticks the confirmation; the Excel cap only holds the Excel button; the others need a change
 * somewhere else first.
 */
export function downloadBlockReason(s: Pick<JiraFileState, 'refusals'> | null | undefined, syncedOk: boolean, dirty = false, format: 'csv' | 'xlsx' = 'csv'): string | undefined {
  if (!s) return 'The Jira file is still loading.';
  const left = s.refusals.filter((r) => !(r.code === 'synced' && syncedOk) && !(r.code === 'excel-too-big' && format === 'csv'));
  if (left.length) return left.map((r) => r.message).join(' ');
  if (dirty) return 'The profile has changes that are not saved. Save them (or discard them) first, so the file matches what you see.';
  return undefined;
}

export function fileNameOf(projectKey: string, format: 'csv' | 'xlsx'): string {
  return `${projectKey.toLowerCase()}-register-jira.${format}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Shared Jira mode
// ---------------------------------------------------------------------------------------------------------------------

export const SHARED_ON_SENTENCE = 'Shared Jira mode is on for this project: nothing is pushed to Jira from Document Forge. Download the CSV or Excel file instead.';
export const SHARED_OFF_SENTENCE = 'Shared Jira mode is off: the Jira stage may push to Jira and roll back directly. The register Jira file below works the same either way.';
export const SHARED_OFF_CONFIRM = 'Switching shared Jira mode off allows the direct push to Jira, the dry run, the connection test and the rollback for this project again. On a shared Jira site that syncs to a roadmap tool, a push lands in that tool at once. The team label stays on every row of the file.';

export function sharedSwitchReason(role: string | undefined, on: boolean): string | undefined {
  const r = role ?? 'unknown';
  if (on) return role === 'admin' ? undefined : `Your role is ${r}. Only an admin can switch shared Jira mode off.`;
  return role === 'admin' || role === 'author' ? undefined : `Your role is ${r}. Only an author or an admin can switch shared Jira mode on.`;
}

// ---------------------------------------------------------------------------------------------------------------------
// The profile form
// ---------------------------------------------------------------------------------------------------------------------

export const LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,254}$/;
export const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{1,9}$/;
export const MAX_TYPE_NAME = 60;

export function labelProblem(s: string): string | undefined {
  const v = s.trim();
  if (!v) return 'A label cannot be blank.';
  if (/\s/.test(v)) return 'A label has no spaces.';
  if (!LABEL_RE.test(v)) return 'A label uses only letters, digits, dots, colons, underscores and hyphens, and starts with a letter or digit.';
  return undefined;
}

/** "a, b , c" to ['a', 'b', 'c'] (blank parts dropped). */
export function splitList(s: string): string[] {
  return s.split(',').map((x) => x.trim()).filter(Boolean);
}

/** The problems the server would answer with, so the person sees them before saving. Plain sentences. */
export function profileProblems(p: RegisterJiraProfile): string[] {
  const out: string[] = [];
  const type = (v: string, what: string) => {
    const t = v.trim();
    if (!t) out.push(`${what} cannot be blank.`);
    else if (t.length > MAX_TYPE_NAME) out.push(`${what} is at most ${MAX_TYPE_NAME} characters.`);
  };
  if (!PROJECT_KEY_RE.test(p.projectKey.trim())) out.push('The Jira project key is 2 to 10 characters: an upper-case letter, then upper-case letters, digits or underscores (for example VCDP).');
  if (!p.initiative.name.trim()) out.push('The initiative name cannot be blank.');
  type(p.initiative.type, 'The Initiative type'); type(p.parentEpic.type, 'The Parent Epic type'); type(p.epicType, 'The Epic type');
  type(p.storyType, 'The Story type'); type(p.subtaskType, 'The Sub-task type'); type(p.featureAnchorType, 'The feature anchor type');
  if (p.solution.as !== 'label' && !p.solution.fieldName.trim()) out.push('The Solution field name cannot be blank when Solution is written as a field.');
  for (const v of Object.keys(SOLUTION_LABEL) as SolutionValue[]) {
    const list = p.subtasks[v];
    if (list.length > MAX_SUBTASKS) out.push(`The ${SOLUTION_LABEL[v]} sub-task list holds at most ${MAX_SUBTASKS} names.`);
    if (list.some((x) => !x.trim())) out.push(`A ${SOLUTION_LABEL[v]} sub-task name is blank.`);
    if (list.some((x) => x.trim().length > MAX_SUBTASK_NAME)) out.push(`A ${SOLUTION_LABEL[v]} sub-task name is longer than ${MAX_SUBTASK_NAME} characters.`);
  }
  for (const l of p.extraLabels) { const why = labelProblem(l); if (why) { out.push(`Extra label "${l}": ${why}`); break; } }
  // two levels with one type
  const groups: [string, string[]][] = [];
  if (p.initiative.mode === 'issue') groups.push(['Initiative', [p.initiative.type]]);
  if (p.parentEpic.mode === 'issue') groups.push(['Parent Epic', [p.parentEpic.type]]);
  groups.push(['Epic', [p.epicType]], ['Story and feature anchor', [p.storyType, p.featureAnchorType]], ['Sub-task', [p.subtaskType]]);
  const owner = new Map<string, string>();
  for (const [level, names] of groups) for (const n of names) {
    const k = n.trim().toLowerCase();
    if (!k) continue;
    const o = owner.get(k);
    if (o && o !== level) out.push(`The type "${n.trim()}" is used for two levels (${o} and ${level}). Each level needs its own issue type.`);
    owner.set(k, level);
  }
  return [...new Set(out)];
}

export function sameProfile(a: RegisterJiraProfile, b: RegisterJiraProfile): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** A deep copy, so the form edits never touch the loaded answer. */
export function copyProfile(p: RegisterJiraProfile): RegisterJiraProfile {
  return JSON.parse(JSON.stringify(p)) as RegisterJiraProfile;
}

// ---------- sub-task lists ----------

export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  if (from < 0 || from >= list.length || to < 0 || to >= list.length || from === to) return [...list];
  const out = [...list];
  const [x] = out.splice(from, 1);
  out.splice(to, 0, x);
  return out;
}

export function removeItem<T>(list: readonly T[], at: number): T[] {
  return list.filter((_, i) => i !== at);
}

/** Adds a name to a list, or says why not. */
export function addItem(list: readonly string[], name: string): { list: string[]; problem?: string } {
  const v = name.trim();
  if (!v) return { list: [...list], problem: 'Type a name first.' };
  if (v.length > MAX_SUBTASK_NAME) return { list: [...list], problem: `A sub-task name is at most ${MAX_SUBTASK_NAME} characters.` };
  if (list.length >= MAX_SUBTASKS) return { list: [...list], problem: `A list holds at most ${MAX_SUBTASKS} sub-tasks.` };
  return { list: [...list, v] };
}

export function subtaskSentence(v: SolutionValue, list: readonly string[]): string {
  return list.length ? `Each ${SOLUTION_LABEL[v]} story gets ${plural(list.length, 'sub-task')}: ${list.join(', ')}.` : `${SOLUTION_LABEL[v]} stories get no sub-tasks.`;
}

export function pageLabel(offset: number, shown: number, total: number): string {
  if (!total) return 'No rows';
  return `Rows ${(offset + 1).toLocaleString('en-GB')} to ${(offset + shown).toLocaleString('en-GB')} of ${total.toLocaleString('en-GB')}`;
}

/** The labels of a file row (every Labels column), blanks dropped. */
export function rowLabels(headers: string[], row: string[]): string[] {
  return headers.map((h, i) => (h === 'Labels' ? row[i] : '')).filter(Boolean);
}
