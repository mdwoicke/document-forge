// Pure helpers behind Register > Features (web/src/screens/register/features-logic.ts): the counts in words, paging,
// hiding proposals for a visit, the row picker, the words for size, wave, owner and sign-off, and merge choices.
import { describe, expect, it } from 'vitest';
import type { FeatureCounts, FeatureRowInfo } from '../../shared/reqregister-group.ts';
import type { FeatureProposal, RegisterFeature } from '../../shared/reqregister.ts';
import {
  candidateRows, capabilityText, commonNumber, countsSentence, filterFeatures, mergeChoices, ownerProblem, ownerWord, pageOf, pageText,
  parseWave, rowHref, rowLine, signoffSetText, signoffWord, sizeWord, visibleProposals, waveWord,
} from '../../web/src/screens/register/features-logic.ts';

const counts = (extra: Partial<FeatureCounts> = {}): FeatureCounts => ({ dev: 10, inFeature: 4, notInFeature: 6, notGroupable: 0, features: 2, linkedWithProblem: 0, ...extra });
const info = (id: string, capability: string | null, extra: Partial<FeatureRowInfo> = {}): FeatureRowInfo => ({
  id, sheet: 'Register', rowNo: 4, ord: Number(id.slice(2)), capability, text: `Text of ${id}`, more: false, featureId: null, problem: null, ...extra,
});
const feature = (id: string, anchor: string, rowIds: string[], extra: Partial<RegisterFeature> = {}): RegisterFeature => ({
  id, anchor, seq: 1, name: `Name ${id}`, size: '', wave: null, dayOne: null, ownerRole: '', signoff: 'not-sent', signoffSetByRole: null,
  signoffSetAt: null, jiraKey: '', createdAt: '', updatedAt: '', rev: 1, rowIds, ...extra,
});

describe('words', () => {
  it('the counts sentence', () => {
    expect(countsSentence(counts())).toBe('10 Dev rows in this register: 4 in a feature and 6 not in one.');
    expect(countsSentence(counts({ dev: 1, inFeature: 0, notInFeature: 1, notGroupable: 1 }))).toMatch(/^1 Dev row in this register: 0 in a feature and 1 not in one\. 1 of those rows has no capability in scope.*it cannot be grouped until it is moved/);
    expect(countsSentence(counts({ linkedWithProblem: 2 }))).toMatch(/2 rows in features are no longer a Dev row in scope/);
    expect(countsSentence(counts({ dev: 0, inFeature: 0, notInFeature: 0 }))).toMatch(/no Dev rows/);
  });
  it('size, wave, owner and sign-off say "not yet" instead of a blank or a zero', () => {
    expect(sizeWord('')).toBe('Not sized yet');
    expect(sizeWord('M')).toBe('M');
    expect(waveWord(null)).toBe('No wave yet');
    expect(waveWord(0)).toBe('Wave 0');
    expect(ownerWord('  ')).toBe('No owner yet');
    expect(signoffWord('changes-asked')).toBe('Changes asked');
  });
  it('who recorded the sign-off state, by role', () => {
    expect(signoffSetText({ signoffSetByRole: null, signoffSetAt: null })).toBe('No state has been recorded yet.');
    expect(signoffSetText({ signoffSetByRole: 'author', signoffSetAt: '2026-12-15T10:00:00.000Z' })).toBe('Recorded by an author on 15 Dec 2026.');
    expect(signoffSetText({ signoffSetByRole: 'reviewer', signoffSetAt: '2026-12-15T10:00:00.000Z' })).toMatch(/^Recorded by a reviewer/);
  });
  it('capabilities with their titles, row links and row lines', () => {
    expect(capabilityText('3.1.1', { '3.1.1': 'Electronic claim receipt' })).toBe('3.1.1 Electronic claim receipt');
    expect(capabilityText('9.9', {})).toBe('9.9');
    expect(capabilityText(null, {})).toBe('No capability');
    expect(rowHref('REG 1', 'R-0001')).toBe('#/p/REG%201/register/rows/R-0001');
    expect(rowLine({ text: 'abc', more: true })).toBe('abc...');
    expect(rowLine({ text: '', more: false })).toMatch(/blank/);
  });
});

describe('typed values', () => {
  it('a wave is a whole number or empty', () => {
    expect(parseWave('')).toEqual({ value: null });
    expect(parseWave(' 2 ')).toEqual({ value: 2 });
    expect(parseWave('1.5')).toHaveProperty('error');
    expect(parseWave('-1')).toHaveProperty('error');
    expect(parseWave('1000')).toHaveProperty('error');
  });
  it("an owner is a role or a team, never a person's name", () => {
    expect(ownerProblem('Claims product owner')).toBeUndefined();
    expect(ownerProblem('')).toBeUndefined();
    expect(ownerProblem('Marisol Okafor')).toMatch(/person's name/);
    expect(ownerProblem('x'.repeat(121))).toMatch(/at most 120/);
  });
});

describe('lists', () => {
  it('pages, and a page past the end shows the last one', () => {
    const list = Array.from({ length: 23 }, (_, i) => i);
    expect(pageOf(list, 0, 10)).toMatchObject({ items: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], page: 0, pages: 3, first: 1, last: 10, total: 23 });
    expect(pageOf(list, 9, 10)).toMatchObject({ page: 2, first: 21, last: 23 });
    expect(pageText(pageOf(list, 1, 10), 'grouping')).toBe('11 to 20 of 23 groupings, page 2 of 3.');
    expect(pageText(pageOf([1], 0, 10), 'row')).toBe('1 row.');
    expect(pageText(pageOf([], 0, 10), 'row')).toBe('No rows.');
  });
  it('"Not a feature" hides a proposal from the list for the visit', () => {
    const p = (key: string): FeatureProposal => ({ key, rule: 'capability', reason: '', anchor: '1.1', suggestedName: '', rowIds: [] });
    expect(visibleProposals([p('a'), p('b'), p('c')], new Set(['b'])).map((x) => x.key)).toEqual(['a', 'c']);
  });
  it('the picker offers free Dev rows at or under the anchor, by search, in sheet order', () => {
    const rows = {
      'R-0003': info('R-0003', '2.1.1', { text: 'Track licence expiry' }),
      'R-0001': info('R-0001', '2.1'),
      'R-0002': info('R-0002', '2.1.1', { featureId: 'F-2.1-01' }),
      'R-0004': info('R-0004', '2.2'),
      'R-0005': info('R-0005', null),
    };
    expect(candidateRows(rows, '2.1', '').map((r) => r.id)).toEqual(['R-0001', 'R-0003']);
    expect(candidateRows(rows, '2.1', 'LICENCE').map((r) => r.id)).toEqual(['R-0003']);
    expect(candidateRows(rows, '2.1', 'r-0001').map((r) => r.id)).toEqual(['R-0001']);
  });
  it('search features by id, name, anchor or owner', () => {
    const list = [feature('F-1.1-01', '1.1', [], { name: 'Intake' }), feature('F-2.1-01', '2.1', [], { ownerRole: 'Provider team' })];
    expect(filterFeatures(list, 'provider').map((f) => f.id)).toEqual(['F-2.1-01']);
    expect(filterFeatures(list, ' ').length).toBe(2);
  });
  it('merge choices refuse a way round that leaves a row outside the kept anchor', () => {
    const rows = { 'R-0001': info('R-0001', '1.1.1'), 'R-0002': info('R-0002', '1.1.2'), 'R-0003': info('R-0003', '1.1.1') };
    const wide = feature('F-1.1-01', '1.1', ['R-0002']);
    const narrow = feature('F-1.1.1-01', '1.1.1', ['R-0001', 'R-0003']);
    expect(mergeChoices(wide, [wide, narrow], rows, 'this')).toEqual([{ feature: narrow }]);
    expect(mergeChoices(wide, [wide, narrow], rows, 'other')[0].problem).toBe("R-0002 sits outside F-1.1.1-01's anchor 1.1.1.");
  });
  it('the split preview names the deepest common capability, never a level 1 one', () => {
    expect(commonNumber(['2.1.1', '2.1.2'])).toBe('2.1');
    expect(commonNumber(['2.1.1'])).toBe('2.1.1');
    expect(commonNumber(['2.1', '3.1'])).toBeUndefined();
    expect(commonNumber(['2.1', null])).toBeUndefined();
  });
});
