// Helpers for the register lane's e2e specs (32 to 36). Each spec makes its own project through the API and imports the
// synthetic register (test-docs/04-requirements-register/requirements-register.xlsx), so none of them needs 02-pipeline.
//
//   const key = await registerProject();                 // a new project with the register imported, as the author
//   const key = await registerProject({ confirm: false });  // uploaded and waiting on Set up, not imported
//   await signInAs(page, 'viewer');                       // the page as another role
//   await page.goto(registerUrl(key, 'rows'));
//
// Wave 2 (specs 37 to 40):
//   const key = await registerProject({ corrected: true }); // R-0012's blank requirement typed in: row ids stay R-0001 to R-0062
//   const gate = await openGate(key);                     // every error fixed in Forge, the warnings acknowledged
//   FLOW_FILE_PATHS, BASELINE_FILE_PATH                    // the wave 2 files of the pack
//   await uploadFile(key, '/register/flows/files', FLOW_FILE_PATHS['FL-01-enrollment-intake.drawio']);
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import ExcelJS from 'exceljs';
import { expect, type APIRequestContext, type APIResponse, type BrowserContext, type Page } from '@playwright/test';
import { api, baseURL, E2E, stateFile } from './helpers.ts';
import type { Role } from './global-setup.ts';

export { api, baseURL };
export type { Role };

export const REGISTER_FILE = join(E2E.root, 'test-docs', '04-requirements-register', 'requirements-register.xlsx');
export const TEMPLATE_FILE = join(E2E.root, 'test-docs', '04-requirements-register', 'feature-form-template.docx');
const PACK = join(E2E.root, 'test-docs', '04-requirements-register');
/** The wave 2 flow files of the pack (three named after Flow Inventory entries, one that matches no flow). */
export const FLOW_FILE_NAMES = ['FL-01-enrollment-intake.drawio', 'FL-04-credentialing.drawio', 'FL-06-referral.drawio', 'whiteboard-sketch.drawio'] as const;
export const FLOW_FILE_PATHS: Record<(typeof FLOW_FILE_NAMES)[number], string> = Object.fromEntries(FLOW_FILE_NAMES.map((n) => [n, join(PACK, 'flows', n)])) as Record<(typeof FLOW_FILE_NAMES)[number], string>;
/** The current-system baseline workbook of the pack (sheet "Current system", header on row 3: Key, Summary, Description, Feature). */
export const BASELINE_FILE_PATH = join(PACK, 'current-system-baseline.xlsx');

/** Rows, capabilities and flows the synthetic register holds (see its ANSWER-KEY.md). */
export const REGISTER_COUNTS = { rows: 62, capabilities: 30, descoped: 4, flows: 8, undecided: 2 };

export const registerUrl = (key: string, tab = 'setup') => `/#/p/${key}/register/${tab}`;

/** A project key no other spec or run has used: R plus the time and a counter, at most 10 characters. */
let seq = 0;
export function uniqueKey(prefix = 'R'): string {
  const t = (Date.now() % 1e7).toString(36).toUpperCase();
  seq = (seq + 1) % 36;
  return `${prefix}${t}${seq.toString(36).toUpperCase()}`.slice(0, 10);
}

/** Creates an empty project as the given role (author or admin) and returns its key. */
export async function createProject(name = 'Register e2e', as: Role = 'author', ctx?: APIRequestContext): Promise<string> {
  const c = ctx ?? await api(as);
  const key = uniqueKey();
  const r = await c.post('/api/projects', { data: { name, key } });
  expect(r.ok(), `create project: ${r.status()} ${await r.text()}`).toBeTruthy();
  const body = await r.json() as { key: string };
  if (!ctx) await c.dispose();
  return body.key;
}

/** Uploads a workbook to /register/import and returns the preview. */
export async function uploadRegister(key: string, opts: { as?: Role; file?: string; name?: string; ctx?: APIRequestContext } = {}): Promise<any> {
  const c = opts.ctx ?? await api(opts.as ?? 'author');
  const file = opts.file ?? REGISTER_FILE;
  const r = await c.post(`/api/projects/${key}/register/import`, {
    multipart: { file: { name: opts.name ?? 'requirements-register.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: readFileSync(file) } },
  });
  expect(r.status(), `upload register: ${r.status()} ${await r.text()}`).toBe(201);
  const preview = await r.json();
  if (!opts.ctx) await c.dispose();
  return preview;
}

/** Confirms the pending import and returns { result, summary }. */
export async function confirmRegister(key: string, as: Role = 'author', ctx?: APIRequestContext): Promise<any> {
  const c = ctx ?? await api(as);
  const r = await c.post(`/api/projects/${key}/register/import/confirm`);
  expect(r.ok(), `confirm register: ${r.status()} ${await r.text()}`).toBeTruthy();
  const out = await r.json();
  if (!ctx) await c.dispose();
  return out;
}

/**
 * A new project with the synthetic register uploaded and (unless confirm is false) imported. Returns the key.
 * `corrected: true` imports the corrected copy instead (R-0012's requirement typed into Final Requirement), so the one
 * error that cannot be fixed in Document Forge is gone from the start and openGate keeps every row id.
 */
export async function registerProject(opts: { name?: string; as?: Role; confirm?: boolean; corrected?: boolean } = {}): Promise<string> {
  const as = opts.as ?? 'author';
  const c = await api(as);
  try {
    const key = await createProject(opts.name ?? 'Dental register e2e', as, c);
    await uploadRegister(key, { ctx: c, ...(opts.corrected ? { file: await correctedRegisterFile() } : {}) });
    if (opts.confirm !== false) {
      const out = await confirmRegister(key, as, c);
      expect(out.summary.counts.rows).toBe(REGISTER_COUNTS.rows);
    }
    return key;
  } finally {
    await c.dispose();
  }
}

/** The register summary of a project. */
export async function registerSummary(key: string, as: Role = 'viewer'): Promise<any> {
  const c = await api(as);
  const r = await c.get(`/api/projects/${key}/register`);
  expect(r.ok()).toBeTruthy();
  const out = await r.json();
  await c.dispose();
  return out;
}

/** The requirement typed into R-0012's blank cell by the corrected copy (the same words spec 35 uses). */
export const CORRECTED_REQUIREMENT = "The system shall keep each member's preferred language for letters.";

/**
 * The synthetic workbook with R-0012's blank Final Requirement (cell D15) filled with CORRECTED_REQUIREMENT, written to
 * a temporary file; every other cell as in the pack. Its rows import as R-0001 to R-0062, the same ids.
 */
export async function correctedRegisterFile(): Promise<string> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(readFileSync(REGISTER_FILE) as unknown as ArrayBuffer);
  const sheet = wb.getWorksheet('Register')!;
  expect(sheet.getCell('D15').text, 'R-0012 has a blank requirement in the pack').toBe('');
  sheet.getCell('D15').value = CORRECTED_REQUIREMENT;
  const out = join(mkdtempSync(join(tmpdir(), 'forge-reg-')), 'requirements-register.xlsx');
  writeFileSync(out, Buffer.from(await wb.xlsx.writeBuffer()));
  return out;
}

/** GET /register/check as a role. */
export async function registerCheck(key: string, as: Role = 'viewer'): Promise<any> {
  const c = await api(as);
  const r = await c.get(`/api/projects/${key}/register/check`);
  expect(r.ok(), `check: ${r.status()}`).toBeTruthy();
  const out = await r.json();
  await c.dispose();
  return out;
}

/**
 * Opens the Jira file gate of a register project the way a team would, through the routes, re-reading rev before each
 * write: if R-0012's requirement is blank, the corrected copy is imported as a replacement (R-0012 then goes and the
 * filled row gets a new id, R-0063: use registerProject({ corrected: true }) to keep the ids); Solution spellings
 * normalised; each Solution that is not one of the three set to Dev; rows under a descoped capability (R-0016, R-0018)
 * left out of Jira; every row still in error (no usable capability: R-0019, R-0040, R-0062) moved to 2.1, as spec 35
 * does; then the open warnings
 * acknowledged by the reviewer. Returns the check afterwards (gate state passes-with-warnings, or passes).
 */
export async function openGate(key: string, as: Role = 'author'): Promise<any> {
  const c = await api(as);
  const post = async (path: string, data: unknown): Promise<any> => {
    const r = await c.post(`/api/projects/${key}${path}`, { data });
    expect(r.ok(), `${path}: ${r.status()} ${await r.text()}`).toBeTruthy();
    return r.json();
  };
  try {
    let r = await registerCheck(key);
    if (r.open.some((f: any) => f.rule === 'requirement-blank')) {
      await uploadRegister(key, { ctx: c, file: await correctedRegisterFile() });
      await confirmRegister(key, as, c);
      r = await registerCheck(key);
    }
    if (r.open.some((f: any) => f.rule === 'solution-spelling')) { await post('/register/rows/normalise-solution', { rev: r.rev }); r = await registerCheck(key); }
    for (const f of r.open.filter((x: any) => x.rule === 'solution-unknown')) {
      r = await registerCheck(key);
      await post('/register/rows/solution', { ids: f.rowIds, solution: 'Dev', rev: r.rev });
    }
    r = await registerCheck(key);
    const undecided = [...new Set(r.open.filter((f: any) => f.rule === 'descoped-undecided').flatMap((f: any) => f.rowIds as string[]))];
    if (undecided.length) { await post('/register/rows/decision', { ids: undecided, action: 'exclude', rev: r.rev }); r = await registerCheck(key); }
    const misplaced = [...new Set(r.open.filter((f: any) => f.severity === 'error').flatMap((f: any) => f.rowIds as string[]))];
    if (misplaced.length) { await post('/register/rows/decision', { ids: misplaced, action: 'move', capability: '2.1', rev: r.rev }); r = await registerCheck(key); }
    const left = r.open.filter((f: any) => f.severity === 'error');
    expect(left.map((f: any) => `${f.rule} ${f.rowIds.join(',')}`), 'errors openGate cannot fix').toEqual([]);
    if (r.gate.state === 'needs-acknowledging') {
      const rc = await api('reviewer');
      const a = await rc.post(`/api/projects/${key}/register/check/acknowledge`, { data: { warningsHash: r.gate.warningsHash } });
      expect(a.ok(), `acknowledge: ${a.status()} ${await a.text()}`).toBeTruthy();
      await rc.dispose();
      r = await registerCheck(key);
    }
    expect(['passes', 'passes-with-warnings']).toContain(r.gate.state);
    return r;
  } finally {
    await c.dispose();
  }
}

/** Uploads a file to a register route as multipart (form field "file") and returns the response, whatever its status. */
export async function uploadFile(key: string, subPath: string, file: string, opts: { as?: Role; name?: string; mimeType?: string; fields?: Record<string, string> } = {}): Promise<{ status: number; json: any }> {
  const c = await api(opts.as ?? 'author');
  const r: APIResponse = await c.post(`/api/projects/${key}${subPath}`, {
    multipart: { ...(opts.fields ?? {}), file: { name: opts.name ?? basename(file), mimeType: opts.mimeType ?? 'application/octet-stream', buffer: readFileSync(file) } },
  });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = text; }
  await c.dispose();
  return { status: r.status(), json };
}

/**
 * Signs the page in as a role by loading that role's saved session (made once by global-setup, so the login limiter
 * is not hit). Call before the first page.goto, or reload after.
 */
export async function signInAs(page: Page, role: Role): Promise<void> {
  const state = JSON.parse(readFileSync(stateFile(role), 'utf8')) as { cookies: Parameters<BrowserContext['addCookies']>[0] };
  await page.context().clearCookies();
  await page.context().addCookies(state.cookies);
}
