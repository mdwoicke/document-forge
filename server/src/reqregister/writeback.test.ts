// Write-back to the register (design 13.3). The contract: download the write-back of a register (after Solution is
// normalised, features are made and Jira keys recorded), then
//   - every cell Forge did not write is equal to the kept original, value for value (rich text and strike included),
//     with the same font, fill, border, alignment and number format;
//   - every cell Forge wrote is filled and listed on "Forge changes" with before and after (safeCell on both);
//   - importing that file as a replacement register changes no requirement text, keeps every row id, the struck and
//     partly struck capabilities and every cell flag.
// The same for the hostile rows of fixture.ts. Then what exceljs carries over (the lists the panel shows), the second
// download (no column added twice, one changes sheet), the plan's rules and the 5,000 row budget.
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { registerFixture, rid, seedKeys, seedRegister, registerWorkbook, largeWorkbookBytes, type RegisterFixture } from './fixture.ts';
import { insertFeature } from './form-readback.ts';
import { getImport, loadCapabilities, loadFeatures, loadRows } from './store.ts';
import { confirmImport, stagePendingImport, clearWorkbookCache } from './importer.ts';
import { readWorkbook } from './workbook.ts';
import {
  CHANGED_FILL_ARGB, CHANGES_SHEET, LOST, NOT_VERIFIED, SURVIVES, applyWriteback, planWriteback, riskyParts, viewOfRaw, viewOfSheet, writebackBytes,
  type WritebackPlan,
} from './writeback.ts';
import { SOLUTION_LABEL, solutionState, type RegisterMapping } from '../../../shared/reqregister.ts';

let fx: RegisterFixture | undefined;
afterEach(() => { fx?.close(); fx = undefined; clearWorkbookCache(); });

const FIXED = new Date('2026-12-21T10:00:00Z');

/** Normalise Solution spellings as the route does (author, audited there). */
function normalise(f: RegisterFixture): number {
  const rows = loadRows(f.ctx.db, f.pid).filter((r) => solutionState(r.solutionText) === 'spelling');
  const upd = f.ctx.db.prepare("update reqreg_row set solution_text = ?, solution_set_by_role = 'author', solution_set_at = 'x' where project_id = ? and id = ?");
  for (const r of rows) upd.run(SOLUTION_LABEL[r.solution!], f.pid, r.id);
  return rows.length;
}

async function plan(f: RegisterFixture): Promise<{ plan: WritebackPlan; kept: Buffer; mapping: RegisterMapping }> {
  const rec = getImport(f.ctx.db, f.pid, 'active')!;
  const kept = readFileSync(rec.rawPath);
  const raw = await readWorkbook(kept);
  const p = planWriteback(viewOfRaw(raw, rec.mapping!.registerSheet), rec.mapping!, loadRows(f.ctx.db, f.pid), loadFeatures(f.ctx.db, f.pid));
  return { plan: p, kept, mapping: rec.mapping! };
}

async function download(f: RegisterFixture) {
  const { plan: p, kept, mapping } = await plan(f);
  const out = await writebackBytes(kept, p, { projectKey: f.key, madeAt: FIXED, risky: await riskyParts(kept) });
  return { plan: p, kept, out, mapping };
}

async function load(b: Uint8Array): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(b) as never);
  return wb;
}

type Look = { value: string; font: string; fill: string; border: string; alignment: string; numFmt: string };
const look = (c: ExcelJS.Cell): Look => ({
  value: JSON.stringify(c.value ?? null), font: JSON.stringify(c.font ?? null), fill: JSON.stringify(c.fill ?? null),
  border: JSON.stringify(c.border ?? null), alignment: JSON.stringify(c.alignment ?? null), numFmt: String(c.numFmt ?? ''),
});
function cellsOf(ws: ExcelJS.Worksheet): Map<string, Look> {
  const m = new Map<string, Look>();
  ws.eachRow({ includeEmpty: true }, (row, r) => row.eachCell({ includeEmpty: true }, (c, col) => { m.set(`${r}:${col}`, look(c)); }));
  return m;
}

/**
 * Every cell of every sheet of the original, other than the cells the plan wrote and an older changes sheet, is equal
 * in the download; and the download holds no cell the original did not, other than those Forge wrote.
 */
async function expectUntouched(kept: Uint8Array, out: Uint8Array, p: WritebackPlan): Promise<void> {
  const a = await load(kept); const b = await load(out);
  const written = new Set(p.cells.map((c) => `${c.row}:${c.col}`));
  const sheets = a.worksheets.filter((w) => w.name !== CHANGES_SHEET);
  expect(b.worksheets.map((w) => w.name)).toEqual([...sheets.map((w) => w.name), CHANGES_SHEET]);
  for (const wa of sheets) {
    const wb = b.getWorksheet(wa.name)!;
    const ca = cellsOf(wa); const cb = cellsOf(wb);
    const own = wa.name === p.sheet;
    for (const [at, l] of ca) {
      if (own && written.has(at)) continue;
      expect(cb.get(at) ?? look(wb.getCell(Number(at.split(':')[0]), Number(at.split(':')[1]))), `${wa.name}!${at}`).toEqual(l);
    }
    for (const [at, l] of cb) {
      if (own && written.has(at)) continue;
      if (!ca.has(at)) expect(l.value, `new cell ${wa.name}!${at}`).toBe('null');
    }
    expect(wb.model.merges).toEqual(wa.model.merges);
    for (let c = 1; c <= wa.columnCount; c++) {
      expect(wb.getColumn(c).width, `width ${c}`).toBe(wa.getColumn(c).width);
      expect(wb.getColumn(c).hidden, `hidden column ${c}`).toBe(wa.getColumn(c).hidden);
    }
    wa.eachRow({ includeEmpty: true }, (row, r) => {
      expect(wb.getRow(r).hidden, `hidden row ${r}`).toBe(row.hidden);
      expect(wb.getRow(r).height, `height ${r}`).toBe(row.height);
    });
    expect(JSON.stringify(wb.views)).toBe(JSON.stringify(wa.views));
  }
  // what Forge wrote: the value, the fill, and the font kept
  const ws = b.getWorksheet(p.sheet)!;
  const orig = a.getWorksheet(p.sheet)!;
  for (const c of p.cells) {
    const cell = ws.getCell(c.row, c.col);
    expect(cell.value).toBe(c.after);
    expect((cell.fill as ExcelJS.FillPattern).fgColor?.argb).toBe(CHANGED_FILL_ARGB);
    const was = orig.getCell(c.row, c.col).font;
    if (c.kind === 'changed' && was) expect(JSON.stringify(cell.font)).toBe(JSON.stringify(was)); // a strike or bold is kept
  }
}

/** Rows, capabilities and flags as the register holds them, for the replacement comparison. */
function snapshot(f: RegisterFixture) {
  return {
    rows: loadRows(f.ctx.db, f.pid).map((r) => ({
      id: r.id, sheet: r.sheet, rowNo: r.rowNo, requirement: r.requirement, requirementRaw: r.requirementRaw, textHash: r.textHash, cellFlags: r.cellFlags,
      excluded: r.excluded, override: r.capabilityOverride, capabilityNo: r.capabilityNo, featureId: r.featureId, jiraKey: r.jiraKey, solution: r.solution,
      solutionText: r.solutionText, trimmed: r.trimmed,
    })),
    capabilities: loadCapabilities(f.ctx.db, f.pid).map((c) => ({ number: c.number, title: c.title, struck: c.struck, descoped: c.descoped, partlyStruck: c.partlyStruck })),
    features: loadFeatures(f.ctx.db, f.pid).map((x) => ({ id: x.id, rowIds: x.rowIds, jiraKey: x.jiraKey })),
  };
}

async function replaceWith(f: RegisterFixture, bytes: Uint8Array) {
  await stagePendingImport(f.ctx.db, f.ctx.dataDir, f.pid, bytes, 'requirements-register-forge.xlsx', { userId: 'u-test', role: 'author' });
  return confirmImport(f.ctx.db, f.pid, { userId: 'u-test', role: 'author' });
}

/** The work a team does before a write-back: normalise, features (one with a name that looks like a formula), keys. */
function prepare(f: RegisterFixture): { normalised: number; features: string[] } {
  const normalised = normalise(f);
  const a = insertFeature(f.ctx.db, f.pid, { anchor: '2.1.1', name: 'Provider credential tracking', rowIds: [rid(20), rid(21), rid(22)] });
  const b = insertFeature(f.ctx.db, f.pid, { anchor: '1.1.1', name: '=HYPERLINK("http://bad.example.test","x") intake', rowIds: [rid(1), rid(2)] });
  seedKeys(f.ctx, f.pid, { rows: { [rid(1)]: 'VCDP-101', [rid(2)]: 'VCDP-102', [rid(20)]: 'VCDP-120' }, features: { [a]: 'VCDP-900' } });
  return { normalised, features: [a, b] };
}

describe('the contract: cells Forge did not write are unchanged, and the write-back imports back with nothing lost', () => {
  it('the synthetic register', async () => {
    fx = registerFixture();
    await seedRegister(fx.ctx, fx.pid);
    const prep = prepare(fx);
    expect(prep.normalised).toBe(8);
    const before = snapshot(fx);
    const { plan: p, kept, out, mapping } = await download(fx);

    // what is written, and only that
    expect(p.counts).toMatchObject({ solution: 8, feature: 5, jiraKey: 3, registerId: 62, headers: 2, skipped: 0 });
    expect(p.columns.jiraKey).toMatchObject({ letter: 'K', added: true, header: 'Jira key' });
    expect(p.columns.registerId).toMatchObject({ letter: 'L', added: true, header: 'Register ID' });
    expect(p.columns.feature).toMatchObject({ letter: 'H', added: false });
    expect(p.cells.some((c) => c.col === mapping.columns.requirement)).toBe(false);
    // a blank or unknown Solution stays as typed; R-0017 Development, R-0027 TBD, R-0057 blank are not written
    for (const id of [rid(17), rid(27), rid(57)]) expect(p.cells.some((c) => c.registerId === id && c.field === 'solution')).toBe(false);
    // the feature name typed by a person goes through safeCell
    expect(p.cells.find((c) => c.registerId === rid(1) && c.field === 'feature')!.after).toBe(`${prep.features[1]} =HYPERLINK("http://bad.example.test","x") intake`);
    await expectUntouched(kept, out, p);

    // the changes sheet lists every written cell with before and after
    const wb = await load(out);
    const ch = wb.getWorksheet(CHANGES_SHEET)!;
    const headAt = (ch.getSheetValues() as unknown[][]).findIndex((v) => v && v[1] === 'Sheet');
    const head = ch.getRow(headAt).values as unknown[];
    expect(head.slice(1)).toEqual(['Sheet', 'Row', 'Column', 'Field', 'Register ID', 'Before', 'After', 'What']);
    expect(ch.rowCount - headAt).toBe(p.cells.length);
    const r2 = p.cells.find((c) => c.registerId === rid(2) && c.field === 'solution')!;
    expect(r2).toMatchObject({ before: 'dev', after: 'Dev', letter: 'E' });
    const line = (ch.getSheetValues() as unknown[][]).find((v) => v && v[5] === rid(2) && v[4] === 'Solution')!;
    expect(line.slice(1, 8)).toEqual(['Register', r2.row, 'E', 'Solution', rid(2), 'dev', 'Dev']);
    // every cell of the changes sheet is guarded: nothing in it starts with a formula character unguarded
    ch.eachRow((row) => row.eachCell((c) => { if (typeof c.value === 'string') expect(/^[\s]*[=+\-@]|^[\t\r]/.test(c.value), c.address).toBe(false); }));

    // imported as a replacement: no requirement changes, same ids, same capabilities and flags
    const r = await replaceWith(fx, out);
    expect(r).toMatchObject({ rows: 62, stay: 62, added: 0, gone: 0 });
    const after = snapshot(fx);
    expect(after.capabilities).toEqual(before.capabilities);
    expect(after.features).toEqual(before.features);
    expect(after.rows.map((x) => ({ ...x }))).toEqual(before.rows);
    expect(after.capabilities.filter((c) => c.struck).length).toBe(2);
    expect(after.capabilities.filter((c) => c.descoped).length).toBe(4);
    expect(after.capabilities.filter((c) => c.partlyStruck).length).toBe(1);
  }, 60_000);

  it('the hostile rows (formula-like starts, tabs, CRLF, emoji, markup, 30,000 characters)', async () => {
    fx = registerFixture();
    await seedRegister(fx.ctx, fx.pid, { hostile: true });
    prepare(fx);
    seedKeys(fx.ctx, fx.pid, { rows: { [rid(63)]: 'VCDP-163', [rid(80)]: 'VCDP-180' } });
    const before = snapshot(fx);
    expect(before.rows.length).toBe(80);
    const { plan: p, kept, out } = await download(fx);
    await expectUntouched(kept, out, p);
    const r = await replaceWith(fx, out);
    expect(r).toMatchObject({ rows: 80, stay: 80, added: 0, gone: 0 });
    const after = snapshot(fx);
    expect(after).toEqual(before);
    // the stored text of the tab row and the CRLF row is exactly as before (trimCell applied once, at the first import)
    expect(after.rows.find((x) => x.requirement.startsWith('=1+1'))!.requirement).toBe('=1+1 after a tab');
    expect(after.rows.find((x) => x.requirement.startsWith('First line'))!.requirement).toBe('First line\nSecond line\nThird line');
  }, 90_000);

  it('a second download after importing the write-back adds no column twice and keeps one changes sheet', async () => {
    fx = registerFixture();
    await seedRegister(fx.ctx, fx.pid);
    prepare(fx);
    const first = await download(fx);
    await replaceWith(fx, first.out);
    const second = await download(fx);
    expect(second.plan.columns.jiraKey).toMatchObject({ letter: 'K', added: false });
    expect(second.plan.columns.registerId).toMatchObject({ letter: 'L', added: false });
    expect(second.plan.cells).toEqual([]);
    const wb = await load(second.out);
    expect(wb.worksheets.filter((w) => w.name === CHANGES_SHEET).length).toBe(1);
    expect(wb.getWorksheet('Register')!.getCell(3, 13).value).toBe(null);
    await expectUntouched(second.kept, second.out, second.plan);
    // a key recorded after the first download goes into the column that is there now
    seedKeys(fx.ctx, fx.pid, { rows: { [rid(3)]: 'VCDP-103' } });
    const third = await download(fx);
    expect(third.plan.cells).toEqual([expect.objectContaining({ registerId: rid(3), field: 'jiraKey', letter: 'K', kind: 'changed', before: '', after: 'VCDP-103' })]);
  }, 90_000);
});

describe('the plan\'s rules', () => {
  it('a row nobody changed in Forge keeps its Solution cell; a person\'s value over an unknown one is written', async () => {
    fx = registerFixture();
    await seedRegister(fx.ctx, fx.pid);
    expect((await plan(fx)).plan.counts).toMatchObject({ solution: 0, feature: 0, jiraKey: 0, registerId: 62, headers: 2 });
    fx.ctx.db.prepare("update reqreg_row set solution_text = 'Config', solution_set_by_role = 'author' where project_id = ? and id = ?").run(fx.pid, rid(27));
    fx.ctx.db.prepare("update reqreg_row set solution_text = '', solution_set_by_role = 'author' where project_id = ? and id = ?").run(fx.pid, rid(1));
    const p = (await plan(fx)).plan;
    expect(p.cells.filter((c) => c.field === 'solution')).toEqual([expect.objectContaining({ registerId: rid(27), before: 'TBD', after: 'Config' })]);
  });

  it('a Solution cell that holds a formula, a link or strike is not written, and says why', async () => {
    fx = registerFixture();
    const wb = registerWorkbook();
    const ws = wb.getWorksheet('Register')!;
    ws.getCell('E5').value = { formula: 'LOWER("DEV")', result: 'dev' }; // R-0002
    ws.getCell('E6').value = { text: 'DEV', hyperlink: 'https://example.test/x' }; // R-0003
    ws.getCell('E12').font = { strike: true }; // R-0009 config
    await seedRegister(fx.ctx, fx.pid, { bytes: Buffer.from(await wb.xlsx.writeBuffer()) });
    normalise(fx);
    const p = (await plan(fx)).plan;
    expect(p.skipped).toEqual([
      { registerId: rid(2), field: 'solution', row: 5, letter: 'E', reason: 'the cell holds a formula' },
      { registerId: rid(3), field: 'solution', row: 6, letter: 'E', reason: 'the cell holds a link' },
      { registerId: rid(9), field: 'solution', row: 12, letter: 'E', reason: 'the cell is struck through' },
    ]);
    const { out } = await download(fx);
    const back = await load(out);
    expect(back.getWorksheet('Register')!.getCell('E5').value).toEqual({ formula: 'LOWER("DEV")', result: 'dev' });
    const ch = back.getWorksheet(CHANGES_SHEET)!;
    expect((ch.getSheetValues() as unknown[][]).filter((v) => v && typeof v[8] === 'string' && (v[8] as string).startsWith('Not written:')).length).toBe(3);
  });

  it('an existing Jira key column of the mapping is used, and an unmapped Feature column is added only when a feature exists', async () => {
    fx = registerFixture();
    const wb = registerWorkbook();
    const ws = wb.getWorksheet('Register')!;
    ws.getCell(3, 11).value = 'Issue key';
    ws.getCell(4, 11).value = 'VCDP-1';
    await seedRegister(fx.ctx, fx.pid, { bytes: Buffer.from(await wb.xlsx.writeBuffer()) });
    const rec = getImport(fx.ctx.db, fx.pid, 'active')!;
    expect(rec.mapping!.columns.jiraKey).toBe(11);
    seedKeys(fx.ctx, fx.pid, { rows: { [rid(1)]: 'VCDP-1', [rid(2)]: 'VCDP-2' } });
    const p = (await plan(fx)).plan;
    expect(p.columns.jiraKey).toMatchObject({ letter: 'K', added: false, header: 'Issue key' });
    expect(p.columns.registerId).toMatchObject({ letter: 'L', added: true });
    expect(p.cells.filter((c) => c.field === 'jiraKey')).toEqual([expect.objectContaining({ registerId: rid(2), kind: 'changed', after: 'VCDP-2' })]);
    // no Feature column in the mapping and no feature: nothing is added for it
    const m = { ...rec.mapping!, columns: { ...rec.mapping!.columns, feature: undefined } };
    const raw = await readWorkbook(readFileSync(rec.rawPath));
    expect(planWriteback(viewOfRaw(raw, 'Register'), m, loadRows(fx.ctx.db, fx.pid), []).columns.feature).toBe(null);
    insertFeature(fx.ctx.db, fx.pid, { anchor: '2.1.1', name: 'Credentials', rowIds: [rid(20)] });
    const withF = planWriteback(viewOfRaw(raw, 'Register'), m, loadRows(fx.ctx.db, fx.pid), loadFeatures(fx.ctx.db, fx.pid));
    expect(withF.columns.feature).toMatchObject({ letter: 'M', added: true, header: 'Forge feature' });
  });

  it('a kept copy without the register sheet gives a plain message', async () => {
    fx = registerFixture();
    await seedRegister(fx.ctx, fx.pid);
    const rec = getImport(fx.ctx.db, fx.pid, 'active')!;
    expect(() => planWriteback(undefined, rec.mapping!, [], [])).toThrow('has no sheet called "Register"');
  });
});

describe('what survives the write-back (the lists on the panel)', () => {
  it('values, rich text and strike, merges, widths, hidden rows and columns, formulas, validation, pictures, tables, notes on values', async () => {
    fx = registerFixture();
    const wb = registerWorkbook();
    const ws = wb.getWorksheet('Register')!;
    ws.mergeCells('A1:D1');
    ws.getRow(2).height = 30;
    ws.getRow(10).hidden = true;
    ws.getColumn(10).hidden = true;
    ws.getCell('M5').value = { formula: 'LEN(D5)', result: 42 };
    ws.getCell('M6').value = { sharedFormula: 'M5', result: 40 };
    ws.getCell('N5').value = new Date('2026-03-01T00:00:00Z');
    ws.getCell('N6').value = 0.25; ws.getCell('N6').numFmt = '0.0%';
    ws.getCell('N7').value = { richText: [{ text: 'kept ' }, { text: 'struck', font: { strike: true, color: { argb: 'FFC00000' } } }] };
    ws.getCell('N8').value = { text: 'link', hyperlink: 'https://example.test/flow' };
    ws.getCell('D4').note = 'A note on the requirement cell';
    ws.getCell('Z200').note = 'A note on an empty cell';
    (ws as unknown as { dataValidations: { add(ref: string, v: unknown): void } }).dataValidations.add('E4:E1048576', { type: 'list', allowBlank: true, formulae: ['"Dev,Config,Business Process"'] });
    ws.addConditionalFormatting({ ref: 'E4:E70', rules: [{ type: 'containsText', operator: 'containsText', text: 'TBD', priority: 1, style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFF9999' } } } }] });
    ws.autoFilter = 'A3:J3';
    wb.definedNames.add('Register!$D$4:$D$70', 'Requirements');
    ws.pageSetup.printArea = 'A1:J70';
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    ws.addImage(wb.addImage({ buffer: png as never, extension: 'png' }), 'P2:Q4');
    const t = wb.addWorksheet('Lookups');
    t.addTable({ name: 'SolutionList', ref: 'A1', headerRow: true, columns: [{ name: 'Solution' }], rows: [['Dev'], ['Config'], ['Business Process']] });
    const hidden = wb.addWorksheet('Old notes'); hidden.state = 'hidden'; hidden.getCell('A1').value = 'kept';
    await seedRegister(fx.ctx, fx.pid, { bytes: Buffer.from(await wb.xlsx.writeBuffer()) });
    prepare(fx);
    const { plan: p, kept, out } = await download(fx);
    expect(p.columns.jiraKey.letter).toBe('O'); // after the last used column N (a picture and a note on an empty cell are not cells)
    await expectUntouched(kept, out, p);
    const a = await load(kept); const b = await load(out);
    const wa = a.getWorksheet('Register')!; const wbk = b.getWorksheet('Register')!;
    expect(wbk.getCell('M5').value).toMatchObject({ formula: 'LEN(D5)', result: 42 });
    expect(wbk.getCell('N7').value).toEqual(wa.getCell('N7').value);
    expect(wbk.getCell('E5000').dataValidation).toEqual(wa.getCell('E5000').dataValidation);
    expect(wbk.getCell('E5000').dataValidation).toMatchObject({ type: 'list' });
    const cf = (w: ExcelJS.Worksheet) => JSON.stringify((w as unknown as { conditionalFormattings: unknown }).conditionalFormattings);
    expect(cf(wbk)).toBe(cf(wa));
    expect(wbk.autoFilter).toEqual(wa.autoFilter);
    expect(b.definedNames.model).toEqual(a.definedNames.model);
    expect(wbk.pageSetup.printArea).toBe(wa.pageSetup.printArea);
    expect(wbk.getImages().length).toBe(1);
    expect(b.model.media.length).toBe(1);
    expect(Object.keys((b.getWorksheet('Lookups') as unknown as { tables: Record<string, unknown> }).tables)).toEqual(['SolutionList']);
    expect(b.getWorksheet('Old notes')!.state).toBe('hidden');
    expect(wbk.getCell('D4').note).toBe('A note on the requirement cell');
    // tested and lost: the note on an empty cell (exceljs does not read it), which LOST says
    expect(wbk.getCell('Z200').note).toBeUndefined();
    expect(LOST.join(' ')).toContain('note on an empty cell');
    expect(SURVIVES.length).toBeGreaterThan(0);
    expect(NOT_VERIFIED.join(' ')).toContain('charts');
    expect(await riskyParts(kept)).toEqual(['notes on cells (a note on an empty cell is dropped)']);
  }, 90_000);

  it('the fill goes only on written cells (exceljs shares one style object between cells that look the same)', async () => {
    const wb = registerWorkbook();
    const bytes = Buffer.from(await wb.xlsx.writeBuffer());
    const loaded = await load(bytes);
    const ws = loaded.getWorksheet('Register')!;
    expect(ws.getCell('A3').style).toBe(ws.getCell('B3').style); // the trap this guards against
    const p: WritebackPlan = {
      sheet: 'Register', headerRow: 3, cells: [{ row: 3, col: 1, letter: 'A', field: 'solution', registerId: rid(1), before: '', after: 'x', kind: 'changed' }], skipped: [],
      columns: { solution: null, feature: null, jiraKey: { col: 11, letter: 'K', header: 'Jira key', added: true }, registerId: { col: 12, letter: 'L', header: 'Register ID', added: true } },
      rows: 1, missingRows: [], counts: { solution: 1, feature: 0, jiraKey: 0, registerId: 0, headers: 0, skipped: 0 }, keepSheets: ['Register'],
    };
    applyWriteback(loaded, p, { projectKey: 'X', madeAt: FIXED, risky: [] });
    expect((ws.getCell('A3').fill as ExcelJS.FillPattern).fgColor?.argb).toBe(CHANGED_FILL_ARGB);
    expect((ws.getCell('B3').fill as ExcelJS.FillPattern).fgColor?.argb).toBe('FF2F5D46');
    expect(ws.getCell('A3').font).toEqual(ws.getCell('B3').font);
    expect(viewOfSheet(ws).lastColumn).toBe(10);
  });
});

describe('5,000 rows', () => {
  it('the plan and the file in a stated time', async () => {
    fx = registerFixture();
    await seedRegister(fx.ctx, fx.pid, { bytes: await largeWorkbookBytes(5000) });
    normalise(fx);
    seedKeys(fx.ctx, fx.pid);
    const t0 = Date.now();
    const { plan: p, out } = await download(fx);
    const ms = Date.now() - t0;
    console.log(`[writeback] 5,000 rows: plan and file in ${ms} ms, ${out.length} bytes, ${p.cells.length} cells written`);
    expect(p.counts.registerId).toBe(5000);
    expect(p.counts.jiraKey).toBe(5000);
    expect(ms).toBeLessThan(20_000);
  }, 120_000);
});
