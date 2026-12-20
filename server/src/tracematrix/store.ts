// The record of each review package built (shared/tracematrix.ts): when, by which role, its counts, the ids of its
// holes and the SHA-256 of its manifest. Never the zip, and never any requirement text.
import type { DatabaseSync } from 'node:sqlite';
import type { Role } from '../../../shared/types.ts';
import { holeKey, type HoleRef, type PackageDetail, type PackageRecord, type TraceCounts } from '../../../shared/tracematrix.ts';

export function ensurePackageTable(db: DatabaseSync): void {
  db.exec(`
    create table if not exists trace_packages (
      id text not null, project_id text not null, seq integer not null,
      built_at text not null, built_by text not null, built_by_name text not null, built_by_role text not null,
      counts text not null, holes text not null, manifest_sha text not null,
      primary key (project_id, id)
    );
  `);
}

interface Row { id: string; seq: number; built_at: string; built_by_role: string; counts: string; holes: string; manifest_sha: string }

/** Every package of a project, newest first, each with its holes and how they differ from the package before it. */
export function listPackages(db: DatabaseSync, projectId: string): PackageDetail[] {
  const rows = db.prepare('select id, seq, built_at, built_by_role, counts, holes, manifest_sha from trace_packages where project_id = ? order by seq').all(projectId) as unknown as Row[];
  const out: PackageDetail[] = [];
  let before: { id: string; keys: Set<string> } | undefined;
  for (const r of rows) {
    const holes = JSON.parse(r.holes) as HoleRef[];
    const keys = new Set(holes.map(holeKey));
    out.unshift({
      id: r.id, builtAt: r.built_at, builtByRole: r.built_by_role as Role, counts: JSON.parse(r.counts) as TraceCounts,
      holes, holeCount: holes.length, manifestSha: r.manifest_sha,
      ...(before ? { change: { since: before.id, opened: [...keys].filter((k) => !before!.keys.has(k)).length, closed: [...before.keys].filter((k) => !keys.has(k)).length } } : {}),
    });
    before = { id: r.id, keys };
  }
  return out;
}

export const toRecord = ({ holes: _holes, ...record }: PackageDetail): PackageRecord => record;

/** The next package number of a project (1 for the first). */
export function nextSeq(db: DatabaseSync, projectId: string): number {
  return (db.prepare('select coalesce(max(seq), 0) + 1 as n from trace_packages where project_id = ?').get(projectId) as { n: number }).n;
}
export const packageId = (seq: number): string => `TP-${String(seq).padStart(3, '0')}`;

export interface NewPackage { seq: number; projectId: string; builtAt: string; by: { id: string; name: string; role: Role }; counts: TraceCounts; holes: HoleRef[]; manifestSha: string }
export function insertPackage(db: DatabaseSync, p: NewPackage): void {
  db.prepare('insert into trace_packages (id, project_id, seq, built_at, built_by, built_by_name, built_by_role, counts, holes, manifest_sha) values (?,?,?,?,?,?,?,?,?,?)')
    .run(packageId(p.seq), p.projectId, p.seq, p.builtAt, p.by.id, p.by.name, p.by.role, JSON.stringify(p.counts), JSON.stringify(p.holes.map(({ kind, id }) => ({ kind, id }))), p.manifestSha);
}
