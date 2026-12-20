// Read stakeholder names again from the original files of documents uploaded before names were captured at intake.
// Each file is matched to a stored document version by its contents (sha256), else by file name; it is parsed and
// segmented exactly as at intake, so its sentence ids line up with the stored ones. Only the captured names are
// written (stakeholders/store.ts). Nothing else changes: no new version, no scrubbing, no pipeline run.
import { createHash } from 'node:crypto';
import type { Ctx } from '../context.ts';
import { parseFile } from '../intake/parse.ts';
import { segment } from '../intake/segment.ts';
import { captureNames, saveCaptured } from './store.ts';

export interface RereadFile { name: string; buffer: Buffer }
export interface RereadResult {
  read: { file: string; document: string; version: number; people: number }[];
  skipped: { file: string; reason: string }[];
}

const base = (n: string) => n.replace(/\\/g, '/').split('/').pop()!.trim().toLowerCase();

export async function rereadStakeholders(ctx: Pick<Ctx, 'db' | 'repo' | 'dataDir'>, projectId: string, files: RereadFile[]): Promise<RereadResult> {
  const versions = ctx.repo.listDocs(projectId).flatMap((d) => ctx.repo.listDocVersions(d.id).map((v) => ({ d, v })));
  const out: RereadResult = { read: [], skipped: [] };
  for (const f of files) {
    const sha = createHash('sha256').update(f.buffer).digest('hex');
    const byName = versions.filter(({ d, v }) => base(v.fileName) === base(f.name) || base(d.name) === base(f.name)).sort((a, b) => b.v.version - a.v.version);
    const hit = versions.find(({ v }) => v.sha256 === sha) ?? byName[0];
    if (!hit) { out.skipped.push({ file: f.name, reason: 'No document in this project has this file name or contents.' }); continue; }
    let parsed;
    try { parsed = await parseFile(f.buffer, f.name); } catch (e) { out.skipped.push({ file: f.name, reason: `The file could not be read. ${(e as Error).message}` }); continue; }
    const seg = segment(parsed, { docId: hit.d.id, docVersionId: hit.v.id });
    if (seg.sentences.length !== hit.v.sentenceCount) {
      out.skipped.push({ file: f.name, reason: `This file does not match version ${hit.v.version} of "${hit.d.name}" (${seg.sentences.length} sentences against ${hit.v.sentenceCount}). Choose the file that was uploaded.` });
      continue;
    }
    const names = captureNames({ id: hit.d.id, name: hit.d.name, version: hit.v.version, sentences: seg.sentences });
    saveCaptured(ctx, projectId, hit.d.id, hit.v.version, names);
    out.read.push({ file: f.name, document: hit.d.name, version: hit.v.version, people: new Set(names.map((n) => n.name)).size });
  }
  return out;
}
