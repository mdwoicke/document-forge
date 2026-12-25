// Wave 2 foundation (design 13.0 and 13.6): finding keys that ignore recorded Jira keys (pinned to keys computed before
// the change), the nine wave 2 tables and their read-only loaders, saved settings, the flow and baseline test data and
// their seeders, and the form seam (flow files, linked callouts, "existed before") in the model and the Word file.
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_OUTLINE, type FormOutline } from '../../../shared/reqregister.ts';
import { lintTokens, rowCellsHash } from '../../../shared/reqregister-lint.ts';
import { parseDrawio } from '../intake/parse.ts';
import {
  BASELINE_FILE, BASELINE_ITEMS, FLOW_FILES, REGISTER_ROWS, baselineWorkbookBytes, drawioXml, expectedCallouts, registerFixture, rid,
  seedBaseline, seedFeatureCallouts, seedFlows, seedKeys, seedRegister, type RegisterFixture,
} from './fixture.ts';
import {
  REGISTER_TABLES, REGISTER_WAVE2_TABLES, ensureRegisterTables, hasTable, loadBaseline, loadCallouts, loadCapabilityWaves, loadCapacity,
  loadFeatureCallouts, loadFlowFiles, loadFlowMarker, loadRegister, loadRows, loadSetting, loadSizing, saveSetting, tableCounts,
} from './store.ts';
import { checkRegister } from './lint-store.ts';
import { readWorkbook } from './workbook.ts';
import { citedFlowOrds, formExtras } from './form-extras.ts';
import { NO_CALLOUT_NOTE, NO_FLOW_FILE_NOTE, buildFormModel, existedBeforeText } from './form-model.ts';
import { formDocx } from './form-docx.ts';
import { insertFeature, readForm } from './form-readback.ts';

let fx: RegisterFixture | undefined;
afterEach(() => { fx?.close(); fx = undefined; });
async function seeded(): Promise<RegisterFixture> { fx = registerFixture(); await seedRegister(fx.ctx, fx.pid); return fx; }

// Computed from the code as it was before rowCellsHash stopped reading the Jira key (fresh registerFixture + seedRegister).
const PINNED_KEYS: [string, string, string][] = [
  ['near-duplicate', 'R-0009,R-0010', 'near-duplicate:0be695c382ae4313971e812dd702'],
  ['near-duplicate', 'R-0029,R-0032', 'near-duplicate:067f137f6675f60d9c3fab88a9b7'],
  ['near-duplicate', 'R-0001,R-0039', 'near-duplicate:1340fcb7bf8c7a058ad0e4f5abfb'],
  ['person-name', 'R-0038', 'person-name:018c8e0c8a0f7d16e88693a39f56'],
  ['solution-unknown', 'R-0017', 'solution-unknown:011e10ac6682e60a07ea240a15da'],
  ['requirement-blank', 'R-0012', 'requirement-blank:10db10fd79c67e0355a362662a41'],
];
const PINNED_WARNINGS_HASH = '0d5ed87e88e355e445233e799fcd25f3379fcee77b6e4daf22d1b36caca8ff6b';
const PINNED_CELLS: Record<string, string> = { 'R-0001': '139aefa4061a240a36f5771a4e63', 'R-0002': '078f037033b33f163c28cc06ce68', 'R-0003': '1e0c258a132efe1272aa2706b7c2' };

describe('finding keys do not depend on a recorded Jira key (13.0 item 4)', () => {
  it('keys of a register with no Jira keys are the keys computed before the change', async () => {
    const f = await seeded();
    const c = checkRegister(f.ctx.db, f.pid);
    for (const [rule, rows, key] of PINNED_KEYS) {
      const hit = c.findings.find((x) => x.rule === rule && x.rowIds.join(',') === rows);
      expect(hit?.key, `${rule} ${rows}`).toBe(key);
    }
    expect(c.gate.warningsHash).toBe(PINNED_WARNINGS_HASH);
    const rows = loadRows(f.ctx.db, f.pid);
    for (const [id, h] of Object.entries(PINNED_CELLS)) expect(rowCellsHash({ ...rows.find((r) => r.id === id)! })).toBe(h);
  });

  it('recording Jira keys on every row and feature changes no finding key and no warnings hash', async () => {
    const f = await seeded();
    const before = checkRegister(f.ctx.db, f.pid);
    const n = seedKeys(f.ctx, f.pid);
    expect(n).toBeGreaterThan(50);
    expect(loadRows(f.ctx.db, f.pid).find((r) => r.id === 'R-0007')!.jiraKey).toBe('VCDP-107');
    const after = checkRegister(f.ctx.db, f.pid);
    expect(after.rev).toBeGreaterThan(before.rev);
    expect(after.findings.map((x) => x.key).sort()).toEqual(before.findings.map((x) => x.key).sort());
    expect(after.gate.warningsHash).toBe(before.gate.warningsHash);
  });

  it('rowCellsHash ignores the Jira key and still sees every other cell (fresh objects, so the cache does not answer)', async () => {
    const f = await seeded();
    const r = loadRows(f.ctx.db, f.pid).find((x) => x.id === 'R-0001')!;
    const blank = { ...r, jiraKey: '' };
    const keyed = { ...r, jiraKey: 'VCDP-101' };
    const base = rowCellsHash(blank);
    expect(rowCellsHash(keyed)).toBe(base);
    expect(rowCellsHash({ ...r, notes: `${r.notes} ` })).not.toBe(base);
    expect(rowCellsHash({ ...r, featureRaw: 'Other' })).not.toBe(base);
  });
});

describe('wave 2 tables (13.6)', () => {
  it('ensureRegisterTables creates all nine; tableCounts and REGISTER_TABLES include them', () => {
    fx = registerFixture();
    for (const t of REGISTER_WAVE2_TABLES) expect(hasTable(fx.ctx.db, t), t).toBe(true);
    expect(REGISTER_WAVE2_TABLES).toHaveLength(9);
    for (const t of REGISTER_WAVE2_TABLES) expect(REGISTER_TABLES).toContain(t);
    const counts = tableCounts(fx.ctx.db, fx.pid);
    for (const t of REGISTER_WAVE2_TABLES) expect(counts[t], t).toBe(0);
  });

  it('every loader answers empty on a database without the tables and creates nothing', () => {
    const db = new DatabaseSync(':memory:');
    try {
      expect(loadFlowFiles(db, 'p')).toEqual([]);
      expect(loadCallouts(db, 'p')).toEqual([]);
      expect(loadFeatureCallouts(db, 'p')).toEqual([]);
      expect(loadCapabilityWaves(db, 'p')).toEqual([]);
      expect(loadSetting(db, 'p', 'capacity')).toBeNull();
      expect(loadSizing(db, 'p')).toBeNull();
      expect(loadCapacity(db, 'p')).toBeNull();
      expect(loadFlowMarker(db, 'p')).toEqual({ marker: 'tech-dev', saved: false });
      expect(loadBaseline(db, 'p')).toEqual({ file: null, items: [], tags: [], features: [] });
      expect(db.prepare("select count(*) as n from sqlite_master where type = 'table'").get()).toEqual({ n: 0 });
    } finally { db.close(); }
  });

  it('saveSetting stores JSON with the role and the time; loadSetting reads it back; a bad value reads as not saved', () => {
    fx = registerFixture();
    const { db } = fx.ctx;
    saveSetting(db, fx.pid, 'capacity', { developers: 4, sprintWeeks: 2 }, 'author', '2026-12-21T10:00:00.000Z');
    expect(loadCapacity(db, fx.pid)).toEqual({ value: { developers: 4, sprintWeeks: 2 }, updatedAt: '2026-12-21T10:00:00.000Z', updatedByRole: 'author' });
    saveSetting(db, fx.pid, 'capacity', { developers: 5 }, 'admin', '2026-12-21T11:00:00.000Z');
    expect(loadCapacity(db, fx.pid)).toMatchObject({ value: { developers: 5 }, updatedByRole: 'admin' });
    saveSetting(db, fx.pid, 'flow-marker', 'td', 'author');
    expect(loadFlowMarker(db, fx.pid).marker).toBe('td');
    db.prepare("update reqreg_setting set value = '{broken' where project_id = ? and name = 'capacity'").run(fx.pid);
    expect(loadCapacity(db, fx.pid)).toBeNull();
    expect(loadSizing(db, fx.pid)).toBeNull();
  });
});

describe('flow files of the pack (13.0 item 6)', () => {
  it('the intake reader gives every shape the expected text; the files on disk are what drawioXml builds', () => {
    for (const f of FLOW_FILES) {
      const xml = drawioXml(f);
      expect(xml).not.toContain('\r');
      const d = parseDrawio(xml);
      const shapes = new Map(d.blocks.filter((b) => b.type === 'shape').map((b) => [(b as { id: string }).id, (b as { text: string }).text]));
      for (const s of f.shapes) expect(shapes.get(s.id), `${f.fileName} ${s.id}`).toBe(s.text);
      expect(d.sheets).toEqual(f.pages.map((p) => p.name));
      expect(readFileSync(new URL(`../../../test-docs/04-requirements-register/flows/${f.fileName}`, import.meta.url), 'utf8')).toBe(xml);
    }
  });

  it('holds the cases the Flows tab must handle', () => {
    const all = FLOW_FILES.flatMap((f) => expectedCallouts(f).map((s) => ({ file: f.fileName, ...s })));
    expect(all.map((c) => c.callout!.ref)).toEqual(['TD-012', '#14', '15', '', 'TD-020', 'TD-021', 'TD-021', 'TD-030', 'TD-40', '41', 'TD-900']);
    expect(all.some((c) => c.label.includes('<b>'))).toBe(true);
    expect(all.some((c) => c.text.startsWith('='))).toBe(true);
    expect(FLOW_FILES.filter((f) => f.flowRef === null).map((f) => f.fileName)).toEqual(['whiteboard-sketch.drawio']);
    expect(FLOW_FILES.some((f) => f.pages.some((p) => p.compressed))).toBe(true);
  });
});

describe('the current-system baseline of the pack', () => {
  it('derives its exact items from the register rows by number and reads back as built', async () => {
    const exact = BASELINE_ITEMS.filter((i) => i.match.kind === 'exact');
    const near = BASELINE_ITEMS.filter((i) => i.match.kind === 'near');
    expect([BASELINE_ITEMS.length, exact.length, near.length]).toEqual([40, 15, 8]);
    for (const i of exact) expect(i.description).toBe(REGISTER_ROWS[(i.match as { row: number }).row - 1][3]);
    for (const i of near) expect(i.description).not.toBe(REGISTER_ROWS[(i.match as { row: number }).row - 1][3]);
    const wb = await readWorkbook(await baselineWorkbookBytes());
    const sheet = wb.sheets.find((s) => s.name === 'Current system')!;
    const data = sheet.rows.filter((r) => r.rowNo > 3);
    expect(data).toHaveLength(40);
    expect(data.map((r) => r.cells.get(3)?.text ?? '')).toEqual(BASELINE_ITEMS.map((i) => i.description));
    expect(lintTokens(BASELINE_ITEMS[0].description).length).toBeGreaterThan(3);
    expect(existsSync(new URL(`../../../test-docs/04-requirements-register/${BASELINE_FILE}`, import.meta.url))).toBe(true);
  });
});

describe('seeders', () => {
  it('seedFlows stores the files and callouts of the answer key, matched by name, and writes the files', async () => {
    const f = await seeded();
    const rev = loadRegister(f.ctx.db, f.pid).rev;
    const s = seedFlows(f.ctx, f.pid);
    const files = loadFlowFiles(f.ctx.db, f.pid);
    expect(files.map((x) => [x.id, x.fileName, x.matchedBy])).toEqual([
      ['FF-001', 'FL-01-enrollment-intake.drawio', 'name'], ['FF-002', 'FL-04-credentialing.drawio', 'name'],
      ['FF-003', 'FL-06-referral.drawio', 'name'], ['FF-004', 'whiteboard-sketch.drawio', null],
    ]);
    expect(files[3].flowOrd).toBeNull();
    for (const x of files) expect(readFileSync(x.rawPath, 'utf8')).toBe(drawioXml(FLOW_FILES.find((y) => y.fileName === x.fileName)!));
    expect(loadCallouts(f.ctx.db, f.pid)).toEqual(s.callouts);
    expect(loadCallouts(f.ctx.db, f.pid, 'FF-002').map((c) => c.ref)).toEqual(['TD-020', 'TD-021', 'TD-021', 'TD-030']);
    expect(loadRegister(f.ctx.db, f.pid).rev).toBe(rev + 1);
  });

  it('seedBaseline stores the confirmed mapping and 40 items with text exactly as typed', async () => {
    const f = await seeded();
    const s = await seedBaseline(f.ctx, f.pid);
    const b = loadBaseline(f.ctx.db, f.pid);
    expect(b.file).toMatchObject({ fileName: BASELINE_FILE, sheet: 'Current system', headerRow: 3, confirmed: true, mapping: { columns: { key: 1, description: 3, group: 4 } } });
    expect(b.items).toEqual(s.items);
    expect(b.items.map((i) => i.text)).toEqual(BASELINE_ITEMS.map((i) => i.description));
    expect(b.items[0]).toMatchObject({ id: 'B-0001', key: 'LEG-101', group: 'Legacy enrollment intake', rowNo: 4 });
    expect([b.tags, b.features]).toEqual([[], []]);
    expect(existsSync(s.rawPath)).toBe(true);
  });
});

describe('the form seam (13.0 item 5)', () => {
  const OUTLINE: FormOutline = { source: 'default', fileName: null, headings: DEFAULT_OUTLINE, assumed: true };
  async function form(f: RegisterFixture, featureId: string) {
    const reg = loadRegister(f.ctx.db, f.pid);
    const feature = reg.features.find((x) => x.id === featureId)!;
    const extras = formExtras(f.ctx.db, f.pid, feature);
    const model = buildFormModel({
      project: { key: f.key, name: 'Dental register' }, feature, rows: new Map(reg.rows.map((r) => [r.id, r])), capabilities: reg.capabilities,
      flows: reg.flows, outline: OUTLINE, findings: [], now: new Date('2026-12-21T12:00:00Z'), extras,
    });
    return { extras, model, doc: await readForm(await formDocx(model)) };
  }

  it('citedFlowOrds reads a whole cell or its parts by ref or name', async () => {
    const f = await seeded();
    const flows = loadRegister(f.ctx.db, f.pid).flows;
    const ord = (ref: string) => flows.find((x) => x.ref === ref)!.ord;
    expect(citedFlowOrds('FL-01', flows)).toEqual([ord('FL-01')]);
    expect(citedFlowOrds('fl-04; FL-01', flows)).toEqual([ord('FL-01'), ord('FL-04')]);
    expect(citedFlowOrds('FL-99', flows)).toEqual([]);
  });

  it('with no flow file the form says so in a sentence, with no new table', async () => {
    const f = await seeded();
    const fid = insertFeature(f.ctx.db, f.pid, { anchor: '1.1.1', name: 'Unified enrollment intake', rowIds: [rid(1), rid(2), rid(3)] });
    const { extras, doc } = await form(f, fid);
    expect(extras).toMatchObject({ flowFiles: [], callouts: [], uncoveredNote: NO_FLOW_FILE_NOTE, existedBefore: null });
    expect(doc.paragraphs.map((p) => p.text)).toContain(NO_FLOW_FILE_NOTE);
    expect(doc.tables.some((t) => t[0]?.[0] === 'Flow' && t[0]?.[1] === 'Reference')).toBe(false);
  });

  it('names the flow file, lists linked callouts as typed, and says what existed before', async () => {
    const f = await seeded();
    const fid = insertFeature(f.ctx.db, f.pid, { anchor: '1.1.1', name: 'Unified enrollment intake', rowIds: [rid(1), rid(2), rid(3)] });
    const s = seedFlows(f.ctx, f.pid);
    const td12 = s.callouts.find((c) => c.ref === 'TD-012')!;
    const noRef = s.callouts.find((c) => c.ref === '' && c.fileId === 'FF-001')!;
    seedFeatureCallouts(f.ctx, f.pid, [{ calloutId: td12.id, featureId: fid }, { calloutId: noRef.id, featureId: fid }]);
    await seedBaseline(f.ctx, f.pid);
    f.ctx.db.prepare('insert into reqreg_baseline_feature (project_id, feature_id, group_name, by_role, at) values (?,?,?,?,?)').run(f.pid, fid, 'Legacy enrollment intake', 'author', 'x');
    const { extras, model, doc } = await form(f, fid);
    expect(extras.flowFiles).toEqual([{ flowName: expect.stringContaining('FL-01'), fileName: 'FL-01-enrollment-intake.drawio' }]);
    expect(extras.callouts.map((c) => [c.ref, c.text])).toEqual([[td12.ref, td12.text], ['', noRef.text]]);
    expect(extras.uncoveredNote).toBeNull();
    expect(extras.existedBefore?.group).toBe('Legacy enrollment intake');
    const texts = doc.paragraphs.map((p) => p.text);
    expect(texts).toContain('Flow file for ' + extras.flowFiles[0].flowName + ': FL-01-enrollment-intake.drawio');
    expect(texts).toContain('Tech-dev callouts this feature covers');
    const table = doc.tables.find((t) => t[0]?.join('|') === 'Flow|Reference|Callout text')!;
    expect(table.slice(1).map((r) => r.slice(1))).toEqual([[td12.ref, td12.text], ['No reference', noRef.text]]);
    const eb = existedBeforeText(extras.existedBefore)!;
    expect(eb.startsWith('Existed in the current system as: Legacy enrollment intake (')).toBe(true);
    expect(texts).toContain(eb);
    expect(JSON.stringify(model)).not.toContain('undefined');
  });

  it('without extras (older callers) the model still says no callout is linked', async () => {
    const f = await seeded();
    const fid = insertFeature(f.ctx.db, f.pid, { anchor: '2.1.1', name: 'Provider credential tracking', rowIds: [rid(20), rid(21)] });
    const reg = loadRegister(f.ctx.db, f.pid);
    const model = buildFormModel({
      project: { key: f.key, name: 'x' }, feature: reg.features.find((x) => x.id === fid)!, rows: new Map(reg.rows.map((r) => [r.id, r])),
      capabilities: reg.capabilities, flows: reg.flows, outline: OUTLINE, findings: [], now: new Date('2026-12-21T12:00:00Z'),
    });
    expect(JSON.stringify(model)).toContain(NO_CALLOUT_NOTE);
  });
});

describe('a read never writes', () => {
  it('formExtras and the loaders leave every count as it was', async () => {
    const f = await seeded();
    seedFlows(f.ctx, f.pid);
    await seedBaseline(f.ctx, f.pid);
    const fid = insertFeature(f.ctx.db, f.pid, { anchor: '1.1.1', name: 'x', rowIds: [rid(1)] });
    const before = tableCounts(f.ctx.db);
    formExtras(f.ctx.db, f.pid, { id: fid, rowIds: [rid(1)] });
    loadBaseline(f.ctx.db, f.pid); loadFlowFiles(f.ctx.db, f.pid); loadCapacity(f.ctx.db, f.pid);
    ensureRegisterTables(f.ctx.db);
    expect(tableCounts(f.ctx.db)).toEqual(before);
  });
});
