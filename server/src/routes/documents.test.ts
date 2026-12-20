import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eligibilityFixture } from '../docs/fixture.ts';
import { register as registerDocs } from './documents.ts';
import { register as registerPlan } from './plan.ts';

const { ctx, repo } = eligibilityFixture();
let server: Server;
let base = '';

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  await registerDocs(app, ctx);
  await registerPlan(app, ctx);
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const call = (path: string, init: RequestInit & { role?: string } = {}) =>
  fetch(`${base}${path}`, { ...init, headers: { 'content-type': 'application/json', 'x-test-role': init.role ?? 'admin', ...(init.headers ?? {}) } });

describe('documents routes', () => {
  it('lists document types and renders a document', async () => {
    const types = await (await call('/api/doc-types', { role: 'viewer' })).json();
    expect(types).toHaveLength(31);
    const doc = await (await call('/api/projects/ELIG/documents/rtm', { role: 'viewer' })).json();
    expect(doc.type).toBe('rtm');
    expect(doc.blocks.length).toBeGreaterThan(3);
    const summary = await (await call('/api/projects/ELIG/documents')).json();
    expect(summary).toHaveLength(31);
    expect(summary.find((s: { type: string }) => s.type === 'test-plan').stale).toBe(true);
  });

  it('returns 404 for an unknown project or document type', async () => {
    expect((await call('/api/projects/NOPE/documents/rtm')).status).toBe(404);
    const r = await call('/api/projects/ELIG/documents/brochure');
    expect(r.status).toBe(404);
    expect((await r.json()).error.message).toMatch(/no document type/);
  });

  it('lets authors edit and revert blocks, but not reviewers, and audits it', async () => {
    const doc = await (await call('/api/projects/ELIG/documents/glossary')).json();
    const id = doc.blocks[0].id;
    const path = `/api/projects/ELIG/documents/glossary/blocks/${encodeURIComponent(id)}`;
    expect((await call(path, { method: 'PUT', role: 'reviewer', body: JSON.stringify({ text: 'x' }) })).status).toBe(403);
    const r = await call(path, { method: 'PUT', role: 'author', body: JSON.stringify({ block: { text: 'Terms we use.' } }) });
    expect(r.status).toBe(200);
    const edited = await r.json();
    expect(edited.blocks[0]).toMatchObject({ text: 'Terms we use.', edited: true });
    expect(repo.auditLog.some((a) => a.action === 'document.edit' && a.target === `glossary:${id}`)).toBe(true);
    expect((await call(path, { method: 'DELETE', role: 'author' })).status).toBe(200);
    expect((await call(path, { method: 'DELETE', role: 'author' })).status).toBe(404);
    const bad = await call('/api/projects/ELIG/documents/glossary/blocks/glossary%3Anope', { method: 'PUT', role: 'author', body: '{"text":"x"}' });
    expect(bad.status).toBe(404);
  });

  it('snapshots and exports with a sensible file name', async () => {
    const s = await call('/api/projects/ELIG/documents/rtm/snapshots', { method: 'POST', role: 'author', body: JSON.stringify({ note: 'For review' }) });
    expect(s.status).toBe(201);
    expect((await s.json()).version).toBe(1);
    const list = await (await call('/api/projects/ELIG/documents/rtm/snapshots')).json();
    expect(list[0]).toMatchObject({ version: 1, note: 'For review' });
    const e = await call('/api/projects/ELIG/documents/rtm/export?format=docx', { role: 'viewer' });
    expect(e.status).toBe(200);
    expect(e.headers.get('content-disposition')).toContain('ELIG-Requirements-Traceability-Matrix-v1.docx');
    expect((await e.arrayBuffer()).byteLength).toBeGreaterThan(2000);
    const v = await call('/api/projects/ELIG/documents/rtm/export?format=md&version=1');
    expect(v.status).toBe(200);
    expect(await v.text()).toContain('## Contents');
    expect((await call('/api/projects/ELIG/documents/rtm/export?format=drawio')).status).toBe(400);
    const flows = await call('/api/projects/ELIG/documents/process-flows/export?format=drawio');
    expect(flows.headers.get('content-disposition')).toContain('.drawio');
    expect(repo.auditLog.some((a) => a.action === 'document.export')).toBe(true);
    expect(repo.auditLog.some((a) => a.action === 'document.snapshot')).toBe(true);
  });

  it('lists and resolves conflicts', async () => {
    const doc = await (await call('/api/projects/ELIG/documents/glossary')).json();
    const table = doc.blocks.find((b: { t: string }) => b.t === 'table');
    await call(`/api/projects/ELIG/documents/glossary/blocks/${encodeURIComponent(table.id)}`, { method: 'PUT', role: 'author', body: JSON.stringify(table) });
    expect(await (await call('/api/projects/ELIG/documents/glossary/conflicts')).json()).toEqual([]);
    repo.updateNode(repo.projects[0].id, 'TRM-05', { title: 'Benefit plan year' }, 'pipeline');
    const conflicts = await (await call('/api/projects/ELIG/documents/glossary/conflicts')).json();
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].blockId).toBe(table.id);
    const r = await call(`/api/projects/ELIG/documents/glossary/conflicts/${encodeURIComponent(table.id)}/accept`, { method: 'POST', role: 'author' });
    expect(r.status).toBe(200);
    expect(await (await call('/api/projects/ELIG/documents/glossary/conflicts')).json()).toEqual([]);
  });

  it('downloads the whole package', async () => {
    const r = await call('/api/projects/ELIG/export/package', { role: 'viewer' });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('application/zip');
    expect(r.headers.get('content-disposition')).toMatch(/ELIG-delivery-package-.*\.zip/);
  }, 60000);
});

describe('plan routes', () => {
  it('computes the plan and replans for authors only', async () => {
    const plan = await (await call('/api/projects/ELIG/plan', { role: 'viewer' })).json();
    expect(plan.sprints.length).toBeGreaterThan(0);
    expect(plan.supportedSprintLengths).toEqual([2, 3, 5, 10, 15]);
    expect((await call('/api/projects/ELIG/plan/replan', { method: 'POST', role: 'reviewer' })).status).toBe(403);
    const r = await call('/api/projects/ELIG/plan/replan', { method: 'POST', role: 'author' });
    expect(r.status).toBe(200);
    expect(repo.node<{ sprint?: number }>(repo.projects[0].id, 'STO-001')!.data.sprint).toBe(1);
    expect(repo.auditLog.some((a) => a.action === 'plan.replan')).toBe(true);
  });
});
