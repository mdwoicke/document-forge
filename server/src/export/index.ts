// Export a rendered document to a file.
import { createHash } from 'node:crypto';
import type { DocModel, ExportFormat } from '../../../shared/types.ts';
import { exportDocxPooled } from './docx-pool.ts';
import { exportPdf } from './pdf.ts';
import { exportMarkdown } from './md.ts';
import { exportXlsx } from './xlsx.ts';
import { flowsToDrawio } from './drawio.ts';
import { dateOf, pageSizeOf, type ExportOptions } from './common.ts';
import { allDrawn, diagramsEnabled } from './diagram.ts';

export type { ExportOptions } from './common.ts';
export { flowToDrawio, flowsToDrawio } from './drawio.ts';
export { INTERNAL_LINE } from './common.ts';

export interface ExportResult { buffer: Buffer; fileName: string; mime: string }

export const MIME: Record<ExportFormat, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
  md: 'text/markdown; charset=utf-8',
  drawio: 'application/vnd.jgraph.mxfile',
  csv: 'text/csv; charset=utf-8',
};

function slug(s: string): string {
  return (s || 'Document').normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'Document';
}

/** `<ProjectKey>-<Doc-Title>-v<n>.<ext>` with safe characters only. */
export function exportFileName(model: DocModel, projectKey: string, ext: string, version?: number): string {
  return `${slug(projectKey)}-${slug(model.title)}-v${version ?? model.version}.${ext.replace(/[^a-z0-9]/gi, '')}`;
}

function csvOf(model: DocModel): string {
  const t = model.blocks.find((b) => b.t === 'table');
  if (!t || t.t !== 'table') throw new Error('This document has no table to export as CSV.');
  const q = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return [t.columns, ...t.rows.map((r) => t.columns.map((_, i) => r.cells[i] ?? ''))].map((r) => r.map((c) => q(String(c))).join(',')).join('\r\n') + '\r\n';
}

/**
 * Word and PDF layout takes seconds for large documents, and the package export lays out every document again right
 * after a person has downloaded some of them. Identical input gives identical bytes, so recent results are kept.
 */
const LAYOUT_CACHE_SIZE = 64;
const layoutCache = new Map<string, Buffer>();

async function cachedLayout(format: 'docx' | 'pdf', model: DocModel, opts: ExportOptions, make: () => Promise<Buffer>): Promise<Buffer> {
  // Word and PDF show only the day of generatedAt and opts.date (dateOf), so the key uses that day.
  const day = dateOf(model, opts);
  const key = createHash('sha256').update(format).update('\0').update(JSON.stringify({ ...model, generatedAt: day })).update('\0').update(JSON.stringify({ ...opts, date: undefined })).update('\0').update(day).digest('hex'); // date apart: key order must not depend on whether a date was given
  const hit = layoutCache.get(key);
  if (hit) {
    layoutCache.delete(key);
    layoutCache.set(key, hit);
    return hit;
  }
  const buffer = await make();
  // an export whose diagrams could not be drawn (no browser, too slow) is not kept, so a later export can draw them
  const codes = model.blocks.flatMap((b) => (b.t === 'mermaid' ? [b.code] : []));
  if (diagramsEnabled() && !allDrawn(codes)) return buffer;
  layoutCache.set(key, buffer);
  while (layoutCache.size > LAYOUT_CACHE_SIZE) layoutCache.delete(layoutCache.keys().next().value!);
  return buffer;
}

export async function exportDoc(model: DocModel, format: ExportFormat, given: ExportOptions): Promise<ExportResult> {
  // the page size comes from the option or FORGE_PAGE_SIZE; resolving it here makes it part of the cache key
  const opts: ExportOptions = { ...given, pageSize: pageSizeOf(given) };
  const fileName = exportFileName(model, opts.projectKey, format, opts.version);
  const mime = MIME[format];
  switch (format) {
    case 'docx': return { buffer: await cachedLayout('docx', model, opts, () => exportDocxPooled(model, opts)), fileName, mime };
    case 'pdf': return { buffer: await cachedLayout('pdf', model, opts, () => exportPdf(model, opts)), fileName, mime };
    case 'md': return { buffer: Buffer.from(exportMarkdown(model, opts), 'utf8'), fileName, mime };
    case 'xlsx': return { buffer: await exportXlsx(model, opts), fileName, mime };
    case 'csv': return { buffer: Buffer.from(`﻿${csvOf(model)}`, 'utf8'), fileName, mime };
    case 'drawio': {
      if (!opts.flows?.length) throw new Error('This document has no process flows to export as draw.io.');
      return { buffer: Buffer.from(flowsToDrawio(opts.flows), 'utf8'), fileName, mime };
    }
    default:
      throw new Error(`The export format "${String(format)}" is not supported.`);
  }
}
