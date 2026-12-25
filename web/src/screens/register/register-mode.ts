// The register mode of a project, read once and shared by the rail, the Register screen, Intake and the Jira stage
// (GET /api/projects/:p/register, server/src/routes/reqregister.ts). Also the Intake upload of a register workbook.
// The offline preview (VITE_MOCK=1) shows a small invented register from here.
import { useEffect, useState } from 'react';
import { ApiError, MOCK, request } from '../../api/client.ts';

/** The words the server answers with (server/src/reqregister/mode.ts); kept here so the screens say them first. */
export const MODEL_BLOCK_MESSAGE =
  'This is a register project. Its rows are kept word for word and no model is used in it, so this step is switched off.';
export const SHARED_JIRA_MESSAGE =
  'Shared Jira mode is on for this project: nothing is pushed to Jira from Document Forge. Download the CSV or Excel file instead.';
export const REGISTER_JIRA_NOTE = 'The Jira file of this project is made from the register.';

export interface RegisterModeFlags { register: boolean; sharedJira: boolean; teamLabel: string }

/**
 * The part of RegisterSummary (shared/reqregister.ts) the shell reads, plus two plain flags worked out from it:
 * `exists` (the server's `hasRegister`) and `pendingImport` (an upload waits in `pending`). `counts` keeps the numeric
 * counts only. Every other field passes through untouched.
 */
export interface RegisterSummaryLite {
  exists: boolean;
  mode: RegisterModeFlags;
  pendingImport: boolean;
  counts?: Record<string, number | undefined>;
  fileName?: string;
  rev?: number;
  [more: string]: unknown;
}

export const NO_REGISTER: RegisterSummaryLite = { exists: false, mode: { register: false, sharedJira: false, teamLabel: '' }, pendingImport: false, counts: {} };

const path = (p: string, rest = '') => `/projects/${encodeURIComponent(p)}/register${rest}`;

/** Reads the summary. A project with no register route yet (404) reads as "no register". */
export async function fetchRegisterSummary(key: string): Promise<RegisterSummaryLite> {
  if (MOCK) return preview(key);
  try {
    return normaliseSummary(await request<unknown>('GET', path(key)));
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return NO_REGISTER;
    throw e;
  }
}

export function normaliseSummary(s: unknown): RegisterSummaryLite {
  if (!s || typeof s !== 'object') return NO_REGISTER;
  const o = s as Record<string, unknown>;
  const m = (o.mode ?? {}) as Partial<RegisterModeFlags>;
  const counts: Record<string, number> = {};
  for (const [k, v] of Object.entries((o.counts ?? {}) as Record<string, unknown>)) if (typeof v === 'number' && Number.isFinite(v)) counts[k] = v;
  return {
    ...o,
    exists: !!(o.hasRegister ?? o.exists),
    pendingImport: !!(o.pending ?? o.pendingImport),
    counts,
    mode: { register: !!m.register, sharedJira: !!m.sharedJira, teamLabel: typeof m.teamLabel === 'string' ? m.teamLabel : '' },
  };
}

// ---------- one read per project, shared by every component that asks ----------
type Entry = { data?: RegisterSummaryLite; error?: string; at: number; ask?: Promise<void> };
const cache = new Map<string, Entry>();
const listeners = new Set<() => void>();
const tell = () => { for (const l of listeners) l(); };
const FRESH_MS = 15_000;

function load(key: string, force = false): Promise<void> {
  const e = cache.get(key);
  if (e?.ask) return e.ask;
  if (!force && e?.data && Date.now() - e.at < FRESH_MS) return Promise.resolve();
  const entry: Entry = e ?? { at: 0 };
  entry.ask = fetchRegisterSummary(key)
    .then((data) => { entry.data = data; entry.error = undefined; })
    .catch((err: unknown) => { entry.error = err instanceof Error ? err.message : String(err); })
    .finally(() => { entry.at = Date.now(); entry.ask = undefined; tell(); });
  cache.set(key, entry);
  return entry.ask;
}

/** Reads the register again (after an import or a change of mode) and updates every screen that shows it. */
export function refreshRegisterMode(key: string): Promise<void> { return load(key, true); }

export interface RegisterModeState {
  summary: RegisterSummaryLite;
  mode: RegisterModeFlags;
  loading: boolean;
  error?: string;
  refresh: () => Promise<void>;
}

export function useRegisterMode(key: string): RegisterModeState {
  const [, setTick] = useState(0);
  useEffect(() => {
    const l = () => setTick((n) => n + 1);
    listeners.add(l);
    if (key) void load(key);
    return () => { listeners.delete(l); };
  }, [key]);
  const e = key ? cache.get(key) : undefined;
  const summary = e?.data ?? NO_REGISTER;
  return { summary, mode: summary.mode, loading: !!key && !e?.data && !e?.error, error: e?.error, refresh: () => refreshRegisterMode(key) };
}

// ---------- Intake: sending a register workbook ----------
export interface RegisterImportResult { [k: string]: unknown }

/** Why these files cannot go to the register lane, or undefined when they can (exactly one .xlsx file). */
export function registerFilesProblem(names: string[]): string | undefined {
  if (!names.length) return undefined;
  if (names.length > 1) return 'Choose one workbook at a time while "This workbook is a requirements register" is ticked. Nothing was sent.';
  if (!/\.xlsx$/i.test(names[0].trim())) return 'A requirements register must be an Excel workbook (.xlsx). Nothing was sent. Untick the box to upload other documents.';
  return undefined;
}

/** POST /register/import with the workbook in the form field "file". Writes no rows; Set up shows what was read. */
export async function importRegister(key: string, file: File): Promise<RegisterImportResult> {
  if (MOCK) throw new ApiError('invalid', 'The offline preview does not read files. Run Document Forge with its server to import a register.', 400);
  const fd = new FormData();
  fd.append('file', file, file.name);
  const out = await request<RegisterImportResult>('POST', path(key, '/import'), fd);
  await refreshRegisterMode(key); // so the Register screen opens on what was just read, not a cached "no register"
  return out;
}

// ---------- offline preview data (invented) ----------
function preview(key: string): RegisterSummaryLite {
  return {
    exists: true,
    fileName: 'requirements-register.xlsx',
    pendingImport: false,
    rev: 3,
    // the modes are off here, so the offline preview's stages and Jira push path stay as they were; the rail shows
    // the Register entry because a register exists
    mode: { register: false, sharedJira: false, teamLabel: `team-${key.toLowerCase()}` },
    counts: { rows: 12, capabilities: 9, descoped: 2, flows: 3, features: 2 },
  };
}
