// Where the project stands: profile, the 11 stages with approvals, counts of everything, and what needs attention.
import type { AskTone } from '../../../../../shared/ask.ts';
import type { BacklogData, GraphNode, NodeKind, RequirementData, StageStatus } from '../../../../../shared/types.ts';
import { UNGATED_STAGES } from '../../../routes/present.ts';
import { requirementGroup } from '../../../graph/unsettled.ts';
import { oversizeStories } from '../../../docs/signals.ts';
import { bars, clip, day, plural, screenRef, stats, table, words } from '../../lib.ts';
import type { AskEnv, Dataset } from '../../types.ts';
import { questionFacts } from './registers.ts';
import { DOC_TYPE_WORD, KIND_MANY, KIND_SCREEN, countOf, dataset, personName, pick, refsOf, route, type Snap } from './snap.ts';
import { gapFacts } from './trace.ts';

export const STATE_WORD: Record<string, string> = { locked: 'locked', ready: 'ready to start', running: 'running now', 'awaiting-approval': 'waiting for approval', approved: 'approved', stale: 'out of date', error: 'stopped with an error' };
const KIND_ORDER = Object.keys(KIND_MANY) as NodeKind[];

export interface Standing { gated: StageStatus[]; approved: StageStatus[]; waiting: StageStatus[]; ungatedOpen: StageStatus[]; next?: StageStatus; sentence: string }
/** Plan, Jira, Automation and Test progress have no approval step, so "approved" is counted over the other seven. */
export function standing(s: Snap): Standing {
  const gated = s.stages.filter((x) => !UNGATED_STAGES.includes(x.stage));
  const approved = gated.filter((x) => x.state === 'approved');
  const waiting = s.stages.filter((x) => ['awaiting-approval', 'error', 'stale', 'running'].includes(x.state));
  const next = gated.find((x) => x.state !== 'approved');
  const ungatedOpen = s.stages.filter((x) => UNGATED_STAGES.includes(x.stage) && x.state !== 'locked');
  const sentence = !next ? `All ${gated.length} stages that need approval are approved, and ${ungatedOpen.map((x) => x.label).join(', ').replace(/, ([^,]*)$/, ' and $1')} are open to use.`
    : `${approved.length} of the ${gated.length} stages that need approval are approved. ${next.label} comes next and is ${STATE_WORD[next.state]}.`;
  return { gated, approved, waiting, ungatedOpen, ...(next ? { next } : {}), sentence };
}
export const kindCounts = (s: Snap) => KIND_ORDER.map((k) => ({ kind: k, n: s.g.kind(k).length })).filter((x) => x.n);
export const storyList = (s: Snap) => s.g.kind<BacklogData>('backlog').filter((n) => Number(n.data.level) === 3);
export const pointsOf = (list: GraphNode[]) => list.reduce((t, n) => t + (Number((n.data as BacklogData).estimate?.points) || 0), 0);
export const stagesBlock = (s: Snap) => ({ type: 'stages' as const, items: s.stages.map(({ stage, n, label, state }) => ({ stage, n, label, state })) });

export interface Attention { key: string; label: string; count: number; tone: AskTone; why: string; screen: string; nodes: GraphNode[] }
export function attention(s: Snap, env: AskEnv): Attention[] {
  const out: Attention[] = [];
  const add = (key: string, label: string, tone: AskTone, screen: string, why: string, nodes: GraphNode[], count = nodes.length) => { if (count) out.push({ key, label, count, tone, why, screen, nodes }); };
  const st = (state: string) => s.stages.filter((x) => x.state === state);
  const names = (l: StageStatus[]) => l.map((x) => x.label).join(', ');
  add('stage-error', 'Stages stopped with an error', 'red', st('error')[0]?.stage ?? 'home', `${names(st('error'))} did not finish.`, [], st('error').length);
  add('stage-waiting', 'Stages waiting for approval', 'amber', st('awaiting-approval')[0]?.stage ?? 'home', `${names(st('awaiting-approval'))} needs a person to review and approve it.`, [], st('awaiting-approval').length);
  const stale = s.g.nodes.filter((n) => n.status === 'stale');
  add('stale', 'Items out of date', 'amber', 'change', 'Something they rest on has changed since they were written.', stale);
  const q = questionFacts(s, env);
  add('blocking', 'Blocking questions still open', 'red', 'questions', 'Work that rests on them cannot be settled until someone answers.', q.filter((x) => x.state === 'open' && x.blocking).map((x) => x.n));
  add('open', q.some((x) => x.state === 'open' && x.blocking) ? 'Other questions still open' : 'Questions still open', 'amber', 'questions', 'Nobody has answered these yet.', q.filter((x) => x.state === 'open' && !x.blocking).map((x) => x.n));
  add('assumed', 'Questions running on an assumption', 'amber', 'questions', 'They were accepted so work could go on, and still have to be confirmed.', q.filter((x) => x.state === 'assumed').map((x) => x.n));
  if (s.runCount) {
    const failed = Object.entries(s.dash()?.testStatus ?? {}).filter(([, v]) => v === 'failed').map(([id]) => s.g.get(id)).filter((n): n is GraphNode => !!n);
    const sample = s.dash()?.evidence === 'sample';
    add('failing', sample ? 'Tests failing in the sample results' : 'Tests failing', sample ? 'amber' : 'red', 'progress', sample ? 'These results are the sample reference run, not a run on your own system.' : 'Their latest result is a fail.', failed);
  }
  if (s.g.kind('test').length) add('no-test', 'Must-have requirements with no test', 'red', 'traceability', 'Nothing checks them yet.', gapFacts(s).noTest.filter((n) => (n.data as RequirementData).priority === 'must'));
  if (s.g.kind('backlog').length) add('no-backlog', 'Must-have requirements with no story', 'red', 'traceability', 'Nobody is set to build them yet.', gapFacts(s).noBacklog.filter((n) => (n.data as RequirementData).priority === 'must'));
  add('low', 'Items with low confidence', 'amber', 'quality', 'The source documents say little about them, so they need a careful read.', s.g.nodes.filter((n) => n.confidence === 'low'));
  add('assumptions', 'Requirements stated as assumptions', 'neutral', 'understand', 'They only hold if the assumption turns out to be true.', s.g.kind<RequirementData>('requirement').filter((n) => n.assumption || requirementGroup(n) === 'assumption'));
  add('oversize', 'Stories above 8 points', 'neutral', 'backlog', 'They are usually split before sprint planning.', oversizeStories(s.g));
  return out;
}

export const OVERVIEW: Dataset[] = [
  dataset({
    id: 'project.profile', title: 'Project profile',
    describe: 'What the project is and its headline numbers: name, description, dates, source documents, stage standing, how many requirements, stories, points, tests and open questions. Pick it for "what is this project", "how is it going" and status summaries. Reads no params.',
    run(s, _p, env) {
      const p = env.project; const st = standing(s); const q = questionFacts(s, env); const sto = storyList(s);
      const n = (k: NodeKind) => s.g.kind(k).length;
      const open = q.filter((x) => x.state === 'open').length; const assumed = q.filter((x) => x.state === 'assumed').length;
      const t = s.runCount ? s.dash()?.totals : undefined;
      const rows = [
        `Project ${p.key}: ${p.name}.${p.sample ? ' This is the sample project that ships with the app.' : ''}`, p.description ? `Description: ${clip(p.description, 600)}` : 'No description was written.',
        `Created ${day(p.createdAt)}. Last changed ${day(p.updatedAt)}.`, st.sentence,
        `Source documents: ${s.docs.length} (${s.docs.map((d) => `${d.doc.name}, ${DOC_TYPE_WORD[d.doc.docType] ?? d.doc.docType}`).join('; ') || 'none'}).`,
        `Live items: ${s.g.nodes.length} (${kindCounts(s).map((x) => countOf(x.n, x.kind)).join(', ')}).`,
        `Stories: ${sto.length}, adding up to ${pointsOf(sto)} points.`, `Questions: ${open} open, ${assumed} accepted as an assumption, ${q.length - open - assumed} answered.`,
        t ? `Tests: ${t.planned} planned, ${t.executed} run, ${t.passed} passed, ${t.failed} failed.${s.dash()?.notice ? ` ${s.dash()!.notice}` : ''}` : `Tests: ${n('test')} written. No test results have been recorded.`,
      ];
      return {
        label: `Project profile (${plural(s.g.nodes.length, 'item')})`, text: rows.join('\n'),
        visuals: {
          headline: stats([
            { label: 'Source documents', value: s.docs.length, ref: route(s, 'intake') }, { label: 'Requirements', value: n('requirement'), ref: route(s, 'understand') },
            { label: 'Stories', value: sto.length, note: `${pointsOf(sto)} points`, ref: route(s, 'backlog') }, { label: 'Test cases', value: n('test'), ref: route(s, 'tests') },
            { label: 'Open questions', value: open, tone: open ? 'amber' : 'green', ...(assumed ? { note: `${assumed} more assumed` } : {}), ref: route(s, 'questions') },
          ]),
          stages: stagesBlock(s),
        },
        refs: [screenRef(s.key, 'home', 'Home')],
      };
    },
  }),
  dataset({
    id: 'project.stages', title: 'Stages and approvals',
    describe: 'The 11 stages in order with their state, the date each was approved, any error, and every past approval. Pick it for "where are we", "what is next", "when was Design approved", "who approved". Who approved is shown only in the visuals "approvals" and "log", never in this text. Reads no params.',
    run(s, _p, env) {
      const st = standing(s);
      const log = env.ctx.db.prepare("select at, user_id, target from audit where project_id = ? and action = 'stage.approve' order by at desc, rowid desc limit 200").all(s.pid) as { at: string; user_id: string; target: string }[];
      const label = (id: string) => s.stages.find((x) => x.stage === id)?.label ?? id;
      const done = s.stages.filter((x) => x.approvedAt);
      return {
        label: `Stages and approvals (${s.stages.length} stages)`,
        text: [st.sentence, ...s.stages.map((x) => `${x.n}. ${x.label}: ${UNGATED_STAGES.includes(x.stage) ? `${STATE_WORD[x.state]}, has no approval step` : STATE_WORD[x.state]}${x.approvedAt ? `, last approved ${day(x.approvedAt)}` : ''}${x.error ? `, error: ${clip(x.error, 200)}` : ''}${x.staleCount ? `, ${plural(x.staleCount, 'item')} out of date` : ''}`),
          log.length ? `Past approvals, newest first: ${log.slice(0, 40).map((r) => `${label(r.target)} on ${day(r.at)}`).join('; ')}.` : 'No approval has been recorded.', 'Who approved each one is in the visual "approvals".'].join('\n'),
        visuals: pick({
          stages: stagesBlock(s),
          approvals: done.length > 0 && table([{ key: 'stage', label: 'Stage' }, { key: 'at', label: 'Last approved' }, { key: 'by', label: 'Approved by' }, { key: 'now', label: 'State now' }],
            done.map((x) => ({ stage: x.label, at: day(x.approvedAt), by: personName(env, x.approvedBy), now: words(STATE_WORD[x.state]) })), { title: 'Stage approvals' }),
          log: log.length > 0 && table([{ key: 'at', label: 'Date' }, { key: 'stage', label: 'Stage' }, { key: 'by', label: 'Approved by' }], log.map((r) => ({ at: day(r.at), stage: label(r.target), by: personName(env, r.user_id) })), { title: 'Every approval, newest first' }),
        }),
        refs: [screenRef(s.key, 'home', 'Home')],
      };
    },
  }),
  dataset({
    id: 'project.attention', title: 'What needs attention',
    describe: 'Everything that needs a person: stages with an error or waiting for approval, out of date (stale) items, open and assumed questions, failing tests, must-have requirements with no test or no story, low confidence items, assumptions, oversized stories. Pick it for "what is wrong", "what is blocking", "what is left before sign-off". Reads no params.',
    run(s, _p, env) {
      const a = attention(s, env);
      return {
        label: `What needs attention (${plural(a.length, 'kind')} of thing)`, empty: !a.length,
        text: a.length ? a.map((x) => `${x.label}: ${x.count}. ${x.why}${x.nodes.length ? `\n${x.nodes.slice(0, 6).map((n) => `  ${n.id} ${clip(n.title, 110)}`).join('\n')}${x.nodes.length > 6 ? `\n  and ${x.nodes.length - 6} more` : ''}` : ''}`).join('\n') : 'Nothing needs attention: no errors, open questions, out of date items or failing tests.',
        visuals: pick({
          bars: a.length > 0 && bars('What needs attention', a.map((x) => ({ label: x.label, value: x.count, tone: x.tone, ref: route(s, x.screen) })), { keepOrder: true }),
          list: a.length > 0 && table([{ key: 'what', label: 'What' }, { key: 'n', label: 'How many', align: 'right' }, { key: 'why', label: 'Why it matters' }], a.map((x) => ({ what: x.label, n: x.count, why: x.why }))),
        }),
        refs: refsOf(a.flatMap((x) => x.nodes.slice(0, 4))),
      };
    },
  }),
  dataset({
    id: 'graph.counts', title: 'Item counts',
    describe: 'How many live items of every kind the project has (requirements, backlog items by level, tests, components ...), with the split by status. Pick it for "how big is this project" and "how many X are there". Reads no params. For a split of one kind by any field use items.count.',
    run(s) {
      const c = kindCounts(s); const lv = [0, 1, 2, 3, 4].map((l) => ({ label: levelName(s, l), value: s.g.kind<BacklogData>('backlog').filter((n) => Number(n.data.level) === l).length })).filter((x) => x.value);
      const sts = (['approved', 'draft', 'stale'] as const).filter((x) => s.g.nodes.some((n) => n.status === x));
      return {
        label: `Item counts (${plural(s.g.nodes.length, 'live item')})`, empty: !c.length,
        text: c.length ? [`${s.g.nodes.length} live items in all. Removed items are not counted.`, ...c.map((x) => `${countOf(x.n, x.kind)}: ${sts.map((t) => `${s.g.kind(x.kind).filter((n) => n.status === t).length} ${t}`).join(', ')}`), `Backlog items by level: ${lv.map((x) => `${x.label} ${x.value}`).join(', ')}.`].join('\n') : 'The project has no items yet.',
        visuals: pick({
          byKind: c.length > 0 && bars('Items by kind', c.map((x) => ({ label: words(KIND_MANY[x.kind]), value: x.n, ref: route(s, KIND_SCREEN[x.kind]) }))),
          byStatus: sts.length > 1 && { type: 'stacked', title: 'Items by kind and status', categories: c.map((x) => words(KIND_MANY[x.kind])), series: sts.map((t) => ({ label: words(t), tone: t === 'approved' ? 'green' : t === 'stale' ? 'amber' : 'neutral', values: c.map((x) => s.g.kind(x.kind).filter((n) => n.status === t).length) })) },
          backlogLevels: lv.length > 0 && bars('Backlog items by level', lv, { keepOrder: true }),
        }),
        refs: [screenRef(s.key, 'home', 'Home')],
      };
    },
  }),
];

export const levelName = (s: Snap, l: number) => [s.g.settings.levelNames.l0, s.g.settings.levelNames.l1, s.g.settings.levelNames.l2, s.g.settings.levelNames.l3, s.g.settings.levelNames.l4][l] ?? 'Backlog item';
