// The register with what people recorded laid over it. Every name here is invented.
import { describe, expect, it } from 'vitest';
import type { Sentence, Stakeholder, StakeholderRegister, StakeholderTie } from '../../../shared/types.ts';
import { applyEdits, forScreen, markOf, matchKey, samePerson, type EditRecord } from './overlay.ts';
import { extractStakeholders } from './extract.ts';

const q = (id: string): StakeholderTie => ({ kind: 'question', id, text: `Question ${id}` });
const risk = (id: string): StakeholderTie => ({ kind: 'risk', id, text: `Risk ${id}` });
let n = 0;
const mention = (docName: string) => { const idx = ++n; return { docId: docName, docName, version: 1, sentenceId: `${docName}:${idx}`, idx, source: 'Stakeholder table', sentence: { id: `${docName}:${idx}`, idx, text: `Row ${idx}` } as Sentence }; };
function row(p: Partial<Stakeholder> & { places?: number; doc?: string }): Stakeholder {
  const { doc = 'Notes.md', places = p.name ? 1 : 0, ...rest } = p;
  const mentions = Array.from({ length: places }, () => mention(doc));
  return { key: '', nameStatus: p.name ? 'named' : 'none', ties: [], roles: p.role ? [p.role] : [], ...rest, mentions, places, documents: places ? [doc] : [] };
}
const reg = (...stakeholders: Stakeholder[]): StakeholderRegister => ({ stakeholders, documents: [], restored: 0 });
let id = 0;
const AT = '2026-12-20T10:00:00.000Z';
const rec = (kind: EditRecord['kind'], p: Partial<EditRecord>): EditRecord => ({ id: `SE-${++id}`, kind, createdAt: AT, updatedAt: AT, ...p });
const find = (r: StakeholderRegister, role: string) => r.stakeholders.filter((s) => s.role === role);

const base = () => reg(
  row({ name: 'Ilse Varga', role: 'Executive Sponsor', organisation: 'Quillmark', places: 3 }),
  row({ name: 'Tomas Reyl', role: 'Solution Architect', places: 2 }),
  row({ role: 'Business Sponsor', ties: [q('Q-1'), q('Q-2')] }),
  row({ role: 'Release Manager', ties: [q('Q-3'), risk('R-1'), q('Q-4')] }),
);

describe('with nothing recorded', () => {
  it('leaves every field of every row and their order as extracted', () => {
    const r = base(); const before = structuredClone(r);
    const out = applyEdits(r, []);
    expect(r).toEqual(before); // the input is not changed
    expect(out.stakeholders.map(({ edit: _e, key: _k, ...s }) => s)).toEqual(before.stakeholders.map(({ key: _k, ...s }) => s).sort((a, b) => Number(!a.name) - Number(!b.name) || b.places - a.places || (a.name ?? a.role)!.localeCompare((b.name ?? b.role)!)));
    expect(out.stakeholders.every((s) => s.nameSource === undefined)).toBe(true);
    expect(out.gaps).toEqual({ unnamed: 2, asked: 0, waiting: 5, conflicts: 0 });
    expect(out.hidden).toEqual([]);
  });
  it('puts the unnamed role with the most waiting first on the screen only', () => {
    const out = applyEdits(base(), []);
    expect(out.stakeholders.map((s) => s.role).slice(2)).toEqual(['Business Sponsor', 'Release Manager']);
    const screen = forScreen(out);
    expect(screen.stakeholders.map((s) => s.role).slice(2)).toEqual(['Release Manager', 'Business Sponsor']);
    expect(screen.stakeholders.map((s) => s.key)).toEqual(['SH-1', 'SH-2', 'SH-3', 'SH-4']);
  });
  it('gives each entry its role titles, with the title it is asked under after its own', () => {
    const s: Sentence = { id: 'd:1', idx: 1, kind: 'paragraph', sectionPath: [], text: 'Owner: Ilse Varga, Senior Release Manager' } as unknown as Sentence;
    const r = extractStakeholders({ docs: [{ id: 'd', name: 'd', versions: [{ version: 1, sentences: [s] }] }], memory: {}, questions: [{ id: 'Q-1', addressedTo: 'Release Manager', question: 'When?' }, { id: 'Q-2', addressedTo: 'the Test Lead', question: 'Who?' }] });
    expect(r.stakeholders.map((x) => [x.name, x.role, x.roles])).toEqual([['Ilse Varga', 'Senior Release Manager', ['Senior Release Manager', 'Release Manager']], [undefined, 'Test Lead', ['Test Lead']]]);
  });
});

describe('a name for a role', () => {
  it('names the row and keeps what is routed to it', () => {
    const e = rec('person', { role: 'release manager', name: 'Odile Marsh', organisation: 'Fernhollow' });
    const out = applyEdits(base(), [e]);
    expect(find(out, 'Release Manager')).toMatchObject([{ name: 'Odile Marsh', nameStatus: 'named', nameSource: 'typed', organisation: 'Fernhollow', places: 0, edit: { recordId: e.id, setAt: AT } }]);
    expect(find(out, 'Release Manager')[0].ties).toHaveLength(3);
    expect(out.gaps).toMatchObject({ unnamed: 1, waiting: 2 });
  });
  it('several people give one row each; the same name twice gives one', () => {
    const out = applyEdits(base(), [rec('person', { role: 'Release Manager', name: 'Odile Marsh' }), rec('person', { role: 'Release Manager', name: 'Pavel Dunmore' }), rec('person', { role: 'Release Manager', name: 'ODILE  marsh' })]);
    expect(find(out, 'Release Manager').map((s) => s.name)).toEqual(['Odile Marsh', 'Pavel Dunmore']);
  });
  it('fills a withheld row', () => {
    const r = reg(row({ role: 'Data Steward', nameStatus: 'withheld', places: 2 }));
    expect(applyEdits(r, []).gaps?.unnamed).toBe(1);
    expect(applyEdits(r, [rec('person', { role: 'Data Steward', name: 'Odile Marsh' })]).stakeholders).toMatchObject([{ name: 'Odile Marsh', nameStatus: 'named', places: 2 }]);
  });
  it('two titles that stand on one row are one role', () => {
    const r = reg(row({ role: 'Senior Release Manager', roles: ['Senior Release Manager', 'Release Manager'], ties: [q('Q-1')] }));
    const out = applyEdits(r, [rec('person', { role: 'Senior Release Manager', name: 'Odile Marsh' }), rec('person', { role: 'Release Manager', name: 'Pavel Dunmore' })]);
    expect(out.stakeholders.map((s) => [s.name, s.edit?.orphan])).toEqual([['Odile Marsh', undefined], ['Pavel Dunmore', undefined]]);
  });
  it('a role nothing names any more keeps its name, marked', () => {
    const out = applyEdits(base(), [rec('person', { role: 'Harbour Pilot Lead', name: 'Odile Marsh' }), rec('asked', { role: 'Old Lead' }), rec('hide', { role: 'Older Lead' }), rec('link', { role: 'Oldest Lead', toRole: 'Executive Sponsor', name: 'Ilse Varga' })]);
    expect(out.stakeholders).toHaveLength(6);
    expect(find(out, 'Oldest Lead')).toMatchObject([{ name: 'Ilse Varga', nameSource: 'linked', edit: { orphan: true } }]);
    expect(find(out, 'Harbour Pilot Lead')).toMatchObject([{ name: 'Odile Marsh', edit: { orphan: true }, ties: [], mentions: [] }]);
    expect(out.hidden).toEqual([]);
  });
  it('names in another script are told apart', () => {
    expect(matchKey('山田 花子')).not.toBe(matchKey('佐藤 花子'));
    expect(matchKey('Ilse  VARGA.')).toBe(matchKey('ilse varga'));
    const out = applyEdits(base(), [rec('person', { role: 'Release Manager', name: '山田 花子' }), rec('person', { role: 'Release Manager', name: '佐藤 花子' })]);
    expect(find(out, 'Release Manager')).toHaveLength(2);
  });
});

describe('a document that names somebody for the role', () => {
  const doc = (name: string) => reg(row({ name, role: 'Release Manager', doc: 'Plan.docx', ties: [q('Q-3')] }));
  it('the same name: the document row says so and there is no second row', () => {
    const e = rec('person', { role: 'Release Manager', name: 'Odile Marsh' });
    const out = applyEdits(doc('ODILE marsh'), [e]);
    expect(out.stakeholders).toMatchObject([{ name: 'ODILE marsh', edit: { agrees: { recordId: e.id, at: AT } } }]);
    expect(out.stakeholders[0].nameSource).toBeUndefined();
  });
  it('a short form of the typed name is a conflict a person settles, not a silent replacement', () => {
    const out = applyEdits(doc('O. Marsh'), [rec('person', { role: 'Release Manager', name: 'Odile Marsh' })]);
    expect(out.stakeholders.map((s) => s.name)).toEqual(['O. Marsh', 'Odile Marsh']);
    expect(out.stakeholders[0].edit).toBeUndefined();
    expect(out.stakeholders[1].edit?.conflict?.documentNames).toEqual(['O. Marsh']);
  });
  it('a different name: both are shown and the conflict is said', () => {
    const e = rec('person', { role: 'Release Manager', name: 'Odile Marsh' });
    const out = applyEdits(doc('Pavel Dunmore'), [e]);
    expect(out.stakeholders.map((s) => s.name)).toEqual(['Pavel Dunmore', 'Odile Marsh']);
    expect(out.stakeholders[1]).toMatchObject({ nameSource: 'typed', ties: [], edit: { conflict: { documentNames: ['Pavel Dunmore'], documents: ['Plan.docx'] } } });
    expect(out.stakeholders[0].edit).toBeUndefined();
    expect(out.gaps?.conflicts).toBe(1);
  });
  it('two full first names with one initial are two people', () => {
    expect(samePerson('Dana Whitfield', 'Daniel Whitfield')).toBe(false);
    expect(samePerson('D. Whitfield', 'Daniel Whitfield')).toBe(true);
    expect(applyEdits(doc('Oskar Marsh'), [rec('person', { role: 'Release Manager', name: 'Odile Marsh' })]).gaps?.conflicts).toBe(1);
  });
  it('"both hold this role" settles it until a new person is named', () => {
    const e = rec('person', { role: 'Release Manager', name: 'Odile Marsh' });
    e.both = [markOf(e.id, 'Pavel Dunmore')];
    const out = applyEdits(doc('Pavel Dunmore'), [e]);
    expect(out.gaps?.conflicts).toBe(0);
    expect(out.stakeholders[1].edit).toMatchObject({ bothHold: true });
    const later = doc('Pavel Dunmore'); later.stakeholders.push(row({ name: 'Greta Holm', role: 'Release Manager', doc: 'New.docx' }));
    expect(applyEdits(later, [e]).gaps?.conflicts).toBe(1);
  });
  it('"both hold this role" survives a corrected spelling of the document\'s person', () => {
    const e = rec('person', { role: 'Release Manager', name: 'Odile Marsh' }); e.both = [markOf(e.id, 'Pavel Dunmore')];
    const out = applyEdits(doc('Pavel Dunmore'), [e, rec('correct', { documentName: 'Pavel Dunmore', name: 'Pavel Dunmoor' })]);
    expect(out.gaps?.conflicts).toBe(0);
    expect(out.stakeholders.find((s) => s.name === 'Odile Marsh')?.edit?.bothHold).toBe(true);
    expect(out.stakeholders.find((s) => s.name === 'Pavel Dunmoor')).toBeDefined();
  });
  it('asked and left out marks show nothing once somebody is named', () => {
    const out = applyEdits(doc('Pavel Dunmore'), [rec('asked', { role: 'Release Manager' }), rec('hide', { role: 'Release Manager' })]);
    expect(out.stakeholders).toHaveLength(1); expect(out.stakeholders[0].edit).toBeUndefined(); expect(out.hidden).toEqual([]);
  });
});

describe('a link to another role', () => {
  const link = (name = 'Ilse Varga', toRole = 'Executive Sponsor') => rec('link', { role: 'Business Sponsor', toRole, name });
  it('shows the linked person while they hold the other role', () => {
    const e = link();
    expect(find(applyEdits(base(), [e]), 'Business Sponsor')).toMatchObject([{ name: 'Ilse Varga', nameSource: 'linked', organisation: 'Quillmark', edit: { recordId: e.id, linkedToRole: 'Executive Sponsor' }, ties: [{ id: 'Q-1' }, { id: 'Q-2' }] }]);
  });
  it('keeps the name as typed when another person is named for that role, or nobody is', () => {
    const e = link();
    const other = base(); other.stakeholders[0] = row({ name: 'Greta Holm', role: 'Executive Sponsor' });
    const gone = base(); gone.stakeholders.shift();
    for (const r of [other, gone]) {
      const s = find(applyEdits(r, [e]), 'Business Sponsor');
      expect(s).toMatchObject([{ name: 'Ilse Varga', nameStatus: 'named', nameSource: 'typed', edit: { recordId: e.id, linkBroken: { recordId: e.id, toRole: 'Executive Sponsor', at: AT } } }]);
      expect(s[0].edit?.linkedToRole).toBeUndefined();
    }
  });
  it('never adds a second holder of the linked role', () => {
    const r = base(); r.stakeholders.push(row({ name: 'Greta Holm', role: 'Executive Sponsor' }));
    expect(find(applyEdits(r, [link()]), 'Business Sponsor')).toMatchObject([{ name: 'Ilse Varga', nameSource: 'linked' }]);
  });
  it('can stand on a name typed for another role, whichever was saved first', () => {
    const e = link('Odile Marsh', 'Release Manager');
    const person = rec('person', { role: 'Release Manager', name: 'Odile Marsh' });
    expect(find(applyEdits(base(), [e, person]), 'Business Sponsor')[0]).toMatchObject({ name: 'Odile Marsh', nameSource: 'linked' });
    expect(find(applyEdits(base(), [e, { ...person, name: 'Pavel Dunmore' }]), 'Business Sponsor')[0]).toMatchObject({ name: 'Odile Marsh', nameSource: 'typed', edit: { linkBroken: { toRole: 'Release Manager' } } });
  });
  it('a corrected spelling of the linked person does not break it', () => {
    expect(find(applyEdits(base(), [link(), rec('correct', { documentName: 'Ilse Varga', name: 'Ilse Vargha' })]), 'Business Sponsor')).toMatchObject([{ name: 'Ilse Vargha', nameSource: 'linked' }]);
  });
  it('never stands on another link, also in a circle', () => {
    const r = reg(row({ role: 'Lead One', ties: [q('Q-1')] }), row({ role: 'Lead Two', ties: [q('Q-2')] }));
    const out = applyEdits(r, [rec('link', { role: 'Lead One', toRole: 'Lead Two', name: 'Odile Marsh' }), rec('link', { role: 'Lead Two', toRole: 'Lead One', name: 'Odile Marsh' })]);
    expect(out.stakeholders.every((s) => s.nameSource === 'typed' && s.edit?.linkBroken)).toBe(true);
  });
  it('agrees or conflicts with a document as a typed name does, held or not', () => {
    for (const toRole of ['Executive Sponsor', 'Nobody Lead']) {
      const r = base(); r.stakeholders[2] = row({ name: 'Greta Holm', role: 'Business Sponsor' });
      expect(applyEdits(r, [link('Ilse Varga', toRole)]).gaps?.conflicts).toBe(1);
      r.stakeholders[2] = row({ name: 'Ilse Varga', role: 'Business Sponsor' });
      const out = applyEdits(r, [link('Ilse Varga', toRole)]);
      expect(out.gaps?.conflicts).toBe(0); expect(find(out, 'Business Sponsor')).toMatchObject([{ edit: { agrees: {} } }]);
    }
  });
});

describe('totals', () => {
  it('a withheld person with no role counts nowhere: nothing can be recorded for them', () => {
    const r = reg(row({ nameStatus: 'withheld', places: 1, ties: [{ kind: 'approval', text: 'Approved: Plan' }] }), row({ role: 'Test Lead', ties: [q('Q-1')] }));
    const out = applyEdits(r, []);
    expect(out.gaps).toMatchObject({ unnamed: 1, waiting: 1 }); expect(out.stakeholders).toHaveLength(2);
  });
});

describe('asked, and entries left out', () => {
  it('asked is shown on the row, which stays unnamed', () => {
    const e = rec('asked', { role: 'Business Sponsor' });
    const out = applyEdits(base(), [e]);
    expect(find(out, 'Business Sponsor')[0]).toMatchObject({ nameStatus: 'none', edit: { asked: { recordId: e.id, at: AT } } });
    expect(out.gaps).toMatchObject({ unnamed: 2, asked: 1 });
  });
  it('a role left out is listed apart and counts nowhere', () => {
    const e = rec('hide', { role: 'Business Sponsor' });
    const out = applyEdits(base(), [e]);
    expect(find(out, 'Business Sponsor')).toEqual([]);
    expect(out.hidden).toEqual([{ recordId: e.id, kind: 'role', label: 'Business Sponsor', at: AT }]);
    expect(out.gaps).toMatchObject({ unnamed: 1, waiting: 3 });
  });
  it('a person left out takes the name away, but not what the project routes to the role', () => {
    const r = reg(row({ name: 'Harbour Vale', role: 'Release Manager', places: 2, ties: [q('Q-1'), { kind: 'approval', text: 'Approved: Plan' }, { kind: 'requirement', id: 'REQ-1', text: 'Owner: Intake' }] }));
    const e = rec('hide', { documentName: 'Harbour Vale' });
    const out = applyEdits(r, [e]);
    expect(out.hidden).toEqual([{ recordId: e.id, kind: 'person', label: 'Harbour Vale', at: AT }]);
    expect(out.stakeholders).toMatchObject([{ role: 'Release Manager', nameStatus: 'none', places: 0, ties: [{ id: 'Q-1' }] }]);
    expect(out.stakeholders[0].name).toBeUndefined();
    const r2 = reg(...r.stakeholders, row({ name: 'Greta Holm', role: 'Release Manager' }));
    expect(applyEdits(r2, [e]).stakeholders).toMatchObject([{ name: 'Greta Holm', ties: [{ id: 'Q-1' }] }]);
    const quiet = reg(row({ name: 'Harbour Vale', role: 'Release Manager' }));
    expect(applyEdits(quiet, [e]).stakeholders).toEqual([]);
  });
});

describe('a correction of what was read', () => {
  it('shows the corrected values and what the document reads', () => {
    const e = rec('correct', { documentName: 'ilse varga', name: 'Ilse Vargha', newRole: 'Programme Sponsor', organisation: 'Quillmark Ltd' });
    const s = applyEdits(base(), [e]).stakeholders.find((x) => x.name === 'Ilse Vargha')!;
    expect(s).toMatchObject({ role: 'Programme Sponsor', organisation: 'Quillmark Ltd', places: 3, edit: { correction: { recordId: e.id, nameWas: 'Ilse Varga', roleWas: 'Executive Sponsor', organisationWas: 'Quillmark' } } });
    expect(s.roles).toEqual(['Programme Sponsor', 'Executive Sponsor']); // links and questions still find the title in the documents
    expect(s.nameSource).toBeUndefined();
  });
  it('a corrected name that is already in the register makes one row of two', () => {
    const r = base(); r.stakeholders.push(row({ name: 'Ilze Varga', role: 'Sponsor Contact', places: 2, doc: 'Other.md', ties: [q('Q-9')] }));
    const out = applyEdits(r, [rec('correct', { documentName: 'Ilze Varga', name: 'Ilse Varga' })]);
    expect(out.stakeholders.filter((s) => s.name === 'Ilse Varga')).toMatchObject([{ role: 'Executive Sponsor', organisation: 'Quillmark', places: 5, documents: ['Notes.md', 'Other.md'], ties: [{ id: 'Q-9' }], roles: ['Executive Sponsor', 'Sponsor Contact'], edit: { correction: { nameWas: 'Ilze Varga' } } }]);
  });
  it('a corrected role that nobody was named for is filled by it', () => {
    const out = applyEdits(base(), [rec('correct', { documentName: 'Tomas Reyl', newRole: 'Release Manager' })]);
    expect(find(out, 'Release Manager')).toMatchObject([{ name: 'Tomas Reyl', ties: [{ id: 'Q-3' }, { id: 'R-1' }, { id: 'Q-4' }] }]);
  });
  it('two names can be swapped, and one for nobody in the register does nothing', () => {
    const out = applyEdits(base(), [rec('correct', { documentName: 'Ilse Varga', name: 'Tomas Reyl' }), rec('correct', { documentName: 'Tomas Reyl', name: 'Ilse Varga' }), rec('correct', { documentName: 'Nobody Here', name: 'Odile Marsh' })]);
    expect(out.stakeholders.slice(0, 2).map((s) => [s.name, s.role])).toEqual([['Tomas Reyl', 'Executive Sponsor'], ['Ilse Varga', 'Solution Architect']]);
    expect(out.stakeholders).toHaveLength(4);
    expect(out.hidden).toMatchObject([{ kind: 'unmatched', label: 'Nobody Here' }]);
  });
  it('follows a person whose short form became a full name, when only one person fits', () => {
    const full = () => reg(row({ name: 'Dana Whitfield', role: 'Release Manager' }));
    const fix = rec('correct', { documentName: 'D. Whitfield', name: 'Dana Whitfeld' }); const out = rec('hide', { documentName: 'D. Whitfield' });
    expect(applyEdits(full(), [fix])).toMatchObject({ stakeholders: [{ name: 'Dana Whitfeld', edit: { correction: { recordId: fix.id, nameWas: 'Dana Whitfield' } } }], hidden: [] });
    expect(applyEdits(full(), [out])).toMatchObject({ stakeholders: [], hidden: [{ recordId: out.id, kind: 'person', label: 'Dana Whitfield' }] });
    const two = full(); two.stakeholders.push(row({ name: 'Dora Whitfield', role: 'Test Lead' }));
    for (const e of [fix, out]) expect(applyEdits(two, [e])).toMatchObject({ stakeholders: [{ name: 'Dana Whitfield' }, { name: 'Dora Whitfield' }], hidden: [{ recordId: e.id, kind: 'unmatched', label: 'D. Whitfield', at: AT }] });
  });
  it('the exact name goes first, and a second record for the same person is listed, not lost', () => {
    const short = rec('correct', { documentName: 'I. Varga', name: 'Wrong Person' }); const exact = rec('correct', { documentName: 'Ilse Varga', name: 'Ilse Vargha' });
    const out = applyEdits(base(), [short, exact]);
    expect(out.stakeholders[0].name).toBe('Ilse Vargha');
    expect(out.hidden).toEqual([{ recordId: short.id, kind: 'unmatched', label: 'I. Varga', at: AT }]);
  });
  it('leaving out wins over a correction', () => {
    const out = applyEdits(base(), [rec('correct', { documentName: 'Ilse Varga', name: 'Ilse Vargha' }), rec('hide', { documentName: 'Ilse Varga' })]);
    expect(out.stakeholders.some((s) => /Varg/.test(s.name ?? ''))).toBe(false);
    expect(out.hidden).toMatchObject([{ label: 'Ilse Varga' }]);
  });
});

describe('suggestions', () => {
  const of = (r: StakeholderRegister, role: string) => find(r, role)[0].edit?.suggestions;
  it('offers people whose role is the same kind, with the reason, and only on unnamed rows', () => {
    const out = applyEdits(base(), []);
    expect(of(out, 'Business Sponsor')).toEqual([{ role: 'Executive Sponsor', name: 'Ilse Varga', why: 'Both are sponsor roles.' }]);
    expect(of(out, 'Release Manager')).toBeUndefined();
    expect(out.stakeholders.filter((s) => s.name).every((s) => !s.edit)).toBe(true);
  });
  it('at most two, people from documents before typed ones, each once', () => {
    const r = reg(row({ role: 'Project Manager', ties: [q('Q-1')] }), row({ name: 'Greta Holm', role: 'Program Director' }), row({ name: 'Pavel Dunmore', role: 'Scrum Master' }), row({ role: 'Delivery Manager', ties: [q('Q-2')] }));
    const out = applyEdits(r, [rec('person', { role: 'Delivery Manager', name: 'Odile Marsh' })]);
    expect(of(out, 'Project Manager')!.map((s) => s.name).sort()).toEqual(['Greta Holm', 'Pavel Dunmore']);
  });
  it('offers no role that two people hold, and nobody who is only linked', () => {
    const r = base(); r.stakeholders.push(row({ name: 'Greta Holm', role: 'Executive Sponsor' }));
    expect(of(applyEdits(r, []), 'Business Sponsor')).toBeUndefined();
    const two = reg(row({ name: 'Tomas Reyl', role: 'Solution Architect' }), row({ role: 'Business Sponsor' }), row({ role: 'Executive Sponsor' }));
    expect(of(applyEdits(two, [rec('link', { role: 'Business Sponsor', toRole: 'Solution Architect', name: 'Tomas Reyl' })]), 'Executive Sponsor')).toBeUndefined();
  });
});
