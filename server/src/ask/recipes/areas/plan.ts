// Ready-made questions about the plan.
import { TIMING_WORDS } from '../../../../../shared/gates.ts';
import { gatesOf } from '../../datasets/areas/gates.ts';
import { dayOr, said } from '../../datasets/areas/common.ts';
import { criticalOf, forecastNote, planOf, polesOf } from '../../datasets/areas/plan.ts';
import { dueOf, holdsOf } from '../../datasets/areas/waiting.ts';
import { plural } from '../../lib.ts';
import { callout, pic, text, type AreaRecipe } from './common.ts';

const isAre = (n: number) => (n === 1 ? 'is' : 'are');
export const PLAN_RECIPES: AreaRecipe[] = [
  {
    id: 'plan.sprintPlan', category: 'plan', label: 'The sprint plan', question: 'What is the sprint plan?', starter: 20,
    reads: ['plan.sprints'], next: ['plan.finish', 'plan.criticalPath', 'plan.sprintNow'],
    answer(env, got) {
      const p = planOf(env); const over = p.sprints.filter((s) => s.loadPct > 100); const r = got['plan.sprints'];
      return [
        text(`The plan places **${p.totals.placed} of ${p.totals.stories} stories** in **${plural(p.sprints.length, 'sprint')}**, with go-live forecast for **${dayOr(p.release.goLive, 'a date not set yet')}**. ${over.length ? `${plural(over.length, 'sprint')} ${isAre(over.length)} over capacity.` : 'No sprint is over capacity.'}`),
        pic(r, 'summary'), pic(r, 'timeline'), pic(r, 'load'), text(forecastNote(p)),
        !!p.unplaceable.length && callout('amber', `${plural(p.unplaceable.length, 'story', 'stories')} could not be placed in a sprint.`),
      ];
    },
  },
  {
    id: 'plan.finish', category: 'plan', label: 'When does it finish?', question: 'When does the project finish?',
    reads: ['plan.finish'], next: ['plan.longPoles', 'plan.criticalPath', 'plan.dueOrLate'],
    answer(env, got) {
      const p = planOf(env); const t = p.targets ?? []; const missed = t.filter((x) => !x.met); const r = got['plan.finish'];
      return [
        text(`Go-live is forecast for **${dayOr(p.release.goLive)}**, after ${plural(p.sprints.length, 'sprint')} of building that end on ${dayOr(p.release.buildComplete)}. ${missed.length ? `The plan misses ${missed.length} of the ${plural(t.length, 'date')} the source documents commit to.` : t.length ? `It meets ${t.length === 1 ? 'the one date' : `all ${t.length} dates`} the source documents commit to.` : 'The source documents commit to no date to compare it with.'}`),
        pic(r, 'summary'), pic(r, 'timeline'), pic(r, 'targets') ?? pic(r, 'milestones'), !!p.gap && callout('amber', p.gap), text(forecastNote(p)),
      ];
    },
  },
  {
    id: 'plan.longPoles', category: 'plan', label: 'Long poles', question: 'What are the long poles?', starter: 21,
    reads: ['plan.longPoles'], next: ['plan.onHold', 'people.waitingOn', 'plan.dueOrLate'],
    answer(env, got) {
      const l = polesOf(env); const tight = l.poles.filter((x) => x.slack === 0); const top = l.poles[0]; const r = got['plan.longPoles'];
      return [
        text(`${plural(l.poles.length, 'question or delivery', 'questions and deliveries')} could move go-live if ${l.poles.length === 1 ? 'it comes' : 'they come'} late, and **${tight.length} ${tight.length === 1 ? 'has' : 'have'} no room at all**. The tightest is ${top.kind === 'question' ? top.id : 'a delivery'}: ${said(top.text, 160)}`),
        pic(r, 'summary'), pic(r, 'waiting'), pic(r, 'table'),
      ];
    },
  },
  {
    id: 'plan.onHold', category: 'plan', label: 'What is on hold?', question: 'What is on hold?',
    reads: ['waiting.holds'], next: ['people.waitingOn', 'plan.longPoles', 'people.questionAge'],
    answer(env, got) {
      const h = holdsOf(env).totals; const r = got['waiting.holds'];
      return [
        text(`**${plural(h.storiesHeld, 'story is', 'stories are')} on hold** behind ${plural(h.holding, 'blocking question')} without a confirmed answer. ${h.storiesHeldPlanned} of them ${isAre(h.storiesHeldPlanned)} already planned in a sprint.`),
        pic(r, 'summary'), pic(r, 'byQuestion'), pic(r, 'list'),
      ];
    },
  },
  {
    id: 'plan.dueOrLate', category: 'plan', label: 'What is due or late?', question: 'What is due or late?',
    reads: ['waiting.dueOrLate'], next: ['people.waitingOn', 'plan.longPoles', 'plan.reviews'],
    answer(env, got) {
      const d = dueOf(env); const n = (s: string) => d.filter((x) => x.state === s).length; const r = got['waiting.dueOrLate'];
      return [
        text(`${n('Date passed') ? `**${plural(n('Date passed'), 'item has', 'items have')} a date that has passed.**` : '**Nothing has a date that has passed.**'} ${n('Due soon') ? `${plural(n('Due soon'), 'item is', 'items are')} due in the next 14 days.` : 'Nothing falls due in the next 14 days.'}${n('Moved') ? ` ${plural(n('Moved'), 'item')} moved since the plan was saved as a baseline.` : ''}`),
        pic(r, 'summary'), pic(r, 'table'),
      ];
    },
  },
  {
    id: 'plan.criticalPath', category: 'plan', label: 'The critical path', question: 'What is the critical path?',
    reads: ['plan.criticalPath'], next: ['plan.finish', 'plan.longPoles', 'plan.notPlaced'],
    answer(env, got) {
      const c = criticalOf(env)!; const r = got['plan.criticalPath'];
      return [
        text(`The chain that sets go-live is **${plural(c.ids.length, 'story', 'stories')} long, worth ${c.points} points**, from sprint ${c.firstSprint} to sprint ${c.lastSprint}. ${c.slack === 0 ? 'It has no slack, so a slip in any of these stories moves go-live.' : `It has ${plural(c.slack, 'sprint')} of slack, so no single chain sets the date.`}`),
        pic(r, 'diagram'), pic(r, 'list'),
      ];
    },
  },
  {
    id: 'plan.sprintNow', category: 'plan', label: 'The current or next sprint', question: 'What is in the current or next sprint?',
    reads: ['plan.sprintDetail'], next: ['plan.sprintPlan', 'plan.onHold', 'plan.reviews'],
    answer: (_env, got) => { const r = got['plan.sprintDetail']; return [text(r.text.split('\n')[0]), pic(r, 'summary'), pic(r, 'list')]; },
  },
  {
    id: 'plan.reviews', category: 'plan', label: 'Outside reviews needed', question: 'Which outside reviews do we need, and by when?',
    reads: ['gates.reviews'], next: ['plan.dueOrLate', 'plan.sprintPlan', 'plan.onHold'],
    answer(env, got) {
      const g = gatesOf(env); const c = g.counts; const r = got['gates.reviews'];
      const next = g.lines.filter((l) => l.confirmed.length && l.requestBy).sort((a, b) => a.requestBy!.localeCompare(b.requestBy!))[0];
      return [
        text(`**${c.requests ? plural(c.requests, 'review request is', 'review requests are') : 'No review request is'} confirmed**${c.overdue ? `, ${c.overdue} with a request date that has passed` : ''}, and ${plural(c.suggested, 'item is', 'items are')} suggested and waiting for a person to confirm. ${next ? `The first is ${next.typeName}, to be asked for by ${dayOr(next.requestBy)} (${TIMING_WORDS[next.timing].toLowerCase()}).` : 'Suggestions are not counted as requests until someone confirms them.'}`),
        pic(r, 'summary'), pic(r, 'byType'), pic(r, 'list'),
      ];
    },
  },
  {
    id: 'plan.notPlaced', category: 'plan', label: 'Stories not in a sprint', question: 'Which stories are not in a sprint, or are too large?',
    reads: ['plan.notPlaced'], next: ['plan.sprintPlan', 'plan.finish', 'plan.onHold'],
    answer(env, got) {
      const p = planOf(env); const a = p.afterGoLive?.length ?? 0; const o = p.oversize?.length ?? 0;
      return [text(`${plural(p.unplaceable.length, 'story', 'stories')} could not be placed, ${a} ${isAre(a)} planned for after go-live, and ${o} ${isAre(o)} too large for one sprint.`), pic(got['plan.notPlaced'], 'list')];
    },
  },
];
