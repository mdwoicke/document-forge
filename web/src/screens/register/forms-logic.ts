// Pure helpers behind Register > Feature forms: where the outline comes from in words, what each heading gets, pages of
// the feature list and of a long preview, the sign-off state in words, who may do what, and the template file check.
// The form itself is built on the server (server/src/reqregister/form-model.ts); the screen only renders it.
import { OUTLINE_ASSUMED_NOTE, SIGNOFF_LABEL, SIGNOFF_STATES, type SignoffState } from '../../../../shared/reqregister.ts';
import type { FormBlockId, FormsFeature, FormsList, OutlineSlot } from '../../../../server/src/reqregister/form-types.ts';

export type { FeatureForm, FormBlock, FormSection, FormsFeature, FormsList, OutlineSlot } from '../../../../server/src/reqregister/form-types.ts';

type Role = 'admin' | 'author' | 'reviewer' | 'viewer' | string | undefined;

export const FEATURES_PAGE = 25;
export const PREVIEW_ROWS_PAGE = 50;
export const MAX_TEMPLATE_MB = 20;

/** What each block is, in words (the same words as BLOCK_LABEL on the server). */
export const BLOCK_WORDS: Record<FormBlockId, string> = {
  summary: 'Feature summary', requirements: 'Requirements, word for word', process: 'Future-state process and flows',
  new: 'What is new against the current system', assumptions: 'Assumptions and open questions', size: 'T-shirt size',
  jira: 'Jira keys and the feature label', signoff: 'Sign-off table',
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "21 December 2026", read in UTC so every computer says the same. */
export function dayText(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

export function aRole(role: string | null | undefined): string {
  const r = role || 'person';
  return /^[aeiou]/i.test(r) ? `an ${r}` : `a ${r}`;
}

/** Where the outline comes from, in one sentence. */
export function outlineSourceText(o: FormsList['outline']): string {
  if (o.assumed || o.source === 'default') return `${OUTLINE_ASSUMED_NOTE} Until then the built-in outline below is used, and every form says so under its title.`;
  const when = o.uploadedAt ? ` on ${dayText(o.uploadedAt)}` : '';
  const who = o.uploadedByRole ? ` by ${aRole(o.uploadedByRole)}` : '';
  return `The outline comes from the team's template ${o.fileName ?? ''}, uploaded${who}${when}. Its headings are used in its order and wording.`;
}

/** What a heading of the outline gets on the form. */
export function slotText(s: OutlineSlot): string {
  if (s.kind === 'added') return "Not in the team's template: Document Forge adds the parts below here, so nothing is left out.";
  if (s.kind === 'unmatched' || !s.block) return 'To be completed by the team. No part of the form matches this heading, so Document Forge leaves it for the team.';
  return `Filled by Document Forge: ${BLOCK_WORDS[s.block]}.`;
}

/** Counts for the line above the outline. */
export function slotCounts(slots: OutlineSlot[]): { filled: number; team: number; added: number } {
  const added = slots.findIndex((s) => s.kind === 'added');
  return {
    filled: slots.filter((s, i) => s.kind === 'block' && (added < 0 || i < added)).length,
    team: slots.filter((s) => s.kind === 'unmatched').length,
    added: added < 0 ? 0 : slots.length - added - 1,
  };
}

export function sizeText(size: string): string {
  return size ? size : 'Not sized yet';
}

/** The recorded sign-off state as a word, with who set it (a role) and when. */
export function signoffText(f: Pick<FormsFeature, 'signoff' | 'signoffSetByRole' | 'signoffSetAt'>): { word: string; by: string } {
  const word = SIGNOFF_LABEL[f.signoff as SignoffState] ?? f.signoff;
  const by = f.signoffSetAt ? `Set by ${aRole(f.signoffSetByRole)} on ${dayText(f.signoffSetAt)}` : 'No one has set a state yet';
  return { word, by };
}

export const SIGNOFF_OPTIONS = SIGNOFF_STATES.map((s) => ({ value: s, label: SIGNOFF_LABEL[s] }));

/** A page of a list, the page number kept in range. */
export function pageOf<T>(items: readonly T[], page: number, size: number): { items: T[]; page: number; pages: number; from: number; to: number } {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const p = Math.min(Math.max(0, page), pages - 1);
  const from = p * size;
  const slice = items.slice(from, from + size);
  return { items: slice, page: p, pages, from: items.length ? from + 1 : 0, to: from + slice.length };
}

export const canWriteTemplate = (r: Role) => r === 'admin' || r === 'author';
export const templateWhyNot = (r: Role) => `Your role is ${r ?? 'unknown'}. Only an author or an admin can upload or remove the feature form template.`;
export const canSetSignoff = (r: Role) => r === 'admin' || r === 'author' || r === 'reviewer';
export const signoffWhyNot = (r: Role) => `Your role is ${r ?? 'unknown'}. Only a reviewer, author or admin can record a sign-off state.`;

/** Why a chosen file cannot be the template, or undefined. */
export function templateFileProblem(name: string, bytes: number): string | undefined {
  if (!/\.docx$/i.test(name.trim())) return 'A feature form template must be a Word document (.docx). Nothing was sent.';
  if (bytes > MAX_TEMPLATE_MB * 1024 * 1024) return `The template is larger than the ${MAX_TEMPLATE_MB} MB limit. Nothing was sent.`;
  return undefined;
}

/** The line that explains the zip, or why it cannot be made. */
export function zipText(list: Pick<FormsList, 'features' | 'zipLimit'>): { ok: boolean; text: string } {
  const n = list.features.length;
  if (!n) return { ok: false, text: 'There are no forms to put in a zip yet.' };
  if (n > list.zipLimit) return { ok: false, text: `This register has ${n} features and one zip holds at most ${list.zipLimit} forms. Download the forms one by one.` };
  return { ok: true, text: `One zip with all ${n} ${n === 1 ? 'form' : 'forms'} (at most ${list.zipLimit} per zip).` };
}

/** The open items count in words, honest when the check could not be read. */
export function openItemsText(n: number | null): string {
  if (n === null) return 'Not known (the check could not be read)';
  return n === 0 ? 'None found' : `${n} highlighted`;
}
