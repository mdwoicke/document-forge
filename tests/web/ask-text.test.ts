// Ask Forge: the Markdown subset, item ids in prose, and an answer copied as plain text.
import { describe, expect, it } from 'vitest';
import { isItemId, kindOfId, splitIds } from '../../web/src/ask/ids.ts';
import { parseInline, parseMd, plainMd } from '../../web/src/ask/md.ts';
import { answerLead, answerText, blockText } from '../../web/src/ask/plain.ts';
import type { AskAnswer } from '../../shared/ask.ts';

const ids = (s: string, extra: string[] = []) => splitIds(s, extra).flatMap((p) => ('id' in p ? [p.id] : []));

describe('item ids', () => {
  it('finds every shape the server gives out', () => {
    const all = ['REQ-012', 'Q-07', 'TC-0104', 'STO-031', 'EPI-01', 'FEA-12', 'SUB-1197', 'CMP-01', 'IF-02', 'DE-001', 'MAP-209', 'FLW-01', 'TRM-116', 'RSK-83', 'DEF-02', 'CAP-1', 'CAP-2.1', 'CAP-2.1-2', 'SEC-tech-spec-01'];
    expect(ids(`See ${all.join(', ')}.`)).toEqual(all);
    for (const id of all) expect(isItemId(id)).toBe(true);
  });
  it('keeps the punctuation around an id out of it', () => {
    expect(splitIds('Check CAP-2.1. Then (REQ-012)!')).toEqual([{ text: 'Check ' }, { id: 'CAP-2.1' }, { text: '. Then (' }, { id: 'REQ-012' }, { text: ')!' }]);
    expect(ids('REQ-012/REQ-013')).toEqual(['REQ-012', 'REQ-013']);
  });
  it('leaves look-alikes as words', () => {
    expect(ids('UTF-8, ISO-8601, COVID-19, HEFI-12, REQ-, REQ-012a, PREQ-012, FAQ-1, REQ-01-draft')).toEqual([]);
  });
  it('accepts the ids an answer lists, whatever their shape', () => {
    expect(ids('HEFI-12 is linked, HEFI-123 is not', ['HEFI-12'])).toEqual(['HEFI-12']);
    expect(ids('a (x+y) b', ['(x+y)'])).toEqual(['(x+y)']);
  });
  it('knows the kind from the prefix', () => {
    expect(['REQ-1', 'STO-1', 'CAP-2.1', 'SEC-a-b-01', 'TC-1', 'XYZ-1'].map(kindOfId)).toEqual(['requirement', 'backlog', 'capability', 'section', 'test', undefined]);
  });
});

describe('Markdown subset', () => {
  it('paragraphs, headings and both kinds of list', () => {
    const b = parseMd('### Title\nFirst line\nsame paragraph\n\nSecond\n- one\n- two\n  goes on\n\n3. three\n4. four');
    expect(b.map((x) => x.t)).toEqual(['h', 'p', 'p', 'ul', 'ol']);
    expect(b[1]).toEqual({ t: 'p', c: [{ t: 'text', v: 'First line same paragraph' }] });
    expect(b[3]).toMatchObject({ items: [[{ v: 'one' }], [{ v: 'two goes on' }]] });
    expect(b[4]).toMatchObject({ start: 3, items: [[{ v: 'three' }], [{ v: 'four' }]] });
  });
  it('a blank line between items does not break the list, a plain line after one ends it', () => {
    expect(parseMd('1. a\n\n2. b\n\nafter').map((x) => (x.t === 'ol' ? x.items.length : x.t))).toEqual([2, 'p']);
  });
  it('bold, italic and code, with ids inside them', () => {
    expect(parseInline('**REQ-012 is late** and *soon* `x < y` `TC-0004`')).toEqual([
      { t: 'b', c: [{ t: 'id', v: 'REQ-012' }, { t: 'text', v: ' is late' }] }, { t: 'text', v: ' and ' }, { t: 'i', c: [{ t: 'text', v: 'soon' }] },
      { t: 'text', v: ' ' }, { t: 'code', v: 'x < y' }, { t: 'text', v: ' ' }, { t: 'id', v: 'TC-0004' },
    ]);
  });
  it('stray marks and HTML stay as the characters that were written', () => {
    for (const s of ['2 * 3 * 4 = 24', 'an open **bold', '<img src=x onerror=alert(1)>', '[link](javascript:alert(1))', 'a ` b']) expect(parseInline(s)).toEqual([{ t: 'text', v: s }]);
  });
  it('empty text gives nothing', () => { expect(parseMd('')).toEqual([]); expect(parseMd('\n \n')).toEqual([]); });
  it('marks come off for plain text', () => { expect(plainMd('### A\n**b** `c`\n\n- *d*\n\n2. e')).toBe('A\n\nb c\n\n- d\n\n2. e'); });
});

describe('copied answers', () => {
  const a: AskAnswer = { id: 'a', question: 'How many?', refs: [], followUps: [], mode: 'instant', sources: [], durationMs: 3, at: '', notice: 'Cut short.', blocks: [{ type: 'text', md: 'There are **two**.' }, { type: 'bars', title: 'By kind', data: [{ label: 'Tests', value: 1200 }] }] };
  it('reads as text, question first', () => { expect(answerText(a)).toBe('How many?\n\nCut short.\n\nThere are two.\n\nBy kind\n- Tests: 1,200'); });
  it('a table keeps its columns and says when it was cut', () => {
    expect(blockText({ type: 'table', columns: [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }], rows: [{ a: 'x', b: null }], total: 9 })).toBe('A\tB\nx\t\n(showing 1 of 9 rows)');
  });
  it('the announcement is short', () => { expect(answerLead(a)).toBe('There are two.'); expect(answerLead({ ...a, blocks: [{ type: 'text', md: 'word '.repeat(200) }] }).length).toBeLessThan(290); });
});
