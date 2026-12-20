// Reads the project graph and lays out the Jira rows (one per backlog node and, optionally, per
// test case) in hierarchy order. Shared by the CSV/Excel export and by the REST push, so both see
// the same summaries, descriptions, labels and parents.
import { createHash } from 'node:crypto';
import type { BacklogData, GraphNode, Moscow, Project, QuestionData, RequirementData, TestData } from '../../../shared/types.ts';
import type { Ctx } from '../context.ts';
import { type Block, blocksToText } from './adf.ts';
import { type FullMapping, forgeLabel, getMapping, slugLabel } from './mapping.ts';
import { getLinks, getParentChoices } from './store.ts';

export type RowLevel = 0 | 1 | 2 | 3 | 4 | 'test';

export interface PlannedRow {
  nodeId: string;
  kind: 'backlog' | 'test';
  level: RowLevel;
  issueType: string;
  /** Jira hierarchy level of the issue type: 2 above epic, 1 epic, 0 standard, -1 sub-task. */
  jiraLevel: number;
  summary: string;
  blocks: Block[];
  descriptionText: string;
  labels: string[];
  storyPoints?: number;
  /** The row this row is parented to in Jira (nearest emitted ancestor one level up). */
  parentNodeId?: string;
  /** The direct parent in the Forge graph (may differ when a level was flattened). */
  forgeParentId?: string;
  /** For tests: the story the test is linked to. */
  storyNodeId?: string;
  priority: string;
  acceptanceText: string;
  component: string;
  sprint: string;
  requirementIds: string[];
  steps?: { action: string; expected: string; data?: string }[];
  testPreconditions?: string[];
  /** Hash of everything that is written to Jira for this row; stored as pushed_hash. */
  hash: string;
}

/** A warning about the export with the items it concerns, so the screen can link to them. */
export interface PlanNotice {
  code: 'two-parents' | 'test-without-story' | 'parent-loop' | 'skips-a-level' | 'subtask-without-parent' | 'epic-name-shared' | 'removed-in-forge';
  message: string;
  /** The items concerned, with their kind so the screen links to the right place. */
  items: { id: string; kind: 'backlog' | 'test'; title: string }[];
  /** For two-parents: every parent the item has, which one the export uses, and why. */
  choice?: {
    childId: string;
    candidates: { id: string; title: string }[];
    chosen: string;
    why: 'first-linked' | 'person';
    /** For why 'person': the user id of who chose, and when. */
    chosenBy?: string;
    chosenAt?: string;
  };
}

export interface Plan {
  project: Project;
  mapping: FullMapping;
  rows: PlannedRow[];
  warnings: string[];
  /** The same warnings as structured notices (warnings stays for the file, the header and the dry run). */
  notices: PlanNotice[];
  /** Hash over all rows in order: changes whenever the graph-derived plan changes. */
  planHash: string;
}

export interface PlanOptions {
  includeTests?: boolean;
  /** Issue type name (lower case) -> hierarchy level, from createmeta. Guessed from names when absent. */
  typeLevels?: Record<string, number>;
  /**
   * For tests: allow a test's Parent to be its story, which only happens when the test type is a
   * sub-task type. With a standard type such as "Test" the story link is a label (CSV) or an issue link (push).
   */
  testsParented?: boolean;
}

const MOSCOW_PRIORITY: Record<Moscow, string> = { must: 'High', should: 'Medium', could: 'Low', wont: 'Lowest' };
const TEST_PRIORITY: Record<TestData['priority'], string> = { critical: 'Highest', high: 'High', medium: 'Medium', low: 'Low' };
const MOSCOW_RANK: Record<Moscow, number> = { must: 0, should: 1, could: 2, wont: 3 };

export function sha(s: string): string { return createHash('sha256').update(s).digest('hex'); }

export function guessLevel(typeName: string, m: FullMapping): number {
  const n = typeName.trim().toLowerCase();
  if (!n) return 0;
  if (/sub-?task/.test(n)) return -1;
  if (n === 'epic') return 1;
  if (m.issueTypes.l0 && n === m.issueTypes.l0.trim().toLowerCase()) return 2;
  return 0;
}

/**
 * The address people use to open Document Forge, for trace links in Jira. Set by an admin on the
 * Jira screen (setting server.publicUrl) or with the FORGE_PUBLIC_URL environment variable.
 * Empty when neither is set: a localhost link is useless to anyone reading the issue in Jira.
 */
export function publicBaseUrl(ctx: Ctx): string {
  const s = ctx.repo.getSetting<string>('server.publicUrl', '') || process.env.FORGE_PUBLIC_URL || '';
  return String(s).trim().replace(/\/+$/, '');
}

/** Trace deep link for a node, or undefined when no public address is configured. */
export function traceUrl(ctx: Ctx, project: Project, nodeId: string): string | undefined {
  const base = publicBaseUrl(ctx);
  if (!base) return undefined;
  // The web routes project screens at #/p/:key/<screen>; the trace deep link below is an assumption (see report).
  return `${base}/#/p/${encodeURIComponent(project.key)}/trace/${encodeURIComponent(nodeId)}`;
}

/** Labels Forge itself generates, so a push only ever removes labels of these shapes (or ones it wrote). */
export function isForgeGeneratedLabel(l: string): boolean {
  return /^(forge-|parent-epic-|parent-|feature-|tests-|test-)/.test(l) || l === 'feature' || l === 'forge-test' || l === 'open-question' || l === 'open-conflict';
}

function forgeIdLine(ctx: Ctx, project: Project, id: string): string {
  const t = traceUrl(ctx, project, id);
  return t ? `Forge ID: ${id}. Trace: ${t}` : `Forge ID: ${id}.`;
}

export function buildPlan(ctx: Ctx, projectId: string, opts: PlanOptions = {}): Plan {
  const project = ctx.repo.getProject(projectId);
  if (!project) throw Object.assign(new Error('The project was not found.'), { code: 'not-found' });
  const m = getMapping(project);
  const includeTests = opts.includeTests ?? m.includeTests;
  const warnings: string[] = [];
  const notices: PlanNotice[] = [];
  const note = (n: PlanNotice) => { warnings.push(n.message); notices.push(n); };
  const level = (t: string) => {
    const k = t.trim().toLowerCase();
    return opts.typeLevels && k in opts.typeLevels ? opts.typeLevels[k] : guessLevel(t, m);
  };

  const backlog = ctx.repo.nodes<BacklogData>(project.id, { kind: 'backlog' }).filter((n) => n.status !== 'retired');
  const byId = new Map(backlog.map((n) => [n.id, n]));
  // Items a person removed are never exported or pushed. Those already in Jira stay there: name their keys so a
  // person can remove them in Jira (Forge never deletes in Jira, except through a push rollback).
  {
    const links = getLinks(ctx.db, project.id);
    const gone = ctx.repo.nodes(project.id, { status: 'retired' }).filter((n) => (n.kind === 'backlog' || n.kind === 'test') && links.has(n.id))
      .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
    if (gone.length) {
      note({
        code: 'removed-in-forge',
        message: `${gone.length === 1 ? 'An item' : `${gone.length} items`} removed in Document Forge ${gone.length === 1 ? 'is' : 'are'} still in Jira: ${gone.map((n) => `${n.id} is ${links.get(n.id)!.jiraKey}`).join(', ')}. ${gone.length === 1 ? 'It is' : 'They are'} left out of the export and the push. Remove ${gone.length === 1 ? 'it' : 'them'} in Jira, or use Jira rollback.`,
        items: gone.map((n) => ({ id: n.id, kind: n.kind as 'backlog' | 'test', title: n.title })),
      });
    }
  }
  const parentOf = new Map<string, string>();
  const childrenOf = new Map<string, string[]>();
  const title = (id: string) => byId.get(id)?.title ?? '';
  // Every parent of each item, in the order the links were made (edges come back by creation time).
  const candidates = new Map<string, string[]>();
  for (const e of ctx.repo.edges(project.id, { type: 'parent' })) {
    if (!byId.has(e.from) || !byId.has(e.to)) continue;
    const list = candidates.get(e.to) ?? [];
    if (!list.includes(e.from)) list.push(e.from);
    candidates.set(e.to, list);
  }
  // Jira allows one parent. A person's choice (stored beside the export, not in the backlog) wins when it
  // is still one of the item's parents; otherwise the parent linked first is used.
  const choices = getParentChoices(ctx.db, project.id);
  for (const [child, list] of candidates) {
    let chosen = list[0];
    const pick = choices.get(child);
    const byPerson = list.length > 1 && !!pick && list.includes(pick.parentId);
    if (byPerson) chosen = pick!.parentId;
    if (list.length > 1) {
      const others = list.filter((x) => x !== chosen);
      note({
        code: 'two-parents',
        message: `${child} has ${list.length} parents in the backlog (${list.join(', ')}); Jira allows one, so ${chosen} is used ${byPerson ? 'because a person chose it' : 'because it was linked first'}. ${others.join(', ')} ${others.length === 1 ? 'is' : 'are'} left out of the file.`,
        items: [{ id: child, kind: 'backlog', title: title(child) }, ...list.map((id) => ({ id, kind: 'backlog' as const, title: title(id) }))],
        choice: { childId: child, candidates: list.map((id) => ({ id, title: title(id) })), chosen, why: byPerson ? 'person' : 'first-linked', ...(byPerson ? { chosenBy: pick!.chosenBy, chosenAt: pick!.chosenAt } : {}) },
      });
    }
    parentOf.set(child, chosen);
    childrenOf.set(chosen, [...(childrenOf.get(chosen) ?? []), child]);
  }
  // Cycle guard: drop a parent link that would close a loop.
  for (const id of [...parentOf.keys()]) {
    const seen = new Set<string>([id]);
    let cur = parentOf.get(id);
    while (cur) {
      if (seen.has(cur)) {
        note({ code: 'parent-loop', message: `The backlog has a parent loop through ${id}; that link is ignored in the export.`, items: [{ id, kind: 'backlog', title: title(id) }] });
        const p = parentOf.get(id)!;
        childrenOf.set(p, (childrenOf.get(p) ?? []).filter((c) => c !== id));
        parentOf.delete(id); break;
      }
      seen.add(cur); cur = parentOf.get(cur);
    }
  }
  const sortKey = (n: GraphNode<BacklogData>) => [n.data?.rank ?? Number.MAX_SAFE_INTEGER, n.data?.level ?? 9, n.id] as const;
  const cmp = (a: string, b: string) => {
    const ka = sortKey(byId.get(a)!), kb = sortKey(byId.get(b)!);
    return ka[0] - kb[0] || ka[1] - kb[1] || (ka[2] < kb[2] ? -1 : ka[2] > kb[2] ? 1 : 0);
  };
  // Depth-first order so siblings stay together.
  const order: string[] = [];
  const visit = (id: string, seen: Set<string>) => {
    if (seen.has(id)) return; seen.add(id); order.push(id);
    for (const c of [...(childrenOf.get(id) ?? [])].sort(cmp)) visit(c, seen);
  };
  const seen = new Set<string>();
  for (const id of backlog.map((n) => n.id).filter((id) => !parentOf.has(id)).sort(cmp)) visit(id, seen);
  for (const id of backlog.map((n) => n.id).sort(cmp)) visit(id, seen); // anything left (should not happen)
  const orderIdx = new Map(order.map((id, i) => [id, i]));

  // Requirement links.
  // Live requirements only: a removed requirement is not named in Jira.
  const reqs = new Map(ctx.repo.nodes<RequirementData>(project.id, { kind: 'requirement' }).filter((r) => r.status !== 'retired').map((r) => [r.id, r]));
  const derivesTo = new Map<string, string[]>();
  for (const e of ctx.repo.edges(project.id, { type: 'derives' })) {
    if (reqs.has(e.from)) derivesTo.set(e.to, [...(derivesTo.get(e.to) ?? []), e.from]);
  }
  const reqIdsFor = (id: string): string[] => {
    let cur: string | undefined = id;
    const guard = new Set<string>();
    while (cur && !guard.has(cur)) {
      guard.add(cur);
      const r = derivesTo.get(cur);
      if (r?.length) return [...new Set(r)].sort();
      cur = parentOf.get(cur);
    }
    return [];
  };
  const reqLabel = (id: string) => { const ref = reqs.get(id)?.data?.sourceRef?.trim(); return ref ? `${id} (${ref})` : id; };

  // Open signals on source requirements: unresolved conflicts and blocking questions that are open or
  // only accepted as a working assumption. Computed from the graph; nothing here changes stored nodes.
  const questions = new Map(ctx.repo.nodes<QuestionData>(project.id, { kind: 'question' }).filter((q) => q.status !== 'retired').map((q) => [q.id, q]));
  const raisedBy = new Map<string, string[]>();
  for (const e of ctx.repo.edges(project.id, { type: 'raises' })) {
    if (reqs.has(e.from) && questions.has(e.to)) raisedBy.set(e.from, [...(raisedBy.get(e.from) ?? []), e.to]);
  }
  const conflictsOf = new Map<string, { other: string; note?: string }[]>();
  for (const e of ctx.repo.edges(project.id, { type: 'conflicts' })) {
    const a = reqs.get(e.from), b = reqs.get(e.to);
    if (!a || !b || a.status === 'retired' || b.status === 'retired') continue;
    conflictsOf.set(e.from, [...(conflictsOf.get(e.from) ?? []), { other: e.to, note: e.note }]);
    conflictsOf.set(e.to, [...(conflictsOf.get(e.to) ?? []), { other: e.from, note: e.note }]);
  }
  const questionState = (q: GraphNode<QuestionData>): 'open' | 'assumed' | undefined => {
    if (!q.data?.blocking) return undefined;
    if (!q.data.answer?.trim()) return 'open';
    return q.assumption ? 'assumed' : undefined;
  };
  const openSignals = (reqIds: string[]): { lines: string[]; labels: string[] } => {
    const lines: string[] = [];
    const labels = new Set<string>();
    const seenQ = new Set<string>();
    const seenC = new Set<string>();
    for (const r of reqIds) {
      for (const qid of raisedBy.get(r) ?? []) {
        if (seenQ.has(qid)) continue;
        seenQ.add(qid);
        const q = questions.get(qid)!;
        const st = questionState(q);
        if (!st) continue;
        labels.add('open-question');
        const text = (q.data?.question || q.title || '').trim();
        lines.push(st === 'open'
          ? `Open blocking question ${qid} (from ${reqLabel(r)}): ${text}`
          : `Blocking question ${qid} (from ${reqLabel(r)}) is only accepted as a working assumption and still needs confirming: ${text}`);
      }
      for (const c of conflictsOf.get(r) ?? []) {
        const key = [r, c.other].sort().join('|');
        if (seenC.has(key)) continue;
        seenC.add(key);
        labels.add('open-question');
        labels.add('open-conflict');
        lines.push(`Unresolved conflict between ${reqLabel(r)} and ${reqLabel(c.other)}${c.note ? `: ${c.note}` : '.'}`);
      }
    }
    return { lines, labels: [...labels] };
  };
  const components = new Map(ctx.repo.nodes(project.id, { kind: 'component' }).filter((c) => c.status !== 'retired').map((c) => [c.id, c.title]));
  const implementsOf = new Map<string, string[]>();
  for (const e of ctx.repo.edges(project.id, { type: 'implements' })) {
    if (components.has(e.to)) implementsOf.set(e.from, [...(implementsOf.get(e.from) ?? []), components.get(e.to)!]);
  }

  // Which levels are emitted, and with which type.
  const typeFor = (lv: number): string => {
    if (lv === 0) return !m.flattenParentEpic && m.issueTypes.l0 ? m.issueTypes.l0 : '';
    if (lv === 1) return m.issueTypes.l1 || 'Epic';
    // Features are only sent when a type is mapped for them; otherwise they become a label and a
    // line in the description of each of their stories (no empty Story-level issue per feature).
    if (lv === 2) return m.issueTypes.l2 || '';
    if (lv === 3) return m.issueTypes.l3 || 'Story';
    return m.issueTypes.l4 || 'Sub-task';
  };
  const rows: PlannedRow[] = [];
  const emitted = new Map<string, PlannedRow>();
  const base = [...new Set([forgeLabel(m), ...m.labels.map(slugLabel)].filter(Boolean))];

  for (const id of order) {
    const n = byId.get(id)!;
    const d = n.data ?? ({} as BacklogData);
    const lv = (typeof d.level === 'number' ? d.level : 3) as 0 | 1 | 2 | 3 | 4;
    const issueType = typeFor(lv);
    if (!issueType) continue; // flattened parent epic
    const jl = level(issueType);
    const labels = [...base, ...(d.labels ?? []).map(slugLabel)];
    // Walk up: nearest emitted ancestor exactly one Jira level up; skipped ancestors become labels.
    let parentNodeId: string | undefined;
    let viaFeature: GraphNode<BacklogData> | undefined;
    let cur = parentOf.get(id);
    const guard = new Set<string>();
    while (cur && !guard.has(cur)) {
      guard.add(cur);
      const a = byId.get(cur)!;
      const alv = a.data?.level;
      const ar = emitted.get(cur);
      if (ar && ar.jiraLevel === jl + 1) { parentNodeId = cur; break; }
      if (ar && ar.jiraLevel > jl + 1) {
        note({ code: 'skips-a-level', message: `${id} (${issueType}) sits directly under ${cur} (${ar.issueType}), two levels up in Jira; it is exported without a parent and labelled instead.`, items: [{ id, kind: 'backlog', title: n.title ?? '' }, { id: cur, kind: 'backlog', title: title(cur) }] });
        labels.push(slugLabel(`parent-${cur}`));
        break;
      }
      if (alv === 0) labels.push(slugLabel(`parent-epic-${cur}`));
      else if (alv === 2) { labels.push(slugLabel(`feature-${cur}`)); if (!ar && !viaFeature) viaFeature = a; }
      cur = parentOf.get(cur);
    }
    if (jl === -1 && !parentNodeId) note({ code: 'subtask-without-parent', message: `${id} is a ${issueType} without a parent story; Jira will reject it.`, items: [{ id, kind: 'backlog', title: n.title ?? '' }] });
    const reqIds = reqIdsFor(id);
    const reqPri = reqIds.map((r) => reqs.get(r)?.data?.priority).filter((p): p is Moscow => !!p).sort((a, b) => MOSCOW_RANK[a] - MOSCOW_RANK[b])[0];
    const acceptance = (d.acceptance ?? []).map((a) => `Given ${a.given}\nWhen ${a.when}\nThen ${a.then}`);
    const blocks: Block[] = [];
    if (d.description) blocks.push({ t: 'p', text: d.description });
    if (viaFeature) blocks.push({ t: 'p', text: `Feature: ${viaFeature.id} ${viaFeature.title ?? ''}`.trim() });
    if (acceptance.length) { blocks.push({ t: 'h', level: 3, text: 'Acceptance criteria' }); for (const a of acceptance) blocks.push({ t: 'p', text: a }); }
    if (d.estimate) blocks.push({ t: 'h', level: 3, text: 'Estimate' }, { t: 'p', text: `${d.estimate.points} points. ${d.estimate.reasoning ?? ''}`.trim() });
    if (reqIds.length) blocks.push({ t: 'h', level: 3, text: 'Source requirements' }, { t: 'p', text: reqIds.map(reqLabel).join(', ') });
    if (lv === 3) {
      const sig = openSignals(reqIds);
      if (sig.lines.length) {
        blocks.push({ t: 'h', level: 3, text: 'Still to be settled' }, { t: 'list', items: sig.lines });
        labels.push(...sig.labels);
      }
    }
    blocks.push({ t: 'p', text: forgeIdLine(ctx, project, id) });
    const row: PlannedRow = {
      nodeId: id, kind: 'backlog', level: lv, issueType, jiraLevel: jl,
      summary: n.title ?? '', blocks, descriptionText: blocksToText(blocks),
      labels: [...new Set(labels.filter(Boolean))],
      storyPoints: d.estimate && typeof d.estimate.points === 'number' ? d.estimate.points : undefined,
      parentNodeId, forgeParentId: parentOf.get(id),
      priority: reqPri ? MOSCOW_PRIORITY[reqPri] : 'Medium',
      acceptanceText: acceptance.join('\n\n'),
      component: (implementsOf.get(id) ?? [])[0] ?? '',
      sprint: typeof d.sprint === 'number' ? `Sprint ${d.sprint}` : '',
      requirementIds: reqIds, hash: '',
    };
    rows.push(row); emitted.set(id, row);
  }

  if (includeTests) {
    const tests = ctx.repo.nodes<TestData>(project.id, { kind: 'test' }).filter((t) => t.status !== 'retired').sort((a, b) => (a.id < b.id ? -1 : 1));
    const testsEdge = new Map<string, string[]>();
    for (const e of ctx.repo.edges(project.id, { type: 'tests' })) testsEdge.set(e.from, [...(testsEdge.get(e.from) ?? []), e.to]);
    const verifies = new Map<string, string[]>();
    for (const e of ctx.repo.edges(project.id, { type: 'verifies' })) if (reqs.has(e.to)) verifies.set(e.from, [...(verifies.get(e.from) ?? []), e.to]);
    const testType = m.issueTypes.test || 'Test';
    for (const t of tests) {
      const d = t.data ?? ({} as TestData);
      const story = (testsEdge.get(t.id) ?? []).filter((s) => emitted.has(s)).sort((a, b) => (orderIdx.get(a) ?? 0) - (orderIdx.get(b) ?? 0))[0];
      const steps = (d.steps ?? []).map((s) => ({ action: s.action, expected: s.expected }));
      const blocks: Block[] = [];
      blocks.push({ t: 'p', text: `${capital(d.type ?? 'positive')} test, ${d.layer ?? 'manual'} layer.` });
      // The story's id only (not its title), so renaming a story does not make every one of its tests look changed.
      if (story) blocks.push({ t: 'p', text: `Tests story ${story} (label tests-${story}).` });
      if (d.preconditions?.length) blocks.push({ t: 'h', level: 3, text: 'Preconditions' }, { t: 'list', items: d.preconditions });
      if (steps.length) blocks.push({ t: 'h', level: 3, text: 'Steps' }, { t: 'table', columns: ['#', 'Action', 'Expected result'], rows: steps.map((s, i) => [String(i + 1), s.action, s.expected]) });
      if (d.testData) blocks.push({ t: 'h', level: 3, text: 'Test data' }, { t: 'p', text: d.testData });
      if (d.expected) blocks.push({ t: 'h', level: 3, text: 'Expected outcome' }, { t: 'p', text: d.expected });
      const reqIds = [...new Set(verifies.get(t.id) ?? [])].sort();
      if (reqIds.length) blocks.push({ t: 'h', level: 3, text: 'Verifies requirements' }, { t: 'p', text: reqIds.map(reqLabel).join(', ') });
      blocks.push({ t: 'p', text: forgeIdLine(ctx, project, t.id) });
      // Parent a test only when its type really is a sub-task type; a standard type ("Test") cannot sit
      // under a Story in Jira. Otherwise the story link is kept as a label (and, in the push, an issue link).
      const parented = !!opts.testsParented && !!story && level(testType) === -1;
      rows.push({
        nodeId: t.id, kind: 'test', level: 'test', issueType: testType,
        jiraLevel: level(testType),
        summary: t.title ?? '', blocks, descriptionText: blocksToText(blocks),
        labels: [...new Set([...base, 'forge-test', slugLabel(`test-${d.type ?? 'positive'}`), ...(story ? [slugLabel(`tests-${story}`)] : [])])],
        parentNodeId: parented ? story : undefined, storyNodeId: story,
        priority: TEST_PRIORITY[d.priority] ?? 'Medium',
        acceptanceText: '', component: '', sprint: '', requirementIds: reqIds,
        steps: (d.steps ?? []).map((s) => ({ action: s.action, expected: s.expected, data: '' })),
        testPreconditions: d.preconditions ?? [], hash: '',
      });
      if (!story) note({ code: 'test-without-story', message: `${t.id} is not linked to a story in the backlog; it is exported without a parent or link.`, items: [{ id: t.id, kind: 'test', title: t.title ?? '' }] });
    }
  }

  disambiguateSubtasks(rows, emitted);

  // Parents before children: sort by Jira level (high first), stable within a level by graph order.
  const idx = new Map(rows.map((r, i) => [r.nodeId, i]));
  rows.sort((a, b) => b.jiraLevel - a.jiraLevel || (a.kind === b.kind ? 0 : a.kind === 'backlog' ? -1 : 1) || idx.get(a.nodeId)! - idx.get(b.nodeId)!);
  // A parent must appear earlier; with levels sorted this holds unless typeLevels are odd.
  for (const r of rows) {
    r.hash = sha(JSON.stringify([r.issueType, r.summary, r.descriptionText, [...r.labels].sort(), r.storyPoints ?? null, r.parentNodeId ?? null, r.storyNodeId ?? null, r.steps ?? null]));
  }
  const planHash = sha(JSON.stringify([m.projectKey, m.testTarget, rows.map((r) => [r.nodeId, r.hash])]));
  return { project, mapping: m, rows, warnings, notices, planHash };
}

/** The first words of a title, at most about 40 characters, for a summary suffix. */
export function shortTitle(t: string, max = 40): string {
  const words = t.trim().replace(/[.:;,]+$/, '').split(/\s+/).filter(Boolean);
  let out = '';
  for (const w of words) { if ((out ? out.length + 1 : 0) + w.length > max) break; out = out ? `${out} ${w}` : w; }
  return out || t.trim().slice(0, max);
}

/**
 * Sub-tasks with a generic title ("Unit test", "Code review") look the same in Jira. When a sub-task's
 * title is shared by another sub-task in the file, its summary names the parent story: "Unit test
 * (STO-014 Validate header)". Only the Jira summary changes, never the backlog item. Re-pushes still
 * match issues by the stored link and the forge property, not by summary, so nothing is created twice.
 */
export function disambiguateSubtasks(rows: PlannedRow[], byNode: Map<string, PlannedRow>): void {
  const subs = rows.filter((r) => r.kind === 'backlog' && r.jiraLevel === -1);
  const count = new Map<string, number>();
  for (const r of subs) { const k = r.summary.trim().toLowerCase(); count.set(k, (count.get(k) ?? 0) + 1); }
  for (const r of subs) {
    if ((count.get(r.summary.trim().toLowerCase()) ?? 0) < 2 || !r.parentNodeId) continue;
    const parent = byNode.get(r.parentNodeId);
    const suffix = ` (${r.parentNodeId}${parent?.summary ? ` ${shortTitle(parent.summary)}` : ''})`;
    r.summary = [...r.summary.trim()].slice(0, 255 - [...suffix].length).join('') + suffix;
  }
}

function capital(s: string): string { return s ? s[0].toUpperCase() + s.slice(1) : s; }
