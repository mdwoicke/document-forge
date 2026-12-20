// The Objectives report over HTTP, on the invented "Juniper Row Lockers" project: what counts and what never does, the
// figures with every way to have no data, decisions by role, a new BRD version, the Jira read (a stubbed fetch) and
// the export.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import type { Figure, FigureKey, Objective, ObjectivesReport } from '../../../shared/objectives.ts';
import { leaks, NAMES, startHarness, type Harness } from '../decisions/test-fixtures.ts';
import { addRealRun, addReferenceRun, addRequirement, addSampleRun, addSourceDoc, allTests, linkJira, retire, seedLinksProject, type SeededProject } from '../tracelinks/fixture.ts';
import { loadGraph } from '../docs/graph.ts';
import { objectiveReportModel } from '../objectives/export.ts';
import { ensureResultTables, insertRun } from '../results/store.ts';
import { objectivesJira } from './objectives.ts';

let h: Harness;
let fx: SeededProject;
const url = (path = '') => `/api/projects/${fx.key}/objectives${path}`;
const get = async (): Promise<ObjectivesReport> => (await h.call('GET', url(), { as: 'viewer' })).json;
const post = (path: string, body: unknown, as = 'author') => h.call('POST', url(path), { as, body });
const obj = (r: ObjectivesReport, key = 'OBJ-1'): Objective => r.objectives.find((o) => o.key === key)!;
const fig = (o: Objective, key: FigureKey): Figure => o.figures!.find((f) => f.key === key)!;
const confirm = (key = 'OBJ-1') => post(`/${key}/decide`, { action: 'confirm' });
const link = (reqId: string, action: string, key = 'OBJ-1', extra = {}) => post(`/${key}/links`, { reqId, action, ...extra }, 'reviewer');

const model = (r: ObjectivesReport) => objectiveReportModel(r, loadGraph(h.ctx, fx.pid));
const words = (r: ObjectivesReport) => JSON.stringify(model(r).blocks);

const file = async (format: string) => {
  const res = await fetch(h.base + url(`/export?format=${format}`), { headers: { Origin: h.base, Cookie: h.jars.viewer } });
  return { status: res.status, name: res.headers.get('content-disposition') ?? '', bytes: Buffer.from(await res.arrayBuffer()) };
};

beforeEach(async () => { h = await startHarness('objectives', ['objectives']); fx = seedLinksProject(h.ctx); });
afterEach(async () => { for (const k of Object.keys(objectivesJira)) delete (objectivesJira as Record<string, unknown>)[k]; await h.close(); });

describe('what counts', () => {
  it('finds the objectives in their own words, and counts nothing before a person confirms', async () => {
    const r = await get();
    expect(r.objectives.map((o) => [o.key, o.state])).toEqual([['OBJ-1', 'suggested'], ['OBJ-2', 'suggested'], ['OBJ-3', 'suggested']]);
    expect(obj(r)).toMatchObject({ text: 'Let residents collect parcels from a locker without staff', measure: '90% of parcels collected without staff', requirements: 0, noFigures: 'Confirm this is an objective to see its figures.' });
    expect(r.objectives.every((o) => !o.figures && !o.open.length)).toBe(true);
    // REQ-004 is a Won't have and REQ-009 is retired: 9 in scope, none of them tied, the stated link included
    expect(r.totals).toMatchObject({ found: 3, confirmed: 0, requirements: 9, tied: 0, untied: 9, outOfScope: 1 });
    expect(r.untied.find((u) => u.id === 'REQ-001')!.waitingOn).toEqual(['OBJ-1']);
  });

  it('counts the stated link of a confirmed objective, and no suggestion until a person confirms it', async () => {
    const r = (await confirm()).json as ObjectivesReport;
    const o = obj(r);
    expect(o.links.find((l) => l.reqId === 'REQ-001')).toMatchObject({ state: 'stated', counts: true, why: 'Stated in the source: Juniper Row BRD.docx names OBJ-1 beside this requirement.' });
    const suggested = o.links.filter((l) => l.state === 'suggested');
    expect(suggested.length).toBeGreaterThan(0);
    expect(suggested.every((l) => !l.counts && l.shared.length > 0)).toBe(true);
    expect(o.requirements).toBe(1);
    expect(fig(o, 'backlog')).toMatchObject({ total: 1, yes: ['REQ-001'] });
    expect(r.totals).toMatchObject({ confirmed: 1, tied: 1, untied: 8 });

    const id = suggested[0].reqId;
    const after = (await link(id, 'confirm')).json as ObjectivesReport;
    expect(obj(after).requirements).toBe(2);
    expect(after.totals).toMatchObject({ tied: 2, untied: 7 });
    expect(obj(after).links.find((l) => l.reqId === id)!.decided).toMatchObject({ role: 'reviewer' });
  });

  it('shows a requirement tied to no objective, with its group, and leaves out Won\'t haves and removed ones', async () => {
    const r = (await confirm()).json as ObjectivesReport;
    const ids = r.untied.map((u) => u.id);
    expect(ids).toContain('REQ-006');
    expect(ids).not.toContain('REQ-004');
    expect(ids).not.toContain('REQ-009');
    expect(r.untied.find((u) => u.id === 'REQ-007')!.group).toBe('assumption');
    expect(r.untied.find((u) => u.id === 'REQ-008')!.group).toBe('third-party');
  });

  it('says so when a confirmed objective has no requirements', async () => {
    const r = (await post('', { text: 'Open one new site every quarter' })).json as ObjectivesReport;
    const o = r.objectives.at(-1)!;
    expect(o).toMatchObject({ origin: 'person', state: 'confirmed', requirements: 0 });
    expect(o.figures).toBeUndefined();
    expect(o.noFigures).toMatch(/^No requirements are tied to this objective yet\./);
  });

  it('reads a requirement that was taken from the objective row itself as stated', async () => {
    addRequirement(fx, 'REQ-020', 'Couriers hear about full lockers before they set out.', { sourceRef: 'OBJ-2', cites: ['doc-brd-v1:2'] });
    expect(obj(await get(), 'OBJ-2').links.find((l) => l.reqId === 'REQ-020')).toMatchObject({ state: 'stated', why: "Stated in the source: this requirement was read from the objective's own words." });
  });
});

describe('a project with nothing in it', () => {
  it('reads, exports and takes an objective by hand', async () => {
    const p = h.ctx.repo.createProject({ name: 'Maple Quay Ferries', key: 'MAPLE', description: '' }, 'u-fixture');
    const at = `/api/projects/${p.key}/objectives`;
    const r = (await h.call('GET', at, { as: 'viewer' })).json as ObjectivesReport;
    expect(r).toMatchObject({ documents: [], objectives: [], requirements: [], untied: [], evidence: 'none', totals: { found: 0, confirmed: 0, requirements: 0, tied: 0, untied: 0, suggestedLinks: 0 } });
    expect((await fetch(`${h.base}${at}/export?format=docx`, { headers: { Cookie: h.jars.viewer } })).status).toBe(200);
    const added = await h.call('POST', at, { as: 'author', body: { text: 'Sail on time every day' } });
    expect(added.status).toBe(201);
    expect(added.json.objectives[0].noFigures).toMatch(/^No requirements are tied/);
  });
});

describe('the figures', () => {
  const four = async () => { await confirm(); for (const id of ['REQ-002', 'REQ-003', 'REQ-011']) { const r = await link(id, 'add'); expect(r.status).toBe(200); } return obj(await get()); };

  it('no results and no Jira: "No data" with the reason, never 0', async () => {
    const o = await four();
    expect(o.figures!.map((f) => f.text)).toEqual(['3 of 4 in the backlog, 1 with no story', 'No data', 'No data', 'No data']);
    expect(fig(o, 'built').reason).toBe('Build status has not been read from Jira.');
    expect(fig(o, 'tested').reason).toBe('No test results yet.');
    expect(fig(o, 'accepted')).toMatchObject({ known: false, noUat: ['REQ-002', 'REQ-003'], reason: 'No test results yet. 2 of 4 have no acceptance test.' });
    expect(JSON.stringify(o.figures)).not.toMatch(/%|\b0 of/);
    expect(o.open.map((g) => [g.key, g.items.map((i) => i.id)])).toEqual([
      ['no-story', ['REQ-002']], ['no-test', ['REQ-003']], ['not-run', ['REQ-001', 'REQ-002', 'REQ-011']], ['unsettled', ['REQ-011']],
    ]);
  });

  it('never counts the sample run or a reference run as proof', async () => {
    addSampleRun(fx, allTests('passed'));
    let o = await four();
    for (const k of ['tested', 'accepted'] as const) expect(fig(o, k)).toMatchObject({ known: false, text: 'No data', yes: [] });
    expect(fig(o, 'tested').reason).toBe("Only the sample's reference run exists; it is not counted.");
    addReferenceRun(fx, { 'TC-0003': 'passed', 'TC-0004': 'passed', 'TC-0007': 'passed' });
    const r = await get();
    o = obj(r);
    expect(r.evidence).toBe('reference-only');
    for (const k of ['tested', 'accepted'] as const) expect(fig(o, k)).toMatchObject({ known: false, text: 'No data', yes: [] });
    expect(r.requirements.every((q) => q.tested === 'no-data' && q.accepted !== 'yes')).toBe(true);
  });

  it('counts real results, and names what has no acceptance test', async () => {
    await four();
    addRealRun(fx, allTests('passed'));
    const o = obj(await get());
    expect(fig(o, 'tested')).toMatchObject({ known: true, text: '2 of 4 tested, 1 not yet, 1 no data', no: ['REQ-011'], noData: ['REQ-003'], reason: 'No data: 1 with no test yet.' });
    // REQ-011 passed, but rests on an open question, so its expected value is not confirmed
    expect(o.open.find((g) => g.key === 'not-proven')!.items.map((i) => i.id)).toEqual(['REQ-011']);
    expect(fig(o, 'accepted')).toMatchObject({ known: true, text: '2 of 4 accepted, 2 with no acceptance test', noUat: ['REQ-002', 'REQ-003'] });
    addRealRun(fx, { 'TC-0001': 'failed' }, '2027-01-13T10:00:00.000Z');
    const failed = obj(await get());
    expect(fig(failed, 'tested').text).toBe('1 of 4 tested, 2 not yet, 1 no data');
    expect(failed.open.find((g) => g.key === 'failing')!.items.map((i) => i.id)).toEqual(['REQ-001']);
  });

  it('stays "No data" when the only real results belong to other requirements', async () => {
    await confirm();
    addRealRun(fx, { 'TC-0005': 'passed' });
    const o = obj(await get());
    expect(fig(o, 'tested')).toMatchObject({ known: false, text: 'No data', reason: 'No real result yet for the tests of these requirements.' });
    expect(fig(o, 'accepted')).toMatchObject({ known: false, text: 'No data' });
  });

  it('separates no data from not yet, one requirement at a time, on the screen and in the export', async () => {
    await four();
    addRealRun(fx, { 'TC-0001': 'passed' });
    const r = await get();
    const o = obj(r);
    // REQ-001 has another test, its acceptance test, with no result
    expect(fig(o, 'tested')).toMatchObject({ known: true, text: '0 of 4 tested, 1 not yet, 3 no data', no: ['REQ-001'], noData: ['REQ-002', 'REQ-003', 'REQ-011'], reason: 'No data: 2 with no real result yet, 1 with no test yet.' });
    expect(fig(o, 'accepted')).toMatchObject({ known: false, text: 'No data', yes: [], no: [], noData: ['REQ-001', 'REQ-011'], noUat: ['REQ-002', 'REQ-003'] });
    // the list behind a figure and the words of each requirement agree
    for (const k of ['tested', 'accepted'] as const) for (const id of fig(o, k).noData) expect(r.requirements.find((q) => q.id === id)![k]).toBe('no-data');
    const table = model(r).blocks.flatMap((b) => (b.t === 'table' && b.columns.includes('Test status') ? [b] : []))[0];
    const cell = (id: string, h: string) => table.rows.find((x) => x.cells[1] === id)!.cells[table.columns.indexOf(h)];
    expect(['REQ-001', 'REQ-002', 'REQ-003', 'REQ-011'].map((id) => [cell(id, 'Tested'), cell(id, 'Accepted')])).toEqual([
      ['Not yet', 'No data'], ['No data', 'No acceptance test'], ['No data', 'No acceptance test'], ['No data', 'No data'],
    ]);
    addRealRun(fx, { 'TC-0002': 'passed' });
    expect(fig(obj(await get()), 'accepted')).toMatchObject({ known: true, text: '1 of 4 accepted, 1 no data, 2 with no acceptance test', reason: 'No data: 1 with no real result yet for an acceptance test.' });
  });

  it('says so when the only posted result is for a test with no runnable script, and does not call it the sample run', async () => {
    await confirm();
    ensureResultTables(h.ctx.db);
    insertRun(h.ctx.db, { projectId: fx.pid, ranAt: '2027-01-12T10:00:00.000Z', source: 'post', format: 'junit', label: 'CI' }, [{ testId: 'TC-0001', name: 'TC-0001', status: 'passed', durationMs: 5 }]);
    const r = await get();
    expect(r.evidenceText).toContain('no script that can run yet');
    expect(fig(obj(r), 'tested')).toMatchObject({ known: false, text: 'No data', noData: ['REQ-001'] });
    expect(fig(obj(r), 'tested').reason).toContain('no script that can run yet');
    expect(words(r)).not.toContain("sample's reference run");
  });

  it('marks requirements that are out of date with their source', async () => {
    await four();
    h.ctx.repo.updateNode(fx.pid, 'REQ-002', { status: 'stale', staleReason: 'reworded in version 2' }, 'u-fixture');
    const r = await get();
    expect(obj(r)).toMatchObject({ stale: ['REQ-002'], requirements: 4 });
    expect(obj(r).links.find((l) => l.reqId === 'REQ-002')!.stale).toBe('reworded in version 2');
    expect(words(r)).toContain('1 of these requirements changed in a newer version of the source and is waiting to be regenerated: REQ-002.');
  });

  it('keeps every figure adding up to its total', async () => {
    await four();
    addRealRun(fx, { 'TC-0001': 'passed' });
    for (const f of obj(await get()).figures!) expect(f.yes.length + f.no.length + f.noData.length + f.noUat.length).toBe(f.total);
  });
});

describe('decisions', () => {
  it('dismisses, reopens, adds, removes and confirms in bulk', async () => {
    let r = (await post('/OBJ-3/decide', { action: 'dismiss', reason: 'This is a rule, not an objective.' })).json as ObjectivesReport;
    expect(obj(r, 'OBJ-3')).toMatchObject({ state: 'dismissed', decided: { role: 'author', reason: 'This is a rule, not an objective.' } });
    r = (await post('/OBJ-3/decide', { action: 'reopen' })).json;
    expect(obj(r, 'OBJ-3').state).toBe('suggested');
    expect(obj(r, 'OBJ-3').decided).toBeUndefined();

    expect((await link('REQ-001', 'remove')).status).toBe(409);
    await confirm();
    expect((await link('REQ-001', 'remove')).json.error.message).toContain('Say why');
    r = (await link('REQ-001', 'remove', 'OBJ-1', { reason: 'It is about the door.' })).json;
    expect(obj(r).links.at(-1)).toMatchObject({ reqId: 'REQ-001', state: 'removed', counts: false });
    r = (await link('REQ-001', 'add')).json;
    expect(obj(r).links[0]).toMatchObject({ reqId: 'REQ-001', state: 'stated', counts: true });

    for (const id of ['REQ-030', 'REQ-031']) addRequirement(fx, id, `The locker hub shall let residents collect parcels without staff at site ${id.slice(-1)}.`);
    r = await get();
    const waiting = obj(r).links.filter((l) => l.strength === 'strong').map((l) => l.reqId);
    expect(waiting.length).toBeGreaterThan(1);
    r = (await link(waiting[0], 'dismiss')).json;
    expect(obj(r).links.find((l) => l.reqId === waiting[0])!.state).toBe('dismissed');
    const weak = obj(r).links.filter((l) => l.strength === 'weak').map((l) => l.reqId);
    r = (await post('/OBJ-1/links/bulk-confirm', { reqIds: [waiting[0], waiting[1], ...weak] }, 'reviewer')).json;
    expect(obj(r).links.find((l) => l.reqId === waiting[0])!.state).toBe('dismissed');
    expect(obj(r).links.find((l) => l.reqId === waiting[1])!.state).toBe('confirmed');
    for (const id of weak) expect(obj(r).links.find((l) => l.reqId === id)!.state).toBe('suggested');
  });

  it('confirms no weak match in bulk, and says so when only weak ones wait', async () => {
    await confirm('OBJ-2');
    const strong = obj(await get(), 'OBJ-2').links.filter((l) => l.strength === 'strong');
    for (const l of strong) await link(l.reqId, 'dismiss', 'OBJ-2');
    const out = await post('/OBJ-2/links/bulk-confirm', {}, 'reviewer');
    expect(out.status).toBe(409);
    expect(out.json.error.message).toContain('No strong match');
  });

  it('keeps the human decisions an auditor needs: the reason, the screen, the export and the audit log', async () => {
    const refused = await post('/OBJ-3/decide', { action: 'dismiss' });
    expect(refused.status).toBe(400);
    expect(refused.json.error.message).toContain('Say why');
    await post('/OBJ-3/decide', { action: 'dismiss', reason: 'It is a rule of law.' });
    await confirm();
    const r = (await link('REQ-001', 'remove', 'OBJ-1', { reason: 'It is about the door.' })).json as ObjectivesReport;
    expect(obj(r).links.find((l) => l.reqId === 'REQ-001')).toMatchObject({ state: 'removed', statedInSource: true, why: 'Stated in the source, then removed' });
    expect(r.untied.find((u) => u.id === 'REQ-001')!.removedFrom).toMatchObject([{ key: 'OBJ-1', decided: { role: 'reviewer', reason: 'It is about the door.' } }]);
    const all = words(r);
    expect(all).toContain('Objectives found in the documents and marked as not an objective');
    expect(all).toContain('Keep resident personal data safe');
    expect(all).toContain('It is a rule of law.');
    expect(all).toMatch(/Dismissed by an author on \d+ \w+ \d{4}/);
    expect(all).toMatch(/1 link stated in the source was removed by a reviewer on \d+ \w+ \d{4}: REQ-001\. Reason: It is about the door\./);
    // Excel carries tables only: the same note has to be in its Objectives sheet
    const book = new ExcelJS.Workbook();
    await book.xlsx.load((await file('xlsx')).bytes as never);
    expect(JSON.stringify(book.getWorksheet('Objectives')!.getSheetValues())).toContain('REQ-001. Reason: It is about the door.');
    expect(all).toMatch(/The source ties it to OBJ-1; that link was removed by a reviewer on/);
    const details = h.ctx.repo.listAudit({ projectId: fx.pid }).map((a) => a.detail ?? '').join('\n');
    expect(details).toContain('Reason: It is a rule of law.');
    expect(details).toContain('Reason: It is about the door.');
  });

  it('refuses an objective whose words are already in the list, whatever its state', async () => {
    const add = (text: string) => post('', { text });
    const same = await add('  keep Resident personal data safe. ');
    expect(same.status).toBe(409);
    expect(same.json.error.message).toContain('already in the list as OBJ-3');
    await confirm('OBJ-1');
    expect((await add('Let residents collect parcels from a locker without staff')).status).toBe(409);
    await post('/OBJ-3/decide', { action: 'dismiss', reason: 'A rule.' });
    expect((await add('Keep resident personal data safe')).json.error.message).toContain('Reopen it instead');
    expect((await post('', { text: 'Open one new site a month', sourceRef: 'OBJ-7' })).status).toBe(201);
    expect((await add('Open one new site a month!')).json.error.message).toContain('OBJ-7');
  });

  it('refuses what makes no sense, in plain words', async () => {
    await confirm();
    expect((await confirm()).status).toBe(409);
    expect((await link('REQ-004', 'add')).json.error.message).toContain("Won't have");
    expect((await link('REQ-009', 'add')).status).toBe(404);
    expect((await link('REQ-999', 'add')).status).toBe(404);
    expect((await link('REQ-006', 'confirm')).json.error.message).toContain('not suggested');
    expect((await link('REQ-002', 'add', 'OBJ-2')).json.error.message).toContain('not a confirmed objective');
    expect((await post('/OBJ-77/decide', { action: 'confirm' })).status).toBe(404);
    expect((await post('', { text: '  ' })).status).toBe(400);
    expect((await post('', { text: 'Open more sites', sourceRef: 'OBJ-1' })).status).toBe(409);
    expect((await post('/OBJ-1/decide', { action: 'delete' })).status).toBe(400);
  });

  it('keeps each role to what it may do', async () => {
    expect((await h.call('GET', url())).status).toBe(401);
    for (const as of ['viewer', 'reviewer', 'author', 'admin']) expect((await h.call('GET', url(), { as })).status).toBe(200);
    for (const as of ['viewer', 'reviewer']) {
      expect((await post('/OBJ-1/decide', { action: 'confirm' }, as)).status).toBe(403);
      expect((await post('', { text: 'Open more sites' }, as)).status).toBe(403);
    }
    expect((await post('/OBJ-1/links', { reqId: 'REQ-002', action: 'add' }, 'viewer')).status).toBe(403);
    expect((await post('/OBJ-1/links/bulk-confirm', {}, 'viewer')).status).toBe(403);
    expect((await post('/jira-status/read', {}, 'viewer')).status).toBe(403);
    expect((await get()).totals.confirmed).toBe(0);
  });

  it('audits with ids and counts, never the words of the documents, and shows a role and never a name', async () => {
    ['admin', 'author', 'reviewer', 'viewer'].forEach((u, i) => h.ctx.db.prepare('update users set display_name = ? where username = ?').run(NAMES[i], u));
    await confirm();
    for (const id of ['REQ-030', 'REQ-031']) addRequirement(fx, id, `The locker hub shall let residents collect parcels without staff at site ${id.slice(-1)}.`);
    await link('REQ-002', 'add');
    await link('REQ-002', 'remove');
    await post('/OBJ-1/links/bulk-confirm', {}, 'reviewer');
    await post('', { text: 'Grow the zebra crossing programme', sourceRef: 'OBJ-9' });
    await h.call('GET', url('/export?format=csv'), { as: 'viewer' });
    const rows = h.ctx.repo.listAudit({ projectId: fx.pid }).filter((a) => a.action.startsWith('objectives.'));
    expect(new Set(rows.map((a) => a.action))).toEqual(new Set(['objectives.confirm', 'objectives.link-add', 'objectives.link-remove', 'objectives.bulk-confirm', 'objectives.add']));
    expect(JSON.stringify(rows)).not.toMatch(/zebra|without staff/i);
    expect(leaks(JSON.stringify(rows.map((a) => a.userName)))).not.toEqual([]);
    const sent = JSON.stringify(await get());
    expect(leaks(sent)).toEqual([]);
    expect(sent).not.toMatch(/decided_by|decidedBy/);
  });
});

describe('a new BRD version', () => {
  const OBJ = ['1 Introduction', '1.2 Business Objectives'];
  const row = (...cells: string[]) => ({ path: OBJ, kind: 'table-row' as const, text: cells.join(' | '), table: { row: 1, headers: ['No.', 'Objective', 'Measure'], cells } });

  it('keeps the decisions, flags changed wording, and keeps what is no longer there', async () => {
    for (const k of ['OBJ-1', 'OBJ-2', 'OBJ-3']) await confirm(k);
    await link('REQ-002', 'add');
    addSourceDoc(fx, { docId: 'doc-brd', name: 'Juniper Row BRD.docx', docType: 'brd', version: 2, lines: [
      { path: ['0 Changes'], text: 'This version adds a paragraph.' },
      row('OBJ-1', 'Let residents collect parcels from a locker without staff', '90% of parcels collected without staff'),
      row('OBJ-2', 'Tell couriers about full lockers before they travel', 'Fewer than 5 wasted trips a month'),
    ] });
    let r = await get();
    expect(obj(r)).toMatchObject({ state: 'confirmed', source: { version: 2 } });
    expect(obj(r).changed).toBeUndefined();
    expect(obj(r).links.find((l) => l.reqId === 'REQ-002')).toMatchObject({ state: 'confirmed', counts: true });
    expect(obj(r, 'OBJ-2')).toMatchObject({ state: 'confirmed', measure: 'Fewer than 5 wasted trips a month', changed: { measure: 'No wasted courier trips', version: 2 } });
    expect(obj(r, 'OBJ-3')).toMatchObject({ state: 'confirmed', notFound: true, text: 'Keep resident personal data safe', source: { version: 1 } });
    r = (await confirm('OBJ-2')).json;
    expect(obj(r, 'OBJ-2').changed).toBeUndefined();
  });

  it('keeps a link whose requirement was removed, and does not count it', async () => {
    await confirm();
    await link('REQ-002', 'add');
    retire(fx, 'REQ-002');
    const o = obj(await get());
    expect(o.links.find((l) => l.reqId === 'REQ-002')).toMatchObject({ state: 'confirmed', counts: false, notCounted: 'Requirement removed' });
    expect(o.requirements).toBe(1);
  });
});

describe('the Jira read (a stubbed fetch, never a real site)', () => {
  const STORIES: Record<string, string> = { 'STO-001': 'JR-1', 'STO-002': 'JR-2', 'STO-007': 'JR-3' };
  const asked: { method: string; url: string; body: any }[] = [];
  const status = (category: string, name: string) => ({ name, statusCategory: { key: category } });
  const answer = (reply: (jql: string) => { status: number; body: unknown }) => {
    asked.length = 0;
    h.ctx.repo.setSetting('jira.site', 'http://127.0.0.1:9');
    h.ctx.repo.setSetting('jira.email', 'tester@example.test');
    h.ctx.repo.setSecret('jira_token', 'fake-token');
    objectivesJira.sleep = async () => undefined;
    objectivesJira.fetchImpl = (async (u: string | URL | Request, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      asked.push({ method: init?.method ?? 'GET', url: String(u), body });
      const r = reply(body?.jql ?? new URL(String(u)).searchParams.get('jql') ?? '');
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
  };
  const issues = (by: Record<string, unknown>) => ({ status: 200, body: { issues: Object.entries(by).map(([key, s], i) => ({ id: String(i + 1), key, fields: { status: s } })), isLast: true, total: Object.keys(by).length, startAt: 0, maxResults: 100 } });
  const ready = async () => { for (const [s, k] of Object.entries(STORIES)) linkJira(fx, s, k); await confirm(); for (const id of ['REQ-002', 'REQ-003', 'REQ-011']) await link(id, 'add'); };
  const read = (as = 'reviewer') => post('/jira-status/read', {}, as);

  it('tells done, not done and missing apart, asks for the status only, and writes nothing', async () => {
    await ready();
    answer(() => issues({ 'JR-1': status('done', 'Released'), 'JR-2': status('indeterminate', 'In Review') }));
    const out = await read();
    expect(out.status).toBe(200);
    expect(out.json.message).toBe('Read the status of 2 of 3 linked stories from Jira: 1 done. Jira gave no status for the other 1. Nothing was changed in Jira.');
    const o = obj(out.json.report);
    expect(fig(o, 'built')).toMatchObject({ known: true, text: '1 of 4 built, 1 not built, 2 no data', yes: ['REQ-001'], no: ['REQ-003'], noData: ['REQ-002', 'REQ-011'], reason: 'No data: 1 with no story yet, 1 with a story with no status on record.' });
    expect(o.open.find((g) => g.key === 'not-built')!.items).toEqual([{ id: 'REQ-003', note: 'Not done in Jira: STO-002 (In Review).' }]);
    expect(asked).toHaveLength(1);
    expect(asked[0].url).toMatch(/search/);
    expect(JSON.stringify(asked[0])).toMatch(/status/);
    expect(JSON.stringify(asked[0])).not.toMatch(/summary|description|assignee/);
  });

  it('keeps "No data" when Jira gives no status or one it does not explain', async () => {
    await ready();
    answer(() => issues({ 'JR-1': null, 'JR-2': status('undefined', 'Odd'), 'JR-3': null }));
    const out = await read();
    expect(out.json.message).toContain('gave no status for any of the 3 linked stories');
    expect(fig(obj(out.json.report), 'built')).toMatchObject({ known: false, text: 'No data' });
    expect(fig(obj(out.json.report), 'built').reason).toMatch(/^Jira was read, but/);
  });

  it('keeps what was read before when Jira cannot be reached, and says so', async () => {
    await ready();
    answer(() => issues({ 'JR-1': status('done', 'Done') }));
    const at = (await read()).json.report.jira.at;
    objectivesJira.fetchImpl = (async () => { throw new TypeError('fetch failed'); }) as typeof fetch;
    const out = await read();
    expect(out.status).toBe(502);
    expect(out.json.error.message).toContain('what was read last time');
    const r = await get();
    expect(r.jira.at).toBe(at);
    expect(fig(obj(r), 'built').yes).toEqual(['REQ-001']);
  });

  it('asks again without an issue Jira says no longer exists', async () => {
    await ready();
    answer((jql) => (jql.includes('JR-2') ? { status: 400, body: { errorMessages: ["An issue with key 'JR-2' does not exist for field 'key'."] } } : issues({ 'JR-1': status('done', 'Done'), 'JR-3': status('new', 'To Do') })));
    const out = await read();
    expect(out.status).toBe(200);
    expect(fig(obj(out.json.report), 'built')).toMatchObject({ yes: ['REQ-001'], no: ['REQ-011'] });
  });

  it('says what to do when Jira is not set up or nothing was pushed, and drops a status when the story is linked elsewhere', async () => {
    const none = await read();
    expect(none.status).toBe(400);
    expect(none.json.error.message).toContain('"Built" stays "No data"');
    answer(() => issues({ 'JR-1': status('done', 'Done') }));
    expect((await read()).json.message).toContain('No story has a Jira issue yet');
    await ready();
    expect(fig(obj((await read()).json.report), 'built').yes).toEqual(['REQ-001']);
    h.ctx.db.prepare('update jira_links set jira_key = ? where node_id = ?').run('JR-50', 'STO-001');
    expect(fig(obj(await get()), 'built')).toMatchObject({ known: false });
  });

  it('counts a story as built only when every story of the requirement is done', async () => {
    await ready();
    h.ctx.repo.addEdge(fx.pid, 'REQ-001', 'STO-004', 'derives');
    answer(() => issues({ 'JR-1': status('done', 'Done') }));
    const o = obj((await read()).json.report);
    expect(fig(o, 'built')).toMatchObject({ known: false, text: 'No data' });
    expect(fig(o, 'built').reason).toContain('1 with a story that has no Jira issue');
  });
});

describe('the export', () => {
  it('gives Word, PDF and Excel with the date in the name, and refuses another format', async () => {
    await confirm();
    for (const [f, magic] of [['docx', 'PK'], ['xlsx', 'PK'], ['pdf', '%PDF']]) {
      const out = await file(f);
      expect(out.status).toBe(200);
      expect(out.name).toMatch(new RegExp(`JROW-Objective-delivery-report-\\d{4}-\\d{2}-\\d{2}\\.${f}`));
      expect(out.bytes.subarray(0, magic.length).toString('latin1')).toBe(magic);
    }
    expect((await file('csv')).status).toBe(400);
    expect(h.ctx.repo.listAudit({ projectId: fx.pid }).filter((a) => a.action === 'objectives.export')).toHaveLength(3);
  }, 60_000);

  it('says the same as the screen: definitions, words, no data, the untied and the suggestions left out', async () => {
    await confirm();
    const r = await get();
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await file('xlsx')).bytes as never);
    const text: string[] = [];
    wb.eachSheet((s) => s.eachRow((row) => { text.push((row.values as unknown[]).slice(1).map((v) => (v && typeof v === 'object' && 'richText' in v ? (v as { richText: { text: string }[] }).richText.map((t) => t.text).join('') : String(v ?? ''))).join(' | ')); }));
    const all = text.join('\n');
    expect(all).toContain('Let residents collect parcels from a locker without staff');
    for (const d of r.definitions) expect(all).toContain(d.meaning);
    expect(all).toContain('No data');
    for (const u of r.untied) expect(all).toContain(u.id);
    expect(all).not.toMatch(/\d%(?! of parcels)/);
  }, 60_000);
});
