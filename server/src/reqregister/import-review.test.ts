// Import fixes after the independent review: a literal "_x000D_" stays as typed (finding 1), strike on the requirement
// cell is read (finding 2), capability numbers typed as numbers are reported (finding 5), row ids survive removal of the
// register (finding 11) and a header row repeated down the sheet is skipped (finding 13). Synthetic data only.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { lint } from '../../../shared/reqregister-lint.ts';
import { REGISTER_HEADER, REGISTER_HEADER_ROW, registerFixture, registerWorkbook, rid, seedRegister, type RegisterFixture } from './fixture.ts';
import { confirmImport, stagePendingImport } from './importer.ts';
import { ensureRegisterTables, loadRegister, nextRowNumber, removeRegisterData, setRowHighWater } from './store.ts';
import { setRegisterFlag } from './mode.ts';

let fx: RegisterFixture;
beforeEach(() => { fx = registerFixture(); });
afterEach(() => fx.close());

const actor = { userId: 'u-test', role: 'author' };
const bytesOf = async (wb: ExcelJS.Workbook) => Buffer.from(await wb.xlsx.writeBuffer());
const findingsOf = () => {
  const reg = loadRegister(fx.ctx.db, fx.pid);
  return lint({ rows: reg.rows, capabilities: reg.capabilities, flows: reg.flows, featureByRow: reg.featureByRow, features: reg.features });
};

describe('finding 1: a literal _x000D_ is a person\'s text', () => {
  it('a real carriage return Excel stored as _x000D_ becomes a new line; the typed seven characters stay', async () => {
    const wb = registerWorkbook({ onlyExtra: true, extra: [
      { blueprint: '1.1.1 Enrollment intake', requirement: 'P1', solution: 'Dev' },
      { blueprint: '1.1.1 Enrollment intake', requirement: 'P2', solution: 'Dev' },
      { blueprint: '1.1.1 Enrollment intake', requirement: 'P3', solution: 'Dev' },
    ] });
    // Excel writes a real CR in a cell as _x000D_ and a typed "_x000D_" as _x005F_x000D_; the writer used here escapes
    // neither, so the shared strings are patched to what Excel writes.
    const z = await JSZip.loadAsync(await bytesOf(wb));
    let ss = await z.file('xl/sharedStrings.xml')!.async('string');
    const put = (k: string, v: string) => { ss = ss.replace(`<t>${k}</t>`, `<t xml:space="preserve">${v}</t>`); };
    put('P1', 'Line one_x000D_\nLine two');
    put('P2', 'Literal _x005F_x000D_ typed by a person');
    put('P3', 'Lone_x000D_carriage return');
    z.file('xl/sharedStrings.xml', ss);
    await seedRegister(fx.ctx, fx.pid, { bytes: await z.generateAsync({ type: 'nodebuffer' }) });
    const rows = loadRegister(fx.ctx.db, fx.pid).rows;
    expect(rows.map((r) => r.requirement)).toEqual(['Line one\nLine two', 'Literal _x000D_ typed by a person', 'Lone\ncarriage return']);
    expect(rows[1].trimmed).toBeNull();
    expect(rows[0].trimmed).toMatchObject({ lineEndings: 1 });
  });
});

describe('finding 2: strike on the Final Requirement cell', () => {
  it('a whole strike and a partial strike are read into the row flags and raise their findings', async () => {
    const wb = registerWorkbook();
    const reg = wb.getWorksheet('Register')!;
    // R-0001 (sheet row 4) struck as a cell; R-0002 (sheet row 5) with one struck run
    reg.getCell('D4').font = { strike: true };
    const t = String(reg.getCell('D5').value);
    reg.getCell('D5').value = { richText: [{ text: t.slice(0, 30) }, { text: t.slice(30), font: { strike: true } }] };
    // R-0003 (sheet row 6): every non-blank run struck counts as struck
    const t3 = String(reg.getCell('D6').value);
    reg.getCell('D6').value = { richText: [{ text: t3, font: { strike: true } }, { text: '  ' }] };
    await seedRegister(fx.ctx, fx.pid, { bytes: await bytesOf(wb) });
    const rows = loadRegister(fx.ctx.db, fx.pid).rows;
    expect(rows[0].cellFlags.cells?.requirement).toContain('struck');
    expect(rows[1].cellFlags.cells?.requirement).toContain('partly-struck');
    expect(rows[2].cellFlags.cells?.requirement).toContain('struck');
    expect(rows[1].requirement).toBe(t); // the text stays whole, struck words included
    const f = findingsOf();
    expect(f.filter((x) => x.rule === 'requirement-struck').map((x) => x.rowIds[0])).toEqual([rid(1), rid(3)]);
    expect(f.filter((x) => x.rule === 'requirement-partly-struck').map((x) => x.rowIds[0])).toEqual([rid(2)]);
  });
});

describe('finding 5: capability numbers typed as numbers', () => {
  it('Set up says how many, names the duplicates exactly, and the check lists the rows', async () => {
    const wb = registerWorkbook();
    const bp = wb.getWorksheet('Blueprint')!;
    let typed = 0;
    let first11 = 0;
    bp.eachRow((r, no) => {
      const v = r.getCell(1).value;
      if (typeof v === 'string' && /^\d+\.\d+$/.test(v)) { r.getCell(1).value = Number(v); typed++; } // 1.1, 2.3 ... as numbers
      if (v === '1.1') first11 = no;
    });
    const extra = bp.addRow([1.1, 'Enrollment appeals (typed 1.10)', 'A tenth node under 1, typed as a number.']);
    const reg = wb.getWorksheet('Register')!;
    reg.getCell('B4').value = 1.1; // R-0001's Capability Blueprint typed as the number 1.1 (meant 1.10)
    const preview = await stagePendingImport(fx.ctx.db, fx.ctx.dataDir, fx.pid, await bytesOf(wb), 'numbers.xlsx', actor);
    const n = typed + 1 + 1;
    expect(preview.counts.capabilityNumbersAsNumbers).toBe(n);
    expect(preview.problems[0]).toBe(`${n} capability numbers are typed as numbers, so 1.10 and 1.1 cannot be told apart. Format the column as text and upload again.`);
    expect(first11).toBeGreaterThan(1);
    expect(preview.problems).toContain(`One capability number is on the map more than once: 1.1 (rows ${first11} and ${extra.number}). The first of each is used; the others are not read.`);
    await confirmImport(fx.ctx.db, fx.pid, actor);
    const rows = loadRegister(fx.ctx.db, fx.pid).rows;
    expect(rows[0].cellFlags.capabilityAsNumber).toBe('blueprint');
    expect(rows.filter((r) => r.cellFlags.capabilityAsNumber).map((r) => r.id)).toEqual([rid(1)]);
    const f = findingsOf().filter((x) => x.rule === 'capability-number-as-number');
    expect(f).toHaveLength(1);
    expect(f[0].rowIds).toEqual([rid(1)]);
  });

  it('text cells give no such line', async () => {
    const preview = await stagePendingImport(fx.ctx.db, fx.ctx.dataDir, fx.pid, await bytesOf(registerWorkbook()), 'text.xlsx', actor);
    expect(preview.counts.capabilityNumbersAsNumbers).toBe(0);
    expect(preview.problems.join(' ')).not.toMatch(/typed as numbers/);
  });
});

describe('finding 11: row ids are never reused in a project', () => {
  it('after the register is removed and imported again, ids go on from the highest ever given', async () => {
    await seedRegister(fx.ctx, fx.pid);
    expect(nextRowNumber(fx.ctx.db, fx.pid)).toBe(63);
    removeRegisterData(fx.ctx.db, fx.pid);
    setRegisterFlag(fx.ctx.db, fx.pid, false);
    expect(nextRowNumber(fx.ctx.db, fx.pid)).toBe(63);
    await seedRegister(fx.ctx, fx.pid);
    const ids = loadRegister(fx.ctx.db, fx.pid).rows.map((r) => r.id);
    expect(ids[0]).toBe(rid(63));
    expect(ids[61]).toBe(rid(124));
  });

  it('the column is added safely to a database that has the state table already, and the mark never goes down', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`create table reqreg_state (project_id text primary key, rev integer not null default 0, register integer not null default 0,
      shared_jira integer not null default 0, team_label text, shared_set_by_role text, shared_set_at text)`);
    db.prepare("insert into reqreg_state (project_id, rev, register) values ('p1', 7, 1)").run();
    ensureRegisterTables(db);
    ensureRegisterTables(db);
    expect(db.prepare("select rev, register, row_seq from reqreg_state where project_id = 'p1'").get()).toEqual({ rev: 7, register: 1, row_seq: 0 });
    setRowHighWater(db, 'p1', 40);
    setRowHighWater(db, 'p1', 12);
    expect(nextRowNumber(db, 'p1')).toBe(41);
    db.close();
  });
});

describe('finding 13: a header row repeated down the sheet', () => {
  it('is skipped and counted, not imported as a requirement', async () => {
    const wb = registerWorkbook();
    const reg = wb.getWorksheet('Register')!;
    reg.spliceRows(REGISTER_HEADER_ROW + 21, 0, [...REGISTER_HEADER]);
    const preview = await stagePendingImport(fx.ctx.db, fx.ctx.dataDir, fx.pid, await bytesOf(wb), 'repeated.xlsx', actor);
    expect(preview.counts).toMatchObject({ rowsRead: 62, repeatedHeaders: 1, blankSkipped: 1 });
    expect(preview.problems).toContain('1 row repeats the header row further down the sheet; it is skipped, not imported as requirements.');
    await confirmImport(fx.ctx.db, fx.pid, actor);
    expect(loadRegister(fx.ctx.db, fx.pid).rows.some((r) => r.requirement === 'Final Requirement')).toBe(false);
  });
});
