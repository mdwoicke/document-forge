// The seam between the wave 2 tabs and the feature form (design 13.0 item 5): what the Flows and Baseline tabs recorded
// about a feature, read from their tables, so the form prints it without either tab editing the form files.
//
//  - flowFiles: the flow files matched to the flows this feature's rows cite (or that its linked callouts sit in). The
//    flow picture itself is not drawn in the form; the form names the file.
//  - callouts: the tech-dev callouts a person linked to this feature, with their reference and text as typed in the flow
//    file (text only).
//  - uncoveredNote: the plain sentence said when no callout is linked yet; null when at least one is.
//  - existedBefore: the old feature (baseline group) a person confirmed this feature existed as, with the current
//    system's keys of the matching items; null until a person confirms one.
// Reads only; writes nothing. Every table may be missing on an older database: the reads then answer "nothing".
import type { DatabaseSync } from 'node:sqlite';
import type { RegisterFeature, RegisterFlow } from '../../../shared/reqregister.ts';
import { hasTable, loadBaseline, loadCallouts, loadFeatureCallouts, loadFlowFiles, loadFlows } from './store.ts';
import { NO_CALLOUT_NOTE, NO_FLOW_FILE_NOTE } from './form-model.ts';
import type { FormExtras } from './form-types.ts';

export type { FormExtras };
export { NO_CALLOUT_NOTE, NO_FLOW_FILE_NOTE };

/** Nothing recorded: what a form says before the wave 2 tabs hold anything for the feature. */
export const NO_EXTRAS: FormExtras = { flowFiles: [], callouts: [], uncoveredNote: null, existedBefore: null };


/**
 * The Flow Inventory entries a Future State Process Map cell names, as the check's flow-link-broken rule reads it: the
 * whole cell equal to a flow's name or reference (trimmed, without case), else each part of a list split on comma,
 * semicolon or new line. Returns the flows' `ord`s, in inventory order; none for a blank cell or a broken name.
 */
export function citedFlowOrds(cell: string, flows: readonly RegisterFlow[]): number[] {
  const v = cell.trim().toLowerCase();
  if (!v) return [];
  const hit = (s: string) => flows.filter((f) => (f.name.trim() && f.name.trim().toLowerCase() === s) || (f.ref.trim() && f.ref.trim().toLowerCase() === s));
  const whole = hit(v);
  if (whole.length) return whole.map((f) => f.ord);
  const parts = v.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
  const ords = new Set<number>();
  for (const p of parts) for (const f of hit(p)) ords.add(f.ord);
  return flows.filter((f) => ords.has(f.ord)).map((f) => f.ord);
}

/** The Future State Process Map cells of some rows, by id (only the column the seam needs; rows that are gone are skipped). */
function futureMaps(db: DatabaseSync, projectId: string, ids: readonly string[]): string[] {
  if (!ids.length || !hasTable(db, 'reqreg_row')) return [];
  const out: string[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const rows = db.prepare(`select future_map from reqreg_row where project_id = ? and gone = 0 and id in (${chunk.map(() => '?').join(',')})`)
      .all(projectId, ...chunk) as { future_map: string }[];
    for (const r of rows) out.push(r.future_map);
  }
  return out;
}

/** What the wave 2 tables hold for one feature, for its form. */
export function formExtras(db: DatabaseSync, projectId: string, feature: Pick<RegisterFeature, 'id' | 'rowIds'>): FormExtras {
  const flows = loadFlows(db, projectId);
  const flowName = (ord: number | null): string => {
    const f = ord === null ? undefined : flows.find((x) => x.ord === ord);
    return f ? [f.ref, f.name].filter((s) => s.trim()).join(' ') : 'Not matched to a Flow Inventory entry';
  };

  // callouts a person linked to this feature (a link whose callout went away on a re-upload is not printed)
  const links = loadFeatureCallouts(db, projectId).filter((l) => l.featureId === feature.id);
  const byId = new Map(loadCallouts(db, projectId).map((c) => [c.id, c]));
  const callouts = links.map((l) => byId.get(l.calloutId)).filter((c) => !!c)
    .sort((a, b) => (a.flowOrd ?? 1e9) - (b.flowOrd ?? 1e9) || a.fileId.localeCompare(b.fileId) || a.ord - b.ord)
    .map((c) => ({ flowName: flowName(c.flowOrd), ref: c.ref, text: c.text }));

  // flow files of the flows the rows cite, and of the flows the linked callouts sit in
  const cited = new Set<number>();
  for (const cell of futureMaps(db, projectId, feature.rowIds)) for (const o of citedFlowOrds(cell, flows)) cited.add(o);
  const linkedFiles = new Set(links.map((l) => byId.get(l.calloutId)?.fileId).filter((x): x is string => !!x));
  const files = loadFlowFiles(db, projectId).filter((f) => (f.flowOrd !== null && cited.has(f.flowOrd) && flows.some((x) => x.ord === f.flowOrd)) || linkedFiles.has(f.id));
  const flowFiles = files
    .sort((a, b) => (a.flowOrd ?? 1e9) - (b.flowOrd ?? 1e9) || a.fileName.localeCompare(b.fileName))
    .map((f) => ({ flowName: flowName(f.flowOrd), fileName: f.fileName }));

  const uncoveredNote = callouts.length ? null : cited.size && !flowFiles.length ? NO_FLOW_FILE_NOTE : NO_CALLOUT_NOTE;

  // the old feature a person confirmed; the keys of that group's items the feature's rows were tagged with, else all of it
  let existedBefore: FormExtras['existedBefore'] = null;
  const base = loadBaseline(db, projectId);
  const link = base.features.find((f) => f.featureId === feature.id);
  if (link) {
    const inGroup = base.items.filter((i) => i.group === link.group);
    const rowSet = new Set(feature.rowIds);
    const tagged = new Set(base.tags.filter((t) => rowSet.has(t.rowId) && t.itemId && t.tag !== 'new').map((t) => t.itemId!));
    const chosen = inGroup.some((i) => tagged.has(i.id)) ? inGroup.filter((i) => tagged.has(i.id)) : inGroup;
    existedBefore = { group: link.group, itemIds: chosen.map((i) => i.key.trim() || i.id) };
  }
  return { flowFiles, callouts, uncoveredNote, existedBefore };
}
