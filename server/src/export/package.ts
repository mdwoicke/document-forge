// The whole delivery package as one zip: every document as Word and Markdown (PDF per document from the app), tabular ones also as Excel,
// process flows as draw.io, and an INDEX.md that lists every file with a one-line description.
import JSZip from 'jszip';
import type { Ctx } from '../context.ts';
import type { DocMeta, DocModel, FlowData, GraphNode } from '../../../shared/types.ts';
import { loadGraph } from '../docs/graph.ts';
import { exportFlows } from '../docs/uploads.ts';
import { DOC_TYPES, TABULAR_DOCS } from '../docs/registry.ts';
import { getDoc } from '../docs/store.ts';
import { docxWorkers } from './docx-pool.ts';
import { exportDoc, exportFileName, flowsToDrawio, INTERNAL_LINE, type ExportResult } from './index.ts';

const GROUP_ORDER: DocMeta['group'][] = ['Specification', 'Design', 'Planning', 'Testing', 'Release', 'Scrum'];
const FORMAT_LABEL: Record<string, string> = { docx: 'Word', md: 'Markdown', xlsx: 'Excel workbook', drawio: 'draw.io diagram' };

function slug(s: string): string {
  return s.normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'file';
}

interface IndexEntry { path: string; format: string; description: string }

export async function exportPackage(ctx: Ctx, projectId: string): Promise<ExportResult & { files: string[] }> {
  const g = loadGraph(ctx, projectId);
  const project = g.project;
  const zip = new JSZip();
  const root = `${slug(project.key)}-delivery-package`;
  const date = new Date().toISOString();
  const flows = exportFlows(g) as GraphNode<FlowData>[];
  const opts = { projectName: project.name, projectKey: project.key, date, flows };
  const sections = new Map<DocMeta['group'], { meta: DocMeta; model: DocModel; entries: IndexEntry[] }[]>();
  const files: string[] = [];

  // Lay the Word documents out side by side first (worker threads, see docx-pool.ts); the loop below then gets them
  // from the layout cache in index.ts.
  if (docxWorkers() > 1) {
    await Promise.all(DOC_TYPES.filter((m) => GROUP_ORDER.includes(m.group)).map((m) => exportDoc(getDoc(ctx, project.id, m.type, g), 'docx', opts).catch(() => undefined)));
  }
  for (const [gi, group] of GROUP_ORDER.entries()) {
    const folder = `${String(gi + 1).padStart(2, '0')}-${group}`;
    for (const meta of DOC_TYPES.filter((m) => m.group === group)) {
      const model = getDoc(ctx, project.id, meta.type, g);
      const entries: IndexEntry[] = [];
      // PDFs are left out: Word export already makes the package slow to build, and each document's PDF can be
      // downloaded from its own page
      const formats: ('docx' | 'md' | 'xlsx')[] = ['docx', 'md'];
      if (TABULAR_DOCS.has(meta.type)) formats.push('xlsx');
      for (const f of formats) {
        const out = await exportDoc(model, f, opts);
        const path = `${folder}/${out.fileName}`;
        zip.file(`${root}/${path}`, out.buffer);
        files.push(path);
        entries.push({ path, format: FORMAT_LABEL[f], description: describe(meta, model, f) });
      }
      if (meta.type === 'process-flows' && flows.length) {
        const all = `${folder}/${exportFileName(model, project.key, 'drawio')}`;
        zip.file(`${root}/${all}`, flowsToDrawio(flows));
        files.push(all);
        entries.push({ path: all, format: FORMAT_LABEL.drawio, description: `All ${flows.length} process ${flows.length === 1 ? 'flow' : 'flows'}, one page per flow. Open in draw.io; to get a Visio file use File > Export as > VSDX.` });
        for (const fl of flows) {
          const path = `${folder}/flows/${slug(project.key)}-${slug(fl.id)}-${slug(fl.title)}.drawio`;
          zip.file(`${root}/${path}`, flowsToDrawio([fl]));
          files.push(path);
          entries.push({ path, format: FORMAT_LABEL.drawio, description: `${fl.id} ${fl.title}: ${fl.data?.steps?.length ?? 0} steps across ${new Set((fl.data?.steps ?? []).map((s) => s.lane)).size} lanes.` });
        }
      }
      (sections.get(group) ?? sections.set(group, []).get(group)!).push({ meta, model, entries });
    }
  }

  const index = buildIndex(project.name, project.key, date, sections, files.length);
  zip.file(`${root}/INDEX.md`, index);
  files.unshift('INDEX.md');
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  return { buffer, fileName: `${slug(project.key)}-delivery-package-${date.slice(0, 10)}.zip`, mime: 'application/zip', files };
}

/** Section counts as the reader sees them in the contents page: main sections and the sub-sections under them. */
export function sectionCounts(model: DocModel): { main: number; sub: number } {
  const hs = model.blocks.filter((b) => b.t === 'h') as { level: number }[];
  return { main: hs.filter((h) => h.level === 1).length, sub: hs.filter((h) => h.level > 1).length };
}

/** Document descriptions in plain words: no internal terms such as the project graph. */
export function plainDescription(text: string): string {
  return text
    .replace(/,?\s*(?:drawn|derived|built|generated) from the (?:project )?graph\b/gi, '')
    .replace(/\bthe (?:project )?graph\b/gi, 'the project data')
    .replace(/\bgraph\b/gi, 'project data')
    .replace(/\bnodes?\b/gi, 'items')
    .replace(/\s+\./g, '.');
}

function describe(meta: DocMeta, model: DocModel, format: string): string {
  const { main, sub } = sectionCounts(model);
  const tables = model.blocks.filter((b) => b.t === 'table').length;
  const secs = `${main} ${main === 1 ? 'section' : 'sections'}${sub ? ` and ${sub} ${sub === 1 ? 'sub-section' : 'sub-sections'}` : ''}`;
  switch (format) {
    case 'docx': return `${plainDescription(meta.description)} Word, with a contents page (${secs}) and page numbers.`;
    case 'md': return `The same document as Markdown with a linked contents list, for wikis and code review.`;
    case 'xlsx': return `Every table of the document (${tables} ${tables === 1 ? 'sheet' : 'sheets'}) with filters, plus an About sheet that indexes them.`;
    default: return plainDescription(meta.description);
  }
}

function buildIndex(name: string, key: string, date: string, sections: Map<DocMeta['group'], { meta: DocMeta; model: DocModel; entries: IndexEntry[] }[]>, fileCount: number): string {
  const anchor = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s-]/g, '').trim().replace(/\s+/g, '-');
  const esc = (s: string) => s.replace(/\|/g, '\\|');
  const out: string[] = [];
  out.push(`# ${name}: delivery package index`, '');
  out.push(`Project key ${key}. Generated ${date.slice(0, 10)}. ${fileCount} files in ${sections.size} groups.`, '');
  out.push(`> ${INTERNAL_LINE}`, '');
  out.push('Every document is generated from the project\'s source documents and the analysis built from them. Each one is provided as Word (with a contents page and page numbers) and Markdown; tabular documents also come as Excel workbooks, and process flows as draw.io diagrams. A PDF of any document can be downloaded from that document\'s page in Document Forge; PDFs are not included here because they would make the package much slower to build. Paths below are relative to this file.', '');
  out.push('## Contents', '');
  for (const [group, docs] of sections) {
    out.push(`- [${group}](#${anchor(group)})`);
    for (const d of docs) out.push(`  - [${d.model.title}](#${anchor(d.model.title)})`);
  }
  out.push('');
  for (const [group, docs] of sections) {
    out.push(`## ${group}`, '');
    for (const d of docs) {
      const notes: string[] = [];
      // amber rows are open items (a value or owner to be confirmed) as well as assumptions, so the note names both
      if (d.model.stats.assumptions) notes.push(`${d.model.stats.assumptions} ${d.model.stats.assumptions === 1 ? 'open item or assumption' : 'open items and assumptions'} highlighted in amber`);
      if (d.model.stats.edited) notes.push(`${d.model.stats.edited} ${d.model.stats.edited === 1 ? 'passage' : 'passages'} edited by hand`);
      if (d.model.stale) notes.push(`out of date: ${d.model.staleRefs.join(', ')} changed since it was generated; regenerate before use`);
      out.push(`### ${d.model.title}`, '');
      out.push(`${plainDescription(d.meta.description)} Version ${d.model.version}.${notes.length ? ` Note: ${notes.join('; ')}.` : ''}`, '');
      out.push('| File | Format | What it holds |', '|---|---|---|');
      for (const e of d.entries) out.push(`| [${esc(e.path)}](${encodeURI(e.path)}) | ${e.format} | ${esc(e.description)} |`);
      out.push('');
    }
  }
  return out.join('\n');
}
