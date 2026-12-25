// Import and store (design 2, 3.2 to 3.5): what one import writes, capability resolution, descoped inheritance, the
// replacement matching and what a replacement keeps, the saved mapping, and the 5,000 row budget.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { BLUEPRINT, REGISTER_ROWS, largeWorkbookBytes, registerFixture, registerWorkbook, rid, seedLargeRegister, seedRegister, type RegisterFixture } from './fixture.ts';
import { checkMapping, confirmImport, detect, discardPending, ImportError, matchRows, putMapping, resolveCapability, stagePendingImport } from './importer.ts';
import { readWorkbook } from './workbook.ts';
import { getImport, getRev, listImports, loadRegister, loadRowRecords, nextRowNumber, registerMode, sha256, tableCounts, undecided } from './store.ts';
import { descopedBy, inScope } from '../../../shared/reqregister.ts';

let fx: RegisterFixture;
beforeEach(() => { fx = registerFixture(); });
afterEach(() => fx.close());

const actor = { userId: 'u-test', role: 'author' };
const bytesOf = async (wb: ExcelJS.Workbook) => Buffer.from(await wb.xlsx.writeBuffer());

describe('a first import', () => {
  it('writes one row per register row, word for word, with ids in sheet order', async () => {
    const r = await seedRegister(fx.ctx, fx.pid);
    expect(r).toMatchObject({ rows: 62, capabilities: 30, flows: 8, first: true });
    const reg = loadRegister(fx.ctx.db, fx.pid);
    expect(reg.rows.map((x) => x.id)).toEqual(REGISTER_ROWS.map((_, i) => rid(i + 1)));
    reg.rows.forEach((row, i) => {
      const want = REGISTER_ROWS[i][3];
      expect(row.requirement).toBe(want.trim());
      expect(row.requirementRaw).toBe(want);
      expect(row.textHash).toBe(sha256(row.requirement));
    });
    expect(reg.rows[50].requirement).toBe('The mail room shall scan paper claims each day.\nEach scanned claim shall show:\n- the member ID\n- the provider ID\n- the date received');
    expect(reg.rows[49].requirement.startsWith('=')).toBe(true);
    expect(reg.rows[4]).toMatchObject({ solutionRaw: 'Dev', solutionText: 'Dev', solution: 'dev' }); // " Dev " trimmed at import
    expect(reg.rows[2]).toMatchObject({ solutionText: 'DEV', solution: 'dev', solutionSetByRole: null });
    expect(reg.rows[16]).toMatchObject({ solutionText: 'Development', solution: null });
    expect(reg.rows[56]).toMatchObject({ solutionText: '', solution: null });
    expect(reg.rows.every((x) => !x.trimmed)).toBe(true);
    expect(reg.flows.map((f) => f.ref)).toEqual(['FL-01', 'FL-02', 'FL-03', 'FL-04', 'FL-05', 'FL-06', 'FL-07', 'FL-08']);
    expect(reg.flows[7].link).toBe('https://files.example.test/vcdp/flows/FL-08-remittance.vsdx');
    expect(registerMode(fx.ctx.db, fx.pid)).toEqual({ register: true, sharedJira: true, teamLabel: '' });
    expect(getRev(fx.ctx.db, fx.pid)).toBeGreaterThan(0);
    const imp = getImport(fx.ctx.db, fx.pid, 'active')!;
    expect(existsSync(imp.rawPath)).toBe(true);
    expect(imp.rawPath.replace(/\\/g, '/')).toContain(`/register/${fx.pid}/`);
  });

  it('resolves each row\'s capability by Blueprint, then Capability, then an exact title', async () => {
    await seedRegister(fx.ctx, fx.pid);
    const reg = loadRegister(fx.ctx.db, fx.pid);
    const cap = (n: number) => reg.rows[n - 1].capabilityNo;
    expect(cap(1)).toBe('1.1.1');
    expect(cap(12)).toBe('1.1.2');
    expect(cap(19)).toBe('1'); // a level 1 capability
    expect(cap(39)).toBe('2.3.1'); // number only
    expect(cap(40)).toBe('2.4.1'); // not on the map: kept, the check says so
    expect(cap(61)).toBe('3.3.1'); // the Capability column holds a title
    expect(cap(62)).toBeNull();
    const caps = [{ number: '1', title: 'Alpha' }, { number: '2', title: 'alpha' }, { number: '3', title: 'Beta' }];
    expect(resolveCapability('', 'beta', caps)).toBe('3');
    expect(resolveCapability('', 'Alpha', caps)).toBeNull(); // two titles match: none is chosen
    expect(resolveCapability('Beta', '1 Alpha', caps)).toBe('1'); // a number in Capability wins over a title in Blueprint
  });

  it('reads descoped nodes, inherits descoped below them and lists the undecided rows', async () => {
    await seedRegister(fx.ctx, fx.pid);
    const reg = loadRegister(fx.ctx.db, fx.pid);
    const c = (n: string) => reg.capabilityIndex.get(n)!;
    expect(c('1.3')).toMatchObject({ struck: true, descoped: true, descopedWith: '1.3' });
    expect(c('1.3.1')).toMatchObject({ struck: false, descoped: true, descopedWith: '1.3' });
    expect(c('1.2.2')).toMatchObject({ struck: true, descoped: true, descopedWith: '1.2.2' });
    expect(c('2.3.2')).toMatchObject({ partlyStruck: true, descoped: false, title: 'Referral authorisation and appeals' });
    expect(c('2.1.1.1')).toMatchObject({ level: 4, parent: '2.1.1' });
    expect(inScope(reg.capabilities, '1.3.2')).toBe(false);
    expect(descopedBy(reg.capabilities, '1.2.2')).toBe('1.2.2');
    expect(reg.rows.filter((r) => undecided(reg.capabilities, r)).map((r) => r.id)).toEqual([rid(16), rid(18)]);
  });
});

describe('replacing the register', () => {
  it('matches by text, keeps what people decided, marks the rest gone and gives new rows new ids', async () => {
    await seedRegister(fx.ctx, fx.pid);
    const db = fx.ctx.db;
    // what people did on the first import
    db.prepare("update reqreg_row set solution_text = 'Dev', solution_set_by_role = 'author', solution_set_at = 'x' where project_id = ? and id = ?").run(fx.pid, rid(2));
    // row 4: a Solution set in Forge whose sheet cell does not change in the newer copy (it stays)
    db.prepare("update reqreg_row set solution_text = 'Config', solution_set_by_role = 'admin', solution_set_at = 'y' where project_id = ? and id = ?").run(fx.pid, rid(4));
    db.prepare("update reqreg_row set excluded = 1, excluded_reason = 'later' where project_id = ? and id = ?").run(fx.pid, rid(16));
    db.prepare("update reqreg_row set capability_override = '1.1.1', jira_key = 'VCDP-18' where project_id = ? and id = ?").run(fx.pid, rid(18));
    db.prepare("insert into reqreg_feature (project_id, id, anchor, seq, name, created_at, updated_at) values (?, 'F-1.1.1-01', '1.1.1', 1, 'Intake', 'x', 'x')").run(fx.pid);
    for (const n of [1, 3, 5]) db.prepare("insert into reqreg_feature_row (project_id, row_id, feature_id) values (?, ?, 'F-1.1.1-01')").run(fx.pid, rid(n));

    // the newer copy: row 3 reworded, row 5 deleted, a new row at the end, row 2's Solution and row 7's notes changed
    const wb = registerWorkbook();
    const reg = wb.getWorksheet('Register')!;
    reg.getCell('D6').value = 'The system shall reject an enrollment application with no member date of birth.';
    reg.spliceRows(8, 1);
    reg.getCell('E5').value = 'config';
    reg.getCell('J9').value = 'A note added in the newer copy.';
    reg.getRow(80).values = ['Enrollment', '1.1.2 Eligibility verification', 'BRD 3.9', 'The system shall keep eligibility history for seven years.', 'Dev'];
    const preview = await stagePendingImport(db, fx.ctx.dataDir, fx.pid, await bytesOf(wb), 'register v2.xlsx', actor);
    expect(preview.mappingSource).toBe('saved');
    expect(preview.replacement).toEqual({
      stay: 60, added: 2, gone: 2, goneIds: [rid(3), rid(5)],
      featuresLosingRows: [{ featureId: 'F-1.1.1-01', name: 'Intake', losing: 2, remaining: 1 }],
      solutionResets: 1, dismissalsLapsing: 0, rowsWithLapsingDismissals: 0, writeback: null,
    });
    expect(loadRegister(db, fx.pid).rows).toHaveLength(62); // nothing changed before the confirm

    const r = await confirmImport(db, fx.pid, actor);
    expect(r).toMatchObject({ first: false, rows: 62, stay: 60, added: 2, gone: 2, solutionResets: 1 });
    const after = loadRegister(db, fx.pid);
    const byId = new Map(after.rows.map((x) => [x.id, x]));
    expect(after.rows).toHaveLength(62);
    expect(byId.has(rid(3))).toBe(false);
    expect(byId.has(rid(5))).toBe(false);
    // finding 6: row 2's Solution cell changed in the sheet, so the sheet wins over the value set in Forge and the mark goes
    expect(byId.get(rid(2))).toMatchObject({ solutionRaw: 'config', solutionText: 'config', solutionSetByRole: null, solutionSetAt: null });
    // row 4's Solution cell is the same as before, so the value set in Forge stays
    expect(byId.get(rid(4))).toMatchObject({ solutionText: 'Config', solutionSetByRole: 'admin', solutionSetAt: 'y' });
    expect(byId.get(rid(16))).toMatchObject({ excluded: true, excludedReason: 'later' });
    expect(byId.get(rid(18))).toMatchObject({ capabilityOverride: '1.1.1', jiraKey: 'VCDP-18' });
    expect(byId.get(rid(1))!.featureId).toBe('F-1.1.1-01');
    expect(after.features[0].rowIds).toEqual([rid(1)]);
    const newIds = after.rows.filter((x) => !REGISTER_ROWS.some((_, i) => rid(i + 1) === x.id)).map((x) => x.id);
    expect(newIds).toEqual([rid(63), rid(64)]);
    expect(byId.get(rid(63))!.requirement).toBe('The system shall reject an enrollment application with no member date of birth.');
    const gone = loadRowRecords(db, fx.pid, { gone: true });
    expect(gone.map((g) => [g.id, g.feature_id])).toEqual([[rid(3), null], [rid(5), null]]);
    expect(nextRowNumber(db, fx.pid)).toBe(65);
    expect(listImports(db, fx.pid).map((i) => i.status)).toEqual(['replaced', 'active']);
  });

  it('matches the n-th occurrence of the same text to the n-th', () => {
    const stored = [{ id: 'R-0001', text_hash: 'a', ord: 1 }, { id: 'R-0002', text_hash: 'b', ord: 2 }, { id: 'R-0003', text_hash: 'a', ord: 3 }];
    const m = matchRows(stored, [{ textHash: 'a' }, { textHash: 'a' }, { textHash: 'a' }, { textHash: 'c' }]);
    expect([...m.matched.entries()]).toEqual([[0, 'R-0001'], [1, 'R-0003']]);
    expect(m.goneIds).toEqual(['R-0002']);
  });

  it('asks again for the mapping when the newer copy\'s header row says something else', async () => {
    await seedRegister(fx.ctx, fx.pid);
    const wb = registerWorkbook();
    wb.getWorksheet('Register')!.getCell('D3').value = 'Requirement wording';
    const p = await stagePendingImport(fx.ctx.db, fx.ctx.dataDir, fx.pid, await bytesOf(wb), 'v3.xlsx', actor);
    expect(p.mappingSource).toBe('detected');
    expect(p.mapping.columns.requirement).toBeUndefined();
    expect(p.ready).toBe(false);
    await expect(confirmImport(fx.ctx.db, fx.pid, actor)).rejects.toThrow(/Final Requirement/);
    const chosen = await putMapping(fx.ctx.db, fx.ctx.dataDir, fx.pid, { ...p.mapping, columns: { ...p.mapping.columns, requirement: 4 } }, actor);
    expect(chosen.preview).toMatchObject({ mappingSource: 'chosen', ready: true });
    expect(chosen.preview.mapping.headerTexts.requirement).toBe('Requirement wording');
    expect(chosen.preview.replacement).toMatchObject({ stay: 62, added: 0, gone: 0 });
  });

  it('stages the kept workbook again when the mapping of an active register is changed, and drops a pending upload', async () => {
    await seedRegister(fx.ctx, fx.pid);
    const before = tableCounts(fx.ctx.db, fx.pid);
    const active = getImport(fx.ctx.db, fx.pid, 'active')!;
    const r = await putMapping(fx.ctx.db, fx.ctx.dataDir, fx.pid, { ...active.mapping!, columns: { ...active.mapping!.columns, notes: undefined } as never }, actor);
    expect(r.restaged).toBe(true);
    expect(r.preview.mapping.columns.notes).toBeUndefined();
    const pending = getImport(fx.ctx.db, fx.pid, 'pending')!;
    expect(pending.rawPath).not.toBe(active.rawPath);
    expect(existsSync(pending.rawPath)).toBe(true);
    expect(loadRegister(fx.ctx.db, fx.pid).rows[0].notes).not.toBe(''); // nothing changed yet
    expect(discardPending(fx.ctx.db, fx.pid)).toBe(true);
    expect(existsSync(pending.rawPath)).toBe(false);
    expect(existsSync(active.rawPath)).toBe(true);
    const after = tableCounts(fx.ctx.db, fx.pid);
    expect({ ...after, reqreg_state: 0 }).toEqual({ ...before, reqreg_state: 0 });
  });

  it('refuses a mapping with a missing sheet or one column for two fields', async () => {
    const wb = await readWorkbook(Buffer.from(await registerWorkbook().xlsx.writeBuffer()));
    const m = detect(wb).mapping;
    expect(() => checkMapping(wb, { ...m, registerSheet: 'Nope' })).toThrow(ImportError);
    expect(() => checkMapping(wb, { ...m, flowSheet: 'Nope' })).toThrow(/flow inventory/);
    expect(() => checkMapping(wb, { ...m, columns: { requirement: 4, notes: 4 } })).toThrow(/Column D is chosen for both/);
    expect(checkMapping(wb, { ...m, headerTexts: { requirement: 'forged' } }).headerTexts.requirement).toBe('Final Requirement');
  });
});

describe('size', () => {
  it('imports a 5,000 row workbook within 15 seconds and seeds 5,000 generated rows', async () => {
    const bytes = await largeWorkbookBytes(5000);
    const t0 = performance.now();
    await seedRegister(fx.ctx, fx.pid, { bytes });
    const ms = performance.now() - t0;
    console.log(`[reqregister] upload and confirm of 5,000 rows (read, store, write): ${Math.round(ms)} ms`);
    expect(loadRegister(fx.ctx.db, fx.pid).rows).toHaveLength(5000);
    expect(ms).toBeLessThan(15_000);
    const t1 = performance.now();
    const reg = loadRegister(fx.ctx.db, fx.pid);
    console.log(`[reqregister] loadRegister of 5,000 rows: ${Math.round(performance.now() - t1)} ms`);
    expect(reg.rows[4999].id).toBe('R-5000');

    const other = registerFixture();
    try {
      const t2 = performance.now();
      const s = await seedLargeRegister(other.ctx, other.pid, 5000);
      console.log(`[reqregister] seedLargeRegister of 5,000 rows: ${Math.round(performance.now() - t2)} ms`);
      expect(s).toMatchObject({ rows: 5000, capabilities: BLUEPRINT.length, flows: 8, first: true });
      const big = loadRegister(other.ctx.db, other.pid);
      expect(big.rows).toHaveLength(5000);
      expect(big.rows.every((r) => r.capabilityNo && inScope(big.capabilities, r.capabilityNo))).toBe(true);
      expect(new Set(big.rows.map((r) => r.solution)).size).toBe(4); // dev, config, business-process and blank
    } finally { other.close(); }
  }, 120_000);
});
