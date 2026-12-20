import { describe, it, expect } from 'vitest';
import { splitSentences, segment, sentenceHash } from './segment.ts';
import { parseFile } from './parse.ts';
import type { ParsedDoc } from './parse.ts';
import * as fx from './test-fixtures.ts';

const ids = { docId: 'doc_1', docVersionId: 'doc_1_v1' };

describe('splitSentences', () => {
  it('splits ordinary sentences', () => {
    expect(splitSentences('The file arrives daily. It is validated! Is it loaded? Yes.')).toEqual([
      'The file arrives daily.', 'It is validated!', 'Is it loaded?', 'Yes.',
    ]);
  });

  it('does not break on abbreviations, initials, decimals, section numbers or file names', () => {
    const text = 'Groups send files, e.g. Northwind Schools, i.e. Large Groups. See Sec. 2.1 and No. 5 for details. '
      + 'The U.S. Postal address is kept. Processing takes 1.5 hours per file ELIG_YYYYMMDD.dat. '
      + 'Then version 2.1.3 is loaded at 6 a.m. Eastern. Contact Dr. Quill for help.';
    expect(splitSentences(text)).toEqual([
      'Groups send files, e.g. Northwind Schools, i.e. Large Groups.',
      'See Sec. 2.1 and No. 5 for details.',
      'The U.S. Postal address is kept.',
      'Processing takes 1.5 hours per file ELIG_YYYYMMDD.dat.',
      'Then version 2.1.3 is loaded at 6 a.m. Eastern.',
      'Contact Dr. Quill for help.',
    ]);
  });

  it('keeps a leading list number with its sentence and breaks after a sentence ending in a number', () => {
    expect(splitSentences('1. The system loads the file. The count is 5. Next the trailer is checked.')).toEqual([
      '1. The system loads the file.', 'The count is 5.', 'Next the trailer is checked.',
    ]);
  });

  it('handles closing quotes and brackets', () => {
    expect(splitSentences('The status is "Accepted." The file (ELIG.dat) is archived.')).toEqual([
      'The status is "Accepted."', 'The file (ELIG.dat) is archived.',
    ]);
  });
});

describe('segment', () => {
  it('builds heading trails, outline ranges and sentence kinds from a docx', async () => {
    const parsed = await parseFile(await fx.brdDocx(), 'brd.docx');
    const { sentences, outline } = segment(parsed, ids);
    expect(sentences.every((s, i) => s.idx === i && s.id === `doc_1_v1:${i}`)).toBe(true);
    const br14 = sentences.find((s) => s.text.startsWith('BR-014'))!;
    expect(br14.kind).toBe('prose');
    expect(br14.sectionPath).toEqual(['2. Business Requirements', '2.1 Eligibility']);
    expect(outline[0]).toMatchObject({ level: 1, title: 'Bluefen Valley Health Plan Eligibility Intake BRD' });
    expect(br14.text).toBe('BR-014 The plan shall load the file ELIG_YYYYMMDD.dat by 6:00 a.m. each business day.');
    const heading = sentences.find((s) => s.text === '2.1 Eligibility')!;
    expect(heading.kind).toBe('heading');
    const lead = sentences.find((s) => s.text === 'Enrollment Operations Lead')!;
    expect(lead.kind).toBe('list-item');

    const elig = outline.find((o) => o.title === '2.1 Eligibility')!;
    expect(elig).toMatchObject({ level: 2, number: '2.1' });
    const rows = sentences.filter((s) => s.kind === 'table-row');
    expect(rows.every((r) => r.idx >= elig.firstSentence && r.idx <= elig.lastSentence)).toBe(true);
    const intro = outline.find((o) => o.title === '1. Introduction')!;
    const stakeholders = outline.find((o) => o.title === '1.2 Stakeholders')!;
    expect(intro.lastSentence).toBeGreaterThanOrEqual(stakeholders.lastSentence);
  });

  it('one sentence per table row as "Header: value" with the table field filled', () => {
    const parsed: ParsedDoc = { format: 'csv', warnings: [], blocks: [{ type: 'table', headers: ['Field Name', 'Length', ''], rows: [['Member ID', '9', ''], ['Plan Code', '', 'X']] }] };
    const { sentences } = segment(parsed, ids);
    expect(sentences.map((s) => s.text)).toEqual(['Field Name: Member ID; Length: 9', 'Field Name: Plan Code; Column 3: X']);
    expect(sentences[0]).toMatchObject({ kind: 'table-row', table: { row: 1, headers: ['Field Name', 'Length', ''], cells: ['Member ID', '9', ''] } });
  });

  it('shapes become shape sentences with their next steps', () => {
    const parsed: ParsedDoc = { format: 'drawio', warnings: [], blocks: [{ type: 'shape', text: 'Receive file', connectsTo: ['Validate layout'] }] };
    expect(segment(parsed, ids).sentences[0]).toMatchObject({ kind: 'shape', text: 'Receive file (next: Validate layout)' });
  });

  it('hash is sha256 of lower-cased, whitespace-collapsed text', () => {
    expect(sentenceHash('The  File\nArrives')).toBe(sentenceHash('the file arrives'));
    expect(sentenceHash('a')).toMatch(/^[0-9a-f]{64}$/);
  });
});
