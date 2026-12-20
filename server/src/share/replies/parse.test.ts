// Reading returned packs: Word tables in any order with rows missing, ticks in several styles, text typed outside the
// table, Excel rows, pasted email text, and the size caps.
import { describe, expect, test } from 'vitest';
import { Document, Packer, Paragraph, Table, TableRow, TableCell, TextRun, DeletedTextRun, CheckBox, SymbolRun } from 'docx';
import ExcelJS from 'exceljs';
import type { PackItem, PackModel, SharePack } from '../../../../shared/share.ts';
import { packLayout, readChoice, leadingChoice, normRef, MAX_TEXT_CHARS, ReplyParseError } from './common.ts';
import { parseDocx } from './docx.ts';
import { parseXlsx } from './xlsx.ts';
import { parseText } from './text.ts';
import { otherPack, packRefsIn } from './index.ts';

const q = (ref: string, prompt: string): PackItem => ({ ref, itemKind: 'question', nodeIds: [ref], revs: [1], prompt });
const a = (ref: string, prompt: string): PackItem => ({ ref, itemKind: 'assumption', nodeIds: [ref], revs: [1], prompt });
const ITEMS: PackItem[] = [
  q('Q-01', 'How long are rejected files kept?'),
  q('Q-02', 'Which time zone do acknowledgement deadlines use?'),
  q('Q-03', 'Who signs off the cutover?'),
  q('Q-04', 'Is a held file counted as a failure?'),
  a('Q-05', 'Retry count for a failed load. Assumed: 3 retries'),
  a('Q-06', 'Archive location. Assumed: the shared archive bucket'),
  a('Q-07', 'Alert channel. Assumed: email to the operations mailbox'),
  a('Q-08', 'File naming. Assumed: the 2024 pattern'),
  a('Q-09', 'Holiday calendar. Assumed: the employer group calendar'),
  a('Q-10', 'Encryption. Assumed: PGP'),
];
const PACK: SharePack = {
  id: 'TEST-PK-001', projectId: 'p1', kind: 'questions', audienceKey: 'role:ops', audienceLabel: 'Operations Manager', title: 'Questions for the Operations Manager',
  items: ITEMS, createdAt: '2026-12-01T00:00:00Z', createdBy: 'Admin', status: 'prepared',
};
const QCOLS = ['Ref', 'Question', 'Why it matters', 'Your answer'];
const ACOLS = ['Ref', 'What we assume', 'Confirm or correct', 'Correction'];
const WHY = 'The design differs depending on the answer.';
const PREVIEW: PackModel = {
  type: 'share-pack', title: PACK.title, projectId: 'p1', version: 1, generatedAt: PACK.createdAt, stale: false, staleRefs: [], stats: { cited: 0, assumptions: 0, edited: 0 },
  pack: { ref: PACK.id, kind: 'questions', title: PACK.title, projectName: 'Test project', preparedFor: 'Operations Manager', date: '2026-12-01', ask: 'Please answer each question in the box beside it.', howToReply: ['Type your answer in the Your answer column.', 'Save the file and send it back.'] },
  blocks: [
    { id: 'share-pack:p:intro', t: 'p', text: 'We are turning the requirements into a delivery plan.' },
    { id: 'share-pack:table:q', t: 'table', columns: QCOLS, rows: ITEMS.slice(0, 4).map((i) => ({ cells: [i.ref, i.prompt, WHY, ''] })), reply: { refColumn: 0, answerColumns: [3] } },
    { id: 'share-pack:table:a', t: 'table', columns: ACOLS, rows: ITEMS.slice(4).map((i) => ({ cells: [i.ref, i.prompt, '☐ Confirm ☐ Correct', ''] })), reply: { refColumn: 0, answerColumns: [3], choiceColumn: 2, choices: ['Confirm', 'Correct'] } },
  ],
};

const cell = (children: (TextRun | DeletedTextRun | CheckBox | SymbolRun)[] | string) =>
  new TableCell({ children: [new Paragraph({ children: typeof children === 'string' ? [new TextRun(children)] : children })] });
const row = (cells: TableCell[]) => new TableRow({ children: cells });

async function filledDocx(): Promise<Buffer> {
  const qRows = [
    row([cell('Ref'), cell('Question'), cell('Why it matters'), cell('Your answer')]),
    // reordered: Q-03 first, Q-02 deleted by the recipient, Q-04 left blank
    row([cell('Q-03'), cell(ITEMS[2].prompt), cell(WHY), cell('The programme director signs off.')]),
    row([cell('Q-01'), cell(ITEMS[0].prompt), cell(WHY), new TableCell({ children: [new Paragraph('Seven years.'), new Paragraph({ children: [new TextRun({ text: 'Then purged', bold: true }), new TextRun(' automatically.')] })] })]),
    row([cell('Q-04'), cell(ITEMS[3].prompt), cell(WHY), cell('')]),
  ];
  const aRow = (ref: string, prompt: string, choice: (TextRun | DeletedTextRun | CheckBox | SymbolRun)[] | string, corr = '') => row([cell(ref), cell(prompt), cell(choice), cell(corr)]);
  const aRows = [
    row([cell('Ref'), cell('What we assume'), cell('Confirm or correct'), cell('Correction')]),
    aRow('Q-05', ITEMS[4].prompt, '☒ Confirm ☐ Correct'),
    aRow('Q-06', ITEMS[5].prompt, '[ ] Confirm   [x] Correct', 'The archive is the cold storage vault.'),
    aRow('Q-07', ITEMS[6].prompt, [new TextRun({ text: '☐ Confirm', strike: true }), new TextRun(' ☐ Correct')], 'Teams channel, not email.'),
    aRow('Q-08', ITEMS[7].prompt, [new DeletedTextRun({ text: '☐ Confirm ', id: 1, author: 'R', date: '2026-12-02T00:00:00Z' }), new TextRun('☐ Correct')], 'The 2025 pattern.'),
    aRow('Q-09', ITEMS[8].prompt, [new CheckBox({ checked: true }), new TextRun(' Confirm '), new CheckBox({ checked: false }), new TextRun(' Correct')]),
    aRow('Q-10', ITEMS[9].prompt, [new SymbolRun({ char: 'F0FE', symbolfont: 'Wingdings' }), new TextRun(' Confirm '), new SymbolRun({ char: 'F0A8', symbolfont: 'Wingdings' }), new TextRun(' Correct')]),
  ];
  const doc = new Document({ sections: [{ children: [
    new Paragraph(PREVIEW.pack.ask),
    new Paragraph('We are turning the requirements into a delivery plan.'),
    new Table({ rows: qRows }),
    new Paragraph('PS the cutover date moved to March, see my other email.'),
    new Table({ rows: aRows }),
  ] }] });
  return Buffer.from(await Packer.toBuffer(doc));
}

describe('refs and choices', () => {
  test('refs are normalised across dashes, spaces and brackets', () => {
    expect(normRef(' q – 02 ')).toBe('Q-02');
    expect(normRef('[Q-02]:')).toBe('Q-02');
    expect(normRef('REQ-011 / REQ-105')).toBe('REQ-011/REQ-105');
  });
  test('ticks in several styles', () => {
    const C = ['Confirm', 'Correct'];
    expect(readChoice([{ text: '☒ Confirm ☐ Correct' }], C).choice).toBe('Confirm');
    expect(readChoice([{ text: '☐ Confirm ☑ Correct' }], C).choice).toBe('Correct');
    expect(readChoice([{ text: '[ ] Confirm [X] Correct' }], C).choice).toBe('Correct');
    expect(readChoice([{ text: 'X Confirm   Correct' }], C).choice).toBe('Confirm');
    expect(readChoice([{ box: false }, { text: ' Confirm ' }, { box: true }, { text: ' Correct' }], C).choice).toBe('Correct');
    expect(readChoice([{ text: 'Confirm', struck: true }, { text: ' Correct' }], C).choice).toBe('Correct');
    expect(readChoice([{ text: 'Confirm' }], C).choice).toBe('Confirm');
    expect(readChoice([{ text: '☐ Confirm ☐ Correct' }], C).choice).toBeUndefined();
    const both = readChoice([{ text: '☒ Confirm ☒ Correct' }], C);
    expect(both.choice).toBeUndefined();
    expect(both.warning).toMatch(/More than one/);
    expect(readChoice([{ text: '☐ A  ☒ B  ☐ Neither' }], ['A', 'B', 'Neither']).choice).toBe('B');
    expect(readChoice([{ text: 'A file is never re-sent.' }], ['A', 'B', 'Neither']).choice).toBeUndefined();
  });
  test('a choice typed at the start of the answer', () => {
    expect(leadingChoice('Correct: it is 45 days', ['Confirm', 'Correct'])).toEqual({ choice: 'Correct', rest: 'it is 45 days' });
    expect(leadingChoice('Correctly speaking it is 45', ['Confirm', 'Correct']).choice).toBeUndefined();
    expect(leadingChoice('B - the later rule wins', ['A', 'B']).choice).toBe('B');
    expect(leadingChoice('A file arrives late', ['A', 'B']).choice).toBeUndefined();
  });
});

describe('Word', () => {
  for (const withPreview of [true, false]) {
    test(`a filled pack with rows reordered and one deleted (${withPreview ? 'with' : 'without'} the preview)`, async () => {
      const lay = packLayout(PACK, withPreview ? PREVIEW : undefined);
      const r = await parseDocx(await filledDocx(), lay);
      expect(r.found.get('Q-03')?.reply).toBe('The programme director signs off.');
      expect(r.found.get('Q-01')?.reply).toBe('Seven years.\nThen purged automatically.');
      expect(r.found.has('Q-02')).toBe(false);
      expect(r.found.get('Q-04')).toMatchObject({ reply: '' });
      expect(r.found.get('Q-05')).toMatchObject({ choice: 'Confirm', reply: '' });
      expect(r.found.get('Q-06')).toMatchObject({ choice: 'Correct', reply: 'The archive is the cold storage vault.' });
      expect(r.found.get('Q-07')).toMatchObject({ choice: 'Correct', reply: 'Teams channel, not email.' });
      expect(r.found.get('Q-08')).toMatchObject({ choice: 'Correct', reply: 'The 2025 pattern.' });
      expect(r.found.get('Q-09')?.choice).toBe('Confirm');
      expect(r.found.get('Q-10')?.choice).toBe('Confirm');
      // typed outside the box: kept for the reviewer, not put on any item
      expect(r.unmatched).toContain('PS the cutover date moved to March, see my other email.');
      if (withPreview) expect(r.unmatched).toEqual(['PS the cutover date moved to March, see my other email.']);
    });
  }

  test('a line starting with a ref outside the table fills a blank row', async () => {
    const doc = new Document({ sections: [{ children: [
      new Table({ rows: [row([cell('Q-04'), cell(ITEMS[3].prompt), cell(WHY), cell('')])] }),
      new Paragraph('Q-04: Yes, a held file counts as a failure.'),
    ] }] });
    const r = await parseDocx(Buffer.from(await Packer.toBuffer(doc)), packLayout(PACK, PREVIEW));
    expect(r.found.get('Q-04')?.reply).toBe('Yes, a held file counts as a failure.');
    expect(r.found.get('Q-04')?.warnings.join(' ')).toMatch(/outside the reply table/);
  });

  test('a copied row keeps both answers, with a warning', async () => {
    const doc = new Document({ sections: [{ children: [new Table({ rows: [
      row([cell('Q-01'), cell(ITEMS[0].prompt), cell(WHY), cell('Seven years.')]),
      row([cell('Q-01'), cell(ITEMS[0].prompt), cell(WHY), cell('Actually ten.')]),
    ] })] }] });
    const r = await parseDocx(Buffer.from(await Packer.toBuffer(doc)), packLayout(PACK, PREVIEW));
    expect(r.found.get('Q-01')?.reply).toBe('Seven years.\n\nActually ten.');
    expect(r.found.get('Q-01')?.warnings.join(' ')).toMatch(/more than once/);
  });

  test('not a Word file, and an oversize file, are refused plainly', async () => {
    await expect(parseDocx(Buffer.from('not a zip'), packLayout(PACK))).rejects.toThrow(ReplyParseError);
    await expect(parseDocx(Buffer.alloc(10 * 1024 * 1024 + 1), packLayout(PACK))).rejects.toThrow(/10 MB/);
  });
});

describe('Excel', () => {
  test('one row per item, sorted differently, a choice from a list', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Questions');
    ws.addRow(QCOLS);
    ws.addRow(['Q-02', ITEMS[1].prompt, WHY, 'Eastern time.']);
    ws.addRow(['Q-01', ITEMS[0].prompt, WHY, 'Seven years.']);
    const as = wb.addWorksheet('Assumptions');
    as.addRow(ACOLS);
    as.addRow(['Q-06', ITEMS[5].prompt, 'Correct', 'Cold storage vault.']);
    as.addRow(['Q-05', ITEMS[4].prompt, 'Confirm', '']);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const r = await parseXlsx(buf, packLayout(PACK, PREVIEW));
    expect(r.found.get('Q-02')?.reply).toBe('Eastern time.');
    expect(r.found.get('Q-01')?.reply).toBe('Seven years.');
    expect(r.found.get('Q-06')).toMatchObject({ choice: 'Correct', reply: 'Cold storage vault.' });
    expect(r.found.get('Q-05')).toMatchObject({ choice: 'Confirm', reply: '' });
    expect(r.unmatched).toEqual([]);
  });
});

describe('pasted email text', () => {
  test('splits on refs at line starts; the rest is unmatched', () => {
    const text = [
      'Hi, answers below.',
      '',
      'Q-02: Eastern time, always.',
      'Q-01 - Seven years,',
      'then purged.',
      '2. This numbered line is not a ref on its own',
      '> Q-03: Who signs off the cutover?',
      'The programme director.',
      '[Q-05] Confirm',
      'Q-06 Correct: cold storage vault',
      'as in Q-04 we hold files',
      '',
      'Thanks, Pat',
      '',
      'On Mon, 1 Dec 2026 someone wrote:',
      '> Q-04: Is a held file counted as a failure?',
    ].join('\r\n');
    const r = parseText(text, packLayout(PACK, PREVIEW));
    expect(r.found.get('Q-02')?.reply).toBe('Eastern time, always.');
    expect(r.found.get('Q-01')?.reply).toBe('Seven years,\nthen purged.\n2. This numbered line is not a ref on its own');
    expect(r.found.get('Q-03')?.reply).toBe('The programme director.');
    expect(r.found.get('Q-05')).toMatchObject({ choice: 'Confirm', reply: '' });
    expect(r.found.get('Q-06')).toMatchObject({ choice: 'Correct', reply: 'cold storage vault\nas in Q-04 we hold files' });
    expect(r.unmatched).toContain('Thanks, Pat');
    expect(r.found.has('Q-04')).toBe(false); // only quoted back from the original message
    expect(r.unmatched).toContain('Hi, answers below.');
  });
  test('control characters are stripped and the size is capped', () => {
    const r = parseText('Q-01: seven\u0007 years\u0000', packLayout(PACK));
    expect(r.found.get('Q-01')?.reply).toBe('seven years');
    expect(() => parseText('x'.repeat(MAX_TEXT_CHARS + 1), packLayout(PACK))).toThrow(/200 KB/);
  });

  test('the pack reference in a file\'s properties is found, and another pack\'s file is named as such', async () => {
    const doc = new Document({ subject: 'ACME-PK-007', keywords: 'ACME-PK-007', sections: [{ children: [new Paragraph('x')] }] });
    const refs = await packRefsIn('docx', await Packer.toBuffer(doc));
    expect(refs).toEqual(['ACME-PK-007']);
    const wb = new ExcelJS.Workbook(); wb.subject = 'ACME-PK-008'; wb.addWorksheet('Read me');
    expect(await packRefsIn('xlsx', Buffer.from(await wb.xlsx.writeBuffer()))).toEqual(['ACME-PK-008']);
    expect(otherPack(refs, { ...PACK, id: 'ACME-PK-001' })).toMatch(/for ACME-PK-007, not ACME-PK-001/);
    expect(otherPack(refs, { ...PACK, id: 'ACME-PK-007' })).toBeUndefined();
    expect(otherPack([], PACK)).toBeUndefined();
  });
});
