// Sample project loader (SPEC section 8: POST /projects/sample). Loads the synthetic Harborview sample from
// samples/eligibility-intake through the same intake code path as an upload, adds the second BRD version, and
// loads the recorded test results run by run.
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Express } from 'express';
import type { Ctx } from '../context.ts';
import { WRITE, REVIEW } from '../context.ts';
import type { Project, SourceDoc, TestRunSummary } from '../../../shared/types.ts';
import { ingestDocument, IntakeError } from './intake.ts';
import { ingestReport } from '../results/ingest.ts';
import { ensureResultTables, listRuns } from '../results/store.ts';
import { presentStages } from './present.ts';

export const SAMPLE_DIR_NAME = 'eligibility-intake';

export interface SampleFile { file: string; docType: string; format: string; primary?: boolean; version?: number; title: string }
export interface SampleManifest {
  name: string; key: string; description: string; synthetic: boolean;
  files: SampleFile[];
  laterVersions: (SampleFile & { versionOf: string; changes?: string })[];
  results: { dir: string; manifest: string; testIdPattern: string; note?: string };
}
export interface SampleResultEntry { file: string; date: string; ranAt: string; format: string; label: string }

export function sampleDir(ctx: Pick<Ctx, 'rootDir'>): string {
  return join(ctx.rootDir, 'samples', SAMPLE_DIR_NAME);
}

export function readManifest(ctx: Pick<Ctx, 'rootDir'>): SampleManifest {
  const path = join(sampleDir(ctx), 'sample.json');
  if (!existsSync(path)) throw new IntakeError('not-found', 'The sample project files are missing from this installation (samples/eligibility-intake/sample.json).');
  return JSON.parse(readFileSync(path, 'utf8')) as SampleManifest;
}

export function readResultsManifest(ctx: Pick<Ctx, 'rootDir'>, m: SampleManifest): SampleResultEntry[] {
  const path = join(sampleDir(ctx), m.results.manifest);
  if (!existsSync(path)) return [];
  return JSON.parse(readFileSync(path, 'utf8')) as SampleResultEntry[];
}

/** Stable document ids for the sample, so every load of it produces the same graph. */
function sampleDocId(key: string, i: number): string {
  return `doc_${key.toLowerCase()}_${String(i + 1).padStart(2, '0')}`;
}

function sampleDoc(ctx: Ctx, project: Project, file: string): SourceDoc | undefined {
  const name = basename(file);
  return ctx.repo.listDocs(project.id).find((d) => d.name === name);
}

/** Create (or return, or with reset recreate) the sample project and ingest every version-1 file. */
export async function loadSample(ctx: Ctx, by: Parameters<typeof ingestDocument>[3], opts: { reset?: boolean } = {}): Promise<{ project: Project; created: boolean; docs: SourceDoc[] }> {
  const m = readManifest(ctx);
  const existing = ctx.repo.getProject(m.key);
  if (existing && !opts.reset) return { project: existing, created: false, docs: ctx.repo.listDocs(existing.id) };
  if (existing) {
    ctx.repo.deleteProject(existing.id);
    ctx.repo.audit({ userId: by.id, userName: by.displayName, action: 'sample.reset', target: m.key, detail: `The sample project ${m.key} was deleted so it can be loaded again.` });
  }
  const project = ctx.repo.createProject({ name: m.name, key: m.key, description: m.description, sample: true }, by.id);
  const dir = sampleDir(ctx);
  // Space the upload times one second apart, oldest first, so documents always sort in manifest order.
  const base = Date.now() - m.files.length * 1000;
  for (const [i, f] of m.files.entries()) {
    const path = join(dir, f.file);
    if (!existsSync(path)) throw new IntakeError('not-found', `The sample file ${f.file} is missing from this installation.`);
    await ingestDocument(ctx, project, {
      buffer: readFileSync(path), fileName: basename(f.file), docType: f.docType, newDocId: sampleDocId(m.key, i),
      primary: f.primary === true, now: new Date(base + i * 1000).toISOString(),
      // Pinned to scrub profile 1: the sample is synthetic and its recorded model calls were made with profile 1
      // text, matched byte for byte. Real uploads use the current profile, which also removes staff names.
      scrubProfile: 1, pinnedFor: 'sample',
    }, by);
  }
  ctx.repo.audit({ userId: by.id, userName: by.displayName, projectId: project.id, action: 'sample.load', target: m.key, detail: `Loaded the sample project with ${m.files.length} documents.` });
  return { project: ctx.repo.getProject(project.id)!, created: true, docs: ctx.repo.listDocs(project.id) };
}

/** Upload the later version of the primary document (BRD v2), which proposes a change ripple. */
export async function loadSampleV2(ctx: Ctx, project: Project, by: Parameters<typeof ingestDocument>[3]) {
  const m = readManifest(ctx);
  const later = m.laterVersions[0];
  if (!later) throw new IntakeError('not-found', 'The sample has no later document version to upload.');
  const doc = sampleDoc(ctx, project, later.versionOf);
  if (!doc) throw new IntakeError('invalid', `This project has no document "${basename(later.versionOf)}" to add version ${later.version ?? 2} to. Load the sample first.`);
  if (doc.currentVersion >= (later.version ?? 2)) {
    throw new IntakeError('invalid', `"${doc.name}" is already at version ${doc.currentVersion}, so version ${later.version ?? 2} has been loaded.`);
  }
  const path = join(sampleDir(ctx), later.file);
  // Profile 1 pinned, as in loadSample: the change ripple replays recorded calls too.
  return ingestDocument(ctx, project, { buffer: readFileSync(path), fileName: basename(later.file), docId: doc.id, scrubProfile: 1, pinnedFor: 'sample' }, by);
}

function sampleRuns(ctx: Ctx, project: Project): TestRunSummary[] {
  ensureResultTables(ctx.db);
  return listRuns(ctx.db, project.id).filter((r) => r.source === 'sample');
}

/** Ingest recorded result files 1..through (default all), skipping the ones already loaded. */
export function loadSampleResults(ctx: Ctx, project: Project, byId: string, through?: number) {
  const m = readManifest(ctx);
  const entries = readResultsManifest(ctx, m);
  const n = through === undefined ? entries.length : Math.max(0, Math.min(entries.length, Math.floor(through)));
  const loaded = new Set(sampleRuns(ctx, project).map((r) => r.label));
  const added: TestRunSummary[] = [];
  let skipped = 0;
  for (const e of entries.slice(0, n)) {
    if (loaded.has(e.label)) { skipped++; continue; }
    const content = readFileSync(join(sampleDir(ctx), m.results.dir, e.file), 'utf8');
    added.push(ingestReport(ctx, project, content, { source: 'sample', label: e.label, fileName: e.file, ranAt: e.ranAt, by: byId }));
  }
  return { added, skipped, loaded: sampleRuns(ctx, project).length, total: entries.length };
}

export function sampleState(ctx: Ctx, project: Project) {
  const m = readManifest(ctx);
  const docs = ctx.repo.listDocs(project.id);
  const files = m.files.map((f) => {
    const d = docs.find((x) => x.name === basename(f.file));
    return { file: f.file, docType: f.docType, loaded: !!d, docId: d?.id, currentVersion: d?.currentVersion };
  });
  const later = m.laterVersions[0];
  const primary = later ? docs.find((d) => d.name === basename(later.versionOf)) : undefined;
  const entries = readResultsManifest(ctx, m);
  const runs = sampleRuns(ctx, project);
  const loadedLabels = new Set(runs.map((r) => r.label));
  return {
    project: { id: project.id, key: project.key, name: project.name },
    files,
    allFilesLoaded: files.every((f) => f.loaded),
    v2: later ? { file: later.file, loaded: !!primary && primary.currentVersion >= (later.version ?? 2) } : null,
    results: {
      total: entries.length,
      loaded: runs.length,
      runs: entries.map((e, i) => ({ run: i + 1, label: e.label, ranAt: e.ranAt, format: e.format, loaded: loadedLabels.has(e.label) })),
    },
    stages: presentStages(ctx.db, ctx.repo.stages(project.id)),
  };
}

// The recorded runs and the second BRD version belong to the shipped sample. Loading them into a real project would
// mix the sample's history into that project's evidence, so these routes refuse every project but the sample.
export const NOT_SAMPLE_RESULTS = 'This is not the sample project. The recorded sample runs can only be loaded into the sample project. Record this project\'s own results on Test progress instead.';
export const NOT_SAMPLE_V2 = 'This is not the sample project, so there is no sample version 2 to use. Upload the new version of your own document instead.';

export function register(app: Express, ctx: Ctx): void {
  const write = ctx.requireRole(...WRITE);
  const fail = (res: Parameters<Ctx['fail']>[0], e: unknown) => {
    if (e instanceof IntakeError) return ctx.fail(res, e.code, e.message);
    throw e;
  };

  app.post('/api/projects/sample', write, ctx.h(async (req, res) => {
    const reset = (req.body ?? {}).reset === true;
    try {
      const out = await loadSample(ctx, ctx.user(req), { reset });
      res.status(out.created ? 201 : 200).json({ ...out.project, created: out.created, docs: out.docs });
    } catch (e) { fail(res, e); }
  }));

  app.post('/api/projects/:p/sample/v2', write, ctx.h(async (req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    if (!project.sample) return ctx.fail(res, 'invalid', NOT_SAMPLE_V2);
    try { res.status(201).json(await loadSampleV2(ctx, project, ctx.user(req))); } catch (e) { fail(res, e); }
  }));

  app.post('/api/projects/:p/sample/results', ctx.requireRole(...REVIEW), ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    if (!project.sample) return ctx.fail(res, 'invalid', NOT_SAMPLE_RESULTS);
    const raw = (req.body ?? {}).through;
    if (raw !== undefined && (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0)) {
      return ctx.fail(res, 'invalid', '"through" must be a run number of 0 or more, for example 6 to load runs 1 to 6.');
    }
    try {
      const out = loadSampleResults(ctx, project, ctx.user(req).id, raw as number | undefined);
      res.json({ added: out.added.length, skipped: out.skipped, loaded: out.loaded, total: out.total, runs: out.added });
    } catch (e) { fail(res, e); }
  }));

  app.get('/api/projects/:p/sample/state', ctx.requireRole(), ctx.h((req, res) => {
    const project = ctx.project(req, res); if (!project) return;
    if (!project.sample) return ctx.fail(res, 'invalid', 'This is not the sample project, so it has no recorded sample history.');
    try { res.json(sampleState(ctx, project)); } catch (e) { fail(res, e); }
  }));
}

export default register;
