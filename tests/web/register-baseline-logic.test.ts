// Pure helpers behind Register > Baseline: who may do what, the file check, the words for counts, states, reasons and
// the "existed before" suggestion, and the mapping step's column choices and sample items (which must read the same text
// as the server: the Description, else the Summary).
import { describe, expect, it } from 'vitest';
import { CHANGED_THRESHOLD, itemTextOf } from '../../shared/reqregister-baseline.ts';
import {
  canWrite, columnLetter, columnOptions, countText, featureText, fileProblem, mappingWhyNot, pageInfo, percent, reasonText, sampleItems, stateText, thresholdText, whyNot,
  type BaselineSheetPreview,
} from '../../web/src/screens/register/baseline-logic.ts';

const SHEET: BaselineSheetPreview = {
  name: 'Current system', columns: 4, dataRows: 6,
  rows: [
    { rowNo: 1, cells: ['Title', '', '', ''] },
    { rowNo: 3, cells: ['Key', 'Summary', 'Description', 'Feature'] },
    { rowNo: 4, cells: ['OLD-1', 'Short', 'Long text', 'Billing'] },
    { rowNo: 5, cells: ['OLD-2', 'Only a summary', '', ''] },
    { rowNo: 6, cells: ['', '', '', 'Billing'] },
    { rowNo: 7, cells: ['=1+1', '', 'Formula-like key', ''] },
  ],
};

describe('roles and files', () => {
  it('only an author or an admin writes; others are told why', () => {
    expect(['admin', 'author'].every((r) => canWrite(r as never))).toBe(true);
    expect(['reviewer', 'viewer', null].some((r) => canWrite(r as never))).toBe(false);
    expect(whyNot('viewer')).toMatch(/^Your role is viewer\. Only an author or an admin/);
  });
  it('accepts .xlsx and .csv up to 20 MB', () => {
    expect(fileProblem('map.xlsx', 100)).toBeUndefined();
    expect(fileProblem('MAP.CSV', 100)).toBeUndefined();
    expect(fileProblem('map.xls', 100)).toMatch(/\.xlsx\) or a CSV/);
    expect(fileProblem('map.xlsx', 21 * 1024 * 1024)).toMatch(/20 MB/);
    expect(fileProblem('map.csv', 0)).toMatch(/empty/);
  });
});

describe('words', () => {
  it('counts, percentages and the threshold', () => {
    expect(countText('carried', { total: 15, confirmed: 3, suggested: 12 })).toBe('15 Carried: 3 confirmed, 12 suggestions');
    expect(countText('new', { total: 1, confirmed: 0, suggested: 1 })).toBe('1 New: 0 confirmed, 1 suggestion');
    expect(percent(0.576)).toBe('58%');
    expect(percent(null)).toBe('');
    expect(thresholdText()).toBe(`${CHANGED_THRESHOLD * 100}%`);
  });
  it('a row state says who confirmed, or that it is a suggestion, or what it was before its text changed', () => {
    const stored = { tag: 'carried' as const, item: null, byRole: 'author', at: '2026-12-20T10:00:00.000Z' };
    expect(stateText({ state: 'confirmed', stored })).toBe('Confirmed by the author role on 2026-12-20');
    expect(stateText({ state: 'suggested', stored: null })).toBe('Suggestion: not confirmed yet');
    expect(stateText({ state: 'stale', stored })).toMatch(/^Changed since it was confirmed: it was Carried/);
  });
  it('the reason for each tag', () => {
    expect(reasonText({ tag: 'carried', score: 1, item: null, requirement: 'x' })).toMatch(/^Same text/);
    expect(reasonText({ tag: 'changed', score: 0.6, item: null, requirement: 'x' })).toBe('60% alike by its words: at or above the 50% line.');
    expect(reasonText({ tag: 'new', score: null, item: null, requirement: 'x' })).toMatch(/^No current-system item/);
    expect(reasonText({ tag: 'new', score: null, item: null, requirement: '  ' })).toMatch(/blank/);
  });
  it('existed before: confirmed, suggested, under half, nothing to match', () => {
    const f = { featureId: 'F-1.1-01', name: 'Intake', rows: 4, matchedBy: [{ group: 'Old intake', matched: 2 }], suggestion: { group: 'Old intake', matched: 2 }, confirmed: null };
    expect(featureText(f)).toBe('Suggestion: existed before as "Old intake", 2 of 4 rows match its items. The old form may be reused.');
    expect(featureText({ ...f, confirmed: { group: 'Old intake', byRole: 'author', at: '2026-12-20T10:00:00Z' } })).toMatch(/^Confirmed: existed before as "Old intake" \(by the author role on 2026-12-20\)/);
    expect(featureText({ ...f, rows: 3, suggestion: null, matchedBy: [{ group: 'Old intake', matched: 1 }] })).toMatch(/1 of 3 .* under half/);
    expect(featureText({ ...f, suggestion: null, matchedBy: [] })).toMatch(/none of its rows/);
  });
});

describe('the mapping step', () => {
  it('column choices carry the letter and the header text', () => {
    expect(columnLetter(1)).toBe('A');
    expect(columnLetter(28)).toBe('AB');
    expect(columnOptions(SHEET, 3)).toEqual([
      { value: '', label: 'Not used' }, { value: '1', label: 'A: Key' }, { value: '2', label: 'B: Summary' }, { value: '3', label: 'C: Description' }, { value: '4', label: 'D: Feature' },
    ]);
  });
  it('sample items read the Description, else the Summary, and skip rows with neither key nor text, as the server does', () => {
    const m = { sheet: 'Current system', headerRow: 3, columns: { key: 1, summary: 2, description: 3, group: 4 } };
    expect(sampleItems(SHEET, m)).toEqual([
      { rowNo: 4, key: 'OLD-1', text: 'Long text', group: 'Billing' },
      { rowNo: 5, key: 'OLD-2', text: 'Only a summary', group: '' },
      { rowNo: 7, key: '=1+1', text: 'Formula-like key', group: '' },
    ]);
    expect(itemTextOf('Short', 'Long text', m)).toBe('Long text');
    expect(sampleItems(SHEET, { ...m, columns: { summary: 2 } }).map((s) => s.text)).toEqual(['Short', 'Only a summary']);
  });
  it('says why a mapping cannot be confirmed', () => {
    expect(mappingWhyNot({ sheet: 'S', headerRow: 1, columns: { key: 1 } })).toMatch(/Summary column, the Description column or both/);
    expect(mappingWhyNot({ sheet: 'S', headerRow: 1, columns: { summary: 2, description: 2 } })).toMatch(/one thing only/);
    expect(mappingWhyNot({ sheet: 'S', headerRow: 1, columns: { description: 3 } })).toBeUndefined();
  });
  it('pages', () => {
    expect(pageInfo(62, 50, 50)).toEqual({ from: 51, to: 62, page: 1, pages: 2 });
    expect(pageInfo(0, 0, 50)).toEqual({ from: 0, to: 0, page: 0, pages: 1 });
  });
});
