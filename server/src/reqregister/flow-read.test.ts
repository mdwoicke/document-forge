// Reading flow files for tech-dev callouts (design 13.1): the ASSUMED callout rule shape by shape against the answer key,
// the synthetic files on disk (a compressed page included), matching a file to a Flow Inventory entry, and hostile files:
// not a diagram, oversized, a compressed page that would unpack to too much, a DOCTYPE, a Visio file that is not a zip,
// and a shape whose label holds markup and starts like a formula (kept as text).
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import JSZip from 'jszip';
import { FLOWS, FLOW_FILES, FLOW_LINK_BASE, drawioXml, expectedCallouts } from './fixture.ts';
import {
  CALLOUT_TEXT_MAX, FLOW_MAX_BYTES, FLOW_MAX_CALLOUTS, FLOW_MAX_INFLATED, FLOW_MAX_SHAPES, FlowReadError, findCallout, flowFormat, markerPattern,
  markerProblem, matchFlow, normName, readFlowFile,
} from './flow-read.ts';
import type { RegisterFlow } from '../../../shared/reqregister.ts';

const PACK = join(import.meta.dirname, '..', '..', '..', 'test-docs', '04-requirements-register', 'flows');
const flows: RegisterFlow[] = FLOWS.map((f, i) => ({ ord: i + 1, name: f.name, ref: f.ref, link: FLOW_LINK_BASE + f.file, capability: f.capability, sheet: 'Flow Inventory', rowNo: i + 2 }));
const enc = (s: string) => new TextEncoder().encode(s);

describe('the callout rule (assumed until the team\'s real flow files arrive)', () => {
  it('finds exactly the answer key\'s callouts and references, shape by shape', () => {
    for (const f of FLOW_FILES) {
      for (const s of f.shapes) expect(findCallout(s.text, 'tech-dev'), `${f.fileName} ${s.id}`).toEqual(s.callout);
    }
  });
  it('matches the marker with a space, a hyphen, an underscore or nothing between its words, in any case, as a whole word', () => {
    const re = markerPattern('tech-dev');
    for (const t of ['tech-dev 1', 'Tech Dev 1', 'TECHDEV 1', 'tech_dev 1', 'see TECH-DEV']) expect(re.test(t), t).toBe(true);
    for (const t of ['biotech-dev 1', 'tech-devs 1', 'technical development 1']) expect(re.test(t), t).toBe(false);
  });
  it('takes the first word with a digit after the marker, drops trailing punctuation, and never reads before the marker', () => {
    expect(findCallout('=SUM(A1:A9) tech-dev TD-030 store', 'tech-dev')).toEqual({ ref: 'TD-030' });
    expect(findCallout('tech-dev ref 41: route', 'tech-dev')).toEqual({ ref: '41' });
    expect(findCallout('tech-dev (TD-7), then', 'tech-dev')).toEqual({ ref: '(TD-7' });
    expect(findCallout('tech-dev: keep the image', 'tech-dev')).toEqual({ ref: '' });
    expect(findCallout('no marker TD-1', 'tech-dev')).toBeNull();
  });
  it('a saved marker is used as typed words, with regular expression characters taken literally', () => {
    expect(findCallout('DEV.WORK 12 build it', 'dev.work')).toEqual({ ref: '12' });
    expect(findCallout('devXwork 12', 'dev.work')).toBeNull();
    expect(findCallout('custom build A-9', 'custom build')).toEqual({ ref: 'A-9' });
  });
  it('checks a marker a person types', () => {
    expect(markerProblem('')).toBeUndefined();
    expect(markerProblem('tech-dev')).toBeUndefined();
    expect(markerProblem('x')).toMatch(/2 to 40/);
    expect(markerProblem('<b>dev</b>')).toMatch(/letters, digits/);
    expect(markerProblem('a'.repeat(41))).toMatch(/2 to 40/);
  });
});

describe('reading the synthetic flow files', () => {
  for (const f of FLOW_FILES) {
    it(`${f.fileName}: callouts in shape order with page, shape id, reference and text as the intake reader gives it`, async () => {
      const bytes = readFileSync(join(PACK, f.fileName));
      expect(Buffer.from(bytes).toString('utf8')).toBe(drawioXml(f));
      const r = await readFlowFile(bytes, f.fileName, 'tech-dev');
      expect(r.format).toBe('drawio');
      expect(r.pages).toEqual(f.pages.map((p) => p.name));
      expect(r.callouts.map((c) => ({ ref: c.ref, text: c.text, shapeId: c.shapeId, page: c.page })))
        .toEqual(expectedCallouts(f).map((s) => ({ ref: s.callout!.ref, text: s.text, shapeId: s.id, page: s.page })));
      expect(r.callouts.map((c) => c.ord)).toEqual(expectedCallouts(f).map((_, i) => i + 1));
    });
  }
  it('the markup label and the formula-like start are kept as plain text (no markup, nothing evaluated)', async () => {
    const r = await readFlowFile(readFileSync(join(PACK, 'FL-04-credentialing.drawio')), 'FL-04-credentialing.drawio', 'tech-dev');
    const td030 = r.callouts.find((c) => c.ref === 'TD-030')!;
    expect(td030.text).toBe('=SUM(A1:A9) tech-dev TD-030 store each verification letter');
    expect(td030.page).toBe('Verification');
    expect(r.callouts.every((c) => !/[<>]/.test(c.text))).toBe(true);
  });
  it('another marker finds other shapes', async () => {
    const r = await readFlowFile(readFileSync(join(PACK, 'FL-01-enrollment-intake.drawio')), 'FL-01-enrollment-intake.drawio', 'mail room');
    expect(r.callouts.map((c) => c.text)).toEqual(['Mail room scans the paper application']);
  });
  it('reads a Visio file through the intake reader', async () => {
    const zip = new JSZip();
    zip.file('visio/pages/pages.xml', '<Pages><Page NameU="Flow"/></Pages>');
    zip.file('visio/pages/page1.xml', '<PageContents><Shapes><Shape ID="1"><Text>tech-dev TD-77 send the letter</Text></Shape><Shape ID="2"><Text>Clerk files it</Text></Shape></Shapes></PageContents>');
    const r = await readFlowFile(await zip.generateAsync({ type: 'uint8array' }), 'claims.vsdx', 'tech-dev');
    expect(r.format).toBe('vsdx');
    expect(r.callouts).toEqual([{ ref: 'TD-77', text: 'tech-dev TD-77 send the letter', shapeId: '1', page: 'Flow', ord: 1 }]);
  });
});

describe('hostile files are refused with a plain sentence and nothing else happens', () => {
  const refuse = async (bytes: Uint8Array, name: string, re: RegExp) => {
    await expect(readFlowFile(bytes, name, 'tech-dev')).rejects.toThrow(FlowReadError);
    await expect(readFlowFile(bytes, name, 'tech-dev')).rejects.toThrow(re);
  };
  it('a file of another type, and an empty one', async () => {
    expect(flowFormat('a.drawio')).toBe('drawio');
    expect(flowFormat('a.DRAWIO.XML')).toBe('drawio');
    expect(flowFormat('a.vsdx')).toBe('vsdx');
    expect(flowFormat('a.xml')).toBeUndefined();
    expect(flowFormat('a.png')).toBeUndefined();
    await refuse(enc('x'), 'notes.txt', /Flows reads a draw\.io file/);
    await refuse(new Uint8Array(), 'empty.drawio', /empty/);
  });
  it('a text file, an HTML page and a workbook named .drawio are not a diagram', async () => {
    await refuse(enc('Meeting notes about the flow'), 'notes.drawio', /not a flow diagram/);
    await refuse(enc('<html><body><mxfile></mxfile></body></html>'), 'page.drawio', /not a flow diagram/);
    const zip = new JSZip(); zip.file('xl/workbook.xml', '<workbook/>');
    await refuse(await zip.generateAsync({ type: 'uint8array' }), 'book.drawio', /not a flow diagram/);
    await refuse(enc('<mxfile></mxfile>'), 'no-page.drawio', /not a flow diagram.*no diagram/);
  });
  it('a diagram with an empty page is read, with no callout and the reader\'s warning', async () => {
    const r = await readFlowFile(enc('<mxfile><diagram name="a"></diagram></mxfile>'), 'empty-page.drawio', 'tech-dev');
    expect(r.callouts).toEqual([]);
    expect(r.warnings.join(' ')).toMatch(/empty/);
  });
  it('a file over the 20 MB limit', async () => {
    await refuse(new Uint8Array(FLOW_MAX_BYTES + 1), 'big.drawio', /20 MB/);
  });
  it('a compressed page that would unpack to more than the budget (a zip bomb in a diagram)', async () => {
    const bomb = deflateRawSync(Buffer.alloc(70 * 1024 * 1024, 65), { level: 9 }).toString('base64');
    expect(bomb.length).toBeLessThan(1024 * 1024);
    const t0 = Date.now();
    await refuse(enc(`<mxfile><diagram name="p">${bomb}</diagram></mxfile>`), 'bomb.drawio', /would unpack to more than 16 MB together/);
    expect(Date.now() - t0).toBeLessThan(10_000);
  });
  it('a DOCTYPE with entities, plain or inside a compressed page', async () => {
    const lol = '<?xml version="1.0"?><!DOCTYPE m [<!ENTITY a "aaaaaaaa"><!ENTITY b "&a;&a;&a;&a;">]><mxfile><diagram name="p"><mxGraphModel><root><mxCell id="0"/><mxCell id="2" value="&b;" vertex="1"/></root></mxGraphModel></diagram></mxfile>';
    await refuse(enc(lol), 'lol.drawio', /DOCTYPE/);
    const inner = deflateRawSync(Buffer.from(encodeURIComponent('<!DOCTYPE m [<!ENTITY a "x">]><mxGraphModel><root/></mxGraphModel>'), 'latin1')).toString('base64');
    await refuse(enc(`<mxfile><diagram name="p">${inner}</diagram></mxfile>`), 'lol2.drawio', /DOCTYPE/);
  });
  it('a Visio file that is not a zip, has no pages, or would unpack too far', async () => {
    await refuse(enc('<mxfile/>'), 'flow.vsdx', /not a flow diagram/);
    const nopages = new JSZip(); nopages.file('visio/document.xml', '<x/>');
    await refuse(await nopages.generateAsync({ type: 'uint8array' }), 'flow.vsdx', /not a flow diagram/);
    const dt = new JSZip(); dt.file('visio/pages/page1.xml', '<!DOCTYPE x [<!ENTITY a "b">]><PageContents/>');
    await refuse(await dt.generateAsync({ type: 'uint8array' }), 'flow.vsdx', /DOCTYPE/);
  });
});

// Wave 2 review, finding 1: no path may unpack more than FLOW_MAX_INFLATED (16 MB), whatever wraps the page.
describe('compressed parts never unpack past the limit (zip bombs in any wrapping)', () => {
  const MB = 1024 * 1024;
  const head = encodeURIComponent('<mxGraphModel><root><mxCell id="0"/><mxCell id="1" value="tech-dev TD-1 bomb" vertex="1"/>');
  const tail = encodeURIComponent('</root></mxGraphModel>');
  /** A compressed page whose model is `mb` megabytes of padding: tiny on disk, large unpacked. */
  const bombPage = (mb: number) => deflateRawSync(Buffer.concat([Buffer.from(head), Buffer.alloc(Math.round(mb * MB), 65), Buffer.from(tail)]), { level: 9 }).toString('base64');
  const page = (model: string) => deflateRawSync(Buffer.from(encodeURIComponent(model), 'latin1')).toString('base64');
  const small = (ref: string) => page(`<mxGraphModel><root><mxCell id="0"/><mxCell id="2" value="tech-dev ${ref} send it" vertex="1"/></root></mxGraphModel>`);
  const refused = async (xml: string | Uint8Array, re: RegExp, name = 'bomb.drawio') => {
    const t0 = Date.now();
    const m0 = process.memoryUsage().rss;
    const err = await readFlowFile(typeof xml === 'string' ? enc(xml) : xml, name, 'tech-dev').then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(FlowReadError);
    expect((err as Error).message).toMatch(re);
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(process.memoryUsage().rss - m0).toBeLessThan(400 * MB);
  };
  const BIG = /would unpack to more than 16 MB together/;

  it('the limit is 16 MB for all compressed parts of one file together', () => {
    expect(FLOW_MAX_INFLATED).toBe(16 * MB);
  });
  it('a page body wrapped in CDATA is unpacked with the limit (the reviewer\'s bomb)', async () => {
    await refused(`<mxfile><diagram name="p"><![CDATA[${bombPage(17)}]]></diagram></mxfile>`, BIG);
  });
  it('a page body written with character entities, and a page whose attributes hold > and quotes', async () => {
    const b = bombPage(17);
    const entities = [...b.slice(0, 40)].map((c) => `&#${c.charCodeAt(0)};`).join('') + b.slice(40);
    await refused(`<mxfile><diagram name="p">${entities}</diagram></mxfile>`, BIG);
    await refused(`<mxfile><diagram name="a > b" id='x"y'>${b}</diagram></mxfile>`, BIG);
    await refused(`<mxfile><diagram name="p"><!-- note -->${b.slice(0, 100)}<![CDATA[${b.slice(100)}]]></diagram></mxfile>`, BIG);
  });
  it('several pages each under the limit but over it together', async () => {
    await refused(`<mxfile><diagram name="a">${bombPage(9)}</diagram><diagram name="b"><![CDATA[${bombPage(9)}]]></diagram></mxfile>`, BIG);
  });
  it('a page nested somewhere other than under mxfile is still unpacked with the limit', async () => {
    await refused(`<mxfile><x><y><diagram name="deep">${bombPage(17)}</diagram></y></x></mxfile>`, BIG);
  });
  it('a cut-off compressed stream counts what it unpacks to', async () => {
    const full = Buffer.from(bombPage(40), 'base64');
    const cut = full.subarray(0, Math.floor(full.length * 0.6)).toString('base64');
    await refused(`<mxfile><diagram name="p">${cut}</diagram></mxfile>`, BIG);
  });
  it('a DOCTYPE or ENTITY anywhere is refused: inside CDATA, inside a comment, or inside a CDATA-wrapped compressed page', async () => {
    await refused('<mxfile><diagram name="p"><![CDATA[<!DOCTYPE x>]]></diagram></mxfile>', /DOCTYPE/);
    await refused('<mxfile><!-- <!ENTITY a "b"> --><diagram name="p"></diagram></mxfile>', /DOCTYPE/);
    let dt = '<!DOCTYPE m [<!ENTITY a0 "tech-dev TD-9 LOL">';
    for (let i = 1; i <= 9; i++) dt += `<!ENTITY a${i} "${`&a${i - 1};`.repeat(10)}">`;
    const laughs = page(`${dt}]><mxGraphModel><root><mxCell id="0"/><mxCell id="2" value="&a9;" vertex="1"/></root></mxGraphModel>`);
    await refused(`<mxfile><diagram name="p"><![CDATA[${laughs}]]></diagram></mxfile>`, /DOCTYPE/);
  });
  it('a compressed page that holds pages of its own is refused', async () => {
    const inner = page(`<mxfile><diagram name="in">${small('TD-2')}</diagram></mxfile>`);
    await refused(`<mxfile><diagram name="p">${inner}</diagram></mxfile>`, /holds pages of its own/);
  });
  it('an ordinary compressed page in CDATA is read, and a damaged one is skipped with a warning', async () => {
    const r = await readFlowFile(enc(`<mxfile><diagram name="a"><![CDATA[${small('TD-5')}]]></diagram><diagram name="b">QUJD</diagram></mxfile>`), 'ok.drawio', 'tech-dev');
    expect(r.callouts.map((c) => [c.ref, c.text, c.page])).toEqual([['TD-5', 'tech-dev TD-5 send it', 'a']]);
    expect(r.pages).toEqual(['a', 'b']);
    expect(r.warnings.join(' ')).toMatch(/Page "b" could not be decompressed and was skipped/);
  });
  it('a Visio file whose zip says a page is small but unpacks to more than the limit', async () => {
    const zip = new JSZip();
    zip.file('visio/pages/page1.xml', Buffer.concat([Buffer.from('<PageContents><Shapes><Shape ID="1"><Text>tech-dev TD-1 x</Text></Shape></Shapes>'), Buffer.alloc(17 * MB, 32), Buffer.from('</PageContents>')]));
    const b = Buffer.from(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 9 } }));
    // the declared sizes lie: 100 bytes in the local header and in the central directory
    b.writeUInt32LE(100, 22);
    const cd = b.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    b.writeUInt32LE(100, cd + 24);
    await refused(b, BIG, 'lie.vsdx');
  });
  it('a Visio file with its pages compressed is read through the limit', async () => {
    const zip = new JSZip();
    zip.file('visio/pages/pages.xml', '<Pages><Page NameU="One"/></Pages>');
    zip.file('visio/pages/page1.xml', '<PageContents><Shapes><Shape ID="7"><Text>tech-dev TD-70 file it</Text></Shape></Shapes></PageContents>');
    const r = await readFlowFile(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }), 'ok.vsdx', 'tech-dev');
    expect(r.callouts).toEqual([{ ref: 'TD-70', text: 'tech-dev TD-70 file it', shapeId: '7', page: 'One', ord: 1 }]);
  });
});

// Wave 2 review, finding 8: shapes and callouts per file are capped, and a callout's text is cut.
describe('limits on shapes and callouts in one file', () => {
  const cells = (n: number, label: (i: number) => string) => Array.from({ length: n }, (_, i) => `<mxCell id="c${i}" value="${label(i)}" vertex="1"/>`).join('');
  const file = (body: string) => enc(`<mxfile><diagram name="p"><mxGraphModel><root><mxCell id="0"/>${body}</root></mxGraphModel></diagram></mxfile>`);
  it(`at most ${FLOW_MAX_CALLOUTS} callouts: one more is refused with a plain sentence`, async () => {
    expect(FLOW_MAX_CALLOUTS).toBe(2000);
    const ok = await readFlowFile(file(cells(FLOW_MAX_CALLOUTS, (i) => `tech-dev TD-${i} x`)), 'ok.drawio', 'tech-dev');
    expect(ok.callouts).toHaveLength(FLOW_MAX_CALLOUTS);
    const err = await readFlowFile(file(cells(FLOW_MAX_CALLOUTS + 1, (i) => `tech-dev TD-${i} x`)), 'many.drawio', 'tech-dev').then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(FlowReadError);
    expect((err as FlowReadError).kind).toBe('callouts');
    expect((err as Error).message).toMatch(/more than 2,000 shapes that hold the marker/);
  });
  it(`at most ${FLOW_MAX_SHAPES} shapes are read in a draw.io or a Visio file`, async () => {
    expect(FLOW_MAX_SHAPES).toBe(20000);
    await expect(readFlowFile(file(cells(FLOW_MAX_SHAPES + 1, () => 'step')), 'wide.drawio', 'tech-dev')).rejects.toThrow(/Flows reads at most 20,000/);
    const zip = new JSZip();
    zip.file('visio/pages/page1.xml', `<PageContents><Shapes>${Array.from({ length: FLOW_MAX_SHAPES + 1 }, (_, i) => `<Shape ID="${i}"><Text>s</Text></Shape>`).join('')}</Shapes></PageContents>`);
    await expect(readFlowFile(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }), 'wide.vsdx', 'tech-dev')).rejects.toThrow(/Flows reads at most 20,000/);
  });
  it(`a callout's text is cut at ${CALLOUT_TEXT_MAX} characters`, async () => {
    const r = await readFlowFile(file(cells(1, () => `tech-dev TD-1 ${'w'.repeat(5000)}`)), 'long.drawio', 'tech-dev');
    expect(r.callouts[0].text.length).toBe(CALLOUT_TEXT_MAX + 4);
    expect(r.callouts[0].text.endsWith(' ...')).toBe(true);
  });
});

// Wave 2 review, finding 6: bidirectional and control characters never reach the screen.
describe('bidirectional and control characters are removed from callouts', () => {
  it('from the reference, the text and the page name, before the marker is looked for', async () => {
    const xmlText = '<mxfile><diagram name="Pa&#x202E;ge"><mxGraphModel><root><mxCell id="0"/>'
      + '<mxCell id="2" value="tech-dev &#x202E;TD-9&#x202C; pay&#x2066;ment&#x2069; &#x7;now" vertex="1"/>'
      + '<mxCell id="3" value="tech&#x202D;-dev TD-10 x" vertex="1"/></root></mxGraphModel></diagram></mxfile>';
    const r = await readFlowFile(enc(xmlText), 'bidi.drawio', 'tech-dev');
    expect(r.callouts.map((c) => [c.ref, c.text, c.page])).toEqual([['TD-9', 'tech-dev TD-9 payment now', 'Page'], ['TD-10', 'tech-dev TD-10 x', 'Page']]);
    expect(r.pages).toEqual(['Page']);
    for (const c of r.callouts) expect(c.text + c.ref).not.toMatch(/[\u202A-\u202E\u2066-\u2069\u0000-\u0008]/);
  });
});

describe('matching a file to a Flow Inventory entry', () => {
  it('the synthetic files match their entries by the link\'s file name; the whiteboard matches none', () => {
    expect(matchFlow('FL-01-enrollment-intake.drawio', flows)).toEqual({ ord: 1, by: 'link' });
    expect(matchFlow('FL-04-credentialing.drawio', flows)).toEqual({ ord: 4, by: 'link' });
    expect(matchFlow('whiteboard-sketch.drawio', flows)).toEqual({ ord: null, several: [] });
  });
  it('by the flow name, then by the reference at the start of the file name, as a whole word', () => {
    expect(matchFlow('Provider credentialing.vsdx', flows)).toEqual({ ord: 4, by: 'name' });
    expect(matchFlow('fl_06 new version.drawio.xml', flows)).toEqual({ ord: 6, by: 'ref' });
    expect(matchFlow('FL-0.drawio', flows).ord).toBeNull();
    const ten = [...flows, { ...flows[0], ord: 10, ref: 'FL-010', name: 'Ten', link: '' }];
    expect(matchFlow('FL-01 copy.drawio', ten)).toMatchObject({ ord: 1 });
  });
  it('several entries that fit leave the file not matched for a person to choose', () => {
    const twins = [...flows, { ...flows[3], ord: 9, link: '' }];
    expect(matchFlow('Provider credentialing.drawio', twins)).toEqual({ ord: null, several: [4, 9] });
  });
  it('names are compared without folders, extensions, case or punctuation', () => {
    expect(normName('https://x.test/a/FL-01_Enrollment%20intake.drawio?raw=1')).toBe('fl 01 enrollment intake');
    expect(normName('C:\\flows\\Flow.DRAWIO.XML')).toBe('flow');
  });
});
