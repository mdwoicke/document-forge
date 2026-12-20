// Exports the recordings a live run used into a sample's recordings folder (the format the mock provider
// imports on start), keeping only the current prompt version of each stage.
//
//   node scripts/export-recordings.ts --db <data dir>/forge.db [--out samples/eligibility-intake/recordings] [--clean]
//
// --clean empties the output folder first, so recordings from older prompt versions do not linger.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fileName, type Recording } from '../server/src/providers/recordings.ts';
import * as extract from '../server/src/pipeline/stages/extract.ts';
import * as quality from '../server/src/pipeline/stages/quality.ts';
import * as design from '../server/src/pipeline/stages/design.ts';
import * as backlog from '../server/src/pipeline/stages/backlog.ts';
import * as tests from '../server/src/pipeline/stages/tests.ts';
import * as techspec from '../server/src/pipeline/stages/techspec.ts';

export const CURRENT_VERSIONS = new Set([extract, quality, design, backlog, tests, techspec].map((m) => m.promptVersion));

export function exportCurrent(dbPath: string, out: string, clean = false): { written: number; skipped: number; byVersion: Record<string, number> } {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const rows = db.prepare('select * from recordings order by created_at asc, key asc').all() as Record<string, string>[];
  db.close();
  if (clean && existsSync(out)) for (const f of readdirSync(out).filter((n) => n.endsWith('.json'))) rmSync(join(out, f));
  mkdirSync(out, { recursive: true });
  const byFile = new Map<string, Recording>();
  let skipped = 0;
  for (const r of rows) {
    if (!CURRENT_VERSIONS.has(r.prompt_version)) { skipped++; continue; }
    const rec: Recording = {
      key: r.key, nearKey: r.near_key, stage: r.stage, task: r.task, promptVersion: r.prompt_version,
      output: JSON.parse(r.output), provider: r.provider, model: r.model, createdAt: r.created_at,
    };
    byFile.set(fileName(rec), rec); // oldest first, so the newest recording for a step wins
  }
  const byVersion: Record<string, number> = {};
  for (const [name, rec] of byFile) {
    writeFileSync(join(out, name), JSON.stringify(rec, null, 2) + '\n', 'utf8');
    byVersion[rec.promptVersion] = (byVersion[rec.promptVersion] ?? 0) + 1;
  }
  return { written: byFile.size, skipped: skipped + (rows.length - skipped - byFile.size), byVersion };
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const get = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const dbPath = get('--db');
  if (!dbPath) { console.error('--db <path to forge.db> is required.'); process.exit(2); }
  const out = get('--out') ?? join(resolve(fileURLToPath(import.meta.url), '..', '..'), 'samples', 'eligibility-intake', 'recordings');
  const r = exportCurrent(dbPath, out, args.includes('--clean'));
  console.log(`Wrote ${r.written} recording(s) to ${out}; left out ${r.skipped} older or superseded one(s). ${JSON.stringify(r.byVersion)}`);
}
