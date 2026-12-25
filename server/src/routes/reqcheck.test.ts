// HTTP tests for routes/reqcheck.ts on a throwaway server: every route with every role (401, 403), the check of the
// synthetic register, the fixes through the existing row routes, dismiss and put back, the acknowledgement and its 409,
// the Excel download, "a GET never writes", and audit entries with no cell text and no reason's words.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { startHarness, type Harness } from '../decisions/test-fixtures.ts';
import { SYNTHETIC_FIXED_COPY, SYNTHETIC_MOVES, makeRegisterProject, registerWorkbookBytes, rid, seedLargeRegister, seedRegister } from '../reqregister/fixture.ts';
import { tableCounts } from '../reqregister/store.ts';
import type { CheckReport, CheckWriteResult } from '../../../shared/reqregister-lint.ts';
import type { AuditEntry } from '../../../shared/types.ts';

let h: Harness; let key: string; let pid: string; let base: string; let emptyKey: string;
const REASON = 'Both rows are needed by the claims team in Halvorsen county';

const report = async (as = 'viewer') => (await h.call('GET', `${base}/check`, { as })).json as CheckReport;
const audit = () => h.ctx.repo.listAudit({ projectId: pid, limit: 1000 }).filter((a: AuditEntry) => a.action.startsWith('register.'));
async function download(path: string, as?: string): Promise<{ status: number; buf: Buffer; type: string | null }> {
  const res = await fetch(`${h.base}${path}`, { headers: { Origin: h.base, ...(as ? { Cookie: h.jars[as] } : {}) } });
  return { status: res.status, buf: Buffer.from(await res.arrayBuffer()), type: res.headers.get('content-type') };
}

beforeAll(async () => {
  h = await startHarness('reqcheck', ['reqregister', 'reqcheck']);
  ({ key, pid } = makeRegisterProject(h.ctx, 'Dental register'));
  base = `/api/projects/${key}/register`;
  await seedRegister(h.ctx, pid);
  emptyKey = makeRegisterProject(h.ctx, 'No register').key;
}, 30_000);
afterAll(async () => { await h.close(); });

describe('who can do what', () => {
  const writes: [string, unknown, string[]][] = [
    ['/check/dismiss', { key: 'near-duplicate:x', reason: 'r' }, ['viewer', 'reviewer']],
    ['/check/restore', { key: 'near-duplicate:x' }, ['viewer', 'reviewer']],
    ['/check/acknowledge', { warningsHash: '0'.repeat(64) }, ['viewer']],
  ];
  it('signed out gets 401 on every route', async () => {
    expect((await h.call('GET', `${base}/check`)).status).toBe(401);
    expect((await download(`${base}/check/export.xlsx`)).status).toBe(401);
    for (const [p, b] of writes) expect((await h.call('POST', `${base}${p}`, { body: b })).status).toBe(401);
  });
  it('roles without the right get 403 and nothing changes', async () => {
    const before = tableCounts(h.ctx.db);
    for (const [p, b, roles] of writes) for (const as of roles) expect((await h.call('POST', `${base}${p}`, { as, body: b })).status, `${as} ${p}`).toBe(403);
    expect(tableCounts(h.ctx.db)).toEqual(before);
  });
  it('every role reads the check and downloads it', async () => {
    for (const as of ['viewer', 'reviewer', 'author', 'admin']) {
      expect((await h.call('GET', `${base}/check`, { as })).status).toBe(200);
      expect((await download(`${base}/check/export.xlsx`, as)).status).toBe(200);
    }
  });
});

describe('reading the check', () => {
  it('a GET never writes', async () => {
    const before = tableCounts(h.ctx.db);
    await report();
    await report('admin');
    expect(tableCounts(h.ctx.db)).toEqual(before);
  });
  it('a project with no register reads as empty and writes nothing', async () => {
    const before = tableCounts(h.ctx.db);
    const r = (await h.call('GET', `/api/projects/${emptyKey}/register/check`, { as: 'viewer' })).json as CheckReport;
    expect(r).toMatchObject({ hasRegister: false, open: [], dismissed: [] });
    expect(tableCounts(h.ctx.db)).toEqual(before);
    expect((await download(`/api/projects/${emptyKey}/register/check/export.xlsx`, 'viewer')).status).toBe(404);
  });
  it('shows the planted errors, the rows they name and where a row can move', async () => {
    const r = await report();
    expect(r).toMatchObject({ hasRegister: true, gate: { state: 'blocked', errors: 9 }, counts: { checked: 62, excluded: 0, errors: 9 } });
    expect(r.open[0].severity).toBe('error');
    expect(r.rows['R-0038']).toMatchObject({ sheet: 'Register', capability: '2.3.2' });
    expect(r.moveTargets.some((t) => t.number === '1.2.2' || t.number.startsWith('1.3'))).toBe(false);
    expect(r.moveTargets.every((t) => t.number.includes('.'))).toBe(true);
    expect(JSON.stringify(r)).not.toMatch(/u-fixture|"userId"|displayName/);
  });
});

describe('fixing, dismissing and acknowledging', () => {
  it('fixes go through the existing row routes and the check follows', async () => {
    let r = await report('author');
    const norm = await h.call('POST', `${base}/rows/normalise-solution`, { as: 'author', body: { rev: r.rev } });
    expect(norm.json.count).toBe(8);
    r = await report();
    expect(r.open.some((f) => f.rule === 'solution-spelling')).toBe(false);
    // Clear every remaining error the legitimate way: set the unknown Solution values, leave the two rows under a descoped
    // capability out of Jira, move the rows with no epic, and upload a newer copy with R-0012's requirement typed in.
    for (const f of r.open.filter((x) => x.rule === 'solution-unknown')) {
      r = await report();
      expect((await h.call('POST', `${base}/rows/solution`, { as: 'author', body: { fromText: f.fix!.kind === 'set-solution' ? f.fix!.fromText : '', solution: 'Dev', rev: r.rev } })).status).toBe(200);
    }
    r = await report();
    const errRows = [...new Set(r.open.filter((f) => f.severity === 'error').flatMap((f) => f.rowIds))];
    expect(errRows.sort()).toEqual(['R-0012', 'R-0016', 'R-0018', 'R-0019', 'R-0040', 'R-0062']);
    // leaving every error row out is refused: only rows under a descoped capability (or struck through) may be left out
    const all = await h.call('POST', `${base}/rows/decision`, { as: 'author', body: { ids: errRows, action: 'exclude', rev: r.rev } });
    expect(all.status).toBe(400);
    expect(all.json.error.message).toMatch(/R-0012, R-0019, R-0040, R-0062 are not under a descoped capability/);
    expect((await h.call('POST', `${base}/rows/decision`, { as: 'author', body: { ids: [rid(16), rid(18)], action: 'exclude', rev: r.rev } })).status).toBe(200);
    r = await report();
    expect((await h.call('POST', `${base}/rows/decision`, { as: 'author', body: { ids: SYNTHETIC_MOVES.ids, action: 'move', capability: SYNTHETIC_MOVES.to, rev: r.rev } })).status).toBe(200);
    r = await report();
    expect(r.open.filter((f) => f.severity === 'error').flatMap((f) => f.rowIds)).toEqual([rid(12)]);
    const fd = new FormData();
    fd.append('file', new Blob([new Uint8Array(await registerWorkbookBytes(SYNTHETIC_FIXED_COPY))]), 'register-v2.xlsx');
    expect((await fetch(`${h.base}${base}/import`, { method: 'POST', body: fd, headers: { Origin: h.base, Cookie: h.jars.author } })).status).toBe(201);
    expect((await h.call('POST', `${base}/import/confirm`, { as: 'author' })).status).toBe(200);
    r = await report();
    expect(r.gate).toMatchObject({ state: 'needs-acknowledging', errors: 0 });
    expect(r.counts.excluded).toBe(2);
  });

  it('dismiss needs a reason and a dismissible finding; dismiss and put back are audited without the words', async () => {
    let r = await report('author');
    const dup = r.open.find((f) => f.rule === 'near-duplicate')!;
    const blank = r.open.find((f) => f.rule === 'new-for-new-blank')!;
    expect((await h.call('POST', `${base}/check/dismiss`, { as: 'author', body: { key: dup.key, reason: '  ' } })).status).toBe(400);
    expect((await h.call('POST', `${base}/check/dismiss`, { as: 'author', body: { key: dup.key, reason: 'x'.repeat(501) } })).status).toBe(400);
    expect((await h.call('POST', `${base}/check/dismiss`, { as: 'author', body: { key: blank.key, reason: 'no' } })).status).toBe(400);
    expect((await h.call('POST', `${base}/check/dismiss`, { as: 'author', body: { key: 'near-duplicate:gone', reason: 'no' } })).status).toBe(409);
    const d = await h.call('POST', `${base}/check/dismiss`, { as: 'author', body: { key: dup.key, reason: REASON } });
    expect(d.status).toBe(200);
    const out = d.json as CheckWriteResult;
    expect(out.report.dismissed).toHaveLength(1);
    expect(out.report.dismissed[0].dismissal).toMatchObject({ byRole: 'author', reason: REASON });
    expect(out.report.gate.dismissed).toBe(1);
    expect(out.report.gate.warnings).toBe(r.gate.warnings - 1);
    const back = await h.call('POST', `${base}/check/restore`, { as: 'admin', body: { key: dup.key } });
    expect(back.status).toBe(200);
    expect((back.json as CheckWriteResult).report.gate.warnings).toBe(r.gate.warnings);
    expect((await h.call('POST', `${base}/check/restore`, { as: 'admin', body: { key: dup.key } })).status).toBe(404);
    // Dismiss again for the next steps.
    expect((await h.call('POST', `${base}/check/dismiss`, { as: 'author', body: { key: dup.key, reason: REASON } })).status).toBe(200);
    r = await report();
    expect(r.dismissed).toHaveLength(1);
  });

  it('a reviewer acknowledges with the hash seen; a stale hash is 409; any change to the warnings voids it', async () => {
    const r = await report('reviewer');
    expect((await h.call('POST', `${base}/check/acknowledge`, { as: 'reviewer', body: { warningsHash: 'a'.repeat(64) } })).status).toBe(409);
    const ok = await h.call('POST', `${base}/check/acknowledge`, { as: 'reviewer', body: { warningsHash: r.gate.warningsHash } });
    expect(ok.status).toBe(200);
    const after = (ok.json as CheckWriteResult).report;
    expect(after.gate).toMatchObject({ state: 'passes-with-warnings', warnings: r.gate.warnings, acknowledged: { byRole: 'reviewer' } });
    // Change something: put the dismissed near-duplicate back, so the open warnings change.
    const dup = after.dismissed[0];
    await h.call('POST', `${base}/check/restore`, { as: 'author', body: { key: dup.key } });
    const voided = await report();
    expect(voided.gate.state).toBe('needs-acknowledging');
    expect((await h.call('POST', `${base}/check/acknowledge`, { as: 'author', body: { warningsHash: r.gate.warningsHash } })).status).toBe(409);
  });

  it('acknowledging while errors remain is refused', async () => {
    const other = makeRegisterProject(h.ctx, 'Second register');
    await seedRegister(h.ctx, other.pid);
    const r = (await h.call('GET', `/api/projects/${other.key}/register/check`, { as: 'reviewer' })).json as CheckReport;
    const res = await h.call('POST', `/api/projects/${other.key}/register/check/acknowledge`, { as: 'reviewer', body: { warningsHash: r.gate.warningsHash } });
    expect(res.status).toBe(409);
    expect(res.json.error.message).toMatch(/Fix the 9 errors first/);
  });

  it('audit entries hold ids and counts, never cell text, a reason or a name', () => {
    const entries = audit().filter((a) => a.action.startsWith('register.check'));
    expect(entries.map((a) => a.action)).toEqual(expect.arrayContaining(['register.check-dismiss', 'register.check-restore', 'register.check-acknowledge', 'register.check-export']));
    const all = JSON.stringify(entries.map((a) => [a.action, a.target, a.detail]));
    expect(all).not.toMatch(/Halvorsen|claims team|Marisol|Okafor|eligibility start/);
    expect(entries.find((a) => a.action === 'register.check-dismiss')!.detail).toMatch(/reason of 59 characters/);
  });
});

describe('the Excel download', () => {
  it('is an xlsx with the findings, audited, and changes nothing else', async () => {
    const before = tableCounts(h.ctx.db);
    const d = await download(`${base}/check/export.xlsx`, 'viewer');
    expect(d.status).toBe(200);
    expect(d.type).toMatch(/spreadsheetml/);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(d.buf as unknown as ArrayBuffer);
    expect(wb.getWorksheet('Findings')!.rowCount).toBeGreaterThan(10);
    const after = tableCounts(h.ctx.db);
    expect(after.audit).toBe(before.audit + 1);
    expect({ ...after, audit: 0 }).toEqual({ ...before, audit: 0 });
  });
});

describe('5,000 rows', () => {
  // Integration fix: measured about 1.1 s alone; the limit goes from 5 s to 15 s so a loaded machine does not fail it.
  // That the check does not compare every pair of rows is proven in lint-store.test.ts (against that cost, same machine).
  it('GET /check answers within 15 s (measured about 1.1 s alone) with every finding and the rows it names', async () => {
    const big = makeRegisterProject(h.ctx, 'Large register');
    await seedLargeRegister(h.ctx, big.pid, 5000);
    const t0 = performance.now();
    const res = await fetch(`${h.base}/api/projects/${big.key}/register/check`, { headers: { Origin: h.base, Cookie: h.jars.viewer } });
    const text = await res.text();
    const ms = performance.now() - t0;
    console.log(`[budget] GET /check on 5,000 rows: ${Math.round(ms)} ms, ${(text.length / 1024 / 1024).toFixed(2)} MB`);
    expect(res.status).toBe(200);
    expect(ms).toBeLessThan(15_000);
    const r = JSON.parse(text) as CheckReport;
    expect(r.counts.checked).toBe(5000);
  }, 60_000);
});
