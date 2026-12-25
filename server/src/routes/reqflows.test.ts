// HTTP tests for routes/reqflows.ts on a throwaway server: every route with every role (401 signed out, 403 for viewer
// and reviewer on every write), "a GET never writes", uploads through the multipart door (hostile files refused,
// nothing stored), stale revisions (409), links and a feature made from a callout, the coverage download (audited,
// formula-like text kept as text), and that no upload reaches a model or becomes a source document.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { startHarness, type Harness } from '../decisions/test-fixtures.ts';
import { makeRegisterProject, rid, seedRegister } from '../reqregister/fixture.ts';
import { tableCounts } from '../reqregister/store.ts';
import type { FlowsView, FlowWriteResult } from '../reqregister/flow-coverage.ts';
import type { AuditEntry } from '../../../shared/types.ts';

const PACK = join(import.meta.dirname, '..', '..', '..', 'test-docs', '04-requirements-register', 'flows');
const ROLES = ['viewer', 'reviewer', 'author', 'admin'];
let h: Harness; let key: string; let pid: string; let base: string;

const get = async (as = 'viewer') => (await h.call('GET', base, { as })).json as FlowsView;
const rev = async () => (await get()).rev;
async function raw(path: string, as?: string, init: RequestInit = {}) {
  return fetch(`${h.base}${path}`, { ...init, headers: { Origin: h.base, ...(as ? { Cookie: h.jars[as] } : {}), ...(init.headers ?? {}) } });
}
async function upload(name: string, bytes: Uint8Array, as = 'author', r?: number) {
  const fd = new FormData();
  fd.append('file', new Blob([Buffer.from(bytes)]), name);
  fd.append('rev', String(r ?? (as ? await rev() : 0)));
  const res = await raw(`${base}/files`, as, { method: 'POST', body: fd });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined };
}
const pack = (name: string) => readFileSync(join(PACK, name));
const keyRows = () => (h.ctx.db.prepare('select count(*) as n from reqreg_flow_key').get() as { n: number }).n;
/** The lane's tables, this tab's own key table included (it is not in tableCounts). */
const counts = (): Record<string, number> => ({ ...tableCounts(h.ctx.db), reqreg_flow_key: keyRows() });
const regTables = (c: Record<string, number>) => Object.fromEntries(Object.entries(c).filter(([k]) => k !== 'audit'));
const audit = () => h.ctx.repo.listAudit({ projectId: pid, limit: 1000 }).filter((a: AuditEntry) => a.action.startsWith('register.flows'));
const sourceDocs = () => (h.ctx.db.prepare('select count(*) as n from source_docs').get() as { n: number }).n;

beforeAll(async () => {
  h = await startHarness('reqflows', ['reqregister', 'reqfeatures', 'reqflows']);
  h.setProvider('mock');
  ({ key, pid } = makeRegisterProject(h.ctx, 'Dental register'));
  base = `/api/projects/${key}/register/flows`;
  await seedRegister(h.ctx, pid);
}, 60_000);
afterAll(async () => { await h.close(); });

describe('who can do what', () => {
  const writes: [string, string, unknown][] = [
    ['PUT', '/files/FF-001/match', { flowOrd: 1, rev: 0 }],
    ['DELETE', '/files/FF-001', { rev: 0 }],
    ['PUT', '/marker', { marker: 'tech dev', rev: 0 }],
    ['PUT', '/callouts/CO-0001/feature', { featureId: null, rev: 0 }],
    ['POST', '/callouts/CO-0001/feature', { rowIds: [rid(20)], rev: 0 }],
  ];
  it('signed out gets 401 on every route', async () => {
    expect((await h.call('GET', base)).status).toBe(401);
    expect((await raw(`${base}/coverage.xlsx`)).status).toBe(401);
    expect((await upload('FL-01-enrollment-intake.drawio', pack('FL-01-enrollment-intake.drawio'), '', 0)).status).toBe(401);
    for (const [m, p, b] of writes) expect((await h.call(m, `${base}${p}`, { body: b })).status, `${m} ${p}`).toBe(401);
  });
  it('viewers and reviewers get 403 on every write and nothing changes', async () => {
    const before = counts();
    for (const as of ['viewer', 'reviewer']) {
      expect((await upload('FL-01-enrollment-intake.drawio', pack('FL-01-enrollment-intake.drawio'), as)).status, `${as} upload`).toBe(403);
      for (const [m, p, b] of writes) expect((await h.call(m, `${base}${p}`, { as, body: b })).status, `${as} ${m} ${p}`).toBe(403);
    }
    expect(counts()).toEqual(before);
  });
  it('every role reads the tab and downloads the coverage', async () => {
    for (const as of ROLES) {
      expect((await h.call('GET', base, { as })).status).toBe(200);
      expect((await raw(`${base}/coverage.xlsx`, as)).status).toBe(200);
    }
  });
  it('a GET never writes; the download adds one audit entry and nothing else', async () => {
    const before = counts();
    await get(); await get('admin');
    expect(counts()).toEqual(before);
    await raw(`${base}/coverage.xlsx`, 'viewer');
    const after = counts();
    expect(after.audit).toBe(before.audit + 1);
    expect(regTables(after)).toEqual(regTables(before));
  });
});

describe('uploads', () => {
  it('reads the synthetic files: matches, callouts and the sentence; no model is called and no source document is made', async () => {
    const docs = sourceDocs();
    for (const name of ['FL-01-enrollment-intake.drawio', 'FL-04-credentialing.drawio', 'FL-06-referral.drawio', 'whiteboard-sketch.drawio']) {
      const r = await upload(name, pack(name));
      expect(r.status, JSON.stringify(r.json)).toBe(200);
      expect((r.json as FlowWriteResult).message).toMatch(new RegExp(`^${name.replace(/\./g, '\\.')} read: `));
    }
    const v = await get();
    expect(v.callouts).toHaveLength(11);
    expect(v.files.map((f) => f.flowOrd)).toEqual([1, 4, 6, null]);
    expect(v.files.every((f) => !('rawPath' in f))).toBe(true);
    expect(JSON.stringify(v)).not.toContain(h.dir.replace(/\\/g, '\\\\'));
    expect(h.seen).toHaveLength(0);
    expect(sourceDocs()).toBe(docs);
  });
  it('hostile files are refused with a plain message and store nothing', async () => {
    const before = counts();
    const bomb = (await import('node:zlib')).deflateRawSync(Buffer.alloc(70 * 1024 * 1024, 65), { level: 9 }).toString('base64');
    const cases: [string, Uint8Array, RegExp][] = [
      ['notes.txt', new TextEncoder().encode('hello'), /Flows reads a draw\.io file/],
      ['notes.drawio', new TextEncoder().encode('Meeting notes'), /not a flow diagram/],
      ['bomb.drawio', new TextEncoder().encode(`<mxfile><diagram name="p">${bomb}</diagram></mxfile>`), /would unpack/],
      ['lol.drawio', new TextEncoder().encode('<!DOCTYPE m [<!ENTITY a "a">]><mxfile><diagram name="p"></diagram></mxfile>'), /DOCTYPE/],
      ['flow.vsdx', new TextEncoder().encode('not a zip'), /not a flow diagram/],
      ['big.drawio', new Uint8Array(20 * 1024 * 1024 + 10), /20 MB limit/],
    ];
    for (const [name, bytes, re] of cases) {
      const r = await upload(name, bytes);
      expect(r.status, name).toBe(400);
      expect(r.json.error.message, name).toMatch(re);
    }
    expect(regTables(counts())).toEqual(regTables(before));
    expect(h.seen).toHaveLength(0);
  });
  it('a zip bomb in a CDATA page or in a Visio file whose sizes lie is refused fast, with little memory, and stores nothing', async () => {
    const { deflateRawSync } = await import('node:zlib');
    const JSZip = (await import('jszip')).default;
    const before = counts();
    const inner = Buffer.concat([Buffer.from(encodeURIComponent('<mxGraphModel><root><mxCell id="0"/><mxCell id="1" value="tech-dev TD-1 bomb" vertex="1"/>')), Buffer.alloc(17 * 1024 * 1024, 65)]);
    const cdata = `<mxfile><diagram name="p"><![CDATA[${deflateRawSync(inner, { level: 9 }).toString('base64')}]]></diagram></mxfile>`;
    const zip = new JSZip();
    zip.file('visio/pages/page1.xml', Buffer.concat([Buffer.from('<PageContents>'), Buffer.alloc(17 * 1024 * 1024, 32), Buffer.from('</PageContents>')]));
    const vsdx = Buffer.from(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 9 } }));
    vsdx.writeUInt32LE(100, 22);
    vsdx.writeUInt32LE(100, vsdx.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 24);
    for (const [name, bytes] of [['cdata.drawio', new TextEncoder().encode(cdata)], ['lie.vsdx', vsdx]] as const) {
      const t0 = Date.now();
      const m0 = process.memoryUsage().rss;
      const r = await upload(name, bytes);
      expect(r.status, name).toBe(400);
      expect(r.json.error.message, name).toMatch(/would unpack to more than 16 MB together/);
      expect(Date.now() - t0, name).toBeLessThan(3000);
      expect(process.memoryUsage().rss - m0, name).toBeLessThan(400 * 1024 * 1024);
    }
    expect(regTables(counts())).toEqual(regTables(before));
  });
  it('a file with more than 2,000 callouts is refused with a plain sentence and stores nothing', async () => {
    const before = counts();
    const cells = Array.from({ length: 2001 }, (_, i) => `<mxCell id="c${i}" value="tech-dev TD-${i} x" vertex="1"/>`).join('');
    const r = await upload('many.drawio', new TextEncoder().encode(`<mxfile><diagram name="p"><mxGraphModel><root><mxCell id="0"/>${cells}</root></mxGraphModel></diagram></mxfile>`));
    expect(r.status).toBe(400);
    expect(r.json.error.message).toMatch(/Flows keeps at most 2,000 callouts from one file/);
    expect(regTables(counts())).toEqual(regTables(before));
  });
  it('a file whose name differs only in capitals replaces the stored one, and the answer names the file it replaced', async () => {
    const was = (await get()).files.find((f) => f.fileName === 'FL-06-referral.drawio')!;
    let r = await upload('fl-06-REFERRAL.drawio', pack('FL-06-referral.drawio'));
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const out = r.json as FlowWriteResult;
    expect(out.replaced).toBe('FL-06-referral.drawio');
    expect(out.message).toContain('It replaces FL-06-referral.drawio (the same name apart from capitals or spaces, so it counts as the same file)');
    expect(out.view.files.find((f) => f.id === was.id)?.fileName).toBe('fl-06-REFERRAL.drawio');
    // the same name again: named, without the capitals note; then the original name back for the tests that follow
    r = await upload('fl-06-REFERRAL.drawio', pack('FL-06-referral.drawio'));
    expect((r.json as FlowWriteResult).message).toContain('It replaces fl-06-REFERRAL.drawio:');
    r = await upload('FL-06-referral.drawio', pack('FL-06-referral.drawio'));
    expect((r.json as FlowWriteResult).replaced).toBe('fl-06-REFERRAL.drawio');
    expect((await get()).files.map((f) => f.fileName)).toContain('FL-06-referral.drawio');
    // a new file says nothing about replacing
    expect(JSON.stringify(audit())).not.toContain('REFERRAL');
  });
  it('a stale revision answers 409 and stores nothing', async () => {
    const before = counts();
    const r = await upload('FL-06-referral.drawio', pack('FL-06-referral.drawio'), 'author', 1);
    expect(r.status).toBe(409);
    expect(counts()).toEqual(before);
    expect((await h.call('PUT', `${base}/marker`, { as: 'author', body: { marker: 'x y', rev: 1 } })).status).toBe(409);
  });
  it('bad ids and bodies are refused', async () => {
    const r = await rev();
    expect((await h.call('PUT', `${base}/files/../../x/match`, { as: 'author', body: { flowOrd: 1, rev: r } })).status).toBe(404);
    expect((await h.call('PUT', `${base}/files/FF-001/match`, { as: 'author', body: { flowOrd: 'x', rev: r } })).status).toBe(400);
    expect((await h.call('PUT', `${base}/marker`, { as: 'author', body: { marker: '<b>', rev: r } })).status).toBe(400);
  });
});

describe('links and a feature made from a callout', () => {
  it('a person makes a feature from a callout, links another callout to it, and the coverage changes', async () => {
    let v = await get();
    const td021 = v.callouts.find((c) => c.ref === 'TD-021')!;
    const made = await h.call('POST', `${base}/callouts/${td021.id}/feature`, { as: 'author', body: { rowIds: [rid(20), rid(21)], rev: v.rev } });
    expect(made.status, JSON.stringify(made.json)).toBe(200);
    const fid = (made.json as FlowWriteResult).featureId!;
    expect(fid).toBe('F-2.1.1-01');
    v = (made.json as FlowWriteResult).view;
    const td020 = v.callouts.find((c) => c.ref === 'TD-020')!;
    const linked = await h.call('PUT', `${base}/callouts/${td020.id}/feature`, { as: 'author', body: { featureId: fid, rev: v.rev } });
    expect(linked.status).toBe(200);
    const fl04 = (linked.json as FlowWriteResult).view.coverage.perFlow.find((p) => p.ord === 4)!;
    expect(fl04).toMatchObject({ linked: 2, noFeature: 2, featuresWithoutCallout: [] });
    const stale = await h.call('PUT', `${base}/callouts/${td020.id}/feature`, { as: 'author', body: { featureId: null, rev: v.rev } });
    expect(stale.status).toBe(409);
  });
  it('the feature form shows the linked callouts through the form seam', async () => {
    const { formExtras } = await import('../reqregister/form-extras.ts');
    const f = (await import('../reqregister/store.ts')).loadFeatures(h.ctx.db, pid).find((x) => x.id === 'F-2.1.1-01')!;
    const e = formExtras(h.ctx.db, pid, f);
    expect(e.callouts.map((c) => c.ref)).toEqual(['TD-020', 'TD-021']);
    expect(e.flowFiles).toEqual([{ flowName: 'FL-04 Provider credentialing', fileName: 'FL-04-credentialing.drawio' }]);
  });
  it('a person matches a file, sets and clears the marker, and removes a file; each answers 200 and links are kept', async () => {
    let v = await get();
    const sketch = v.files.find((f) => f.fileName === 'whiteboard-sketch.drawio')!;
    let r = await h.call('PUT', `${base}/files/${sketch.id}/match`, { as: 'author', body: { flowOrd: 2, rev: v.rev } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    v = (r.json as FlowWriteResult).view;
    expect(v.files.find((f) => f.id === sketch.id)).toMatchObject({ flowOrd: 2, matchedBy: 'person' });
    r = await h.call('PUT', `${base}/marker`, { as: 'admin', body: { marker: 'tech dev', rev: v.rev } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    v = (r.json as FlowWriteResult).view;
    expect(v.marker).toMatchObject({ marker: 'tech dev', saved: true });
    r = await h.call('PUT', `${base}/marker`, { as: 'admin', body: { marker: '', rev: v.rev } });
    v = (r.json as FlowWriteResult).view;
    expect(v.marker.saved).toBe(false);
    expect(v.coverage.counts.linked).toBe(2);
    r = await h.call('DELETE', `${base}/files/${sketch.id}`, { as: 'author', body: { rev: v.rev } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    v = (r.json as FlowWriteResult).view;
    expect(v.files.map((f) => f.fileName)).not.toContain('whiteboard-sketch.drawio');
    expect(v.coverage.counts).toMatchObject({ callouts: 10, linked: 2 });
    expect((await h.call('DELETE', `${base}/files/${sketch.id}`, { as: 'author', body: { rev: v.rev } })).status).toBe(404);
  });
  it('the coverage download lists every callout, keeps the formula-like text as text, and is audited without words', async () => {
    const res = await raw(`${base}/coverage.xlsx`, 'reviewer');
    expect(res.headers.get('content-disposition')).toMatch(new RegExp(`${key}-flow-coverage-\\d{4}-\\d{2}-\\d{2}\\.xlsx`));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await res.arrayBuffer()) as unknown as ArrayBuffer);
    const callouts = wb.getWorksheet('Callouts')!;
    expect(callouts.rowCount).toBe(11);
    const texts: unknown[] = [];
    callouts.eachRow((r) => texts.push(r.getCell(5).value));
    expect(texts).toContain("'=SUM(A1:A9) tech-dev TD-030 store each verification letter");
    const words = JSON.stringify(audit());
    for (const w of ['drawio', 'TD-0', 'licence', 'tech-dev', 'Provider']) expect(words, w).not.toContain(w);
    expect(h.seen).toHaveLength(0);
  });
});

describe('a marker that too many shapes hold', () => {
  it('is refused whole when a kept file would have more than 2,000 callouts with it; nothing changes', async () => {
    const cells = Array.from({ length: 2001 }, (_, i) => `<mxCell id="s${i}" value="${i === 0 ? 'tech-dev TD-1 ' : ''}step ${i}" vertex="1"/>`).join('');
    const up = await upload('steps.drawio', new TextEncoder().encode(`<mxfile><diagram name="p"><mxGraphModel><root><mxCell id="0"/>${cells}</root></mxGraphModel></diagram></mxfile>`));
    expect(up.status, JSON.stringify(up.json)).toBe(200);
    const before = counts();
    const v = await get();
    const r = await h.call('PUT', `${base}/marker`, { as: 'author', body: { marker: 'step', rev: v.rev } });
    expect(r.status).toBe(400);
    expect((r.json as { error: { message: string } }).error.message).toMatch(/With that marker, steps\.drawio would have more than 2,000 callouts.*Nothing was changed/);
    expect(counts()).toEqual(before);
    expect((await get()).marker.saved).toBe(false);
  });
});
