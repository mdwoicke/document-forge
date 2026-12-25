// Register > Flows (design 13.1): reading a flow file for its tech-dev callouts, and matching a file to a Flow Inventory
// entry. Pure apart from parsing bytes: no database, no model. Shapes are read by the intake readers (parseDrawio and
// the Visio reader in server/src/intake/parse.ts, imported, not changed). Those readers unpack without a limit, so they
// never get anything compressed from here: this file unpacks every compressed part itself with a hard output limit and
// hands them the result (guardDrawio, guardVsdx). It also holds the callout rule and the limits on shapes and callouts.
//
// The callout rule is ASSUMED until the team's real flow files arrive:
//  - a callout is a shape whose text holds the marker (default "tech-dev"; also matched with a space or nothing between
//    its words, in any case: "tech dev", "TECHDEV"). The marker is a saved project setting.
//  - its reference is the first white-space separated word after the marker that holds a digit, with a trailing
//    : ; , . or ) dropped ("TD-012", "#14", "15"). A callout with no such word is kept with a blank reference.
// Callout text is the shape's text as the intake reader gives it (markup removed), kept as typed otherwise. It is
// untrusted: text only on screen, safeCell in Excel, never in an audit entry.
import { constants as zlibConstants, inflateRawSync } from 'node:zlib';
import JSZip from 'jszip';
import { XMLBuilder, XMLParser } from 'fast-xml-parser';
import { parseDrawio, parseFile, type ParsedBlock } from '../intake/parse.ts';
import type { RegisterFlow } from '../../../shared/reqregister.ts';

/** Upload limit for one flow file. */
export const FLOW_MAX_BYTES = 20 * 1024 * 1024;
/** What the compressed parts of one file (draw.io pages, or the page parts of a Visio file) may unpack to, together. */
export const FLOW_MAX_INFLATED = 16 * 1024 * 1024;
export const FLOW_MAX_INFLATED_MB = FLOW_MAX_INFLATED / 1024 / 1024;
/** Shapes read in one file (draw.io cells, or Visio shapes), and tech-dev callouts kept from one file. */
export const FLOW_MAX_SHAPES = 20000;
export const FLOW_MAX_CALLOUTS = 2000;
/** A callout's text is cut at this many characters (a shape label can be anything in a hostile file). */
export const CALLOUT_TEXT_MAX = 2000;
/** Entries in the zip of a Visio file, and its page parts. */
const VSDX_MAX_ENTRIES = 20000;
/** A marker is 2 to 40 letters, digits, spaces, hyphens or underscores. */
export const MARKER_MAX = 40;
export const MARKER_RE = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,38}[A-Za-z0-9]$/;
/** References longer than this are cut (a word with a digit can be anything in a hostile file). */
export const REF_MAX = 40;

export const FLOW_TYPES_TEXT = 'a draw.io file (.drawio or .drawio.xml) or a Visio file (.vsdx)';

export class FlowReadError extends Error {
  /** 'callouts' when the file holds more callouts than FLOW_MAX_CALLOUTS (a marker change refuses whole on it). */
  readonly kind: 'callouts' | 'other';
  constructor(message: string, kind: 'callouts' | 'other' = 'other') { super(message); this.kind = kind; }
}

export type FlowFormat = 'drawio' | 'vsdx';

/** The flow file type by its name, or undefined when it is not one Flows reads. */
export function flowFormat(fileName: string): FlowFormat | undefined {
  if (/\.drawio$/i.test(fileName) || /\.drawio\.xml$/i.test(fileName)) return 'drawio';
  if (/\.vsdx$/i.test(fileName)) return 'vsdx';
  return undefined;
}

/** The extension the kept copy gets (the stored name is the file id plus this, never the uploaded name). */
export const keptExtension = (f: FlowFormat): string => (f === 'vsdx' ? '.vsdx' : '.drawio');

/** Characters never shown from a flow file: control characters Word and Excel cannot hold (as trimCell removes them)
 *  and the bidirectional controls that can make text read differently from what it holds (U+202A to U+202E,
 *  U+2066 to U+2069). */
const NOT_SHOWN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFE\uFFFF\u202A-\u202E\u2066-\u2069]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
export function shownText(s: string): string {
  return String(s ?? '').replace(NOT_SHOWN, '');
}

// ---------------------------------------------------------------------------------------------------------------------
// The callout rule
// ---------------------------------------------------------------------------------------------------------------------

/** Checks a marker a person typed; returns the problem in words, or undefined. A blank marker means the default. */
export function markerProblem(marker: string): string | undefined {
  const m = marker.trim();
  if (!m) return undefined;
  if (m.length > MARKER_MAX || m.length < 2 || !MARKER_RE.test(m)) {
    return `A marker is 2 to ${MARKER_MAX} letters, digits, spaces, hyphens or underscores, starting and ending with a letter or digit (for example tech-dev).`;
  }
  return undefined;
}

/** The marker as a pattern: its words in order, with a space, hyphen, underscore or nothing between them, any case. */
export function markerPattern(marker: string): RegExp {
  const words = marker.trim().split(/[\s_-]+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`(?<![A-Za-z0-9])${words.join('[\\s_-]?')}(?![A-Za-z0-9])`, 'i');
}

/** The callout in a shape's text, or null when the text does not hold the marker. */
export function findCallout(text: string, marker: string | RegExp): { ref: string } | null {
  const re = typeof marker === 'string' ? markerPattern(marker) : marker;
  const m = re.exec(text);
  if (!m) return null;
  const after = text.slice(m.index + m[0].length);
  for (const word of after.split(/\s+/)) {
    if (!/\d/.test(word)) continue;
    const ref = word.replace(/[:;,.)]+$/, '');
    if (ref && /\d/.test(ref)) return { ref: ref.slice(0, REF_MAX) };
  }
  return { ref: '' };
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading a file
// ---------------------------------------------------------------------------------------------------------------------

export interface ReadCallout { ref: string; text: string; shapeId: string; page: string; ord: number }
export interface ReadFlow { format: FlowFormat; pages: string[]; shapes: number; callouts: ReadCallout[]; warnings: string[] }

const NOT_A_DIAGRAM = `This file is not a flow diagram Document Forge can read. Upload ${FLOW_TYPES_TEXT} saved by draw.io or Visio.`;
const ENTITIES = 'This file declares its own XML entities (a DOCTYPE), which a flow diagram never needs, so it is not read.';
const TOO_BIG = `The compressed parts of this file would unpack to more than ${FLOW_MAX_INFLATED_MB} MB together, so the file is not read.`;
const TOO_MANY_SHAPES = (n: number) => `This file has ${n.toLocaleString('en-GB')} shapes or more; Flows reads at most ${FLOW_MAX_SHAPES.toLocaleString('en-GB')} in one file. Split the diagram into smaller files and upload them one by one.`;
const DOCTYPE_RE = /<!DOCTYPE|<!ENTITY/i;

// The XML tree, read with exactly the options of the intake reader (server/src/intake/parse.ts), so the guard below sees
// the same diagrams, the same page bodies (CDATA unwrapped, entities decoded) and the same attributes parseDrawio sees.
type XNode = Record<string, unknown>;
const XML_OPTIONS = { preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: '', parseAttributeValue: false, parseTagValue: false, trimValues: false, processEntities: true, htmlEntities: true } as const;
const xml = new XMLParser(XML_OPTIONS);
const xmlOut = new XMLBuilder({ preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: '', processEntities: true, suppressEmptyNode: false, suppressBooleanAttributes: false });
const xTag = (n: XNode): string | undefined => Object.keys(n).find((k) => k !== ':@');
const xKids = (n: XNode): XNode[] => { const t = xTag(n); const v = t ? n[t] : undefined; return Array.isArray(v) ? (v as XNode[]) : []; };
const xAttr = (n: XNode, name: string): string | undefined => { const v = (n[':@'] as Record<string, unknown> | undefined)?.[name]; return v === undefined ? undefined : String(v); };
const xText = (n: XNode): string => (xTag(n) === '#text' ? String(n['#text']) : xKids(n).map(xText).join(''));
function xFind(nodes: XNode[], tags: ReadonlySet<string>, out: XNode[] = []): XNode[] {
  for (const n of nodes) {
    const t = xTag(n);
    if (t && tags.has(t)) out.push(n);
    xFind(xKids(n), tags, out);
  }
  return out;
}
const DIAGRAM = new Set(['diagram']);
const CELLS = new Set(['mxCell', 'object', 'UserObject']);

function parseXml(text: string): XNode[] {
  try { return xml.parse(text) as XNode[]; } catch (e) {
    if (e instanceof RangeError) throw new FlowReadError(`${NOT_A_DIAGRAM} (It is nested too deeply to read.)`);
    throw new FlowReadError(`${NOT_A_DIAGRAM} (This draw.io file is not valid XML.)`);
  }
}

/**
 * Inflates one compressed part with a hard limit: zlib stops at `left` bytes of output whatever the part says. A truncated
 * stream gives what it holds (so its size counts too); a damaged one gives null.
 */
function inflateCapped(raw: Buffer, left: number): Buffer | null {
  if (!raw.length) return null;
  try {
    return inflateRawSync(raw, { maxOutputLength: Math.max(1, left), finishFlush: zlibConstants.Z_SYNC_FLUSH });
  } catch (e) {
    if ((e as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE' || e instanceof RangeError) throw new FlowReadError(TOO_BIG);
    return null;
  }
}

/**
 * Prepares a draw.io file for the intake reader so that it never unpacks anything itself: the XML is parsed as the reader
 * parses it, every compressed page (also one wrapped in CDATA or written with entities, on any page, nested anywhere)
 * is unpacked here within FLOW_MAX_INFLATED for all pages together, checked for a DOCTYPE, and put back as the page's
 * model; a page that cannot be unpacked is emptied with a warning. The reader then gets the rebuilt XML, in which no page
 * is compressed. Throws FlowReadError when the file is refused.
 */
export function guardDrawio(text: string): { text: string; warnings: string[]; shapes: number } {
  const head = text.slice(0, 4096);
  if (!/<mxfile[\s>]|<mxGraphModel[\s>]/i.test(text) || /^\s*[^<\s\uFEFF]/.test(head)) throw new FlowReadError(NOT_A_DIAGRAM);
  // anywhere in the file, inside CDATA and comments too
  if (DOCTYPE_RE.test(text)) throw new FlowReadError(ENTITIES);
  const tree = parseXml(text);
  const warnings: string[] = [];
  let left = FLOW_MAX_INFLATED;
  let changed = false;
  const diagrams = xFind(tree, DIAGRAM);
  diagrams.forEach((d, i) => {
    if (xKids(d).some((k) => xTag(k) === 'mxGraphModel')) return;
    const body = xText(d).trim();
    if (!body) return;
    const name = xAttr(d, 'name') ?? `Page ${i + 1}`;
    const tag = xTag(d)!;
    const skip = () => { d[tag] = [{ mxGraphModel: [] }]; changed = true; warnings.push(`Page "${shownText(name)}" could not be decompressed and was skipped.`); };
    const page = inflateCapped(Buffer.from(body, 'base64'), left);
    if (!page || !page.length) return skip();
    left -= page.length;
    let model: string;
    try { model = decodeURIComponent(page.toString('latin1')); } catch { return skip(); }
    if (DOCTYPE_RE.test(model)) throw new FlowReadError(ENTITIES);
    let nodes: XNode[];
    try { nodes = xml.parse(model) as XNode[]; } catch (e) {
      if (e instanceof RangeError) throw new FlowReadError(`${NOT_A_DIAGRAM} (A page is nested too deeply to read.)`);
      return skip();
    }
    if (xFind(nodes, DIAGRAM).length) throw new FlowReadError('A compressed page of this draw.io file holds pages of its own, which draw.io never writes, so the file is not read.');
    const models = nodes.filter((n) => xTag(n) === 'mxGraphModel');
    d[tag] = models.length ? models : [{ mxGraphModel: nodes }];
    changed = true;
  });
  // every page the reader will look at now has its model or is empty: nothing is left for it to unpack
  for (const d of diagrams) {
    if (!xKids(d).some((k) => xTag(k) === 'mxGraphModel') && xText(d).trim()) throw new FlowReadError(NOT_A_DIAGRAM);
  }
  const shapes = xFind(tree, CELLS).length;
  if (shapes > FLOW_MAX_SHAPES) throw new FlowReadError(TOO_MANY_SHAPES(shapes));
  return { text: changed ? (xmlOut.build(tree) as string) : text, warnings, shapes };
}

interface ZipEntry { name: string; method: number; flags: number; csize: number; offset: number }

/** The entries of a zip from its central directory, or undefined when the bytes are not a zip this reader takes. */
function zipEntries(b: Buffer): ZipEntry[] | undefined {
  if (b.length < 22 || b.readUInt32LE(0) !== 0x04034b50) return undefined;
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return undefined;
  const count = b.readUInt16LE(eocd + 10);
  let p = b.readUInt32LE(eocd + 16);
  if (count === 0xffff || p === 0xffffffff || count > VSDX_MAX_ENTRIES) return undefined;
  const out: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (p + 46 > b.length || b.readUInt32LE(p) !== 0x02014b50) return undefined;
    const flags = b.readUInt16LE(p + 8);
    const method = b.readUInt16LE(p + 10);
    const csize = b.readUInt32LE(p + 20);
    const n = b.readUInt16LE(p + 28);
    const offset = b.readUInt32LE(p + 42);
    if (csize === 0xffffffff || offset === 0xffffffff || p + 46 + n > b.length) return undefined;
    out.push({ name: b.subarray(p + 46, p + 46 + n).toString('utf8'), method, flags, csize, offset });
    p += 46 + n + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
  }
  return out;
}

/**
 * The page parts of a Visio file, each unpacked here with a hard limit (FLOW_MAX_INFLATED for all of them together,
 * whatever sizes the zip declares), checked for a DOCTYPE and for the number of shapes, then packed again uncompressed
 * into a small zip for the intake reader, so it never unpacks anything the limit did not cover.
 */
export async function guardVsdx(bytes: Uint8Array): Promise<Buffer> {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries = zipEntries(b);
  if (!entries) throw new FlowReadError(NOT_A_DIAGRAM);
  const parts = entries.filter((e) => /^visio\/pages\/[^/]+\.xml$/i.test(e.name));
  if (!parts.some((e) => /^visio\/pages\/page\d+\.xml$/i.test(e.name))) throw new FlowReadError(NOT_A_DIAGRAM);
  let left = FLOW_MAX_INFLATED;
  let shapes = 0;
  const zip = new JSZip();
  const seen = new Set<string>();
  for (const e of parts) {
    const key = e.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (e.flags & 1) throw new FlowReadError(`${NOT_A_DIAGRAM} (It is password protected.)`);
    const at = e.offset;
    if (at + 30 > b.length || b.readUInt32LE(at) !== 0x04034b50) throw new FlowReadError(NOT_A_DIAGRAM);
    const start = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28);
    if (start + e.csize > b.length) throw new FlowReadError(NOT_A_DIAGRAM);
    const raw = b.subarray(start, start + e.csize);
    let data: Buffer;
    if (e.method === 0) {
      if (raw.length > left) throw new FlowReadError(TOO_BIG);
      data = raw;
    } else if (e.method === 8) {
      try { data = inflateRawSync(raw, { maxOutputLength: Math.max(1, left) }); } catch (err) {
        if ((err as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE' || err instanceof RangeError) throw new FlowReadError(TOO_BIG);
        throw new FlowReadError(`${NOT_A_DIAGRAM} (A page of it is damaged.)`);
      }
    } else throw new FlowReadError(`${NOT_A_DIAGRAM} (A page of it is packed in a way Visio does not use.)`);
    left -= data.length;
    const s = data.toString('utf8');
    if (DOCTYPE_RE.test(s)) throw new FlowReadError(ENTITIES);
    shapes += s.match(/<Shape[\s>/]/g)?.length ?? 0;
    if (shapes > FLOW_MAX_SHAPES) throw new FlowReadError(TOO_MANY_SHAPES(shapes));
    zip.file(e.name, data);
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
}

/** Shapes of the parsed blocks with their page: a heading block starts a page when the file has more than one. */
function shapesWithPages(blocks: ParsedBlock[], pages: string[]): { id: string; text: string; page: string }[] {
  let page = pages.length === 1 ? pages[0] : '';
  const out: { id: string; text: string; page: string }[] = [];
  for (const b of blocks) {
    if (b.type === 'heading' && pages.length > 1) page = b.text;
    else if (b.type === 'shape') out.push({ id: b.id ?? '', text: b.text, page });
  }
  return out;
}

/** Reads a flow file for its callouts with the given marker. Throws FlowReadError with a plain sentence when refused. */
export async function readFlowFile(bytes: Uint8Array, fileName: string, marker: string): Promise<ReadFlow> {
  const format = flowFormat(fileName);
  if (!format) throw new FlowReadError(`Flows reads ${FLOW_TYPES_TEXT}. Other files are not read.`);
  if (bytes.length > FLOW_MAX_BYTES) throw new FlowReadError(`This file is larger than the ${FLOW_MAX_BYTES / 1024 / 1024} MB limit for a flow file.`);
  if (!bytes.length) throw new FlowReadError('This file is empty.');
  let blocks: ParsedBlock[];
  let pages: string[];
  let warnings: string[];
  if (format === 'drawio') {
    const guarded = guardDrawio(Buffer.from(bytes).toString('utf8'));
    try {
      const doc = parseDrawio(guarded.text);
      blocks = doc.blocks; pages = doc.sheets ?? []; warnings = [...guarded.warnings, ...doc.warnings];
    } catch (e) {
      throw new FlowReadError(`${NOT_A_DIAGRAM} (${(e as Error).message})`);
    }
  } else {
    const clean = await guardVsdx(bytes);
    try {
      const doc = await parseFile(clean, 'flow.vsdx');
      blocks = doc.blocks; pages = doc.sheets ?? []; warnings = doc.warnings;
    } catch (e) {
      throw new FlowReadError(`${NOT_A_DIAGRAM} (${(e as Error).message})`);
    }
  }
  pages = pages.map(shownText);
  const re = markerPattern(marker);
  const shapes = shapesWithPages(blocks, pages);
  if (shapes.length > FLOW_MAX_SHAPES) throw new FlowReadError(TOO_MANY_SHAPES(shapes.length));
  const callouts: ReadCallout[] = [];
  for (const s of shapes) {
    // bidirectional and control characters go before the marker is looked for, so the reference and the text agree
    const text = shownText(s.text);
    const c = findCallout(text, re);
    if (!c) continue;
    if (callouts.length >= FLOW_MAX_CALLOUTS) {
      throw new FlowReadError(`This file has more than ${FLOW_MAX_CALLOUTS.toLocaleString('en-GB')} shapes that hold the marker; Flows keeps at most ${FLOW_MAX_CALLOUTS.toLocaleString('en-GB')} callouts from one file. Split the diagram into smaller files, or use a marker that only tech-dev shapes hold.`, 'callouts');
    }
    const cut = text.length > CALLOUT_TEXT_MAX ? `${text.slice(0, CALLOUT_TEXT_MAX)} ...` : text;
    callouts.push({ ref: shownText(c.ref), text: cut, shapeId: s.id, page: s.page, ord: callouts.length + 1 });
  }
  return { format, pages, shapes: shapes.length, callouts, warnings };
}

// ---------------------------------------------------------------------------------------------------------------------
// Matching a file to a Flow Inventory entry
// ---------------------------------------------------------------------------------------------------------------------

/** A name made comparable: no folder, no extension, lower case, every run of other characters one space. */
export function normName(s: string): string {
  let t = String(s ?? '').trim();
  t = t.replace(/[?#].*$/, '');
  t = t.slice(Math.max(t.lastIndexOf('/'), t.lastIndexOf('\\')) + 1);
  try { t = decodeURIComponent(t); } catch { /* keep as typed */ }
  t = t.replace(/\.drawio\.xml$/i, '').replace(/\.(drawio|vsdx|vsd|xml|png|svg|pdf|bpmn)$/i, '');
  return t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export type AutoMatch = { ord: number; by: 'link' | 'name' | 'ref' } | { ord: null; several: number[] };

/**
 * The Flow Inventory entry a file is named after: its link's file name, else its name, else its reference at the start
 * of the file name (FL-01-enrollment.drawio is FL-01). The first test that finds exactly one entry wins; a test that
 * finds several leaves the file not matched, for a person to choose. Never guessed from the content.
 */
export function matchFlow(fileName: string, flows: readonly RegisterFlow[]): AutoMatch {
  const f = normName(fileName);
  if (!f) return { ord: null, several: [] };
  const tests: ['link' | 'name' | 'ref', (x: RegisterFlow) => boolean][] = [
    ['link', (x) => !!x.link.trim() && normName(x.link) === f],
    ['name', (x) => !!x.name.trim() && normName(x.name) === f],
    ['ref', (x) => { const r = normName(x.ref); return !!r && (f === r || f.startsWith(`${r} `)); }],
  ];
  for (const [by, t] of tests) {
    const hits = flows.filter(t);
    if (hits.length === 1) return { ord: hits[0].ord, by };
    if (hits.length > 1) return { ord: null, several: hits.map((h) => h.ord) };
  }
  return { ord: null, several: [] };
}
