// Storyboard slides: a title slide, then one slide per stage frame, 16:9, plain text boxes. PowerPoint (.pptx) is
// written by hand as the minimum OOXML package PowerPoint opens without a repair (jszip, no template); PDF with pdfkit
// at the same 16:9 size. Every word on a slide comes from the frame, which comes from the project.
import JSZip from 'jszip';
import PDFDocument from 'pdfkit';
import type { StoryFrame, Storyboard } from '../../../shared/storyboard.ts';
import { UNGATED_STAGES } from '../routes/present.ts';

// ---------- shared wording ----------

export const dayText = (iso?: string) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '');

/** The state of a frame in words, and the colour it is drawn in. */
export function stateBadge(f: Pick<StoryFrame, 'stage' | 'state' | 'outputs' | 'note'>): { text: string; tone: 'green' | 'amber' | 'grey' | 'teal' | 'red' } {
  if (f.note?.startsWith('Not run yet')) return { text: 'Not run yet', tone: 'grey' };
  if (f.state === 'awaiting-approval') return { text: 'Waiting for approval', tone: 'amber' };
  if (f.state === 'stale') return { text: 'Approved, source changed', tone: 'amber' };
  if (f.state === 'error') return { text: 'Last run failed', tone: 'red' };
  if (f.state === 'running') return { text: 'Running now', tone: 'teal' };
  if (UNGATED_STAGES.includes(f.stage)) return { text: 'Open, no approval needed', tone: 'teal' };
  if (f.state === 'approved') return { text: 'Approved', tone: 'green' };
  return { text: 'Not approved yet', tone: 'grey' };
}

/** The gate line under a frame: the gate, then who passed it. */
export function gateLine(f: StoryFrame): string {
  if (f.passedBy) return `Passed by ${f.passedBy} on ${dayText(f.passedAt)}.`;
  if (f.state === 'awaiting-approval') return 'Not passed yet: waiting for approval.';
  return '';
}

const TONE_HEX = { green: '15803D', amber: 'B45309', grey: '6B7280', teal: '0F766E', red: 'B91C1C' } as const;
const INK = '1F2937';
const MUTED = '6B7280';
const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).replace(/\s+\S*$/, '')}…`);
const firstN = <T,>(xs: T[], n: number) => xs.slice(0, n);

// ---------- PowerPoint ----------

const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const EMU = 914400; // per inch
const SLIDE_W = 12192000; const SLIDE_H = 6858000;
const inch = (n: number) => Math.round(n * EMU);

/** XML text: escaped, with characters XML 1.0 forbids removed. */
export function xmlText(s: string): string {
  // eslint-disable-next-line no-control-regex
  return String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '').replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

interface Run { text: string; size?: number; bold?: boolean; italic?: boolean; color?: string }
type Para = Run[] | { runs: Run[]; bullet?: boolean; space?: number };

function runXml(r: Run): string {
  return `<a:r><a:rPr lang="en-US" sz="${Math.round((r.size ?? 14) * 100)}"${r.bold ? ' b="1"' : ''}${r.italic ? ' i="1"' : ''} dirty="0"><a:solidFill><a:srgbClr val="${r.color ?? INK}"/></a:solidFill><a:latin typeface="Calibri"/><a:cs typeface="Calibri"/></a:rPr><a:t>${xmlText(r.text)}</a:t></a:r>`;
}
function paraXml(p: Para): string {
  const { runs, bullet, space } = Array.isArray(p) ? { runs: p, bullet: false, space: 0 } : p;
  const pPr = bullet
    ? `<a:pPr marL="228600" indent="-228600"${space ? '' : ''}>${space ? `<a:spcBef><a:spcPts val="${space * 100}"/></a:spcBef>` : ''}<a:buFont typeface="Arial"/><a:buChar char="&#8226;"/></a:pPr>`
    : `<a:pPr>${space ? `<a:spcBef><a:spcPts val="${space * 100}"/></a:spcBef>` : ''}<a:buNone/></a:pPr>`;
  const size = runs[0]?.size ?? 14;
  return `<a:p>${pPr}${runs.filter((r) => r.text).map(runXml).join('')}<a:endParaRPr lang="en-US" sz="${Math.round(size * 100)}" dirty="0"/></a:p>`;
}
function textBox(id: number, name: string, x: number, y: number, w: number, h: number, paras: Para[], opts: { fill?: string; anchor?: 't' | 'ctr' | 'b'; center?: boolean } = {}): string {
  const fill = opts.fill ? `<a:solidFill><a:srgbClr val="${opts.fill}"/></a:solidFill>` : '<a:noFill/>';
  const ps = paras.length ? paras : [[{ text: '' }]];
  const body = ps.map((p) => (opts.center ? paraXml(p).replace('<a:pPr>', '<a:pPr algn="ctr">').replace('<a:pPr marL', '<a:pPr algn="ctr" marL') : paraXml(p))).join('');
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${xmlText(name)} ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>`
    + `<p:spPr><a:xfrm><a:off x="${inch(x)}" y="${inch(y)}"/><a:ext cx="${inch(w)}" cy="${inch(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill}</p:spPr>`
    + `<p:txBody><a:bodyPr wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720" rtlCol="0" anchor="${opts.anchor ?? 't'}"><a:normAutofit/></a:bodyPr><a:lstStyle/>${body}</p:txBody></p:sp>`;
}
const spTree = (shapes: string) => `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${shapes}</p:spTree></p:cSld>`;
const slideXml = (shapes: string) => `${XML}<p:sld ${NS}>${spTree(shapes)}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;

function titleSlide(sb: Storyboard, made: string): string {
  return slideXml([
    textBox(2, 'Eyebrow', 0.8, 1.3, 11.7, 0.5, [[{ text: 'STORYBOARD', size: 14, bold: true, color: '0F766E' }]]),
    textBox(3, 'Title', 0.8, 1.8, 11.7, 1.3, [[{ text: clip(sb.project.name, 80), size: 40, bold: true }]]),
    textBox(4, 'Subtitle', 0.8, 3.1, 11.7, 0.7, [[{ text: `What the agents do, one stage at a time (${sb.project.key})`, size: 22, color: MUTED }]]),
    textBox(5, 'Summary', 0.8, 4.0, 11.7, 1.2, [[{ text: clip(sb.summary, 220), size: 18 }]]),
    textBox(6, 'Footer', 0.8, 6.3, 11.7, 0.6, [[{ text: `Built from the project as it stood on ${made}. Every number and example comes from the project; owners and gates from the agent cards.`, size: 12, color: MUTED }]]),
  ].join(''));
}

function frameSlide(f: StoryFrame, sb: Storyboard): string {
  const badge = stateBadge(f);
  const left: Para[] = [
    [{ text: 'Owner  ', size: 14, bold: true, color: MUTED }, { text: clip(f.owner, 70), size: 14 }],
    { runs: [{ text: 'Agent  ', size: 14, bold: true, color: MUTED }, { text: clip(f.agent, 70), size: 14 }], space: 4 },
    { runs: [{ text: 'In', size: 14, bold: true, color: MUTED }], space: 10 },
    ...firstN(f.inputs, 3).map((t) => ({ runs: [{ text: clip(t, 90), size: 13 }], bullet: true })),
    { runs: [{ text: 'Out', size: 14, bold: true, color: MUTED }], space: 10 },
    ...firstN(f.outputs, 4).map((t) => ({ runs: [{ text: clip(t, 90), size: 13 }], bullet: true })),
  ];
  const right: Para[] = [[{ text: f.examples.length ? 'Examples from this project' : 'Examples', size: 14, bold: true, color: MUTED }]];
  if (f.examples.length) for (const e of f.examples) right.push({ runs: [{ text: `${e.id}  `, size: 13, bold: true, color: '0F766E' }, { text: clip(e.text, 110), size: 13 }], space: 8 });
  else right.push({ runs: [{ text: badge.text === 'Not run yet' ? 'None yet: this stage has not run on this project.' : 'No items to show for this stage.', size: 13, italic: true, color: MUTED }], space: 8 });
  const gate: Para[] = [[{ text: 'Human gate  ', size: 13, bold: true }, { text: clip(f.gate, 150), size: 13 }]];
  const passed = gateLine(f);
  const extra = [passed, f.note && !f.note.startsWith('Waiting for approval') ? f.note : f.note?.replace(/^Waiting for approval\.\s*/, '')].filter((s): s is string => !!s);
  if (extra.length) gate.push({ runs: [{ text: clip(extra.join(' '), 170), size: 12, color: badge.tone === 'amber' ? TONE_HEX.amber : MUTED }], space: 2 });
  return slideXml([
    textBox(2, 'Eyebrow', 0.5, 0.3, 9.5, 0.4, [[{ text: `Stage ${f.number} of ${sb.frames.length}  ·  ${clip(sb.project.name, 70)}`, size: 12, color: MUTED }]]),
    textBox(3, 'Title', 0.5, 0.65, 9.5, 0.75, [[{ text: `${f.number}. ${f.title}`, size: 30, bold: true }]]),
    textBox(4, 'State', 10.2, 0.75, 2.65, 0.5, [[{ text: badge.text, size: 13, bold: true, color: 'FFFFFF' }]], { fill: TONE_HEX[badge.tone], anchor: 'ctr', center: true }),
    textBox(5, 'Purpose', 0.5, 1.45, 12.3, 0.85, [[{ text: clip(f.purpose, 340), size: 13, italic: true, color: MUTED }]]),
    textBox(6, 'Owner and agent', 0.5, 2.35, 6.6, 3.75, left),
    textBox(7, 'Examples', 7.35, 2.35, 5.45, 3.75, right, { fill: 'F3F4F6' }),
    textBox(8, 'Gate', 0.5, 6.2, 12.3, 1.0, gate, { fill: 'ECFDF5' }),
  ].join(''));
}

const THEME = `${XML}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Storyboard"><a:themeElements>`
  + '<a:clrScheme name="Storyboard"><a:dk1><a:srgbClr val="1F2937"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="111827"/></a:dk2><a:lt2><a:srgbClr val="F3F4F6"/></a:lt2>'
  + '<a:accent1><a:srgbClr val="0F766E"/></a:accent1><a:accent2><a:srgbClr val="B45309"/></a:accent2><a:accent3><a:srgbClr val="15803D"/></a:accent3><a:accent4><a:srgbClr val="6B7280"/></a:accent4>'
  + '<a:accent5><a:srgbClr val="1D4ED8"/></a:accent5><a:accent6><a:srgbClr val="B91C1C"/></a:accent6><a:hlink><a:srgbClr val="0F766E"/></a:hlink><a:folHlink><a:srgbClr val="6B7280"/></a:folHlink></a:clrScheme>'
  + '<a:fontScheme name="Storyboard"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>'
  + '<a:fmtScheme name="Storyboard"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>'
  + '<a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>'
  + '<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>'
  + '<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>'
  + '</a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>';

const LVL = (sz: number) => `<a:lvl1pPr marL="0" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:defRPr sz="${sz}" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl1pPr>`;
const MASTER = `${XML}<p:sldMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>${spTree('').replace('<p:cSld>', '').replace('</p:cSld>', '')}</p:cSld>`
  + '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>'
  + '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>'
  + `<p:txStyles><p:titleStyle>${LVL(4000)}</p:titleStyle><p:bodyStyle>${LVL(1800)}</p:bodyStyle><p:otherStyle>${LVL(1800)}</p:otherStyle></p:txStyles></p:sldMaster>`;
const LAYOUT = `${XML}<p:sldLayout ${NS} type="blank" preserve="1"><p:cSld name="Blank">${spTree('').replace('<p:cSld>', '').replace('</p:cSld>', '')}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;

const rels = (list: [string, string, string][]) => `${XML}<Relationships xmlns="${PKG_REL}">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`).join('')}</Relationships>`;

/** The storyboard as a PowerPoint file: a title slide, then one slide per frame. */
export async function storyboardPptx(sb: Storyboard, now = new Date()): Promise<Buffer> {
  const made = dayText(now.toISOString());
  const slides = [titleSlide(sb, made), ...sb.frames.map((f) => frameSlide(f, sb))];
  const zip = new JSZip();
  const CT = 'application/vnd.openxmlformats-officedocument';
  zip.file('[Content_Types].xml', `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
    + `<Override PartName="/ppt/presentation.xml" ContentType="${CT}.presentationml.presentation.main+xml"/>`
    + `<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="${CT}.presentationml.slideMaster+xml"/>`
    + `<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="${CT}.presentationml.slideLayout+xml"/>`
    + `<Override PartName="/ppt/theme/theme1.xml" ContentType="${CT}.theme+xml"/>`
    + `<Override PartName="/ppt/presProps.xml" ContentType="${CT}.presentationml.presProps+xml"/>`
    + `<Override PartName="/ppt/viewProps.xml" ContentType="${CT}.presentationml.viewProps+xml"/>`
    + `<Override PartName="/ppt/tableStyles.xml" ContentType="${CT}.presentationml.tableStyles+xml"/>`
    + slides.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="${CT}.presentationml.slide+xml"/>`).join('')
    + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
    + `<Override PartName="/docProps/app.xml" ContentType="${CT}.extended-properties+xml"/></Types>`);
  zip.file('_rels/.rels', rels([
    ['rId1', `${REL}/officeDocument`, 'ppt/presentation.xml'],
    ['rId2', 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties', 'docProps/core.xml'],
    ['rId3', `${REL}/extended-properties`, 'docProps/app.xml'],
  ]));
  const iso = now.toISOString().replace(/\.\d+Z$/, 'Z');
  zip.file('docProps/core.xml', `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">`
    + `<dc:title>${xmlText(`${sb.project.name}: storyboard`)}</dc:title><dc:creator>Document Forge</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${iso}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${iso}</dcterms:modified></cp:coreProperties>`);
  zip.file('docProps/app.xml', `${XML}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>Document Forge</Application><Slides>${slides.length}</Slides><PresentationFormat>Widescreen</PresentationFormat></Properties>`);
  zip.file('ppt/presentation.xml', `${XML}<p:presentation ${NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>`
    + `<p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 10}"/>`).join('')}</p:sldIdLst>`
    + `<p:sldSz cx="${SLIDE_W}" cy="${SLIDE_H}"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle>${LVL(1800)}</p:defaultTextStyle></p:presentation>`);
  zip.file('ppt/_rels/presentation.xml.rels', rels([
    ['rId1', `${REL}/slideMaster`, 'slideMasters/slideMaster1.xml'],
    ['rId2', `${REL}/theme`, 'theme/theme1.xml'],
    ['rId3', `${REL}/presProps`, 'presProps.xml'],
    ['rId4', `${REL}/viewProps`, 'viewProps.xml'],
    ['rId5', `${REL}/tableStyles`, 'tableStyles.xml'],
    ...slides.map((_, i): [string, string, string] => [`rId${i + 10}`, `${REL}/slide`, `slides/slide${i + 1}.xml`]),
  ]));
  zip.file('ppt/presProps.xml', `${XML}<p:presentationPr ${NS}/>`);
  zip.file('ppt/viewProps.xml', `${XML}<p:viewPr ${NS}><p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr><p:gridSpacing cx="76200" cy="76200"/></p:viewPr>`);
  zip.file('ppt/tableStyles.xml', `${XML}<a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`);
  zip.file('ppt/theme/theme1.xml', THEME);
  zip.file('ppt/slideMasters/slideMaster1.xml', MASTER);
  zip.file('ppt/slideMasters/_rels/slideMaster1.xml.rels', rels([['rId1', `${REL}/slideLayout`, '../slideLayouts/slideLayout1.xml'], ['rId2', `${REL}/theme`, '../theme/theme1.xml']]));
  zip.file('ppt/slideLayouts/slideLayout1.xml', LAYOUT);
  zip.file('ppt/slideLayouts/_rels/slideLayout1.xml.rels', rels([['rId1', `${REL}/slideMaster`, '../slideMasters/slideMaster1.xml']]));
  slides.forEach((xml, i) => {
    zip.file(`ppt/slides/slide${i + 1}.xml`, xml);
    zip.file(`ppt/slides/_rels/slide${i + 1}.xml.rels`, rels([['rId1', `${REL}/slideLayout`, '../slideLayouts/slideLayout1.xml']]));
  });
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' });
}

// ---------- PDF ----------

/** Text the standard PDF fonts can draw (WinAnsi): a few common symbols mapped, anything else dropped. */
export function pdfText(s: string): string {
  return String(s ?? '').replace(/→/g, '->').replace(/←/g, '<-').replace(/[≤]/g, '<=').replace(/[≥]/g, '>=').replace(/ /g, ' ')
    // keep Latin-1 and the WinAnsi extras (quotes, dashes, bullet, ellipsis, euro, middle dot)
    .replace(/[^\u0009\u000a -~ -ÿ–—‘’“”•…€]/g, '');
}

const PDF_TONE = { green: '#15803D', amber: '#B45309', grey: '#6B7280', teal: '#0F766E', red: '#B91C1C' } as const;

/** The storyboard as a PDF: the same slides at 16:9 (960 by 540 points). */
export function storyboardPdf(sb: Storyboard, now = new Date()): Promise<Buffer> {
  const W = 960; const H = 540; const M = 40;
  const doc = new PDFDocument({ size: [W, H], margin: 0, autoFirstPage: false, info: { Title: pdfText(`${sb.project.name}: storyboard`), Creator: 'Document Forge' } });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => { doc.on('data', (c: Buffer) => chunks.push(c)); doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });
  const text = (s: string, x: number, y: number, o: { size: number; bold?: boolean; italic?: boolean; color?: string; width: number; height?: number; align?: 'left' | 'center' }) => {
    doc.font(o.bold ? (o.italic ? 'Helvetica-BoldOblique' : 'Helvetica-Bold') : o.italic ? 'Helvetica-Oblique' : 'Helvetica').fontSize(o.size).fillColor(o.color ?? '#1F2937');
    doc.text(pdfText(s), x, y, { width: o.width, height: o.height, ellipsis: true, align: o.align ?? 'left', lineGap: 1.5 });
    return doc.y;
  };

  doc.addPage();
  text('STORYBOARD', 60, 110, { size: 13, bold: true, color: '#0F766E', width: W - 120 });
  text(clip(sb.project.name, 80), 60, 135, { size: 34, bold: true, width: W - 120, height: 90 });
  text(`What the agents do, one stage at a time (${sb.project.key})`, 60, 230, { size: 18, color: '#6B7280', width: W - 120 });
  text(clip(sb.summary, 220), 60, 290, { size: 15, width: W - 120, height: 80 });
  text(`Built from the project as it stood on ${dayText(now.toISOString())}. Every number and example comes from the project; owners and gates from the agent cards.`, 60, 470, { size: 10, color: '#6B7280', width: W - 120 });

  for (const f of sb.frames) {
    doc.addPage();
    const badge = stateBadge(f);
    text(`Stage ${f.number} of ${sb.frames.length}  ·  ${clip(sb.project.name, 70)}`, M, 24, { size: 10, color: '#6B7280', width: 640 });
    text(`${f.number}. ${f.title}`, M, 42, { size: 26, bold: true, width: 640 });
    doc.roundedRect(W - M - 200, 44, 200, 28, 4).fill(PDF_TONE[badge.tone]);
    text(badge.text, W - M - 200, 52, { size: 11, bold: true, color: '#FFFFFF', width: 200, align: 'center' });
    text(clip(f.purpose, 420), M, 86, { size: 11, italic: true, color: '#6B7280', width: W - 2 * M, height: 44 });

    // left column: owner, agent, in, out
    let y = 140;
    const lw = 470;
    const label = (l: string, v: string) => { doc.font('Helvetica-Bold').fontSize(11).fillColor('#6B7280').text(`${l}  `, M, y, { continued: true }); doc.font('Helvetica').fillColor('#1F2937').text(pdfText(clip(v, 70)), { width: lw }); y = doc.y + 4; };
    label('Owner', f.owner);
    label('Agent', f.agent);
    const list = (head: string, lines: string[], n: number) => {
      y += 6;
      y = text(head, M, y, { size: 11, bold: true, color: '#6B7280', width: lw }) + 2;
      for (const l of firstN(lines, n)) { y = text(`•  ${clip(l, 95)}`, M + 6, y, { size: 10.5, width: lw - 6, height: 30 }) + 2; }
    };
    list('In', f.inputs, 3);
    list('Out', f.outputs, 4);

    // right column: examples
    const rx = 540; const rw = W - M - rx;
    doc.rect(rx - 10, 136, rw + 10, 270).fill('#F3F4F6');
    let ry = 146;
    ry = text(f.examples.length ? 'Examples from this project' : 'Examples', rx, ry, { size: 11, bold: true, color: '#6B7280', width: rw }) + 6;
    if (!f.examples.length) text(badge.text === 'Not run yet' ? 'None yet: this stage has not run on this project.' : 'No items to show for this stage.', rx, ry, { size: 10.5, italic: true, color: '#6B7280', width: rw });
    for (const e of f.examples) {
      doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#0F766E').text(`${pdfText(e.id)}  `, rx, ry, { continued: true, width: rw });
      doc.font('Helvetica').fillColor('#1F2937').text(pdfText(clip(e.text, 110)), { width: rw, height: 60, ellipsis: true });
      ry = doc.y + 8;
    }

    // gate
    doc.rect(M, 430, W - 2 * M, 80).fill('#ECFDF5');
    doc.font('Helvetica-Bold').fontSize(11).fillColor('#1F2937').text('Human gate  ', M + 10, 440, { continued: true, width: W - 2 * M - 20 });
    doc.font('Helvetica').text(pdfText(clip(f.gate, 150)), { width: W - 2 * M - 20 });
    const extra = [gateLine(f), f.note?.replace(/^Waiting for approval\.\s*/, '')].filter((s): s is string => !!s);
    if (extra.length) text(clip(extra.join(' '), 170), M + 10, doc.y + 4, { size: 10, color: badge.tone === 'amber' ? '#B45309' : '#6B7280', width: W - 2 * M - 20, height: 30 });
  }
  doc.end();
  return done;
}

/** A file name for the export: "VEEF-storyboard.pptx". */
export const exportName = (key: string, format: 'pptx' | 'pdf') => `${key.replace(/[^A-Za-z0-9_-]+/g, '-')}-storyboard.${format}`;
