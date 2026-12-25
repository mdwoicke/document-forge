// Waiting: who and what the work waits on, the questions that hold stories up, how long questions have been open, and
// what is due. Read through the calls the Plan > Who waits on whom, Questions and Long poles screens make
// (waitmap/cache.ts, holds/holds.ts, questionqueue/queue.ts), so the counts match.
//
// The wait map's own rules are kept: only links the sources state or a person confirmed are counted, suggestions are
// told apart, and nothing has "slipped" until a person has saved a baseline. A question is never called late: its owner
// may never have been asked.
import type { MapItem, MapLink, WaitMap } from '../../../../../shared/waitmap.ts';
import { ASKED_LABEL, GUARDRAIL, followUpText, holdsText as holdsLine, openText } from '../../../../../shared/questionqueue.ts';
import { listDrafts } from '../../../graph/assume.ts';
import { buildHolds } from '../../../holds/holds.ts';
import { buildQueue } from '../../../questionqueue/queue.ts';
import { listPacks } from '../../../share/store.ts';
import { currentWaitMap } from '../../../waitmap/cache.ts';
import { asRef, bars, clip, items, plural, ring, stats, table, words } from '../../lib.ts';
import type { AskEnv, Dataset } from '../../types.ts';
import { after, area, datum, dayOr, graphOf, hasTables, holdsText, lines, liveItems, nothing, once, rowsIn, rowsWanted, said, same, screen, todayOf, wantsId } from './common.ts';
import { gatesOf, gatesReady } from './gates.ts';
import { itemOf, planOf, polesOf } from './plan.ts';

const MAP_TABLES = ['waitmap_links', 'waitmap_baselines', 'waitmap_acks', 'waitmap_jira_due', 'jira_links'];
const QUEUE_TABLES = ['question_queue_settings', 'share_packs', 'share_reply_imports'];
const hasStories = (env: AskEnv) => liveItems(env, 'backlog') > 0;
const hasQuestions = (env: AskEnv) => liveItems(env, 'question') > 0;
const mapTab = (env: AskEnv) => screen(env, 'plan?tab=waits', 'Plan, Who waits on whom tab');

export const mapOf: (env: AskEnv) => WaitMap = once('waitMap', (env) => currentWaitMap(env.ctx, env.project.id, env.now));
export const holdsOf = once('holds', (env) => buildHolds(env.ctx, env.project.id, graphOf(env), planOf(env)));
export const queueOf = once('queue', (env) => buildQueue(env.ctx, env.project.id, env.now));

export interface WaitedOn { item: MapItem; waiting: string[]; firstSprint?: number; firstStart?: string; suggested: number }
/** Every party, delivery and question something waits on through a counted link, most waited on first. */
export const waitedOnOf: (env: AskEnv) => WaitedOn[] = once('waitedOn', (env) => {
  const m = mapOf(env);
  const byId = new Map(m.items.map((i) => [i.id, i]));
  const start = new Map((m.plan?.sprints ?? []).map((s) => [s.number, s.start]));
  const on = new Map<string, { counted: Set<string>; suggested: Set<string> }>();
  for (const l of m.links as MapLink[]) {
    if (l.state === 'dismissed') continue;
    const e = on.get(l.on) ?? on.set(l.on, { counted: new Set(), suggested: new Set() }).get(l.on)!;
    e[l.state].add(l.waiting);
  }
  return m.items.filter((i) => i.kind !== 'story').map((item) => {
    const e = on.get(item.id);
    const waiting = [...(e?.counted ?? [])].sort();
    const sprints = waiting.flatMap((id) => { const s = byId.get(id)?.sprint; return typeof s === 'number' ? [s] : []; });
    const firstSprint = sprints.length ? Math.min(...sprints) : undefined;
    return { item, waiting, suggested: e?.suggested.size ?? 0, ...(firstSprint !== undefined ? { firstSprint, firstStart: start.get(firstSprint) } : {}) };
  }).sort((a, b) => b.waiting.length - a.waiting.length || a.item.title.localeCompare(b.item.title));
});

export interface DueRow { what: string; id?: string; type: 'Delivery' | 'Question' | 'Review request' | 'Reply to a pack' | 'Changed since the baseline'; who: string; date?: string; state: 'Date passed' | 'Due soon' | 'Moved'; note: string }
const SOON_DAYS = 14;
/** Everything with a date behind us or inside the next 14 days, from the areas that keep dates. */
export const dueOf: (env: AskEnv) => DueRow[] = once('due', (env) => {
  const today = todayOf(env);
  const until = new Date(Date.parse(today) + SOON_DAYS * 86_400_000).toISOString().slice(0, 10);
  const state = (d: string): DueRow['state'] | undefined => (d < today ? 'Date passed' : d <= until ? 'Due soon' : undefined);
  const out: DueRow[] = [];
  if (hasStories(env)) {
    const poles = polesOf(env).poles.filter((p) => p.kind === 'question');
    for (const p of poles) {
      const s = state(p.latestSafe.date);
      if (s) out.push({ what: p.text, id: p.id, type: 'Question', who: p.owner || 'Not named', date: p.latestSafe.date, state: s, note: s === 'Date passed' ? `The latest safe date to have an answer has passed; ${plural(p.dependents, 'story moves', 'stories move')} with it` : `An answer after this date moves go-live; ${plural(p.dependents, 'story moves', 'stories move')} with it` });
    }
    if (hasTables(env, ...MAP_TABLES)) {
      for (const w of waitedOnOf(env)) {
        const s = w.item.kind === 'delivery' && w.item.date ? state(w.item.date) : undefined;
        if (s) out.push({ what: w.item.title, type: 'Delivery', who: w.item.party || 'Owner not named', date: w.item.date, state: s, note: `${plural(w.waiting.length, 'story waits', 'stories wait')} on it${s === 'Date passed' ? '; the app does not know whether it arrived' : ''}` });
      }
      for (const a of mapOf(env).alerts) if (!a.ack) out.push({ what: a.title, type: 'Changed since the baseline', who: '', state: 'Moved', note: a.message });
    }
  }
  if (gatesReady(env)) for (const l of gatesOf(env).lines) {
    if (!l.confirmed.length || !l.requestBy || (l.timing !== 'overdue' && l.timing !== 'due-soon')) continue;
    out.push({ what: `${l.typeName} for ${plural(l.confirmed.length, 'item')}`, type: 'Review request', who: l.typeName, date: l.requestBy, state: l.timing === 'overdue' ? 'Date passed' : 'Due soon', note: `Latest date to ask for the review${l.leadConfirmed ? '' : ', from a placeholder lead time'}` });
  }
  if (hasTables(env, 'share_packs')) for (const p of listPacks(env.ctx, env.project.id)) {
    const s = p.status === 'prepared' && p.replyBy ? state(p.replyBy.slice(0, 10)) : undefined;
    if (s) out.push({ what: `${p.id}: ${p.title}`, type: 'Reply to a pack', who: p.audienceLabel, date: p.replyBy, state: s, note: 'No reply has been imported' });
  }
  const order = { 'Date passed': 0, 'Due soon': 1, Moved: 2 };
  return out.sort((a, b) => order[a.state] - order[b.state] || (a.date ?? '9').localeCompare(b.date ?? '9') || a.what.localeCompare(b.what));
});

const KIND_WORD: Record<string, string> = { party: 'Party', delivery: 'Delivery', question: 'Question' };

export const WAITING_DATASETS: Dataset[] = [
  area({
    id: 'waiting.overview', title: 'Who the project waits on',
    describe: 'Who and what the work waits on: outside organisations, systems, roles, dated deliveries and unanswered questions, with how many stories wait on each and the first sprint affected. Pick it for "who are we waiting on" or "what is blocking us". Reads kind ("party", "delivery" or "question"), q (a name or word to find) and limit (default 15).',
    tables: MAP_TABLES, none: 'There is no backlog yet, so nothing waits on anyone.', available: hasStories,
    run(env, params) {
      const m = mapOf(env); const g = graphOf(env); const max = rowsWanted(params, 15, 40); const where = mapTab(env);
      const hit = waitedOnOf(env).filter((w) => w.waiting.length && same(params.kind, w.item.kind) && holdsText(params.q, w.item.title, w.item.party, w.item.role, w.item.id));
      const maybe = m.totals.suggested ? `${plural(m.totals.suggested, 'more link is', 'more links are')} suggested and not counted until a person confirms ${m.totals.suggested === 1 ? 'it' : 'them'}.` : '';
      if (!hit.length) return nothing('Who the project waits on (nothing counted)', `Nothing that matches is waited on through a counted link. ${maybe}`.trim(), [where]);
      const count = (k: string) => hit.filter((w) => w.item.kind === k).length;
      const who = (w: WaitedOn) => w.item.kind === 'delivery' ? w.item.party ?? 'owner not named' : w.item.kind === 'question' ? w.item.role ?? 'no role named' : w.item.ownSystem ? 'our own system' : words(w.item.partyKind ?? 'party');
      return {
        label: `Who the project waits on (${plural(hit.length, 'party, delivery or question', 'parties, deliveries and questions')})`,
        text: [
          `Work waits on ${count('party')} parties, ${count('delivery')} dated deliveries and ${count('question')} unanswered questions through counted links. ${maybe}`.trim(),
          lines(hit.map((w) => `${w.item.kind === 'question' ? `${w.item.id} ` : ''}${clip(w.item.title, 130)} (${w.item.kind}; ${who(w)})${w.item.date ? `, due ${dayOr(w.item.date)}` : ''}: ${plural(w.waiting.length, 'item waits', 'items wait')}${w.firstSprint ? `, first needed in sprint ${w.firstSprint} (${dayOr(w.firstStart)})` : ', none in a sprint'}. Waiting: ${w.waiting.slice(0, 6).join(', ')}`), max),
        ].join('\n'),
        visuals: {
          summary: stats([{ label: 'Parties waited on', value: count('party') }, { label: 'Dated deliveries', value: count('delivery') }, { label: 'Unanswered questions', value: count('question') }]),
          most: bars('Items waiting on each', hit.slice(0, 10).map((w) => datum(`${w.item.kind === 'question' ? `${w.item.id} ` : ''}${w.item.title}`, w.waiting.length, { note: KIND_WORD[w.item.kind], ...(g.get(w.item.id) ? { ref: w.item.id } : {}) })), { unit: 'items' }),
          table: table([{ key: 'what', label: 'Waiting on' }, { key: 'type', label: 'Type' }, { key: 'who', label: 'Who' }, { key: 'due', label: 'Due' }, { key: 'waiting', label: 'Items waiting', align: 'right' }, { key: 'first', label: 'First needed' }],
            hit.map((w) => ({ what: clip(`${w.item.kind === 'question' ? `${w.item.id} ` : ''}${w.item.title}`, 110), type: KIND_WORD[w.item.kind], who: clip(who(w), 60), due: w.item.date ? dayOr(w.item.date) : 'No date', waiting: w.waiting.length, first: w.firstSprint ? `Sprint ${w.firstSprint}, ${dayOr(w.firstStart)}` : 'Not in a sprint' })), { title: 'Who and what the work waits on', max }),
        },
        refs: [where, ...hit.slice(0, 10).flatMap((w) => { const n = g.get(w.item.id); return n ? [asRef(n)] : []; })],
      };
    },
  }),
  area({
    id: 'waiting.dueOrLate', title: 'Due or late',
    describe: 'Everything with a date that has passed or falls in the next 14 days: deliveries, the latest safe date for an answer, review requests, replies wanted by a date, and items that moved since the plan was saved as a baseline. Pick it for "what is due", "what is late", "what is coming up". Reads status ("date passed", "due soon" or "moved"), kind ("delivery", "question", "review request", "reply to a pack") and limit (default 20).',
    none: 'Nothing in this project has a date yet.', available: (env) => hasStories(env) || rowsIn(env, 'share_packs') > 0,
    run(env, params) {
      const g = graphOf(env); const max = rowsWanted(params, 20, 40);
      const hit = dueOf(env).filter((d) => same(params.status, d.state) && same(params.kind, d.type));
      const refs = [mapTab(env), screen(env, 'plan?tab=poles', 'Plan, Long poles tab')];
      if (!hit.length) return nothing('Due or late (nothing)', `Nothing has a date that has passed or falls in the next ${SOON_DAYS} days.`, refs);
      const n = (s: string) => hit.filter((d) => d.state === s).length;
      return {
        label: `Due or late (${plural(hit.length, 'item')})`,
        text: [`On ${dayOr(todayOf(env))}: ${n('Date passed')} with a date that has passed, ${n('Due soon')} due in the next ${SOON_DAYS} days, ${n('Moved')} moved since the plan was saved as a baseline.`,
          lines(hit.map((d) => `${d.state}: ${d.type}${d.id ? ` ${d.id}` : ''}, ${said(d.what, 130)} ${d.date ? `Date ${dayOr(d.date)}. ` : ''}${d.who ? `Who: ${d.who}. ` : ''}${said(d.note, 300)}`), max)].join('\n'),
        visuals: {
          summary: stats([{ label: 'Date passed', value: n('Date passed'), tone: n('Date passed') ? 'red' : 'green' }, { label: `Due in ${SOON_DAYS} days`, value: n('Due soon'), tone: n('Due soon') ? 'amber' : 'green' }, ...(n('Moved') ? [{ label: 'Moved since the baseline', value: n('Moved'), tone: 'amber' as const }] : [])]),
          table: table([{ key: 'id', label: 'Id', ids: true }, { key: 'what', label: 'What' }, { key: 'type', label: 'Type' }, { key: 'who', label: 'Who' }, { key: 'date', label: 'Date' }, { key: 'state', label: 'State' }], hit.map((d) => ({ id: d.id && g.get(d.id) ? d.id : null, what: clip(d.what, 110), type: d.type, who: clip(d.who, 50) || null, date: d.date ? dayOr(d.date) : null, state: d.state })), { title: 'Due or late', max }),
        },
        refs: [...refs, ...hit.slice(0, 10).flatMap((d) => { const x = d.id ? g.get(d.id) : undefined; return x ? [asRef(x)] : []; })],
      };
    },
  }),
  area({
    id: 'waiting.slips', title: 'Moved since the baseline',
    describe: 'What moved since a person saved the plan as a baseline: stories, deliveries and questions now later, and what that does to go-live. Says so when no baseline has been saved. Reads limit (default 15).',
    tables: MAP_TABLES, none: 'No plan has been saved as a baseline, so nothing can be compared.', available: (env) => rowsIn(env, 'waitmap_baselines') > 0,
    run(env, params) {
      const m = mapOf(env); const max = rowsWanted(params, 15, 40); const where = mapTab(env);
      const open = m.alerts.filter((a) => !a.ack); const since = `the baseline saved ${dayOr(m.baseline?.savedAt)}`;
      if (!m.alerts.length && !m.quiet.length && !m.otherChanges.length) return nothing('Moved since the baseline (nothing)', `Nothing has moved since ${since}.`, [where]);
      return {
        label: `Moved since the baseline (${plural(m.alerts.length, 'alert')})`,
        text: [`Compared with ${since}: ${open.length} open alerts, ${m.alerts.length - open.length} acknowledged, ${m.quiet.length} moves that affect nobody.`, lines([...m.alerts.map((a) => `${a.ack ? 'Acknowledged' : 'Open'}: ${a.message} ${a.goLive.line}`), ...m.quiet.map((q) => `Affects nobody: ${clip(q.title, 100)}. ${q.what}`), ...m.otherChanges.map((c) => c.text)], max)].join('\n'),
        visuals: { table: table([{ key: 'what', label: 'What moved' }, { key: 'from', label: 'Was' }, { key: 'to', label: 'Now' }, { key: 'state', label: 'State' }], m.alerts.map((a) => ({ what: clip(a.title, 110), from: a.from, to: a.to, state: a.ack ? 'Acknowledged' : 'Open' })), { title: 'What moved', max }) },
        refs: [where],
      };
    },
  }),
  area({
    id: 'waiting.holds', title: 'Stories on hold',
    describe: 'Blocking questions with no confirmed answer and the stories each one holds up. Pick it for "what is on hold", "what is blocked by open questions", "what does Q-05 hold up", "is STO-012 on hold". Reads ids (question or story ids), q (words or a role) and limit (default 15).',
    none: 'There are no questions in this project.', available: hasQuestions,
    run(env, params) {
      const h = holdsOf(env); const g = graphOf(env); const max = rowsWanted(params, 15, 40);
      const where = screen(env, 'questions', 'Questions');
      const holding = h.questions.filter((q) => q.holds.length);
      const hit = holding.filter((q) => wantsId(params.ids, q.id, ...q.holds.map((s) => s.id)) && holdsText(params.q, q.question, q.role, q.id)).sort((a, b) => b.holds.length - a.holds.length || a.id.localeCompare(b.id));
      if (!hit.length) return nothing('Stories on hold (none)', holding.length ? 'Nothing that matches is on hold.' : `No story is on hold. ${plural(h.totals.blockingUnanswered, 'blocking question')} without a confirmed answer.`, [where]);
      return {
        label: `Stories on hold (${h.totals.storiesHeld} behind ${plural(h.totals.holding, 'question')})`,
        text: [
          `${plural(h.totals.storiesHeld, 'story is', 'stories are')} on hold behind ${plural(h.totals.holding, 'blocking question')} without a confirmed answer; ${h.totals.storiesHeldPlanned} of those stories are in a sprint.`,
          lines(hit.map((q) => `${q.id} (${q.state === 'assumed' ? 'assumed for now, not confirmed' : 'open'}, for ${q.role || 'no role named'}): ${said(q.question, 150)} Holds ${plural(q.holds.length, 'story', 'stories')}: ${q.holds.slice(0, 8).map((s) => `${s.id}${s.sprint ? ` (sprint ${s.sprint})` : ''}`).join(', ')}${q.holds.length > 8 ? ' and more' : ''}.${q.pole ? ` ${q.pole.sentence}` : ''}`), max, 'more questions'),
        ].join('\n'),
        visuals: {
          summary: stats([{ label: 'Stories on hold', value: h.totals.storiesHeld, tone: 'amber' }, { label: 'Questions holding them', value: h.totals.holding }, { label: 'Held stories in a sprint', value: h.totals.storiesHeldPlanned }]),
          byQuestion: bars('Stories each question holds up', hit.slice(0, 10).map((q) => datum(`${q.id} ${q.question}`, q.holds.length, { ref: q.id, note: q.role || 'No role named' })), { unit: 'stories' }),
          list: items(hit.flatMap((q) => itemOf(g, q.id, `Holds ${plural(q.holds.length, 'story', 'stories')}. For ${q.role || 'no role named'}`)), { title: 'Questions holding work up', max }),
        },
        refs: [where, ...hit.slice(0, 12).flatMap((q) => { const n = g.get(q.id); return n ? [asRef(n)] : []; })],
      };
    },
  }),
  area({
    id: 'waiting.questionQueue', title: 'Question queue',
    describe: 'Every question still open or only assumed, with the role it is for, how many working days it has been open, whether it has gone into a pack, and what it holds up. Pick it for "how old are the questions", "which role has the most questions", "which questions has nobody been asked". Reads q (words or a role), status ("open", "assumed", "not in a pack", "past follow up"), since (open since this date or later), ids and limit (default 20).',
    tables: QUEUE_TABLES, none: 'There are no questions in this project.', available: hasQuestions,
    run(env, params) {
      const q = queueOf(env); const g = graphOf(env); const max = rowsWanted(params, 20, 60); const where = screen(env, 'questions', 'Questions');
      const hit = q.items.filter((x) => same(params.status, x.state, x.asked === 'not-in-a-pack' ? 'not in a pack' : ASKED_LABEL[x.asked], x.pastFollowUp ? 'past follow up' : undefined) && holdsText(params.q, x.question, x.role, x.id) && wantsId(params.ids, x.id) && (!params.since || after(params.since, x.clock.openSince.at)));
      if (!hit.length) return nothing('Question queue (none)', q.items.length ? 'No waiting question matched.' : 'Every question has a confirmed answer.', [where]);
      const t = q.totals;
      return {
        label: `Question queue (${plural(hit.length, 'question')} waiting)`,
        text: [
          `Waiting in all: ${t.open} open and ${t.assumed} assumed, ${t.blocking} blocking. ${t.notInAPack} are not in a pack yet, so their owner may not have seen them. ${t.pastFollowUp} are past the follow-up time (${followUpText(q.followUp)}).`,
          GUARDRAIL, 'By role:',
          ...q.roles.slice(0, 15).map((r) => `${r.label}: ${r.open} open, ${r.assumed} assumed, ${r.blocking} blocking${r.oldestWorkingDays !== undefined ? `, oldest ${plural(r.oldestWorkingDays, 'working day')}` : ''}`),
          hit.length < q.items.length ? `Matching questions (${hit.length}):` : 'Questions, oldest first:',
          lines(hit.map((x) => `${x.id} [${x.state}${x.blocking ? ', blocking' : ''}] for ${x.role || 'no role named'}: ${said(x.question, 130)} ${openText(x.clock)}. ${ASKED_LABEL[x.asked]}. ${holdsLine(x, q.work)}`), max, 'more questions'),
        ].join('\n'),
        visuals: {
          summary: stats([{ label: 'Open', value: t.open, tone: t.open ? 'amber' : 'green' }, { label: 'Assumed, to confirm', value: t.assumed }, { label: 'Not in a pack yet', value: t.notInAPack }, { label: 'Stories held', value: t.storiesHeld }]),
          byRole: { type: 'stacked', title: 'Waiting questions by role', unit: 'questions', categories: q.roles.slice(0, 12).map((r) => clip(r.label, 50)), series: [{ label: 'Open', tone: 'amber', values: q.roles.slice(0, 12).map((r) => r.open) }, { label: 'Assumed, to confirm', tone: 'teal', values: q.roles.slice(0, 12).map((r) => r.assumed) }] },
          asked: ring('Have they been put in a pack?', (['not-in-a-pack', 'in-a-pack', 'exported', 'reply-imported'] as const).map((a) => datum(ASKED_LABEL[a], hit.filter((x) => x.asked === a).length)), { value: String(hit.length), label: 'questions' }),
          list: items(hit.flatMap((x) => itemOf(g, x.id, `For ${x.role || 'no role named'}. ${openText(x.clock)}`)), { title: 'Waiting questions', max }),
        },
        refs: [where, ...hit.slice(0, 12).flatMap((x) => { const n = g.get(x.id); return n ? [asRef(n)] : []; })],
      };
    },
  }),
  area({
    id: 'waiting.drafts', title: 'Suggested assumptions',
    describe: 'Assumptions a model drafted for open questions that a person has not accepted yet. They are suggestions, not answers. Reads ids (question ids) and limit (default 10).',
    tables: ['question_drafts'], none: 'No assumption has been drafted.', available: (env) => rowsIn(env, 'question_drafts') > 0,
    run(env, params) {
      const g = graphOf(env); const max = rowsWanted(params, 10, 30); const where = screen(env, 'questions', 'Questions');
      const hit = listDrafts(env.ctx, env.project.id).filter((d) => wantsId(params.ids, d.nodeId) && g.get(d.nodeId));
      if (!hit.length) return nothing('Suggested assumptions (none)', 'No drafted assumption matched.', [where]);
      return {
        label: `Suggested assumptions (${plural(hit.length, 'draft')})`,
        text: ['Drafted by a model, waiting for a person to accept, change or drop:', lines(hit.map((d) => `${d.nodeId}: ${said(g.get(d.nodeId)?.title, 130)} ${d.canAssume ? `Suggested: ${said(d.text, 250)} Based on: ${clip(d.basis, 200)}` : `The model says this cannot safely be assumed: ${clip(d.text || d.basis, 250)}`}`), max)].join('\n'),
        visuals: { list: items(hit.flatMap((d) => itemOf(g, d.nodeId, d.canAssume ? clip(`Suggested: ${d.text}`, 140) : 'Cannot safely be assumed')), { title: 'Questions with a suggested assumption', max }) },
        refs: [where],
      };
    },
  }),
];
