// What happened lately: the activity log and the model runs.
// The log follows GET /api/audit for people who are not admins, whoever asks: the answer goes to a model and is kept
// with the chat, so sign-in failures and addresses never enter it. Names of people and the free text of an entry are
// only in the visuals. Views and downloads of the stakeholder register are left out, since they say who looked at people.
import type { AuditEntry, Run } from '../../../../../shared/types.ts';
import type { CoreRepo } from '../../../db/repo.ts';
import { auditForNonAdmin } from '../../../routes/core.ts';
import { bars, clip, day, plural, screenRef, stats, table, tally, words } from '../../lib.ts';
import type { AskEnv, Dataset } from '../../types.ts';
import { dataset, limitOf, none, norm, personName, pick, rowsText, tallyText, type Snap } from './snap.ts';

const DID: Record<string, string> = {
  'project.create': 'Created the project', 'project.update': 'Changed the project settings', 'project.exit-criteria': 'Changed an exit criterion', 'sample.load': 'Loaded the sample project', 'sample.reset': 'Reset the sample project',
  'intake.upload': 'Uploaded a document', 'intake.version': 'Uploaded a new version of a document', 'intake.doc-update': 'Changed a document type', 'intake.doc-delete': 'Deleted an uploaded document',
  'stage.run': 'Finished a stage run', 'stage.run.start': 'Started a stage run', 'stage.run.failed': 'A stage run failed', 'stage.approve': 'Approved a stage', 'stage.reopen': 'Sent a stage back',
  'node.edit': 'Edited an item', 'node.create': 'Added an item', 'node.retire': 'Removed an item', 'node.remove': 'Removed items', 'node.restore': 'Restored items', 'edge.add': 'Linked two items', 'edge.remove': 'Removed a link',
  'question.answer': 'Answered a question', 'question.accept': 'Accepted a question as an assumption', 'question.readdress': 'Sent a question to another role', 'question.draft': 'Drafted an answer to a question', 'question.draft-run': 'Drafted answers to questions', 'question.draft-discard': 'Discarded a drafted answer',
  'decisions.read': 'Read meetings for decisions', 'document.edit': 'Edited a document', 'document.revert': 'Undid a document edit', 'document.snapshot': 'Saved a document version', 'document.export': 'Exported a document', 'document.export-package': 'Downloaded the document package', 'documents.refresh': 'Brought the documents up to date',
  'plan.replan': 'Planned the sprints again', 'jira.export': 'Downloaded the Jira import file', 'jira.dry-run': 'Tried a Jira push without sending it', 'jira.push': 'Pushed to Jira', 'jira.rollback': 'Undid a Jira push', 'automation.download': 'Downloaded the automation pack',
  'results.ingest': 'Loaded test results', 'results.manual': 'Recorded manual test results', 'results.run-delete': 'Deleted a test run', 'defect.raise': 'Raised a defect', 'defect.update': 'Updated a defect',
  'ripple.propose': 'Proposed what a change affects', 'ripple.approve': 'Approved what a change affects', 'ripple.dismiss': 'Dismissed what a change affects', 'evals.run': 'Ran the quality checks of the drafting', 'trace.package': 'Built a traceability review package', 'storyboard.export': 'Downloaded the storyboard slides',
  'flow.edit': 'Edited a flow', 'change.create': 'Started a change', 'change.upload': 'Uploaded a document for a change', 'change.close': 'Closed a change', 'flows.reread': 'Read the process flows again', 'documents.refresh-export': 'Exported refreshed documents', 'documents.redraft-mark': 'Marked document sections to be written again', 'split.merge': 'Merged two stories', 'split.move': 'Moved part of a story', 'gates.lead-time': 'Set a review lead time', 'gates.type': 'Switched a review type on or off', 'gates.flag-add': 'Added a review by hand', 'gates.bulk-confirm': 'Confirmed all suggested reviews of one type', 'objectives.confirm': 'Confirmed an objective', 'objectives.dismiss': 'Marked a suggestion as not an objective', 'waitmap.link-confirm': 'Confirmed a suggested link', 'waitmap.bulk-confirm': 'Confirmed several suggested links', 'waitmap.baseline-save': 'Saved the plan as the baseline', 'questionqueue.follow-up': 'Set the follow-up time for questions', 'split.story': 'Split a story', 'questionqueue.export': 'Exported the question list', 'share.pack-create': 'Made a share pack', 'share.pack-export': 'Exported a share pack', 'share.pack-delete': 'Deleted a share pack', 'share.pack-update': 'Changed a share pack', 'results.token-issue': 'Issued a results upload token', 'results.token-rotate': 'Issued a new results upload token', 'ask.question': 'Asked a question in the chat',
};
export const didWhat = (a: string) => DID[a] ?? words(a.replace(/\./g, ' '));
/** Routine entries that would bury the rest: exports, downloads and the chat's own questions. Counted, not listed. */
const ROUTINE = /export|download|^ask\./;
const HIDDEN = /^(stakeholders\.|auth\.|secret\.|user\.|settings\.)/;
const COUNTED = 1000;

export interface ActivityFact { at: string; what: string; action: string; target: string; detail: string; by: string; times: number }
export interface Activity { rows: ActivityFact[]; routine: number; total: number; cut: boolean }
/** Newest first. The same thing done again and again on one day by one person is one row with a count. */
export function activity(s: Snap, env: AskEnv, opts: { since?: string; want?: (a: AuditEntry) => boolean; routine?: boolean } = {}): Activity {
  const repo = env.ctx.repo as unknown as Partial<CoreRepo>;
  const raw = (repo.listAudit?.({ projectId: s.pid, limit: COUNTED }) ?? []) as AuditEntry[];
  const list = auditForNonAdmin(raw).filter((a) => !HIDDEN.test(a.action) && (!opts.since || a.at >= opts.since) && (!opts.want || opts.want(a)));
  const main = opts.routine ? list : list.filter((a) => !ROUTINE.test(a.action)); const rows: ActivityFact[] = []; const at = new Map<string, ActivityFact>();
  for (const a of main) {
    const n = a.target ? s.g.get(a.target) : undefined; const stage = s.stages.find((x) => x.stage === a.target)?.label; const doc = s.docs.find((d) => d.doc.id === a.target)?.doc.name;
    // an internal id of a run, a pack or a block means nothing to a reader
    const target = n ? `${n.id} ${clip(n.title, 80)}` : stage ?? doc ?? (a.target && /^[A-Z]{1,4}-\d[\d.]*$/.test(a.target) ? a.target : '');
    const key = [day(a.at), a.action, a.userId, n ? 'item' : target].join('|'); const had = at.get(key);
    if (had) { had.times++; if (had.target !== target) had.target = ''; continue; }
    const row = { at: a.at, what: didWhat(a.action), action: a.action, target, detail: a.detail ?? '', by: a.userId === 'system' ? 'The app' : personName(env, a.userId), times: 1 }; at.set(key, row); rows.push(row);
  }
  return { rows, routine: list.length - main.length, total: list.length, cut: raw.length >= COUNTED };
}
export const activityTable = (rows: ActivityFact[], max: number, title = 'Latest activity') => table([{ key: 'at', label: 'Date' }, { key: 'what', label: 'What happened' }, { key: 'on', label: 'On' }, { key: 'by', label: 'By' }], rows.map((r) => ({ at: day(r.at), what: `${r.what}${r.times > 1 ? ` (${r.times} times)` : ''}`, on: r.target || null, by: r.by })), { title, max });

export function runsOf(s: Snap, env: AskEnv): Run[] {
  return (env.ctx.db.prepare('select data from runs where project_id = ?').all(s.pid) as { data: string }[]).map((r) => JSON.parse(r.data) as Run).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}
export const modelWord = (r: Run) => (/^(unknown|heuristic|rules?|none|mock-heuristic)$/i.test(r.model) || r.mode === 'heuristic' ? 'Built-in rules, no model' : r.model);
export const minutes = (r: Run) => (r.endedAt ? Math.max(0, Math.round((Date.parse(r.endedAt) - Date.parse(r.startedAt)) / 60000)) : undefined);
const RUN_WORD: Record<Run['status'], string> = { running: 'Running', succeeded: 'Finished', failed: 'Failed', cancelled: 'Cancelled' };
export const runTable = (s: Snap, list: Run[], max: number) => table([{ key: 'at', label: 'Started' }, { key: 'stage', label: 'Stage' }, { key: 'model', label: 'Model' }, { key: 'state', label: 'Result' }, { key: 'n', label: 'Items written', align: 'right' }, { key: 'min', label: 'Minutes', align: 'right' }],
  list.map((r) => ({ at: day(r.startedAt), stage: s.stages.find((x) => x.stage === r.stage)?.label ?? words(r.stage), model: modelWord(r), state: RUN_WORD[r.status], n: (r.created ?? 0) + (r.updated ?? 0), min: minutes(r) ?? null })), { title: 'Model runs, newest first', max });

export const ACTIVITY: Dataset[] = [
  dataset({
    id: 'activity.recent', title: 'Recent activity',
    describe: 'What was done in the project lately, newest first: uploads, stage runs, approvals, edits, answers, Jira pushes. Exports and downloads are counted, not listed, unless kind = exports. Who did it is only in the visual "list", never in this text. Params: since = ISO date; kind = one area (stage, node, question, document, intake, jira, results, decisions ...); q = words in the action; ids = item ids; limit (default 30, max 80).',
    run(s, p, env) {
      const k = norm(p.kind); const exp = /export|download/.test(k); const alias: Record<string, string> = { stages: 'stage', approval: 'stage.approve', approvals: 'stage.approve', items: 'node', item: 'node', edits: 'node.edit', questions: 'question', documents: 'document', uploads: 'intake', upload: 'intake', tests: 'results' }; const area = alias[k] ?? k;
      const since = p.since && !Number.isNaN(Date.parse(p.since)) ? new Date(p.since).toISOString() : undefined; const ids = new Set((p.ids ?? []).map((x) => x.toUpperCase())); const q = norm(p.q);
      const a = activity(s, env, { since, routine: exp, want: (x) => (exp ? ROUTINE.test(x.action) : !area || area === 'all' || x.action.startsWith(area)) && (!ids.size || ids.has((x.target ?? '').toUpperCase())) && (!q || norm(`${didWhat(x.action)} ${x.action}`).includes(q)) });
      const max = limitOf(p, 30, 80); const from = since ? ` since ${day(since)}` : ''; const kinds = tally(a.rows.flatMap((r) => Array<string>(r.times).fill(r.what)), (x) => x);
      if (!a.rows.length) return none(`Recent activity${from}`, `Nothing${area || q || ids.size ? ' of that kind' : ''} is in the activity log${from}.${a.routine ? ` ${plural(a.routine, 'export or download', 'exports and downloads')} were left out.` : ''}`);
      return {
        label: `Recent activity${from} (${plural(a.total, 'entry', 'entries')})`,
        text: [`${plural(a.total, 'entry', 'entries')} in the activity log${from}${a.cut ? ` among the newest ${COUNTED}` : ''}. Repeats on the same day are put together.${a.routine ? ` ${a.routine} of them are exports, downloads or chat questions and are not listed.` : ''}`, `By kind: ${tallyText(kinds.slice(0, 15))}.`, rowsText(a.rows.map((r) => `${day(r.at)}: ${r.what}${r.times > 1 ? ` (${r.times} times)` : ''}${r.target ? `, ${r.target}` : ''}`), max, 'rows'), 'Who did each thing is in the visual "list".'].join('\n'),
        visuals: { list: activityTable(a.rows, Math.min(max, 40)), byKind: bars('Activity by kind', kinds.slice(0, 12)) }, refs: [screenRef(s.key, 'governance', 'Governance')],
      };
    },
  }),
  dataset({
    id: 'activity.runs', title: 'Model runs',
    describe: 'Every time the app drafted a stage: which stage, which model, when, whether it finished, how many items it wrote, minutes and tokens. Pick it for "how many times did the model run" and "when was Design generated". Params: kind = a stage name (understand, quality, design, backlog, tests, documents); status = succeeded | failed | cancelled; since; limit (default 25, max 60).',
    available: (s, env) => !!env.ctx.db.prepare('select 1 from runs where project_id = ? limit 1').get(s.pid),
    run(s, p, env) {
      const k = norm(p.kind); const st = norm(p.status); const list = runsOf(s, env).filter((r) => (!k || r.stage === k || norm(s.stages.find((x) => x.stage === r.stage)?.label).includes(k)) && (!['running', 'succeeded', 'failed', 'cancelled'].includes(st) || r.status === st) && (!p.since || Number.isNaN(Date.parse(p.since)) || Date.parse(r.startedAt) >= Date.parse(p.since))); const max = limitOf(p, 25, 60);
      if (!list.length) return none('Model runs', 'No model run matches that.');
      const sum = (f: (r: Run) => number | undefined) => list.reduce((t, r) => t + (f(r) ?? 0), 0); const by = tally(list, (r) => s.stages.find((x) => x.stage === r.stage)?.label ?? words(r.stage)); const ok = list.filter((r) => r.status === 'succeeded').length; const bad = list.filter((r) => r.status === 'failed').length;
      return {
        label: `Model runs (${list.length})`, text: [`${plural(list.length, 'model run')}: ${tallyText(tally(list, (r) => RUN_WORD[r.status]))}. By stage: ${tallyText(by)}. By model: ${tallyText(tally(list, modelWord))}.`, `${sum((r) => r.calls)} calls to the model.${sum((r) => r.inputTokens) ? ` ${sum((r) => r.inputTokens)} tokens read and ${sum((r) => r.outputTokens)} written.` : ' How many tokens they used was not recorded.'} The newest run started ${day(list[0].startedAt)} and the oldest ${day(list[list.length - 1].startedAt)}.`,
          rowsText(list.map((r) => `${day(r.startedAt)} ${s.stages.find((x) => x.stage === r.stage)?.label ?? r.stage}: ${RUN_WORD[r.status].toLowerCase()}, ${modelWord(r)}, ${r.created ?? 0} items added, ${r.updated ?? 0} updated${minutes(r) !== undefined ? `, ${plural(minutes(r)!, 'minute')}` : ''}${r.error ? ` | ${clip(r.error, 160)}` : ''}`), max, 'runs')].join('\n'),
        visuals: pick({ numbers: stats([{ label: 'Runs', value: list.length }, { label: 'Finished', value: ok, tone: 'green' }, { label: 'Failed', value: bad, tone: bad ? 'red' : 'green' }]), byStage: bars('Model runs by stage', by), list: runTable(s, list, Math.min(max, 25)) }), refs: [screenRef(s.key, 'governance', 'Governance')],
      };
    },
  }),
];
