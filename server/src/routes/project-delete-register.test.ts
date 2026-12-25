// Deleting a project takes its register files with it (fixer D, finding 6): the kept workbook, flow files, baseline file
// and form template under <dataDir>/register/<projectId>/ are the client's own files, unscrubbed. The folder is removed
// only inside <dataDir>/register/ and only for the project's own id; a failure is logged and reported, never a crash.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { startHarness, type Harness } from '../decisions/test-fixtures.ts';
import { makeRegisterProject, seedRegister } from '../reqregister/fixture.ts';
import { registerDir } from '../reqregister/store.ts';
import { removeRegisterFolder } from '../reqregister/importer.ts';

let h: Harness;
beforeAll(async () => { h = await startHarness('projdel', ['reqregister']); }, 30_000);
afterAll(async () => { await h.close(); });

describe('deleting a project removes its register folder', () => {
  it('the kept workbook and the other register files go; another project\'s folder stays', async () => {
    const a = makeRegisterProject(h.ctx, 'Delete me');
    const b = makeRegisterProject(h.ctx, 'Keep me');
    await seedRegister(h.ctx, a.pid);
    await seedRegister(h.ctx, b.pid);
    const dirA = registerDir(h.dir, a.pid);
    mkdirSync(join(dirA, 'flows'), { recursive: true });
    writeFileSync(join(dirA, 'flows', 'FL-01.drawio'), '<mxfile/>');
    expect(readdirSync(dirA).length).toBeGreaterThan(1);
    const res = await h.call('DELETE', `/api/projects/${a.key}`, { as: 'admin' });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true });
    expect(existsSync(dirA)).toBe(false);
    expect(existsSync(registerDir(h.dir, b.pid))).toBe(true);
    const audit = h.ctx.db.prepare("select detail from audit where action = 'project.delete' and project_id = ?").get(a.pid) as { detail: string };
    expect(audit.detail).toBe('Delete me');
  });

  it('a project with no register folder deletes as before', async () => {
    const c = makeRegisterProject(h.ctx, 'No register');
    const res = await h.call('DELETE', `/api/projects/${c.key}`, { as: 'admin' });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true });
  });

  it('the guard: only a plain id, only inside <dataDir>/register/; a failure is reported, not thrown', () => {
    mkdirSync(join(h.dir, 'register'), { recursive: true });
    writeFileSync(join(h.dir, 'keep.txt'), 'x');
    for (const bad of ['', '..', '../..', 'a/../..', '.']) {
      expect(removeRegisterFolder(h.dir, bad)).toMatch(/not removed/);
    }
    expect(existsSync(join(h.dir, 'keep.txt'))).toBe(true);
    expect(existsSync(join(h.dir, 'register'))).toBe(true);
    expect(removeRegisterFolder(h.dir, 'no-such-project')).toBe(null);
    // a folder that cannot be removed: reported in plain words and logged
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mkdirSync(join(h.dir, 'register', 'p-locked'), { recursive: true });
    const out = removeRegisterFolder(h.dir, 'p-locked', () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); });
    expect(out).toBe('The register files of this project (folder register/p-locked in the data folder) could not be removed: EBUSY. Remove that folder by hand.');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(existsSync(join(h.dir, 'register', 'p-locked'))).toBe(true);
    warn.mockRestore();
  });
});
