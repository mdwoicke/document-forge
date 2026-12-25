// Register > Flows (design 13.1): what the tab shows, worked out from what is stored, in one pure function used by the
// GET route, the coverage Excel and the tests. No database and no Node module here, so the web app imports the types.
//
// Words used on the tab and in the Excel:
//  - a callout is "linked" when a person linked it to a feature that still exists; otherwise it has "no feature" (a link
//    to a feature that was deleted or merged since counts as no feature and is shown as such).
//  - a feature "has rows citing a flow but no callout" when a row of the feature names the flow in Future State Process
//    Map and no callout of that flow's files is linked to the feature.
//  - the Dev rows of a flow are the live, not excluded rows whose Solution is Dev and whose Future State Process Map
//    names the flow (as the check's flow-link-broken rule reads it).
//  - a link "whose callout is gone" is a person's link kept after a re-upload or a removal took its callout away. It is
//    listed, never dropped silently.
import {
  DEFAULT_FLOW_MARKER, effectiveCapability, solutionOf, type RegisterCallout, type RegisterFeature, type RegisterFeatureCallout,
  type RegisterFlow, type RegisterFlowFile, type RegisterRow,
} from '../../../shared/reqregister.ts';
import { MAX_FEATURE_NAME, rowText } from '../../../shared/reqregister-group.ts';

/** The sentence the tab, the README and the Excel say about the callout rule. */
export const CALLOUT_RULE_ASSUMED =
  'Assumed until the team\'s real flow files arrive: a callout is a shape whose text holds the marker, and its reference is the first word after the marker that holds a digit (for example TD-012, #14 or 15). A callout with no such word is kept and marked "No reference".';
export const NOTHING_LINKED_ON_ITS_OWN = 'Nothing is linked or made by Document Forge on its own: a person links each callout or makes a feature from it.';
export const PICTURE_NOT_DRAWN = 'The flow picture is not drawn: the feature form names the flow file and lists the linked callouts.';
export const UNMATCHED_LABEL = 'Not matched to a Flow Inventory entry';

export interface FlowEntryView {
  ord: number; ref: string; name: string; capability: string;
  /** "<ref> <name>", what the screen and the form call the flow. */
  label: string;
  fileIds: string[];
  /** Dev rows citing the flow, in register order. */
  rowIds: string[];
  /** Features of those rows. */
  featureIds: string[];
}

export interface FlowFileView {
  id: string; fileName: string; bytes: number; uploadedAt: string; uploadedByRole: string;
  /** The Flow Inventory entry it is matched to now (looked up again on every read), or null. */
  flowOrd: number | null;
  matchedBy: 'name' | 'ref' | 'link' | 'person' | null;
  /** True when the entry it was matched to is no longer in the Flow Inventory (a newer register dropped it). */
  flowGone: boolean;
  callouts: number;
  noRef: number;
  /** References used more than once in this file. */
  duplicateRefs: string[];
}

export interface CalloutView {
  id: string; fileId: string; flowOrd: number | null; ref: string; text: string; page: string; shapeId: string; ord: number;
  featureId: string | null; featureName: string | null;
  /** Linked to a feature that no longer exists (deleted or merged): counts as no feature. */
  featureGone: boolean;
  linkedByRole: string | null; linkedAt: string | null;
  /** Its reference is used by another callout of the same file. */
  duplicate: boolean;
  /** The callout text made into a feature name: white space joined, cut at a word to the name limit. A person edits it. */
  suggestedName: string;
}

export interface GoneLinkView { calloutId: string; ref: string; featureId: string; featureName: string | null; fileId: string | null; fileName: string | null; flowOrd: number | null; byRole: string; at: string }

export interface FlowCoverage {
  /** null for the files not matched to an entry. */
  ord: number | null;
  label: string;
  fileIds: string[];
  callouts: number;
  linked: number;
  noFeature: number;
  /** Features with rows citing this flow and no callout of it linked. */
  featuresWithoutCallout: string[];
  devRows: number;
  devRowsNotInFeature: number;
}

export interface FlowCounts {
  flows: number; files: number; callouts: number; linked: number; noFeature: number; noRef: number;
  featuresWithoutCallout: number; flowsWithoutFile: number; filesWithoutCallout: number; unmatchedFiles: number; goneLinks: number;
}

export interface FlowRowView { id: string; capability: string | null; text: string; more: boolean; featureId: string | null }

export interface FlowsView {
  hasRegister: boolean;
  rev: number;
  marker: { marker: string; saved: boolean; defaultMarker: string };
  assumedNote: string;
  flows: FlowEntryView[];
  files: FlowFileView[];
  callouts: CalloutView[];
  goneLinks: GoneLinkView[];
  features: { id: string; name: string; anchor: string }[];
  rows: Record<string, FlowRowView>;
  coverage: { perFlow: FlowCoverage[]; flowsWithoutFile: number[]; filesWithoutCallout: string[]; counts: FlowCounts };
  sentence: string;
}

/** What a write answers: the fresh view and the plain sentence of what happened. */
export interface FlowWriteResult { message: string; rev: number; view: FlowsView; featureId?: string; warnings?: string[]; /** The stored name of the file an upload replaced. */ replaced?: string }

export interface FlowsInput {
  hasRegister: boolean;
  rev: number;
  marker: { marker: string; saved: boolean };
  flows: readonly RegisterFlow[];
  /** Files with their flow looked up again (flowOrd here is the resolved one) and whether the matched entry is gone. */
  files: readonly (RegisterFlowFile & { flowGone: boolean })[];
  /** Callouts with the resolved flowOrd of their file. */
  callouts: readonly RegisterCallout[];
  links: readonly RegisterFeatureCallout[];
  /** For a link whose callout is gone: the file the callout was in, when known. */
  linkFile: ReadonlyMap<string, string>;
  rows: readonly RegisterRow[];
  features: readonly RegisterFeature[];
  /** The flows' ords a Future State Process Map cell names (form-extras citedFlowOrds). */
  cites: (cell: string, flows: readonly RegisterFlow[]) => number[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const flowLabel = (f: Pick<RegisterFlow, 'ref' | 'name'>): string => [f.ref, f.name].map((s) => s.trim()).filter(Boolean).join(' ');

/** The callout text as a feature name: white space joined, cut at a word to the limit. */
export function nameFromCallout(text: string, max = MAX_FEATURE_NAME): string {
  const s = String(text ?? '').replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const at = cut.lastIndexOf(' ');
  return (at > max / 2 ? cut.slice(0, at) : cut).trim();
}

/** The one sentence at the top of the tab (and in the Excel). */
export function coverageSentence(c: FlowCounts): string {
  if (!c.files) {
    return `No flow file is uploaded yet. ${c.flows ? `The Flow Inventory lists ${plural(c.flows, 'flow')}: upload their draw.io or Visio files to read the tech-dev callouts.` : 'The register has no Flow Inventory entries, so files can be uploaded but not matched to a flow.'}`;
  }
  const parts = [`${plural(c.files, 'flow file')} ${c.files === 1 ? 'holds' : 'hold'} ${plural(c.callouts, 'tech-dev callout')}${c.callouts ? `: ${c.linked} linked to a feature, ${c.noFeature} with no feature` : ''}.`];
  if (c.featuresWithoutCallout) parts.push(`${plural(c.featuresWithoutCallout, 'feature has', 'features have')} rows citing a flow but no callout linked.`);
  if (c.flows) parts.push(`${c.flowsWithoutFile} of ${plural(c.flows, 'flow')} in the Flow Inventory ${c.flowsWithoutFile === 1 ? 'has' : 'have'} no file.`);
  if (c.filesWithoutCallout) parts.push(`${plural(c.filesWithoutCallout, 'file has', 'files have')} no callout.`);
  if (c.unmatchedFiles) parts.push(`${plural(c.unmatchedFiles, 'file is', 'files are')} not matched to a flow.`);
  if (c.goneLinks) parts.push(`${plural(c.goneLinks, 'link points', 'links point')} to a callout that is gone.`);
  return parts.join(' ');
}

/** Everything the Flows tab shows, from what is stored. */
export function buildFlowsView(input: FlowsInput): FlowsView {
  const { flows } = input;
  const featureById = new Map(input.features.map((f) => [f.id, f]));
  const featureOfRow = new Map<string, string>();
  for (const f of input.features) for (const r of f.rowIds) featureOfRow.set(r, f.id);

  // Which flows each live row cites, worked out once per row.
  const citedBy = new Map<number, string[]>();
  const devCitedBy = new Map<number, string[]>();
  const rowsView: Record<string, FlowRowView> = {};
  for (const r of input.rows) {
    if (!r.futureMap.trim()) continue;
    const ords = input.cites(r.futureMap, flows);
    if (!ords.length) continue;
    const dev = !r.excluded && solutionOf(r.solutionText) === 'dev';
    for (const o of ords) {
      (citedBy.get(o) ?? citedBy.set(o, []).get(o)!).push(r.id);
      if (dev) (devCitedBy.get(o) ?? devCitedBy.set(o, []).get(o)!).push(r.id);
    }
    if (dev) {
      const t = rowText(r.requirement);
      rowsView[r.id] = { id: r.id, capability: effectiveCapability(r), text: t.text, more: t.more, featureId: featureOfRow.get(r.id) ?? null };
    }
  }

  const filesByOrd = new Map<number, string[]>();
  for (const f of input.files) if (f.flowOrd !== null) (filesByOrd.get(f.flowOrd) ?? filesByOrd.set(f.flowOrd, []).get(f.flowOrd)!).push(f.id);

  const flowViews: FlowEntryView[] = flows.map((f) => {
    const rowIds = devCitedBy.get(f.ord) ?? [];
    const featureIds = [...new Set(rowIds.map((r) => featureOfRow.get(r)).filter((x): x is string => !!x))];
    return { ord: f.ord, ref: f.ref, name: f.name, capability: f.capability, label: flowLabel(f) || `Flow on row ${f.rowNo}`, fileIds: filesByOrd.get(f.ord) ?? [], rowIds, featureIds };
  });

  // Callouts and their links
  const linkByCallout = new Map(input.links.map((l) => [l.calloutId, l]));
  const calloutIds = new Set(input.callouts.map((c) => c.id));
  const refCount = new Map<string, number>();
  for (const c of input.callouts) if (c.ref) refCount.set(`${c.fileId}\u0000${c.ref.toLowerCase()}`, (refCount.get(`${c.fileId}\u0000${c.ref.toLowerCase()}`) ?? 0) + 1);
  const calloutViews: CalloutView[] = input.callouts.map((c) => {
    const l = linkByCallout.get(c.id);
    const f = l ? featureById.get(l.featureId) : undefined;
    return {
      id: c.id, fileId: c.fileId, flowOrd: c.flowOrd, ref: c.ref, text: c.text, page: c.page, shapeId: c.shapeId, ord: c.ord,
      featureId: l?.featureId ?? null, featureName: f?.name ?? null, featureGone: !!l && !f,
      linkedByRole: l?.byRole ?? null, linkedAt: l?.at ?? null,
      duplicate: !!c.ref && (refCount.get(`${c.fileId}\u0000${c.ref.toLowerCase()}`) ?? 0) > 1,
      suggestedName: nameFromCallout(c.text),
    };
  });
  const fileById = new Map(input.files.map((f) => [f.id, f]));
  const goneLinks: GoneLinkView[] = input.links.filter((l) => !calloutIds.has(l.calloutId)).map((l) => {
    const fileId = input.linkFile.get(l.calloutId) ?? null;
    const file = fileId ? fileById.get(fileId) : undefined;
    return {
      calloutId: l.calloutId, ref: l.ref, featureId: l.featureId, featureName: featureById.get(l.featureId)?.name ?? null,
      fileId: file ? file.id : null, fileName: file?.fileName ?? null, flowOrd: file ? file.flowOrd : null, byRole: l.byRole, at: l.at,
    };
  });

  const fileViews: FlowFileView[] = input.files.map((f) => {
    const mine = input.callouts.filter((c) => c.fileId === f.id);
    const seen = new Map<string, number>();
    for (const c of mine) if (c.ref) seen.set(c.ref, (seen.get(c.ref) ?? 0) + 1);
    return {
      id: f.id, fileName: f.fileName, bytes: f.bytes, uploadedAt: f.uploadedAt, uploadedByRole: f.uploadedByRole,
      flowOrd: f.flowOrd, matchedBy: f.matchedBy, flowGone: f.flowGone, callouts: mine.length,
      noRef: mine.filter((c) => !c.ref).length, duplicateRefs: [...seen].filter(([, n]) => n > 1).map(([r]) => r),
    };
  });

  // Coverage per flow (inventory order), then the files not matched to a flow
  const linkedLive = (c: CalloutView) => !!c.featureId && !c.featureGone;
  const coverageOf = (ord: number | null, label: string, fileIds: string[]): FlowCoverage => {
    const files = new Set(fileIds);
    const cs = calloutViews.filter((c) => files.has(c.fileId));
    const rows = ord === null ? [] : citedBy.get(ord) ?? [];
    const dev = ord === null ? [] : devCitedBy.get(ord) ?? [];
    const citing = [...new Set(rows.map((r) => featureOfRow.get(r)).filter((x): x is string => !!x))];
    const covered = new Set(cs.filter(linkedLive).map((c) => c.featureId!));
    return {
      ord, label, fileIds, callouts: cs.length, linked: cs.filter(linkedLive).length, noFeature: cs.filter((c) => !linkedLive(c)).length,
      featuresWithoutCallout: citing.filter((f) => !covered.has(f)).sort(), devRows: dev.length, devRowsNotInFeature: dev.filter((r) => !featureOfRow.has(r)).length,
    };
  };
  const perFlow = flowViews.map((f) => coverageOf(f.ord, f.label, f.fileIds));
  const unmatched = input.files.filter((f) => f.flowOrd === null).map((f) => f.id);
  if (unmatched.length) perFlow.push(coverageOf(null, UNMATCHED_LABEL, unmatched));

  const flowsWithoutFile = flowViews.filter((f) => !f.fileIds.length).map((f) => f.ord);
  const filesWithoutCallout = fileViews.filter((f) => !f.callouts).map((f) => f.id);
  const counts: FlowCounts = {
    flows: flows.length, files: fileViews.length, callouts: calloutViews.length,
    linked: calloutViews.filter(linkedLive).length, noFeature: calloutViews.filter((c) => !linkedLive(c)).length,
    noRef: calloutViews.filter((c) => !c.ref).length,
    featuresWithoutCallout: new Set(perFlow.flatMap((p) => p.featuresWithoutCallout)).size,
    flowsWithoutFile: flowsWithoutFile.length, filesWithoutCallout: filesWithoutCallout.length, unmatchedFiles: unmatched.length, goneLinks: goneLinks.length,
  };
  return {
    hasRegister: input.hasRegister, rev: input.rev,
    marker: { marker: input.marker.marker, saved: input.marker.saved, defaultMarker: DEFAULT_FLOW_MARKER },
    assumedNote: CALLOUT_RULE_ASSUMED,
    flows: flowViews, files: fileViews, callouts: calloutViews, goneLinks,
    features: input.features.map((f) => ({ id: f.id, name: f.name, anchor: f.anchor })),
    rows: rowsView,
    coverage: { perFlow, flowsWithoutFile, filesWithoutCallout, counts },
    sentence: coverageSentence(counts),
  };
}
