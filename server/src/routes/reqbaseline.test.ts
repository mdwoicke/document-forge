// HTTP tests for routes/reqbaseline.ts on a throwaway server: every route with every role (401, 403), the upload and
// mapping of the synthetic current-system document (equal to seedBaseline), a GET never writes, a stale rev answers 409
// on every write, hostile files, each tag confirmed, changed and cleared, a confirmed tag going back to a suggestion when
// the row text changes, the New for new system list (the cell never written), the half-of-rows rule and the feature
// form seam, the Excel download with formula guards, delete, and that no model is ever called.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { startHarness, type Harness } from '../decisions/test-fixtures.ts';
import { BASELINE_FILE, makeRegisterProject, rid, seedBaseline, seedRegister } from '../reqregister/fixture.ts';
import { baselineDir, bumpRev, loadBaseline, sha256, tableCounts } from '../reqregister/store.ts';
import { insertFeature } from '../reqregister/form-readback.ts';
import type { BaselineRowsPage, BaselineSummary } from '../../../shared/reqregister-baseline.ts';
import type { AuditEntry } from '../../../shared/types.ts';

const PACK = join(import.meta.dirname, '..', '..', '..', 'test-docs', '04-requirements-register');
const FILE = readFileSync(join(PACK, BASELINE_FILE));

let h: Harness; let key: string; let pid: string; let base: string;
let other: { key: string; id: string };
let noReg: { key: string; id: string };

async function raw(path: string, as: string, init: RequestInit = {}) {
  return fetch(`${h.base}${path}`, { ...init, headers: { Origin: h.base, ...(as ? { Cookie: h.jars[as] } : {}), ...(init.headers ?? {}) } });
}
async function uploadAs(k: string, bytes: Uint8Array, name: string, as = 'author', rev?: number | string) {
  const fd = new FormData();
  if (rev !== undefined) fd.append('rev', String(rev));
  fd.append('file', new Blob([Buffer.from(bytes)]), name);
  const res = await raw(`/api/projects/${k}/register/baseline/upload`, as, { method: 'POST', body: fd });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined };
}
const summary = async (k = key, as = 'viewer') => (await h.call('GET', `/api/projects/${k}/register/baseline`, { as })).json as BaselineSummary;
const rows = async (q = '', as = 'viewer') => (await h.call('GET', `${base}/rows${q}`, { as })).json as BaselineRowsPage;
const rev = async (k = key) => (await summary(k)).rev;
const regTables = (c: Record<string, number>) => Object.fromEntries(Object.entries(c).filter(([k]) => k !== 'audit'));
const audits = () => h.ctx.repo.listAudit({ projectId: pid, limit: 1000 }).filter((a: AuditEntry) => a.action.startsWith('register.baseline'));
const rowSnapshot = () => JSON.stringify(h.ctx.db.prepare('select * from reqreg_row where project_id = ? order by id').all(pid));
const MAPPING = { sheet: 'Current system', headerRow: 3, columns: { key: 1, summary: 2, description: 3, group: 4 } };

beforeAll(async () => {
  h = await startHarness('reqbaseline', ['reqregister', 'reqforms', 'reqbaseline']);
  ({ key, pid } = makeRegisterProject(h.ctx, 'Dental register'));
  base = `/api/projects/${key}/register/baseline`;
  await seedRegister(h.ctx, pid);
  const o = makeRegisterProject(h.ctx, 'Seeded baseline');
  other = { key: o.key, id: o.pid };
  await seedRegister(h.ctx, other.id);
  await seedBaseline(h.ctx, other.id);
  const n = makeRegisterProject(h.ctx, 'No register');
  noReg = { key: n.key, id: n.pid };
}, 60_000);
afterAll(async () => { await h.close(); });

describe('who can do what', () => {
  const writes = (): [string, string, unknown][] => [
    ['POST', `${base}/confirm`, { ...MAPPING, rev: 0 }],
    ['DELETE', base, { rev: 0 }],
    ['PUT', `${base}/tags`, { rowIds: ['R-0001'], confirmed: true, rev: 0 }],
    ['PUT', `${base}/features/F-1.1.1-01`, { group: null, rev: 0 }],
  ];
  it('signed out gets 401 on every route', async () => {
    for (const path of [base, `${base}/rows`]) expect((await h.call('GET', path)).status, path).toBe(401);
    expect((await raw(`/api/projects/${key}/register/baseline.xlsx`, '')).status).toBe(401);
    expect((await uploadAs(key, FILE, BASELINE_FILE, '', 0)).status).toBe(401);
    for (const [m, p, b] of writes()) expect((await h.call(m, p, { body: b })).status, `${m} ${p}`).toBe(401);
  });
  it('viewers and reviewers get 403 on every write and nothing changes', async () => {
    const before = tableCounts(h.ctx.db);
    for (const as of ['viewer', 'reviewer']) {
      expect((await uploadAs(key, FILE, BASELINE_FILE, as, 0)).status, as).toBe(403);
      for (const [m, p, b] of writes()) expect((await h.call(m, p, { as, body: b })).status, `${as} ${m} ${p}`).toBe(403);
    }
    expect(tableCounts(h.ctx.db)).toEqual(before);
  });
  it('every role reads', async () => {
    for (const as of ['viewer', 'reviewer', 'author', 'admin']) {
      expect((await h.call('GET', base, { as })).status).toBe(200);
      expect((await h.call('GET', `${base}/rows`, { as })).status).toBe(200);
    }
  });
});

describe('before any document', () => {
  it('reads as empty, every row New, and writes nothing', async () => {
    const before = tableCounts(h.ctx.db);
    const s = await summary();
    expect(s).toMatchObject({ hasRegister: true, file: null, pending: null, items: 0, rowsTotal: 62, threshold: 0.5 });
    expect(s.counts.new.total).toBe(62);
    expect((await raw(`/api/projects/${key}/register/baseline.xlsx`, 'viewer')).status).toBe(404);
    expect(tableCounts(h.ctx.db)).toEqual(before);
  });
  it('a project with no register cannot upload', async () => {
    const r = await uploadAs(noReg.key, FILE, BASELINE_FILE, 'author', 0);
    expect(r.status).toBe(404);
    expect((await summary(noReg.key)).hasRegister).toBe(false);
  });
});

describe('hostile files', () => {
  it('refuses the wrong type, a file that is not a workbook, a zip bomb, binary CSV, an empty file and an oversized file, keeping nothing', async () => {
    const before = tableCounts(h.ctx.db);
    const r0 = await rev();
    const cases: [Uint8Array, string, RegExp][] = [
      [Buffer.from('Key,Summary\nA-1,x\n'), 'baseline.txt', /\.xlsx\) or a CSV file/],
      [Buffer.from('not a zip at all'), 'baseline.xlsx', /not an Excel workbook/],
      [Buffer.from(await new JSZip().file('a.txt', 'x').generateAsync({ type: 'nodebuffer' })), 'baseline.xlsx', /could not be read as an Excel workbook/],
      [Buffer.from([0x4b, 0x65, 0x79, 0x00, 0x01, 0x02]), 'baseline.csv', /not a CSV text file/],
      [Buffer.alloc(0), 'baseline.csv', /empty/],
    ];
    const bomb = Buffer.from(FILE);
    const eocd = bomb.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    bomb.writeUInt32LE(0xf0000000, bomb.readUInt32LE(eocd + 16) + 24);
    cases.push([bomb, 'bomb.xlsx', /would unpack to more than 400 MB/]);
    for (const [bytes, name, msg] of cases) {
      const r = await uploadAs(key, bytes, name, 'author', r0);
      expect(r.status, name).toBe(400);
      expect(JSON.stringify(r.json), name).toMatch(msg);
    }
    const big = await uploadAs(key, Buffer.alloc(21 * 1024 * 1024, 65), 'big.csv', 'author', r0);
    expect(big.status).toBe(400);
    expect(JSON.stringify(big.json)).toMatch(/20 MB/);
    expect(tableCounts(h.ctx.db)).toEqual(before);
    expect(existsSync(baselineDir(h.ctx.dataDir, pid))).toBe(false);
  });
  it('a CSV with a header of 100,000 commas is refused fast with a plain sentence, keeping nothing (review finding 2)', async () => {
    const before = tableCounts(h.ctx.db);
    const csv = 'Key,Summary' + ','.repeat(100000) + '\n' + Array.from({ length: 2000 }, (_, i) => `K${i},s${i}`).join('\n');
    const t0 = Date.now();
    const r = await uploadAs(key, Buffer.from(csv), 'wide.csv', 'author', await rev());
    expect(r.status).toBe(400);
    expect(r.json.error.message).toMatch(/has text in column 257; Document Forge reads sheets of up to 256 columns.*Nothing was kept/);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(tableCounts(h.ctx.db)).toEqual(before);
    expect(existsSync(baselineDir(h.ctx.dataDir, pid))).toBe(false);
  });
  it('an upload without rev, or with a stale one, is refused', async () => {
    expect((await uploadAs(key, FILE, BASELINE_FILE, 'author')).status).toBe(400);
    expect((await uploadAs(key, FILE, BASELINE_FILE, 'author', (await rev()) - 1)).status).toBe(409);
  });
});

describe('upload and mapping', () => {
  it('upload keeps the file, guesses the header row and columns, writes no item', async () => {
    const r = await uploadAs(key, FILE, BASELINE_FILE, 'author', await rev());
    expect(r.status).toBe(201);
    expect(r.json.guess).toMatchObject({ sheet: 'Current system', headerRow: 3, columns: { key: 1, summary: 2, description: 3, group: 4 } });
    const s = await summary();
    expect(s.file).toMatchObject({ fileName: BASELINE_FILE, confirmed: false, bytes: FILE.length });
    expect(s.pending?.sheets.map((x) => x.name)).toEqual(['Current system', 'About']);
    expect(s.items).toBe(0);
    expect(JSON.stringify(s)).not.toMatch(/rawPath|raw_path|forge-reqbaseline|current-system\.xlsx/);
    expect(h.ctx.db.prepare('select count(*) as n from reqreg_baseline_item where project_id = ?').get(pid)).toEqual({ n: 0 });
  });
  it('a GET while the mapping waits shows the preview stored at upload and never opens the kept file (review finding 2)', async () => {
    const kept = loadBaseline(h.ctx.db, pid).file!.rawPath;
    const bytes = readFileSync(kept);
    const shown = (await summary()).pending;
    writeFileSync(kept, 'not a workbook any more');
    try {
      const before = tableCounts(h.ctx.db);
      const s = await summary();
      expect(s.pending).toEqual(shown);
      expect(s.pending?.sheets.map((x) => x.name)).toEqual(['Current system', 'About']);
      expect(s.pending?.missing).toBeUndefined();
      expect(tableCounts(h.ctx.db)).toEqual(before);
      // an upload kept before the preview was stored: a plain "upload it again", and still no read of the file
      const stored = (h.ctx.db.prepare('select preview from reqreg_baseline where project_id = ?').get(pid) as { preview: string }).preview;
      h.ctx.db.prepare('update reqreg_baseline set preview = null where project_id = ?').run(pid);
      const old = await summary();
      expect(old.pending).toMatchObject({ sheets: [], missing: true });
      h.ctx.db.prepare('update reqreg_baseline set preview = ? where project_id = ?').run(stored, pid);
    } finally { writeFileSync(kept, bytes); }
  });
  it('refuses a mapping with no text column or a missing sheet, and a stale rev', async () => {
    const r0 = await rev();
    expect((await h.call('POST', `${base}/confirm`, { as: 'author', body: { ...MAPPING, columns: { key: 1, group: 4 }, rev: r0 } })).status).toBe(400);
    expect((await h.call('POST', `${base}/confirm`, { as: 'author', body: { ...MAPPING, sheet: 'Nope', rev: r0 } })).status).toBe(400);
    expect((await h.call('POST', `${base}/confirm`, { as: 'author', body: { ...MAPPING, rev: r0 - 1 } })).status).toBe(409);
  });
  it('confirming reads exactly the items seedBaseline stores (Description as the text, as typed)', async () => {
    const r = await h.call('POST', `${base}/confirm`, { as: 'author', body: { ...MAPPING, rev: await rev() } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json.count).toBe(40);
    const mine = loadBaseline(h.ctx.db, pid);
    const seeded = loadBaseline(h.ctx.db, other.id);
    expect(mine.items).toEqual(seeded.items);
    expect(mine.file?.mapping).toMatchObject({ sheet: 'Current system', headerRow: 3, columns: { key: 1, summary: 2, description: 3, group: 4 } });
    expect(mine.items.find((i) => i.key === 'LEG-714')!.text).toBe('\tStarts with a tab\nthen a line break inside the cell\nand another');
    expect(mine.items.every((i) => i.textHash === sha256(i.text))).toBe(true);
  });
  it('a second upload is refused while this one is in use', async () => {
    const r = await uploadAs(key, FILE, BASELINE_FILE, 'author', await rev());
    expect(r.status).toBe(409);
  });
});

describe('suggested tags', () => {
  it('counts match the answer key: 15 Carried, 11 Changed (8 near copies and 3 near-duplicates), 36 New', async () => {
    const s = await summary();
    expect(s.counts).toEqual({ carried: { total: 15, confirmed: 0, suggested: 15 }, changed: { total: 11, confirmed: 0, suggested: 11 }, new: { total: 36, confirmed: 0, suggested: 36 } });
    const carried = (await rows('?tag=carried&limit=200')).rows.map((r) => r.rowId);
    expect(carried).toEqual(['R-0001', 'R-0002', 'R-0003', 'R-0009', 'R-0013', 'R-0014', 'R-0020', 'R-0021', 'R-0022', 'R-0029', 'R-0030', 'R-0035', 'R-0036', 'R-0054', 'R-0055']);
    const changed = (await rows('?tag=changed&limit=200')).rows;
    expect(Object.fromEntries(changed.map((r) => [r.rowId, r.item?.key]))).toEqual({
      'R-0005': 'LEG-104', 'R-0007': 'LEG-105', 'R-0010': 'LEG-106', 'R-0017': 'LEG-203', 'R-0023': 'LEG-304', 'R-0032': 'LEG-401',
      'R-0034': 'LEG-403', 'R-0037': 'LEG-503', 'R-0039': 'LEG-101', 'R-0057': 'LEG-603', 'R-0058': 'LEG-604',
    });
    expect(changed.find((r) => r.rowId === 'R-0023')!.score).toBeCloseTo(0.58, 2);
    // the blank requirement (R-0012) matches nothing
    expect((await rows('?q=R-0012')).rows[0]).toMatchObject({ tag: 'new', item: null });
  });
  it('a GET never writes, and pages are stable', async () => {
    const before = tableCounts(h.ctx.db);
    await summary(); await summary(key, 'admin');
    const p1 = await rows('?limit=50');
    const p2 = await rows('?limit=50&offset=50');
    await rows('?state=stale'); await rows('?tag=new&state=suggested&q=member');
    expect(p1.total).toBe(62);
    expect([...p1.rows, ...p2.rows].map((r) => r.rowId)).toHaveLength(62);
    expect(p1.suggestedIds).toHaveLength(62);
    expect(tableCounts(h.ctx.db)).toEqual(before);
    expect((await h.call('GET', `${base}/rows?tag=bad`, { as: 'viewer' })).status).toBe(400);
  });
});

describe('confirming, changing and clearing tags', () => {
  let snapshot = '';
  beforeAll(() => { snapshot = rowSnapshot(); });

  it('stale rev 409 and unknown rows 400, nothing stored', async () => {
    const r0 = await rev();
    expect((await h.call('PUT', `${base}/tags`, { as: 'author', body: { rowIds: ['R-0001'], confirmed: true, rev: r0 - 1 } })).status).toBe(409);
    expect((await h.call('PUT', `${base}/tags`, { as: 'author', body: { rowIds: ['R-9999'], confirmed: true, rev: r0 } })).status).toBe(400);
    expect(loadBaseline(h.ctx.db, pid).tags).toHaveLength(0);
  });
  it('confirm all shown stores the suggestions as they stand', async () => {
    const page = await rows('?limit=50');
    const r = await h.call('PUT', `${base}/tags`, { as: 'author', body: { rowIds: page.suggestedIds, confirmed: true, rev: page.rev } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json.count).toBe(62);
    const s = await summary();
    expect(s.counts).toEqual({ carried: { total: 15, confirmed: 15, suggested: 0 }, changed: { total: 11, confirmed: 11, suggested: 0 }, new: { total: 36, confirmed: 36, suggested: 0 } });
    const t = loadBaseline(h.ctx.db, pid).tags.find((x) => x.rowId === 'R-0039')!;
    expect(t).toMatchObject({ tag: 'changed', confirmed: true, byRole: 'author' });
    // confirming again changes nothing
    const again = await h.call('PUT', `${base}/tags`, { as: 'author', body: { rowIds: ['R-0001'], confirmed: true, rev: s.rev } });
    expect(again.json.count).toBe(0);
  });
  it('each tag changed both ways: Carried to New, New to Changed against a chosen key, Changed to Carried', async () => {
    let r = await h.call('PUT', `${base}/tags`, { as: 'author', body: { rowIds: ['R-0013'], tag: 'new', confirmed: true, rev: await rev() } });
    expect(r.status).toBe(200);
    r = await h.call('PUT', `${base}/tags`, { as: 'author', body: { rowIds: ['R-0040'], tag: 'changed', itemId: 'LEG-102', confirmed: true, rev: await rev() } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    r = await h.call('PUT', `${base}/tags`, { as: 'author', body: { rowIds: ['R-0039'], tag: 'carried', confirmed: true, rev: await rev() } });
    expect(r.status).toBe(200);
    const by = Object.fromEntries((await rows('?limit=200')).rows.map((x) => [x.rowId, x]));
    expect(by['R-0013']).toMatchObject({ tag: 'new', state: 'confirmed', item: null, suggestion: { tag: 'carried' } });
    expect(by['R-0040']).toMatchObject({ tag: 'changed', state: 'confirmed', item: { key: 'LEG-102' }, suggestion: { tag: 'new' } });
    expect(by['R-0039']).toMatchObject({ tag: 'carried', state: 'confirmed', item: { key: 'LEG-101' } });
    // New with an item, an unknown item and New to Changed with no item to take are refused
    expect((await h.call('PUT', `${base}/tags`, { as: 'author', body: { rowIds: ['R-0041'], tag: 'new', itemId: 'LEG-101', confirmed: true, rev: await rev() } })).status).toBe(400);
    expect((await h.call('PUT', `${base}/tags`, { as: 'author', body: { rowIds: ['R-0041'], tag: 'changed', itemId: 'LEG-999', confirmed: true, rev: await rev() } })).status).toBe(400);
    expect((await h.call('PUT', `${base}/tags`, { as: 'author', body: { rowIds: ['R-0041'], tag: 'changed', confirmed: true, rev: await rev() } })).status).toBe(400);
  });
  it('clearing puts a row back to its suggestion', async () => {
    const r = await h.call('PUT', `${base}/tags`, { as: 'author', body: { rowIds: ['R-0013'], confirmed: false, rev: await rev() } });
    expect(r.json.count).toBe(1);
    const x = (await rows('?q=R-0013')).rows[0];
    expect(x).toMatchObject({ tag: 'carried', state: 'suggested', stored: null });
  });
  it('a confirmed tag whose row text changed counts as a suggestion again and is listed; the GET deletes nothing', async () => {
    h.ctx.db.prepare("update reqreg_row set requirement = requirement || ' Also by text message.', text_hash = 'changed' where project_id = ? and id = 'R-0002'").run(pid);
    bumpRev(h.ctx.db, pid);
    const before = tableCounts(h.ctx.db);
    const s = await summary();
    expect(s.stale).toEqual(['R-0002']);
    const x = (await rows('?state=stale')).rows;
    expect(x.map((v) => v.rowId)).toEqual(['R-0002']);
    expect(x[0].stored).toMatchObject({ tag: 'carried' });
    expect(x[0].suggestion.tag).toBe('changed');
    expect(tableCounts(h.ctx.db)).toEqual(before);
    // confirming again takes the new suggestion
    const r = await h.call('PUT', `${base}/tags`, { as: 'author', body: { rowIds: ['R-0002'], confirmed: true, rev: s.rev } });
    expect(r.json.count).toBe(1);
    expect((await summary()).stale).toEqual([]);
    h.ctx.db.prepare("update reqreg_row set requirement = replace(requirement, ' Also by text message.', ''), text_hash = ? where project_id = ? and id = 'R-0002'")
      .run(sha256((h.ctx.db.prepare("select requirement from reqreg_row where project_id = ? and id = 'R-0002'").get(pid) as { requirement: string }).requirement.replace(' Also by text message.', '')), pid);
    bumpRev(h.ctx.db, pid);
    snapshot = rowSnapshot();
  });
  it('rows whose New for new system disagrees with a confirmed tag are listed, and the register row is never written', async () => {
    const s = await summary();
    // every carried row of the synthetic register says Yes; R-0039 was confirmed Carried by a person too
    expect(s.disagreements.filter((d) => d.tag === 'carried').map((d) => d.rowId)).toContain('R-0039');
    expect(s.disagreements.every((d) => (d.tag === 'carried' && /^yes$/i.test(d.cell.trim())) || (d.tag === 'new' && /^no$/i.test(d.cell.trim())))).toBe(true);
    expect(s.disagreements.some((d) => d.tag === 'new')).toBe(true);
    expect(rowSnapshot()).toBe(snapshot);
  });
  it('the mapping cannot change once tags are confirmed', async () => {
    expect((await h.call('POST', `${base}/confirm`, { as: 'author', body: { ...MAPPING, rev: await rev() } })).status).toBe(409);
  });
});

describe('confirmed tags for rows no longer in the register (review finding 4)', () => {
  // A replacement matches rows by their text (importer.ts matchRows), so a row whose requirement was edited gets a new id
  // and the old id is marked gone: its confirmed tag is left. Simulated here as the importer does it (gone = 1).
  it('are listed on the summary, cleared only by a person (audited with a count), and a GET deletes nothing', async () => {
    const k = other.key; const b = `/api/projects/${k}/register/baseline`;
    const sum = async () => (await h.call('GET', b, { as: 'viewer' })).json as BaselineSummary;
    let r = await h.call('PUT', `${b}/tags`, { as: 'author', body: { rowIds: ['R-0005', 'R-0006'], confirmed: true, rev: (await sum()).rev } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    h.ctx.db.prepare("update reqreg_row set gone = 1 where project_id = ? and id = 'R-0005'").run(other.id);
    bumpRev(h.ctx.db, other.id);
    const before = tableCounts(h.ctx.db);
    let s = await sum();
    expect(s.orphaned).toEqual(['R-0005']);
    expect(s.stale).toEqual([]);
    expect(s.hasDecisions).toBe(true);
    expect(tableCounts(h.ctx.db)).toEqual(before);
    // the ordinary clear refuses an id that is not a live row; the orphan clear takes them all
    expect((await h.call('PUT', `${b}/tags`, { as: 'author', body: { rowIds: ['R-0005'], confirmed: false, rev: s.rev } })).status).toBe(400);
    expect((await h.call('DELETE', `${b}/orphans`, { as: 'viewer', body: { rev: s.rev } })).status).toBe(403);
    expect((await h.call('DELETE', `${b}/orphans`, { as: 'author', body: { rev: s.rev - 1 } })).status).toBe(409);
    r = await h.call('DELETE', `${b}/orphans`, { as: 'author', body: { rev: s.rev } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json).toMatchObject({ count: 1, message: '1 confirmed tag for rows no longer in the register was cleared.' });
    s = await sum();
    expect(s.orphaned).toEqual([]);
    expect(s.counts.carried.confirmed + s.counts.changed.confirmed + s.counts.new.confirmed).toBe(1);
    const a = h.ctx.repo.listAudit({ projectId: other.id, limit: 50 }).find((x: AuditEntry) => x.action === 'register.baseline-orphans-cleared')!;
    expect(a.detail).toBe('1 confirmed tag for rows no longer in the register cleared.');
    r = await h.call('DELETE', `${b}/orphans`, { as: 'author', body: { rev: s.rev } });
    expect(r.json).toMatchObject({ count: 0 });
    h.ctx.db.prepare("update reqreg_row set gone = 0 where project_id = ? and id = 'R-0005'").run(other.id);
    await h.call('PUT', `${b}/tags`, { as: 'author', body: { rowIds: ['R-0006'], confirmed: false, rev: (await sum()).rev } });
    bumpRev(h.ctx.db, other.id);
  });
});

describe('bidirectional controls in item text (review finding 6)', () => {
  it('never reach the screen: the rows answer shows the item text without them', async () => {
    const b = `/api/projects/${other.key}/register/baseline`;
    const was = (h.ctx.db.prepare("select text, text_hash from reqreg_baseline_item where project_id = ? and id = 'B-0001'").get(other.id) as { text: string; text_hash: string });
    h.ctx.db.prepare("update reqreg_baseline_item set text = ?, text_hash = 'spoof' where project_id = ? and id = 'B-0001'").run(`${was.text} \u202Edaer\u202C\u2066x\u2069\u0007`, other.id);
    try {
      const page = (await h.call('GET', `${b}/rows?limit=200`, { as: 'viewer' })).json as BaselineRowsPage;
      const lines = page.rows.filter((x) => x.item?.id === 'B-0001' || x.suggestion.item?.id === 'B-0001');
      expect(lines.length).toBeGreaterThan(0);
      for (const l of lines) for (const it of [l.item, l.suggestion.item]) if (it) expect(it.text).not.toMatch(/[\u202A-\u202E\u2066-\u2069\u0007]/);
    } finally {
      h.ctx.db.prepare("update reqreg_baseline_item set text = ?, text_hash = ? where project_id = ? and id = 'B-0001'").run(was.text, was.text_hash, other.id);
    }
  });
});

describe('features that existed before', () => {
  let FE = ''; let FHALF = ''; let FLESS = '';
  beforeAll(async () => {
    // fresh suggestions: clear every confirmed tag first
    const all = (await rows('?limit=200')).rows.map((r) => r.rowId);
    await h.call('PUT', `${base}/tags`, { as: 'author', body: { rowIds: all, confirmed: false, rev: await rev() } });
    FE = insertFeature(h.ctx.db, pid, { anchor: '1.1.1', name: 'Unified enrollment intake', rowIds: [rid(1), rid(2), rid(3)] });
    // 2 of 4 rows match Card vendor feed: exactly half, suggested
    FHALF = insertFeature(h.ctx.db, pid, { anchor: '1.2.1', name: 'ID card file', rowIds: [rid(13), rid(14), rid(40), rid(41)] });
    // 1 of 3 rows matches Provider licence tracking: under half, not suggested
    FLESS = insertFeature(h.ctx.db, pid, { anchor: '2.1.1', name: 'Credential tracking', rowIds: [rid(20), rid(42), rid(43)] });
    bumpRev(h.ctx.db, pid);
  });
  it('suggests the group at least half of the rows match (2 of 4 yes, 1 of 3 no)', async () => {
    const f = Object.fromEntries((await summary()).features.map((x) => [x.featureId, x]));
    expect(f[FE]).toMatchObject({ rows: 3, suggestion: { group: 'Legacy enrollment intake', matched: 3 }, confirmed: null });
    expect(f[FHALF]).toMatchObject({ rows: 4, suggestion: { group: 'Card vendor feed', matched: 2 } });
    expect(f[FLESS]).toMatchObject({ rows: 3, suggestion: null, matchedBy: [{ group: 'Provider licence tracking', matched: 1 }] });
  });
  it('lists Dev rows in no feature whose matches share a group, and creates nothing', async () => {
    const before = tableCounts(h.ctx.db);
    const s = await summary();
    const g = Object.fromEntries(s.unfeatured.map((u) => [u.group, u.rowIds]));
    expect(g['Referral desk']).toEqual(['R-0035', 'R-0036', 'R-0037']);
    expect(g['Legacy enrollment intake']).not.toContain('R-0001');
    expect(tableCounts(h.ctx.db)).toEqual(before);
  });
  it('a person confirms it, the form reads it, a stale rev or an unknown group is refused, and it can be cleared', async () => {
    const r0 = await rev();
    expect((await h.call('PUT', `${base}/features/${FE}`, { as: 'author', body: { group: 'Legacy enrollment intake', rev: r0 - 1 } })).status).toBe(409);
    expect((await h.call('PUT', `${base}/features/${FE}`, { as: 'author', body: { group: 'Not a group', rev: r0 } })).status).toBe(400);
    expect((await h.call('PUT', `${base}/features/F-9.9-01`, { as: 'author', body: { group: 'Legacy enrollment intake', rev: r0 } })).status).toBe(404);
    const ok = await h.call('PUT', `${base}/features/${FE}`, { as: 'author', body: { group: 'Legacy enrollment intake', rev: r0 } });
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);
    expect((await summary()).features.find((x) => x.featureId === FE)!.confirmed).toMatchObject({ group: 'Legacy enrollment intake', byRole: 'author' });
    const form = await h.call('GET', `/api/projects/${key}/register/forms/${FE}`, { as: 'viewer' });
    expect(form.status).toBe(200);
    expect(JSON.stringify(form.json)).toContain('Existed in the current system as: Legacy enrollment intake');
    const cleared = await h.call('PUT', `${base}/features/${FE}`, { as: 'author', body: { group: null, rev: await rev() } });
    expect(cleared.status).toBe(200);
    expect((await summary()).features.find((x) => x.featureId === FE)!.confirmed).toBeNull();
    await h.call('PUT', `${base}/features/${FE}`, { as: 'author', body: { group: 'Legacy enrollment intake', rev: await rev() } });
  });
});

describe('the Excel sheet', () => {
  it('lists every row with its tag and guards every formula-like cell', async () => {
    const before = regTables(tableCounts(h.ctx.db));
    const res = await raw(`/api/projects/${key}/register/baseline.xlsx`, 'viewer');
    expect(res.status).toBe(200);
    expect(regTables(tableCounts(h.ctx.db))).toEqual(before);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await res.arrayBuffer()) as never);
    const ws = wb.getWorksheet('Baseline tags')!;
    expect(ws.rowCount).toBe(63);
    const values: unknown[] = [];
    ws.eachRow((r) => r.eachCell((c) => values.push(c.value)));
    expect(values.every((v) => typeof v === 'string')).toBe(true);
    expect(values.some((v) => typeof v === 'string' && /^[=+\-@\t\r]/.test(v))).toBe(false);
    const r1 = ws.getRow(2).values as unknown[];
    expect(r1.slice(1, 6)).toEqual(['R-0001', 'Register', expect.any(String), expect.any(String), 'Carried']);
  });
  it('hostile item texts reach the sheet as text: confirm a row against the =1+1 key and the =HYPERLINK item', async () => {
    const items = loadBaseline(h.ctx.db, pid).items;
    const eq = items.find((i) => i.key === '=1+1')!;
    const link = items.find((i) => i.key === 'LEG-709')!;
    await h.call('PUT', `${base}/tags`, { as: 'author', body: { rowIds: ['R-0044'], tag: 'changed', itemId: eq.id, confirmed: true, rev: await rev() } });
    await h.call('PUT', `${base}/tags`, { as: 'author', body: { rowIds: ['R-0045'], tag: 'changed', itemId: link.id, confirmed: true, rev: await rev() } });
    const res = await raw(`/api/projects/${key}/register/baseline.xlsx`, 'author');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await res.arrayBuffer()) as never);
    const ws = wb.getWorksheet('Baseline tags')!;
    const find = (id: string) => { let v: unknown[] = []; ws.eachRow((r) => { if (r.getCell(1).value === id) v = r.values as unknown[]; }); return v; };
    expect(find('R-0044')[8]).toBe("'=1+1");
    expect(find('R-0045')[11]).toBe(`'${link.text}`);
    ws.eachRow((r) => r.eachCell((c) => expect(c.formula ?? null).toBeNull()));
  });
});

describe('delete', () => {
  it('stale rev 409, then removes the document, its items, tags and feature links and the kept file; the register is unchanged', async () => {
    const snap = rowSnapshot();
    expect((await h.call('DELETE', base, { as: 'author', body: { rev: (await rev()) - 1 } })).status).toBe(409);
    const r = await h.call('DELETE', base, { as: 'author', body: { rev: await rev() } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const b = loadBaseline(h.ctx.db, pid);
    expect(b).toEqual({ file: null, items: [], tags: [], features: [] });
    expect(existsSync(baselineDir(h.ctx.dataDir, pid))).toBe(false);
    expect(rowSnapshot()).toBe(snap);
    expect((await h.call('DELETE', base, { as: 'author', body: { rev: await rev() } })).status).toBe(404);
  });
});

describe('audit and the model', () => {
  it('audit entries hold ids, counts and lengths only: no file name, no group name, no cell text', () => {
    const a = audits();
    expect(a.map((x) => x.action)).toEqual(expect.arrayContaining([
      'register.baseline-upload', 'register.baseline-mapping', 'register.baseline-tags-confirmed', 'register.baseline-tags-set',
      'register.baseline-tags-cleared', 'register.baseline-feature-set', 'register.baseline-feature-cleared', 'register.baseline-export', 'register.baseline-removed',
    ]));
    const text = JSON.stringify(a.map((x) => [x.target, x.detail]));
    for (const bad of [BASELINE_FILE, 'Legacy enrollment intake', 'Card vendor feed', 'LEG-1', 'The system shall', 'HYPERLINK']) expect(text).not.toContain(bad);
  });
  it('no route called a model', () => {
    expect(h.seen).toHaveLength(0);
  });
});
