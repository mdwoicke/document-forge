// The finder and the link suggestions, on synthetic documents ("Juniper Row Lockers", "Maple Quay Ferries").
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Sentence } from '../../../shared/types.ts';
import { addSourceDoc, linksFixture, type LinksFixture } from '../tracelinks/fixture.ts';
import { findObjectives, inObjectivesSection, keyFromText, objectiveDocs, wordingHash, type ObjectiveDoc } from './find.ts';
import { whySuggested } from './report.ts';
import { suggestLinks } from './suggest.ts';

type Line = Partial<Sentence> & { path: string[]; text: string };
const doc = (docId: string, lines: Line[], version = 1): ObjectiveDoc => ({
  docId, docName: `${docId}.docx`, version,
  sentences: lines.map(({ path, ...l }, idx) => ({ id: `${docId}-v${version}:${idx}`, docId, docVersionId: `${docId}-v${version}`, idx, sectionPath: path, kind: 'prose', hash: '', ...l })),
});
const row = (path: string[], headers: string[], cells: string[]): Line => ({ path, kind: 'table-row', text: cells.join(' | '), table: { row: 1, headers, cells } });

describe('the finder', () => {
  it('reads a table: id, words and measure, whatever the columns are called', () => {
    const p = ['1 Intro', '1.2 Business Objectives'];
    const found = findObjectives([doc('a', [
      row(p, ['No.', 'Objective', 'Measure'], ['OBJ-1', 'Sell tickets without a queue', '80% sold online']),
      row(p, ['ID', 'Goal', 'Target'], ['G-2', 'Sail on time every day', '95% on time']),
      row(p, ['#', 'Business goal', 'KPI'], ['3', 'Keep passenger data safe', 'No incident']),
    ])]);
    expect(found.map((f) => [f.key, f.sourceRef, f.text, f.measure])).toEqual([
      ['OBJ-1', 'OBJ-1', 'Sell tickets without a queue', '80% sold online'],
      ['G-2', 'G-2', 'Sail on time every day', '95% on time'],
      // a bare row number is not an id the document gives the objective
      [keyFromText('Keep passenger data safe'), undefined, 'Keep passenger data safe', 'No incident'],
    ]);
    expect(found[0].source).toMatchObject({ sentenceId: 'a-v1:0', docName: 'a.docx', version: 1, section: '1 Intro > 1.2 Business Objectives' });
  });

  it('reads a list and prose, with or without an id, and skips the sentence that introduces them', () => {
    const p = ['2 Goals'];
    const found = findObjectives([doc('a', [
      { path: p, text: 'The goals of the ferry service are:' },
      { path: p, kind: 'list-item', text: 'G1: Sail on time every day' },
      { path: p, kind: 'list-item', text: 'Sell tickets without a queue' },
      { path: p, text: 'Keep passenger data safe at all times.' },
      { path: p, kind: 'heading', text: '2 Goals' },
      { path: p, kind: 'list-item', text: 'Speed' },
    ])]);
    expect(found.map((f) => f.text)).toEqual(['Sail on time every day', 'Sell tickets without a queue', 'Keep passenger data safe at all times.']);
    expect(found[0].sourceRef).toBe('G1');
  });

  it('finds nothing when no section is about objectives, rather than guessing', () => {
    expect(findObjectives([doc('a', [{ path: ['1 Background'], text: 'The ferry has run since 1980 and wants to grow.' }])])).toEqual([]);
    expect(findObjectives([])).toEqual([]);
  });

  it('takes no background prose: a mixed heading with its own objectives section, and a plain one with sub-sections', () => {
    const mixed = [['2 Background and Objectives'], ['2 Background and Objectives', '2.1 Background'], ['2 Background and Objectives', '2.3 Business Objectives']];
    expect(mixed.map((p) => inObjectivesSection(p, mixed))).toEqual([false, false, true]);
    const plain = [['3 Objectives'], ['3 Objectives', '3.1 Revenue'], ['3 Objectives', '3.2 Scope']];
    expect(plain.map((p) => inObjectivesSection(p, plain))).toEqual([true, true, false]);
  });

  it('leaves the background and scope prose out when the objectives have their own sub-section', () => {
    const top = '2 Background and Objectives', head = ['No.', 'Objective', 'Measure'];
    const found = findObjectives([doc('a', [
      { path: [top], text: 'The ferry company was founded by two brothers.' },
      { path: [top, '2.1 Background'], text: 'Passengers queue for an hour on summer weekends.' },
      { path: [top, '2.1 Background'], kind: 'list-item', text: 'Paper tickets are counted by hand every night.' },
      row([top, '2.3 Business Objectives'], head, ['OBJ-1', 'Sell tickets without a queue', '80% sold online']),
      { path: [top, '2.4 Future State Overview'], text: 'Passengers buy a ticket on a phone before they arrive.' },
    ])]);
    expect(found.map((f) => f.text)).toEqual(['Sell tickets without a queue']);
  });

  it('keeps the same keys in the next version of the document', () => {
    const lines: Line[] = [{ path: ['Goals'], text: 'G-1: Sail on time every day' }, { path: ['Goals'], text: 'Sell tickets without a queue' }];
    const v1 = findObjectives([doc('a', lines)]);
    const v2 = findObjectives([doc('a', [{ path: ['Intro'], text: 'A new opening paragraph.' }, ...lines], 2)]);
    expect(v2.map((f) => f.key)).toEqual(v1.map((f) => f.key));
    expect(v2[0].source.version).toBe(2);
    expect(v2.map((f) => f.key).join()).not.toMatch(/v\d|doc/);
  });

  it('keeps two documents apart: the same words are one objective, the same id for other words is two', () => {
    const found = findObjectives([
      doc('a', [{ path: ['Goals'], text: 'OBJ-1: Sail on time every day' }, { path: ['Goals'], text: 'OBJ-2: Sell tickets without a queue' }]),
      doc('b', [{ path: ['Goals'], text: 'OBJ-1: Sail on time, every day.' }, { path: ['Goals'], text: 'OBJ-2: Carry bicycles on every trip' }]),
    ]);
    expect(found).toHaveLength(3);
    expect(found[0].alsoIn.map((s) => s.docId)).toEqual(['b']);
    expect(found[2].key).toMatch(/^OBJ-2-[0-9a-f]{8}$/);
  });

  it('notices a change of the measure as a change of wording, and ignores spacing and punctuation', () => {
    expect(wordingHash('Sail on time', '95%')).not.toBe(wordingHash('Sail on time', '90%'));
    expect(wordingHash('Sail  on time.')).toBe(wordingHash('sail on time'));
  });
});

describe('the finder on the database', () => {
  let fx: LinksFixture;
  beforeEach(() => { fx = linksFixture(); });
  afterEach(() => fx.close());

  it('reads the current version of BRD and FRD documents only', () => {
    addSourceDoc(fx, { docId: 'doc-mail', name: 'Notes.docx', docType: 'meeting-notes', lines: [{ path: ['Goals'], text: 'Win the football match on Friday.' }] });
    expect(findObjectives(objectiveDocs(fx.ctx, fx.pid)).map((f) => f.key)).toEqual(['OBJ-1', 'OBJ-2', 'OBJ-3']);
    addSourceDoc(fx, { docId: 'doc-brd', name: 'Juniper Row BRD.docx', docType: 'brd', version: 2, lines: [{ path: ['Goals'], text: 'OBJ-9: Open more sites every year' }] });
    expect(findObjectives(objectiveDocs(fx.ctx, fx.pid)).map((f) => f.key)).toEqual(['OBJ-9']);
  });
});

describe('link suggestions', () => {
  const reqs = [
    { id: 'REQ-1', statement: 'The system shall reject a duplicate ticket and explain why.', capability: { id: 'CAP-1', number: '1', title: 'Ticket sale' } },
    { id: 'REQ-2', statement: 'The system shall detect a duplicate booking before payment.', capability: { id: 'CAP-1', number: '1', title: 'Ticket sale' } },
    { id: 'REQ-3', statement: 'The system shall show the timetable.', capability: { id: 'CAP-2', number: '2', title: 'Timetable' } },
    { id: 'REQ-4', statement: 'The system shall encrypt passenger records at rest.' },
    { id: 'REQ-5', statement: 'The system shall print the crew roster.' },
  ];
  it('suggests on shared words and names them, closest first', () => {
    const [list] = suggestLinks([{ text: 'Detect duplicate bookings before they are paid' }], reqs);
    expect(list[0].reqId).toBe('REQ-2');
    expect(list[0].shared).toEqual(expect.arrayContaining(['detect', 'duplicate', 'booking']));
    expect(list.map((s) => s.reqId)).not.toContain('REQ-3');
  });
  it('tells a strong match from a weak one, and puts the strong ones first', () => {
    const many = [...reqs,
      ...Array.from({ length: 12 }, (_, i) => ({ id: `REQ-2${i}`, statement: `The system shall print ferry notice ${'abcdefghijkl'[i]}.` })),
      { id: 'REQ-40', statement: 'The ferry crew shall weigh luggage.' },
      { id: 'REQ-41', statement: 'The ferry office shall weigh luggage by category.' },
      { id: 'REQ-42', statement: 'The desk shall refund a parcel.', capability: { id: 'CAP-3', number: '3', title: 'Refund' } },
    ];
    const [list] = suggestLinks([{ text: 'Weigh ferry luggage fairly' }], many);
    expect(list.map((s) => [s.reqId, s.strong])).toEqual([['REQ-40', true], ['REQ-41', true]]);
    // "ferry" is common here, so with "luggage" it leaves one telling word: weak
    const [weak] = suggestLinks([{ text: 'Ferry luggage' }], many);
    expect(weak.map((s) => s.strong)).toEqual([false, false]);
    expect(whySuggested(weak[0])).toBe('Weak match: the only telling word shared is luggage. Also shares common words: ferry.');
    // one telling word is enough when the capability is named after it
    expect(suggestLinks([{ text: 'Refund quickly' }], many)[0]).toMatchObject([{ reqId: 'REQ-42', strong: true }]);
    expect(whySuggested(suggestLinks([{ text: 'Refund quickly' }], many)[0][0])).toBe('Strong match: shares refund. Its capability is named after "refund" too.');
    const [mixed] = suggestLinks([{ text: 'Ferry luggage duplicate booking' }], many);
    expect(mixed.map((s) => s.strong)).toEqual([...mixed.map((s) => s.strong)].sort((a, b) => Number(b) - Number(a)));
  });
  it('suggests nothing for one shared word or for filler words alone', () => {
    expect(suggestLinks([{ text: 'The system shall be used by the passenger every day' }], reqs)[0]).toEqual([]);
    expect(suggestLinks([{ text: 'Win a national award' }], reqs)[0]).toEqual([]);
  });
});
