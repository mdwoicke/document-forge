// Which swimlane each diagram shape sits in, kept as sentence positions only: "shape sentence 7 sits in the lane
// whose label is sentence 2". No text is stored here, so nothing unscrubbed is kept, and nothing in
// server/src/pipeline or server/src/providers reads this table: what is sent to a model does not change.
// Written at intake for new draw.io uploads, and by readLanesAgain for documents uploaded before lanes were kept.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Ctx } from '../context.ts';
import { parseFile } from './parse.ts';
import { segment, type ShapePlace } from './segment.ts';

const TABLE = 'shape_lanes';

export function ensureLaneTable(db: DatabaseSync): void {
  db.exec(`create table if not exists ${TABLE} (
    doc_version_id text not null, idx integer not null, lane_idx integer not null, primary key (doc_version_id, idx)
  )`);
}

/** Pairs each shape sentence with the sentence of the labelled container (swimlane) it sits in. */
export function lanePairs(shapes: ShapePlace[] | undefined): { idx: number; laneIdx: number }[] {
  if (!shapes?.length) return [];
  const byId = new Map(shapes.filter((s) => s.id).map((s) => [s.id!, s.idx]));
  const out: { idx: number; laneIdx: number }[] = [];
  for (const s of shapes) {
    const lane = s.parent ? byId.get(s.parent) : undefined;
    if (lane !== undefined && lane !== s.idx) out.push({ idx: s.idx, laneIdx: lane });
  }
  return out;
}

export function saveLanes(db: DatabaseSync, docVersionId: string, pairs: { idx: number; laneIdx: number }[]): void {
  ensureLaneTable(db);
  db.prepare(`delete from ${TABLE} where doc_version_id = ?`).run(docVersionId);
  const ins = db.prepare(`insert into ${TABLE} (doc_version_id, idx, lane_idx) values (?,?,?)`);
  for (const p of pairs) ins.run(docVersionId, p.idx, p.laneIdx);
}

/** Shape sentence position to lane sentence position, for one document version (empty when none were kept). */
export function loadLanes(db: DatabaseSync | undefined, docVersionId: string): Map<number, number> {
  const out = new Map<number, number>();
  if (!db) return out;
  try {
    ensureLaneTable(db);
    const rows = db.prepare(`select idx, lane_idx from ${TABLE} where doc_version_id = ?`).all(docVersionId) as { idx: number; lane_idx: number }[];
    for (const r of rows) out.set(Number(r.idx), Number(r.lane_idx));
  } catch { /* no table, no lanes */ }
  return out;
}

export interface LaneFile { name: string; buffer: Buffer }
export interface LaneRereadResult {
  read: { file: string; document: string; version: number; lanes: number; shapes: number }[];
  skipped: { file: string; reason: string }[];
}

const base = (n: string) => n.replace(/\\/g, '/').split('/').pop()!.trim().toLowerCase();
const DIAGRAM = /\.(drawio|vsdx)$|\.drawio\.xml$/i;

/** The diagram files an older version of Document Forge kept under <data>/uploads/<project>/<doc>/v<n>-<name>. */
export function keptDiagramFiles(dataDir: string, projectId: string): LaneFile[] {
  const dir = join(dataDir, 'uploads', projectId);
  if (!dataDir || !existsSync(dir)) return [];
  const out: LaneFile[] = [];
  for (const doc of readdirSync(dir, { withFileTypes: true })) {
    if (!doc.isDirectory()) continue;
    for (const f of readdirSync(join(dir, doc.name))) {
      if (DIAGRAM.test(f)) out.push({ name: f, buffer: readFileSync(join(dir, doc.name, f)) });
    }
  }
  return out;
}

/**
 * Read lanes again from the original diagram files of documents uploaded before lanes were kept. Each file is
 * matched to a stored version by contents (sha256), else by name ("v2-flow.drawio" or "flow.drawio"), parsed and
 * segmented exactly as at intake, and used only when its shape sentences line up one for one with the stored ones.
 * Only sentence positions are written. No new version, no scrubbing, no pipeline run.
 */
export async function readLanesAgain(ctx: Pick<Ctx, 'db' | 'repo'>, projectId: string, files: LaneFile[]): Promise<LaneRereadResult> {
  const versions = ctx.repo.listDocs(projectId).flatMap((d) => ctx.repo.listDocVersions(d.id).map((v) => ({ d, v })));
  const out: LaneRereadResult = { read: [], skipped: [] };
  for (const f of files) {
    const sha = createHash('sha256').update(f.buffer).digest('hex');
    const m = /^v(\d+)-(.+)$/i.exec(base(f.name));
    const plain = m ? m[2] : base(f.name);
    const byName = versions
      .filter(({ d, v }) => base(v.fileName) === plain || base(d.name) === plain)
      .filter(({ v }) => !m || v.version === Number(m[1]))
      .sort((a, b) => b.v.version - a.v.version);
    const hit = versions.find(({ v }) => v.sha256 === sha) ?? byName[0];
    if (!hit) { out.skipped.push({ file: f.name, reason: 'No document in this project has this file name or contents.' }); continue; }
    let parsed;
    try { parsed = await parseFile(f.buffer, f.name); } catch (e) { out.skipped.push({ file: f.name, reason: `The file could not be read. ${(e as Error).message}` }); continue; }
    const seg = segment(parsed, { docId: hit.d.id, docVersionId: hit.v.id });
    const stored = ctx.repo.sentences(hit.v.id);
    const same = seg.sentences.length === stored.length && seg.sentences.every((s, i) => s.kind === stored[i].kind);
    if (!same) {
      out.skipped.push({ file: f.name, reason: `This file does not match version ${hit.v.version} of "${hit.d.name}". Choose the file that was uploaded.` });
      continue;
    }
    const pairs = lanePairs(seg.shapes);
    saveLanes(ctx.db, hit.v.id, pairs);
    out.read.push({ file: f.name, document: hit.d.name, version: hit.v.version, lanes: new Set(pairs.map((p) => p.laneIdx)).size, shapes: pairs.length });
  }
  return out;
}
