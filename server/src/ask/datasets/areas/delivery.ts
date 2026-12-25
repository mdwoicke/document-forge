// Jira and sharing: what is linked and pushed, what would be sent, and the packs prepared for the people who must answer.
// The Jira rows are the ones GET /jira/rows serves, so the count here is the count on the Jira screen. The site address,
// account and tokens are never read here, the confirm token of a dry run is never read out, and who pushed is left out.
// Packs are "prepared" or "exported": the app sends nothing itself, so no answer may say a pack was sent.
import type { SharePack } from '../../../../../shared/share.ts';
import { buildJiraRows, validationOf, type JiraRows } from '../../../jira/export.ts';
import { getMapping } from '../../../jira/mapping.ts';
import { listPushResults } from '../../../jira/push.ts';
import { getLinks } from '../../../jira/store.ts';
import { packExports } from '../../../questionqueue/store.ts';
import { packOffers } from '../../../share/offers.ts';
import { listImports, present } from '../../../share/replies/store.ts';
import { listPacks } from '../../../share/store.ts';
import { asRef, bars, clip, items, plural, ring, stats, table, tally, words } from '../../lib.ts';
import type { AskEnv, Dataset } from '../../types.ts';
import { after, area, datum, dayOr, graphOf, holdsText, lines, liveItems, nothing, once, rowsIn, rowsWanted, same, screen, todayOf, wantsId } from './common.ts';
import { itemOf } from './plan.ts';

const JIRA_TABLES = ['jira_links', 'jira_dry_runs', 'jira_pushes', 'jira_parent_choices'];
const PACK_TABLES = ['share_packs', 'share_reply_imports'];

export interface JiraView { rows?: JiraRows; problem?: string; linked: number; changed: string[]; notYet: string[] }
export const jiraOf: (env: AskEnv) => JiraView = once('jira', (env) => {
  const links = getLinks(env.ctx.db, env.project.id);
  try {
    const rows = buildJiraRows(env.ctx, env.project.id);
    const changed: string[] = []; const notYet: string[] = [];
    for (const r of rows.plan.rows) {
      const l = links.get(r.nodeId);
      if (!l) notYet.push(r.nodeId); else if (l.pushedHash && l.pushedHash !== r.hash) changed.push(r.nodeId);
    }
    return { rows, linked: links.size, changed, notYet };
  } catch (e) {
    // the Jira screen shows this sentence too (sendError in routes/jira.ts), for example when nothing maps to a work type
    return { problem: e instanceof Error ? clip(e.message, 300) : 'The Jira rows could not be worked out.', linked: links.size, changed: [], notYet: [] };
  }
});
export const pushesOf = once('pushes', (env) => listPushResults(env.ctx, env.project.id));
interface DryRun { at: string; used: boolean }
const dryRunsOf = once('dryRuns', (env) => (env.ctx.db.prepare('select created_at, used_at from jira_dry_runs where project_id = ? order by created_at desc').all(env.project.id) as { created_at: string; used_at: string | null }[]).map((r): DryRun => ({ at: r.created_at, used: !!r.used_at })));

export const packsOf: (env: AskEnv) => SharePack[] = once('packs', (env) => listPacks(env.ctx, env.project.id));
export const repliesOf = once('replies', (env) => new Map(packsOf(env).map((p) => [p.id, listImports(env.ctx, env.project.id, p.id).map((i) => present(env.ctx, p, i))])));
const exportsOf = once('packExports', (env) => packExports(env.ctx.db, env.project.id));
const PACK_STATE = { prepared: 'No reply imported', 'reply-imported': 'Reply imported', closed: 'Closed' } as const;

export const DELIVERY_DATASETS: Dataset[] = [
  area({
    id: 'jira.status', title: 'Jira status',
    describe: 'Where the project stands with Jira: work items ready to push by type, how many are already linked, which are not in Jira yet, which changed since they were pushed, problems that would stop an import, and the project key and work types used. Pick it for "what is not in Jira yet", "is the backlog ready for Jira". Reads status ("linked", "not pushed" or "changed"), kind (a Jira work type such as Epic or Story), ids and limit (default 15).',
    tables: JIRA_TABLES, none: 'There is no backlog yet, so there is nothing for Jira.', available: (env) => liveItems(env, 'backlog') > 0,
    run(env, params) {
      const j = jiraOf(env); const g = graphOf(env); const max = rowsWanted(params, 15, 40); const where = screen(env, 'jira', 'Jira');
      if (!j.rows) return nothing('Jira status (not ready)', j.problem ?? 'The Jira rows could not be worked out.', [where]);
      const m = getMapping(env.project); const v = validationOf(j.rows); const total = j.rows.meta.length;
      const links = getLinks(env.ctx.db, env.project.id); const notYet = new Set(j.notYet); const changed = new Set(j.changed);
      const state = (id: string) => (changed.has(id) ? 'changed' : notYet.has(id) ? 'not pushed' : 'linked');
      const hit = j.rows.meta.filter((r) => (params.status?.toLowerCase() === 'linked' ? !notYet.has(r.nodeId) : same(params.status, state(r.nodeId))) && same(params.kind, r.issueType) && wantsId(params.ids, r.nodeId));
      const types = tally(j.rows.meta, (r) => r.issueType); const runs = dryRunsOf(env); const inJira = total - j.notYet.length;
      return {
        label: `Jira status (${plural(total, 'work item')})`,
        text: [
          `${total} work items would go to Jira project ${m.projectKey}: ${types.map((t) => `${t.value} ${t.label}`).join(', ')}.`,
          `${inJira} are linked to a Jira item, ${j.notYet.length} are not in Jira yet, ${j.changed.length} changed since they were last pushed.`,
          v.errors.length ? `${plural(v.errors.length, 'problem')} would stop an import: ${v.errors.slice(0, 5).map((e) => clip(e.message, 160)).join(' ')}` : 'No problem would stop an import.',
          v.warnings.length ? `${plural(v.warnings.length, 'warning')}: ${v.warnings.slice(0, 4).map((w) => clip(w, 200)).join(' ')}` : '',
          runs.length ? `Latest practice run (nothing written): ${dayOr(runs[0].at)}${runs[0].used ? ', then pushed' : ', not pushed'}.` : 'No practice run has been made.',
          params.status || params.kind || params.ids?.length ? `Matching (${hit.length}):` : 'Work items:',
          lines(hit.map((r) => `${r.nodeId} ${r.issueType}: ${clip(r.summary, 110)}, ${state(r.nodeId)}${links.get(r.nodeId) ? ` (${links.get(r.nodeId)!.jiraKey})` : ''}`), max, 'more work items'),
        ].filter(Boolean).join('\n'),
        visuals: {
          summary: stats([{ label: 'Work items for Jira', value: total }, { label: 'In Jira', value: inJira, tone: inJira ? 'green' : 'neutral' }, { label: 'Not in Jira yet', value: j.notYet.length, tone: j.notYet.length ? 'amber' : 'green' }, { label: 'Changed since pushed', value: j.changed.length, tone: j.changed.length ? 'amber' : 'neutral' }]),
          byType: bars('Work items for Jira by type', types.map((t) => datum(t.label, t.value)), { unit: 'work items' }),
          ...(inJira ? { ring: ring('In Jira?', [datum('In Jira', inJira - j.changed.length, { tone: 'green' }), datum('Changed since pushed', j.changed.length, { tone: 'amber' }), datum('Not in Jira yet', j.notYet.length, { tone: 'neutral' })], { value: String(total), label: 'work items' }) } : {}),
          list: items(hit.flatMap((r) => itemOf(g, r.nodeId, `${r.issueType}, ${state(r.nodeId)}`)), { title: 'Work items', max }),
        },
        refs: [where, ...hit.slice(0, 8).flatMap((r) => { const n = g.get(r.nodeId); return n ? [asRef(n)] : []; })],
      };
    },
  }),
  area({
    id: 'jira.pushes', title: 'Pushes to Jira',
    describe: 'Every push to Jira from this project: when, how many items were created, updated, skipped and failed, and whether it was rolled back. Pick it for "what has been pushed to Jira". Reads since (an ISO date) and limit (default 10).',
    tables: JIRA_TABLES, none: 'Nothing has been pushed to Jira from this project.', available: (env) => rowsIn(env, 'jira_pushes') > 0,
    run(env, params) {
      const max = rowsWanted(params, 10, 40); const where = screen(env, 'jira', 'Jira');
      const hit = pushesOf(env).filter((p) => after(params.since, p.pushedAt));
      if (!hit.length) return nothing('Pushes to Jira (none)', 'No push matched.', [where]);
      const sum = (f: (p: (typeof hit)[number]) => number) => hit.filter((p) => !p.rolledBack).reduce((n, p) => n + f(p), 0);
      return {
        label: `Pushes to Jira (${hit.length})`,
        text: [`${plural(hit.length, 'push', 'pushes')} to Jira; ${sum((p) => p.created)} items created and ${sum((p) => p.updated)} updated by the pushes that still stand.`, lines(hit.map((p) => `${dayOr(p.pushedAt)}: ${p.created} created, ${p.updated} updated, ${p.skipped ?? 0} skipped, ${p.failed.length} failed${p.rolledBack ? ', rolled back' : ''}${p.failed.length ? `. Failed: ${p.failed.slice(0, 5).map((f) => f.nodeId).join(', ')}` : ''}`), max, 'more pushes')].join('\n'),
        visuals: { summary: stats([{ label: 'Pushes', value: hit.length }, { label: 'Created', value: sum((p) => p.created), tone: 'green' }, { label: 'Updated', value: sum((p) => p.updated) }, { label: 'Failed', value: sum((p) => p.failed.length), tone: sum((p) => p.failed.length) ? 'red' : 'green' }]), table: table([{ key: 'date', label: 'Date' }, { key: 'created', label: 'Created', align: 'right' }, { key: 'updated', label: 'Updated', align: 'right' }, { key: 'failed', label: 'Failed', align: 'right' }, { key: 'state', label: 'State' }], hit.map((p) => ({ date: dayOr(p.pushedAt), created: p.created, updated: p.updated, failed: p.failed.length, state: p.rolledBack ? 'Rolled back' : 'Stands' })), { title: 'Pushes to Jira', max }) },
        refs: [where],
      };
    },
  }),
  area({
    id: 'share.packs', title: 'Packs and replies',
    describe: 'Packs of questions, assumptions and decisions prepared for the roles and parties who must answer: what is in each, whether it was exported, when a reply is wanted by, and what replies came back. Pick it for "what was shared and who replied". Reads status ("prepared" for no reply, "reply imported" or "closed"), q (a role, party or word), ids (pack ids or question ids), since and limit (default 12).',
    tables: PACK_TABLES, none: 'No pack has been prepared for anyone yet.', available: (env) => rowsIn(env, 'share_packs') > 0,
    run(env, params) {
      const max = rowsWanted(params, 12, 40); const where = screen(env, 'share', 'Share'); const today = todayOf(env);
      const hit = packsOf(env).filter((p) => same(params.status, p.status, PACK_STATE[p.status]) && holdsText(params.q, p.title, p.audienceLabel, p.kind) && wantsId(params.ids, p.id, ...p.items.map((i) => i.ref)) && after(params.since, p.createdAt));
      if (!hit.length) return nothing('Packs and replies (none)', packsOf(env).length ? 'No pack matched.' : 'No pack has been prepared yet.', [where]);
      const back = (id: string) => repliesOf(env).get(id) ?? []; const out = exportsOf(env); const n = (s: string) => hit.filter((p) => p.status === s).length;
      const answers = hit.flatMap((p) => back(p.id).flatMap((i) => i.rows.filter((r) => r.reply?.trim()).map((r) => ({ p, i, r }))));
      return {
        label: `Packs and replies (${plural(hit.length, 'pack')})`,
        text: [`${plural(hit.length, 'pack')} prepared. ${n('prepared')} with no reply imported, ${n('reply-imported')} with a reply, ${n('closed')} closed. The app prepares and exports packs; a person sends them.`,
          lines(hit.map((p) => `${p.id} for ${p.audienceLabel}: ${clip(p.title, 100)}. Prepared ${dayOr(p.createdAt)}, ${out.get(p.id) ? `last exported ${dayOr(out.get(p.id))}` : 'not exported yet'}. ${plural(p.items.length, 'item')}: ${p.items.slice(0, 12).map((i) => i.ref).join(', ')}. ${p.replyBy ? `Reply wanted by ${dayOr(p.replyBy)}${p.status === 'prepared' && p.replyBy.slice(0, 10) < today ? ', a date that has passed' : ''}. ` : ''}${PACK_STATE[p.status]}.`), max, 'more packs'),
          answers.length ? 'Replies:' : '', lines(answers.map(({ p, i, r }) => `${p.id} ${r.ref}, imported ${dayOr(i.importedAt)}${r.appliedAt ? ', applied' : ', not applied yet'}: ${clip(r.reply, 200)}`), 15, 'more replies')].filter(Boolean).join('\n'),
        visuals: {
          summary: stats([{ label: 'Packs prepared', value: hit.length }, { label: 'With no reply yet', value: n('prepared'), tone: n('prepared') ? 'amber' : 'green' }, { label: 'With a reply', value: n('reply-imported'), tone: 'green' }]),
          table: table([{ key: 'pack', label: 'Pack' }, { key: 'who', label: 'For' }, { key: 'items', label: 'Items', align: 'right' }, { key: 'made', label: 'Prepared' }, { key: 'exported', label: 'Exported' }, { key: 'by', label: 'Reply wanted by' }, { key: 'state', label: 'Reply' }], hit.map((p) => ({ pack: p.id, who: clip(p.audienceLabel, 60), items: p.items.length, made: dayOr(p.createdAt), exported: out.get(p.id) ? dayOr(out.get(p.id)) : 'Not yet', by: p.replyBy ? dayOr(p.replyBy) : null, state: PACK_STATE[p.status] })), { title: 'Packs', max }),
        },
        refs: [where],
      };
    },
  }),
  area({
    id: 'share.offers', title: 'Who still needs a pack',
    describe: 'The roles and parties a pack could be prepared for now, with how many items each would be asked and how many of those are blocking. Pick it for "who should we ask next", "who needs to answer something". Reads q (a role or party), kind (a kind of pack such as questions, assumptions, decisions, partner) and limit (default 15).',
    tables: PACK_TABLES, none: 'There is nothing to ask anyone yet.', available: (env) => liveItems(env, 'question') > 0,
    run(env, params) {
      const max = rowsWanted(params, 15, 40); const where = screen(env, 'share', 'Share');
      const all = packOffers(graphOf(env), packsOf(env)).flatMap((o) => o.audiences.map((a) => ({ o, a })));
      const hit = all.filter(({ o, a }) => same(params.kind, o.kind, o.title) && holdsText(params.q, a.label, o.title)).sort((x, y) => y.a.blocking - x.a.blocking || y.a.items - x.a.items || x.a.label.localeCompare(y.a.label));
      if (!hit.length) return nothing('Who still needs a pack (nobody)', 'There is nothing to ask that matches.', [where]);
      return {
        label: `Who still needs a pack (${plural(new Set(hit.map((h) => h.a.label)).size, 'role or party', 'roles and parties')})`,
        text: lines(hit.map(({ o, a }) => `${a.label}: ${o.title}, ${plural(a.items, 'item')}, ${a.blocking} blocking${a.alreadyOut?.length ? `, ${a.alreadyOut.length} already in a pack` : ''}`), max),
        visuals: { table: table([{ key: 'who', label: 'For' }, { key: 'kind', label: 'Pack' }, { key: 'items', label: 'Items', align: 'right' }, { key: 'blocking', label: 'Blocking', align: 'right' }, { key: 'out', label: 'Already in a pack', align: 'right' }], hit.map(({ o, a }) => ({ who: clip(a.label, 70), kind: words(o.title), items: a.items, blocking: a.blocking, out: a.alreadyOut?.length ?? 0 })), { title: 'Packs that could be prepared', max }) },
        refs: [where],
      };
    },
  }),
];
