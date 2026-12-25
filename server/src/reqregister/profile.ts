// The Jira hierarchy profile of a register project (design 6.2): which issue types the file uses, whether Initiative and
// Parent Epic are real levels or labels, how Solution is written, the sub-task templates per Solution, the issue types
// marked as synced to the roadmap tool and extra labels. Until a person saves one, the default from
// shared/reqregister.ts defaultProfile is used; it is computed in code and never stored by a read.
//
// A saved profile is checked with zod before it is stored, and the stored one is checked again when it is read (an
// older or hand-edited value falls back to the default and says so).
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import {
  MAX_SUBTASKS, MAX_SUBTASK_NAME, SOLUTION_VALUES, defaultProfile, type RegisterJiraProfile, type SolutionValue,
} from '../../../shared/reqregister.ts';
import { hasTable } from './store.ts';

/** A Jira label as the file writes it: letters, digits, dot, colon, underscore and hyphen, starting with a letter or digit. */
export const LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,254}$/;
/** A Jira project key: an upper-case letter, then upper-case letters, digits or underscores (2 to 10 characters). */
export const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{1,9}$/;
export const MAX_TYPE_NAME = 60;
export const MAX_EXTRA_LABELS = 10;
export const MAX_SYNCED_TYPES = 20;
export const MAX_INITIATIVE_NAME = 200;

/** Column headers the file already uses: the Solution field column cannot take one of these names. */
export const FIXED_HEADERS = ['Issue ID', 'Issue Type', 'Summary', 'Description', 'Parent', 'Labels', 'Register ID', 'Epic Name', 'Epic Link', 'Parent (sub-tasks only)'];

const noBreaks = (s: string) => !/[\r\n\t]/.test(s);
const oneLine = (max: number, what: string) => z.string()
  .transform((s) => s.trim())
  .pipe(z.string().min(1, `${what} cannot be blank.`).max(max, `${what} is at most ${max} characters.`)
    .refine(noBreaks, `${what} must be on one line.`));

const TypeName = (what: string) => oneLine(MAX_TYPE_NAME, what);
const Label = z.string().trim().regex(LABEL_RE, 'A label has no spaces and uses only letters, digits, dots, colons, underscores and hyphens, starting with a letter or digit.');
const SubtaskName = oneLine(MAX_SUBTASK_NAME, 'A sub-task name');
const SubtaskList = z.array(SubtaskName).max(MAX_SUBTASKS, `A sub-task list holds at most ${MAX_SUBTASKS} names.`);

export const ProfileSchema = z.object({
  projectKey: z.string().trim().regex(PROJECT_KEY_RE, 'The Jira project key is 2 to 10 characters: an upper-case letter, then upper-case letters, digits or underscores (for example VCDP).'),
  initiative: z.object({ name: oneLine(MAX_INITIATIVE_NAME, 'The initiative name'), mode: z.enum(['issue', 'label']), type: TypeName('The Initiative type') }).strict(),
  parentEpic: z.object({ mode: z.enum(['issue', 'label']), type: TypeName('The Parent Epic type') }).strict(),
  epicType: TypeName('The Epic type'),
  storyType: TypeName('The Story type'),
  subtaskType: TypeName('The Sub-task type'),
  featureAnchorType: TypeName('The feature anchor type'),
  emptyEpics: z.boolean(),
  solution: z.object({
    as: z.enum(['label', 'field', 'both']),
    fieldName: oneLine(60, 'The Solution field name').refine((s) => !FIXED_HEADERS.some((h) => h.toLowerCase() === s.toLowerCase()), 'The Solution field name cannot be the name of another column of the file.'),
  }).strict(),
  capabilityLabel: z.boolean(),
  subtasks: z.object({ dev: SubtaskList, config: SubtaskList, 'business-process': SubtaskList }).strict(),
  syncedTypes: z.array(TypeName('A synced type')).max(MAX_SYNCED_TYPES, `At most ${MAX_SYNCED_TYPES} synced types.`),
  extraLabels: z.array(Label).max(MAX_EXTRA_LABELS, `At most ${MAX_EXTRA_LABELS} extra labels.`),
}).strict().superRefine((p, ctx) => {
  // Two levels cannot share an issue type, or Jira (and validateRows) cannot tell them apart. A story and a feature
  // anchor are on the same level, so they may.
  const groups: [string, string[]][] = [];
  if (p.initiative.mode === 'issue') groups.push(['Initiative', [p.initiative.type]]);
  if (p.parentEpic.mode === 'issue') groups.push(['Parent Epic', [p.parentEpic.type]]);
  groups.push(['Epic', [p.epicType]], ['Story and feature anchor', [p.storyType, p.featureAnchorType]], ['Sub-task', [p.subtaskType]]);
  const owner = new Map<string, string>();
  for (const [level, names] of groups) {
    for (const n of names) {
      const k = n.trim().toLowerCase();
      const o = owner.get(k);
      if (o && o !== level) ctx.addIssue({ code: 'custom', message: `The type "${n}" is used for two levels (${o} and ${level}). Each level needs its own issue type.` });
      owner.set(k, level);
    }
  }
});

/** The profile in force and where it comes from. */
export interface LoadedProfile {
  profile: RegisterJiraProfile;
  /** True when a person saved this profile; false while the default is used. */
  saved: boolean;
  updatedAt: string | null;
  updatedByRole: string | null;
  /** A stored profile that no longer passes the checks: the default is used and this says why. */
  storedProblem: string | null;
}

/** The plain problems of a profile, or [] when it passes. */
export function profileProblems(input: unknown): string[] {
  const r = ProfileSchema.safeParse(input);
  if (r.success) return [];
  return [...new Set(r.error.issues.map((i) => i.message))];
}

/** Parses a profile a person sends. Returns the cleaned profile or the problems in plain words. */
export function parseProfile(input: unknown): { ok: true; profile: RegisterJiraProfile } | { ok: false; problems: string[] } {
  const r = ProfileSchema.safeParse(input);
  if (!r.success) return { ok: false, problems: [...new Set(r.error.issues.map((i) => i.message))] };
  const p = r.data as RegisterJiraProfile;
  // labels and synced types once each, in the order typed
  p.extraLabels = [...new Set(p.extraLabels)];
  p.syncedTypes = p.syncedTypes.filter((t, i, a) => a.findIndex((x) => x.toLowerCase() === t.toLowerCase()) === i);
  return { ok: true, profile: p };
}

/** The saved profile of a project, or the default. Writes nothing. */
export function loadProfile(db: DatabaseSync, projectId: string, projectKey: string, projectName: string): LoadedProfile {
  const def = defaultProfile(projectKey, projectName);
  if (!hasTable(db, 'reqreg_profile')) return { profile: def, saved: false, updatedAt: null, updatedByRole: null, storedProblem: null };
  const row = db.prepare('select profile, updated_at, updated_by_role from reqreg_profile where project_id = ?').get(projectId) as
    { profile: string; updated_at: string; updated_by_role: string } | undefined;
  if (!row) return { profile: def, saved: false, updatedAt: null, updatedByRole: null, storedProblem: null };
  let stored: unknown;
  try { stored = JSON.parse(row.profile); } catch { stored = null; }
  const parsed = parseProfile(stored);
  if (!parsed.ok) {
    return { profile: def, saved: false, updatedAt: row.updated_at, updatedByRole: row.updated_by_role, storedProblem: `The saved profile no longer passes the checks (${parsed.problems[0]}), so the default is used until someone saves it again.` };
  }
  return { profile: parsed.profile, saved: true, updatedAt: row.updated_at, updatedByRole: row.updated_by_role, storedProblem: null };
}

/** Stores a checked profile. The caller runs it in a transaction, bumps the revision and audits. */
export function saveProfile(db: DatabaseSync, projectId: string, profile: RegisterJiraProfile, role: string, at = new Date().toISOString()): void {
  db.prepare(`insert into reqreg_profile (project_id, profile, updated_at, updated_by_role) values (?,?,?,?)
    on conflict(project_id) do update set profile = excluded.profile, updated_at = excluded.updated_at, updated_by_role = excluded.updated_by_role`)
    .run(projectId, JSON.stringify(profile), at, role);
}

/** Removes the saved profile, so the default is used again. */
export function resetProfile(db: DatabaseSync, projectId: string): boolean {
  if (!hasTable(db, 'reqreg_profile')) return false;
  return Number(db.prepare('delete from reqreg_profile where project_id = ?').run(projectId).changes) > 0;
}

/** The names of the top-level fields that differ between two profiles (for the audit trail: names only, never values). */
export function changedFields(a: RegisterJiraProfile, b: RegisterJiraProfile): string[] {
  const out: string[] = [];
  for (const k of Object.keys(b) as (keyof RegisterJiraProfile)[]) {
    if (k === 'subtasks') {
      for (const s of SOLUTION_VALUES) if (JSON.stringify(a.subtasks[s]) !== JSON.stringify(b.subtasks[s])) out.push(`subtasks.${s}`);
    } else if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) out.push(k);
  }
  return out;
}

/** The level of each part of the tree, from the profile. Labels have no level. */
export interface LevelPlan {
  initiative: number | null;
  parentEpic: number | null;
  epic: 1;
  story: 0;
  subtask: -1;
}

/**
 * Jira hierarchy levels as the file uses them: epic 1, story and feature anchor 0, sub-task -1, and above the epic the
 * levels that are written as issues, counted upwards. With Parent Epic as a label and Initiative as an issue, the
 * Initiative is level 2 and epics sit straight under it (design 6.2: levels shift down when a level is a label).
 */
export function levelPlan(p: RegisterJiraProfile): LevelPlan {
  let next = 2;
  const parentEpic = p.parentEpic.mode === 'issue' ? next++ : null;
  const initiative = p.initiative.mode === 'issue' ? next++ : null;
  return { initiative, parentEpic, epic: 1, story: 0, subtask: -1 };
}

/** The type name to level map handed to validateRows: only the types the file writes. */
export function typeLevels(p: RegisterJiraProfile): Record<string, number> {
  const lv = levelPlan(p);
  const out: Record<string, number> = {};
  const set = (name: string, l: number) => { out[name.trim().toLowerCase()] = l; };
  set(p.subtaskType, -1);
  set(p.storyType, 0);
  set(p.featureAnchorType, 0);
  set(p.epicType, 1);
  if (lv.parentEpic !== null) set(p.parentEpic.type, lv.parentEpic);
  if (lv.initiative !== null) set(p.initiative.type, lv.initiative);
  return out;
}

/** The sub-task names for a Solution value: none for blank or a value that is not one of the three. */
export function subtasksFor(p: RegisterJiraProfile, solution: SolutionValue | null | undefined): string[] {
  return solution ? p.subtasks[solution] ?? [] : [];
}
