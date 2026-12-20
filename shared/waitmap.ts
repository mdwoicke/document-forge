// Plan > Who waits on whom: what waits on what (stories, parties, dated deliveries, questions), where each link
// comes from, and what has moved since the plan a person saved as the baseline. Built live by server/src/waitmap/;
// only decisions about links, baselines, acknowledgements and the due dates read from Jira are stored.
// Erasable TypeScript only (no enums, no parameter properties).
//
// API (under /api/projects/:p/wait-map):
//   GET  /                    -> WaitMap          (any signed-in role; reads only)
//   GET  /alerts              -> AlertSummary     (any signed-in role; reads only)
//   GET  /baselines           -> BaselineInfo[]   (any signed-in role; reads only)
//   POST /baselines           { note? }           (author, admin)
//   POST /links               { action: 'confirm' | 'dismiss' | 'reopen' | 'remove', linkId, reason? }   (reviewer, author, admin)
//   POST /links/add           { waiting, on, reason }   (reviewer, author, admin)
//   PUT  /links/:id/date      { date, reason }          (reviewer, author, admin)
//   POST /links/bulk-confirm  { rule, on }              (reviewer, author, admin)
//   POST /alerts/ack          { key, fingerprint, note? }   (reviewer, author, admin)
//   POST /jira/read           (reviewer, author, admin; reads Jira, writes nothing there)
//   GET  /export.csv          -> text/csv   (any signed-in role)
// What the writes answer with: POST /jira/read gives a JiraReadAnswer ({ message, map }); every other POST and PUT gives
// the whole WaitMap as it is after the change, so a screen can show it without a second read. Errors are the app's usual
// { error: { code, message } }: 400 for a body that does not fit, 404 for a link or an alert that is not there, 409 when
// the thing changed after the page was opened (reload and look again). A link id holds ":" and ">": use encodeURIComponent.
// Confirming a suggestion that would make a circle is a 409; bulk-confirm skips those and tells how many in `bulk`.
// Link actions: confirm and dismiss also change an earlier decision; dismiss needs a reason; reopen puts a decided
// suggestion back to suggested; remove takes away a link a person added (and only those).
//
// Honesty rules:
// - Slack, the critical path and go-live come only from the planner's own views; this map never works them out.
// - A suggestion is never counted and never alerts until a person confirms it.
// - Nothing is compared until a person saves a baseline.

export type ItemKind = 'story' | 'delivery' | 'party' | 'question';
export type LinkBasis = 'source' | 'drafted' | 'question' | 'suggested' | 'person';
export type LinkRule = 'depends-on' | 'dated-delivery' | 'raid-dependency' | 'obligation' | 'question-hold' | 'component-order' | 'interface-party' | 'requirement-reference' | 'person';
export type LinkState = 'counted' | 'suggested' | 'dismissed';
export interface MapItem {
  id: string; kind: ItemKind; title: string;
  /** Group id under each lens. */
  group: { epic: string; system: string };
  // story
  sprint?: number | null; lane?: 'sprint' | 'after-go-live' | 'not-placed'; points?: number; systems?: string[]; jiraKey?: string;
  /** Sprints of slack from dependencyView().analysis.slack; absent when not in a sprint or on a cycle. */
  slack?: number;
  // delivery
  date?: string; dateText?: string; party?: string; origin?: 'source' | 'person';
  // party
  partyKind?: 'organisation' | 'system' | 'role' | 'not-named';
  /** The party is one of the solution's own systems (partyKind is 'system' then): do not call it an outside party. */
  ownSystem?: true;
  // question
  questionState?: 'open' | 'assumed'; role?: string;
  /** True when at least one item waits on it through a counted link. */
  upstream: boolean;
  /** Since the baseline; absent with no baseline. */
  moved?: { from: string; to: string; later: boolean };
}
export interface LinkEvidence { kind: 'sentence' | 'requirement' | 'raid' | 'component' | 'interface' | 'backlog' | 'person'; text: string; ref?: string; sentenceId?: string; docName?: string; section?: string; /** [start, end) of the phrase to show in bold */ mark?: [number, number] }
export interface MapLink {
  id: string;                       // stable: `${rule}:${waiting}>${on}`
  waiting: string; on: string; rule: LinkRule; basis: LinkBasis; state: LinkState;
  evidence: LinkEvidence[];
  decided?: { role: string; at: string; action: 'confirm' | 'dismiss' | 'add' }; reason?: string;
  /** Set when the evidence changed after a decision. */
  recheck?: string;
  /** For story-to-story links: how the plan orders the two. */
  planned?: 'in-order' | 'same-sprint' | 'before' | 'not-in-a-sprint';
  /** True for a counted link the planner reads (rule depends-on). */
  inPlan: boolean;
  /** Story pairs only: the same two stories were also linked by a person or by a confirmed suggestion. A pair is one link
   *  on the map and counts once, so those are told here and their evidence is added to `evidence`. `id` is the id of
   *  the link told here: POST /links takes it, for example to remove a link a person added. */
  also?: { id: string; rule: LinkRule; decided?: MapLink['decided']; reason?: string }[];
}
export interface MapGroup { id: string; lens: 'epic' | 'system'; kind: 'stories' | 'party' | 'deliveries' | 'questions'; title: string; items: number; alerts: number }
export interface GroupLink { lens: 'epic' | 'system'; waiting: string; on: string; links: number }
export type SlipKind = 'story-later' | 'delivery-later' | 'jira-due-later' | 'jira-due-after-sprint' | 'jira-not-done' | 'question-hold-new' | 'question-past-safe-date' | 'calendar-changed';
export interface SlipAlert {
  /** `itemId` is the item that moved. For the two question kinds it is the question (one alert per question, however
   *  many stories it holds). For 'calendar-changed' it is 'plan', which is no item on the map. */
  key: string; fingerprint: string; kind: SlipKind; itemId: string; title: string;
  what: string; from: string; to: string;
  /** 'baseline' or 'plan': what it is compared with. */
  against: 'baseline' | 'plan';
  /** `groups`: names to show, not ids: the epic's title, then the systems the story builds in. */
  waiting: { id: string; title: string; kind: ItemKind; sprintThen?: number | null; sprintNow?: number | null; groups: string[] }[];
  goLive: { then: string; now: string; moved: boolean; line: string };
  next: string; message: string;
  ack?: { at: string; role: string; note?: string };
  /** An earlier acknowledgement that no longer matches. */
  ackedBefore?: { at: string; role: string };
}
export interface BaselineInfo { id: string; savedAt: string; savedRole: string; note?: string }
/** `open`, `acknowledged`: how many. `kinds` counts the open ones only. Without a baseline: no baseline, 0, 0, {}. */
export interface AlertSummary { baseline?: BaselineInfo; open: number; acknowledged: number; kinds: Partial<Record<SlipKind, number>> }
export interface WaitMap {
  projectKey: string; generatedAt: string; today: string;
  plan?: { goLive: string; lastSprint: number; sprints: { number: number; start: string; end: string }[] };
  items: MapItem[]; links: MapLink[]; groups: MapGroup[]; groupLinks: GroupLink[];
  totals: { stories: number; parties: number; deliveries: number; questions: number; counted: number; suggested: number; dismissed: number; upstream: number };
  baseline?: BaselineInfo; baselines: BaselineInfo[];
  alerts: SlipAlert[];              // open first, then acknowledged
  quiet: { itemId: string; title: string; what: string }[];        // moved, nobody affected
  otherChanges: { text: string }[];
  jira: { linked: number; readAt?: string; message?: string };
  notes: string[];
  /** Only in the answer of POST /links/bulk-confirm: how many were confirmed, how many were left as suggestions because
   *  confirming them would make a circle, and one text that says both. */
  bulk?: { confirmed: number; skipped: number; message: string };
}
/** POST /jira/read. `message` is one sentence on what was read. */
export interface JiraReadAnswer { message: string; map: WaitMap }

/** What "Save the plan as the baseline" stores (JSON). Slips are worked out against the newest one. */
export interface BaselineSnapshot {
  plan: { goLive: string; lastSprint: number; sprintStartDate: string; sprintLengthDays: number; sprints: { number: number; start: string; end: string }[] };
  /** `born`: when the story was created, so an id that a regeneration gave to another story is not taken for the same one. */
  stories: Record<string, { sprint: number | null; lane: 'sprint' | 'after-go-live' | 'not-placed'; born?: string }>;
  /** By item id. `parts`: stable keys of what the delivery is made of (RAID items, sentences without their dates). */
  deliveries: Record<string, { label: string; date: string; party?: string; parts?: string[] }>;
  holds: Record<string, string[]>;                                               // story id -> question ids
  /** The questions in `holds`: when each was created and a hash of its wording. */
  questions?: Record<string, { born: string; hash: string }>;
  jira: { readAt?: string; due: Record<string, string> };                        // story id -> due date at the last read before saving
  links: string[];                                                               // ids of counted links
}
