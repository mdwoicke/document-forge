// The deck for a build without a server (VITE_MOCK=1): two invented cards that can be picked, flagged and undone in memory.
import type { QuickCard, QuickDeck, ReadingKey } from '@shared/quickfire.ts';
import type { CardAct } from './quickfire-api.ts';

const now = () => new Date().toISOString();
const make = (id: string, questionId: string, question: string, prompt: string, example: string, a: [string, string, string], b: [string, string, string]): QuickCard => ({
  id, origin: 'rules', questionId, question, requirements: [{ id: 'REQ-001', statement: 'The system shall load each update within one business day of receipt.' }], sources: [], prompt, example,
  readings: { A: { label: a[0], example: a[1], result: a[2], answer: `${a[0]}.` }, B: { label: b[0], example: b[1], result: b[2], answer: `${b[0]}.` } },
  blocking: false, assumed: false, role: 'Operations Lead', holds: [], alsoAsked: [], state: 'ready', dealtAt: now(),
});
let dealt = false;
const cards = [
  make('m1', 'Q-01', 'Does one business day end at the same time or at the end of the day?', 'A file arrives on Friday at 18:00. Is it due by Monday at 18:00, or by the end of Monday?', 'A file arrives on Friday at 18:00 and is loaded on Monday at 20:00.', ['The same time on the next business day', 'It was due on Monday at 18:00.', 'Two hours late'], ['The end of the next business day', 'It was due by the end of Monday.', 'On time']),
  make('m2', 'Q-02', 'Is the record count counted by the system, or taken from the trailer?', 'Is the record count counted, or copied from the trailer?', 'The trailer says 1,000 records. The file holds 998.', ['Counted by the system', 'The system counts the records.', '998 is recorded'], ['Taken from the trailer', 'The system copies the number.', '1,000 is recorded']),
];
export function deck(): QuickDeck {
  const list = dealt ? cards : []; const n = (s: QuickCard['state']) => list.filter((c) => c.state === s).length;
  return {
    projectKey: 'MOCK', generatedAt: now(), dealt, cards: [...list].sort((a, b) => Number(b.state === 'ready') - Number(a.state === 'ready')), notSuited: [],
    counts: { ready: n('ready'), picked: n('picked'), flagged: n('flagged'), skipped: n('skipped'), stale: 0, dealt: list.length, unsettled: cards.length - n('picked'), toDeal: dealt ? 0 : cards.length },
    work: { heldStories: 0, heldPoints: 0, releasedStories: 0, releasedPoints: 0 }, model: { available: false, questions: 0 },
  };
}
export const count = () => ({ ready: deck().counts.ready, dealt });
export function deal(): QuickDeck { dealt = true; return deck(); }
export function act(id: string, what: CardAct, body: { reading?: ReadingKey; note?: string }): QuickDeck {
  const c = cards.find((x) => x.id === id); if (!c) return deck();
  delete c.pick; delete c.flag;
  c.state = what === 'pick' ? 'picked' : what === 'flag' ? 'flagged' : what === 'skip' ? 'skipped' : 'ready';
  if (what === 'pick') c.pick = { reading: body.reading ?? 'A', by: 'You', byRole: 'author', at: now(), mine: true, questionId: c.questionId!, added: false, released: { stories: 0, points: 0, stillHeld: 0, stillHeldBy: [] } };
  if (what === 'flag') c.flag = { by: 'You', byRole: 'author', at: now(), ...(body.note ? { note: body.note } : {}) };
  return deck();
}
