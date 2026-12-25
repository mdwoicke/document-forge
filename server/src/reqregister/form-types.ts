// The feature form as data (design 8): one model, built by form-model.ts, feeds both the Word file (form-docx.ts) and the
// on-screen preview (web/src/screens/register/FormsTab.tsx), so the two cannot differ. Types only, no imports and no
// code, so the web app can `import type` this file without pulling in anything from the server.
//
// Every string here is text: the Word writer puts it in text runs and the screen renders it as text. Requirement text
// is carried as `paragraphs` (formParagraphs in verbatim.ts: one per line of the stored requirement, nothing cut).

/** The parts Document Forge fills in a form. */
export type FormBlockId = 'summary' | 'requirements' | 'process' | 'new' | 'assumptions' | 'size' | 'jira' | 'signoff';

export interface FormFact { label: string; value: string }

export interface FormRequirement {
  id: string;
  /** "Register, row 14". */
  where: string;
  source: string;
  /** "2.1.1 Credentialing", or a plain note when the row has none. */
  capability: string;
  /** One per line of the stored requirement, exactly as stored. */
  paragraphs: string[];
  /** The row is left out of Jira by a decision on Rows. */
  excluded: boolean;
  /** "Solution is not Dev (Config)." when the row's Solution is not Dev: it is listed as what it is, and in the Jira
   *  file it carries no feature label. Null for a Dev row. */
  solutionNote: string | null;
}

export interface FormFlowEntry {
  /** The Future State Process Map cell as typed (trimmed). */
  cited: string;
  /** False when no Flow Inventory entry has that name or reference: highlighted. */
  inInventory: boolean;
  name: string;
  ref: string;
  /** The link cell or hyperlink address, written as plain text, never as a link. */
  link: string;
  capability: string;
  rowIds: string[];
}

export interface FormNewItem { id: string; text: string; stated: boolean }

/**
 * What the wave 2 tabs recorded about a feature, for its form (server/src/reqregister/form-extras.ts reads it from the
 * Flows and Baseline tables; design 13.0 item 5).
 */
export interface FormExtras {
  flowFiles: FormFlowFile[];
  callouts: FormCallout[];
  /** The plain sentence said when no callout is linked yet; null when at least one is. */
  uncoveredNote: string | null;
  /** The old feature a person confirmed, with the current system's keys of its matching items; null until confirmed. */
  existedBefore: { group: string; itemIds: string[] } | null;
}

/** A flow file matched to a flow the feature's rows cite (wave 2). */
export interface FormFlowFile { flowName: string; fileName: string }

/** A tech-dev callout linked to the feature (wave 2): its reference ('' when the shape has none) and text as typed. */
export interface FormCallout { flowName: string; ref: string; text: string }

/** An assumption or open question: highlighted (shading and the word "Open"). */
export interface FormOpenItem {
  /** 'note': the row's Notes cell matched a rule; 'check': an open finding of the check on the feature's rows. */
  kind: 'note' | 'check';
  rowIds: string[];
  /** The Notes cell as typed, one entry per line, or the finding's message. */
  paragraphs: string[];
  /** Why it is listed, in words ("Notes contain a question mark", "Check warning: near-duplicate"). */
  why: string;
}

export interface FormJiraRow { id: string; key: string; state: 'imported' | 'not-imported' | 'excluded' }

export type FormBlock =
  | { id: 'summary'; facts: FormFact[] }
  | { id: 'requirements'; columns: string[]; rows: FormRequirement[] }
  | {
    id: 'process'; note: string; flows: FormFlowEntry[]; noFlow: string[];
    /** Wave 2 (form-extras.ts): the flow files of the cited flows, named (the picture is not drawn). */
    flowFiles?: FormFlowFile[];
    /** Wave 2: the tech-dev callouts a person linked to this feature, as typed in the flow file. */
    callouts?: FormCallout[];
    /** Wave 2: the plain sentence when no callout is linked yet, else null. */
    calloutsNote?: string | null;
  }
  | {
    id: 'new'; items: FormNewItem[];
    /** Wave 2: "Existed in the current system as: <group> (<keys>)" once a person confirmed it on Baseline, else null. */
    existedBefore?: string | null;
  }
  | { id: 'assumptions'; items: FormOpenItem[]; note: string }
  | { id: 'size'; text: string; sized: boolean }
  | { id: 'jira'; label: string; featureKey: string; rows: FormJiraRow[]; note: string }
  | { id: 'signoff'; sentence: string; recorded: string; columns: string[]; emptyRows: number };

/**
 * One heading of the form, in order.
 *  - 'block': the heading carries one of Document Forge's blocks.
 *  - 'unmatched': a template heading no block matched (or whose block already sits under an earlier heading); it is
 *    kept with `note` "To be completed by the team".
 *  - 'added': the heading "Added by Document Forge", followed by level 2 'block' sections for the blocks the template
 *    has no heading for, so nothing is ever left out.
 */
export interface FormSection {
  heading: string;
  level: 1 | 2 | 3;
  kind: 'block' | 'unmatched' | 'added';
  block: FormBlock | null;
  note: string | null;
}

export interface FeatureForm {
  featureId: string;
  featureName: string;
  projectKey: string;
  projectName: string;
  title: string;
  /** OUTLINE_ASSUMED_NOTE while the built-in outline is used, else null. */
  assumedNote: string | null;
  /** Said at the top when the feature's anchor capability is descoped or no longer on the map (the Jira file then has
   *  no anchor issue and no feature label for it), else null. */
  anchorNote: string | null;
  outlineSource: 'default' | 'template';
  templateName: string | null;
  sections: FormSection[];
  /** <KEY>-feature-form-<id>.docx, safe on every system. */
  fileName: string;
  rowCount: number;
  /** ISO time the form was made. */
  madeAt: string;
  /** The closing line of every form. */
  footer: string;
}

/** Where each heading of the outline goes, for the Feature forms tab. */
export interface OutlineSlot { heading: string; level: 1 | 2 | 3; kind: 'block' | 'unmatched' | 'added'; block: FormBlockId | null }

/** One feature in GET /register/forms. */
export interface FormsFeature {
  id: string;
  name: string;
  anchor: string;
  rows: number;
  size: string;
  signoff: string;
  signoffLabel: string;
  signoffSetByRole: string | null;
  signoffSetAt: string | null;
  /** The feature's own revision: the sign-off control sends it, so a stale page gets a plain refusal. */
  rev: number;
  /** Assumptions and open questions the form will highlight (null when the check could not be read). */
  openItems: number | null;
  fileName: string;
}

export interface FormsList {
  outline: {
    source: 'default' | 'template';
    fileName: string | null;
    headings: { level: 1 | 2 | 3; text: string }[];
    assumed: boolean;
    uploadedAt: string | null;
    uploadedByRole: string | null;
  };
  slots: OutlineSlot[];
  assumedNote: string | null;
  features: FormsFeature[];
  /** At most this many forms go in one zip; above it the zip is refused with a plain message. */
  zipLimit: number;
  /** Whether open check warnings could be read (the form says so when not). */
  checkAvailable: boolean;
  hasRegister: boolean;
  rev: number;
}
