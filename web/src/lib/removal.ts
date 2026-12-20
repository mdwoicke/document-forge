// The logic behind "Remove" and "Restore", kept free of React so tests/web can check it:
// merging the impact of one or several items, which dependents start ticked, the words on the confirm
// button, how the ticked ids are split per call, the Undo, and the Removed items table.
import type { GraphNode, NodeKind, RemovalImpact, RemovedItem } from '@shared/types.ts';

export type Dependent = RemovalImpact['dependents'][number];
export type ImpactItem = RemovalImpact['item'];
/** A dependent of one or several selected items; `root` is the first selected item whose impact lists it. */
export type CombinedDependent = Dependent & { root: string };
export interface CombinedImpact { items: ImpactItem[]; dependents: CombinedDependent[]; notes: string[] }

/** The part of the API the removal steps use (passed in, so tests can use a fake). */
export interface RemovalApi {
  removal(p: string, id: string): Promise<RemovalImpact>;
  remove(p: string, id: string, body: { reason?: string; also?: string[] }): Promise<{ removed: GraphNode[] }>;
  restore(p: string, id: string, body: { also?: string[] }): Promise<{ restored: GraphNode[] }>;
}

const KIND_WORDS: Record<NodeKind, [string, string]> = {
  requirement: ['requirement', 'requirements'], capability: ['capability', 'capabilities'], backlog: ['backlog item', 'backlog items'],
  component: ['component', 'components'], test: ['test case', 'test cases'], risk: ['risk', 'risks'], question: ['question', 'questions'],
  interface: ['interface', 'interfaces'], 'data-element': ['data element', 'data elements'], mapping: ['mapping', 'mappings'], flow: ['flow', 'flows'],
  term: ['glossary term', 'glossary terms'], section: ['section', 'sections'], defect: ['defect', 'defects'],
};
const BACKLOG_WORDS: Record<string, [string, string]> = { EPI: ['epic', 'epics'], FEA: ['feature', 'features'], STO: ['story', 'stories'], SUB: ['task', 'tasks'], TSK: ['task', 'tasks'] };

/** "story", "stories", "requirement", ... A backlog item is named by its level, read from its id. */
export function kindWord(kind: NodeKind, id = '', n = 1): string {
  const w = (kind === 'backlog' ? BACKLOG_WORDS[id.split('-')[0]] : undefined) ?? KIND_WORDS[kind] ?? ['item', 'items'];
  return n === 1 ? w[0] : w[1];
}

/** Merge the impacts of the selected items: each dependent once, the selected items themselves left out. */
export function combineImpacts(impacts: RemovalImpact[]): CombinedImpact {
  const selected = new Set(impacts.map((i) => i.item.id));
  const seen = new Map<string, CombinedDependent>();
  for (const imp of impacts) {
    for (const d of imp.dependents) {
      if (selected.has(d.id)) continue;
      const had = seen.get(d.id);
      // sole support in any impact: the server judges each item alone, so this is the closest the web can get
      if (had) { if (d.soleSupport && !had.soleSupport) seen.set(d.id, { ...had, soleSupport: true }); continue; }
      seen.set(d.id, { ...d, root: imp.item.id });
    }
  }
  // each impact counts its own "other support" items; with several items, say it once for the merged list
  const otherSupport = /other support/i;
  const deps = [...seen.values()];
  const notes = [...new Set(impacts.flatMap((i) => i.notes).filter((n) => impacts.length === 1 || !otherSupport.test(n)))];
  const stay = deps.filter((d) => !d.soleSupport).length;
  if (impacts.length > 1 && stay && impacts.some((i) => i.notes.some((n) => otherSupport.test(n)))) notes.unshift(`${stay === 1 ? '1 linked item has' : `${stay} linked items have`} other support and will stay unless you tick ${stay === 1 ? 'it' : 'them'}.`);
  return { items: impacts.map((i) => i.item), dependents: deps, notes };
}

/** Dependents with no other support start ticked; the rest are listed as "also linked, will stay". */
export function initialTicks(c: Pick<CombinedImpact, 'dependents'>): Set<string> {
  return new Set(c.dependents.filter((d) => d.soleSupport).map((d) => d.id));
}

/** "Remove 1 requirement and 3 linked items". Several kinds at once are "items". */
export function confirmLabel(items: Pick<ImpactItem, 'id' | 'kind'>[], linked: number): string {
  const kinds = new Set(items.map((i) => (i.kind === 'backlog' ? kindWord('backlog', i.id) : i.kind)));
  const main = kinds.size === 1 ? `${items.length} ${kindWord(items[0].kind, items[0].id, items.length)}` : `${items.length} items`;
  return linked ? `Remove ${main} and ${linked} linked ${linked === 1 ? 'item' : 'items'}` : `Remove ${main}`;
}

/** The warnings for one item: Jira, results, a person's edit. */
export function flagWarnings(x: Pick<ImpactItem, 'id' | 'jiraKey' | 'hasResults' | 'humanEdited'>): string[] {
  const out: string[] = [];
  if (x.jiraKey) out.push(`${x.id} was pushed to Jira as ${x.jiraKey}. This stays in Jira. Remove it there, or use Jira rollback.`);
  if (x.hasResults) out.push(`${x.id} has test results. They stay in the history.`);
  if (x.humanEdited) out.push(`${x.id} was edited by a person.`);
  return out;
}

/** "STO-014 is supported only by REQ-012", or how a dependent that stays is linked. */
export function dependentReason(d: CombinedDependent): string {
  return d.soleSupport ? `${d.id} is supported only by ${d.root === d.id ? 'this item' : d.root}${d.relation ? ` (${d.relation})` : ''}.` : `Also linked${d.relation ? ` (${d.relation})` : ''}, will stay.`;
}

export interface RemovalCall { id: string; also: string[] }
/** One DELETE per selected item; each ticked dependent goes with the selected item whose impact listed it first. */
export function planRemoval(c: CombinedImpact, ticked: Set<string>): RemovalCall[] {
  return c.items.map((i) => ({ id: i.id, also: c.dependents.filter((d) => d.root === i.id && ticked.has(d.id)).map((d) => d.id) }));
}

export interface RemovalOutcome { calls: { id: string; removed: string[] }[]; removed: string[]; failed?: { id: string; error: unknown } }
/** Run the plan. Stops at the first failure and says what was removed before it. */
export async function runRemoval(api: RemovalApi, p: string, plan: RemovalCall[], reason?: string): Promise<RemovalOutcome> {
  const calls: RemovalOutcome['calls'] = [];
  for (const c of plan) {
    try {
      const r = await api.remove(p, c.id, { ...(reason?.trim() ? { reason: reason.trim() } : {}), ...(c.also.length ? { also: c.also } : {}) });
      const ids = (r?.removed ?? []).map((n) => n.id);
      calls.push({ id: c.id, removed: ids.length ? ids : [c.id, ...c.also] });
    } catch (e) {
      // nothing went through: the caller shows the error in the dialog
      if (!calls.length) throw e;
      // part of a bulk removal went through: keep it, so Undo can put it back
      return { calls, removed: [...new Set(calls.flatMap((x) => x.removed))], failed: { id: c.id, error: e } };
    }
  }
  return { calls, removed: [...new Set(calls.flatMap((c) => c.removed))] };
}

/** Undo: restore the same ids, one call per removal call. */
export async function runUndo(api: RemovalApi, p: string, outcome: RemovalOutcome): Promise<string[]> {
  const back: string[] = [];
  for (const c of outcome.calls) {
    const also = c.removed.filter((x) => x !== c.id);
    try {
      const r = await api.restore(p, c.id, also.length ? { also } : {});
      const ids = (r?.restored ?? []).map((n) => n.id);
      back.push(...(ids.length ? ids : c.removed));
    } catch (e) {
      // someone already restored part of it (for example from Governance): put back what is still removed, one by one
      let firstError: unknown = e;
      for (const x of c.removed) {
        try { const r = await api.restore(p, x, {}); back.push(...((r?.restored ?? []).map((n) => n.id).length ? (r?.restored ?? []).map((n) => n.id) : [x])); }
        catch (e2) { if (x !== c.id) firstError = e2; }
      }
      if (!back.length && outcome.calls.length === 1) throw firstError;
    }
  }
  return [...new Set(back)];
}

/** The toast after a removal. */
export function removedMessage(mainIds: string[], removed: string[]): string {
  const linked = removed.filter((x) => !mainIds.includes(x)).length;
  const head = mainIds.length === 1 ? mainIds[0] : `${mainIds.length} items`;
  return `${head} ${linked ? `and ${linked} linked ${linked === 1 ? 'item' : 'items'} ` : ''}removed. ${removed.length === 1 ? 'It stays' : 'They stay'} in the history and can be restored.`;
}

/** The toast after an Undo. */
export function restoredMessage(mainIds: string[], restored: string[]): string {
  const linked = restored.filter((x) => !mainIds.includes(x)).length;
  const head = mainIds.length === 1 ? mainIds[0] : `${mainIds.length} items`;
  return `${head} ${linked ? `and ${linked} linked ${linked === 1 ? 'item' : 'items'} ` : ''}restored.`;
}

// ---------- Removed items (Governance) ----------
export function filterRemoved(rows: RemovedItem[], kind: string, q = ''): RemovedItem[] {
  const s = q.trim().toLowerCase();
  return rows.filter((r) => (!kind || r.kind === kind) && (!s || r.id.toLowerCase().includes(s) || r.title.toLowerCase().includes(s) || (r.reason ?? '').toLowerCase().includes(s)));
}
/** The kinds present, for the filter, in a stable order. */
export function removedKinds(rows: RemovedItem[]): NodeKind[] {
  const order = Object.keys(KIND_WORDS) as NodeKind[];
  const have = new Set(rows.map((r) => r.kind));
  return order.filter((k) => have.has(k));
}
/** The other items removed in the same action that are still removed: Restore offers them too. */
export function restoreOffer(row: RemovedItem, rows: RemovedItem[]): RemovedItem[] {
  const still = new Map(rows.map((r) => [r.id, r]));
  const ids = new Set<string>(row.removedWith);
  for (const r of rows) if (r.removedWith.includes(row.id)) ids.add(r.id);
  ids.delete(row.id);
  return [...ids].map((id) => still.get(id)).filter((r): r is RemovedItem => !!r);
}
/** "Restore REQ-012" or "Restore REQ-012 and 3 items". */
export function restoreLabel(id: string, also: number): string {
  return also ? `Restore ${id} and ${also} ${also === 1 ? 'item' : 'items'}` : `Restore ${id}`;
}
