// Watch the run draft: the contract for the previews a stage run sends while it works. A preview is what the model
// (or the replay, or the built-in rules) returned for one part of the run, before anything is saved. The run still
// saves everything in one step at the end (server/src/pipeline/engine.ts), so a preview is never a saved item:
// its key is made up for the screen, and the real id is given only when the run ends.
//
// Transport: the existing stream GET /api/projects/:p/runs/:r/events gains a second named event, `preview`, beside
// `run`. Previews never ride on the Run object (the Run is saved on every change). The server keeps the previews of a
// run in memory, bounded, and sends them again to anyone who opens the stream later; they are dropped
// PREVIEW_KEEP_MS after the run ends.
//   - run still going: the stream sends `run`, then every preview so far in `seq` order, then live events.
//   - run already over: the stream sends every preview still held, then the final `run`, then ends.
// A reader must drop any preview whose `seq` it has already seen (a dropped connection replays them).
// Erasable TypeScript only (no enums, no namespaces): the server runs this file through type stripping.
import type { NodeKind, StageId } from './types.ts';

/** The SSE event name of a preview on the run stream. */
export const RUN_PREVIEW_SSE = 'preview';
/** The server's internal channel for the previews of one run (ctx.emit / ctx.on). Never `run:<id>`. */
export const runPreviewChannel = (runId: string): string => `run-preview:${runId}`;

/** At most this many drafts of one run are held and sent. Later ones are only counted (`more`). */
export const PREVIEW_MAX_DRAFTS = 1500;
/** A draft's title is cut to this many characters, ending in "..." when cut. */
export const PREVIEW_TITLE_MAX = 160;
/** At most this many sentences are named for one draft. */
export const PREVIEW_MAX_SENTENCES = 6;
/** At most this many sentence or item ids are named in one `reading` or `applied` event. */
export const PREVIEW_MAX_IDS = 600;
/** How long the previews of a finished run are kept for a late reader. */
export const PREVIEW_KEEP_MS = 60_000;

/** Where a part's answer came from. `rules` is the built-in rule engine standing in for a model. */
export type DraftSource = 'model' | 'replay' | 'rules';

/** One item a part of the run returned. Not saved, not matched to an existing item, not numbered. */
export interface PreviewDraft {
  /** Made up for the screen: "p<part>-<n>", unique in the run. Never an item id. */
  key: string;
  kind: NodeKind;
  /** The statement, question or title as returned, cut to PREVIEW_TITLE_MAX. */
  title: string;
  /** Source sentences behind it: the ones it cites, or (see `inherited`) the ones its requirements cite. */
  sentenceIds: string[];
  /** True when `sentenceIds` come from the requirements it was drafted from, not from its own citations. */
  inherited?: boolean;
  /** Saved items it was drafted from (requirement ids, mostly). Real ids, already in the project. */
  fromIds: string[];
  /** It cites no sentence and no item: it would be stored as an assumption. */
  assumption: boolean;
}

export interface PreviewBase {
  /** Counts up from 1 within a run, with no gaps. */
  seq: number;
  runId: string;
  stage: StageId;
  /** ISO time the server made the event. */
  at: string;
}

/** Sent once, first: how the run is split. A run with nothing to do sends `parts: []`. */
export interface PreviewPlan extends PreviewBase {
  type: 'plan';
  /** One entry for each request the run will make, in order. */
  parts: { /** A noun phrase that reads after "Reading": "212 sentences of the primary document". */ label: string; sentences: number; items: number }[];
}

/** A part has been sent and its answer is awaited. Nothing is known about how far the model has got. */
export interface PreviewReading extends PreviewBase {
  type: 'reading';
  /** 1-based. */
  part: number;
  of: number;
  label: string;
  /** The source sentences in this request (Understand only; empty for the other stages), at most PREVIEW_MAX_IDS. */
  sentenceIds: string[];
  /** How many sentences the request holds, also when `sentenceIds` was cut. */
  sentences: number;
  /** Saved items in this request (requirement ids), at most PREVIEW_MAX_IDS. */
  itemIds: string[];
  items: number;
}

/** A part's answer arrived: everything it returned, at once. */
export interface PreviewDrafts extends PreviewBase {
  type: 'drafts';
  part: number;
  of: number;
  source: DraftSource;
  /** How long the part took, in milliseconds. */
  ms: number;
  drafts: PreviewDraft[];
  /** Drafts of this part left out because the run passed PREVIEW_MAX_DRAFTS. */
  more: number;
}

/** The run saved its results. Sent after the save and before the final `run` event. Never sent by a failed run. */
export interface PreviewApplied extends PreviewBase {
  type: 'applied';
  /** Ids of the items this run created, at most PREVIEW_MAX_IDS. */
  created: string[];
  /** Ids of existing items this run changed. Items it matched and left the same are not listed. */
  updated: string[];
  /** The whole counts, also when the lists were cut. */
  createdCount: number;
  updatedCount: number;
  removedCount: number;
  /** Source sentences cited by the created and changed items, at most PREVIEW_MAX_IDS. */
  sentenceIds: string[];
}

export type RunPreviewEvent = PreviewPlan | PreviewReading | PreviewDrafts | PreviewApplied;

/** "p3-12": the key of the 12th draft of part 3. */
export const draftKey = (part: number, n: number): string => `p${part}-${n}`;

/** A title as a preview carries it. */
export function previewTitle(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length <= PREVIEW_TITLE_MAX ? t : `${t.slice(0, PREVIEW_TITLE_MAX - 3)}...`;
}
