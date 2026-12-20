// Pure helpers behind "Watch it split" (SplitView.tsx; contract in shared/split.ts): crumbs under a set of level
// names, the light words that read without colour, the live previews of a split and a merge, the checks before
// saving, the move targets, the requirement search and the toast wording. No React, no fetches.
import type { LevelNames } from '@shared/types.ts';
import type { Light, NamingPreset, SplitStory, SplitView } from '@shared/split.ts';

export const PRESET_OPTIONS: { value: NamingPreset; label: string }[] = [
  { value: 'standard', label: 'Standard names' },
  { value: 'epic-as-feature', label: 'Epic as feature' },
  { value: 'project', label: "This project's names" },
];

const KEYS = ['l0', 'l1', 'l2', 'l3', 'l4'] as const;
export const levelWord = (names: LevelNames, level: number): string => names[KEYS[Math.max(0, Math.min(4, level))]];

/** "Epic: Y", "Feature: Z", "Story: W" from the top down, under the given names. */
export function crumbOf(s: Pick<SplitStory, 'title' | 'parent' | 'grandparent'>, names: LevelNames): string[] {
  const out: string[] = [];
  if (s.grandparent) out.push(`${levelWord(names, s.grandparent.level)}: ${s.grandparent.title}`);
  if (s.parent) out.push(`${levelWord(names, s.parent.level)}: ${s.parent.title}`);
  out.push(`${levelWord(names, 3)}: ${s.title}`);
  return out;
}
export const CRUMB_SEP = ' › ';

/** A mark that says the same as the colour, for people who cannot tell the colours apart. */
export const LIGHT_MARK: Record<Light, string> = { green: '✓', amber: '!', red: '✕', grey: '–' };
export const LIGHT_WORD: Record<Light, string> = { green: 'ready', amber: 'needs a look', red: 'not ready', grey: 'not checked' };
export const LIGHT_NAME: Record<SplitStory['lights'][number]['key'], string> = {
  estimate: 'Estimate', acceptance: 'Acceptance criteria', invest: 'INVEST', questions: 'Questions', tests: 'Tests',
};

/** "3 of 5 lights green". */
export function readiness(s: Pick<SplitStory, 'lights'>): string {
  const g = s.lights.filter((l) => l.light === 'green').length;
  return `${g} of ${s.lights.length} lights green`;
}

export const criterionText = (a: { given: string; when: string; then: string }): string =>
  `Given ${a.given.trim()}, when ${a.when.trim()}, then ${a.then.trim()}`;

// ---------- split ----------
export interface CardPreview { id: string; title: string; acceptance: { given: string; when: string; then: string }[]; note: string }

/** The two cards a split would leave: the story with what stays, and the new one with what moves. */
export function splitPreview(s: SplitStory, move: ReadonlySet<number>, title: string, storyWord = 'story'): [CardPreview, CardPreview] {
  const stays = s.acceptance.filter((_, i) => !move.has(i));
  const goes = s.acceptance.filter((_, i) => move.has(i));
  return [
    { id: s.id, title: s.title, acceptance: stays, note: s.points ? `Keeps its estimate of ${s.points} points: re-estimate after the split.` : 'Not estimated yet.' },
    { id: 'New', title: title.trim() || `New ${storyWord}`, acceptance: goes, note: `Not estimated yet. Same parent, requirements and components as ${s.id}.` },
  ];
}

/** Why a split cannot be saved yet, or undefined when it can. */
export function splitProblem(s: SplitStory, move: ReadonlySet<number>, title: string): string | undefined {
  if (s.acceptance.length < 2) return `${s.id} has only one acceptance criterion, so there is nothing to split.`;
  if (!move.size) return 'Tick at least one acceptance criterion to move.';
  if (move.size >= s.acceptance.length) return `Leave at least one acceptance criterion on ${s.id}.`;
  if (!title.trim()) return 'Give the new story a title.';
  return undefined;
}

// ---------- merge ----------
/** The card a merge would leave: the kept story with the other's criteria and requirements added. */
export function mergePreview(keep: SplitStory, absorb: SplitStory, title?: string): CardPreview & { alsoServes: string[]; tests: number } {
  return {
    id: keep.id, title: title?.trim() || keep.title, acceptance: [...keep.acceptance, ...absorb.acceptance],
    alsoServes: [...new Set([...keep.alsoServes, ...absorb.alsoServes])].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })),
    tests: keep.tests + absorb.tests,
    note: `${absorb.id} is removed and its requirements, components and tests move to ${keep.id}. ${keep.points ? `The estimate stays at ${keep.points} points: re-estimate after the merge.` : 'Not estimated yet.'}`,
  };
}
export function mergeProblem(keep: SplitStory | undefined, absorb: SplitStory | undefined): string | undefined {
  if (!keep || !absorb) return 'Choose two stories.';
  if (keep.id === absorb.id) return 'Choose two different stories.';
  return undefined;
}

// ---------- move ----------
/** Where a story can go: every parent but the one it is under, as "FEA-02 · Load and acknowledge (in Eligibility intake)". */
export function moveTargets(view: Pick<SplitView, 'parents'>, s: Pick<SplitStory, 'parent'>, names?: LevelNames): { id: string; label: string }[] {
  // the level word goes in front when the backlog mixes levels ("Epic: EPC-01 · ...")
  const mixed = new Set(view.parents.map((p) => p.level)).size > 1;
  return view.parents.filter((p) => p.id !== s.parent?.id)
    .map((p) => ({ id: p.id, label: `${mixed && names ? `${levelWord(names, p.level)}: ` : ''}${p.id} · ${p.title}${p.parentTitle ? ` (in ${p.parentTitle})` : ''}` }));
}

// ---------- the requirement picker ----------
export interface ReqOption { id: string; statement: string }
/** Requirements matching every word typed (in the id or the statement), best first: an id match before a word match. */
export function filterRequirements<T extends ReqOption>(reqs: T[], query: string, limit = 8): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return reqs.slice(0, limit);
  const hit = reqs.filter((r) => { const hay = `${r.id} ${r.statement}`.toLowerCase(); return words.every((w) => hay.includes(w)); });
  const q = query.trim().toLowerCase();
  return hit.sort((a, b) => Number(!a.id.toLowerCase().startsWith(q)) - Number(!b.id.toLowerCase().startsWith(q))).slice(0, limit);
}

// ---------- what the screen says after a change ----------
export function splitToast(r: { kept: string; created: string; testsToCheck: string[] }): string {
  const tests = r.testsToCheck.length
    ? ` ${r.testsToCheck.length === 1 ? `Test ${r.testsToCheck[0]} still checks` : `Tests ${r.testsToCheck.slice(0, 4).join(', ')}${r.testsToCheck.length > 4 ? ` and ${r.testsToCheck.length - 4} more` : ''} still check`} ${r.kept}: relink any that test the moved criteria.`
    : '';
  return `Split ${r.kept}: ${r.created} now holds the criteria you moved.${tests}`;
}
export const splitUndoToast = (r: { kept: string; created: string }) => `Merged ${r.created} back into ${r.kept}. ${r.created} is listed under Removed items.`;
export const mergeToast = (r: { kept: string; retired: string }) =>
  `Merged ${r.retired} into ${r.kept}. There is no undo here: ${r.retired} can be restored from Removed items, but its links stay with ${r.kept}.`;
export const moveToast = (id: string, to: string) => `Moved ${id} under ${to}.`;

/** Whether two sets of names are the same, ignoring case and spaces at the ends. */
export function sameNames(a: LevelNames, b: LevelNames): boolean {
  return KEYS.every((k) => a[k].trim().toLowerCase() === b[k].trim().toLowerCase());
}
