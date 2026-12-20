// "Talk to the diagram" proposals (shared/flowedit.ts): made from a request, kept in a side table created on first
// write, and applied to the flow only when a person accepts. A proposal made against an older version of the flow
// (its updatedAt and rev) is outdated and cannot be accepted.
import { randomBytes } from 'node:crypto';
import type { Ctx } from '../context.ts';
import type { FlowData, GraphNode } from '../../../shared/types.ts';
import type { AcceptResult, FlowEdit, FlowProposal } from '../../../shared/flowedit.ts';
import type { ProviderHub } from '../providers/types.ts';
import { DOC_TYPES, docTitle, renderFromGraph } from '../docs/registry.ts';
import { buildGraph, loadGraph, type Graph } from '../docs/graph.ts';
import { describeEdits } from './edit.ts';
import { parseRequest } from './parse.ts';
import { readWithModel } from './flowedit-model.ts';
import { words } from './words.ts';

export class FlowEditError extends Error {
  code: 'not-found' | 'invalid' | 'conflict';
  constructor(code: FlowEditError['code'], message: string) { super(message); this.code = code; }
}

const TABLE = 'flow_proposals';
export function ensureProposalTable(ctx: Ctx): void {
  ctx.db.exec(`create table if not exists ${TABLE} (
    project_id text not null, id text not null, flow_id text not null, status text not null, based_rev integer not null,
    created_at text not null, body text not null, primary key (project_id, id))`);
}
const hasTable = (ctx: Ctx) => !!ctx.db.prepare(`select name from sqlite_master where type='table' and name='${TABLE}'`).get();

interface Row { id: string; flow_id: string; status: string; based_rev: number; body: string }
const fromRow = (r: Row): FlowProposal & { basedRev: number } => ({ ...(JSON.parse(r.body) as FlowProposal), status: r.status as FlowProposal['status'], basedRev: r.based_rev });

function save(ctx: Ctx, projectId: string, p: FlowProposal, basedRev: number): void {
  ensureProposalTable(ctx);
  ctx.db.prepare(`insert into ${TABLE} (project_id, id, flow_id, status, based_rev, created_at, body) values (?,?,?,?,?,?,?)
    on conflict (project_id, id) do update set status = excluded.status, body = excluded.body`)
    .run(projectId, p.id, p.flowId, p.status, basedRev, p.createdAt, JSON.stringify(p));
}

function flowNode(ctx: Ctx, projectId: string, flowId: string): GraphNode<FlowData> {
  const n = ctx.repo.node<FlowData>(projectId, flowId);
  if (!n || n.kind !== 'flow' || n.status === 'retired') throw new FlowEditError('not-found', `There is no flow ${flowId} in this project.`);
  if (!Array.isArray(n.data?.steps)) throw new FlowEditError('invalid', `${flowId} has no steps to change.`);
  return n;
}

const isCurrent = (n: GraphNode, p: { basedOn: string; basedRev: number }) => n.updatedAt === p.basedOn && n.rev === p.basedRev;

/** Mark open proposals whose flow has changed (or gone) since they were made as outdated. */
function refreshOutdated(ctx: Ctx, projectId: string, flowId: string): void {
  if (!hasTable(ctx)) return;
  const n = ctx.repo.node<FlowData>(projectId, flowId);
  const rows = ctx.db.prepare(`select * from ${TABLE} where project_id = ? and flow_id = ? and status = 'open'`).all(projectId, flowId) as unknown as Row[];
  for (const r of rows) {
    const p = fromRow(r);
    if (n && n.status !== 'retired' && isCurrent(n, p)) continue;
    const { basedRev, ...body } = p;
    save(ctx, projectId, { ...body, status: 'outdated' }, basedRev);
  }
}

export function listProposals(ctx: Ctx, projectId: string, flowId: string): FlowProposal[] {
  if (!hasTable(ctx)) return [];
  refreshOutdated(ctx, projectId, flowId);
  const rows = ctx.db.prepare(`select * from ${TABLE} where project_id = ? and flow_id = ? order by case status when 'open' then 0 else 1 end, created_at desc, id desc limit 20`)
    .all(projectId, flowId) as unknown as Row[];
  return rows.map((r) => { const { basedRev: _r, ...p } = fromRow(r); return p; });
}

function getProposal(ctx: Ctx, projectId: string, flowId: string, id: string): FlowProposal & { basedRev: number } {
  const r = hasTable(ctx) ? ctx.db.prepare(`select * from ${TABLE} where project_id = ? and id = ? and flow_id = ?`).get(projectId, id, flowId) as unknown as Row | undefined : undefined;
  if (!r) throw new FlowEditError('not-found', `There is no proposal ${id} for ${flowId}.`);
  return fromRow(r);
}

/** Titles of the documents whose content changes when the flow reads `after` instead of what it reads now. */
export function documentsShowing(g: Graph, flowId: string, after: FlowData): string[] {
  const nodes = g.nodes.map((n) => (n.id === flowId ? { ...n, data: after } : n));
  const g2 = buildGraph({ project: g.project, nodes, edges: g.edges, stages: g.stages, results: [...g.results.values()], sources: g.sources });
  g2.stakeholders = g.stakeholders; g2.automationPlan = g.automationPlan; g2.dashboard = g.dashboard;
  const out: string[] = [];
  const body = (gr: Graph, type: (typeof DOC_TYPES)[number]['type']) => JSON.stringify(renderFromGraph(gr, type).blocks);
  // every document is drawn both ways: some only count new steps (the test strategy), so a name check would miss them
  for (const m of DOC_TYPES) {
    if (m.type === 'share-pack') continue;
    try { if (body(g, m.type) !== body(g2, m.type)) out.push(docTitle(m.type, g)); } catch { /* a document that cannot render is not listed */ }
  }
  return out;
}

/** Source sentences that share most of their words with the new wording (added and renamed step labels). */
export function supportFor(g: Graph, labels: string[], limit = 3): { sentenceId: string; text: string }[] {
  const want = labels.map((l) => words(l)).filter((w) => w.size);
  if (!want.length) return [];
  const found: { sentenceId: string; text: string; score: number }[] = [];
  for (const f of g.sources.files ?? []) {
    let sentences;
    try { sentences = f.sentences(); } catch { continue; }
    for (const s of sentences) {
      if (s.kind === 'heading' || !s.text) continue;
      const have = words(s.text);
      let score = 0;
      for (const w of want) {
        const shared = [...w.keys()].filter((k) => have.has(k)).length;
        if (shared >= 2 || (shared === w.size && shared >= 1 && w.size <= 2)) score = Math.max(score, shared / w.size + shared * 0.01);
      }
      if (score >= 0.5) found.push({ sentenceId: s.id, text: s.text.length > 300 ? `${s.text.slice(0, 297)}...` : s.text, score });
    }
  }
  const seen = new Set<string>();
  return found.sort((a, b) => b.score - a.score).filter((x) => (seen.has(x.text) ? false : (seen.add(x.text), true))).slice(0, limit)
    .map(({ sentenceId, text }) => ({ sentenceId, text }));
}

interface Who { displayName: string }

/** Read the request (model when one answers, else the plain-words reader), describe the edits and store the proposal. */
export async function propose(ctx: Ctx, providers: ProviderHub | undefined, projectId: string, flowId: string, text: string, who: Who): Promise<FlowProposal> {
  const node = flowNode(ctx, projectId, flowId);
  if (node.data.state === 'current') throw new FlowEditError('invalid', 'Only a future-state flow can be changed here. The current state is read from the uploaded diagrams.');
  const before = node.data;
  const model = await readWithModel(providers, flowId, before, text);
  const read = model ?? parseRequest(before, text);
  const first = describeEdits(before, read.edits);
  // only the edits that apply are kept, so edit lines and checkboxes line up with `edits`
  const edits: FlowEdit[] = first.applied.map((i) => read.edits[i]);
  const notUnderstood = [...read.notUnderstood, ...first.dropped.map((d) => d.reason)];
  const d = describeEdits(before, edits);
  // a flow node changes under this proposal only through accept, so documents and support are worked out now
  const g = loadGraph(ctx, projectId);
  const newLabels = d.diff.filter((x) => x.state === 'added' || x.notes.some((n) => n.startsWith('renamed'))).map((x) => x.label);
  const p: FlowProposal = {
    id: `FP-${randomBytes(4).toString('hex')}`, flowId, flowTitle: node.title, text, status: 'open', createdBy: who.displayName, createdAt: new Date().toISOString(),
    basedOn: node.updatedAt, readBy: model ? 'model' : 'parser', edits, editText: d.editText, notUnderstood, before, after: d.after, diff: d.diff, mermaid: d.mermaid,
    unreachable: d.unreachable, documents: edits.length ? documentsShowing(g, flowId, d.after) : [], support: supportFor(g, newLabels), counts: d.counts,
  };
  save(ctx, projectId, p, node.rev);
  return p;
}

/** Apply the proposal (or the chosen edits) to the flow as a human edit, audited, and raise a graph change. */
export function accept(ctx: Ctx, projectId: string, flowId: string, id: string, only: number[] | undefined, who: { id: string; displayName: string }): AcceptResult {
  refreshOutdated(ctx, projectId, flowId);
  const cur = getProposal(ctx, projectId, flowId, id);
  if (cur.status === 'outdated') throw new FlowEditError('conflict', 'The flow changed since this proposal; make it again.');
  if (cur.status !== 'open') throw new FlowEditError('conflict', `This proposal was already ${cur.status}.`);
  const node = flowNode(ctx, projectId, flowId);
  if (!isCurrent(node, cur)) throw new FlowEditError('conflict', 'The flow changed since this proposal; make it again.');
  const pick = only === undefined ? cur.edits.map((_, i) => i) : [...new Set(only)].sort((a, b) => a - b);
  if (pick.some((i) => i < 0 || i >= cur.edits.length)) throw new FlowEditError('invalid', `Choose changes by their number, from 0 to ${cur.edits.length - 1}.`);
  const edits = pick.map((i) => cur.edits[i]);
  if (!edits.length) throw new FlowEditError('invalid', 'Choose at least one change to accept.');
  const d = describeEdits(node.data, edits);
  if (!d.applied.length) throw new FlowEditError('conflict', 'None of the chosen changes can be made to the flow as it is now; make the proposal again.');
  const { basedRev, ...base } = cur;
  const decided: FlowProposal = {
    ...base, status: 'accepted', decidedBy: who.displayName, decidedAt: new Date().toISOString(),
    edits, editText: d.editText, after: d.after, diff: d.diff, mermaid: d.mermaid, unreachable: d.unreachable, counts: d.counts,
  };
  const updated = ctx.repo.transaction(() => {
    const n = ctx.repo.updateNode<FlowData>(projectId, flowId, { data: d.after }, who.displayName, { human: true });
    save(ctx, projectId, decided, basedRev);
    return n;
  });
  const ids = (s: 'added' | 'removed' | 'changed') => d.diff.filter((x) => x.state === s).map((x) => x.id);
  const part = (s: 'added' | 'removed' | 'changed') => `${d.counts[s]} ${s}${d.counts[s] ? ` (${ids(s).join(', ')})` : ''}`;
  ctx.repo.audit({ userId: who.id, userName: who.displayName, projectId, action: 'flow.edit', target: flowId,
    detail: `Accepted proposal ${id}: ${part('added')}, ${part('removed')}, ${part('changed')}; ${edits.length} of ${cur.edits.length} changes; read by the ${cur.readBy === 'model' ? 'model' : 'plain-words reader'} (rev ${updated.rev}).` });
  ctx.emit('graph.changed', { projectId, ids: [flowId], by: who.displayName });
  // other open proposals for this flow were made against the old version
  refreshOutdated(ctx, projectId, flowId);
  return { proposal: decided, flow: { id: flowId, data: updated.data } };
}

export function dismiss(ctx: Ctx, projectId: string, flowId: string, id: string, who: Who): FlowProposal {
  refreshOutdated(ctx, projectId, flowId);
  const cur = getProposal(ctx, projectId, flowId, id);
  if (cur.status === 'accepted') throw new FlowEditError('conflict', 'This proposal was already accepted.');
  const { basedRev, ...base } = cur;
  if (cur.status === 'dismissed') return base;
  const p: FlowProposal = { ...base, status: 'dismissed', decidedBy: who.displayName, decidedAt: new Date().toISOString() };
  save(ctx, projectId, p, basedRev);
  return p;
}
