// Register write-back over HTTP (design 13.3, 13.5): roles on every route, a GET never writes (the download adds one
// audit entry with counts only, as the other register downloads do), the key preview writes nothing (not even an audit
// entry, not even a file), the confirm with the same file, rev and planHash, stale rev and a
// different plan refused, replacements only with a tick, hostile uploads, no model ever called, the check's dismissals and
// acknowledgement kept, the feature form listing the stories' keys, and the 5,000 row key preview in a stated time.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { startHarness, type Harness } from '../decisions/test-fixtures.ts';
import {
  SYNTHETIC_FIXED_COPY, SYNTHETIC_MOVES, largeWorkbookBytes, makeRegisterProject, registerWorkbook, registerWorkbookBytes, rid, seedKeys, seedRegister,
} from '../reqregister/fixture.ts';
import { insertFeature } from '../reqregister/form-readback.ts';
import { getRev, loadFeatures, loadRows, tableCounts } from '../reqregister/store.ts';
import { checkRegister, loadDismissals, saveAck, saveDismissal } from '../reqregister/lint-store.ts';
import { registerDescription, storySummary } from '../reqregister/verbatim.ts';

let h: Harness;
beforeAll(async () => { h = await startHarness('reqwb', ['reqregister', 'reqwriteback', 'reqcheck', 'reqforms']); }, 30_000);
afterAll(async () => { await h.close(); });

const ROLES = ['viewer', 'reviewer', 'author', 'admin'] as const;
const url = (key: string, rest = '') => `/api/projects/${key}/register/writeback${rest}`;

async function send(key: string, rest: string, file: Uint8Array | null, opts: { as?: string; fields?: Record<string, string>; name?: string } = {}) {
  const fd = new FormData();
  if (file) fd.append('file', new Blob([Buffer.from(file)]), opts.name ?? 'keys.csv');
  for (const [k, v] of Object.entries(opts.fields ?? {})) fd.append(k, v);
  const headers: Record<string, string> = { Origin: h.base };
  if (opts.as) headers.Cookie = h.jars[opts.as];
  const res = await fetch(h.base + url(key, rest), { method: 'POST', body: fd, headers });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined };
}
const preview = (key: string, file: Uint8Array, as = 'author') => send(key, '/keys/preview', file, { as });
const confirm = (key: string, file: Uint8Array, fields: Record<string, string>, as = 'author') => send(key, '/keys/confirm', file, { as, fields });
async function download(key: string, as = 'viewer'): Promise<{ status: number; bytes: Buffer; type: string | null; disposition: string | null }> {
  const res = await fetch(`${h.base}${url(key, '.xlsx')}`, { headers: { Cookie: h.jars[as] } });
  return { status: res.status, bytes: Buffer.from(await res.arrayBuffer()), type: res.headers.get('content-type'), disposition: res.headers.get('content-disposition') };
}
const csvCell = (s: string) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const csv = (rows: string[][]) => Buffer.from(rows.map((r) => r.map(csvCell).join(',')).join('\r\n'), 'utf8');
/** Every file under a folder with its size (to show an upload is never kept). */
function files(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); const s = statSync(p); if (s.isDirectory()) walk(p); else out.push(`${p}:${s.size}`); } };
  walk(dir);
  // the database grows with every write; whether the upload is in it is checked by its bytes (marker below)
  return out.filter((x) => !/forge\.db/.test(x)).sort();
}

async function project(name: string, opts: { bytes?: Buffer } = {}) {
  const p = makeRegisterProject(h.ctx, name);
  await seedRegister(h.ctx, p.pid, opts.bytes ? { bytes: opts.bytes } : {});
  return p;
}

describe('roles on every route', () => {
  it('any signed-in role reads and downloads; only an author or admin previews and confirms; signed out gets 401', async () => {
    const p = await project('Roles');
    for (const as of ROLES) {
      expect((await h.call('GET', url(p.key), { as })).status, as).toBe(200);
      expect((await download(p.key, as)).status, as).toBe(200);
    }
    expect((await h.call('GET', url(p.key))).status).toBe(401);
    expect((await fetch(`${h.base}${url(p.key, '.xlsx')}`)).status).toBe(401);
    const file = csv([['Issue key', 'Register ID'], ['VCDP-101', rid(1)]]);
    for (const as of ['viewer', 'reviewer']) {
      expect((await preview(p.key, file, as)).status, as).toBe(403);
      expect((await confirm(p.key, file, { rev: '1', planHash: 'a'.repeat(64) }, as)).status, as).toBe(403);
    }
    expect((await send(p.key, '/keys/preview', file)).status).toBe(401);
    expect((await send(p.key, '/keys/confirm', file)).status).toBe(401);
    for (const as of ['author', 'admin']) expect((await preview(p.key, file, as)).status, as).toBe(200);
    expect(loadRows(h.ctx.db, p.pid).find((r) => r.id === rid(1))!.jiraKey).toBe('');
  });

  it('a project with no register answers in plain words', async () => {
    const p = makeRegisterProject(h.ctx, 'No register');
    const g = await h.call('GET', url(p.key), { as: 'viewer' });
    expect(g.json).toMatchObject({ hasRegister: false, available: false, why: 'This project has no register yet.' });
    expect((await download(p.key)).status).toBe(404);
    expect((await preview(p.key, csv([['Issue key'], ['A-1']]))).json.error.message).toContain('has no register yet');
  });
});

describe('the download', () => {
  it('the counts write nothing; the download adds one audit entry (counts only) and nothing else; the file is the register with the two columns and the changes sheet', async () => {
    const p = await project('Download');
    insertFeature(h.ctx.db, p.pid, { anchor: '2.1.1', name: 'Provider credential tracking', rowIds: [rid(20), rid(21)] });
    seedKeys(h.ctx, p.pid, { rows: { [rid(20)]: 'VCDP-120' } });
    const before = tableCounts(h.ctx.db);
    const info = await h.call('GET', url(p.key), { as: 'viewer' });
    expect(info.json).toMatchObject({
      hasRegister: true, available: true, sheet: 'Register', headerRow: 3, rowsWithKeys: 1, features: 1,
      plan: { counts: { solution: 0, feature: 2, jiraKey: 1, registerId: 62, headers: 2, skipped: 0 }, columns: { jiraKey: { letter: 'K', added: true }, registerId: { letter: 'L', added: true } } },
    });
    expect(info.json.notVerified.join(' ')).toContain('charts');
    expect(info.json.jiraExportAssumed).toContain('ASSUMED');
    const d = await download(p.key);
    expect(d.status).toBe(200);
    expect(d.type).toContain('spreadsheetml');
    expect(d.disposition).toBe(`attachment; filename="${p.key}-requirements-register-with-forge-changes.xlsx"`);
    const after = tableCounts(h.ctx.db);
    expect(after.audit).toBe(before.audit + 1);
    expect({ ...after, audit: 0 }).toEqual({ ...before, audit: 0 });
    const audit = h.ctx.db.prepare("select detail from audit where action = 'register.writeback-export' and project_id = ?").all(p.pid) as { detail: string }[];
    expect(audit.map((a) => a.detail)).toEqual([expect.stringMatching(/^Register downloaded with Document Forge's changes: 0 Solution cells, 2 Feature cells, 1 Jira key, 62 Register IDs, 2 column headings written; 0 cells not written; [\d,]+ bytes\.$/)]);
    expect(info.json).toMatchObject({ changesSheet: 'Forge changes', fillWords: 'light yellow' });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(d.bytes as never);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Register', 'Blueprint', 'Flow Inventory', 'Forge changes']);
    const ws = wb.getWorksheet('Register')!;
    expect([ws.getCell('K3').value, ws.getCell('L3').value]).toEqual(['Jira key', 'Register ID']);
    expect(ws.getCell(23, 11).value).toBe('VCDP-120'); // R-0020 is on row 23
    expect(ws.getCell(23, 8).value).toBe('F-2.1.1-01 Provider credential tracking');
  });

  it('a sheet with no room for Forge\'s columns (XFD used, no empty column left): the counts say why, the download is a 409, nothing is written', async () => {
    const wb = registerWorkbook();
    const ws = wb.getWorksheet('Register')!;
    for (let c = 11; c <= 16384; c++) ws.getCell(1, c).value = 'x';
    const p = await project('No room', { bytes: Buffer.from(await wb.xlsx.writeBuffer()) });
    const before = tableCounts(h.ctx.db);
    const info = await h.call('GET', url(p.key), { as: 'viewer' });
    expect(info.status).toBe(200);
    expect(info.json).toMatchObject({ hasRegister: true, available: false, plan: null });
    expect(info.json.why).toMatch(/has no room for the 2 columns Document Forge adds \(Jira key, Register ID\): its last column, XFD, is used/);
    const d = await download(p.key);
    expect(d.status).toBe(409);
    expect(JSON.parse(d.bytes.toString('utf8')).error.message).toBe(info.json.why);
    expect(tableCounts(h.ctx.db)).toEqual(before); // no audit entry for a download that did not happen
  }, 60_000);

  it('a missing kept copy gives a plain 409, and the counts say why', async () => {
    const p = await project('Missing kept copy');
    h.ctx.db.prepare("update reqreg_import set raw_path = raw_path || '.gone' where project_id = ? and status = 'active'").run(p.pid);
    const d = await download(p.key);
    expect(d.status).toBe(409);
    expect(JSON.parse(d.bytes.toString()).error.message).toContain('kept copy of the register workbook is missing');
    expect((await h.call('GET', url(p.key), { as: 'viewer' })).json).toMatchObject({ available: false, why: expect.stringContaining('missing') });
  });
});

describe('recording keys', () => {
  it('preview writes nothing and keeps no file; confirm takes the same file, rev and planHash; nothing reaches a model', async () => {
    const p = await project('Keys');
    h.setProvider('mock');
    try {
      const req = (id: string) => loadRows(h.ctx.db, p.pid).find((r) => r.id === id)!.requirement;
      const file = csv([
        ['Issue key', 'Issue Type', 'Summary', 'Description', 'Custom field (Register ID)'],
        ['VCDP-101', 'Story', storySummary(req(rid(1))), '', rid(1)],
        ['VCDP-102', 'Story', storySummary(req(rid(2))), registerDescription(req(rid(2)), [['Register ID', rid(2)]]), ''],
        ['VCDP-950', 'Sub-task', 'Development: x', '', ''],
        ['VCDP-3', 'Story', 'Nothing like any row MARKER-QX7-UPLOAD', '', ''],
      ]);
      const counts = tableCounts(h.ctx.db);
      const disk = files(h.dir);
      const pv = await preview(p.key, file);
      expect(pv.status).toBe(200);
      expect(pv.json.plan).toMatchObject({ source: 'jira-csv', counts: { writes: 2, refused: 1 }, otherIssues: 1, refused: [{ line: 5, code: 'no-match' }] });
      expect(tableCounts(h.ctx.db)).toEqual(counts);
      expect(files(h.dir)).toEqual(disk);
      // stale rev, a different file, a replace that is not in the plan
      const { rev, plan } = pv.json;
      expect((await confirm(p.key, file, { rev: String(rev - 1), planHash: plan.planHash })).status).toBe(409);
      const other = csv([['Issue key', 'Register ID'], ['VCDP-101', rid(1)]]);
      const diff = await confirm(p.key, other, { rev: String(rev), planHash: plan.planHash });
      expect(diff.status).toBe(409);
      expect(diff.json.error.message).toContain('not what the preview showed');
      expect((await confirm(p.key, file, { rev: String(rev), planHash: plan.planHash, replace: JSON.stringify([`row:${rid(9)}`]) })).status).toBe(400);
      expect(tableCounts(h.ctx.db)).toEqual(counts);
      const ok = await confirm(p.key, file, { rev: String(rev), planHash: plan.planHash });
      expect(ok.status).toBe(200);
      expect(ok.json).toMatchObject({ recorded: { rows: 2, features: 0, replaced: 0 }, refused: 1 });
      const rows = loadRows(h.ctx.db, p.pid);
      expect(rows.find((r) => r.id === rid(1))!.jiraKey).toBe('VCDP-101');
      expect(rows.find((r) => r.id === rid(2))!.jiraKey).toBe('VCDP-102');
      expect(files(h.dir)).toEqual(disk);
      expect(h.seen).toEqual([]);
      for (const n of readdirSync(h.dir).filter((x) => x.startsWith('forge.db'))) expect(readFileSync(join(h.dir, n)).toString('latin1').includes('MARKER-QX7-UPLOAD'), n).toBe(false);
      const audit = h.ctx.db.prepare("select detail from audit where action = 'register.keys-recorded' and project_id = ?").all(p.pid) as { detail: string }[];
      expect(audit.length).toBe(1);
      expect(audit[0].detail).toMatch(/^Jira keys recorded from a Jira export \(CSV\): 2 rows and 0 features got a key/);
      expect(audit[0].detail).not.toContain('R-0001');
      // the same confirm again: the register moved on, so it is refused
      expect((await confirm(p.key, file, { rev: String(rev), planHash: plan.planHash })).status).toBe(409);
    } finally { h.setProvider(undefined); }
  });

  it('a key that would replace a different one needs a tick (one by one, or all shown)', async () => {
    const p = await project('Replace');
    seedKeys(h.ctx, p.pid, { rows: { [rid(1)]: 'VCDP-1', [rid(2)]: 'VCDP-2' } });
    const s = (id: string) => storySummary(loadRows(h.ctx.db, p.pid).find((r) => r.id === id)!.requirement);
    const file = csv([['Issue key', 'Register ID', 'Summary'], ['VCDP-901', rid(1), s(rid(1))], ['VCDP-902', rid(2), s(rid(2))], ['VCDP-903', rid(3), s(rid(3))]]);
    let pv = (await preview(p.key, file)).json;
    expect(pv.plan.replaces.map((r: { id: string; from: string }) => [r.id, r.from])).toEqual([[rid(1), 'VCDP-1'], [rid(2), 'VCDP-2']]);
    let ok = await confirm(p.key, file, { rev: String(pv.rev), planHash: pv.plan.planHash, replace: JSON.stringify([`row:${rid(2)}`]) });
    expect(ok.json).toMatchObject({ recorded: { rows: 2, replaced: 1 }, notReplaced: 1 });
    expect(loadRows(h.ctx.db, p.pid).slice(0, 3).map((r) => r.jiraKey)).toEqual(['VCDP-1', 'VCDP-902', 'VCDP-903']);
    pv = (await preview(p.key, file)).json;
    expect(pv.plan).toMatchObject({ unchanged: 2, counts: { writes: 0, replaces: 1 } });
    // nothing ticked and nothing new: refused, nothing changed
    expect((await confirm(p.key, file, { rev: String(pv.rev), planHash: pv.plan.planHash })).status).toBe(400);
    ok = await confirm(p.key, file, { rev: String(pv.rev), planHash: pv.plan.planHash, replaceAll: '1' });
    expect(ok.json).toMatchObject({ recorded: { rows: 1, replaced: 1 } });
    expect(loadRows(h.ctx.db, p.pid)[0].jiraKey).toBe('VCDP-901');
  });

  it('features are keyed by their anchor issue; the feature form then lists the stories\' keys and the feature\'s', async () => {
    const p = await project('Form keys');
    const f = insertFeature(h.ctx.db, p.pid, { anchor: '2.1.1', name: 'Provider credential tracking', rowIds: [rid(20), rid(21)] });
    const req = (id: string) => loadRows(h.ctx.db, p.pid).find((r) => r.id === id)!.requirement;
    const file = csv([
      ['Issue key', 'Summary', 'Description'],
      ['VCDP-900', `Feature ${f}: Provider credential tracking`, ''],
      ['VCDP-120', storySummary(req(rid(20))), ''],
      ['VCDP-121', storySummary(req(rid(21))), registerDescription(req(rid(21)), [['Register ID', rid(21)]])],
    ]);
    const pv = (await preview(p.key, file)).json;
    expect(pv.plan.counts).toMatchObject({ writes: 3, rows: 2, features: 1 });
    expect((await confirm(p.key, file, { rev: String(pv.rev), planHash: pv.plan.planHash })).status).toBe(200);
    expect(loadFeatures(h.ctx.db, p.pid)[0].jiraKey).toBe('VCDP-900');
    const form = await h.call('GET', `/api/projects/${p.key}/register/forms/${f}`, { as: 'viewer' });
    const jira = form.json.sections.find((s: { block: { id: string } }) => s.block?.id === 'jira').block;
    expect(jira.featureKey).toBe('VCDP-900');
    expect(jira.rows).toEqual([{ id: rid(20), key: 'VCDP-120', state: 'imported' }, { id: rid(21), key: 'VCDP-121', state: 'imported' }]);
  });

  it('recording keys keeps the check\'s dismissals and its acknowledgement (rowCellsHash ignores the key)', async () => {
    const p = await project('Gate kept', { bytes: await registerWorkbookBytes(SYNTHETIC_FIXED_COPY) });
    const db = h.ctx.db;
    db.prepare('update reqreg_row set excluded = 1 where project_id = ? and id in (?, ?)').run(p.pid, rid(16), rid(18));
    for (const id of SYNTHETIC_MOVES.ids) db.prepare('update reqreg_row set capability_override = ? where project_id = ? and id = ?').run(SYNTHETIC_MOVES.to, p.pid, id);
    for (const r of loadRows(db, p.pid)) if (r.solutionText.trim() && !r.solution) db.prepare("update reqreg_row set solution_text = 'Dev', solution_set_by_role = 'author' where project_id = ? and id = ?").run(p.pid, r.id);
    db.prepare('update reqreg_state set rev = rev + 1 where project_id = ?').run(p.pid);
    let check = checkRegister(db, p.pid);
    expect(check.gate.errors).toBe(0);
    const dismissible = check.open.find((x) => x.dismissible)!;
    saveDismissal(db, p.pid, dismissible.key, 'Two different letters', 'author', 'u', 'x');
    db.prepare('update reqreg_state set rev = rev + 1 where project_id = ?').run(p.pid);
    check = checkRegister(db, p.pid);
    saveAck(db, p.pid, check.gate.warningsHash!, check.gate.warnings, 'reviewer', 'u', 'x');
    db.prepare('update reqreg_state set rev = rev + 1 where project_id = ?').run(p.pid);
    const gateBefore = (await h.call('GET', `/api/projects/${p.key}/register/check`, { as: 'viewer' })).json.gate;
    expect(gateBefore.state).toBe('passes-with-warnings');
    expect(gateBefore.dismissed).toBe(1);
    const lines = loadRows(db, p.pid).filter((r) => !r.excluded).map((r) => [`VCDP-${100 + Number(r.id.slice(2))}`, r.id, storySummary(r.requirement)]);
    const file = csv([['Issue key', 'Register ID', 'Summary'], ...lines]);
    const pv = (await preview(p.key, file)).json;
    expect(pv.plan.counts.writes).toBe(60);
    const revBefore = getRev(db, p.pid);
    expect((await confirm(p.key, file, { rev: String(pv.rev), planHash: pv.plan.planHash })).status).toBe(200);
    expect(getRev(db, p.pid)).toBe(revBefore + 1);
    const gateAfter = (await h.call('GET', `/api/projects/${p.key}/register/check`, { as: 'viewer' })).json.gate;
    expect(gateAfter).toEqual(gateBefore);
    expect([...loadDismissals(db, p.pid).keys()]).toEqual([dismissible.key]);
    expect(checkRegister(db, p.pid).dismissed.map((d) => d.key)).toEqual([dismissible.key]);
  });
});

describe('hostile uploads', () => {
  it('not a workbook, an older .xls, a web page, an oversized file, no file, formula keys: each refused in plain words, nothing written', async () => {
    const p = await project('Hostile');
    const counts = tableCounts(h.ctx.db);
    const bad = async (file: Uint8Array | null, text: string) => {
      const r = file ? await preview(p.key, file) : await send(p.key, '/keys/preview', null, { as: 'author' });
      expect(r.status).toBe(400);
      expect(r.json.error.message).toContain(text);
    };
    await bad(Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0x9f, 0x92, 0x96]), 'neither an Excel workbook');
    await bad(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), 'older Excel file');
    await bad(Buffer.from('<!DOCTYPE html><html><body><table></table></body></html>'), 'web page');
    await bad(Buffer.alloc(20 * 1024 * 1024 + 10, 65), 'larger than 20 MB');
    await bad(null, 'form field named "file"');
    // CSV cannot hold a formula cell: a key typed as a formula fails the key pattern
    const f = await preview(p.key, csv([['Issue key', 'Register ID'], ['=HYPERLINK("http://bad.example.test","VCDP-1")', rid(1)], ['+VCDP-2', rid(2)]]));
    expect(f.json.plan.refused.map((r: { code: string }) => r.code)).toEqual(['key-pattern', 'key-pattern']);
    // an Excel export whose key column is all formulas
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Issues');
    ws.addRow(['Issue key', 'Register ID']);
    for (let i = 1; i <= 5; i++) ws.addRow([{ formula: `"VCDP-"&${i}`, result: `VCDP-${i}` }, rid(i)]);
    const x = await preview(p.key, Buffer.from(await wb.xlsx.writeBuffer()));
    expect(x.json.plan).toMatchObject({ source: 'jira-xlsx', counts: { writes: 0, refused: 5 } });
    expect(new Set(x.json.plan.refused.map((r: { code: string }) => r.code))).toEqual(new Set(['key-formula']));
    // a zip that claims to unpack past the guard is refused before anything is unpacked
    const bomb = Buffer.from(await registerWorkbookBytes());
    const eocd = bomb.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    bomb.writeUInt32LE(0xf0000000, bomb.readUInt32LE(eocd + 16) + 24);
    await bad(bomb, 'would unpack to more than 400 MB');
    expect(tableCounts(h.ctx.db)).toEqual(counts); // the audit table included
  });
});

describe('5,000 rows', () => {
  it('the key preview of a 5,000 line Jira export in a stated time', async () => {
    const p = await project('Large', { bytes: await largeWorkbookBytes(5000) });
    const rows = loadRows(h.ctx.db, p.pid);
    // every line carries its Summary, which a line joined by an ID must agree with; a third join by the Description line
    const lines = rows.map((r, i) => [`VCDP-${i + 1}`, i % 3 === 0 ? r.id : '', i % 3 === 1 ? registerDescription(r.requirement, [['Register ID', r.id]]) : '', storySummary(r.requirement)]);
    const file = csv([['Issue key', 'Register ID', 'Description', 'Summary'], ...lines]);
    const t0 = Date.now();
    const pv = await preview(p.key, file);
    const ms = Date.now() - t0;
    console.log(`[writeback] 5,000 line Jira export: key preview in ${ms} ms (${pv.json.plan.counts.writes} keys planned)`);
    expect(pv.status).toBe(200);
    expect(pv.json.plan.counts.writes).toBe(5000);
    expect(ms).toBeLessThan(10_000);
    const t1 = Date.now();
    const d = await download(p.key);
    console.log(`[writeback] 5,000 rows: download over HTTP in ${Date.now() - t1} ms (${d.bytes.length} bytes)`);
    expect(d.status).toBe(200);
    // the same download with a key typed on every row, previewed as the write-back workbook
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(d.bytes as never);
    const ws = wb.getWorksheet('Register')!;
    let keyCol = 0; let idCol = 0;
    ws.getRow(3).eachCell((c, n) => { if (c.value === 'Jira key') keyCol = n; if (c.value === 'Register ID') idCol = n; });
    let typed = 0;
    for (let r = 4; r <= ws.rowCount; r++) if (ws.getCell(r, idCol).value) { ws.getCell(r, keyCol).value = `WB-${r}`; typed++; }
    const typedBytes = Buffer.from(await wb.xlsx.writeBuffer());
    const t2 = Date.now();
    const wpv = await preview(p.key, typedBytes);
    console.log(`[writeback] 5,000 rows: key preview of the write-back workbook (${typedBytes.length} bytes, ${typed} keys typed) in ${Date.now() - t2} ms`);
    expect(wpv.status).toBe(200);
    expect(wpv.json.plan.source).toBe('writeback');
    expect(wpv.json.plan).toMatchObject({ refused: [], counts: { writes: 5000 } });
  }, 120_000);
});
