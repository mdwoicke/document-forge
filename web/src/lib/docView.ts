// How the Intake document viewer lays out a document's sentences. Kept free of app state so it can be tested alone.
import type { Sentence } from '@shared/types.ts';

/** Sentences grouped the way a reader expects: headings, bullet runs, tables and paragraphs. */
export type ViewBlock =
  | { kind: 'heading'; s: Sentence; level: number }
  | { kind: 'list' | 'rows' | 'para'; items: Sentence[] }
  | { kind: 'table'; headers: string[]; items: Sentence[] };

const sameHeaders = (a: string[], b: string[]) => a.length === b.length && a.every((h, i) => h === b[i]);

export function viewBlocks(sentences: Sentence[]): ViewBlock[] {
  const out: ViewBlock[] = [];
  for (const s of [...sentences].sort((a, b) => a.idx - b.idx)) {
    if (s.kind === 'heading') { out.push({ kind: 'heading', s, level: Math.min(3, Math.max(1, s.sectionPath.length || 1)) }); continue; }
    const last = out[out.length - 1];
    // a table row that kept its cells is drawn as a real table, joined to the rows above with the same columns
    if (s.table && s.table.headers.length > 1 && s.table.cells.length === s.table.headers.length) {
      if (last && last.kind === 'table' && sameHeaders(last.headers, s.table.headers)) last.items.push(s);
      else out.push({ kind: 'table', headers: s.table.headers, items: [s] });
      continue;
    }
    const kind = s.kind === 'list-item' ? 'list' : s.kind === 'table-row' || s.kind === 'cell' || s.kind === 'shape' ? 'rows' : 'para';
    if (last && last.kind === kind) last.items.push(s); else out.push({ kind, items: [s] });
  }
  return out;
}

/** True when the sentence contains every word typed (any order, any case), or is the sentence number typed (S-12). */
export function matches(s: Sentence, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const t = s.text.toLowerCase();
  return words.every((w) => t.includes(w) || `s-${s.idx}` === w);
}

/** The blocks to show for a search: matching sentences, each under its heading; headings with nothing under them are dropped. */
export function searchBlocks(sentences: Sentence[], query: string): ViewBlock[] {
  if (!query.trim()) return viewBlocks(sentences);
  const b = viewBlocks(sentences.filter((s) => s.kind === 'heading' || matches(s, query)));
  return b.filter((x, i) => x.kind !== 'heading' || (b[i + 1] !== undefined && b[i + 1].kind !== 'heading'));
}
