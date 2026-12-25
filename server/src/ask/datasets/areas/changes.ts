// Changes and decisions: new document versions and what they touched, items out of date, proposed edits, the decision
// trail, removed items, and what a document refresh would do. Same calls as the Change, Decisions, Governance and
// Documents > Refresh screens.
//
// Decision privacy (shared/decisions.ts, "PRIVACY AND NAMES"): speakers appear only as role placeholders. A transcript
// whose staff names were not removed is refused by the trail, so nothing read from one is shown here either. Who
// accepted, dismissed, approved, uploaded or removed something is left out: the date is enough for an answer.
import type { DecisionProposal } from '../../../../../shared/decisions.ts';
import type { Ripple } from '../../../../../shared/types.ts';
import { presentChange, presentSummaries } from '../../../changes/plan.ts';
import { listChanges } from '../../../changes/store.ts';
import { trailOf } from '../../../decisions/trail.ts';
import { listBatches, refreshPlan } from '../../../docs/refresh.ts';
import { generationsView } from '../../../generations/view.ts';
import { listRemoved } from '../../../graph/removal.ts';
import { listProposals } from '../../../pipeline/proposals.ts';
import { listRipples } from '../../../pipeline/ripple.ts';
import { presentRipple } from '../../../pipeline/ripple-live.ts';
import { asItem, asRef, bars, clip, items, plural, ring, stats, table, tally, words } from '../../lib.ts';
import type { AskEnv, AskParams, Dataset } from '../../types.ts';
import { after, area, datum, dayOr, graphOf, holdsText, lines, nothing, once, rowsIn, rowsWanted, said, same, screen, wantsId } from './common.ts';
import { itemOf } from './plan.ts';

const DOC_TABLES = ['doc_snapshots', 'doc_edits', 'doc_refresh_batches', 'ripples', 'question_drafts', 'jira_links'];
const docsOf = once('sourceDocs', (env) => new Map(env.ctx.repo.listDocs(env.project.id).map((d) => [d.id, d])));
const docName = (env: AskEnv, id: string) => docsOf(env).get(id)?.name ?? 'a source document';
const forDoc = (env: AskEnv, p: AskParams, id: string) => !p.doc?.trim() || id === p.doc || holdsText(p.doc, docName(env, id), docsOf(env).get(id)?.docType);
/** "version 2" in the question picks that version. */
const versionIn = (q?: string) => { const m = /\bv(?:ersion)?\s*(\d+)/i.exec(q ?? ''); return m ? Number(m[1]) : undefined; };

export const ripplesOf: (env: AskEnv) => Ripple[] = once('ripples', (env) => listRipples(env.ctx, env.project.id).map((r) => presentRipple(env.ctx, env.project.id, r)));
export const staleOf = once('stale', (env) => graphOf(env).nodes.filter((n) => n.status === 'stale'));
export const removedOf = once('removed', (env) => listRemoved(env.ctx.repo, env.ctx.db, env.project.id));
export interface DocNews { id: string; createdAt: string; status: string; summary: string; doc: { id: string; name: string; type: string; version: number; isNewVersion: boolean } }
/**
 * Every document added or replaced, newest first. The Change screen's own list, plus each newer version that has no
 * entry there (versions uploaded before that list existed), told from the document versions and the change review.
 */
export const changesOf: (env: AskEnv) => DocNews[] = once('docChanges', (env) => {
  const listed: DocNews[] = presentSummaries(env.ctx, env.project, listChanges(env.ctx.db, env.project.id));
  const extra = [...docsOf(env).values()].filter((d) => d.currentVersion > 1).flatMap((d) => env.ctx.repo.listDocVersions(d.id)
    .filter((v) => v.version > 1 && !listed.some((c) => c.doc.id === d.id && c.doc.version === v.version))
    .map((v): DocNews => {
      const r = ripplesOf(env).find((x) => x.docId === d.id && x.toVersion === v.version);
      return {
        id: v.id, createdAt: v.uploadedAt, status: !r ? 'not recorded' : r.state === 'dismissed' ? 'dismissed' : r.state === 'applied' ? 'done' : 'open',
        summary: r ? `${plural(r.requirementChanges.length, 'requirement change')}, ${plural(r.stale.length, 'item')} out of date at the time.` : 'No change review was recorded for this version.',
        doc: { id: d.id, name: d.name, type: d.docType, version: v.version, isNewVersion: true },
      };
    }));
  return [...listed, ...extra].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
});
export const hasNewDocs = (env: AskEnv) => rowsIn(env, 'doc_changes') > 0 || rowsIn(env, 'source_docs', 'current_version > 1') > 0;
export const trailFor = once('trail', (env) => {
  const t = trailOf(env.ctx, env.project.id);
  const refused = new Set(t.meetings.filter((m) => m.names !== 'removed').map((m) => m.docId));
  const shown = t.proposals.filter((p) => !p.cites.some((c) => refused.has(c.docId)));
  return { meetings: t.meetings, proposals: shown, withheld: t.proposals.length - shown.length, refused: refused.size };
});
const RIPPLE_STATE: Record<Ripple['state'], string> = { proposed: 'Waiting for review', approved: 'Approved, items being written again', applied: 'Applied', dismissed: 'Dismissed' };
const DECISION_STATE: Record<DecisionProposal['status'], string> = { proposed: 'Waiting for a person', accepted: 'Accepted', dismissed: 'Dismissed' };
const DECISION_KIND: Record<DecisionProposal['kind'], string> = { 'answer-question': 'Answer to a question', 'edit-requirement': 'Change to a requirement', 'new-question': 'New question', 'confirm-assumption': 'Assumption confirmed' };
const reqWord = { added: 'Added', changed: 'Changed', removed: 'Removed' } as const;

export const CHANGE_DATASETS: Dataset[] = [
  area({
    id: 'changes.documents', title: 'Source document changes',
    describe: 'Source documents uploaded or replaced since the project started, newest first, with what each one led to and whether that work is finished. Pick it for "what changed recently in the source documents". Reads doc (a document name), status ("open", "done", "dismissed" or "not recorded"), since (an ISO date), ids (change ids, for the steps of one change) and limit (default 12).',
    tables: ['doc_changes', ...DOC_TABLES, 'decision_proposals', 'decision_reads'], none: 'No source document has been added or replaced since the first intake.', available: hasNewDocs,
    run(env, params) {
      const max = rowsWanted(params, 12, 40); const where = screen(env, 'change', 'Change');
      const hit = changesOf(env).filter((c) => same(params.status, c.status) && after(params.since, c.createdAt) && wantsId(params.ids, c.id) && (!params.doc?.trim() || c.doc.id === params.doc || holdsText(params.doc, c.doc.name, c.doc.type)));
      if (!hit.length) return nothing('Source document changes (none)', 'No document change matched.', [where]);
      // the steps cost a full look at every document, so they are worked out only for changes asked for by id or document
      const steps = hit.length <= 2 && (params.ids?.length || params.doc) ? listChanges(env.ctx.db, env.project.id).filter((r) => hit.some((h) => h.id === r.id)).map((r) => presentChange(env.ctx, env.project, r)) : [];
      return {
        label: `Source document changes (${hit.length})`,
        text: [lines(hit.map((c) => `${dayOr(c.createdAt)}: ${c.doc.name}, version ${c.doc.version} (${c.doc.isNewVersion ? 'a new version' : 'a new document'}), ${c.status}. ${c.summary}`), max, 'more changes'),
          ...steps.flatMap((s) => [`Steps for ${s.doc.name}, version ${s.doc.version}:`, ...s.steps.map((x) => `${x.title}: ${x.state}. ${clip(x.detail, 200)}`), s.affected.length ? `Documents affected: ${s.affected.slice(0, 12).map((a) => a.title).join(', ')}.` : ''])].filter(Boolean).join('\n'),
        visuals: { table: table([{ key: 'date', label: 'Date' }, { key: 'doc', label: 'Document' }, { key: 'version', label: 'Version', align: 'right' }, { key: 'what', label: 'What it led to' }, { key: 'status', label: 'Status' }], hit.map((c) => ({ date: dayOr(c.createdAt), doc: clip(c.doc.name, 80), version: c.doc.version, what: clip(c.summary, 140), status: words(c.status) })), { title: 'Source document changes', max }) },
        refs: [where],
      };
    },
  }),
  area({
    id: 'changes.ripples', title: 'What a new version changed',
    describe: 'For each new version of a source document: requirements added, changed and removed with the wording before and after, the items that went out of date because of it, and whether a person has reviewed the change. Pick it for "what did version 2 of the BRD change" or "what is waiting on a change review". Reads doc (a document name or type), q ("version 2"), status ("proposed" for waiting, "approved", "applied" or "dismissed"), ids (item ids the change touched), since and limit (requirement changes listed, default 15).',
    tables: ['ripples', 'jira_links'], none: 'No source document has a newer version, so nothing has changed since it was read.', available: (env) => rowsIn(env, 'ripples') > 0,
    run(env, params) {
      const g = graphOf(env); const max = rowsWanted(params, 15, 40); const where = screen(env, 'change', 'Change'); const v = versionIn(params.q);
      const hit = ripplesOf(env).filter((r) => forDoc(env, params, r.docId) && (v === undefined || r.toVersion === v) && same(params.status, r.state, RIPPLE_STATE[r.state], r.state === 'proposed' ? 'waiting' : undefined) && after(params.since, r.createdAt)
        && (!params.ids?.length || r.stale.some((s) => wantsId(params.ids, s.nodeId)) || r.requirementChanges.some((c) => !!c.nodeId && wantsId(params.ids, c.nodeId))));
      if (!hit.length) return nothing('What a new version changed (none)', 'No version change matched.', [where]);
      const reqs = hit.flatMap((r) => r.requirementChanges.map((c) => ({ r, c }))); const stale = hit.flatMap((r) => r.stale);
      const n = (c: string) => reqs.filter((x) => x.c.change === c).length;
      return {
        label: `What a new version changed (${plural(hit.length, 'version change')}, ${plural(reqs.length, 'requirement')})`,
        text: hit.slice(0, 8).flatMap((r) => [
          `${docName(env, r.docId)}, version ${r.fromVersion} to version ${r.toVersion}, on ${dayOr(r.createdAt)}. ${RIPPLE_STATE[r.state]}.`,
          `Sentences: ${r.diff.added} added, ${r.diff.changed} changed, ${r.diff.removed} removed, ${r.diff.same} the same.`,
          `${plural(r.requirementChanges.length, 'requirement change')}:`,
          lines(r.requirementChanges.map((c) => `${reqWord[c.change]}${c.nodeId ? ` ${c.nodeId}` : ''}${c.ref ? ` (${c.ref} in the document)` : ''}: ${c.before ? `Before: ${said(c.before, 170)} ` : ''}${c.after ? `After: ${said(c.after, 170)} ` : ''}${c.reason ?? ''}`.trim()), max, 'more requirement changes'),
          `Out of date because of it: ${r.stale.length} items (${tally(r.stale, (s) => words(s.kind)).map((t) => `${t.value} ${t.label.toLowerCase()}`).join(', ') || 'none'}), ${r.staleDocs.length} documents.`,
          lines(r.stale.map((s) => `${s.nodeId} ${clip(s.title, 90)}: ${clip(s.reason, 130)}`), 12, 'more items'),
          r.checkByHand?.length ? `${plural(r.checkByHand.length, 'more item')} to check by hand.` : '',
        ]).filter(Boolean).join('\n'),
        visuals: {
          summary: stats([{ label: 'Requirements added', value: n('added'), tone: 'green' }, { label: 'Changed', value: n('changed'), tone: 'amber' }, { label: 'Removed', value: n('removed'), tone: 'red' }, { label: 'Items out of date because of it', value: stale.length }]),
          requirements: table([{ key: 'id', label: 'Id', ids: true }, { key: 'change', label: 'Change' }, { key: 'before', label: 'Before' }, { key: 'after', label: 'After' }], reqs.map(({ c }) => ({ id: c.nodeId && g.get(c.nodeId) ? c.nodeId : null, change: reqWord[c.change], before: c.before ? clip(c.before, 150) : null, after: c.after ? clip(c.after, 150) : null })), { title: 'Requirement changes', max }),
          ...(stale.length ? { stale: bars('Items out of date because of the change', tally(stale, (s) => words(s.kind)).map((t) => datum(t.label, t.value, { tone: 'amber' })), { unit: 'items' }), list: items(stale.flatMap((s) => itemOf(g, s.nodeId, clip(s.reason, 110))), { title: 'Items the change touched', max }) } : {}),
        },
        refs: [where, ...[...new Set([...reqs.flatMap((x) => x.c.nodeId ?? []), ...stale.map((s) => s.nodeId)])].slice(0, 12).flatMap((id) => { const x = g.get(id); return x ? [asRef(x)] : []; })],
      };
    },
  }),
  area({
    id: 'changes.stale', title: 'Items out of date',
    describe: 'Items marked out of date because something they came from changed, with the reason for each. Pick it for "which items went stale", "what needs to be done again". Reads kind (requirement, backlog, test, component, section ...), q (words in the title or reason), ids and limit (default 15).',
    none: 'No item is out of date.', available: (env) => !!env.ctx.db.prepare("select 1 from nodes where project_id = ? and status = 'stale' limit 1").get(env.project.id),
    run(env, params) {
      const max = rowsWanted(params, 15, 60); const where = screen(env, 'change', 'Change');
      const hit = staleOf(env).filter((n) => same(params.kind, n.kind, (n.data as { type?: string } | undefined)?.type) && holdsText(params.q, n.title, n.staleReason) && wantsId(params.ids, n.id));
      if (!hit.length) return nothing('Items out of date (none)', staleOf(env).length ? 'No out-of-date item matched.' : 'No item is out of date.', [where]);
      const by = tally(hit, (n) => words(n.kind));
      return {
        label: `Items out of date (${hit.length})`,
        text: [`${plural(hit.length, 'item is', 'items are')} out of date: ${by.map((b) => `${b.value} ${b.label.toLowerCase()}`).join(', ')}.`, lines(hit.map((n) => `${n.id} (${n.kind}) ${clip(n.title, 110)}${n.staleReason ? `: ${clip(n.staleReason, 150)}` : ''}`), max, 'more items')].join('\n'),
        visuals: { byKind: bars('Items out of date by kind', by.map((b) => datum(b.label, b.value, { tone: 'amber' })), { unit: 'items' }), list: items(hit.map((n) => asItem(n, n.staleReason ? clip(n.staleReason, 120) : undefined)), { title: 'Items out of date', max }) },
        refs: [where, ...hit.slice(0, 12).map(asRef)],
      };
    },
  }),
  area({
    id: 'changes.proposals', title: 'Proposed replacements',
    describe: 'New wording the model proposed for items a person had edited, kept aside until someone accepts or dismisses it. Reads status ("open", "accepted", "dismissed" or "all"; default open), ids and limit (default 12).',
    tables: ['proposals'], none: 'No replacement has been proposed for an edited item.', available: (env) => rowsIn(env, 'proposals') > 0,
    run(env, params) {
      const g = graphOf(env); const max = rowsWanted(params, 12, 40); const where = screen(env, 'change', 'Change');
      const wanted = params.status?.trim().toLowerCase() || 'open';
      const all = listProposals(env.ctx, env.project.id, 'all');
      const hit = all.filter((p) => (wanted === 'all' || same(wanted, p.state)) && wantsId(params.ids, p.nodeId));
      if (!hit.length) return nothing('Proposed replacements (none waiting)', `None matched. In all: ${tally(all, (p) => p.state).map((t) => `${t.value} ${t.label}`).join(', ')}.`, [where]);
      return {
        label: `Proposed replacements (${hit.length})`,
        text: lines(hit.map((p) => `${p.nodeId} (${p.state}, ${dayOr(p.createdAt)}): now "${clip(g.get(p.nodeId)?.title, 120)}", proposed "${clip((p.proposed as { title?: string }).title, 120)}"`), max),
        visuals: { list: items(hit.flatMap((p) => itemOf(g, p.nodeId, `${words(p.state)}. Proposed: ${clip((p.proposed as { title?: string }).title, 100)}`)), { title: 'Items with a proposed replacement', max }) },
        refs: [where, ...hit.slice(0, 10).flatMap((p) => { const n = g.get(p.nodeId); return n ? [asRef(n)] : []; })],
      };
    },
  }),
  area({
    id: 'decisions.trail', title: 'Decision trail',
    describe: 'What meetings settled: each answer, requirement change, new question or confirmed assumption found in a transcript or meeting notes, whether a person has accepted it, and the words it came from. Speakers are shown by role, never by name. Pick it for "what decisions were made", "what did we agree in the meeting". Reads status ("accepted", "proposed" for waiting, or "dismissed"), kind ("answer question", "edit requirement", "new question" or "confirm assumption"), q (words), doc (a meeting document), ids (item ids decided on), since (meeting date) and limit (default 12).',
    tables: ['decision_proposals', 'decision_reads'], none: 'No meeting notes or transcript has been read for decisions yet.', available: (env) => rowsIn(env, 'decision_proposals') > 0 || rowsIn(env, 'decision_reads') > 0,
    run(env, params) {
      const t = trailFor(env); const g = graphOf(env); const max = rowsWanted(params, 12, 40); const where = screen(env, 'decisions', 'Decisions');
      const held = t.refused ? `${plural(t.refused, 'meeting document')} still ${t.refused === 1 ? 'holds' : 'hold'} staff names, so nothing from ${t.refused === 1 ? 'it' : 'them'} is shown here.` : '';
      const hit = t.proposals.filter((p) => same(params.status, p.status, DECISION_STATE[p.status], p.status === 'proposed' ? 'waiting' : undefined) && same(params.kind, p.kind, DECISION_KIND[p.kind]) && holdsText(params.q, p.summary, p.proposed, p.acceptedText, p.target?.text, p.target?.id)
        && wantsId(params.ids, p.target?.id ?? '', p.relatedId ?? '') && (!params.since || after(params.since, p.meetingDate ?? p.decidedAt)) && (!params.doc?.trim() || p.cites.some((c) => c.docId === params.doc || holdsText(params.doc, c.docName))));
      if (!hit.length) return nothing('Decision trail (none)', `${t.proposals.length ? 'No decision matched.' : 'The meeting documents read so far settled nothing.'} ${held}`.trim(), [where]);
      const n = (s: string) => hit.filter((p) => p.status === s).length;
      const first = hit.find((p) => p.cites.length)?.cites[0];
      return {
        label: `Decision trail (${plural(hit.length, 'decision')} from ${plural(t.meetings.length, 'meeting document')})`,
        text: [`${n('accepted')} accepted and recorded, ${n('proposed')} waiting for a person, ${n('dismissed')} dismissed. A waiting one is a suggestion, not a decision yet. ${held}`.trim(),
          lines(hit.map((p) => `${DECISION_STATE[p.status]}${p.decidedAt ? ` on ${dayOr(p.decidedAt)}` : ''}: ${DECISION_KIND[p.kind]}${p.target ? ` ${p.target.id}` : ''}${p.meetingDate ? `, meeting of ${dayOr(p.meetingDate)}` : ''}. ${said(p.acceptedText || p.summary, 260)}${p.cites[0] ? ` Said${p.cites[0].speaker ? ` by ${p.cites[0].speaker}` : ''}: "${clip(p.cites[0].text, 180)}" (${p.cites[0].docName})` : ''}`), max, 'more decisions')].join('\n'),
        visuals: {
          summary: stats([{ label: 'Accepted', value: n('accepted'), tone: 'green' }, { label: 'Waiting for a person', value: n('proposed'), tone: n('proposed') ? 'amber' : 'neutral' }, { label: 'Dismissed', value: n('dismissed') }]),
          table: table([{ key: 'id', label: 'Item', ids: true }, { key: 'what', label: 'Decision' }, { key: 'kind', label: 'Type' }, { key: 'date', label: 'Meeting' }, { key: 'state', label: 'State' }], hit.map((p) => ({ id: p.target && g.get(p.target.id) ? p.target.id : null, what: clip(p.acceptedText || p.summary, 170), kind: DECISION_KIND[p.kind], date: p.meetingDate ? dayOr(p.meetingDate) : null, state: DECISION_STATE[p.status] })), { title: 'Decisions found in meetings', max }),
          ...(first ? { quote: { type: 'quote' as const, text: clip(first.text, 400), docName: first.docName, ...(first.speaker ? { section: first.speaker } : {}) } } : {}),
        },
        refs: [where, ...hit.slice(0, 10).flatMap((p) => { const x = p.target ? g.get(p.target.id) : undefined; return x ? [asRef(x)] : []; })],
      };
    },
  }),
  area({
    id: 'changes.removed', title: 'Removed items',
    describe: 'Items a person removed, newest first, with the date and the reason given. They are kept and can be restored. Reads kind (requirement, backlog, test ...), q (words), since (an ISO date), ids and limit (default 15).',
    tables: ['removals', 'jira_links'], none: 'Nothing has been removed.', available: (env) => !!env.ctx.db.prepare("select 1 from nodes where project_id = ? and status = 'retired' limit 1").get(env.project.id),
    run(env, params) {
      const max = rowsWanted(params, 15, 60); const where = screen(env, 'governance', 'Governance, Removed items');
      const hit = removedOf(env).filter((r) => same(params.kind, r.kind) && holdsText(params.q, r.title, r.reason) && after(params.since, r.removedAt) && wantsId(params.ids, r.id));
      if (!hit.length) return nothing('Removed items (none)', removedOf(env).length ? 'No removed item matched.' : 'Nothing has been removed.', [where]);
      const by = tally(hit, (r) => words(r.kind));
      return {
        label: `Removed items (${hit.length})`,
        text: [`${plural(hit.length, 'item')} removed: ${by.map((b) => `${b.value} ${b.label.toLowerCase()}`).join(', ')}. Each can be restored on the Governance screen.`, lines(hit.map((r) => `${r.id} (${r.kind}) ${clip(r.title, 110)}, removed ${dayOr(r.removedAt)}${r.reason ? `. Reason: ${clip(r.reason, 150)}` : ''}${r.jiraKey ? `. Still in Jira as ${r.jiraKey}` : ''}`), max, 'more items')].join('\n'),
        visuals: { byKind: bars('Removed items by kind', by.map((b) => datum(b.label, b.value)), { unit: 'items' }), table: table([{ key: 'id', label: 'Id' }, { key: 'title', label: 'Item' }, { key: 'date', label: 'Removed' }, { key: 'reason', label: 'Reason' }], hit.map((r) => ({ id: r.id, title: clip(r.title, 110), date: dayOr(r.removedAt), reason: r.reason ? clip(r.reason, 120) : null })), { title: 'Removed items', max }) },
        refs: [where],
      };
    },
  }),
  area({
    id: 'changes.refresh', title: 'What a document refresh would do',
    describe: 'Which documents the app writes have changed since they were last saved and why, which have never been saved, and what must be written again first; plus earlier refreshes. Pick it for "which documents are out of date", "do we need to refresh the documents". Reads status ("changed", "new" for never saved, or "unchanged") and limit (default 20).',
    tables: DOC_TABLES, none: 'There is nothing to write documents from yet.', available: (env) => !!env.ctx.db.prepare("select 1 from nodes where project_id = ? and status <> 'retired' limit 1").get(env.project.id),
    run(env, params) {
      const r = refreshOf(env); const max = rowsWanted(params, 20, 40); const where = screen(env, 'documents/refresh', 'Documents, Refresh');
      const batches = listBatches(env.ctx, env.project.id); const hit = r.docs.filter((d) => same(params.status, d.status, d.status === 'new' ? 'never saved' : undefined));
      const n = (s: string) => r.docs.filter((d) => d.status === s).length;
      const W = { changed: 'Changed', new: 'Never saved', unchanged: 'Up to date' } as const;
      return {
        label: `What a document refresh would do (${plural(r.docs.length, 'document')})`,
        text: [r.summary, lines(hit.map((d) => `${d.title}: ${W[d.status].toLowerCase()}${d.status === 'changed' ? ` since version ${d.lastVersion} (${d.counts.added} added, ${d.counts.changed} changed, ${d.counts.removed} removed). ${d.causes.slice(0, 3).map((c) => clip(c.text, 130)).join('; ')}` : ''}${d.redraft ? `. ${clip(d.redraft.text, 160)}` : ''}`), max, 'more documents'),
          batches.length ? `${plural(batches.length, 'refresh', 'refreshes')} so far, the latest on ${dayOr(batches[0].at)}.` : 'The documents have not been refreshed together yet.'].join('\n'),
        visuals: { ring: ring('Documents since they were last saved', [datum('Up to date', n('unchanged'), { tone: 'green' }), datum('Changed', n('changed'), { tone: 'amber' }), datum('Never saved', n('new'), { tone: 'neutral' })], { value: String(r.docs.length), label: 'documents' }), table: table([{ key: 'doc', label: 'Document' }, { key: 'state', label: 'State' }, { key: 'version', label: 'Last saved version', align: 'right' }], hit.map((d) => ({ doc: d.title, state: W[d.status], version: d.lastVersion || null })), { title: 'Documents', max }) },
        refs: [where],
      };
    },
  }),
  area({
    id: 'changes.techSpec', title: 'Technical Specification, old and new',
    describe: 'The drafted Technical Specification section by section against the earlier version it was based on: carried over, changed or new, with a note on what changed. Reads status ("carried", "changed" or "new"), q (words in the heading) and limit (default 25).',
    none: 'No Technical Specification section has been drafted.', available: (env) => !!env.ctx.db.prepare("select 1 from nodes where project_id = ? and kind = 'section' and status <> 'retired' limit 1").get(env.project.id),
    run(env, params) {
      const v = generationsView(env.ctx, env.project.id); const max = rowsWanted(params, 25, 40); const where = screen(env, 'documents/tech-spec', 'Documents, Technical Specification');
      const hit = v.sections.filter((s) => same(params.status, s.tag) && holdsText(params.q, s.heading));
      if (!hit.length) return nothing('Technical Specification sections (none)', 'No section matched.', [where]);
      const c = v.counts;
      return {
        label: `Technical Specification, old and new (${plural(hit.length, 'section')})`,
        text: [v.template ? `Compared with ${v.template.name}: ${c.carried} carried over, ${c.changed} changed, ${c.new} new. ${v.templateOnly.length ? `${plural(v.templateOnly.length, 'section')} of the earlier version ${v.templateOnly.length === 1 ? 'is' : 'are'} not in the draft: ${v.templateOnly.slice(0, 10).map((x) => x.heading).join(', ')}.` : ''}` : `${plural(v.sections.length, 'section')} drafted. No earlier version was uploaded to compare with.`,
          lines(hit.map((s) => `${s.id} ${clip(s.heading, 90)}: ${s.tag === 'carried' ? 'carried over' : s.tag}${s.stale ? ', out of date' : ''}${s.changeNote ? `. ${clip(s.changeNote, 200)}` : ''}`), max, 'more sections')].join('\n'),
        visuals: { ring: ring('Sections against the earlier version', [datum('Carried over', c.carried, { tone: 'green' }), datum('Changed', c.changed, { tone: 'amber' }), datum('New', c.new, { tone: 'teal' })], { value: String(v.sections.length), label: 'sections' }), table: table([{ key: 'id', label: 'Id', ids: true }, { key: 'heading', label: 'Section' }, { key: 'tag', label: 'Against the earlier version' }, { key: 'note', label: 'What changed' }], hit.map((s) => ({ id: s.id, heading: clip(s.heading, 80), tag: s.tag === 'carried' ? 'Carried over' : words(s.tag), note: s.changeNote ? clip(s.changeNote, 140) : null })), { title: 'Sections', max }) },
        refs: [where],
      };
    },
  }),
];
export const refreshOf = once('refreshPlan', (env) => refreshPlan(env.ctx, env.project.id));
