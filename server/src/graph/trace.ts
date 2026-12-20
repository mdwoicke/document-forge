// The trace thread: from any item, back to the requirements and the source sentences that justify
// it, and forward to backlog, components, tests, Jira issues and the latest test results.
import type { DatabaseSync } from 'node:sqlite';
import type { Repo } from '../context.ts';
import type {
  Trace, TraceItem, GraphNode, Sentence, BacklogData, RequirementData, TestData, CapabilityData, DefectData, ResultStatus,
} from '../../../shared/types.ts';
import { LineageIndex, RANK, kindOrder, naturalCompare } from './lineage.ts';

type Row = Record<string, any>;

export interface LatestResult { id: string; testId: string; status: ResultStatus; ranAt: string; message?: string; durationMs: number; runId: string }

/** Latest test_results row per test id for a project. */
export function latestResults(db: DatabaseSync, projectId: string, testIds?: string[]): Map<string, LatestResult> {
  // The results area writes test_results without project_id and ties each row to a test_runs row.
  const rows = db.prepare(`select r.id, r.run_id, r.test_id, r.status, r.ran_at, r.message, r.duration_ms
    from test_results r left join test_runs t on t.id = r.run_id
    where coalesce(r.project_id, t.project_id) = ? and r.test_id is not null order by r.ran_at, r.rowid`).all(projectId) as Row[];
  const want = testIds ? new Set(testIds) : undefined;
  const out = new Map<string, LatestResult>();
  for (const r of rows) {
    if (want && !want.has(r.test_id)) continue;
    const lr: LatestResult = { id: r.id, testId: r.test_id, status: r.status, ranAt: r.ran_at, durationMs: Number(r.duration_ms) || 0, runId: r.run_id };
    if (r.message) lr.message = r.message;
    out.set(r.test_id, lr); // later rows overwrite earlier ones
  }
  return out;
}

function nodeDetail(n: GraphNode, levelNames: string[]): string | undefined {
  const d = (n.data ?? {}) as Record<string, any>;
  switch (n.kind) {
    case 'requirement': { const r = d as RequirementData; return [r.priority, r.type].filter(Boolean).join(', ') || undefined; }
    case 'backlog': { const bd = d as BacklogData; const lv = levelNames[Number(bd.level)] ?? 'Backlog item'; return bd.estimate ? `${lv}, ${bd.estimate.points} points` : lv; }
    case 'capability': return `Capability ${(d as CapabilityData).number ?? ''}`.trim();
    case 'test': { const t = d as TestData; return [t.type && `${t.type} test`, t.layer, t.priority].filter(Boolean).join(', ') || undefined; }
    case 'defect': { const df = d as DefectData; return [df.severity, df.state].filter(Boolean).join(', ') || undefined; }
    default: return undefined;
  }
}

export function buildTrace(repo: Repo, db: DatabaseSync, projectId: string, focusId: string): Trace {
  const focus = repo.node(projectId, focusId);
  if (!focus) throw Object.assign(new Error(`There is no item ${focusId} in this project.`), { code: 'not-found' });
  const project = repo.getProject(projectId);
  const ln = project?.settings.levelNames;
  const levelNames = ln ? [ln.l0, ln.l1, ln.l2, ln.l3, ln.l4] : ['Parent Epic', 'Epic', 'Feature', 'Story', 'Sub-task'];

  const all = new Map(repo.nodes(projectId).map((n) => [n.id, n] as const));
  const live = (id: string) => { const n = all.get(id); return n && n.status !== 'retired' ? n : undefined; };
  const idx = new LineageIndex(repo.edges(projectId));

  // Upstream: walk towards requirements. A node with any non-parent upstream link ignores its
  // parent link, so a story traces to its own requirement rather than to everything under its epic.
  const ancestors = new Set<string>();
  const upQueue = [focus.id];
  const seenUp = new Set([focus.id]);
  while (upQueue.length) {
    const id = upQueue.shift()!;
    const n = all.get(id);
    if (!n || n.kind === 'requirement') continue;
    let ups = idx.upstreamOf(id).filter((x) => live(x.id));
    if (ups.some((x) => x.type !== 'parent')) ups = ups.filter((x) => x.type !== 'parent');
    if (n.kind === 'capability') {
      // Requirements also point at a capability through data.capabilityRef.
      const num = (n.data as CapabilityData)?.number;
      if (num) for (const r of all.values()) if (r.kind === 'requirement' && r.status !== 'retired' && (r.data as RequirementData)?.capabilityRef === num) ups.push({ id: r.id, type: 'derives' });
    }
    for (const u of ups) {
      if (seenUp.has(u.id)) continue;
      seenUp.add(u.id);
      ancestors.add(u.id);
      upQueue.push(u.id);
    }
  }

  // Downstream: everything that descends from the focus. Requirements are never downstream, and
  // the walk does not pass through a capability other than the focus (it would pull in every item under it).
  const descendants = new Set<string>();
  const downQueue = [focus.id];
  const seenDown = new Set([focus.id]);
  while (downQueue.length) {
    const id = downQueue.shift()!;
    const n = all.get(id);
    if (!n || (n.kind === 'capability' && id !== focus.id)) continue;
    for (const d of idx.downstreamOf(id)) {
      const dn = live(d.id);
      if (!dn || dn.kind === 'requirement' || seenDown.has(d.id) || ancestors.has(d.id)) continue;
      seenDown.add(d.id);
      descendants.add(d.id);
      downQueue.push(d.id);
    }
  }

  const toItem = (n: GraphNode): TraceItem => {
    const it: TraceItem = { id: n.id, kind: n.kind, title: n.title, status: n.status };
    const detail = nodeDetail(n, levelNames);
    if (detail) it.detail = detail;
    return it;
  };

  // Source sentences: cited by the requirements in the thread (and by the focus itself).
  const sentenceIds: string[] = [];
  const citing = [...ancestors].map((id) => all.get(id)!).filter((n) => n.kind === 'requirement');
  citing.push(focus);
  for (const n of citing) for (const c of n.citations) if (!sentenceIds.includes(c.sentenceId)) sentenceIds.push(c.sentenceId);
  const sentences: Sentence[] = [];
  for (const sid of sentenceIds) { const s = repo.sentence(sid); if (s) sentences.push(s); }
  const docNames = new Map(repo.listDocs(projectId).map((d) => [d.id, d.name] as const));
  const sentenceItems: TraceItem[] = sentences.map((s) => ({
    id: s.id, kind: 'sentence', title: s.text,
    detail: [`S-${s.idx}`, docNames.get(s.docId), s.sectionPath.length ? s.sectionPath.join(' > ') : undefined].filter(Boolean).join(', '),
  }));

  // Outcomes: Jira issues and latest results for every node in the thread.
  const thread = [...ancestors, focus.id, ...descendants];
  const jiraItems: TraceItem[] = [];
  const links = db.prepare('select node_id, jira_key from jira_links where project_id = ?').all(projectId) as Row[];
  const inThread = new Set(thread);
  for (const l of links) {
    if (!inThread.has(l.node_id)) continue;
    jiraItems.push({ id: l.jira_key, kind: 'jira', title: l.jira_key, detail: `Linked to ${l.node_id}` });
  }
  const testIds = thread.filter((id) => all.get(id)?.kind === 'test');
  const latest = latestResults(db, projectId, testIds);
  const resultItems: TraceItem[] = [];
  for (const tid of testIds) {
    const r = latest.get(tid);
    if (!r) continue;
    resultItems.push({ id: r.id, kind: 'result', title: `${tid} ${r.status}`, status: r.status, detail: `Last run ${r.ranAt}${r.message ? `: ${r.message}` : ''}` });
  }

  const columns = (items: TraceItem[]): TraceItem[][] => {
    const byRank = new Map<number, TraceItem[]>();
    for (const it of items) {
      const rank = RANK[it.kind] ?? 2;
      const list = byRank.get(rank) ?? [];
      list.push(it);
      byRank.set(rank, list);
    }
    return [...byRank.entries()].sort((a, b) => a[0] - b[0]).map(([, list]) =>
      list.sort((a, b) => kindOrder(a.kind) - kindOrder(b.kind) || naturalCompare(a.id, b.id)));
  };

  // A live item that hangs off a removed one says so: the removed parent or source is shown, marked removed.
  const removedUps = focus.status === 'retired' ? [] : [...new Set(idx.upstreamOf(focus.id).map((x) => x.id))]
    .filter((id) => all.get(id)?.status === 'retired' && !ancestors.has(id))
    .map((id) => ({ ...toItem(all.get(id)!), detail: 'Removed. It stays in the history and can be restored.' }));
  const upstream = columns([...sentenceItems, ...[...ancestors].map((id) => toItem(all.get(id)!)), ...removedUps]);
  upstream.push([toItem(focus)]); // the focus is the last upstream column
  const downstream = columns([...[...descendants].map((id) => toItem(all.get(id)!)), ...jiraItems, ...resultItems]);
  return { focus: focus.id, upstream, downstream, sentences };
}
