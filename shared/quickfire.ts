// Quick-fire cards: a vague question or requirement as one card with two readings, a made-up case and what happens to it
// under each reading. Picking a reading records a real answer on the question. Built by server/src/quickfire/.
// Erasable TypeScript only (no enums, no parameter properties).
//
// API (under /api/projects/:p/quick-fire). Every route but the count answers with the whole deck.
//   GET  /                      -> QuickDeck        (any signed-in role; reads only)
//   GET  /count                 -> { ready, dealt } (any signed-in role; reads only)
//   POST /deal   { mode }       -> QuickDeck        (reviewer, author, admin). 'model' answers 202 and works on; the deck's `job` tells how far it is
//   POST /deal/stop             -> QuickDeck
//   POST /cards/:id/pick   { reading }              -> answers the question under the signed-in person's name
//   POST /cards/:id/undo                            -> puts the question back as it was; refused when it changed since
//   POST /cards/:id/flag   { note? }                -> for discussion; the question is not touched
//   POST /cards/:id/skip
//   POST /cards/:id/return                          -> a flagged or skipped card goes back in the deck
//
// Honesty rules:
// - What a card holds up is the holds rule (shared/holds.ts) and nothing else. "Released" counts only stories that no
//   other question still holds.
// - A worked example is worked out by a rule or drafted by a model, and the card says which. When neither can, there is none.
// - The deck belongs to the project: a card one person settles is settled for everyone.
import type { HoldStory } from './holds.ts';
import type { Role } from './types.ts';

export type ReadingKey = 'A' | 'B';
export interface Reading {
  label: string;
  /** How this reading works out on the made-up case. Absent when there is no worked example. */
  example?: string;
  /** What happens to the case under this reading. The two results of a card always differ. */
  result?: string;
  /** What picking it records as the answer, before the line that says how it was given. */
  answer: string;
}
export type CardState = 'ready' | 'picked' | 'flagged' | 'skipped' | 'stale';
export interface Released { stories: number; points: number; /** stories this question held that another question still holds */ stillHeld: number; stillHeldBy: string[] }
export interface CardPick {
  reading: ReadingKey; by: string; byRole: Role; at: string; mine: boolean;
  /** The question that carries the answer. For a requirement card it is the one the pick added. */
  questionId: string; added: boolean;
  released: Released;
  /** Why undo would be refused now. Absent when it works. */
  noUndo?: string;
}
export interface CardFlag { by: string; byRole: Role; at: string; note?: string }
export interface CardSource { sentenceId: string; text: string; doc: string; section: string }
/** A story a question holds up (shared/holds.ts). */
export type HeldStory = Pick<HoldStory, 'id' | 'title' | 'points'>;
export interface QuickCard {
  id: string; origin: 'rules' | 'model'; model?: string;
  /** The open or assumed question it settles. Absent when the vagueness sits in a requirement no question asks about. */
  questionId?: string;
  /** The question in full: its own words, or the one a requirement card would add. */
  question: string;
  requirements: { id: string; statement: string }[]; sources: CardSource[];
  /** One line: what is being decided. */
  prompt: string;
  /** The made-up case both readings are tried on. */
  example?: string;
  /** What the case does not cover. */
  exampleNote?: string;
  readings: Record<ReadingKey, Reading>;
  blocking: boolean; assumed: boolean; role: string;
  /** Stories the question holds up now (the holds rule). */
  holds: HeldStory[];
  /** Other unsettled questions about the same requirements. This card does not answer them. */
  alsoAsked: string[];
  state: CardState; staleReason?: string;
  pick?: CardPick; flag?: CardFlag; dealtAt: string;
}
export type NotSuitedReason = 'several' | 'fact' | 'supply' | 'untestable' | 'choices' | 'unclear' | 'model';
export interface NotSuited { id: string; question: string; role: string; blocking: boolean; reason: NotSuitedReason; text: string }
export interface DealJob { running: boolean; total: number; done: number; dealt: number; notSuited: number; rejected: number; stopped?: boolean; error?: string }
export interface QuickDeck {
  projectKey: string; generatedAt: string;
  dealt: boolean; dealtAt?: string;
  /** Every card. Those in the deck come first, in the order they are shown. */
  cards: QuickCard[];
  notSuited: NotSuited[];
  counts: Record<CardState, number> & { dealt: number; /** open and assumed questions of the project */ unsettled: number; /** what the rules would add if dealt now */ toDeal: number };
  /** Stories held by the questions of this deck: before any was answered here, and released since. */
  work: { heldStories: number; heldPoints: number; releasedStories: number; releasedPoints: number };
  model: { available: boolean; label?: string; questions: number };
  job?: DealJob;
}

// ---------- constants ----------
export const MAX_NOTE = 300;
export const NO_EXAMPLE = 'No worked example: no model is connected.';
export const NO_EXAMPLE_MODEL = 'No worked example: the rules cannot build one for this question. Deal with the model to draft one.';
export const MODEL_CHECK = 'Examples drafted by the model. Check that each example says what the reading says.';
export const RULES_NOTE = 'Example worked out by a rule. The case is made up.';
/** Kept with the answer, so anyone who reads it later knows how it was given. */
export const answerTrace = (hasExample: boolean) => (hasExample ? 'Chosen from two worked examples on Quick-fire cards.' : 'Chosen from two readings on Quick-fire cards.');
export const NOT_SUITED: Record<Exclude<NotSuitedReason, 'model'>, { label: string; text: string }> = {
  several: { label: 'Several questions in one', text: 'It asks more than one thing, so one pick would leave part of it open.' },
  fact: { label: 'A fact to look up', text: 'Someone has to look the answer up. It is not a choice between two readings.' },
  supply: { label: 'A date, a name or a number to supply', text: 'Its owner has to supply the answer. There are no two readings to choose from.' },
  untestable: { label: 'No testable outcome', text: 'It is about wording that has no pass or fail yet, so no example can tell two readings apart.' },
  choices: { label: 'More than two answers', text: 'It offers more than two choices, and a card has two.' },
  unclear: { label: 'No two clear readings', text: 'The rules could not find two clear readings in its wording.' },
};
export const reasonLabel = (r: NotSuitedReason) => (r === 'model' ? 'Not suited, says the model' : NOT_SUITED[r].label);

// ---------- wording ----------
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const storiesText = (n: number) => count(n, 'story', 'stories');
const pointsText = (n: number) => count(n, 'point');
export const sumPoints = (list: HeldStory[]) => list.reduce((n, s) => n + s.points, 0);
export const refOf = (c: Pick<QuickCard, 'questionId' | 'requirements' | 'pick'>) => c.questionId ?? c.pick?.questionId ?? c.requirements.map((r) => r.id).join(', ');

/** Said on the card before anything is picked. */
export function consequenceText(c: Pick<QuickCard, 'questionId' | 'assumed'>): string {
  if (!c.questionId) return 'This adds a question to the log, already answered, and is recorded under your name. You can undo it.';
  return `This answers ${c.questionId}${c.assumed ? ', which is only an assumption now,' : ''} and is recorded under your name. You can undo it.`;
}
/** What waits on the card's question, by the holds rule. */
export function holdsLine(c: Pick<QuickCard, 'questionId' | 'blocking' | 'holds'>): string {
  if (!c.questionId) return 'No question asks this yet, so it holds up no stories.';
  if (!c.holds.length) return c.blocking ? 'Marked as blocking, but no story waits on it.' : 'Not blocking: it holds up no stories.';
  return `Holds up ${storiesText(c.holds.length)}, ${pointsText(sumPoints(c.holds))}.`;
}
/** What an answer set free. */
export function releasedText(r: Released, added = false): string {
  if (!r.stories && !r.stillHeld) return added ? 'This answer held up no stories. It settles wording nobody had asked about yet.' : 'This answer held up no stories. It still closes an open question.';
  const still = r.stillHeld ? `${r.stories ? ' ' : ''}${storiesText(r.stillHeld)} still ${r.stillHeld === 1 ? 'waits' : 'wait'} on ${r.stillHeldBy.join(', ')}.` : '';
  return `${r.stories ? `Released ${storiesText(r.stories)}, ${pointsText(r.points)}.` : 'Released no stories yet.'}${r.stories ? still : ` ${still}`}`;
}
/** The line under the "work released" bar. */
export function workText(w: QuickDeck['work'], settled: number): string {
  if (!w.heldStories) return settled ? 'The questions settled here held up no stories. They are still closed.' : 'No story waits on the questions in this deck.';
  return `${w.releasedStories} of ${storiesText(w.heldStories)} released, ${w.releasedPoints} of ${pointsText(w.heldPoints)}.`;
}
const byRole = (r: Role) => `${/^[aeiou]/i.test(r) ? 'an' : 'a'} ${r}`;
/** The finish screen's copied summary. People are named by role, because it is made to be passed on. */
export function summaryText(d: QuickDeck): string {
  const of = (s: CardState) => d.cards.filter((c) => c.state === s);
  const settled = of('picked'); const flagged = of('flagged'); const skipped = of('skipped');
  return [
    `Quick-fire cards, ${d.projectKey}`,
    `${settled.length} settled, ${flagged.length} for discussion, ${skipped.length} skipped, ${d.counts.ready} still in the deck.`,
    workText(d.work, settled.length),
    ...(settled.length ? ['', 'Settled', ...settled.map((c) => `- ${refOf(c)}: ${c.question}\n  ${c.readings[c.pick!.reading].answer} (picked by ${byRole(c.pick!.byRole)})`)] : []),
    ...(flagged.length ? ['', ...agendaLines(flagged)] : []),
    ...(skipped.length ? ['', 'Skipped for now', ...skipped.map((c) => `- ${refOf(c)}: ${c.question}`)] : []),
  ].join('\n');
}
function agendaLines(flagged: QuickCard[]): string[] {
  return ['For discussion', ...flagged.flatMap((c) => [
    `- ${refOf(c)}: ${c.question}`,
    ...(c.example ? [`  Case: ${c.example}`] : []),
    ...(['A', 'B'] as const).map((k) => `  ${k}. ${c.readings[k].label}${c.readings[k].result ? `: ${c.readings[k].result}` : ''}`),
    ...(c.flag?.note ? [`  Note: ${c.flag.note}`] : []),
    ...(c.role ? [`  Asked of: ${c.role}`] : []),
  ])];
}
/** The flagged cards as a meeting agenda. */
export const agendaText = (d: QuickDeck) => [`${d.projectKey}: questions to settle in the meeting`, ...agendaLines(d.cards.filter((c) => c.state === 'flagged')).slice(1)].join('\n');
