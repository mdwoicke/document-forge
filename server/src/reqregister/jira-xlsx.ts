// The register Jira file as CSV and as an Excel workbook (design 6.3). The CSV is the Issues table through the app's own
// toCsv (RFC 4180, UTF-8 with BOM, every field quoted). The workbook has five sheets: Issues, Import guide, Ready JQL,
// Hierarchy check (with the counts per level on top) and Register text (the requirement exactly as stored).
//
// Every cell is written as a string, never as a formula object. Every cell goes through safeCell except the
// Description (it starts with "h3."), and the requirement column of Register text, which is the byte for byte copy: a
// text cell (number format "@") is never run as a formula by a spreadsheet.
import ExcelJS from 'exceljs';
import { SOLUTION_LABEL, SOLUTION_VALUES } from '../../../shared/reqregister.ts';
import { toCsv, type JiraTable } from '../jira/export.ts';
import { LEFT_OUT_WORDS, featureLabel, initiativeLabel, jiraTable, registerTextRows, type LeftOutReason, type RegisterJiraPlan } from './jira-file.ts';
import { safeCell } from './verbatim.ts';

export interface FileContext {
  projectName: string;
  sharedJira: boolean;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The import guide in plain steps, adapted to this profile and this file. */
export function registerGuideSteps(plan: RegisterJiraPlan, table: JiraTable, ctx: FileContext): string[] {
  const p = plan.profile;
  const types = [...new Set(plan.nodes.map((n) => n.type))];
  const steps: string[] = [
    `In Jira, open the project ${p.projectKey}. Check that it has these issue types: ${types.join(', ')}.`,
    'Jira Cloud: open Settings (the cog), choose System, then External System Import, then CSV. Jira Data Center: open Administration, then System, then External System Import, then CSV.',
    'Upload the "Issues" sheet saved as CSV, or the CSV file from Document Forge. The file is UTF-8 with a comma delimiter.',
    `Choose the existing project ${p.projectKey} as the destination.`,
    'On the field mapping step, map each column as listed below. Map every "Labels" column to Labels: there is one column per label.',
    'Jira Cloud: map "Issue ID" to "Work item ID" and "Parent" to "Parent", and leave Epic Name, Epic Link and "Parent (sub-tasks only)" unmapped. Every parent row is listed before its children, so Jira links them in one pass.',
    'Jira Data Center: map "Issue ID" to "Issue Id", "Parent (sub-tasks only)" to "Parent Id", "Epic Name" to Epic Name and "Epic Link" to Epic Link, and leave "Parent" unmapped. Stories then join their epic by its Epic Name.',
  ];
  // levels above the epic
  const above: string[] = [];
  if (p.initiative.mode === 'issue') above.push(`"${p.initiative.type}"`);
  if (p.parentEpic.mode === 'issue') above.push(`"${p.parentEpic.type}"`);
  if (above.length) {
    steps.push(`Levels above Epic: the file writes ${above.join(' and ')} as issues with a Parent. Jira only accepts them when the site has these levels in its issue type hierarchy (Jira Cloud Premium or Enterprise with the hierarchy set up, or Advanced Roadmaps on Data Center). If your site does not, change the level to "as a label" on Register > Jira file and download the file again.`);
  }
  if (p.initiative.mode === 'label') steps.push(`The initiative is not imported as an issue. Every epic and story carries the label ${initiativeLabel(p.initiative.name)} instead, so you can filter by it or add a higher level later.`);
  if (p.parentEpic.mode === 'label') steps.push('The parent epic is not imported as an issue. Every epic and story carries a label "parent-epic-<number>" (for example parent-epic-2) instead, and epics have no parent epic.');
  steps.push('Register ID holds the row id from the register (R-0001 and up). Map it to a text custom field if you have one, so the register can find each story again; otherwise leave it unmapped. It is also in each Description.');
  if (p.solution.as !== 'label') {
    steps.push(`The column "${p.solution.fieldName}" holds the Solution of each story (Dev, Config or Business Process; blank when the register has none). Map it to your custom field "${p.solution.fieldName}"; the field must exist in Jira with these values, which needs a Jira admin.`);
  }
  if (p.solution.as !== 'field') steps.push('Solution is also written as a label: solution-dev, solution-config or solution-business-process. A story whose Solution is blank in the register gets no Solution label and no sub-tasks.');
  steps.push(`Feature anchors are issues of type "${p.featureAnchorType}" under the epic, with the labels "feature" and "feature-<id>". The stories of a feature stay under their epic and carry the same feature-<id> label: a feature is linked to stories, it is not a level above them.`);
  steps.push(`Every row carries the team label ${plan.teamLabel}, so this team's work can be filtered in or out of the roadmap sync.`);
  if (ctx.sharedJira) {
    steps.push('Shared Jira mode is on for this project: nothing is pushed to Jira from Document Forge, so this file is the only way in. Your Jira site is shared and syncs to a roadmap tool: check with whoever runs the sync before you import.');
  }
  if (plan.syncedHits.length) {
    steps.push(`This file creates issues of types marked as synced to the roadmap tool: ${plan.syncedHits.map((h) => `${h.type} (${h.count})`).join(', ')}. They will appear in the roadmap tool after the import.`);
  }
  steps.push(
    'Do not map date columns: the file has none. It has no Priority, Story Points or Sprint columns either, because the register has no such data and Document Forge does not invent it.',
    'Run the validation step in the importer, then start the import. Keep the import log: it lists the key Jira gave each Issue ID.',
    'Afterwards, compare the result with the "Hierarchy check" sheet: every child should sit under the parent shown there, and the counts per level should match.',
    'Word for word: each Description starts with the requirement exactly as stored in the register. Every character Jira could read as formatting gets a backslash in front: * _ ? - + ^ ~ { } [ ] | ( ) # and !. That covers bold and italic, lists, tables, links, images, macros, emoticons such as (x) or :) and dashes made from --. Jira removes those backslashes when it shows the text. A bare web address stays as typed and Jira shows it as a link.',
    'A requirement that holds a backslash (a path or a pattern, for example), a line that starts like a heading (h1. to h6.) or a quote (bq.), the emoticon :P or :D, or an HTML entity such as &amp;, is written inside a {noformat} block instead, because Jira has no sure escape for those. Jira shows that requirement word for word in a monospaced box.',
    'Known limits: a requirement that needs such a block and also holds the word {noformat} cannot go in one, so it is escaped and may not show as typed; the same holds for a backslash, :P, :D or an entity in a "From the register" list line, which is one line. The Jira file tab and the Hierarchy check sheet name those rows. The "Register text" sheet holds every requirement exactly as stored, as a text cell. This follows Atlassian\'s published text formatting notation; Document Forge has not tried it in a real Jira, so look at a few issues after the import.',
    'A Summary is the requirement on one line, cut at a word end at 240 characters with " ..." added. It is plain text, not formatting. A Summary that would start with = + - @ gets an apostrophe in front so no spreadsheet runs it, and Jira shows that apostrophe.',
    'A Jira field and an Excel cell hold at most 32,767 characters. Document Forge refuses to make the file while any Description would be longer than that, and never cuts a requirement.',
  );
  for (const n of plan.notes) steps.push(n);
  void table;
  return steps;
}

export function registerFieldMapping(plan: RegisterJiraPlan): [string, string][] {
  const p = plan.profile;
  return [
    ['Issue ID', 'Work item ID (Cloud) or Issue Id (Data Center)'],
    ['Issue Type', 'Work type (Issue Type)'],
    ['Summary', 'Summary'],
    ['Description', 'Description (written in Jira wiki markup, which both importers read)'],
    ['Parent', 'Cloud only: Parent. On Data Center do not map this column'],
    ['Labels (every Labels column)', 'Labels'],
    ['Register ID', 'A text custom field if you have one, otherwise do not map (it is also in the Description)'],
    ...(p.solution.as !== 'label' ? [[p.solution.fieldName, `Your custom field "${p.solution.fieldName}"`] as [string, string]] : []),
    ['Epic Name', 'Data Center only: Epic Name. On Cloud do not map this column'],
    ['Epic Link', "Data Center only: Epic Link (it holds the Epic Name of the story's epic). On Cloud do not map this column"],
    ['Parent (sub-tasks only)', 'Data Center only: Parent Id. On Cloud do not map this column'],
  ];
}

/** The CSV of the Issues table. */
export function registerCsv(plan: RegisterJiraPlan): { body: Buffer; table: JiraTable } {
  const table = jiraTable(plan);
  return { body: Buffer.from(toCsv(table), 'utf8'), table };
}

const LEVEL_ROWS = (plan: RegisterJiraPlan): [string, string, string][] => {
  const p = plan.profile;
  const c = plan.counts;
  return [
    ['Initiatives', p.initiative.mode === 'issue' ? String(c.initiatives) : String(plan.labelCounts.initiative), p.initiative.mode === 'issue' ? `as issues of type ${p.initiative.type}` : `as a label (${initiativeLabel(p.initiative.name)})`],
    ['Parent epics', p.parentEpic.mode === 'issue' ? String(c.parentEpics) : String(plan.labelCounts.parentEpic), p.parentEpic.mode === 'issue' ? `as issues of type ${p.parentEpic.type}` : 'as a label (parent-epic-<number>)'],
    ['Epics', String(c.epics), `as issues of type ${p.epicType}${c.emptyEpics ? `; ${plural(c.emptyEpics, 'epic has', 'epics have')} no stories` : ''}`],
    ['Feature anchors', String(c.featureAnchors), `as issues of type ${p.featureAnchorType}, under the epic of the feature's anchor`],
    ['Stories', String(c.stories), `as issues of type ${p.storyType}, one per register row`],
    ['Sub-tasks', String(c.subtasks), `as issues of type ${p.subtaskType}, from the template of the story's Solution`],
  ];
};

/** Most issues the Excel file is made for; above it the export asks for the CSV (finding: 20,000 rows held the server). */
export const XLSX_MAX_ISSUES = 20_000;
const YIELD_EVERY = 2_000;
/** Lets other requests run between sheets and chunks of rows. */
const breathe = () => new Promise<void>((r) => setImmediate(r));

/** The Excel workbook. */
export async function registerXlsx(plan: RegisterJiraPlan, ctx: FileContext): Promise<{ body: Buffer; table: JiraTable }> {
  const table = jiraTable(plan);
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Document Forge';
  wb.created = new Date();
  const s = (v: string) => safeCell(v);

  // Issues: the cells are already guarded by jiraTable (Description excepted, by design).
  const issues = wb.addWorksheet('Issues', { views: [{ state: 'frozen', ySplit: 1 }] });
  issues.addRow(table.headers.map(s)).font = { bold: true };
  for (let i = 0; i < table.rows.length; i++) {
    issues.addRow(table.rows[i]);
    if (i % YIELD_EVERY === YIELD_EVERY - 1) await breathe();
  }
  table.headers.forEach((h, i) => {
    const c = issues.getColumn(i + 1);
    c.width = h === 'Description' ? 60 : h === 'Summary' || h === 'Epic Name' || h === 'Epic Link' ? 45 : h === 'Labels' ? 24 : 14;
    if (h === 'Description') c.alignment = { wrapText: true, vertical: 'top' };
  });

  await breathe();
  // Import guide
  const guide = wb.addWorksheet('Import guide');
  guide.getColumn(1).width = 6; guide.getColumn(2).width = 110;
  guide.addRow(['', s(`Importing ${ctx.projectName} into Jira project ${plan.profile.projectKey}`)]).font = { bold: true, size: 14 };
  guide.addRow(['', 'Made by Document Forge from the requirements register. Nothing here was drafted by a model.']);
  guide.addRow([]);
  registerGuideSteps(plan, table, ctx).forEach((t, i) => { guide.addRow([String(i + 1), s(t)]).alignment = { wrapText: true, vertical: 'top' }; });
  guide.addRow([]);
  guide.addRow(['', 'Field mapping to choose in the importer']).font = { bold: true };
  guide.addRow(['', 'CSV column  to  Jira field']).font = { italic: true };
  for (const [col, field] of registerFieldMapping(plan)) guide.addRow(['', s(`${col}  to  ${field}`)]).alignment = { wrapText: true };

  // Ready JQL
  const jq = wb.addWorksheet('Ready JQL', { views: [{ state: 'frozen', ySplit: 1 }] });
  jq.addRow(['What it finds', 'JQL', 'Note']).font = { bold: true };
  for (const l of plan.jql) jq.addRow([s(l.title), s(l.jql), s(l.note ?? '')]);
  [40, 110, 60].forEach((w, i) => (jq.getColumn(i + 1).width = w));

  await breathe();
  // Hierarchy check: the counts on top, then one line per issue
  const hc = wb.addWorksheet('Hierarchy check');
  hc.addRow(['Counts per level']).font = { bold: true, size: 13 };
  hc.addRow(['Level', 'Count', 'How it is written']).font = { bold: true };
  for (const r of LEVEL_ROWS(plan)) hc.addRow(r.map(s));
  hc.addRow([]);
  hc.addRow(['Stories per Solution']).font = { bold: true };
  for (const v of SOLUTION_VALUES) hc.addRow([s(SOLUTION_LABEL[v]), String(plan.bySolution[v]), v === 'dev' || v === 'config' || v === 'business-process' ? s(`${plan.profile.subtasks[v].length} sub-tasks each: ${plan.profile.subtasks[v].join(', ') || 'none'}`) : '']);
  hc.addRow(['Blank in the register', String(plan.bySolution.blank), 'no Solution label and no sub-tasks']);
  hc.addRow(['Not one of the three', String(plan.bySolution.unknown), 'no Solution label and no sub-tasks']);
  hc.addRow([]);
  hc.addRow(['Rows left out of the file']).font = { bold: true };
  const idList = (ids: string[]) => s(ids.length > 40 ? `${ids.slice(0, 40).join(', ')} and ${ids.length - 40} more` : ids.join(', '));
  if (plan.leftOut.excluded.length) hc.addRow([s(`${plural(plan.leftOut.excluded.length, 'row')} left out by a person's decision`), String(plan.leftOut.excluded.length), idList(plan.leftOut.excluded)]);
  for (const [k, ids] of Object.entries(plan.leftOut) as [LeftOutReason, string[]][]) {
    if (k !== 'excluded' && ids.length) hc.addRow([s(LEFT_OUT_WORDS[k]), String(ids.length), idList(ids)]);
  }
  if (!Object.values(plan.leftOut).some((x) => x.length)) hc.addRow(['None', '0', '']);
  for (const f of plan.featuresLeftOut) hc.addRow([s(`Feature ${f.id} has no anchor issue`), '', s(f.reason)]);
  hc.addRow([]);
  hc.addRow(['Word for word']).font = { bold: true };
  hc.addRow([s('Stories written in a no-format block'), String(plan.verbatim.noformat.length), idList(plan.verbatim.noformat)]);
  hc.addRow([s('Stories that may not show word for word'), String(plan.verbatim.mayDiffer.length), idList(plan.verbatim.mayDiffer)]);
  if (plan.verbatim.otherMayDiffer) hc.addRow([s('Other issues that may not show word for word'), String(plan.verbatim.otherMayDiffer), 'see the Note column below']);
  hc.addRow([]);
  const headRow = hc.addRow(['Issue ID', 'Register ID', 'Issue Type', 'Summary', 'Parent Issue ID', 'Parent summary', 'Note']);
  headRow.font = { bold: true };
  const byId = new Map(plan.nodes.map((n) => [n.issueId, n]));
  for (const n of plan.nodes) {
    const parent = n.parentId ? byId.get(n.parentId) : undefined;
    const note = n.kind === 'feature' ? `${n.note} Label ${featureLabel(n.feature!.id)}.` : n.note;
    hc.addRow([n.issueId, s(n.kind === 'story' ? n.row!.id : ''), s(n.type), s(n.summaryText), n.parentId, s(parent?.summaryText ?? ''), s(note)]);
    if (Number(n.issueId) % YIELD_EVERY === 0) await breathe();
  }
  [16, 12, 16, 60, 14, 45, 70].forEach((w, i) => (hc.getColumn(i + 1).width = w));

  await breathe();
  // Register text: the requirement exactly as stored, in a text cell, with no guard character
  const rt = wb.addWorksheet('Register text', { views: [{ state: 'frozen', ySplit: 1 }] });
  rt.addRow(['Issue ID', 'Register ID', 'Sheet', 'Row', 'Requirement exactly as stored']).font = { bold: true };
  rt.getColumn(5).numFmt = '@';
  rt.getColumn(5).alignment = { wrapText: true, vertical: 'top' };
  for (const r of registerTextRows(plan)) {
    const row = rt.addRow([r.issueId, s(r.rowId), s(r.sheet), String(r.rowNo), '']);
    row.getCell(5).value = r.requirement; // a plain string value: written as text, never as a formula
    if (Number(r.issueId) % YIELD_EVERY === 0) await breathe();
  }
  [10, 12, 16, 8, 100].forEach((w, i) => (rt.getColumn(i + 1).width = w));

  await breathe();
  const buf = await wb.xlsx.writeBuffer();
  return { body: Buffer.from(buf as ArrayBuffer), table };
}
