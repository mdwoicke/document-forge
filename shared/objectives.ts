// Objectives: the business objectives the BRD or FRD states, in its own words, and how much of each is built, tested
// and accepted. Shared by the server and the web app. The requirement-level state comes from shared/tracelinks.ts.
//
// API (under /api/projects/:p/objectives):
//   GET  /                          -> ObjectivesReport   any signed-in role
//   POST /                          add one by hand       author, admin      { text, measure?, sourceRef? }
//   POST /:key/decide               on an objective       author, admin      { action: confirm | dismiss | reopen, reason? }
//                                   (dismissing one found in a document needs the reason)
//   POST /:key/links                on one link           reviewer and up    { reqId, action: confirm | dismiss | add | remove, reason? }
//   POST /:key/links/bulk-confirm   strong ones only      reviewer and up    { reqIds? }
//   POST /jira-status/read          reads Jira, writes nothing there; reviewer and up   -> JiraReadResult
//   GET  /export?format=docx|pdf|xlsx                      any signed-in role
// Every other POST answers with the whole report as it is afterwards.
//
// Honesty rules:
// - A suggestion, of an objective or of a link, is never counted until a person confirms it.
// - "Built" comes only from a Jira status that was read. "Tested" and "accepted" come only from real results: the
//   sample's reference results are set aside. Where there is no data the figure says "No data", never 0.
// - No percentages: the counts are always given in words, with what is not known counted separately.
// - A decision shows the role and the date. Names stay in the audit log.
// Erasable TypeScript only (no enums, no parameter properties).
import type { Role } from './types.ts';
import type { Evidence, LinkRequirement, Tri } from './tracelinks.ts';

export type ObjectiveState = 'suggested' | 'confirmed' | 'dismissed';
/** 'stated': the source itself ties the two. 'removed': a person took a stated or confirmed link away. */
export type LinkState = 'stated' | 'confirmed' | 'suggested' | 'dismissed' | 'removed';

export interface ObjectiveSource { sentenceId: string; docId: string; docName: string; version: number; section: string }
/** Who decided, as a role only, and when. */
export interface DecisionMark { role?: Role; at: string; reason?: string }

export interface ObjectiveLink {
  reqId: string; title: string; state: LinkState;
  /** Significant words the objective and the requirement share, as the requirement writes them. */
  shared: string[];
  /** One sentence for a person: why the two are tied, or why this is suggested. */
  why: string;
  /** Counted in the figures: a stated or confirmed link to a live, in-scope requirement. */
  counts: boolean;
  /** Why a stated or confirmed link is not counted: the requirement was removed, or is a Won't have. */
  notCounted?: string;
  decided?: DecisionMark;
  /** Suggestions only. 'strong' is defined in server/src/objectives/suggest.ts. Bulk confirm takes only these. */
  strength?: 'strong' | 'weak';
  /** 'removed' only: the source states this link, and a person took it away. */
  statedInSource?: boolean;
  /** Why the requirement is out of date with its source, when it is. */
  stale?: string;
}

export type FigureKey = 'backlog' | 'built' | 'tested' | 'accepted';
export interface Figure {
  key: FigureKey; label: string;
  /** Requirements the figure is about. */
  total: number;
  /** Requirement ids in each part. The parts add up to `total`. */
  yes: string[]; no: string[]; noData: string[];
  /** 'accepted' only: requirements with no acceptance test. */
  noUat: string[];
  /** False when nothing at all is known: the screen says "No data" and draws no share. */
  known: boolean;
  /** The figure in words: "4 of 9 built, 2 not built, 3 no data". */
  text: string;
  /** Why there is no data, or what the missing part is missing. */
  reason?: string;
}

export type OpenKey = 'no-story' | 'no-test' | 'failing' | 'not-run' | 'not-proven' | 'unsettled' | 'not-built';
export interface OpenGroup { key: OpenKey; label: string; items: { id: string; note: string }[] }

export interface Objective {
  key: string;
  /** The id the document gives it (OBJ-1), when it gives one. */
  sourceRef?: string;
  text: string; measure?: string;
  state: ObjectiveState;
  /** 'person': added by hand, not found in the documents. */
  origin: 'document' | 'person';
  source?: ObjectiveSource;
  /** Other places the same words appear as an objective. */
  alsoIn: ObjectiveSource[];
  decided?: DecisionMark;
  /** The wording was different when a person decided: what it was then, and the version it changed in. */
  changed?: { text: string; measure?: string; version?: number };
  /** Decided earlier, but not in the current version of any document. */
  notFound?: boolean;
  /** Every link, in the order stated, confirmed, suggested, dismissed, removed. Only a confirmed objective's count. */
  links: ObjectiveLink[];
  /** Requirements the figures are about. 0 unless the objective is confirmed. */
  requirements: number;
  /** Absent unless the objective is confirmed and at least one requirement is tied to it. */
  figures?: Figure[];
  open: OpenGroup[];
  /** Requirements in the figures that are out of date with their source. */
  stale: string[];
  /** In words, when there are no figures: what to do next. */
  noFigures?: string;
}

export type BuildState = Tri;
/** One requirement as the lists behind a figure show it. */
export interface ObjectiveRequirement {
  id: string; title: string; statement: string; group?: LinkRequirement['group'];
  built: BuildState;
  /** Why the build status is what it is, in a few words. */
  builtWhy: string;
  tested: Tri; accepted: LinkRequirement['accepted'];
  trace: LinkRequirement['trace']; unsettled?: string; stale?: string;
  stories: { id: string; title: string; jiraKey?: string; jiraStatus?: string }[];
  tests: { id: string; title: string; uat: boolean; status?: string; referenceSetAside?: string }[];
}

export interface UntiedRequirement {
  id: string; title: string; group?: LinkRequirement['group'];
  /** Objectives it might serve, waiting for a person. */
  suggestions: { key: string; shared: string[] }[];
  /** Tied to an objective nobody has confirmed yet, so not counted. */
  waitingOn: string[];
  /** Links the source states that a person removed. */
  removedFrom: { key: string; decided?: DecisionMark }[];
  stale?: string;
}

export interface JiraRead {
  /** When Jira was last read. Absent: never. */
  at?: string;
  /** Stories asked about, and how many came back with a status. */
  asked: number; withStatus: number;
  /** In words, for the header. */
  text: string;
}

export interface ObjectivesReport {
  projectKey: string; generatedAt: string;
  evidence: Evidence;
  /** In words: what the test figures rest on. */
  evidenceText: string;
  jira: JiraRead;
  /** Names of the BRD and FRD documents read. */
  documents: string[];
  objectives: Objective[];
  /** Every live requirement that any list here can name. */
  requirements: ObjectiveRequirement[];
  /** In-scope requirements with no stated or confirmed link to a confirmed objective. */
  untied: UntiedRequirement[];
  totals: {
    found: number; confirmed: number; waiting: number; dismissed: number;
    /** In-scope requirements. tied + untied = requirements. */
    requirements: number; tied: number; untied: number; outOfScope: number;
    suggestedLinks: number;
  };
  definitions: { term: string; meaning: string }[];
}

export interface JiraReadResult { message: string; report: ObjectivesReport }

export interface AddObjectiveBody { text: string; measure?: string; sourceRef?: string }
export interface DecideBody { action: 'confirm' | 'dismiss' | 'reopen'; reason?: string }
export interface LinkBody { reqId: string; action: 'confirm' | 'dismiss' | 'add' | 'remove'; reason?: string }

/** The definitions, word for word on the screen and in the export. */
export const DEFINITIONS: { term: string; meaning: string }[] = [
  { term: 'Requirements of an objective', meaning: "Requirements the source ties to the objective, plus those a person confirmed. Won't haves and removed requirements are left out. A suggestion is never counted until a person confirms it." },
  { term: 'In the backlog', meaning: 'At least one story builds the requirement.' },
  { term: 'Built', meaning: 'Every story of the requirement has a Jira issue that was in a Done status when Jira was last read. Not built: at least one of its stories was in another status. No data: it has no story, or a story has no Jira issue or no status on record, and none is known to be unfinished.' },
  { term: 'Tested', meaning: 'Every test of the requirement passed in a real run and its expected value is confirmed. Not yet: at least one of its tests has a real result, but that is not so for all of them. No data: none of its tests has a real result, or it has no test. Reference results that ship with the sample are never counted.' },
  { term: 'Accepted', meaning: 'Every acceptance test (UAT) of the requirement passed in a real run. Not yet: at least one has a real result, but not all have passed. No data: none has a real result. A requirement with no acceptance test is counted separately.' },
  { term: 'Accepted but not tested', meaning: 'Accepted can be ahead of tested. Accepted looks only at the acceptance tests. Tested also needs every other test to pass and every expected value to be confirmed.' },
];

export const GROUP_WORD: Record<NonNullable<LinkRequirement['group']>, string> = { assumption: 'stated assumption', 'third-party': 'obligation on another party' };

const ROLE_WORD: Record<string, string> = { admin: 'an admin', author: 'an author', reviewer: 'a reviewer', viewer: 'a viewer' };
/** "by a reviewer on 4 January 2027": a role and a date, never a name. The caller writes the date its own way. */
export const decidedBy = (d: DecisionMark | undefined, day: (iso: string) => string) => (d ? `by ${ROLE_WORD[d.role ?? ''] ?? 'a person'} on ${day(d.at)}` : 'by a person');
/** Ends with one full stop, whatever the person typed. */
export const reasonText = (d?: DecisionMark) => (d?.reason ? ` Reason: ${d.reason.replace(/[.\s]+$/, '')}.` : '');

/** One line for each link the source states that a person removed from this objective. */
export const removedStatedLines = (o: Pick<Objective, 'links'>, day: (iso: string) => string): string[] =>
  o.links.filter((l) => l.state === 'removed' && l.statedInSource).map((l) => `1 link stated in the source was removed ${decidedBy(l.decided, day)}: ${l.reqId}.${reasonText(l.decided)}`);
export const staleLine = (n: number) => `${n} of these requirements changed in a newer version of the source and ${n === 1 ? 'is' : 'are'} waiting to be regenerated`;

/** The one place a per-requirement value becomes a word, for the screen and every export. */
export const BUILT_WORD = { yes: 'Built', no: 'Not built', 'no-data': 'No data' } as const;
export const TESTED_WORD = { yes: 'Tested', no: 'Not yet', 'no-data': 'No data' } as const;
export const ACCEPTED_WORD = { yes: 'Accepted', no: 'Not yet', 'no-data': 'No data', 'no-uat-test': 'No acceptance test' } as const;
