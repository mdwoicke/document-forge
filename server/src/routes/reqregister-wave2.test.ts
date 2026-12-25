// Wave 2 foundation over HTTP (design 13.0): the summary's canImport and whyNot (the same test the import uses, and a
// GET still writes nothing, not even an audit entry), DELETE /register clearing the wave 2 tables and their folders,
// removing a project sweeping them too, and the form seam reaching the preview and the Word file through reqforms.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { readWorkbook } from '../reqregister/workbook.ts';
import { planWriteback, riskyParts, viewOfRaw, writebackBytes } from '../reqregister/writeback.ts';
import { startHarness, type Harness } from '../decisions/test-fixtures.ts';
import { FLOW_FILES, drawioXml, makeRegisterProject, registerWorkbookBytes, rid, seedBaseline, seedFeatureCallouts, seedFlows, seedRegister } from '../reqregister/fixture.ts';
import { ensureFlowTables, uploadFlowFile } from '../reqregister/flow-store.ts';
import { insertFeature, readForm } from '../reqregister/form-readback.ts';
import { REGISTER_TABLES, REGISTER_WAVE2_TABLES, baselineDir, flowFilesDir, getImport, getRev, loadFeatures, loadRows, saveSetting, tableCounts } from '../reqregister/store.ts';
import { REGISTER_NEEDS_OWN_PROJECT } from './reqregister.ts';
import type { RegisterSummary } from '../../../shared/reqregister.ts';

let h: Harness;

async function upload(projectKey: string, bytes: Uint8Array, as = 'author') {
  const fd = new FormData();
  fd.append('file', new Blob([Buffer.from(bytes)]), 'requirements-register.xlsx');
  const res = await fetch(`${h.base}/api/projects/${projectKey}/register/import`, { method: 'POST', body: fd, headers: { Origin: h.base, Cookie: h.jars[as] } });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined };
}
const summary = async (key: string, as = 'viewer') => (await h.call('GET', `/api/projects/${key}/register`, { as })).json as RegisterSummary;
const addDoc = (pid: string, id: string) => h.ctx.db.prepare("insert into source_docs (id, project_id, name, doc_type, format, created_at) values (?, ?, 'Notes', 'other', 'txt', 'x')").run(id, pid);
const wave2Counts = (pid: string) => Object.fromEntries(REGISTER_WAVE2_TABLES.map((t) => [t, (h.ctx.db.prepare(`select count(*) as n from "${t}" where project_id = ?`).get(pid) as { n: number }).n]));

beforeAll(async () => { h = await startHarness('reqreg-w2', ['reqregister', 'reqforms']); }, 30_000);
afterAll(async () => { await h.close(); });

describe('canImport and whyNot on the summary', () => {
  it('an empty project can import; the answer is served to every role', async () => {
    const p = makeRegisterProject(h.ctx, 'Empty');
    for (const as of ['viewer', 'reviewer', 'author', 'admin']) expect(await summary(p.key, as)).toMatchObject({ hasRegister: false, canImport: true, whyNot: null });
  });

  it('a project with a document says a register needs a project of its own, exactly as the import refuses, and the GET writes nothing', async () => {
    const p = makeRegisterProject(h.ctx, 'Has a document');
    addDoc(p.pid, `doc_w2_${p.pid}`);
    const before = tableCounts(h.ctx.db);
    const s = await summary(p.key);
    expect(s).toMatchObject({ hasRegister: false, canImport: false, whyNot: REGISTER_NEEDS_OWN_PROJECT });
    expect(tableCounts(h.ctx.db)).toEqual(before); // audit included: only the refused POST audits
    const r = await upload(p.key, await registerWorkbookBytes());
    expect(r.status).toBe(409);
    expect(r.json.error.message).toBe(s.whyNot);
  });

  it('a project with a generated item is refused the same way', async () => {
    const p = makeRegisterProject(h.ctx, 'Has a node');
    h.ctx.db.prepare("insert into nodes (project_id, id, kind, title, data, stage, created_at, updated_at, updated_by) values (?, 'REQ-001', 'requirement', 'A', '{}', 'understand', 'x', 'x', 'u')").run(p.pid);
    expect(await summary(p.key)).toMatchObject({ canImport: false, whyNot: REGISTER_NEEDS_OWN_PROJECT });
    expect((await upload(p.key, await registerWorkbookBytes())).status).toBe(409);
  });

  it('a register project that gains a document may still import a newer copy, and says so', async () => {
    const p = makeRegisterProject(h.ctx, 'Register first');
    await seedRegister(h.ctx, p.pid);
    addDoc(p.pid, `doc_w2_${p.pid}`);
    expect(await summary(p.key)).toMatchObject({ hasRegister: true, canImport: true, whyNot: null });
    expect((await upload(p.key, await registerWorkbookBytes())).status).toBe(201);
  });
});

describe('the form seam through the forms routes', () => {
  it('the preview and the Word file carry the flow file, the linked callouts and what existed before; GETs write no table', async () => {
    const p = makeRegisterProject(h.ctx, 'Form seam');
    await seedRegister(h.ctx, p.pid);
    const fid = insertFeature(h.ctx.db, p.pid, { anchor: '1.1.1', name: 'Unified enrollment intake', rowIds: [rid(1), rid(2), rid(3)] });
    const s = seedFlows(h.ctx, p.pid);
    const td12 = s.callouts.find((c) => c.ref === 'TD-012')!;
    seedFeatureCallouts(h.ctx, p.pid, [{ calloutId: td12.id, featureId: fid }]);
    await seedBaseline(h.ctx, p.pid);
    h.ctx.db.prepare('insert into reqreg_baseline_feature (project_id, feature_id, group_name, by_role, at) values (?,?,?,?,?)').run(p.pid, fid, 'Legacy enrollment intake', 'author', 'x');
    const before = Object.fromEntries(Object.entries(tableCounts(h.ctx.db)).filter(([k]) => k !== 'audit'));
    const pv = await h.call('GET', `/api/projects/${p.key}/register/forms/${fid}`, { as: 'viewer' });
    expect(pv.status).toBe(200);
    const body = JSON.stringify(pv.json);
    expect(body).toContain(JSON.stringify(td12.text).slice(1, -1));
    expect(body).toContain('FL-01-enrollment-intake.drawio');
    expect(body).toContain('Existed in the current system as: Legacy enrollment intake (');
    expect(body).not.toContain('rawPath');
    const res = await fetch(`${h.base}/api/projects/${p.key}/register/forms/${fid}.docx`, { headers: { Cookie: h.jars.viewer } });
    expect(res.status).toBe(200);
    const doc = await readForm(new Uint8Array(await res.arrayBuffer()));
    const texts = doc.paragraphs.map((x) => x.text);
    expect(texts.some((t) => t.startsWith('Flow file for ') && t.endsWith(': FL-01-enrollment-intake.drawio'))).toBe(true);
    expect(doc.tables.find((t) => t[0]?.join('|') === 'Flow|Reference|Callout text')?.[1]?.slice(1)).toEqual(['TD-012', td12.text]);
    expect(texts.some((t) => t.startsWith('Existed in the current system as: Legacy enrollment intake ('))).toBe(true);
    expect(Object.fromEntries(Object.entries(tableCounts(h.ctx.db)).filter(([k]) => k !== 'audit'))).toEqual(before);
  });
});

describe('removal clears the wave 2 tables', () => {
  async function full(name: string) {
    const p = makeRegisterProject(h.ctx, name);
    await seedRegister(h.ctx, p.pid);
    seedFlows(h.ctx, p.pid);
    await seedBaseline(h.ctx, p.pid);
    const at = new Date().toISOString();
    h.ctx.db.prepare('insert into reqreg_feature_callout (project_id, flow_ord, ref, callout_id, feature_id, by_role, at) values (?,?,?,?,?,?,?)').run(p.pid, 1, 'TD-012', 'CO-0001', 'F-1.1.1-01', 'author', at);
    h.ctx.db.prepare('insert into reqreg_capability_wave (project_id, number, wave) values (?,?,?)').run(p.pid, '1', 1);
    h.ctx.db.prepare('insert into reqreg_baseline_tag (project_id, row_id, tag, item_id, row_text_hash, confirmed, by_role, at) values (?,?,?,?,?,?,?,?)').run(p.pid, 'R-0001', 'carried', 'B-0001', 'x', 1, 'author', at);
    h.ctx.db.prepare('insert into reqreg_baseline_feature (project_id, feature_id, group_name, by_role, at) values (?,?,?,?,?)').run(p.pid, 'F-1.1.1-01', 'Legacy enrollment intake', 'author', at);
    saveSetting(h.ctx.db, p.pid, 'capacity', { developers: 3 }, 'author');
    for (const [t, n] of Object.entries(wave2Counts(p.pid))) expect(n, t).toBeGreaterThan(0);
    return p;
  }

  it('DELETE /register removes every wave 2 row of the project and the flow and baseline folders', async () => {
    const p = await full('Remove register');
    const other = await full('Keeps its data');
    expect(existsSync(flowFilesDir(h.ctx.dataDir, p.pid))).toBe(true);
    expect(existsSync(baselineDir(h.ctx.dataDir, p.pid))).toBe(true);
    const r = await h.call('DELETE', `/api/projects/${p.key}/register`, { as: 'admin' });
    expect(r.status).toBe(200);
    for (const [t, n] of Object.entries(wave2Counts(p.pid))) expect(n, t).toBe(0);
    expect(existsSync(flowFilesDir(h.ctx.dataDir, p.pid))).toBe(false);
    expect(existsSync(baselineDir(h.ctx.dataDir, p.pid))).toBe(false);
    for (const [t, n] of Object.entries(wave2Counts(other.pid))) expect(n, `${t} of another project`).toBeGreaterThan(0);
  });

  it('DELETE /register also clears the Flows tab\'s own key table (reqreg_flow_key), which tableCounts counts', async () => {
    ensureFlowTables(h.ctx.db);
    const keyRows = (pid: string) => (h.ctx.db.prepare('select count(*) as n from reqreg_flow_key where project_id = ?').get(pid) as { n: number }).n;
    const withFlows = async (name: string) => {
      const p = makeRegisterProject(h.ctx, name);
      await seedRegister(h.ctx, p.pid);
      for (const f of FLOW_FILES.slice(0, 2)) {
        await uploadFlowFile(h.ctx, p.pid, { userId: 'u-author', role: 'author' }, { bytes: new TextEncoder().encode(drawioXml(f)), fileName: f.fileName }, getRev(h.ctx.db, p.pid));
      }
      return p;
    };
    const p = await withFlows('Flow keys go');
    const other = await withFlows('Flow keys stay');
    expect(REGISTER_TABLES).toContain('reqreg_flow_key');
    expect(keyRows(p.pid)).toBeGreaterThan(0);
    expect(tableCounts(h.ctx.db, p.pid).reqreg_flow_key).toBe(keyRows(p.pid));
    expect((await h.call('DELETE', `/api/projects/${p.key}/register`, { as: 'admin' })).status).toBe(200);
    expect(keyRows(p.pid)).toBe(0);
    for (const [t, n] of Object.entries(tableCounts(h.ctx.db, p.pid))) if (t !== 'reqreg_state' && t !== 'audit') expect(Math.max(n, 0), t).toBe(0);
    expect(existsSync(flowFilesDir(h.ctx.dataDir, p.pid))).toBe(false);
    expect(keyRows(other.pid)).toBeGreaterThan(0);
    h.ctx.repo.deleteProject(other.pid); // removing a project sweeps the key table too
    expect(keyRows(other.pid)).toBe(0);
  });

  it('removing the project removes its wave 2 rows too', async () => {
    const p = await full('Remove project');
    h.ctx.repo.deleteProject(p.pid);
    for (const [t, n] of Object.entries(wave2Counts(p.pid))) expect(n, t).toBe(0);
  });
});

describe('a write-back copy imported as a replacement over HTTP (integration fix)', () => {
  it('the preview says its keys are read and what lapses; the confirm records the key and audits counts only', async () => {
    const p = makeRegisterProject(h.ctx, 'Write-back replace');
    await seedRegister(h.ctx, p.pid);
    const rec = getImport(h.ctx.db, p.pid, 'active')!;
    const kept = readFileSync(rec.rawPath);
    const plan = planWriteback(viewOfRaw(await readWorkbook(kept), rec.mapping!.registerSheet), rec.mapping!, loadRows(h.ctx.db, p.pid), loadFeatures(h.ctx.db, p.pid));
    const out = await writebackBytes(kept, plan, { projectKey: p.key, madeAt: new Date('2026-12-21T10:00:00Z'), risky: await riskyParts(kept) });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(out as never);
    const row3 = loadRows(h.ctx.db, p.pid).find((r) => r.id === rid(3))!.rowNo;
    wb.getWorksheet(plan.sheet)!.getCell(row3, plan.columns.jiraKey.col).value = 'VCDP-103';
    const up = await upload(p.key, Buffer.from(await wb.xlsx.writeBuffer()), 'author');
    expect(up.status).toBe(201);
    expect(up.json.replacement.writeback).toMatchObject({ changesSheet: true, registerIdColumn: true, keysRecorded: 1 });
    expect(up.json.problems.join('\n')).toContain('1 key will be recorded');
    const r = await h.call('POST', `/api/projects/${p.key}/register/import/confirm`, { as: 'author' });
    expect(r.status).toBe(200);
    expect(loadRows(h.ctx.db, p.pid).find((x) => x.id === rid(3))!.jiraKey).toBe('VCDP-103');
    const a = h.ctx.db.prepare("select detail from audit where project_id = ? and action = 'register.replace' order by rowid desc limit 1").get(p.pid) as { detail: string };
    expect(a.detail).toContain('Write-back copy: 1 Jira key recorded from its Jira key column, 0 lines with a key not read.');
    expect(a.detail).not.toContain('VCDP-103');
  }, 60_000);
});
