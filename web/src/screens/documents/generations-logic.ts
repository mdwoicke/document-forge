// Pure helpers behind "Compare generations" on the Documents screen: the slider position and its keys, the tag chips,
// the "Changes only" list and the plain text each Copy button puts on the clipboard (ready to paste into Word).
// The contract (and the API) is shared/generations.ts; nothing here talks to the server.
import type { GenerationsView, GenSection, GenTag, GenOpenQuestion, GenReason } from '../../../../shared/generations.ts';

export const TAG_CHIP: Record<GenTag, string> = { carried: 'CARRIED', changed: 'CHANGED', new: 'NEW' };
export const TAG_WORD: Record<GenTag, string> = { carried: 'carried', changed: 'changed', new: 'new' };
export const NOT_IN_TEMPLATE = 'Not in the current-generation template';
export const SLIDER_LABEL = 'Current generation to next generation';

/** Where the handle starts: half and half. */
export const START_CUT = 50;

export const clampCut = (n: number): number => (Number.isFinite(n) ? Math.min(100, Math.max(0, Math.round(n))) : START_CUT);

/** The handle after a key press, or undefined when the key does not move it. Arrows move 5 (20 with Shift). */
export function cutAfterKey(cut: number, key: string, shift = false): number | undefined {
  const step = shift ? 20 : 5;
  switch (key) {
    case 'ArrowLeft': case 'ArrowDown': return clampCut(cut - step);
    case 'ArrowRight': case 'ArrowUp': return clampCut(cut + step);
    case 'PageDown': return clampCut(cut - 20);
    case 'PageUp': return clampCut(cut + 20);
    case 'Home': return 0;
    case 'End': return 100;
    default: return undefined;
  }
}

/** The handle under a pointer at clientX over a box starting at `left` and `width` wide. */
export function cutAtPointer(clientX: number, left: number, width: number): number {
  if (!(width > 0)) return START_CUT;
  return clampCut(((clientX - left) / width) * 100);
}

/** What a screen reader hears for the slider. */
export function cutText(cut: number): string {
  if (cut <= 0) return 'Showing only the next generation';
  if (cut >= 100) return 'Showing only the current generation';
  return `Current generation on the left ${cut}%, next generation on the right ${100 - cut}%`;
}

/** "12 changed, 1 new and 2 carried" in that order, skipping zeros. */
export function countsText(v: Pick<GenerationsView, 'counts'>): string {
  const parts = (['changed', 'new', 'carried'] as GenTag[]).filter((t) => v.counts[t] > 0).map((t) => `${v.counts[t]} ${TAG_WORD[t]}`);
  if (!parts.length) return 'No sections drafted yet';
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

export type ChangeEntry =
  | { kind: 'section'; id: string; heading: string; tag: GenTag; changeNote?: string; text: string }
  | { kind: 'dropped'; id: string; heading: string; text: string };

export const droppedText = (heading: string) => `Not carried into the next generation: ${heading}`;

/** A section as plain text: its heading, then its paragraphs, one per line. */
export function sectionText(s: Pick<GenSection, 'heading' | 'nextText'>): string {
  return [s.heading, ...s.nextText].join('\n');
}

/** Changed and new sections in document order, then the template sections the next generation dropped. */
export function changesOnly(v: GenerationsView): ChangeEntry[] {
  const out: ChangeEntry[] = v.sections
    .filter((s) => s.tag !== 'carried')
    .map((s) => ({ kind: 'section' as const, id: s.id, heading: s.heading, tag: s.tag, ...(s.changeNote ? { changeNote: s.changeNote } : {}), text: sectionText(s) }));
  for (const t of v.templateOnly) out.push({ kind: 'dropped', id: `tpl-${t.key}`, heading: t.heading, text: droppedText(t.heading) });
  return out;
}

/** Every change as one block of plain text, sections separated by a blank line. */
export function allChangesText(entries: ChangeEntry[]): string {
  return entries.map((e) => e.text).join('\n\n');
}

/** The toast after a copy. */
export function copiedMessage(what: { count: number } | { heading: string }): string {
  if ('heading' in what) return `Copied "${what.heading}" as plain text, ready to paste into Word.`;
  return what.count === 1 ? 'Copied the one change as plain text, ready to paste into Word.' : `Copied all ${what.count} changes as plain text, ready to paste into Word.`;
}

/** The amber chip of an open question and the text it shows on hover or focus. */
export function questionChip(q: GenOpenQuestion): { label: string; detail: string } {
  const who = q.addressedTo ? ` For the ${q.addressedTo}.` : '';
  return { label: `${q.id}${q.blocking ? ' (blocking)' : ''}`, detail: `${q.question}${who}` };
}

/** A short note on how the requirement itself moved against the previous version of the BRD. */
export function reqChangeText(r: Pick<GenReason, 'reqChange'>): string | undefined {
  return r.reqChange === 'added' ? 'New in this version of the BRD' : r.reqChange === 'changed' ? 'Reworded in this version of the BRD' : r.reqChange === 'removed' ? 'Removed from the BRD' : undefined;
}

/** How many sections found their current-generation text. */
export function matchedCount(v: GenerationsView): number {
  return v.sections.filter((s) => s.current.length > 0).length;
}
