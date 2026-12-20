// Removing items from the project graph, and putting them back (SPEC: "Removing items").
// Removal is a soft delete: the item keeps its id and history, its status becomes 'retired', and a row in the
// removals table records who, when, why, what went with it and the status to restore. Readers of the graph
// already leave retired items out; GET /removed lists them and POST .../restore brings them back.
import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { Repo } from '../context.ts';
import type {
  DefectData, GraphEdge, GraphNode, NodeKind, NodeRemoval, NodeStatus, RemovalFlags, RemovalImpact, RemovedItem, CapabilityData, RequirementData,
} from '../../../shared/types.ts';

type Row = Record<string, any>;
const ensured = new WeakSet<DatabaseSync>();

export function ensureRemovalTable(db: DatabaseSync): void {
  if (ensured.has(db)) return;
  db.exec(`create table if not exists removals (
    project_id text not null,
    node_id text not null,
    action_id text not null,
    removed_by text not null,
    removed_at text not null,
    reason text,
    with_ids text not null default '[]',
    previous_status text not null,
    primary key (project_id, node_id)
  )`);
  ensured.add(db);
}

export class RemovalError extends Error {
  code: 'not-found' | 'invalid' | 'conflict';
  constructor(code: RemovalError['code'], message: string) { super(message); this.code = code; }
}

const KIND_WORD: Record<NodeKind, [string, string]> = {
  requirement: ['requirement', 'requirements'], capability: ['capability', 'capabilities'], backlog: ['backlog item', 'backlog items'],
  component: ['component', 'components'], test: ['test', 'tests'], risk: ['risk', 'risks'], question: ['question', 'questions'],
  interface: ['interface', 'interfaces'], 'data-element': ['data element', 'data elements'], mapping: ['mapping', 'mappings'],
  flow: ['flow', 'flows'], term: ['glossary term', 'glossary terms'], section: ['document section', 'document sections'], defect: ['defect', 'defects'],
};
export const kindWord = (k: NodeKind, n = 1): string => KIND_WORD[k]?.[n === 1 ? 0 : 1] ?? (n === 1 ? 'item' : 'items');

// ---------- flags ----------
function jiraKeys(db: DatabaseSync, projectId: string): Map<string, string> {
  try {
    return new Map((db.prepare('select node_id, jira_key from jira_links where project_id = ?').all(projectId) as Row[]).map((r) => [r.node_id as string, r.jira_key as string]));
  } catch { return new Map(); }
}
function testsWithResults(db: DatabaseSync, projectId: string): Set<string> {
  try {
    return new Set((db.prepare(`select distinct r.test_id from test_results r left join test_runs t on t.id = r.run_id
      where r.test_id is not null and coalesce(r.project_id, t.project_id) = ?`).all(projectId) as Row[]).map((r) => r.test_id as string));
  } catch { return new Set(); }
}
function jiraKeyOf(n: GraphNode, links: Map<string, string>): string | undefined {
  const linked = links.get(n.id);
  if (linked) return linked;
  const labels = (n.data as { labels?: unknown })?.labels;
  const lab = Array.isArray(labels) ? labels.find((l) => typeof l === 'string' && l.startsWith('jira:')) as string | undefined : undefined;
  return lab ? lab.slice(5) : undefined;
}

// ---------- the dependency rules ----------
/**
 * A dependent of an item, and the family of support it hangs on. An item is sole-supported when every live
 * supporter it has in that family is being removed: a story derived from one requirement only, a feature whose
 * only parent is the epic, a test that checks only removed items. Families are counted separately, so a story
 * that still has its feature but loses its only requirement is sole-supported through 'derives'.
 */
type Family = 'parent' | 'derives' | 'raises' | 'checks' | 'defect' | 'capability';
interface Link { id: string; relation: string; family: Family }

export interface GraphView {
  nodes: Map<string, GraphNode>;
  edges: GraphEdge[];
  out: Map<string, GraphEdge[]>;
  inc: Map<string, GraphEdge[]>;
}
export function graphView(repo: Repo, projectId: string): GraphView {
  const nodes = new Map(repo.nodes(projectId).map((n) => [n.id, n]));
  const edges = repo.edges(projectId);
  const out = new Map<string, GraphEdge[]>(); const inc = new Map<string, GraphEdge[]>();
  for (const e of edges) {
    (out.get(e.from) ?? out.set(e.from, []).get(e.from)!).push(e);
    (inc.get(e.to) ?? inc.set(e.to, []).get(e.to)!).push(e);
  }
  return { nodes, edges, out, inc };
}

const live = (n: GraphNode | undefined): n is GraphNode => !!n && n.status !== 'retired';

function dependentsOf(g: GraphView, x: GraphNode): Link[] {
  const out: Link[] = [];
  for (const e of g.out.get(x.id) ?? []) {
    if (e.type === 'parent') out.push({ id: e.to, relation: `under ${x.id}`, family: 'parent' });
    else if (e.type === 'derives') out.push({ id: e.to, relation: `drawn from ${x.id}`, family: 'derives' });
    else if (e.type === 'raises') out.push({ id: e.to, relation: `raised by ${x.id}`, family: 'raises' });
  }
  for (const e of g.inc.get(x.id) ?? []) {
    if (e.type === 'verifies') out.push({ id: e.from, relation: `verifies ${x.id}`, family: 'checks' });
    else if (e.type === 'tests') out.push({ id: e.from, relation: `tests ${x.id}`, family: 'checks' });
    else if (e.type === 'defect-of') {
      const d = g.nodes.get(e.from) as GraphNode<DefectData> | undefined;
      if (d?.data?.state === 'open') out.push({ id: e.from, relation: `open defect against ${x.id}`, family: 'defect' });
    }
  }
  if (x.kind === 'capability') {
    const num = (x.data as CapabilityData).number;
    for (const n of g.nodes.values()) {
      if (n.kind !== 'requirement') continue;
      const viaEdge = (g.out.get(n.id) ?? []).some((e) => e.type === 'derives' && e.to === x.id);
      if (viaEdge || (num && (n.data as RequirementData).capabilityRef === num)) out.push({ id: n.id, relation: `grouped under ${x.id}`, family: 'capability' });
    }
  }
  return out.filter((l) => l.id !== x.id && live(g.nodes.get(l.id)));
}

/** The live items that support `y` in one family. */
function supporters(g: GraphView, y: GraphNode, family: Family): string[] {
  const ids: string[] = [];
  const inc = g.inc.get(y.id) ?? []; const out = g.out.get(y.id) ?? [];
  if (family === 'parent') for (const e of inc) if (e.type === 'parent') ids.push(e.from);
  if (family === 'derives') for (const e of inc) if (e.type === 'derives') ids.push(e.from);
  if (family === 'raises') for (const e of inc) if (e.type === 'raises') ids.push(e.from);
  if (family === 'checks') for (const e of out) if (e.type === 'verifies' || e.type === 'tests') ids.push(e.to);
  if (family === 'defect') for (const e of out) if (e.type === 'defect-of') ids.push(e.to);
  if (family === 'capability') {
    for (const e of out) if (e.type === 'derives' && g.nodes.get(e.to)?.kind === 'capability') ids.push(e.to);
    const ref = (y.data as RequirementData).capabilityRef;
    if (ref) for (const n of g.nodes.values()) if (n.kind === 'capability' && (n.data as CapabilityData).number === ref) ids.push(n.id);
  }
  return [...new Set(ids)].filter((id) => live(g.nodes.get(id)));
}

/** GET /removal: the item, its downstream closure (each once, parent before child) and the notes for the dialog. */
export function removalImpact(repo: Repo, db: DatabaseSync, projectId: string, id: string): RemovalImpact {
  const g = graphView(repo, projectId);
  const root = g.nodes.get(id);
  if (!root) throw new RemovalError('not-found', `There is no item ${id} in this project.`);
  if (root.status === 'retired') throw new RemovalError('conflict', `${id} is already removed.`);
  const links = jiraKeys(db, projectId);
  const results = testsWithResults(db, projectId);
  const flags = (n: GraphNode): RemovalFlags => {
    const f: RemovalFlags = {};
    const k = jiraKeyOf(n, links); if (k) f.jiraKey = k;
    if (n.kind === 'test' && results.has(n.id)) f.hasResults = true;
    if (n.humanEdited) f.humanEdited = true;
    return f;
  };

  // Grow the set of items that go with the root to a fixed point, expanding only from items that go.
  const going = new Set<string>([id]);
  const order: { id: string; relation: string; family: Family }[] = [];
  const seen = new Set<string>([id]);
  let frontier = [root];
  const listed = new Map<string, { relation: string; families: Set<Family> }>();
  for (let guard = 0; guard < 50; guard++) {
    for (const x of frontier) {
      for (const l of dependentsOf(g, x)) {
        const cur = listed.get(l.id);
        if (cur) { cur.families.add(l.family); continue; }
        if (seen.has(l.id)) continue;
        seen.add(l.id);
        listed.set(l.id, { relation: l.relation, families: new Set([l.family]) });
        order.push(l);
      }
    }
    const added: GraphNode[] = [];
    for (const [did, info] of listed) {
      if (going.has(did)) continue;
      const y = g.nodes.get(did)!;
      const sole = [...info.families].some((f) => {
        const s = supporters(g, y, f);
        return s.length > 0 && s.every((sid) => going.has(sid));
      });
      if (sole) { going.add(did); added.push(y); }
    }
    if (!added.length) break;
    frontier = added;
  }

  const dependents = order.map((l) => {
    const n = g.nodes.get(l.id)!;
    return { id: n.id, kind: n.kind, title: n.title, relation: listed.get(n.id)!.relation, soleSupport: going.has(n.id), ...flags(n) };
  });

  const notes: string[] = [];
  const item = { id: root.id, kind: root.kind, title: root.title, ...flags(root) };
  const all = [item, ...dependents];
  const inJira = all.filter((x) => x.jiraKey);
  if (inJira.length) notes.push(`${inJira.map((x) => `${x.id} is in Jira as ${x.jiraKey}`).join('; ')}. This stays in Jira. Remove it there, or use Jira rollback.`);
  const withResults = all.filter((x) => x.hasResults);
  if (withResults.length) notes.push(`${withResults.map((x) => x.id).join(', ')} ${withResults.length === 1 ? 'has' : 'have'} test results. The results stay in the run history.`);
  const edited = all.filter((x) => x.humanEdited);
  if (edited.length) notes.push(`${edited.map((x) => x.id).join(', ')} ${edited.length === 1 ? 'was' : 'were'} edited by a person.`);
  const kept = dependents.filter((d) => !d.soleSupport);
  if (kept.length) notes.push(`${kept.length} linked ${kept.length === 1 ? 'item has' : 'items have'} other support and will stay unless you tick ${kept.length === 1 ? 'it' : 'them'}.`);
  // Links that do not carry support (depends-on, implements, conflicts, duplicates) stay, pointing at a removed item.
  const sideLinks = (g.out.get(id) ?? []).concat(g.inc.get(id) ?? []).filter((e) => ['depends-on', 'implements', 'conflicts', 'duplicates'].includes(e.type));
  const others = [...new Set(sideLinks.map((e) => (e.from === id ? e.to : e.from)))].filter((o) => live(g.nodes.get(o)) && !going.has(o));
  if (others.length) notes.push(`Also linked, will stay: ${others.slice(0, 12).join(', ')}${others.length > 12 ? ` and ${others.length - 12} more` : ''}.`);
  notes.push('It stays in the history and can be restored.');
  return { item, dependents, notes };
}

// ---------- remove, restore, list ----------
function readRemovals(db: DatabaseSync, projectId: string): Map<string, Row> {
  ensureRemovalTable(db);
  return new Map((db.prepare('select * from removals where project_id = ?').all(projectId) as Row[]).map((r) => [r.node_id as string, r]));
}

/** A removal made by a plain status edit (PATCH status 'retired'): one item, no reason. */
export function recordRemovalRow(db: DatabaseSync, projectId: string, id: string, by: string, previousStatus: NodeStatus): void {
  ensureRemovalTable(db);
  db.prepare(`insert or replace into removals (project_id, node_id, action_id, removed_by, removed_at, reason, with_ids, previous_status) values (?,?,?,?,?,?,?,?)`)
    .run(projectId, id, randomUUID(), by, new Date().toISOString(), null, '[]', previousStatus);
}
export function clearRemovalRow(db: DatabaseSync, projectId: string, id: string): void {
  ensureRemovalTable(db);
  db.prepare('delete from removals where project_id = ? and node_id = ?').run(projectId, id);
}

/** Status before removal for an item removed without a removals row (before this round): from its history. */
function statusBefore(repo: Repo, projectId: string, id: string): NodeStatus {
  for (const h of repo.nodeHistory(projectId, id)) {
    const s = h.snapshot?.status;
    if (s && s !== 'retired') return s;
  }
  return 'draft';
}

export interface RemoveResult { removed: GraphNode[]; actionId: string }

/**
 * Remove an item and the chosen dependents (`also` must be ids from the impact's dependents). One action:
 * every item gets a removals row with the same action id. Throws RemovalError on bad input.
 */
export function removeItems(repo: Repo, db: DatabaseSync, projectId: string, id: string, opts: { reason?: string; also?: string[] }, by: string): RemoveResult {
  const impact = removalImpact(repo, db, projectId, id);
  const allowed = new Set(impact.dependents.map((d) => d.id));
  const also = [...new Set((opts.also ?? []).map(String))].filter((x) => x !== id);
  const bad = also.filter((x) => !allowed.has(x));
  if (bad.length) throw new RemovalError('invalid', `${bad.join(', ')} ${bad.length === 1 ? 'is' : 'are'} not linked below ${id}, so ${bad.length === 1 ? 'it' : 'they'} cannot be removed with it. Remove ${bad.length === 1 ? 'it' : 'them'} on ${bad.length === 1 ? 'its' : 'their'} own.`);
  const reason = opts.reason?.replace(/\s+/g, ' ').trim().slice(0, 300) || undefined;
  // Parent before child, as the impact lists them.
  const ids = [id, ...impact.dependents.map((d) => d.id).filter((d) => also.includes(d))];
  const actionId = randomUUID();
  const at = new Date().toISOString();
  ensureRemovalTable(db);
  const removed: GraphNode[] = [];
  repo.transaction(() => {
    const ins = db.prepare(`insert or replace into removals (project_id, node_id, action_id, removed_by, removed_at, reason, with_ids, previous_status) values (?,?,?,?,?,?,?,?)`);
    for (const nid of ids) {
      const cur = repo.node(projectId, nid)!;
      // Not a human edit: removal is recorded in the removals table, and a restored item comes back as it was.
      removed.push(repo.updateNode(projectId, nid, { status: 'retired' }, by));
      ins.run(projectId, nid, actionId, by, at, reason ?? null, JSON.stringify(ids.filter((o) => o !== nid)), cur.status);
    }
  });
  return { removed, actionId };
}

/** Restore removed items to the status they had. `also` adds more removed items (usually those removed with it). */
export function restoreItems(repo: Repo, db: DatabaseSync, projectId: string, id: string, opts: { also?: string[] }, by: string): GraphNode[] {
  const ids = [id, ...[...new Set((opts.also ?? []).map(String))].filter((x) => x !== id)];
  const rows = readRemovals(db, projectId);
  for (const nid of ids) {
    const n = repo.node(projectId, nid);
    if (!n) throw new RemovalError('not-found', `There is no item ${nid} in this project.`);
    if (n.status !== 'retired') throw new RemovalError('conflict', `${nid} is not removed, so there is nothing to restore.`);
  }
  const restored: GraphNode[] = [];
  repo.transaction(() => {
    for (const nid of ids) {
      const prev = (rows.get(nid)?.previous_status as NodeStatus | undefined) ?? statusBefore(repo, projectId, nid);
      restored.push(repo.updateNode(projectId, nid, { status: prev === 'retired' ? 'draft' : prev }, by));
      db.prepare('delete from removals where project_id = ? and node_id = ?').run(projectId, nid);
    }
  });
  return restored;
}

function removalFrom(repo: Repo, projectId: string, n: GraphNode, r: Row | undefined): NodeRemoval {
  if (r) {
    const out: NodeRemoval = { by: r.removed_by, at: r.removed_at, with: JSON.parse(r.with_ids || '[]'), previousStatus: r.previous_status };
    if (r.reason) out.reason = r.reason;
    return out;
  }
  return { by: n.updatedBy, at: n.updatedAt, with: [], previousStatus: statusBefore(repo, projectId, n.id) };
}

/** GET /removed: every removed item, newest first. */
export function listRemoved(repo: Repo, db: DatabaseSync, projectId: string): RemovedItem[] {
  const rows = readRemovals(db, projectId);
  const links = jiraKeys(db, projectId);
  return repo.nodes(projectId, { status: 'retired' }).map((n) => {
    const r = removalFrom(repo, projectId, n, rows.get(n.id));
    const item: RemovedItem = { id: n.id, kind: n.kind, title: n.title, removedBy: r.by, removedAt: r.at, removedWith: r.with ?? [], previousStatus: r.previousStatus ?? 'draft' };
    if (r.reason) item.reason = r.reason;
    const k = jiraKeyOf(n, links); if (k) item.jiraKey = k;
    return item;
  }).sort((a, b) => (a.removedAt < b.removedAt ? 1 : a.removedAt > b.removedAt ? -1 : a.id.localeCompare(b.id, 'en', { numeric: true })));
}

/**
 * Serve removal details on removed items, and `derived.parentRemoved` on live items that hang off removed
 * ones (their parent, the requirement they are drawn from, or the item they verify or test).
 */
export function withRemoval<T extends GraphNode>(repo: Repo, db: DatabaseSync, projectId: string, list: T[]): T[] {
  if (!list.length) return list;
  const retired = new Set(repo.nodes(projectId, { status: 'retired' }).map((n) => n.id));
  if (!retired.size) return list;
  const rows = readRemovals(db, projectId);
  const edges = repo.edges(projectId, { type: ['parent', 'derives', 'raises', 'verifies', 'tests'] });
  const upstream = new Map<string, Set<string>>();
  const add = (child: string, parent: string) => { (upstream.get(child) ?? upstream.set(child, new Set()).get(child)!).add(parent); };
  for (const e of edges) {
    if (e.type === 'verifies' || e.type === 'tests') add(e.from, e.to); else add(e.to, e.from);
  }
  return list.map((n) => {
    if (n.status === 'retired') return { ...n, removal: removalFrom(repo, projectId, n, rows.get(n.id)) };
    const gone = [...(upstream.get(n.id) ?? [])].filter((p) => retired.has(p));
    return gone.length ? { ...n, derived: { ...(n.derived ?? {}), parentRemoved: gone.sort() } } : n;
  });
}

/** A short plain summary for a confirm button and the audit: "1 requirement and 3 linked items". */
export function removalSummary(nodes: GraphNode[]): string {
  if (!nodes.length) return 'nothing';
  const [first, ...rest] = nodes;
  return `${first.id} (${kindWord(first.kind)})${rest.length ? ` and ${rest.length} linked item${rest.length === 1 ? '' : 's'}: ${rest.map((n) => n.id).join(', ')}` : ''}`;
}
