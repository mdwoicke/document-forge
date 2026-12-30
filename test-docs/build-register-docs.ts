// Builds the synthetic requirements register pack (test-docs/04-requirements-register) for the register lane of
// Delivery Forge. Cedar Ridge Dental Administrators and the Veterans Community Dental Program are invented, as is every
// person, system and number in the pack. Only this pack is written: the other packs are left alone (their builder,
// build-test-docs.ts, is not imported because it rebuilds them when loaded).
//
//   node --experimental-strip-types --experimental-sqlite --disable-warning=ExperimentalWarning test-docs/build-register-docs.ts               build and verify
//   node --experimental-strip-types --experimental-sqlite --disable-warning=ExperimentalWarning test-docs/build-register-docs.ts --verify-only verify what is on disk
//   node --experimental-strip-types --experimental-sqlite --disable-warning=ExperimentalWarning test-docs/build-register-docs.ts --wave2       build only the wave 2 files
//                                                         (flows/*.drawio, current-system-baseline.xlsx) and verify
//
// The wave 1 files (requirements-register.xlsx, feature-form-template.docx) are live test data: their sha256 is pinned
// below, every run checks it, and a full build refuses to write either file if its bytes would change.
//
// The rows themselves live in server/src/reqregister/fixture.ts, so the tests seed exactly what is in the file.
// Output is byte for byte deterministic: the archives are re-zipped with fixed entry dates (as build-test-docs.ts does).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Document, HeadingLevel, Packer, Paragraph, TextRun } from 'docx';
import JSZip from 'jszip';
import {
  BASELINE_FILE, BASELINE_HEADER, BASELINE_HEADER_ROW, BASELINE_ITEMS, BASELINE_SHEET, FIXED_DATE, FLOW_FILES, FLOW_FILES_FOLDER, ORG,
  REGISTER_ROWS, SYNTHETIC_LINE, baselineWorkbookBytes, drawioXml, expectedCallouts, registerWorkbookBytes,
} from '../server/src/reqregister/fixture.ts';
import { parseDrawio } from '../server/src/intake/parse.ts';
import { readWorkbook } from '../server/src/reqregister/workbook.ts';
import { detect, parseWithMapping } from '../server/src/reqregister/importer.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, '04-requirements-register');
const XLSX = 'requirements-register.xlsx';
const DOCX = 'feature-form-template.docx';
/** The wave 1 files as they went live. They must never change. */
export const PINNED_SHA256: Record<string, string> = {
  [XLSX]: '033694d9cf88ef05c53b7d2f6df060a8a11480d6d49b6474da36c6cd72b5d21b',
  [DOCX]: 'c94c3e81a246b2998fc25ac9a7e95f61b99e22a4e23d7565e886544441f9e57e',
};

async function normalizeZip(buf: Buffer | Uint8Array): Promise<Buffer> {
  const zin = await JSZip.loadAsync(buf);
  const zout = new JSZip();
  const iso = FIXED_DATE.toISOString().replace(/\.\d{3}Z$/, 'Z');
  for (const name of Object.keys(zin.files).sort()) {
    const f = zin.files[name];
    if (f.dir) continue;
    let content: Uint8Array | string = await f.async('uint8array');
    if (name === 'docProps/core.xml') {
      content = Buffer.from(content).toString('utf8')
        .replace(/(<dcterms:created[^>]*>)[^<]*(<)/, `$1${iso}$2`)
        .replace(/(<dcterms:modified[^>]*>)[^<]*(<)/, `$1${iso}$2`);
    }
    zout.file(name, content, { date: FIXED_DATE, createFolders: false });
  }
  return zout.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 }, platform: 'DOS' });
}

/** The template's headings: a different order and wording from the default outline, and one that matches nothing. */
export const TEMPLATE_HEADINGS: { level: 1 | 2; text: string }[] = [
  { level: 1, text: 'Overview of the feature' },
  { level: 1, text: 'Sign-off and approval' },
  { level: 1, text: 'Business requirements' },
  { level: 2, text: 'Process flows and callouts' },
  { level: 1, text: 'Estimate' },
  { level: 1, text: 'Delivery notes for the vendor' },
  { level: 1, text: 'Open questions and assumptions' },
  { level: 1, text: 'Current system and what changes' },
  { level: 1, text: 'Jira stories' },
];

async function templateBytes(): Promise<Buffer> {
  const children: Paragraph[] = [
    new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun('VCDP feature form')] }),
    new Paragraph({ children: [new TextRun({ text: SYNTHETIC_LINE, italics: true })] }),
  ];
  for (const h of TEMPLATE_HEADINGS) {
    children.push(new Paragraph({ heading: h.level === 1 ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2, children: [new TextRun(h.text)] }));
    children.push(new Paragraph({ children: [new TextRun('Guidance for the product owner goes here.')] }));
  }
  const doc = new Document({
    creator: `${ORG} (synthetic test data)`, title: 'VCDP feature form template (synthetic)', description: SYNTHETIC_LINE,
    sections: [{ children }],
  });
  return normalizeZip(await Packer.toBuffer(doc));
}

async function build(): Promise<Record<string, Buffer>> {
  return {
    [XLSX]: await normalizeZip(await registerWorkbookBytes()),
    [DOCX]: await templateBytes(),
  };
}

/** The wave 2 files, by their path under the pack folder (flow files with LF line endings). */
async function buildWave2(): Promise<Record<string, Buffer>> {
  const out: Record<string, Buffer> = {};
  for (const f of FLOW_FILES) out[`${FLOW_FILES_FOLDER}/${f.fileName}`] = Buffer.from(drawioXml(f), 'utf8');
  out[BASELINE_FILE] = await normalizeZip(await baselineWorkbookBytes());
  return out;
}

const hash = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

async function verify(): Promise<boolean> {
  let ok = true;
  console.log('wave 1 files (pinned)');
  for (const [name, want] of Object.entries(PINNED_SHA256)) {
    const got = hash(fs.readFileSync(path.join(OUT, name)));
    console.log(`  ${got === want ? 'ok ' : 'NO '} ${name} sha256 ${got.slice(0, 16)} (pinned ${want.slice(0, 16)})`);
    if (got !== want) ok = false;
  }
  const xlsx = fs.readFileSync(path.join(OUT, XLSX));
  const wb = await readWorkbook(xlsx);
  const det = detect(wb);
  const p = parseWithMapping(wb, det.mapping);
  const want = REGISTER_ROWS.length;
  const line = (cond: boolean, text: string) => { console.log(`  ${cond ? 'ok ' : 'NO '} ${text}`); if (!cond) ok = false; };
  console.log(`${XLSX}`);
  line(p.rows.length === want, `${p.rows.length} register rows read (expected ${want})`);
  line(p.counts.blankSkipped === 1, `${p.counts.blankSkipped} blank row skipped`);
  line(p.capabilities.length === 30, `${p.capabilities.length} capabilities on the map`);
  line(p.capabilities.filter((c) => c.struck).length === 2, `${p.capabilities.filter((c) => c.struck).length} struck capabilities (1.3 and 1.2.2)`);
  line(p.capabilities.filter((c) => c.partlyStruck).length === 1, `${p.capabilities.filter((c) => c.partlyStruck).length} partly struck capability (2.3.2)`);
  line(p.flows.length === 8, `${p.flows.length} flows in the Flow Inventory`);
  line(det.mapping.headerRow === 3 && Object.keys(det.mapping.columns).length === 10, `header on row ${det.mapping.headerRow} with ${Object.keys(det.mapping.columns).length} columns detected`);
  line(wb.sheets.some((s) => s.rows.some((r) => [...r.cells.values()].some((c) => c.text === SYNTHETIC_LINE))), 'the synthetic line is on the workbook');
  const docx = await JSZip.loadAsync(fs.readFileSync(path.join(OUT, DOCX)));
  const xml = await docx.file('word/document.xml')!.async('string');
  console.log(`${DOCX}`);
  line(TEMPLATE_HEADINGS.every((h) => xml.includes(h.text)), `${TEMPLATE_HEADINGS.length} headings present`);
  line(xml.includes(SYNTHETIC_LINE), 'the synthetic line is on the template');
  return ok;
}

async function verifyWave2(): Promise<boolean> {
  let ok = true;
  const line = (cond: boolean, text: string) => { console.log(`  ${cond ? 'ok ' : 'NO '} ${text}`); if (!cond) ok = false; };
  for (const f of FLOW_FILES) {
    const rel = `${FLOW_FILES_FOLDER}/${f.fileName}`;
    console.log(rel);
    const text = fs.readFileSync(path.join(OUT, rel), 'utf8');
    line(!text.includes('\r'), 'LF line endings');
    const parsed = parseDrawio(text);
    const shapes = new Map(parsed.blocks.filter((b) => b.type === 'shape').map((b) => [(b as { id: string }).id, (b as { text: string }).text]));
    line(f.shapes.every((s) => shapes.get(s.id) === s.text), `${f.shapes.length} shapes read by the intake reader with the expected text`);
    line(parsed.sheets.length === f.pages.length, `${parsed.sheets.length} page(s), ${f.pages.filter((p) => p.compressed).length} compressed`);
    line(text.includes(SYNTHETIC_LINE), 'the synthetic line is on every page');
    console.log(`       callouts: ${expectedCallouts(f).map((s) => s.callout!.ref || '(no reference)').join(', ')}`);
  }
  console.log(BASELINE_FILE);
  const wb = await readWorkbook(fs.readFileSync(path.join(OUT, BASELINE_FILE)));
  const sheet = wb.sheets.find((s) => s.name === BASELINE_SHEET);
  line(!!sheet, `sheet "${BASELINE_SHEET}" present`);
  if (sheet) {
    const head = sheet.rows.find((r) => r.rowNo === BASELINE_HEADER_ROW);
    line(!!head && BASELINE_HEADER.every((h, i) => head.cells.get(i + 1)?.text === h), `header ${BASELINE_HEADER.join(', ')} on row ${BASELINE_HEADER_ROW}`);
    const data = sheet.rows.filter((r) => r.rowNo > BASELINE_HEADER_ROW && [...r.cells.values()].some((c) => c.text.trim()));
    line(data.length === BASELINE_ITEMS.length, `${data.length} items (expected ${BASELINE_ITEMS.length})`);
    const kinds = (k: string) => BASELINE_ITEMS.filter((i) => i.match.kind === k).length;
    console.log(`       ${kinds('exact')} word for word, ${kinds('near')} near, ${kinds('unrelated')} unrelated, ${new Set(BASELINE_ITEMS.map((i) => i.group).filter(Boolean)).size} old feature names`);
  }
  line(wb.sheets.some((s) => s.rows.some((r) => [...r.cells.values()].some((c) => c.text === SYNTHETIC_LINE))), 'the synthetic line is on the workbook');
  return ok;
}

const wave2Only = process.argv.includes('--wave2');
if (!process.argv.includes('--verify-only')) {
  fs.mkdirSync(path.join(OUT, FLOW_FILES_FOLDER), { recursive: true });
  const a = { ...(wave2Only ? {} : await build()), ...await buildWave2() };
  const b = { ...(wave2Only ? {} : await build()), ...await buildWave2() };
  for (const name of Object.keys(a)) {
    if (hash(a[name]) !== hash(b[name])) throw new Error(`${name} is not deterministic: two builds differ.`);
    if (PINNED_SHA256[name] && hash(a[name]) !== PINNED_SHA256[name]) {
      console.log(`NOT written: ${name} would change (sha256 ${hash(a[name]).slice(0, 16)}, pinned ${PINNED_SHA256[name].slice(0, 16)}). It is live test data.`);
      continue;
    }
    fs.writeFileSync(path.join(OUT, name), a[name]);
    console.log(`wrote ${name} (${a[name].length} bytes, sha256 ${hash(a[name]).slice(0, 16)})`);
  }
}
const ok = (await verify()) && (await verifyWave2());
console.log(ok ? 'The register pack opens and holds what the answer key says.' : 'VERIFICATION FAILED');
process.exitCode = ok ? 0 : 1;
