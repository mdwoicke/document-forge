// Generation slider: the technical specification shown current generation (the uploaded spec template's own text,
// section by section) against next generation (the drafted section), with each section's tag and the reason it moved.
// Shared by the server and the web app.
//
// API (under /api/projects/:key):
//   GET /generations/tech-spec   -> GenerationsView   (any signed-in role)
//
// Honesty rules: the tag (carried / changed / new) and the change note are the ones the tech spec stage recorded on the
// section; nothing here re-judges them. "Why it moved" lists only requirements the section actually rests on, each with
// the source sentence it came from. When the project has no spec template, every section is "new" against nothing, and
// the view says so instead of inventing a current generation.
import type { DocBlock } from './types.ts';

export type GenTag = 'carried' | 'changed' | 'new';

export interface GenReason {
  reqId: string;
  statement: string;
  /** The source sentence the requirement cites, when there is one. */
  quote?: string;
  sentenceId?: string;
  /** The requirement changed against the previous version of the BRD (requirement.data.change). */
  reqChange?: 'added' | 'changed' | 'unchanged' | 'removed';
}

export interface GenOpenQuestion { id: string; question: string; blocking: boolean; addressedTo: string }

export interface GenSection {
  /** The section node id (SEC-01 ...). */
  id: string;
  key: string;                // template section key ("2", "3" or a slug)
  heading: string;
  order: number;
  tag: GenTag;
  /** One sentence from the drafting stage: what changed against the prior generation. */
  changeNote?: string;
  /** The template's own text for this section, as paragraphs (current generation). Empty when the template has no such section. */
  current: string[];
  /** The drafted section (next generation), as document blocks. */
  next: DocBlock[];
  /** The drafted section flattened to plain paragraphs, ready to copy (lists as "- item", tables as tab-separated rows). */
  nextText: string[];
  reasons: GenReason[];
  /** Open questions that touch this section (raised by the requirements it rests on, still unanswered or only assumed). Shown amber. */
  openQuestions: GenOpenQuestion[];
  /** The section was edited by a person after drafting. */
  edited: boolean;
  stale: boolean;
}

export interface GenerationsView {
  /** The spec template used as the current generation, or null when none was uploaded. */
  template: { docId: string; name: string; versionId: string } | null;
  /** The template has sections the drafted spec does not (dropped or renamed): headings and text, so nothing disappears silently. */
  templateOnly: { key: string; heading: string; current: string[] }[];
  sections: GenSection[];
  counts: Record<GenTag, number>;
}
