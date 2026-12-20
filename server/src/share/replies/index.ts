// Reply import: read a returned Word or Excel file, or pasted email text, against the pack it answers. Nothing here
// calls a model; returned text is matched and stored as data and never acted on.
import type { Ctx } from '../../context.ts';
import type { Project } from '../../../../shared/types.ts';
import type { PackModel, ReplyImport, SharePack } from '../../../../shared/share.ts';
import JSZip from 'jszip';
import { loadGraph } from '../../docs/graph.ts';
import { packModel } from '../build.ts';
import { packEmail } from '../email.ts';
import { packLayout, ReplyParseError, MAX_FILE_BYTES, MAX_TEXT_CHARS, type PackLayout, type ParseResult } from './common.ts';
import { parseDocx } from './docx.ts';
import { parseXlsx } from './xlsx.ts';
import { parseText } from './text.ts';
import { parsePdf, readPdf } from './pdf.ts';

export { ReplyParseError, MAX_FILE_BYTES, MAX_TEXT_CHARS };
export * from './store.ts';
export { applyRows, cleanRespondent } from './apply.ts';

/** The layout of a saved pack: its items and everything it printed (the preview with edits, and the cover email). */
export function layoutFor(ctx: Ctx, project: Project, pack: SharePack): PackLayout {
  let model: PackModel | undefined;
  const extra: string[] = [];
  try {
    model = packModel(loadGraph(ctx, project.id), pack, project.name);
    const email = packEmail(pack, model);
    extra.push(email.subject, email.body);
  } catch { model = undefined; /* the items' own text is still enough to match rows */ }
  return packLayout(pack, model, extra);
}

/** What kind of file a name and its first bytes say it is. */
export function sourceOf(name: string, buf: Buffer): 'docx' | 'xlsx' | 'pdf' | undefined {
  if (buf.length > 5 && buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  const zip = buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b;
  if (!zip) return undefined;
  if (ext === 'docx' || ext === 'docm') return 'docx';
  if (ext === 'xlsx' || ext === 'xlsm') return 'xlsx';
  // no telling extension: look for the part each kind must have
  const head = buf.subarray(0, Math.min(buf.length, 64 * 1024)).toString('latin1');
  if (head.includes('word/')) return 'docx';
  if (head.includes('xl/')) return 'xlsx';
  return undefined;
}

const PACK_REF = /\b[A-Z][A-Z0-9]{1,11}-PK-\d{3,}\b/g;

/**
 * The pack references a reply carries: a file's document properties (the exporters put the reference in the subject
 * and keywords of both Word and Excel files), or the references written in pasted text.
 */
export async function packRefsIn(source: ReplyImport['source'], input: Buffer | string): Promise<string[]> {
  let text = '';
  if (source === 'text') text = String(input);
  else if (source === 'pdf') {
    try { text = (await readPdf(input as Buffer)).packRefs; } catch { return []; }
  }
  else {
    try {
      const zip = await JSZip.loadAsync(input as Buffer);
      const core = zip.file('docProps/core.xml');
      if (core) text = (await core.async('string')).slice(0, 20_000);
    } catch { return []; }
  }
  return [...new Set(text.toUpperCase().match(PACK_REF) ?? [])];
}

/** Why a reply belongs to another pack, or undefined: it names other packs and never this one. */
export function otherPack(refs: string[], pack: SharePack): string | undefined {
  if (!refs.length || refs.includes(pack.id.toUpperCase())) return undefined;
  const others = refs.slice(0, 3).join(', ');
  return `This reply is for ${others}, not ${pack.id}. Import it on ${refs.length === 1 ? 'that pack' : 'the pack it answers'} instead, so the answers are matched to the right items.`;
}

export async function parseReply(source: ReplyImport['source'], input: Buffer | string, lay: PackLayout): Promise<ParseResult> {
  if (source === 'text') return parseText(String(input), lay);
  const buf = input as Buffer;
  if (source === 'pdf') return parsePdf(buf, lay);
  return source === 'docx' ? parseDocx(buf, lay) : parseXlsx(buf, lay);
}
