// Storyboard slides: the PowerPoint file is a complete OOXML package (every part well-formed, typed and reachable,
// every relationship target present, ids in range, 16:9), one slide per frame plus a title slide; the PDF starts
// with %PDF and carries the same words.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import JSZip from 'jszip';
import { XMLValidator } from 'fast-xml-parser';
import { extractText } from 'unpdf';
import { seedStoryboard } from './fixture.ts';
import { storyboard } from './build.ts';
import { exportName, gateLine, pdfText, stateBadge, storyboardPdf, storyboardPptx, xmlText } from './export.ts';
import type { Storyboard } from '../../../shared/storyboard.ts';

let dir: string; let sb: Storyboard; let zip: JSZip; let buf: Buffer;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'forge-storyboard-export-'));
  const seed = seedStoryboard(dir);
  sb = storyboard(seed.ctx, seed.project.id);
  // a hostile title: markup, an ampersand and a control character must not break the XML
  sb = { ...sb, project: { ...sb.project, name: 'Eligibility <File> & "Intake"\u0007' } };
  buf = await storyboardPptx(sb, new Date('2026-12-15T10:00:00Z'));
  zip = await JSZip.loadAsync(buf);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const read = (p: string) => zip.file(p)!.async('string');
const attrs = (xml: string, tag: string, attr: string) => [...xml.matchAll(new RegExp(`<${tag}\\b[^>]*?\\s${attr}="([^"]*)"`, 'g'))].map((m) => m[1]);

describe('PowerPoint package', () => {
  it('is a zip with the minimum parts, all well-formed XML', async () => {
    expect(buf.subarray(0, 2).toString()).toBe('PK');
    const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
    for (const need of ['[Content_Types].xml', '_rels/.rels', 'ppt/presentation.xml', 'ppt/_rels/presentation.xml.rels', 'ppt/slideMasters/slideMaster1.xml',
      'ppt/slideMasters/_rels/slideMaster1.xml.rels', 'ppt/slideLayouts/slideLayout1.xml', 'ppt/slideLayouts/_rels/slideLayout1.xml.rels', 'ppt/theme/theme1.xml']) expect(names, need).toContain(need);
    for (const n of names) expect(XMLValidator.validate(await read(n)), n).toBe(true);
  });
  it('has a title slide and one slide per frame, in order, 16:9', async () => {
    const pres = await read('ppt/presentation.xml');
    expect(pres).toContain('<p:sldSz cx="12192000" cy="6858000"/>');
    const ids = attrs(pres, 'p:sldId', 'id').map(Number);
    expect(ids).toHaveLength(sb.frames.length + 1);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toBeGreaterThanOrEqual(256);
    expect(Number(attrs(pres, 'p:sldMasterId', 'id')[0])).toBeGreaterThanOrEqual(2147483648);
    const master = await read('ppt/slideMasters/slideMaster1.xml');
    expect(Number(attrs(master, 'p:sldLayoutId', 'id')[0])).toBeGreaterThan(2147483648);
    expect(master).toContain('<p:clrMap ');
    expect(await read('ppt/slides/slide1.xml')).toContain('Eligibility &lt;File&gt; &amp; &quot;Intake&quot;</a:t>');
    expect(await read('ppt/slides/slide1.xml')).not.toContain('\u0007');
    const s5 = await read('ppt/slides/slide5.xml');
    expect(s5).toContain('4. Design</a:t>');
    expect(s5).toContain('Passed by Pat Reviewer on 6 Nov 2026.');
  });
  it('resolves every relationship to a part that exists, and types every part', async () => {
    const ct = await read('[Content_Types].xml');
    const overrides = new Set(attrs(ct, 'Override', 'PartName'));
    const relFiles = Object.keys(zip.files).filter((n) => n.endsWith('.rels'));
    let n = 0;
    for (const rf of relFiles) {
      const xml = await read(rf);
      const baseDir = posix.dirname(posix.dirname(rf)); // "ppt/_rels/x.rels" -> "ppt"
      for (const t of attrs(xml, 'Relationship', 'Target')) {
        const target = posix.normalize(posix.join(baseDir === '.' ? '' : baseDir, t));
        expect(zip.file(target), `${rf} -> ${t}`).toBeTruthy();
        n++;
      }
      // ids unique within a rels file
      const ids = attrs(xml, 'Relationship', 'Id');
      expect(new Set(ids).size).toBe(ids.length);
    }
    expect(n).toBeGreaterThan(20);
    for (const part of Object.keys(zip.files).filter((x) => x.endsWith('.xml') && x !== '[Content_Types].xml')) expect(overrides, part).toContain(`/${part}`);
    for (const o of overrides) expect(zip.file(o.slice(1)), o).toBeTruthy();
  });
  it('gives every shape on a slide its own id, and draws the theme in full', async () => {
    for (let i = 1; i <= sb.frames.length + 1; i++) {
      const ids = attrs(await read(`ppt/slides/slide${i}.xml`), 'p:cNvPr', 'id');
      expect(new Set(ids).size, `slide ${i}`).toBe(ids.length);
    }
    const theme = await read('ppt/theme/theme1.xml');
    for (const c of ['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink']) expect(theme).toContain(`<a:${c}>`);
    for (const [lst, item] of [['fillStyleLst', 'solidFill'], ['lnStyleLst', 'ln'], ['effectStyleLst', 'effectStyle'], ['bgFillStyleLst', 'solidFill']]) {
      const body = new RegExp(`<a:${lst}>([\\s\\S]*?)</a:${lst}>`).exec(theme)![1];
      expect(body.match(new RegExp(`<a:${item}[ >]`, 'g'))?.length, lst).toBe(3);
    }
  });
});

describe('PDF', () => {
  it('starts with %PDF and has a page per slide with the frame words', async () => {
    const pdf = await storyboardPdf(sb, new Date('2026-12-15T10:00:00Z'));
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
    const { totalPages, text } = await extractText(new Uint8Array(pdf));
    expect(totalPages).toBe(sb.frames.length + 1);
    const all = (text as string[]).join('\n');
    expect(all).toContain('What the agents do');
    expect(text[4]).toContain('4. Design');
    expect(text[6]).toContain('Waiting for approval');
    expect(text[7]).toContain('Not run yet');
  });
});

describe('wording', () => {
  it('names the state, the gate and the file plainly', () => {
    const f = sb.frames.find((x) => x.stage === 'design')!;
    expect(stateBadge(f)).toEqual({ text: 'Approved', tone: 'green' });
    expect(stateBadge(sb.frames.find((x) => x.stage === 'tests')!)).toEqual({ text: 'Waiting for approval', tone: 'amber' });
    expect(stateBadge(sb.frames.find((x) => x.stage === 'plan')!)).toEqual({ text: 'Open, no approval needed', tone: 'teal' });
    expect(gateLine(f)).toBe('Passed by Pat Reviewer on 6 Nov 2026.');
    expect(exportName('VEEF', 'pptx')).toBe('VEEF-storyboard.pptx');
    expect(xmlText('a\u0001<b>')).toBe('a&lt;b&gt;');
    expect(pdfText('A → B 中')).toBe('A -> B ');
  });
});
