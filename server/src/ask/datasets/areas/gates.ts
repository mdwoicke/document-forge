// Gates and quality: the outside reviews the work needs, the requirement quality scores, and the evaluation runs.
// Review gates come from gates/report.ts, as Plan > Review gates reads them. gateTypes() writes six default rows the
// first time a project is opened there, so this folder only reads a project that already has them.
import { GATE_ASSUMPTION, GATE_TYPE_IDS, STATE_WORDS, TIMING_WORDS, headerText, hiddenText, leadText, lineText, recheckText, requestByText, waitingText, type GatesReport } from '../../../../../shared/gates.ts';
import type { RequirementData } from '../../../../../shared/types.ts';
import { listEvalRuns } from '../../../evals/index.ts';
import { localToday } from '../../../gates/dates.ts';
import { buildGates, loadGates } from '../../../gates/report.ts';
import { SCORE_CAP, scoreCaps } from '../../../routes/quality-derived.ts';
import { asItem, asRef, bars, clip, items, plural, stats, tally, words } from '../../lib.ts';
import type { AskEnv, Dataset } from '../../types.ts';
import { after, area, datum, dayOr, graphOf, hasTables, holdsText, lines, liveItems, nothing, once, rowsIn, rowsWanted, said, same, screen, wantsId } from './common.ts';
import { itemOf } from './plan.ts';

export const gatesReady = (env: AskEnv) => rowsIn(env, 'gate_types') >= GATE_TYPE_IDS.length && hasTables(env, 'gate_flags');
export const gatesOf: (env: AskEnv) => GatesReport = once('gates', (env) => buildGates(loadGates(env.ctx, env.project.id), localToday(env.now)));

const mean = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0);
/** Live requirements with a quality score, and the score the Quality screen shows (held at 60 while something is unsettled). */
export const scoresOf = once('scores', (env) => {
  const reqs = graphOf(env).kind<RequirementData>('requirement').filter((n) => n.status !== 'retired');
  const caps = scoreCaps(env.ctx, env.project.id, reqs);
  return reqs.flatMap((n) => {
    const raw = n.data?.quality?.overall;
    if (typeof raw !== 'number') return [];
    const cap = caps.get(n.id);
    return [{ n, score: cap ? Math.min(raw, SCORE_CAP) : raw, cap, issues: n.data.quality?.issues ?? [] }];
  }).sort((a, b) => a.score - b.score || a.n.id.localeCompare(b.n.id, 'en', { numeric: true }));
});

export const GATE_DATASETS: Dataset[] = [
  area({
    id: 'gates.reviews', title: 'Outside reviews needed',
    describe: 'Compliance, privacy, security, legal, database and vendor reviews the work needs, with the date each must be asked for, and which are only suggested. Pick it for "what reviews do we need", "is security review booked", "which approvals are due". Reads kind (compliance, privacy, security, legal, database or vendor), status ("suggested", "confirmed", "dismissed", "date passed", "due soon", "later" or "no date"), ids (story or requirement ids) and limit (default 15).',
    tables: ['gate_types', 'gate_flags'], none: 'Nobody has opened the Review gates tab for this project, or there is nothing to review yet.',
    available: (env) => gatesReady(env) && liveItems(env, 'requirement') > 0,
    run(env, params) {
      const r = gatesOf(env); const g = graphOf(env); const max = rowsWanted(params, 15, 40);
      const where = screen(env, 'plan?tab=gates', 'Plan, Review gates tab');
      const name = new Map(r.types.map((t) => [t.id, t.name]));
      const hit = r.rows.filter((x) => (!params.kind || holdsText(params.kind, x.typeId, name.get(x.typeId))) && same(params.status, x.state, x.state === 'confirmed' ? TIMING_WORDS[x.timing] : undefined) && wantsId(params.ids, x.itemId));
      if (!hit.length) return nothing('Outside reviews needed (none)', r.rows.length ? 'No review matched.' : 'Nothing in the requirements or stories points to an outside review.', [where]);
      const ls = r.lines.filter((l) => hit.some((x) => x.typeId === l.typeId && (l.confirmed.includes(x.itemId) || l.suggested.includes(x.itemId))));
      const types = r.types.filter((t) => hit.some((x) => x.typeId === t.id));
      const n = (t: string, s: string) => hit.filter((x) => x.typeId === t && x.state === s).length;
      return {
        label: `Outside reviews needed (${plural(hit.length, 'item')} across ${plural(types.length, 'review type')})`,
        text: [
          headerText(r.counts), waitingText(r.counts), recheckText(r.counts), ...r.hidden.map(hiddenText),
          'Requests by review and sprint:', lines(ls.map((l) => lineText(l)), 14),
          'Items:', lines(hit.map((x) => `${x.itemId} ${clip(x.title, 100)}. ${name.get(x.typeId)}: ${STATE_WORDS[x.state].toLowerCase()}. ${requestByText(x)}.${x.hits[0] ? ` Wording found: "${clip(x.hits[0].quote, 90)}"` : ''}`), max),
          `Lead times: ${types.map((t) => `${t.name} ${leadText(t)}`).join('; ')}. ${GATE_ASSUMPTION}`,
        ].filter(Boolean).join('\n'),
        visuals: {
          summary: stats([{ label: 'Confirmed requests', value: r.counts.requests }, { label: 'Date passed', value: r.counts.overdue, tone: r.counts.overdue ? 'red' : 'green' }, { label: 'Due soon', value: r.counts.dueSoon, tone: r.counts.dueSoon ? 'amber' : 'green' }, { label: 'Suggested, to confirm', value: r.counts.suggested }]),
          byType: { type: 'stacked', title: 'Items by review type', unit: 'items', categories: types.map((t) => t.name), series: [{ label: 'Confirmed', tone: 'green', values: types.map((t) => n(t.id, 'confirmed')) }, { label: 'Suggested', tone: 'amber', values: types.map((t) => n(t.id, 'suggested')) }, { label: 'Dismissed', tone: 'neutral', values: types.map((t) => n(t.id, 'dismissed')) }] },
          list: items(hit.flatMap((x) => itemOf(g, x.itemId, `${name.get(x.typeId)}, ${STATE_WORDS[x.state].toLowerCase()}. ${requestByText(x)}`)), { title: 'Items that need a review', max }),
        },
        refs: [where, ...[...new Set(hit.map((x) => x.itemId))].slice(0, 10).flatMap((id) => { const x = g.get(id); return x ? [asRef(x)] : []; })],
      };
    },
  }),
  area({
    id: 'quality.scores', title: 'Requirement quality scores',
    describe: 'How well written the requirements are: average score out of 100, spread, the most common kinds of issue, and the lowest scoring requirements with what is wrong. Pick it for "which requirements are weak", "how good are our requirements". Reads q (words in the requirement or issue), ids (requirement ids), status ("held" for scores held at 60 because something is unsettled) and limit (default 12).',
    tables: ['ripples'], none: 'No requirement has a quality score yet. Scores come from the Quality stage.',
    available: (env) => !!env.ctx.db.prepare("select 1 from nodes where project_id = ? and kind = 'requirement' and status <> 'retired' and data like '%\"overall\"%' limit 1").get(env.project.id),
    run(env, params) {
      const all = scoresOf(env); const max = rowsWanted(params, 12, 40); const where = screen(env, 'quality', 'Quality');
      const hit = all.filter((s) => holdsText(params.q, s.n.title, s.n.data.statement, ...s.issues.map((i) => `${i.dimension} ${i.note}`)) && wantsId(params.ids, s.n.id) && (params.status?.toLowerCase() !== 'held' || !!s.cap));
      if (!hit.length) return nothing('Requirement quality scores (none)', all.length ? 'No scored requirement matched.' : 'No requirement has a quality score yet.', [where]);
      const BANDS: [string, number, number, 'red' | 'amber' | 'teal' | 'green'][] = [['0 to 49', 0, 50, 'red'], ['50 to 69', 50, 70, 'amber'], ['70 to 84', 70, 85, 'teal'], ['85 to 100', 85, 101, 'green']];
      const kinds = tally(hit.flatMap((s) => s.issues), (i) => words(i.dimension));
      const held = hit.filter((s) => s.cap).length; const avg = mean(hit.map((s) => s.score));
      return {
        label: `Requirement quality scores (${plural(hit.length, 'requirement')})`,
        text: [
          `${hit.length} scored requirements. Average score ${avg} out of 100. ${held} are held at ${SCORE_CAP} or below because a conflict or a blocking question behind them is not settled.`,
          `Spread: ${BANDS.map(([l, a, b]) => `${l}: ${hit.filter((s) => s.score >= a && s.score < b).length}`).join(', ')}.`,
          kinds.length ? `Issues by kind: ${kinds.map((k) => `${k.label} ${k.value}`).join(', ')}.` : 'No issue is recorded.',
          'Lowest scores first:', lines(hit.map((s) => `${s.n.id} (${s.score}): ${said(s.n.title, 120)}${s.cap ? ` Held: ${said(s.cap, 140)}` : ''}${s.issues.length ? ` Issues: ${s.issues.slice(0, 3).map((i) => `${words(i.dimension)}: ${clip(i.note, 110).replace(/\.$/, '')}`).join('; ')}` : ''}`), max, 'more requirements'),
        ].join('\n'),
        visuals: {
          summary: stats([{ label: 'Average score', value: avg, note: 'out of 100' }, { label: 'Requirements scored', value: hit.length }, { label: 'Held down by something unsettled', value: held, tone: held ? 'amber' : 'green' }]),
          spread: bars('Requirements by quality score', BANDS.map(([l, a, b, tone]) => datum(l, hit.filter((s) => s.score >= a && s.score < b).length, { tone })), { unit: 'requirements', keepOrder: true }),
          ...(kinds.length ? { issues: bars('Issues by kind', kinds.slice(0, 10).map((k) => datum(k.label, k.value)), { unit: 'issues' }) } : {}),
          list: items(hit.map((s) => asItem(s.n, `Score ${s.score}${s.issues[0] ? `. ${clip(s.issues[0].note, 110)}` : ''}`)), { title: 'Lowest scoring requirements', max }),
        },
        refs: [where, ...hit.slice(0, 10).map((s) => asRef(s.n))],
      };
    },
  }),
  area({
    id: 'quality.evals', title: 'Evaluation runs',
    describe: 'Checks of the AI output against known answers, run for this project: score of each run and the change since the one before. Reads since (an ISO date) and limit (default 10).',
    tables: ['eval_runs'], none: 'No evaluation has been run for this project.', available: (env) => rowsIn(env, 'eval_runs') > 0,
    run(env, params) {
      const max = rowsWanted(params, 10, 30); const where = screen(env, 'governance', 'Governance');
      // the same list GET /evals gives, kept to this project
      const runs = listEvalRuns(env.ctx, 200).filter((r) => r.projectId === env.project.id && after(params.since, r.ranAt));
      if (!runs.length) return nothing('Evaluation runs (none)', 'No evaluation run matched.', [where]);
      const old = [...runs].reverse().slice(-20);
      return {
        label: `Evaluation runs (${runs.length})`,
        text: [`The latest evaluation, on ${dayOr(runs[0].ranAt)}, scored ${runs[0].total} of ${runs[0].max}.`, lines(runs.map((r) => `${dayOr(r.ranAt)}: ${r.total} of ${r.max}${r.previousTotal !== undefined ? ` (the run before scored ${r.previousTotal})` : ''}`), max, 'more runs')].join('\n'),
        visuals: { summary: stats([{ label: 'Latest score', value: `${runs[0].total} of ${runs[0].max}` }, { label: 'Runs', value: runs.length }]), ...(old.length > 1 ? { trend: { type: 'line' as const, title: 'Evaluation score by run', unit: 'points', x: old.map((r) => dayOr(r.ranAt)), series: [{ label: 'Score', tone: 'teal' as const, values: old.map((r) => r.total) }] } } : {}) },
        refs: [where],
      };
    },
  }),
];
