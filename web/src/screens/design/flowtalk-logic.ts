// Pure helpers behind "Talk to the diagram" on Design > Flows (FlowTalk.tsx): the wording of counts, who read the
// request, the documents line, unreachable steps, status chips, the accept toast and which edits are ticked.
import type { AcceptResult, FlowProposal } from '@shared/flowedit.ts';

export const PLACEHOLDER = 'Add a check for duplicate files after the file is received, in the Gateway lane';
export const MAX_REQUEST = 2000;

const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;

/** "1 removed, 1 added, 2 changed"; zeros left out. */
export function countsText(c: FlowProposal['counts']): string {
  const parts = [c.removed ? `${c.removed} removed` : '', c.added ? `${c.added} added` : '', c.changed ? `${c.changed} changed` : ''].filter(Boolean);
  return parts.length ? parts.join(', ') : 'No step changes';
}

export function readByText(r: FlowProposal['readBy']): string {
  return r === 'model' ? 'Read by the model' : 'Read by the plain-words reader';
}

/** "A, B and C". */
export function listText(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** "Changes 2 documents: Process Flows and High-Level Design, and the draw.io download." */
export function documentsText(docs: string[]): string {
  if (!docs.length) return 'No document reads differently with this change.';
  const drawio = docs.includes('Process Flows') ? ', and the draw.io download' : '';
  return `Changes ${n(docs.length, 'document')}: ${listText(docs)}${drawio}.`;
}

/** The label of a step in either version of the flow. */
export function stepName(p: Pick<FlowProposal, 'before' | 'after'>, id: string): string {
  return p.after.steps.find((s) => s.id === id)?.label ?? p.before.steps.find((s) => s.id === id)?.label ?? id;
}

/** "Nothing leads to 'Reject file' after this change." or undefined. */
export function unreachableText(p: Pick<FlowProposal, 'before' | 'after' | 'unreachable'>): string | undefined {
  if (!p.unreachable.length) return undefined;
  const names = p.unreachable.map((id) => `'${stepName(p, id)}'`);
  return `Nothing leads to ${listText(names)} after this change, so ${p.unreachable.length === 1 ? 'that step is' : 'those steps are'} cut off from the start of the flow.`;
}

export const STATUS: Record<FlowProposal['status'], { label: string; tone: 'teal' | 'green' | 'quiet' | 'amber' }> = {
  open: { label: 'Waiting for a decision', tone: 'teal' },
  accepted: { label: 'Accepted', tone: 'green' },
  dismissed: { label: 'Dismissed', tone: 'quiet' },
  outdated: { label: 'Out of date', tone: 'amber' },
};

/** Why the Propose button is off, or undefined when it can be pressed. */
export function proposeProblem(text: string, canEdit: boolean, whyNot: string): string | undefined {
  if (!canEdit) return whyNot;
  const t = text.trim();
  if (!t) return 'Type the change first.';
  if (t.length > MAX_REQUEST) return `Keep the request under ${MAX_REQUEST.toLocaleString('en')} characters.`;
  return undefined;
}

/** Why Accept is off for this proposal and these ticked edits, or undefined. */
export function acceptProblem(p: FlowProposal, ticked: Set<number>, canEdit: boolean, whyNot: string): string | undefined {
  if (!canEdit) return whyNot;
  if (p.status === 'outdated') return 'The flow changed since this proposal; make it again.';
  if (p.status !== 'open') return `This proposal was already ${p.status}.`;
  if (!p.edits.length) return 'Nothing in the request could be turned into a change to the flow.';
  if (!ticked.size) return 'Tick at least one change to accept.';
  return undefined;
}

/** Every edit ticked. */
export const allTicked = (p: FlowProposal): Set<number> => new Set(p.edits.map((_, i) => i));

/** The accept body: nothing when every edit is ticked, else the ticked ones in order. */
export function acceptBody(p: FlowProposal, ticked: Set<number>): { only?: number[] } {
  return ticked.size === p.edits.length ? {} : { only: [...ticked].sort((a, b) => a - b) };
}

/** "The flow is updated: 1 removed, 1 added. Accepted 2 of 3 changes." */
export function acceptToast(r: AcceptResult, offered: number): string {
  const took = r.proposal.edits.length;
  return `${r.proposal.flowTitle} is updated: ${countsText(r.proposal.counts).toLowerCase()}.${took < offered ? ` Accepted ${took} of ${offered} changes.` : ''} Every document that shows the flow has the new version.`;
}

/** The note under the picture when only some edits are ticked. */
export function subsetNote(p: FlowProposal, ticked: Set<number>): string | undefined {
  if (!p.edits.length || ticked.size === p.edits.length) return undefined;
  return `The drawing shows every proposed change; only the ${n(ticked.size, 'ticked change')} will be applied.`;
}

/** "S-12" for a sentence id "<version>:<index>". */
export function sentenceRef(id: string): string {
  const i = id.lastIndexOf(':');
  return i >= 0 ? `S-${id.slice(i + 1)}` : id;
}

/** The proposal to show open: the newest open one, if any. */
export function currentOpen(list: FlowProposal[]): FlowProposal | undefined {
  return list.filter((p) => p.status === 'open').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
}

/** The earlier proposals list: every one except the one on show. */
export const earlier = (list: FlowProposal[], shown?: string) => list.filter((p) => p.id !== shown);

/** When a proposal was made, short: "15 Dec, 10:42". */
export function whenText(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

