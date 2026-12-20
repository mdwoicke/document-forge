// Role home (contract in shared/storyboard.ts): pick a role and see what waits on it, urgent first, then the agent
// coworker beside it and what was done recently. Roles are the ones named in the project: the roles questions are
// addressed (or re-addressed) to, and the roles the agent cards support. Never people's names. One computation feeds
// the chooser counts, the headline and the list, so they always agree. Read only, no model calls.
import type { Ctx } from '../context.ts';
import type {
  AgentCard, BacklogData, GraphNode, QuestionData, RequirementData, SectionData, StageId, TestData,
} from '../../../shared/types.ts';
import type { FlowProposal } from '../../../shared/flowedit.ts';
import type { HomeRole, RoleHome, WaitItem } from '../../../shared/storyboard.ts';
import type { LongPoles } from '../../../shared/longpole.ts';
import { AGENT_CARDS } from '../pipeline/cards.ts';
import { STAGE_LABEL } from '../pipeline/common.ts';
import { loadGraph, byNodeId, stories, type Graph } from '../docs/graph.ts';
import { questionState, unresolvedRequirements, oversizeStories } from '../docs/signals.ts';
import { longPoles } from '../plan/longpoles.ts';
import { displayNames, nameOf, UNGATED_STAGES } from '../routes/present.ts';
import { cardRoles, hasRun, oneLine, plainWords, STAGE_ORDER } from '../storyboard/build.ts';

// ---------- roles ----------

/** Lower case, punctuation and extra spaces dropped, a plural "s" on the last word dropped, a leading "the" dropped. */
export function normRole(r: string): string {
  return String(r ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/^the\s+/, '').replace(/(\w{3,})s$/, '$1');
}
function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)] as number[]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
/** Same role: equal ignoring case, punctuation and a plural, or a close spelling (at most 2 letters apart, on names of 10+ letters). */
export function sameRole(a: string, b: string): boolean {
  const x = normRole(a); const y = normRole(b);
  if (!x || !y) return false;
  if (x === y) return true;
  return Math.min(x.length, y.length) >= 10 && distance(x, y) <= 2;
}

/** The role a question waits on now: the role it was re-addressed to, else the one the quality gate chose. */
export const questionRole = (q: GraphNode<QuestionData>) => (q.data?.readdressedTo || q.data?.addressedTo || '').trim();

// ---------- waiting items ----------

/** A waiting item and the roles it waits on (raw names, matched with sameRole). */
export interface Candidate { item: WaitItem; roles: string[]; holdsGoLive?: boolean }

export interface HomeExtras {
  /** Open flow proposals that still apply to the current flow. */
  proposals: Pick<FlowProposal, 'id' | 'flowId' | 'flowTitle' | 'text'>[];
  /** Approval and answer entries from the audit log, newest first, with display names. */
  activity: { at: string; action: string; target: string; by: string }[];
  cards?: AgentCard[];
  poles?: LongPoles;
}

const KIND_ORDER: WaitItem['kind'][] = ['approval', 'question', 'assumption', 'conflict', 'section', 'test', 'story', 'proposal'];
const KIND_STAGE: Record<WaitItem['kind'], StageId> = {
  question: 'quality', assumption: 'quality', approval: 'intake', conflict: 'quality', section: 'documents', test: 'tests', story: 'backlog', proposal: 'design',
};
const live = <T,>(xs: GraphNode<T>[]) => xs.filter((n) => n.status !== 'retired');

/** Every item that waits on a person in this project, each with the roles it waits on. */
export function waitingCandidates(g: Graph, x: HomeExtras): Candidate[] {
  const cards = x.cards ?? AGENT_CARDS;
  const key = g.project.key;
  const rolesOf = (stage: StageId) => { const c = cards.find((k) => k.stage === stage); return c ? cardRoles(c) : []; };
  const out: Candidate[] = [];
  const poleOf = new Map<string, { slack: number; sentence: string }>();
  for (const p of x.poles?.poles ?? []) if (p.kind === 'question') poleOf.set(p.id, { slack: p.slack, sentence: p.sentence });

  // approvals: a stage waiting for its gate, or approved and then made stale by a change in the source
  for (const st of g.stages) {
    if (UNGATED_STAGES.includes(st.stage)) continue;
    if (st.state !== 'awaiting-approval' && st.state !== 'stale') continue;
    const label = STAGE_LABEL[st.stage];
    const later = STAGE_ORDER.slice(STAGE_ORDER.indexOf(st.stage) + 1).filter((s) => !UNGATED_STAGES.includes(s));
    const holds = st.state === 'awaiting-approval' && later.some((s) => g.stages.find((y) => y.stage === s)?.state === 'locked');
    out.push({
      roles: rolesOf(st.stage),
      item: {
        kind: 'approval', id: st.stage,
        text: st.state === 'stale' ? `${label}: approved, then the source changed; ${st.staleCount ?? 0} items to re-check` : `${label} is ready for your approval`,
        why: st.state === 'stale' ? `Your gate: re-check ${label}` : `Your gate: ${label} approval${holds ? '; the next stage waits on it' : ''}`,
        ...(holds ? { urgent: true } : {}), link: `#/p/${key}/${st.stage}`,
      },
    });
  }

  // questions: open ones wait for an answer, assumed ones for a person to confirm the assumption
  for (const q of live(g.kind<QuestionData>('question')).sort(byNodeId)) {
    const role = questionRole(q);
    if (!role) continue;
    const st = questionState(q);
    if (st === 'answered') continue;
    const pole = poleOf.get(q.id);
    const holds = !!pole && pole.slack === 0;
    const to = q.data.readdressedTo ? 'Re-addressed to you' : 'Addressed to you';
    if (st === 'open') {
      const why = holds ? `${to}; holds go-live: no slack. ${pole!.sentence}` : q.data.blocking ? `${to}; blocking: work rests on the answer` : to;
      out.push({ roles: [role], holdsGoLive: holds, item: { kind: 'question', id: q.id, text: oneLine(q.data.question ?? q.title), why: oneLine(why, 180), ...(holds || q.data.blocking ? { urgent: true } : {}), link: `#/p/${key}/quality` } });
    } else {
      const why = holds ? `Accepted as an assumption; confirm it. Holds go-live: no slack. ${pole!.sentence}` : 'Accepted as an assumption; confirm it or give the real answer';
      out.push({ roles: [role], holdsGoLive: holds, item: { kind: 'assumption', id: q.id, text: oneLine(q.data.question ?? q.title), why: oneLine(why, 180), ...(holds ? { urgent: true } : {}), link: `#/p/${key}/quality` } });
    }
  }

  // requirements stated as assumptions, for the analyst to confirm against the source
  for (const r of live(g.kind<RequirementData>('requirement')).filter((n) => n.assumption).sort(byNodeId)) {
    out.push({ roles: rolesOf('understand'), item: { kind: 'assumption', id: r.id, text: oneLine(r.data?.statement ?? r.title), why: 'An assumption in the requirements: confirm it with the source', link: `#/p/${key}/understand` } });
  }

  // conflicts between requirements that no answer settles, once per pair
  const seen = new Set<string>();
  for (const [reqId, u] of [...unresolvedRequirements(g)].sort((a, b) => byNodeId({ id: a[0] }, { id: b[0] }))) {
    for (const c of u.conflicts) {
      const pair = [reqId, c.other].sort((a, b) => byNodeId({ id: a }, { id: b })).join('|');
      if (seen.has(pair)) continue;
      seen.add(pair);
      const [a, b] = pair.split('|');
      out.push({ roles: rolesOf('quality'), item: { kind: 'conflict', id: a, text: oneLine(`${a} conflicts with ${b}${c.note ? `: ${c.note}` : ''}`), why: c.question ? `Not settled until ${c.question} is answered` : 'No answer settles it yet', link: `#/p/${key}/quality` } });
    }
  }

  // technical specification sections that changed against the prior generation, while the documents still wait for sign-off
  const docState = g.stages.find((s) => s.stage === 'documents')?.state;
  for (const s of live(g.kind<SectionData>('section')).sort((a, b) => (a.data?.order ?? 0) - (b.data?.order ?? 0))) {
    const changed = s.data?.carried === 'changed' && (docState === 'awaiting-approval' || docState === 'stale');
    if (!changed && s.status !== 'stale') continue;
    out.push({ roles: rolesOf('documents'), item: { kind: 'section', id: s.id, text: oneLine(s.data?.heading ?? s.title), why: s.status === 'stale' ? 'The source changed under this section: re-check it' : oneLine(`Changed against the prior generation${s.data?.changeNote ? `: ${s.data.changeNote}` : ''}`, 180), link: `#/p/${key}/documents/tech-spec?view=generations` } });
  }

  // test cases that still carry a value to be confirmed (the automation planner's own classification), or went stale
  const plan = g.automationPlan?.();
  for (const t of live(g.kind<TestData>('test')).sort(byNodeId)) {
    const unconfirmed = plan?.get(t.id)?.completeness === 'needs-confirmed-value';
    if (!unconfirmed && t.status !== 'stale') continue;
    out.push({ roles: rolesOf('tests'), item: { kind: 'test', id: t.id, text: oneLine(t.title), why: t.status === 'stale' ? 'The requirement changed: check the expected result' : 'Expected value still to be confirmed', link: `#/p/${key}/tests?item=${encodeURIComponent(t.id)}` } });
  }

  // stories too large to plan, or stale
  const big = new Set(oversizeStories(g).map((s) => s.id));
  for (const s of live(stories(g)).sort(byNodeId)) {
    if (!big.has(s.id) && s.status !== 'stale') continue;
    out.push({ roles: rolesOf('backlog'), item: { kind: 'story', id: s.id, text: oneLine((s as GraphNode<BacklogData>).title), why: big.has(s.id) ? `${s.data?.estimate?.points} points: too large for one sprint, split it` : 'The source changed: re-check this story', link: `#/p/${key}/backlog?item=${encodeURIComponent(s.id)}` } });
  }

  // proposed changes to a flow, waiting for a decision
  for (const p of x.proposals) {
    out.push({ roles: rolesOf('design'), item: { kind: 'proposal', id: p.id, text: oneLine(`${p.flowTitle}: ${p.text}`), why: `A proposed change to ${p.flowId} waits for a decision`, link: `#/p/${key}/design` } });
  }
  return out;
}

export const byUrgency = (a: WaitItem, b: WaitItem) =>
  Number(!!b.urgent) - Number(!!a.urgent) || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || byNodeId(a, b);

/** The roles to offer, each with how many items wait on it now. Card roles first (their spelling wins), then question roles. */
export function homeRoles(g: Graph, candidates: Candidate[], cards: AgentCard[] = AGENT_CARDS): HomeRole[] {
  const roles: HomeRole[] = [];
  const add = (name: string, source: 'questions' | 'agent') => {
    const hit = roles.find((r) => sameRole(r.role, name));
    if (!hit) roles.push({ role: name, waiting: 0, source });
    else if (hit.source !== source) hit.source = 'both';
  };
  for (const c of cards) for (const r of cardRoles(c)) add(r, 'agent');
  for (const q of live(g.kind<QuestionData>('question'))) {
    for (const r of [q.data?.addressedTo, q.data?.readdressedTo]) if (r && r.trim()) add(r.trim(), 'questions');
  }
  for (const r of roles) r.waiting = candidates.filter((c) => c.roles.some((x) => sameRole(x, r.role))).length;
  return roles.sort((a, b) => b.waiting - a.waiting || a.role.localeCompare(b.role));
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function headlineFor(items: WaitItem[], holds: number): string {
  if (!items.length) return 'Nothing waits on you right now.';
  const urgent = items.filter((i) => i.urgent).length;
  const head = `${plural(items.length, 'thing')} ${items.length === 1 ? 'waits' : 'wait'} on you`;
  if (holds) return `${head}; ${holds} ${holds === 1 ? 'holds' : 'hold'} go-live.`;
  if (urgent) return `${head}; ${urgent} ${urgent === 1 ? 'is' : 'are'} urgent.`;
  return `${head}.`;
}

/** One line on what the agent of a stage drafted, for this role when it can say. */
function draftedLine(g: Graph, stage: StageId, role: string): string {
  const st = g.stages.find((s) => s.stage === stage);
  if (!hasRun(st)) return 'Has not run yet on this project.';
  const c = st!.counts ?? {};
  switch (stage) {
    case 'intake': return `Read ${plural(c.documents ?? 0, 'file')} into ${plural(c.sentences ?? 0, 'numbered sentence')}.`;
    case 'understand': return `Drafted ${plural(c.requirements ?? 0, 'requirement')}${c.assumptions ? `, ${c.assumptions} flagged as assumptions` : ''}.`;
    case 'quality': {
      const mine = live(g.kind<QuestionData>('question')).filter((q) => sameRole(questionRole(q), role));
      if (mine.length) {
        const open = mine.filter((q) => questionState(q) === 'open').length;
        return `Raised ${plural(mine.length, 'question')} to you; ${open} still open.`;
      }
      return `Raised ${plural(c.questions ?? 0, 'question')} and found ${plural(c.conflicts ?? 0, 'conflict')}.`;
    }
    case 'design': return `Drafted ${plural(c.capabilities ?? 0, 'capability', 'capabilities')}, ${plural(c.components ?? 0, 'component')} and ${plural(c.flows ?? 0, 'flow')}.`;
    case 'backlog': return `Drafted ${plural(c.stories ?? 0, 'story', 'stories')} worth ${plural(c.points ?? 0, 'point')}.`;
    case 'tests': return `Drafted ${plural(c.tests ?? 0, 'test case')}.`;
    case 'documents': return `Drafted ${plural(c.sections ?? 0, 'specification section')}.`;
    case 'plan': return `Placed ${plural(c.planned ?? 0, 'story', 'stories')} into sprints.`;
    case 'jira': return `Linked ${plural(c.linked ?? 0, 'item')} to Jira.`;
    case 'automation': return `Scaffolded ${plural(c.automated ?? 0, 'test')} ready to run.`;
    case 'progress': return `Matched results from ${plural(c.runs ?? 0, 'test run')}.`;
  }
}

const ACTIVITY_TEXT: Record<string, string> = { 'stage.approve': 'approved', 'stage.reopen': 'reopened', 'question.answer': 'answered', 'question.accept': 'accepted as an assumption', 'question.readdress': 're-addressed' };

/** The home page of one role. An empty role gives the chooser only. */
export function buildRoleHome(g: Graph, x: HomeExtras, role: string, candidates = waitingCandidates(g, x)): RoleHome {
  const cards = x.cards ?? AGENT_CARDS;
  role = role.trim();
  if (!role) return { role: '', coworkers: [], waiting: [], headline: 'Choose your role to see what waits on you.', recent: [] };
  const mine = candidates.filter((c) => c.roles.some((r) => sameRole(r, role)));
  const waiting = mine.map((c) => c.item).sort(byUrgency);
  const holds = mine.filter((c) => c.holdsGoLive).length;

  let own = cards.filter((c) => cardRoles(c).some((r) => sameRole(r, role)));
  if (!own.length) {
    const stages = new Set<StageId>(mine.map((c) => (c.item.kind === 'approval' ? c.item.id as StageId : KIND_STAGE[c.item.kind])));
    // a role named only in questions still has the quality gate reviewer beside it: it raised them
    if (live(g.kind<QuestionData>('question')).some((q) => sameRole(questionRole(q), role) || sameRole(q.data?.addressedTo ?? '', role))) stages.add('quality');
    own = cards.filter((c) => stages.has(c.stage));
  }
  const coworkers = own.map((c) => ({ agent: c.agentName, stage: c.stage, purpose: plainWords(c.purpose), drafted: draftedLine(g, c.stage, role) }));

  const myStages = new Set(cards.filter((c) => cardRoles(c).some((r) => sameRole(r, role))).map((c) => c.stage as string));
  const myQuestions = new Set(live(g.kind<QuestionData>('question')).filter((q) => sameRole(questionRole(q), role) || sameRole(q.data?.addressedTo ?? '', role)).map((q) => q.id));
  const recent: RoleHome['recent'] = [];
  for (const a of x.activity) {
    if (recent.length >= 5) break;
    if (!(a.action.startsWith('stage.') ? myStages.has(a.target) : myQuestions.has(a.target))) continue;
    const text = a.action.startsWith('stage.') ? `${STAGE_LABEL[a.target as StageId] ?? a.target} ${ACTIVITY_TEXT[a.action] ?? a.action} by ${a.by}` : `${a.target} ${ACTIVITY_TEXT[a.action] ?? a.action} by ${a.by}`;
    // the same thing done again (approved, reopened, approved) shows once, at its latest
    if (!recent.some((r) => r.text === text)) recent.push({ at: a.at, text });
  }
  return { role, coworkers, waiting, headline: headlineFor(waiting, holds), recent };
}

// ---------- reading from the database ----------

const hasTable = (ctx: Ctx, name: string) => { try { return !!ctx.db.prepare(`select name from sqlite_master where type='table' and name=?`).get(name); } catch { return false; } };

/** Open flow proposals that still apply: the flow is live and unchanged since the proposal was made. Read only. */
export function readOpenProposals(ctx: Ctx, g: Graph): HomeExtras['proposals'] {
  if (!hasTable(ctx, 'flow_proposals')) return [];
  const rows = ctx.db.prepare(`select id, flow_id, based_rev, body from flow_proposals where project_id = ? and status = 'open' order by created_at, id`).all(g.project.id) as { id: string; flow_id: string; based_rev: number; body: string }[];
  const out: HomeExtras['proposals'] = [];
  for (const r of rows) {
    let p: FlowProposal;
    try { p = JSON.parse(r.body) as FlowProposal; } catch { continue; }
    const flow = g.get(r.flow_id);
    if (!flow || flow.status === 'retired' || flow.updatedAt !== p.basedOn || flow.rev !== Number(r.based_rev)) continue;
    out.push({ id: r.id, flowId: r.flow_id, flowTitle: p.flowTitle ?? flow.title, text: p.text ?? '' });
  }
  return out;
}

export function readActivity(ctx: Ctx, projectId: string): HomeExtras['activity'] {
  if (!hasTable(ctx, 'audit')) return [];
  const names = displayNames(ctx.db);
  const rows = ctx.db.prepare(`select action, target, user_id, user_name, at from audit where project_id = ? and action in ('stage.approve', 'stage.reopen', 'question.answer', 'question.accept', 'question.readdress') order by at desc, rowid desc limit 400`).all(projectId) as { action: string; target: string | null; user_id: string; user_name: string; at: string }[];
  return rows.filter((r) => r.target).map((r) => ({ at: r.at, action: r.action, target: r.target!, by: names.get(r.user_id) ?? nameOf(names, r.user_name) ?? 'someone' }));
}

export function readHomeExtras(ctx: Ctx, g: Graph): HomeExtras {
  let poles: LongPoles | undefined;
  try { poles = longPoles(g); } catch { poles = undefined; }
  return { proposals: readOpenProposals(ctx, g), activity: readActivity(ctx, g.project.id), poles };
}

/** Load once, then answer the roles and the home page from the same candidates. */
export function homeData(ctx: Ctx, projectId: string): { g: Graph; x: HomeExtras; candidates: Candidate[] } {
  const g = loadGraph(ctx, projectId);
  const x = readHomeExtras(ctx, g);
  return { g, x, candidates: waitingCandidates(g, x) };
}
