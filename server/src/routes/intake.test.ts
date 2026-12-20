// HTTP test for the intake routes with a small in-memory fake of only the Repo methods they call.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

// lets one test make the stakeholder reader fail, to check the version is then labelled as names not removed
const captureFault = vi.hoisted(() => ({ on: false }));
vi.mock('../stakeholders/store.ts', async (orig) => {
  const m = await orig<typeof import('../stakeholders/store.ts')>();
  return { ...m, captureNames: (...a: Parameters<typeof m.captureNames>) => { if (captureFault.on) throw new Error('reader failed'); return m.captureNames(...a); } };
});
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { Ctx, Repo } from '../context.ts';
import type { AuditEntry, Project, Role, Sentence, SourceDoc, SourceDocVersion, StageId, StageStatus, User } from '../../../shared/types.ts';
import { register, rippleModule, safeFileName } from './intake.ts';
import * as fx from '../intake/test-fixtures.ts';

const STATUS: Record<string, number> = { unauthenticated: 401, forbidden: 403, 'not-found': 404, invalid: 400, conflict: 409, internal: 500 };

function fakeRepo() {
  const project: Project = { id: 'p1', key: 'BVH', name: 'Bluefen Valley eligibility intake', description: '', createdAt: '', updatedAt: '', createdBy: 'u-admin', settings: {} as Project['settings'] };
  const docs = new Map<string, SourceDoc>();
  const versions = new Map<string, SourceDocVersion>();
  const sentences = new Map<string, Sentence[]>();
  const raw = new Map<string, string>();
  const stages = new Map<StageId, Partial<StageStatus>>([['intake', { stage: 'intake', state: 'ready' }]]);
  const audit: Partial<AuditEntry>[] = [];
  const repo = {
    getProject: (id: string) => (id === project.id || id === project.key ? project : undefined),
    listDocs: (pid: string) => [...docs.values()].filter((d) => d.projectId === pid),
    getDoc: (pid: string, id: string) => { const d = docs.get(id); return d && d.projectId === pid ? d : undefined; },
    primaryDoc: (pid: string) => [...docs.values()].find((d) => d.projectId === pid && d.primary),
    saveDoc: (d: SourceDoc) => { docs.set(d.id, { ...d }); },
    saveDocVersion: (v: SourceDocVersion, s: Sentence[], rawPath: string) => { versions.set(`${v.docId}#${v.version}`, v); sentences.set(v.id, s); raw.set(v.id, rawPath); },
    getDocVersion: (docId: string, n: number) => versions.get(`${docId}#${n}`),
    sentences: (vid: string) => sentences.get(vid) ?? [],
    stages: () => [...stages.values()] as StageStatus[],
    setStage: (_p: string, stage: StageId, patch: Partial<StageStatus>) => { stages.set(stage, { ...stages.get(stage), ...patch, stage }); },
    audit: (e: Partial<AuditEntry>) => { audit.push(e); },
    transaction: <T>(fn: () => T) => fn(),
  };
  return { repo: repo as unknown as Repo, docs, stages, audit, raw };
}

const users: Record<Role, User> = {
  admin: { id: 'u-admin', username: 'admin', displayName: 'Admin', role: 'admin', createdAt: '' },
  author: { id: 'u-author', username: 'author', displayName: 'Author', role: 'author', createdAt: '' },
  reviewer: { id: 'u-rev', username: 'reviewer', displayName: 'Reviewer', role: 'reviewer', createdAt: '' },
  viewer: { id: 'u-view', username: 'viewer', displayName: 'Viewer', role: 'viewer', createdAt: '' },
};

let server: Server;
let base: string;
let dataDir: string;
let fake: ReturnType<typeof fakeRepo>;

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'forge-intake-'));
  fake = fakeRepo();
  const ctx = {
    db: new DatabaseSync(':memory:'), repo: fake.repo, dataDir, rootDir: dataDir, port: 0,
    requireRole: (...roles: Role[]) => (req: Request, res: Response, next: NextFunction) => {
      const role = req.header('x-test-role') as Role | undefined;
      if (!role) return ctx.fail(res, 'unauthenticated', 'Sign in first.');
      if (roles.length && !roles.includes(role)) return ctx.fail(res, 'forbidden', 'Your role cannot do this.');
      next();
    },
    user: (req: Request) => users[req.header('x-test-role') as Role],
    fail: (res: Response, code: string, message: string, detail?: unknown) => { res.status(STATUS[code] ?? 500).json({ error: { code, message, detail } }); },
    project: (req: Request, res: Response) => { const p = fake.repo.getProject(String(req.params.p)); if (!p) ctx.fail(res, 'not-found', 'No such project.'); return p; },
    h: (fn: (req: Request, res: Response, next: NextFunction) => unknown) => (req: Request, res: Response, next: NextFunction) => {
      Promise.resolve(fn(req, res, next)).catch((e: Error) => ctx.fail(res, 'internal', e.message));
    },
    emit: () => {}, on: () => () => {},
  } as unknown as Ctx;
  const app = express();
  app.use(express.json());
  register(app, ctx);
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterAll(() => {
  server?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

async function upload(file: Buffer | string, name: string, fields: Record<string, string> = {}, role: Role = 'author') {
  const fd = new FormData();
  fd.append('file', new Blob([typeof file === 'string' ? file : new Uint8Array(file)]), name);
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  const res = await fetch(`${base}/projects/BVH/docs`, { method: 'POST', body: fd, headers: { 'x-test-role': role } });
  return { status: res.status, body: await res.json() as any };
}

describe('intake routes', () => {
  let brdId = '';

  it('uploads a BRD: parses, scrubs, detects, marks primary, moves the stage and audits', async () => {
    const r = await upload(await fx.brdDocx(), 'Eligibility BRD.docx');
    expect(r.status).toBe(201);
    brdId = r.body.doc.id;
    expect(r.body.doc).toMatchObject({ docType: 'brd', primary: true, currentVersion: 1, format: 'docx', projectId: 'p1' });
    expect(r.body.detection.signals.length).toBeGreaterThan(0);
    expect(r.body.version.sentenceCount).toBeGreaterThan(5);
    // the unscrubbed original is not kept on disk
    expect(existsSync(join(dataDir, 'uploads'))).toBe(false);
    expect(fake.raw.get(r.body.version.id)).toBe('');
    expect(fake.stages.get('intake')!.state).toBe('awaiting-approval');
    expect(fake.audit.at(-1)).toMatchObject({ action: 'intake.upload', projectId: 'p1', target: brdId, userId: 'u-author' });
  });

  it('a second BRD is not primary; a file layout with PII is scrubbed', async () => {
    const second = await upload(await fx.brdDocx(), 'Other BRD.docx');
    expect(second.body.doc.primary).toBe(false);
    const csv = 'Member Name,SSN,Date of Birth\nCasey Holloway,123-45-6789,03/14/1982\n';
    const r = await upload(csv, 'sample rows.csv', { docType: 'other' });
    expect(r.status).toBe(201);
    expect(r.body.doc.docType).toBe('other');
    expect(r.body.version.scrub.counts).toEqual({ name: 1, ssn: 1, dob: 1 });
    const s = await fetch(`${base}/projects/p1/docs/${r.body.doc.id}/versions/1/sentences`, { headers: { 'x-test-role': 'viewer' } });
    const sentences = await s.json() as Sentence[];
    expect(sentences[0].text).toBe('Member Name: [NAME-1]; SSN: [SSN-1]; Date of Birth: [DOB-1]');
    // nothing on disk keeps the original
    expect(existsSync(join(dataDir, 'uploads'))).toBe(false);
  });

  it('adds a version with docId and reads it back with outline, scrub and detection', async () => {
    const r = await upload(await fx.brdDocx(), 'Eligibility BRD v2.docx', { docId: brdId });
    expect(r.status).toBe(201);
    expect(r.body.doc).toMatchObject({ id: brdId, currentVersion: 2, primary: true });
    // the pipeline ripple module is optional: absent, the upload still succeeds without a ripple id
    if (r.body.rippleId !== undefined) expect(typeof r.body.rippleId).toBe('string');
    const v = await fetch(`${base}/projects/p1/docs/${brdId}/versions/2`, { headers: { 'x-test-role': 'reviewer' } });
    const body = await v.json() as any;
    expect(body.version).toBe(2);
    expect(body.outline.some((o: { title: string }) => o.title === '2.1 Eligibility')).toBe(true);
    expect(body.scrub).toHaveProperty('counts');
    expect(body.detection.docType).toBe('brd');
    expect(fake.audit.at(-1)).toMatchObject({ action: 'intake.version' });
  });

  it('calls the ripple module for a new version of the primary doc when it exists', async () => {
    const original = rippleModule.url;
    try {
      const ok = join(dataDir, 'ripple-ok.mjs');
      writeFileSync(ok, 'export async function proposeRipple(ctx, projectId, docId, from, to) { return { id: `RIP-${projectId}-${from}-${to}` }; }');
      rippleModule.url = pathToFileURL(ok).href;
      const r = await upload(await fx.brdDocx(), 'Eligibility BRD v3.docx', { docId: brdId });
      expect(r.status).toBe(201);
      expect(r.body.rippleId).toBe('RIP-p1-2-3');

      const bad = join(dataDir, 'ripple-bad.mjs');
      writeFileSync(bad, 'export function proposeRipple() { throw new Error("graph is busy"); }');
      rippleModule.url = pathToFileURL(bad).href;
      const r2 = await upload(await fx.brdDocx(), 'Eligibility BRD v4.docx', { docId: brdId });
      expect(r2.status).toBe(201);
      expect(r2.body.rippleId).toBeUndefined();
      expect(r2.body.rippleError).toMatch(/graph is busy/);

      rippleModule.url = pathToFileURL(join(dataDir, 'missing-ripple.ts')).href;
      const r3 = await upload(await fx.brdDocx(), 'Eligibility BRD v5.docx', { docId: brdId });
      expect(r3.status).toBe(201);
      expect(r3.body.rippleId).toBeUndefined();
      expect(r3.body.rippleError).toBeUndefined();
    } finally {
      rippleModule.url = original;
    }
  });

  it('lists documents and patches type and primary (clearing the old primary)', async () => {
    const list = await (await fetch(`${base}/projects/p1/docs`, { headers: { 'x-test-role': 'viewer' } })).json() as SourceDoc[];
    expect(list).toHaveLength(3);
    const other = list.find((d) => d.id !== brdId && d.docType === 'brd')!;
    const res = await fetch(`${base}/projects/p1/docs/${other.id}`, { method: 'PATCH', headers: { 'x-test-role': 'admin', 'content-type': 'application/json' }, body: JSON.stringify({ primary: true, docType: 'frd' }) });
    expect(res.status).toBe(200);
    expect(fake.docs.get(other.id)).toMatchObject({ primary: true, docType: 'frd', docTypeConfidence: 1 });
    expect(fake.docs.get(brdId)!.primary).toBe(false);
    const bad = await fetch(`${base}/projects/p1/docs/${other.id}`, { method: 'PATCH', headers: { 'x-test-role': 'admin', 'content-type': 'application/json' }, body: JSON.stringify({ docType: 'novel' }) });
    expect(bad.status).toBe(400);
  });

  it('uploads use scrub profile 2: staff names read from the file are not in the stored text, and the profile is recorded', async () => {
    const notes = readFileSync(new URL('../../../test-docs/01-eligibility-enrollment-feed/kickoff-notes.md', import.meta.url));
    const r = await upload(notes, 'kickoff-notes.md', { docType: 'meeting-notes' });
    expect(r.status).toBe(201);
    expect(r.body.version.scrub).toMatchObject({ profile: 2 });
    expect(r.body.version.scrub.staffNamesReplaced).toBeGreaterThan(0);
    expect(r.body.version.scrub.staffCaptureFailed).toBeUndefined();
    expect(r.body.version.scrub.pinnedFor).toBeUndefined();
    const s = await fetch(`${base}/projects/p1/docs/${r.body.doc.id}/versions/1/sentences`, { headers: { 'x-test-role': 'viewer' } });
    const text = (await s.json() as Sentence[]).map((x) => x.text).join('\n');
    for (const n of ['Jordan', 'Pike', 'Marisol', 'Venn', 'Owen', 'Marchetti', 'Renata', 'Folau', 'Graham', 'Whitlow', 'Theresa', 'Calloway', 'Desmond', 'Calvin']) expect(text).not.toMatch(new RegExp(`\\b${n}\\b`));
    expect(text).toContain('Facilitator: [Staff: Senior Business Analyst], Senior Business Analyst');
    expect(JSON.stringify(fake.audit)).not.toMatch(/Whitlow|Marchetti/);
  });

  it('records a version as names not removed when the stakeholder reader fails on it', async () => {
    const notes = readFileSync(new URL('../../../test-docs/01-eligibility-enrollment-feed/kickoff-notes.md', import.meta.url));
    captureFault.on = true;
    try {
      const r = await upload(notes, 'kickoff-notes-again.md', { docType: 'meeting-notes' });
      expect(r.status).toBe(201);
      expect(r.body.version.scrub).toMatchObject({ profile: 2, staffCaptureFailed: true });
      const { staffNameStatus } = await import('../scrub/scrub.ts');
      expect(staffNameStatus(r.body.version.scrub)).toBe('failed');
    } finally { captureFault.on = false; }
  });

  it('enforces roles', async () => {
    expect((await upload('text', 'a.txt', {}, 'reviewer')).status).toBe(403);
    expect((await upload('text', 'a.txt', {}, 'viewer')).status).toBe(403);
    const res = await fetch(`${base}/projects/p1/docs`, {});
    expect(res.status).toBe(401);
  });

  it('gives clear errors for unsupported, missing, unknown-doc and too-large uploads', async () => {
    const bad = await upload('x', 'diagram.pages');
    expect(bad.status).toBe(400);
    expect(bad.body.error.message).toMatch(/cannot read/);
    const missing = await fetch(`${base}/projects/p1/docs`, { method: 'POST', body: new FormData(), headers: { 'x-test-role': 'author' } });
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as any).error.message).toMatch(/form field named "file"/);
    const unknown = await upload('hello', 'a.txt', { docId: 'doc_missing' });
    expect(unknown.status).toBe(404);
    const big = await upload(Buffer.alloc(50 * 1024 * 1024 + 1, 97), 'huge.txt');
    expect(big.status).toBe(400);
    expect(big.body.error.message).toMatch(/50 MB/);
    const v404 = await fetch(`${base}/projects/p1/docs/${brdId}/versions/9`, { headers: { 'x-test-role': 'viewer' } });
    expect(v404.status).toBe(404);
  });

  it('sanitises file names for Windows', () => {
    expect(safeFileName('..\\..\\evil:name?.docx')).toBe('evil_name_.docx');
    expect(safeFileName('CON.txt')).toBe('_CON.txt');
  });
});
