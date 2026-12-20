// Pure helpers for the Share screen: wording edits on a pack (the same rules the server applies), protected cells,
// dates, and the review defaults for an imported reply.
import type { DocBlock } from '@shared/types.ts';
import type { PackEdits, PackModel, PackKind, ReplyRow, ReplyTableHint } from '@shared/share.ts';

export const KIND_LABEL: Record<PackKind, string> = {
  combined: 'Combined', questions: 'Questions', assumptions: 'Assumptions to confirm', decisions: 'Decisions', wording: 'Wording', partner: 'Outside party',
};
export const ITEM_NOUN: Record<PackKind, [string, string]> = {
  combined: ['item', 'items'], questions: ['question', 'questions'], assumptions: ['assumption', 'assumptions'], decisions: ['decision', 'decisions'], wording: ['requirement', 'requirements'], partner: ['item', 'items'],
};
/** "12 questions, 6 decisions" for a combined pack's sections. */
export function sectionText(s: Partial<Record<PackKind, number>> | undefined): string | undefined {
  if (!s) return undefined;
  const words: [PackKind, string, string][] = [['questions', 'question', 'questions'], ['assumptions', 'assumption to confirm', 'assumptions to confirm'], ['decisions', 'decision', 'decisions']];
  const parts = words.filter(([k]) => s[k]).map(([k, one, many]) => `${s[k]} ${s[k] === 1 ? one : many}`);
  return parts.length ? parts.join(', ') : undefined;
}

export const STATUS_LABEL = { prepared: 'Prepared', 'reply-imported': 'Reply imported', closed: 'Closed' } as const;

type TableBlock = Extract<DocBlock, { t: 'table' }>;

/** The edit key of one table cell: `${blockId}:${item ref}:${column}`. */
export const cellKey = (blockId: string, ref: string, col: number) => `${blockId}:${ref}:${col}`;

/** Why a cell cannot be edited, or undefined when it can. */
export function lockReason(hint: ReplyTableHint | undefined, col: number): string | undefined {
  if (!hint) return undefined;
  if (col === hint.refColumn) return 'Reference: replies are matched back by it, so it stays as printed.';
  if (hint.answerColumns.includes(col)) return 'Answer space: left empty for the recipient.';
  if (col === hint.choiceColumn) return 'Tick choices: printed as they are so the reply can be read back.';
  return undefined;
}

/** The ref of a reply-table row, from the hint's reference column. */
export const rowRef = (b: TableBlock, cells: string[]) => cells[b.reply?.refColumn ?? 0] ?? '';

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && !!v.trim();

/** Apply wording edits to a pack model, as the server does for preview and export. */
export function applyEdits(model: PackModel, edits?: PackEdits): PackModel {
  if (!edits) return model;
  const out: PackModel = {
    ...model, pack: { ...model.pack },
    blocks: model.blocks.map((b) => (b.t === 'table' ? { ...b, rows: b.rows.map((r) => ({ ...r, cells: [...r.cells] })) } : { ...b })) as DocBlock[],
  };
  const h = edits.header ?? {};
  if (nonEmpty(h.title)) { out.pack.title = h.title.trim(); out.title = out.pack.title; }
  if (nonEmpty(h.ask)) out.pack.ask = h.ask.trim();
  if (typeof h.note === 'string') { if (h.note.trim()) out.pack.note = h.note.trim(); else delete out.pack.note; }
  if (Array.isArray(h.howToReply)) { const steps = h.howToReply.filter(nonEmpty).map((s) => s.trim()); if (steps.length) out.pack.howToReply = steps; }
  for (const [id, text] of Object.entries(edits.blocks ?? {})) {
    const b = out.blocks.find((x) => x.id === id);
    if (b && (b.t === 'p' || b.t === 'h' || b.t === 'callout') && nonEmpty(text)) b.text = text.trim();
  }
  for (const [key, text] of Object.entries(edits.cells ?? {})) {
    const t = out.blocks.find((x) => x.t === 'table' && key.startsWith(`${x.id}:`)) as TableBlock | undefined;
    if (!t || typeof text !== 'string') continue;
    const rest = key.slice(t.id.length + 1);
    const cut = rest.lastIndexOf(':');
    const ref = rest.slice(0, cut), col = Number(rest.slice(cut + 1));
    const row = t.rows.find((r) => rowRef(t, r.cells) === ref);
    if (cut < 0 || !row || !Number.isInteger(col) || col < 0 || col >= t.columns.length || lockReason(t.reply, col)) continue;
    row.cells[col] = text;
  }
  return out;
}

/** Edits with empty sections dropped; undefined when nothing is edited. */
export function tidyEdits(e: PackEdits): PackEdits | undefined {
  const header = Object.fromEntries(Object.entries(e.header ?? {}).filter(([, v]) => v !== undefined));
  const out: PackEdits = {};
  if (Object.keys(header).length) out.header = header as PackEdits['header'];
  if (e.blocks && Object.keys(e.blocks).length) out.blocks = e.blocks;
  if (e.cells && Object.keys(e.cells).length) out.cells = e.cells;
  return Object.keys(out).length ? out : undefined;
}

export function editCount(e?: PackEdits): number {
  if (!e) return 0;
  return Object.keys(e.header ?? {}).length + Object.keys(e.blocks ?? {}).length + Object.keys(e.cells ?? {}).length;
}

/** An ISO date `n` working days (Monday to Friday) after `from`. */
export function workingDaysFrom(from: Date, n: number): string {
  const d = new Date(Date.UTC(from.getFullYear(), from.getMonth(), from.getDate()));
  let left = n;
  while (left > 0) { d.setUTCDate(d.getUTCDate() + 1); const w = d.getUTCDay(); if (w !== 0 && w !== 6) left--; }
  return d.toISOString().slice(0, 10);
}

/** "prepared today", "prepared 3 days ago". */
export function preparedAgo(iso: string, now = new Date()): string {
  const days = Math.floor((Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(new Date(iso).getFullYear(), new Date(iso).getMonth(), new Date(iso).getDate())) / 86_400_000);
  if (days <= 0) return 'prepared today';
  if (days === 1) return 'prepared yesterday';
  return `prepared ${days} days ago`;
}

export const longDate = (iso?: string) => (iso ? new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '');

/** Whether a review row starts ticked: only open rows that came back with something and carry no warning. */
export function tickedByDefault(r: ReplyRow): boolean {
  if (r.appliedAt) return false;
  if (r.state !== 'open') return false;
  if (r.warning) return false;
  if (!r.reply.trim() && !r.choice) return false;
  if (r.current && r.itemKind === 'question' && !/^Assumed|^Accepted as an assumption/.test(r.current)) return false;
  return true;
}

/** The choices a reviewer can pick for an item kind. */
export function choicesFor(kind: ReplyRow['itemKind']): string[] {
  switch (kind) {
    case 'assumption': return ['Confirm', 'Correct'];
    case 'wording': return ['Accept', 'Correct'];
    case 'decision': return ['A', 'B', 'Neither'];
    default: return [];
  }
}
