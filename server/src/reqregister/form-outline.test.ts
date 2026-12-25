// The outline of a feature form: reading a template's headings (and refusing hostile files without crashing), and the
// rule that puts every block under a heading with nothing left out.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { DEFAULT_OUTLINE, type FormHeading } from '../../../shared/reqregister.ts';
import { ADDED_HEADING, FORM_BLOCKS, MAX_HEADINGS, TemplateError, blocksOfHeading, fillOutline, readTemplateHeadings } from './form-outline.ts';

const TEMPLATE = fileURLToPath(new URL('../../../test-docs/04-requirements-register/feature-form-template.docx', import.meta.url));

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const p = (text: string, style?: string) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const docXml = (body: string, head = '') => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${head}<w:document ${W}><w:body>${body}</w:body></w:document>`;
async function docx(body: string, opts: { styles?: string; head?: string; extra?: Record<string, string | Uint8Array>; noDocument?: boolean } = {}): Promise<Buffer> {
  const z = new JSZip();
  z.file('[Content_Types].xml', '<Types/>');
  if (!opts.noDocument) z.file('word/document.xml', docXml(body, opts.head));
  if (opts.styles) z.file('word/styles.xml', opts.styles);
  for (const [k, v] of Object.entries(opts.extra ?? {})) z.file(k, v);
  return z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
const refused = async (bytes: Uint8Array, re: RegExp) => {
  const e = await readTemplateHeadings(bytes).then(() => undefined, (x: unknown) => x);
  expect(e).toBeInstanceOf(TemplateError);
  expect((e as Error).message).toMatch(re);
};

describe('matching a heading to a block', () => {
  it('uses the words of design 8 at the start of a word', () => {
    expect(blocksOfHeading('Business requirements')).toEqual(['requirements']);
    expect(blocksOfHeading('Future-state process')).toEqual(['process']);
    expect(blocksOfHeading('Current system and what changes')).toEqual(['new']);
    expect(blocksOfHeading('Open questions and assumptions')).toEqual(['assumptions']);
    expect(blocksOfHeading('Estimate')).toEqual(['size']);
    expect(blocksOfHeading('Jira stories')).toEqual(['jira']);
    expect(blocksOfHeading('Sign-off and approval')).toEqual(['signoff']);
    expect(blocksOfHeading('Overview of the feature')).toEqual(['summary']);
    expect(blocksOfHeading('Delivery notes for the vendor')).toEqual([]);
  });
  it('does not match inside a word', () => {
    expect(blocksOfHeading('Design')).toEqual([]);
    expect(blocksOfHeading('Renewal')).toEqual([]);
    expect(blocksOfHeading('A significant note')).toEqual([]);
  });
  it('orders the blocks of a heading by the first word that names each', () => {
    expect(blocksOfHeading('Requirements and sign-off')).toEqual(['requirements', 'signoff']);
    expect(blocksOfHeading('Sign-off of the requirements')).toEqual(['signoff', 'requirements']);
  });
});

describe('filling an outline', () => {
  it('the default outline puts every block under its own heading, in order, with nothing added', () => {
    const s = fillOutline(DEFAULT_OUTLINE);
    expect(s.map((x) => x.block)).toEqual(FORM_BLOCKS);
    expect(s.every((x) => x.kind === 'block')).toBe(true);
    expect(s.map((x) => x.heading)).toEqual(DEFAULT_OUTLINE.map((h) => h.text));
  });

  it('keeps an unmatched heading and adds the blocks no heading took under "Added by Document Forge"', () => {
    const s = fillOutline([{ level: 1, text: 'Background' }, { level: 1, text: 'Requirements' }, { level: 2, text: 'More requirements' }]);
    expect(s.slice(0, 3).map((x) => [x.heading, x.kind, x.block])).toEqual([
      ['Background', 'unmatched', null], ['Requirements', 'block', 'requirements'], ['More requirements', 'unmatched', null],
    ]);
    expect(s[3]).toMatchObject({ heading: ADDED_HEADING, kind: 'added', level: 1 });
    expect(s.slice(4).map((x) => x.block)).toEqual(FORM_BLOCKS.filter((b) => b !== 'requirements'));
    expect(s.slice(4).every((x) => x.level === 2)).toBe(true);
  });

  it('whatever the headings, every heading is kept once in order and every block appears exactly once', () => {
    const vocab = ['Requirements', 'Flow', 'Process', 'New', 'Current', 'Assumptions', 'Questions', 'Size', 'Estimate', 'Jira', 'Stories', 'Sign', 'Approval', 'Summary', 'Overview', 'Design', 'Notes', 'Vendor', 'Risks', 'and', 'of'];
    let seed = 7;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    for (let run = 0; run < 300; run++) {
      const hs: FormHeading[] = Array.from({ length: rnd(14) }, () => ({ level: (1 + rnd(3)) as 1 | 2 | 3, text: Array.from({ length: 1 + rnd(4) }, () => vocab[rnd(vocab.length)]).join(' ') }));
      const s = fillOutline(hs);
      expect(s.slice(0, hs.length).map((x) => x.heading)).toEqual(hs.map((h) => h.text));
      const blocks = s.filter((x) => x.block).map((x) => x.block);
      expect([...blocks].sort()).toEqual([...FORM_BLOCKS].sort());
      expect(s.filter((x) => x.kind === 'added').length).toBe(blocks.length === s.slice(0, hs.length).filter((x) => x.block).length ? 0 : 1);
    }
  });
});

describe('reading the team template (test-docs)', () => {
  it('reads exactly its nine headings in order, and the title is not one of them', async () => {
    const hs = await readTemplateHeadings(readFileSync(TEMPLATE));
    expect(hs).toEqual([
      { level: 1, text: 'Overview of the feature' }, { level: 1, text: 'Sign-off and approval' }, { level: 1, text: 'Business requirements' },
      { level: 2, text: 'Process flows and callouts' }, { level: 1, text: 'Estimate' }, { level: 1, text: 'Delivery notes for the vendor' },
      { level: 1, text: 'Open questions and assumptions' }, { level: 1, text: 'Current system and what changes' }, { level: 1, text: 'Jira stories' },
    ]);
  });
  it('fills as the answer key says: one heading matches nothing, nothing is added', async () => {
    const s = fillOutline(await readTemplateHeadings(readFileSync(TEMPLATE)));
    expect(s.map((x) => [x.heading, x.block])).toEqual([
      ['Overview of the feature', 'summary'], ['Sign-off and approval', 'signoff'], ['Business requirements', 'requirements'],
      ['Process flows and callouts', 'process'], ['Estimate', 'size'], ['Delivery notes for the vendor', null],
      ['Open questions and assumptions', 'assumptions'], ['Current system and what changes', 'new'], ['Jira stories', 'jira'],
    ]);
    expect(s.find((x) => x.heading === 'Delivery notes for the vendor')?.kind).toBe('unmatched');
    expect(s.some((x) => x.kind === 'added')).toBe(false);
  });
});

describe('reading other templates', () => {
  it('finds heading styles by their names in styles.xml (a style id in another language) and headings inside tables', async () => {
    const styles = `<w:styles ${W}><w:style w:type="paragraph" w:styleId="berschrift1"><w:name w:val="heading 1"/></w:style><w:style w:type="paragraph" w:styleId="Titre3"><w:name w:val="Heading 3"/></w:style></w:styles>`;
    const body = `${p('Intro', 'Normal')}${p('Scope', 'berschrift1')}<w:tbl><w:tr><w:tc>${p('Inside a table', 'Titre3')}</w:tc></w:tr></w:tbl>${p('  Spaced   out  ', 'berschrift1')}${p('', 'berschrift1')}`;
    expect(await readTemplateHeadings(await docx(body, { styles }))).toEqual([
      { level: 1, text: 'Scope' }, { level: 3, text: 'Inside a table' }, { level: 1, text: 'Spaced out' },
    ]);
  });
  it('falls back to the built-in ids when there is no styles.xml, and decodes entities as text', async () => {
    expect(await readTemplateHeadings(await docx(p('Fish &amp; chips &lt;b&gt;', 'Heading2')))).toEqual([{ level: 2, text: 'Fish & chips <b>' }]);
  });
  it('cuts a very long heading at a word end', async () => {
    const long = Array.from({ length: 100 }, (_, i) => `word${i}`).join(' ');
    const [h] = await readTemplateHeadings(await docx(p(long, 'Heading1')));
    expect(h.text.length).toBeLessThanOrEqual(204);
    expect(h.text.endsWith(' ...')).toBe(true);
  });
});

describe('hostile templates are refused with plain words, never a crash', () => {
  it('not a zip', async () => { await refused(new TextEncoder().encode('just some text, not a zip'), /not a Word document/); });
  it('a zip that is not a Word file', async () => { await refused(await docx('', { noDocument: true, extra: { 'xl/workbook.xml': '<workbook/>' } }), /not a Word document/); });
  it('broken XML', async () => {
    const z = new JSZip(); z.file('word/document.xml', '<w:document><w:body><w:p>');
    // an unclosed document still parses as far as it goes or is refused; either way no headings and no crash
    await refused(await z.generateAsync({ type: 'nodebuffer' }), /not a Word document|No headings/);
  });
  it('a template with no headings', async () => { await refused(await docx(p('Only body text', 'Normal')), /No headings were found/); });
  it('XML entity declarations (billion laughs)', async () => {
    const head = '<!DOCTYPE w:document [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;"><!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;">]>';
    await refused(await docx(p('&c;', 'Heading1'), { head }), /declares its own XML entities/);
  });
  it('a huge unpacked size is refused while inflating, whatever the zip declares', async () => {
    const big = new Uint8Array(45 * 1024 * 1024).fill(32);
    const z = new JSZip();
    z.file('word/document.xml', big);
    const bytes = await z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
    expect(bytes.length).toBeLessThan(1024 * 1024);
    const t0 = Date.now();
    await refused(bytes, /larger than 40 MB once unpacked/);
    expect(Date.now() - t0).toBeLessThan(10_000);
  }, 30_000);
  it('5,000 headings are refused with the count', async () => {
    const body = Array.from({ length: 5000 }, (_, i) => p(`Heading number ${i + 1}`, 'Heading1')).join('');
    await refused(await docx(body), new RegExp(`has 5000 headings.*at most ${MAX_HEADINGS}`));
  });
  it('a file over 20 MB is refused before it is opened', async () => {
    await refused(new Uint8Array(20 * 1024 * 1024 + 1), /20 MB/);
  });
});
