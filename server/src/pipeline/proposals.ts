// Regeneration proposals: when a stage re-runs and the model's new version of a node differs from a
// node a human has edited, the new version is stored here instead of overwriting the human's work.
import type { Ctx } from '../context.ts';
import type { Citation, Confidence, GraphNode } from '../../../shared/types.ts';
import { PipelineError } from './common.ts';

export interface ProposedNode { title: string; data: unknown; citations: Citation[]; confidence: Confidence; assumption: boolean }
export interface Proposal {
  id: string; projectId: string; nodeId: string; proposed: ProposedNode; createdAt: string;
  state: 'open' | 'accepted' | 'dismissed'; runId?: string; stage?: string;
  current?: GraphNode; // filled on read so the UI can show the side-by-side diff
}

export function ensureProposalTable(ctx: Ctx): void {
  ctx.db.exec(`create table if not exists proposals (
    id text primary key, project_id text not null, node_id text not null, proposed text not null,
    created_at text not null, state text not null default 'open', run_id text, stage text)`);
  ctx.db.exec('create index if not exists proposals_project on proposals(project_id, state)');
}

function newId(): string {
  return 'prop_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export function createProposal(ctx: Ctx, projectId: string, nodeId: string, proposed: ProposedNode, runId?: string, stage?: string): string {
  ensureProposalTable(ctx);
  // One open proposal per node: a newer regeneration replaces an older unanswered one.
  ctx.db.prepare(`update proposals set state = 'dismissed' where project_id = ? and node_id = ? and state = 'open'`).run(projectId, nodeId);
  const id = newId();
  ctx.db.prepare('insert into proposals (id, project_id, node_id, proposed, created_at, state, run_id, stage) values (?,?,?,?,?,?,?,?)')
    .run(id, projectId, nodeId, JSON.stringify(proposed), new Date().toISOString(), 'open', runId ?? null, stage ?? null);
  return id;
}

function rowToProposal(ctx: Ctx, r: Record<string, unknown>): Proposal {
  const p: Proposal = {
    id: String(r.id), projectId: String(r.project_id), nodeId: String(r.node_id),
    proposed: JSON.parse(String(r.proposed)) as ProposedNode, createdAt: String(r.created_at),
    state: String(r.state) as Proposal['state'], runId: r.run_id ? String(r.run_id) : undefined, stage: r.stage ? String(r.stage) : undefined,
  };
  p.current = ctx.repo.node(p.projectId, p.nodeId);
  return p;
}

export function listProposals(ctx: Ctx, projectId: string, state: Proposal['state'] | 'all' = 'open'): Proposal[] {
  ensureProposalTable(ctx);
  const rows = state === 'all'
    ? ctx.db.prepare('select * from proposals where project_id = ? order by created_at desc').all(projectId)
    : ctx.db.prepare('select * from proposals where project_id = ? and state = ? order by created_at desc').all(projectId, state);
  return (rows as Record<string, unknown>[]).map((r) => rowToProposal(ctx, r));
}

export function getProposal(ctx: Ctx, projectId: string, id: string): Proposal | undefined {
  ensureProposalTable(ctx);
  const r = ctx.db.prepare('select * from proposals where project_id = ? and id = ?').get(projectId, id) as Record<string, unknown> | undefined;
  return r ? rowToProposal(ctx, r) : undefined;
}

export function decideProposal(ctx: Ctx, projectId: string, id: string, decision: 'accept' | 'dismiss', by: string): Proposal {
  const p = getProposal(ctx, projectId, id);
  if (!p) throw new PipelineError('not-found', 'That proposal does not exist in this project.');
  if (p.state !== 'open') throw new PipelineError('conflict', `That proposal was already ${p.state}.`);
  if (decision === 'accept') {
    if (!p.current) throw new PipelineError('conflict', `Node ${p.nodeId} no longer exists, so the proposal cannot be applied.`);
    ctx.repo.transaction(() => {
      ctx.repo.updateNode(projectId, p.nodeId, {
        title: p.proposed.title, data: p.proposed.data, citations: p.proposed.citations,
        confidence: p.proposed.confidence, assumption: p.proposed.assumption,
      }, by, { human: true });
      ctx.db.prepare(`update proposals set state = 'accepted' where id = ?`).run(id);
    });
  } else {
    ctx.db.prepare(`update proposals set state = 'dismissed' where id = ?`).run(id);
  }
  ctx.repo.audit({ userId: by, projectId, action: decision === 'accept' ? 'proposal.accept' : 'proposal.dismiss', target: p.nodeId, detail: `Proposal ${id}` });
  return getProposal(ctx, projectId, id)!;
}
