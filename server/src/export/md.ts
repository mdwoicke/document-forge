// Markdown export: linked contents at the top, assumptions and questions as quoted callouts, mermaid fenced blocks.
import type { DocModel } from '../../../shared/types.ts';
import { INTERNAL_LINE, TONE_LABEL, STEP_COLUMNS, stepRows, flowForMermaid, versionOf, dateOf, cleanRefs, compactRefs, prepareTable, headingsAbove, type ExportOptions } from './common.ts';

/** GitHub-style heading anchor. */
export function slugAnchor(text: string): string {
  return text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
}

function esc(s: string): string {
  return (s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}

/** Compact sources after a block: no section ids, nothing the block already shows, long lists shortened. */
function refs(r?: string[], visible: string[] = []): string {
  const c = cleanRefs(r, visible);
  return c.length ? ` _[${compactRefs(c)}]_` : '';
}

function pipeTable(columns: string[], rows: string[][]): string[] {
  const out = [`| ${columns.map(esc).join(' | ')} |`, `| ${columns.map(() => '---').join(' | ')} |`];
  for (const r of rows) out.push(`| ${columns.map((_, i) => esc(r[i] ?? '')).join(' | ')} |`);
  return out;
}

export function exportMarkdown(model: DocModel, opts: ExportOptions): string {
  const lines: string[] = [];
  lines.push(`# ${model.title}`, '');
  lines.push(`**Project:** ${opts.projectName} (${opts.projectKey}) · **Version:** ${versionOf(model, opts)} · **Date:** ${dateOf(model, opts)}`, '');
  lines.push(`_${INTERNAL_LINE}_`, '');

  // anchors: the title (h1) and "Contents" take the first slugs, as on GitHub
  const used = new Map<string, number>();
  const anchor = (text: string) => {
    const base = slugAnchor(text);
    const n = used.get(base);
    used.set(base, (n ?? -1) + 1);
    return n === undefined ? base : `${base}-${n + 1}`;
  };
  anchor(model.title);
  anchor('Contents');
  const headings = model.blocks.filter((b) => b.t === 'h').map((b) => ({ b, a: anchor(b.text) }));

  lines.push('## Contents', '');
  if (!headings.length) lines.push('This document has no sections.', '');
  for (const { b, a } of headings) lines.push(`${'  '.repeat(b.level - 1)}- [${b.text}](#${a})`);
  lines.push('');

  model.blocks.forEach((b, i) => {
    switch (b.t) {
      case 'h':
        lines.push(`${'#'.repeat(b.level + 1)} ${b.text}`, '');
        break;
      case 'p':
        lines.push(b.assumption ? `> **Assumption:** ${b.text}${refs(b.refs, [b.text, ...headingsAbove(model.blocks, i)])}` : `${b.text}${refs(b.refs, [b.text, ...headingsAbove(model.blocks, i)])}`, '');
        break;
      case 'list':
        b.items.forEach((it, n) => lines.push(`${b.ordered ? `${n + 1}.` : '-'} ${it.assumption ? '**Assumption:** ' : ''}${it.text}`));
        {
          const note = refs(b.items.flatMap((it) => it.refs ?? []), [...b.items.map((it) => it.text), ...headingsAbove(model.blocks, i)]);
          if (note) lines.push('', `Sources:${note}`);
        }
        lines.push('');
        break;
      case 'table': {
        const t = prepareTable(b, headingsAbove(model.blocks, i));
        const rows = t.rows.map((r) => {
          const cells = [...r.cells];
          if (r.assumption) cells[0] = `${cells[0] ?? ''} (${b.amberMark ?? 'assumption'})`;
          return cells;
        });
        lines.push(...pipeTable(t.columns, rows), '');
        break;
      }
      case 'mermaid': {
        lines.push('```mermaid', b.code, '```', '');
        const flow = flowForMermaid(model.blocks, i, opts);
        if (flow) lines.push(...pipeTable(STEP_COLUMNS, stepRows(flow)), '');
        break;
      }
      case 'callout': {
        const text = b.text.split(/\r?\n/).join('\n> ');
        lines.push(`> **${TONE_LABEL[b.tone] ?? 'Note'}:** ${text}${refs(b.refs, [b.text, ...headingsAbove(model.blocks, i)])}`, '');
        break;
      }
    }
  });
  return lines.join('\n').replace(/\n{3,}/g, '\n\n');
}
