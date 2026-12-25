// Pure helpers behind Register > Features (FeaturesTab.tsx): the counts in words, paging, the row picker, the words
// for size, wave, owner and sign-off, and which features a feature may merge with. The rules themselves (which rows
// may be in a feature, the anchors, the proposals) live in shared/reqregister-group.ts; the server checks them again.
// Tested in tests/web/register-features-logic.test.ts.
import { isPersonName } from '../../../../shared/person-name.ts';
import { MAX_OWNER, MAX_WAVE, type FeatureCounts, type FeatureRowInfo } from '../../../../shared/reqregister-group.ts';
import {
  SIGNOFF_LABEL, compareCapability, isUnder, type FeatureProposal, type RegisterFeature, type SignoffState, type Size,
} from '../../../../shared/reqregister.ts';

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const an = (word: string) => `${/^[aeiou]/i.test(word) ? 'an' : 'a'} ${word}`;

export const PROPOSALS_PER_PAGE = 8;
export const FEATURES_PER_PAGE = 25;
export const PICKER_PER_PAGE = 20;
/** Rows shown inside one card or panel before "Show all". */
export const ROWS_SHOWN = 10;

/** The sentence under the three counts. */
export function countsSentence(c: FeatureCounts): string {
  if (!c.dev) return 'There are no Dev rows in this register yet. Only rows whose Solution is Dev go in a feature; set Solution on the Rows tab.';
  const parts = [`${plural(c.dev, 'Dev row')} in this register: ${c.inFeature} in a feature and ${c.notInFeature} not in one.`];
  if (c.notGroupable) parts.push(`${plural(c.notGroupable, 'of those rows has', 'of those rows have')} no capability in scope at level 2 or deeper, so ${c.notGroupable === 1 ? 'it cannot' : 'they cannot'} be grouped until ${c.notGroupable === 1 ? 'it is' : 'they are'} moved or decided on the Rows tab.`);
  if (c.linkedWithProblem) parts.push(`${plural(c.linkedWithProblem, 'row in a feature is', 'rows in features are')} no longer a Dev row in scope; open the feature to see which.`);
  return parts.join(' ');
}

export interface Paged<T> { items: T[]; page: number; pages: number; first: number; last: number; total: number }

/** One page of a list (pages counted from 0; a page past the end shows the last one). */
export function pageOf<T>(list: readonly T[], page: number, size: number): Paged<T> {
  const pages = Math.max(1, Math.ceil(list.length / size));
  const p = Math.min(Math.max(0, Math.floor(page) || 0), pages - 1);
  const items = list.slice(p * size, p * size + size);
  return { items, page: p, pages, first: list.length ? p * size + 1 : 0, last: p * size + items.length, total: list.length };
}

export function pageText(p: Paged<unknown>, noun: string, many = `${noun}s`): string {
  if (!p.total) return `No ${many}.`;
  return p.pages === 1 ? `${plural(p.total, noun, many)}.` : `${p.first} to ${p.last} of ${p.total} ${many}, page ${p.page + 1} of ${p.pages}.`;
}

/** The proposals not hidden with "Not a feature" in this visit. */
export function visibleProposals(list: readonly FeatureProposal[], hidden: ReadonlySet<string>): FeatureProposal[] {
  return list.filter((p) => !hidden.has(p.key));
}

/** "3.1.1 Electronic claim receipt", or the number alone when the title is not known. */
export function capabilityText(n: string | null | undefined, titles: Readonly<Record<string, string>>): string {
  if (!n) return 'No capability';
  return titles[n] ? `${n} ${titles[n]}` : n;
}

export function sizeWord(s: Size | string): string { return s ? s : 'Not sized yet'; }
export function waveWord(w: number | null | undefined): string { return w === null || w === undefined ? 'No wave yet' : `Wave ${w}`; }
export function ownerWord(o: string): string { return o.trim() ? o : 'No owner yet'; }
export function signoffWord(s: SignoffState): string { return SIGNOFF_LABEL[s] ?? s; }

/** Who recorded the sign-off state, by role, and when. */
export function signoffSetText(f: Pick<RegisterFeature, 'signoffSetByRole' | 'signoffSetAt'>, locale?: string): string {
  if (!f.signoffSetByRole || !f.signoffSetAt) return 'No state has been recorded yet.';
  const d = new Date(f.signoffSetAt);
  const when = Number.isNaN(d.getTime()) ? f.signoffSetAt : d.toLocaleDateString(locale ?? 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  return `Recorded by ${an(f.signoffSetByRole)} on ${when}.`;
}

/** A typed wave: empty is no wave; otherwise a whole number from 0 to MAX_WAVE. */
export function parseWave(text: string): { value: number | null } | { error: string } {
  const t = text.trim();
  if (!t) return { value: null };
  if (!/^\d+$/.test(t)) return { error: 'A wave is a whole number, such as 1 or 2, or empty.' };
  const n = Number(t);
  if (n > MAX_WAVE) return { error: `A wave is at most ${MAX_WAVE}.` };
  return { value: n };
}

/** Why a typed owner would be refused, or undefined. */
export function ownerProblem(text: string): string | undefined {
  const t = text.trim();
  if (t.length > MAX_OWNER) return `The owner is at most ${MAX_OWNER} characters.`;
  if (t && isPersonName(t)) return "This reads like a person's name. Put a role or a team, for example \"Claims product owner\".";
  return undefined;
}

/** The address of a row on the Rows tab. */
export function rowHref(projectKey: string, rowId: string): string {
  return `#/p/${encodeURIComponent(projectKey)}/register/rows/${encodeURIComponent(rowId)}`;
}

/**
 * The rows the "Add rows" picker offers for a feature: Dev rows in scope with no feature, at or under the feature's
 * anchor, matching the search (row id or words of the requirement), in sheet order.
 */
export function candidateRows(rows: Readonly<Record<string, FeatureRowInfo>>, anchor: string, q: string): FeatureRowInfo[] {
  const t = q.trim().toLowerCase();
  return Object.values(rows)
    .filter((r) => !r.featureId && !r.problem && r.capability && isUnder(r.capability, anchor))
    .filter((r) => !t || r.id.toLowerCase().includes(t) || r.text.toLowerCase().includes(t))
    .sort((a, b) => a.ord - b.ord);
}

/** Features matching a search on id, name, anchor or owner. */
export function filterFeatures(list: readonly RegisterFeature[], q: string): RegisterFeature[] {
  const t = q.trim().toLowerCase();
  if (!t) return [...list];
  return list.filter((f) => `${f.id}\n${f.name}\n${f.anchor}\n${f.ownerRole}`.toLowerCase().includes(t));
}

export interface MergeChoice { feature: RegisterFeature; problem?: string }

/**
 * The other features a feature may merge with when `keep` says which id stays: 'this' keeps `current`, 'other' keeps
 * the chosen one. A choice is refused when a moving row would sit outside the kept feature's anchor.
 */
export function mergeChoices(current: RegisterFeature, all: readonly RegisterFeature[], rows: Readonly<Record<string, FeatureRowInfo>>, keep: 'this' | 'other'): MergeChoice[] {
  return all.filter((f) => f.id !== current.id).sort((a, b) => compareCapability(a.anchor, b.anchor) || a.seq - b.seq).map((f) => {
    const [kept, moving] = keep === 'this' ? [current, f] : [f, current];
    const out = moving.rowIds.find((id) => { const c = rows[id]?.capability; return !c || !isUnder(c, kept.anchor); });
    return out ? { feature: f, problem: `${out} sits outside ${kept.id}'s anchor ${kept.anchor}.` } : { feature: f };
  });
}

/** The deepest capability number common to some rows (for the split preview; the server decides). */
export function commonNumber(caps: readonly (string | null)[]): string | undefined {
  const list = caps.filter((c): c is string => !!c);
  if (!list.length || list.length !== caps.length) return undefined;
  let common = list[0].split('.');
  for (const c of list.slice(1)) {
    const p = c.split('.');
    let i = 0;
    while (i < common.length && i < p.length && common[i] === p[i]) i++;
    common = common.slice(0, i);
  }
  return common.length >= 2 ? common.join('.') : undefined;
}

/** A row's first characters with a mark when it goes on. */
export function rowLine(r: Pick<FeatureRowInfo, 'text' | 'more'>): string {
  const t = r.text || '(The requirement cell is blank.)';
  return r.more ? `${t}...` : t;
}
