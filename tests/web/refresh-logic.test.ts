// Pure helpers behind Documents > Refresh documents (web/src/screens/documents/refresh-logic.ts).
import { describe, expect, it } from 'vitest';
import type { DocDelta, DocImpact, RefreshPlan } from '../../shared/refresh.ts';
import {
  bannerText, batchHeadline, causeLabel, causeTarget, countsText, filterDocs, kindCounts, leadStep, readableNote, sectionLine, sortImpacts, toSave,
  totals, versionStep,
} from '../../web/src/screens/documents/refresh-logic.ts';

const zero = { added: 0, removed: 0, changed: 0 };
const imp = (type: string, status: DocImpact['status'], counts = zero): DocImpact => ({ type: type as DocImpact['type'], title: type.toUpperCase(), lastVersion: status === 'new' ? 0 : 2, status, counts, causes: [] });
const plan = (docs: DocImpact[], over: Partial<RefreshPlan> = {}): RefreshPlan => ({ docs, redraft: [], summary: '', firstSave: false, newInputs: [], at: '2026-12-15T10:00:00Z', ...over });

describe('banner and lead step', () => {
  it('says how many documents changed since their last saved version', () => {
    expect(bannerText(plan([imp('a', 'changed'), imp('b', 'changed'), imp('c', 'unchanged')]))).toBe('2 documents changed since their last saved version.');
    expect(bannerText(plan([imp('a', 'changed'), imp('c', 'new')]))).toBe('1 document changed since its last saved version, and 1 never saved.');
    expect(bannerText(plan([imp('a', 'unchanged')]))).toBeUndefined();
    expect(bannerText(plan([imp('a', 'new'), imp('b', 'new')], { firstSave: true }))).toMatch(/^No document has a saved version yet/);
    expect(bannerText(undefined)).toBeUndefined();
  });

  it('leads with the starting version, then the re-draft, then approval, then saving', () => {
    expect(leadStep(plan([imp('a', 'new')], { firstSave: true }))).toBe('first-save');
    const sec = { id: 'SEC-1', heading: '5. Validation Rules', marked: false, edited: false, why: 'REQ-003 changed after this section was drafted.', causes: [] };
    expect(leadStep(plan([imp('a', 'changed')], { redraft: [{ stage: 'documents', label: 'Documents', items: 1, state: 'approved', sections: [sec] }] }))).toBe('redraft');
    expect(leadStep(plan([imp('a', 'changed')], { redraft: [{ stage: 'documents', label: 'Documents', items: 0, state: 'awaiting-approval', sections: [], awaitingApproval: true }] }))).toBe('approve');
    expect(leadStep(plan([imp('a', 'changed')], { redraft: [{ stage: 'tests', label: 'Test cases', items: 2, state: 'stale' }] }))).toBe('stage');
    expect(leadStep(plan([imp('a', 'changed')]))).toBe('save');
    expect(leadStep(plan([imp('a', 'unchanged')]))).toBe('up-to-date');
    expect(sectionLine(sec)).toBe('Validation Rules: REQ-003 changed after this section was drafted.');
  });

  it('saves changed and new documents, and sorts changed first, the most changes first', () => {
    const docs = [imp('a', 'unchanged'), imp('b', 'new'), imp('c', 'changed', { added: 1, removed: 0, changed: 0 }), imp('d', 'changed', { added: 0, removed: 2, changed: 3 })];
    expect(toSave(plan(docs)).map((d) => d.type)).toEqual(['b', 'c', 'd']);
    expect(sortImpacts(docs).map((d) => d.type)).toEqual(['d', 'c', 'b', 'a']);
  });
});

describe('wording', () => {
  it('writes the version step, the counts, the note and the headline', () => {
    expect(versionStep({ fromVersion: 3, toVersion: 4 })).toBe('v3 → v4');
    expect(versionStep({ fromVersion: 0, toVersion: 1 })).toBe('First saved version (v1)');
    expect(countsText({ added: 1, removed: 2, changed: 3 })).toBe('3 changed, 1 added, 2 removed');
    expect(countsText(zero)).toBe('No wording changed');
    expect(readableNote('Refresh: starting version')).toBe('Starting version');
    expect(readableNote('Refresh: REQ-003 was edited')).toBe('REQ-003 was edited');
    expect(batchHeadline({ at: '2026-12-14T15:05:00.000Z', docs: 1, by: 'Ari Lead' })).toMatch(/2026.* · 1 document · Ari Lead$/);
    expect(totals([{ counts: { added: 1, removed: 0, changed: 2 } }, { counts: { added: 0, removed: 1, changed: 1 } }])).toEqual({ added: 1, removed: 1, changed: 3 });
  });

  it('links an item cause to its trace and the others to their screens', () => {
    expect(causeTarget('VEEF', { kind: 'item-edit', id: 'REQ-003', text: '' })).toEqual({ kind: 'trace', id: 'REQ-003' });
    expect(causeTarget('VEEF', { kind: 'answer', id: 'Q-01', text: '' })).toEqual({ kind: 'trace', id: 'Q-01' });
    expect(causeTarget('VEEF', { kind: 'flow-edit', id: 'FLW-01', text: '' })).toEqual({ kind: 'trace', id: 'FLW-01' });
    expect(causeTarget('VEEF', { kind: 'ripple', id: 'rpl_1', text: '' })).toEqual({ kind: 'href', href: '#/p/VEEF/change' });
    expect(causeTarget('VEEF', { kind: 'stage', id: 'design', text: '' })).toEqual({ kind: 'href', href: '#/p/VEEF/design' });
    expect(causeTarget('VEEF', { kind: 'new-input', id: 'doc_1', text: '' })).toEqual({ kind: 'href', href: '#/p/VEEF/intake' });
    expect(causeTarget('VEEF', { kind: 'other', id: 'calendar', text: '' })).toEqual({ kind: 'none' });
    expect(causeLabel({ kind: 'item-edit', id: 'REQ-003', text: '' })).toBe('REQ-003');
    expect(causeLabel({ kind: 'other', id: 'calendar', text: '' })).toBe('Calendar');
    expect(causeLabel({ kind: 'ripple', id: 'rpl_1', text: '' })).toBe('New source version');
  });
});

describe('delta filters', () => {
  const dd = (type: string, kinds: ('added' | 'removed' | 'changed')[]): DocDelta => ({
    type: type as DocDelta['type'], title: type, fromVersion: 1, toVersion: 2, counts: zero, causes: [],
    deltas: kinds.map((k, i) => ({ blockId: `${type}:p:${i}`, kind: k, section: `Section ${i}`, refs: type === 'rtm' && i === 0 ? ['REQ-003'] : [], ...(k !== 'added' ? { before: `old ${i}` } : {}), ...(k !== 'removed' ? { after: `new ${i}` } : {}) })),
  });
  const docs = [dd('rtm', ['changed', 'added']), dd('srs', ['removed']), dd('glossary', [])];

  it('keeps every document with no filter, including one with no wording change', () => {
    expect(filterDocs(docs, { doc: 'all', kind: 'all' }).map((d) => d.type)).toEqual(['rtm', 'srs', 'glossary']);
  });
  it('filters by document, by kind and by text', () => {
    expect(filterDocs(docs, { doc: 'srs', kind: 'all' }).map((d) => d.type)).toEqual(['srs']);
    const added = filterDocs(docs, { doc: 'all', kind: 'added' });
    expect(added.map((d) => [d.type, d.deltas.length])).toEqual([['rtm', 1]]);
    expect(filterDocs(docs, { doc: 'all', kind: 'all', q: 'req-003' }).map((d) => d.type)).toEqual(['rtm']);
    expect(kindCounts(docs)).toEqual({ added: 1, removed: 1, changed: 1 });
  });
});
