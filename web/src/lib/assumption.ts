// Helpers for stating what is assumed on a question. A question accepted "as an assumption" with nothing stated
// leaves the requirements it touches standing as written, so those requirements are what a person picks from.
export interface Choice { id: string; statement: string }

/** The requirements to offer for a question: the ones linked to it first, then any other ids its text names. */
export function requirementIdsFor(question: string, linked: { id: string; kind: string }[][], limit = 8): string[] {
  const ids = linked.flat().filter((n) => n.kind === 'requirement').map((n) => n.id);
  for (const m of question.matchAll(/\bREQ-\d+\b/g)) ids.push(m[0]);
  const named = new Set(Array.from(question.matchAll(/\bREQ-\d+\b/g), (m) => m[0]));
  const unique = [...new Set(ids)];
  // ids the question names come first, in number order; the rest follow
  const order = (id: string) => (named.has(id) ? 0 : 1);
  return unique.sort((a, b) => order(a) - order(b) || a.localeCompare(b, 'en', { numeric: true })).slice(0, limit);
}

/** The line a choice puts in the box. */
export const choiceText = (c: Choice): string => `${c.id} applies as written: ${c.statement.trim()}`;

/** Add a choice to what is already typed, once. */
export function addChoice(text: string, c: Choice): string {
  const line = choiceText(c);
  if (text.includes(line)) return text;
  return text.trim() ? `${text.trim()}\n${line}` : line;
}
