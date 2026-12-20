// Scrub profiles. Profile 1 must keep producing byte-identical text for the shipped sample (its recorded model calls
// are matched on the exact request text). Profile 2 must remove every staff and stakeholder name the stakeholder
// reader finds, from everything that is stored and sent to a model.
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseFile } from '../intake/parse.ts';
import { segment } from '../intake/segment.ts';
import { captureNames } from '../stakeholders/store.ts';
import { detect, namesInRunningText, scrubSentences, staffNameStatus, type ScrubMemory, type StaffName } from './scrub.ts';
import type { Sentence } from '../../../shared/types.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const read = async (dir: string, file: string, docId: string, version = 1) =>
  segment(await parseFile(readFileSync(`${root}${dir}/${file}`), file), { docId, docVersionId: `${docId}_v${version}` });

describe('profile 1: the shipped sample is unchanged', () => {
  // sha256 of the scrubbed sentences, outline, findings and counts of each sample file, recorded before scrub profiles
  // were added. BRD v2 is scrubbed with the placeholder memory of v1, as intake does.
  const GOLDEN: Record<string, string> = {
    'BRD-Eligibility-File-Intake-v1.docx': '6ae893fe07c824901df5934ae6a51f44620abb7948a50cd54edcad6f9a0330ec',
    'Requirements-Capability-Map.xlsx': 'dfffc205b80418d075c9e44ecea4a737f64efe8f01aab6196b15df6c95c06d39',
    'TechSpec-Eligibility-Intake-PlanCore6-PriorGen.docx': 'c714fa8154c00fca480e21e3acff4d980895614302c29473e0817f8b5ce58059',
    'Eligibility-File-Layout-NextGen.xlsx': 'f9c6007fb6da3f9c6cce9b45da09a3c4d9e755f6ee415a1b937e71a40e725b2f',
    'Eligibility-File-Layout-Legacy.xlsx': '0a1e9ced819366b8c73daa41b50c95a88103f85bb8f79eb6919f79a9e637ec08',
    'Current-State-Flow.drawio': 'd55ac630214a2d02f48a9ce25b30aed50ca48b8e2a3dc1e4007c28eebc08428a',
    'Kickoff-Meeting-Notes.md': '2411c00aebd9daaf93f599f37b9a7209b4ba2d47d2cd3bcc08e88622313436ca',
    'Companion-Guide-Excerpt.md': '56ae0e29e54e4014bc9a7bb790c4b84321aa585b66c6b1728d0c18f1f87df568',
    'BRD-Eligibility-File-Intake-v2.docx': '86854f6c5fe8e5eae3322a39e310654796574ecf6cd054838e94ce2aa83d8ddf',
  };
  it('produces byte-identical scrubbed text for every sample file, with profile 1 explicit or by default', async () => {
    for (const explicit of [false, true]) {
      let mem: ScrubMemory | undefined;
      const got: Record<string, string> = {};
      const files = Object.keys(GOLDEN);
      for (const [i, f] of files.entries()) {
        const v2 = f.includes('-v2.');
        const id = v2 ? 'd0' : `d${i}`;
        const seg = await read('samples/eligibility-intake/files', f, id, v2 ? 2 : 1);
        // the staff list is ignored by profile 1: passing one proves it
        const staff = captureNames({ id, name: f, version: 1, sentences: seg.sentences });
        const r = explicit ? scrubSentences(seg.sentences, seg.outline, v2 ? mem : undefined, { profile: 1, staff })
          : scrubSentences(seg.sentences, seg.outline, v2 ? mem : undefined);
        if (f.includes('-v1.')) mem = r.memory;
        expect(r.report.profile).toBe(1);
        got[f] = createHash('sha256').update(JSON.stringify({ sentences: r.sentences, outline: r.outline, findings: r.report.findings, counts: r.report.counts })).digest('hex');
      }
      expect(got).toEqual(GOLDEN);
    }
  }, 60_000);
});

/** Every piece of stored text a model can be sent: sentence text, table cells, heading trails, outline titles. */
function sentText(sentences: Sentence[], outline: { title: string }[] = []): string {
  return [...sentences.flatMap((s) => [s.text, ...(s.table?.cells ?? []), ...s.sectionPath]), ...outline.map((o) => o.title)].join('\n');
}

describe('profile 2: staff names', () => {
  it('replaces a labelled owner even when no names were read from the document', () => {
    const hits = detect('Owner: Graham Whitlow (Information Security Officer). Approved by: Theresa Calloway', 2);
    expect(hits.map((h) => h.value)).toEqual(['Graham Whitlow', 'Theresa Calloway']);
    expect(detect('Owner: Graham Whitlow', 1)).toEqual([]); // profile 1 leaves it, as before
    expect(detect('Owner: Enrollment Operations; Reviewer: Data Quality Lead', 2)).toEqual([]);
  });

  it('replaces the full name and obvious variants with one stable role placeholder', () => {
    const seg = segment({ format: 'md', warnings: [], blocks: [
      { type: 'paragraph', text: 'Owner: Graham Whitlow. G. Whitlow will sign off. Mr Whitlow agreed. Graham asked for a review. Whitlow’s team, and Whitlow, Graham.' },
      { type: 'table', headers: ['Item', 'Owner'], rows: [['Encryption at rest', 'Graham Whitlow']] },
    ] }, { docId: 'd', docVersionId: 'd_v1' });
    const staff: StaffName[] = [{ name: 'Graham Whitlow', role: 'Information Security Officer' }];
    const r = scrubSentences(seg.sentences, seg.outline, undefined, { profile: 2, staff });
    const all = sentText(r.sentences);
    expect(all).not.toMatch(/Graham|Whitlow/);
    expect(r.sentences[0].text).toContain('Owner: [Staff: Information Security Officer].');
    expect(all).toContain('[Staff: Information Security Officer] will sign off');
    expect(all).toContain('[Staff: Information Security Officer] agreed');
    expect(all).toContain('[Staff: Information Security Officer] asked for a review');
    expect(r.sentences.at(-1)!.table!.cells).toEqual(['Encryption at rest', '[Staff: Information Security Officer]']);
    expect(r.report.profile).toBe(2);
    expect(staffNameStatus(r.report)).toBe('removed');
  });

  it('keeps two people with the same role apart, numbers people with no known role, and keeps placeholders across versions', () => {
    const blocks = (extra = '') => ({ format: 'md' as const, warnings: [], blocks: [{ type: 'paragraph' as const, text: `Nadia Feliciano and Harlan Byrd reviewed it. Jordan Pike chaired.${extra}` }] });
    const staff: StaffName[] = [{ name: 'Nadia Feliciano', role: 'Systems Analyst' }, { name: 'Harlan Byrd', role: 'Systems Analyst' }, { name: 'Jordan Pike', role: 'Senior' }];
    const v1 = scrubSentences(segment(blocks(), { docId: 'd', docVersionId: 'd_v1' }).sentences, undefined, undefined, { profile: 2, staff });
    expect(v1.sentences[0].text).toBe('[Staff: Systems Analyst 1] and [Staff: Systems Analyst 2] reviewed it.');
    expect(v1.sentences[1].text).toBe('[Staff: Person 1] chaired.'); // "Senior" alone is not a role
    expect(JSON.stringify(v1.memory)).not.toMatch(/Nadia|Harlan|Jordan|Pike/);
    // version 2 adds a person; the earlier placeholders do not move
    const v2 = scrubSentences(segment(blocks(' Keiko Danvers joined.'), { docId: 'd', docVersionId: 'd_v2' }).sentences, undefined, v1.memory,
      { profile: 2, staff: [...staff, { name: 'Keiko Danvers' }] });
    expect(v2.sentences.map((s) => s.text)).toEqual(['[Staff: Systems Analyst 1] and [Staff: Systems Analyst 2] reviewed it.', '[Staff: Person 1] chaired.', '[Staff: Person 2] joined.']);
  });

  it('test pack 01: no name read by the stakeholder reader is left in any text sent to a model', async () => {
    const dir = 'test-docs/01-eligibility-enrollment-feed';
    const files = readdirSync(`${root}${dir}`).filter((f) => !/^(?:README|ANSWER-KEY)/i.test(f)).sort();
    expect(files.length).toBeGreaterThanOrEqual(8);
    // intake in miniature, in upload order: names read from this file and from the files uploaded before it
    const projectStaff: StaffName[] = [];
    const scrubbed: { file: string; text: string }[] = [];
    for (const [i, f] of files.entries()) {
      const seg = await read(dir, f, `doc${i}`);
      const captured = captureNames({ id: `doc${i}`, name: f, version: 1, sentences: seg.sentences });
      projectStaff.push(...captured.map((c) => ({ name: c.name, role: c.role })));
      const r = scrubSentences(seg.sentences, seg.outline, undefined, { profile: 2, staff: projectStaff });
      expect(r.report.profile).toBe(2);
      scrubbed.push({ file: f, text: sentText(r.sentences, r.outline) });
    }
    const names = [...new Set(projectStaff.map((s) => s.name))];
    // the people named in the kickoff header, including those after a role ("Note taker:") and "Attendees, NVCA:"
    for (const n of ['Marisol Venn', 'Desmond Hallward', 'Calvin Oyelaran', 'Graham Whitlow', 'Theresa Calloway']) expect(names).toContain(n);
    expect(names.length).toBeGreaterThanOrEqual(12);
    const words = [...new Set(names.flatMap((n) => n.split(/\s+/)).filter((w) => /^[A-Z][a-z]{2,}/.test(w)))];
    const leaks: string[] = [];
    for (const { file, text } of scrubbed) {
      for (const n of names) if (text.includes(n)) leaks.push(`${file}: ${n}`);
      for (const w of words) if (new RegExp(`(?<![A-Za-z])${w}(?![a-z])`).test(text)) leaks.push(`${file}: ${w}`);
    }
    expect(leaks).toEqual([]);
  }, 60_000);
});

describe('profile 2: names in running text', () => {
  const prose = (lines: string[]) => lines.map((text, idx) => ({ id: `d_v1:${idx}`, docId: 'd', docVersionId: 'd_v1', idx, sectionPath: [], kind: 'prose' as const, text, hash: '' }));

  it('replaces "First Last (role)" and names after call, ask, per, cc, to and the like, with variants', () => {
    const r = scrubSentences(prose([
      'Kenji Watanabe (QA lead) owns the regression pack.',
      'Call Maria Gonzalez before cutover.',
      'Questions go to Priya Raman, the enrollment data steward.',
      'Per Dana Whitfield, the file arrives at 02:00.',
      'cc Lena Ortiz on the weekly report.',
      'Ask Kenji about the pack; Watanabe agreed on Tuesday.',
    ]), undefined, undefined, { profile: 2 });
    const text = r.sentences.map((s) => s.text);
    expect(text.join('\n')).not.toMatch(/Kenji|Watanabe|Maria|Gonzalez|Priya|Raman|Dana|Whitfield|Lena|Ortiz/);
    expect(text[0]).toBe('[Staff: QA lead] (QA lead) owns the regression pack.');
    expect(text[2]).toBe('Questions go to [Staff: enrollment data steward], the enrollment data steward.');
    expect(r.report.staffNamesReplaced).toBe(7);
    expect(staffNameStatus(r.report)).toBe('removed');
  });

  it('leaves organisation, system and glossary names alone', () => {
    const lines = [
      'Data is sent to Microsoft Azure.',
      'Escalate to Change Advisory Board, then to Production Support.',
      'Sync with Member Services.',
      'The feed moves from Cedar Ridge Dental Administrators (Cedar Ridge) to Cedar Ridge.',
      'The file goes to Blue Cross, then to Delta Dental.',
      'Owned by Enrollment Operations. Approved by Steering Committee. Sent by Secure File Transfer.',
      'Records come from Veterans Eligibility Exchange (VEX) and are loaded by Harbor Point.',
    ];
    const r = scrubSentences(prose(lines), undefined, undefined, { profile: 2, terms: ['Harbor Point'] });
    expect(r.sentences.map((s) => s.text)).toEqual(lines);
    expect(r.report.staffNamesReplaced).toBe(0);
  });

  it('test packs 01 to 03: finds only people, and every organisation and system name survives', async () => {
    const people = new Set(['Owen Marchetti', 'Lucia Brandt', 'Samir Okonjo', 'Keiko Danvers', 'Victor Amsel', 'Renata Folau', 'Desmond Hallward', 'Calvin Oyelaran']);
    const found: string[] = [];
    const survivors: Record<string, string[]> = {
      '01-eligibility-enrollment-feed': ['Cedar Ridge', 'DENTRAC', 'VEES', 'NVCA', 'Veterans Community Dental Program', 'National Veterans Care Agency'],
      '02-claims-encounter-outbound-feed': ['Cedar Ridge', 'DENTRAC'],
      '03-provider-network-directory-feed': ['Cedar Ridge'],
    };
    for (const [pack, names] of Object.entries(survivors)) {
      const files = readdirSync(`${root}test-docs/${pack}`).filter((f) => !/^(?:README|ANSWER-KEY)/i.test(f)).sort();
      let before = ''; let after = '';
      for (const [i, f] of files.entries()) {
        const seg = await read(`test-docs/${pack}`, f, `doc${i}`);
        found.push(...namesInRunningText(seg.sentences).map((n) => n.name));
        before += sentText(seg.sentences);
        // no names read by the stakeholder reader: only the running-text rules act
        after += sentText(scrubSentences(seg.sentences, seg.outline, undefined, { profile: 2 }).sentences);
      }
      for (const n of names) if (before.includes(n)) expect(after, `${pack}: ${n}`).toContain(n);
    }
    expect(found.length).toBeGreaterThan(0);
    expect([...new Set(found)].filter((n) => !people.has(n))).toEqual([]);
  }, 60_000);
});

describe('staff name status of a version', () => {
  it('is decided from what was recorded, not from the profile alone', () => {
    const base = { findings: [], counts: {}, scrubbedAt: '2026-12-01T00:00:00Z' };
    expect(staffNameStatus(base)).toBe('not-removed'); // no profile recorded (uploaded before profiles, like VEEF BRD v2)
    expect(staffNameStatus(undefined)).toBe('not-removed');
    expect(staffNameStatus({ ...base, profile: 1, pinnedFor: 'sample' })).toBe('sample');
    expect(staffNameStatus({ ...base, profile: 2, staffNamesReplaced: 4 })).toBe('removed');
    expect(staffNameStatus({ ...base, profile: 2, staffCaptureFailed: true })).toBe('failed');
  });
});
