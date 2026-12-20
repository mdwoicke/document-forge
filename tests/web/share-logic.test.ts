// Pure helpers behind the Share screen: wording edits on a pack, locked cells, reply-by dates and review defaults.
import { describe, expect, it } from 'vitest';
import type { PackModel, ReplyRow } from '../../shared/share.ts';
import { applyEdits, lockReason, tickedByDefault, tidyEdits, workingDaysFrom } from '../../web/src/screens/share/logic.ts';

const model = (): PackModel => ({
  type: 'share-pack', title: 'Questions', blocks: [
    { id: 'share-pack:p:intro', t: 'p', text: 'Generated intro.' },
    { id: 'share-pack:table:questions', t: 'table', columns: ['Ref', 'Blocking', 'Question', 'Now', 'Your answer'], reply: { refColumn: 0, answerColumns: [4] },
      rows: [{ cells: ['Q-02', 'Yes', 'Hold or reject?', 'REQ-011', ''] }, { cells: ['Q-08', 'No', 'Holiday?', 'REQ-057', ''] }] },
  ],
  pack: { ref: 'X-PK-NEW', kind: 'questions', title: 'Questions', projectName: 'P', preparedFor: 'Ops', date: '2026-12-15', ask: 'Please answer.', howToReply: ['One', 'Two'] },
} as unknown as PackModel);

describe('share pack edits', () => {
  it('applies header, paragraph and cell edits, and ignores locked cells', () => {
    const m = applyEdits(model(), {
      header: { ask: 'Reworded ask.', title: '  ' },
      blocks: { 'share-pack:p:intro': 'New intro.' },
      cells: { 'share-pack:table:questions:Q-08:2': 'Reworded question.', 'share-pack:table:questions:Q-02:0': 'Q-99', 'share-pack:table:questions:Q-02:4': 'typed answer' },
    });
    expect(m.pack.ask).toBe('Reworded ask.');
    expect(m.pack.title).toBe('Questions'); // a blank title keeps the generated one
    expect((m.blocks[0] as { text: string }).text).toBe('New intro.');
    const rows = (m.blocks[1] as { rows: { cells: string[] }[] }).rows;
    expect(rows[1].cells[2]).toBe('Reworded question.');
    expect(rows[0].cells[0]).toBe('Q-02');
    expect(rows[0].cells[4]).toBe('');
    // the input model is not changed
    expect((model().blocks[1] as { rows: { cells: string[] }[] }).rows[1].cells[2]).toBe('Holiday?');
  });
  it('names why a cell is locked', () => {
    const hint = { refColumn: 0, answerColumns: [5], choiceColumn: 4 };
    expect(lockReason(hint, 0)).toMatch(/Reference/);
    expect(lockReason(hint, 4)).toMatch(/Tick/);
    expect(lockReason(hint, 5)).toMatch(/Answer space/);
    expect(lockReason(hint, 2)).toBeUndefined();
  });
  it('drops empty edit sections', () => {
    expect(tidyEdits({ header: {}, blocks: {}, cells: {} })).toBeUndefined();
    expect(tidyEdits({ cells: { a: 'b' } })).toEqual({ cells: { a: 'b' } });
  });
});

describe('reply-by and review defaults', () => {
  it('counts working days, skipping the weekend', () => {
    expect(workingDaysFrom(new Date(2026, 11, 11), 5)).toBe('2026-12-18'); // Friday + 5 working days
    expect(workingDaysFrom(new Date(2026, 11, 14), 5)).toBe('2026-12-21'); // Monday
  });
  it('ticks only clean open rows that came back with something', () => {
    const row = (r: Partial<ReplyRow>): ReplyRow => ({ ref: 'Q-01', itemKind: 'question', prompt: 'p', state: 'open', reply: 'yes', ...r });
    expect(tickedByDefault(row({}))).toBe(true);
    expect(tickedByDefault(row({ reply: '' }))).toBe(false);
    expect(tickedByDefault(row({ warning: 'reworded' }))).toBe(false);
    expect(tickedByDefault(row({ state: 'already-settled' }))).toBe(false);
    expect(tickedByDefault(row({ appliedAt: '2026-12-14' }))).toBe(false);
    expect(tickedByDefault(row({ current: 'Assumed: 3 retries' }))).toBe(true);
    expect(tickedByDefault(row({ itemKind: 'assumption', reply: '', choice: 'Confirm' }))).toBe(true);
  });
});
