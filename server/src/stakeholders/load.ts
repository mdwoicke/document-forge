// Reads what the extractor needs from the project database: every version of every document, the placeholder
// memory saved at intake, and the roles questions, risks and requirements are routed to.
import type { Ctx } from '../context.ts';
import type { QuestionData, RequirementData, RiskData, StakeholderRegister } from '../../../shared/types.ts';
import { staffNameStatus, type ScrubMemory } from '../scrub/scrub.ts';
import { extractStakeholders, type ExtractDoc } from './extract.ts';
import { editsStamp, loadEdits } from './edits-store.ts';
import { applyEdits } from './overlay.ts';
import { capturedDocs, ensureCaptureTable, loadCaptured } from './store.ts';

function memoryFor(ctx: Pick<Ctx, 'db'>, docId: string): ScrubMemory | undefined {
  try {
    const row = ctx.db.prepare('select secret, entries from intake_scrub_memory where doc_id = ?').get(docId) as { secret: string; entries: string } | undefined;
    return row ? { secret: row.secret, entries: JSON.parse(row.entries) as Record<string, string> } : undefined;
  } catch {
    return undefined; // the table is created by the first upload
  }
}

// Document builders load a graph per render and each asks for the register, so it is cached per database
// connection and project until the documents, the project's nodes, the captured names or what people recorded change.
const cache = new WeakMap<object, Map<string, { changes: string; register: StakeholderRegister }>>();

function fingerprint(ctx: Pick<Ctx, 'db'>, projectId: string): string {
  ensureCaptureTable(ctx.db);
  const one = (sql: string) => JSON.stringify(ctx.db.prepare(sql).get(projectId));
  return [
    one('select count(*) n, coalesce(sum(rev), 0) r, max(updated_at) u, sum(status = \'retired\') x from nodes where project_id = ?'),
    one('select count(*) n, max(v.id) m from source_doc_versions v join source_docs d on d.id = v.doc_id where d.project_id = ?'),
    one('select count(*) n, max(read_at) m from stakeholder_capture_read where project_id = ?'),
    editsStamp(ctx.db, projectId),
  ].join('|');
}

export function stakeholderRegister(ctx: Pick<Ctx, 'db' | 'repo' | 'dataDir'>, projectId: string): StakeholderRegister {
  const changes = fingerprint(ctx, projectId);
  const byProject = cache.get(ctx.db) ?? cache.set(ctx.db, new Map()).get(ctx.db)!;
  const hit = byProject.get(projectId);
  if (hit && hit.changes === changes) return structuredClone(hit.register);
  const register = applyEdits(documentRegister(ctx, projectId), loadEdits(ctx, projectId));
  byProject.set(projectId, { changes, register });
  return structuredClone(register);
}

/** The register as the documents and the project say it, without what people recorded on Plan > Stakeholders. */
export function documentRegister(ctx: Pick<Ctx, 'db' | 'repo' | 'dataDir'>, projectId: string): StakeholderRegister {
  const docs: ExtractDoc[] = ctx.repo.listDocs(projectId).map((d) => ({
    id: d.id, name: d.name,
    versions: ctx.repo.listDocVersions(d.id).map((v) => ({ version: v.version, sentences: ctx.repo.sentences(v.id) })),
  }));
  const memory = Object.fromEntries(docs.map((d) => [d.id, memoryFor(ctx, d.id)]));
  const nodes = ctx.repo.nodes(projectId).filter((n) => n.status !== 'retired');
  const register = extractStakeholders({
    docs, memory, captured: loadCaptured(ctx, projectId), readDocs: capturedDocs(ctx, projectId).map((d) => d.docId),
    questions: nodes.filter((n) => n.kind === 'question').map((n) => ({ id: n.id, addressedTo: (n.data as QuestionData).addressedTo ?? '', question: (n.data as QuestionData).question ?? n.title })),
    risks: nodes.filter((n) => n.kind === 'risk').map((n) => ({ id: n.id, owner: (n.data as RiskData).owner ?? '', title: n.title })),
    actors: nodes.filter((n) => n.kind === 'requirement' && (n.data as RequirementData).actor).map((n) => ({ id: n.id, actor: (n.data as RequirementData).actor!, title: n.title })),
  });
  // Per document: were staff names removed from the current version's stored text (the text models are sent)?
  const current = new Map(ctx.repo.listDocs(projectId).map((d) => [d.id, ctx.repo.getDocVersion(d.id, d.currentVersion)]));
  register.documents = register.documents.map((d) => ({ ...d, staffNames: staffNameStatus(current.get(d.id)?.scrub), staffNamesReplaced: current.get(d.id)?.scrub?.staffNamesReplaced }));
  return register;
}

/** One person or role for the document builders (RACI, RAID, ceremonies, runbook). */
export interface StakeholderListItem { name?: string; role?: string; organisation?: string; nameStatus: 'named' | 'withheld' | 'none' }

/**
 * Names and roles of the project's stakeholders, for document builders. This is post-model output: nothing in
 * server/src/pipeline or server/src/providers may call it, so names never reach a model request.
 */
export function listStakeholders(ctx: Pick<Ctx, 'db' | 'repo' | 'dataDir'>, projectId: string): StakeholderListItem[] {
  return stakeholderRegister(ctx, projectId).stakeholders.map((s) => ({ name: s.name, role: s.role, organisation: s.organisation, nameStatus: s.nameStatus }));
}
