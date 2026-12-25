// Register > Flows: the pure parts of the tab (who may change what, the checks before an upload, filters, paging, the
// words for a callout's state and a file's flow), tested in tests/web/register-flows-logic.test.ts.
import type { CalloutView, FlowFileView, FlowsView, FlowRowView } from '../../../../server/src/reqregister/flow-coverage.ts';

export type { CalloutView, FlowFileView, FlowsView, FlowRowView };
export type { FlowCoverage, FlowWriteResult, GoneLinkView } from '../../../../server/src/reqregister/flow-coverage.ts';

export const FLOW_MAX_MB = 20;
export const CALLOUTS_PAGE = 50;
export const ROWS_PAGE = 40;

export const canWriteFlows = (role?: string): boolean => role === 'author' || role === 'admin';
export const flowsWhyNot = (role?: string): string | undefined =>
  canWriteFlows(role) ? undefined : `Your role is ${role ?? 'unknown'}. Only an author or an admin can upload flow files, set the marker or link callouts. You can read everything here and download the coverage.`;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What is wrong with a file before it is sent, or undefined. The server checks again. */
export function uploadProblem(name: string, size: number): string | undefined {
  if (!/\.(drawio|vsdx)$/i.test(name) && !/\.drawio\.xml$/i.test(name)) return `${name} is not a flow file. Flows reads draw.io files (.drawio or .drawio.xml) and Visio files (.vsdx).`;
  if (size > FLOW_MAX_MB * 1024 * 1024) return `${name} is larger than the ${FLOW_MAX_MB} MB limit for a flow file.`;
  if (size === 0) return `${name} is empty.`;
  return undefined;
}

export function bytesText(n: number): string {
  if (n < 1024) return plural(n, 'byte');
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export const dayText = (iso: string | null | undefined): string => (iso ? iso.slice(0, 10) : '');

export type CalloutState = 'linked' | 'none' | 'feature-gone';
export const CALLOUT_STATE_LABEL: Record<CalloutState, string> = { linked: 'Linked', none: 'No feature', 'feature-gone': 'Feature no longer exists' };
export function calloutState(c: Pick<CalloutView, 'featureId' | 'featureGone'>): CalloutState {
  return !c.featureId ? 'none' : c.featureGone ? 'feature-gone' : 'linked';
}

export type CalloutFilter = 'all' | 'none' | 'linked';
export const CALLOUT_FILTERS: { value: CalloutFilter; label: string }[] = [
  { value: 'all', label: 'All' }, { value: 'none', label: 'No feature' }, { value: 'linked', label: 'Linked' },
];
/** Which flow the callouts are shown for: every flow, one Flow Inventory entry by its ord, or the files not matched. */
export type FlowPick = 'all' | 'unmatched' | number;

export function filterCallouts(list: readonly CalloutView[], filter: CalloutFilter, flow: FlowPick): CalloutView[] {
  return list.filter((c) => {
    const s = calloutState(c);
    if (filter === 'linked' && s !== 'linked') return false;
    if (filter === 'none' && s === 'linked') return false;
    if (flow === 'unmatched') return c.flowOrd === null;
    if (flow !== 'all') return c.flowOrd === flow;
    return true;
  });
}

export function pageOf<T>(list: readonly T[], page: number, size: number): { items: T[]; page: number; pages: number; from: number; to: number } {
  const pages = Math.max(1, Math.ceil(list.length / size));
  const p = Math.min(Math.max(0, page), pages - 1);
  const items = list.slice(p * size, p * size + size);
  return { items, page: p, pages, from: list.length ? p * size + 1 : 0, to: p * size + items.length };
}

export function flowLabelOf(v: Pick<FlowsView, 'flows'>, ord: number | null): string {
  if (ord === null) return 'Not matched to a Flow Inventory entry';
  return v.flows.find((f) => f.ord === ord)?.label ?? 'Not matched to a Flow Inventory entry';
}

/** How a file's flow is described in the files table. */
export function fileFlowText(v: Pick<FlowsView, 'flows'>, f: Pick<FlowFileView, 'flowOrd' | 'matchedBy' | 'flowGone'>): string {
  if (f.flowOrd === null) {
    if (f.flowGone) return 'Not matched: the flow it was matched to is no longer in the Flow Inventory';
    return f.matchedBy === 'person' ? 'Not matched, as a person chose' : 'Not matched';
  }
  const how = f.matchedBy === 'person' ? 'chosen by a person' : f.matchedBy === 'link' ? 'matched by its Flow Inventory link' : f.matchedBy === 'name' ? 'matched by the flow name' : 'matched by the flow reference';
  return `${flowLabelOf(v, f.flowOrd)} (${how})`;
}

/** The Dev rows that cite the callout's flow: those not in a feature (offered for a new feature) and those in one. */
export function candidateRows(v: Pick<FlowsView, 'flows' | 'rows'>, c: Pick<CalloutView, 'flowOrd'>): { free: FlowRowView[]; inFeature: FlowRowView[] } {
  const flow = c.flowOrd === null ? undefined : v.flows.find((f) => f.ord === c.flowOrd);
  const rows = (flow?.rowIds ?? []).map((id) => v.rows[id]).filter((r): r is FlowRowView => !!r);
  return { free: rows.filter((r) => !r.featureId), inFeature: rows.filter((r) => !!r.featureId) };
}

/** Features to offer for a link: those whose rows cite the callout's flow first (marked suggested), then the others. */
export function featureOptions(v: Pick<FlowsView, 'flows' | 'features'>, c: Pick<CalloutView, 'flowOrd'>): { id: string; label: string; suggested: boolean }[] {
  const flow = c.flowOrd === null ? undefined : v.flows.find((f) => f.ord === c.flowOrd);
  const near = new Set(flow?.featureIds ?? []);
  const opt = (f: { id: string; name: string }, suggested: boolean) => ({ id: f.id, label: `${f.id} ${f.name}${suggested ? ' (rows cite this flow)' : ''}`, suggested });
  return [...v.features.filter((f) => near.has(f.id)).map((f) => opt(f, true)), ...v.features.filter((f) => !near.has(f.id)).map((f) => opt(f, false))];
}

/** The plain line under a callout with its flow and page, and the flags a person should see. */
export function calloutWhere(v: Pick<FlowsView, 'flows' | 'files'>, c: CalloutView): string {
  const file = v.files.find((f) => f.id === c.fileId);
  return [flowLabelOf(v, c.flowOrd), file ? `file ${file.fileName}` : '', c.page ? `page ${c.page}` : ''].filter(Boolean).join(', ');
}

/** What the person is told before a file is removed. */
export function removeWarning(v: Pick<FlowsView, 'callouts'>, fileId: string): string {
  const mine = v.callouts.filter((c) => c.fileId === fileId);
  const linked = mine.filter((c) => c.featureId).length;
  return `Its ${plural(mine.length, 'callout')} ${mine.length === 1 ? 'goes' : 'go'} with it.${linked ? ` ${plural(linked, 'link')} to a feature ${linked === 1 ? 'is' : 'are'} kept and listed as ${linked === 1 ? 'a link' : 'links'} whose callout is gone.` : ''} To replace a file with a newer copy, upload the newer copy with the same file name instead: links are carried over.`;
}
