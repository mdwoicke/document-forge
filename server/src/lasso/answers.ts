// The four answers a loop can ask for (shared/lasso.ts). Each is a pure read of the project: the same links, plan,
// questions and results the other screens show. Nothing is estimated here and no model is called.
import type { Ctx } from '../context.ts';
import type { ComponentData, GraphNode, QuestionData, ResultStatus, RiskData } from '../../../shared/types.ts';
import { LASSO_GROUP_CAP, LASSO_LABEL, type LassoAction, type LassoAnswer, type LassoGroup, type LassoItem } from '../../../shared/lasso.ts';
import { byNodeId, type Graph } from '../docs/graph.ts';
import { questionState, unresolvedRequirements } from '../docs/signals.ts';
import { buildHolds } from '../holds/holds.ts';
import { homeRoles, normRole, questionRole, readOpenProposals, sameRole } from '../home/home.ts';
import { listProposals } from '../pipeline/proposals.ts';
import { computePlan } from '../plan/planner.ts';
import { plural, readScope, uniq, type Picked, type Scope } from './scope.ts';

type Part = Pick<LassoAnswer, 'headline' | 'totals' | 'groups' | 'notes'>;
const group = (title: string, items: LassoItem[], note?: string): LassoGroup[] => (items.length ? [{ title, ...(note ? { note } : {}), total: items.length, items: items.slice(0, LASSO_GROUP_CAP) }] : []);
const itemOf = (g: Graph, id: string, extra: Partial<LassoItem> = {}): LassoItem[] => { const n = g.get(id); return n ? [{ id, kind: n.kind, title: n.title, ...extra }] : []; };
const asItem = (p: Picked, extra: Partial<LassoItem> = {}): LassoItem => ({ id: p.id, kind: p.kind, title: p.title, ...extra });
const theItems = (n: number) => (n === 1 ? 'the selected item' : `the ${n} selected items`);
const are = (n: number) => (n === 1 ? 'is' : 'are');
const sorted = (ids: string[]) => ids.map((id) => ({ id })).sort(byNodeId).map((x) => x.id);

// ---------- what tests cover this ----------

const STATUS: Record<ResultStatus, { word: string; tone?: LassoItem['tone'] }> = {
  passed: { word: 'Passed', tone: 'green' }, failed: { word: 'Failed', tone: 'red' }, blocked: { word: 'Blocked', tone: 'amber' }, skipped: { word: 'Skipped' }, flaky: { word: 'Flaky', tone: 'amber' },
};
/** The tests of one selected item, and whether they come only through its requirements. */
function testsOf(s: Scope, p: Picked): { ids: string[]; viaRequirement: boolean } {
  if (p.kind === 'test') return { ids: [p.id], viaRequirement: false };
  const viaReqs = uniq(p.requirements.flatMap((r) => s.req.get(r)?.tests ?? []));
  if (p.kind === 'requirement') return { ids: viaReqs, viaRequirement: false };
  const own = uniq(p.stories.flatMap((x) => s.story.get(x)?.tests ?? []));
  if (p.kind === 'backlog') return own.length ? { ids: own, viaRequirement: false } : { ids: viaReqs, viaRequirement: viaReqs.length > 0 };
  return { ids: uniq([...viaReqs, ...(p.kind === 'step' ? own : [])]), viaRequirement: true };
}
/** A won't-have is not expected to have a test. */
const outOfScope = (s: Scope, p: Picked) => p.kind === 'requirement' && !!s.req.get(p.id)?.outOfScope;

function tests(s: Scope): Part {
  const per = s.picked.map((p) => ({ p, ...testsOf(s, p) }));
  const ids = sorted(uniq(per.flatMap((x) => x.ids))).filter((id) => s.test.has(id));
  const without = per.filter((x) => !x.ids.length && !outOfScope(s, x.p));
  const wont = per.filter((x) => !x.ids.length && outOfScope(s, x.p));
  const covered = per.filter((x) => x.ids.length).length;
  const real = s.links.evidence === 'real';
  const count = new Map<string, number>();
  const items = ids.flatMap((id): LassoItem[] => {
    const t = s.test.get(id)!; const st = real && t.status ? STATUS[t.status] : undefined;
    const word = st?.word ?? (real ? 'Not run yet' : '');
    if (word) count.set(word, (count.get(word) ?? 0) + 1);
    return [{ id, kind: 'test', title: t.title, ...(word || t.uat ? { note: [word, t.uat ? (word ? 'acceptance test' : 'Acceptance test') : ''].filter(Boolean).join(', ') } : {}), ...(st?.tone ? { tone: st.tone } : {}) }];
  });
  const notes: string[] = [];
  if (ids.length && s.links.evidence === 'none') notes.push('No test has a recorded result yet, so this shows what is planned, not what has passed.');
  if (ids.length && s.links.evidence === 'reference-only') notes.push('The only recorded results are sample or reference runs. They say nothing about the real system, so they are left out.');
  const via = per.filter((x) => x.viaRequirement && x.ids.length && x.p.kind === 'backlog');
  if (via.length) notes.push(`${via.map((x) => x.p.id).join(', ')} ${via.length === 1 ? 'has' : 'have'} no test of ${via.length === 1 ? 'its' : 'their'} own. The tests shown check the requirements behind ${via.length === 1 ? 'it' : 'them'}.`);
  if (per.some((x) => x.viaRequirement && x.p.kind !== 'backlog' && x.p.kind !== 'step')) notes.push('Design items, sections and questions have no tests of their own, so they are read through the requirements they come from.');
  if (wont.length) notes.push(`${wont.map((x) => x.p.id).join(', ')} ${wont.length === 1 ? 'is' : 'are'} marked "will not have", so no test is expected.`);
  const n = s.picked.length;
  return {
    headline: !ids.length ? `No test case covers ${theItems(n)}.` : n === 1 ? `${plural(ids.length, 'test case')} ${ids.length === 1 ? 'covers' : 'cover'} the selected item.`
      : `${plural(ids.length, 'test case')} ${ids.length === 1 ? 'covers' : 'cover'} ${covered === n ? (n === 2 ? 'both selected items' : `all ${n} selected items`) : `${covered} of the ${n} selected items`}.`,
    totals: [{ label: 'Test cases', value: String(ids.length) }, ...(real ? [...count].map(([label, v]) => ({ label, value: String(v) })) : []), ...(without.length ? [{ label: 'With no test', value: String(without.length) }] : [])],
    groups: [...group('Test cases', items), ...group('No test case', without.map((x) => asItem(x.p, { tone: 'amber' })))],
    notes,
  };
}

// ---------- who owns it ----------

/** An owner field can hold a person's name. The register knows whose role that is; anyone it knows without a role stays unnamed. */
function roleOnly(g: Graph, said: string | undefined): string {
  const t = (said ?? '').trim();
  const hit = t && g.stakeholders?.().stakeholders.find((x) => x.name && x.name.toLowerCase() === t.toLowerCase());
  return hit ? hit.role ?? '' : t;
}
function owners(s: Scope): Part {
  const { g } = s;
  const roles: { role: string; items: Map<string, LassoItem & { why: string[] }> }[] = [];
  const add = (role: string, item: LassoItem | undefined, why: string) => {
    if (!role || !item) return false;
    let r = roles.find((x) => sameRole(x.role, role));
    if (!r) roles.push((r = { role, items: new Map() }));
    const had = r.items.get(item.id);
    if (had) { if (!had.why.includes(why)) had.why.push(why); } else r.items.set(item.id, { ...item, why: [why] });
    return true;
  };
  const register = g.stakeholders?.().stakeholders ?? [];
  const none: Picked[] = [];
  for (const p of s.picked) {
    let found = false;
    const say = (role: string, item: LassoItem | undefined, why: string) => { if (add(role, item, why)) found = true; };
    if (p.step?.laneType === 'people') say(p.step.lane, asItem(p), 'does this step, by the lane it is drawn in');
    const near = uniq([p.id, ...p.onStep, ...p.requirements.flatMap((r) => [...g.out(r, 'raises'), ...g.out(r, 'derives'), ...g.in(r, 'derives')].map((n) => n.id)), ...p.stories.flatMap((x) => g.out(x, 'implements').map((n) => n.id))]);
    for (const id of near) {
      const n = g.get(id); const [item] = itemOf(g, id);
      if (n?.kind === 'question' && questionState(n as GraphNode<QuestionData>) !== 'answered') say(questionRole(n as GraphNode<QuestionData>), item, 'is asked this question');
      if (n?.kind === 'component') say(roleOnly(g, (n.data as ComponentData).owner), item, 'owns this component');
      if (n?.kind === 'risk') say(roleOnly(g, (n.data as RiskData).owner), item, 'owns this risk');
    }
    const mine = new Set([p.id, ...p.requirements]);
    for (const x of register) for (const t of x.ties) if (x.role && t.id && mine.has(t.id)) say(x.role, itemOf(g, t.id)[0], 'is tied to this in the stakeholder register');
    if (!found) none.push(p);
  }
  roles.sort((a, b) => b.items.size - a.items.size || a.role.localeCompare(b.role));
  const n = s.picked.length;
  return {
    headline: roles.length ? `${plural(roles.length, 'role')} ${are(roles.length)} recorded on ${theItems(n)} or on what ${n === 1 ? 'it leads' : 'they lead'} to.` : `No owner is recorded for ${theItems(n)}.`,
    totals: [{ label: roles.length === 1 ? 'Role' : 'Roles', value: String(roles.length) }, ...(none.length ? [{ label: 'With no owner', value: String(none.length) }] : [])],
    groups: [
      ...roles.flatMap((r) => group(r.role, [...r.items.values()].map(({ why, ...i }) => ({ ...i, note: `This role ${why.join(' and ')}.` })))),
      ...group('No owner is recorded', none.map((p) => asItem(p, { tone: 'amber' }))),
    ],
    notes: ['The project records roles on open questions, components, risks, flow lanes and the stakeholder register. Requirements, stories and tests have no owner field of their own.'],
  };
}

// ---------- what is still open here ----------

function open(ctx: Ctx, projectId: string, s: Scope): Part {
  const { g } = s;
  const inReqs = new Set(s.requirements);
  const holds = buildHolds(ctx, projectId, g, computePlan(g), s.links);
  const direct = new Set([...s.picked.filter((p) => p.kind === 'question').map((p) => p.id), ...s.picked.flatMap((p) => p.onStep)]);
  const qs = holds.questions.filter((q) => q.state !== 'answered' && (direct.has(q.id) || q.requirements.some((r) => inReqs.has(r.id))));
  const qItem = (q: (typeof qs)[number]): LassoItem => ({
    id: q.id, kind: 'question', title: q.question, tone: 'amber',
    note: `${q.state === 'assumed' ? (q.assumedNoValue ? 'Accepted as an assumption with nothing stated' : 'Accepted as an assumption') : 'No answer yet'}${q.role ? `. Asked of: ${q.role}` : ''}.`,
  });
  const clash: LassoItem[] = []; const pairs = new Set<string>();
  for (const [id, u] of unresolvedRequirements(g)) if (inReqs.has(id)) for (const c of u.conflicts) {
    const pair = [id, c.other].sort().join();
    if (pairs.has(pair)) continue;
    pairs.add(pair);
    clash.push(...itemOf(g, id, { tone: 'red', note: `Conflicts with ${c.other}${c.question ? `, asked in ${c.question}` : ''}.` }));
  }
  const nodes = uniq(s.picked.map((p) => p.node ?? p.flow!));
  const stale = nodes.filter((n) => n.status === 'stale').flatMap((n) => itemOf(g, n.id, { tone: 'amber', note: n.staleReason || 'Its source changed.' }));
  const at = new Set(nodes.map((n) => n.id));
  const waiting = [
    ...listProposals(ctx, projectId, 'open').filter((x) => at.has(x.nodeId)).flatMap((x) => itemOf(g, x.nodeId, { note: 'A newer draft waits for a person to accept or dismiss it.' })),
    ...readOpenProposals(ctx, g).filter((x) => at.has(x.flowId)).flatMap((x) => itemOf(g, x.flowId, { note: 'A suggested change to this flow waits for a decision.' })),
  ];
  // only items that are meant to have tests: a question or a risk with none is not a gap
  const untested = s.picked.filter((p) => (p.kind === 'requirement' || p.kind === 'backlog') && !outOfScope(s, p) && !testsOf(s, p).ids.length);
  const held = sorted(s.stories.filter((x) => holds.byStory[x]?.length));
  const blocking = qs.filter((q) => q.blocking), other = qs.filter((q) => !q.blocking);
  const say = [
    qs.length && `${plural(qs.length, 'question')}${blocking.length ? ` (${blocking.length} blocking)` : ''}`, clash.length && plural(clash.length, 'conflict'), stale.length && plural(stale.length, 'out-of-date item'),
    waiting.length && plural(waiting.length, 'waiting proposal'), untested.length && `${plural(untested.length, 'item')} with no test`,
  ].filter((x): x is string => !!x);
  const n = s.picked.length;
  return {
    headline: say.length ? `Still open: ${say.length > 1 ? `${say.slice(0, -1).join(', ')} and ${say.at(-1)}` : say[0]}.` : `Nothing is recorded as open for ${theItems(n)}.`,
    totals: [{ label: qs.length === 1 ? 'Open question' : 'Open questions', value: String(qs.length) }, { label: 'Conflicts', value: String(clash.length) }, { label: 'With no test', value: String(untested.length) }, { label: 'Stories held', value: String(held.length) }],
    groups: [
      ...group('Blocking questions', blocking.map(qItem)), ...group('Other questions', other.map(qItem)), ...group('Conflicts not settled', clash), ...group('Out of date', stale), ...group('Waiting proposals', waiting),
      ...group('No test case', untested.map((p) => asItem(p, { tone: 'amber' }))),
      ...group('Stories held up', held.flatMap((id) => itemOf(g, id, { note: `Held by ${holds.byStory[id].join(', ')}.` }))),
    ],
    notes: ['An assumption counts as open until a person confirms it. A story is held when a blocking question behind it is open or only assumed.'],
  };
}

// ---------- estimate it ----------

function estimate(s: Scope): Part {
  const plan = computePlan(s.g);
  const ids = sorted(s.stories);
  const pts = (id: string) => s.story.get(id)?.points;
  const sum = (xs: string[]) => xs.reduce((a, id) => a + (pts(id) ?? 0), 0);
  const say = (id: string, note = ''): LassoItem[] => itemOf(s.g, id, { note: `${pts(id) === undefined ? 'No estimate' : plural(pts(id)!, 'point')}${note}`, ...(pts(id) === undefined ? { tone: 'amber' as const } : {}) });
  const mine = new Set(ids);
  const sprints = plan.sprints.map((x) => ({ x, ids: x.stories.map((y) => y.id).filter((id) => mine.has(id)) })).filter((x) => x.ids.length);
  const after = plan.afterGoLive.filter((x) => mine.has(x.id)).map((x) => x.id);
  const set = new Set([...sprints.flatMap((x) => x.ids), ...after]);
  const rest = ids.filter((id) => !set.has(id));
  const bare = ids.filter((id) => pts(id) === undefined);
  const noStory = s.picked.filter((p) => !p.stories.length);
  const chosen = new Set(s.requirements);
  const wide = s.picked.every((p) => p.kind === 'backlog') ? [] : ids.filter((id) => s.story.get(id)!.requirements.some((r) => !chosen.has(r)));
  const notes = ['These are the points already on the stories and the sprints of the current plan. Nothing new is estimated here.'];
  if (bare.length) notes.push(`${plural(bare.length, 'story has', 'stories have')} no estimate and ${bare.length === 1 ? 'counts' : 'count'} as 0, so the real total is higher.`);
  if (wide.length) notes.push(`${plural(wide.length, 'story', 'stories')} (${wide.slice(0, 6).join(', ')}${wide.length > 6 ? ` and ${wide.length - 6} more` : ''}) also ${wide.length === 1 ? 'delivers' : 'deliver'} requirements you did not select. A story is always counted whole.`);
  const n = s.picked.length;
  return {
    headline: !ids.length ? `No story delivers ${theItems(n)}, so the plan has no points for ${n === 1 ? 'it' : 'them'}.`
      : `The plan has ${plural(sum(ids), 'point')} for this, across ${plural(ids.length, 'story', 'stories')}${sprints.length ? ` in ${sprints.length === 1 ? `sprint ${sprints[0].x.number}` : `sprints ${sprints.slice(0, -1).map((x) => x.x.number).join(', ')} and ${sprints.at(-1)!.x.number}`}` : ''}.`,
    totals: [{ label: 'Points', value: String(sum(ids)) }, { label: ids.length === 1 ? 'Story' : 'Stories', value: String(ids.length) }, ...(bare.length ? [{ label: 'With no estimate', value: String(bare.length) }] : [])],
    groups: [
      ...sprints.flatMap(({ x, ids: here }) => group(`Sprint ${x.number}: ${plural(sum(here), 'point')}`, here.flatMap((id) => say(id)), `${x.start} to ${x.end}`)),
      ...group('After go-live', after.flatMap((id) => say(id))), ...group('Not placed in a sprint', rest.flatMap((id) => say(id))),
      ...group('No story yet', noStory.map((p) => asItem(p, { tone: 'amber' }))),
    ],
    notes,
  };
}

// ---------- all four ----------

export function answerLasso(ctx: Ctx, projectId: string, action: LassoAction, ids: string[], at = new Date().toISOString()): LassoAnswer {
  const s = readScope(ctx, projectId, ids);
  const gone = s.missing.length ? [`${s.missing.join(', ')} ${are(s.missing.length)} no longer in this project, so ${s.missing.length === 1 ? 'it is' : 'they are'} left out.`] : [];
  const part: Part = !s.picked.length ? { headline: 'None of the selected items is in this project any more.', totals: [], groups: [], notes: [] }
    : action === 'tests' ? tests(s) : action === 'owners' ? owners(s) : action === 'open' ? open(ctx, projectId, s) : estimate(s);
  return { action, title: LASSO_LABEL[action], ...part, notes: [...part.notes, ...(s.picked.length ? s.notes : []), ...gone], ids, at };
}

/** The roles a pin can be for: those questions are asked of, those the stage agents support, and those in the stakeholder register. */
export function lassoRoles(g: Graph): string[] {
  const out = homeRoles(g, []).map((r) => r.role);
  for (const x of g.stakeholders?.().stakeholders ?? []) if (x.role && normRole(x.role) && !out.some((r) => sameRole(r, x.role!))) out.push(x.role);
  return out.sort((a, b) => a.localeCompare(b));
}
