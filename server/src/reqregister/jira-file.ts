// The register Jira file (design 6.1 and 6.3): the tree Initiative > Parent Epic > Epic > Story > Sub-task plus one
// feature anchor issue per confirmed feature, built from the register by rules only, in parent-first order.
//
// Two steps, so a count never pays for a Description:
//   1. planJiraFile: the nodes (Issue ID, type, parent, summary, labels, the row or feature they come from), the counts
//      per level and per Solution, what was left out and why, the synced-type hits and the ready JQL. No Description.
//   2. renderRows / jiraTable: the file's cells for all nodes or for one page of them. Every cell goes through safeCell
//      except the Description (it always starts with "h3."), as design 6.3 says. The verbatim rule is in verbatim.ts.
//
// Rows that are gone or left out of Jira produce nothing; descoped capabilities and everything under them produce
// nothing. Rows that cannot be placed (no capability, a number not on the map, a level 1 capability, under a descoped
// capability with no decision, a blank requirement) are counted by reason; routes/reqjira.ts refuses the file while any
// such row exists (refusal "left-out"), so a live row is never dropped without a person's decision. Rows a person left
// out of Jira are listed with their count.
//
// Features: a confirmed feature gets an anchor issue, and its stories the label feature-<id>, only when its anchor
// capability is on the map and in scope and at least one of its Dev rows is in the file. A row that is not Dev never
// carries feature-<id> (Config and Business Process stories have no feature) and does not count as the feature's row.
import {
  SOLUTION_JIRA_LABEL, SOLUTION_LABEL, SOLUTION_VALUES, capabilityLevel, compareCapability, descopedBy,
  effectiveCapability, epicNumberOf, isUnder, parentEpicNumberOf, solutionState, type RegisterCapability,
  type RegisterFeature, type RegisterJiraProfile, type RegisterRow, type SolutionValue,
} from '../../../shared/reqregister.ts';
import { validateRows, type JiraTable, type ValidationResult } from '../jira/export.ts';
import { slugLabel } from '../jira/mapping.ts';
import { levelPlan, subtasksFor, typeLevels } from './profile.ts';
import type { LoadedRegister } from './store.ts';
import { carrierOf, cutAtWord, inlineMayDiffer, registerDescription, safeCell, storySummary, wikiBlock, wikiListLine } from './verbatim.ts';

export type NodeKind = 'initiative' | 'parent-epic' | 'epic' | 'feature' | 'story' | 'subtask';

export interface PlanNode {
  /** 1, 2, 3 ... in file order. */
  issueId: string;
  kind: NodeKind;
  type: string;
  /** The Summary before safeCell (storySummary or the capability or feature name, cut). */
  summaryText: string;
  parentId: string;
  /** Summary of the epic this story or anchor sits under (the Data Center Epic Link). */
  epicSummary: string;
  labels: string[];
  /** Story and sub-task: the register row. */
  row?: RegisterRow;
  /** Epic and parent epic: the capability. Story: its capability. Anchor: the anchor. */
  capability?: RegisterCapability;
  feature?: RegisterFeature;
  /** Sub-task: its template name. */
  subtaskName?: string;
  /** Feature anchor: the register ids of the stories that carry its label. */
  featureRowIds?: string[];
  /** What the hierarchy check sheet says about this issue. */
  note: string;
}

export type LeftOutReason = 'excluded' | 'blank' | 'descoped' | 'no-capability' | 'not-on-map' | 'top-level' | 'no-epic';
export const LEFT_OUT_WORDS: Record<LeftOutReason, string> = {
  excluded: 'left out of Jira by a person',
  blank: 'the requirement is blank',
  descoped: 'under a descoped capability with no decision yet',
  'no-capability': 'no capability',
  'not-on-map': 'a capability number that is not on the map',
  'top-level': 'on a level 1 capability, so it has no epic',
  'no-epic': 'its level 2 capability is not on the map',
};

export interface LevelCounts {
  initiatives: number;
  parentEpics: number;
  epics: number;
  /** Epics written with no story under them (the hierarchy check says "no stories"). */
  emptyEpics: number;
  featureAnchors: number;
  stories: number;
  subtasks: number;
}

export interface SolutionCounts { dev: number; config: number; 'business-process': number; blank: number; unknown: number }

export interface SyncedHit { type: string; count: number }

export interface JqlLine { id: string; title: string; jql: string; note?: string }

export interface RegisterJiraPlan {
  profile: RegisterJiraProfile;
  teamLabel: string;
  nodes: PlanNode[];
  counts: LevelCounts;
  /** Stories per Solution. */
  bySolution: SolutionCounts;
  /** How many labels stand in for a level written as a label (0 when the level is an issue). */
  labelCounts: { initiative: number; parentEpic: number };
  leftOut: Record<LeftOutReason, string[]>;
  /** Confirmed features with no anchor issue, and why. */
  featuresLeftOut: { id: string; reason: string }[];
  syncedHits: SyncedHit[];
  typeLevels: Record<string, number>;
  jql: JqlLine[];
  /** Plain notes on this file (a Description too long for one cell, for example). Filled by renderRows. */
  notes: string[];
  /** Register ids of stories whose requirement is written in a {noformat} block, and of stories that may not show
   *  word for word in Jira (see verbatim.ts); `otherMayDiffer` counts the other issues (names) that may not. */
  verbatim: { noformat: string[]; mayDiffer: string[]; otherMayDiffer: number };
}

export interface PlanOptions {
  teamLabel: string;
}

const lower = (s: string) => s.trim().toLowerCase();
const capTitle = (c: RegisterCapability) => `${c.number} ${c.title}`.trim();
const capLabel = (n: string) => slugLabel(`cap-${n}`);
export const featureLabel = (id: string) => slugLabel(`feature-${id}`);
export const initiativeLabel = (name: string) => slugLabel(`initiative-${name}`).toLowerCase().slice(0, 255);
export const parentEpicLabel = (n: string) => slugLabel(`parent-epic-${n}`);

function uniq(labels: string[]): string[] {
  const out: string[] = [];
  for (const l of labels) if (l && !out.includes(l)) out.push(l);
  return out;
}

/** Why a live, not excluded row cannot be placed in the tree, or undefined with its epic capability. */
function placeRow(caps: Map<string, RegisterCapability>, r: RegisterRow): { reason: LeftOutReason } | { epic: RegisterCapability; cap: RegisterCapability } {
  const n = effectiveCapability(r);
  if (!n) return { reason: 'no-capability' };
  if (descopedBy(caps, n)) return { reason: 'descoped' };
  const cap = caps.get(n);
  if (!cap) return { reason: 'not-on-map' };
  if (capabilityLevel(n) < 2) return { reason: 'top-level' };
  const epic = caps.get(epicNumberOf(n)!);
  if (!epic) return { reason: 'no-epic' };
  return { epic, cap };
}

const blankOr = (s: string) => (s.trim() ? s : 'blank in the register');

/** The "From the register" list of a story: label and cell text, in order. */
export function storyFacts(r: RegisterRow, cap: RegisterCapability | undefined, feature: RegisterFeature | undefined): [string, string][] {
  const sol = solutionState(r.solutionText) === 'blank' ? 'blank in the register' : r.solution && solutionState(r.solutionText) !== 'unknown' ? SOLUTION_LABEL[r.solution] : `not one of the three (${r.solutionText})`;
  return [
    ['Sheet and row', `${r.sheet}, row ${r.rowNo}`],
    ['Register ID', r.id],
    ['Capability', cap ? capTitle(cap) : (effectiveCapability(r) ?? '')],
    ['Source', blankOr(r.source)],
    ['Solution', sol],
    ...(feature ? [['Feature', `${feature.id} ${feature.name}`] as [string, string]] : []),
    ['Flow', blankOr(r.futureMap)],
    ['Technical inventory item', blankOr(r.techItem)],
    ['New for new system', blankOr(r.newForNew)],
  ];
}

export const NOFORMAT_NOTE = 'The requirement holds a backslash, a line that starts like a heading, the emoticon :P or :D, or an HTML entity, so it is written in a no-format block: Jira shows it word for word in a monospaced box.';
export const MAY_DIFFER_NOTE = 'May not show word for word in Jira: a backslash, :P, :D or an HTML entity in this text cannot be escaped there. The Register text sheet holds the exact text.';

function verbatimNote(r: RegisterRow, facts: [string, string][]): string {
  const form = carrierOf(r.requirement);
  if (form === 'fallback' || facts.some(([, v]) => inlineMayDiffer(v))) return MAY_DIFFER_NOTE;
  return form === 'noformat' ? NOFORMAT_NOTE : '';
}

/** A feature, epic, parent epic, initiative or sub-task whose wiki text cannot be shown word for word. */
function otherMayDiffer(n: PlanNode): boolean {
  const texts = n.kind === 'feature' ? [n.feature!.name, n.capability ? capTitle(n.capability) : n.feature!.anchor]
    : n.kind === 'epic' || n.kind === 'parent-epic' ? [capTitle(n.capability!), n.capability!.sheet]
      : n.kind === 'subtask' ? [n.subtaskName ?? '', n.row!.sheet]
        : [n.summaryText];
  return texts.some((t, i) => (i === 0 && n.kind !== 'subtask' ? carrierOf(t) === 'fallback' : inlineMayDiffer(t)));
}

/** The tree and everything about it except the Descriptions. Pure: the register and the profile in, the plan out. */
export function planJiraFile(reg: Pick<LoadedRegister, 'rows' | 'capabilities' | 'features'>, profile: RegisterJiraProfile, opts: PlanOptions): RegisterJiraPlan {
  const caps = new Map(reg.capabilities.map((c) => [c.number, c]));
  const lv = levelPlan(profile);
  const team = opts.teamLabel;
  const leftOut: Record<LeftOutReason, string[]> = { excluded: [], blank: [], descoped: [], 'no-capability': [], 'not-on-map': [], 'top-level': [], 'no-epic': [] };

  // ---- rows to stories, grouped by epic
  const storiesByEpic = new Map<string, { row: RegisterRow; cap: RegisterCapability }[]>();
  for (const r of reg.rows) {
    if (r.excluded) { leftOut.excluded.push(r.id); continue; }
    if (!r.requirement.trim()) { leftOut.blank.push(r.id); continue; }
    const at = placeRow(caps, r);
    if ('reason' in at) { leftOut[at.reason].push(r.id); continue; }
    const list = storiesByEpic.get(at.epic.number) ?? [];
    list.push({ row: r, cap: at.cap });
    storiesByEpic.set(at.epic.number, list);
  }
  const exportedRows = new Set<string>();
  for (const l of storiesByEpic.values()) for (const s of l) exportedRows.add(s.row.id);

  // ---- feature anchors: a confirmed feature whose anchor is on the map and in scope, with at least one Dev row in the
  // file, gets one anchor issue under the epic of its anchor. Only such features label their (Dev) stories.
  const isDev = (r: RegisterRow) => r.solution === 'dev' && solutionState(r.solutionText) !== 'unknown' && solutionState(r.solutionText) !== 'blank';
  const rowById = new Map(reg.rows.map((r) => [r.id, r]));
  const anchorsByEpic = new Map<string, RegisterFeature[]>();
  const anchored = new Set<string>();
  const featuresLeftOut: { id: string; reason: string }[] = [];
  for (const f of reg.features) {
    const anchorCap = caps.get(f.anchor);
    if (!anchorCap) { featuresLeftOut.push({ id: f.id, reason: 'its anchor capability is no longer on the map' }); continue; }
    if (descopedBy(caps, f.anchor)) { featuresLeftOut.push({ id: f.id, reason: 'its anchor capability is descoped' }); continue; }
    const e = epicNumberOf(f.anchor);
    if (!e) { featuresLeftOut.push({ id: f.id, reason: 'its anchor is a level 1 capability, which has no epic' }); continue; }
    if (!caps.get(e) || descopedBy(caps, e)) { featuresLeftOut.push({ id: f.id, reason: 'the epic of its anchor is not in the file' }); continue; }
    if (!f.rowIds.some((id) => exportedRows.has(id) && isDev(rowById.get(id)!))) {
      featuresLeftOut.push({ id: f.id, reason: f.rowIds.some((id) => exportedRows.has(id)) ? 'none of its rows in the file is Dev' : 'none of its rows is in the file' });
      continue;
    }
    anchored.add(f.id);
    const list = anchorsByEpic.get(e) ?? [];
    list.push(f);
    anchorsByEpic.set(e, list);
  }
  const features = new Map(reg.features.filter((f) => anchored.has(f.id)).map((f) => [f.id, f]));

  // ---- epics: every in-scope level 2 capability (also empty ones unless the profile says no)
  const epicCaps = reg.capabilities
    .filter((c) => c.level === 2 && !c.descoped)
    .filter((c) => profile.emptyEpics || storiesByEpic.has(c.number) || anchorsByEpic.has(c.number))
    .sort((a, b) => compareCapability(a.number, b.number));
  // ---- parent epics: every in-scope level 1 capability with an epic below it
  const parentCaps = reg.capabilities
    .filter((c) => c.level === 1 && !c.descoped && epicCaps.some((e) => isUnder(e.number, c.number)))
    .sort((a, b) => compareCapability(a.number, b.number));

  const nodes: PlanNode[] = [];
  const add = (n: Omit<PlanNode, 'issueId'>): PlanNode => { const node = { ...n, issueId: String(nodes.length + 1) }; nodes.push(node); return node; };
  const extra = profile.extraLabels;
  const initLabel = profile.initiative.mode === 'label' ? initiativeLabel(profile.initiative.name) : '';
  const fallbackFor = (n: string): string[] => [initLabel, profile.parentEpic.mode === 'label' ? parentEpicLabel(parentEpicNumberOf(n) ?? n) : ''];
  const capLabels = (n: string) => (profile.capabilityLabel ? [capLabel(n)] : []);

  let initiative: PlanNode | undefined;
  if (lv.initiative !== null) {
    initiative = add({ kind: 'initiative', type: profile.initiative.type, summaryText: storySummary(profile.initiative.name), parentId: '', epicSummary: '', labels: uniq([team, ...extra]), note: 'Top level: the initiative of this register.' });
  }

  const bySolution: SolutionCounts = { dev: 0, config: 0, 'business-process': 0, blank: 0, unknown: 0 };
  let emptyEpics = 0;
  let subtaskCount = 0;
  let storyCount = 0;
  let anchorCount = 0;
  const verbatim = { noformat: [] as string[], mayDiffer: [] as string[], otherMayDiffer: 0 };

  const writeEpic = (e: RegisterCapability, parent: PlanNode | undefined, parentNote: string) => {
    const stories = storiesByEpic.get(e.number) ?? [];
    const anchors = (anchorsByEpic.get(e.number) ?? []).sort((a, b) => compareCapability(a.anchor, b.anchor) || a.seq - b.seq);
    if (!stories.length) emptyEpics++;
    const epicNode = add({
      kind: 'epic', type: profile.epicType, summaryText: storySummary(capTitle(e)), parentId: parent?.issueId ?? '', epicSummary: '',
      labels: uniq([team, ...capLabels(e.number), ...fallbackFor(e.number), ...extra]), capability: e,
      note: [stories.length ? '' : 'No stories: no row of the register sits under this capability yet.', parentNote].filter(Boolean).join(' '),
    });
    const epicSummary = epicNode.summaryText;
    for (const f of anchors) {
      anchorCount++;
      const anchorCap = caps.get(f.anchor);
      add({
        kind: 'feature', type: profile.featureAnchorType, summaryText: storySummary(`Feature ${f.id}: ${f.name}`), parentId: epicNode.issueId, epicSummary,
        labels: uniq([team, 'feature', featureLabel(f.id), ...capLabels(f.anchor), ...fallbackFor(f.anchor), ...extra]), feature: f, capability: anchorCap,
        featureRowIds: f.rowIds.filter((id) => exportedRows.has(id) && isDev(rowById.get(id)!)),
        note: `Feature anchor for ${f.id}. Its stories stay under the epic and carry the label ${featureLabel(f.id)}; a feature is linked to stories, it is not a level above them.`,
      });
    }
    for (const { row, cap } of stories) {
      storyCount++;
      const state = solutionState(row.solutionText);
      const sol: SolutionValue | null = state === 'blank' || state === 'unknown' ? null : row.solution;
      if (state === 'blank') bySolution.blank++; else if (!sol) bySolution.unknown++; else bySolution[sol]++;
      const fid = row.featureId && features.has(row.featureId) && isDev(row) ? row.featureId : null;
      const linkedNotDev = !!row.featureId && !fid && reg.features.some((f) => f.id === row.featureId);
      const solLabel = sol && profile.solution.as !== 'field' ? SOLUTION_JIRA_LABEL[sol] : '';
      const summaryText = storySummary(row.requirement);
      const story = add({
        kind: 'story', type: profile.storyType, summaryText, parentId: epicNode.issueId, epicSummary,
        labels: uniq([team, solLabel, fid ? featureLabel(fid) : '', ...capLabels(cap.number), ...fallbackFor(cap.number), ...extra]),
        row, capability: cap, feature: fid ? features.get(fid) : undefined,
        note: [
          state === 'blank' ? 'Solution is blank in the register: no Solution label and no sub-tasks.' : !sol ? 'Solution is not one of the three: no Solution label and no sub-tasks.' : '',
          linkedNotDev ? (features.has(row.featureId!) || !isDev(row) ? `Linked to feature ${row.featureId}, but Solution is not Dev, so it has no feature label.` : `Linked to feature ${row.featureId}, which has no anchor issue, so it has no feature label.`) : '',
          verbatimNote(row, storyFacts(row, cap, fid ? features.get(fid) : undefined)),
        ].filter(Boolean).join(' '),
      });
      const form = carrierOf(row.requirement);
      if (form === 'noformat') verbatim.noformat.push(row.id);
      if (form === 'fallback' || storyFacts(row, cap, fid ? features.get(fid) : undefined).some(([, v]) => inlineMayDiffer(v))) verbatim.mayDiffer.push(row.id);
      for (const name of subtasksFor(profile, sol)) {
        subtaskCount++;
        add({
          kind: 'subtask', type: profile.subtaskType, summaryText: `${name}: ${cutAtWord(summaryText, 80)}`, parentId: story.issueId, epicSummary: '',
          labels: uniq([team, ...extra]), row, subtaskName: name, note: `Sub-task from the ${SOLUTION_LABEL[sol!]} template.`,
        });
      }
    }
  };

  if (lv.parentEpic !== null) {
    for (const pc of parentCaps) {
      const pe = add({
        kind: 'parent-epic', type: profile.parentEpic.type, summaryText: storySummary(capTitle(pc)), parentId: initiative?.issueId ?? '', epicSummary: '',
        labels: uniq([team, ...capLabels(pc.number), initLabel, ...extra]), capability: pc,
        note: initiative ? '' : `Top level: the initiative is written as the label ${initLabel}.`,
      });
      for (const e of epicCaps.filter((x) => isUnder(x.number, pc.number))) writeEpic(e, pe, '');
    }
    // an epic whose level 1 capability is not on the map has no parent epic
    for (const e of epicCaps.filter((x) => !parentCaps.some((pc) => isUnder(x.number, pc.number)))) {
      writeEpic(e, undefined, 'Its level 1 capability is not on the map, so it has no parent epic.');
    }
  } else {
    for (const e of epicCaps) {
      writeEpic(e, initiative, `The parent epic is written as the label ${parentEpicLabel(parentEpicNumberOf(e.number) ?? e.number)}.`);
    }
  }

  const counts: LevelCounts = {
    initiatives: initiative ? 1 : 0, parentEpics: nodes.filter((n) => n.kind === 'parent-epic').length,
    epics: epicCaps.length, emptyEpics, featureAnchors: anchorCount, stories: storyCount, subtasks: subtaskCount,
  };
  const labelCounts = {
    initiative: profile.initiative.mode === 'label' ? 1 : 0,
    parentEpic: profile.parentEpic.mode === 'label' ? new Set(epicCaps.map((e) => parentEpicNumberOf(e.number))).size : 0,
  };

  // ---- synced types: issues the file would create of a type marked as synced
  const synced = new Map(profile.syncedTypes.map((t) => [lower(t), t]));
  const hits = new Map<string, number>();
  for (const n of nodes) {
    const k = lower(n.type);
    if (synced.has(k)) hits.set(k, (hits.get(k) ?? 0) + 1);
  }
  const syncedHits: SyncedHit[] = [...hits.entries()].map(([k, count]) => ({ type: synced.get(k)!, count }));

  const plan: RegisterJiraPlan = {
    profile, teamLabel: team, nodes, counts, bySolution, labelCounts, leftOut, featuresLeftOut, syncedHits,
    typeLevels: typeLevels(profile), jql: [], notes: [], verbatim,
  };
  for (const n of nodes) if (n.kind !== 'story' && otherMayDiffer(n)) { verbatim.otherMayDiffer++; n.note = [n.note, MAY_DIFFER_NOTE].filter(Boolean).join(' '); }
  plan.jql = jqlLines(plan, reg.capabilities);
  return plan;
}

// ---------------------------------------------------------------------------------------------------------------------
// The ready JQL (design 6.3)
// ---------------------------------------------------------------------------------------------------------------------

const JQL_RESERVED = new Set(['and', 'or', 'not', 'empty', 'null', 'order', 'by', 'asc', 'desc', 'in', 'is', 'was', 'changed']);

/** A JQL value: bare when it is plain letters, digits and underscores (and not a reserved word), else quoted. */
export function jqlValue(s: string): string {
  if (/^[A-Za-z0-9_]+$/.test(s) && !JQL_RESERVED.has(s.toLowerCase())) return s;
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function jqlLines(plan: RegisterJiraPlan, capabilities: RegisterCapability[]): JqlLine[] {
  const p = plan.profile;
  const base = `project = ${jqlValue(p.projectKey)} AND labels = ${jqlValue(plan.teamLabel)}`;
  const lines: JqlLine[] = [{ id: 'team', title: "All of this team's work", jql: base }];
  const useLabel = p.solution.as !== 'field';
  const solClause = (v: SolutionValue) => (useLabel ? `labels = ${jqlValue(SOLUTION_JIRA_LABEL[v])}` : `${jqlValue(p.solution.fieldName)} = ${jqlValue(SOLUTION_LABEL[v])}`);
  const fieldNote = useLabel ? undefined : `Uses the field "${p.solution.fieldName}"; it assumes a select list field with these values.`;
  for (const v of SOLUTION_VALUES) {
    lines.push({ id: `solution-${v}`, title: `${SOLUTION_LABEL[v]} only`, jql: `${base} AND ${solClause(v)}`, note: fieldNote });
  }
  const featureIds = [...new Set(plan.nodes.filter((n) => n.kind === 'story' && n.feature).map((n) => n.feature!.id))];
  lines.push({
    id: 'dev-without-feature', title: 'Dev without a feature',
    jql: `${base} AND ${solClause('dev')}${featureIds.length ? ` AND labels not in (${featureIds.map((f) => jqlValue(featureLabel(f))).join(', ')})` : ''}`,
    note: featureIds.length ? undefined : 'No story is linked to a feature yet, so this is every Dev story.',
  });
  const epics = plan.nodes.filter((n) => n.kind === 'epic');
  if (p.capabilityLabel) {
    for (const e of epics) {
      const n = e.capability!.number;
      const nums = capabilities.filter((c) => isUnder(c.number, n) && !c.descoped).map((c) => c.number).sort(compareCapability);
      lines.push({ id: `cap-${n}`, title: `By capability: ${capTitle(e.capability!)}`, jql: `${base} AND labels in (${nums.map((x) => jqlValue(capLabel(x))).join(', ')})` });
    }
  } else if (epics.length) {
    lines.push({ id: 'cap-off', title: 'By capability', jql: '', note: 'The profile writes no capability labels, so there is no line per capability. Switch "Capability label on every story" on to get them.' });
  }
  const anchorIds = plan.nodes.filter((n) => n.kind === 'feature').map((n) => n.feature!);
  const allFeatures = new Map<string, RegisterFeature>();
  for (const f of anchorIds) allFeatures.set(f.id, f);
  for (const n of plan.nodes) if (n.kind === 'story' && n.feature) allFeatures.set(n.feature.id, n.feature);
  for (const f of [...allFeatures.values()].sort((a, b) => compareCapability(a.anchor, b.anchor) || a.seq - b.seq)) {
    lines.push({ id: `feature-${f.id}`, title: `Everything of feature ${f.id}`, jql: `${base} AND labels = ${jqlValue(featureLabel(f.id))}` });
  }
  return lines;
}

// ---------------------------------------------------------------------------------------------------------------------
// The cells
// ---------------------------------------------------------------------------------------------------------------------

export const DESCRIPTION_MAX = 32_767;

/** Excel's cell limit and Jira's field limit. */
export const CELL_MAX = DESCRIPTION_MAX;

export interface LongIssue { issueId: string; rowId: string; length: number }

/**
 * Issues with a cell longer than 32,767 characters. Only a Description can be that long (a Summary is at most 244
 * characters, a label 255); a Description is rendered only when it could be (twice its text, the most the escape can
 * add, plus the list), so this stays fast for 5,000 rows.
 */
export function tooLongIssues(plan: RegisterJiraPlan): LongIssue[] {
  const out: LongIssue[] = [];
  for (const n of plan.nodes) {
    let bound: number;
    if (n.kind === 'story') bound = 2 * storyFacts(n.row!, n.capability, n.feature).reduce((a, [l, v]) => a + l.length + v.length + 6, n.row!.requirement.length) + 400;
    else if (n.kind === 'feature') bound = 2 * (n.feature!.name.length + (n.featureRowIds ?? []).join(', ').length + 600) + 400;
    else bound = 2 * (n.summaryText.length + (n.capability ? n.capability.title.length + n.capability.sheet.length : 0) + (n.subtaskName?.length ?? 0) + 200) + 400;
    if (bound <= CELL_MAX) continue;
    const len = descriptionOf(n).length;
    if (len > CELL_MAX) out.push({ issueId: n.issueId, rowId: n.kind === 'story' || n.kind === 'subtask' ? n.row!.id : '', length: len });
  }
  return out;
}

export interface FileHeaders {
  headers: string[];
  labelColumns: number;
  solutionColumn: boolean;
}

export function fileHeaders(plan: RegisterJiraPlan): FileHeaders {
  const labelColumns = Math.max(1, ...plan.nodes.map((n) => n.labels.length));
  const solutionColumn = plan.profile.solution.as !== 'label';
  const headers = [
    'Issue ID', 'Issue Type', 'Summary', 'Description', 'Parent',
    ...Array.from({ length: labelColumns }, () => 'Labels'),
    'Register ID', ...(solutionColumn ? [plan.profile.solution.fieldName] : []),
    'Epic Name', 'Epic Link', 'Parent (sub-tasks only)',
  ];
  return { headers, labelColumns, solutionColumn };
}

/** The Description of one node in Jira wiki markup. Always starts with "h3.". */
export function descriptionOf(n: PlanNode): string {
  switch (n.kind) {
    case 'story':
      return registerDescription(n.row!.requirement, storyFacts(n.row!, n.capability, n.feature));
    case 'subtask':
      return `h3. Sub-task\n${wikiListLine('Step', n.subtaskName ?? '')}\n${wikiListLine('Story', `${n.row!.id} (sheet ${n.row!.sheet}, row ${n.row!.rowNo})`)}`;
    case 'feature': {
      const f = n.feature!;
      return `h3. Feature\n${wikiBlock(f.name)}\n\nh3. From the register\n${[
        wikiListLine('Feature ID', f.id), wikiListLine('Anchor capability', n.capability ? capTitle(n.capability) : f.anchor),
        wikiListLine('Requirements in this file with its label', (n.featureRowIds ?? []).join(', ')), wikiListLine('Size', f.size || 'not sized yet'),
        wikiListLine('Label on its stories', featureLabel(f.id)),
      ].join('\n')}`;
    }
    case 'epic':
    case 'parent-epic': {
      const c = n.capability!;
      return `h3. Capability\n${wikiBlock(capTitle(c))}\n\nh3. From the register\n${[
        wikiListLine('Capability number', c.number), wikiListLine('Capability map', `${c.sheet}, row ${c.rowNo}`),
        ...(c.partlyStruck ? [wikiListLine('Note', 'part of the title is struck through on the map')] : []),
      ].join('\n')}`;
    }
    case 'initiative':
      return `h3. Initiative\n${wikiBlock(n.summaryText)}\n\nMade by Document Forge from the requirements register.`;
  }
}

/** The cells of one node, in the order of the headers. */
export function renderRow(h: FileHeaders, n: PlanNode): string[] {
  const labels = Array.from({ length: h.labelColumns }, (_, i) => safeCell(n.labels[i] ?? ''));
  const sol = n.kind === 'story' && n.row?.solution && solutionState(n.row.solutionText) !== 'unknown' ? SOLUTION_LABEL[n.row.solution] : '';
  const epicName = n.kind === 'epic' ? n.summaryText : '';
  const epicLink = n.kind === 'story' || n.kind === 'feature' ? n.epicSummary : '';
  const subParent = n.kind === 'subtask' ? n.parentId : '';
  return [
    safeCell(n.issueId), safeCell(n.type), safeCell(n.summaryText), descriptionOf(n), safeCell(n.parentId),
    ...labels,
    safeCell(n.kind === 'story' ? n.row!.id : ''), ...(h.solutionColumn ? [safeCell(sol)] : []),
    safeCell(epicName), safeCell(epicLink), safeCell(subParent),
  ];
}

/** The file as a JiraTable (all rows, or the rows from `offset`, at most `limit`). Adds notes about long Descriptions. */
export function jiraTable(plan: RegisterJiraPlan, range?: { offset: number; limit: number }): JiraTable {
  const h = fileHeaders(plan);
  const slice = range ? plan.nodes.slice(range.offset, range.offset + range.limit) : plan.nodes;
  const rows = slice.map((n) => renderRow(h, n));
  if (!range) {
    const cDesc = h.headers.indexOf('Description');
    const long = rows.filter((r) => r[cDesc].length > DESCRIPTION_MAX).length;
    const note = long ? `${long === 1 ? 'One Description is' : `${long} Descriptions are`} longer than 32,767 characters, which is the most one Jira field or Excel cell holds. Jira will refuse ${long === 1 ? 'that issue' : 'those issues'}; the requirement is not cut by Document Forge.` : '';
    if (note && !plan.notes.includes(note)) plan.notes.push(note);
  }
  return { headers: h.headers, rows };
}

/**
 * The hierarchy check of validateRows, on the plan's cells without Descriptions (they do not change the result), so
 * it stays fast for 5,000 rows.
 */
export function validatePlan(plan: RegisterJiraPlan): ValidationResult {
  const h = fileHeaders(plan);
  const rows = plan.nodes.map((n) => [n.issueId, n.type, safeCell(n.summaryText), '', n.parentId]);
  const v = validateRows({ headers: h.headers.slice(0, 5), rows }, plan.typeLevels);
  if (!plan.nodes.some((n) => n.kind === 'story')) {
    return { ...v, warnings: ['There is no story to export yet: no row of the register can be placed in the tree.'] };
  }
  return v;
}

/** The Register text sheet: Issue ID, Register ID, sheet, row and the requirement exactly as stored. */
export function registerTextRows(plan: RegisterJiraPlan): { issueId: string; rowId: string; sheet: string; rowNo: number; requirement: string }[] {
  return plan.nodes.filter((n) => n.kind === 'story').map((n) => ({ issueId: n.issueId, rowId: n.row!.id, sheet: n.row!.sheet, rowNo: n.row!.rowNo, requirement: n.row!.requirement }));
}
