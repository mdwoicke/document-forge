// Pure helpers behind Storyboard playback (#/p/KEY/storyboard): the slide list (title frame first), the counter,
// stepping and auto-advance rules, the state badge and the gate line. Kept here so they are tested without a browser.
import type { StoryFrame, Storyboard } from '@shared/storyboard.ts';
import type { StageId } from '@shared/types.ts';

/** Auto-advance: one frame every six seconds. */
export const ADVANCE_MS = 6000;
const UNGATED: StageId[] = ['plan', 'jira', 'automation', 'progress'];

export type Slide = { kind: 'title' } | { kind: 'frame'; frame: StoryFrame };

/** The title frame, then one frame per stage. */
export function slidesOf(sb: Storyboard): Slide[] {
  return [{ kind: 'title' }, ...sb.frames.map((frame) => ({ kind: 'frame' as const, frame }))];
}

/** "4 of 12". */
export const counterText = (index: number, total: number) => `${Math.min(Math.max(index, 0), Math.max(total - 1, 0)) + 1} of ${total}`;

/** The slide after a step, kept inside the strip. */
export function stepTo(index: number, total: number, step: 'next' | 'prev' | 'first' | 'last'): number {
  if (total <= 0) return 0;
  if (step === 'first') return 0;
  if (step === 'last') return total - 1;
  return Math.min(Math.max(index + (step === 'next' ? 1 : -1), 0), total - 1);
}

/** What a key does on the strip; null for keys it leaves alone (any with a modifier, and keys typed into a field). */
export function keyStep(e: { key: string; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; typing?: boolean }): 'next' | 'prev' | 'first' | 'last' | 'toggle' | null {
  if (e.typing || e.altKey || e.ctrlKey || e.metaKey) return null;
  switch (e.key) {
    case 'ArrowRight': case 'PageDown': return 'next';
    case 'ArrowLeft': case 'PageUp': return 'prev';
    case 'Home': return 'first';
    case 'End': return 'last';
    case ' ': return e.shiftKey ? null : 'toggle';
    default: return null;
  }
}

/** Whether the strip moves on its own now: playing, not held by a pointer or keyboard focus, and motion allowed. */
export const advances = (s: { playing: boolean; hovered: boolean; focused: boolean; reducedMotion: boolean }) => s.playing && !s.hovered && !s.focused && !s.reducedMotion;

/** After the last frame, playing stops there (it does not loop back to the start). */
export function autoNext(index: number, total: number): { index: number; playing: boolean } {
  return index >= total - 1 ? { index: total - 1, playing: false } : { index: index + 1, playing: true };
}

export type BadgeTone = 'green' | 'amber' | 'grey' | 'teal' | 'red';
/** The state of a frame in words (the same words as the exported slides). */
export function frameBadge(f: Pick<StoryFrame, 'stage' | 'state' | 'note'>): { text: string; tone: BadgeTone } {
  if (f.note?.startsWith('Not run yet')) return { text: 'Not run yet', tone: 'grey' };
  if (f.state === 'awaiting-approval') return { text: 'Waiting for approval', tone: 'amber' };
  if (f.state === 'stale') return { text: 'Approved, source changed', tone: 'amber' };
  if (f.state === 'error') return { text: 'Last run failed', tone: 'red' };
  if (f.state === 'running') return { text: 'Running now', tone: 'teal' };
  if (UNGATED.includes(f.stage)) return { text: 'Open, no approval needed', tone: 'teal' };
  if (f.state === 'approved') return { text: 'Approved', tone: 'green' };
  return { text: 'Not approved yet', tone: 'grey' };
}

export const dayText = (iso?: string) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '');

/** "Passed by Pat on 6 Nov 2026", or undefined when no one has passed the gate. */
export const passedText = (f: Pick<StoryFrame, 'passedBy' | 'passedAt'>) => (f.passedBy ? `Passed by ${f.passedBy}${f.passedAt ? ` on ${dayText(f.passedAt)}` : ''}` : undefined);

/** The note under a frame without repeating the badge. */
export const frameNote = (f: Pick<StoryFrame, 'note'>) => (f.note ?? '').replace(/^Waiting for approval\.\s*/, '').trim() || undefined;

/** The hash route of a link the server gives ("#/p/VEEF/design" -> "/p/VEEF/design"). */
export const routeOf = (link: string) => link.replace(/^#/, '');

/** The slide a hash asks for (?frame=4 is the fourth stage), else the title frame. */
export function startIndex(search: string, total: number): number {
  const n = Number(new URLSearchParams(search).get('frame'));
  return Number.isInteger(n) && n > 0 ? Math.min(n, total - 1) : 0;
}
