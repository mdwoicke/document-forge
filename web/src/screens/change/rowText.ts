// A requirements-table row reads "Req ID: BR-002; Requirement: The system shall ...; Priority: Must". For display,
// keep only the requirement text and the row id as a small tag. Prose passes through unchanged.
// (The server applies the same rule in server/src/pipeline/ripple.ts.)
import type { Sentence } from '@shared/types.ts';

const LABEL = /^[A-Z][A-Za-z0-9 ()/.,'-]{0,40}:\s/;

export function rowText(s: Pick<Sentence, 'text'> & Partial<Pick<Sentence, 'table'>>): { ref?: string; text: string } {
  let pairs: [string, string][] | undefined;
  if (s.table && s.table.headers.length && s.table.headers.length === s.table.cells.length) pairs = s.table.headers.map((h, i) => [h, s.table!.cells[i]]);
  else {
    const parts = s.text.split(/;\s+(?=[A-Z][A-Za-z0-9 ()/.,'-]{0,40}:\s)/);
    if (parts.length > 1 && parts.every((x) => LABEL.test(x))) pairs = parts.map((x) => { const i = x.indexOf(':'); return [x.slice(0, i), x.slice(i + 1).trim()]; });
  }
  if (!pairs) return { text: s.text };
  const ref = pairs.find(([h, v]) => /\b(req(uirement)?\s*)?id\b/i.test(h) && /^[A-Z]{1,6}-?\d+/.test(v.trim()))?.[1].trim();
  const body = pairs.find(([h]) => /^(requirement|description|statement|rule)$/i.test(h.trim()))?.[1]
    ?? [...pairs].filter(([h]) => !/\bid\b/i.test(h)).sort((a, b) => b[1].length - a[1].length)[0]?.[1];
  return { ...(ref ? { ref } : {}), text: (body ?? s.text).trim() };
}
