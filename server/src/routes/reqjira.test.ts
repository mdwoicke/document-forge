// HTTP tests for routes/reqjira.ts on a throwaway server: every route with every role (401, 403), the profile saved and
// checked, shared Jira mode with its team label (on by an author, off by an admin only), the three refusals of the
// download, the download itself as CSV and Excel, "a GET never writes", an audit trail with no typed text, and the
// 5,000 row budget through the route.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { startHarness, type Harness } from '../decisions/test-fixtures.ts';
import { makeRegisterProject, rid, seedLargeRegister, seedRegister } from '../reqregister/fixture.ts';
import { bumpRev, tableCounts } from '../reqregister/store.ts';
import { registerMode } from '../reqregister/mode.ts';
import { checkRegister, saveAck } from '../reqregister/lint-store.ts';
import { defaultProfile, type RegisterJiraProfile } from '../../../shared/reqregister.ts';
import type { AuditEntry } from '../../../shared/types.ts';
import { refusalsOf } from './reqjira.ts';

let h: Harness; let key: string; let pid: string; let base: string;
const ROLES = ['viewer', 'reviewer', 'author', 'admin'];

const get = async (path: string, as = 'viewer') => (await h.call('GET', `${base}${path}`, { as })).json;
const rev = async () => (await get('')).rev as number;
const audit = (p = pid) => h.ctx.repo.listAudit({ projectId: p, limit: 2000 }).filter((a: AuditEntry) => a.action.startsWith('register.'));
async function download(path: string, as = 'viewer') {
  const res = await fetch(`${h.base}${path}`, { headers: { Origin: h.base, Cookie: h.jars[as] } });
  const buf = Buffer.from(await res.arrayBuffer());
  return { status: res.status, type: res.headers.get('content-type') ?? '', disposition: res.headers.get('content-disposition') ?? '', buf, json: res.headers.get('content-type')?.includes('json') ? JSON.parse(buf.toString('utf8')) : undefined };
}
/** Counts of every register table; the audit table is compared on its own. */
const regCounts = () => { const { audit: _a, ...rest } = tableCounts(h.ctx.db); return rest; };
const auditCount = () => tableCounts(h.ctx.db).audit;

/** The fixes the check asks for, straight into the database (the Check and Rows routes are tested by their builders). */
function fixErrors(p: string) {
  const db = h.ctx.db;
  db.prepare('update reqreg_row set excluded = 1 where project_id = ? and id in (?, ?)').run(p, rid(12), rid(16));
  const mv = db.prepare('update reqreg_row set capability_override = ? where project_id = ? and id = ?');
  mv.run('1.1.1', p, rid(18)); mv.run('1.1', p, rid(19)); mv.run('2.1', p, rid(40)); mv.run('3.3.1', p, rid(62));
  const sol = db.prepare("update reqreg_row set solution_text = ?, solution_set_by_role = 'author' where project_id = ? and id = ?");
  sol.run('Dev', p, rid(17)); sol.run('Business Process', p, rid(27)); sol.run('Dev', p, rid(58));
  bumpRev(db, p);
}
function acknowledge(p: string) {
  const g = checkRegister(h.ctx.db, p).gate;
  saveAck(h.ctx.db, p, g.warningsHash!, g.warnings, 'reviewer', 'u-test', new Date().toISOString());
}

beforeAll(async () => {
  h = await startHarness('reqjira', ['reqregister', 'reqjira']);
  ({ key, pid } = makeRegisterProject(h.ctx, 'Dental register'));
  base = `/api/projects/${key}/register/jira`;
}, 30_000);
afterAll(async () => { await h.close(); });

const writes: [string, string, unknown?][] = [
  ['PUT', '/profile', { profile: {} }], ['DELETE', '/profile'], ['PUT', '/shared', { on: true }],
];
const reads = ['', '/rows', '/export?format=csv', '/export?format=xlsx'];

describe('before any register', () => {
  it('answers with the default profile and no register, writes nothing, and refuses the download in plain words', async () => {
    const before = tableCounts(h.ctx.db);
    const s = await get('');
    expect(s).toMatchObject({ hasRegister: false, profileSaved: false, counts: { stories: 0 }, mode: { sharedJira: false, teamLabel: `team-${key.toLowerCase()}` } });
    expect(s.profile).toEqual(defaultProfile(key, 'Dental register'));
    expect(s.refusals[0].code).toBe('no-register');
    expect(tableCounts(h.ctx.db)).toEqual(before);
    const d = await download(`${base}/export?format=csv`);
    expect(d.status).toBe(409);
    expect(d.json.error.message).toMatch(/no register yet/);
  });
});

describe('who can do what', () => {
  it('signed out gets 401 on every route', async () => {
    for (const r of reads) expect((await h.call('GET', `${base}${r}`)).status, r).toBe(401);
    for (const [m, p, b] of writes) expect((await h.call(m, `${base}${p}`, { body: b })).status, `${m} ${p}`).toBe(401);
  });
  it('viewers and reviewers change nothing', async () => {
    const before = tableCounts(h.ctx.db);
    for (const as of ['viewer', 'reviewer']) for (const [m, p, b] of writes) expect((await h.call(m, `${base}${p}`, { as, body: b })).status, `${as} ${m} ${p}`).toBe(403);
    expect(tableCounts(h.ctx.db)).toEqual(before);
  });
  it('an unknown project is 404', async () => {
    expect((await h.call('GET', '/api/projects/NOPE/register/jira', { as: 'viewer' })).status).toBe(404);
  });
});

describe('with the synthetic register', () => {
  beforeAll(async () => { await seedRegister(h.ctx, pid); }, 60_000);

  it('shows counts per level, the gate, the JQL and why the download is refused; the route refuses with 409', async () => {
    const s = await get('');
    expect(s).toMatchObject({ hasRegister: true, counts: { initiatives: 1, parentEpics: 3, epics: 8, stories: 56 }, gate: { state: 'blocked' }, validation: { ok: true } });
    expect(s.leftOut.descoped).toEqual({ count: 2, ids: [rid(16), rid(18)] });
    expect(s.jql[0].jql).toBe(`project = ${key} AND labels = "team-${key.toLowerCase()}"`);
    expect(s.refusals.map((r: { code: string }) => r.code)).toEqual(['gate-blocked', 'left-out']);
    const lo = s.refusals.find((r: { code: string }) => r.code === 'left-out');
    expect(lo.ids).toEqual([rid(12), rid(16), rid(18), rid(62), rid(40), rid(19)]);
    expect(lo.message).toMatch(/^6 rows of the register would be left out of the file without anyone deciding so \(R-0012, R-0016/);
    expect(lo.message).toMatch(/Register > Check/);
    // the preview is refused the same way, and a refused or served preview is not audited
    const a1 = auditCount();
    const pv = await h.call('GET', `${base}/rows?offset=0&limit=5`, { as: 'viewer' });
    expect(pv.status).toBe(409);
    expect(pv.json.error.message).toMatch(/^The preview appears when the check passes\./);
    expect(pv.json.error.detail.refusals.map((r: { code: string }) => r.code)).toEqual(['gate-blocked', 'left-out']);
    expect(auditCount()).toBe(a1);
    const before = regCounts(); const a0 = auditCount();
    const d = await download(`${base}/export?format=xlsx`, 'reviewer');
    expect(d.status).toBe(409);
    expect(d.json.error.message).toMatch(/Fix them on Register > Check/);
    expect(d.json.error.detail.refusals[0].code).toBe('gate-blocked');
    expect(regCounts()).toEqual(before);
    expect(auditCount()).toBe(a0 + 1); // the refusal is audited
  });

  it('refuses while the warnings are not acknowledged, then downloads CSV and Excel for any role', async () => {
    fixErrors(pid);
    expect((await get('')).gate.state).toBe('needs-acknowledging');
    const d = await download(`${base}/export?format=csv`);
    expect(d.status).toBe(409);
    expect(d.json.error.detail.refusals[0].code).toBe('gate-unacknowledged');
    acknowledge(pid);
    const s = await get('');
    expect(s.gate.state).toBe('passes-with-warnings');
    expect(s.refusals).toEqual([]);
    for (const as of ROLES) {
      const before = regCounts(); const a0 = auditCount();
      const csv = await download(`${base}/export?format=csv`, as);
      expect(csv.status, as).toBe(200);
      expect(csv.type).toMatch(/text\/csv/);
      expect(csv.disposition).toContain(`${key.toLowerCase()}-register-jira.csv`);
      expect(csv.buf.toString('utf8').startsWith('\uFEFF"Issue ID","Issue Type","Summary","Description","Parent","Labels"')).toBe(true);
      expect(regCounts()).toEqual(before);
      expect(auditCount()).toBe(a0 + 1);
    }
    const x = await download(`${base}/export?format=xlsx`, 'viewer');
    expect(x.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.buf as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Issues', 'Import guide', 'Ready JQL', 'Hierarchy check', 'Register text']);
    expect((await h.call('GET', `${base}/export?format=pdf`, { as: 'viewer' })).status).toBe(400);
  });

  it('pages the preview of the exact file rows', async () => {
    const all = await get('');
    const p1 = await get('/rows?offset=0&limit=5');
    expect(p1).toMatchObject({ total: all.issues, offset: 0, limit: 5 });
    expect(p1.rows).toHaveLength(5);
    expect(p1.kinds).toEqual(['initiative', 'parent-epic', 'epic', 'story', 'subtask']);
    expect(p1.headers.slice(0, 5)).toEqual(['Issue ID', 'Issue Type', 'Summary', 'Description', 'Parent']);
    expect((await get('/rows?limit=100000')).limit).toBe(200);
    const last = await get(`/rows?offset=${all.issues - 2}&limit=10`);
    expect(last.rows).toHaveLength(2);
  });

  it('saves a checked profile; refuses a bad one with its problems; resets to the default', async () => {
    const s = await get('');
    const bad = { ...s.profile, projectKey: 'not a key', subtasks: { ...s.profile.subtasks, dev: Array(9).fill('Step') }, extraLabels: ['has space'] };
    const r1 = await h.call('PUT', `${base}/profile`, { as: 'author', body: { profile: bad } });
    expect(r1.status).toBe(400);
    expect(r1.json.error.detail.problems.join(' ')).toMatch(/project key/);
    expect(r1.json.error.detail.problems.join(' ')).toMatch(/at most 8 names/);
    expect(r1.json.error.detail.problems.join(' ')).toMatch(/no spaces/);
    const clash = { ...s.profile, epicType: 'Story' };
    expect((await h.call('PUT', `${base}/profile`, { as: 'author', body: { profile: clash } })).json.error.message).toMatch(/used for two levels/);
    expect((await h.call('PUT', `${base}/profile`, { as: 'author', body: { profile: s.profile, rev: 0 } })).status).toBe(409);
    const good: RegisterJiraProfile = { ...s.profile, initiative: { ...s.profile.initiative, name: 'Zanzibar Rollout Programme' }, parentEpic: { mode: 'label', type: 'Parent Epic' }, subtasks: { ...s.profile.subtasks, dev: ['Quokka build', 'QA'] } };
    const r2 = await h.call('PUT', `${base}/profile`, { as: 'author', body: { profile: good, rev: await rev() } });
    expect(r2.status).toBe(200);
    expect(r2.json).toMatchObject({ profileSaved: true, profileUpdatedByRole: 'author', counts: { parentEpics: 0 }, labelCounts: { parentEpic: 3 } });
    expect(r2.json.profile.subtasks.dev).toEqual(['Quokka build', 'QA']);
    // the gate stays open: a profile change does not touch the warnings
    expect(r2.json.gate.state).toBe('passes-with-warnings');
    const reset = await h.call('DELETE', `${base}/profile`, { as: 'admin' });
    expect(reset.json).toMatchObject({ profileSaved: false, counts: { parentEpics: 3 } });
    expect((await h.call('DELETE', `${base}/profile`, { as: 'admin' })).status).toBe(404);
  });

  it('refuses a file that creates synced types until the person says they know', async () => {
    const s = await get('');
    await h.call('PUT', `${base}/profile`, { as: 'author', body: { profile: { ...s.profile, syncedTypes: ['Epic'] } } });
    const st = await get('');
    expect(st.syncedHits).toEqual([{ type: 'Epic', count: 8 }]);
    expect(st.refusals.map((r: { code: string }) => r.code)).toEqual(['synced']);
    const d = await download(`${base}/export?format=csv`);
    expect(d.status).toBe(409);
    expect(d.json.error.message).toMatch(/I know these 8 issues will sync/);
    expect((await download(`${base}/export?format=csv&syncedOk=1`)).status).toBe(200);
    await h.call('DELETE', `${base}/profile`, { as: 'author' });
  });

  it('shared Jira mode: on by an author with a valid team label, off by an admin only', async () => {
    const r0 = await h.call('PUT', `${base}/shared`, { as: 'author', body: { on: true, teamLabel: 'has space' } });
    expect(r0.status).toBe(400);
    // a blank team label is refused by the label rule itself (the separate "team label is required" branch was dead)
    const blank = await h.call('PUT', `${base}/shared`, { as: 'author', body: { on: true, teamLabel: '  ' } });
    expect(blank.status).toBe(400);
    expect(blank.json.error.message).toMatch(/^The team label is a Jira label: no spaces/);
    expect((await h.call('PUT', `${base}/shared`, { as: 'author', body: { on: true, teamLabel: '' } })).status).toBe(400);
    const r1 = await h.call('PUT', `${base}/shared`, { as: 'author', body: { on: true, teamLabel: 'team-walrus-delta' } });
    expect(r1.status).toBe(200);
    expect(r1.json.mode).toMatchObject({ sharedJira: true, teamLabel: 'team-walrus-delta', teamLabelIsDefault: false });
    const p = await get('/rows?limit=200');
    const labelCols = p.headers.map((x: string, i: number) => (x === 'Labels' ? i : -1)).filter((i: number) => i >= 0);
    for (const row of p.rows) expect(labelCols.map((i: number) => row[i])).toContain('team-walrus-delta');
    expect((await get('')).jql[0].jql).toBe(`project = ${key} AND labels = "team-walrus-delta"`);
    const off = await h.call('PUT', `${base}/shared`, { as: 'author', body: { on: false } });
    expect(off.status).toBe(403);
    expect(off.json.error.message).toMatch(/Only an admin can switch shared Jira mode off/);
    expect(registerMode(h.ctx.db, pid).sharedJira).toBe(true);
    const offA = await h.call('PUT', `${base}/shared`, { as: 'admin', body: { on: false } });
    expect(offA.json.mode.sharedJira).toBe(false);
    expect((await h.call('PUT', `${base}/shared`, { as: 'author', body: { on: true } })).json.mode).toMatchObject({ sharedJira: true, teamLabel: 'team-walrus-delta' });
  });

  it('reports the rows written in a no-format block, and refuses a Description over 32,767 characters as CSV and Excel', async () => {
    const db = h.ctx.db;
    const up = db.prepare('update reqreg_row set requirement = ? where project_id = ? and id = ?');
    const old5 = (db.prepare('select requirement from reqreg_row where project_id = ? and id = ?').get(pid, rid(5)) as { requirement: string }).requirement;
    const old6 = (db.prepare('select requirement from reqreg_row where project_id = ? and id = ?').get(pid, rid(6)) as { requirement: string }).requirement;
    up.run('Save to C:\\exports\\daily as typed', pid, rid(6));
    up.run('(x)'.repeat(6700), pid, rid(5));
    bumpRev(db, pid);
    let s = await get('');
    if (s.gate.state === 'needs-acknowledging') { acknowledge(pid); s = await get(''); }
    expect(s.verbatim.noformat).toEqual({ count: 1, ids: [rid(6)] });
    expect(s.verbatim.mayDiffer).toEqual({ count: 0, ids: [] });
    expect(s.leftOut.excluded).toEqual({ count: 2, ids: [rid(12), rid(16)] });
    expect(s.refusals.map((r: { code: string }) => r.code)).toContain('too-long');
    for (const f of ['csv', 'xlsx']) {
      const d = await download(`${base}/export?format=${f}`);
      expect(d.status, f).toBe(409);
      expect(d.json.error.detail.refusals.map((r: { code: string }) => r.code)).toContain('too-long');
    }
    up.run(old5, pid, rid(5));
    bumpRev(db, pid);
    s = await get('');
    if (s.gate.state === 'needs-acknowledging') { acknowledge(pid); s = await get(''); }
    expect(s.refusals).toEqual([]);
    const csv = await download(`${base}/export?format=csv`);
    expect(csv.status).toBe(200);
    expect(csv.buf.toString('utf8')).toContain('h3. Requirement\n{noformat}\nSave to C:\\exports\\daily as typed\n{noformat}');
    const x = await download(`${base}/export?format=xlsx`);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.buf as unknown as ArrayBuffer);
    const hc: string[] = []; wb.getWorksheet('Hierarchy check')!.eachRow((r) => hc.push(r.values ? (r.values as unknown[]).slice(1).map(String).join(' | ') : ''));
    expect(hc.join('\n')).toContain("2 rows left out by a person's decision | 2 | R-0012, R-0016");
    expect(hc.join('\n')).toContain(`Stories written in a no-format block | 1 | ${rid(6)}`);
    expect(hc.join('\n')).toMatch(/written in a no-format block: Jira shows it word for word/);
    up.run(old6, pid, rid(6));
    bumpRev(db, pid);
    if ((await get('')).gate.state === 'needs-acknowledging') acknowledge(pid);
  });

  it('a GET never writes', async () => {
    for (const as of ROLES) {
      for (const path of ['', '/rows', '/rows?offset=10&limit=3']) {
        const before = tableCounts(h.ctx.db);
        await h.call('GET', `${base}${path}`, { as });
        expect(tableCounts(h.ctx.db), `${as} GET ${path}`).toEqual(before);
      }
    }
  });

  it('the audit trail holds counts, lengths and modes, never a typed name, label or cell text', () => {
    const entries = audit();
    expect(entries.map((a) => a.action)).toEqual(expect.arrayContaining(['register.jira-export', 'register.jira-export-refused', 'register.jira-profile', 'register.jira-profile-reset', 'register.shared-on', 'register.shared-off']));
    const text = entries.map((a) => `${a.target ?? ''} ${a.detail ?? ''}`).join('\n');
    for (const v of ['Zanzibar', 'Quokka', 'walrus', 'has space', 'The system shall']) expect(text).not.toContain(v);
    const exp = entries.find((a) => a.action === 'register.jira-export')!;
    expect(exp.detail).toMatch(/1 initiative, 3 parent epics, 8 epics, 0 feature anchors, 60 stories, \d+ sub-tasks/);
  });
});

describe('the refusals in words', () => {
  it('names the hierarchy problem when validateRows finds one', () => {
    const r = refusalsOf({
      hasRegister: true, gate: { state: 'passes', errors: 0, warnings: 0, dismissed: 0 }, syncedOk: false,
      validation: { ok: false, rows: 2, warnings: [], errors: [{ row: 3, issueId: '2', code: 'parent-wrong-level', message: 'Row 3: the Story 2 has the Story 1 as its parent.' }] },
      plan: { nodes: [{ kind: 'story' }], syncedHits: [], leftOut: {} } as never,
    });
    expect(r).toEqual([{ code: 'validation', message: expect.stringMatching(/finds 1 problem \(first: Row 3/) }]);
  });
  const pass = { state: 'passes', errors: 0, warnings: 0, dismissed: 0 } as const;
  const ok = { ok: true, rows: 1, warnings: [], errors: [] };
  it('refuses a row the file would leave out while the gate passes, naming it (finding 3)', () => {
    const r = refusalsOf({ hasRegister: true, gate: pass, syncedOk: false, validation: ok, plan: { nodes: [{ kind: 'story' }], syncedHits: [], leftOut: { excluded: ['R-0001'], 'no-epic': ['R-0007'], blank: [] } } as never });
    expect(r.map((x) => x.code)).toEqual(['left-out']);
    expect(r[0].ids).toEqual(['R-0007']);
    expect(r[0].message).toMatch(/^1 row of the register would be left out of the file without anyone deciding so \(R-0007\)/);
  });
  it('caps the Excel file at 20,000 issues and keeps the CSV allowed (finding 7)', () => {
    const plan = { nodes: Array.from({ length: 20_001 }, () => ({ kind: 'story' })), syncedHits: [], leftOut: {} } as never;
    const x = refusalsOf({ hasRegister: true, gate: pass, syncedOk: false, validation: ok, plan, use: 'xlsx' });
    expect(x).toEqual([{ code: 'excel-too-big', message: 'This register makes 20,001 issues. The Excel file is made for up to 20,000; download the CSV instead.' }]);
    expect(refusalsOf({ hasRegister: true, gate: pass, syncedOk: false, validation: ok, plan, use: 'csv' })).toEqual([]);
    expect(refusalsOf({ hasRegister: true, gate: pass, syncedOk: false, validation: ok, plan, use: 'preview' })).toEqual([]);
    const at = { nodes: Array.from({ length: 20_000 }, () => ({ kind: 'story' })), syncedHits: [], leftOut: {} } as never;
    expect(refusalsOf({ hasRegister: true, gate: pass, syncedOk: false, validation: ok, plan: at, use: 'xlsx' })).toEqual([]);
  });
  it('refuses a Description over 32,767 characters, naming the issue (finding 5)', () => {
    const r = refusalsOf({ hasRegister: true, gate: pass, syncedOk: false, validation: ok, plan: { nodes: [{ kind: 'story' }], syncedHits: [], leftOut: {} } as never, tooLong: [{ issueId: '12', rowId: 'R-0005', length: 40_123 }] });
    expect(r.map((x) => x.code)).toEqual(['too-long']);
    expect(r[0].message).toMatch(/1 Description would be longer than 32,767 characters, the most one Excel cell or Jira field holds: issue 12 \(R-0005\)/);
  });
});

describe('the 5,000 row budget through the route', () => {
  // Integration fix: measured alone GET 0.14 s, rows page 0.13 s, CSV 0.3 s, Excel 3.6 s. The Excel limit goes from 10 s to
  // 25 s (about 7 times the measured time) so a loaded machine does not fail it; the others keep theirs.
  it('reads the tab fast and downloads CSV in under 10 seconds and Excel in under 25 seconds (measured 0.3 s and 3.6 s alone)', async () => {
    const big = makeRegisterProject(h.ctx, 'Large register');
    await seedLargeRegister(h.ctx, big.pid, 5000);
    const b = `/api/projects/${big.key}/register/jira`;
    let t = performance.now();
    const first = (await h.call('GET', b, { as: 'viewer' })).json;
    const tFirst = performance.now() - t;
    expect(first.counts.stories).toBe(5000);
    if (first.gate.state === 'needs-acknowledging') acknowledge(big.pid);
    t = performance.now();
    const s = (await h.call('GET', b, { as: 'viewer' })).json;
    const tGet = performance.now() - t;
    expect(s.refusals).toEqual([]);
    t = performance.now();
    const page = (await h.call('GET', `${b}/rows?offset=4000&limit=50`, { as: 'viewer' })).json;
    const tRows = performance.now() - t;
    expect(page.rows).toHaveLength(50);
    t = performance.now();
    const csv = await download(`${b}/export?format=csv`);
    const tCsv = performance.now() - t;
    t = performance.now();
    // while the Excel file is made, a small read of another kind is timed: the export yields between sheets and chunks
    let done = false;
    const xlsxP = download(`${b}/export?format=xlsx`).finally(() => { done = true; });
    const waits: number[] = [];
    await new Promise((r) => setTimeout(r, 50));
    while (!done) { const t1 = performance.now(); await h.call('GET', '/api/projects', { as: 'viewer' }); waits.push(performance.now() - t1); }
    const xlsx = await xlsxP;
    const tX = performance.now() - t;
    console.log(`[budget route] during the 5,000 row Excel export: ${waits.length} other reads, slowest ${Math.round(Math.max(0, ...waits))} ms, median ${Math.round([...waits].sort((x, y) => x - y)[Math.floor(waits.length / 2)] ?? 0)} ms`);
    expect(csv.status).toBe(200);
    expect(xlsx.status).toBe(200);
    console.log(`[budget route] 5,000 rows: first GET (with the check) ${Math.round(tFirst)} ms, GET ${Math.round(tGet)} ms, rows page ${Math.round(tRows)} ms, CSV ${Math.round(tCsv)} ms, Excel ${Math.round(tX)} ms`);
    expect(tGet).toBeLessThan(2000);
    expect(tRows).toBeLessThan(2000);
    expect(tCsv).toBeLessThan(10_000);
    expect(tX).toBeLessThan(25_000);
  }, 120_000);
});
