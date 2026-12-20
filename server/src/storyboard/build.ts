// Storyboard playback (contract in shared/storyboard.ts): one frame per pipeline stage, built from the project as it
// stands. Owner, agent, purpose and gate come from the agent cards; counts and examples from the graph; "passed by"
// from the audit log's approval entries. A stage that has not run yet is a frame that says so and draws from its card
// only. Read only: nothing here is saved, and no model is called.
import type { Ctx } from '../context.ts';
import type {
  AgentCard, BacklogData, CapabilityData, ComponentData, GraphNode, QuestionData, RequirementData, SectionData,
  StageId, StageStatus, TestData,
} from '../../../shared/types.ts';
import type { StoryFrame, Storyboard } from '../../../shared/storyboard.ts';
import { AGENT_CARDS } from '../pipeline/cards.ts';
import { STAGE_LABEL } from '../pipeline/common.ts';
import { DOC_TYPES } from '../docs/registry.ts';
import { loadGraph, byNodeId, stories, type Graph } from '../docs/graph.ts';
import { questionState, unresolvedRequirements } from '../docs/signals.ts';
import { computePlan } from '../plan/planner.ts';
import { shortDate } from '../plan/longpoles.ts';
import { displayNames, nameOf, UNGATED_STAGES } from '../routes/present.ts';

export const STAGE_ORDER: StageId[] = ['intake', 'understand', 'quality', 'design', 'backlog', 'tests', 'documents', 'plan', 'jira', 'automation', 'progress'];

/** An approval or reopen entry from the audit log, with the person's display name already resolved. */
export interface ApprovalEntry { action: 'stage.approve' | 'stage.reopen'; stage: StageId; by: string; at: string }

/** What the builder needs besides the graph: everything read from the database, so the builder itself is pure. */
export interface StoryExtras {
  approvals: ApprovalEntry[];
  /** Uploaded files (current version): name, type and sentence count. */
  files: { name: string; docType: string; primary: boolean; sentences: number }[];
  /** A few sentences of the primary document, shown as S-<idx>. */
  primarySentences: { idx: number; text: string }[];
  jiraLinks: { nodeId: string; jiraKey: string }[];
  /** Test runs and results recorded, newest run first. */
  runs: { id: string; at: string; results: number }[];
  cards?: AgentCard[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
/** One line, at most `max` characters, cut on a word with an ellipsis. Control characters are dropped. */
export function oneLine(s: string, max = 110): string {
  // eslint-disable-next-line no-control-regex
  const t = String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:.]+$/, '')}…`;
}
const live = <T,>(xs: GraphNode<T>[]) => xs.filter((n) => n.status !== 'retired');
const ex = (n: GraphNode, text?: string) => ({ id: n.id, text: oneLine(text ?? n.title) });

/** A document type as people write it: "brd" -> "BRD", "file-layout" -> "file layout". */
const docWord = (t: string) => (t.length <= 4 ? t.toUpperCase() : t.replace(/[-_]+/g, ' '));

/**
 * Card text in the words the rest of the app shows people: the cards say "graph" where a reader would say "project".
 * Wording only; the cards themselves are unchanged.
 */
export function plainWords(s: string): string {
  return s.replace(/\bthe project graph\b/gi, 'the project').replace(/\bthe graph slice\b/gi, 'the part of the project')
    .replace(/\bgraph items?\b/gi, (m) => (m.toLowerCase().endsWith('s') ? 'project items' : 'project item'))
    .replace(/\bfrom the graph\b/gi, 'from the project').replace(/\bthe graph\b/gi, 'the project').replace(/\bgraph\b/gi, 'project').replace(/\bnodes?\b/gi, (m) => (m.length > 4 ? 'items' : 'item'));
}

/** The roles a card supports, split where the card names two ("Product Owner and Scrum Master"). */
export function cardRoles(card: Pick<AgentCard, 'supportsRole'>): string[] {
  return card.supportsRole.split(/\s+and\s+|\s*,\s*|\s*&\s*/i).map((r) => r.trim()).filter(Boolean);
}

/** Whether a stage has produced anything yet. Gated stages: they have run (any state past ready). Ungated: they hold output. */
export function hasRun(st: StageStatus | undefined): boolean {
  if (!st) return false;
  const c = st.counts ?? {};
  switch (st.stage) {
    case 'plan': return st.state !== 'locked' && (c.planned ?? 0) > 0;
    case 'jira': return (c.linked ?? 0) > 0;
    case 'automation': return st.state !== 'locked' && (c.tests ?? 0) > 0;
    case 'progress': return (c.runs ?? 0) > 0;
    default: return st.state === 'approved' || st.state === 'awaiting-approval' || st.state === 'stale' || st.state === 'running' || (st.state === 'error' && !!st.lastRunId);
  }
}

/** Who passed the gate and when: the latest approval, only while the stage is approved (or stale after approval) and not reopened since. */
export function passedFor(stage: StageId, state: StageStatus['state'], approvals: ApprovalEntry[]): { by: string; at: string } | undefined {
  if (state !== 'approved' && state !== 'stale') return undefined;
  const mine = approvals.filter((a) => a.stage === stage).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const last = mine[mine.length - 1];
  return last && last.action === 'stage.approve' ? { by: last.by, at: last.at } : undefined;
}

interface Parts { inputs: string[]; outputs: string[]; examples: { id: string; text: string }[]; note?: string }

function framePartsFor(stage: StageId, g: Graph, st: StageStatus, x: StoryExtras): Parts {
  const c = st.counts ?? {};
  const reqs = live(g.kind<RequirementData>('requirement')).sort(byNodeId);
  const questions = live(g.kind<QuestionData>('question')).sort(byNodeId);
  const tests = live(g.kind<TestData>('test')).sort(byNodeId);
  const sts = live(stories(g)).sort(byNodeId);
  const primary = x.files.find((f) => f.primary);
  const sentences = x.files.reduce((s, f) => s + f.sentences, 0);
  switch (stage) {
    case 'intake': {
      const others = x.files.filter((f) => !f.primary);
      return {
        inputs: [
          ...(primary ? [`${primary.name} (${docWord(primary.docType)}, the main document)`] : []),
          ...(others.length ? [`${plural(others.length, 'supporting file')}: ${oneLine(others.map((f) => f.name).join(', '), 90)}`] : []),
        ],
        outputs: [
          `${plural(sentences, 'numbered sentence')} from ${plural(x.files.length, 'file')}`,
          ...(primary ? [`${plural(primary.sentences, 'sentence')} in the main document, personal data removed`] : []),
        ],
        examples: x.primarySentences.slice(0, 3).map((s) => ({ id: `S-${s.idx}`, text: oneLine(s.text) })),
      };
    }
    case 'understand': {
      const assumptions = reqs.filter((r) => r.assumption).length;
      const must = reqs.filter((r) => r.data?.priority === 'must');
      const pick = [...must, ...reqs.filter((r) => r.data?.priority !== 'must')].slice(0, 3).sort(byNodeId);
      return {
        inputs: [primary ? `${primary.name}, ${plural(primary.sentences, 'sentence')}` : `${plural(sentences, 'sentence')}`,
          ...(x.files.length > 1 ? [`${plural(x.files.length - 1, 'supporting file')}`] : [])],
        outputs: [plural(reqs.length, 'requirement'), `${plural(must.length, 'must-have')}`, ...(assumptions ? [`${plural(assumptions, 'assumption')} flagged for a person to confirm`] : [])],
        examples: pick.map((r) => ex(r, r.data?.statement ?? r.title)),
      };
    }
    case 'quality': {
      const open = questions.filter((q) => questionState(q) === 'open');
      const assumed = questions.filter((q) => questionState(q) === 'assumed');
      const roles = new Set(questions.map((q) => (q.data.readdressedTo || q.data.addressedTo || '').trim()).filter(Boolean));
      const pick = [...open.filter((q) => q.data.blocking), ...open.filter((q) => !q.data.blocking), ...assumed, ...questions].filter((q, i, a) => a.indexOf(q) === i).slice(0, 3);
      const unresolved = Math.round([...unresolvedRequirements(g).values()].reduce((s, u) => s + u.conflicts.length, 0) / 2); // each conflict is listed on both sides
      return {
        inputs: [plural(reqs.length, 'requirement') + ' with their source quotes'],
        outputs: [
          `${plural(questions.length, 'question')} to ${plural(roles.size, 'named role')}`,
          `${plural(open.length, 'question')} still open${assumed.length ? `, ${assumed.length} accepted as assumptions` : ''}`,
          ...((c.conflicts ?? 0) ? [`${plural(c.conflicts, 'conflict')} between requirements`] : []),
          ...((c.duplicates ?? 0) ? [`${plural(c.duplicates, 'likely duplicate')}`] : []),
        ],
        examples: pick.map((q) => ex(q, `To ${q.data.readdressedTo || q.data.addressedTo}: ${q.data.question ?? q.title}`)),
        note: open.length ? `${plural(open.length, 'question')} still open${unresolved ? `; ${plural(unresolved, 'conflict')} not settled` : ''}.` : undefined,
      };
    }
    case 'design': {
      const caps = live(g.kind<CapabilityData>('capability')).sort(byNodeId);
      const comps = live(g.kind<ComponentData>('component')).sort(byNodeId);
      return {
        inputs: [plural(reqs.length, 'approved requirement'), ...x.files.filter((f) => /layout|flow/i.test(f.docType)).map((f) => f.name)],
        outputs: [
          `${plural(c.capabilities ?? caps.length, 'capability', 'capabilities')}, ${plural(c.components ?? comps.length, 'component')}`,
          `${plural(c.interfaces ?? 0, 'interface')}, ${plural(c.dataElements ?? 0, 'data element')}, ${plural(c.mappings ?? 0, 'mapping')}`,
          `${plural(c.flows ?? 0, 'future-state flow')}, ${plural(c.risks ?? 0, 'design risk')}, ${plural(c.terms ?? 0, 'glossary term')}`,
        ],
        examples: [...caps.slice(0, 1), ...comps.slice(0, 2)].map((n) => ex(n, n.kind === 'component' ? `${n.title}: ${(n.data as ComponentData).description ?? ''}` : n.title)),
      };
    }
    case 'backlog': {
      const pick = sts.filter((s) => s.data.acceptance?.length).slice(0, 3);
      return {
        inputs: [`${plural(reqs.length, 'requirement')} in ${plural(c.capabilities ?? live(g.kind('capability')).length, 'capability', 'capabilities')}`, `${plural(live(g.kind('component')).length, 'design component')}`],
        outputs: [
          `${plural(c.epics ?? 0, 'epic')}, ${plural(c.features ?? 0, 'feature')}`,
          `${plural(c.stories ?? sts.length, 'story', 'stories')}, ${plural(c.subtasks ?? 0, 'sub-task')}`,
          `${plural(c.points ?? 0, 'story point')} estimated`,
        ],
        examples: (pick.length ? pick : sts.slice(0, 3)).map((s) => ex(s, `${s.title} (${plural(s.data.acceptance?.length ?? 0, 'acceptance criterion', 'acceptance criteria')}${s.data.estimate ? `, ${s.data.estimate.points} pts` : ''})`)),
      };
    }
    case 'tests': {
      const byType = (t: TestData['type']) => tests.find((n) => n.data?.type === t);
      const pick = [byType('positive'), byType('negative'), byType('boundary') ?? byType('non-functional')].filter((n): n is GraphNode<TestData> => !!n);
      return {
        inputs: [plural(reqs.length, 'requirement'), plural(sts.length, 'story', 'stories')],
        outputs: [plural(c.tests ?? tests.length, 'test case'), `${c.positive ?? 0} positive, ${c.negative ?? 0} negative, ${c.boundary ?? 0} boundary, ${c.nonFunctional ?? 0} non-functional`,
          `${plural(tests.filter((t) => t.data?.uat).length, 'case')} also for user acceptance`],
        examples: pick.map((t) => ex(t, `${t.title} (${t.data.type})`)),
      };
    }
    case 'documents': {
      const secs = live(g.kind<SectionData>('section')).sort((a, b) => (a.data?.order ?? 0) - (b.data?.order ?? 0));
      const tag = (t: string) => secs.filter((s) => s.data?.carried === t).length;
      const pick = [...secs.filter((s) => s.data?.carried === 'changed'), ...secs.filter((s) => s.data?.carried === 'new'), ...secs].filter((s, i, a) => a.indexOf(s) === i).slice(0, 3);
      return {
        inputs: [...x.files.filter((f) => /template/i.test(f.docType) || /template/i.test(f.name)).map((f) => `${f.name} (spec template)`).slice(0, 1), 'Everything approved so far'],
        outputs: [`${plural(secs.length, 'technical specification section')}: ${tag('carried')} carried, ${tag('changed')} changed, ${tag('new')} new`, `${DOC_TYPES.length} documents rendered from the project`],
        examples: pick.map((s) => ex(s, `${s.data?.heading ?? s.title} (${s.data?.carried ?? 'new'})`)),
      };
    }
    case 'plan': {
      let plan: ReturnType<typeof computePlan> | undefined;
      try { plan = computePlan(g); } catch { plan = undefined; }
      const used = plan?.sprints.filter((s) => s.stories.length) ?? [];
      const first = used[0];
      const firstStories = first ? first.stories.map((s) => g.get<BacklogData>(s.id)).filter((n): n is GraphNode<BacklogData> => !!n).slice(0, 3) : [];
      return {
        inputs: [`${plural(sts.length, 'story', 'stories')}, ${plural(c.points ?? sts.reduce((s, n) => s + (Number(n.data.estimate?.points) || 0), 0), 'point')}`, `${g.settings.sprintLengthDays}-day sprints, ${g.settings.teamCapacityPerSprint} points a sprint`],
        outputs: [`${plural(c.planned ?? 0, 'story', 'stories')} in ${plural(used.length, 'sprint')}`, ...(plan?.release.goLive ? [`Go-live ${shortDate(plan.release.goLive)} ${plan.release.goLive.slice(0, 4)}`] : []),
          ...(plan?.oversize.length ? [`${plural(plan.oversize.length, 'story', 'stories')} too large to plan`] : [])],
        examples: firstStories.map((s) => ex(s, `${s.title} (sprint ${first!.number})`)),
      };
    }
    case 'jira': {
      const links = x.jiraLinks.filter((l) => { const n = g.get(l.nodeId); return n && n.status !== 'retired'; }).sort((a, b) => byNodeId({ id: a.nodeId }, { id: b.nodeId }));
      return {
        inputs: [`${plural(sts.length, 'story', 'stories')} and ${plural(tests.length, 'test case')}`],
        outputs: links.length ? [`${plural(links.length, 'item')} linked to Jira`] : ['Nothing sent to Jira yet'],
        examples: links.slice(0, 3).map((l) => ({ id: l.nodeId, text: oneLine(`${g.get(l.nodeId)?.title ?? ''} → ${l.jiraKey}`) })),
      };
    }
    case 'automation': {
      const plan = g.automationPlan?.();
      const kindOf = (t: GraphNode<TestData>) => plan?.get(t.id)?.completeness ?? t.data?.automation;
      const complete = tests.filter((t) => kindOf(t) === 'complete');
      const manual = tests.filter((t) => kindOf(t) === 'manual' || t.data?.layer === 'manual').length;
      const needs = tests.length - complete.length - manual;
      return {
        inputs: [plural(tests.length, 'approved test case'), `${plural(c.dataElements ?? live(g.kind('data-element')).length, 'data element')}`],
        outputs: [`${plural(complete.length, 'script')} ready to run`, ...(needs > 0 ? [`${plural(needs, 'script')} waiting on an endpoint, a selector, a sample file or a confirmed value`] : []), ...(manual ? [`${plural(manual, 'manual case')}`] : [])],
        examples: complete.slice(0, 3).map((t) => ex(t)),
      };
    }
    case 'progress': {
      const defects = live(g.kind<{ state?: string; severity?: string }>('defect')).sort(byNodeId);
      const results = x.runs.reduce((s, r) => s + r.results, 0);
      const latest = [...g.results.values()].sort((a, b) => (a.ranAt < b.ranAt ? 1 : -1));
      const verdict = g.dashboard?.()?.verdict;
      const pick = defects.length ? defects.slice(0, 3).map((d) => ex(d, `${d.title} (${d.data?.severity ?? ''} ${d.data?.state ?? ''})`.replace(/\s+\)/, ')')))
        : latest.slice(0, 3).map((r) => ({ id: r.testId, text: oneLine(`${g.get(r.testId)?.title ?? ''}: ${r.status}`) }));
      return {
        inputs: [`${plural(x.runs.length, 'test run')} with ${plural(results, 'result')}`, 'Exit criteria from the project settings'],
        outputs: [`${plural(g.results.size, 'test case')} with a result`, `${plural(defects.filter((d) => d.data?.state === 'open').length, 'open defect')}`, ...(verdict ? [oneLine(verdict.sentence ?? (verdict.ready ? 'Ready' : 'Not ready'), 120)] : [])],
        examples: pick.filter((e) => g.get(e.id)),
      };
    }
  }
}

/** Build the storyboard from a loaded graph and what was read from the database. Pure. */
export function buildStoryboard(g: Graph, x: StoryExtras): Storyboard {
  const cards = x.cards ?? AGENT_CARDS;
  const key = g.project.key;
  const frames: StoryFrame[] = STAGE_ORDER.map((stage, i) => {
    const card = cards.find((c) => c.stage === stage);
    const st: StageStatus = g.stages.find((s) => s.stage === stage) ?? { stage, n: i + 1, label: STAGE_LABEL[stage], state: stage === 'intake' ? 'ready' : 'locked', counts: {} };
    const ran = hasRun(st);
    const base = {
      stage, number: i + 1, title: STAGE_LABEL[stage], owner: card?.supportsRole ?? '', agent: card?.agentName ?? '', purpose: plainWords(card?.purpose ?? ''),
      state: st.state, gate: plainWords(card?.humanGate ?? ''), link: `#/p/${key}/${stage}`,
    };
    if (!ran) {
      return {
        ...base, inputs: (card?.inputs ?? []).map(plainWords), outputs: (card?.deliverables ?? []).map(plainWords), examples: [],
        note: st.state === 'locked' ? 'Not run yet: this is what it will do once the stage before it is approved.' : 'Not run yet: this is what it will do.',
      };
    }
    const parts = framePartsFor(stage, g, st, x);
    const passed = passedFor(stage, st.state, x.approvals);
    let note = parts.note;
    if (st.state === 'awaiting-approval') note = `Waiting for approval. ${note ?? ''}`.trim();
    else if (st.state === 'stale') note = `Approved, then the source changed: ${plural(st.staleCount ?? 0, 'item')} to re-check. ${note ?? ''}`.trim();
    else if (st.state === 'error') note = 'The last run failed; this shows what the run before it left.';
    return {
      ...base, inputs: parts.inputs.filter(Boolean), outputs: parts.outputs.filter(Boolean),
      examples: parts.examples.filter((e) => e.id && e.text).slice(0, 3),
      ...(passed ? { passedBy: passed.by, passedAt: passed.at } : {}),
      ...(note ? { note } : {}),
    };
  });
  const gated = frames.filter((f) => !UNGATED_STAGES.includes(f.stage));
  const approved = gated.filter((f) => f.state === 'approved').length;
  const waiting = gated.filter((f) => f.state === 'awaiting-approval').length;
  const qs = live(g.kind<QuestionData>('question')).filter((q) => questionState(q) === 'open');
  const roles = new Set(qs.map((q) => (q.data.readdressedTo || q.data.addressedTo || '').trim().toLowerCase()).filter(Boolean));
  const notRun = frames.filter((f) => !hasRun(g.stages.find((s) => s.stage === f.stage))).length;
  const parts = [`11 stages: ${approved} of ${gated.length} gates passed${waiting ? `, ${waiting} waiting for approval` : ''}${notRun ? `, ${notRun} not run yet` : ''}`];
  parts.push(qs.length ? `${plural(qs.length, 'question')} still open for ${plural(roles.size, 'role')}.` : 'no questions waiting for an answer.');
  return { project: { key, name: g.project.name }, frames, summary: parts.join('; ') };
}

// ---------- reading from the database ----------

const hasTable = (ctx: Ctx, name: string) => { try { return !!ctx.db.prepare(`select name from sqlite_master where type='table' and name=?`).get(name); } catch { return false; } };

/** Approval and reopen entries for a project, oldest first, with display names. */
export function readApprovals(ctx: Ctx, projectId: string): ApprovalEntry[] {
  if (!hasTable(ctx, 'audit')) return [];
  const names = displayNames(ctx.db);
  const rows = ctx.db.prepare(`select action, target, user_id, user_name, at from audit where project_id = ? and action in ('stage.approve', 'stage.reopen') order by at, rowid`).all(projectId) as { action: string; target: string; user_id: string; user_name: string; at: string }[];
  return rows.filter((r) => (STAGE_ORDER as string[]).includes(r.target)).map((r) => ({
    action: r.action as ApprovalEntry['action'], stage: r.target as StageId, at: r.at,
    by: names.get(r.user_id) ?? nameOf(names, r.user_name) ?? r.user_name ?? 'someone',
  }));
}

export function readExtras(ctx: Ctx, projectId: string): StoryExtras {
  const files: StoryExtras['files'] = [];
  let primarySentences: StoryExtras['primarySentences'] = [];
  try {
    for (const d of ctx.repo.listDocs(projectId)) {
      const v = ctx.repo.getDocVersion(d.id, d.currentVersion);
      files.push({ name: d.name, docType: d.docType, primary: d.primary, sentences: v?.sentenceCount ?? 0 });
      if (d.primary && v) {
        // prefer sentences a requirement cites: they show what the reader picked up
        const cited = new Set<string>();
        for (const r of ctx.repo.nodes(projectId, { kind: 'requirement' })) for (const c of r.citations ?? []) cited.add(c.sentenceId);
        const ok = ctx.repo.sentences(v.id).filter((s) => (s.kind === 'prose' || s.kind === 'list-item') && s.text.length >= 50 && !/\[[^\]]*\]/.test(s.text));
        primarySentences = [...ok.filter((s) => cited.has(s.id)), ...ok.filter((s) => !cited.has(s.id))].slice(0, 3)
          .sort((a, b) => a.idx - b.idx).map((s) => ({ idx: s.idx, text: s.text }));
      }
    }
  } catch { /* a harness without documents */ }
  files.sort((a, b) => Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name));
  let jiraLinks: StoryExtras['jiraLinks'] = [];
  if (hasTable(ctx, 'jira_links')) jiraLinks = (ctx.db.prepare('select node_id, jira_key from jira_links where project_id = ?').all(projectId) as { node_id: string; jira_key: string }[]).map((r) => ({ nodeId: r.node_id, jiraKey: r.jira_key }));
  let runs: StoryExtras['runs'] = [];
  if (hasTable(ctx, 'test_runs') && hasTable(ctx, 'test_results')) {
    try {
      runs = (ctx.db.prepare(`select t.id id, t.ran_at at, (select count(*) from test_results r where r.run_id = t.id) n from test_runs t where t.project_id = ? order by t.ran_at desc`).all(projectId) as { id: string; at: string; n: number }[])
        .map((r) => ({ id: r.id, at: r.at, results: Number(r.n) }));
    } catch { runs = []; }
  }
  return { approvals: readApprovals(ctx, projectId), files, primarySentences, jiraLinks, runs };
}

/** The storyboard of a project as it stands. */
export function storyboard(ctx: Ctx, projectId: string): Storyboard {
  return buildStoryboard(loadGraph(ctx, projectId), readExtras(ctx, projectId));
}
