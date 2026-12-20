// Pure helpers for "Bring in another document" on Change (shared/docchange.ts): a first guess at the document type
// from its file name (the server reads the content and decides), which existing document a file is a new version of,
// step and status wording, and the history of ripples and changes in one list. Tested in tests/web/changes-logic.test.ts.
import type { ChangeStep, DocChangeSummary } from '@shared/docchange.ts';
import type { SourceDocType } from '@shared/types.ts';

/** The files intake reads (server/src/intake/parse.ts). */
export const ACCEPT = '.docx,.pdf,.md,.txt,.xlsx,.csv,.vtt,.srt,.drawio,.vsdx';
export const ACCEPT_WORDS = 'Word, PDF, Markdown, text, Excel, CSV, a Teams or Zoom transcript (.vtt, .srt), draw.io or Visio';

export const TYPE_LABEL: Record<SourceDocType, string> = {
  brd: 'BRD', frd: 'FRD', 'requirements-sheet': 'Requirements sheet', 'spec-template': 'Spec template', 'file-layout': 'File layout',
  'current-state-flow': 'Current-state flow', 'companion-guide': 'Companion guide', 'meeting-notes': 'Meeting notes', other: 'Other document',
};
/** The type in running text: "meeting notes", "an FRD" stays "FRD". */
export const typeWord = (t: SourceDocType) => (t === 'brd' || t === 'frd' ? TYPE_LABEL[t] : TYPE_LABEL[t].toLowerCase());
/** In the order a person most often brings them in. */
export const TYPE_CHOICES: SourceDocType[] = ['meeting-notes', 'requirements-sheet', 'frd', 'brd', 'companion-guide', 'file-layout', 'current-state-flow', 'spec-template', 'other'];

const extOf = (name: string) => (/\.([^.\\/]+)$/.exec(name.toLowerCase())?.[1] ?? '');

/** A first guess from the file name only; undefined when the name says nothing (the server then reads the content). */
export function guessType(fileName: string): SourceDocType | undefined {
  const ext = extOf(fileName);
  const n = fileName.toLowerCase().replace(/[_.-]+/g, ' ');
  if (ext === 'vtt' || ext === 'srt') return 'meeting-notes';
  if (/\b(minutes|meeting|transcript|notes|standup|stand up|sync|call)\b/.test(n)) return 'meeting-notes';
  if (/\b(spec(ification)? template|template)\b/.test(n)) return 'spec-template';
  if (/\b(companion guide|companion|implementation guide)\b/.test(n)) return 'companion-guide';
  if (/\b(file layout|layout|record layout|data dictionary)\b/.test(n)) return 'file-layout';
  if (ext === 'drawio' || ext === 'vsdx' || /\b(current state|as is|process flow|flow)\b/.test(n)) return 'current-state-flow';
  if (/\b(requirements? (sheet|matrix|list|tracker)|rtm)\b/.test(n) || ((ext === 'xlsx' || ext === 'csv') && /\brequirements?\b/.test(n))) return 'requirements-sheet';
  if (/\bfrd\b|functional requirements/.test(n)) return 'frd';
  if (/\bbrd\b|business requirements/.test(n)) return 'brd';
  return undefined;
}

const words = (s: string) => new Set(s.toLowerCase().replace(/\.[^.]+$/, '').split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !/^v?\d+$/.test(w) && !['version', 'final', 'draft', 'copy', 'new', 'updated'].includes(w)));

/** How alike two file names are (shared words over all words), ignoring version numbers and words like "final". */
export function nameLikeness(a: string, b: string): number {
  const x = words(a); const y = words(b);
  if (!x.size || !y.size) return 0;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return shared / new Set([...x, ...y]).size;
}

export interface DocLike { id: string; name: string; docType: SourceDocType; currentVersion: number }

/** Existing documents this file could be a new version of: of that type (any type when not known), best name match first. */
export function versionCandidates(docs: DocLike[], type: SourceDocType | undefined, fileName: string): DocLike[] {
  return docs.filter((d) => !type || d.docType === type)
    .map((d) => ({ d, s: nameLikeness(d.name, fileName) }))
    .sort((a, b) => b.s - a.s || a.d.name.localeCompare(b.d.name))
    .map((x) => x.d);
}

/** The document a file most likely updates: same type and a name at least half alike; otherwise a new document. */
export function likelyVersionOf(docs: DocLike[], type: SourceDocType | undefined, fileName: string): string | undefined {
  if (!type) return undefined;
  const best = versionCandidates(docs, type, fileName)[0];
  return best && nameLikeness(best.name, fileName) >= 0.5 ? best.id : undefined;
}

export const STEP_STATE_LABEL: Record<ChangeStep['state'], string> = { waiting: 'Waiting', ready: 'To do', 'in-progress': 'In progress', done: 'Done', skipped: 'Not needed' };
export const stepTone = (s: ChangeStep['state']): 'teal' | 'amber' | 'green' | 'quiet' | 'neutral' =>
  s === 'done' ? 'green' : s === 'ready' ? 'amber' : s === 'in-progress' ? 'teal' : s === 'skipped' ? 'quiet' : 'neutral';

/** The step a person should act on now: the first one that is ready or in progress. */
export function currentStep(steps: ChangeStep[]): number {
  return steps.findIndex((s) => s.state === 'ready' || s.state === 'in-progress');
}

/** "2 of 4 steps done". Skipped steps count as finished. */
export function stepsDone(steps: ChangeStep[]): string {
  const n = steps.filter((s) => s.state === 'done' || s.state === 'skipped').length;
  return `${n} of ${steps.length} ${steps.length === 1 ? 'step' : 'steps'} done`;
}

export const STATUS_LABEL: Record<DocChangeSummary['status'], string> = { open: 'Open', done: 'Done', dismissed: 'Closed' };
export const statusTone = (s: DocChangeSummary['status']): 'amber' | 'green' | 'quiet' => (s === 'open' ? 'amber' : s === 'done' ? 'green' : 'quiet');

/** The icon for a change in the history, by the document's type. */
export function iconOf(type: SourceDocType, route: DocChangeSummary['route']): 'thread' | 'change' | 'outline' | 'doc' | 'split' {
  if (route.includes('decisions') || type === 'meeting-notes') return 'thread';
  if (route.includes('ripple')) return 'change';
  if (type === 'spec-template') return 'outline';
  if (type === 'current-state-flow') return 'split';
  return 'doc';
}

export interface RippleLike { id: string; createdAt: string; docId?: string; toVersion: number }
export type HistoryEntry = { kind: 'ripple'; at: string; ripple: RippleLike } | { kind: 'change'; at: string; change: DocChangeSummary };

/**
 * Ripples and changes newest first. A ripple that a change already shows (same document and version) is listed once,
 * under the change, so a new requirements-sheet version is not in the list twice.
 */
export function historyOf<R extends RippleLike>(ripples: R[], changes: DocChangeSummary[]): HistoryEntry[] {
  const covered = new Set(changes.filter((c) => c.route.includes('ripple')).map((c) => `${c.doc.id}@${c.doc.version}`));
  const out: HistoryEntry[] = [
    ...ripples.filter((r) => !covered.has(`${r.docId}@${r.toVersion}`)).map((r) => ({ kind: 'ripple' as const, at: r.createdAt, ripple: r })),
    ...changes.map((c) => ({ kind: 'change' as const, at: c.createdAt, change: c })),
  ];
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

/** The type to send with an upload: only one the person chose, so otherwise the server's reading of the content decides. */
export function typeToSend(chosen: SourceDocType | 'auto'): SourceDocType | undefined {
  return chosen === 'auto' ? undefined : chosen;
}

/** The first option of the type list: the app decides, with what the name suggests. */
export function autoTypeLabel(guess: SourceDocType | undefined): string {
  return guess ? `Let the app decide (looks like ${typeWord(guess)})` : 'Let the app decide from what it reads';
}

/** The type the version choice is about: the one chosen, else the guess. */
export const effectiveType = (guess: SourceDocType | undefined, chosen: SourceDocType | 'auto') => (chosen === 'auto' ? guess : chosen);
