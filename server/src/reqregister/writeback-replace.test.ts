// Integration fix (wave 2): the write-back workbook imported as a replacement register. Finding keys are NOT changed:
// the Feature and Solution cells Forge wrote change those rows' cells, so their dismissals lapse, and the replacement
// preview says so in plain words with the count (which equals what lapses after the confirm). The Jira key column of
// the write-back is read on the replacement as Record Jira keys reads it (Register ID, sheet, row and text checked,
// the key pattern checked, nothing guessed, an existing different key never replaced).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { SOLUTION_LABEL, solutionState } from '../../../shared/reqregister.ts';
import { registerFixture, rid, seedKeys, seedRegister, type RegisterFixture } from './fixture.ts';
import { insertFeature } from './form-readback.ts';
import { checkRegister, saveDismissal } from './lint-store.ts';
import { confirmImport, discardPending, putMapping, stagePendingImport } from './importer.ts';
import { getImport, loadFeatures, loadRows } from './store.ts';
import { readWorkbook } from './workbook.ts';
import { planWriteback, riskyParts, viewOfRaw, writebackBytes, type WritebackPlan } from './writeback.ts';

const ACTOR = { userId: 'u-test', role: 'author' };
let fx: RegisterFixture;

async function writeback(f: RegisterFixture): Promise<{ plan: WritebackPlan; kept: Buffer; out: Buffer }> {
  const rec = getImport(f.ctx.db, f.pid, 'active')!;
  const kept = readFileSync(rec.rawPath);
  const p = planWriteback(viewOfRaw(await readWorkbook(kept), rec.mapping!.registerSheet), rec.mapping!, loadRows(f.ctx.db, f.pid), loadFeatures(f.ctx.db, f.pid));
  const out = await writebackBytes(kept, p, { projectKey: f.key, madeAt: new Date('2026-12-21T10:00:00Z'), risky: await riskyParts(kept) });
  return { plan: p, kept, out };
}

/** Normalised Solutions, two features, three keys, and every dismissible warning dismissed (what a team does first). */
function prepare(f: RegisterFixture): number {
  const upd = f.ctx.db.prepare("update reqreg_row set solution_text = ?, solution_set_by_role = 'author', solution_set_at = 'x' where project_id = ? and id = ?");
  for (const r of loadRows(f.ctx.db, f.pid).filter((x) => solutionState(x.solutionText) === 'spelling')) upd.run(SOLUTION_LABEL[r.solution!], f.pid, r.id);
  insertFeature(f.ctx.db, f.pid, { anchor: '2.1.1', name: 'Provider credential tracking', rowIds: [rid(20), rid(21), rid(22)] });
  insertFeature(f.ctx.db, f.pid, { anchor: '1.1.1', name: 'Intake', rowIds: [rid(1), rid(2)] });
  seedKeys(f.ctx, f.pid, { rows: { [rid(1)]: 'VCDP-101', [rid(2)]: 'VCDP-102' } });
  f.ctx.db.prepare("update reqreg_state set rev = rev + 1 where project_id = ?").run(f.pid);
  const open = checkRegister(f.ctx.db, f.pid).open.filter((x) => x.dismissible);
  for (const x of open) saveDismissal(f.ctx.db, f.pid, x.key, 'Checked with the team', 'reviewer', 'u-rev', 'x');
  return open.length;
}

async function withKeys(out: Buffer, plan: WritebackPlan, keys: Record<string, string>): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(out as never);
  const ws = wb.getWorksheet(plan.sheet)!;
  const rows = new Map(loadRows(fx.ctx.db, fx.pid).map((r) => [r.id, r.rowNo]));
  for (const [id, key] of Object.entries(keys)) ws.getCell(rows.get(id)!, plan.columns.jiraKey.col).value = key;
  return Buffer.from(await wb.xlsx.writeBuffer());
}

beforeEach(async () => {
  fx = registerFixture();
  await seedRegister(fx.ctx, fx.pid);
}, 30_000);
afterEach(() => fx.close());

describe('the write-back workbook as a replacement register', () => {
  it('the original file again: no dismissal lapses and nothing is said about a write-back', async () => {
    const dismissed = prepare(fx);
    expect(dismissed).toBeGreaterThan(0);
    const { kept } = await writeback(fx);
    const pv = await stagePendingImport(fx.ctx.db, fx.ctx.dataDir, fx.pid, kept, 'requirements-register.xlsx', ACTOR);
    expect(pv.replacement).toMatchObject({ dismissalsLapsing: 0, rowsWithLapsingDismissals: 0, writeback: null });
    expect(pv.problems.join('\n')).not.toMatch(/wrote back|will open again/);
    discardPending(fx.ctx.db, fx.pid);
  }, 60_000);

  it('the preview says how many dismissals lapse and why, and that count is what lapses on the confirm', async () => {
    const dismissed = prepare(fx);
    const { plan, out } = await writeback(fx);
    const pv = await stagePendingImport(fx.ctx.db, fx.ctx.dataDir, fx.pid, out, 'requirements-register-forge.xlsx', ACTOR);
    const lapsing = pv.replacement!.dismissalsLapsing!;
    expect(lapsing).toBeGreaterThan(0);
    expect(pv.replacement!.writeback).toMatchObject({ changesSheet: true, registerIdColumn: true, keysRecorded: 0, keysNotReplaced: 0, keysRefused: 0, problem: null });
    const text = pv.problems.join('\n');
    expect(text).toContain('This file is a copy of the register that Document Forge wrote back (it has the Register ID column and Document Forge\'s changes sheet).');
    expect(text).toContain(`${lapsing} dismissed warning${lapsing === 1 ? '' : 's'} on ${pv.replacement!.rowsWithLapsingDismissals} row`);
    expect(text).toContain('in a write-back copy these are the Feature and Solution cells Forge wrote');
    expect(text).toContain('an acknowledgement of the warnings is then asked for again too');
    expect(plan.counts.solution + plan.counts.feature).toBeGreaterThan(0);
    await confirmImport(fx.ctx.db, fx.pid, ACTOR);
    expect(checkRegister(fx.ctx.db, fx.pid).dismissed.length).toBe(dismissed - lapsing);
    // the same copy again: its cells are the register's now, so nothing more lapses and no key is new
    const again = await stagePendingImport(fx.ctx.db, fx.ctx.dataDir, fx.pid, out, 'requirements-register-forge.xlsx', ACTOR);
    expect(again.replacement).toMatchObject({ dismissalsLapsing: 0, writeback: { keysRecorded: 0 } });
    expect(again.problems.join('\n')).not.toMatch(/will open again/);
  }, 60_000);

  it('a write-back copy without its Register ID column: its keys are not read, not even through a mapped Jira key column', async () => {
    prepare(fx);
    const { plan, out } = await writeback(fx);
    const typed = await withKeys(out, plan, { [rid(3)]: 'VCDP-103' });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(typed as never);
    const ws = wb.getWorksheet(plan.sheet)!;
    const headerRow = getImport(fx.ctx.db, fx.pid, 'active')!.mapping!.headerRow;
    ws.getCell(headerRow, plan.columns.registerId.col).value = null;
    for (let r = headerRow + 1; r <= ws.rowCount; r++) ws.getCell(r, plan.columns.registerId.col).value = null;
    const pv0 = await stagePendingImport(fx.ctx.db, fx.ctx.dataDir, fx.pid, Buffer.from(await wb.xlsx.writeBuffer()), 'no-ids.xlsx', ACTOR);
    // a person maps the Jira key column as a register column
    const { preview: pv } = await putMapping(fx.ctx.db, fx.ctx.dataDir, fx.pid, { ...pv0.mapping, columns: { ...pv0.mapping.columns, jiraKey: plan.columns.jiraKey.col } }, ACTOR);
    expect(pv.mapping.columns.jiraKey).toBe(plan.columns.jiraKey.col);
    expect(pv.replacement!.writeback).toMatchObject({ changesSheet: true, registerIdColumn: false, keysRecorded: 0 });
    expect(pv.problems.join('\n')).toContain('Its Jira keys are not read on this replacement, because the register sheet has no Register ID column to join them by. Use Record Jira keys on Set up for the keys.');
    await confirmImport(fx.ctx.db, fx.pid, ACTOR);
    expect(loadRows(fx.ctx.db, fx.pid).find((x) => x.id === rid(3))!.jiraKey).toBe('');
    expect(loadRows(fx.ctx.db, fx.pid).find((x) => x.id === rid(1))!.jiraKey).toBe('VCDP-101');
  }, 60_000);

  it('the Jira key column is read on the replacement: a new key recorded, a bad one and a different one left, each counted', async () => {
    prepare(fx);
    const { plan, out } = await writeback(fx);
    const typed = await withKeys(out, plan, { [rid(3)]: 'VCDP-103', [rid(4)]: 'vcdp 104', [rid(1)]: 'VCDP-555' });
    const pv = await stagePendingImport(fx.ctx.db, fx.ctx.dataDir, fx.pid, typed, 'requirements-register-forge.xlsx', ACTOR);
    expect(pv.replacement!.writeback).toMatchObject({ registerIdColumn: true, keysRecorded: 1, keysNotReplaced: 1, keysRefused: 1 });
    const text = pv.problems.join('\n');
    expect(text).toContain('Its Jira key column is read the way Record Jira keys reads it: 1 key will be recorded, each joined by its Register ID');
    expect(text).toContain('1 key differs from a key already recorded and is not replaced here; 1 line is not read');
    const r = await confirmImport(fx.ctx.db, fx.pid, ACTOR);
    expect(r).toMatchObject({ keysRecorded: 1, keysNotRead: 2 });
    const key = (id: string) => loadRows(fx.ctx.db, fx.pid).find((x) => x.id === id)!.jiraKey;
    expect(key(rid(3))).toBe('VCDP-103');
    expect(key(rid(4))).toBe('');
    expect(key(rid(1))).toBe('VCDP-101');
    expect(key(rid(2))).toBe('VCDP-102');
  }, 60_000);

  it('a key typed on a line whose row moved is not recorded (joined by Register ID, checked by row number)', async () => {
    prepare(fx);
    const { plan, out } = await writeback(fx);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(out as never);
    const ws = wb.getWorksheet(plan.sheet)!;
    const row3 = loadRows(fx.ctx.db, fx.pid).find((x) => x.id === rid(3))!.rowNo;
    ws.getCell(row3, plan.columns.jiraKey.col).value = 'VCDP-103';
    ws.spliceRows(row3, 0, []); // a blank line inserted above: every row below moves down one
    const pv = await stagePendingImport(fx.ctx.db, fx.ctx.dataDir, fx.pid, Buffer.from(await wb.xlsx.writeBuffer()), 'moved.xlsx', ACTOR);
    expect(pv.replacement!.writeback).toMatchObject({ keysRecorded: 0, keysRefused: 1 });
    await confirmImport(fx.ctx.db, fx.pid, ACTOR);
    expect(loadRows(fx.ctx.db, fx.pid).find((x) => x.id === rid(3))!.jiraKey).toBe('');
  }, 60_000);
});
