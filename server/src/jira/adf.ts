// Atlassian Document Format builders (see RESEARCH.md for the node rules used here).
// List items and table cells always wrap their text in a paragraph.

export interface AdfNode { type: string; attrs?: Record<string, unknown>; content?: AdfNode[]; text?: string; marks?: { type: string }[] }
export interface AdfDoc { version: 1; type: 'doc'; content: AdfNode[] }

/** A simple description structure that renders to ADF and to plain text the same way. */
export type Block =
  | { t: 'h'; level: 1 | 2 | 3 | 4 | 5 | 6; text: string }
  | { t: 'p'; text: string }
  | { t: 'list'; items: string[] }
  | { t: 'table'; columns: string[]; rows: string[][] };

export function text(s: string, bold = false): AdfNode {
  const n: AdfNode = { type: 'text', text: s };
  if (bold) n.marks = [{ type: 'strong' }];
  return n;
}

/** Paragraph from a string; embedded newlines become hardBreaks. Empty text gives an empty paragraph. */
export function paragraph(s: string, bold = false): AdfNode {
  const parts = s.split(/\r?\n/);
  const content: AdfNode[] = [];
  parts.forEach((p, i) => {
    if (i > 0) content.push({ type: 'hardBreak' });
    if (p) content.push(text(p, bold));
  });
  return content.length ? { type: 'paragraph', content } : { type: 'paragraph' };
}

export function heading(level: 1 | 2 | 3 | 4 | 5 | 6, s: string): AdfNode {
  return { type: 'heading', attrs: { level }, content: s ? [text(s)] : [] };
}

export function bulletList(items: string[]): AdfNode {
  return { type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [paragraph(i)] })) };
}

export function table(columns: string[], rows: string[][]): AdfNode {
  const head: AdfNode = { type: 'tableRow', content: columns.map((c) => ({ type: 'tableHeader', attrs: {}, content: [paragraph(c, true)] })) };
  const body = rows.map((r) => ({ type: 'tableRow', content: columns.map((_, i) => ({ type: 'tableCell', attrs: {}, content: [paragraph(r[i] ?? '')] })) }));
  return { type: 'table', attrs: { isNumberColumnEnabled: false, layout: 'default' }, content: [head, ...body] };
}

export function doc(content: AdfNode[]): AdfDoc {
  return { version: 1, type: 'doc', content: content.length ? content : [paragraph('')] };
}

export function blocksToAdf(blocks: Block[]): AdfDoc {
  return doc(blocks.map((b) => {
    if (b.t === 'h') return heading(b.level, b.text);
    if (b.t === 'p') return paragraph(b.text);
    if (b.t === 'list') return bulletList(b.items);
    return table(b.columns, b.rows);
  }));
}

/** Plain text rendering of the same blocks (CSV Description column and diffs). */
export function blocksToText(blocks: Block[]): string {
  const out: string[] = [];
  for (const b of blocks) {
    if (b.t === 'h') out.push(b.text);
    else if (b.t === 'p') out.push(b.text);
    else if (b.t === 'list') out.push(b.items.map((i) => `- ${i}`).join('\n'));
    else out.push([b.columns.join(' | '), ...b.rows.map((r) => r.join(' | '))].join('\n'));
  }
  return out.join('\n\n');
}

/**
 * Escapes text for Jira wiki markup (what the CSV importer renders the Description with):
 * brackets and braces would become links and macros, and a line starting with #, *, - or "h1."
 * would become a list, a rule or a heading.
 */
export function escapeWiki(s: string): string {
  return String(s ?? '').split(/\r?\n/).map((line) => {
    let l = line.replace(/([[\]{}])/g, '\\$1');
    l = l.replace(/^(\s*)([#*-])/, '$1\\$2');
    l = l.replace(/^(\s*)(h[1-6]|bq)\./, '$1$2\\.');
    return l;
  }).join('\n');
}

function wikiCell(s: string): string {
  const v = escapeWiki(s).replace(/\|/g, '\\|').replace(/\n/g, ' \\\\ ');
  return v.trim() ? v : ' ';
}

/** Jira wiki markup rendering of the blocks, for the CSV Description column (Cloud and Data Center importers). */
export function blocksToWiki(blocks: Block[]): string {
  const out: string[] = [];
  for (const b of blocks) {
    if (b.t === 'h') out.push(`h${b.level}. ${escapeWiki(b.text).replace(/\n/g, ' ')}`);
    else if (b.t === 'p') out.push(escapeWiki(b.text));
    else if (b.t === 'list') out.push(b.items.map((i) => `* ${escapeWiki(i).replace(/\n/g, ' ')}`).join('\n'));
    else out.push([`||${b.columns.map(wikiCell).join('||')}||`, ...b.rows.map((r) => `|${b.columns.map((_, i) => wikiCell(r[i] ?? '')).join('|')}|`)].join('\n'));
  }
  return out.join('\n\n');
}

/** Plain text from plain text: paragraphs split on blank lines. */
export function textToAdf(s: string): AdfDoc {
  return doc(s.split(/\r?\n\s*\r?\n/).map((p) => paragraph(p.trim())));
}

/**
 * Flatten any ADF document to comparable text: block boundaries become newlines, whitespace is
 * normalised. Used to compare Jira's stored description with the planned one, since Jira may
 * normalise the ADF it stores (extra attrs, merged text nodes).
 */
export function adfToText(node: unknown): string {
  const lines: string[] = [];
  let cur = '';
  const flush = () => { if (cur.trim()) lines.push(cur.trim()); cur = ''; };
  const walk = (n: unknown, sep: string) => {
    if (!n || typeof n !== 'object') return;
    const a = n as AdfNode;
    if (a.type === 'text') { cur += a.text ?? ''; return; }
    if (a.type === 'hardBreak') { flush(); return; }
    const kids = Array.isArray(a.content) ? a.content : [];
    if (a.type === 'tableRow') {
      const cells = kids.map((c) => adfToText(c).replace(/\n/g, ' '));
      flush(); lines.push(cells.join(' | ')); return;
    }
    for (const k of kids) walk(k, sep);
    if (['paragraph', 'heading', 'listItem', 'codeBlock', 'blockquote'].includes(a.type)) flush();
  };
  if (typeof node === 'string') return normaliseText(node);
  walk(node, '\n');
  flush();
  return normaliseText(lines.join('\n'));
}

export function normaliseText(s: string): string {
  return s.replace(/\r\n/g, '\n').split('\n').map((l) => l.replace(/^- /, '').replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}
