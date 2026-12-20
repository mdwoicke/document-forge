// Deleting an uploaded source document and all its versions (a hard delete; it cannot be undone).
// Refused while a live item cites any sentence of any version, and for the primary BRD/FRD while the project
// has live requirements. Removed items that cite it keep their stored quotes, so a restored item still reads.
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Ctx } from '../context.ts';
import type { SourceDoc } from '../../../shared/types.ts';

export interface DocInUse { reason: 'in-use' | 'primary'; items: string[]; message: string }

/** Live items whose citations point at a sentence of any version of the document. */
export function liveItemsCiting(ctx: Ctx, projectId: string, docId: string): string[] {
  const rows = ctx.db.prepare(`select distinct c.node_id from citations c
      join sentences s on s.id = c.sentence_id
      join nodes n on n.project_id = c.project_id and n.id = c.node_id
    where c.project_id = ? and s.doc_id = ? and n.status <> 'retired'`).all(projectId, docId) as { node_id: string }[];
  return rows.map((r) => r.node_id).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}

/** Why the document cannot be deleted, or undefined when it can. */
export function docInUse(ctx: Ctx, projectId: string, doc: SourceDoc): DocInUse | undefined {
  if (doc.primary) {
    const reqs = ctx.repo.nodes(projectId, { kind: 'requirement' }).filter((n) => n.status !== 'retired').map((n) => n.id);
    if (reqs.length) {
      return { reason: 'primary', items: reqs, message: `This is the project's primary document and the project has ${reqs.length} live requirement${reqs.length === 1 ? '' : 's'}. Make another document primary, or remove the requirements first.` };
    }
  }
  const items = liveItemsCiting(ctx, projectId, doc.id);
  if (items.length) {
    return { reason: 'in-use', items, message: `${items.length} live item${items.length === 1 ? ' cites' : 's cite'} this document, so it cannot be deleted. Remove ${items.length === 1 ? 'that item' : 'those items'} first, or keep the document.` };
  }
  return undefined;
}

const tryRun = (fn: () => void) => { try { fn(); } catch { /* the table belongs to an area that is not mounted */ } };

/** Delete the document, every version, its sentences and what intake kept about it. Returns the version count. */
export function deleteDoc(ctx: Ctx, projectId: string, doc: SourceDoc): number {
  const versions = ctx.repo.listDocVersions(doc.id);
  const db = ctx.db;
  ctx.repo.transaction(() => {
    for (const v of versions) {
      tryRun(() => db.prepare('delete from intake_detections where doc_version_id = ?').run(v.id));
      tryRun(() => db.prepare('delete from shape_lanes where doc_version_id = ?').run(v.id));
      tryRun(() => db.prepare('delete from transcript_turns where doc_version_id = ?').run(v.id));
    }
    db.prepare('delete from sentences where doc_id = ?').run(doc.id);
    db.prepare('delete from source_doc_versions where doc_id = ?').run(doc.id);
    tryRun(() => db.prepare('delete from intake_scrub_memory where doc_id = ?').run(doc.id));
    tryRun(() => db.prepare('delete from stakeholder_capture where project_id = ? and doc_id = ?').run(projectId, doc.id));
    tryRun(() => db.prepare('delete from stakeholder_capture_read where project_id = ? and doc_id = ?').run(projectId, doc.id));
    tryRun(() => db.prepare('delete from ripples where project_id = ? and doc_id = ?').run(projectId, doc.id));
    db.prepare('delete from source_docs where project_id = ? and id = ?').run(projectId, doc.id);
  });
  // Diagram files an older version kept on disk for this document.
  if (ctx.dataDir) {
    const dir = join(ctx.dataDir, 'uploads', projectId, doc.id);
    if (existsSync(dir)) tryRun(() => rmSync(dir, { recursive: true, force: true }));
  }
  return versions.length;
}
