// Ask Forge, server side: the contract between the three parts of the chat engine.
//   datasets/  named, read-only, project-scoped views of the project's data (the only way the chat reads data)
//   recipes/   ready-made questions answered from datasets alone, with no model call
//   engine.ts  free-typed questions: a model picks datasets (plan), the server reads them, a model writes the answer
// Numbers are always computed here in server code, never by the model.
import type { Ctx } from '../context.ts';
import type { Project, User } from '../../../shared/types.ts';
import type { AskBlock, AskCategory, AskRef } from '../../../shared/ask.ts';

/**
 * The one parameter shape every dataset accepts. Each dataset reads only the fields it documents in `describe`
 * and ignores the rest, so the planning model fills one flat object and nothing has to be parsed per dataset.
 */
export interface AskParams {
  /** Free text to search for or filter by. */
  q?: string;
  /** Item ids (REQ-012, STO-031 ...). */
  ids?: string[];
  /** An item kind (requirement, backlog, test ...) or a kind-specific type (epic, story, functional ...). */
  kind?: string;
  /** A status or state to filter on (draft, approved, stale, open, failed ...). */
  status?: string;
  /** What to group counts by, when the dataset can group several ways. */
  groupBy?: string;
  /** A source document name or id. */
  doc?: string;
  /** Only things at or after this ISO date. */
  since?: string;
  /** Most rows to return. Each dataset has its own default and hard ceiling. */
  limit?: number;
}

export interface AskEnv {
  ctx: Ctx;
  project: Project;
  user: User;
  now: Date;
  /** Run another dataset by id (recipes use this; datasets may too). Throws if the id is unknown. */
  data(id: string, params?: AskParams): Promise<DatasetResult>;
}

export interface DatasetResult {
  /** Plain words for "How I got this", e.g. "Requirements by status (539 items)". */
  label: string;
  /**
   * What the model reads: compact plain text with the facts, counts and rows, item ids included.
   * Aim for under 8,000 characters; the engine cuts anything over 16,000 and says so.
   */
  text: string;
  /** Ready-made visuals computed from the same data, by short key ("byStatus", "list"). The model places them by key; recipes place them directly. */
  visuals?: Record<string, AskBlock>;
  /** Items and screens this data points at. */
  refs?: AskRef[];
  /** True when the project has nothing for this dataset. */
  empty?: boolean;
}

export interface Dataset {
  /** Dotted id, area first: "graph.counts", "tests.latestRun", "plan.longPoles". */
  id: string;
  /** Short name, e.g. "Item counts". */
  title: string;
  /**
   * For the planning model, 1 to 3 lines: what it returns, when to pick it, and which AskParams fields it reads
   * with their allowed values. Written as plain text.
   */
  describe: string;
  /** False when the project has no data for it (it is then left out of the catalog). Default: available. */
  available?(env: AskEnv): boolean;
  run(env: AskEnv, params: AskParams): DatasetResult | Promise<DatasetResult>;
}

export interface RecipeOutput {
  blocks: AskBlock[];
  refs?: AskRef[];
  followUps?: string[];
  /** DatasetResult.label of everything that was read. */
  sources: string[];
}

/** A ready-made question: deterministic, instant, no model. */
export interface Recipe {
  /** Stable id, area first: "overview.standing", "tests.failing". */
  id: string;
  category: AskCategory;
  /** Chip text, at most about 34 characters. */
  label: string;
  /** The full question in the person's voice. */
  question: string;
  /** Lower shows earlier among the starters on an empty chat; leave out to keep it out of the starters. */
  starter?: number;
  /** False when the project has no data for it. Default: available. */
  available?(env: AskEnv): boolean;
  run(env: AskEnv): RecipeOutput | Promise<RecipeOutput>;
}
