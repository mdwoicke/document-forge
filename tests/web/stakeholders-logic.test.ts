// Pure helpers behind Plan > Stakeholders: the rows that need a name, the unsaved changes and the one call they become,
// the words under a name, the copied request (roles and counts only) and the row keys that keep the keyboard in place.
// Every name is invented.
import { describe, expect, it } from 'vitest';
import type { Stakeholder, StakeholderRegister, StakeholderTie } from '../../shared/types.ts';
import {
  buildChanges, changeError, conflictSentence, conflictText, correctChange, documentName, draftChange, EMPTY_DRAFT, gapRows, gapSentence, gapsOf, keyOf, knownNames, knownPerson, noRoleText,
  requestText, rowKeys, rowKind, savedText, serverRefusal, summarySentence, tagsOf, tiesText, updateChange, uploadNote, type Draft,
} from '../../web/src/screens/plan/stakeholders/logic.ts';

const AT = '2026-12-20T12:00:00.000Z';
const t = (kind: StakeholderTie['kind'], id: string): StakeholderTie => ({ kind, id, text: `${id} asks something private` });
const row = (p: Partial<Stakeholder>): Stakeholder => ({ key: 'SH-0', nameStatus: p.name ? 'named' : 'none', mentions: [], places: 0, documents: [], ties: [], ...p });
const reg = (stakeholders: Stakeholder[], extra: Partial<StakeholderRegister> = {}): StakeholderRegister => ({ stakeholders, documents: [], restored: 0, ...extra });
const draft = (d: Partial<Draft>): Draft => ({ ...EMPTY_DRAFT, ...d });

const sponsor = row({ name: 'Odalys Trent', role: 'Executive Sponsor', organisation: 'Juniper Row Homes' });
const typed = row({ name: 'Tobiah Wrenfield', role: 'Privacy Officer', nameSource: 'typed', edit: { recordId: 'SE-1', setAt: AT } });
const linked = row({ name: 'Odalys Trent', role: 'Business Sponsor', nameSource: 'linked', edit: { recordId: 'SE-2', linkedToRole: 'Executive Sponsor' } });
const testLead = row({ role: 'Test lead', ties: [t('risk', 'R-1')] });
const ops = row({ role: 'Site Operations Lead', ties: [t('question', 'Q-1'), t('question', 'Q-2'), t('risk', 'R-1')] });
const withheld = row({ role: 'Data Steward', nameStatus: 'withheld' });
const noRole = row({ nameStatus: 'withheld' });
const broken = row({ name: 'Merrin Oakhollow', role: 'Data architect', nameSource: 'typed', edit: { recordId: 'SE-6', setAt: AT, linkBroken: { recordId: 'SE-6', toRole: 'QA Lead', at: AT } } });

describe('rows', () => {
  it('knows who put the name on a row', () => {
    expect([sponsor, typed, linked, testLead, withheld].map(rowKind)).toEqual(['document', 'recorded', 'recorded', 'unnamed', 'unnamed']);
  });
  it('keeps the key of a row when its name is typed, changed or corrected, and gives two people of one role two keys', () => {
    const key = (r: Stakeholder) => rowKeys([r]).get(r);
    expect(key(row({ role: 'Privacy Officer', key: 'SH-9' }))).toBe(key(typed));
    expect(key({ ...sponsor, name: 'Odalys Trentham', edit: { correction: { recordId: 'SE-3', at: AT, nameWas: 'Odalys Trent' } } })).toBe(key(sponsor));
    const two = [typed, { ...typed, name: 'Second Person' }];
    expect(new Set(rowKeys(two).values()).size).toBe(2);
  });
  it('matches names as the server does, also those with no Latin letters', () => {
    expect(keyOf(' The O\'Dell-Trent ')).toBe(keyOf('o dell trent'));
    expect(keyOf('山田 花子')).not.toBe(keyOf('佐藤 健'));
    expect(knownNames(reg([sponsor, linked, typed, testLead]))).toEqual(['Odalys Trent', 'Tobiah Wrenfield']);
  });
  it('says what is tied, and puts the most waiting first', () => {
    expect(tiesText(ops.ties)).toBe('2 questions, 1 risk');
    expect(tiesText([])).toBe('');
    expect(gapRows(reg([sponsor, withheld, noRole, testLead, ops])).map((r) => r.role)).toEqual(['Site Operations Lead', 'Test lead', 'Data Steward']);
  });
});

describe('totals', () => {
  it('counts distinct items when the register carries no totals, and uses the server\'s when it does', () => {
    expect(gapsOf(reg([testLead, ops, typed]))).toEqual({ unnamed: 2, asked: 0, waiting: 3, conflicts: 0 });
    const gaps = { unnamed: 9, asked: 1, waiting: 4, conflicts: 2 };
    expect(gapsOf(reg([testLead], { gaps }))).toBe(gaps);
  });
  it('writes the sentence for one, several, asked and nothing waiting', () => {
    expect(gapSentence({ unnamed: 8, asked: 0, waiting: 21, conflicts: 0 })).toBe('8 roles have no named person. 21 questions, risks and other items are routed to them. The role with the most waiting is first.');
    expect(gapSentence({ unnamed: 1, asked: 1, waiting: 1, conflicts: 0 })).toBe('1 role has no named person. 1 question, risk or other item is routed to it. It is marked as asked.');
    expect(gapSentence({ unnamed: 3, asked: 2, waiting: 0, conflicts: 0 })).toBe('3 roles have no named person. 2 of them are marked as asked.');
  });
  it('counts only roles a person can be named for, and says the rest in one line', () => {
    expect(gapsOf(reg([testLead, withheld, noRole])).unnamed).toBe(2);
    expect(noRoleText(reg([testLead, withheld]))).toBeUndefined();
    expect(noRoleText(reg([testLead, noRole, noRole]))).toBe('2 more people are named in a document with the name withheld and no role stated; read names again from the file to fill them.');
    expect(noRoleText(reg([sponsor, noRole]))).toBe('1 person is named in a document with the name withheld and no role stated; read names again from the file to fill it.');
  });
  it('tells names read from documents apart from names recorded here', () => {
    const s = summarySentence(reg([sponsor, typed, linked, testLead]), 2);
    expect(s).toContain('1 person is named in the 2 documents that name someone');
    expect(s).toContain('2 more names were added here (1 typed, 1 the same person as another role)');
    expect(s).toContain('1 role has no named person');
    expect(summarySentence(reg([sponsor]), 1)).not.toContain('added here');
  });
});

describe('words under a name', () => {
  const texts = (r: Stakeholder) => tagsOf(r).map((x) => x.text);
  it('has words for every state', () => {
    expect(texts(sponsor)).toEqual([]);
    expect(texts(typed)).toEqual(['Typed here']);
    expect(texts(linked)).toEqual(['Same person as Executive Sponsor']);
    expect(texts({ ...testLead, edit: { asked: { recordId: 'SE-4', at: AT } } })).toEqual(['Asked on 20 Dec 2026, no name yet']);
    expect(texts({ ...sponsor, edit: { correction: { recordId: 'SE-5', at: AT, nameWas: 'O. Trent' } } })).toEqual(['Corrected here. The document reads: O. Trent']);
    expect(texts({ ...sponsor, edit: { correction: { recordId: 'SE-5', at: AT } } })).toEqual(['Corrected here. The document does not state it']);
    expect(texts(broken)).toEqual(['Was linked to QA Lead. That role is not held by this person in the register now. The name is kept as typed here.']);
    expect(rowKind(broken)).toBe('recorded');
    expect(texts({ ...typed, edit: { ...typed.edit, orphan: true } })).toContain('Nothing in the project names this role now');
    expect(texts({ ...sponsor, edit: { agrees: { recordId: 'SE-7', at: AT } } })).toEqual(['Also typed here']);
  });
  it('says a conflict in words, and who may settle it', () => {
    expect(conflictText(typed)).toBeUndefined();
    expect(conflictText({ ...typed, edit: { conflict: { documentNames: ['Ravi Kestrel', 'Imke Dahlgren'], documents: ['a.md'] } } })).toBe('A document names Ravi Kestrel and Imke Dahlgren for this role.');
    expect(conflictSentence(1, true)).toBe('1 role has a name typed here and a different name in a document. Nothing was changed. Open the row to choose.');
    expect(conflictSentence(2, false)).toContain('An author or an admin can choose.');
  });
});

describe('unsaved changes', () => {
  it('turns what a person filled in into one change', () => {
    expect(draftChange('Test lead', undefined)).toBeUndefined();
    expect(draftChange('Test lead', draft({ name: '  ' }))).toBeUndefined();
    expect(draftChange('Test lead', draft({ name: ' Ravi Kestrel ', organisation: ' ' }))).toEqual({ op: 'name', role: 'Test lead', name: 'Ravi Kestrel' });
    expect(draftChange('Test lead', draft({ asked: true }))).toEqual({ op: 'asked', role: 'Test lead' });
    expect(draftChange('Business Sponsor', draft({ link: { role: 'Executive Sponsor', name: 'Odalys Trent' } }))).toEqual({ op: 'link', role: 'Business Sponsor', toRole: 'Executive Sponsor' });
    expect(draftChange(undefined, draft({ name: 'Ravi Kestrel' }))).toBeUndefined();
  });
  it('builds one list for all rows, remembers the row of each, and finds what cannot be sent', () => {
    const rows = [{ key: 'a', role: 'Test lead' }, { key: 'b', role: 'Data architect' }, { key: 'c', role: 'Product Owner' }, { key: 'd' }];
    const built = buildChanges(rows, { a: draft({ name: 'Ravi Kestrel' }), c: draft({ name: 'ravi@example.test' }), d: draft({ name: 'Nobody' }), gone: draft({ name: 'Old Row' }) });
    expect(built.changes.length).toBe(2);
    expect(built.from).toEqual(['a', 'c']);
    expect(Object.keys(built.errors)).toEqual(['c']);
    expect(built.errors.c.field).toBe('name');
    expect(built.errors.c.message).not.toContain('ravi@');
  });
  it('an organisation without a name asks for the name', () => {
    expect(changeError(draftChange('Test lead', draft({ organisation: 'Lockerline' }))!)).toEqual({ field: 'name', message: 'Type a name.' });
  });
  it('puts a refusal of the server beside its row', () => {
    expect(serverRefusal('Change 2: Type a name only. Phone numbers and other numbers are not kept here.')).toEqual({ at: 1, field: 'name', message: 'Type a name only. Phone numbers and other numbers are not kept here.' });
    expect(serverRefusal('Change 1: This role is not in the register now. Load the page again.')).toEqual({ at: 0, field: undefined, message: 'This role is not in the register now. Load the page again.' });
    expect(serverRefusal('The server is not answering.')).toEqual({ message: 'The server is not answering.' });
  });
  it('a placeholder is refused, here and when only the server sees it', () => {
    expect(changeError({ op: 'name', role: 'Test lead', name: 'TBC' })).toEqual({ field: 'name', message: 'Leave the name empty, or mark the role as asked.' });
    expect(serverRefusal('Change 1: Leave the name empty, or mark the role as asked.').field).toBe('name');
  });
  it('a typed name stays typed; the person already in the register is only offered', () => {
    const r = reg([sponsor, typed, linked, broken, testLead]);
    expect(draftChange('Test lead', draft({ name: 'Odalys Trent' }))).toEqual({ op: 'name', role: 'Test lead', name: 'Odalys Trent' });
    expect(knownPerson(r, testLead, 'odalys trent')).toEqual({ role: 'Executive Sponsor', name: 'Odalys Trent' });
    expect(knownPerson(r, testLead, 'Tobiah Wrenfield')).toEqual({ role: 'Privacy Officer', name: 'Tobiah Wrenfield' });
    expect(knownPerson(r, testLead, '')).toBeUndefined();
    expect(knownPerson(r, testLead, 'Merrin Oakhollow'), 'a name from a broken link').toBeUndefined();
    expect(knownPerson(r, row({ role: 'Executive Sponsor' }), 'Odalys Trent'), 'the same role').toBeUndefined();
    expect(knownPerson(reg([sponsor, row({ name: 'Ravi Kestrel', role: 'Executive Sponsor' })]), testLead, 'Odalys Trent'), 'a role two people hold').toBeUndefined();
  });
  it('notes a form of name that later uploads will keep', () => {
    expect(uploadNote('')).toBeUndefined();
    expect(uploadNote(' Ravi Kestrel ')).toBeUndefined();
    expect(uploadNote('ravi kestrel')).toBeUndefined();
    for (const v of ['Ravi', 'Core Systems', '山田 花子']) expect(uploadNote(v)).toBe('This form of name will not be removed from later uploads.');
  });
});

describe('the dialog', () => {
  it('sends only what changed on a typed name, and an emptied organisation', () => {
    const r = { ...typed, organisation: 'Lockerline' };
    expect(updateChange(r, 'Tobiah Wrenfield', 'Lockerline')).toBeUndefined();
    expect(updateChange(r, ' Tobiah Wren ', 'Lockerline')).toEqual({ op: 'update', recordId: 'SE-1', name: 'Tobiah Wren' });
    expect(updateChange(r, 'Tobiah Wrenfield', '')).toEqual({ op: 'update', recordId: 'SE-1', organisation: '' });
  });
  it('names the document person by what the document reads, also after a correction', () => {
    const corrected = { ...sponsor, name: 'Odalys Trentham', edit: { correction: { recordId: 'SE-5', at: AT, nameWas: 'Odalys Trent' } } };
    expect(documentName(corrected)).toBe('Odalys Trent');
    expect(correctChange(corrected, { name: 'Odalys Trentham', role: 'Executive Sponsor', organisation: 'Juniper Row Homes' })).toBeUndefined();
    expect(correctChange(corrected, { name: 'Odalys Trentham', role: 'Chair', organisation: '' })).toEqual({ op: 'correct', documentName: 'Odalys Trent', name: 'Odalys Trentham', role: 'Chair', organisation: '' });
  });
  it('reports what was saved in counts, never a name or a role', () => {
    expect(savedText([{ op: 'name', role: 'Test lead', name: 'Ravi Kestrel' }, { op: 'name', role: 'Data architect', name: 'Imke Dahlgren' }, { op: 'asked', role: 'Product Owner' }])).toBe('Saved: 2 names recorded, 1 role marked as asked.');
  });
});

describe('the request for names', () => {
  it('holds roles and counts, and no name, organisation or question text', () => {
    const suggested = { ...ops, organisation: 'Lockerline', edit: { suggestions: [{ role: 'Executive Sponsor', name: 'Odalys Trent', why: 'x' }] } };
    const text = requestText('Parcel lockers', [suggested, withheld, typed, sponsor, row({ nameStatus: 'withheld' })]);
    expect(text).toContain('We have no named person for these roles on Parcel lockers. Who holds each one?');
    expect(text).toContain('- Site Operations Lead: 2 questions, 1 risk waiting');
    expect(text).toContain('- Data Steward\n');
    for (const no of ['Odalys', 'Tobiah', 'Lockerline', 'private', 'Privacy Officer', 'undefined']) expect(text).not.toContain(no);
    expect(requestText('Parcel lockers', [ops])).toContain('for this role on Parcel lockers. Who holds it?');
  });
});
