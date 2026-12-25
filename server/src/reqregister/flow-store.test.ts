// The Flows tab's store (design 13.1) on the synthetic register without HTTP: uploads matched to the Flow Inventory,
// callouts as the answer key says, links a person makes kept across a re-upload (the n-th TD-021 to the n-th), a marker
// change and a register replacement that shifts every flow's order; links whose callout is gone listed, never dropped;
// ids never reused; a feature made from a callout in one step; coverage; stale revisions; audit without typed words;
// and 5,000 rows with 200 callouts within a stated time.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import {
  FLOW_FILES, drawioXml, registerFixture, registerWorkbook, rid, seedLargeRegister, seedRegister, type FlowFileFixture, type RegisterFixture,
} from './fixture.ts';
import { createFeature, deleteFeature, type FeatureActor } from './features.ts';
import { getRev, loadFeatureCallouts, loadFlowFiles, loadFlows, tableCounts } from './store.ts';
import {
  FlowError, ensureFlowTables, featureFromCallout, flowsView, linkCallout, removeFlowFile, resyncFlowOrds, setFileMatch, setMarker, uploadFlowFile,
} from './flow-store.ts';
import { coverageWorkbook } from './flow-xlsx.ts';
import { formExtras } from './form-extras.ts';
import type { AuditEntry } from '../../../shared/types.ts';

const PACK = join(import.meta.dirname, '..', '..', '..', 'test-docs', '04-requirements-register', 'flows');
const AUTHOR: FeatureActor = { userId: 'u-author', userName: 'Author Person', role: 'author' };
let fx: RegisterFixture;
beforeEach(async () => { fx = registerFixture(); ensureFlowTables(fx.ctx.db); await seedRegister(fx.ctx, fx.pid); }, 60_000);
afterEach(() => fx.close());

const rev = () => getRev(fx.ctx.db, fx.pid);
const view = () => flowsView(fx.ctx.db, fx.pid);
const up = (name: string, bytes: Uint8Array = readFileSync(join(PACK, name))) => uploadFlowFile(fx.ctx, fx.pid, AUTHOR, { bytes, fileName: name }, rev());
const uploadAll = async () => { for (const f of FLOW_FILES) await up(f.fileName); };
const callout = (ref: string, n = 1) => view().callouts.filter((c) => c.ref === ref)[n - 1];
const audit = () => fx.ctx.db.prepare("select action, target, detail from audit where project_id = ? and action like 'register.flows%' order by rowid").all(fx.pid) as unknown as Pick<AuditEntry, 'action' | 'target' | 'detail'>[];
const refused = async (fn: () => unknown, code: string, words: RegExp) => {
  try { await fn(); } catch (e) {
    expect(e).toBeInstanceOf(FlowError);
    expect((e as FlowError).code).toBe(code);
    expect((e as Error).message).toMatch(words);
    return;
  }
  throw new Error('expected a refusal');
};
/** Dev rows R-0020 to R-0023 cite FL-04; R-0023 may need its Solution set. */
const credFeature = () => createFeature(fx.ctx, fx.pid, AUTHOR, { name: 'Credential tracking', rowIds: [rid(20), rid(21), rid(22)] }).value;

describe('uploading the synthetic flow files', () => {
  it('matches three files to their Flow Inventory entries and finds the answer key\'s 11 callouts; the whiteboard is not matched', async () => {
    await uploadAll();
    const v = view();
    expect(v.files.map((f) => [f.id, f.fileName, f.flowOrd, f.matchedBy])).toEqual([
      ['FF-001', 'FL-01-enrollment-intake.drawio', 1, 'link'], ['FF-002', 'FL-04-credentialing.drawio', 4, 'link'],
      ['FF-003', 'FL-06-referral.drawio', 6, 'link'], ['FF-004', 'whiteboard-sketch.drawio', null, null],
    ]);
    expect(v.callouts.map((c) => c.ref)).toEqual(['TD-012', '#14', '15', '', 'TD-020', 'TD-021', 'TD-021', 'TD-030', 'TD-40', '41', 'TD-900']);
    expect(v.callouts.filter((c) => c.duplicate).map((c) => c.page)).toEqual(['Credentialing', 'Verification']);
    expect(v.files[1].duplicateRefs).toEqual(['TD-021']);
    expect(v.files[0].noRef).toBe(1);
    expect(v.coverage.counts).toMatchObject({ files: 4, callouts: 11, linked: 0, noFeature: 11, noRef: 1, flows: 8, flowsWithoutFile: 5, unmatchedFiles: 1, filesWithoutCallout: 0 });
    expect(v.coverage.flowsWithoutFile.map((o) => v.flows.find((f) => f.ord === o)!.ref)).toEqual(['FL-02', 'FL-03', 'FL-05', 'FL-07', 'FL-08']);
    expect(v.sentence).toMatch(/^4 flow files hold 11 tech-dev callouts: 0 linked to a feature, 11 with no feature\./);
    expect(v.flows.find((f) => f.ref === 'FL-04')!.rowIds).toEqual(expect.arrayContaining([rid(20), rid(21), rid(22)]));
  });
  it('nothing is linked or made on its own: no link and no feature after the uploads', async () => {
    const before = tableCounts(fx.ctx.db, fx.pid);
    await uploadAll();
    const after = tableCounts(fx.ctx.db, fx.pid);
    expect(after.reqreg_feature_callout).toBe(0);
    expect(after.reqreg_feature).toBe(before.reqreg_feature);
    expect(after.reqreg_feature_row).toBe(before.reqreg_feature_row);
  });
  it('a stale revision is refused and nothing is stored', async () => {
    const r = rev();
    await up('FL-01-enrollment-intake.drawio');
    const before = tableCounts(fx.ctx.db, fx.pid);
    await refused(() => uploadFlowFile(fx.ctx, fx.pid, AUTHOR, { bytes: readFileSync(join(PACK, 'FL-04-credentialing.drawio')), fileName: 'FL-04-credentialing.drawio' }, r), 'conflict', /changed after you opened/);
    expect(tableCounts(fx.ctx.db, fx.pid)).toEqual(before);
  });
  it('a refused file stores nothing, not even a file on disk', async () => {
    const before = tableCounts(fx.ctx.db, fx.pid);
    await refused(() => up('notes.drawio', new TextEncoder().encode('just words')), 'invalid', /not a flow diagram/);
    expect(tableCounts(fx.ctx.db, fx.pid)).toEqual(before);
  });
  it('a project with no register refuses uploads', async () => {
    const other = fx.ctx.repo.createProject({ name: 'Empty', key: 'EMPTYF' }, 'u-fixture');
    await refused(() => uploadFlowFile(fx.ctx, other.id, AUTHOR, { bytes: readFileSync(join(PACK, 'FL-01-enrollment-intake.drawio')), fileName: 'FL-01-enrollment-intake.drawio' }, 0), 'invalid', /no register/);
  });
});

describe('links a person makes, and what keeps them', () => {
  it('links a callout to a feature and unlinks it; the coverage changes; the feature form seam sees it', async () => {
    await uploadAll();
    const f = credFeature();
    const before = view().coverage.perFlow.find((p) => p.label.startsWith('FL-04'))!;
    expect(before.featuresWithoutCallout).toEqual([f.id]);
    const r = linkCallout(fx.ctx, fx.pid, AUTHOR, callout('TD-020').id, f.id, rev());
    expect(r.message).toMatch(/TD-020 is linked to F-2\.1\.1-01/);
    const after = r.view.coverage.perFlow.find((p) => p.label.startsWith('FL-04'))!;
    expect(after).toMatchObject({ linked: 1, noFeature: 3, featuresWithoutCallout: [] });
    expect(r.view.callouts.find((c) => c.ref === 'TD-020')).toMatchObject({ featureId: f.id, featureName: 'Credential tracking', linkedByRole: 'author' });
    const u = linkCallout(fx.ctx, fx.pid, AUTHOR, callout('TD-020').id, null, rev());
    expect(u.view.coverage.counts.linked).toBe(0);
    await refused(() => linkCallout(fx.ctx, fx.pid, AUTHOR, callout('TD-020').id, null, rev()), 'not-found', /no feature linked/);
    await refused(() => linkCallout(fx.ctx, fx.pid, AUTHOR, callout('TD-020').id, 'F-9.9-01', rev()), 'not-found', /no feature F-9\.9-01/);
    await refused(() => linkCallout(fx.ctx, fx.pid, AUTHOR, 'CO-9999', f.id, rev()), 'not-found', /no such callout/);
  });
  it('re-uploading a file keeps each link by its reference and occurrence (the second TD-021 stays the second), with new callout ids', async () => {
    await uploadAll();
    const f = credFeature();
    const second = callout('TD-021', 2);
    linkCallout(fx.ctx, fx.pid, AUTHOR, second.id, f.id, rev());
    linkCallout(fx.ctx, fx.pid, AUTHOR, callout('TD-020').id, f.id, rev());
    const r = await up('FL-04-credentialing.drawio');
    expect(r.message).toMatch(/It replaces FL-04-credentialing\.drawio: 2 links to a feature kept/);
    const v = r.view;
    expect(v.files.filter((x) => x.fileName === 'FL-04-credentialing.drawio')).toHaveLength(1);
    const now2 = v.callouts.filter((c) => c.ref === 'TD-021');
    expect(now2[1]).toMatchObject({ page: 'Verification', featureId: f.id });
    expect(now2[0].featureId).toBeNull();
    expect(now2[1].id).not.toBe(second.id);
    expect(v.goneLinks).toEqual([]);
    const ids = v.callouts.map((c) => Number(c.id.slice(3)));
    expect(Math.min(...ids.filter((n, i) => v.callouts[i].fileId === 'FF-002'))).toBeGreaterThan(11);
  });
  it('a re-upload without a linked callout keeps the link, listed as a link whose callout is gone; it comes back when the callout does', async () => {
    await uploadAll();
    const f = credFeature();
    linkCallout(fx.ctx, fx.pid, AUTHOR, callout('TD-030').id, f.id, rev());
    const shapes = FLOW_FILES[1].shapes.filter((s) => s.callout?.ref !== 'TD-030');
    const without: FlowFileFixture = { ...FLOW_FILES[1], shapes };
    const r = await up('FL-04-credentialing.drawio', new TextEncoder().encode(drawioXml(without)));
    expect(r.message).toMatch(/1 link whose callout is gone/);
    expect(r.view.goneLinks).toEqual([expect.objectContaining({ ref: 'TD-030', featureId: f.id, fileName: 'FL-04-credentialing.drawio' })]);
    expect(r.view.coverage.counts.goneLinks).toBe(1);
    expect(loadFeatureCallouts(fx.ctx.db, fx.pid)).toHaveLength(1);
    const back = await up('FL-04-credentialing.drawio');
    expect(back.view.goneLinks).toEqual([]);
    expect(back.view.callouts.find((c) => c.ref === 'TD-030')!.featureId).toBe(f.id);
  });
  it('a gone link can be cleared by a person', async () => {
    await uploadAll();
    const f = credFeature();
    const id = callout('TD-020').id;
    linkCallout(fx.ctx, fx.pid, AUTHOR, id, f.id, rev());
    const r = removeFlowFile(fx.ctx, fx.pid, AUTHOR, 'FF-002', rev());
    expect(r.message).toMatch(/1 link to a feature is kept/);
    expect(r.view.goneLinks).toEqual([expect.objectContaining({ calloutId: id, fileName: null })]);
    const c = linkCallout(fx.ctx, fx.pid, AUTHOR, id, null, rev());
    expect(c.view.goneLinks).toEqual([]);
  });
  it('changing the marker reads every file again and keeps links whose callouts are still callouts', async () => {
    await uploadAll();
    const f = credFeature();
    linkCallout(fx.ctx, fx.pid, AUTHOR, callout('TD-020').id, f.id, rev());
    const r = await setMarker(fx.ctx, fx.pid, AUTHOR, 'tech dev', rev());
    expect(r.view.marker).toMatchObject({ marker: 'tech dev', saved: true });
    expect(r.view.callouts.find((c) => c.ref === 'TD-020')!.featureId).toBe(f.id);
    const other = await setMarker(fx.ctx, fx.pid, AUTHOR, 'licence', rev());
    expect(other.view.goneLinks).toHaveLength(1);
    const back = await setMarker(fx.ctx, fx.pid, AUTHOR, '', rev());
    expect(back.view.marker).toMatchObject({ marker: 'tech-dev', saved: false });
    expect(back.view.callouts).toHaveLength(11);
    expect(back.view.callouts.find((c) => c.ref === 'TD-020')!.featureId).toBe(f.id);
    await refused(() => setMarker(fx.ctx, fx.pid, AUTHOR, '<script>', rev()), 'invalid', /letters, digits/);
  });
  it('deleting a feature removes its callout links: the callout goes back to "No feature" (integration fix)', async () => {
    await uploadAll();
    const f = credFeature();
    linkCallout(fx.ctx, fx.pid, AUTHOR, callout('TD-020').id, f.id, rev());
    deleteFeature(fx.ctx, fx.pid, AUTHOR, f.id);
    const c = view().callouts.find((x) => x.ref === 'TD-020')!;
    expect(c).toMatchObject({ featureId: null, featureGone: false, featureName: null });
    expect(loadFeatureCallouts(fx.ctx.db, fx.pid)).toEqual([]);
    expect((fx.ctx.db.prepare("select count(*) as n from reqreg_flow_key where project_id = ? and kind = 'link'").get(fx.pid) as { n: number }).n).toBe(0);
    expect(view().coverage.counts).toMatchObject({ linked: 0, noFeature: 11 });
  });
});

describe('a feature made from a callout', () => {
  it('makes the feature through the feature register and links the callout, in one step', async () => {
    await uploadAll();
    const c = callout('TD-021');
    const r = featureFromCallout(fx.ctx, fx.pid, AUTHOR, c.id, { rowIds: [rid(20), rid(21)] }, rev());
    expect(r.featureId).toBe('F-2.1.1-01');
    expect(r.message).toBe('Feature F-2.1.1-01 made with 2 rows and linked to callout TD-021.');
    const feature = r.view.features.find((f) => f.id === r.featureId)!;
    expect(feature.name).toBe('tech-dev TD-021 warn 90 days before a licence expires');
    expect(r.view.callouts.find((x) => x.id === c.id)!.featureId).toBe(r.featureId);
    expect(audit().map((a) => a.action)).toContain('register.flows-link');
    const fa = fx.ctx.db.prepare("select count(*) as n from audit where project_id = ? and action = 'register.feature-create'").get(fx.pid) as { n: number };
    expect(fa.n).toBe(1);
  });
  it('a refused feature (a row that is not Dev) changes nothing at all', async () => {
    await uploadAll();
    const before = tableCounts(fx.ctx.db, fx.pid);
    const r0 = rev();
    await refused(() => featureFromCallout(fx.ctx, fx.pid, AUTHOR, callout('TD-012').id, { rowIds: [rid(16)] }, r0), 'invalid', /.+/);
    expect(tableCounts(fx.ctx.db, fx.pid)).toEqual(before);
    expect(rev()).toBe(r0);
  });
  it('a callout already linked to a live feature is not used for a second one', async () => {
    await uploadAll();
    const c = callout('TD-021');
    featureFromCallout(fx.ctx, fx.pid, AUTHOR, c.id, { rowIds: [rid(20)] }, rev());
    await refused(() => featureFromCallout(fx.ctx, fx.pid, AUTHOR, c.id, { rowIds: [rid(21)], name: 'Other' }, rev()), 'conflict', /already linked/);
  });
});

describe('matching, removing and a register replacement', () => {
  it('a person matches the whiteboard to a flow and can set it back to none', async () => {
    await uploadAll();
    const r = setFileMatch(fx.ctx, fx.pid, AUTHOR, 'FF-004', 7, rev());
    expect(r.view.files[3]).toMatchObject({ flowOrd: 7, matchedBy: 'person' });
    expect(r.view.callouts.find((c) => c.ref === 'TD-900')!.flowOrd).toBe(7);
    const n = setFileMatch(fx.ctx, fx.pid, AUTHOR, 'FF-004', null, rev());
    expect(n.view.files[3]).toMatchObject({ flowOrd: null, matchedBy: 'person' });
    await refused(() => setFileMatch(fx.ctx, fx.pid, AUTHOR, 'FF-004', 99, rev()), 'invalid', /no such entry/);
    await refused(() => setFileMatch(fx.ctx, fx.pid, AUTHOR, 'FF-999', 1, rev()), 'not-found', /no such flow file/);
  });
  it('a replacement that puts a new flow at the top of the inventory keeps every match and link on the right flow', async () => {
    await uploadAll();
    setFileMatch(fx.ctx, fx.pid, AUTHOR, 'FF-004', 7, rev());
    const f = credFeature();
    linkCallout(fx.ctx, fx.pid, AUTHOR, callout('TD-020').id, f.id, rev());
    const wb = registerWorkbook();
    wb.getWorksheet('Flow Inventory')!.spliceRows(2, 0, ['FL-00', 'Member onboarding call', '1.1', 'FL-00-onboarding.drawio']);
    await seedRegister(fx.ctx, fx.pid, { bytes: Buffer.from(await (wb as ExcelJS.Workbook).xlsx.writeBuffer()) });
    const flows = loadFlows(fx.ctx.db, fx.pid);
    expect(flows[0].ref).toBe('FL-00');
    const ordOf = (ref: string) => flows.find((x) => x.ref === ref)!.ord;
    // read: looked up again, never the stored number
    const v = view();
    expect(v.files.map((x) => x.flowOrd)).toEqual([ordOf('FL-01'), ordOf('FL-04'), ordOf('FL-06'), ordOf('FL-07')]);
    expect(v.callouts.find((c) => c.ref === 'TD-020')!.flowOrd).toBe(ordOf('FL-04'));
    expect(v.coverage.perFlow.find((p) => p.ord === ordOf('FL-04'))).toMatchObject({ linked: 1, label: 'FL-04 Provider credentialing' });
    // the replacement itself rewrites the stored numbers (importer.ts runs resyncFlowOrds), with no Flows write
    expect(loadFlowFiles(fx.ctx.db, fx.pid).map((x) => x.flowOrd)).toEqual([ordOf('FL-01'), ordOf('FL-04'), ordOf('FL-06'), ordOf('FL-07')]);
    expect(loadFeatureCallouts(fx.ctx.db, fx.pid)[0].flowOrd).toBe(ordOf('FL-04'));
    expect(fx.ctx.repo.transaction(() => resyncFlowOrds(fx.ctx.db, fx.pid))).toBe(0);
    // so the feature form reads the right flow at once: its callout and its flow file under FL-04, not under FL-01
    const ex = formExtras(fx.ctx.db, fx.pid, f);
    expect(ex.callouts.map((c) => [c.flowName, c.ref])).toEqual([['FL-04 Provider credentialing', 'TD-020']]);
    expect(ex.flowFiles).toEqual([{ flowName: 'FL-04 Provider credentialing', fileName: 'FL-04-credentialing.drawio' }]);
  });
  it('a file whose flow left the inventory is shown as not matched, saying the flow is gone', async () => {
    await up('FL-06-referral.drawio');
    const wb = registerWorkbook();
    const ws = wb.getWorksheet('Flow Inventory')!;
    ws.eachRow((row, n) => { if (String(row.getCell(1).value) === 'FL-06') ws.spliceRows(n, 1); });
    await seedRegister(fx.ctx, fx.pid, { bytes: Buffer.from(await wb.xlsx.writeBuffer()) });
    expect(view().files[0]).toMatchObject({ flowOrd: null, flowGone: true });
  });
  it('file and callout ids are never reused after a removal', async () => {
    await up('FL-01-enrollment-intake.drawio');
    removeFlowFile(fx.ctx, fx.pid, AUTHOR, 'FF-001', rev());
    const r = await up('FL-01-enrollment-intake.drawio');
    expect(r.view.files[0].id).toBe('FF-002');
    expect(r.view.callouts[0].id).toBe('CO-0005');
  });
});

describe('the audit trail and the coverage file', () => {
  it('audit entries hold ids, counts and sizes, never a file name, callout text, marker or feature name', async () => {
    await uploadAll();
    await up('FL-04-credentialing.drawio');
    const f = credFeature();
    linkCallout(fx.ctx, fx.pid, AUTHOR, callout('TD-020').id, f.id, rev());
    setFileMatch(fx.ctx, fx.pid, AUTHOR, 'FF-004', 2, rev());
    await setMarker(fx.ctx, fx.pid, AUTHOR, 'tech dev', rev());
    featureFromCallout(fx.ctx, fx.pid, AUTHOR, callout('TD-40').id, { rowIds: [rid(35)], name: 'Referral network check' }, rev()).view;
    removeFlowFile(fx.ctx, fx.pid, AUTHOR, 'FF-003', rev());
    const text = JSON.stringify(audit());
    expect(audit().map((a) => a.action)).toEqual(expect.arrayContaining(['register.flows-upload', 'register.flows-reupload', 'register.flows-link', 'register.flows-match', 'register.flows-marker', 'register.flows-remove']));
    for (const words of ['drawio', 'credentialing', 'whiteboard', 'licence', 'tech dev', 'Credential tracking', 'Referral network', 'Author Person', 'SUM(']) expect(text, words).not.toContain(words);
  });
  it('the coverage workbook keeps formula-like callout text as text', async () => {
    await uploadAll();
    const buf = await coverageWorkbook(view(), { projectKey: 'REG', projectName: 'Register', now: new Date('2026-12-21T10:00:00Z') });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Coverage', 'Callouts', 'Gaps', 'How to read this']);
    const cells: unknown[] = [];
    wb.eachSheet((ws) => ws.eachRow((r) => r.eachCell((c) => cells.push(c.value))));
    expect(cells.some((v) => typeof v === 'object' && v !== null && 'formula' in (v as object))).toBe(false);
    expect(cells).toContain("'=SUM(A1:A9) tech-dev TD-030 store each verification letter");
    expect(cells.filter((v) => typeof v === 'string').every((v) => !/^[=+\-@]/.test(v as string))).toBe(true);
  });
  it('a feature named from a formula-like callout keeps its name as text in the coverage workbook (integration fix)', async () => {
    await uploadAll();
    const name = '=HYPERLINK("http://bad.example.test","x") credential letters';
    const f = createFeature(fx.ctx, fx.pid, AUTHOR, { name, rowIds: [rid(20), rid(21)] }).value;
    linkCallout(fx.ctx, fx.pid, AUTHOR, callout('TD-030').id, f.id, rev());
    const buf = await coverageWorkbook(view(), { projectKey: 'REG', projectName: 'Register', now: new Date('2026-12-21T10:00:00Z') });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const row = (wb.getWorksheet('Callouts')!.getSheetValues() as unknown[][]).find((r) => Array.isArray(r) && r.includes(f.id))!;
    expect(row).toContain(`'${name}`);
    wb.eachSheet((ws) => ws.eachRow((r) => r.eachCell((c) => {
      expect(c.formula ?? null).toBeNull();
      if (typeof c.value === 'string') expect(/^[=+\-@]/.test(c.value), c.value.slice(0, 30)).toBe(false);
    })));
  });
});

describe('scale', () => {
  it('5,000 rows and 200 callouts: the tab\'s read under 1.5 s and the coverage workbook under 3 s', async () => {
    const big = registerFixture();
    try {
      ensureFlowTables(big.ctx.db);
      await seedLargeRegister(big.ctx, big.pid, 5000);
      big.ctx.db.prepare("update reqreg_row set future_map = case cast(substr(id, 3) as integer) % 4 when 0 then 'FL-01' when 1 then 'FL-04' when 2 then 'Specialist referral' else 'FL-04, FL-06' end, solution_text = 'Dev' where project_id = ?")
        .run(big.pid);
      const shapes = Array.from({ length: 200 }, (_, i) => ({ id: `c${i}`, page: 'Big', label: `tech-dev TD-${1000 + i} callout number ${i}`, text: `tech-dev TD-${1000 + i} callout number ${i}`, callout: { ref: `TD-${1000 + i}` } }));
      const file: FlowFileFixture = { fileName: 'FL-04-credentialing.drawio', flowRef: 'FL-04', pages: [{ name: 'Big', compressed: false }], shapes };
      await uploadFlowFile(big.ctx, big.pid, AUTHOR, { bytes: new TextEncoder().encode(drawioXml(file)), fileName: file.fileName }, getRev(big.ctx.db, big.pid));
      const t0 = performance.now();
      const v = flowsView(big.ctx.db, big.pid);
      const read = performance.now() - t0;
      expect(v.callouts).toHaveLength(200);
      expect(v.flows.find((f) => f.ref === 'FL-04')!.rowIds.length).toBeGreaterThan(2000);
      const t1 = performance.now();
      await coverageWorkbook(v, { projectKey: 'BIG', projectName: 'Big', now: new Date() });
      const xlsx = performance.now() - t1;
      console.log(`flows: 5,000 rows, 200 callouts: read ${read.toFixed(0)} ms, coverage workbook ${xlsx.toFixed(0)} ms`);
      expect(read).toBeLessThan(1500);
      expect(xlsx).toBeLessThan(3000);
    } finally { big.close(); }
  }, 120_000);
});
