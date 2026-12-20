// The one answer to "which stories does this question hold up". The question queue, the map of who waits on whom, Long
// poles and Role home must all show the same numbers, so anything about questions holding stories is read from here and
// never worked out again. Built live by server/src/holds/holds.ts; nothing here is stored.
// Erasable TypeScript only (no enums, no parameter properties).
//
// API (under /api/projects/:p):
//   GET /question-holds   -> QuestionHolds   (any signed-in role; reads only)
//
// Two lists that are easy to mix up:
// - `holds` is the planner's rule: blocking questions that are open or only assumed, and the stories whose own
//   requirements (or those of their feature or epic) raised them. Only this list may be called "held" or "holds up".
// - `related` is every story of its requirements, whether or not the question blocks. It is "relates to", never "held".
//   Neither list contains the other in every project: `related` follows the coverage rule for which stories a
//   requirement lists, so a held story can be missing from it.
// A story with no estimate has 0 points here, as it does in the plan's own totals.

export type HoldState = 'open' | 'assumed' | 'answered';
export interface HoldStory { id: string; title: string; points: number; /** null: after go-live or not placed */ sprint: number | null }
export interface QuestionHold {
  id: string; question: string; why: string;
  state: HoldState;                       // docs/signals.ts questionState
  /** Accepted as an assumption with nothing stated (signals.ts assumedValue is undefined). */
  assumedNoValue?: boolean;
  blocking: boolean;                      // data.blocking, the flag the planner reads
  role: string;                           // home.ts questionRole: re-addressed role, else the quality gate's; '' when none
  firstRole: string;                      // data.addressedTo
  requirements: { id: string; title: string }[];   // live requirements with a 'raises' edge to it
  /** THE rule for "holds up": the planner's. Stories for which signals.ts signalFor(g, story).questions contains this
   *  question. Only blocking questions that are open or assumed hold anything; otherwise empty. */
  holds: HoldStory[];
  /** holds that sit in a numbered sprint. Equals LongPole.stories for the same question. */
  holdsPlanned: string[];
  /** Stories of its requirements (tracelinks requirement.stories), whether or not it blocks. Never called "held". */
  related: string[];
  /** From longPoles() when the question is a pole: unchanged values. */
  pole?: { slack: number; firstSprint: number; latestSafe: { bySprint: number; date: string }; dependents: number; points: number; sentence: string };
  /** From longPoles().notOnPlan: why a blocking question is no pole. */
  notOnPlan?: string;
  createdAt: string; rev: number;
}
export interface QuestionHolds {
  projectKey: string; generatedAt: string;
  questions: QuestionHold[];              // every live question, by id
  /** story id -> ids of the questions holding it (blocking, open or assumed). */
  byStory: Record<string, string[]>;
  totals: { questions: number; open: number; assumed: number; answered: number; blockingUnanswered: number; holding: number; storiesHeld: number; storiesHeldPlanned: number };
}
