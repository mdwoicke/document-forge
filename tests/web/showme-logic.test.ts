// "Show me on the page": which items an answer points at, where they are drawn, and what the bar says.
import { describe, expect, it } from 'vitest';
import type { AskAnswer, AskRef } from '../../shared/ask.ts';
import { aboutWords, itemsOf, notShown, placeAt, placesOf, questionsAbout, short, showing, type SpotItem } from '../../web/src/showme/logic.ts';

const answer = (blocks: AskAnswer['blocks'], refs: AskRef[] = []) => ({ blocks, refs });
const of = (...l: string[]): SpotItem[] => itemsOf(answer([], l.map((s) => { const [id, kind] = s.split(' '); return { id, kind: kind as AskRef['kind'], title: `T ${id}` }; })));

describe('the items an answer points at', () => {
  it('come from lists, id columns, chart marks, numbers and refs, once each', () => {
    const a = answer([
      { type: 'text', md: 'REQ-900 is only mentioned.' },
      { type: 'items', items: [{ id: 'REQ-001', kind: 'requirement', title: 'One' }] },
      { type: 'table', columns: [{ key: 'id', label: 'Id', ids: true }, { key: 't', label: 'Tests', ids: true }, { key: 'w', label: 'Words' }], rows: [{ id: 'REQ-001', t: 'TC-0001, TC-0002', w: 'REQ-777' }, { id: null, t: 'none', w: '' }] },
      { type: 'bars', title: 'b', data: [{ label: 'x', value: 1, ref: 'STO-003' }, { label: 'y', value: 1, ref: '/p/HEFI/tests' }] },
      { type: 'stats', items: [{ label: 'x', value: '1', ref: 'Q-07' }, { label: 'y', value: '2' }] },
    ], [{ id: 'TC-0001', kind: 'test', title: 'Titled' }, { id: 'RSK-002', kind: 'risk', title: 'Risk' }, { id: 'S', kind: 'screen', title: 'Tests', route: '/p/HEFI/tests' }, { id: 'd1', kind: 'doc', title: 'BRD' }, { id: 'd1:4', kind: 'sentence', title: 'x' }]);
    expect(itemsOf(a).map((i) => `${i.id} ${i.kind}`)).toEqual(['REQ-001 requirement', 'TC-0001 test', 'TC-0002 test', 'STO-003 backlog', 'Q-07 question', 'RSK-002 risk']);
    expect(itemsOf(a)[1].title).toBe('Titled');
  });
  it('are none for an answer with only words and screens', () => {
    expect(itemsOf(answer([{ type: 'text', md: 'REQ-001' }], [{ id: 'x', kind: 'screen', title: 'Plan' }]))).toEqual([]);
  });
});

describe('where they are', () => {
  it('the screen with the most items comes first, then its fullest tab', () => {
    const p = placesOf(of('REQ-1 requirement', 'REQ-2 requirement', 'CMP-1 component', 'RSK-1 risk', 'RSK-2 risk', 'TC-1 test'));
    expect(p.map((x) => `${x.id} ${x.ids.length}`)).toEqual(['design/risks 2', 'design/components 1', 'understand 2', 'tests 1']);
    expect(p[0]).toMatchObject({ screen: 'design', query: 'tab=risks', label: 'Design, risks' });
    expect(p[3]).toMatchObject({ tab: ['tc', 'cases'], label: 'Test cases' });
  });
  it('a tie goes to what the answer named first', () => {
    expect(placesOf(of('TC-1 test', 'REQ-1 requirement'))[0].id).toBe('tests');
  });
  it('a flow, a defect and a document section have their own addresses', () => {
    expect(placesOf(of('FLW-02 flow'))[0].query).toBe('tab=flows&flow=FLW-02');
    expect(placesOf(of('DEF-1 defect'))[0]).toMatchObject({ screen: 'progress', tab: ['prog', 'failures'] });
    expect(placesOf(of('SEC-tech-spec-01 section'))[0]).toMatchObject({ screen: 'documents/tech-spec', label: 'Documents, tech spec' });
  });
  it('knows which of them an address shows', () => {
    const p = placesOf(of('REQ-1 requirement', 'CMP-1 component', 'CAP-1 capability'));
    expect(placeAt(p, 'HEFI', '/p/HEFI/understand', '')?.id).toBe('understand');
    expect(placeAt(p, 'HEFI', '/p/HEFI/design', '')?.id).toBe('design/capabilities');
    expect(placeAt(p, 'HEFI', '/p/HEFI/design', '?tab=components')?.id).toBe('design/components');
    expect(placeAt(p, 'HEFI', '/p/HEFI/plan', '')).toBeUndefined();
    expect(placeAt(p, 'HEFI', '/p/OTHER/understand', '')).toBeUndefined();
  });
});

describe('the words', () => {
  it('say how many are lit, honestly', () => {
    expect(showing(8, 12, true)).toBe('Showing 8 of 12 items from your answer');
    expect(showing(12, 12, true)).toBe('Showing all 12 items from your answer');
    expect(showing(1, 1, true)).toBe('Showing the item from your answer');
    expect(showing(0, 3, false)).toBe('Looking for the 3 items from your answer');
    expect(showing(0, 3, true)).toBe('None of the 3 items from your answer is on this screen');
    expect(showing(0, 1, true)).toBe('The item from your answer is not on this screen');
    expect([notShown(1), notShown(3)]).toEqual(['1 is not shown on this screen right now', '3 are not shown on this screen right now']);
  });
  it('cuts on a word and stays within the limit', () => {
    expect(short('one  two\nthree', 40)).toBe('one two three');
    expect(short('one two three four', 13)).toBe('one two...');
    expect(short('x'.repeat(900), 600).length).toBeLessThanOrEqual(600);
  });
  it('names what a question was about', () => {
    expect([aboutWords({ ids: ['REQ-001'] }), aboutWords({ text: 'a file' })]).toEqual(['REQ-001', '"a file"']);
  });
  it('offers three questions that fit the item', () => {
    expect(questionsAbout('requirement')).toEqual(['Where did this come from?', 'What depends on this?', 'Is this tested?']);
    expect(questionsAbout('test')[2]).toBe('What was the last result of this?');
  });
});
