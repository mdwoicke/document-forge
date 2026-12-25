// Objectives: the business aims in the BRD's words and how much of each is built, tested and accepted.
// objectives/report.ts is what the Objectives screen shows, with its rules: only a confirmed objective has figures, a
// suggestion is never counted, "No data" is never shown as zero, and no share is given as a percentage.
import type { ObjectivesReport } from '../../../../../shared/objectives.ts';
import { buildReport } from '../../../objectives/report.ts';
import { asRef, clip, plural, stats, table } from '../../lib.ts';
import type { AskBlock } from '../../../../../shared/ask.ts';
import type { AskEnv, Dataset } from '../../types.ts';
import { area, graphOf, holdsText, lines, nothing, once, rowsIn, rowsWanted, said, same, screen } from './common.ts';

const TABLES = ['objectives', 'objective_links', 'objective_jira_status', 'jira_links'];
export const objectivesOf: (env: AskEnv) => ObjectivesReport = once('objectives', (env) => buildReport(env.ctx, env.project.id));
const hasDocs = (env: AskEnv) => rowsIn(env, 'source_docs') > 0;
const WORD = { suggested: 'Found in the document, not confirmed', confirmed: 'Confirmed', dismissed: 'Dismissed' } as const;

/** Each confirmed objective's requirements by one figure. Drawn only when something is known. */
export function progressChart(r: ObjectivesReport, key: 'backlog' | 'built' | 'tested' | 'accepted', title: string): AskBlock | undefined {
  const rows = r.objectives.flatMap((o) => { const f = o.figures?.find((x) => x.key === key); return f?.known ? [{ o, f }] : []; }).slice(0, 12);
  if (!rows.length) return undefined;
  return { type: 'stacked', title, unit: 'requirements', categories: rows.map(({ o }) => clip(`${o.sourceRef ? `${o.sourceRef} ` : ''}${o.text}`, 60)), series: [
    { label: 'Yes', tone: 'green', values: rows.map(({ f }) => f.yes.length) }, { label: 'Not yet', tone: 'amber', values: rows.map(({ f }) => f.no.length) },
    { label: 'No data', tone: 'neutral', values: rows.map(({ f }) => f.noData.length + f.noUat.length) },
  ] };
}

export const OBJECTIVE_DATASETS: Dataset[] = [
  area({
    id: 'objectives.tracking', title: 'Objectives and progress',
    describe: 'The business objectives with their measures, how many requirements serve each, and how many of those are in the backlog, built, tested and accepted. Built comes from Jira status, tested from real test results. Pick it for "how are our objectives tracking", "what are the goals of this project". Reads status ("confirmed", "suggested" or "dismissed"), q (words or an objective id such as OBJ-1) and limit (default 12).',
    tables: TABLES, none: 'There is no source document to read objectives from.', available: hasDocs,
    run(env, params) {
      const r = objectivesOf(env); const max = rowsWanted(params, 12, 30); const where = screen(env, 'objectives', 'Objectives');
      const live = params.status ? r.objectives : r.objectives.filter((o) => o.state !== 'dismissed');
      const hit = live.filter((o) => same(params.status, o.state) && holdsText(params.q, o.text, o.measure, o.sourceRef));
      if (!hit.length) return nothing('Objectives (none)', r.objectives.length ? 'No objective matched.' : 'No objective was found in the business or functional requirements documents. One can be added on the Objectives screen.', [where]);
      const t = r.totals; const backlog = progressChart(r, 'backlog', 'Requirements behind each objective that are in the backlog');
      const tested = progressChart(r, 'tested', 'Requirements behind each objective that are tested');
      return {
        label: `Objectives (${plural(hit.length, 'objective')})`,
        text: [
          `${t.confirmed} objectives confirmed, ${t.waiting} found in the documents and waiting for a person to confirm, ${t.dismissed} dismissed. Only a confirmed objective has progress figures.`,
          t.confirmed ? `${t.tied} of ${t.requirements} requirements in scope serve a confirmed objective; ${t.untied} do not.` : '',
          `${r.evidenceText} ${r.jira.text}`,
          lines(hit.map((o) => `${o.sourceRef ? `${o.sourceRef} ` : ''}[${WORD[o.state]}] ${said(o.text, 220)}${o.measure ? ` Measure: ${said(o.measure, 160)}` : ''}${o.figures ? ` ${o.requirements} requirements. ${o.figures.map((f) => `${f.label}: ${f.text}`).join('. ')}.` : o.noFigures ? ` ${o.noFigures}` : ''}`), max, 'more objectives'),
        ].filter(Boolean).join('\n'),
        visuals: {
          summary: stats([{ label: 'Confirmed objectives', value: t.confirmed }, { label: 'Waiting to be confirmed', value: t.waiting, tone: t.waiting ? 'amber' : 'neutral' }, ...(t.confirmed ? [{ label: 'Requirements serving one', value: `${t.tied} of ${t.requirements}` }] : [])]),
          ...(backlog ? { backlog } : {}), ...(tested ? { tested } : {}),
          table: table([{ key: 'ref', label: 'Id' }, { key: 'text', label: 'Objective' }, { key: 'measure', label: 'Measure' }, { key: 'state', label: 'State' }, { key: 'reqs', label: 'Requirements', align: 'right' }], hit.map((o) => ({ ref: o.sourceRef ?? null, text: clip(o.text, 170), measure: o.measure ? clip(o.measure, 120) : null, state: WORD[o.state], reqs: o.state === 'confirmed' ? o.requirements : null })), { title: 'Objectives', max }),
        },
        refs: [where],
      };
    },
  }),
  area({
    id: 'objectives.untied', title: 'Requirements serving no objective',
    describe: 'Requirements in scope that no confirmed objective is linked to, with objectives they might serve. Pick it for "which requirements do not support a goal". Reads q (words) and limit (default 15). Useful only once objectives are confirmed.',
    tables: TABLES, none: 'No objective has been confirmed yet.', available: (env) => rowsIn(env, 'objectives', "state = 'confirmed'") > 0,
    run(env, params) {
      const r = objectivesOf(env); const g = graphOf(env); const max = rowsWanted(params, 15, 40); const where = screen(env, 'objectives', 'Objectives');
      const name = new Map(r.objectives.map((o) => [o.key, o.sourceRef ?? clip(o.text, 50)]));
      const hit = r.untied.filter((u) => holdsText(params.q, u.title, u.id));
      if (!hit.length) return nothing('Requirements serving no objective (none)', 'Every requirement in scope serves a confirmed objective.', [where]);
      return {
        label: `Requirements serving no objective (${hit.length})`,
        text: [`${hit.length} of ${r.totals.requirements} requirements in scope serve no confirmed objective.`, lines(hit.map((u) => `${u.id} ${clip(u.title, 120)}${u.suggestions.length ? `. Might serve ${u.suggestions.slice(0, 3).map((s) => name.get(s.key) ?? 'an objective').join(', ')} (a suggestion)` : ''}`), max, 'more requirements')].join('\n'),
        visuals: { list: { type: 'items', title: 'Requirements serving no objective', items: hit.slice(0, max).map((u) => ({ id: u.id, kind: 'requirement' as const, title: clip(u.title, 140) })), ...(hit.length > max ? { total: hit.length } : {}) } },
        refs: [where, ...hit.slice(0, 10).flatMap((u) => { const n = g.get(u.id); return n ? [asRef(n)] : []; })],
      };
    },
  }),
];
