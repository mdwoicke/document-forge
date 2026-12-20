// What has slipped since the plan a person saved, and who waits on it. Pure: everything is given, the date included.
// Alerts are only about items something waits on through a counted link. What each kind means is in one place here:
//
//   story-later              its sprint now ends after its sprint in the baseline did (or it left the sprints), AND it
//                            matters to a waiter: a waiter moved later too, a waiter is now planned in the same sprint
//                            or earlier, or no slack is left
//   delivery-later           a later date than in the baseline
//   jira-due-later           a later due date in Jira than in the baseline, both known
//   jira-due-after-sprint    due in Jira after the planned sprint ends (against the plan)
//   jira-not-done            the planned sprint has ended and Jira did not say Done at the last read (against the plan)
//   question-hold-new        a blocking question now holds a story others wait on, and did not in the baseline
//   question-past-safe-date  the long pole's latest safe answer date has passed, or there is none (against the plan)
//   calendar-changed         the sprint start date or length changed: one alert for the plan
//
// Later and earlier go by the last day of the sprint, each from its own calendar, never by the sprint number alone: after
// a calendar change a higher number can end earlier.
//
// A story Jira already shows as done raises none of the three Jira kinds: nobody waits on it any more.
import type { BaselineInfo, BaselineSnapshot, MapItem, MapLink, SlipAlert, SlipKind, WaitMap } from '../../../shared/waitmap.ts';
import { byNodeId } from '../docs/graph.ts';
import { localToday } from '../gates/dates.ts';
import { alertMessage, day } from './message.ts';
import { shortHash } from './parties.ts';
import { listed } from './seed.ts';

export interface PoleFacts { latestSafe: { bySprint: number; date: string }; sentence: string }
export interface SlipInput {
  projectKey: string;
  items: MapItem[]; links: MapLink[];
  /** The plan as it is now, in the same shape as the baseline. */
  current: BaselineSnapshot;
  /** Story id -> the names of its epic and systems. */
  groups: Record<string, string[]>;
  /** Long poles by item id (questions and dated deliveries), unchanged. */
  poles: Record<string, PoleFacts>;
  /** Story id -> what Jira said at the last read. */
  status: Record<string, { category?: string; name?: string; readAt: string }>;
  /** Deliveries a person added: when their date was last changed. */
  dateChangedAt?: Record<string, string>;
}
export interface Slips {
  alerts: SlipAlert[];
  quiet: WaitMap['quiet'];
  otherChanges: WaitMap['otherChanges'];
  moved: Map<string, NonNullable<MapItem['moved']>>;
}
/** `unread`: what could not be read ("stories:STO-001", "holds"), so nothing is said about it. */
export interface Baseline { info: BaselineInfo; snapshot: BaselineSnapshot; unread?: Set<string> }

type Place = BaselineSnapshot['stories'][string];
type Plan = BaselineSnapshot['plan'];
export const KIND_ORDER: SlipKind[] = ['calendar-changed', 'delivery-later', 'story-later', 'question-hold-new', 'question-past-safe-date', 'jira-due-later', 'jira-due-after-sprint', 'jira-not-done'];

const inOrder = (ids: Iterable<string>) => [...new Set(ids)].sort((a, b) => byNodeId({ id: a }, { id: b }));
const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const LANE = { sprint: 'in a sprint', 'after-go-live': 'after go-live', 'not-placed': 'not placed in a sprint' };
const short = (p: Place) => (p.sprint !== null ? `sprint ${p.sprint}` : LANE[p.lane]);
const endOf = (plan: Plan, sprint: number | null) => plan.sprints.find((s) => s.number === sprint)?.end;
function place(p: Place, plan: Plan): string {
  const end = endOf(plan, p.sprint);
  return p.sprint === null ? LANE[p.lane] : `sprint ${p.sprint}${end ? ` (ends ${day(end)})` : ''}`;
}
type Move = 'none' | 'later' | 'earlier' | 'changed';
/**
 * Later: the sprint ends after the one in the baseline did, or the story left the sprints. The same last day is no move,
 * whatever the number. With no dates to compare (an old baseline) the numbers decide. 'changed' has no direction: into a
 * sprint from none, or from one place without a sprint to another.
 */
function moveOf(was: Place, now: Place, planWas: Plan, planIs: Plan): Move {
  if (was.sprint === null) return now.sprint !== null || now.lane !== was.lane ? 'changed' : 'none';
  if (now.sprint === null) return 'later';
  const a = endOf(planWas, was.sprint); const b = endOf(planIs, now.sprint);
  const d = a && b ? b.localeCompare(a) : now.sprint - was.sprint;
  return d > 0 ? 'later' : d < 0 ? 'earlier' : 'none';
}
/** The same story: an id a regeneration gave to another item has another creation date. */
const same = (a?: { born?: string }, b?: { born?: string }) => !!a && !!b && (!a.born || !b.born || a.born === b.born);
/** "19 Dec 2026 at 14:02", in the time of the computer the app runs on. */
export const atTime = (iso: string) => { const d = new Date(iso); return `${day(localToday(d))} at ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const calendarText = (p: Plan) => `sprints of ${n(p.sprintLengthDays, 'working day')} from ${p.sprintStartDate ? day(p.sprintStartDate) : 'an unknown date'}`;

/**
 * Deliveries matched by what they are made of, not by date. Each part keeps its dates as a set: the ones found on both
 * sides have not moved, and the rest are paired in date order.
 */
function matchDeliveries(was: BaselineSnapshot['deliveries'], now: BaselineSnapshot['deliveries']) {
  const index = (list: BaselineSnapshot['deliveries']) => {
    const m = new Map<string, { id: string; date: string }[]>();
    for (const [id, d] of Object.entries(list)) for (const p of d.parts?.length ? d.parts : [id]) (m.get(p) ?? m.set(p, []).get(p)!).push({ id, date: d.date });
    for (const l of m.values()) l.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    return m;
  };
  const a = index(was); const b = index(now);
  const found = new Map<string, string[]>(); const kept = new Set<string>();
  for (const [part, after] of b) {
    const before = [...(a.get(part) ?? [])];
    const left = after.filter((x) => {
      const i = before.findIndex((y) => y.date === x.date);
      if (i < 0) return true;
      kept.add(before[i].id); before.splice(i, 1);
      (found.get(x.id) ?? found.set(x.id, []).get(x.id)!).push(x.date);
      return false;
    });
    left.forEach((x, i) => { const y = before[i]; if (y) { kept.add(y.id); (found.get(x.id) ?? found.set(x.id, []).get(x.id)!).push(y.date); } });
  }
  return { found, gone: Object.keys(was).filter((id) => !kept.has(id)) };
}

export function findSlips(map: SlipInput, baseline: Baseline | undefined, now: Date): Slips {
  const out: Slips = { alerts: [], quiet: [], otherChanges: [], moved: new Map() };
  if (!baseline) return out;
  const today = localToday(now);
  const was = baseline.snapshot; const is = map.current;
  const items = new Map(map.items.map((i) => [i.id, i]));
  const counted = map.links.filter((l) => l.state === 'counted');
  const waitersOf = new Map<string, MapLink[]>();
  for (const l of counted) (waitersOf.get(l.on) ?? waitersOf.set(l.on, []).get(l.on)!).push(l);
  const placeWas = (id: string): Place | undefined => (same(was.stories[id], is.stories[id]) ? was.stories[id] : undefined);

  const waitingRows = (ids: Iterable<string>): SlipAlert['waiting'] => [...new Set(ids)].map((id) => {
    const i = items.get(id); const before = placeWas(id); const p = is.stories[id];
    return { id, title: i?.title ?? id, kind: i?.kind ?? 'story', ...(before ? { sprintThen: before.sprint } : {}), ...(p ? { sprintNow: p.sprint } : {}), groups: map.groups[id] ?? [] };
  });
  const bySprint = (ids: string[]) => inOrder(ids).sort((a, b) => (is.stories[a]?.sprint ?? 1e6) - (is.stories[b]?.sprint ?? 1e6));
  const waiters = (id: string) => bySprint((waitersOf.get(id) ?? []).map((l) => l.waiting));
  const firstSprint = (ids: string[]) => ids.map((id) => is.stories[id]?.sprint).filter((x): x is number => typeof x === 'number').sort((a, b) => a - b)[0];
  const stillStart = (ids: string[]) => { const s = firstSprint(ids); return s === undefined ? 'check what it means for them' : `check whether they can still start in sprint ${s}`; };

  const goLive = (extra = ''): SlipAlert['goLive'] => {
    const a = was.plan.goLive; const b = is.plan.goLive;
    const line = !b ? 'The plan has no go-live date.' : !a ? `The plan's go-live is ${day(b)}. The saved plan had no go-live date.`
      : a === b ? `The plan's go-live has not moved: ${day(b)}.` : `The plan's go-live moved from ${day(a)} to ${day(b)}, ${b > a ? 'later' : 'earlier'}.`;
    return { then: a, now: b, moved: a !== b, line: extra ? `${line} ${extra}` : line };
  };
  const slackText = (id: string) => {
    const s = items.get(id)?.slack;
    return s === undefined ? `${id} is not in a sprint, so it has no slack figure.` : s === 0 ? `${id} has no slack left: one more sprint moves go-live.` : `${id} has ${n(s, 'sprint')} of slack left.`;
  };
  const moved = (id: string): Move => { const a = placeWas(id); const b = is.stories[id]; return a && b ? moveOf(a, b, was.plan, is.plan) : 'none'; };
  // one number can stand for two dates once the calendar changed, so the dates are said with it then
  const shifted = was.plan.sprints.some((s) => { const e = endOf(is.plan, s.number); return !!e && e !== s.end; });
  const unread = (part: string, id: string) => !!baseline.unread && (baseline.unread.has(part) || baseline.unread.has(`${part}:${id}`));
  const push = (kind: SlipKind, itemId: string, raw: string[], a: Pick<SlipAlert, 'title' | 'what' | 'from' | 'to' | 'against' | 'waiting' | 'goLive' | 'next'>) => {
    const row = {
      key: `${kind}:${itemId}`,
      // an acknowledgement belongs to one saved plan and to the work that waited then: the same move after a new
      // baseline, or with another story waiting, is a new alert
      fingerprint: shortHash([kind, itemId, ...raw, a.against === 'baseline' ? baseline.info.id : '', inOrder(a.waiting.map((w) => w.id)).join(',')].join('\n')),
      kind, itemId, ...a,
    };
    out.alerts.push({ ...row, message: alertMessage(row, map.projectKey, baseline.info.savedAt) });
  };
  const other = (text: string) => out.otherChanges.push({ text });

  // ---------- the sprint calendar ----------
  if (was.plan.sprintStartDate && was.plan.sprintLengthDays && is.plan.sprintStartDate && (was.plan.sprintStartDate !== is.plan.sprintStartDate || was.plan.sprintLengthDays !== is.plan.sprintLengthDays)) {
    const from = calendarText(was.plan); const to = calendarText(is.plan);
    const inSprints = map.items.filter((i) => i.kind === 'story' && i.upstream && placeWas(i.id)?.sprint != null && is.stories[i.id]?.sprint != null).map((i) => moved(i.id));
    const later = inSprints.filter((m) => m === 'later').length; const earlier = inSprints.filter((m) => m === 'earlier').length;
    const ends = [...(later ? [`${later} now ${later === 1 ? 'ends' : 'end'} later`] : []), ...(earlier ? [`${earlier} ${later ? '' : 'now '}${earlier === 1 ? 'ends' : 'end'} earlier`] : [])].join(' and ');
    push('calendar-changed', 'plan', [from, to], {
      title: 'The sprint calendar', against: 'baseline', from, to, waiting: [], goLive: goLive(),
      what: `The sprint calendar changed since the baseline: from ${from} to ${to}. Sprint dates moved. ${ends ? `Of the stories other work waits on, ${ends}.` : 'No story other work waits on ends on another date.'}`,
      next: 'Check the new dates with everyone who plans by them, then save a new baseline once the plan is agreed.',
    });
  }

  // ---------- stories ----------
  const ids = inOrder([...Object.keys(is.stories)]);
  const added: string[] = [];
  for (const id of ids) {
    const before = placeWas(id); const p = is.stories[id];
    if (!before) { if (!unread('stories', id)) added.push(id); continue; }
    const move = moved(id);
    if (move === 'none') continue;
    const later = move === 'later';
    const from = place(before, was.plan); const to = place(p, is.plan);
    out.moved.set(id, { from: shifted ? from : short(before), to: shifted ? to : short(p), later });
    const item = items.get(id);
    const title = item?.title ?? id;
    const line = `${id} moved from ${from} to ${to}.`;
    if (!later) { other(`${line}${move === 'earlier' ? ' That is earlier.' : ''}`); continue; }
    if (!item?.upstream) { other(`${line} Nothing waits on it.`); continue; }
    const mine = waiters(id);
    const matters = item.slack === 0 || mine.some((w) => {
      const b = is.stories[w];
      return moved(w) === 'later' || (b?.sprint != null && (p.sprint === null || b.sprint <= p.sprint));
    });
    if (!matters) { out.quiet.push({ itemId: id, title, what: line }); continue; }
    const unplanned = (waitersOf.get(id) ?? []).some((l) => !l.inPlan && l.planned !== 'in-order');
    push('story-later', id, [from, to], {
      title, against: 'baseline', from, to, what: `${id} ${title} moved from ${from} to ${to}.`,
      waiting: waitingRows(mine), goLive: goLive(slackText(id)),
      next: `Tell the people building the waiting stories, and ${stillStart(mine)}.${unplanned ? ' The plan does not know about one of these links: add it as a dependency on the Backlog screen so the plan places the waiting story later.' : ''}`,
    });
  }
  // who waited on a removed story, by the links of the baseline: only the stories that are still there
  const waited = (id: string) => new Set(was.links.map((l) => l.slice(l.indexOf(':') + 1).split('>')).filter(([w, on]) => on === id && placeWas(w)).map(([w]) => w)).size;
  const gone = inOrder(Object.keys(was.stories).filter((id) => !placeWas(id))).map((id) => ({ id, waited: waited(id) })).sort((a, b) => Number(!!b.waited) - Number(!!a.waited));
  if (added.length) other(`${n(added.length, 'story', 'stories')} added since the baseline: ${listed(added, 12)}.`);
  if (gone.length) other(`${n(gone.length, 'story', 'stories')} in the baseline ${gone.length === 1 ? 'is' : 'are'} no longer in the backlog: ${listed(gone.map((x) => (x.waited ? `${x.id} (${n(x.waited, 'story', 'stories')} waited on it)` : x.id)), 12)}.`);

  // ---------- dated deliveries ----------
  const match = matchDeliveries(was.deliveries, is.deliveries);
  for (const [id, d] of Object.entries(is.deliveries)) {
    const item = items.get(id);
    const from = (match.found.get(id) ?? []).filter((x) => x !== d.date).sort();
    if (!match.found.has(id)) { if (!unread('deliveries', id)) other(`A dated delivery was added since the baseline: ${d.label} (${day(d.date)}).`); continue; }
    if (!from.length) continue;
    const before = from.find((x) => x < d.date);
    const move = `${d.label} moved from ${day(before ?? from[0])} to ${day(d.date)}.`;
    out.moved.set(id, { from: day(before ?? from[0]), to: day(d.date), later: !!before });
    if (!before) { other(`${move} That is earlier.`); continue; }
    if (!item?.upstream) { other(`${move} Nothing waits on it.`); continue; }
    const mine = waiters(id);
    const early = mine.filter((w) => { const s = is.plan.sprints.find((x) => x.number === is.stories[w]?.sprint); return !!s && s.start < d.date; });
    const pole = map.poles[id];
    push('delivery-later', id, [before, d.date, ...(map.dateChangedAt?.[id] ? [map.dateChangedAt[id]] : [])], {
      title: d.label, against: 'baseline', from: day(before), to: day(d.date), what: move, waiting: waitingRows(mine),
      goLive: goLive(item.origin === 'person' ? 'The plan does not read a delivery that was added on this map, so this date does not allow for the delay.' : pole?.sentence ?? ''),
      next: `Ask ${d.party ?? 'whoever delivers it'} to confirm the new date. ${early.length ? `${listed(early)} ${early.length === 1 ? 'is' : 'are'} planned to start before it arrives: check what can be done without it, or plan ${early.length === 1 ? 'it' : 'them'} later.` : `Tell the people building the waiting stories, and ${stillStart(mine)}.`}`,
    });
  }
  for (const id of match.gone) other(`A dated delivery in the baseline is no longer on the map: ${was.deliveries[id].label} (${day(was.deliveries[id].date)}).`);

  // ---------- questions ----------
  const questionRows = (held: string[]) => waitingRows([...bySprint(held), ...held.flatMap(waiters)]);
  const ask = (q: MapItem) => (q.role ? `an answer from the ${q.role.replace(/^the\s+/i, '')}` : 'an answer (no role is named for this question yet)');
  /** Questions of the baseline, by wording: one written again under a new id is not a new hold. */
  const held = new Map<string, string[]>();
  for (const [s, qs] of Object.entries(was.holds)) for (const q of qs) (held.get(s) ?? held.set(s, []).get(s)!).push(q);
  const heldBefore = (story: string, q: string) => {
    const before = held.get(story) ?? []; const nowQ = is.questions?.[q]; const wasQ = was.questions?.[q];
    if (before.includes(q) && (!nowQ || !wasQ || nowQ.born === wasQ.born || nowQ.hash === wasQ.hash)) return true;
    return !!nowQ && before.some((x) => was.questions?.[x]?.hash === nowQ.hash);
  };
  for (const q of map.items.filter((i) => i.kind === 'question')) {
    const all = waiters(q.id); const up = all.filter((s) => items.get(s)?.upstream);
    const fresh = up.filter((s) => placeWas(s) && !unread('holds', s) && !heldBefore(s, q.id));
    const pole = map.poles[q.id];
    if (fresh.length) push('question-hold-new', q.id, ['', fresh.join(',')], {
      title: q.title, against: 'baseline', from: 'did not hold them in the saved plan', to: `holds ${listed(fresh)}`,
      what: `${q.id} now holds ${listed(fresh)}. It did not when the plan was saved. The question: ${q.title}`,
      waiting: questionRows(fresh), goLive: goLive(pole?.sentence ?? ''),
      next: `Get ${ask(q)}, or agree which of the waiting stories can be planned later.`,
    });
    if (up.length && pole && (!pole.latestSafe.date || pole.latestSafe.date < today)) push('question-past-safe-date', q.id, [pole.latestSafe.date, ''], {
      title: q.title, against: 'plan', from: pole.latestSafe.date ? `latest safe answer date ${day(pole.latestSafe.date)}` : 'no safe answer date left', to: q.questionState === 'assumed' ? 'only an assumption so far' : 'still open',
      what: `${q.id} holds ${listed(up)} and ${pole.latestSafe.date ? `its latest safe answer date, ${day(pole.latestSafe.date)}, has passed` : 'has no safe answer date left'}. The question: ${q.title}`,
      waiting: questionRows(up), goLive: goLive(pole.sentence),
      next: `Get ${ask(q)} now, or agree a later go-live date.`,
    });
  }

  // ---------- Jira, as read when a person pressed the button ----------
  const readAt = is.jira.readAt;
  for (const item of map.items.filter((i) => i.kind === 'story' && i.upstream && placeWas(i.id))) {
    const st = map.status[item.id];
    if (st?.category === 'done') continue;
    const mine = waiters(item.id); const due = is.jira.due[item.id]; const dueWas = was.jira.due[item.id];
    const p = is.stories[item.id]; const end = endOf(is.plan, p.sprint);
    const name = `${item.id} ${item.title}${item.jiraKey ? ` (${item.jiraKey} in Jira)` : ''}`;
    const common = { title: item.title, waiting: waitingRows(mine), goLive: goLive(slackText(item.id)) };
    const asRead = (iso?: string) => (iso ? `, as read on ${atTime(iso)}` : '');
    if (due && dueWas && due > dueWas) push('jira-due-later', item.id, [dueWas, due], {
      ...common, against: 'baseline', from: day(dueWas), to: day(due), what: `The due date of ${name} moved from ${day(dueWas)} to ${day(due)}${asRead(readAt)}.`,
      next: `Check the new date with the people building ${item.id}. If it holds, update the plan and tell the people building the waiting stories.`,
    });
    if (due && end && due > end) push('jira-due-after-sprint', item.id, [end, due], {
      ...common, against: 'plan', from: `sprint ${p.sprint} ends ${day(end)}`, to: `due ${day(due)}`,
      what: `${name} is due on ${day(due)}${asRead(readAt)}. That is after sprint ${p.sprint}, where the sprint forecast has it, ends on ${day(end)}.`,
      next: 'The due date in Jira and the sprint forecast do not agree. Decide which one holds, then change the other.',
    });
    if (end && end < today && st?.category) push('jira-not-done', item.id, [end, 'not done'], {
      ...common, against: 'plan', from: `sprint ${p.sprint} ended ${day(end)}`, to: st.name ?? 'not done',
      what: `${name} was in the sprint forecast for sprint ${p.sprint}, which ended on ${day(end)}. Its status was ${st.name ? `"${st.name}"` : 'not done'}${asRead(st.readAt)}.`,
      next: 'Ask the people building it whether it is finished. If it is, update Jira and read it again. If not, update the sprint forecast for the waiting stories.',
    });
    if (due && dueWas && due < dueWas) other(`The due date of ${item.id} in Jira moved from ${day(dueWas)} to ${day(due)}. That is earlier.`);
  }

  // ---------- links ----------
  // by what waits on what, not by rule: adding a link of this map to the backlog is no change here
  const pair = (id: string) => id.slice(id.indexOf(':') + 1);
  const linksNow = new Set(counted.map((l) => pair(l.id))); const linksWas = new Set(was.links.map(pair));
  const more = [...linksNow].filter((x) => !linksWas.has(x)).length; const fewer = [...linksWas].filter((x) => !linksNow.has(x)).length;
  if (more && !unread('links', '')) other(`${n(more, 'link')} added to the map since the baseline.`);
  if (fewer) other(`${n(fewer, 'link')} in the baseline ${fewer === 1 ? 'is' : 'are'} no longer on the map.`);

  out.alerts.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || byNodeId({ id: a.itemId }, { id: b.itemId }));
  return out;
}

/** Put acknowledgements on their alerts: open ones first, then the acknowledged ones. An acknowledgement of an earlier
 *  move is shown as such, but only when it was made since the baseline was saved or the alert is about the plan. */
export function withAcks(alerts: SlipAlert[], acks: { key: string; fingerprint: string; at: string; role: string; note?: string }[], savedAt: string): SlipAlert[] {
  const marked = alerts.map((a): SlipAlert => {
    const mine = acks.filter((x) => x.key === a.key);
    const hit = mine.find((x) => x.fingerprint === a.fingerprint);
    if (hit) return { ...a, ack: { at: hit.at, role: hit.role, ...(hit.note ? { note: hit.note } : {}) } };
    const before = mine.filter((x) => a.against === 'plan' || x.at >= savedAt).pop();
    return before ? { ...a, ackedBefore: { at: before.at, role: before.role } } : a;
  });
  return [...marked.filter((a) => !a.ack), ...marked.filter((a) => a.ack)];
}
