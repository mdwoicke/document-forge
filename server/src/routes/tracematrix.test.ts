// The Traceability routes over HTTP with the four roles signed in: who may read and build, what the zip holds, that
// its hashes are true, what is recorded and audited, and that building changes nothing in the project.
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PackageDetail, TraceMatrixView } from '../../../shared/tracematrix.ts';
import { startHarness } from '../decisions/test-fixtures.ts';
import { addRealRun, addTest, allTests, seedLinksProject, type SeededProject } from '../tracelinks/fixture.ts';

let h: Awaited<ReturnType<typeof startHarness>>;
let fx: SeededProject;
let base: string;
beforeAll(async () => { h = await startHarness('tracematrix', ['tracelinks', 'tracematrix']); fx = seedLinksProject(h.ctx); base = `/api/projects/${fx.key}/trace-matrix`; });
afterAll(() => h.close());

const build = (as?: string) => fetch(`${h.base}${base}/packages`, { method: 'POST', headers: { Origin: h.base, ...(as ? { Cookie: h.jars[as] } : {}) } });
const view = async (as = 'viewer') => (await h.call('GET', base, { as })).json as TraceMatrixView;
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
async function open(res: Response) {
  const zip = await JSZip.loadAsync(await res.arrayBuffer());
  const files = Object.fromEntries(await Promise.all(Object.keys(zip.files).map(async (n) => [n, await zip.file(n)!.async('nodebuffer')] as const)));
  return { files, manifest: JSON.parse(files['manifest.json'].toString('utf8')) };
}

describe('reading the matrix', () => {
  it('needs a signed-in person, and is open to every role', async () => {
    expect((await h.call('GET', base)).status).toBe(401);
    for (const as of ['admin', 'author', 'reviewer', 'viewer']) expect((await h.call('GET', base, { as })).status).toBe(200);
    expect((await h.call('GET', '/api/projects/NOPE/trace-matrix', { as: 'viewer' })).status).toBe(404);
  });
  it('carries the shared links unchanged, with what each status means', async () => {
    const v = await view();
    const shared = (await h.call('GET', `/api/projects/${fx.key}/trace-links`, { as: 'viewer' })).json;
    expect({ ...v.links, generatedAt: '' }).toEqual({ ...shared, generatedAt: '' });
    for (const r of v.links.requirements) expect(v.meanings[r.trace.key]).toHaveLength(2);
    expect(v.packages).toEqual([]);
    expect(v.lastDelta).toBeUndefined();
  });
});

describe('building a package', () => {
  it('is for an author or an admin only', async () => {
    for (const [as, status] of [[undefined, 401], ['viewer', 403], ['reviewer', 403]] as const) expect((await build(as)).status).toBe(status);
    expect((await view()).packages).toEqual([]);
  });
  it('gives a zip whose manifest is true, and records it', async () => {
    const nodes = JSON.stringify(h.ctx.repo.nodes(fx.pid));
    h.ctx.repo.audit({ userId: '', userName: 'system', projectId: fx.pid, action: 'ingest.fail', detail: 'Refused from 10.20.30.40.' });
    const res = await build('admin');
    expect(res.status).toBe(201);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('x-package-id')).toBe('TP-001');
    expect(res.headers.get('content-disposition')).toMatch(/JROW-traceability-review-TP-001-\d{4}-\d\d-\d\d\.zip/);
    const { files, manifest } = await open(res);
    expect(Object.keys(files).sort()).toEqual(['Traceability-matrix.xlsx', 'Traceability-review.docx', 'Traceability-review.pdf', 'audit-log.csv', 'manifest.json']);
    expect(manifest.files).toHaveLength(4);
    for (const f of manifest.files) { expect(sha(files[f.name])).toBe(f.sha256); expect(files[f.name].length).toBe(f.bytes); }
    expect(files['Traceability-review.pdf'].subarray(0, 5).toString()).toBe('%PDF-');
    // even an admin's package hides what a non-admin may not see
    expect(files['audit-log.csv'].toString('utf8')).not.toMatch(/ingest\.fail|10\.20\.30\.40/);
    expect(manifest).toMatchObject({ package: 'TP-001', previousPackage: null, builtBy: { role: 'admin' }, counts: { tested: null, testedNotYet: 0, accepted: null, acceptedNotYet: 0 } });
    expect(manifest.counts.testedNoData + manifest.counts.testedNoTest).toBe(manifest.counts.requirements);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(files['Traceability-matrix.xlsx'] as never);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['About', 'Matrix', 'Stories', 'Holes', 'Left out', 'Approvals', 'Definitions']);

    const v = await view();
    expect(v.packages).toHaveLength(1);
    expect(v.packages[0]).toMatchObject({ id: 'TP-001', builtByRole: 'admin', manifestSha: sha(files['manifest.json']), holeCount: v.links.holes.length });
    expect(JSON.stringify(v.packages)).not.toContain('"holes":[');
    expect(v.lastDelta).toMatchObject({ opened: [], closed: [] });
    const log = h.ctx.repo.listAudit({ projectId: fx.pid, action: 'trace.package' });
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ target: 'TP-001' });
    expect(log[0].detail).toContain(v.packages[0].manifestSha);
    expect(JSON.stringify(h.ctx.repo.nodes(fx.pid))).toBe(nodes);
  });
  it('still loads and compares a package stored before no data was counted apart', async () => {
    const row = h.ctx.db.prepare('select counts from trace_packages where project_id = ?').get(fx.pid) as { counts: string };
    const old = Object.fromEntries(Object.entries(JSON.parse(row.counts)).filter(([k]) => !/^(tested|accepted)No/.test(k)));
    h.ctx.db.prepare('update trace_packages set counts = ? where project_id = ?').run(JSON.stringify({ ...old, tested: 0 }), fx.pid);
    const v = await view();
    expect(v.packages[0].counts.testedNoData).toBeUndefined();
    expect(v.lastDelta!.after.testedNoData).toBeGreaterThan(0);
  });
  it('compares the next package with the last one', async () => {
    addTest(fx, 'TC-0100', 'Data is encrypted', { reqs: ['REQ-003'], stories: ['STO-002'] });
    addRealRun(fx, allTests('passed'));
    const v = await view();
    expect(v.lastDelta!.closed).toEqual(expect.arrayContaining([{ kind: 'requirement-no-test', id: 'REQ-003', how: 'filled' }]));
    const { manifest } = await open(await build('author'));
    expect(manifest.previousPackage).toEqual({ id: 'TP-001', manifestSha256: v.packages[0].manifestSha });
    expect(manifest.counts.tested).toBe(v.links.totals.tested);
    expect((await view()).packages[0].change).toEqual({ since: 'TP-001', opened: 0, closed: v.lastDelta!.closed.length });
  });
  it('builds one at a time per project', async () => {
    const codes = (await Promise.all([build('author'), build('author')])).map((r) => r.status).sort();
    expect(codes).toEqual([201, 409]);
  });
  it('serves one record with the ids of its holes', async () => {
    const one = await h.call('GET', `${base}/packages/TP-001`, { as: 'viewer' });
    expect((one.json as PackageDetail).holes).toContainEqual({ kind: 'requirement-no-test', id: 'REQ-003' });
    expect((await h.call('GET', `${base}/packages/TP-999`, { as: 'viewer' })).status).toBe(404);
    expect((await h.call('GET', `${base}/packages/TP-001`)).status).toBe(401);
  });
  it('refuses when there is nothing to review', async () => {
    const p = h.ctx.repo.createProject({ name: 'Empty Shelf', key: 'SHELF' }, 'u');
    const res = await fetch(`${h.base}/api/projects/${p.key}/trace-matrix/packages`, { method: 'POST', headers: { Origin: h.base, Cookie: h.jars.author } });
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/no requirements/);
    const v = (await h.call('GET', '/api/projects/SHELF/trace-matrix', { as: 'viewer' })).json as TraceMatrixView;
    expect(v.ready).toEqual({ requirements: false, backlog: false, tests: false });
  });
});
