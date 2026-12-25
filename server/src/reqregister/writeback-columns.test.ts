// Write-back columns and the changes sheet (fixer D, findings 2 to 4):
//   - a register sheet with content in the last Excel column (XFD) gets Forge's columns in the first wholly empty columns
//     right of the register's columns, or a plain refusal; never a column name that does not exist;
//   - a column the team owns under the heading "Register ID", "Jira key" or "Issue key" is never written over: Forge adds
//     "Forge Register ID" or "Forge Jira key" and the key reader and the replacement read those;
//   - only a sheet carrying Forge's marker is replaced; a team sheet called "Forge changes" stays, and so does a register
//     sheet of that name.
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { registerFixture, registerWorkbook, rid, seedKeys, seedRegister, type RegisterFixture } from './fixture.ts';
import { insertFeature } from './form-readback.ts';
import { getImport, getRev, loadFeatures, loadRowRecords, loadRows } from './store.ts';
import { clearWorkbookCache, confirmImport, stagePendingImport } from './importer.ts';
import { readWorkbook } from './workbook.ts';
import { keyFileOfWorkbook, planKeys, readKeyFile, type RegisterView } from './keyload.ts';
import {
  CHANGES_MARKER, CHANGES_SHEET, FORGE_JIRA_KEY_HEADER, FORGE_REGISTER_ID_HEADER, WritebackError, changesSheetNameOfRaw, planWriteback, viewOfRaw, writebackBytes,
  type WritebackPlan,
} from './writeback.ts';

let fx: RegisterFixture | undefined;
afterEach(() => { fx?.close(); fx = undefined; clearWorkbookCache(); });

const bytesOf = async (wb: ExcelJS.Workbook) => Buffer.from(await wb.xlsx.writeBuffer());
const load = async (b: Uint8Array) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(b) as never); return wb; };

async function seeded(mutate: (wb: ExcelJS.Workbook) => void): Promise<RegisterFixture> {
  const f = registerFixture();
  const wb = registerWorkbook();
  mutate(wb);
  await seedRegister(f.ctx, f.pid, { bytes: await bytesOf(wb) });
  return f;
}
async function plan(f: RegisterFixture): Promise<{ plan: WritebackPlan; kept: Buffer }> {
  const rec = getImport(f.ctx.db, f.pid, 'active')!;
  const kept = readFileSync(rec.rawPath);
  const all = loadRowRecords(f.ctx.db, f.pid).map((r) => ({ id: r.id, sheet: r.sheet, rowNo: r.row_no, jiraKey: r.jira_key }));
  const p = planWriteback(viewOfRaw(await readWorkbook(kept), rec.mapping!.registerSheet), rec.mapping!, loadRows(f.ctx.db, f.pid), loadFeatures(f.ctx.db, f.pid), { rows: all });
  return { plan: p, kept };
}
async function download(f: RegisterFixture) {
  const { plan: p, kept } = await plan(f);
  return { plan: p, kept, out: await writebackBytes(kept, p, { projectKey: f.key, madeAt: new Date('2026-12-21T10:00:00Z'), risky: [] }) };
}
async function replaceWith(f: RegisterFixture, bytes: Uint8Array) {
  await stagePendingImport(f.ctx.db, f.ctx.dataDir, f.pid, bytes, 'requirements-register.xlsx', { userId: 'u', role: 'author' });
  return confirmImport(f.ctx.db, f.pid, { userId: 'u', role: 'author' });
}
function view(f: RegisterFixture): RegisterView {
  return {
    mapping: getImport(f.ctx.db, f.pid, 'active')!.mapping!,
    rows: loadRowRecords(f.ctx.db, f.pid).map((r) => ({ id: r.id, sheet: r.sheet, rowNo: r.row_no, requirement: r.requirement, textHash: r.text_hash, jiraKey: r.jira_key, excluded: !!r.excluded, gone: !!r.gone })),
    features: loadFeatures(f.ctx.db, f.pid).map((x) => ({ id: x.id, name: x.name, jiraKey: x.jiraKey })),
    rev: getRev(f.ctx.db, f.pid),
  };
}

describe('no room after the last used column (finding 2)', () => {
  it('content in XFD: Forge\'s columns go in the first wholly empty columns right of the register\'s, and the file is written', async () => {
    fx = await seeded((wb) => {
      const ws = wb.getWorksheet('Register')!;
      ws.getCell('XFD2').value = 'far right note';
      ws.getCell('L7').value = 'a team note in L'; // L is not wholly empty, so it is not used
    });
    const { plan: p, out } = await download(fx);
    expect([p.columns.jiraKey.letter, p.columns.registerId.letter]).toEqual(['K', 'M']);
    expect(p.columns.registerId.why).toContain('first wholly empty column');
    const ws = (await load(out)).getWorksheet('Register')!;
    expect([ws.getCell('K3').value, ws.getCell('M3').value, ws.getCell('L7').value, ws.getCell('XFD2').value]).toEqual(['Jira key', 'Register ID', 'a team note in L', 'far right note']);
    expect(ws.getCell('M4').value).toBe(rid(1));
  });

  it('no wholly empty column left: a plain refusal, never a column past XFD', async () => {
    fx = await seeded((wb) => {
      const ws = wb.getWorksheet('Register')!;
      ws.getCell('XFD2').value = 'far right note';
      for (let c = 11; c <= 16384; c++) ws.getCell(1, c).value = 'x';
    });
    await expect(plan(fx)).rejects.toThrow(WritebackError);
    await expect(plan(fx)).rejects.toThrow(/no room for the 2 columns Document Forge adds \(Jira key, Register ID\): its last column, XFD, is used/);
  }, 60_000);
});

describe('a column the team owns is never written over (finding 3)', () => {
  it('a team "Register ID" column: Forge adds "Forge Register ID", the key reader and the replacement read that one', async () => {
    fx = await seeded((wb) => {
      const ws = wb.getWorksheet('Register')!;
      ws.getCell('K3').value = 'Register ID';
      for (let r = 4; r <= 65; r++) ws.getCell(r, 11).value = `TEAM-${r}`;
    });
    const first = await download(fx);
    expect(first.plan.columns.registerId).toMatchObject({ letter: 'M', header: FORGE_REGISTER_ID_HEADER, added: true });
    expect(first.plan.columns.registerId.why).toContain('The sheet has its own column headed "Register ID" (column K)');
    expect(first.plan.cells.some((c) => c.col === 11)).toBe(false);
    const wb = await load(first.out);
    const ws = wb.getWorksheet('Register')!;
    expect([ws.getCell('K4').value, ws.getCell('M3').value, ws.getCell('M4').value]).toEqual(['TEAM-4', FORGE_REGISTER_ID_HEADER, rid(1)]);
    // keys typed in the Jira key column are joined by the Forge Register ID column, not the team's
    ws.getCell('L4').value = 'VCDP-101';
    const typed = await bytesOf(wb);
    const p = planKeys(await readKeyFile(typed), view(fx), 'sha');
    expect(p.source).toBe('writeback');
    expect(p.writes.map((w) => [w.id, w.key])).toEqual([[rid(1), 'VCDP-101']]);
    // the replacement reads it the same way, and the next download uses the Forge column again
    expect(keyFileOfWorkbook(await readWorkbook(typed)).tables.length).toBeGreaterThan(0);
    const r = await replaceWith(fx, typed);
    expect(r.keysRecorded).toBe(1);
    const second = await plan(fx);
    expect(second.plan.columns.registerId).toMatchObject({ letter: 'M', added: false });
    expect(second.plan.cells.filter((c) => c.field === 'registerId')).toEqual([]);
  }, 60_000);

  it('a "Register ID" column holding only this register\'s ids (an older download, a row edited since) is used again', async () => {
    fx = await seeded(() => {});
    const first = await download(fx);
    const wb = await load(first.out);
    // a row edited after the download: the replacement gives it a new id, its cell still holds the old one
    wb.getWorksheet('Register')!.getCell('D6').value = 'An edited requirement for the third row.';
    await replaceWith(fx, await bytesOf(wb));
    const next = await plan(fx);
    expect(next.plan.columns.registerId).toMatchObject({ letter: 'L', added: false });
    expect(next.plan.columns.registerId.why).toContain('Every value in this column is the Register ID of the register row on its line');
    expect(next.plan.cells.filter((c) => c.field === 'registerId')).toEqual([expect.objectContaining({ row: 6, before: rid(3), after: 'R-0063' })]);
  });

  it('a team "Register ID" column holding this register\'s ids, but not each on its own row, is the team\'s', async () => {
    fx = await seeded((wb) => {
      const ws = wb.getWorksheet('Register')!;
      ws.getCell('K3').value = 'Register ID';
      for (let r = 4; r <= 65; r++) ws.getCell(r, 11).value = `R-${String(66 - r).padStart(4, '0')}`; // R-0062 down to R-0001
    });
    const { plan: p } = await plan(fx);
    expect(p.columns.registerId).toMatchObject({ letter: 'M', header: FORGE_REGISTER_ID_HEADER, added: true });
    expect(p.cells.some((c) => c.col === 11)).toBe(false);
  });

  it('an unmapped "Jira key" column of the team, once keys are recorded: Forge adds "Forge Jira key"', async () => {
    fx = await seeded((wb) => {
      const ws = wb.getWorksheet('Register')!;
      ws.getCell('K3').value = 'Jira key';
      ws.getCell('K4').value = 'OLD-1';
    });
    // the person did not map it on Set up
    const rec = getImport(fx.ctx.db, fx.pid, 'active')!;
    const m = { ...rec.mapping!, columns: { ...rec.mapping!.columns } };
    delete m.columns.jiraKey;
    fx.ctx.db.prepare('update reqreg_import set mapping = ? where id = ?').run(JSON.stringify(m), rec.id);
    fx.ctx.db.prepare("update reqreg_row set jira_key = '' where project_id = ?").run(fx.pid);
    seedKeys(fx.ctx, fx.pid, { rows: { [rid(1)]: 'VCDP-101' } });
    const { plan: p, out } = await download(fx);
    expect(p.columns.jiraKey).toMatchObject({ letter: 'L', header: FORGE_JIRA_KEY_HEADER, added: true });
    expect(p.cells.some((c) => c.col === 11)).toBe(false);
    const ws = (await load(out)).getWorksheet('Register')!;
    expect([ws.getCell('K4').value, ws.getCell('L3').value, ws.getCell('L4').value]).toEqual(['OLD-1', FORGE_JIRA_KEY_HEADER, 'VCDP-101']);
    // and the key reader takes keys from the Forge column
    ws.getCell('L5').value = 'VCDP-102';
    const kp = planKeys(await readKeyFile(await bytesOf(ws.workbook)), view(fx), 'sha');
    expect(kp.keyColumn).toBe(FORGE_JIRA_KEY_HEADER);
    expect(kp.writes.map((w) => [w.id, w.key])).toEqual([[rid(2), 'VCDP-102']]);
  });
});

describe('the changes sheet (finding 4)', () => {
  it('a team sheet called "Forge changes" stays; Forge writes "Forge changes (2)" and replaces only that one next time', async () => {
    fx = await seeded((wb) => { wb.addWorksheet('Forge changes').getCell('A1').value = 'Team notes kept here'; });
    insertFeature(fx.ctx.db, fx.pid, { anchor: '2.1.1', name: 'Provider credential tracking', rowIds: [rid(20)] });
    const first = await download(fx);
    const wb = await load(first.out);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Register', 'Blueprint', 'Flow Inventory', 'Forge changes', 'Forge changes (2)']);
    expect(wb.getWorksheet('Forge changes')!.getCell('A1').value).toBe('Team notes kept here');
    expect(String(wb.getWorksheet('Forge changes (2)')!.getCell('A1').value)).toMatch(new RegExp(`^${CHANGES_MARKER}`));
    expect(changesSheetNameOfRaw(await readWorkbook(first.kept), first.plan)).toBe('Forge changes (2)');
    // a download of that download replaces Forge's sheet only
    const again = await writebackBytes(first.out, first.plan, { projectKey: fx.key, madeAt: new Date(), risky: [] });
    expect((await load(again)).worksheets.map((w) => w.name)).toEqual(['Register', 'Blueprint', 'Flow Inventory', 'Forge changes', 'Forge changes (2)']);
    expect(changesSheetNameOfRaw(await readWorkbook(first.out), first.plan)).toBe('Forge changes (2)');
  });

  it('a register sheet called "Forge changes" is never removed', async () => {
    fx = await seeded((wb) => { wb.getWorksheet('Register')!.name = CHANGES_SHEET; });
    const { out, plan: p } = await download(fx);
    expect(p.sheet).toBe(CHANGES_SHEET);
    const wb = await load(out);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Forge changes', 'Blueprint', 'Flow Inventory', 'Forge changes (2)']);
    expect(wb.getWorksheet(CHANGES_SHEET)!.getCell('D4').value).toBe(loadRows(fx.ctx.db, fx.pid)[0].requirement);
    // even when its first cell happened to start with the marker text
    const p2 = { ...p };
    const wb2 = await load(out);
    wb2.getWorksheet(CHANGES_SHEET)!.getCell('A1').value = `${CHANGES_MARKER} typed by the team`;
    const again = await load(await writebackBytes(await bytesOf(wb2), p2, { projectKey: fx.key, madeAt: new Date(), risky: [] }));
    expect(again.worksheets.map((w) => w.name)).toEqual(['Forge changes', 'Blueprint', 'Flow Inventory', 'Forge changes (2)']);
  });
});
