// Builds the numbered-sentence payloads the model reads, and the label map back to sentence ids.
import type { Ctx } from '../context.ts';
import type { GraphNode, RequirementData, Sentence, SourceDoc, SourceDocType } from '../../../shared/types.ts';
import { currentSentences, reqLine, type RefMap } from './common.ts';

export interface DocSlice { letter: string; doc: SourceDoc; versionId: string; sha: string; sentences: Sentence[] }

/** Label shown to the model: primary doc "S-12", supporting docs "B:S-4". */
export function labelFor(letter: string, idx: number): string {
  return letter === 'A' ? `S-${idx}` : `${letter}:S-${idx}`;
}

/** The primary doc (letter A) plus supporting docs of the given types (B, C, ... in a stable order). */
export function loadDocs(ctx: Ctx, projectId: string, supportingTypes: SourceDocType[]): DocSlice[] {
  const docs = ctx.repo.listDocs(projectId);
  const primary = docs.find((d) => d.primary);
  const out: DocSlice[] = [];
  if (primary) {
    const cur = currentSentences(ctx, primary);
    if (cur) out.push({ letter: 'A', doc: primary, versionId: cur.versionId, sha: cur.sha, sentences: cur.sentences });
  }
  const support = docs.filter((d) => !d.primary && supportingTypes.includes(d.docType))
    .sort((a, b) => supportingTypes.indexOf(a.docType) - supportingTypes.indexOf(b.docType) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  let code = 'B'.charCodeAt(0);
  for (const d of support) {
    const cur = currentSentences(ctx, d);
    if (!cur) continue;
    out.push({ letter: String.fromCharCode(code++), doc: d, versionId: cur.versionId, sha: cur.sha, sentences: cur.sentences });
  }
  return out;
}

function sentenceText(s: Sentence): string {
  if (s.table && s.table.headers.length) {
    return s.table.headers.map((h, i) => `${h}: ${s.table!.cells[i] ?? ''}`).join(' | ');
  }
  return s.text;
}

/** Render sentences as "[S-12] text" lines grouped under their section paths. Headings become group titles. */
export function renderSentences(letter: string, sentences: Sentence[], refs: RefMap): string {
  const lines: string[] = [];
  let lastPath = '';
  for (const s of sentences) {
    const path = s.sectionPath.join(' > ');
    if (s.kind === 'heading') {
      if (path !== lastPath || !path) lines.push('', `### ${path || s.text}`);
      lastPath = path;
      // headings are citable too: a requirement can live in a heading
    } else if (path !== lastPath) {
      lines.push('', `### ${path || '(no heading)'}`);
      lastPath = path;
    }
    const label = labelFor(letter, s.idx);
    refs.sentences.set(label, { id: s.id, text: s.text });
    const prefix = s.kind === 'table-row' || s.table ? '(table row) ' : s.kind === 'list-item' ? '- ' : s.kind === 'heading' ? '(heading) ' : '';
    lines.push(`[${label}] ${prefix}${sentenceText(s)}`);
  }
  return lines.join('\n').trim();
}

export function docHeader(slice: DocSlice): string {
  return `## Document ${slice.letter}${slice.letter === 'A' ? ' (primary)' : ''}: "${slice.doc.name}", type ${slice.doc.docType}`;
}

/**
 * Render requirement lines with the labels of their source sentences ("[S-14]") and register those labels
 * (and the requirement ids) in the chunk's ref map, so downstream items can cite either.
 */
export function requirementBlock(ctx: Ctx, projectId: string, reqs: GraphNode<RequirementData>[], refs: RefMap, letters = new Map<string, string>()): string {
  const primary = ctx.repo.primaryDoc(projectId);
  if (primary && !letters.has(primary.id)) letters.set(primary.id, 'A');
  let code = Math.max('A'.charCodeAt(0), ...[...letters.values()].map((l) => l.charCodeAt(0))) + 1;
  const lines: string[] = [];
  for (const r of reqs) {
    refs.nodes.add(r.id);
    const labels: string[] = [];
    for (const c of r.citations) {
      const s = ctx.repo.sentence(c.sentenceId);
      if (!s) continue;
      if (!letters.has(s.docId)) letters.set(s.docId, String.fromCharCode(code++));
      const label = labelFor(letters.get(s.docId)!, s.idx);
      refs.sentences.set(label, { id: s.id, text: s.text });
      labels.push(label);
    }
    lines.push(`${reqLine(r)}${labels.length ? ` [${labels.join(', ')}]` : ' [assumption: no source sentence]'}`);
  }
  return lines.join('\n');
}

/** Group sentences of one doc by top-level section, keeping order. */
export function byTopSection(sentences: Sentence[]): { key: string; title: string; sentences: Sentence[] }[] {
  const groups: { key: string; title: string; sentences: Sentence[] }[] = [];
  for (const s of sentences) {
    const top = s.sectionPath[0] ?? '(preamble)';
    let g = groups[groups.length - 1];
    if (!g || g.title !== top) {
      const num = /^(\d+(?:\.\d+)*)/.exec(top)?.[1];
      g = { key: num ? `sec-${num}` : 'sec-' + top.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40), title: top, sentences: [] };
      groups.push(g);
    }
    g.sentences.push(s);
  }
  return groups;
}

/**
 * For a stale-only run (after a source document change): the items a stage already wrote for the requirements in
 * scope, split into those the change affects (to re-check) and those it does not (never to be written again).
 * An item given again under its exact title keeps its id.
 */
export function existingItemsBlock(ctx: Ctx, projectId: string, reqIds: Set<string>, pick: (n: GraphNode) => boolean, noun: string): string[] {
  const linked = new Set<string>();
  for (const e of ctx.repo.edges(projectId, { type: ['derives', 'verifies'] })) {
    if (e.type === 'derives' && reqIds.has(e.from)) linked.add(e.to);
    if (e.type === 'verifies' && reqIds.has(e.to)) linked.add(e.from);
  }
  const items = ctx.repo.nodes(projectId).filter((n) => linked.has(n.id) && n.status !== 'retired' && pick(n))
    .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  if (!items.length) return [];
  const recheck = items.filter((n) => n.status === 'stale').map((n) => `- "${n.title}"`);
  const keep = items.filter((n) => n.status !== 'stale').map((n) => `- "${n.title}"`);
  return [
    '', `## Existing ${noun} for these requirements (this is a re-run after a change to the source document)`,
    `Write ${noun} only where the change needs them. Never write a second ${noun.replace(/s$/, '')} for something already listed.`,
    ...(recheck.length ? ['', `### Affected by the change: give these again, updated to the new text, if they still apply (keep the title when it still fits); leave out any the change makes unnecessary`, ...recheck] : []),
    ...(keep.length ? ['', '### Not affected: do not write these again', ...keep] : []),
  ];
}
