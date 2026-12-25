// The outline of a feature form (design 8): the team's template headings, or the built-in outline until a template is
// uploaded, and the rule that puts each of Document Forge's blocks under a heading.
//
// Reading a template: the .docx is opened with jszip and only word/document.xml and word/styles.xml are read, with
// fast-xml-parser. Nothing goes through the intake reader or the scrubber, and the template is never stored as a source
// document. A hostile file is refused with a plain message, never a crash:
//   - not a zip, or a zip without word/document.xml: refused;
//   - unpacked size counted while inflating (the size the zip declares is not trusted): document.xml above 40 MB or
//     styles.xml above 10 MB is refused;
//   - any DOCTYPE or ENTITY declaration is refused (Word never writes one), so entity expansion cannot happen;
//   - more than MAX_HEADINGS headings is refused; a heading longer than MAX_HEADING_CHARS is cut at a word end.
//
// Filling an outline: each heading is matched to a block by the words in design 8, at the start of a word ("design"
// does not match "sign", "renewal" does not match "new"). When a heading holds words of two blocks, the word that comes
// first in the heading wins. A block goes under the first heading that matches it; a later heading for the same block,
// and a heading that matches nothing, are kept with "To be completed by the team". Blocks with no heading go at the
// end under "Added by Document Forge". Every heading is kept, in order, and every block appears exactly once.
import type { DatabaseSync } from 'node:sqlite';
import JSZip from 'jszip';
import { XMLParser } from 'fast-xml-parser';
import { DEFAULT_OUTLINE, type FormHeading, type FormOutline } from '../../../shared/reqregister.ts';
import { hasTable } from './store.ts';
import type { FormBlockId, OutlineSlot } from './form-types.ts';

export const MAX_TEMPLATE_BYTES = 20 * 1024 * 1024;
export const MAX_DOCUMENT_XML_BYTES = 40 * 1024 * 1024;
export const MAX_STYLES_XML_BYTES = 10 * 1024 * 1024;
export const MAX_HEADINGS = 200;
export const MAX_HEADING_CHARS = 200;
/** The file name the kept template has in the project's register folder. */
export const TEMPLATE_FILE = 'feature-form-template.docx';

export const UNMATCHED_NOTE = 'To be completed by the team';
export const ADDED_HEADING = 'Added by Document Forge';
export const ADDED_NOTE = "These parts are not in the team's template. Document Forge adds them here so nothing is left out.";

/** The blocks in the order of the default outline. */
export const FORM_BLOCKS: FormBlockId[] = ['summary', 'requirements', 'process', 'new', 'assumptions', 'size', 'jira', 'signoff'];

/** The heading a block has in the default outline (also used under "Added by Document Forge"). */
export const BLOCK_HEADING: Record<FormBlockId, string> = {
  summary: DEFAULT_OUTLINE[0].text, requirements: DEFAULT_OUTLINE[1].text, process: DEFAULT_OUTLINE[2].text,
  new: DEFAULT_OUTLINE[3].text, assumptions: DEFAULT_OUTLINE[4].text, size: DEFAULT_OUTLINE[5].text,
  jira: DEFAULT_OUTLINE[6].text, signoff: DEFAULT_OUTLINE[7].text,
};

/** What each block is, in words, for the screen. */
export const BLOCK_LABEL: Record<FormBlockId, string> = {
  summary: 'Feature summary', requirements: 'Requirements, word for word', process: 'Future-state process and flows',
  new: 'What is new against the current system', assumptions: 'Assumptions and open questions', size: 'T-shirt size',
  jira: 'Jira keys and the feature label', signoff: 'Sign-off table',
};

/** Word starts that match a block (design 8). Compared with each word of a heading in lower case. */
const STEMS: Record<FormBlockId, string[]> = {
  requirements: ['requirement'],
  process: ['flow', 'process'],
  new: ['new', 'current'],
  assumptions: ['assum', 'question'],
  size: ['size', 'sizing', 'estimat'],
  jira: ['jira', 'story', 'stories'],
  signoff: ['sign', 'approv'],
  summary: ['summar', 'overview'],
};
/** Words that start like a stem but mean something else. */
const NOT_WORDS = [/^signific/, /^newton/];

function words(text: string): string[] {
  return text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** The blocks a heading's words point at, in the order their first word appears in the heading. */
export function blocksOfHeading(text: string): FormBlockId[] {
  const ws = words(text);
  const at = new Map<FormBlockId, number>();
  ws.forEach((w, i) => {
    if (NOT_WORDS.some((r) => r.test(w))) return;
    for (const b of FORM_BLOCKS) if (!at.has(b) && STEMS[b].some((s) => w.startsWith(s))) at.set(b, i);
  });
  return [...at.entries()].sort((a, b) => a[1] - b[1] || FORM_BLOCKS.indexOf(a[0]) - FORM_BLOCKS.indexOf(b[0])).map(([b]) => b);
}

/** Every heading in order with the block it carries, then "Added by Document Forge" and the blocks no heading took. */
export function fillOutline(headings: FormHeading[]): OutlineSlot[] {
  const placed = new Set<FormBlockId>();
  const out: OutlineSlot[] = headings.map((h) => {
    const b = blocksOfHeading(h.text).find((x) => !placed.has(x));
    if (b) { placed.add(b); return { heading: h.text, level: h.level, kind: 'block', block: b }; }
    return { heading: h.text, level: h.level, kind: 'unmatched', block: null };
  });
  const missing = FORM_BLOCKS.filter((b) => !placed.has(b));
  if (missing.length) {
    out.push({ heading: ADDED_HEADING, level: 1, kind: 'added', block: null });
    for (const b of missing) out.push({ heading: BLOCK_HEADING[b], level: 2, kind: 'block', block: b });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// The stored template
// ---------------------------------------------------------------------------------------------------------------------

export interface TemplateRecord { fileName: string; sha256: string; rawPath: string; headings: FormHeading[]; uploadedAt: string; uploadedByRole: string }

export function getTemplate(db: DatabaseSync, projectId: string): TemplateRecord | undefined {
  if (!hasTable(db, 'reqreg_template')) return undefined;
  const r = db.prepare('select * from reqreg_template where project_id = ?').get(projectId) as
    { file_name: string; sha256: string; raw_path: string; headings: string; uploaded_at: string; uploaded_by_role: string } | undefined;
  if (!r) return undefined;
  return { fileName: r.file_name, sha256: r.sha256, rawPath: r.raw_path, headings: JSON.parse(r.headings) as FormHeading[], uploadedAt: r.uploaded_at, uploadedByRole: r.uploaded_by_role };
}

/** The outline a project's forms use now. Writes nothing. */
export function outlineOf(db: DatabaseSync, projectId: string): FormOutline & { uploadedAt: string | null; uploadedByRole: string | null } {
  const t = getTemplate(db, projectId);
  if (!t) return { source: 'default', fileName: null, headings: DEFAULT_OUTLINE.map((h) => ({ ...h })), assumed: true, uploadedAt: null, uploadedByRole: null };
  return { source: 'template', fileName: t.fileName, headings: t.headings, assumed: false, uploadedAt: t.uploadedAt, uploadedByRole: t.uploadedByRole };
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading a template's headings
// ---------------------------------------------------------------------------------------------------------------------

export class TemplateError extends Error {}

const NOT_WORD = 'This file is not a Word document (.docx). Save the template from Word as a .docx file and upload it again.';

interface ZipStream {
  on(ev: 'data', fn: (chunk: Uint8Array) => void): ZipStream;
  on(ev: 'error', fn: (e: Error) => void): ZipStream;
  on(ev: 'end', fn: () => void): ZipStream;
  pause(): ZipStream;
  resume(): ZipStream;
}

/** Inflates one zip entry, counting bytes as they come; refuses above `max` whatever size the zip declares. */
function readEntry(file: JSZip.JSZipObject, max: number, what: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    let done = false;
    // jszip's own stream helper (not in its type file): it inflates chunk by chunk and can be paused
    const stream = (file as unknown as { internalStream(type: 'uint8array'): ZipStream }).internalStream('uint8array');
    stream.on('data', (chunk: Uint8Array) => {
      if (done) return;
      total += chunk.length;
      if (total > max) {
        done = true;
        stream.pause();
        reject(new TemplateError(`The template's ${what} is larger than ${Math.round(max / 1024 / 1024)} MB once unpacked, so it is not read. A feature form template is a short document of headings: remove large content and upload it again.`));
        return;
      }
      chunks.push(chunk);
    });
    stream.on('error', (e: Error) => { if (!done) { done = true; reject(new TemplateError(`${NOT_WORD} (${e.message})`)); } });
    stream.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString('utf8'));
    });
    stream.resume();
  });
}

const xml = new XMLParser({
  preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: '', parseAttributeValue: false, parseTagValue: false,
  trimValues: false, processEntities: true, htmlEntities: false,
});

type XNode = Record<string, unknown>;
const tagOf = (n: XNode): string | undefined => Object.keys(n).find((k) => k !== ':@' && k !== '#text');
const kids = (n: XNode): XNode[] => { const t = tagOf(n); const v = t ? n[t] : undefined; return Array.isArray(v) ? v as XNode[] : []; };
const attrs = (n: XNode): Record<string, string> => (n[':@'] ?? {}) as Record<string, string>;

function parseXml(text: string, what: string): XNode[] {
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new TemplateError(`The template's ${what} declares its own XML entities, which Word never writes. It is not read. Save the template from Word and upload it again.`);
  try { return xml.parse(text) as XNode[]; } catch { throw new TemplateError(NOT_WORD); }
}

/** Style id to heading level (1 to 3) from styles.xml, by the style's name ("heading 1"), as Word does in any language. */
function headingStyles(styles: XNode[] | undefined): Map<string, 1 | 2 | 3> {
  const out = new Map<string, 1 | 2 | 3>();
  const walk = (ns: XNode[]) => {
    for (const n of ns) {
      if (tagOf(n) === 'w:style') {
        const id = attrs(n)['w:styleId'];
        const name = kids(n).find((k) => tagOf(k) === 'w:name');
        const m = /^heading ([1-3])$/i.exec((name ? attrs(name)['w:val'] : '') ?? '');
        if (id && m) out.set(id, Number(m[1]) as 1 | 2 | 3);
      } else walk(kids(n));
    }
  };
  if (styles) walk(styles);
  // the built-in ids, for a file whose styles.xml is missing or names them differently
  for (const l of [1, 2, 3] as const) if (![...out.values()].includes(l)) out.set(`Heading${l}`, l);
  return out;
}

/** The text of a paragraph's runs: text as typed, a tab as a space. */
function paragraphText(p: XNode): string {
  let s = '';
  const walk = (ns: XNode[]) => {
    for (const n of ns) {
      const t = tagOf(n);
      if (t === 'w:pPr' || t === 'w:rPr' || t === 'w:del' || t === 'w:instrText') continue;
      if (t === 'w:t') { for (const k of kids(n)) if (typeof k['#text'] === 'string') s += k['#text']; continue; }
      if (t === 'w:tab') { s += ' '; continue; }
      walk(kids(n));
    }
  };
  walk(kids(p));
  return s;
}

function styleIdOf(p: XNode): string | undefined {
  const ppr = kids(p).find((k) => tagOf(k) === 'w:pPr');
  const ps = ppr ? kids(ppr).find((k) => tagOf(k) === 'w:pStyle') : undefined;
  return ps ? attrs(ps)['w:val'] : undefined;
}

function cutHeading(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= MAX_HEADING_CHARS) return t;
  const cut = t.lastIndexOf(' ', MAX_HEADING_CHARS);
  return `${t.slice(0, cut > 40 ? cut : MAX_HEADING_CHARS).trimEnd()} ...`;
}

/**
 * The template's headings: paragraphs in the styles Heading 1 to 3, in document order (tables included), empty ones
 * skipped. Throws TemplateError with a plain message when the file cannot be read or has no headings.
 */
export async function readTemplateHeadings(bytes: Uint8Array): Promise<FormHeading[]> {
  if (bytes.byteLength > MAX_TEMPLATE_BYTES) throw new TemplateError('The template is larger than the 20 MB limit. A feature form template is a short document of headings: remove large pictures and upload it again.');
  let zip: JSZip;
  try { zip = await JSZip.loadAsync(bytes); } catch { throw new TemplateError(NOT_WORD); }
  const docFile = zip.file('word/document.xml');
  if (!docFile) throw new TemplateError(NOT_WORD);
  const docXml = await readEntry(docFile, MAX_DOCUMENT_XML_BYTES, 'text');
  const stylesFile = zip.file('word/styles.xml');
  const stylesXml = stylesFile ? await readEntry(stylesFile, MAX_STYLES_XML_BYTES, 'styles') : undefined;
  const styles = headingStyles(stylesXml ? parseXml(stylesXml, 'styles') : undefined);
  const doc = parseXml(docXml, 'text');
  const out: FormHeading[] = [];
  let count = 0;
  const walk = (ns: XNode[]) => {
    for (const n of ns) {
      const t = tagOf(n);
      if (t === 'w:p') {
        const id = styleIdOf(n);
        const level = id ? styles.get(id) : undefined;
        if (level) {
          const text = cutHeading(paragraphText(n));
          if (text) {
            count++;
            if (out.length < MAX_HEADINGS) out.push({ level, text });
          }
        }
        continue;
      }
      walk(kids(n));
    }
  };
  walk(doc);
  if (count > MAX_HEADINGS) throw new TemplateError(`The template has ${count} headings. A feature form template has at most ${MAX_HEADINGS}; this one is not used. Keep the section headings only and upload it again.`);
  if (!out.length) throw new TemplateError('No headings were found in this template. Document Forge reads paragraphs in the styles Heading 1, Heading 2 and Heading 3 as the outline. Give the section titles one of those styles in Word and upload it again.');
  return out;
}
