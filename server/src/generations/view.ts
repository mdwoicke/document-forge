// Generation slider (shared/generations.ts): the technical specification shown current generation (the uploaded spec
// template's own text, section by section) against next generation (the drafted section nodes). Read-only and
// deterministic: the tag and change note are the ones the tech spec stage recorded; nothing here re-judges them.
import type { Ctx } from '../context.ts';
import type { DocBlock, GraphNode, QuestionData, RequirementData, SectionData, Sentence } from '../../../shared/types.ts';
import type { GenerationsView, GenOpenQuestion, GenReason, GenSection, GenTag } from '../../../shared/generations.ts';
import { buildGraph, NO_SOURCES, type Graph } from '../docs/graph.ts';
import { questionState } from '../docs/signals.ts';
import { stripNumber } from '../docs/renderers/tech-spec.ts';
import { currentSentences } from '../pipeline/common.ts';
import { templateSections, plainWords, type SectionPlan } from '../pipeline/stages/techspec.ts';

/** The spec template as the tech spec stage reads it: the latest 'spec-template' upload, split into top-level sections. */
export interface TemplateInput { docId: string; name: string; versionId: string; sections: SectionPlan[] }

export interface ViewOptions {
  /** Reader edits of the technical specification by document block id (`sec:<section id>:<block id>`), overlaid on the drafted text. */
  edits?: Map<string, DocBlock>;
  /** Sentence lookup for requirement citations; defaults to the graph's sources. */
  sentence?: (id: string) => Sentence | undefined;
}

const TAGS: GenTag[] = ['carried', 'changed', 'new'];

/** A heading reduced for matching: no number, no tag, lower case, letters and digits only. */
export function normHeading(text: string): string {
  return stripNumber((text ?? '').replace(/\s*\[(?:CARRIED|CHANGED|NEW)\]\s*$/i, ''))
    .toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
}

/** A drafted section as plain paragraphs, ready to paste: lists as "- item" (or "1. item"), tables as tab-separated rows. */
export function flattenBlocks(blocks: DocBlock[]): string[] {
  const out: string[] = [];
  for (const b of blocks) {
    if (b.t === 'h' || b.t === 'p' || b.t === 'callout') { if (b.text?.trim()) out.push(b.text.trim()); }
    else if (b.t === 'list') b.items.forEach((it, i) => { if (it.text?.trim()) out.push(`${b.ordered ? `${i + 1}.` : '-'} ${it.text.trim()}`); });
    else if (b.t === 'table') {
      if (b.columns.length) out.push(b.columns.join('\t'));
      for (const r of b.rows) out.push(r.cells.join('\t'));
    }
    // diagrams have no plain-text form
  }
  return out;
}

/** Build the view from a graph and the template (null when none was uploaded). Pure. */
export function buildGenerationsView(g: Graph, template: TemplateInput | null, opts: ViewOptions = {}): GenerationsView {
  const sentence = opts.sentence ?? g.sources.sentence;
  const drafted = g.kind<SectionData>('section')
    .filter((s) => s.data?.docType === 'tech-spec')
    .sort((a, c) => (a.data.order ?? 0) - (c.data.order ?? 0) || a.id.localeCompare(c.id));

  // match template sections: by key first for every section, then by heading for the ones left, each claimed once
  const tpl = template?.sections ?? [];
  const claimed = new Set<number>();
  const match = new Map<string, SectionPlan>();
  for (const s of drafted) {
    const i = tpl.findIndex((t, k) => !claimed.has(k) && t.key === String(s.data.sectionKey ?? ''));
    if (i >= 0) { claimed.add(i); match.set(s.id, tpl[i]); }
  }
  for (const s of drafted) {
    if (match.has(s.id)) continue;
    const want = normHeading(s.data.heading || s.title);
    const i = want ? tpl.findIndex((t, k) => !claimed.has(k) && normHeading(t.heading) === want) : -1;
    if (i >= 0) { claimed.add(i); match.set(s.id, tpl[i]); }
  }

  const sections: GenSection[] = drafted.map((s) => {
    let edited = !!s.humanEdited;
    const next = (s.data.body ?? []).map((b) => {
      const e = opts.edits?.get(`sec:${s.id}:${b.id}`);
      if (!e) return b;
      edited = true;
      return { ...e, id: b.id } as DocBlock;
    });
    const reqs = g.in<RequirementData>(s.id, 'derives').filter((n) => n.kind === 'requirement');
    const reasons: GenReason[] = reqs.map((r) => {
      const c = r.citations?.[0];
      const quote = c ? (sentence(c.sentenceId)?.text ?? c.quote) : undefined;
      return {
        reqId: r.id, statement: r.data?.statement ?? r.title,
        ...(quote ? { quote } : {}), ...(c ? { sentenceId: c.sentenceId } : {}),
        ...(r.data?.change ? { reqChange: r.data.change } : {}),
      };
    });
    const qs = new Map<string, GenOpenQuestion>();
    for (const r of reqs) {
      for (const q of g.out<QuestionData>(r.id, 'raises')) {
        if (q.kind !== 'question' || qs.has(q.id) || questionState(q) === 'answered') continue;
        qs.set(q.id, { id: q.id, question: q.data?.question ?? q.title, blocking: !!q.data?.blocking, addressedTo: q.data?.readdressedTo ?? q.data?.addressedTo ?? '' });
      }
    }
    const tag: GenTag = TAGS.includes(s.data.carried) ? s.data.carried : 'new';
    // the note in the words the reader shows it in (the tool words "graph", "node" and the like replaced), never re-judged
    const note = s.data.changeNote?.trim() ? plainWords(s.data.changeNote.trim()) : undefined;
    return {
      id: s.id, key: String(s.data.sectionKey ?? ''), heading: stripNumber(plainWords(s.data.heading || s.title)), order: s.data.order ?? 0, tag,
      ...(note ? { changeNote: note } : {}),
      current: match.get(s.id)?.text ?? [],
      next, nextText: flattenBlocks(next), reasons,
      openQuestions: [...qs.values()].sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true })),
      edited, stale: s.status === 'stale',
    };
  });

  const counts = { carried: 0, changed: 0, new: 0 } as Record<GenTag, number>;
  for (const s of sections) counts[s.tag]++;
  return {
    template: template ? { docId: template.docId, name: template.name, versionId: template.versionId } : null,
    templateOnly: tpl.filter((_t, k) => !claimed.has(k)).map((t) => ({ key: t.key, heading: t.heading, current: t.text })),
    sections, counts,
  };
}

/** The latest spec template, read exactly as the tech spec stage reads it, or null. */
export function readTemplate(ctx: Ctx, projectId: string): TemplateInput | null {
  const doc = ctx.repo.listDocs(projectId).filter((d) => d.docType === 'spec-template').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (!doc) return null;
  const cur = currentSentences(ctx, doc);
  if (!cur) return null;
  return { docId: doc.id, name: doc.name, versionId: cur.versionId, sections: templateSections(cur.outline, cur.sentences) };
}

/**
 * The document block id the tech-spec renderer gives a drafted block (`tech-spec:<p|list|table|h|callout>:sec:<section id>:<block id>`,
 * see docs/builder.ts and renderers/tech-spec.ts copyBlock) as the key the view uses (`sec:<section id>:<block id>`).
 */
export function editKey(docBlockId: string): string | undefined {
  const m = /^tech-spec:[a-z]+:sec:([^:]+):([^:~]+)(?:~\d+)?$/.exec(docBlockId);
  return m ? `sec:${m[1]}:${m[2]}` : undefined;
}

/** Reader edits of the technical specification's section blocks (the documents area's doc_edits table), when it exists. */
function readEdits(ctx: Ctx, projectId: string): Map<string, DocBlock> {
  const out = new Map<string, DocBlock>();
  try {
    const has = ctx.db.prepare(`select name from sqlite_master where type='table' and name='doc_edits'`).get();
    if (!has) return out;
    const rows = ctx.db.prepare(`select block_id, content from doc_edits where project_id = ? and doc_type = 'tech-spec'`)
      .all(projectId) as { block_id: string; content: string }[];
    for (const r of rows) {
      const key = editKey(r.block_id);
      if (!key) continue;
      try { out.set(key, JSON.parse(r.content) as DocBlock); } catch { /* unreadable edit: skip */ }
    }
  } catch { /* no edits */ }
  return out;
}

/** The view for one project, read from the database. */
export function generationsView(ctx: Ctx, projectId: string): GenerationsView {
  const project = ctx.repo.getProject(projectId);
  if (!project) throw new Error(`Project ${projectId} was not found.`);
  const cache = new Map<string, Sentence | undefined>();
  const sentence = (id: string) => {
    if (!cache.has(id)) { let s: Sentence | undefined; try { s = ctx.repo.sentence(id); } catch { s = undefined; } cache.set(id, s); }
    return cache.get(id);
  };
  const g = buildGraph({ project, nodes: ctx.repo.nodes(project.id) as GraphNode[], edges: ctx.repo.edges(project.id), sources: { ...NO_SOURCES, sentence } });
  return buildGenerationsView(g, readTemplate(ctx, project.id), { edits: readEdits(ctx, project.id), sentence });
}
