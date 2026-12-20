// Making a change (shared/docchange.ts). Runs only on a person's POST: works out the route, proposes the ripple for a
// new version of a requirement source (the same function and audit as POST /ripples), reads a meeting for the decision
// trail (the same as pressing "Read meetings": the model only with a live provider), and stores the record.
// Audit entries carry ids, types, versions and counts only: never a file name, a document's words or a person's name.
import type { Ctx } from '../context.ts';
import type { Project, SourceDoc } from '../../../shared/types.ts';
import { PipelineError } from '../pipeline/common.ts';
import { listRipples, proposeRipple } from '../pipeline/ripple.ts';
import { DecisionError, readTrail } from '../decisions/trail.ts';
import { addChange, openChangeFor, type ChangeRecord } from './store.ts';
import { isMeetingDoc, routeFor } from './plan.ts';

export interface Actor { id: string; displayName: string }

/** Make (or, for the same open document version, return) a change and start what it can start without a stage run. */
export async function createChange(ctx: Ctx, project: Project, doc: SourceDoc, version: number, by: Actor, opts: { rippleId?: string } = {}): Promise<{ record: ChangeRecord; created: boolean }> {
  const pid = project.id;
  const existing = openChangeFor(ctx.db, pid, doc.id, version);
  if (existing) return { record: existing, created: false };
  const isNewVersion = version > 1;
  const meeting = isMeetingDoc(ctx, pid, doc.id);
  const { route, stages } = routeFor(doc.docType, isNewVersion, meeting);

  if (route.includes('ripple') && !opts.rippleId && !listRipples(ctx, pid).some((r) => r.docId === doc.id && r.toVersion === version)) {
    try {
      const ripple = proposeRipple(ctx, pid, doc.id, version - 1, version);
      ctx.repo.audit({ userId: by.id, projectId: pid, action: 'ripple.propose', target: ripple.id, detail: `${doc.name} v${version - 1} to v${version}: ${ripple.stale.length} item(s) would go stale.` });
    } catch (e) {
      if (!(e instanceof PipelineError)) throw e; // the step says no comparison could be worked out
    }
  }

  if (route.includes('decisions')) {
    try {
      const r = await readTrail(ctx, pid, { docId: doc.id });
      ctx.repo.audit({ userId: by.id, userName: by.displayName, projectId: pid, action: 'decisions.read', target: doc.id,
        detail: `Read ${r.read} meeting${r.read === 1 ? '' : 's'} with the ${r.reader === 'model' ? 'model' : 'built-in reader'}: ${r.added} new proposal${r.added === 1 ? '' : 's'}${r.refused ? `; ${r.refused} skipped because staff names were not removed` : ''}.` });
    } catch (e) {
      if (!(e instanceof DecisionError)) throw e; // refused (names not removed): the step says so, live
    }
  }

  const record = addChange(ctx.db, { projectId: pid, docId: doc.id, version, isNewVersion, route, stages, createdAt: new Date().toISOString(), createdBy: by.id });
  return { record, created: true };
}

/** "doc_ab12 v2 (requirements-sheet, new version): ripple" — ids, type, version and route only. */
export function auditDetail(r: ChangeRecord, type: string): string {
  const route = [...r.route.filter((x) => x !== 'stages'), ...r.stages.map((s) => `re-run ${s}`)];
  return `${r.docId} v${r.version} (${type}, ${r.isNewVersion ? 'new version' : 'new document'}): ${route.length ? route.join(', ') : 'refresh only'}; change ${r.id}.`;
}
