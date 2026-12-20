import { describe, expect, it } from 'vitest';
import type { Sentence } from '../../shared/types.ts';
import { matches, searchBlocks, viewBlocks } from '../../web/src/lib/docView.ts';

const s = (idx: number, kind: Sentence['kind'], text: string, extra: Partial<Sentence> = {}): Sentence =>
  ({ id: `v1:${idx}`, docId: 'd', docVersionId: 'v1', idx, sectionPath: ['1 Scope'], kind, text, hash: String(idx), ...extra } as Sentence);

describe('document viewer layout', () => {
  const doc = [
    s(3, 'prose', 'Files arrive nightly.'), s(1, 'heading', '1 Scope'), s(2, 'prose', 'The plan receives eligibility files.'),
    s(4, 'list-item', 'Reject empty files'), s(5, 'list-item', 'Log every reject'),
    s(6, 'heading', '1.1 Layout', { sectionPath: ['1 Scope', '1.1 Layout'] }),
    s(7, 'table-row', 'Field: Member id; Length: 12', { table: { row: 1, headers: ['Field', 'Length'], cells: ['Member id', '12'] } }),
    s(8, 'table-row', 'Field: Name; Length: 40', { table: { row: 2, headers: ['Field', 'Length'], cells: ['Name', '40'] } }),
    s(9, 'table-row', 'a loose row'),
  ];
  it('orders by sentence number and groups paragraphs, bullets and tables', () => {
    const b = viewBlocks(doc);
    expect(b.map((x) => x.kind)).toEqual(['heading', 'para', 'list', 'heading', 'table', 'rows']);
    expect(b[1].kind === 'para' && b[1].items.map((x) => x.idx)).toEqual([2, 3]);
    expect(b[3].kind === 'heading' && b[3].level).toBe(2);
    expect(b[4].kind === 'table' && [b[4].headers, b[4].items.length]).toEqual([['Field', 'Length'], 2]);
  });
  it('starts a new table when the columns change', () => {
    const b = viewBlocks([doc[6], s(10, 'table-row', 'x', { table: { row: 1, headers: ['A', 'B'], cells: ['1', '2'] } })]);
    expect(b.map((x) => x.kind)).toEqual(['table', 'table']);
  });
  it('finds words in any order and a sentence by its number', () => {
    expect(matches(doc[2], 'FILES plan')).toBe(true);
    expect(matches(doc[2], 'files nightly')).toBe(false);
    expect(matches(doc[2], 's-2')).toBe(true);
  });
  it('searching keeps only matches, under their heading', () => {
    const b = searchBlocks(doc, 'member');
    expect(b.map((x) => x.kind)).toEqual(['heading', 'table']);
    expect(searchBlocks(doc, 'zzz')).toEqual([]);
    expect(searchBlocks(doc, ' ').length).toBe(6);
  });
});
