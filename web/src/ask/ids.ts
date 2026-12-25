// Item ids inside prose and table cells. The shapes come from the server's id allocation
// (server/src/db/defaults.ts ID_FORMAT and BACKLOG_FORMAT, and nextId in server/src/db/repo.ts):
// REQ-012, Q-07, TC-0104, STO-031, CAP-2.1 (and CAP-2.1-2 when a number is taken), SEC-tech-spec-01.
// Only these prefixes and the ids an answer lists are links, so "UTF-8" and "ISO-8601" stay words.
import type { NodeKind } from '@shared/types.ts';

const PREFIX: Record<string, NodeKind> = {
  REQ: 'requirement', CMP: 'component', TC: 'test', RSK: 'risk', Q: 'question', IF: 'interface', DE: 'data-element',
  MAP: 'mapping', FLW: 'flow', TRM: 'term', DEF: 'defect', EPI: 'backlog', FEA: 'backlog', STO: 'backlog', SUB: 'backlog',
};
const SHAPE = `(?:${Object.keys(PREFIX).join('|')})-\\d{1,6}|CAP-\\d+(?:\\.\\d+)*(?:-\\d+)?|SEC-(?:[A-Za-z0-9]+-)*\\d{2,}`;
const WHOLE = new RegExp(`^(?:${SHAPE})$`);
const quote = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The kind an id stands for, from its prefix alone. */
export function kindOfId(id: string): NodeKind | undefined {
  if (!WHOLE.test(id)) return undefined;
  if (id.startsWith('CAP-')) return 'capability';
  if (id.startsWith('SEC-')) return 'section';
  return PREFIX[id.slice(0, id.indexOf('-'))];
}
export const isItemId = (s: string) => WHOLE.test(s);

export type IdPart = { id: string } | { text: string };
/** Cuts a run of text into words and item ids. `extra`: more ids to accept (the ones the answer refers to). */
export function splitIds(text: string, extra: Iterable<string> = []): IdPart[] {
  const more = [...extra].filter((x) => x.length > 1 && !WHOLE.test(x)).sort((a, b) => b.length - a.length).map(quote);
  const re = new RegExp(`(?<![\\w-])(?:${[...more, SHAPE].join('|')})(?![\\w-]|\\.\\d)`, 'g');
  const out: IdPart[] = [];
  let at = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    out.push({ id: m[0] });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}
