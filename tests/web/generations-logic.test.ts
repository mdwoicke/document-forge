// Pure helpers behind Compare generations on the Documents screen: the slider position and its keys, the counts line,
// the "Changes only" list, the plain text each Copy button gives, the toast wording and the question chips.
import { describe, expect, it } from 'vitest';
import type { GenerationsView, GenSection } from '../../shared/generations.ts';
import {
  START_CUT, TAG_CHIP, allChangesText, changesOnly, clampCut, copiedMessage, countsText, cutAfterKey, cutAtPointer, cutText, droppedText,
  matchedCount, questionChip, reqChangeText, sectionText,
} from '../../web/src/screens/documents/generations-logic.ts';

const sec = (id: string, tag: GenSection['tag'], extra: Partial<GenSection> = {}): GenSection => ({
  id, key: id, heading: `Heading ${id}`, order: 1, tag, current: [], next: [], nextText: [`Text of ${id}.`], reasons: [], openQuestions: [], edited: false, stale: false, ...extra,
});
const view = (): GenerationsView => ({
  template: { docId: 'd', name: 'Template.docx', versionId: 'v' },
  templateOnly: [{ key: '9', heading: 'Archiving', current: ['Kept for seven years.'] }],
  sections: [
    sec('S1', 'carried', { current: ['Old purpose.'] }),
    sec('S2', 'changed', { changeNote: 'The member id rule tightens.', current: ['Old rule.'], nextText: ['Fields', 'Field\tRule', 'Member ID\t11 digits', '- Reject the record'] }),
    sec('S3', 'new'),
  ],
  counts: { carried: 1, changed: 1, new: 1 },
});

describe('the slider position', () => {
  it('stays between 0 and 100 and starts half way', () => {
    expect(START_CUT).toBe(50);
    expect([clampCut(-4), clampCut(140), clampCut(33.4), clampCut(Number.NaN)]).toEqual([0, 100, 33, 50]);
  });
  it('moves with the arrow, page, home and end keys', () => {
    expect(cutAfterKey(50, 'ArrowLeft')).toBe(45);
    expect(cutAfterKey(50, 'ArrowRight')).toBe(55);
    expect(cutAfterKey(50, 'ArrowRight', true)).toBe(70);
    expect(cutAfterKey(2, 'ArrowDown')).toBe(0);
    expect(cutAfterKey(90, 'PageUp')).toBe(100);
    expect(cutAfterKey(40, 'Home')).toBe(0);
    expect(cutAfterKey(40, 'End')).toBe(100);
    expect(cutAfterKey(40, 'a')).toBeUndefined();
  });
  it('follows the pointer across the list', () => {
    expect(cutAtPointer(150, 100, 200)).toBe(25);
    expect(cutAtPointer(50, 100, 200)).toBe(0);
    expect(cutAtPointer(500, 100, 200)).toBe(100);
    expect(cutAtPointer(150, 100, 0)).toBe(50);
  });
  it('tells a screen reader what shows', () => {
    expect(cutText(0)).toBe('Showing only the next generation');
    expect(cutText(100)).toBe('Showing only the current generation');
    expect(cutText(30)).toBe('Current generation on the left 30%, next generation on the right 70%');
  });
});

describe('counts and chips', () => {
  it('says the counts in plain words, skipping zeros', () => {
    expect(countsText(view())).toBe('1 changed, 1 new and 1 carried');
    expect(countsText({ counts: { carried: 0, changed: 12, new: 1 } })).toBe('12 changed and 1 new');
    expect(countsText({ counts: { carried: 0, changed: 0, new: 13 } })).toBe('13 new');
    expect(countsText({ counts: { carried: 0, changed: 0, new: 0 } })).toBe('No sections drafted yet');
  });
  it('labels the tags', () => {
    expect(TAG_CHIP).toEqual({ carried: 'CARRIED', changed: 'CHANGED', new: 'NEW' });
  });
  it('shows the question on its chip with who it is for', () => {
    expect(questionChip({ id: 'Q-01', question: 'Which window applies?', blocking: true, addressedTo: 'Operations Lead' }))
      .toEqual({ label: 'Q-01 (blocking)', detail: 'Which window applies? For the Operations Lead.' });
    expect(questionChip({ id: 'Q-02', question: 'Which plans?', blocking: false, addressedTo: '' })).toEqual({ label: 'Q-02', detail: 'Which plans?' });
  });
  it('says how a requirement moved in the BRD', () => {
    expect(reqChangeText({ reqChange: 'added' })).toMatch(/^New/);
    expect(reqChangeText({ reqChange: 'unchanged' })).toBeUndefined();
    expect(reqChangeText({})).toBeUndefined();
  });
  it('counts sections that found their current text', () => {
    expect(matchedCount(view())).toBe(2);
  });
});

describe('changes only', () => {
  it('lists changed and new sections, then dropped template sections', () => {
    const c = changesOnly(view());
    expect(c.map((e) => [e.kind, e.heading])).toEqual([['section', 'Heading S2'], ['section', 'Heading S3'], ['dropped', 'Archiving']]);
    expect(c[0]).toMatchObject({ tag: 'changed', changeNote: 'The member id rule tightens.' });
    expect(c[2].text).toBe('Not carried into the next generation: Archiving');
    expect(droppedText('X')).toBe('Not carried into the next generation: X');
  });
  it('copies a section as its heading and plain paragraphs, tables tab-separated', () => {
    expect(sectionText(view().sections[1])).toBe('Heading S2\nFields\nField\tRule\nMember ID\t11 digits\n- Reject the record');
  });
  it('copies all changes with a blank line between them', () => {
    expect(allChangesText(changesOnly(view()))).toBe(
      'Heading S2\nFields\nField\tRule\nMember ID\t11 digits\n- Reject the record\n\nHeading S3\nText of S3.\n\nNot carried into the next generation: Archiving');
  });
  it('says what was copied', () => {
    expect(copiedMessage({ heading: 'Validation' })).toBe('Copied "Validation" as plain text, ready to paste into Word.');
    expect(copiedMessage({ count: 3 })).toBe('Copied all 3 changes as plain text, ready to paste into Word.');
    expect(copiedMessage({ count: 1 })).toMatch(/^Copied the one change/);
  });
});
