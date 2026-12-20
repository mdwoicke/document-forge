// "Bring in another document" on Change (shared/docchange.ts): each route type, step states moving as the existing
// actions happen elsewhere in the app, reading never changes anything, roles, audit entries, and no names anywhere.
// Synthetic data only (the invented meeting of decisions/test-fixtures.ts).
import { test, expect, beforeAll, afterAll, describe } from 'vitest';
import type { DocChange, DocChangeSummary } from '../../../shared/docchange.ts';
import { dumpDatabase, leaks, seedProject, startHarness, NAMES, VTT, type Harness } from '../decisions/test-fixtures.ts';
import { ingestDocument } from './intake.ts';
import { REFUSED_NAMES } from '../decisions/trail.ts';

let h: Harness;
let key = '';
let projectId = '';

const BRD = `# Eligibility intake BRD

## Requirements

The system shall return an acknowledgement file within 2 hours of receipt of the inbound eligibility file.
The system shall validate the termination date format of each member record in the eligibility file.
`;
const SHEET_V1 = `# Requirements sheet

## Capabilities

The intake shall accept files from employer groups over SFTP.
The intake shall reject a file whose header record is missing.
`;
const SHEET_V2 = `# Requirements sheet

## Capabilities

The intake shall accept files from employer groups over SFTP and over the partner API.
The intake shall reject a file whose header record is missing.
The intake shall notify the employer group of a rejected file within one business day.
`;
const TEMPLATE = `# Technical specification template

## 1. Purpose

## 2. Interfaces

## 3. Error handling
`;

async function bringIn(name: string, content: string, fields: Record<string, string> = {}, as = 'author') {
  const fd = new FormData();
  fd.append('file', new Blob([content]), name);
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  const res = await fetch(`${h.base}/api/projects/${key}/changes/upload`, { method: 'POST', body: fd, headers: { Origin: h.base, Cookie: h.jars[as] } });
  return { status: res.status, json: await res.json() };
}
const get = async (id: string, as = 'viewer') => (await h.call('GET', `/api/projects/${key}/changes/${id}`, { as })).json as DocChange;
const step = (c: DocChange, kind: string, stage?: string) => c.steps.find((s) => s.kind === kind && (!stage || s.stage === stage))!;
const audits = () => h.ctx.db.prepare('select action, target, detail, user_name from audit where project_id = ? order by rowid').all(projectId) as { action: string; target: string; detail: string | null; user_name: string | null }[];

beforeAll(async () => {
  h = await startHarness('changes-routes', ['intake', 'pipeline', 'documents', 'refresh', 'decisions', 'changes']);
  ({ key, id: projectId } = await seedProject(h, 'Change from any document'));
  expect((await h.upload(key, 'Eligibility BRD.md', BRD)).status).toBe(201);
});
afterAll(async () => { await h.close(); });

describe('routes', () => {
  let sheetId = '';
  test('a new requirements sheet is read by Understand and Design, then refresh', async () => {
    const r = await bringIn('Requirements sheet.md', SHEET_V1, { type: 'requirements-sheet' });
    expect(r.status).toBe(201);
    const c = r.json as DocChange;
    sheetId = c.doc.id;
    expect(c.doc).toMatchObject({ type: 'requirements-sheet', version: 1, isNewVersion: false });
    expect(c.route).toEqual(['stages']);
    expect(c.stages).toEqual(['understand', 'design']);
    expect(c.steps.map((s) => `${s.kind}${s.stage ? `:${s.stage}` : ''}`)).toEqual(['rerun-stage:understand', 'rerun-stage:design', 'refresh-documents']);
    // stages not reached yet in this project: they read the sheet when they first run
    expect(step(c, 'rerun-stage', 'understand').state).toBe('skipped');
    expect(step(c, 'rerun-stage', 'understand').link).toBe(`#/p/${key}/understand`);
    expect(c.summary).toBe('Requirements sheet: Understand, Design to re-run; then refresh.');
  });

  test('a new version of the requirements sheet proposes a ripple, with the same audit as the ripple route', async () => {
    const r = await bringIn('Requirements sheet v2.md', SHEET_V2, { versionOf: sheetId });
    expect(r.status).toBe(201);
    const c = r.json as DocChange;
    expect(c.doc).toMatchObject({ id: sheetId, version: 2, isNewVersion: true, type: 'requirements-sheet' });
    expect(c.route).toEqual(['ripple']);
    expect(c.rippleId).toMatch(/\w/);
    expect(c.steps.map((s) => [s.kind, s.state])).toEqual([['review-ripple', 'ready'], ['regenerate-stale', 'waiting'], ['refresh-documents', 'waiting']]);
    expect(step(c, 'review-ripple').progress).toMatch(/^Waiting for approval/);
    const a = audits();
    expect(a.find((x) => x.action === 'ripple.propose' && x.target === c.rippleId)).toBeTruthy();
    expect(a.find((x) => x.action === 'intake.version' && x.target === sheetId)).toBeTruthy();

    // approve it the usual way: the steps move
    expect((await h.call('POST', `/api/projects/${key}/ripples/${c.rippleId}/approve`, { as: 'author' })).status).toBe(200);
    const after = await get(c.id);
    expect(step(after, 'review-ripple').state).toBe('done');
    expect(['ready', 'in-progress', 'done']).toContain(step(after, 'regenerate-stale').state);
  });

  test('a spec template re-runs the Documents stage', async () => {
    const r = await bringIn('Spec template.md', TEMPLATE, { type: 'spec-template' });
    expect(r.status).toBe(201);
    expect(r.json.route).toEqual(['stages']);
    expect(r.json.stages).toEqual(['documents']);
    expect(r.json.affected.some((d: { type: string; expected: boolean }) => d.type === 'tech-spec')).toBe(true);
  });

  test('a document no stage reads goes straight to the refresh', async () => {
    const r = await bringIn('Notes to self.md', '# Parking lot\n\nThe team will look at dashboards later.\n', { type: 'other' });
    expect(r.status).toBe(201);
    expect(r.json.route).toEqual([]);
    expect(r.json.steps.map((s: { kind: string }) => s.kind)).toEqual(['refresh-documents']);
    expect(r.json.steps[0].state).not.toBe('waiting');
  });
});

describe('a meeting transcript', () => {
  let c: DocChange;
  test('is read for the decision trail on create, and its proposals are listed', async () => {
    const r = await bringIn('Weekly sync 2026-12-09.vtt', VTT);
    expect(r.status).toBe(201);
    c = r.json;
    expect(c.doc.type).toBe('meeting-notes');
    expect(c.route).toEqual(['decisions', 'stages']);
    expect(c.stages).toEqual(['quality']);
    expect(c.proposalIds).toHaveLength(4);
    const d = step(c, 'accept-decisions');
    expect(d).toMatchObject({ state: 'ready', progress: '0 of 4 decided', title: 'Accept or dismiss 4 proposals', link: `#/p/${key}/decisions` });
    expect(step(c, 'refresh-documents').state).toBe('waiting');
    expect(c.summary).toBe('Meeting notes: 4 proposals; Quality gate to re-run; then refresh.');
    expect(c.notice).toBeUndefined();
    // the same read as "Read meetings", audited the same way
    expect(audits().filter((x) => x.action === 'decisions.read' && x.target === c.doc.id)).toHaveLength(1);
  });

  test('accepting and dismissing on the decision trail moves the step', async () => {
    const [first, ...rest] = c.proposalIds!;
    expect((await h.call('POST', `/api/projects/${key}/decisions/${first}/accept`, { as: 'author', body: {} })).status).toBe(200);
    let now = await get(c.id);
    expect(step(now, 'accept-decisions')).toMatchObject({ state: 'in-progress', progress: '1 of 4 decided' });
    for (const id of rest) await h.call('POST', `/api/projects/${key}/decisions/${id}/dismiss`, { as: 'author', body: {} });
    now = await get(c.id);
    expect(step(now, 'accept-decisions')).toMatchObject({ state: 'done', progress: '4 of 4 decided' });
    // the Quality gate was never run in this project: nothing to re-run, so the refresh is next
    expect(step(now, 'rerun-stage', 'quality').state).toBe('skipped');
    expect(step(now, 'refresh-documents').state).not.toBe('waiting');
  });

  test('the stage step is done only once the stage is approved after the change', async () => {
    const before = new Date(Date.parse(c.createdAt) - 60_000).toISOString();
    h.ctx.repo.setStage(projectId, 'understand', { state: 'approved', approvedAt: before });
    h.ctx.repo.setStage(projectId, 'quality', { state: 'approved', approvedAt: before });
    let now = await get(c.id);
    expect(step(now, 'rerun-stage', 'quality')).toMatchObject({ state: 'ready', progress: 'Approved before this document arrived: reopen, run and approve it' });
    expect(step(now, 'refresh-documents').state).toBe('waiting');
    // reopen it the usual way: waiting for a run
    expect((await h.call('POST', `/api/projects/${key}/stages/quality/reopen`, { as: 'author', body: {} })).status).toBe(200);
    now = await get(c.id);
    expect(step(now, 'rerun-stage', 'quality')).toMatchObject({ state: 'in-progress', progress: 'Reopened: run it, then approve it' });
    // approve it the usual way
    const ok = await h.call('POST', `/api/projects/${key}/stages/quality/approve`, { as: 'author', body: { acceptOpenQuestions: true } });
    expect(ok.status).toBe(200);
    now = await get(c.id);
    expect(step(now, 'rerun-stage', 'quality')).toMatchObject({ state: 'done' });
    expect(step(now, 'refresh-documents').state).toBe('ready');
    expect(now.affected.length).toBeGreaterThan(0);
  });

  test('saving a refresh finishes it', async () => {
    const r = await h.call('POST', `/api/projects/${key}/refresh`, { as: 'author', body: { skipRedraft: true } });
    expect(r.status).toBe(201);
    const now = await get(c.id);
    expect(step(now, 'refresh-documents')).toMatchObject({ state: 'done' });
    expect(now.status).toBe('done');
    expect(now.affected.every((d) => !d.expected)).toBe(true);
  });
});

describe('reading, roles and records', () => {
  test('listing and opening changes changes nothing', async () => {
    const before = dumpDatabase(h.ctx);
    const list = await h.call('GET', `/api/projects/${key}/changes`, { as: 'viewer' });
    expect(list.status).toBe(200);
    for (const s of list.json as DocChangeSummary[]) await get(s.id);
    expect(dumpDatabase(h.ctx)).toBe(before);
  });

  test('the list is newest first, with who made each change', async () => {
    const list = (await h.call('GET', `/api/projects/${key}/changes`, { as: 'viewer' })).json as DocChangeSummary[];
    expect(list.length).toBe(5);
    expect([...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((x) => x.id)).toEqual(list.map((x) => x.id));
    expect(list.every((x) => typeof x.createdBy === 'string' && x.createdBy.length > 0)).toBe(true);
  });

  test('a viewer can read but not make or close a change', async () => {
    const list = (await h.call('GET', `/api/projects/${key}/changes`, { as: 'viewer' })).json as DocChangeSummary[];
    expect((await h.call('GET', `/api/projects/${key}/changes/${list[0].id}`, { as: 'viewer' })).status).toBe(200);
    expect((await bringIn('Viewer.md', '# x\n\nThe system shall do one thing.\n', {}, 'viewer')).status).toBe(403);
    expect((await h.call('POST', `/api/projects/${key}/changes`, { as: 'viewer', body: { docId: list[0].doc.id } })).status).toBe(403);
    expect((await h.call('POST', `/api/projects/${key}/changes/${list[0].id}/close`, { as: 'viewer', body: {} })).status).toBe(403);
  });

  test('an already uploaded document; asking twice returns the same open change', async () => {
    const docs = (await h.call('GET', `/api/projects/${key}/docs`, { as: 'author' })).json as { id: string; docType: string }[];
    const guide = await h.upload(key, 'Companion guide.md', '# Companion guide\n\nSubmitters send one file per employer group per day.\n');
    expect(guide.status).toBe(201);
    const r1 = await h.call('POST', `/api/projects/${key}/changes`, { as: 'author', body: { docId: guide.json.doc.id } });
    expect(r1.status).toBe(201);
    const r2 = await h.call('POST', `/api/projects/${key}/changes`, { as: 'author', body: { docId: guide.json.doc.id } });
    expect(r2.status).toBe(200);
    expect(r2.json.id).toBe(r1.json.id);
    expect((await h.call('POST', `/api/projects/${key}/changes`, { as: 'author', body: { docId: 'doc_nope' } })).status).toBe(404);
    expect((await h.call('POST', `/api/projects/${key}/changes`, { as: 'author', body: { docId: docs[0].id, version: 99 } })).status).toBe(404);
    expect(audits().filter((x) => x.action === 'change.create')).toHaveLength(1);
  });

  test('closing an unfinished change dismisses it; closing twice is refused', async () => {
    const list = (await h.call('GET', `/api/projects/${key}/changes`, { as: 'viewer' })).json as DocChangeSummary[];
    const open = list.find((x) => x.status === 'open')!;
    const r = await h.call('POST', `/api/projects/${key}/changes/${open.id}/close`, { as: 'author', body: { reason: 'Covered elsewhere' } });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ status: 'dismissed', closeReason: 'Covered elsewhere' });
    expect((await h.call('POST', `/api/projects/${key}/changes/${open.id}/close`, { as: 'author', body: {} })).status).toBe(409);
    const a = audits().filter((x) => x.action === 'change.close');
    expect(a).toHaveLength(1);
    expect(a[0].detail).toMatch(/^Closed as dismissed with \d+ of \d+ steps done\.$/);
  });

  test('audit entries for every change, with ids and types only', async () => {
    const a = audits().filter((x) => x.action.startsWith('change.'));
    expect(a.filter((x) => x.action === 'change.upload')).toHaveLength(5);
    for (const x of a) {
      expect(x.target).toMatch(/^chg_[0-9a-f]{12}$/);
      expect(x.detail ?? '').not.toMatch(/\.md|\.vtt|Requirements sheet|Weekly sync/);
    }
    expect(a.find((x) => x.action === 'change.upload' && x.detail?.includes('meeting-notes'))?.detail).toMatch(/^doc_\w+ v1 \(meeting-notes, new document\): decisions, re-run quality; change chg_/);
  });

  test('no names in the change records, the audit or anything the API sends', async () => {
    const rows = h.ctx.db.prepare('select * from doc_changes').all();
    expect(leaks(JSON.stringify(rows))).toEqual([]);
    expect(leaks(JSON.stringify(audits()))).toEqual([]);
    const list = (await h.call('GET', `/api/projects/${key}/changes`, { as: 'viewer' })).json as DocChangeSummary[];
    expect(leaks(JSON.stringify(list))).toEqual([]);
    for (const s of list) expect(leaks(JSON.stringify(await get(s.id)))).toEqual([]);
    expect(leaks(dumpDatabase(h.ctx))).toEqual([]);
    expect(NAMES.length).toBeGreaterThan(0);
  });
});

describe('a document whose staff names were not removed', () => {
  test('is said plainly, and the decision trail does not read it', async () => {
    const project = h.ctx.repo.getProject(projectId)!;
    const user = { id: 'u_test', displayName: 'Test Author' } as Parameters<typeof ingestDocument>[3];
    // scrub profile 1 keeps staff names: only the pinned sample uses it, so it is set up here directly
    const md = '# Steering meeting notes\n\n## Decisions\n\nWe agreed the acknowledgement file goes back within 30 minutes of receipt.\n';
    const out = await ingestDocument(h.ctx, project, { buffer: Buffer.from(md), fileName: 'Steering meeting notes.md', docType: 'meeting-notes', scrubProfile: 1 }, user);
    const r = await h.call('POST', `/api/projects/${key}/changes`, { as: 'author', body: { docId: out.doc.id } });
    expect(r.status).toBe(201);
    const c = r.json as DocChange;
    expect(c.route).toEqual(['decisions', 'stages']);
    expect(c.notice).toBe(REFUSED_NAMES);
    expect(step(c, 'accept-decisions')).toMatchObject({ state: 'skipped', progress: 'Not read: staff names were not removed', detail: REFUSED_NAMES });
    expect(c.summary).toContain('not read (staff names not removed)');
    expect(audits().filter((x) => x.action === 'decisions.read' && x.target === out.doc.id)).toHaveLength(0);
  });
});
