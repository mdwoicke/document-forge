// HTTP tests for routes/reqregister.ts on a throwaway server: every route with every role, the import path from upload
// to confirm, the row writes with their revision checks, removal, "a GET never writes", and an audit trail that holds
// no cell text.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { startHarness, type Harness } from '../decisions/test-fixtures.ts';
import { REGISTER_ROWS, hostileRows, makeRegisterProject, registerWorkbook, registerWorkbookBytes, rid } from '../reqregister/fixture.ts';
import { getImport, registerDir, tableCounts } from '../reqregister/store.ts';
import { registerMode } from '../reqregister/mode.ts';
import type { ImportPreview, RegisterSummary, RowsPage, RowDetail, RowWriteResult } from '../../../shared/reqregister.ts';
import type { AuditEntry } from '../../../shared/types.ts';

let h: Harness; let key: string; let pid: string; let base: string;
const ROLES = ['viewer', 'reviewer', 'author', 'admin'];

async function upload(projectKey: string, bytes: Uint8Array, name = 'requirements-register.xlsx', as = 'author') {
  const fd = new FormData();
  fd.append('file', new Blob([Buffer.from(bytes)]), name);
  const res = await fetch(`${h.base}/api/projects/${projectKey}/register/import`, { method: 'POST', body: fd, headers: { Origin: h.base, ...(as ? { Cookie: h.jars[as] } : {}) } });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined };
}
const get = async <T>(path: string, as = 'viewer') => (await h.call('GET', `${base}${path}`, { as })).json as T;
const rev = async () => (await get<RegisterSummary>('')).rev;
const audit = () => h.ctx.repo.listAudit({ projectId: pid, limit: 1000 }).filter((a: AuditEntry) => a.action.startsWith('register.'));

beforeAll(async () => {
  h = await startHarness('reqreg', ['reqregister']);
  ({ key, pid } = makeRegisterProject(h.ctx, 'Dental register'));
  base = `/api/projects/${key}/register`;
}, 30_000);
afterAll(async () => { await h.close(); });

describe('before any register', () => {
  it('answers "no register" and writes nothing, not even the mode row', async () => {
    const before = tableCounts(h.ctx.db);
    const s = await get<RegisterSummary>('');
    expect(s).toMatchObject({ hasRegister: false, pending: null, mapping: null, counts: { rows: 0 }, mode: { register: false, sharedJira: false, teamLabel: `team-${key.toLowerCase()}`, teamLabelIsDefault: true } });
    expect((await get<RowsPage>('/rows')).rows).toEqual([]);
    expect((await h.call('GET', `${base}/import/pending`, { as: 'viewer' })).status).toBe(404);
    expect(tableCounts(h.ctx.db)).toEqual(before);
    expect(h.ctx.db.prepare('select count(*) as n from reqreg_state where project_id = ?').get(pid)).toEqual({ n: 0 });
  });
});

describe('who can do what', () => {
  const writes: [string, string, unknown?][] = [
    ['PUT', '/mapping', { registerSheet: 'Register', capabilitySheet: null, flowSheet: null, headerRow: 3, columns: { requirement: 4 } }],
    ['POST', '/import/confirm'], ['DELETE', '/import/pending'],
    ['POST', '/rows/solution', { ids: ['R-0001'], solution: 'Dev', rev: 0 }],
    ['POST', '/rows/normalise-solution', { rev: 0 }],
    ['POST', '/rows/decision', { ids: ['R-0001'], action: 'exclude' }],
    ['DELETE', ''],
  ];
  const reads = ['', '/rows', '/rows/R-0001', '/capabilities', '/import/pending'];
  it('signed out gets 401 everywhere', async () => {
    for (const r of reads) expect((await h.call('GET', `${base}${r}`)).status).toBe(401);
    for (const [m, p, b] of writes) expect((await h.call(m, `${base}${p}`, { body: b })).status).toBe(401);
    expect((await upload(key, await registerWorkbookBytes(), 'r.xlsx', '')).status).toBe(401);
  });
  it('viewers and reviewers change nothing, and only an admin removes a register', async () => {
    const before = tableCounts(h.ctx.db);
    for (const as of ['viewer', 'reviewer']) {
      for (const [m, p, b] of writes) expect((await h.call(m, `${base}${p}`, { as, body: b })).status, `${as} ${m} ${p}`).toBe(403);
      expect((await upload(key, await registerWorkbookBytes(), 'r.xlsx', as)).status).toBe(403);
    }
    expect((await h.call('DELETE', base, { as: 'author' })).status).toBe(403);
    expect(tableCounts(h.ctx.db)).toEqual(before);
  });
  it('an unknown project is 404', async () => {
    expect((await h.call('GET', '/api/projects/NOPE/register', { as: 'viewer' })).status).toBe(404);
  });
});

describe('the import path', () => {
  let preview: ImportPreview;
  it('refuses what is not a register workbook, with plain words', async () => {
    const r1 = await upload(key, new TextEncoder().encode('Final Requirement,Solution\nText,Dev'), 'register.csv');
    expect(r1).toMatchObject({ status: 400, json: { error: { message: expect.stringMatching(/Excel workbook \(\.xlsx\)/) } } });
    const r2 = await upload(key, new TextEncoder().encode('not a zip at all'), 'register.xlsx');
    expect(r2).toMatchObject({ status: 400, json: { error: { message: expect.stringMatching(/not an Excel workbook/) } } });
    const big = await upload(key, new Uint8Array(50 * 1024 * 1024 + 10), 'huge.xlsx');
    expect(big).toMatchObject({ status: 400, json: { error: { message: expect.stringMatching(/50 MB/) } } });
    expect(getImport(h.ctx.db, pid, 'pending')).toBeUndefined();
  }, 60_000);

  it('an author uploads: the preview shows sheets, mapping, a sample and counts, and no row is written', async () => {
    const r = await upload(key, await registerWorkbookBytes());
    expect(r.status).toBe(201);
    preview = r.json;
    expect(preview).toMatchObject({
      fileName: 'requirements-register.xlsx', mappingSource: 'detected', ready: true, replacement: null, problems: [],
      counts: { rowsRead: 62, blankSkipped: 1, capabilities: 30, descoped: 4, partlyStruck: 1, flows: 8 },
      mapping: { registerSheet: 'Register', capabilitySheet: 'Blueprint', flowSheet: 'Flow Inventory', headerRow: 3 },
    });
    expect(preview.sheets.map((s) => s.name)).toEqual(['Register', 'Blueprint', 'Flow Inventory']);
    expect(preview.sample).toHaveLength(10);
    expect(preview.sample[0]).toMatchObject({ rowNo: 4, cells: { requirement: REGISTER_ROWS[0][3], solution: 'Dev' } });
    expect(preview.fields.find((f) => f.field === 'jiraKey')).toMatchObject({ column: null, letter: null, header: null });
    expect(preview.fields.find((f) => f.field === 'requirement')).toMatchObject({ column: 4, letter: 'D', header: 'Final Requirement' });
    expect(h.ctx.db.prepare('select count(*) as n from reqreg_row where project_id = ?').get(pid)).toEqual({ n: 0 });
    const again = (await h.call('GET', `${base}/import/pending`, { as: 'viewer' })).json as ImportPreview;
    expect(again.importId).toBe(preview.importId);
    expect((await get<RegisterSummary>('')).pending).toMatchObject({ importId: preview.importId });
  });

  it('saves a changed mapping and returns the fresh preview', async () => {
    const m = { ...preview.mapping, columns: { ...preview.mapping.columns, notes: null } };
    const r = await h.call('PUT', `${base}/mapping`, { as: 'author', body: m });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ mappingSource: 'chosen', ready: true });
    expect(r.json.mapping.columns.notes).toBeUndefined();
    const bad = await h.call('PUT', `${base}/mapping`, { as: 'author', body: { ...m, columns: { requirement: 4, solution: 4 } } });
    expect(bad).toMatchObject({ status: 400, json: { error: { message: expect.stringMatching(/Column D is chosen for both/) } } });
    expect((await h.call('PUT', `${base}/mapping`, { as: 'author', body: { ...m, columns: { nonsense: 3 } } })).status).toBe(400);
    const back = await h.call('PUT', `${base}/mapping`, { as: 'author', body: preview.mapping });
    expect(back.json.mapping.columns.notes).toBe(10);
  });

  it('confirming imports the rows, makes it a register project and switches shared Jira mode on', async () => {
    const r = await h.call('POST', `${base}/import/confirm`, { as: 'author' });
    expect(r.status).toBe(200);
    expect(r.json.result).toMatchObject({ first: true, rows: 62, stay: 0, added: 62, gone: 0 });
    const s = r.json.summary as RegisterSummary;
    expect(s).toMatchObject({
      hasRegister: true, fileName: 'requirements-register.xlsx', pending: null,
      counts: { rows: 62, excluded: 0, capabilities: 30, descoped: 4, partlyStruck: 1, flows: 8, undecided: 2, features: 0 },
      mode: { register: true, sharedJira: true, teamLabel: `team-${key.toLowerCase()}` },
    });
    expect(s.counts.bySolution).toEqual({ dev: 42, config: 9, 'business-process': 7, blank: 1, unknown: 3 });
    expect(registerMode(h.ctx.db, pid)).toMatchObject({ register: true, sharedJira: true });
    expect((await h.call('POST', `${base}/import/confirm`, { as: 'author' })).status).toBe(404);
  });
});

describe('reading rows', () => {
  it('pages, filters and counts', async () => {
    const all = await get<RowsPage>('/rows?limit=1000');
    expect(all).toMatchObject({ total: 62, limit: 500, offset: 0 });
    expect(all.totals.byFilter).toEqual({ descoped: 2, undecided: 2, trimmed: 0, excluded: 0, 'no-capability': 2 });
    const p2 = await get<RowsPage>('/rows?offset=60&limit=10');
    expect(p2.rows.map((r) => r.id)).toEqual([rid(61), rid(62)]);
    expect((await get<RowsPage>('/rows?solution=unknown')).rows.map((r) => r.solutionText)).toEqual(['Development', 'TBD', 'Dev for the hold, config for the release date']);
    expect((await get<RowsPage>('/rows?solution=blank')).rows.map((r) => r.id)).toEqual([rid(57)]);
    expect((await get<RowsPage>('/rows?capability=2.1')).total).toBe(9);
    expect((await get<RowsPage>('/rows?filter=descoped')).rows.map((r) => r.id)).toEqual([rid(16), rid(18)]);
    expect((await get<RowsPage>('/rows?q=REMITTANCE')).rows.map((r) => r.id)).toEqual([rid(31), rid(54), rid(57)]);
    expect((await h.call('GET', `${base}/rows?solution=maybe`, { as: 'viewer' })).status).toBe(400);
  });
  it('one row with its capability chain; the capability tree with counts', async () => {
    const d = await get<RowDetail>(`/rows/${rid(22)}`);
    expect(d.row).toMatchObject({ id: rid(22), sheet: 'Register', rowNo: 25, capabilityNo: '2.1.1.1' });
    expect(d.chain.map((c) => c.number)).toEqual(['2', '2.1', '2.1.1', '2.1.1.1']);
    expect(d).toMatchObject({ descopedWith: null, feature: null });
    expect((await get<RowDetail>(`/rows/${rid(18)}`)).descopedWith).toBe('1.3');
    expect((await h.call('GET', `${base}/rows/R-9999`, { as: 'viewer' })).status).toBe(404);
    const t = await get<{ capabilities: { number: string; rows: number; rowsBelow: number; descoped: boolean }[] }>('/capabilities');
    expect(t.capabilities).toHaveLength(30);
    expect(t.capabilities.find((c) => c.number === '3.1.1')).toMatchObject({ rows: 10, rowsBelow: 10 });
    expect(t.capabilities.find((c) => c.number === '3')).toMatchObject({ rows: 0, rowsBelow: 21 });
    expect(t.capabilities.find((c) => c.number === '1.3.1')).toMatchObject({ descoped: true, rows: 1 });
  });
});

describe('row writes', () => {
  it('sets Solution in bulk, by ids or by the typed text, only with the current revision', async () => {
    const stale = await h.call('POST', `${base}/rows/solution`, { as: 'author', body: { ids: [rid(17)], solution: 'Dev', rev: 0 } });
    expect(stale).toMatchObject({ status: 409, json: { error: { message: expect.stringMatching(/changed after you opened/) } } });
    expect((await h.call('POST', `${base}/rows/solution`, { as: 'author', body: { ids: [rid(17)], solution: 'Development', rev: await rev() } })).status).toBe(400);
    expect((await h.call('POST', `${base}/rows/solution`, { as: 'author', body: { ids: ['R-9999'], solution: 'Dev', rev: await rev() } })).status).toBe(404);
    const r = await h.call('POST', `${base}/rows/solution`, { as: 'author', body: { ids: [rid(17)], solution: 'Dev', rev: await rev() } });
    expect(r.status).toBe(200);
    expect((r.json as RowWriteResult).count).toBe(1);
    expect((await get<RowDetail>(`/rows/${rid(17)}`)).row).toMatchObject({ solutionRaw: 'Development', solutionText: 'Dev', solution: 'dev', solutionSetByRole: 'author' });
    const t = await h.call('POST', `${base}/rows/solution`, { as: 'admin', body: { fromText: 'TBD', solution: 'business-process', rev: await rev() } });
    expect(t.json.count).toBe(1);
    expect((await get<RowDetail>(`/rows/${rid(27)}`)).row).toMatchObject({ solutionText: 'Business Process', solutionSetByRole: 'admin' });
    const blank = await h.call('POST', `${base}/rows/solution`, { as: 'author', body: { ids: [rid(58)], solution: '', rev: await rev() } });
    expect(blank.json.count).toBe(1);
    expect((await get<RowDetail>(`/rows/${rid(58)}`)).row).toMatchObject({ solutionText: '', solution: null });
  });

  it('normalises spelling in one click, audited, and says how many', async () => {
    expect((await h.call('POST', `${base}/rows/normalise-solution`, { as: 'author', body: { rev: 1 } })).status).toBe(409);
    const r = await h.call('POST', `${base}/rows/normalise-solution`, { as: 'author', body: { rev: await rev() } });
    expect(r.json.count).toBe(8); // dev x3, DEV, config x2, business process, Business  Process
    const page = await get<RowsPage>('/rows?limit=500');
    expect(page.rows.filter((x) => x.solution).every((x) => ['Dev', 'Config', 'Business Process'].includes(x.solutionText))).toBe(true);
    expect((await h.call('POST', `${base}/rows/normalise-solution`, { as: 'author', body: { rev: await rev() } })).json.count).toBe(0);
  });

  it('decides rows under a descoped capability: leave out, move, put back', async () => {
    const dec = async (body: Record<string, unknown>) => h.call('POST', `${base}/rows/decision`, { as: 'author', body: { rev: await rev(), ...body } });
    // rev is required on this route (finding 3)
    expect((await h.call('POST', `${base}/rows/decision`, { as: 'author', body: { ids: [rid(16)], action: 'exclude' } })).status).toBe(400);
    const ex = await dec({ ids: [rid(16)], action: 'exclude', reason: 'Welcome kit moved to the next release' });
    expect(ex.json.summary.counts).toMatchObject({ excluded: 1, undecided: 1 });
    expect((await dec({ ids: [rid(18)], action: 'move', capability: '1.3.2' })).json.error.message).toMatch(/descoped/);
    expect((await dec({ ids: [rid(18)], action: 'move', capability: '9.9' })).status).toBe(400);
    expect((await dec({ ids: [rid(18)], action: 'move' })).status).toBe(400);
    const mv = await dec({ ids: [rid(18)], action: 'move', capability: '1.1.1' });
    expect(mv.json.summary.counts.undecided).toBe(0);
    expect((await get<RowDetail>(`/rows/${rid(18)}`)).chain.map((c) => c.number)).toEqual(['1', '1.1', '1.1.1']);
    const back = await dec({ ids: [rid(16)], action: 'include' });
    expect(back.json.summary.counts).toMatchObject({ excluded: 0, undecided: 1 });
    expect((await h.call('POST', `${base}/rows/decision`, { as: 'author', body: { ids: [rid(16)], action: 'exclude', rev: 2 } })).status).toBe(409);
    expect((await dec({ ids: [rid(16)], action: 'exclude', reason: 'x'.repeat(501) })).status).toBe(400);
  });

  it('leaving a row out of Jira is refused unless it is under a descoped capability or struck through (finding 3)', async () => {
    const before = await rev();
    // R-0012 (blank requirement) and R-0040 (capability not on the map) have errors; excluding them would hide the errors
    const r = await h.call('POST', `${base}/rows/decision`, { as: 'author', body: { ids: [rid(16), rid(12), rid(40)], action: 'exclude', rev: before } });
    expect(r.status).toBe(400);
    expect(r.json.error.message).toMatch(/^R-0012, R-0040 are not under a descoped capability and their requirements are not struck through, so they cannot be left out of Jira\./);
    expect(r.json.error.message).toMatch(/Nothing was changed\.$/);
    expect(await rev()).toBe(before);
    expect((await get<RowDetail>(`/rows/${rid(16)}`)).row.excluded).toBe(false);
    // a move stays allowed on any live row
    const mv = await h.call('POST', `${base}/rows/decision`, { as: 'author', body: { ids: [rid(40)], action: 'move', capability: '2.3.1', rev: before } });
    expect(mv.status).toBe(200);
    const undo = await h.call('POST', `${base}/rows/decision`, { as: 'author', body: { ids: [rid(40)], action: 'include', rev: await rev() } });
    expect(undo.status).toBe(200);
  });
});

describe('a GET never writes', () => {
  it('leaves every register table and the audit table as they were', async () => {
    const paths = ['', '/rows', '/rows?limit=500&solution=dev&q=claim&capability=3', '/rows?filter=undecided', `/rows/${rid(1)}`, '/capabilities', '/import/pending'];
    for (const as of ROLES) {
      for (const p of paths) {
        const before = tableCounts(h.ctx.db);
        await h.call('GET', `${base}${p}`, { as });
        expect(tableCounts(h.ctx.db), `${as} GET ${p}`).toEqual(before);
      }
    }
  });
});

describe('replacing and removing', () => {
  it('a newer copy shows a replacement preview, and confirming keeps people\'s decisions', async () => {
    const wb = registerWorkbook();
    wb.getWorksheet('Register')!.spliceRows(4, 1); // the first row is gone in the newer copy
    const r = await upload(key, Buffer.from(await wb.xlsx.writeBuffer()), 'register-v2.xlsx');
    expect(r.json).toMatchObject({ mappingSource: 'saved', replacement: { stay: 61, added: 0, gone: 1, goneIds: [rid(1)] } });
    const c = await h.call('POST', `${base}/import/confirm`, { as: 'admin' });
    expect(c.json.result).toMatchObject({ first: false, stay: 61, gone: 1 });
    expect((await get<RowDetail>(`/rows/${rid(18)}`)).row.capabilityOverride).toBe('1.1.1');
    expect((await get<RowDetail>(`/rows/${rid(17)}`)).row.solutionText).toBe('Dev');
    expect((await h.call('GET', `${base}/rows/${rid(1)}`, { as: 'viewer' })).status).toBe(404);
    expect((await get<RegisterSummary>('')).counts.rows).toBe(61);
  });

  it('an upload can be dropped before it is confirmed', async () => {
    await upload(key, await registerWorkbookBytes(), 'again.xlsx');
    expect((await h.call('DELETE', `${base}/import/pending`, { as: 'author' })).status).toBe(200);
    expect((await get<RegisterSummary>('')).pending).toBeNull();
    expect((await h.call('DELETE', `${base}/import/pending`, { as: 'author' })).status).toBe(404);
  });

  it('the audit trail holds ids, counts and column letters, never cell text, the file name or a typed reason', () => {
    const entries = audit();
    expect(entries.map((a) => a.action)).toEqual(expect.arrayContaining(['register.upload', 'register.mapping', 'register.import', 'register.solution', 'register.normalise-solution', 'register.decision-exclude', 'register.decision-move', 'register.decision-include', 'register.replace', 'register.upload-dropped']));
    const text = entries.map((a) => `${a.target ?? ''} ${a.detail ?? ''}`).join('\n');
    const cells = new Set<string>();
    for (const line of REGISTER_ROWS) for (const v of line) if (v.trim().length >= 6) cells.add(v.trim());
    for (const v of ['Dev', 'Config', 'Business Process']) cells.delete(v); // the canonical values a person chooses are not cell text
    for (const v of cells) expect(text.includes(v), `audit holds "${v}"`).toBe(false);
    for (const v of ['requirements-register', 'register-v2', 'Welcome kit moved', 'Development', 'TBD', 'Marisol', 'Okafor']) expect(text).not.toContain(v);
    expect(text).toMatch(/requirement=D/);
  });

  it('an admin removes the register: rows, files and the register flag go', async () => {
    const dir = registerDir(h.ctx.dataDir, pid);
    expect(existsSync(dir)).toBe(true);
    const r = await h.call('DELETE', base, { as: 'admin' });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ hasRegister: false, counts: { rows: 0 }, mode: { register: false } });
    expect(existsSync(dir)).toBe(false);
    const left = tableCounts(h.ctx.db, pid);
    // -1 is a table this server never made (reqreg_flow_key belongs to the Flows route, not mounted here)
    for (const [t, n] of Object.entries(left)) if (t !== 'reqreg_state' && t !== 'audit') expect(Math.max(n, 0), t).toBe(0);
    expect((await h.call('DELETE', base, { as: 'admin' })).status).toBe(404);
  });

  it('hostile rows arrive word for word through the route', async () => {
    const other = makeRegisterProject(h.ctx, 'Hostile register');
    const wb = registerWorkbook({ onlyExtra: true, extra: hostileRows().map((x) => ({ blueprint: '2.2.1 Directory publishing', requirement: x.requirement, solution: 'Dev' })) });
    expect((await upload(other.key, Buffer.from(await wb.xlsx.writeBuffer()))).status).toBe(201);
    expect((await h.call('POST', `/api/projects/${other.key}/register/import/confirm`, { as: 'author' })).status).toBe(200);
    const rows = ((await h.call('GET', `/api/projects/${other.key}/register/rows`, { as: 'viewer' })).json as RowsPage).rows;
    const want = hostileRows().map((x) => x.requirement.replace(/\r\n?/g, '\n').trim());
    expect(rows.map((r) => r.requirement)).toEqual(want);
    expect(rows.find((r) => r.requirement.startsWith('First line'))!.requirement).toBe('First line\nSecond line\nThird line');
    // the documented trimming, end to end: raw kept, stored trimmed, what was removed recorded and filterable
    const padded = rows.find((r) => r.requirement.startsWith('padded text'))!;
    expect(padded).toMatchObject({ requirementRaw: '  padded text with spaces around  ', requirement: 'padded text with spaces around', trimmed: { lineEndings: 0, controlChars: 0, leading: 2, trailing: 2 } });
    const tab = rows.find((r) => r.requirement.startsWith('=1+1 after a tab'))!;
    expect(tab).toMatchObject({ requirementRaw: '\t=1+1 after a tab', trimmed: { leading: 1 } });
    const trimmed = (await h.call('GET', `/api/projects/${other.key}/register/rows?filter=trimmed`, { as: 'viewer' })).json as RowsPage;
    expect(trimmed.rows.map((r) => r.id).sort()).toEqual([padded.id, tab.id].sort());
    expect(trimmed.totals.byFilter.trimmed).toBe(2);
  });
});

describe('after the review', () => {
  it('a register import is refused on a project that has documents or generated items, and nothing is stored (finding 10b)', async () => {
    const withDoc = makeRegisterProject(h.ctx, 'Has a document');
    h.ctx.db.prepare("insert into source_docs (id, project_id, name, doc_type, format, created_at) values ('doc_rv1', ?, 'Notes', 'other', 'txt', 'x')").run(withDoc.pid);
    const withNode = makeRegisterProject(h.ctx, 'Has a generated item');
    h.ctx.db.prepare("insert into nodes (project_id, id, kind, title, data, stage, created_at, updated_at, updated_by) values (?, 'REQ-001', 'requirement', 'A', '{}', 'understand', 'x', 'x', 'u')").run(withNode.pid);
    for (const p of [withDoc, withNode]) {
      const before = tableCounts(h.ctx.db, p.pid);
      const r = await upload(p.key, await registerWorkbookBytes());
      expect(r.status).toBe(409);
      expect(r.json.error.message).toBe('This project already has documents or generated items. A register needs a project of its own: make a new project and import it there.');
      const after = tableCounts(h.ctx.db, p.pid);
      expect(after.audit).toBe(before.audit + 1);
      expect({ ...after, audit: 0 }).toEqual({ ...before, audit: 0 });
      expect(existsSync(registerDir(h.ctx.dataDir, p.pid))).toBe(false);
      expect(registerMode(h.ctx.db, p.pid).register).toBe(false);
    }
    const a = h.ctx.repo.listAudit({ projectId: withDoc.pid, limit: 10 }).find((x: AuditEntry) => x.action === 'register.import-refused')!;
    expect(a.detail).toMatch(/1 source document and 0 generated items\. Nothing was stored\./);
  });

  it('a document that arrives between the upload and Import also stops the import (finding 10b)', async () => {
    const p = makeRegisterProject(h.ctx, 'Document after the upload');
    expect((await upload(p.key, await registerWorkbookBytes())).status).toBe(201);
    h.ctx.db.prepare("insert into source_docs (id, project_id, name, doc_type, format, created_at) values ('doc_rv2', ?, 'Notes', 'other', 'txt', 'x')").run(p.pid);
    const c = await h.call('POST', `/api/projects/${p.key}/register/import/confirm`, { as: 'author' });
    expect(c.status).toBe(409);
    expect(c.json.error.message).toBe('This project already has documents or generated items. A register needs a project of its own: make a new project and import it there.');
    expect(registerMode(h.ctx.db, p.pid).register).toBe(false);
    expect(tableCounts(h.ctx.db, p.pid).reqreg_row).toBe(0);
  });

  it('removing a register switches shared Jira mode off and clears the team label, audited (finding 10c)', async () => {
    const p = makeRegisterProject(h.ctx, 'Shared then removed');
    expect((await upload(p.key, await registerWorkbookBytes())).status).toBe(201);
    expect((await h.call('POST', `/api/projects/${p.key}/register/import/confirm`, { as: 'author' })).status).toBe(200);
    h.ctx.db.prepare("update reqreg_state set team_label = 'team-claims' where project_id = ?").run(p.pid);
    expect(registerMode(h.ctx.db, p.pid)).toEqual({ register: true, sharedJira: true, teamLabel: 'team-claims' });
    const r = await h.call('DELETE', `/api/projects/${p.key}/register`, { as: 'admin' });
    expect(r.status).toBe(200);
    expect(registerMode(h.ctx.db, p.pid)).toEqual({ register: false, sharedJira: false, teamLabel: '' });
    expect(r.json.mode).toMatchObject({ register: false, sharedJira: false, teamLabelIsDefault: true });
    const a = h.ctx.repo.listAudit({ projectId: p.pid, limit: 50 }).find((x: AuditEntry) => x.action === 'register.remove')!;
    expect(a.detail).toMatch(/shared Jira mode switched off and the team label cleared\./);
    expect(a.detail).not.toContain('team-claims');
  });

  it('row ids are not reused when the register is removed and imported again (finding 11)', async () => {
    const p = makeRegisterProject(h.ctx, 'Ids go on');
    const imp = async () => {
      expect((await upload(p.key, await registerWorkbookBytes())).status).toBe(201);
      expect((await h.call('POST', `/api/projects/${p.key}/register/import/confirm`, { as: 'author' })).status).toBe(200);
      return ((await h.call('GET', `/api/projects/${p.key}/register/rows?limit=500`, { as: 'viewer' })).json as RowsPage).rows.map((r) => r.id);
    };
    expect((await imp())[0]).toBe(rid(1));
    expect((await h.call('DELETE', `/api/projects/${p.key}/register`, { as: 'admin' })).status).toBe(200);
    const again = await imp();
    expect(again[0]).toBe(rid(63));
    expect(again).toHaveLength(62);
    expect((await h.call('GET', `/api/projects/${p.key}/register/rows/${rid(1)}`, { as: 'viewer' })).status).toBe(404);
  });

  it('a struck-through requirement may be left out of Jira (finding 2 and 3)', async () => {
    const p = makeRegisterProject(h.ctx, 'Struck requirement');
    const wb = registerWorkbook();
    wb.getWorksheet('Register')!.getCell('D4').font = { strike: true }; // R-0001
    expect((await upload(p.key, Buffer.from(await wb.xlsx.writeBuffer()))).status).toBe(201);
    expect((await h.call('POST', `/api/projects/${p.key}/register/import/confirm`, { as: 'author' })).status).toBe(200);
    const d = (await h.call('GET', `/api/projects/${p.key}/register/rows/${rid(1)}`, { as: 'viewer' })).json as RowDetail;
    expect(d.row.cellFlags.cells?.requirement).toContain('struck');
    const s = (await h.call('GET', `/api/projects/${p.key}/register`, { as: 'viewer' })).json as RegisterSummary;
    const ok = await h.call('POST', `/api/projects/${p.key}/register/rows/decision`, { as: 'author', body: { ids: [rid(1)], action: 'exclude', rev: s.rev } });
    expect(ok.status).toBe(200);
    expect((ok.json as RowWriteResult).summary.counts.excluded).toBe(1);
    // its neighbour is not struck and is refused
    const no = await h.call('POST', `/api/projects/${p.key}/register/rows/decision`, { as: 'author', body: { ids: [rid(2)], action: 'exclude', rev: (ok.json as RowWriteResult).rev } });
    expect(no.status).toBe(400);
  });

  it('a newer copy whose Solution cell changed replaces a Solution set in Forge, and the preview says so (finding 6)', async () => {
    const p = makeRegisterProject(h.ctx, 'Solution in the sheet wins');
    expect((await upload(p.key, await registerWorkbookBytes())).status).toBe(201);
    expect((await h.call('POST', `/api/projects/${p.key}/register/import/confirm`, { as: 'author' })).status).toBe(200);
    const s = (await h.call('GET', `/api/projects/${p.key}/register`, { as: 'viewer' })).json as RegisterSummary;
    // R-0017 is typed "Development"; a person sets Config
    expect((await h.call('POST', `/api/projects/${p.key}/register/rows/solution`, { as: 'author', body: { ids: [rid(17)], solution: 'Config', rev: s.rev } })).status).toBe(200);
    const wb = registerWorkbook();
    wb.getWorksheet('Register')!.getCell('E20').value = 'Dev'; // R-0017's Solution cell in the newer copy
    const up = await upload(p.key, Buffer.from(await wb.xlsx.writeBuffer()), 'v2.xlsx');
    expect(up.json.replacement).toMatchObject({ stay: 62, solutionResets: 1 });
    const c = await h.call('POST', `/api/projects/${p.key}/register/import/confirm`, { as: 'author' });
    expect(c.json.result.solutionResets).toBe(1);
    const row = ((await h.call('GET', `/api/projects/${p.key}/register/rows/${rid(17)}`, { as: 'viewer' })).json as RowDetail).row;
    expect(row).toMatchObject({ solutionRaw: 'Dev', solutionText: 'Dev', solutionSetByRole: null });
  });
});
