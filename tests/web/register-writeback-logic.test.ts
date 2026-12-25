// Pure helpers behind Register > Set up > write-back: who may record keys, the file check before upload, the words for
// the download, the preview, refusals and results, and the replace ticks. Also that the screen's refusal codes and join
// words cover the server's.
import { describe, expect, it } from 'vitest';
import { REFUSAL_TEXT, JOIN_LABEL } from '../../server/src/reqregister/keyload.ts';
import {
  JOIN_WORDS, allShown, canRecordKeys, confirmText, keyFileProblem, previewText, recordWhyNot, refusalGroups, refusalLine, resultText,
  columnWhys, targetRef, targetWords, toggleTick, writesText, type KeyPlan, type Refusal, type RefusalCode,
} from '../../web/src/screens/register/writeback-logic.ts';

const plan = (o: Partial<KeyPlan> = {}): KeyPlan => ({
  source: 'jira-csv', sheet: '', keyColumn: 'Issue key', joins: { registerId: null, description: null, summary: null, issueType: null },
  lines: 10, blank: 0, otherIssues: 0, repeated: 0, writes: [], replaces: [], unchanged: 0, refused: [],
  counts: { writes: 0, replaces: 0, refused: 0, rows: 0, features: 0 }, planHash: 'x', cut: { writes: false, replaces: false, refused: false }, ...o,
});
const refusal = (line: number, code: RefusalCode, extra: Partial<Refusal> = {}): Refusal => ({ line, key: 'VCDP-1', target: null, code, reason: REFUSAL_TEXT[code], ...extra });

describe('who may record keys', () => {
  it('an author or admin; a viewer or reviewer is told why and that the download still works', () => {
    expect(canRecordKeys('author')).toBe(true);
    expect(canRecordKeys('admin')).toBe(true);
    expect(canRecordKeys('reviewer')).toBe(false);
    expect(recordWhyNot('admin')).toBeUndefined();
    expect(recordWhyNot('viewer')).toBe('Your role is viewer. Only an author or an admin can record Jira keys. You can still download the workbook.');
    expect(recordWhyNot(undefined)).toContain('unknown');
  });
});

describe('the file check before upload', () => {
  it('empty, too large, .xls and other types are refused in words; .xlsx and .csv pass', () => {
    expect(keyFileProblem({ name: 'a.csv', size: 0 })).toBe('a.csv is empty.');
    expect(keyFileProblem({ name: 'a.xlsx', size: 20 * 1024 * 1024 + 1 })).toContain('larger than 20 MB');
    expect(keyFileProblem({ name: 'a.xls', size: 10 })).toContain('older Excel file');
    expect(keyFileProblem({ name: 'a.pdf', size: 10 })).toContain('not an Excel workbook (.xlsx) or a CSV file');
    expect(keyFileProblem({ name: 'Jira.CSV', size: 10 })).toBeUndefined();
    expect(keyFileProblem({ name: 'w.xlsx', size: 10 })).toBeUndefined();
  });
});

describe('words', () => {
  it('what the download writes, only the kinds that write something', () => {
    const cols = { solution: { col: 5, letter: 'E', header: 'Solution', added: false }, feature: { col: 8, letter: 'H', header: 'Feature', added: false }, jiraKey: { col: 11, letter: 'K', header: 'Jira key', added: true }, registerId: { col: 12, letter: 'L', header: 'Register ID', added: true } };
    expect(writesText({ solution: 0, feature: 2, jiraKey: 0, registerId: 62, headers: 2, skipped: 0 }, cols)).toEqual([
      '2 Feature cells (column H), as "F-id name".',
      'Register ID on 62 rows (column L, added).',
      'A Jira key column (K, added), empty for now: type the keys there and record them below.',
    ]);
    expect(writesText({ solution: 1, feature: 0, jiraKey: 3, registerId: 1, headers: 0, skipped: 0 }, { ...cols, registerId: { ...cols.registerId, added: false } })).toEqual([
      '1 Solution cell (column E), where someone set or normalised the Solution in Document Forge.',
      'Register ID on 1 row (column L).',
      'Jira key on 3 rows (column K, added).',
    ]);
  });

  it('a column the team owns: Forge\'s own heading is named, and each column says why it was chosen', () => {
    const why = 'The sheet has its own column headed "Register ID" (column K) with other values, so it is left as it is and Document Forge adds its own column "Forge Register ID". Added after the last used column of the sheet.';
    const cols = {
      solution: null, feature: null,
      jiraKey: { col: 12, letter: 'L', header: 'Jira key', added: true, why: 'Added after the last used column of the sheet.' },
      registerId: { col: 13, letter: 'M', header: 'Forge Register ID', added: true, why },
    };
    expect(writesText({ solution: 0, feature: 0, jiraKey: 0, registerId: 62, headers: 2, skipped: 0 }, cols)).toEqual([
      'Register ID on 62 rows (column M, headed "Forge Register ID", added).',
      'A Jira key column (L, added), empty for now: type the keys there and record them below.',
    ]);
    expect(columnWhys(cols)).toEqual([
      'Jira key, column L ("Jira key"): Added after the last used column of the sheet.',
      `Register ID, column M ("Forge Register ID"): ${why}`,
    ]);
  });

  it('the preview, confirm and result sentences', () => {
    const p = plan({ lines: 1200, unchanged: 1, counts: { writes: 1000, replaces: 2, refused: 3, rows: 1000, features: 0 } });
    expect(previewText(p, 'a Jira export (CSV)')).toBe('Read a Jira export (CSV): 1,200 lines. 1,000 keys to record. 2 keys would replace a different one and need a tick. 1 key already recorded. 3 lines refused, each with its reason below. Nothing has been recorded yet.');
    expect(previewText(plan(), 'x')).toContain('No new key to record.');
    expect(confirmText(p, 0)).toBe('Record 1,000 keys.');
    expect(confirmText(p, 1)).toBe('Record 1,001 keys (1 replacement ticked).');
    expect(confirmText(plan(), 0)).toBe('Nothing to record: no new key, and no replacement ticked.');
    expect(resultText({ recorded: { rows: 2, features: 1, replaced: 1 }, notReplaced: 1, refused: 1, unchanged: 0, rev: 3 }))
      .toBe('Recorded: 2 rows and 1 feature got a key (1 key replaced). 1 key not ticked, left as it was. 1 line refused, nothing recorded for it. The file was not kept.');
  });

  it('refusals are grouped by reason, largest first, each line in words', () => {
    const r = [refusal(3, 'no-match'), refusal(4, 'key-pattern', { key: 'vcdp-1' }), refusal(5, 'no-match'), refusal(9, 'moved', { target: { kind: 'row', id: 'R-0004' }, detail: 'The register has R-0004 on row 7.' })];
    const g = refusalGroups(r);
    expect(g.map((x) => [x.code, x.items.length])).toEqual([['no-match', 2], ['key-pattern', 1], ['moved', 1]]);
    expect(g[0].reason).toBe(REFUSAL_TEXT['no-match']);
    expect(refusalLine(r[3], 'writeback')).toBe('Row 9 (VCDP-1), R-0004: The register has R-0004 on row 7.');
    expect(refusalLine(r[1], 'jira-csv')).toBe('Line 4 (vcdp-1)');
    expect(targetWords({ kind: 'feature', id: 'F-2.1-01' })).toBe('feature F-2.1-01');
  });

  it('the screen covers every refusal code and join the server gives', () => {
    for (const k of Object.keys(JOIN_LABEL)) expect(JOIN_WORDS).toHaveProperty(k);
    expect(JOIN_WORDS).toHaveProperty('writeback');
    // the four codes of a line joined by an ID that does not agree with this register are mirrored too
    const mirrored: RefusalCode[] = ['key-pattern', 'key-formula', 'no-match', 'several-matches', 'unknown-id', 'row-gone', 'row-excluded', 'moved', 'text-changed',
      'two-keys-one-target', 'key-two-targets', 'key-held-elsewhere', 'not-this-register', 'summary-differs', 'label-missing', 'description-differs'];
    expect(Object.keys(REFUSAL_TEXT).sort()).toEqual([...mirrored].sort());
    for (const t of Object.values(REFUSAL_TEXT)) expect(t).not.toMatch(/\u2014/);
  });
});

describe('replace ticks', () => {
  it('one at a time, or all shown', () => {
    const p = plan({ replaces: [{ kind: 'row', id: 'R-0001', key: 'A-2', from: 'A-1', line: 2, joinedBy: 'register-id' }, { kind: 'feature', id: 'F-1-01', key: 'A-9', from: 'A-8', line: 3, joinedBy: 'summary' }] });
    expect([...allShown(p)]).toEqual(['row:R-0001', 'feature:F-1-01']);
    let t = toggleTick(new Set(), targetRef(p.replaces[0]), true);
    expect([...t]).toEqual(['row:R-0001']);
    t = toggleTick(t, 'row:R-0001', false);
    expect(t.size).toBe(0);
  });
});
