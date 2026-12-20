// The recordings table: every live result, addressable exactly (prompt hash) or nearly (doc hash + chunk).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { CompleteRequest } from './types.ts';

export interface Recording {
  key: string; nearKey: string; stage: string; task: string; promptVersion: string;
  output: unknown; provider: string; model: string; createdAt: string;
}

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

export function exactKey(req: Pick<CompleteRequest<unknown>, 'task' | 'promptVersion' | 'system' | 'user'>): string {
  return sha256(`${req.task}\n${req.promptVersion}\n${req.system}\n${req.user}`);
}
export function nearKey(req: Pick<CompleteRequest<unknown>, 'task' | 'replay'>): string {
  return sha256(`${req.task}\n${req.replay.docHash}\n${req.replay.chunkKey}`);
}

interface Row { key: string; near_key: string; stage: string; task: string; prompt_version: string; output: string; provider: string; model: string; created_at: string }
const fromRow = (r: Row): Recording => ({
  key: r.key, nearKey: r.near_key, stage: r.stage, task: r.task, promptVersion: r.prompt_version,
  output: JSON.parse(r.output), provider: r.provider, model: r.model, createdAt: r.created_at,
});

export class RecordingStore {
  db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`create table if not exists recordings (
      key text primary key, near_key text not null, stage text not null, task text not null,
      prompt_version text not null, output json not null, provider text not null, model text not null,
      created_at text not null)`);
    db.exec('create index if not exists recordings_near_key on recordings(near_key)');
  }

  /** Store (or replace) the recording for a live call. */
  record(req: CompleteRequest<unknown>, output: unknown, provider: string, model: string): Recording {
    const rec: Recording = {
      key: exactKey(req), nearKey: nearKey(req), stage: req.stage, task: req.task, promptVersion: req.promptVersion,
      output, provider, model, createdAt: new Date().toISOString(),
    };
    this.db.prepare(`insert into recordings (key, near_key, stage, task, prompt_version, output, provider, model, created_at)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?)
      on conflict(key) do update set near_key = excluded.near_key, stage = excluded.stage, output = excluded.output,
        provider = excluded.provider, model = excluded.model, created_at = excluded.created_at`)
      .run(rec.key, rec.nearKey, rec.stage, rec.task, rec.promptVersion, JSON.stringify(output), provider, model, rec.createdAt);
    return rec;
  }

  byKey(key: string): Recording | undefined {
    const r = this.db.prepare('select * from recordings where key = ?').get(key) as Row | undefined;
    return r ? fromRow(r) : undefined;
  }

  /** Candidates for a near match: same prompt version first, then newest first. */
  byNearKey(near: string, promptVersion?: string): Recording[] {
    const rows = this.db.prepare(`select * from recordings where near_key = ?
      order by (prompt_version = ?) desc, created_at desc`).all(near, promptVersion ?? '') as unknown as Row[];
    return rows.map(fromRow);
  }

  count(): number {
    return Number((this.db.prepare('select count(*) as n from recordings').get() as { n: number }).n);
  }

  all(): Recording[] {
    return (this.db.prepare('select * from recordings order by created_at asc, key asc').all() as unknown as Row[]).map(fromRow);
  }

  /**
   * One pretty-printed file per recording, named `<task>-<near_key first 12>.json`. Recordings that share a
   * task and near key share a file name; the newest one wins.
   */
  exportTo(dir: string): number {
    mkdirSync(dir, { recursive: true });
    const byFile = new Map<string, Recording>();
    for (const rec of this.all()) byFile.set(fileName(rec), rec); // ascending by time, so the newest overwrites
    for (const [name, rec] of byFile) writeFileSync(join(dir, name), JSON.stringify(rec, null, 2) + '\n', 'utf8');
    return byFile.size;
  }

  /** Read every `*.json` recording in a directory. Existing keys are left alone, so this is idempotent. */
  importFrom(dir: string): { imported: number; skipped: number } {
    if (!existsSync(dir)) return { imported: 0, skipped: 0 };
    let imported = 0, skipped = 0;
    const stmt = this.db.prepare(`insert into recordings (key, near_key, stage, task, prompt_version, output, provider, model, created_at)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict(key) do nothing`);
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
      let rec: Partial<Recording>;
      try { rec = JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch { skipped++; continue; }
      if (!rec || typeof rec.key !== 'string' || typeof rec.nearKey !== 'string' || typeof rec.task !== 'string' || rec.output === undefined) { skipped++; continue; }
      const r = stmt.run(rec.key, rec.nearKey, rec.stage ?? '', rec.task, rec.promptVersion ?? '', JSON.stringify(rec.output),
        rec.provider ?? 'unknown', rec.model ?? 'unknown', rec.createdAt ?? new Date(0).toISOString());
      if (Number(r.changes) > 0) imported++; else skipped++;
    }
    return { imported, skipped };
  }
}

const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '_');
export const fileName = (rec: Pick<Recording, 'task' | 'nearKey'>) => `${safe(rec.task)}-${rec.nearKey.slice(0, 12)}.json`;
