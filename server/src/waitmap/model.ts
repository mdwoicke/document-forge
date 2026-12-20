// The whole map of who waits on whom, worked out from the project as it is now, with what people decided laid over it and
// the saved baseline compared. A pure read. Every schedule figure is the planner's own: sprints, slack and go-live from
// dependencyView(), question holds from buildHolds(), the latest safe dates from the long poles.
import type { Ctx } from '../context.ts';
import type { ComponentData } from '../../../shared/types.ts';
import type { AlertSummary, BaselineSnapshot, GroupLink, LinkEvidence, MapGroup, MapItem, MapLink, SlipKind, WaitMap } from '../../../shared/waitmap.ts';
import { byNodeId, loadGraph } from '../docs/graph.ts';
import { componentModel, systemOf, systemRank, UNASSIGNED_SYSTEM } from '../docs/renderers/component-inventory.ts';
import { localToday } from '../gates/dates.ts';
import { buildHolds } from '../holds/holds.ts';
import { statusRows } from '../objectives/store.ts';
import { dependencyView } from '../plan/dependencies.ts';
import { longPoles } from '../plan/longpoles.ts';
import { computePlan } from '../plan/planner.ts';
import { buildLinks } from '../tracelinks/links.ts';
import { listBaselines, newestBaseline } from './baseline.ts';
import { day } from './message.ts';
import { maskDeep, nameGuard, partyOf, plain, shortHash, type NameGuard, type Party } from './parties.ts';
import { buildSeed, listed, type Loaded, type RawDelivery, type RawLink } from './seed.ts';
import { findSlips, withAcks, type PoleFacts, type SlipInput } from './slips.ts';
import { ackRows, dueRows, linkRows, type LinkRow } from './store.ts';

export const FIRST_VISIT = 'No baseline has been saved, so there is nothing to compare with yet. Save the plan as it stands; from then on this page shows what has moved since.';
export const ACK_RULE = 'An acknowledgement stands while the item stays where it was acknowledged and the same work waits on it. It opens again when it moves to another sprint or date, or when more work starts to wait on it.';
const PARTLY_READ = 'Part of the saved baseline could not be read, so nothing is said about that part. Save a new baseline to compare everything again.';
export const RECHECK = 'The text behind this changed after it was decided. Check it again.';

/** Load everything heavy once. */
export function load(ctx: Ctx, projectId: string): Loaded {
  const g = loadGraph(ctx, projectId);
  const plan = computePlan(g);
  const links = buildLinks(ctx, projectId, g);
  return { g, plan, links, view: dependencyView(g, plan), holds: buildHolds(ctx, projectId, g, plan, links) };
}

export const evidenceHash = (e: LinkEvidence[]) => shortHash(e.map((x) => `${x.kind}|${x.ref ?? ''}|${x.text}`).sort().join('\n'));

/** The map before names are masked, with what the routes need to check and store a decision. */
export interface State {
  loaded: Loaded;
  items: MapItem[]; links: MapLink[];
  /** Links that are told on another link of the same two stories (`also`), so not on the map themselves. */
  folded: MapLink[];
  /** Link id -> hash of the evidence as it is now. */
  hashes: Map<string, string>;
  snapshot: BaselineSnapshot;
  groupTitles: Map<string, { kind: MapGroup['kind']; title: string }>;
  slipInput: SlipInput;
  jira: WaitMap['jira'];
  notes: string[];
  guard: NameGuard;
}

/**
 * One link for each two stories, so nothing counts twice. The backlog's own link comes first (the plan reads it), then a
 * person's, then a confirmed suggestion. Other counted links are told on it, and a suggestion says nothing new. What is
 * stored does not change: when the backlog loses its link, the other one counts again. Dismissed ones stay as they are.
 */
function onePerPair(every: MapLink[], isStory: (id: string) => boolean): { links: MapLink[]; folded: MapLink[] } {
  const rank = (l: MapLink) => (l.rule === 'depends-on' ? 0 : l.rule === 'person' ? 1 : 2);
  const first = new Map<string, MapLink>();
  const pair = (l: MapLink) => `${l.waiting}>${l.on}`;
  for (const l of every) {
    if (l.state !== 'counted' || !isStory(l.on)) continue;
    const had = first.get(pair(l));
    if (!had || rank(l) < rank(had)) first.set(pair(l), l);
  }
  const folded = every.filter((l) => l.state !== 'dismissed' && first.has(pair(l)) && first.get(pair(l)) !== l);
  const out = new Set(folded);
  const told = new Map<string, MapLink[]>();
  for (const l of folded) if (l.state === 'counted') (told.get(pair(l)) ?? told.set(pair(l), []).get(pair(l))!).push(l);
  const links = every.filter((l) => !out.has(l)).map((l): MapLink => {
    const more = first.get(pair(l)) === l ? told.get(pair(l)) : undefined;
    return more ? {
      ...l, evidence: [...l.evidence, ...more.flatMap((x) => x.evidence)],
      also: more.map((x) => ({ id: x.id, rule: x.rule, ...(x.decided ? { decided: x.decided } : {}), ...(x.reason ? { reason: x.reason } : {}) })),
    } : l;
  });
  return { links, folded };
}

export function buildState(ctx: Ctx, projectId: string, loaded: Loaded = load(ctx, projectId)): State {
  const { g, plan, view, links: trace, holds } = loaded;
  const pid = g.project.id;
  const rows = linkRows(ctx.db, pid);
  const seed = buildSeed(ctx, loaded, new Set(rows.filter((r) => r.origin === 'rules' && r.state === 'confirmed').map((r) => r.linkId)));
  const notes = [...seed.notes];
  const storyOf = new Map(view.stories.map((s) => [s.id, s]));

  // ---------- links: what the project gives, with people's decisions, then what people added ----------
  const decided = new Map(rows.filter((r) => r.origin === 'rules').map((r) => [r.linkId, r]));
  const hashes = new Map<string, string>();
  const planned = (l: { waiting: string; on: string }): MapLink['planned'] => {
    const a = storyOf.get(l.waiting); const b = storyOf.get(l.on);
    if (!a || !b) return undefined;
    if (a.sprint === null || b.sprint === null) return 'not-in-a-sprint';
    return b.sprint < a.sprint ? 'in-order' : b.sprint === a.sprint ? 'same-sprint' : 'before';
  };
  const finish = (l: RawLink, state: MapLink['state'], more: Partial<MapLink> = {}): MapLink => {
    const p = planned(l);
    return { ...l, state, inPlan: l.rule === 'depends-on' && state === 'counted', ...(p ? { planned: p } : {}), ...more };
  };
  const every: MapLink[] = seed.links.map((l) => {
    const hash = evidenceHash(l.evidence);
    hashes.set(l.id, hash);
    if (l.basis !== 'suggested') return finish(l, 'counted');
    const d = decided.get(l.id);
    if (!d) return finish(l, 'suggested');
    const more: Partial<MapLink> = { decided: { role: d.role, at: d.at, action: d.state === 'confirmed' ? 'confirm' : 'dismiss' }, ...(d.reason ? { reason: d.reason } : {}) };
    if (d.evidenceHash !== hash) return finish(l, 'suggested', { ...more, recheck: RECHECK });
    return finish(l, d.state === 'confirmed' ? 'counted' : 'dismissed', more);
  });
  const seen = new Set(every.map((l) => l.id));
  const pairs = new Set(every.filter((l) => l.state === 'counted').map((l) => `${l.waiting}>${l.on}`));
  const lost = [...decided.values()].filter((d) => !seen.has(d.linkId) && d.state === 'confirmed' && !pairs.has(`${d.waiting}>${d.onId}`));
  if (lost.length) notes.push(`${lost.length} confirmed ${lost.length === 1 ? 'link rests' : 'links rest'} on text or items the project no longer has, or would now make a circle, so ${lost.length === 1 ? 'it is' : 'they are'} not shown or counted.`);

  const dateChangedAt: Record<string, string> = {};
  const parties: Map<string, Party & { own?: boolean }> = new Map(seed.parties);
  const deliveries = new Map<string, RawDelivery>(seed.deliveries);
  const orphans: LinkRow[] = [];
  for (const r of rows.filter((x) => x.origin === 'person')) {
    if (!storyOf.has(r.waiting) || (r.onKind === 'story' && !storyOf.has(r.onId))) { orphans.push(r); continue; }
    if (r.onKind === 'party' && !parties.has(r.onId)) parties.set(r.onId, { ...partyOf(g, r.onLabel), id: r.onId });
    if (r.onKind === 'delivery') {
      if (r.dateAt && r.dateAt > (dateChangedAt[r.onId] ?? '')) dateChangedAt[r.onId] = r.dateAt;
      const party: Party | undefined = r.onParty ? partyOf(g, r.onParty) : undefined;
      deliveries.set(r.onId, { id: r.onId, label: r.onLabel ?? 'Delivery', date: r.onDate ?? '', dateText: r.onDate ? day(r.onDate) : '', ...(party ? { party } : {}), parts: [r.onId], origin: 'person' });
    }
    const evidence: LinkEvidence[] = [{ kind: 'person', text: r.reason ?? '' }];
    if (r.dateReason && r.dateWas && r.onDate) evidence.push({ kind: 'person', text: `The date was changed from ${day(r.dateWas)} to ${day(r.onDate)}${r.dateAt ? ` on ${day(localToday(new Date(r.dateAt)))}` : ''}: ${r.dateReason}` });
    every.push(finish({ id: r.linkId, waiting: r.waiting, on: r.onId, rule: 'person', basis: 'person', evidence }, 'counted', { decided: { role: r.role, at: r.at, action: 'add' }, ...(r.reason ? { reason: r.reason } : {}) }));
  }
  if (orphans.length) notes.push(`${orphans.length} ${orphans.length === 1 ? 'link a person added is' : 'links people added are'} not shown, because a story in ${orphans.length === 1 ? 'it' : 'them'} is no longer in the backlog.`);

  const { links, folded } = onePerPair(every, (id) => storyOf.has(id));

  // ---------- items ----------
  const upstream = new Set(links.filter((l) => l.state === 'counted').map((l) => l.on));
  const used = new Set(links.map((l) => l.on));
  const model = componentModel(g, plan);
  const jiraKey = new Map(trace.stories.filter((s) => s.jiraKey).map((s) => [s.id, s.jiraKey!]));
  const groupTitles: State['groupTitles'] = new Map();
  const group = (id: string, kind: MapGroup['kind'], title: string) => { if (!groupTitles.has(id)) groupTitles.set(id, { kind, title }); return id; };
  const epicTitle = new Map(view.epics.map((e) => [e.id, e.title]));
  const items: MapItem[] = view.stories.map((s) => {
    const systems = [...new Set(g.out<ComponentData>(s.id, 'implements').filter((c) => c.kind === 'component').map((c) => systemOf(g, c.data?.system)))]
      .filter((x) => x !== UNASSIGNED_SYSTEM).sort((a, b) => systemRank(model, a) - systemRank(model, b) || a.localeCompare(b));
    const slack = view.analysis.slack[s.id];
    return {
      id: s.id, kind: 'story', title: s.title, sprint: s.sprint, lane: s.lane, points: s.points, upstream: upstream.has(s.id), ...(systems.length ? { systems } : {}),
      ...(s.sprint !== null && slack !== undefined ? { slack } : {}), ...(jiraKey.has(s.id) ? { jiraKey: jiraKey.get(s.id)! } : {}),
      group: {
        epic: s.epic ? group(`epic:${s.epic}`, 'stories', epicTitle.get(s.epic) ?? s.epic) : group('epic:none', 'stories', 'No epic'),
        system: systems.length ? group(`system:${plain(systems[0]).replace(/ /g, '-')}`, 'stories', systems[0]) : group('system:none', 'stories', 'No system named'),
      },
    };
  });
  const both = (id: string) => ({ epic: id, system: id });
  const partyGroup = (p: Party) => both(group(`group:${p.id}`, 'party', p.name));
  for (const p of [...parties.values()].filter((x) => used.has(x.id)).sort((a, b) => a.name.localeCompare(b.name))) {
    items.push({ id: p.id, kind: 'party', title: p.name, partyKind: p.kind, ...(p.own ? { ownSystem: true as const } : {}), upstream: upstream.has(p.id), group: partyGroup(p) });
  }
  for (const d of [...deliveries.values()].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))) {
    items.push({
      id: d.id, kind: 'delivery', title: d.label, date: d.date, dateText: d.dateText, origin: d.origin, upstream: upstream.has(d.id), ...(d.party ? { party: d.party.name } : {}),
      group: d.party ? partyGroup(d.party) : both(group('group:deliveries', 'deliveries', 'Deliveries with no party named')),
    });
  }
  for (const q of holds.questions.filter((x) => x.holds.length)) {
    items.push({ id: q.id, kind: 'question', title: q.question, questionState: q.state === 'assumed' ? 'assumed' : 'open', role: q.role, upstream: upstream.has(q.id), group: both(group('group:questions', 'questions', 'Open questions')) });
  }

  // ---------- Jira, as read last ----------
  const due = dueRows(ctx.db, pid).filter((r) => jiraKey.get(r.nodeId) === r.jiraKey);
  const status = statusRows(ctx.db, pid).filter((r) => jiraKey.get(r.nodeId) === r.jiraKey);
  const readAt = due.map((r) => r.readAt).sort().pop();

  // ---------- the plan as it is now, in the shape a baseline stores ----------
  const sprints = view.sprints.slice(0, view.sprintCount).map((s) => ({ number: s.number, start: s.start, end: s.end }));
  const holding = new Set(Object.values(holds.byStory).flat());
  const snapshot: BaselineSnapshot = {
    plan: {
      goLive: view.goLiveBySprint[view.analysis.lastSprint || view.sprintCount] ?? '', lastSprint: view.analysis.lastSprint,
      sprintStartDate: plan.settings.sprintStartDate, sprintLengthDays: plan.settings.sprintLengthDays, sprints,
    },
    stories: Object.fromEntries(view.stories.map((s) => [s.id, { sprint: s.sprint, lane: s.lane, born: g.get(s.id)!.createdAt }])),
    deliveries: Object.fromEntries([...deliveries.values()].map((d) => [d.id, { label: d.label, date: d.date, ...(d.party ? { party: d.party.name } : {}), parts: d.parts }])),
    holds: holds.byStory,
    questions: Object.fromEntries(holds.questions.filter((q) => holding.has(q.id)).map((q) => [q.id, { born: q.createdAt, hash: shortHash(plain(q.question)) }])),
    jira: { ...(readAt ? { readAt } : {}), due: Object.fromEntries(due.filter((r) => r.due).map((r) => [r.nodeId, r.due!])) },
    links: links.filter((l) => l.state === 'counted').map((l) => l.id),
  };

  // ---------- the long poles, as they are ----------
  const poles: Record<string, PoleFacts> = {};
  for (const q of holds.questions) if (q.pole) poles[q.id] = { latestSafe: q.pole.latestSafe, sentence: q.pole.sentence };
  // buildHolds() gives the question poles only, so the delivery poles are asked for, and only when there are any
  if (seed.deliveries.size) for (const p of longPoles(g, plan).poles) {
    const d = p.kind === 'delivery' ? [...seed.deliveries.values()].find((x) => x.label === p.text && x.date === p.plannedDate) : undefined;
    if (d) poles[d.id] = { latestSafe: p.latestSafe, sentence: p.sentence };
  }

  if (view.unplacedCycles.length) notes.push(`Some stories wait on each other in a circle, so the plan cannot place them and they have no slack: ${view.unplacedCycles.map((c) => listed(c)).join('; ')}. Remove one of the links on the Backlog screen.`);
  if (view.stories.length && !links.some((l) => l.state === 'counted')) notes.push('Nothing on this map waits on anything yet.');

  const nameOf = (id: string) => groupTitles.get(id)?.title ?? '';
  return {
    loaded, items, links, folded, hashes, snapshot, groupTitles, notes, guard: nameGuard(g, ctx.db),
    jira: { linked: jiraKey.size, ...(readAt ? { readAt } : {}), ...(!jiraKey.size ? { message: 'No story has a Jira issue yet, so there is nothing to read from Jira.' } : !readAt ? { message: 'Due dates have not been read from Jira yet.' } : {}) },
    slipInput: {
      projectKey: g.project.key, items, links, current: snapshot, poles, dateChangedAt,
      groups: Object.fromEntries(items.filter((i) => i.kind === 'story').map((i) => [i.id, [...(i.group.epic === 'epic:none' ? [] : [nameOf(i.group.epic)]), ...(i.systems ?? [])]])),
      status: Object.fromEntries(status.map((r) => [r.nodeId, { ...(r.category ? { category: r.category } : {}), ...(r.statusName ? { name: r.statusName } : {}), readAt: r.readAt }])),
    },
  };
}

/** Alerts with their acknowledgements, and everything else that moved. Nothing without a baseline. */
function compare(ctx: Ctx, st: State, now: Date) {
  const pid = st.loaded.g.project.id;
  const base = newestBaseline(ctx.db, pid);
  const slips = findSlips(st.slipInput, base?.snapshot ? { info: base.info, snapshot: base.snapshot, unread: base.unread } : undefined, now);
  return { base, slips, alerts: base ? withAcks(slips.alerts, ackRows(ctx.db, pid), base.info.savedAt) : [] };
}

export function buildWaitMap(ctx: Ctx, projectId: string, now: Date, st: State = buildState(ctx, projectId)): WaitMap {
  const { g, view } = st.loaded;
  const { base, slips, alerts } = compare(ctx, st, now);
  const items = st.items.map((i) => (slips.moved.has(i.id) ? { ...i, moved: slips.moved.get(i.id)! } : i));
  const byId = new Map(items.map((i) => [i.id, i]));
  const counted = st.links.filter((l) => l.state === 'counted');

  const open = alerts.filter((a) => !a.ack);
  const kindRank = { stories: 0, party: 1, deliveries: 2, questions: 3 };
  const rank = (id: string) => kindRank[st.groupTitles.get(id)!.kind] * 2 + (id.endsWith(':none') ? 1 : 0);
  const groups: MapGroup[] = []; const groupLinks: GroupLink[] = [];
  for (const lens of ['epic', 'system'] as const) {
    const size = new Map<string, number>(); const hot = new Map<string, number>(); const between = new Map<string, GroupLink>();
    for (const i of items) size.set(i.group[lens], (size.get(i.group[lens]) ?? 0) + 1);
    for (const a of open) { const id = byId.get(a.itemId)?.group[lens]; if (id) hot.set(id, (hot.get(id) ?? 0) + 1); }
    for (const l of counted) {
      const waiting = byId.get(l.waiting)!.group[lens]; const on = byId.get(l.on)!.group[lens];
      if (waiting === on) continue;
      const k = `${waiting}>${on}`;
      (between.get(k) ?? between.set(k, { lens, waiting, on, links: 0 }).get(k)!).links++;
    }
    groups.push(...[...size].map(([id, n]): MapGroup => ({ id, lens, ...st.groupTitles.get(id)!, items: n, alerts: hot.get(id) ?? 0 }))
      .sort((a, b) => rank(a.id) - rank(b.id) || (a.kind === 'stories' && lens === 'epic' ? byNodeId(a, b) : a.title.localeCompare(b.title))));
    groupLinks.push(...between.values());
  }

  const n = (kind: MapItem['kind']) => items.filter((i) => i.kind === kind).length;
  const inState = (s: MapLink['state']) => st.links.filter((l) => l.state === s).length;
  const notes = [...st.notes];
  if (!base) notes.unshift(FIRST_VISIT);
  else if (!base.snapshot) notes.unshift('The saved baseline cannot be read, so nothing is compared. Save a new one.');
  else notes.push(...(base.unread?.size ? [PARTLY_READ] : []), ACK_RULE);
  return maskDeep<WaitMap>({
    projectKey: g.project.key, generatedAt: now.toISOString(), today: localToday(now),
    ...(view.sprintCount ? { plan: { goLive: st.snapshot.plan.goLive, lastSprint: st.snapshot.plan.lastSprint, sprints: st.snapshot.plan.sprints } } : {}),
    items, links: st.links, groups, groupLinks,
    totals: { stories: n('story'), parties: n('party'), deliveries: n('delivery'), questions: n('question'), counted: counted.length, suggested: inState('suggested'), dismissed: inState('dismissed'), upstream: items.filter((i) => i.upstream).length },
    ...(base ? { baseline: base.info } : {}), baselines: listBaselines(ctx.db, g.project.id),
    alerts, quiet: slips.quiet, otherChanges: slips.otherChanges, jira: st.jira, notes,
  }, st.guard);
}

/** The small answer behind the badge, the tab count and the line on Role home: the same alerts as the map. */
export function summaryOf(m: WaitMap): AlertSummary {
  const open = m.alerts.filter((a) => !a.ack);
  const kinds: Partial<Record<SlipKind, number>> = {};
  for (const a of open) kinds[a.kind] = (kinds[a.kind] ?? 0) + 1;
  return { ...(m.baseline ? { baseline: m.baseline } : {}), open: open.length, acknowledged: m.alerts.length - open.length, kinds };
}
export const NOTHING_COMPARED = (): AlertSummary => ({ open: 0, acknowledged: 0, kinds: {} });
