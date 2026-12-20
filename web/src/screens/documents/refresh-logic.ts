// Pure helpers behind Documents > Refresh documents (Refresh.tsx): the banner line, which step leads, the wording of
// version steps, counts and causes, where a cause links to, and the delta filters. No React, no API.
import type { BlockDelta, Cause, DeltaKind, DocDelta, DocImpact, RefreshPlan } from '@shared/refresh.ts';

export const KIND_LABEL: Record<DeltaKind, string> = { added: 'Added', removed: 'Removed', changed: 'Changed' };
export const KIND_TONE: Record<DeltaKind, 'green' | 'red' | 'amber'> = { added: 'green', removed: 'red', changed: 'amber' };

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The banner over the document library, or undefined when there is nothing to say. */
export function bannerText(plan: RefreshPlan | undefined): string | undefined {
  if (!plan) return undefined;
  const changed = plan.docs.filter((d) => d.status === 'changed').length;
  const fresh = plan.docs.filter((d) => d.status === 'new').length;
  if (plan.firstSave) return fresh === plan.docs.length ? 'No document has a saved version yet. Save a starting version so later changes can be tracked.' : `${fresh} of ${plan.docs.length} documents have never been saved. Save a starting version so later changes can be tracked.`;
  if (changed) return `${plural(changed, 'document')} changed since ${changed === 1 ? 'its' : 'their'} last saved version${fresh ? `, and ${fresh} never saved` : ''}.`;
  if (fresh) return `${plural(fresh, 'document')} ${fresh === 1 ? 'has' : 'have'} never been saved.`;
  return undefined;
}

export type Lead = 'first-save' | 'redraft' | 'approve' | 'stage' | 'save' | 'up-to-date';

/** What the page leads with: a starting version, re-drafting, approving a re-draft, saving, or nothing to do. */
export function leadStep(plan: RefreshPlan): Lead {
  if (plan.firstSave) return 'first-save';
  const docs = plan.redraft.find((r) => r.stage === 'documents');
  if (docs?.sections?.length) return 'redraft';
  if (docs?.awaitingApproval) return 'approve';
  if (plan.redraft.length) return 'stage';
  return toSave(plan).length ? 'save' : 'up-to-date';
}

/** Documents a refresh would save: changed ones and ones never saved. Changed first, then new, by title. */
export function toSave(plan: RefreshPlan): DocImpact[] {
  return plan.docs.filter((d) => d.status !== 'unchanged');
}

const STATUS_ORDER: Record<DocImpact['status'], number> = { changed: 0, new: 1, unchanged: 2 };
export function sortImpacts(docs: DocImpact[]): DocImpact[] {
  return [...docs].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || (b.counts.added + b.counts.removed + b.counts.changed) - (a.counts.added + a.counts.removed + a.counts.changed) || a.title.localeCompare(b.title));
}

export const STATUS_LABEL: Record<DocImpact['status'], string> = { changed: 'Changed', new: 'Never saved', unchanged: 'Up to date' };

/** "v3 → v4", or "First saved version (v1)". */
export function versionStep(d: Pick<DocDelta, 'fromVersion' | 'toVersion'>): string {
  return d.fromVersion ? `v${d.fromVersion} → v${d.toVersion}` : `First saved version (v${d.toVersion})`;
}

/** "3 changed, 1 added, 2 removed", leaving out the zeros; "No wording changed" when all three are zero. */
export function countsText(c: { added: number; removed: number; changed: number }): string {
  const parts = [c.changed && `${c.changed} changed`, c.added && `${c.added} added`, c.removed && `${c.removed} removed`].filter(Boolean);
  return parts.length ? parts.join(', ') : 'No wording changed';
}

export function totals(docs: { counts: { added: number; removed: number; changed: number } }[]): { added: number; removed: number; changed: number } {
  return docs.reduce((a, d) => ({ added: a.added + d.counts.added, removed: a.removed + d.counts.removed, changed: a.changed + d.counts.changed }), { added: 0, removed: 0, changed: 0 });
}

const ITEM_ID = /^[A-Z]{1,4}-[A-Za-z0-9.]*[0-9][A-Za-z0-9]*$/;
export type CauseTarget = { kind: 'trace'; id: string } | { kind: 'href'; href: string } | { kind: 'none' };

/** Where a cause chip goes: an item opens its trace; a ripple the Change screen; a stage its screen; a new input Intake. */
export function causeTarget(projectKey: string, c: Cause): CauseTarget {
  if (c.kind === 'ripple') return { kind: 'href', href: `#/p/${projectKey}/change` };
  if (c.kind === 'stage') return { kind: 'href', href: `#/p/${projectKey}/${c.id}` };
  if (c.kind === 'new-input') return { kind: 'href', href: `#/p/${projectKey}/intake` };
  if (ITEM_ID.test(c.id)) return { kind: 'trace', id: c.id };
  return { kind: 'none' };
}

/** The short label on a cause chip: the item id, or a word for causes that have none. */
export function causeLabel(c: Cause): string {
  if (ITEM_ID.test(c.id)) return c.id;
  return ({ ripple: 'New source version', stage: 'Stage', 'new-input': 'New input', 'flow-edit': 'Flow', 'item-edit': 'Item', answer: 'Answer', 'stale-item': 'Out of date', other: c.id === 'calendar' ? 'Calendar' : 'Edit' } as Record<Cause['kind'], string>)[c.kind];
}

export const CAUSE_TONE: Record<Cause['kind'], 'amber' | 'teal' | 'red' | undefined> = {
  'stale-item': 'amber', ripple: 'teal', 'flow-edit': 'teal', 'item-edit': 'teal', answer: 'teal', stage: undefined, 'new-input': 'amber', other: undefined,
};

export interface DeltaFilter { doc: string; kind: DeltaKind | 'all'; q?: string }

/** Documents of a batch with only the deltas the filter keeps; a document with none left is dropped (unless no kind or text filter). */
export function filterDocs(docs: DocDelta[], f: DeltaFilter): DocDelta[] {
  const q = (f.q ?? '').trim().toLowerCase();
  const keep = (d: BlockDelta) => (f.kind === 'all' || d.kind === f.kind)
    && (!q || `${d.section}\n${d.before ?? ''}\n${d.after ?? ''}\n${d.refs.join(' ')}`.toLowerCase().includes(q));
  return docs
    .filter((d) => f.doc === 'all' || d.type === f.doc)
    .map((d) => ({ ...d, deltas: d.deltas.filter(keep) }))
    .filter((d) => d.deltas.length > 0 || (f.kind === 'all' && !q));
}

/** Kinds present in a list of documents, for the filter buttons (each with its count). */
export function kindCounts(docs: DocDelta[]): Record<DeltaKind, number> {
  const out: Record<DeltaKind, number> = { added: 0, removed: 0, changed: 0 };
  for (const d of docs) for (const x of d.deltas) out[x.kind]++;
  return out;
}

const fmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
export function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : fmt.format(d);
}

/** The headline of one refresh in the list: "12 Dec 2026, 14:05 · 9 documents · Arlo Author". */
export function batchHeadline(b: { at: string; docs: number; by: string }): string {
  return `${when(b.at)} · ${plural(b.docs, 'document')} · ${b.by}`;
}

/** The note as a person reads it: without the "Refresh: " the server puts in front of every refresh note. */
export function readableNote(note: string): string {
  return note.replace(/^Refresh:\s*/, '').replace(/^starting version$/, 'Starting version');
}

/** One line for the redraft step: "Validation Rules: REQ-003 changed after this section was drafted." */
export function sectionLine(s: { heading: string; why: string }): string {
  return `${s.heading.replace(/^\d+(\.\d+)*\.?\s+/, '')}: ${s.why}`;
}
