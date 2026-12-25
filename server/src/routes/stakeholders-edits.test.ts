// The register's changes over HTTP, with real uploads: who may save, what is stored and audited, what a later document
// does to a typed name, and that no typed value reaches a log, an audit line or a model request. All names are invented.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Stakeholder, StakeholderRegister } from '../../../shared/types.ts';
import { seedProject, startHarness, type Harness } from '../decisions/test-fixtures.ts';
import { loadGraph } from '../docs/graph.ts';
import { holderOf, roleDirectory } from '../docs/renderers/delivery.ts';
import { cacheStats } from '../waitmap/cache.ts';
import { roleChecker } from './quality-derived.ts';
import { nameGuard } from '../waitmap/parties.ts';
import { actionWords } from '../tracematrix/audit-words.ts';

const ROLE = 'Security Officer'; // a question is addressed to it and no document names anybody
const TYPED = 'Odalys Brennick';
const TYPED_FORMS = /odalys|brennick|fernhollow/i;
let h: Harness; let key: string; let pid: string; let logged: string[];

beforeEach(async () => {
  logged = [];
  for (const m of ['log', 'warn', 'error', 'info'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(' ')); });
  h = await startHarness('sh-edits', ['intake', 'plan', 'waitmap', 'decisions']);
  const p = await seedProject(h, 'Register changes'); key = p.key; pid = p.id;
}, 60_000);
afterEach(async () => { await h.close(); vi.restoreAllMocks(); });

const get = async (as = 'viewer'): Promise<StakeholderRegister> => { const r = await h.call('GET', `/api/projects/${key}/stakeholders`, { as }); expect(r.status).toBe(200); return r.json; };
const save = (changes: unknown[], as = 'author') => h.call('POST', `/api/projects/${key}/stakeholders/edits`, { as, body: { changes } });
const csv = async (as = 'viewer') => { const r = await fetch(`${h.base}/api/projects/${key}/stakeholders/export.csv`, { headers: { Cookie: h.jars[as] } }); return { status: r.status, text: await r.text(), file: r.headers.get('content-disposition') }; };
const inRole = (r: StakeholderRegister, role = ROLE): Stakeholder[] => r.stakeholders.filter((s) => s.role === role);
const stored = () => h.ctx.db.prepare('select * from stakeholder_edits').all();
const audit = () => h.ctx.db.prepare("select action, target, detail from audit where action like 'stakeholders.%' or action like 'intake.%'").all() as { action: string; target: string; detail: string }[];
const sentences = () => JSON.stringify(h.ctx.db.prepare('select * from sentences').all());
const notes = (line: string) => `# Planning notes\n\n${line}\n\n## Discussion\n\nThe team reviewed the transfer scope.\n`;

describe('saving', () => {
  it('author and admin save, reviewer and viewer cannot, and nobody can without signing in', async () => {
    const change = [{ op: 'name', role: ROLE, name: TYPED, organisation: 'Fernhollow' }];
    for (const as of ['reviewer', 'viewer']) expect((await save(change, as)).status).toBe(403);
    expect((await h.call('POST', `/api/projects/${key}/stakeholders/edits`, { body: { changes: change } })).status).toBe(401);
    expect(stored()).toEqual([]);
    const r = await save(change);
    expect(r.status).toBe(200);
    expect(inRole(r.json)).toMatchObject([{ name: TYPED, nameSource: 'typed', organisation: 'Fernhollow', ties: [{ kind: 'question' }] }]);
    for (const as of ['reviewer', 'viewer']) expect(inRole(await get(as))[0].name).toBe(TYPED);
    expect((await save([{ op: 'update', recordId: inRole(r.json)[0].edit!.recordId, name: 'Odalys Brennicke' }], 'admin')).status).toBe(200);
    expect(inRole(await get())[0].name).toBe('Odalys Brennicke');
  });

  it('no audit line, log line or error holds what was typed, and a GET writes no record', async () => {
    await save([{ op: 'name', role: ROLE, name: TYPED, organisation: 'Fernhollow' }]);
    const bad = await save([{ op: 'name', role: ROLE, name: 'odalys@fernhollow.example' }]);
    expect(bad).toMatchObject({ status: 400, json: { error: { code: 'invalid', detail: { change: 1 } } } });
    const odd = await save([{ op: 'name', role: ROLE, name: TYPED, email: 'x' }]);
    const none = await save([{ op: 'remove', recordId: 'SE-odalys' }]);
    expect(none.status).toBe(404);
    expect(JSON.stringify([bad.json, odd.json, none.json])).not.toMatch(TYPED_FORMS);
    const before = JSON.stringify(stored());
    await get(); const file = await csv();
    expect(JSON.stringify(stored())).toBe(before);
    expect(file).toMatchObject({ status: 200, file: `attachment; filename="${key}-stakeholders.csv"` }); expect(file.text).toContain(TYPED);
    const lines = audit();
    expect(lines.filter((a) => a.action === 'stakeholders.edit')).toHaveLength(1);
    expect(lines.find((a) => a.action === 'stakeholders.edit')!.detail).toMatch(/^Stakeholder register: 1 change \(1 name typed\)\. Record SE-[0-9a-f]{10}\.$/);
    expect(lines.filter((a) => a.action === 'stakeholders.export')).toHaveLength(1);
    expect(JSON.stringify(lines)).not.toMatch(TYPED_FORMS); expect(JSON.stringify(lines.filter((a) => a.action === 'stakeholders.edit'))).not.toContain(ROLE);
    expect(before).not.toMatch(TYPED_FORMS); expect(logged.join('\n')).not.toMatch(TYPED_FORMS);
    expect(actionWords('stakeholders.edit')).toBe('Changed the stakeholder register'); expect(actionWords('stakeholders.export')).toBe('Downloaded the stakeholder register');
  });

  it('a refused change saves and audits nothing', async () => {
    expect((await save([{ op: 'name', role: ROLE, name: TYPED }, { op: 'name', role: 'Nobody At All', name: TYPED }])).status).toBe(400);
    expect(stored()).toEqual([]); expect(audit().some((a) => a.action === 'stakeholders.edit')).toBe(false);
  });

  it('a record of another project is not found', async () => {
    const id = inRole((await save([{ op: 'name', role: ROLE, name: TYPED }])).json)[0].edit!.recordId!;
    const other = (await h.call('POST', '/api/projects', { as: 'admin', body: { name: 'Another project' } })).json.key;
    expect((await h.call('POST', `/api/projects/${other}/stakeholders/edits`, { as: 'author', body: { changes: [{ op: 'remove', recordId: id }] } })).status).toBe(404);
    expect(stored()).toHaveLength(1);
  });

  it('a database from before this table works, and deleting the project deletes its records', async () => {
    h.ctx.db.exec('drop table stakeholder_edits');
    expect(inRole(await get())[0].nameStatus).toBe('none'); expect(stored()).toEqual([]);
    expect((await save([{ op: 'asked', role: ROLE }])).status).toBe(200); expect(stored()).toHaveLength(1);
    h.ctx.repo.deleteProject(pid); expect(stored()).toEqual([]);
  });
});

describe('documents uploaded afterwards', () => {
  it('a typed name is taken out of the stored text and replaced by the role', async () => {
    await save([{ op: 'name', role: ROLE, name: TYPED, organisation: 'Fernhollow' }]);
    await h.upload(key, 'notes.md', notes(`The scope was agreed with ${TYPED} on Monday, and Brennick will confirm the key.`));
    expect(sentences()).not.toMatch(/odalys|brennick/i); expect(sentences()).toContain(`[Staff: ${ROLE}]`);
    expect(inRole(await get())).toMatchObject([{ name: TYPED, nameSource: 'typed' }]);
  });

  it('a name typed in small letters or capitals is taken out as documents write it', async () => {
    for (const name of ['odalys brennick', 'ODALYS BRENNICK']) {
      const r = await save([{ op: 'name', role: ROLE, name }]);
      expect(inRole(r.json)[0].name).toBe(name);
      await h.upload(key, `${name === name.toLowerCase() ? 'a' : 'b'}.md`, notes('The scope was agreed with Odalys Brennick on Monday.'));
      expect(sentences()).not.toMatch(/odalys|brennick/i);
      await save([{ op: 'remove', recordId: inRole(r.json)[0].edit!.recordId }]);
    }
  });

  it('a document that names somebody else leaves the typed name, says so, and a person settles it', async () => {
    await save([{ op: 'name', role: ROLE, name: TYPED }]);
    const before = JSON.stringify(stored());
    expect((await h.upload(key, 'notes.md', notes(`Attendees: Corwin Haldane (${ROLE}), Petra Lindqvist (Data Lead)`))).status).toBe(201);
    expect(JSON.stringify(stored())).toBe(before);
    const r = await get();
    expect(r.gaps?.conflicts).toBe(1);
    expect(inRole(r).map((s) => s.name).sort()).toEqual(['Corwin Haldane', TYPED]);
    const typed = inRole(r).find((s) => s.name === TYPED)!;
    expect(typed.edit?.conflict).toEqual({ documentNames: ['Corwin Haldane'], documents: ['notes.md'] });
    expect(roleDirectory(loadGraph(h.ctx, pid)).get('security officer')?.names.sort()).toEqual(['Corwin Haldane', TYPED]); // documents print both
    const both = await save([{ op: 'both', recordId: typed.edit!.recordId }]);
    expect(both.json.gaps.conflicts).toBe(0); expect(inRole(both.json)).toHaveLength(2);
    const cleared = await save([{ op: 'remove', recordId: typed.edit!.recordId }]);
    expect(inRole(cleared.json).map((s) => s.name)).toEqual(['Corwin Haldane']);
  });

  it('a conflict names only the documents that give the other name, not those that only name the role', async () => {
    await h.upload(key, 'roles.md', notes(`Attendees: ${ROLE}, Petra Lindqvist (Data Lead)`));
    await save([{ op: 'name', role: ROLE, name: TYPED }]);
    await h.upload(key, 'notes.md', notes(`Attendees: Corwin Haldane (${ROLE})`));
    const rows = inRole(await get());
    expect(rows.find((s) => s.name === 'Corwin Haldane')!.documents).toEqual(['notes.md', 'roles.md']);
    expect(rows.find((s) => s.name === TYPED)!.edit?.conflict?.documents).toEqual(['notes.md']);
  });

  it('a document that names the same person agrees; deleting it leaves the typed name', async () => {
    await save([{ op: 'name', role: ROLE, name: TYPED }]);
    const up = await h.upload(key, 'notes.md', notes(`Attendees: ${TYPED} (${ROLE}), Petra Lindqvist (Data Lead)`));
    const r = await get();
    expect(inRole(r)).toMatchObject([{ name: TYPED, edit: { agrees: {} } }]); expect(inRole(r)[0].nameSource).toBeUndefined();
    expect((await h.call('DELETE', `/api/projects/${key}/docs/${up.json.doc.id}`, { as: 'author' })).status).toBe(200);
    expect(inRole(await get())).toMatchObject([{ name: TYPED, nameSource: 'typed' }]);
  });

  it('a name that a document has under another role stays that person, whatever later documents say', async () => {
    const one = await h.upload(key, 'one.md', notes('Attendees: Petra Lindqvist (IT Director)'));
    await save([{ op: 'name', role: ROLE, name: 'Petra Lindqvist' }]);
    expect(inRole(await get())).toMatchObject([{ name: 'Petra Lindqvist', nameSource: 'typed' }]);
    await h.upload(key, 'two.md', notes('Attendees: Boris Quillon (IT Director)'));
    expect(inRole(await get()).map((s) => s.name)).toEqual(['Petra Lindqvist']);
    await h.call('DELETE', `/api/projects/${key}/docs/${one.json.doc.id}`, { as: 'author' });
    expect(inRole(await get())).toMatchObject([{ name: 'Petra Lindqvist', nameSource: 'typed' }]);
  });

  it('a link keeps its person when the document goes and somebody else is named', async () => {
    const one = await h.upload(key, 'one.md', notes('Attendees: Petra Lindqvist (IT Director)'));
    const r = await save([{ op: 'link', role: ROLE, toRole: 'IT Director' }]);
    expect(inRole(r.json)).toMatchObject([{ name: 'Petra Lindqvist', nameSource: 'linked' }]);
    await h.upload(key, 'two.md', notes('Attendees: Boris Quillon (IT Director)'));
    expect(inRole(await get())).toMatchObject([{ name: 'Petra Lindqvist', nameSource: 'linked' }]);
    await h.call('DELETE', `/api/projects/${key}/docs/${one.json.doc.id}`, { as: 'author' });
    expect(inRole(await get())).toMatchObject([{ name: 'Petra Lindqvist', nameSource: 'typed', edit: { linkBroken: { toRole: 'IT Director' } } }]);
  });

  it('a correction survives the full name in a later document, and deleting and uploading the same file', async () => {
    const line = notes('Attendees: D. Whitfield (Release Manager), Corwin Haldane (Data Lead)');
    const one = await h.upload(key, 'one.md', line);
    const id = (await save([{ op: 'correct', documentName: 'D. Whitfield', name: 'Dana Whitfeld' }])).json.stakeholders.find((s: Stakeholder) => s.name === 'Dana Whitfeld').edit.correction.recordId;
    const two = await h.upload(key, 'two.md', notes('Attendees: Dana Whitfield (Release Manager)'));
    const corrected = async () => (await get()).stakeholders.find((s) => s.edit?.correction)?.name;
    expect(await corrected()).toBe('Dana Whitfeld');
    for (const d of [two, one]) expect((await h.call('DELETE', `/api/projects/${key}/docs/${d.json.doc.id}`, { as: 'author' })).status).toBe(200);
    expect(stored()).toHaveLength(1); expect((await get()).hidden).toMatchObject([{ recordId: id, kind: 'unmatched', label: 'D. Whitfield' }]);
    expect((await csv()).text).not.toMatch(/whitf/i);
    expect(audit().filter((a) => a.action === 'intake.doc-delete').map((a) => a.detail).join()).not.toMatch(/stakeholder|whitf/i);
    await h.upload(key, 'one.md', line);
    expect(await corrected()).toBe('Dana Whitfeld'); expect((await get()).hidden).toEqual([]);
  });

  it('a typed value that is not a person\'s name changes no word of a later document and masks nothing', async () => {
    await save([{ op: 'name', role: ROLE, name: 'Core Systems' }, { op: 'name', role: ROLE, name: 'Claims File' }]);
    await h.upload(key, 'notes.md', notes('Core Systems shall reject a Claims File with no header.'));
    expect(sentences()).toContain('Core Systems shall reject a Claims File with no header.');
    expect(nameGuard(loadGraph(h.ctx, pid), h.ctx.db).mask('Core Systems sends the Claims File.')).toBe('Core Systems sends the Claims File.');
    expect((await save([{ op: 'name', role: ROLE, name: 'To be confirmed' }])).json.error.message).toBe('Change 1: Leave the name empty, or mark the role as asked.');
  });

  it('a transcript with the typed person speaking does not record the typed role as read from a document', async () => {
    await save([{ op: 'name', role: ROLE, name: TYPED }]);
    const up = await h.upload(key, 'call.vtt', `WEBVTT\n\n00:00:01.000 --> 00:00:05.000\n<v ${TYPED}>We agreed the key is changed every quarter.</v>\n\n00:00:06.000 --> 00:00:09.000\n<v Corwin Haldane>Thanks, I will update the tracker.</v>\n`);
    expect(up.status).toBe(201);
    expect(sentences()).not.toMatch(/odalys|brennick|haldane/i);
    const id = inRole(await get()).find((s) => s.nameSource === 'typed')!.edit!.recordId;
    const after = (await save([{ op: 'remove', recordId: id }])).json as StakeholderRegister;
    expect(inRole(after).every((s) => s.nameStatus === 'none')).toBe(true);
  });
});

describe('who else reads the register', () => {
  it('the Quality gate hint gives names as documents read them, never typed, linked or corrected ones', async () => {
    const role = 'Cutover Harbour Planner'; const near = 'Cutover Harbour Plannr';
    await h.upload(key, 'notes.md', notes(`Attendees: Corwin Haldane (${role})`));
    const hint = () => roleChecker(h.ctx, pid)(near);
    expect(hint()).toEqual({ named: false, closest: role, closestName: 'Corwin Haldane' });
    await save([{ op: 'correct', documentName: 'Corwin Haldane', name: TYPED }]);
    expect(hint()).toEqual({ named: false, closest: role, closestName: 'Corwin Haldane' });
    const open = 'Vessel Tide Manager';
    await h.upload(key, 'roles.md', notes(`Attendees: ${open}, Petra Lindqvist (Data Lead)`));
    const r = await save([{ op: 'name', role: open, name: 'Odile Marsh' }]);
    expect(inRole(r.json, open)).toMatchObject([{ name: 'Odile Marsh', nameSource: 'typed', places: 1 }]);
    expect(roleChecker(h.ctx, pid)('Vessel Tide Managr')).toEqual({ named: false, closest: open });
  });

  it('the RACI directory gives the typed name for the role, and nothing after it is cleared', async () => {
    const id = inRole((await save([{ op: 'name', role: ROLE, name: TYPED }])).json)[0].edit!.recordId;
    expect(roleDirectory(loadGraph(h.ctx, pid)).get('security officer')?.names).toEqual([TYPED]);
    expect(holderOf(loadGraph(h.ctx, pid), ROLE)?.names).toEqual([TYPED]);
    await save([{ op: 'remove', recordId: id }]);
    expect(roleDirectory(loadGraph(h.ctx, pid)).get('security officer')?.names ?? []).toEqual([]);
  });

  it('the name guard of Who waits on whom knows typed, corrected and left out names', async () => {
    await h.upload(key, 'notes.md', notes('Attendees: Corwin Haldane (Data Lead), Petra Lindqvist (Release Manager)'));
    await save([{ op: 'name', role: ROLE, name: TYPED }, { op: 'correct', documentName: 'Corwin Haldane', name: 'Corwin Haldayne' }, { op: 'hide', documentName: 'Petra Lindqvist' }]);
    const guard = nameGuard(loadGraph(h.ctx, pid), h.ctx.db);
    expect(guard.mask(`Ask ${TYPED}, Corwin Haldane, Corwin Haldayne and Petra Lindqvist.`)).not.toMatch(/odalys|haldane|haldayne|petra/i);
  });

  it('the kept map of Who waits on whom is built again after a change', async () => {
    const read = async () => { const n = cacheStats.builds; expect((await h.call('GET', `/api/projects/${key}/wait-map`, { as: 'viewer' })).status).toBe(200); return cacheStats.builds - n; };
    await read(); expect(await read()).toBe(0);
    await save([{ op: 'name', role: ROLE, name: TYPED }]);
    expect(await read()).toBe(1); expect(await read()).toBe(0);
  });

  it('a model request made from the project holds no typed name', async () => {
    await save([{ op: 'name', role: ROLE, name: TYPED, organisation: 'Fernhollow' }]);
    await h.upload(key, 'call.vtt', '\uFEFFWEBVTT\n\n00:00:01.000 --> 00:00:05.000\n<v Corwin Haldane>We agreed with Odalys Brennick that the acknowledgement file goes back within 30 minutes of receipt.</v>\n');
    h.setProvider('claude' as never);
    await h.call('POST', `/api/projects/${key}/decisions/read`, { as: 'author', body: {} });
    expect(h.seen.length).toBeGreaterThan(0);
    expect(JSON.stringify(h.seen)).not.toMatch(TYPED_FORMS);
  });
});
