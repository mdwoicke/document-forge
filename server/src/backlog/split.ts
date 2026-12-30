// "Watch it split" (shared/split.ts): one requirement and the stories behind it with readiness lights, the naming
// switch's preview, and the three regrouping changes a person makes from the screen (split a story, merge two, move a
// story under another parent). Each change is one audited action and raises a graph-change event. No model calls.
import type { Ctx } from '../context.ts';
import type { BacklogData, GraphEdge, GraphNode, LevelNames, RequirementData, TestData } from '../../../shared/types.ts';
import type {
  Light, MergeBody, MergeResult, MoveBody, NamingPreset, NamingPreview, SplitBody, SplitResult, SplitStory, SplitView,
} from '../../../shared/split.ts';
import { byNodeId, loadGraph, requirementsOf, stories as storiesOfGraph, type Graph } from '../docs/graph.ts';
import { signalFor } from '../docs/signals.ts';
import { investAll } from '../pipeline/invest.ts';
import { getMapping } from '../jira/mapping.ts';
import { removeItems } from '../graph/removal.ts';

export class SplitError extends Error {
  code: 'not-found' | 'invalid' | 'conflict';
  constructor(code: SplitError['code'], message: string) { super(message); this.code = code; }
}

export interface Actor { id: string; displayName: string }

const LEVEL_KEYS = ['l0', 'l1', 'l2', 'l3', 'l4'] as const;
const nameAt = (names: LevelNames, level: number): string => names[LEVEL_KEYS[Math.max(0, Math.min(4, level))]];
const WORK_ORDER: NonNullable<BacklogData['workType']>[] = ['receive', 'validate', 'transform', 'load', 'acknowledge', 'error-handling', 'process', 'reporting', 'config', 'access', 'infrastructure', 'training', 'other'];

/** Plural of a level word for a sentence: "Story" -> "stories", "Sub-task" -> "sub-tasks". */
export function pluralWord(word: string, n: number): string {
  const w = word.trim().toLowerCase();
  if (n === 1) return w;
  if (/[^aeiou]y$/.test(w)) return `${w.slice(0, -1)}ies`;
  if (/(s|x|z|ch|sh)$/.test(w)) return `${w}es`;
  return `${w}s`;
}
const count = (n: number, word: string) => `${n} ${pluralWord(word, n)}`;

// ---------- presets ----------
export const PRESET_NAMES: Record<Exclude<NamingPreset, 'project'>, LevelNames> = {
  standard: { l0: 'Initiative', l1: 'Epic', l2: 'Feature', l3: 'Story', l4: 'Sub-task' },
  // What the program calls a feature is the level-1 item: the Jira Epic. The level-2 item stays a Feature, a part of it.
  'epic-as-feature': { l0: 'Parent epic', l1: "Epic (the program's feature)", l2: 'Feature', l3: 'Story', l4: 'Sub-task' },
};
export const isPreset = (x: unknown): x is NamingPreset => x === 'standard' || x === 'epic-as-feature' || x === 'project';
export function namesFor(g: Graph, preset: NamingPreset): LevelNames {
  return preset === 'project' ? { ...g.settings.levelNames } : { ...PRESET_NAMES[preset] };
}

// ---------- reading the backlog ----------
const live = (n: GraphNode | undefined): n is GraphNode => !!n && n.status !== 'retired';
const isStory = (n: GraphNode | undefined): n is GraphNode<BacklogData> => live(n) && n.kind === 'backlog' && (n.data as BacklogData)?.level === 3;

/** The stories behind a requirement: those whose requirements (as requirementsOf reads them) include it. */
export function storiesForRequirement(g: Graph, reqId: string): GraphNode<BacklogData>[] {
  return storiesOfGraph(g).filter((s) => requirementsOf(g, s.id).some((r) => r.id === reqId));
}

function parentOf(g: Graph, id: string): GraphNode<BacklogData> | undefined {
  return g.in<BacklogData>(id, 'parent').find((n) => n.kind === 'backlog');
}

/** The level a story's parent sits at in this project: 2 (feature) when the project has level-2 items, else 1. */
export function storyParentLevel(g: Graph): number {
  return g.kind<BacklogData>('backlog').some((n) => n.data?.level === 2) ? 2 : 1;
}

/**
 * The levels a story may sit under: the usual one (above) and any level that parents a story today. A backlog where
 * some stories hang straight off an epic lets a story move between epics and features, so a move can be undone.
 */
export function storyParentLevels(g: Graph): number[] {
  const out = new Set<number>([storyParentLevel(g)]);
  for (const s of storiesOfGraph(g)) { const p = parentOf(g, s.id); if (p && typeof p.data?.level === 'number' && p.data.level < 3) out.add(p.data.level); }
  return [...out].sort((a, b) => b - a);
}

function lightsFor(g: Graph, s: GraphNode<BacklogData>, tests: number): SplitStory['lights'] {
  const d = s.data;
  const pts = d.estimate?.points;
  const ac = d.acceptance?.length ?? 0;
  const inv = d.invest;
  const sig = signalFor(g, s.id);
  const open = sig ? sig.questions.filter((q) => q.state === 'open').map((q) => q.id) : [];
  const assumed = sig ? sig.questions.filter((q) => q.state !== 'open').map((q) => q.id) : [];
  const conflict = !!sig?.conflicts.length;
  const fails = inv ? [...new Set(inv.failures.map((f) => f.split(':')[0].trim()))] : [];
  const questions: { light: Light; label: string } = conflict
    ? { light: 'red', label: 'An unresolved conflict sits behind it' }
    : open.length ? { light: 'red', label: `Open blocking question ${open.join(', ')}` }
      : assumed.length ? { light: 'amber', label: `Rests on an assumption (${assumed.join(', ')})` }
        : { light: 'green', label: 'No open questions' };
  return [
    pts ? { key: 'estimate', light: 'green', label: `Estimated: ${pts} point${pts === 1 ? '' : 's'}` } : { key: 'estimate', light: 'red', label: 'Not estimated' },
    ac === 0 ? { key: 'acceptance', light: 'red', label: 'No acceptance criteria' }
      : ac > 6 ? { key: 'acceptance', light: 'amber', label: `${ac} acceptance criteria: more than 6` }
        : { key: 'acceptance', light: 'green', label: `${ac} acceptance criteri${ac === 1 ? 'on' : 'a'}` },
    !inv ? { key: 'invest', light: 'grey', label: 'INVEST not checked' }
      : fails.length ? { key: 'invest', light: 'amber', label: `INVEST: not ${fails.join(', ')}` }
        : { key: 'invest', light: 'green', label: 'Passes INVEST' },
    { key: 'questions', ...questions },
    tests ? { key: 'tests', light: 'green', label: `${tests} test${tests === 1 ? '' : 's'}` } : { key: 'tests', light: 'red', label: 'No tests' },
  ];
}

function storyCard(g: Graph, s: GraphNode<BacklogData>, reqId: string): SplitStory {
  const p = parentOf(g, s.id);
  const gp = p ? parentOf(g, p.id) : undefined;
  const tests = g.in<TestData>(s.id, 'tests').filter((t) => t.kind === 'test').length;
  const out: SplitStory = {
    id: s.id, title: s.title, description: s.data.description ?? '', acceptance: (s.data.acceptance ?? []).map((a) => ({ given: a.given, when: a.when, then: a.then })),
    alsoServes: requirementsOf(g, s.id).map((r) => r.id).filter((id) => id !== reqId),
    tests, lights: lightsFor(g, s, tests), edited: !!s.humanEdited,
  };
  if (typeof s.data.estimate?.points === 'number') out.points = s.data.estimate.points;
  if (p) out.parent = { id: p.id, title: p.title, level: p.data.level };
  if (gp) out.grandparent = { id: gp.id, title: gp.title, level: gp.data.level };
  return out;
}

/** The view for one requirement, or undefined when the project has no such requirement. */
export function splitView(g: Graph, reqId: string): SplitView | undefined {
  const req = g.get<RequirementData>(reqId);
  if (!req || req.kind !== 'requirement') return undefined;
  const names = { ...g.settings.levelNames };
  const sts = storiesForRequirement(g, req.id)
    .sort((a, b) => WORK_ORDER.indexOf(a.data.workType ?? 'other') - WORK_ORDER.indexOf(b.data.workType ?? 'other') || byNodeId(a, b));
  const cards = sts.map((s) => storyCard(g, s, req.id));
  const levels = storyParentLevels(g);
  const parents = g.kind<BacklogData>('backlog').filter((n) => levels.includes(n.data?.level)).sort((a, b) => b.data.level - a.data.level || byNodeId(a, b)).map((n) => {
    const up = parentOf(g, n.id);
    return { id: n.id, title: n.title, level: n.data.level, ...(up ? { parentTitle: up.title } : {}) };
  });
  const cite = req.citations?.[0];
  const quote = cite ? (cite.quote?.trim() || g.sources.sentence(cite.sentenceId)?.text) : undefined;
  return {
    requirement: { id: req.id, statement: req.data?.statement ?? req.title, priority: req.data?.priority ?? 'should', ...(quote ? { quote } : {}) },
    stories: cards, parents, summary: summaryLine(cards, names), hints: hintsFor(cards, names), names,
  };
}

export function summaryLine(cards: SplitStory[], names: LevelNames): string {
  const story = names.l3;
  if (!cards.length) return `No ${story.toLowerCase()} carries this requirement yet.`;
  const parents = new Set(cards.map((c) => c.parent?.id).filter(Boolean));
  const loose = cards.filter((c) => !c.parent).length;
  const pLevel = cards.find((c) => c.parent)?.parent?.level ?? 2;
  const pWord = nameAt(names, pLevel);
  let s = cards.length === 1 ? `Carried by 1 ${pluralWord(story, 1)}` : `Splits into ${count(cards.length, story)}`;
  if (parents.size) s += ` under ${count(parents.size, pWord)}`;
  if (loose) s += parents.size ? ` (${loose} not under a ${pWord.toLowerCase()} yet)` : `, not under a ${pWord.toLowerCase()} yet`;
  const shared = cards.filter((c) => c.alsoServes.length);
  if (shared.length) {
    const others = [...new Set(shared.flatMap((c) => c.alsoServes))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    const list = others.length > 3 ? `${others.slice(0, 3).join(', ')} and ${others.length - 3} more` : others.join(', ');
    s += `; ${count(shared.length, story)} ${shared.length === 1 ? 'is' : 'are'} shared with ${list}`;
  }
  return `${s}.`;
}

export function hintsFor(cards: SplitStory[], names: LevelNames): string[] {
  const story = names.l3.toLowerCase();
  const out: string[] = [];
  if (cards.length === 1) out.push(`One ${story} carries this whole requirement: consider splitting it.`);
  for (const c of cards) if (c.acceptance.length > 6) out.push(`${c.id} has ${c.acceptance.length} acceptance criteria: consider splitting it.`);
  return out;
}

// ---------- the naming switch ----------
/** Breadcrumbs from the top ancestor down to the story: "Epic: Y", "Feature: Z", "Story: W". */
export function crumbsFor(g: Graph, storyId: string, names: LevelNames): string[] {
  const chain: GraphNode<BacklogData>[] = [];
  const seen = new Set<string>();
  let cur = g.get<BacklogData>(storyId);
  while (cur && !seen.has(cur.id)) { seen.add(cur.id); chain.unshift(cur); cur = parentOf(g, cur.id); }
  return chain.map((n) => `${nameAt(names, n.data?.level ?? 3)}: ${n.title}`);
}

/** One line per level: how that level reaches Jira under the project's mapping (or the default issue types). */
export function jiraLines(g: Graph, names: LevelNames): string[] {
  const m = getMapping(g.project);
  const t = m.issueTypes;
  const epic = (t.l1 || 'Epic').trim();
  const story = (t.l3 || 'Story').trim();
  const out: string[] = [];
  if (!m.flattenParentEpic && t.l0?.trim()) out.push(`${names.l0} items become ${t.l0.trim()} issues in Jira, above the ${epic}.`);
  else out.push(`${names.l0} items are not sent to Jira as issues: each becomes a label on its ${epic} issues.`);
  out.push(`${names.l1} items become ${epic} issues in Jira.`);
  if (t.l2?.trim()) out.push(`${names.l2} items become ${t.l2.trim()} issues in Jira.`);
  else out.push(`${names.l2} items are not sent to Jira as issues: each ${names.l3.toLowerCase()} carries a feature label and sits directly under its ${epic}.`);
  out.push(`${names.l3} items become ${story} issues in Jira.`);
  out.push(`${names.l4} items become ${(t.l4 || 'Sub-task').trim()} issues in Jira.`);
  return out;
}

export function namingPreview(g: Graph, preset: NamingPreset, reqId?: string): NamingPreview {
  const names = namesFor(g, preset);
  const first = (reqId ? storiesForRequirement(g, reqId)[0] : undefined) ?? storiesOfGraph(g)[0];
  return { names, crumbs: first ? crumbsFor(g, first.id, names) : [], jira: jiraLines(g, names) };
}

// ---------- changes ----------
function story(ctx: Ctx, projectId: string, id: string): GraphNode<BacklogData> {
  const n = ctx.repo.node<BacklogData>(projectId, id);
  if (!n || n.kind !== 'backlog') throw new SplitError('not-found', `There is no backlog item ${id} in this project.`);
  if (n.status === 'retired') throw new SplitError('conflict', `${id} has been removed. Restore it first.`);
  if (!isStory(n)) throw new SplitError('invalid', `${id} is not a story, so it cannot be split, merged or moved here.`);
  return n;
}

/** Recompute the INVEST check of the given stories from the live backlog (as an edit does) and save it as a person's edit. */
function recheck(ctx: Ctx, projectId: string, ids: string[], patches: Map<string, Partial<GraphNode<BacklogData>>>, by: string): void {
  const backlog = ctx.repo.nodes<BacklogData>(projectId, { kind: 'backlog' }).filter((x) => x.status !== 'retired')
    .map((x) => { const p = patches.get(x.id); return p ? { ...x, ...p, data: (p.data ?? x.data) } as GraphNode<BacklogData> : x; });
  const checks = investAll(backlog, ctx.repo.edges(projectId, { type: 'depends-on' }));
  for (const id of ids) {
    const cur = backlog.find((x) => x.id === id)!;
    const p = patches.get(id) ?? {};
    const check = checks.get(id);
    ctx.repo.updateNode<BacklogData>(projectId, id, { ...(p.title !== undefined ? { title: p.title } : {}), data: { ...cur.data, ...(check ? { invest: check } : {}) } }, by, { human: true });
  }
}

function audit(ctx: Ctx, projectId: string, who: Actor, action: string, target: string, detail: string): void {
  ctx.repo.audit({ userId: who.id, userName: who.displayName, projectId, action, target, detail });
}
const changed = (ctx: Ctx, projectId: string, ids: string[], who: Actor) => ctx.emit('graph.changed', { projectId, ids: [...new Set(ids)], by: who.displayName });

/** The requirement whose view a change returns: the one asked for, else the story's first requirement. */
function viewAfter(ctx: Ctx, projectId: string, storyId: string, reqId?: string): SplitView {
  const g = loadGraph(ctx, projectId);
  const want = reqId && g.get(reqId)?.kind === 'requirement' ? reqId : requirementsOf(g, storyId)[0]?.id;
  const v = want ? splitView(g, want) : undefined;
  if (v) return v;
  // a story with no requirement: an empty view that still carries the names and parents
  return {
    requirement: { id: '', statement: 'This story is not linked to a requirement.', priority: 'should' },
    stories: [], parents: [], summary: 'No requirement is linked to this story.', hints: [], names: { ...g.settings.levelNames },
  };
}

export function splitStory(ctx: Ctx, projectId: string, id: string, body: SplitBody, who: Actor, reqId?: string): SplitResult {
  const orig = story(ctx, projectId, id);
  const ac = orig.data.acceptance ?? [];
  const move = [...new Set(body.move)].sort((a, b) => a - b);
  if (!move.length) throw new SplitError('invalid', 'Choose at least one acceptance criterion to move to the new story.');
  const bad = move.filter((i) => !Number.isInteger(i) || i < 0 || i >= ac.length);
  if (bad.length) throw new SplitError('invalid', `${id} has ${ac.length} acceptance criteri${ac.length === 1 ? 'on' : 'a'}; ${bad.join(', ')} ${bad.length === 1 ? 'is' : 'are'} not one of them. Reload and try again.`);
  if (move.length >= ac.length) throw new SplitError('invalid', `Leave at least one acceptance criterion on ${id}. To move all of them, move the story itself.`);
  const title = body.title.replace(/\s+/g, ' ').trim();
  if (!title) throw new SplitError('invalid', 'The new story needs a title.');
  const moving = new Set(move);
  const keep = ac.filter((_, i) => !moving.has(i));
  const moved = ac.filter((_, i) => moving.has(i));
  const edges = ctx.repo.edges(projectId);
  const copyIn = edges.filter((e) => e.to === id && (e.type === 'parent' || e.type === 'derives'));
  const copyOut = edges.filter((e) => e.from === id && e.type === 'implements');
  const g0 = loadGraph(ctx, projectId);
  const testsToCheck = g0.in(id, 'tests').filter((t) => t.kind === 'test').map((t) => t.id);
  let created = null as unknown as GraphNode<BacklogData>;
  ctx.repo.transaction(() => {
    const data: BacklogData = {
      level: 3, description: (body.description ?? '').trim() || orig.data.description || '', acceptance: moved,
      ...(orig.data.workType ? { workType: orig.data.workType } : {}),
    };
    // no id: the repo allocates the next story key (STO-xxx), as POST /nodes does
    created = ctx.repo.createNode<BacklogData>(projectId, { kind: 'backlog', title, data, status: 'draft', origin: 'human', confidence: orig.confidence, stage: 'backlog' }, who.displayName);
    for (const e of copyIn) ctx.repo.addEdge(projectId, e.from, created.id, e.type, e.note);
    for (const e of copyOut) ctx.repo.addEdge(projectId, created.id, e.to, e.type, e.note);
    recheck(ctx, projectId, [id, created.id], new Map([[id, { data: { ...orig.data, acceptance: keep } }]]), who.displayName);
  });
  const links = copyIn.length + copyOut.length;
  audit(ctx, projectId, who, 'split.story', id,
    `Split ${id} into ${id} and ${created.id}: moved ${move.length} of ${ac.length} acceptance criteria; copied ${links} link${links === 1 ? '' : 's'}${testsToCheck.length ? `; ${testsToCheck.length} test${testsToCheck.length === 1 ? '' : 's'} on ${id} to check` : ''}.`);
  changed(ctx, projectId, [id, created.id, ...copyIn.map((e) => e.from), ...copyOut.map((e) => e.to)], who);
  return { kept: id, created: created.id, testsToCheck, view: viewAfter(ctx, projectId, id, reqId) };
}

export function mergeStories(ctx: Ctx, projectId: string, body: MergeBody, who: Actor, reqId?: string): MergeResult {
  if (body.keep === body.absorb) throw new SplitError('invalid', 'Choose two different stories to merge.');
  const keep = story(ctx, projectId, body.keep);
  const absorb = story(ctx, projectId, body.absorb);
  const title = body.title?.replace(/\s+/g, ' ').trim();
  const kd = keep.data.description?.trim() ?? '';
  const ad = absorb.data.description?.trim() ?? '';
  const description = ad && ad !== kd ? (kd ? `${kd}\n\n${ad}` : ad) : kd;
  const acceptance = [...(keep.data.acceptance ?? []), ...(absorb.data.acceptance ?? [])];
  // Every link of the absorbed story moves to the kept one, except its own place in the tree (its parent link stays,
  // so a restored story lands back where it was). Links that would join the kept story to itself are dropped.
  const all = ctx.repo.edges(projectId);
  const touching = all.filter((e) => (e.from === absorb.id || e.to === absorb.id) && !(e.type === 'parent' && e.to === absorb.id));
  const has = (from: string, to: string, type: GraphEdge['type']) => all.some((x) => x.from === from && x.to === to && x.type === type);
  let moved = 0, already = 0;
  const others: string[] = [];
  ctx.repo.transaction(() => {
    for (const e of touching) {
      const from = e.from === absorb.id ? keep.id : e.from;
      const to = e.to === absorb.id ? keep.id : e.to;
      ctx.repo.removeEdge(projectId, e.id);
      if (from === to) continue;
      if (!has(from, to, e.type)) { ctx.repo.addEdge(projectId, from, to, e.type, e.note); moved++; } else already++;
      others.push(from === keep.id ? to : from);
    }
    recheck(ctx, projectId, [keep.id], new Map([[keep.id, { ...(title ? { title } : {}), data: { ...keep.data, description, acceptance } }]]), who.displayName);
    removeItems(ctx.repo, ctx.db, projectId, absorb.id, { reason: `Merged into ${keep.id}` }, who.displayName);
  });
  const n = absorb.data.acceptance?.length ?? 0;
  audit(ctx, projectId, who, 'split.merge', keep.id,
    `Merged ${absorb.id} into ${keep.id}: ${n} acceptance criteri${n === 1 ? 'on' : 'a'} and ${moved} link${moved === 1 ? '' : 's'} moved${already ? ` (${already} already on ${keep.id})` : ''}${title ? '; title changed' : ''}. ${absorb.id} was removed and can be restored.`);
  changed(ctx, projectId, [keep.id, absorb.id, ...others], who);
  return { kept: keep.id, retired: absorb.id, view: viewAfter(ctx, projectId, keep.id, reqId) };
}

export function moveStory(ctx: Ctx, projectId: string, id: string, body: MoveBody, who: Actor, reqId?: string): SplitView {
  const s = story(ctx, projectId, id);
  const target = ctx.repo.node<BacklogData>(projectId, body.parent);
  if (!target || target.kind !== 'backlog') throw new SplitError('not-found', `There is no backlog item ${body.parent} in this project.`);
  if (target.status === 'retired') throw new SplitError('conflict', `${target.id} has been removed. Restore it first.`);
  const g = loadGraph(ctx, projectId);
  // A story goes under a level-1 or level-2 item (an epic or a feature, in standard names). The move list offers the
  // levels the project uses today, but any of the two is accepted so a move back to an epic can always be undone.
  const lv = target.data?.level;
  if (lv !== 1 && lv !== 2) {
    const names = g.settings.levelNames;
    const an = (w: string) => `${/^[aeiou]/i.test(w) ? 'an' : 'a'} ${w.toLowerCase()}`;
    throw new SplitError('invalid', `A ${names.l3.toLowerCase()} goes under ${an(nameAt(names, storyParentLevel(g)))}${storyParentLevel(g) === 2 ? ` or ${an(names.l1)}` : ''}; ${target.id} is ${an(nameAt(names, lv ?? 3))}.`);
  }
  const current = ctx.repo.edges(projectId, { to: id, type: 'parent' });
  if (current.length === 1 && current[0].from === target.id) throw new SplitError('invalid', `${id} is already under ${target.id}.`);
  ctx.repo.transaction(() => {
    for (const e of current) ctx.repo.removeEdge(projectId, e.id);
    ctx.repo.addEdge(projectId, target.id, id, 'parent');
  });
  const from = current.map((e) => e.from);
  audit(ctx, projectId, who, 'split.move', id, `Moved ${id} from ${from.length ? from.join(', ') : 'no parent'} to ${target.id}.`);
  changed(ctx, projectId, [id, target.id, ...from], who);
  return viewAfter(ctx, projectId, s.id, reqId);
}

// ---------- figures for a report ----------
/** How many requirements have 0, 1, 2-3 and 4 or more stories behind them. */
export function storyCounts(g: Graph): { zero: number; one: number; twoToThree: number; fourPlus: number; requirements: number } {
  const out = { zero: 0, one: 0, twoToThree: 0, fourPlus: 0, requirements: 0 };
  const per = new Map<string, number>();
  for (const s of storiesOfGraph(g)) for (const r of requirementsOf(g, s.id)) per.set(r.id, (per.get(r.id) ?? 0) + 1);
  for (const r of g.kind('requirement')) {
    out.requirements++;
    const n = per.get(r.id) ?? 0;
    if (n === 0) out.zero++; else if (n === 1) out.one++; else if (n <= 3) out.twoToThree++; else out.fourPlus++;
  }
  return out;
}

