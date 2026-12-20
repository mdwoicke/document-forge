// HTTP test for routes/refresh.ts on a throwaway server (port 0) over a real SQLite database: any signed-in role reads
// the plan and the batches; only an author or an admin saves versions or marks a re-draft; every change is audited;
// the change report downloads as PDF, Word and Markdown.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import JSZip from 'jszip';
import type { RequirementData } from '../../../shared/types.ts';
import type { RefreshBatch, RefreshBatchSummary, RefreshPlan, RedraftResult } from '../../../shared/refresh.ts';
import { editItem, refreshFixture, tick, type RefreshFixture } from '../docs/refresh-fixture.ts';
import { register } from './refresh.ts';

let f: RefreshFixture; let server: Server; let base: string;
beforeAll(async () => {
  f = refreshFixture();
  const app = express();
  await register(app, f.ctx);
  await new Promise<void>((r) => { server = app.listen(0, '127.0.0.1', () => r()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  f.close();
});

const call = (method: string, path: string, role?: string, body?: unknown) => fetch(base + path, {
  method, headers: { ...(role ? { 'x-test-role': role } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
  body: body !== undefined ? JSON.stringify(body) : undefined,
});
const P = '/api/projects/ELIG/refresh';
const audits = (action: string) => f.ctx.repo.listAudit({ projectId: f.project.id, action });
const snapshots = () => (f.ctx.db.prepare('select count(*) as n from doc_snapshots').get() as { n: number }).n;

describe('reading', () => {
  it('serves the plan to a viewer and changes nothing', async () => {
    expect((await call('GET', P)).status).toBe(401);
    expect((await call('GET', '/api/projects/NOPE/refresh', 'viewer')).status).toBe(404);
    const res = await call('GET', P, 'viewer');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const plan = await res.json() as RefreshPlan;
    expect(plan.docs).toHaveLength(31);
    expect(plan.firstSave).toBe(true);
    expect(snapshots()).toBe(0);
    expect(await (await call('GET', `${P}/batches`, 'viewer')).json()).toEqual([]);
  });
});

describe('saving and marking', () => {
  it('refuses a viewer and a reviewer, and checks the body', async () => {
    for (const role of ['viewer', 'reviewer']) {
      expect((await call('POST', P, role, {})).status).toBe(403);
      expect((await call('POST', `${P}/redraft`, role, { stage: 'documents' })).status).toBe(403);
    }
    expect((await call('POST', P, 'author', { docs: ['nonsense'] })).status).toBe(400);
    expect((await call('POST', P, 'author', { colour: 'red' })).status).toBe(400);
    expect((await call('POST', `${P}/redraft`, 'author', { stage: 'design' })).status).toBe(400);
    expect(snapshots()).toBe(0);
    expect(audits('documents.refresh')).toHaveLength(0);
  });

  it('saves a starting version of every document, then refuses to save again with nothing changed', async () => {
    const res = await call('POST', P, 'author', {});
    expect(res.status).toBe(201);
    const b = await res.json() as RefreshBatch;
    expect(b).toMatchObject({ docs: 31, by: 'Arlo Author', note: 'Refresh: starting version', counts: { added: 0, removed: 0, changed: 0 } });
    expect(snapshots()).toBe(31);
    expect(audits('documents.refresh')).toHaveLength(1);
    const plan = await (await call('GET', P, 'viewer')).json() as RefreshPlan;
    expect(plan.docs.every((d) => d.status === 'unchanged' && d.lastVersion === 1)).toBe(true);
    const again = await call('POST', P, 'admin', {});
    expect(again.status).toBe(409);
    expect((await again.json()).error.message).toMatch(/already up to date/);
  });

  it('holds a refresh while a section needs re-drafting, marks it, and saves with skipRedraft', async () => {
    await tick();
    const r = f.ctx.repo.node<RequirementData>(f.project.id, 'REQ-004')!;
    editItem<RequirementData>(f, 'REQ-004', { data: { ...r.data, statement: 'The intake service shall reject a member record whose date of birth is missing or invalid.' } });
    await tick();
    const plan = await (await call('GET', P, 'viewer')).json() as RefreshPlan;
    expect(plan.redraft.map((x) => x.stage)).toEqual(['documents']);
    expect(plan.redraft[0].sections!.map((s) => s.id)).toEqual(['SEC-tech-spec-02']);
    const held = await call('POST', P, 'author', {});
    expect(held.status).toBe(409);
    expect((await held.json()).error.detail).toEqual({ redraft: [{ stage: 'documents', items: 1 }] });

    const mark = await call('POST', `${P}/redraft`, 'author', { stage: 'documents' });
    expect(mark.status).toBe(200);
    const m = await mark.json() as RedraftResult;
    expect(m.marked).toEqual(['SEC-tech-spec-02']);
    expect(f.ctx.repo.node(f.project.id, 'SEC-tech-spec-02')!.status).toBe('stale');
    expect(audits('documents.redraft-mark')).toHaveLength(1);
    expect((await call('POST', `${P}/redraft`, 'author', { stage: 'documents' })).status).toBe(409);

    const res = await call('POST', P, 'admin', { skipRedraft: true });
    expect(res.status).toBe(201);
    const b = await res.json() as RefreshBatch;
    expect(b.docs).toBeGreaterThan(0);
    const rtm = b.documents.find((d) => d.type === 'rtm')!;
    expect([rtm.fromVersion, rtm.toVersion]).toEqual([1, 2]);
    expect(rtm.causes.some((c) => c.kind === 'item-edit' && c.id === 'REQ-004')).toBe(true);
    expect(b.note).toMatch(/^Refresh: .*REQ-004 was edited/);

    const list = await (await call('GET', `${P}/batches`, 'viewer')).json() as RefreshBatchSummary[];
    expect(list.map((x) => x.id)[0]).toBe(b.id);
    expect(list).toHaveLength(2);
    const one = await (await call('GET', `${P}/batches/${b.id}`, 'viewer')).json() as RefreshBatch;
    expect(one.documents.length).toBe(b.docs);
    expect((await call('GET', `${P}/batches/rf_nope`, 'viewer')).status).toBe(404);
  });
});

describe('the change report', () => {
  it('downloads as PDF, Word and Markdown, each download audited', async () => {
    const [latest] = await (await call('GET', `${P}/batches`, 'viewer')).json() as RefreshBatchSummary[];
    const pdf = await call('GET', `${P}/batches/${latest.id}/export?format=pdf`, 'viewer');
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    expect(pdf.headers.get('content-disposition')).toMatch(/ELIG-Change-report-v2\.pdf/);
    expect(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString('latin1')).toBe('%PDF');
    const docx = await call('GET', `${P}/batches/${latest.id}/export?format=docx`, 'viewer');
    expect(docx.status).toBe(200);
    const zip = await JSZip.loadAsync(Buffer.from(await docx.arrayBuffer()));
    const xml = await zip.file('word/document.xml')!.async('string');
    expect(xml).toContain('Requirements Traceability Matrix: version 1 to 2');
    const md = await (await call('GET', `${P}/batches/${latest.id}/export?format=md`, 'viewer')).text();
    expect(md).toMatch(/Change report/);
    expect(md).toMatch(/REQ-004 was edited/);
    expect((await call('GET', `${P}/batches/${latest.id}/export?format=xlsx`, 'viewer')).status).toBe(400);
    expect(audits('documents.refresh-export').map((a) => a.detail).sort()).toEqual(['docx', 'md', 'pdf']);
  }, 60_000);
});
