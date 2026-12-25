// Saving what people record on the register: the rules, and that nothing typed can be read from the stored rows.
import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Sentence, Stakeholder, StakeholderRegister } from '../../../shared/types.ts';
import type { StakeholderChange } from '../../../shared/stakeholder-edit.ts';
import type { Ctx } from '../context.ts';
import { countsText, parseChanges, stakeholdersCsv } from './edits-api.ts';
import { applyChanges, deleteProjectEdits, editsStamp, loadEdits, typedStaff } from './edits-store.ts';
import { removedFromUploads } from '../../../shared/stakeholder-edit.ts';
import { applyEdits } from './overlay.ts';
import { saveCaptured } from './store.ts';

function row(p: Partial<Stakeholder>): Stakeholder {
  const mentions = p.name ? [{ docId: 'd1', docName: 'Notes.md', version: 1, sentenceId: 'd1:1', idx: 1, source: 'Owner', sentence: { id: 'd1:1', idx: 1, text: `Row ${p.name}` } as Sentence }] : [];
  return { key: '', nameStatus: p.name ? 'named' : 'none', ties: p.name ? [] : [{ kind: 'question', id: `Q-${p.role}`, text: 'When?' }], roles: p.role ? [p.role] : [], mentions, places: mentions.length, documents: mentions.map((m) => m.docName), ...p };
}
const REG: StakeholderRegister = { documents: [], restored: 0, stakeholders: [
  row({ name: 'Ilse Varga', role: 'Executive Sponsor', organisation: 'Quillmark' }), row({ name: 'Tomas Reyl', role: 'Business Analyst' }), row({ name: 'Greta Holm', role: 'Business Analyst' }),
  row({ role: 'Business Sponsor' }), row({ role: 'Release Manager' }), row({ role: 'Test Lead' }),
] };
const T1 = '2026-12-20T10:00:00.000Z'; const T2 = '2026-12-21T10:00:00.000Z';

function setup() {
  const db = new DatabaseSync(':memory:');
  const repo = { transaction: <T,>(fn: () => T): T => { db.exec('begin'); try { const r = fn(); db.exec('commit'); return r; } catch (e) { db.exec('rollback'); throw e; } } };
  const ctx = { db, dataDir: mkdtempSync(join(tmpdir(), 'forge-she-')), repo } as unknown as Pick<Ctx, 'db' | 'dataDir' | 'repo'>;
  const save = (changes: StakeholderChange[], now = T1, reg = REG, project = 'p1') => applyChanges(ctx, project, 'u-1', changes, reg, now);
  const show = (reg = REG) => applyEdits(reg, loadEdits(ctx, 'p1'));
  const at = (role: string, reg = REG) => show(reg).stakeholders.filter((s) => s.role === role);
  const raw = () => JSON.stringify(db.prepare('select * from stakeholder_edits').all());
  const refused = (changes: StakeholderChange[], reg = REG): { code: string; message: string; detail: unknown } => { try { save(changes, T1, reg); } catch (e) { return e as never; } throw new Error('was not refused'); };
  return { db, ctx, save, show, at, raw, refused };
}

describe('at rest', () => {
  it('no column holds a name, a role or an organisation, and the rows open again with the key', () => {
    const { save, raw, ctx, db } = setup();
    save([{ op: 'name', role: 'Release Manager', name: 'Odile Marsh', organisation: 'Fernhollow' }, { op: 'link', role: 'Business Sponsor', toRole: 'Executive Sponsor' }, { op: 'asked', role: 'Test Lead' },
      { op: 'correct', documentName: 'Tomas Reyl', name: 'Tomas Reyle', role: 'Lead Analyst', organisation: 'Brindlecote' }, { op: 'hide', documentName: 'Greta Holm' }]);
    expect(raw()).not.toMatch(/Odile|Marsh|Fernhollow|Sponsor|Manager|Lead|Reyl|Analyst|Brindle|Greta|Holm/i);
    expect((db.prepare('pragma table_info(stakeholder_edits)').all() as { name: string }[]).map((c) => c.name)).toEqual(['id', 'project_id', 'kind', 'iv', 'tag', 'ct', 'created_at', 'created_by', 'updated_at', 'updated_by']);
    expect(loadEdits(ctx, 'p1').map((e) => e.kind)).toEqual(['person', 'link', 'asked', 'correct', 'hide']);
    expect(loadEdits(ctx, 'p1')[0]).toMatchObject({ role: 'Release Manager', name: 'Odile Marsh', organisation: 'Fernhollow' });
    expect(loadEdits(ctx, 'p1')[0].id).toMatch(/^SE-[0-9a-f]{10}$/);
  });
  it('a row sealed with another key, or moved to another project, is skipped', () => {
    const { save, ctx, db } = setup();
    save([{ op: 'name', role: 'Release Manager', name: 'Odile Marsh' }]);
    expect(loadEdits({ ...ctx, dataDir: mkdtempSync(join(tmpdir(), 'forge-she-')) }, 'p1')).toEqual([]);
    db.prepare("update stakeholder_edits set project_id = 'p2'").run();
    expect(loadEdits(ctx, 'p2')).toEqual([]);
  });
  it('the stamp changes with every save, also within one millisecond', () => {
    const { save, ctx, db } = setup();
    const s0 = editsStamp(db, 'p1');
    const { saved } = save([{ op: 'name', role: 'Release Manager', name: 'Odile Marsh' }]); const s1 = editsStamp(db, 'p1');
    save([{ op: 'update', recordId: saved[0].id, name: 'Pavel Dunmore' }]); const s2 = editsStamp(db, 'p1');
    expect(new Set([s0, s1, s2]).size).toBe(3);
    deleteProjectEdits(ctx, 'p1'); expect(editsStamp(db, 'p1')).toBe(s0);
  });
});

describe('rules', () => {
  it('all or nothing, and the message names the change and the field, never the value', () => {
    const { refused, show, ctx } = setup();
    const e = refused([{ op: 'name', role: 'Release Manager', name: 'Odile Marsh' }, { op: 'name', role: 'Test Lead', name: 'odile@fernhollow.example' }]);
    expect(e).toMatchObject({ code: 'invalid', detail: { change: 2 } });
    expect(e.message).toBe('Change 2: Type a name only. Email addresses and web addresses are not kept here.');
    expect(loadEdits(ctx, 'p1')).toEqual([]); expect(show().gaps?.unnamed).toBe(3);
    for (const bad of [{ op: 'name', role: 'Test Lead', name: '   ' }, { op: 'name', role: 'Test Lead', name: '...' }, { op: 'name', role: 'Test Lead', name: 'Odile 555 0142' }, { op: 'name', role: 'Test Lead', name: 'Odile\nMarsh' },
      { op: 'name', role: 'Test Lead', name: 'Odile Marsh', organisation: 'www.fernhollow.example' }, { op: 'name', role: 'Zebra Keeper', name: 'Odile Marsh' }, { op: 'link', role: 'Test Lead', toRole: 'Zebra Keeper' }, { op: 'correct', documentName: 'Zebra Person', name: 'Odile Marsh' }] as StakeholderChange[]) {
      const r = refused([bad]);
      expect(r.code).toBe('invalid'); expect(r.message).toMatch(/^Change 1: /); expect(r.message).not.toMatch(/odile|fernhollow|zebra|0142/i);
    }
  });
  it('a typed name is always kept as typed, also when the documents have it under another role', () => {
    const { save, ctx, at } = setup();
    expect(save([{ op: 'name', role: 'Business Sponsor', name: 'ilse varga' }]).saved).toMatchObject([{ kind: 'person', op: 'name' }]);
    expect(loadEdits(ctx, 'p1')[0]).toMatchObject({ kind: 'person', name: 'ilse varga' }); expect(loadEdits(ctx, 'p1')[0].toRole).toBeUndefined();
    expect(at('Business Sponsor')).toMatchObject([{ name: 'ilse varga', nameSource: 'typed' }]);
  });
  it('a link keeps the name of the person at the time, and is refused for a role several people hold', () => {
    const { save, ctx, at, refused } = setup();
    save([{ op: 'link', role: 'Business Sponsor', toRole: 'Executive Sponsor' }]);
    expect(loadEdits(ctx, 'p1')[0]).toMatchObject({ kind: 'link', toRole: 'Executive Sponsor', name: 'Ilse Varga' });
    const boris = { ...REG, stakeholders: REG.stakeholders.map((s) => (s.name === 'Ilse Varga' ? row({ name: 'Boris Quill', role: 'Executive Sponsor' }) : s)) };
    expect(at('Business Sponsor', boris)).toMatchObject([{ name: 'Ilse Varga', nameSource: 'typed', edit: { linkBroken: { toRole: 'Executive Sponsor' } } }]);
    expect(refused([{ op: 'link', role: 'Test Lead', toRole: 'Business Analyst' }]).message).toBe('Change 1: Several people hold that role. Type the name instead.');
  });
  it('the same name or link twice for a role is one record; a second name is a second record', () => {
    const { save, ctx, at } = setup();
    const a = save([{ op: 'name', role: 'Release Manager', name: 'Odile Marsh' }, { op: 'name', role: 'release manager', name: 'odile marsh', organisation: 'Fernhollow' }]);
    expect(new Set(a.saved.map((s) => s.id)).size).toBe(1);
    save([{ op: 'link', role: 'Business Sponsor', toRole: 'Executive Sponsor' }, { op: 'link', role: 'Business Sponsor', toRole: 'Executive Sponsor' }, { op: 'name', role: 'Release Manager', name: 'Pavel Dunmore' }]);
    expect(loadEdits(ctx, 'p1')).toHaveLength(3);
    expect(at('Release Manager')).toMatchObject([{ name: 'Odile Marsh', organisation: 'Fernhollow' }, { name: 'Pavel Dunmore' }]);
  });
  it('a name clears the asked mark; asked is refused where there is a name', () => {
    const { save, refused, at, ctx } = setup();
    const asked = save([{ op: 'asked', role: 'Release Manager' }]).saved[0].id;
    expect(at('Release Manager')[0].edit?.asked?.at).toBe(T1);
    save([{ op: 'asked', role: 'Release Manager' }], T2);
    expect(at('Release Manager')[0].edit?.asked).toEqual({ recordId: asked, at: T2 });
    expect(save([{ op: 'name', role: 'Release Manager', name: 'Odile Marsh' }]).cleared).toEqual([asked]);
    expect(loadEdits(ctx, 'p1').map((e) => e.kind)).toEqual(['person']);
    expect(refused([{ op: 'asked', role: 'Release Manager' }]).message).toBe('Change 1: This role has a name. Clear the name first.');
    expect(refused([{ op: 'asked', role: 'Executive Sponsor' }]).code).toBe('invalid');
  });
  it('links: not to itself, not to nobody, not to a role that is only linked; a name typed in the same call counts', () => {
    const { save, refused, at } = setup();
    expect(refused([{ op: 'link', role: 'Business Sponsor', toRole: 'Business Sponsor' }]).message).toBe('Change 1: Choose a person who holds another role.');
    expect(refused([{ op: 'link', role: 'Business Sponsor', toRole: 'Test Lead' }]).message).toBe('Change 1: Choose a person who is named.');
    save([{ op: 'link', role: 'Business Sponsor', toRole: 'Executive Sponsor' }]);
    expect(refused([{ op: 'link', role: 'Test Lead', toRole: 'Business Sponsor' }]).message).toBe('Change 1: Choose a person who is named.');
    const r = save([{ op: 'name', role: 'Release Manager', name: 'Odile Marsh' }, { op: 'link', role: 'Test Lead', toRole: 'Release Manager' }]);
    expect(at('Test Lead')[0].name).toBe('Odile Marsh');
    save([{ op: 'remove', recordId: r.saved[0].id }]);
    expect(at('Test Lead')[0]).toMatchObject({ name: 'Odile Marsh', nameSource: 'typed', edit: { linkBroken: { toRole: 'Release Manager' } } });
    expect(refused([{ op: 'link', role: 'Release Manager', toRole: 'Test Lead' }]).message).toBe('Change 1: Choose a person who is named.');
  });
  it('update changes a typed name or organisation, and a blank organisation clears it', () => {
    const { save, refused, at, ctx } = setup();
    const id = save([{ op: 'name', role: 'Release Manager', name: 'Odile Marsh', organisation: 'Fernhollow' }]).saved[0].id;
    save([{ op: 'update', recordId: id, name: 'Odile Marche' }], T2);
    expect(at('Release Manager')).toMatchObject([{ name: 'Odile Marche', organisation: 'Fernhollow', edit: { recordId: id, setAt: T2 } }]);
    save([{ op: 'update', recordId: id, organisation: '' }]);
    expect(at('Release Manager')[0].organisation).toBeUndefined();
    save([{ op: 'update', recordId: id, name: 'Ilse Varga' }]);
    expect(loadEdits(ctx, 'p1')).toMatchObject([{ id, kind: 'person', name: 'Ilse Varga' }]);
    const link = save([{ op: 'link', role: 'Business Sponsor', toRole: 'Executive Sponsor' }]).saved[0].id;
    save([{ op: 'update', recordId: link, organisation: 'Fernhollow' }]); expect(at('Business Sponsor')).toMatchObject([{ nameSource: 'linked', organisation: 'Fernhollow' }]);
    save([{ op: 'update', recordId: link, name: 'Pavel Dunmore' }]); expect(at('Business Sponsor')).toMatchObject([{ name: 'Pavel Dunmore', nameSource: 'typed' }]);
    expect(at('Business Sponsor')[0].edit?.linkBroken).toBeUndefined();
    const asked = save([{ op: 'asked', role: 'Test Lead' }]).saved[0].id;
    expect(refused([{ op: 'update', recordId: asked, name: 'Odile Marsh' }]).code).toBe('invalid');
  });
  it('a record of another project, or none, is not found, and nothing is said about it', () => {
    const { save, refused, ctx } = setup();
    const id = save([{ op: 'name', role: 'Release Manager', name: 'Odile Marsh' }], T1, REG, 'p2').saved[0].id;
    for (const op of [{ op: 'update', recordId: id, name: 'Pavel Dunmore' }, { op: 'remove', recordId: id }, { op: 'both', recordId: id }, { op: 'remove', recordId: 'SE-zebra' }] as StakeholderChange[]) {
      const r = refused([op]); expect(r.code).toBe('not-found'); expect(r.message).not.toMatch(/SE-|Odile/);
    }
    expect(loadEdits(ctx, 'p2')).toHaveLength(1);
  });
  it('both: only on a conflict, and kept as a mark, not as the name', () => {
    const { save, refused, show, ctx } = setup();
    const id = save([{ op: 'name', role: 'Release Manager', name: 'Odile Marsh' }]).saved[0].id;
    expect(refused([{ op: 'both', recordId: id }]).code).toBe('invalid');
    const later: StakeholderRegister = { ...REG, stakeholders: REG.stakeholders.map((s) => (s.role === 'Release Manager' ? row({ name: 'Bruna Castell', role: 'Release Manager' }) : s)) };
    expect(show(later).gaps?.conflicts).toBe(1);
    save([{ op: 'both', recordId: id }], T2, later);
    expect(show(later).gaps?.conflicts).toBe(0); expect(show(later).stakeholders.find((s) => s.name === 'Odile Marsh')?.edit?.bothHold).toBe(true);
    expect(JSON.stringify(loadEdits(ctx, 'p1'))).not.toMatch(/Castell/i);
    save([{ op: 'update', recordId: id, name: 'Pavel Dunmore' }], T2, later);
    expect(show(later).gaps?.conflicts).toBe(1); // it was said about the earlier name
    expect(refused([{ op: 'name', role: 'Release Manager', name: 'Bruna Castell' }], later).message).toBe('Change 1: The documents already name this person for this role.');
  });
  it('one correction per person: later ones add to it, and back to the document removes it', () => {
    const { save, refused, show, ctx } = setup();
    expect(refused([{ op: 'correct', documentName: 'Ilse Varga', name: 'Ilse Varga', role: 'Executive Sponsor' }]).message).toMatch(/Nothing was changed/);
    save([{ op: 'correct', documentName: 'Ilse Varga', name: 'Ilse Vargha', role: 'Executive Sponsor', organisation: 'Quillmark' }]);
    save([{ op: 'correct', documentName: 'Ilse Varga', organisation: 'Quillmark Ltd' }]);
    expect(loadEdits(ctx, 'p1')).toHaveLength(1);
    const s = show().stakeholders.find((x) => x.name === 'Ilse Vargha')!;
    expect(s.organisation).toBe('Quillmark Ltd'); expect(s.edit?.correction).toMatchObject({ nameWas: 'Ilse Varga', organisationWas: 'Quillmark' }); expect(s.edit?.correction?.roleWas).toBeUndefined();
    save([{ op: 'correct', documentName: 'Ilse Varga', name: 'Ilse Varga', organisation: 'Quillmark' }]);
    expect(loadEdits(ctx, 'p1')).toEqual([]);
  });
  it('leaving out: once per entry, refused for a role with a name, and removing the record brings it back', () => {
    const { save, refused, show } = setup();
    const a = save([{ op: 'hide', role: 'Test Lead' }, { op: 'hide', role: 'Test Lead' }, { op: 'hide', documentName: 'Greta Holm' }]);
    expect(new Set(a.saved.map((s) => s.id)).size).toBe(2);
    expect(show().hidden?.map((h) => h.label).sort()).toEqual(['Greta Holm', 'Test Lead']);
    expect(refused([{ op: 'hide', role: 'Executive Sponsor' }]).code).toBe('invalid');
    save([{ op: 'name', role: 'Release Manager', name: 'Odile Marsh' }]);
    expect(refused([{ op: 'hide', role: 'Release Manager' }]).code).toBe('invalid');
    save([{ op: 'remove', recordId: a.saved[0].id }, { op: 'remove', recordId: a.saved[2].id }]);
    expect(show().hidden).toEqual([]); expect(show().stakeholders).toHaveLength(6);
  });
  it('a role whose link is broken still has a name: clear it before leaving the role out', () => {
    const { save, refused } = setup();
    const r = save([{ op: 'name', role: 'Release Manager', name: 'Odile Marsh' }, { op: 'link', role: 'Test Lead', toRole: 'Release Manager' }]);
    save([{ op: 'remove', recordId: r.saved[0].id }]);
    for (const c of [{ op: 'hide', role: 'Test Lead' }, { op: 'asked', role: 'Test Lead' }] as StakeholderChange[]) expect(refused([c]).code).toBe('invalid');
    save([{ op: 'remove', recordId: r.saved[1].id }, { op: 'hide', role: 'Test Lead' }]);
  });
  it('a correction or left-out entry made under a short form is changed, not doubled, and can be removed when unmatched', () => {
    const { save, show, ctx } = setup();
    const named = (name?: string): StakeholderRegister => ({ ...REG, stakeholders: name ? [row({ name, role: 'Release Manager' })] : [] });
    const id = save([{ op: 'correct', documentName: 'D. Whitfield', name: 'Dana Whitfeld' }], T1, named('D. Whitfield')).saved[0].id;
    const hid = save([{ op: 'hide', documentName: 'D. Whitfield' }], T1, named('D. Whitfield')).saved[0].id;
    expect(save([{ op: 'correct', documentName: 'Dana Whitfield', organisation: 'Quillmark' }], T2, named('Dana Whitfield')).saved[0].id).toBe(id);
    expect(save([{ op: 'hide', documentName: 'Dana Whitfield' }], T2, named('Dana Whitfield')).saved[0].id).toBe(hid);
    expect(loadEdits(ctx, 'p1')).toMatchObject([{ documentName: 'Dana Whitfield', name: 'Dana Whitfeld', organisation: 'Quillmark' }, { id: hid }]);
    expect(show(named()).hidden?.map((x) => [x.recordId, x.kind]).sort()).toEqual([[id, 'unmatched'], [hid, 'unmatched']].sort());
    expect(stakeholdersCsv(show(named()))).not.toContain('Whitf');
    save([{ op: 'remove', recordId: id }, { op: 'remove', recordId: hid }], T2, named()); expect(show(named()).hidden).toEqual([]);
  });
  it('clearing deletes the row', () => {
    const { save, raw } = setup();
    const id = save([{ op: 'name', role: 'Release Manager', name: 'Odile Marsh' }]).saved[0].id;
    save([{ op: 'remove', recordId: id }]); expect(raw()).toBe('[]');
  });
});

describe('names for the scrubber', () => {
  it('typed and corrected names, never organisations, and never a role title a person typed', () => {
    const { save, ctx } = setup();
    saveCaptured(ctx, 'p1', 'd1', 1, [{ docId: 'd1', version: 1, sentenceId: 'd1:1', idx: 1, name: 'Ilse Varga', role: 'Executive Sponsor', source: 'Owner' }]);
    save([{ op: 'name', role: 'Release Manager', name: 'Odile Marsh', organisation: 'Fernhollow' }, { op: 'correct', documentName: 'Ilse Varga', name: 'Ilse Vargha', role: 'Fernhollow Champion' }, { op: 'name', role: 'Fernhollow Champion', name: 'Pavel Dunmore' }, { op: 'link', role: 'Business Sponsor', toRole: 'Release Manager' }]);
    expect(typedStaff(ctx, 'p1')).toEqual([{ name: 'Odile Marsh', role: 'Release Manager' }, { name: 'Ilse Vargha', role: 'Executive Sponsor' }, { name: 'Pavel Dunmore' }, { name: 'Odile Marsh', role: 'Business Sponsor' }]);
  });
  it('only what reads as a person\'s name', () => {
    const { save, ctx } = setup();
    save(['Core Systems', 'Claims File', 'Odile', 'odile marsh'].map((name) => ({ op: 'name', role: 'Release Manager', name })));
    expect(typedStaff(ctx, 'p1')).toEqual([{ name: 'Odile Marsh', role: 'Release Manager' }]);
  });
});

describe('request, audit words and CSV', () => {
  it('takes only the changes of the contract, and says which one is wrong without repeating it', () => {
    expect(parseChanges({ changes: [{ op: 'asked', role: 'Test Lead' }] })).toEqual({ changes: [{ op: 'asked', role: 'Test Lead' }] });
    expect(parseChanges({ changes: [{ op: 'asked', role: 'x' }, { op: 'name', role: 'x', name: 'Odile', email: 'o@x.example' }] })).toEqual({ refused: 'Change 2: This is not a change the register knows.', change: 2 });
    for (const body of [undefined, {}, { changes: [] }, { changes: 'Odile' }, { changes: Array(51).fill({ op: 'asked', role: 'x' }) }, { changes: [{ op: 'hide', role: 'x', documentName: 'y' }] }]) expect(parseChanges(body)).toHaveProperty('refused');
  });
  it('audit detail: kinds, counts and ids', () => {
    expect(countsText({ saved: [{ id: 'SE-1', kind: 'person', op: 'name' }, { id: 'SE-2', kind: 'person', op: 'name' }, { id: 'SE-3', kind: 'asked', op: 'asked' }], cleared: ['SE-0'] }))
      .toBe('Stakeholder register: 3 changes (2 names typed, 1 marked as asked, 1 earlier mark cleared with them). Records SE-1, SE-2, SE-3, SE-0.');
  });
  it('CSV: says where each name comes from, leaves out hidden entries and stops formulas', () => {
    const { save, show } = setup();
    save([{ op: 'name', role: 'Release Manager', name: 'Odile "Odd" Marsh' }, { op: 'hide', documentName: 'Greta Holm' }, { op: 'asked', role: 'Test Lead' }]);
    const r = show(); r.stakeholders[0].organisation = '=1+1';
    const csv = stakeholdersCsv(r);
    expect(csv.startsWith('\uFEFF"Name","Name comes from","Role"')).toBe(true);
    expect(csv).toContain('"Odile ""Odd"" Marsh","Typed here","Release Manager"'); expect(csv).toContain('"Typed on 2026-12-20"'); expect(csv).toContain('"Asked on 2026-12-20"');
    expect(csv).toContain(`"'=1+1"`); expect(csv).not.toContain('Greta');
  });
});
