// HTTP test for routes/storyboard.ts on a throwaway server (port 0): any signed-in role reads the storyboard, the
// roles and a role's home, and nothing changes; a slide export is a real file and is written to the audit log.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import type { HomeRole, RoleHome, Storyboard } from '../../../shared/storyboard.ts';
import { seedStoryboard } from '../storyboard/fixture.ts';
import { storyboard } from '../storyboard/build.ts';
import { register } from './storyboard.ts';

let dir: string; let server: Server; let base: string; let seed: ReturnType<typeof seedStoryboard>;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'forge-storyboard-routes-'));
  seed = seedStoryboard(dir);
  const app = express();
  await register(app, seed.ctx);
  await new Promise<void>((r) => { server = app.listen(0, '127.0.0.1', () => r()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(dir, { recursive: true, force: true });
});

const get = (path: string, role?: string) => fetch(base + path, { headers: role ? { 'x-test-role': role } : {} });
const P = '/api/projects/ELIG';
const snapshot = () => JSON.stringify([seed.repo.nodes(seed.project.id), seed.repo.edges(seed.project.id), seed.repo.stageRows]);

describe('storyboard', () => {
  it('is open to a viewer, matches the module and changes nothing', async () => {
    const before = snapshot();
    const res = await get(`${P}/storyboard`, 'viewer');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const sb = await res.json() as Storyboard;
    expect(sb).toEqual(JSON.parse(JSON.stringify(storyboard(seed.ctx, seed.project.id))));
    expect(sb.frames).toHaveLength(11);
    expect(snapshot()).toBe(before);
    expect(seed.repo.audits).toHaveLength(0);
  });
  it('needs a signed-in person and a known project', async () => {
    expect((await get(`${P}/storyboard`)).status).toBe(401);
    expect((await get('/api/projects/NOPE/storyboard', 'viewer')).status).toBe(404);
    expect((await get(`${P}/home`)).status).toBe(401);
    expect((await get('/api/projects/NOPE/home/roles', 'viewer')).status).toBe(404);
  });
});

describe('export', () => {
  it('sends a PowerPoint file a viewer can download, and writes the export to the audit log', async () => {
    const res = await get(`${P}/storyboard/export?format=pptx`, 'viewer');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/vnd.openxmlformats-officedocument.presentationml.presentation');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="ELIG-storyboard.pptx"');
    const zip = await JSZip.loadAsync(Buffer.from(await res.arrayBuffer()));
    expect(Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))).toHaveLength(12);
    const last = seed.repo.audits.at(-1)!;
    expect(last).toMatchObject({ action: 'storyboard.export', target: 'pptx', projectId: seed.project.id });
    expect(last.detail).toBe('Storyboard exported as PowerPoint (12 slides).');
  });
  it('sends a PDF', async () => {
    const res = await get(`${P}/storyboard/export?format=pdf`, 'reviewer');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(Buffer.from(await res.arrayBuffer()).subarray(0, 4).toString()).toBe('%PDF');
    expect(seed.repo.audits.at(-1)).toMatchObject({ action: 'storyboard.export', target: 'pdf' });
  });
  it('refuses an unknown format without writing anything', async () => {
    const n = seed.repo.audits.length;
    const res = await get(`${P}/storyboard/export?format=docx`, 'viewer');
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/format=pptx/);
    expect(seed.repo.audits).toHaveLength(n);
  });
});

describe('role home', () => {
  it('lists the roles with waiting counts that match each home page', async () => {
    const roles = await (await get(`${P}/home/roles`, 'viewer')).json() as HomeRole[];
    expect(roles.length).toBeGreaterThan(8);
    const eom = roles.find((r) => r.role === 'Enrollment Operations Manager')!;
    expect(eom).toEqual({ role: 'Enrollment Operations Manager', waiting: 2, source: 'questions' });
    for (const r of roles.slice(0, 4)) {
      const h = await (await get(`${P}/home?role=${encodeURIComponent(r.role)}`, 'viewer')).json() as RoleHome;
      expect(h.waiting, r.role).toHaveLength(r.waiting);
    }
  });
  it('leads with what waits on the role, urgent first', async () => {
    const h = await (await get(`${P}/home?role=${encodeURIComponent('enrollment operations manager')}`, 'viewer')).json() as RoleHome;
    expect(h.waiting.map((w) => w.id)).toEqual(['Q-01', 'Q-02']);
    expect(h.waiting[0].urgent).toBe(true);
    expect(h.headline).toMatch(/^2 things wait on you/);
  });
  it('gives the chooser only without a role, and a plain headline for a role with nothing waiting', async () => {
    expect((await (await get(`${P}/home`, 'viewer')).json() as RoleHome).headline).toBe('Choose your role to see what waits on you.');
    expect((await (await get(`${P}/home?role=Delivery%20Manager`, 'viewer')).json() as RoleHome).headline).toBe('Nothing waits on you right now.');
  });
});
