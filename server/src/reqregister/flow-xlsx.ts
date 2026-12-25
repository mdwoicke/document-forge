// Register > Flows: the coverage as an Excel workbook (design 13.1). Every text cell goes through safeCell and is stored
// as text: callout text, file names and feature names are typed by people or come from an uploaded file, so a cell that
// starts like a formula gets a leading apostrophe and never runs. Counts are numbers.
import ExcelJS from 'exceljs';
import { safeCell } from './verbatim.ts';
import { CALLOUT_RULE_ASSUMED, NOTHING_LINKED_ON_ITS_OWN, PICTURE_NOT_DRAWN, UNMATCHED_LABEL, type FlowsView } from './flow-coverage.ts';

export const COVERAGE_HEADER = ['Flow', 'Flow files', 'Callouts', 'Linked to a feature', 'No feature', 'Features with rows citing the flow but no callout', 'Dev rows citing the flow', 'Dev rows not in a feature'] as const;
export const CALLOUTS_HEADER = ['Flow', 'Flow file', 'Page', 'Reference', 'Callout text', 'Feature', 'Feature name', 'State', 'Linked by', 'Reference used twice in the file'] as const;
export const GAPS_HEADER = ['Gap', 'Flow or file', 'Detail'] as const;

type Cell = string | number;

function sheet(wb: ExcelJS.Workbook, name: string, header: readonly string[], widths: number[], rows: Cell[][]): void {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = header.map((h, i) => ({ header: h, key: `c${i}`, width: widths[i] ?? 20 }));
  ws.getRow(1).font = { bold: true };
  for (const r of rows) {
    const row = ws.addRow(r.map((v) => (typeof v === 'number' ? v : safeCell(v))));
    row.alignment = { vertical: 'top', wrapText: true };
    row.eachCell((c) => { if (typeof c.value === 'string') c.numFmt = '@'; });
  }
  if (rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: rows.length + 1, column: header.length } };
}

export async function coverageWorkbook(v: FlowsView, meta: { projectKey: string; projectName: string; now: Date }): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Document Forge';
  wb.created = meta.now;
  const flowName = (ord: number | null) => (ord === null ? UNMATCHED_LABEL : v.flows.find((f) => f.ord === ord)?.label ?? UNMATCHED_LABEL);
  const fileName = (id: string) => v.files.find((f) => f.id === id)?.fileName ?? id;
  const featureName = (id: string) => v.features.find((f) => f.id === id)?.name ?? '';

  sheet(wb, 'Coverage', COVERAGE_HEADER, [40, 40, 10, 12, 12, 40, 14, 14], v.coverage.perFlow.map((p) => [
    p.label, p.fileIds.map(fileName).join('\n') || 'No file', p.callouts, p.linked, p.noFeature,
    p.featuresWithoutCallout.map((id) => `${id} ${featureName(id)}`.trim()).join('\n'), p.devRows, p.devRowsNotInFeature,
  ]));

  sheet(wb, 'Callouts', CALLOUTS_HEADER, [34, 30, 18, 12, 60, 16, 34, 22, 12, 12], v.callouts.map((c) => [
    flowName(c.flowOrd), fileName(c.fileId), c.page, c.ref || 'No reference', c.text, c.featureId ?? '', c.featureName ?? '',
    !c.featureId ? 'No feature' : c.featureGone ? 'Feature no longer exists' : 'Linked', c.linkedByRole ?? '', c.duplicate ? 'Yes' : '',
  ]));

  const gaps: Cell[][] = [];
  for (const ord of v.coverage.flowsWithoutFile) gaps.push(['Flow with no file', flowName(ord), 'No flow file is uploaded for this Flow Inventory entry.']);
  for (const id of v.coverage.filesWithoutCallout) gaps.push(['File with no callout', fileName(id), 'No shape in this file holds the marker.']);
  for (const p of v.coverage.perFlow) for (const id of p.featuresWithoutCallout) gaps.push(['Feature with no callout', p.label, `${id} ${featureName(id)}: rows of this feature cite the flow, but no callout of it is linked to the feature.`.trim()]);
  for (const f of v.files) if (f.flowOrd === null) gaps.push(['File not matched to a flow', f.fileName, f.flowGone ? 'The flow it was matched to is no longer in the Flow Inventory.' : 'Choose its flow on Register > Flows.']);
  for (const g of v.goneLinks) gaps.push(['Link whose callout is gone', g.fileName ?? 'File removed', `${g.ref || 'No reference'} was linked to ${g.featureId}${g.featureName ? ` ${g.featureName}` : ''}. The callout is no longer in the file.`]);
  sheet(wb, 'Gaps', GAPS_HEADER, [26, 40, 90], gaps);

  const how = wb.addWorksheet('How to read this');
  how.columns = [{ header: 'How to read this', key: 'a', width: 120 }];
  how.getRow(1).font = { bold: true };
  for (const t of [
    `Project: ${meta.projectKey} ${meta.projectName}`,
    `Made on ${meta.now.toISOString().slice(0, 10)} at register revision ${v.rev}.`,
    v.sentence,
    '',
    CALLOUT_RULE_ASSUMED,
    `Marker in use: ${v.marker.marker}${v.marker.saved ? '' : ' (the default, not saved by the team)'}.`,
    NOTHING_LINKED_ON_ITS_OWN,
    PICTURE_NOT_DRAWN,
    'Coverage: one line per Flow Inventory entry, and one for the files not matched to an entry. Callouts: every tech-dev callout, its feature and its state. Gaps: what is missing, one line each.',
  ]) how.addRow([safeCell(t)]).alignment = { wrapText: true, vertical: 'top' };
  return Buffer.from(await wb.xlsx.writeBuffer());
}
