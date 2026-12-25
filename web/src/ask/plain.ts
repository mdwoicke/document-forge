// An answer as plain text, for the Copy button.
import type { AskAnswer, AskBlock } from '@shared/ask.ts';
import { plainMd } from './md.ts';
import { num, withUnit } from './charts/math.ts';

const cut = (shown: number, total: number | undefined, what: string) => (total && total > shown ? [`(showing ${num(shown)} of ${num(total)} ${what})`] : []);
const lines = (title: string | undefined, rows: string[]) => [...(title ? [title] : []), ...rows].join('\n');

export function blockText(b: AskBlock): string {
  switch (b.type) {
    case 'text': case 'callout': return plainMd(b.md);
    case 'stats': return b.items.map((i) => `${i.label}: ${i.value}${i.note ? ` (${i.note})` : ''}`).join('\n');
    case 'bars': return lines(b.title, b.data.map((d) => `- ${d.label}: ${withUnit(d.value, b.unit)}${d.note ? ` (${d.note})` : ''}`));
    case 'ring': return lines(b.title, b.data.map((d) => `- ${d.label}: ${num(d.value)}${d.note ? ` (${d.note})` : ''}`));
    case 'stacked': return lines(b.title, b.categories.map((c, i) => `- ${c}: ${b.series.map((s) => `${s.label} ${num(s.values[i] ?? 0)}`).join(', ')}`));
    case 'line': return lines(b.title, b.x.map((x, i) => `- ${x}: ${b.series.map((s) => `${s.label} ${s.values[i] == null ? 'no value' : withUnit(s.values[i]!, b.unit)}`).join(', ')}`));
    case 'stages': return b.items.map((s) => `${s.n}. ${s.label}: ${s.state.replace('-', ' ')}`).join('\n');
    case 'table': return lines(b.title, [b.columns.map((c) => c.label).join('\t'), ...b.rows.map((r) => b.columns.map((c) => r[c.key] ?? '').join('\t')), ...cut(b.rows.length, b.total, 'rows')]);
    case 'items': return lines(b.title, [...b.items.map((i) => `- ${i.id} ${i.title}${i.status ? ` [${i.status}]` : ''}${i.note ? ` (${i.note})` : ''}`), ...cut(b.items.length, b.total, 'items')]);
    case 'mermaid': return lines(b.title, [b.code]);
    case 'quote': return `"${b.text}"\n${quoteSource(b)}`;
    default: return '';
  }
}
export const quoteSource = (q: Extract<AskBlock, { type: 'quote' }>) => [q.docName, q.section, q.sentenceIdx !== undefined ? `sentence ${q.sentenceIdx}` : undefined].filter(Boolean).join(', ');

export function answerText(a: AskAnswer): string {
  return [a.question, a.notice, ...a.blocks.map(blockText)].filter(Boolean).join('\n\n');
}
/** The first words of an answer, for the screen reader's announcement. */
export function answerLead(a: AskAnswer, max = 280): string {
  const t = a.blocks.filter((b) => b.type === 'text' || b.type === 'callout' || b.type === 'stats').map(blockText).join('. ').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max).replace(/\s\S*$/, '')}…` : t;
}
