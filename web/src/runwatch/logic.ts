// Watch the run draft, the pure part: what is known about the run being watched, how each preview event changes it,
// and every line the run card says about it. No DOM and no React, so the unit test reads it directly.
import type { NodeKind, Run, StageId } from '../../../shared/types.ts';
import { PREVIEW_MAX_SENTENCES, type PreviewApplied, type PreviewDraft, type PreviewPlan, type RunPreviewEvent } from '../../../shared/runpreview.ts';

/** The drafts are listed only once a run has been watched this long: an instant run never shows them. */
export const SHOW_AFTER_MS = 700;

/** A draft in the tray: which part it came from, and how long its entrance waits. */
export interface TrayDraft extends PreviewDraft { part: number; delayMs: number }

export interface WatchState {
  projectKey?: string;
  runId?: string;
  stage?: StageId;
  /** When this browser started to watch the run (ms). */
  since: number;
  /** True from the start of the watch until the run ends, fails or is left. */
  live: boolean;
  /** The last preview seen, so one that is sent again changes nothing. */
  seq: number;
  parts?: PreviewPlan['parts'];
  part: number;
  of: number;
  /** Set only while a part is out. */
  readingLabel?: string;
  readingAt?: string;
  readingSentences: string[];
  drafts: TrayDraft[];
  more: number;
  /** Every sentence a draft so far cites, once each. */
  cited: string[];
  /** The line a screen reader hears when a part comes back. */
  returned?: string;
  /** The draft under the pointer or the focus. */
  pick?: string;
  /** The draft a person pressed; its marks stay when the pointer leaves. */
  pinned?: string;
  linkLost: boolean;
  applied?: PreviewApplied;
  /** Counts the runs that ended with saved items: each new number plays one landing. */
  landRound: number;
}

export const IDLE: WatchState = { since: 0, live: false, seq: 0, part: 0, of: 0, readingSentences: [], drafts: [], more: 0, cited: [], linkLost: false, landRound: 0 };

/** Nothing is watched. `landRound` is kept, so an old landing is never played again. */
export const reset = (s: WatchState): WatchState => ({ ...IDLE, landRound: s.landRound });

export const begin = (s: WatchState, projectKey: string, run: Pick<Run, 'id' | 'stage'>, now: number): WatchState =>
  ({ ...reset(s), projectKey, runId: run.id, stage: run.stage, since: now, live: true });

/** The wait before row `i` of the `n` rows of one part comes in. The last row never waits over 1.2 seconds. */
export const staggerMs = (i: number, n: number): number => (n > 0 ? Math.min(60, 1200 / n) * i : 0);

export function fold(s: WatchState, e: RunPreviewEvent): WatchState {
  if (!s.live || e.runId !== s.runId || e.seq <= s.seq) return s;
  const next: WatchState = { ...s, seq: e.seq, linkLost: false };
  switch (e.type) {
    case 'plan': return { ...next, parts: e.parts, of: e.parts.length };
    case 'reading': return { ...next, part: e.part, of: e.of, readingLabel: e.label, readingAt: e.at, readingSentences: e.sentenceIds };
    case 'drafts': {
      // drafts made before this browser was watching are sent again all at once: they do not queue up to come in
      const replayed = Date.parse(e.at) < s.since;
      const rows = e.drafts.map((d, i): TrayDraft => ({ ...d, part: e.part, delayMs: replayed ? 0 : staggerMs(i, e.drafts.length) }));
      const drafts = [...s.drafts, ...rows];
      const more = s.more + e.more;
      const cited = [...new Set([...s.cited, ...e.drafts.flatMap((d) => d.sentenceIds)])];
      return {
        ...next, part: e.part, of: e.of, readingLabel: undefined, readingAt: undefined, readingSentences: [], drafts, more, cited,
        returned: returnedLine(e.part, e.of, e.drafts.length + e.more, drafts.length + more),
      };
    }
    case 'applied': return { ...next, applied: e };
    default: return s; // an event a newer server sends
  }
}

/** The run ended and saved. Drafts and marks go; what it saved stays for the landing. */
export const land = (s: WatchState): WatchState =>
  ({ ...reset(s), projectKey: s.projectKey, applied: s.applied, landRound: s.landRound + (s.applied ? 1 : 0) });

/** How many drafts have come back, with the ones the server only counted. */
export const draftCount = (s: Pick<WatchState, 'drafts' | 'more'>): number => s.drafts.length + s.more;

export const trayShown = (s: Pick<WatchState, 'live' | 'drafts' | 'since'>, now: number): boolean =>
  s.live && s.drafts.length > 0 && now - s.since >= SHOW_AFTER_MS;

// ---------- marks on source sentences ----------
export type Mark = 'reading' | 'cited' | 'pick';
/** Which mark each sentence carries. The draft pointed at wins over cited, and cited wins over being read. */
export function marksOf(s: WatchState): Map<string, Mark> {
  const out = new Map<string, Mark>();
  if (!s.live) return out;
  for (const id of s.readingSentences) out.set(id, 'reading');
  for (const id of s.cited) out.set(id, 'cited');
  const key = s.pick ?? s.pinned;
  for (const id of (key && s.drafts.find((d) => d.key === key)?.sentenceIds) || []) out.set(id, 'pick');
  return out;
}

// ---------- words ----------
const KIND: Record<NodeKind, string> = {
  requirement: 'Requirement', question: 'Question', risk: 'Risk', capability: 'Capability', component: 'Component', interface: 'Interface',
  'data-element': 'Data field', mapping: 'Mapping', flow: 'Flow', term: 'Term', backlog: 'Epic or story', test: 'Test case', section: 'Section', defect: 'Defect',
};
export const kindWord = (k: NodeKind): string => KIND[k] ?? 'Item';

/** `panelOpen`: the source panel is on show, so the marks can be seen. */
export function readingLine(s: Pick<WatchState, 'readingLabel' | 'part' | 'of' | 'readingSentences'>, panelOpen = true): string | undefined {
  if (!s.readingLabel) return undefined;
  const rest = s.of > 1 ? `Part ${s.part} of ${s.of}.` : 'The whole answer arrives at once, so drafts appear when it is done.';
  return `Reading ${s.readingLabel}. ${rest}${panelOpen && s.readingSentences.length ? ' The sentences are marked in the source panel.' : ''}`;
}

/** m:ss since the part was sent. Never below 0:00, also when the server's clock is ahead. */
export function clockText(at: string, now: number): string {
  const sec = Math.max(0, Math.floor((now - Date.parse(at)) / 1000)) || 0;
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

const drafts = (n: number) => `${n} ${n === 1 ? 'draft' : 'drafts'}`;
export const trayTitle = (n: number): string => `${drafts(n)} so far`;
export const returnedLine = (part: number, of: number, k: number, n: number): string => `Part ${part} of ${of} returned ${drafts(k)}. ${n} so far.`;
export const moreLine = (more: number): string => `and ${more} more that are not listed here`;
export const lostLine = (n: number): string => (n < 1 ? '' : n === 1 ? ' The 1 draft was not saved.' : ` None of the ${n} drafts were saved.`);
export const savedLine = (a: Pick<PreviewApplied, 'createdCount' | 'updatedCount'>): string => `Saved. ${a.createdCount} new and ${a.updatedCount} changed.`;

/** What stands behind a draft: its own sentences, else the items it was drafted from. */
export function backing(d: PreviewDraft): string {
  if (d.assumption) return 'No source';
  if (d.fromIds.length && (d.inherited || !d.sentenceIds.length)) return `from ${d.fromIds.slice(0, 3).join(', ')}${d.fromIds.length > 3 ? ` +${d.fromIds.length - 3}` : ''}`;
  const n = d.sentenceIds.length;
  // the server names at most this many, so the full list may be longer
  return `${n}${n >= PREVIEW_MAX_SENTENCES ? ' or more' : ''} ${n === 1 ? 'sentence' : 'sentences'}`;
}
