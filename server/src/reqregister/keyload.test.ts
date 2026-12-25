// Recording Jira keys, the pure part (design 13.3): reading the file by its content, the join order of a Jira export,
// the write-back workbook's checks, every refusal with its reason, replacements that need a tick, and planHash.
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { registerFixture, registerWorkbookBytes, rid, seedRegister, seedKeys, type RegisterFixture } from './fixture.ts';
import { insertFeature } from './form-readback.ts';
import { getImport, getRev, loadFeatures, loadRowRecords, loadRows } from './store.ts';
import { clearWorkbookCache } from './importer.ts';
import { readWorkbook } from './workbook.ts';
import { planWriteback, viewOfRaw, writebackBytes } from './writeback.ts';
import { registerDescription, requirementWikiBlock, storySummary } from './verbatim.ts';
import { KEY_RE, KeyFileError, REFUSAL_TEXT, parseCsv, planKeys, readKeyFile, type KeyPlan, type RegisterView } from './keyload.ts';

let fx: RegisterFixture | undefined;
afterEach(() => { fx?.close(); fx = undefined; clearWorkbookCache(); });

function view(f: RegisterFixture): RegisterView {
  return {
    mapping: getImport(f.ctx.db, f.pid, 'active')!.mapping!,
    rows: loadRowRecords(f.ctx.db, f.pid).map((r) => ({ id: r.id, sheet: r.sheet, rowNo: r.row_no, requirement: r.requirement, textHash: r.text_hash, jiraKey: r.jira_key, excluded: !!r.excluded, gone: !!r.gone })),
    features: loadFeatures(f.ctx.db, f.pid).map((x) => ({ id: x.id, name: x.name, jiraKey: x.jiraKey })),
    rev: getRev(f.ctx.db, f.pid),
  };
}
const csvCell = (s: string) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const csv = (rows: string[][]) => Buffer.from(rows.map((r) => r.map(csvCell).join(',')).join('\r\n'), 'utf8');
async function planCsv(f: RegisterFixture, rows: string[][]): Promise<KeyPlan> {
  return planKeys(await readKeyFile(csv(rows)), view(f), 'sha-test');
}
const reqOf = (f: RegisterFixture, id: string) => loadRows(f.ctx.db, f.pid).find((r) => r.id === id)!.requirement;
const codes = (p: KeyPlan) => p.refused.map((r) => [r.line, r.code]);
const HEAD = ['Issue key', 'Issue Type', 'Summary', 'Description', 'Custom field (Register ID)'];

describe('reading the file', () => {
  it('CSV: quotes, line breaks in a cell, a byte order mark, semicolons and tabs', () => {
    expect(parseCsv('\uFEFFa,"b,""c""\nd",e\r\n1,2,3')).toEqual([['a', 'b,"c"\nd', 'e'], ['1', '2', '3']]);
    expect(parseCsv('a;b;c\n1;2;3')).toEqual([['a', 'b', 'c'], ['1', '2', '3']]);
    expect(parseCsv('a\tb\n1\t2')).toEqual([['a', 'b'], ['1', '2']]);
  });

  it('refuses what is not a workbook or a CSV, in plain words', async () => {
    await expect(readKeyFile(new Uint8Array())).rejects.toThrow('The file is empty');
    await expect(readKeyFile(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0x01, 0x02]))).rejects.toThrow('neither an Excel workbook (.xlsx) nor a CSV file');
    await expect(readKeyFile(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0, 0]))).rejects.toThrow('older Excel file (.xls)');
    await expect(readKeyFile(Buffer.from('<html><table><tr><td>Issue key</td></tr></table></html>'))).rejects.toThrow('is a web page');
    await expect(readKeyFile(new Uint8Array(20 * 1024 * 1024 + 1).fill(65))).rejects.toThrow('larger than 20 MB');
    const zipNotXlsx = Buffer.from('UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==', 'base64'); // an empty zip
    await expect(readKeyFile(zipNotXlsx)).rejects.toBeInstanceOf(KeyFileError);
  });

  it('the key pattern', () => {
    for (const k of ['VCDP-107', 'AB-1', 'A1_B-123456789']) expect(KEY_RE.test(k)).toBe(true);
    for (const k of ['vcdp-1', 'VCDP-0', 'V-1', 'VCDP 1', 'VCDP-1234567890', '=VCDP-1', 'VCDP-1 ', '1AB-2']) expect(KEY_RE.test(k)).toBe(false);
  });
});

describe('a Jira export, joined in the documented order', () => {
  it('Register ID column, then the Description line (escaped or not), then an exact unique Summary; features too; other issues apart', async () => {
    fx = registerFixture();
    await seedRegister(fx.ctx, fx.pid);
    const f = insertFeature(fx.ctx.db, fx.pid, { anchor: '2.1.1', name: 'Provider credential tracking', rowIds: [rid(20), rid(21)] });
    const g = insertFeature(fx.ctx.db, fx.pid, { anchor: '1.1.1', name: 'Unified intake', rowIds: [rid(1)] });
    const p = await planCsv(fx, [
      HEAD,
      ['VCDP-101', 'Story', storySummary(reqOf(fx, rid(1))), '', rid(1)], // 2: by the Register ID column (and its Summary agrees)
      ['VCDP-102', 'Story', storySummary(reqOf(fx, rid(2))), registerDescription(reqOf(fx, rid(2)), [['Sheet and row', 'Register, row 5'], ['Register ID', rid(2)]]), ''], // 3: escaped R\-0002
      ['VCDP-103', 'Story', storySummary(reqOf(fx, rid(3))), `${requirementWikiBlock(reqOf(fx, rid(3)))}\n\nh3. From the register\n* Register ID: R-0003`, ''], // 4: unescaped
      ['VCDP-104', 'Story', storySummary(reqOf(fx, rid(4))), '', ''], // 5: by Summary
      ['VCDP-900', 'Story', storySummary(`Feature ${f}: Provider credential tracking`), `h3. Feature\nProvider credential tracking\n\nh3. From the register\n* Feature ID: ${f.replace(/-/g, '\\-')}`, ''], // 6
      ['VCDP-901', 'Story', `Feature ${g}: Unified intake`, '', ''], // 7: a feature by its Summary
      ['VCDP-950', 'Sub-task', 'Development: x', '', ''], // 8
      ['VCDP-951', 'Epic', '1.1 Enrollment', 'h3. Capability\n1.1 Enrollment', ''], // 9
      ['VCDP-952', '', 'x', 'h3. Sub-task\n* Step: QA', ''], // 10: told apart by its Description
      ['', 'Story', 'no key yet', '', rid(5)], // 11: blank key: nothing happens
    ]);
    expect(p.source).toBe('jira-csv');
    expect(p.keyColumn).toBe('Issue key');
    expect(p.joins).toEqual({ registerId: 'Custom field (Register ID)', description: 'Description', summary: 'Summary', issueType: 'Issue Type' });
    expect(p.writes.map((w) => [w.kind, w.id, w.key, w.joinedBy])).toEqual([
      ['row', rid(1), 'VCDP-101', 'register-id'], ['row', rid(2), 'VCDP-102', 'description'], ['row', rid(3), 'VCDP-103', 'description'],
      ['row', rid(4), 'VCDP-104', 'summary'], ['feature', g, 'VCDP-901', 'summary'], ['feature', f, 'VCDP-900', 'description'],
    ].sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] === 'row' ? -1 : 1)));
    expect(p).toMatchObject({ lines: 10, blank: 1, otherIssues: 3, refused: [], counts: { writes: 6, rows: 4, features: 2 } });
  });

  it('every refusal is listed with its reason; nothing is guessed', async () => {
    fx = registerFixture();
    const dup = 'The system shall keep a copy of every letter sent to a member.';
    await seedRegister(fx.ctx, fx.pid, { bytes: await registerWorkbookBytes({ extra: [{ blueprint: '2.2.1 Directory publishing', requirement: dup, solution: 'Dev' }, { blueprint: '2.2.1 Directory publishing', requirement: dup, solution: 'Dev' }] }) });
    fx.ctx.db.prepare('update reqreg_row set excluded = 1 where project_id = ? and id = ?').run(fx.pid, rid(16));
    fx.ctx.db.prepare('update reqreg_row set gone = 1 where project_id = ? and id = ?').run(fx.pid, rid(30));
    seedKeys(fx.ctx, fx.pid, { rows: { [rid(40)]: 'VCDP-140', [rid(41)]: 'VCDP-141' } });
    const sum = (id: string) => storySummary(loadRowRecords(fx!.ctx.db, fx!.pid).find((r) => r.id === id)!.requirement);
    const p = await planCsv(fx, [
      HEAD,
      ['vcdp-1', '', '', '', rid(1)], // 2 key-pattern
      ['VCDP-3', '', 'Nothing like any row', '', ''], // 3 no-match
      ['VCDP-4', '', dup, '', ''], // 4 several-matches
      ['VCDP-5', '', '', '', 'R-9999'], // 5 unknown-id
      ['VCDP-6', '', '', '', rid(30)], // 6 row-gone
      ['VCDP-7', '', '', '', rid(16)], // 7 row-excluded
      ['VCDP-8', '', sum(rid(2)), '', rid(2)], // 8 two keys for one row
      ['VCDP-9', '', sum(rid(2)), '', rid(2)], // 9
      ['VCDP-10', '', sum(rid(3)), '', rid(3)], // 10 one key on two rows
      ['VCDP-10', '', sum(rid(4)), '', rid(4)], // 11
      ['VCDP-141', '', sum(rid(5)), '', rid(5)], // 12 a key the register holds on R-0041 (even while line 13 gives R-0041 another)
      ['VCDP-241', '', sum(rid(41)), '', rid(41)], // 13 replaces VCDP-141: needs a tick
      ['VCDP-140', '', sum(rid(40)), '', rid(40)], // 14 unchanged
      ['VCDP-12', '', sum(rid(6)), '', rid(6)], // 15 a write
      ['VCDP-12', '', sum(rid(6)), '', rid(6)], // 16 an exact repeat
      ['', '', '', '', rid(40)], // 17 blank: never removes a key
    ]);
    expect(codes(p)).toEqual([
      [2, 'key-pattern'], [3, 'no-match'], [4, 'several-matches'], [5, 'unknown-id'], [6, 'row-gone'], [7, 'row-excluded'],
      [8, 'two-keys-one-target'], [9, 'two-keys-one-target'], [10, 'key-two-targets'], [11, 'key-two-targets'], [12, 'key-held-elsewhere'],
    ]);
    for (const r of p.refused) expect(r.reason).toBe(REFUSAL_TEXT[r.code]);
    expect(p.refused.find((r) => r.code === 'key-held-elsewhere')!.detail).toBe(`Recorded on ${rid(41)}.`);
    expect(p.replaces).toEqual([expect.objectContaining({ id: rid(41), key: 'VCDP-241', from: 'VCDP-141' })]);
    expect(p.writes).toEqual([expect.objectContaining({ id: rid(6), key: 'VCDP-12' })]);
    expect(p).toMatchObject({ unchanged: 1, repeated: 1, blank: 1 });
  });

  it('a Summary that starts like a formula matches with or without the apostrophe the file put in front', async () => {
    fx = registerFixture();
    await seedRegister(fx.ctx, fx.pid, { hostile: true });
    const eq = loadRows(fx.ctx.db, fx.pid).find((r) => r.requirement.startsWith('=HYPERLINK'))!;
    const p = await planCsv(fx, [['Key', 'Summary'], ['VCDP-1', `'${storySummary(eq.requirement)}`]]);
    expect(p.keyColumn).toBe('Key');
    expect(p.writes).toEqual([expect.objectContaining({ id: eq.id, joinedBy: 'summary' })]);
  });

  it('no key column is a plain refusal of the whole file', async () => {
    fx = registerFixture();
    await seedRegister(fx.ctx, fx.pid);
    await expect(planCsv(fx, [['Summary', 'Status'], ['x', 'Done']])).rejects.toThrow('No column headed "Issue key" or "Key"');
  });

  it('planHash changes with the file, the revision and the plan, and only then', async () => {
    fx = registerFixture();
    await seedRegister(fx.ctx, fx.pid);
    const s = (id: string) => storySummary(reqOf(fx!, id));
    const rows = [['Issue key', 'Register ID', 'Summary'], ['VCDP-101', rid(1), s(rid(1))]];
    const kf = await readKeyFile(csv(rows));
    const a = planKeys(kf, view(fx), 'sha-a');
    expect(planKeys(kf, view(fx), 'sha-a').planHash).toBe(a.planHash);
    expect(planKeys(kf, view(fx), 'sha-b').planHash).not.toBe(a.planHash);
    expect(planKeys(kf, { ...view(fx), rev: a.counts.writes + 99 }, 'sha-a').planHash).not.toBe(a.planHash);
    expect(planKeys(await readKeyFile(csv([...rows, ['VCDP-102', rid(2), s(rid(2))]])), view(fx), 'sha-a').planHash).not.toBe(a.planHash);
  });
});

describe('the write-back workbook with keys typed in', () => {
  async function writeback(f: RegisterFixture): Promise<ExcelJS.Workbook> {
    const rec = getImport(f.ctx.db, f.pid, 'active')!;
    const kept = readFileSync(rec.rawPath);
    const plan = planWriteback(viewOfRaw(await readWorkbook(kept), 'Register'), rec.mapping!, loadRows(f.ctx.db, f.pid), loadFeatures(f.ctx.db, f.pid));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await writebackBytes(kept, plan, { projectKey: f.key, madeAt: new Date(), risky: [] }) as never);
    return wb;
  }
  const bytes = async (wb: ExcelJS.Workbook) => Buffer.from(await wb.xlsx.writeBuffer());

  it('joined by Register ID and checked against the row number and the requirement text', async () => {
    fx = registerFixture();
    await seedRegister(fx.ctx, fx.pid);
    const wb = await writeback(fx);
    const ws = wb.getWorksheet('Register')!;
    expect(ws.getCell('K3').value).toBe('Jira key');
    expect(ws.getCell('L4').value).toBe(rid(1));
    ws.getCell('K4').value = 'VCDP-101'; // R-0001 row 4
    ws.getCell('K5').value = ' VCDP-102 '; // trimmed
    ws.getCell('K6').value = 'VCDP-103';
    ws.getCell('D6').value = 'A changed requirement'; // R-0003: text-changed
    ws.getCell('K7').value = 'VCDP-104';
    ws.getCell('L7').value = rid(9); // R-0004's line says R-0009: moved
    ws.getCell('K8').value = { formula: '"VCDP-"&105', result: 'VCDP-105' }; // a formula is never read
    ws.getCell('K9').value = 'R-0006'; // not a key
    const p = planKeys(await readKeyFile(await bytes(wb)), view(fx), 'sha');
    expect(p.source).toBe('writeback');
    expect(p.writes.map((w) => [w.id, w.key, w.joinedBy])).toEqual([[rid(1), 'VCDP-101', 'writeback'], [rid(2), 'VCDP-102', 'writeback']]);
    expect(codes(p)).toEqual([[6, 'text-changed'], [7, 'moved'], [8, 'key-formula'], [9, 'key-pattern']]);
    expect(p.refused.find((r) => r.code === 'moved')!.detail).toBe(`The register has ${rid(9)} on row 12.`);
    expect(p.lines).toBe(62);
    expect(p.blank).toBe(56);
  });

  it('a key column full of formulas records nothing and says so for each line', async () => {
    fx = registerFixture();
    await seedRegister(fx.ctx, fx.pid);
    const wb = await writeback(fx);
    const ws = wb.getWorksheet('Register')!;
    for (let r = 4; r <= 66; r++) if (ws.getCell(r, 12).value) ws.getCell(r, 11).value = { formula: `"VCDP-"&ROW()`, result: `VCDP-${r}` };
    const p = planKeys(await readKeyFile(await bytes(wb)), view(fx), 'sha');
    expect(p.writes).toEqual([]);
    expect(p.refused.length).toBe(62);
    expect(new Set(p.refused.map((r) => r.code))).toEqual(new Set(['key-formula']));
  });

  it('a workbook with a Register ID column but no Jira key column is refused as a whole', async () => {
    fx = registerFixture();
    await seedRegister(fx.ctx, fx.pid);
    const wb = await writeback(fx);
    wb.getWorksheet('Register')!.getCell('K3').value = 'Something else';
    await expect(readKeyFile(await bytes(wb)).then((kf) => planKeys(kf, view(fx!), 'sha'))).rejects.toThrow('no "Jira key" column');
  });
});
