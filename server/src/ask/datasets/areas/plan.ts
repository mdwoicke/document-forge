// Plan: the sprint plan, the finish date, the chain that sets it, dependencies and long poles.
// The numbers come from the calls GET /plan, /plan/dependencies and /plan/long-poles make (routes/plan.ts, longpoles.ts):
// computePlan reads only (buildPlan would save the plan), and the critical path is the shared chain the route swaps in.
import type { AskBlock, AskItem } from '../../../../../shared/ask.ts';
import type { Graph } from '../../../docs/graph.ts';
import { dependencyView } from '../../../plan/dependencies.ts';
import { longPoles } from '../../../plan/longpoles.ts';
import { computePlan, type SprintPlan } from '../../../plan/planner.ts';
import { asItem, asRef, bars, clip, items, plural, stats, table, words } from '../../lib.ts';
import type { AskEnv, Dataset } from '../../types.ts';
import { area, datum, dayOr, graphOf, holdsText, label, lines, liveItems, nothing, once, rowsWanted, said, same, screen, todayOf, wantsId } from './common.ts';

export const planOf: (env: AskEnv) => SprintPlan = once('plan', (env) => computePlan(graphOf(env)));
export const depsOf = once('deps', (env) => dependencyView(graphOf(env), planOf(env)));
export const polesOf = once('poles', (env) => longPoles(graphOf(env), planOf(env)));
export const criticalOf = (env: AskEnv) => depsOf(env).analysis.critical;
export const sprintOf = once('sprintOf', (env) => new Map(planOf(env).sprints.flatMap((s) => s.stories.map((x) => [x.id, s] as const))));

const hasStories = (env: AskEnv) => liveItems(env, 'backlog') > 0;
const NONE = 'There is no backlog yet, so there is no sprint plan. The plan is worked out from the stories on the Backlog screen.';
export const itemOf = (g: Graph, id: string, note?: string): AskItem[] => { const n = g.get(id); return n ? [asItem(n, note)] : []; };
const refsOf = (g: Graph, ids: string[], max = 20) => [...new Set(ids)].slice(0, max).flatMap((id) => { const n = g.get(id); return n ? [asRef(n)] : []; });

/** Shown wherever dates are given: the plan is a forecast from settings, never a promise. */
export const forecastNote = (p: SprintPlan) =>
  `The forecast uses sprints of ${plural(p.settings.sprintLengthDays, 'working day')} starting ${dayOr(p.settings.sprintStartDate)}, and plans ${Math.min(p.settings.velocityAssumption, p.settings.teamCapacityPerSprint)} points a sprint.`;

/** Points a sprint can hold: less than the team's usual number when it has holidays in it. */
export const roomIn = (s: SprintPlan['sprints'][number]) => s.availableCapacity ?? s.capacity;
const poleLine = (n: number) => `${n} ${n === 1 ? 'has' : 'have'} no slack`;

export function gantt(p: SprintPlan): AskBlock {
  const rows = ['gantt', '  dateFormat YYYY-MM-DD', '  axisFormat %d %b', '  inclusiveEndDates', '  section Build'];
  const shown = p.sprints.slice(0, 26);
  shown.forEach((s) => rows.push(`  ${label(`Sprint ${s.number} (${s.points} points)`)} :s${s.number}, ${s.start}, ${s.end}`));
  if (p.release.milestones.length) {
    rows.push('  section Release');
    p.release.milestones.filter((m) => m.key !== 'build-complete').forEach((m, i) => rows.push(`  ${label(m.name)} :m${i}, ${m.start}, ${m.end}`));
  }
  return { type: 'mermaid', title: `Sprints and release dates${p.sprints.length > shown.length ? ` (first ${shown.length} of ${p.sprints.length} sprints)` : ''}`, code: rows.join('\n') };
}

export const PLAN_DATASETS: Dataset[] = [
  area({
    id: 'plan.sprints', title: 'Sprint plan',
    describe: 'The whole sprint plan: each sprint with its dates, points, capacity, load and number of stories, plus the go-live date. Pick it for "what is the sprint plan", "how full are the sprints" or "how many sprints". Use plan.sprintDetail for the stories inside one sprint. Reads limit (sprints listed, default 30).',
    none: NONE, available: hasStories,
    run(env, params) {
      const p = planOf(env); const g = graphOf(env); const max = rowsWanted(params, 30, 60);
      if (!p.sprints.length) return nothing('Sprint plan (no sprints)', 'No story could be placed in a sprint yet.', [screen(env, 'plan', 'Plan')]);
      const over = p.sprints.filter((s) => s.loadPct > 100);
      return {
        label: `Sprint plan (${plural(p.sprints.length, 'sprint')}, ${plural(p.totals.placed, 'story', 'stories')})`,
        text: [
          `Sprint plan: ${p.totals.placed} of ${p.totals.stories} stories (${p.totals.placedPoints} of ${p.totals.points} story points) are placed in ${plural(p.sprints.length, 'sprint')}.`,
          `Build finishes ${dayOr(p.release.buildComplete)}. Forecast go-live: ${dayOr(p.release.goLive, 'not set')}.`,
          forecastNote(p),
          over.length ? `Sprints over capacity: ${over.map((s) => `sprint ${s.number} (${s.loadPct}%)`).join(', ')}.` : 'No sprint is over capacity.',
          p.unplaceable.length ? `${plural(p.unplaceable.length, 'story', 'stories')} could not be placed.` : '',
          p.afterGoLive?.length ? `${plural(p.afterGoLive.length, 'story', 'stories')} (${p.totals.afterGoLivePoints ?? 0} points) are planned for after go-live.` : '',
          'Sprints:',
          lines(p.sprints.map((s) => `Sprint ${s.number}: ${dayOr(s.start)} to ${dayOr(s.end)}, ${s.points} of ${roomIn(s)} points (${s.loadPct}% of capacity), ${plural(s.stories.length, 'story', 'stories')}${s.holidayNote ? `. ${s.holidayNote}` : ''}`), max, 'more sprints'),
        ].filter(Boolean).join('\n'),
        visuals: {
          summary: stats([
            { label: 'Sprints', value: p.sprints.length },
            { label: 'Stories in sprints', value: `${p.totals.placed} of ${p.totals.stories}` },
            { label: 'Story points planned', value: p.totals.placedPoints },
            { label: 'Forecast go-live', value: dayOr(p.release.goLive, 'Not set'), tone: 'teal' },
          ]),
          timeline: gantt(p),
          load: bars('Story points in each sprint', p.sprints.slice(0, 30).map((s) => datum(`Sprint ${s.number}`, s.points, { note: `${s.loadPct}% of capacity`, ...(s.loadPct > 100 ? { tone: 'red' as const } : {}) })), { unit: 'points', keepOrder: true }),
          table: table([
            { key: 'sprint', label: 'Sprint' }, { key: 'dates', label: 'Dates' }, { key: 'stories', label: 'Stories', align: 'right' },
            { key: 'points', label: 'Points', align: 'right' }, { key: 'load', label: 'Load', align: 'right' },
          ], p.sprints.map((s) => ({ sprint: `Sprint ${s.number}`, dates: `${dayOr(s.start)} to ${dayOr(s.end)}`, stories: s.stories.length, points: s.points, load: `${s.loadPct}%` })), { title: 'Sprints', max }),
        },
        refs: [screen(env, 'plan', 'Plan'), ...refsOf(g, p.sprints[0].stories.map((s) => s.id), 5)],
      };
    },
  }),
  area({
    id: 'plan.sprintDetail', title: 'Stories in a sprint',
    describe: 'The stories inside one sprint, with points, priority and what they wait on; or where given stories sit in the plan. Reads q (a sprint number such as "3" or "sprint 3"; "current" for the sprint under way or the next one to start), ids (story ids to look up instead), and limit (default 30). With neither it returns the current or next sprint.',
    none: NONE, available: hasStories,
    run(env, params) {
      const p = planOf(env); const g = graphOf(env); const max = rowsWanted(params, 30, 60);
      const where = screen(env, 'plan', 'Plan');
      const about = (s: SprintPlan['sprints'][number]['stories'][number]) => `${plural(s.points, 'point')}, ${s.priority}${s.dependsOn.length ? `, waits on ${s.dependsOn.join(', ')}` : ''}${s.notBefore ? `, not before ${dayOr(s.notBefore)}${s.waitsFor ? ` (${clip(s.waitsFor, 80)})` : ''}` : ''}${s.ready === false ? ', not ready: an open question or conflict is behind it' : ''}`;
      if (params.ids?.length) {
        const found = p.sprints.flatMap((s) => s.stories.filter((x) => wantsId(params.ids, x.id)).map((x) => ({ s, x })));
        const later = (p.afterGoLive ?? []).filter((x) => wantsId(params.ids, x.id));
        const out = p.unplaceable.filter((x) => wantsId(params.ids, x.id));
        if (!found.length && !later.length && !out.length) return nothing('Stories in the plan (none matched)', 'None of those ids is a story in the plan.', [where]);
        return {
          label: `Where ${plural(found.length + later.length + out.length, 'story sits', 'stories sit')} in the plan`,
          text: lines([
            ...found.map(({ s, x }) => `${x.id} ${clip(x.title, 120)}: sprint ${s.number} (${dayOr(s.start)} to ${dayOr(s.end)}), ${about(x)}`),
            ...later.map((x) => `${x.id} ${clip(x.title, 120)}: after go-live. ${x.reason}`),
            ...out.map((x) => `${x.id} ${clip(x.title, 120)}: not placed. ${x.reason}`),
          ], max),
          visuals: { list: items([...found.flatMap(({ s, x }) => itemOf(g, x.id, `Sprint ${s.number}, ${plural(x.points, 'point')}`)), ...later.flatMap((x) => itemOf(g, x.id, 'After go-live')), ...out.flatMap((x) => itemOf(g, x.id, 'Not placed'))], { title: 'Stories', max }) },
          refs: [where, ...refsOf(g, [...found.map((f) => f.x.id), ...later.map((x) => x.id), ...out.map((x) => x.id)])],
        };
      }
      const n = Number(/\d+/.exec(params.q ?? '')?.[0]);
      const today = todayOf(env);
      const s = Number.isFinite(n) && n > 0 ? p.sprints.find((x) => x.number === n) : p.sprints.find((x) => x.end >= today) ?? p.sprints[p.sprints.length - 1];
      if (!s) return nothing('Stories in a sprint (none)', p.sprints.length ? `There is no sprint ${n}. The plan has ${plural(p.sprints.length, 'sprint')}.` : 'No story could be placed in a sprint yet.', [where]);
      return {
        label: `Sprint ${s.number} (${plural(s.stories.length, 'story', 'stories')}, ${s.points} points)`,
        text: [
          `Sprint ${s.number} runs from ${dayOr(s.start)} to ${dayOr(s.end)}: ${plural(s.stories.length, 'story', 'stories')}, ${s.points} of ${roomIn(s)} points (${s.loadPct}% of capacity).${s.holidayNote ? ` ${s.holidayNote}` : ''}`,
          lines(s.stories.map((x) => `${x.id} ${clip(x.title, 120)}: ${about(x)}`), max, 'more stories'),
        ].join('\n'),
        visuals: {
          summary: stats([{ label: 'Stories', value: s.stories.length }, { label: 'Points', value: `${s.points} of ${roomIn(s)}` }, { label: 'Starts', value: dayOr(s.start) }, { label: 'Ends', value: dayOr(s.end) }]),
          list: items(s.stories.flatMap((x) => itemOf(g, x.id, `${plural(x.points, 'point')}${x.dependsOn.length ? `, waits on ${x.dependsOn.slice(0, 3).join(', ')}` : ''}`)), { title: `Stories in sprint ${s.number}`, max }),
          points: bars(`Points by story in sprint ${s.number}`, s.stories.slice(0, 20).map((x) => datum(`${x.id} ${x.title}`, x.points, { ref: x.id })), { unit: 'points' }),
        },
        refs: [where, ...refsOf(g, s.stories.map((x) => x.id))],
      };
    },
  }),
  area({
    id: 'plan.finish', title: 'Finish date',
    describe: 'When the project finishes: the forecast go-live, the build, testing and cutover dates, and any date the source documents commit to compared with the plan (met or weeks late). Pick it for "when does it finish", "when do we go live", "are we going to hit the date". Reads no parameters.',
    none: NONE, available: hasStories,
    run(env) {
      const p = planOf(env); const where = screen(env, 'plan?tab=release', 'Plan, Release tab');
      if (!p.release.goLive) return nothing('Finish date (not set)', 'No go-live date can be worked out: no story is placed in a sprint.', [where]);
      const t = p.targets ?? [];
      return {
        label: `Finish date and ${plural(p.release.milestones.length, 'release date')}`,
        text: [
          `Forecast go-live: ${dayOr(p.release.goLive)}, after ${plural(p.sprints.length, 'sprint')}. Build finishes ${dayOr(p.release.buildComplete)}.`,
          forecastNote(p),
          ...p.release.milestones.map((m) => `${m.name}: ${dayOr(m.start)}${m.end !== m.start ? ` to ${dayOr(m.end)}` : ''}. ${m.description}`),
          t.length ? 'Dates the source documents commit to:' : 'The source documents commit to no date the plan can be compared with.',
          ...t.map((x) => `${words(x.kind)}: ${dayOr(x.date)}. ${x.met ? 'The plan meets it.' : `The plan misses it by about ${plural(x.weeksLate, 'week')}${x.planDate ? ` (planned ${dayOr(x.planDate)})` : ''}.`}`),
          p.gap ?? '',
          p.afterGoLive?.length ? `${plural(p.afterGoLive.length, 'story', 'stories')} run after go-live.` : '',
        ].filter(Boolean).join('\n'),
        visuals: {
          summary: stats([
            { label: 'Forecast go-live', value: dayOr(p.release.goLive), tone: t.some((x) => !x.met) ? 'amber' : 'teal' },
            { label: 'Build finishes', value: dayOr(p.release.buildComplete, 'Not set') },
            { label: 'Sprints', value: p.sprints.length },
            ...(t.length ? [{ label: 'Committed dates met', value: `${t.filter((x) => x.met).length} of ${t.length}` }] : []),
          ]),
          timeline: gantt(p),
          milestones: table([{ key: 'name', label: 'Step' }, { key: 'start', label: 'Starts' }, { key: 'end', label: 'Ends' }], p.release.milestones.map((m) => ({ name: m.name, start: dayOr(m.start), end: dayOr(m.end) })), { title: 'Release dates' }),
          ...(t.length ? { targets: table([{ key: 'kind', label: 'Committed date' }, { key: 'date', label: 'Date' }, { key: 'plan', label: 'Planned' }, { key: 'met', label: 'Met' }], t.map((x) => ({ kind: words(clip(x.kind, 80)), date: dayOr(x.date), plan: x.planDate ? dayOr(x.planDate) : 'Not planned', met: x.met ? 'Yes' : `About ${plural(x.weeksLate, 'week')} late` })), { title: 'Dates the source documents commit to' }) } : {}),
        },
        refs: [where],
      };
    },
  }),
  area({
    id: 'plan.criticalPath', title: 'Critical path',
    describe: 'The chain of stories, each waiting on the one before, that sets the go-live date, with points, sprints and how much room it has. Pick it for "what is the critical path" or "which stories set the date". Reads no parameters.',
    none: NONE, available: hasStories,
    run(env) {
      const g = graphOf(env); const c = criticalOf(env); const at = sprintOf(env);
      const where = screen(env, 'plan?tab=deps', 'Plan, Dependencies tab');
      if (!c) return nothing('Critical path (none)', 'No story waits on another, so no chain of stories sets the go-live date.', [where]);
      const slack = depsOf(env).analysis.slack;
      return {
        label: `Critical path (${plural(c.ids.length, 'story', 'stories')}, ${c.points} points)`,
        text: [
          `${plural(c.ids.length, 'story', 'stories')} worth ${c.points} points run one after another from sprint ${c.firstSprint} to sprint ${c.lastSprint}.`,
          c.slack === 0 ? 'The chain has no slack: a slip in any of these stories moves go-live.' : `The chain has ${plural(c.slack, 'sprint')} of slack, so no single chain sets go-live. This is the heaviest one.`,
          ...c.ids.map((id, i) => `${i + 1}. ${id} ${clip(g.get(id)?.title, 120)}: sprint ${at.get(id)?.number ?? 'not placed'}, slack ${plural(slack[id] ?? 0, 'sprint')}`),
        ].join('\n'),
        visuals: {
          list: items(c.ids.flatMap((id) => itemOf(g, id, `Sprint ${at.get(id)?.number ?? 'not placed'}`)), { title: 'The chain, first to finish first', max: 20 }),
          ...(c.ids.length > 1 ? { diagram: { type: 'mermaid' as const, title: 'The chain that sets go-live', code: ['flowchart LR', ...c.ids.slice(0, 14).map((id, i) => `  n${i}["${id}<br/>${label(g.get(id)?.title ?? '', 34)}<br/>Sprint ${at.get(id)?.number ?? '?'}"]`), ...c.ids.slice(1, 14).map((_, i) => `  n${i} --> n${i + 1}`)].join('\n') } } : {}),
        },
        refs: [where, ...refsOf(g, c.ids)],
      };
    },
  }),
  area({
    id: 'plan.dependencies', title: 'Story dependencies',
    describe: 'Which stories wait on which other stories: the stories most others wait on, longest chains, circles, and stories planned before something they wait on. With ids it gives what those stories wait on and what waits on them. Reads ids (story ids) and limit (default 15).',
    none: NONE, available: hasStories,
    run(env, params) {
      const v = depsOf(env); const g = graphOf(env); const max = rowsWanted(params, 15, 40);
      const where = screen(env, 'plan?tab=deps', 'Plan, Dependencies tab');
      const name = (id: string) => `${id} ${clip(g.get(id)?.title, 90)}`;
      if (params.ids?.length) {
        const hit = v.stories.filter((s) => wantsId(params.ids, s.id));
        if (!hit.length) return nothing('Story dependencies (none matched)', 'None of those ids is a story in the plan.', [where]);
        const near = [...new Set(hit.flatMap((s) => [...s.waitsOn, ...s.waitedOnBy]))];
        return {
          label: `What ${plural(hit.length, 'story', 'stories')} waits on`,
          text: hit.slice(0, max).map((s) => `${name(s.id)} (${s.sprint ? `sprint ${s.sprint}` : s.lane === 'after-go-live' ? 'after go-live' : 'not placed'})\n  Waits on: ${s.waitsOn.map(name).join('; ') || 'nothing'}\n  Waited on by: ${s.waitedOnBy.map(name).join('; ') || 'nothing'}`).join('\n'),
          visuals: near.length ? { list: items(near.flatMap((id) => itemOf(g, id, hit.some((s) => s.waitsOn.includes(id)) ? 'Must finish first' : 'Waits on it')), { title: 'Stories linked by a dependency', max: 20 }) } : {},
          refs: [where, ...refsOf(g, [...hit.map((s) => s.id), ...near])],
        };
      }
      const links = v.stories.reduce((n, s) => n + s.waitsOn.length, 0);
      const top = [...v.stories].filter((s) => s.waitedOnBy.length).sort((a, b) => b.waitedOnBy.length - a.waitedOnBy.length || a.id.localeCompare(b.id));
      if (!links) return nothing('Story dependencies (none)', 'No story waits on another story.', [where]);
      const a = v.analysis; const circles = [...a.cycles, ...v.unplacedCycles];
      return {
        label: `Story dependencies (${plural(links, 'link')} between stories)`,
        text: [
          `${plural(links, 'dependency', 'dependencies')} between ${v.stories.length} stories; ${v.stories.filter((s) => s.waitsOn.length).length} stories wait on at least one other story.`,
          circles.length ? `Circles, where stories wait on each other: ${circles.slice(0, 5).map((c) => c.join(', ')).join(' | ')}.` : 'No stories wait on each other in a circle.',
          a.backwards.length ? `Planned before something they wait on: ${a.backwards.slice(0, 10).map((e) => `${e.after} (waits on ${e.before})`).join(', ')}.` : 'No story is planned before something it waits on.',
          'Stories most others wait on:', ...top.slice(0, max).map((s) => `${name(s.id)}: ${plural(s.waitedOnBy.length, 'story waits', 'stories wait')} on it directly`),
          'Longest chains:', ...a.chains.slice(0, 5).map((c) => `${c.points} points, sprint ${c.firstSprint} to ${c.lastSprint}, slack ${plural(c.slack, 'sprint')}: ${c.ids.join(', ')}`),
        ].join('\n'),
        visuals: {
          mostWaitedOn: bars('Stories most others wait on', top.slice(0, 10).map((s) => datum(`${s.id} ${s.title}`, s.waitedOnBy.length, { ref: s.id })), { unit: 'stories' }),
          chains: table([{ key: 'stories', label: 'Chain' }, { key: 'points', label: 'Points', align: 'right' }, { key: 'sprints', label: 'Sprints' }, { key: 'slack', label: 'Slack', align: 'right' }], a.chains.slice(0, 8).map((c) => ({ stories: clip(c.ids.join(', '), 120), points: c.points, sprints: `${c.firstSprint} to ${c.lastSprint}`, slack: plural(c.slack, 'sprint') })), { title: 'Longest chains of stories' }),
        },
        refs: [where, ...refsOf(g, top.slice(0, 10).map((s) => s.id))],
      };
    },
  }),
  area({
    id: 'plan.longPoles', title: 'Long poles',
    describe: 'Unanswered questions and outside deliveries that would move go-live if they come late, ranked by how little room they have, each with the latest safe date and the stories that wait. Pick it for "what are the long poles", "what could move the date", "when must this be answered". Reads kind ("question" or "delivery"), q (words to find), ids (question ids) and limit (default 12).',
    none: NONE, available: hasStories,
    run(env, params) {
      const l = polesOf(env); const g = graphOf(env); const max = rowsWanted(params, 12, 40);
      const where = screen(env, 'plan?tab=poles', 'Plan, Long poles tab');
      const hit = l.poles.filter((x) => same(params.kind, x.kind) && holdsText(params.q, x.text, x.owner, x.id) && wantsId(params.ids, x.id, ...x.stories.map((s) => s.id)));
      if (!hit.length) return nothing(`Long poles (${l.poles.length ? 'none matched' : 'none'})`, l.poles.length ? `None of the ${plural(l.poles.length, 'long pole')} matched.` : `No unanswered question or dated delivery holds up a planned story. ${l.notOnPlan.length ? `${plural(l.notOnPlan.length, 'open question')} sit behind no planned story.` : ''}`.trim(), [where]);
      const tight = hit.filter((x) => x.slack === 0);
      return {
        label: `Long poles (${plural(hit.length, 'item')})`,
        text: [
          `${plural(hit.length, 'long pole')}: ${hit.filter((x) => x.kind === 'question').length} questions and ${hit.filter((x) => x.kind === 'delivery').length} deliveries. ${poleLine(tight.length)}, so any delay there moves go-live (forecast ${dayOr(l.plan.goLive)}).`,
          lines(hit.map((x) => `${x.id} (${x.kind}${x.state === 'assumed' ? ', assumed for now' : ''}): ${said(x.text, 140)} Owner: ${x.owner || 'not named'}. Slack ${plural(x.slack, 'sprint')}. Needed by ${dayOr(x.latestSafe.date)}. ${plural(x.stories.length, 'story waits', 'stories wait')} directly (${x.stories.slice(0, 5).map((s) => s.id).join(', ')}), ${x.dependents} move with it. ${x.sentence}`), max, 'more long poles'),
          l.notOnPlan.length ? `Open blocking questions behind no planned story: ${l.notOnPlan.slice(0, 10).map((x) => x.id).join(', ')}.` : '',
        ].filter(Boolean).join('\n'),
        visuals: {
          summary: stats([{ label: 'Long poles', value: hit.length }, { label: 'With no slack', value: tight.length, tone: tight.length ? 'red' : 'green' }, { label: 'Forecast go-live', value: dayOr(l.plan.goLive) }]),
          waiting: bars('Stories that move if it is late', hit.slice(0, 10).map((x) => datum(`${x.id} ${x.text}`, x.dependents, { ...(g.get(x.id) ? { ref: x.id } : {}), ...(x.slack === 0 ? { tone: 'red' as const } : { tone: 'amber' as const }), note: x.slack === 0 ? 'No slack' : `${plural(x.slack, 'sprint')} of slack` })), { unit: 'stories', keepOrder: true }),
          table: table([{ key: 'id', label: 'Id', ids: true }, { key: 'what', label: 'What' }, { key: 'owner', label: 'Who' }, { key: 'by', label: 'Needed by' }, { key: 'slack', label: 'Slack', align: 'right' }, { key: 'stories', label: 'Stories waiting', align: 'right' }], hit.map((x) => ({ id: g.get(x.id) ? x.id : null, what: clip(x.text, 110), owner: x.owner || 'Not named', by: dayOr(x.latestSafe.date), slack: plural(x.slack, 'sprint'), stories: x.stories.length })), { title: 'Long poles, least room first', max }),
        },
        refs: [where, ...refsOf(g, hit.slice(0, max).map((x) => x.id))],
      };
    },
  }),
  area({
    id: 'plan.notPlaced', title: 'Stories not in a sprint',
    describe: 'Stories the plan could not place in a sprint and why, stories planned for after go-live, and stories too large for one sprint that need splitting. Reads status ("not placed", "after go-live" or "too large") and limit (default 20).',
    none: NONE, available: hasStories,
    run(env, params) {
      const p = planOf(env); const g = graphOf(env); const max = rowsWanted(params, 20, 60);
      const all = [
        ...p.unplaceable.map((x) => ({ id: x.id, title: x.title, why: x.reason, group: 'Not placed' })),
        ...(p.afterGoLive ?? []).map((x) => ({ id: x.id, title: x.title, why: x.reason, group: 'After go-live' })),
        ...(p.oversize ?? []).map((x) => ({ id: x.id, title: x.title, why: `${x.points} points: split it before sprint planning.`, group: 'Too large' })),
      ];
      const hit = all.filter((x) => same(params.status, x.group));
      const where = screen(env, 'plan', 'Plan');
      if (!hit.length) return nothing('Stories not in a sprint (none)', all.length ? 'No story matched.' : 'Every story is placed in a sprint and none is too large.', [where]);
      const count = (x: string) => hit.filter((y) => y.group === x).length;
      return {
        label: `Stories not in a sprint or too large (${hit.length})`,
        text: [`Not placed: ${count('Not placed')}. After go-live: ${count('After go-live')}. Too large for one sprint: ${count('Too large')}.`, lines(hit.map((x) => `${x.id} ${clip(x.title, 110)}. ${x.group}: ${clip(x.why, 200)}`), max, 'more stories')].join('\n'),
        visuals: { list: items(hit.flatMap((x) => itemOf(g, x.id, `${x.group}. ${clip(x.why, 120)}`)), { title: 'Stories to look at', max }) },
        refs: [where, ...refsOf(g, hit.map((x) => x.id))],
      };
    },
  }),
];
