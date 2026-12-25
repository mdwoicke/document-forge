// HTTP tests for routes/reqforms.ts on a throwaway server: every route with every role, the template upload (and the
// hostile ones refused), the outline, the preview, the Word file and the zip, "a GET never writes" (downloads add one
// audit entry and nothing else), and audit entries without typed words. Features are put straight into the tables so
// this test does not depend on the Features route.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { startHarness, type Harness } from '../decisions/test-fixtures.ts';
import { makeRegisterProject, rid, seedRegister, REGISTER_ROWS } from '../reqregister/fixture.ts';
import { registerDir, tableCounts, getRev } from '../reqregister/store.ts';
import { insertFeature, readForm, requirementCells } from '../reqregister/form-readback.ts';
import { DEFAULT_OUTLINE, OUTLINE_ASSUMED_NOTE } from '../../../shared/reqregister.ts';
import type { FeatureForm, FormsList } from '../reqregister/form-types.ts';
import type { AuditEntry } from '../../../shared/types.ts';
import { ZIP_LIMIT } from './reqforms.ts';

const TEMPLATE = fileURLToPath(new URL('../../../test-docs/04-requirements-register/feature-form-template.docx', import.meta.url));
const TEMPLATE_WORDS = ['Overview of the feature', 'Delivery notes for the vendor', 'Business requirements', 'Jira stories'];
const ROLES = ['viewer', 'reviewer', 'author', 'admin'];

let h: Harness; let key: string; let pid: string; let base: string; let F1 = ''; let F2 = '';

async function raw(path: string, as?: string, init: RequestInit = {}) {
  return fetch(`${h.base}${path}`, { ...init, headers: { Origin: h.base, ...(as ? { Cookie: h.jars[as] } : {}), ...(init.headers ?? {}) } });
}
async function uploadTemplate(bytes: Uint8Array, name = 'feature-form-template.docx', as = 'author') {
  const fd = new FormData();
  fd.append('file', new Blob([Buffer.from(bytes)]), name);
  const res = await raw(`${base}/forms/template`, as, { method: 'POST', body: fd });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined };
}
const regTables = (c: Record<string, number>) => Object.fromEntries(Object.entries(c).filter(([k]) => k !== 'audit'));
const audit = () => h.ctx.repo.listAudit({ projectId: pid, limit: 1000 }).filter((a: AuditEntry) => a.action.startsWith('register.form'));

beforeAll(async () => {
  h = await startHarness('reqforms', ['reqregister', 'reqforms']);
  ({ key, pid } = makeRegisterProject(h.ctx, 'Dental register'));
  base = `/api/projects/${key}/register`;
  await seedRegister(h.ctx, pid);
  F1 = insertFeature(h.ctx.db, pid, { anchor: '2.1.1', name: 'Provider credential tracking', rowIds: [rid(20), rid(21), rid(22), rid(23)], size: 'M' });
  F2 = insertFeature(h.ctx.db, pid, { anchor: '3.1.2', name: 'Paper claims', rowIds: [rid(51), rid(52)] });
}, 60_000);
afterAll(async () => { await h.close(); });

describe('who can do what', () => {
  const reads = () => ['/forms', `/forms/${F1}`, `/forms/${F1}.docx`, '/forms/all.zip'];
  it('signed out gets 401 everywhere', async () => {
    for (const r of reads()) expect((await raw(`${base}${r}`)).status, r).toBe(401);
    expect((await uploadTemplate(readFileSync(TEMPLATE), 't.docx', '')).status).toBe(401);
    expect((await raw(`${base}/forms/template`, undefined, { method: 'DELETE' })).status).toBe(401);
  });
  it('every role reads, previews and downloads', async () => {
    for (const as of ROLES) for (const r of reads()) expect((await raw(`${base}${r}`, as)).status, `${as} ${r}`).toBe(200);
  });
  it('viewers and reviewers cannot upload or remove the template, and nothing changes', async () => {
    const before = tableCounts(h.ctx.db, pid);
    for (const as of ['viewer', 'reviewer']) {
      expect((await uploadTemplate(readFileSync(TEMPLATE), 't.docx', as)).status, as).toBe(403);
      expect((await raw(`${base}/forms/template`, as, { method: 'DELETE' })).status, as).toBe(403);
    }
    expect(tableCounts(h.ctx.db, pid)).toEqual(before);
  });
  it('an unknown project is 404', async () => {
    expect((await raw('/api/projects/NOPE/register/forms', 'viewer')).status).toBe(404);
  });
});

describe('a GET never writes', () => {
  it('the list and the preview change no table, not even the audit', async () => {
    const before = tableCounts(h.ctx.db, pid);
    const rev = getRev(h.ctx.db, pid);
    for (const as of ROLES) {
      await raw(`${base}/forms`, as);
      await raw(`${base}/forms/${F1}`, as);
      await raw(`${base}/forms/${F2}`, as);
    }
    expect(tableCounts(h.ctx.db, pid)).toEqual(before);
    expect(getRev(h.ctx.db, pid)).toBe(rev);
  });
  it('a download adds exactly one audit entry and changes nothing else', async () => {
    for (const path of [`/forms/${F1}.docx`, '/forms/all.zip']) {
      const before = tableCounts(h.ctx.db, pid);
      const rev = getRev(h.ctx.db, pid);
      expect((await raw(`${base}${path}`, 'viewer')).status).toBe(200);
      const after = tableCounts(h.ctx.db, pid);
      expect(regTables(after)).toEqual(regTables(before));
      expect(after.audit).toBe(before.audit + 1);
      expect(getRev(h.ctx.db, pid)).toBe(rev);
    }
  });
});

describe('the list and the outline', () => {
  it('until a template is uploaded: the default outline, assumed, with the note', async () => {
    const r = await (await raw(`${base}/forms`, 'viewer')).json() as FormsList;
    expect(r.outline).toMatchObject({ source: 'default', fileName: null, assumed: true, uploadedAt: null });
    expect(r.outline.headings).toEqual(DEFAULT_OUTLINE);
    expect(r.assumedNote).toBe(OUTLINE_ASSUMED_NOTE);
    expect(r.slots.map((s) => s.block)).toEqual(['summary', 'requirements', 'process', 'new', 'assumptions', 'size', 'jira', 'signoff']);
    expect(r.hasRegister).toBe(true);
    expect(r.zipLimit).toBe(ZIP_LIMIT);
    expect(r.features.map((f) => [f.id, f.rows, f.size, f.signoff, f.signoffLabel, f.fileName])).toEqual([
      [F1, 4, 'M', 'not-sent', 'Not sent', `${key}-feature-form-${F1}.docx`],
      [F2, 2, '', 'not-sent', 'Not sent', `${key}-feature-form-${F2}.docx`],
    ]);
    expect(r.checkAvailable).toBe(true);
    expect(r.features[0].openItems).toBeGreaterThanOrEqual(1); // R-0020's open question at least
    expect(r.features[0].rev).toBe(1);
  });

  it("the form lists the check's open findings on the feature rows, with the rule in words", async () => {
    // R-0040 cites capability 2.4.1, which is not on the map: an error of the check
    const fid = insertFeature(h.ctx.db, pid, { anchor: '2.2', name: 'Check probe', rowIds: [rid(40)] });
    const m = await (await raw(`${base}/forms/${fid}`, 'viewer')).json() as FeatureForm;
    const items = (m.sections.find((s) => s.block?.id === 'assumptions')!.block as { items: { kind: string; why: string; rowIds: string[] }[] }).items;
    expect(items.some((x) => x.kind === 'check' && x.rowIds.includes(rid(40)) && /capability missing/.test(x.why))).toBe(true);
    h.ctx.db.prepare('delete from reqreg_feature_row where project_id = ? and feature_id = ?').run(pid, fid);
    h.ctx.db.prepare('delete from reqreg_feature where project_id = ? and id = ?').run(pid, fid);
  });

  it('the preview is the form as blocks, the requirement word for word, with the assumed note', async () => {
    const m = await (await raw(`${base}/forms/${F2}`, 'viewer')).json() as FeatureForm;
    expect(m).toMatchObject({ featureId: F2, assumedNote: OUTLINE_ASSUMED_NOTE, fileName: `${key}-feature-form-${F2}.docx`, rowCount: 2 });
    const req = m.sections.find((s) => s.block?.id === 'requirements')!.block as Extract<FeatureForm['sections'][number]['block'], { id: 'requirements' }>;
    expect(req.rows[0].paragraphs.join('\n')).toBe(REGISTER_ROWS[50][3]);
    expect(JSON.stringify(m)).not.toMatch(/u-fixture|displayName/);
  });

  it('a feature id with dots works for the preview and the Word file; unknown ids are 404', async () => {
    expect(F1).toMatch(/^F-2\.1\.1-01$/);
    expect((await raw(`${base}/forms/F-9.9-01`, 'viewer')).status).toBe(404);
    expect((await raw(`${base}/forms/F-9.9-01.docx`, 'viewer')).status).toBe(404);
    expect((await raw(`${base}/forms/..%2F..%2Fetc.docx`, 'viewer')).status).toBe(404);
    expect((await raw(`${base}/forms/template`, 'viewer')).status).toBe(404);
  });
});

describe('downloads', () => {
  it('the Word file has a safe name and holds every requirement word for word', async () => {
    const res = await raw(`${base}/forms/${F2}.docx`, 'reviewer');
    expect(res.headers.get('content-type')).toMatch(/wordprocessingml/);
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename="${key}-feature-form-${F2}.docx"`);
    const doc = await readForm(new Uint8Array(await res.arrayBuffer()));
    expect(requirementCells(doc).get(rid(51))).toBe(REGISTER_ROWS[50][3]);
    expect(doc.paragraphs.some((p) => p.text.includes(OUTLINE_ASSUMED_NOTE))).toBe(true);
  });

  it('the zip holds one form per feature', async () => {
    const res = await raw(`${base}/forms/all.zip`, 'viewer');
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename="${key}-feature-forms.zip"`);
    const zip = await JSZip.loadAsync(await res.arrayBuffer());
    const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir).sort();
    expect(names).toEqual([`${key}-feature-forms/${key}-feature-form-${F1}.docx`, `${key}-feature-forms/${key}-feature-form-${F2}.docx`].sort());
    const doc = await readForm(await zip.file(names.find((n) => n.includes(F1))!)!.async('uint8array'));
    expect(requirementCells(doc).size).toBe(4);
  });

  it('downloads are audited with ids and counts only', async () => {
    const a = audit();
    const one = a.find((x) => x.action === 'register.form-download')!;
    expect(one.target).toMatch(/^F-/);
    expect(one.detail).toMatch(/feature F-[\d.]+-\d+, \d+ requirements?, \d+ bytes/);
    const all = a.find((x) => x.action === 'register.forms-download-all')!;
    expect(all.detail).toMatch(/2 forms, 6 requirements/);
    for (const x of a) for (const r of REGISTER_ROWS) if (r[3].length > 20) expect(x.detail).not.toContain(r[3]);
  });
});

describe('the template', () => {
  it('refuses what is not a Word template, with plain words, and stores nothing', async () => {
    const r1 = await uploadTemplate(new TextEncoder().encode('Heading 1'), 'template.txt');
    expect(r1).toMatchObject({ status: 400, json: { error: { message: expect.stringMatching(/must be a Word document \(\.docx\)/) } } });
    const r2 = await uploadTemplate(new TextEncoder().encode('not a zip'), 'template.docx');
    expect(r2).toMatchObject({ status: 400, json: { error: { message: expect.stringMatching(/not a Word document/) } } });
    const z = new JSZip(); z.file('word/document.xml', '<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>No headings</w:t></w:r></w:p></w:body></w:document>');
    const r3 = await uploadTemplate(await z.generateAsync({ type: 'nodebuffer' }), 'template.docx');
    expect(r3).toMatchObject({ status: 400, json: { error: { message: expect.stringMatching(/No headings were found/) } } });
    const r4 = await uploadTemplate(new Uint8Array(20 * 1024 * 1024 + 5), 'big.docx');
    expect(r4).toMatchObject({ status: 400, json: { error: { message: expect.stringMatching(/20 MB/) } } });
    expect(h.ctx.db.prepare('select count(*) as n from reqreg_template where project_id = ?').get(pid)).toEqual({ n: 0 });
  }, 60_000);

  it('an author uploads the team template: its headings become the outline, the unmatched one kept, audited without words', async () => {
    const before = getRev(h.ctx.db, pid);
    const r = await uploadTemplate(readFileSync(TEMPLATE), 'VCDP feature form template.docx');
    expect(r.status).toBe(201);
    expect(r.json.outline).toMatchObject({ source: 'template', fileName: 'VCDP feature form template.docx', assumed: false, uploadedByRole: 'author' });
    expect(r.json.outline.headings).toHaveLength(9);
    expect(getRev(h.ctx.db, pid)).toBe(before + 1);
    expect(existsSync(`${registerDir(h.ctx.dataDir, pid)}/feature-form-template.docx`)).toBe(true);

    const list = await (await raw(`${base}/forms`, 'viewer')).json() as FormsList;
    expect(list.assumedNote).toBeNull();
    expect(list.slots.find((s) => s.heading === 'Delivery notes for the vendor')).toMatchObject({ kind: 'unmatched', block: null });
    expect(list.slots.some((s) => s.kind === 'added')).toBe(false);

    const m = await (await raw(`${base}/forms/${F1}`, 'viewer')).json() as FeatureForm;
    expect(m.assumedNote).toBeNull();
    expect(m.sections.map((s) => s.heading)[0]).toBe('Overview of the feature');
    expect(m.sections.find((s) => s.heading === 'Delivery notes for the vendor')?.note).toBe('To be completed by the team');

    const doc = await readForm(new Uint8Array(await (await raw(`${base}/forms/${F1}.docx`, 'viewer')).arrayBuffer()));
    expect(doc.paragraphs.filter((p) => p.style === 'Heading1' || p.style === 'Heading2').map((p) => p.text)[0]).toBe('Overview of the feature');
    expect(doc.xml).not.toContain(OUTLINE_ASSUMED_NOTE);

    const e = audit().find((x) => x.action === 'register.form-template')!;
    expect(e.detail).toMatch(/\d+ bytes, sha256 [0-9a-f]{16}, 9 headings \(8 matched to a block, 1 to be completed by the team, 0 blocks added by Document Forge\)/);
    for (const w of [...TEMPLATE_WORDS, 'VCDP feature form template']) expect(e.detail).not.toContain(w);
  });

  it('an admin removes it: back to the default outline and the note; a second removal is 404', async () => {
    const r = await raw(`${base}/forms/template`, 'admin', { method: 'DELETE' });
    expect(r.status).toBe(200);
    expect((await r.json()).outline).toMatchObject({ source: 'default', assumed: true });
    expect(existsSync(`${registerDir(h.ctx.dataDir, pid)}/feature-form-template.docx`)).toBe(false);
    expect(((await (await raw(`${base}/forms`, 'viewer')).json()) as FormsList).assumedNote).toBe(OUTLINE_ASSUMED_NOTE);
    expect((await raw(`${base}/forms/template`, 'author', { method: 'DELETE' })).status).toBe(404);
    expect(audit().some((x) => x.action === 'register.form-template-removed' && !(x.detail ?? '').includes('Overview'))).toBe(true);
  });
});

describe('edges', () => {
  it('a project with no register lists no features and has no zip', async () => {
    const p = makeRegisterProject(h.ctx, 'Empty');
    const r = await (await raw(`/api/projects/${p.key}/register/forms`, 'viewer')).json() as FormsList;
    expect(r).toMatchObject({ hasRegister: false, features: [], assumedNote: OUTLINE_ASSUMED_NOTE });
    const z = await raw(`/api/projects/${p.key}/register/forms/all.zip`, 'viewer');
    expect(z.status).toBe(404);
    expect(((await z.json()) as { error: { message: string } }).error.message).toMatch(/Register > Features/);
  });

  it(`the zip is refused above ${ZIP_LIMIT} forms, with the number and what to do`, async () => {
    const p = makeRegisterProject(h.ctx, 'Many features');
    await seedRegister(h.ctx, p.pid);
    for (let i = 1; i <= ZIP_LIMIT + 1; i++) insertFeature(h.ctx.db, p.pid, { anchor: '3.1.1', seq: i, name: `F${i}`, rowIds: [] });
    const z = await raw(`/api/projects/${p.key}/register/forms/all.zip`, 'viewer');
    expect(z.status).toBe(409);
    expect(((await z.json()) as { error: { message: string } }).error.message).toBe(`This register has ${ZIP_LIMIT + 1} features. One zip holds at most ${ZIP_LIMIT} forms, so nothing was made. Download the forms one by one from the list.`);
  }, 60_000);
});
