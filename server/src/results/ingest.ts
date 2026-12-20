// The four ways results arrive: upload, POST with a token, the watched inbox folder, and manual entry.
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { readdirSync, readFileSync, statSync, mkdirSync, renameSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Ctx } from '../context.ts';
import type { Project, TestRunSummary, TestData, ResultStatus } from '../../../shared/types.ts';
import { parseReport, detectFormat, ReportError, type ReportFormat } from './parsers.ts';
import { ensureResultTables, insertRun, runOrigin, type NewResult } from './store.ts';

/** A request the user can fix: shown as an 'invalid' ApiError. */
export class InvalidInput extends Error {}

function activeTestIds(ctx: Ctx, projectId: string): Set<string> {
  return new Set(ctx.repo.nodes(projectId, { kind: 'test' }).filter((t) => t.status !== 'retired').map((t) => t.id));
}

export interface IngestOptions {
  source: TestRunSummary['source']; label?: string; fileName?: string; ranAt?: string; by?: string;
  /** 'reference' when the report comes from the generated project running against its reference validator. */
  origin?: TestRunSummary['origin'];
}

/** Parse a report (format auto-detected), match results to test cases and store the run. */
export function ingestReport(ctx: Ctx, project: Project, content: string, opts: IngestOptions): TestRunSummary {
  ensureResultTables(ctx.db);
  let format: ReportFormat;
  try { format = detectFormat(content); } catch (err) {
    throw new InvalidInput(`${opts.fileName ? `${opts.fileName}: ` : ''}${(err as Error).message}`);
  }
  let parsed;
  try { parsed = parseReport(content, format); } catch (err) {
    if (err instanceof ReportError) throw new InvalidInput(`${opts.fileName ? `${opts.fileName}: ` : ''}${err.message}`);
    throw err;
  }
  const known = activeTestIds(ctx, project.id);
  const results: NewResult[] = parsed.results.map((r) => ({
    testId: r.tcId && known.has(r.tcId) ? r.tcId : undefined, name: r.name, status: r.status, durationMs: r.durationMs, message: r.message,
  }));
  const ranAt = validIso(opts.ranAt) ?? parsed.ranAt ?? new Date().toISOString();
  const label = (opts.label ?? '').trim() || defaultLabel(format, opts.fileName);
  const origin = runOrigin(opts.origin);
  const run = insertRun(ctx.db, { projectId: project.id, source: opts.source, format, label: label.slice(0, 200), ranAt, origin }, results);
  ctx.repo.audit({ userId: opts.by ?? 'system', projectId: project.id, action: 'results.ingest', target: run.id, detail: `${format} via ${opts.source}${origin === 'reference' ? ' from the reference validator' : ''}: ${run.total} results, ${run.unmatched} unmatched` });
  ctx.emit(`results:${project.id}`, { runId: run.id });
  return run;
}

function defaultLabel(format: ReportFormat, fileName?: string): string {
  const kind = { junit: 'JUnit report', 'playwright-json': 'Playwright report', 'cucumber-json': 'Cucumber report' }[format];
  return fileName ? `${kind} ${fileName}` : kind;
}
function validIso(s?: string): string | undefined {
  if (!s) return undefined;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

// ---------- ingest token ----------
// Only a SHA-256 hash of the token is stored. The token itself is shown once, when it is issued (first use or rotate);
// after that the app can only say that one exists. Tokens stored in plain text by earlier builds are hashed in place
// the first time the server starts (hashStoredIngestTokens), and keep working.
const tokenName = (projectId: string) => `ingest-token:${projectId}`;
const hashName = (projectId: string) => `ingest-token-hash:${projectId}`;
const tokenHash = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex');

/** Issue a new token, store its hash, and return the token (the only time it is available). */
function issue(ctx: Ctx, project: Project): string {
  const token = randomBytes(24).toString('base64url');
  ctx.repo.setSetting(hashName(project.id), tokenHash(token));
  ctx.repo.setSetting(tokenName(project.id), '');
  return token;
}

/** Hash any plain token left by an earlier build. Safe to run on every start. */
export function hashStoredIngestTokens(ctx: Ctx): number {
  let n = 0;
  for (const p of ctx.repo.listProjects()) {
    const plain = ctx.repo.getSetting<string>(tokenName(p.id), '');
    if (!plain) continue;
    ctx.repo.setSetting(hashName(p.id), tokenHash(plain));
    ctx.repo.setSetting(tokenName(p.id), '');
    n++;
  }
  return n;
}

export function hasIngestToken(ctx: Ctx, project: Project): boolean {
  return !!ctx.repo.getSetting<string>(hashName(project.id), '') || !!ctx.repo.getSetting<string>(tokenName(project.id), '');
}

/**
 * The project's ingest token when it is issued now (none existed), else undefined: a stored token cannot be shown
 * again because only its hash is kept. Rotate to get a new one.
 */
export function ingestToken(ctx: Ctx, project: Project): string | undefined {
  if (hasIngestToken(ctx, project)) return undefined;
  return issue(ctx, project);
}
export function rotateIngestToken(ctx: Ctx, project: Project): string {
  return issue(ctx, project);
}
/** Constant-time comparison of hashes. False when no token has been issued yet. */
export function verifyIngestToken(ctx: Ctx, project: Project, presented: string | undefined): boolean {
  let expected = ctx.repo.getSetting<string>(hashName(project.id), '');
  const plain = ctx.repo.getSetting<string>(tokenName(project.id), '');
  if (!expected && plain) expected = tokenHash(plain); // an earlier build's plain token, before the start-up hashing ran
  if (!expected || !presented) return false;
  const a = Buffer.from(expected, 'hex');
  const b = createHash('sha256').update(presented, 'utf8').digest();
  return a.length === b.length && timingSafeEqual(a, b);
}

// ---------- manual entry ----------
export interface ManualEntry { testId: string; status: string; note?: string }
const MANUAL_STATUSES: ResultStatus[] = ['passed', 'failed', 'blocked', 'skipped'];

export function recordManualResults(ctx: Ctx, project: Project, by: string, input: { label?: string; ranAt?: string; results?: ManualEntry[] }): TestRunSummary {
  ensureResultTables(ctx.db);
  const entries = Array.isArray(input?.results) ? input.results : [];
  if (!entries.length) throw new InvalidInput('Add at least one result before saving.');
  const problems: string[] = [];
  const results: NewResult[] = [];
  entries.forEach((e, i) => {
    const row = `Row ${i + 1}`;
    const test = e && typeof e.testId === 'string' ? ctx.repo.node<TestData>(project.id, e.testId.trim()) : undefined;
    if (!test || test.kind !== 'test' || test.status === 'retired') { problems.push(`${row}: ${e?.testId ? `"${e.testId}" is not an active test case in this project.` : 'choose a test case.'}`); return; }
    if (!MANUAL_STATUSES.includes(e.status as ResultStatus)) { problems.push(`${row}: the status must be passed, failed, blocked or skipped.`); return; }
    const note = typeof e.note === 'string' ? e.note.trim() : '';
    if (e.status === 'blocked' && !note) { problems.push(`${row}: say what is blocking ${test.id} in the note.`); return; }
    results.push({ testId: test.id, name: `${test.id} ${test.title}`, status: e.status as ResultStatus, durationMs: 0, message: note || undefined });
  });
  if (problems.length) throw new InvalidInput(problems.join(' '));
  const ranAt = validIso(input.ranAt) ?? new Date().toISOString();
  const label = (input.label ?? '').trim() || `Manual entry ${ranAt.slice(0, 10)}`;
  const run = insertRun(ctx.db, { projectId: project.id, source: 'manual', format: 'manual', label: label.slice(0, 200), ranAt }, results);
  ctx.repo.audit({ userId: by, projectId: project.id, action: 'results.manual', target: run.id, detail: `${results.length} manual results` });
  ctx.emit(`results:${project.id}`, { runId: run.id });
  return run;
}

// ---------- watched folder ----------
export interface InboxOutcome { projectKey: string; file: string; ok: boolean; runId?: string; error?: string }

function stamp(): string { return new Date().toISOString().replace(/[:.]/g, '-'); }
function moveTo(dir: string, from: string, name: string): string {
  mkdirSync(dir, { recursive: true });
  let target = join(dir, name);
  if (existsSync(target)) target = join(dir, `${stamp()}-${name}`);
  renameSync(from, target);
  return target;
}

/**
 * Process every file in data/inbox/<projectKey>/. Ingested files move to processed/, unreadable ones
 * to failed/ with a .error.txt beside them. Files changed in the last `minAgeMs` are left for the next
 * poll so a half-copied report is not read.
 */
export function pollInbox(ctx: Ctx, opts: { minAgeMs?: number; now?: number } = {}): InboxOutcome[] {
  const minAge = opts.minAgeMs ?? 2000;
  const now = opts.now ?? Date.now();
  const root = join(ctx.dataDir, 'inbox');
  mkdirSync(root, { recursive: true });
  const out: InboxOutcome[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const project = ctx.repo.getProject(entry.name);
    if (!project) continue;
    const dir = join(root, entry.name);
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      if (!f.isFile() || f.name.startsWith('.') || f.name.endsWith('.error.txt')) continue;
      const path = join(dir, f.name);
      let st;
      try { st = statSync(path); } catch { continue; }
      if (minAge > 0 && now - st.mtimeMs < minAge) continue;
      try {
        const content = readFileSync(path, 'utf8');
        const run = ingestReport(ctx, project, content, { source: 'watch', fileName: f.name, label: `Inbox ${f.name}` });
        moveTo(join(dir, 'processed'), path, f.name);
        out.push({ projectKey: entry.name, file: f.name, ok: true, runId: run.id });
      } catch (err) {
        const message = (err as Error).message || String(err);
        try {
          const moved = moveTo(join(dir, 'failed'), path, f.name);
          writeFileSync(`${moved}.error.txt`, `${message}\n`, 'utf8');
        } catch { /* the file stays; it will be retried */ }
        out.push({ projectKey: entry.name, file: f.name, ok: false, error: message });
      }
    }
  }
  return out;
}

let watcher: ReturnType<typeof setInterval> | undefined;
/** Poll the inbox every 5 seconds (fs.readdir polling: fs.watch is unreliable on Windows shares). */
export function startInboxWatcher(ctx: Ctx, intervalMs = 5000): () => void {
  if (watcher) clearInterval(watcher);
  let busy = false;
  watcher = setInterval(() => {
    if (busy) return;
    busy = true;
    try { pollInbox(ctx); } catch (err) { console.error(`Inbox poll failed: ${(err as Error).message}`); } finally { busy = false; }
  }, intervalMs);
  watcher.unref?.();
  return stopInboxWatcher;
}
export function stopInboxWatcher(): void {
  if (watcher) clearInterval(watcher);
  watcher = undefined;
}
