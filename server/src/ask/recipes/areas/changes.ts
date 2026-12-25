// Ready-made questions about changes and decisions.
import { dayOr, rowsIn } from '../../datasets/areas/common.ts';
import { changesOf, refreshOf, removedOf, ripplesOf, staleOf, trailFor } from '../../datasets/areas/changes.ts';
import { clip, plural } from '../../lib.ts';
import type { AskEnv } from '../../types.ts';
import { callout, pic, text, type AreaRecipe } from './common.ts';

const waitingRipples = (env: AskEnv) => rowsIn(env, 'ripples') > 0 && !!env.ctx.db.prepare("select 1 from ripples where project_id = ? and json_extract(ripple, '$.state') = 'proposed' limit 1").get(env.project.id);

export const CHANGE_RECIPES: AreaRecipe[] = [
  {
    id: 'changes.recent', category: 'changes', label: 'Recent source changes', question: 'What changed recently in the source documents?',
    reads: ['changes.documents', 'changes.ripples'], next: ['changes.version', 'changes.stale', 'changes.decisions'],
    answer(env, got) {
      const c = changesOf(env); const open = c.filter((x) => x.status === 'open').length;
      return [text(`**${plural(c.length, 'source document')} ${c.length === 1 ? 'was' : 'were'} added or replaced** since the first intake. The latest is ${clip(c[0].doc.name, 80)}, version ${c[0].doc.version}, on ${dayOr(c[0].createdAt)}. ${open} ${open === 1 ? 'still has' : 'still have'} work to finish.`), pic(got['changes.documents'], 'table'), pic(got['changes.ripples'], 'summary')];
    },
  },
  {
    id: 'changes.version', category: 'changes', label: 'What the new version changed', question: 'What did the new version of a source document change?',
    reads: ['changes.ripples'], next: ['changes.reviewWaiting', 'changes.stale', 'changes.recent'],
    answer(env, got) {
      const r = ripplesOf(env); const n = r.reduce((s, x) => s + x.requirementChanges.length, 0); const s = r.reduce((a, x) => a + x.stale.length, 0); const v = got['changes.ripples'];
      return [text(`${plural(r.length, 'new version')} changed **${plural(n, 'requirement')}**, which put **${plural(s, 'item')}** out of date at the time.`), pic(v, 'summary'), pic(v, 'requirements'), pic(v, 'stale')];
    },
  },
  {
    id: 'changes.reviewWaiting', category: 'changes', label: 'Waiting on a change review', question: 'What is waiting on a change review?', available: waitingRipples,
    reads: ['changes.ripples'], next: ['changes.version', 'changes.stale', 'changes.decisions'],
    answer(env, got) {
      const r = ripplesOf(env).filter((x) => x.state === 'proposed'); const s = r.reduce((a, x) => a + x.stale.length, 0);
      if (!r.length) return [text('No change is waiting for a review.')];
      return [text(`**${plural(r.length, 'document change is', 'document changes are')} waiting for a person to review.** Approving would mark ${plural(s, 'item')} out of date so they can be written again.`), pic(got['changes.ripples'], 'requirements'), pic(got['changes.ripples'], 'list')];
    },
  },
  {
    id: 'changes.decisions', category: 'changes', label: 'Decisions made', question: 'What decisions were made?',
    reads: ['decisions.trail'], next: ['changes.recent', 'people.waitingOn', 'plan.onHold'],
    answer(env, got) {
      const t = trailFor(env); const n = (s: string) => t.proposals.filter((p) => p.status === s).length; const r = got['decisions.trail'];
      return [
        text(`**${plural(n('accepted'), 'decision')} from meetings ${n('accepted') === 1 ? 'has' : 'have'} been accepted**, and ${n('proposed')} more ${n('proposed') === 1 ? 'was' : 'were'} found and ${n('proposed') === 1 ? 'waits' : 'wait'} for a person to accept or dismiss.`),
        pic(r, 'summary'), pic(r, 'table'), pic(r, 'quote'),
        !!t.refused && callout('amber', `${plural(t.refused, 'meeting document')} still ${t.refused === 1 ? 'holds' : 'hold'} staff names, so nothing from ${t.refused === 1 ? 'it' : 'them'} is shown.`),
      ];
    },
  },
  {
    id: 'changes.stale', category: 'changes', label: 'Items out of date', question: 'Which items are out of date because something changed?',
    reads: ['changes.stale'], next: ['changes.version', 'changes.documentsToRefresh', 'changes.recent'],
    answer: (env, got) => { const n = staleOf(env).length; return [text(`**${plural(n, 'item is', 'items are')} out of date** because something they came from changed.`), pic(got['changes.stale'], 'byKind'), pic(got['changes.stale'], 'list')]; },
  },
  {
    id: 'changes.removed', category: 'changes', label: 'What was removed?', question: 'What was removed?',
    reads: ['changes.removed'], next: ['changes.recent', 'changes.decisions', 'changes.stale'],
    answer: (env, got) => { const r = removedOf(env); return [text(`**${plural(r.length, 'item')} ${r.length === 1 ? 'has' : 'have'} been removed**, the latest on ${dayOr(r[0].removedAt)}. Each can be restored on the Governance screen.`), pic(got['changes.removed'], 'byKind'), pic(got['changes.removed'], 'table')]; },
  },
  {
    id: 'changes.documentsToRefresh', category: 'changes', label: 'Documents to save again', question: 'Which documents have changed since they were last saved?',
    available: (env) => rowsIn(env, 'doc_snapshots') > 0,
    reads: ['changes.refresh'], next: ['changes.stale', 'activity.documents', 'changes.recent'],
    answer: (env, got) => [text(refreshOf(env).summary), pic(got['changes.refresh'], 'ring'), pic(got['changes.refresh'], 'table')],
  },
];
