// A read-only, in-memory view of one project's graph, loaded once per render.
// Every document renderer is a pure function of this view.
import type { Ctx } from '../context.ts';
import type {
  Project, ProjectSettings, GraphNode, GraphEdge, NodeKind, EdgeType, StageStatus, ResultStatus,
  RequirementData, BacklogData, Moscow, Sentence, OutlineNode, StakeholderRegister,
} from '../../../shared/types.ts';
import { stakeholderRegister } from '../stakeholders/load.ts';
import type { TestData } from '../../../shared/types.ts';
import { loadLanes } from '../intake/lanes.ts';
import { planProject } from '../automation/plan-all.ts';
import { buildDashboard } from '../results/dashboard.ts';
import { heldStories } from '../tradedesk/store.ts';
import type { Dashboard } from '../../../shared/types.ts';

export interface LatestResult {
  testId: string; status: ResultStatus; ranAt: string; runs: number;
  /** Origin and source of the run the latest result came from ('reference' runs tested the generated reference validator; source 'sample' runs ship with the sample project). */
  runOrigin?: string; runSource?: string;
}

/** How far the generated automation project gets with one test case (from the automation planner). */
export interface AutomationPlanEntry { completeness: string; missing: string }

/** One row of a glossary or definitions table found in the primary source document. */
export interface SourceTerm { term: string; definition: string; sentenceId: string }

/** What the documents need to know about the source documents (read once, never sent to a model). */
export interface SourceInfo {
  /** Name of the primary document (the BRD or FRD driving the graph), when there is one. */
  primaryName?: string;
  /** Every version id of the primary document: a citation `${versionId}:${idx}` is "in the BRD" when its prefix is one of these. */
  primaryVersionIds: Set<string>;
  /** A cited sentence by id (heading trail and text), or undefined when it is not stored. */
  sentence(id: string): Sentence | undefined;
  /** Term rows from a section headed Glossary, Definitions or Terms in the primary document. */
  glossary: SourceTerm[];
  /** Every uploaded file of the project (current version), with a lazy, cached read of its parsed sentences. */
  files?: SourceFile[];
}

/** One uploaded file as the documents see it: its parsed sentences only (never the raw bytes). */
export interface SourceFile { docId: string; name: string; format: string; versionId: string; primary: boolean; sentences(): Sentence[];
  /** Diagram files: shape sentence position to the position of the swimlane sentence it sits in (intake/lanes.ts). */
  lanes?(): Map<number, number> }

export const NO_SOURCES: SourceInfo = { primaryVersionIds: new Set(), sentence: () => undefined, glossary: [] };

export interface Graph {
  project: Project;
  settings: ProjectSettings;
  nodes: GraphNode[];
  edges: GraphEdge[];
  stages: StageStatus[];
  /** The primary source document's versions, cited sentences and glossary. Empty in a graph built without sources. */
  sources: SourceInfo;
  /** Latest result per test id; empty when no results have been recorded. */
  results: Map<string, LatestResult>;
  /** True when a test_results table exists and holds at least one matched result. */
  hasResults: boolean;
  byId: Map<string, GraphNode>;
  kind<D = unknown>(k: NodeKind): GraphNode<D>[];
  get<D = unknown>(id: string): GraphNode<D> | undefined;
  /** Nodes that `id` points to along edges of the given type(s). */
  out<D = unknown>(id: string, type?: EdgeType | EdgeType[]): GraphNode<D>[];
  /** Nodes that point at `id` along edges of the given type(s). */
  in<D = unknown>(id: string, type?: EdgeType | EdgeType[]): GraphNode<D>[];
  /** The stakeholder register read from the source documents (lazy and cached); absent in a graph built without a database. */
  stakeholders?: () => StakeholderRegister;
  /** Per test case, what the generated automation project can run (lazy and cached); absent in a graph built without a database. */
  automationPlan?: () => Map<string, AutomationPlanEntry>;
  /** The test progress dashboard (lazy and cached): the documents state the same figures under the same evidence rule. */
  dashboard?: () => Dashboard | undefined;
  /** Stories an applied scope trade holds after go-live, with the reason (tradedesk/store.ts). Absent or empty: no such trade. */
  heldAfterGoLive?: () => Map<string, string>;
}

export const DEFAULT_SETTINGS: ProjectSettings = {
  levelNames: { l0: 'Parent Epic', l1: 'Epic', l2: 'Feature', l3: 'Story', l4: 'Sub-task' },
  featureMeaning: 'sub-capability',
  raidLabel: 'RAID',
  sprintLengthDays: 10,
  teamCapacityPerSprint: 30,
  velocityAssumption: 25,
  sprintStartDate: new Date().toISOString().slice(0, 10),
  estimateScale: 'fibonacci',
  exitCriteria: { minExecutedPct: 95, minPassPct: 95, maxOpenCritical: 0, maxOpenHigh: 2, requireAllMustHaveCovered: true, maxFlaky: 3 },
};

const naturalCmp = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
export function byNodeId(a: { id: string }, b: { id: string }): number { return naturalCmp.compare(a.id, b.id); }

export function buildGraph(input: {
  project: Project; nodes: GraphNode[]; edges: GraphEdge[]; stages?: StageStatus[]; results?: LatestResult[]; sources?: SourceInfo;
}): Graph {
  const settings: ProjectSettings = { ...DEFAULT_SETTINGS, ...(input.project.settings ?? {}) };
  settings.levelNames = { ...DEFAULT_SETTINGS.levelNames, ...(input.project.settings?.levelNames ?? {}) };
  settings.exitCriteria = { ...DEFAULT_SETTINGS.exitCriteria, ...(input.project.settings?.exitCriteria ?? {}) };
  const nodes = input.nodes.filter((n) => n.status !== 'retired').slice().sort(byNodeId);
  const byId = new Map(nodes.map((n) => [n.id, n] as const));
  const edges = input.edges.filter((e) => byId.has(e.from) && byId.has(e.to));
  const outIdx = new Map<string, GraphEdge[]>();
  const inIdx = new Map<string, GraphEdge[]>();
  for (const e of edges) {
    (outIdx.get(e.from) ?? outIdx.set(e.from, []).get(e.from)!).push(e);
    (inIdx.get(e.to) ?? inIdx.set(e.to, []).get(e.to)!).push(e);
  }
  const kindIdx = new Map<NodeKind, GraphNode[]>();
  for (const n of nodes) (kindIdx.get(n.kind) ?? kindIdx.set(n.kind, []).get(n.kind)!).push(n);
  const match = (t: EdgeType, type?: EdgeType | EdgeType[]) => !type || (Array.isArray(type) ? type.includes(t) : t === type);
  const uniq = (list: GraphNode[]) => [...new Map(list.map((n) => [n.id, n])).values()].sort(byNodeId);
  const results = new Map((input.results ?? []).map((r) => [r.testId, r] as const));
  return {
    project: input.project, settings, nodes, edges, stages: input.stages ?? [], results, sources: input.sources ?? NO_SOURCES,
    hasResults: results.size > 0, byId,
    kind: <D>(k: NodeKind) => (kindIdx.get(k) ?? []) as GraphNode<D>[],
    get: <D>(id: string) => byId.get(id) as GraphNode<D> | undefined,
    out: <D>(id: string, type?: EdgeType | EdgeType[]) =>
      uniq((outIdx.get(id) ?? []).filter((e) => match(e.type, type)).map((e) => byId.get(e.to)!)) as GraphNode<D>[],
    in: <D>(id: string, type?: EdgeType | EdgeType[]) =>
      uniq((inIdx.get(id) ?? []).filter((e) => match(e.type, type)).map((e) => byId.get(e.from)!)) as GraphNode<D>[],
  };
}

/** Load the graph of a project through the repo (and test results through ctx.db when that table exists). */
export function loadGraph(ctx: Ctx, projectId: string): Graph {
  const project = ctx.repo.getProject(projectId);
  if (!project) throw new Error(`Project ${projectId} was not found.`);
  const pid = project.id;
  let stages: StageStatus[] = [];
  try { stages = ctx.repo.stages(pid); } catch { stages = []; }
  const g = buildGraph({ project, nodes: ctx.repo.nodes(pid), edges: ctx.repo.edges(pid), stages, results: readLatestResults(ctx, pid), sources: readSources(ctx, pid) });
  let register: StakeholderRegister | undefined;
  g.stakeholders = () => {
    if (!register) { try { register = stakeholderRegister(ctx, pid); } catch { register = { stakeholders: [], documents: [], restored: 0 }; } }
    return register;
  };
  let autoPlan: Map<string, AutomationPlanEntry> | undefined;
  g.automationPlan = () => {
    if (!autoPlan) {
      autoPlan = new Map();
      try {
        // The same classification the Automation screen, the dashboard and the stage rail use.
        const { plans } = planProject(ctx.repo, pid, project.key);
        for (const t of g.kind<TestData>('test')) {
          const p = plans.get(t.id);
          if (p) autoPlan.set(t.id, { completeness: p.completeness, missing: p.missing });
        }
      } catch { /* no plan: callers fall back to the stored automation status */ }
    }
    return autoPlan;
  };
  let dash: Dashboard | undefined | null = null;
  g.dashboard = () => {
    if (dash === null) {
      // only when results can exist: rendering a document never creates the result tables
      let has = false;
      try { has = !!ctx.db.prepare(`select name from sqlite_master where type='table' and name='test_runs'`).get(); } catch { has = false; }
      try { dash = has ? buildDashboard(ctx, pid) : undefined; } catch { dash = undefined; }
    }
    return dash;
  };
  g.heldAfterGoLive = () => new Map([...heldStories(ctx.db, pid, (id) => g.get(id)?.createdAt)].map(([id, h]) => [id, h.why]));
  return g;
}

/** The primary document's version ids, a cached sentence lookup and the glossary rows of its current version. */
export function readSources(ctx: Ctx, projectId: string): SourceInfo {
  const files = readSourceFiles(ctx, projectId);
  const base = readPrimarySources(ctx, projectId);
  return files.length ? { ...base, files } : base;
}

/** Every uploaded file's current version, read lazily (deterministic, never sent to a model). */
export function readSourceFiles(ctx: Ctx, projectId: string): SourceFile[] {
  try {
    return ctx.repo.listDocs(projectId).flatMap((d) => {
      const versions = ctx.repo.listDocVersions(d.id);
      const v = versions.find((x) => x.version === d.currentVersion) ?? versions[versions.length - 1];
      if (!v) return [];
      let cache: Sentence[] | undefined;
      const sentences = () => { if (!cache) { try { cache = ctx.repo.sentences(v.id); } catch { cache = []; } } return cache; };
      let laneCache: Map<number, number> | undefined;
      const lanes = () => { if (!laneCache) laneCache = loadLanes(ctx.db, v.id); return laneCache; };
      return [{ docId: d.id, name: d.name, format: String(d.format ?? ''), versionId: v.id, primary: !!d.primary, sentences, lanes }];
    });
  } catch {
    return [];
  }
}

function readPrimarySources(ctx: Ctx, projectId: string): SourceInfo {
  try {
    const primary = ctx.repo.primaryDoc(projectId);
    if (!primary) return NO_SOURCES;
    const versions = ctx.repo.listDocVersions(primary.id);
    const current = versions.find((v) => v.version === primary.currentVersion) ?? versions[versions.length - 1];
    const cache = new Map<string, Sentence | undefined>();
    const sentence = (id: string) => {
      if (!cache.has(id)) { let s: Sentence | undefined; try { s = ctx.repo.sentence(id); } catch { s = undefined; } cache.set(id, s); }
      return cache.get(id);
    };
    const glossary = current ? glossaryFromOutline(current.outline ?? [], ctx.repo.sentences(current.id)) : [];
    return { primaryName: primary.name, primaryVersionIds: new Set(versions.map((v) => v.id)), sentence, glossary };
  } catch {
    return NO_SOURCES;
  }
}

const GLOSSARY_HEADING = /^(?:[\d.]+\s+)?(?:glossary|definitions?|terms(?: and definitions)?|key terms|definition of terms|terminology)\b/i;

/**
 * Term rows from every section headed Glossary, Definitions or Terms: table rows (the "term" and "definition"
 * columns, or the first two) and "Term: definition" or "Term means definition" lines. Deterministic, no model.
 */
export function glossaryFromOutline(outline: OutlineNode[], sentences: Sentence[]): SourceTerm[] {
  const out: SourceTerm[] = [];
  const seen = new Set<string>();
  const add = (term: string, definition: string, sentenceId: string) => {
    const t = term.trim().replace(/\s+/g, ' ');
    const d = definition.trim().replace(/\s+/g, ' ');
    if (!t || !d || t.length > 80 || /^(term|word|acronym|abbreviation)s?$/i.test(t)) return;
    const k = t.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ term: t, definition: d, sentenceId });
  };
  for (const o of outline.filter((x) => GLOSSARY_HEADING.test(x.title.trim()))) {
    for (const s of sentences.filter((x) => x.idx >= o.firstSentence && x.idx <= o.lastSentence && x.kind !== 'heading')) {
      if (s.table && s.table.cells.length >= 2) {
        const h = s.table.headers.map((x) => x.toLowerCase());
        let ti = h.findIndex((x) => /term|word|acronym|abbreviation|name/.test(x));
        let di = h.findIndex((x) => /definition|meaning|description|explanation/.test(x));
        if (ti < 0) ti = 0;
        if (di < 0 || di === ti) di = ti === 0 ? 1 : 0;
        add(s.table.cells[ti] ?? '', s.table.cells[di] ?? '', s.id);
        continue;
      }
      const m = /^([^:]{2,60}):\s+(.+)$/.exec(s.text) ?? /^(.{2,60}?)\s+(?:means|is defined as|refers to)\s+(.+)$/i.exec(s.text);
      if (m) add(m[1], m[2], s.id);
    }
  }
  return out;
}

/**
 * The testing area owns `test_results` and `test_runs`. Their column names are not part of the contract, so this reads
 * them defensively (snake_case or camelCase) and returns nothing when the tables are absent.
 */
export function readLatestResults(ctx: Ctx, projectId: string): LatestResult[] {
  try {
    const has = ctx.db.prepare(`select name from sqlite_master where type='table' and name='test_results'`).get();
    if (!has) return [];
    const hasRuns = ctx.db.prepare(`select name from sqlite_master where type='table' and name='test_runs'`).get();
    let rows: Record<string, unknown>[];
    try {
      let withOrigin: Record<string, unknown>[] | undefined;
      if (hasRuns) {
        try {
          withOrigin = ctx.db.prepare(`select r.*, t.origin as run_origin__, t.source as run_source__ from test_results r join test_runs t on t.id = r.run_id where t.project_id = ?`).all(projectId) as Record<string, unknown>[];
        } catch { withOrigin = undefined; }
      }
      rows = withOrigin ?? (hasRuns
        ? ctx.db.prepare(`select r.* from test_results r join test_runs t on t.id = r.run_id where t.project_id = ?`).all(projectId) as Record<string, unknown>[]
        : ctx.db.prepare(`select * from test_results where project_id = ?`).all(projectId) as Record<string, unknown>[]);
    } catch {
      rows = ctx.db.prepare(`select * from test_results`).all() as Record<string, unknown>[];
    }
    const latest = new Map<string, LatestResult>();
    for (const r of rows) {
      const testId = (r.test_id ?? r.testId) as string | undefined;
      const status = r.status as ResultStatus | undefined;
      const ranAt = String(r.ran_at ?? r.ranAt ?? '');
      if (!testId || !status) continue;
      const prev = latest.get(testId);
      const runOrigin = r.run_origin__ == null ? undefined : String(r.run_origin__);
      const runSource = r.run_source__ == null ? undefined : String(r.run_source__);
      if (!prev) latest.set(testId, { testId, status, ranAt, runs: 1, ...(runOrigin ? { runOrigin } : {}), ...(runSource ? { runSource } : {}) });
      else {
        prev.runs++;
        if (ranAt >= prev.ranAt) {
          prev.status = status; prev.ranAt = ranAt;
          if (runOrigin) prev.runOrigin = runOrigin; else delete prev.runOrigin;
          if (runSource) prev.runSource = runSource; else delete prev.runSource;
        }
      }
    }
    return [...latest.values()];
  } catch {
    return [];
  }
}

// ---------- shared graph queries used by several renderers and the planner ----------

export const MOSCOW_RANK: Record<Moscow, number> = { must: 0, should: 1, could: 2, wont: 3 };

export function stories(g: Graph): GraphNode<BacklogData>[] {
  return g.kind<BacklogData>('backlog').filter((n) => n.data?.level === 3);
}

/** Requirements a backlog item derives from, walking up the parent chain when the item has none of its own. */
export function requirementsOf(g: Graph, id: string): GraphNode<RequirementData>[] {
  const seen = new Set<string>();
  let cur: string | undefined = id;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const reqs = g.in<RequirementData>(cur, 'derives').filter((n) => n.kind === 'requirement');
    if (reqs.length) return reqs;
    cur = g.in(cur, 'parent')[0]?.id;
  }
  return [];
}

/** Highest MoSCoW priority of the requirements behind a story; "should" when nothing is linked. */
export function storyPriority(g: Graph, id: string): Moscow {
  const reqs = requirementsOf(g, id);
  if (!reqs.length) return 'should';
  return reqs.map((r) => r.data.priority ?? 'should').sort((a, b) => MOSCOW_RANK[a] - MOSCOW_RANK[b])[0];
}

/** The capability a node rolls up to: directly derived capability of its requirements, or via capabilityRef. */
export function capabilityOf(g: Graph, req: GraphNode<RequirementData>): GraphNode | undefined {
  const direct = g.out(req.id, 'derives').find((n) => n.kind === 'capability');
  if (direct) return direct;
  const ref = req.data?.capabilityRef;
  if (!ref) return undefined;
  return g.kind<{ number: string }>('capability').find((c) => c.data?.number === ref || c.id === `CAP-${ref}`);
}
