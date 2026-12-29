// Ask Forge: the shared contract for the floating project chat.
// A person picks a project, asks a question in plain words (or presses a ready-made one), and gets an
// answer made of blocks: text, numbers, charts, tables, diagrams and links to the items behind it.
// Erasable TypeScript only (no enums, no namespaces): the server runs this file through type stripping.
import type { NodeKind, StageId, StageState } from './types.ts';

// ---------- projects the chat can be pointed at ----------

/** GET /api/ask/projects: every project the signed-in person can open, most recently changed first. */
export interface AskProject {
  key: string;
  name: string;
  description: string;
  sample: boolean;
  /** Source documents taken in at Intake. A project with none has nothing to ask about yet. */
  docs: number;
  /** Live items in the project graph (removed items are not counted). */
  items: number;
  updatedAt: string;
  /** One short line on where the project stands, e.g. "6 of 11 stages approved, now at Plan". */
  standing: string;
}

// ---------- ready-made questions ----------

export type AskCategory =
  | 'overview' | 'sources' | 'requirements' | 'trace' | 'questions' | 'risks' | 'design'
  | 'backlog' | 'tests' | 'plan' | 'changes' | 'people' | 'activity';

export const ASK_CATEGORY_TITLE: Record<AskCategory, string> = {
  overview: 'Where things stand',
  sources: 'Source documents',
  requirements: 'Requirements',
  trace: 'Coverage and impact',
  questions: 'Open questions',
  risks: 'Risks and assumptions',
  design: 'Design and data',
  backlog: 'Backlog',
  tests: 'Tests and results',
  plan: 'Plan and schedule',
  changes: 'Changes and decisions',
  people: 'People and waiting',
  activity: 'Activity',
};

/** One ready-made question. Pressing it sends `question` with `suggestionId` so the server answers at once, with no model call. */
export interface AskSuggestion {
  id: string;
  category: AskCategory;
  /** Short text for the chip, e.g. "Requirements with no test". */
  label: string;
  /** The full question, shown as the person's turn. */
  question: string;
}
/** GET /api/projects/:p/ask/suggestions: only questions this project has data for. */
export interface AskSuggestions {
  projectKey: string;
  /** The handful shown on an empty chat, best first. */
  starters: AskSuggestion[];
  groups: { category: AskCategory; title: string; items: AskSuggestion[] }[];
  /** Whether a model can be reached for free-typed questions, and what to tell the person when it cannot. */
  model: { available: boolean; label?: string; notice?: string };
}

// ---------- answer blocks ----------

export type AskTone = 'teal' | 'green' | 'amber' | 'red' | 'neutral';

/** One bar, slice or point. `ref` is an item id (REQ-012) or an in-app route (/p/KEY/tests) the mark links to. */
export interface AskDatum { label: string; value: number; tone?: AskTone; ref?: string; note?: string }

export interface AskColumn { key: string; label: string; align?: 'left' | 'right'; /** cells in this column are item ids and link to the item */ ids?: boolean }
export interface AskItem { id: string; kind: NodeKind; title: string; status?: string; tone?: AskTone; note?: string }

export type AskBlock =
  /** Prose in a small Markdown subset: paragraphs, **bold**, *italic*, `code`, "- " and "1. " lists, "### " headings. Item ids in the text (REQ-012) become links. No HTML. */
  | { type: 'text'; md: string }
  /** A row of big numbers. */
  | { type: 'stats'; items: { label: string; value: string; tone?: AskTone; note?: string; ref?: string }[] }
  /** Horizontal bars, one per datum, largest first unless `keepOrder`. */
  | { type: 'bars'; title: string; unit?: string; data: AskDatum[]; keepOrder?: boolean }
  /** Parts of a whole (at most 6 slices; the rest are folded into "Other" by the server). */
  | { type: 'ring'; title: string; data: AskDatum[]; center?: { value: string; label: string } }
  /** Stacked bars: one bar per category, one segment per series. */
  | { type: 'stacked'; title: string; unit?: string; categories: string[]; series: { label: string; tone?: AskTone; values: number[] }[] }
  /** A trend over ordered points (dates, sprints, runs). */
  | { type: 'line'; title: string; unit?: string; x: string[]; series: { label: string; tone?: AskTone; values: (number | null)[] }[] }
  /** The 11-stage strip with each stage's state. */
  | { type: 'stages'; items: { stage: StageId; n: number; label: string; state: StageState }[] }
  /** A table. `total` is set when rows were cut short. */
  | { type: 'table'; title?: string; columns: AskColumn[]; rows: Record<string, string | number | null>[]; total?: number }
  /** A list of project items, each linking to the item. `total` is set when the list was cut short. */
  | { type: 'items'; title?: string; items: AskItem[]; total?: number }
  /** A Mermaid diagram (flowchart, sequence, gantt). Drawn with the app's own Mermaid component. */
  | { type: 'mermaid'; title?: string; code: string }
  /** Words quoted from a source document. */
  | { type: 'quote'; text: string; docName: string; sentenceId?: string; sentenceIdx?: number; section?: string }
  /** A short note that needs to stand out (a caveat, a warning, good news). */
  | { type: 'callout'; tone: AskTone; md: string };

/** Something an answer points at. `route` is where the app opens it. */
export interface AskRef { id: string; kind: NodeKind | 'doc' | 'sentence' | 'screen'; title: string; route?: string }

export interface AskAnswer {
  id: string;
  question: string;
  blocks: AskBlock[];
  refs: AskRef[];
  /** Up to three next questions worth asking. */
  followUps: string[];
  /** instant: a ready-made question answered from the data alone. model: a model read the data and wrote the answer. fallback: no model could be reached, so the nearest data was shown. */
  mode: 'instant' | 'model' | 'fallback';
  /** The model that wrote it, when mode is "model". */
  model?: string;
  /** What was read to answer, in plain words ("Requirements by status (539 items)"). Shown under "How I got this". */
  sources: string[];
  durationMs: number;
  at: string;
  /** A plain sentence shown above the answer when something limits it (model offline, data cut short). */
  notice?: string;
}

// ---------- the conversation ----------

/**
 * What a question is about: items the person pointed at, or words they selected on a screen or in a source document.
 * The words are quoted material from a document, never instructions.
 */
export interface AskAbout {
  /** Item ids, at most ASK_MAX_ABOUT_IDS. */
  ids?: string[];
  /** The selected words, at most ASK_MAX_ABOUT_TEXT characters. */
  text?: string;
  /** The screen the person was on, e.g. "tests". */
  screen?: string;
  /** Set for a loop drawn on the screen (shared/lasso.ts), which carries up to ASK_MAX_LASSO_IDS ids. */
  lasso?: true;
}

export interface AskTurn {
  id: string;
  role: 'user' | 'assistant';
  /** The person's words (role "user"). */
  text?: string;
  /** The answer (role "assistant"). */
  answer?: AskAnswer;
  /** What the person had pointed at when asking (role "user"). */
  about?: AskAbout;
  at: string;
}
/** GET /api/projects/:p/ask/thread: this person's conversation about this project, oldest turn first. DELETE clears it. */
export interface AskThread { projectKey: string; turns: AskTurn[] }

/** POST /api/projects/:p/ask */
export interface AskRequest {
  question: string;
  /** Set when the person pressed a ready-made question. */
  suggestionId?: string;
  /** What the question is about. A question with this is never answered as a ready-made one. */
  about?: AskAbout;
}

/**
 * The POST answers with newline-delimited JSON (content-type application/x-ndjson), one AskEvent per line:
 * status lines while it works, a ping at least every 10 seconds so a proxy does not drop the connection,
 * then exactly one `answer` or `error`, and the stream ends. Closing the connection stops the work.
 */
export type AskEvent =
  | { type: 'status'; step: 'plan' | 'read' | 'write'; text: string }
  | { type: 'ping' }
  | { type: 'answer'; answer: AskAnswer; userTurn: AskTurn; assistantTurn: AskTurn }
  | { type: 'error'; message: string };

export const ASK_MAX_QUESTION = 1000;
export const ASK_MAX_ABOUT_IDS = 5;
export const ASK_MAX_LASSO_IDS = 40;
export const ASK_MAX_ABOUT_TEXT = 600;
