// Building a pack: the items on offer for one kind and audience, the document model for a set of items, and a
// person's wording edits applied on top of it. Block ids are `share-pack:<h|p|table>:<section key>`, fixed per kind
// (see each renderer), so the same pack inputs always give the same ids and edits can be keyed by them.
import type { DocBlock } from '../../../shared/types.ts';
import type { PackAudience, PackEdits, PackItem, PackKind, PackModel, SharePack } from '../../../shared/share.ts';
import type { Graph } from '../docs/graph.ts';
import { DocBuilder } from '../docs/builder.ts';
import { type Candidate, type PackSpec, PACK_TYPE, byRef } from './common.ts';
import { questionCandidates, renderQuestions } from './questions.ts';
import { assumptionCandidates, renderAssumptions } from './assumptions.ts';
import { decisionCandidates, renderDecisions } from './decisions.ts';
import { wordingCandidates, renderWording } from './wording.ts';
import { partnerCandidates, renderPartner } from './partner.ts';
import { combinedCandidates, renderCombined } from './combined.ts';

export const PACK_KINDS: PackKind[] = ['combined', 'questions', 'assumptions', 'decisions', 'wording', 'partner'];

export class ShareError extends Error {
  code: 'not-found' | 'invalid' | 'conflict';
  constructor(code: ShareError['code'], message: string) { super(message); this.code = code; }
}

const CANDIDATES: Record<PackKind, (g: Graph) => Candidate[]> = {
  questions: questionCandidates, assumptions: assumptionCandidates, decisions: decisionCandidates, wording: wordingCandidates, partner: partnerCandidates, combined: combinedCandidates,
};
const RENDER = { questions: renderQuestions, assumptions: renderAssumptions, decisions: renderDecisions, wording: renderWording, partner: renderPartner, combined: renderCombined };

/** Every audience with something to ask for one kind of pack, with the items it would carry now. */
export function candidates(g: Graph, kind: PackKind): Candidate[] {
  return CANDIDATES[kind](g);
}

/** The audience kind of a stored key. */
export function audienceKindOf(key: string): PackAudience['kind'] {
  return key === 'author' ? 'author' : key.startsWith('party:') ? 'party' : 'role';
}

export interface BuildInput {
  kind: PackKind; audienceKey: string; ref: string; projectName: string; projectId: string;
  /** ISO date-time the pack is dated. */
  date: string;
  replyBy?: string; note?: string; from?: string;
  /** Only these refs of what is on offer (ignored when `items` is given). */
  refs?: string[];
  /** A saved pack's snapshot: render exactly these items. */
  items?: PackItem[];
  audienceLabel?: string;
}

export interface Built { model: PackModel; items: PackItem[]; audienceLabel: string; audienceKind: PackAudience['kind'] }

/** Build a pack: the items on offer for the audience (or the stored items), and its document model. */
export function buildPack(g: Graph, input: BuildInput): Built {
  if (!PACK_KINDS.includes(input.kind)) throw new ShareError('invalid', `There is no kind of pack called "${String(input.kind)}".`);
  let items: PackItem[];
  let label = input.audienceLabel;
  const audienceKind = audienceKindOf(input.audienceKey);
  if (input.items) {
    items = input.items;
    if (!label) label = candidates(g, input.kind).find((c) => c.key === input.audienceKey)?.label ?? input.audienceKey;
  } else {
    const c = candidates(g, input.kind).find((x) => x.key === input.audienceKey);
    if (!c) throw new ShareError('not-found', `Nothing is waiting for "${input.audienceKey}" in a ${input.kind} pack right now.`);
    label = c.label;
    if (input.refs) {
      const want = new Set(input.refs.map((r) => r.trim().toUpperCase()));
      items = c.items.filter((i) => want.has(i.ref.toUpperCase()));
      const unknown = input.refs.filter((r) => !c.items.some((i) => i.ref.toUpperCase() === r.trim().toUpperCase()));
      if (unknown.length) throw new ShareError('invalid', `These references are not on offer for ${c.label}: ${unknown.join(', ')}.`);
    } else items = c.items;
    if (!items.length) throw new ShareError('invalid', 'Choose at least one item for the pack.');
  }
  items = items.slice().sort(byRef);
  const spec: PackSpec = {
    ref: input.ref, kind: input.kind, audienceKey: input.audienceKey, audienceLabel: label!, audienceKind,
    projectName: input.projectName, date: input.date.slice(0, 10), replyBy: input.replyBy, note: input.note, from: input.from,
  };
  const b = new DocBuilder(PACK_TYPE, g);
  const head = RENDER[input.kind](b, g, spec, items);
  const model: PackModel = {
    type: PACK_TYPE, pack: head, title: head.title, projectId: input.projectId, version: 1, generatedAt: input.date,
    blocks: b.blocks, stale: false, staleRefs: [], stats: { cited: 0, assumptions: 0, edited: 0 }, compact: true,
  };
  return { model, items, audienceLabel: label!, audienceKind };
}

/** The model of a saved pack, from the graph for its stored items, with its edits applied. */
export function packModel(g: Graph, pack: SharePack, projectName: string): PackModel {
  const built = buildPack(g, {
    kind: pack.kind, audienceKey: pack.audienceKey, audienceLabel: pack.audienceLabel, ref: pack.id, projectName, projectId: pack.projectId,
    date: pack.createdAt, replyBy: pack.replyBy, note: pack.note, from: pack.from, items: pack.items,
  });
  return applyEdits(built.model, pack.edits).model;
}

export interface EditResult { model: PackModel; /** Edit keys not applied: protected cells, and blocks or cells that no longer exist. */ ignored: string[] }

/**
 * A person's wording edits on top of a generated pack. Header fields, 'p'/'h'/'callout' text by block id, and table
 * cells keyed `${blockId}:${item ref}:${column index}`. A table's ref column, answer columns and choice column are
 * never edited (the reply import depends on them); edits to blocks or rows that no longer exist are ignored.
 */
export function applyEdits(model: PackModel, edits?: PackEdits): EditResult {
  const ignored: string[] = [];
  if (!edits) return { model, ignored };
  const out: PackModel = { ...model, pack: { ...model.pack }, blocks: model.blocks.map((b) => (b.t === 'table' ? { ...b, rows: b.rows.map((r) => ({ ...r, cells: [...r.cells] })) } : { ...b })) as DocBlock[] };
  const h = edits.header ?? {};
  const str = (v: unknown) => typeof v === 'string' && v.trim() ? v.trim() : undefined;
  if (str(h.title)) { out.pack.title = str(h.title)!; out.title = out.pack.title; }
  if (str(h.ask)) out.pack.ask = str(h.ask)!;
  if (typeof h.note === 'string') { if (h.note.trim()) out.pack.note = h.note.trim(); else delete out.pack.note; }
  if (Array.isArray(h.howToReply)) {
    const steps = h.howToReply.filter((s): s is string => typeof s === 'string' && !!s.trim()).map((s) => s.trim());
    if (steps.length) out.pack.howToReply = steps;
  }
  for (const [id, text] of Object.entries(edits.blocks ?? {})) {
    const b = out.blocks.find((x) => x.id === id);
    if (!b || (b.t !== 'p' && b.t !== 'h' && b.t !== 'callout') || typeof text !== 'string' || !text.trim()) { ignored.push(id); continue; }
    b.text = text.trim();
  }
  for (const [key, text] of Object.entries(edits.cells ?? {})) {
    const t = out.blocks.find((x) => x.t === 'table' && key.startsWith(`${x.id}:`));
    if (!t || t.t !== 'table' || typeof text !== 'string') { ignored.push(key); continue; }
    const rest = key.slice(t.id.length + 1);
    const cut = rest.lastIndexOf(':');
    const ref = rest.slice(0, cut), col = Number(rest.slice(cut + 1));
    const refCol = t.reply?.refColumn ?? 0;
    const protectedCols = new Set([refCol, ...(t.reply?.answerColumns ?? []), ...(t.reply?.choiceColumn !== undefined ? [t.reply.choiceColumn] : [])]);
    const row = t.rows.find((r) => r.cells[refCol] === ref);
    if (cut < 0 || !row || !Number.isInteger(col) || col < 0 || col >= t.columns.length || protectedCols.has(col)) { ignored.push(key); continue; }
    row.cells[col] = text;
  }
  return { model: out, ignored };
}
