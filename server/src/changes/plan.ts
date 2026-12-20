// Change from any document (shared/docchange.ts): which route a document takes, the steps of a change with each step's
// state read from the project as it stands, and the documents it affects. Nothing here changes the project: the
// side effects of creating a change (proposing the ripple, reading the meeting) live in changes/create.ts and run only
// on a person's POST.
import type { Ctx } from '../context.ts';
import type { AffectedDoc, ChangeRoute, ChangeStep, DocChange, DocChangeSummary } from '../../../shared/docchange.ts';
import type { DocType, Project, Ripple, SourceDoc, SourceDocType, StageId } from '../../../shared/types.ts';
import type { RefreshPlan } from '../../../shared/refresh.ts';
import { STAGE_LABEL, STAGE_ORDER } from '../pipeline/common.ts';
import { SUPPORTING_TYPES } from '../pipeline/stages/extract.ts';
import { CONTEXT_TYPES } from '../pipeline/stages/quality.ts';
import { DESIGN_INPUT_TYPES } from '../pipeline/stages/design.ts';
import { TEMPLATE_TYPES } from '../pipeline/stages/techspec.ts';
import { listRipples } from '../pipeline/ripple.ts';
import { presentRipple } from '../pipeline/ripple-live.ts';
import { REFUSED_NAMES, meetings } from '../decisions/trail.ts';
import { listProposals, readsOf, type StoredProposal } from '../decisions/store.ts';
import { listBatches, getBatch, refreshPlan } from '../docs/refresh.ts';
import { loadGraph } from '../docs/graph.ts';
import { DOC_TYPES, blockRefs, docTitle, renderFromGraph } from '../docs/registry.ts';
import { displayNames } from '../routes/present.ts';
import { staffNameStatus } from '../scrub/scrub.ts';
import type { ChangeRecord } from './store.ts';

// ---------------------------------------------------------------------------------------------------------------------
// The routing table, derived from what each stage reads (server/src/pipeline/stages/*.ts). changes/plan.test.ts fails
// when a stage starts reading a document type this table does not list.
// ---------------------------------------------------------------------------------------------------------------------

/** New versions of these go through the ripple (sentence-by-sentence comparison, stale walk, regenerate). */
export const REQUIREMENT_SOURCES: readonly SourceDocType[] = ['brd', 'frd', 'requirements-sheet'];

/**
 * The source document types each model stage reads, in pipeline order. Understand reads the primary document (a BRD
 * or an FRD) plus SUPPORTING_TYPES; Quality reads CONTEXT_TYPES; Design reads DESIGN_INPUT_TYPES; Documents reads the
 * newest spec template for the Technical Specification outline.
 */
export const STAGE_INPUTS: readonly { stage: StageId; types: readonly SourceDocType[] }[] = [
  { stage: 'understand', types: ['brd', ...SUPPORTING_TYPES] },
  { stage: 'quality', types: [...CONTEXT_TYPES] },
  { stage: 'design', types: [...DESIGN_INPUT_TYPES] },
  { stage: 'documents', types: [...TEMPLATE_TYPES] },
];

/** Stages that read a document of this type. Understand only for a new document: a new version goes through the ripple. */
export function stagesReading(type: SourceDocType, isNewVersion: boolean): StageId[] {
  return STAGE_INPUTS.filter((s) => s.types.includes(type) && !(s.stage === 'understand' && isNewVersion)).map((s) => s.stage);
}

/** The route a document version takes. */
export function routeFor(type: SourceDocType, isNewVersion: boolean, isMeeting: boolean): { route: ChangeRoute[]; stages: StageId[] } {
  if (isNewVersion && REQUIREMENT_SOURCES.includes(type)) return { route: ['ripple'], stages: [] };
  const stages = stagesReading(type, isNewVersion);
  const route: ChangeRoute[] = [];
  if (isMeeting) route.push('decisions');
  if (stages.length) route.push('stages');
  return { route, stages };
}

export const TYPE_LABEL: Record<SourceDocType, string> = {
  brd: 'BRD', frd: 'FRD', 'requirements-sheet': 'Requirements sheet', 'spec-template': 'Spec template', 'file-layout': 'File layout',
  'current-state-flow': 'Current-state flow', 'companion-guide': 'Companion guide', 'meeting-notes': 'Meeting notes', other: 'Other document',
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const STAGE_TEXT = (s: StageId) => (s === 'quality' ? 'the Quality gate' : `the ${STAGE_LABEL[s]} stage`);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// ---------------------------------------------------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------------------------------------------------

interface Computed { steps: ChangeStep[]; finished: string[]; rippleId?: string; ripple?: Ripple; proposals: StoredProposal[]; notice?: string; refreshBatchId?: string }

function rippleOf(ctx: Ctx, projectId: string, c: ChangeRecord): Ripple | undefined {
  const r = listRipples(ctx, projectId).find((x) => x.docId === c.docId && x.toVersion === c.version);
  return r ? presentRipple(ctx, projectId, r) : undefined;
}

/** Proposals that cite this document. */
export function proposalsOf(ctx: Ctx, projectId: string, docId: string): StoredProposal[] {
  return listProposals(ctx.db, projectId).filter((p) => p.cites.some((x) => x.docId === docId));
}

const isFinished = (s: ChangeStep) => s.state === 'done' || s.state === 'skipped';

/**
 * Every step with its state as the project stands. With a refresh plan (the detail view), the refresh step can say how
 * many documents changed and be done when nothing has; without one (the list), it is done only after a saved refresh.
 */
function computeSteps(ctx: Ctx, project: Project, doc: SourceDoc | undefined, c: ChangeRecord, plan?: RefreshPlan): Computed {
  const pid = project.id;
  const base = `#/p/${project.key}`;
  const steps: ChangeStep[] = [];
  const finished: string[] = [c.createdAt];
  const out: Computed = { steps, finished, proposals: [] };

  if (c.route.includes('ripple')) {
    const r = rippleOf(ctx, pid, c);
    out.ripple = r;
    out.rippleId = r?.id;
    const review: ChangeStep = {
      kind: 'review-ripple', title: 'Approve the ripple',
      detail: 'Compares the new version sentence by sentence and shows which requirements it touches and what goes out of date. Nothing changes until someone approves it.',
      state: 'ready',
    };
    const regen: ChangeStep = {
      kind: 'regenerate-stale', title: 'Regenerate only what is out of date',
      detail: 'Each affected stage re-drafts only its out-of-date items, in order; you review and approve a stage before the next one runs. Edits people made are kept.',
      state: 'waiting', progress: 'After the ripple is approved',
    };
    if (!r) { review.progress = 'No comparison could be worked out for this version'; review.state = 'ready'; }
    else if (r.state === 'proposed') { review.progress = `Waiting for approval: ${plural(r.stale.length, 'item')} would go out of date`; }
    else if (r.state === 'dismissed') { review.state = 'skipped'; review.progress = 'Dismissed: nothing was marked out of date'; regen.state = 'skipped'; regen.progress = 'Not needed: the ripple was dismissed'; }
    else {
      review.state = 'done'; review.progress = `Approved: ${plural(r.stale.length, 'item')} marked out of date`;
      if (r.approvedAt) finished.push(r.approvedAt);
      const runs = r.regeneration ?? [];
      const doneRuns = runs.filter((x) => x.status === 'done').length;
      if (r.state === 'applied') { regen.state = 'done'; regen.progress = `${plural(runs.length, 'stage')} run again and approved`; if (r.appliedAt) finished.push(r.appliedAt); }
      else {
        regen.state = runs.some((x) => x.status !== 'waiting') ? 'in-progress' : 'ready';
        regen.progress = runs.length ? `${doneRuns} of ${plural(runs.length, 'stage')} run again and approved` : 'Not started';
      }
    }
    steps.push(review, regen);
  }

  if (c.route.includes('decisions')) {
    const m = meetings(ctx, pid).find((x) => x.doc.id === c.docId);
    const props = proposalsOf(ctx, pid, c.docId);
    out.proposals = props;
    const step: ChangeStep = { kind: 'accept-decisions', title: 'Accept or dismiss what the meeting settled', detail: 'Answers, wording changes and new questions found in it, each citing what was said and by which role. Nothing changes until a person accepts.', state: 'ready', link: `${base}/decisions` };
    if (m && m.names !== 'removed') {
      step.state = 'skipped'; step.progress = 'Not read: staff names were not removed'; step.detail = REFUSED_NAMES;
      out.notice = REFUSED_NAMES;
    } else {
      const read = readsOf(ctx.db, pid).get(c.docId);
      const decided = props.filter((p) => p.status !== 'proposed');
      if (!read || read.version < c.version) { step.state = 'ready'; step.progress = 'Not read yet: read it on the Decision trail'; }
      else if (!props.length) { step.state = 'done'; step.progress = 'Read: nothing in it settles an open question or a requirement'; finished.push(read.at); }
      else {
        step.title = `Accept or dismiss ${plural(props.length, 'proposal')}`;
        step.progress = `${decided.length} of ${props.length} decided`;
        step.state = decided.length === props.length ? 'done' : decided.length ? 'in-progress' : 'ready';
        if (step.state === 'done') finished.push(...decided.map((p) => p.decidedAt ?? read.at));
      }
    }
    steps.push(step);
  }

  if (c.route.includes('stages')) {
    const states = ctx.repo.stages(pid);
    // when the document arrived: its version's upload time (earlier than the change for a document already uploaded)
    const uploaded = ctx.repo.getDocVersion(c.docId, c.version)?.uploadedAt;
    const since = uploaded && uploaded < c.createdAt ? uploaded : c.createdAt;
    for (const st of c.stages) {
      const s = states.find((x) => x.stage === st);
      const later = STAGE_ORDER.slice(STAGE_ORDER.indexOf(st) + 1).filter((x) => STAGE_INPUTS.some((i) => i.stage === x) || ['backlog', 'tests'].includes(x));
      const step: ChangeStep = {
        kind: 'rerun-stage', stage: st, title: `Re-run ${STAGE_TEXT(st)}`,
        detail: `${cap(STAGE_TEXT(st))} reads ${TYPE_LABEL[doc?.docType ?? 'other'].toLowerCase()} documents. Reopen it, run it and approve it so it reads this one${later.length ? `; stages after it that were approved are marked out of date and need the same` : ''}.`,
        state: 'ready', link: `${base}/${st}`,
      };
      if (st === 'understand' && doc && !doc.primary && doc.docType === 'brd') step.detail = 'Understand reads only the primary document and the supporting FRD and requirements sheets. This BRD is not the primary document, so no stage reads it until it is made primary on Intake.';
      const state = s?.state ?? 'locked';
      if (state === 'approved' && s?.approvedAt && s.approvedAt > since) { step.state = 'done'; step.progress = 'Approved since this document arrived'; finished.push(s.approvedAt); }
      else if (state === 'locked') { step.state = 'skipped'; step.progress = 'Not reached yet: it reads this document when it first runs'; }
      else if (state === 'running') { step.state = 'in-progress'; step.progress = 'Running'; }
      else if (state === 'awaiting-approval') {
        const run = s?.lastRunId ? ctx.repo.getRun(s.lastRunId) : undefined;
        const ranSince = !!run && (run.startedAt ?? '') > since;
        step.state = 'in-progress'; step.progress = ranSince ? 'Run: waiting for approval' : 'Reopened: run it, then approve it';
      } else if (state === 'approved') step.progress = 'Approved before this document arrived: reopen, run and approve it';
      else if (state === 'stale') step.progress = 'Out of date: run it again and approve it';
      else if (state === 'error') step.progress = 'The last run failed: run it again';
      else step.progress = 'Not run yet';
      steps.push(step);
    }
  }

  // always last: the document refresh
  const refresh: ChangeStep = {
    kind: 'refresh-documents', title: 'Refresh documents',
    detail: 'Saves a new version of every document that changed, the Technical Specification included, with the changes listed document by document.',
    state: 'ready', link: `${base}/documents/refresh`,
  };
  if (!steps.every(isFinished)) {
    refresh.state = 'waiting'; refresh.progress = 'After the steps above';
  } else {
    const after = finished.reduce((a, b) => (b > a ? b : a), '');
    // stages after a re-run one are marked out of date when it is reopened: name any that still are
    const behind = ctx.repo.stages(pid).filter((x) => STAGE_INPUTS.some((i) => i.stage === x.stage) || x.stage === 'backlog' || x.stage === 'tests')
      .filter((x) => x.state === 'stale' || x.state === 'awaiting-approval' || x.state === 'error' || x.state === 'running')
      .sort((a, b) => STAGE_ORDER.indexOf(a.stage) - STAGE_ORDER.indexOf(b.stage)).map((x) => (x.stage === 'quality' ? 'Quality gate' : STAGE_LABEL[x.stage]));
    const batch = listBatches(ctx, pid).find((b) => b.at > after);
    if (batch) { refresh.state = 'done'; refresh.progress = `${plural(batch.docs, 'new document version')} saved`; out.refreshBatchId = batch.id; }
    else if (plan && behind.length) {
      refresh.progress = `Still out of date: ${behind.join(', ')}. Run ${behind.length === 1 ? 'it' : 'them'} again and approve, then refresh`;
    } else if (plan) {
      const changed = plan.docs.filter((d) => d.status === 'changed').length;
      const fresh = plan.docs.filter((d) => d.status === 'new').length;
      if (!changed && !fresh && !plan.redraft.length) { refresh.state = 'done'; refresh.progress = 'Every document is up to date'; }
      else refresh.progress = [changed && `${plural(changed, 'document')} changed`, fresh && `${fresh} never saved`, plan.redraft.length && `${plural(plan.redraft.length, 'stage')} to run again first`].filter(Boolean).join('; ');
    } else refresh.progress = 'Ready to refresh';
  }
  steps.push(refresh);

  // steps after an unfinished one wait (a step already done elsewhere in the app stays done)
  let blocked = false;
  for (const s of steps) {
    if (blocked && !isFinished(s)) s.state = 'waiting';
    if (!isFinished(s)) blocked = true;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Affected documents
// ---------------------------------------------------------------------------------------------------------------------

/** Every document with the item ids its blocks cite, rendered from the graph as it stands (the refresh's own lookup). */
function docRefs(ctx: Ctx, projectId: string): { docs: { type: DocType; title: string; refs: Set<string> }[]; stageOf: Map<string, StageId> } {
  const g = loadGraph(ctx, projectId);
  const docs: { type: DocType; title: string; refs: Set<string> }[] = [];
  for (const { type } of DOC_TYPES) {
    try { docs.push({ type, title: docTitle(type, g), refs: new Set(renderFromGraph(g, type).blocks.flatMap(blockRefs)) }); } catch { /* a document that cannot render is left out */ }
  }
  return { docs, stageOf: new Map(g.nodes.filter((n) => n.status !== 'retired').map((n) => [n.id, n.stage] as const)) };
}

const listIds = (ids: string[]) => (ids.length > 4 ? `${ids.slice(0, 4).join(', ')} and ${ids.length - 4} more` : ids.join(', '));

function affectedOf(ctx: Ctx, projectId: string, c: ChangeRecord, k: Computed, plan: RefreshPlan): AffectedDoc[] {
  const refreshStep = k.steps[k.steps.length - 1];
  // once the refresh is reached, it shows the real list
  if (refreshStep.state !== 'waiting') {
    if (k.refreshBatchId) {
      const b = getBatch(ctx, projectId, k.refreshBatchId);
      if (b) return b.documents.map((d) => ({ type: d.type, title: d.title, expected: false, why: d.fromVersion ? `Saved as version ${d.toVersion}: ${d.counts.added} added, ${d.counts.changed} changed, ${d.counts.removed} removed` : `First saved version ${d.toVersion}` }));
    }
    return plan.docs.filter((d) => d.status !== 'unchanged').map((d) => ({
      type: d.type, title: d.title, expected: false,
      why: d.status === 'new' ? 'Never saved: the refresh saves a first version' : d.causes[0]?.text ?? `${d.counts.added} added, ${d.counts.changed} changed, ${d.counts.removed} removed`,
    }));
  }
  const out = new Map<string, AffectedDoc>();
  const add = (a: AffectedDoc) => { const cur = out.get(a.type); if (!cur || (cur.expected && !a.expected)) out.set(a.type, a); };
  let refs: ReturnType<typeof docRefs> | undefined;
  const lookup = () => (refs ??= docRefs(ctx, projectId));
  if (k.ripple) {
    for (const t of k.ripple.staleDocs) {
      const n = k.ripple.staleDocItems?.[t];
      add({ type: t, title: lookup().docs.find((d) => d.type === t)?.title ?? t, expected: false, why: n ? `${plural(n, 'item')} it draws on ${n === 1 ? 'goes' : 'go'} out of date` : 'Draws on items that go out of date' });
    }
  }
  const open = k.proposals.filter((p) => p.status !== 'dismissed');
  const ids = [...new Set(open.flatMap((p) => [p.target?.id, p.relatedId]).filter((x): x is string => !!x))];
  if (ids.length) {
    for (const d of lookup().docs) {
      const hit = ids.filter((i) => d.refs.has(i));
      if (hit.length) add({ type: d.type, title: d.title, expected: false, why: `Cites ${listIds(hit)}, which ${hit.length === 1 ? 'a proposal changes' : 'proposals change'}` });
    }
  }
  for (const st of c.stages) {
    for (const d of lookup().docs) {
      if ([...d.refs].some((r) => lookup().stageOf.get(r) === st) || (st === 'documents' && d.type === 'tech-spec')) {
        add({ type: d.type, title: d.title, expected: true, why: `Built from ${STAGE_TEXT(st)}` });
      }
    }
  }
  return [...out.values()].sort((a, b) => Number(a.expected) - Number(b.expected) || a.title.localeCompare(b.title));
}

// ---------------------------------------------------------------------------------------------------------------------
// Presenting
// ---------------------------------------------------------------------------------------------------------------------

function summaryLine(doc: SourceDoc | undefined, c: ChangeRecord, k: Computed, isTranscript: boolean): string {
  const label = doc ? (isTranscript ? 'Meeting transcript' : TYPE_LABEL[doc.docType]) : 'A document';
  const parts: string[] = [];
  if (k.ripple) parts.push(`ripple of ${plural(k.ripple.stale.length, 'item')}`);
  else if (c.route.includes('ripple')) parts.push('ripple to work out');
  if (c.route.includes('decisions')) parts.push(k.notice ? 'not read (staff names not removed)' : plural(k.proposals.length, 'proposal'));
  if (c.stages.length) parts.push(`${c.stages.map((s) => (s === 'quality' ? 'Quality gate' : STAGE_LABEL[s])).join(', ')} to re-run`);
  return `${label}${c.isNewVersion ? `, version ${c.version}` : ''}: ${parts.length ? `${parts.join('; ')}; then refresh.` : 'no stage reads it; refresh to see what changed.'}`;
}

function summaryOf(ctx: Ctx, project: Project, c: ChangeRecord, names: Map<string, string>, plan?: RefreshPlan): { summary: DocChangeSummary; k: Computed; doc?: SourceDoc } {
  const doc = ctx.repo.getDoc(project.id, c.docId);
  const k = computeSteps(ctx, project, doc, c, plan);
  const transcript = c.route.includes('decisions') && doc?.docType !== 'meeting-notes';
  const status: DocChangeSummary['status'] = c.closedAs ?? (k.steps.every(isFinished) ? 'done' : 'open');
  const summary: DocChangeSummary = {
    id: c.id, createdAt: c.createdAt, createdBy: names.get(c.createdBy) ?? 'A former user',
    doc: { id: c.docId, name: doc?.name ?? 'A removed document', type: doc?.docType ?? 'other', version: c.version, isNewVersion: c.isNewVersion },
    route: c.route, status, summary: summaryLine(doc, c, k, transcript),
  };
  return { summary, k, doc };
}

/** The list: summaries only, no refresh plan (it renders every document). */
export function presentSummaries(ctx: Ctx, project: Project, records: ChangeRecord[]): DocChangeSummary[] {
  const names = displayNames(ctx.db);
  return records.map((c) => summaryOf(ctx, project, c, names).summary);
}

/** One change, every step computed live, with the documents it affects. */
export function presentChange(ctx: Ctx, project: Project, c: ChangeRecord): DocChange {
  const plan = refreshPlan(ctx, project.id);
  const { summary, k } = summaryOf(ctx, project, c, displayNames(ctx.db), plan);
  const out: DocChange = { ...summary, steps: k.steps, stages: c.stages, affected: affectedOf(ctx, project.id, c, k, plan) };
  if (k.rippleId) out.rippleId = k.rippleId;
  if (c.route.includes('decisions')) out.proposalIds = k.proposals.map((p) => p.id);
  if (c.closedAt) out.closedAt = c.closedAt;
  if (c.closeReason) out.closeReason = c.closeReason;
  const notice = k.notice ?? namesNotice(ctx, c);
  if (notice) out.notice = notice;
  return out;
}

/** Said plainly when the version kept staff names (scrub profile 1) or the name read failed, as the decision trail does. */
function namesNotice(ctx: Ctx, c: ChangeRecord): string | undefined {
  const v = ctx.repo.getDocVersion(c.docId, c.version);
  if (!v) return undefined;
  const st = staffNameStatus(v.scrub);
  if (st === 'not-removed') return 'Staff names were not removed from this document: it was read with an older privacy setting. Upload it again so staff names are removed first.';
  if (st === 'failed') return 'Staff names could not be read from this document, so some may not have been removed. Upload it again to try once more.';
  return undefined;
}

/** True when the document is a meeting record the decision trail reads (meeting notes, or any transcript). */
export function isMeetingDoc(ctx: Ctx, projectId: string, docId: string): boolean {
  return meetings(ctx, projectId).some((m) => m.doc.id === docId);
}
