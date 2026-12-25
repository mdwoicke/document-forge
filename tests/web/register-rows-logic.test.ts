// Register > Set up and Rows: the filter state as a query string, Solution and flags in words, the capability tree built
// from the flat list and the keys that move through it, selection maths, and the column mapping sent to PUT /mapping.
import { describe, expect, it } from 'vitest';
import type { RegisterCapabilityCount, RegisterRow } from '../../shared/reqregister.ts';
import {
  EMPTY_QUERY, PAGE_SIZE, ancestorsToExpand, buildTree, capabilityStatus, cellFlagSentences, columnsFromHeaders, decisionWords,
  filterKey, filterRowsLocal, hasFilters, importBlockReason, importLabel, initialExpanded, isDetectedChoice, mappingBody, moveTargets,
  isReplacementSentence, pageLabel, pageMoves, pageTick, replacementExtraLines, rowFlagWords, rowHref, rowIdFromRoute, rowsQueryString, selectionWords, setPage, solutionFilterOf,
  solutionView, toggleId, treeItemLabel, treeKey, visibleItems, withColumn, withFilter,
} from '../../web/src/screens/register/rows-logic.ts';

function cap(number: string, title: string, extra: Partial<RegisterCapabilityCount> = {}): RegisterCapabilityCount {
  const level = number.split('.').length;
  return {
    number, title, level, parent: level > 1 ? number.slice(0, number.lastIndexOf('.')) : null, struck: false, descoped: false,
    descopedWith: null, partlyStruck: false, sheet: 'Blueprint', rowNo: 1, ord: 1, rows: 0, rowsBelow: 0, ...extra,
  };
}
function row(id: string, extra: Partial<RegisterRow> = {}): RegisterRow {
  return {
    id, sheet: 'Register', rowNo: 4, ord: 1, capabilityRaw: '', blueprintRaw: '', capabilityNo: '2.1', capabilityOverride: null, source: 'BRD 1',
    requirementRaw: 'The system shall do a thing.', requirement: 'The system shall do a thing.', textHash: 'x', solutionRaw: 'Dev', solutionText: 'Dev',
    solution: 'dev', solutionSetByRole: null, solutionSetAt: null, futureMap: '', techItem: '', featureRaw: '', newForNew: '', notes: '', jiraKey: '',
    cellFlags: {}, excluded: false, excludedReason: null, trimmed: null, featureId: null, ...extra,
  };
}

const CAPS = [
  cap('1', 'Member Services'), cap('1.1', 'Enrollment'), cap('1.1.1', 'Intake'),
  cap('1.3', 'Member portal', { struck: true, descoped: true, descopedWith: '1.3' }), cap('1.3.1', 'Portal accounts', { descoped: true, descopedWith: '1.3' }),
  cap('2', 'Providers'), cap('2.1', 'Credentialing', { partlyStruck: true }), cap('10', 'Later'), cap('2.10', 'Tenth'), cap('2.2', 'Second'),
];

describe('filters as a query string', () => {
  it('always sends the page and size, and leaves blank parts out', () => {
    expect(rowsQueryString(EMPTY_QUERY)).toBe(`offset=0&limit=${PAGE_SIZE}`);
    expect(PAGE_SIZE).toBe(100);
    const q = rowsQueryString({ capability: '2.1', solution: 'unknown', filter: 'undecided', q: '  claim & fee ', offset: 200 });
    const p = new URLSearchParams(q);
    expect(Object.fromEntries(p)).toEqual({ offset: '200', limit: '100', capability: '2.1', solution: 'unknown', filter: 'undecided', q: 'claim & fee' });
  });
  it('a changed filter goes back to the first page; the filter key ignores the page and case of the words', () => {
    const q = { ...EMPTY_QUERY, offset: 300 };
    expect(withFilter(q, { solution: 'dev' })).toEqual({ ...EMPTY_QUERY, solution: 'dev', offset: 0 });
    expect(filterKey({ ...EMPTY_QUERY, q: 'Claim', offset: 100 })).toBe(filterKey({ ...EMPTY_QUERY, q: ' claim ', offset: 0 }));
    expect(hasFilters(EMPTY_QUERY)).toBe(false);
    expect(hasFilters({ ...EMPTY_QUERY, q: '   ' })).toBe(false);
    expect(hasFilters({ ...EMPTY_QUERY, capability: '1' })).toBe(true);
  });
  it('pages in words and the moves', () => {
    expect(pageLabel(100, 100, 5000)).toBe('Rows 101 to 200 of 5,000');
    expect(pageLabel(0, 0, 0)).toBe('No rows match.');
    expect(pageMoves(0, 62)).toEqual({ prev: null, next: null, page: 1, pages: 1 });
    expect(pageMoves(100, 5000)).toEqual({ prev: 0, next: 200, page: 2, pages: 50 });
    expect(pageMoves(4900, 5000)).toEqual({ prev: 4800, next: null, page: 50, pages: 50 });
  });
});

describe('Solution and flags in words', () => {
  it('shows the text as typed, never corrected, with a mark', () => {
    expect(solutionView('Dev')).toEqual({ text: 'Dev', state: 'canonical', mark: null });
    expect(solutionView(' dev')).toMatchObject({ text: ' dev', state: 'spelling', mark: 'Spelled another way' });
    expect(solutionView('Development')).toMatchObject({ text: 'Development', state: 'unknown', mark: 'Not one of the three' });
    expect(solutionView('')).toMatchObject({ text: 'Blank', state: 'blank' });
    expect(solutionView('Business  Process').state).toBe('spelling');
  });
  it('puts a row under the Solution filter the server uses', () => {
    expect(solutionFilterOf({ solutionText: '  ', solution: null })).toBe('blank');
    expect(solutionFilterOf({ solutionText: 'TBD', solution: null })).toBe('unknown');
    expect(solutionFilterOf({ solutionText: 'config', solution: 'config' })).toBe('config');
  });
  it('says every cell flag in words', () => {
    const s = cellFlagSentences(row('R-0001', { cellFlags: { hidden: true, controlChars: 2, cells: { requirement: ['formula'], capability: ['merged', 'struck'] } } }));
    expect(s).toEqual([
      'The row is hidden in the sheet. It was read like any other row.',
      '2 control characters were removed from this row\'s cells (Word and Excel cannot hold them).',
      'Capability: part of a merged cell (read as blank on this row), struck through.',
      'Final Requirement: a formula in the sheet (its last result was read).',
    ]);
    expect(cellFlagSentences(row('R-0002'))).toEqual([]);
  });
  it('flags rows for the table in words, a decision first', () => {
    const ctx = { descopedWith: (n: string | null | undefined) => (n?.startsWith('1.3') ? '1.3' : undefined), onMap: (n: string | null | undefined) => !!n && CAPS.some((c) => c.number === n) };
    expect(rowFlagWords(row('R-1', { capabilityNo: '1.3.1' }), ctx)).toEqual(['Under a descoped capability, needs a decision']);
    expect(rowFlagWords(row('R-2', { capabilityNo: '1.3.1', excluded: true }), ctx)).toEqual(['Left out of Jira']);
    expect(rowFlagWords(row('R-3', { capabilityNo: '1.3.1', capabilityOverride: '2.1' }), ctx)).toEqual(['Moved to 2.1']);
    expect(rowFlagWords(row('R-4', { capabilityNo: '9.9', trimmed: { lineEndings: 1, controlChars: 0, leading: 0, trailing: 0 }, cellFlags: { hidden: true } }), ctx))
      .toEqual(['No capability on the map', 'Trimmed', 'Hidden row']);
  });
  it('shows a struck-through requirement and a capability typed as a number (findings 2 and 5)', () => {
    const ctx = { descopedWith: () => undefined, onMap: () => true };
    expect(rowFlagWords(row('R-1', { capabilityNo: '2.1', cellFlags: { cells: { requirement: ['struck'] } } }), ctx)).toEqual(['Requirement struck through']);
    expect(rowFlagWords(row('R-2', { capabilityNo: '2.1', cellFlags: { cells: { requirement: ['partly-struck'] } } }), ctx)).toEqual(['Requirement partly struck through']);
    expect(rowFlagWords(row('R-3', { capabilityNo: '2.1', excluded: true, cellFlags: { cells: { requirement: ['struck'] } } }), ctx)).toEqual(['Left out of Jira']);
    expect(rowFlagWords(row('R-4', { capabilityNo: '2.1', cellFlags: { capabilityAsNumber: 'blueprint' } }), ctx)).toEqual(['Capability typed as a number']);
    const s = cellFlagSentences(row('R-5', { cellFlags: { cells: { requirement: ['struck'] }, capabilityAsNumber: 'capability' } }));
    expect(s).toContain('Final Requirement: struck through.');
    expect(s.some((x) => /^The requirement is struck through in the register\. Leave it out of Jira/.test(x))).toBe(true);
    expect(s).toContain('Capability is typed as a number, so a capability such as 1.10 may have been read as 1.1. Format the column as text in the register and upload it again.');
  });
  it('words a decision, keeping the reason as typed', () => {
    expect(decisionWords(row('R-1'))).toBeNull();
    expect(decisionWords(row('R-1', { excluded: true }))).toBe('Left out of Jira. No reason given.');
    expect(decisionWords(row('R-1', { excluded: true, excludedReason: 'Portal stays on the old system' }))).toBe('Left out of Jira. Reason: Portal stays on the old system');
    expect(decisionWords(row('R-1', { capabilityOverride: '2.2' }))).toBe('Moved to capability 2.2.');
  });
});

describe('the capability tree', () => {
  it('builds the tree in number order, 2.2 before 2.10 and 10 last', () => {
    const roots = buildTree(CAPS);
    expect(roots.map((n) => n.cap.number)).toEqual(['1', '2', '10']);
    expect(roots[1].children.map((n) => n.cap.number)).toEqual(['2.1', '2.2', '2.10']);
    expect(roots[0].children[1].children[0].depth).toBe(3);
  });
  it('never loses a node whose parent is not on the map', () => {
    const roots = buildTree([cap('3.1.2', 'Orphan leaf'), cap('3', 'Claims'), cap('4.1', 'No level 1')]);
    expect(roots.map((n) => n.cap.number)).toEqual(['3', '4.1']);
    expect(roots[0].children.map((n) => [n.cap.number, n.depth])).toEqual([['3.1.2', 2]]);
    const all: string[] = [];
    const walk = (l: ReturnType<typeof buildTree>) => l.forEach((n) => { all.push(n.cap.number); walk(n.children); });
    walk(roots);
    expect(all.sort()).toEqual(['3', '3.1.2', '4.1']);
  });
  it('shows the children of expanded nodes only, with their place among siblings', () => {
    const roots = buildTree(CAPS);
    const start = initialExpanded(roots);
    expect([...start]).toEqual(['1', '2']);
    const items = visibleItems(roots, start);
    expect(items.map((x) => x.node.cap.number)).toEqual(['1', '1.1', '1.3', '2', '2.1', '2.2', '2.10', '10']);
    expect(items.find((x) => x.node.cap.number === '2.2')).toMatchObject({ parent: '2', pos: 2, size: 3 });
    expect(ancestorsToExpand(roots, '1.3.1')).toEqual(['1', '1.3']);
  });
  it('moves with the arrow keys like a tree', () => {
    const roots = buildTree(CAPS);
    const exp = new Set(['1', '2']);
    const items = visibleItems(roots, exp);
    expect(treeKey(items, '1', 'ArrowDown', exp)).toEqual({ kind: 'focus', number: '1.1' });
    expect(treeKey(items, '1.1', 'ArrowUp', exp)).toEqual({ kind: 'focus', number: '1' });
    expect(treeKey(items, '1.1', 'ArrowRight', exp)).toEqual({ kind: 'expand', number: '1.1' });
    expect(treeKey(items, '1', 'ArrowRight', exp)).toEqual({ kind: 'focus', number: '1.1' });
    expect(treeKey(items, '1', 'ArrowLeft', exp)).toEqual({ kind: 'collapse', number: '1' });
    expect(treeKey(items, '1.3', 'ArrowLeft', exp)).toEqual({ kind: 'focus', number: '1' });
    expect(treeKey(items, '2.2', 'ArrowRight', exp)).toEqual({ kind: 'none' });
    expect(treeKey(items, '2.2', 'Home', exp)).toEqual({ kind: 'focus', number: '1' });
    expect(treeKey(items, '1', 'End', exp)).toEqual({ kind: 'focus', number: '10' });
    expect(treeKey(items, '10', 'ArrowDown', exp)).toEqual({ kind: 'none' });
    expect(treeKey(items, '2.1', 'Enter', exp)).toEqual({ kind: 'select', number: '2.1' });
    expect(treeKey(items, '2.1', ' ', exp)).toEqual({ kind: 'select', number: '2.1' });
    expect(treeKey(items, 'gone', 'ArrowDown', exp)).toEqual({ kind: 'focus', number: '1' });
  });
  it('says how a capability stands in words', () => {
    expect(capabilityStatus(CAPS[3])).toBe('Descoped');
    expect(capabilityStatus(CAPS[4])).toBe('Descoped with 1.3');
    expect(capabilityStatus(CAPS[6])).toBe('Partly struck');
    expect(capabilityStatus(CAPS[0])).toBeNull();
    expect(treeItemLabel({ ...CAPS[4], rowsBelow: 2 })).toBe('1.3.1 Portal accounts, 2 rows, descoped with 1.3');
    expect(treeItemLabel({ ...CAPS[1], rowsBelow: 1 })).toBe('1.1 Enrollment, 1 row');
  });
  it('offers only in-scope capabilities to move to', () => {
    expect(moveTargets(CAPS).map((c) => c.number)).toEqual(['1', '1.1', '1.1.1', '2', '2.1', '2.2', '2.10', '10']);
  });
});

describe('selection', () => {
  const page = ['R-0001', 'R-0002', 'R-0003'];
  it('toggles, ticks a page and keeps rows of other pages', () => {
    let sel = toggleId(new Set(), 'R-0002');
    expect(pageTick(sel, page)).toBe('some');
    sel = setPage(sel, page, true);
    expect(pageTick(sel, page)).toBe('all');
    sel = toggleId(sel, 'R-0900');
    expect(selectionWords(sel, page)).toBe('4 rows selected, 1 of them on other pages.');
    sel = setPage(sel, page, false);
    expect([...sel]).toEqual(['R-0900']);
    expect(pageTick(sel, page)).toBe('none');
    expect(selectionWords(new Set(), page)).toBe('No rows selected.');
    expect(selectionWords(new Set(['R-0001']), page)).toBe('1 row selected.');
    expect(pageTick(new Set(['x']), [])).toBe('none');
  });
});

describe('the column mapping', () => {
  const mapping = {
    registerSheet: 'Register', capabilitySheet: 'Blueprint', flowSheet: null, headerRow: 3,
    columns: { capability: 1, requirement: 4, solution: 5 }, headerTexts: { capability: 'Capability' }, capabilityNumberColumn: 1,
  };
  it('sends only the keys PUT /mapping takes', () => {
    expect(mappingBody(mapping)).toEqual({ registerSheet: 'Register', capabilitySheet: 'Blueprint', flowSheet: null, headerRow: 3, columns: { capability: 1, requirement: 4, solution: 5 }, capabilityNumberColumn: 1 });
    expect(Object.keys(mappingBody({ ...mapping, capabilityNumberColumn: null, capabilitySheet: '' }))).toEqual(['registerSheet', 'capabilitySheet', 'flowSheet', 'headerRow', 'columns']);
  });
  it('one column holds one field: a field taking a column takes it from the other', () => {
    expect(withColumn(mapping.columns, 'notes', 5)).toEqual({ columns: { capability: 1, requirement: 4, notes: 5 }, moved: 'solution' });
    expect(withColumn(mapping.columns, 'solution', null)).toEqual({ columns: { capability: 1, requirement: 4 }, moved: null });
    expect(withColumn(mapping.columns, 'requirement', 7)).toEqual({ columns: { capability: 1, solution: 5, requirement: 7 }, moved: null });
  });
  it('finds columns from header names only, the first one when a header repeats', () => {
    expect(columnsFromHeaders([
      { column: 3, text: 'Final Requirement' }, { column: 1, text: 'Capability' }, { column: 6, text: 'Final requirement' },
      { column: 8, text: 'Comments' }, { column: 9, text: 'SOLUTION' },
    ])).toEqual({ capability: 1, requirement: 3, solution: 9 });
    expect(columnsFromHeaders([{ column: 1, text: 'Dev' }])).toEqual({});
  });
  it('marks a column as found by Forge only on the detected sheet and header row', () => {
    const p = { detected: { ...mapping }, mapping: { ...mapping } };
    expect(isDetectedChoice(p, 'requirement')).toBe(true);
    expect(isDetectedChoice(p, 'notes')).toBe(true);
    expect(isDetectedChoice({ ...p, mapping: { ...mapping, columns: { ...mapping.columns, requirement: 6 } } }, 'requirement')).toBe(false);
    expect(isDetectedChoice({ ...p, mapping: { ...mapping, headerRow: 4 } }, 'capability')).toBe(false);
  });
  it('says why import is off: role first, then the requirement column, then no rows', () => {
    const counts = { rowsRead: 62, blankSkipped: 1, hidden: 0, capabilities: 30, descoped: 4, partlyStruck: 1, flows: 8 };
    const ready = { ready: true, mapping, counts };
    expect(importBlockReason(ready)).toBeUndefined();
    expect(importBlockReason(ready, 'Your role is viewer.')).toBe('Your role is viewer.');
    expect(importBlockReason({ ...ready, ready: false, mapping: { ...mapping, columns: { capability: 1 } } })).toMatch(/^Choose the column that holds Final Requirement first/);
    expect(importBlockReason({ ...ready, ready: false, counts: { ...counts, rowsRead: 0 } })).toMatch(/^No rows were found under the header row/);
    expect(importBlockReason(null)).toBe('The upload is still being read.');
    expect(importLabel({ counts, replacement: null })).toBe('Import 62 rows');
    expect(importLabel({ counts: { ...counts, rowsRead: 1 }, replacement: null })).toBe('Import 1 row');
    expect(importLabel({ counts, replacement: { stay: 1, added: 0, gone: 0, goneIds: [], featuresLosingRows: [] } })).toBe('Replace the register');
  });
});

describe('deep links and the offline filter', () => {
  it('links a row and reads the id back from the address', () => {
    expect(rowHref('DENT', 'R-0007')).toBe('#/p/DENT/register/rows/R-0007');
    expect(rowIdFromRoute('R-0007')).toBe('R-0007');
    expect(rowIdFromRoute('R-12345')).toBe('R-12345');
    expect(rowIdFromRoute('<script>')).toBeNull();
    expect(rowIdFromRoute(undefined)).toBeNull();
  });
  it('filters like the server: capability and below, Solution, decisions, words', () => {
    const rows = [
      row('R-0001', { capabilityNo: '1.1.1' }),
      row('R-0002', { capabilityNo: '1.3.1', solutionText: 'Development', solution: null }),
      row('R-0003', { capabilityNo: '1.3.1', excluded: true }),
      row('R-0004', { capabilityNo: '1.3.1', capabilityOverride: '2.1', notes: 'Moved after the workshop' }),
      row('R-0005', { capabilityNo: null }),
    ];
    const ids = (q: Partial<typeof EMPTY_QUERY>) => filterRowsLocal(rows, CAPS, { ...EMPTY_QUERY, ...q }).map((r) => r.id);
    expect(ids({ capability: '1' })).toEqual(['R-0001', 'R-0002', 'R-0003']);
    expect(ids({ capability: '2.1' })).toEqual(['R-0004']);
    expect(ids({ solution: 'unknown' })).toEqual(['R-0002']);
    expect(ids({ filter: 'descoped' })).toEqual(['R-0002', 'R-0003', 'R-0004']);
    expect(ids({ filter: 'undecided' })).toEqual(['R-0002']);
    expect(ids({ filter: 'excluded' })).toEqual(['R-0003']);
    expect(ids({ filter: 'no-capability' })).toEqual(['R-0005']);
    expect(ids({ q: 'WORKSHOP' })).toEqual(['R-0004']);
  });
});

describe('what a replacement does beyond rows (the card and the confirm dialog)', () => {
  const wb = { changesSheet: true, registerIdColumn: true, keysRecorded: 3, keysNotReplaced: 1, keysRefused: 2, problem: null };
  it('a write-back copy: keys read, refused and not replaced, and where the rest go', () => {
    const l = replacementExtraLines({ dismissalsLapsing: 0, rowsWithLapsingDismissals: 0, writeback: wb });
    expect(l.map((x) => x.key)).toEqual(['writeback', 'keys']);
    expect(l[1].text).toBe('Jira keys: 3 keys read from the file will be recorded, each joined by its Register ID and checked against the sheet, the row number and the requirement text. 2 lines are refused (a key that is not a Jira key, a formula, a row that moved or whose text changed, a repeat); 1 key differs from a key already recorded and is not replaced here. Record Jira keys on Set up is the way for the rest: it lists each one with its reason.');
    expect(replacementExtraLines({ writeback: { ...wb, keysNotReplaced: 0, keysRefused: 0, keysRecorded: 1 } })[1].text).toBe('Jira keys: 1 key read from the file will be recorded, each joined by its Register ID and checked against the sheet, the row number and the requirement text.');
    expect(replacementExtraLines({ writeback: { ...wb, registerIdColumn: false, keysRecorded: 0 } })[1].text).toContain('no Register ID column to join them by. Use Record Jira keys on Set up');
    expect(replacementExtraLines({ writeback: { ...wb, problem: 'No Jira key column.' } })[1].text).toBe('Jira keys: none are read from this file. No Jira key column. Use Record Jira keys on Set up for them.');
  });
  it('dismissed warnings that come back, why, and that the acknowledgement is asked for again', () => {
    const l = replacementExtraLines({ dismissalsLapsing: 2, rowsWithLapsingDismissals: 1, writeback: wb });
    expect(l[2]).toEqual({ key: 'lapsing', text: '2 dismissed warnings on 1 row will come back on Check, because a cell of each of those rows differs in this copy (in a write-back copy, the Feature and Solution cells Forge wrote), and a dismissal holds only while its rows\' cells stay the same. The acknowledgement of the warnings will be asked for again.' });
    expect(replacementExtraLines({ dismissalsLapsing: 1, rowsWithLapsingDismissals: 1, writeback: null })).toEqual([{ key: 'lapsing', text: expect.stringContaining('differs in this copy or the row is gone') }]);
    expect(replacementExtraLines({})).toEqual([]);
  });
  it('the server\'s sentences about these are told apart, so the list at the top does not say them twice', () => {
    expect(isReplacementSentence('This file is a copy of the register that Document Forge wrote back (it has the Register ID column).')).toBe(true);
    expect(isReplacementSentence('Its Jira key column is read the way Record Jira keys reads it: 0 keys will be recorded.')).toBe(true);
    expect(isReplacementSentence('2 dismissed warnings on 2 rows will open again after the replacement, because ...')).toBe(true);
    expect(isReplacementSentence('Capability numbers are typed as numbers, so 1.10 and 1.1 ...')).toBe(false);
  });
});
