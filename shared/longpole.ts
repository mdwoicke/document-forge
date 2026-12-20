// Long pole simulator: which open blocking questions (and dated deliveries from other parties) hold the most schedule,
// and what happens to go-live if one is answered (or arrives) later. Shared by the server and the web app.
//
// API (under /api/projects/:p):
//   GET /plan/long-poles   -> LongPoles   (any signed-in role)
//
// Honesty rules:
// - Sprints, not days. Every figure is "what the plan says", from the same planner and the same dependency what-if
//   (shared/depgraph.ts whatIf) the Dependencies tab uses; nothing here is saved or changes the plan.
// - Only questions the planner itself treats as holding work back are listed: blocking questions that are open or only
//   accepted as an assumption, behind at least one planned story (directly, through the story's requirements). The
//   same rule that marks a story "not ready".
// - A story that waits on a question can start no earlier than the sprint that begins on or after the answer date.
//   Stories that depend on it move with it (the what-if does that). Capacity is checked and reported, never used to
//   move other work.

export interface PoleStory { id: string; title: string; points: number; sprint: number }

/** Go-live if the item lands by the start of sprint `bySprint`. */
export interface PolePoint {
  bySprint: number;
  /** Start date of that sprint (ISO date): "answered by this date". */
  date: string;
  lastSprint: number;
  goLive: string;
  /** Sprints go-live moves against today's plan (0 = no change). */
  slip: number;
  /** Stories whose sprint changes. */
  moved: number;
  /** Sprints made heavier than their capacity, as "S7 +5 points". */
  overloaded: string[];
}

export interface LongPole {
  kind: 'question' | 'delivery';
  /** Q-07, or the delivery's key (the story id it gates when the delivery has no id of its own). */
  id: string;
  /** The question, or what the delivery is ("Test file from the carrier"). */
  text: string;
  /** Role the question is addressed to; the delivering party for a delivery. */
  owner?: string;
  /** 'open' or 'assumed' for a question (accepted as a working assumption, not confirmed). */
  state?: 'open' | 'assumed';
  /** Planned date for a delivery (ISO), when the sources give one. */
  plannedDate?: string;
  /** Stories that wait on it directly. */
  stories: PoleStory[];
  /** Stories that move with them (directly or through dependencies) if it lands one sprint late. */
  dependents: number;
  points: number;
  /** The first sprint any waiting story is planned in. */
  firstSprint: number;
  /** The latest sprint start it can land by without moving go-live; 0 when even today it is too late. */
  latestSafe: { bySprint: number; date: string };
  /** Sprints of slack: latestSafe.bySprint - firstSprint (negative never; 0 means it is on the critical path). */
  slack: number;
  /** One point per sprint start from sprint 1 to the end of the extended range. */
  curve: PolePoint[];
  /** One plain sentence for the card, e.g. "Answer by 12 Jan (sprint 3) or go-live moves; each sprint later costs one sprint." */
  sentence: string;
}

export interface LongPoles {
  /** Today's plan, for the header. */
  plan: { lastSprint: number; goLive: string; sprintLengthDays: number; sprints: { number: number; start: string; end: string }[] };
  /** Ranked: least slack first, then most points waiting, then id. */
  poles: LongPole[];
  /** Blocking questions that are open but sit behind no planned story (nothing to simulate), so the list is complete. */
  notOnPlan: { id: string; text: string; reason: string }[];
  /** Plain-language notes on the method, shown under the list. */
  notes: string[];
}
