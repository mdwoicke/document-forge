// Jira CSV and Excel export of the backlog (and optionally test cases), with a hierarchy validator.
// The file serves both importers: Jira Cloud keeps the hierarchy through Issue ID and Parent; Jira Data
// Center links stories to epics through Epic Name and Epic Link and uses Parent Id for sub-tasks only.
// A Test cannot be a child of a Story, so each test row names its story's Issue ID in an issue link
// column, which both importers turn into a link of the type chosen on the mapping step (see RESEARCH.md).
import ExcelJS from 'exceljs';
import type { Ctx } from '../context.ts';
import { blocksToWiki, escapeWiki } from './adf.ts';
import type { FullMapping } from './mapping.ts';
import { buildPlan, guessLevel, publicBaseUrl, type Plan, type PlannedRow, type PlanNotice } from './plan.ts';

export const FIXED_BEFORE_LABELS = ['Issue ID', 'Issue Type', 'Summary', 'Description', 'Parent', 'Priority'] as const;
export const FIXED_AFTER_LABELS = ['Story Points', 'Acceptance Criteria', 'Forge ID', 'Component', 'Sprint'] as const;
/** Data Center columns: map these instead of Parent there (Cloud ignores them; leave them unmapped). */
export const DATA_CENTER_LABELS = ['Epic Name', 'Epic Link', 'Parent (sub-tasks only)'] as const;
/**
 * Issue link column for test rows, holding the Issue ID of the story the test checks. The importer does
 * not read the link type from the header (it is chosen on the mapping step) and creates the link from the
 * row's issue outwards, so the test row "tests" the story. Only present when the file has test rows.
 */
export function testLinkHeader(m: FullMapping): string { return `Outward issue link (${(m.testLinkType || 'Tests').trim()})`; }
export const isLinkHeader = (h: string) => /^(outward|inward) issue link \(/i.test(h.trim());

export interface JiraTable {
  headers: string[];
  rows: string[][];
}
export interface JiraRows extends JiraTable {
  plan: Plan;
  /** One per row, same order: what the hierarchy sheet shows. */
  meta: { issueId: string; nodeId: string; issueType: string; summary: string; parentIssueId: string; parentSummary: string; forgeParentId: string; note: string }[];
  subtaskTypes: string[];
  /** Lower-case work type name -> Jira hierarchy level (2 above epic, 1 epic, 0 standard, -1 sub-task). */
  typeLevels: Record<string, number>;
  /** False when no public address is set, so the trace link line is left out of every description. */
  traceIncluded: boolean;
}

export type ValidationCode = 'parent-missing' | 'parent-after-child' | 'parent-wrong-level' | 'subtask-without-parent' | 'summary-too-long' | 'summary-empty' | 'duplicate-id' | 'self-parent' | 'link-missing';
export interface ValidationIssue { row: number; issueId: string; code: ValidationCode; message: string }
export interface ValidationResult {
  ok: boolean; rows: number; errors: ValidationIssue[]; warnings: string[];
  /** The warnings that concern particular items, with those items, for the screen. Each one is also in warnings. */
  notices?: PlanNotice[];
}

/** Hierarchy level of each work type in this mapping, as the CSV importer will treat it. */
export function typeLevelsFor(m: FullMapping): Record<string, number> {
  const out: Record<string, number> = {};
  const set = (name: string | undefined, lv: number) => { const k = (name ?? '').trim().toLowerCase(); if (k) out[k] = lv; };
  for (const n of [m.issueTypes.l2, m.issueTypes.l3, m.issueTypes.test]) if (n) set(n, guessLevel(n, m));
  set(m.issueTypes.l1 || 'Epic', 1);
  set(m.issueTypes.l4 || 'Sub-task', -1);
  if (!m.flattenParentEpic && m.issueTypes.l0) set(m.issueTypes.l0, 2);
  return out;
}

export function buildJiraRows(ctx: Ctx, projectId: string, opts: { includeTests?: boolean } = {}): JiraRows {
  const plan = buildPlan(ctx, projectId, { includeTests: opts.includeTests, testsParented: true });
  const ids = new Map<string, number>();
  plan.rows.forEach((r, i) => ids.set(r.nodeId, i + 1));
  const maxLabels = Math.max(1, ...plan.rows.map((r) => r.labels.length));
  const withLinks = plan.rows.some((r) => r.kind === 'test');
  const headers = [...FIXED_BEFORE_LABELS, ...Array.from({ length: maxLabels }, () => 'Labels'), ...FIXED_AFTER_LABELS, ...DATA_CENTER_LABELS, ...(withLinks ? [testLinkHeader(plan.mapping)] : [])];
  const byNode = new Map(plan.rows.map((r) => [r.nodeId, r]));
  const rows: string[][] = [];
  const meta: JiraRows['meta'] = [];
  for (const r of plan.rows) {
    const parentId = r.parentNodeId ? String(ids.get(r.parentNodeId) ?? '') : '';
    const parent = r.parentNodeId ? byNode.get(r.parentNodeId) : undefined;
    const labels = Array.from({ length: maxLabels }, (_, i) => r.labels[i] ?? '');
    const epicName = r.kind === 'backlog' && r.jiraLevel === 1 ? r.summary : '';
    const epicLink = r.kind === 'backlog' && r.jiraLevel === 0 && parent?.jiraLevel === 1 ? parent.summary : '';
    const subtaskParent = r.jiraLevel === -1 ? parentId : '';
    // A test that is not a sub-task of its story links to it instead (the label stays as a fallback).
    const linkTo = r.kind === 'test' && r.storyNodeId && !r.parentNodeId ? String(ids.get(r.storyNodeId) ?? '') : '';
    rows.push([
      String(ids.get(r.nodeId)), r.issueType, r.summary, blocksToWiki(r.blocks), parentId, r.priority,
      ...labels,
      r.storyPoints !== undefined ? formatPoints(r.storyPoints) : '', escapeWiki(r.acceptanceText), r.nodeId, r.component, r.sprint,
      epicName, epicLink, subtaskParent,
      ...(withLinks ? [linkTo] : []),
    ]);
    meta.push({
      issueId: String(ids.get(r.nodeId)), nodeId: r.nodeId, issueType: r.issueType, summary: r.summary,
      parentIssueId: parentId, parentSummary: parent?.summary ?? '',
      forgeParentId: r.kind === 'test' ? (r.storyNodeId ?? '') : (r.forgeParentId ?? ''),
      note: hierarchyNote(r, byNode),
    });
  }
  const epicNames = plan.rows.filter((r) => r.kind === 'backlog' && r.jiraLevel === 1).map((r) => r.summary.trim().toLowerCase());
  const dupEpics = [...new Set(epicNames.filter((n, i) => epicNames.indexOf(n) !== i))];
  if (dupEpics.length) {
    const message = `${dupEpics.length === 1 ? 'Two epics share a summary' : `${dupEpics.length} epic summaries are shared`}, so their Epic Name is not unique. Data Center links stories by Epic Name; rename one epic before importing there.`;
    plan.warnings.push(message);
    plan.notices.push({ code: 'epic-name-shared', message, items: plan.rows.filter((r) => r.kind === 'backlog' && r.jiraLevel === 1 && dupEpics.includes(r.summary.trim().toLowerCase())).map((r) => ({ id: r.nodeId, kind: 'backlog' as const, title: r.summary })) });
  }
  const m = plan.mapping;
  return { headers, rows, meta, plan, subtaskTypes: [m.issueTypes.l4 || 'Sub-task', 'Sub-task', 'Subtask'], typeLevels: typeLevelsFor(m), traceIncluded: !!publicBaseUrl(ctx) };
}

function hierarchyNote(r: PlannedRow, byNode: Map<string, PlannedRow>): string {
  if (r.kind === 'test') return r.storyNodeId ? (r.parentNodeId ? `Sub-task of ${r.storyNodeId}.` : `Tests ${r.storyNodeId}; a Test cannot be a child of a Story in Jira, so it is linked to the story through the issue link column, with the label tests-${r.storyNodeId} as a fallback.`) : 'Not linked to a story.';
  if (r.forgeParentId && r.forgeParentId !== r.parentNodeId) {
    const via = byNode.get(r.forgeParentId);
    return via ? `Forge parent ${r.forgeParentId} is at the same Jira level, so the parent is one level further up; the link is kept as a label.`
      : `Forge parent ${r.forgeParentId} is not exported as an issue; it is kept as a label.`;
  }
  return r.parentNodeId ? '' : 'Top level.';
}

/** Story points as a plain number with a dot decimal separator. */
function formatPoints(n: number): string { return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100); }

const LEVEL_RULE: Record<number, string> = {
  [-1]: 'a sub-task can only have a standard work type such as a Story or Task as its parent',
  0: 'a standard work type such as a Story, Task or Test can only have an epic as its parent',
  1: 'an epic can only have a parent when a level above epic (for example Initiative) is mapped',
  2: 'the top level cannot have a parent',
};

/**
 * Checks the hierarchy rules Jira's importer depends on: every Parent refers to an earlier Issue ID
 * exactly one hierarchy level up (sub-task under a standard type, standard type under an epic, epic
 * under a mapped level above epic), no sub-task without a parent, summaries present and at most 255
 * characters, unique Issue IDs. `levels` is a type -> level map, or a list of sub-task type names.
 */
export function validateRows(table: JiraTable, levels: Record<string, number> | string[] = ['Sub-task', 'Subtask']): ValidationResult {
  const col = (name: string) => table.headers.indexOf(name);
  const cId = col('Issue ID'), cType = col('Issue Type'), cSum = col('Summary'), cPar = col('Parent');
  const cLinks = table.headers.map((h, i) => (isLinkHeader(h) ? i : -1)).filter((i) => i >= 0);
  const allIds = new Set(table.rows.map((r) => (r[cId] ?? '').trim()).filter(Boolean));
  const map: Record<string, number> = Array.isArray(levels) ? Object.fromEntries(levels.map((s) => [s.trim().toLowerCase(), -1])) : levels;
  const levelOf = (type: string): number => {
    const k = type.trim().toLowerCase();
    if (k in map) return map[k];
    if (/sub-?task/.test(k)) return -1;
    return k === 'epic' ? 1 : 0;
  };
  const errors: ValidationIssue[] = [];
  const warnings: string[] = [];
  const seen = new Map<string, string>(); // Issue ID -> type
  table.rows.forEach((r, i) => {
    const row = i + 2; // spreadsheet row number, after the header
    const id = (r[cId] ?? '').trim();
    const parent = cPar >= 0 ? (r[cPar] ?? '').trim() : '';
    const type = (r[cType] ?? '').trim();
    const summary = r[cSum] ?? '';
    if (id && seen.has(id)) errors.push({ row, issueId: id, code: 'duplicate-id', message: `Row ${row}: Issue ID ${id} is used more than once.` });
    if (parent) {
      if (parent === id) errors.push({ row, issueId: id, code: 'self-parent', message: `Row ${row}: issue ${id} names itself as its parent.` });
      else if (!seen.has(parent)) {
        const later = table.rows.some((o, j) => j > i && (o[cId] ?? '').trim() === parent);
        errors.push(later
          ? { row, issueId: id, code: 'parent-after-child', message: `Row ${row}: parent ${parent} appears after issue ${id}; Jira needs parents listed first.` }
          : { row, issueId: id, code: 'parent-missing', message: `Row ${row}: parent ${parent} of issue ${id} is not in the file.` });
      } else {
        const ptype = seen.get(parent)!;
        const cl = levelOf(type), pl = levelOf(ptype);
        if (pl !== cl + 1) errors.push({ row, issueId: id, code: 'parent-wrong-level', message: `Row ${row}: the ${type} ${id} has the ${ptype} ${parent} as its parent, which Jira will not accept: ${LEVEL_RULE[Math.max(-1, Math.min(2, cl))]}.` });
      }
    }
    for (const c of cLinks) {
      const to = (r[c] ?? '').trim();
      // A link may name an Issue ID in this file or the key of an issue already in Jira (PROJ-12).
      if (to && !allIds.has(to) && !/^[A-Z][A-Z0-9_]*-\d+$/.test(to)) errors.push({ row, issueId: id, code: 'link-missing', message: `Row ${row}: issue ${id} links to ${to}, which is not an Issue ID in the file.` });
    }
    if (levelOf(type) === -1 && !parent) errors.push({ row, issueId: id, code: 'subtask-without-parent', message: `Row ${row}: ${type} ${id} has no parent; Jira rejects sub-tasks without one.` });
    if (!summary.trim()) errors.push({ row, issueId: id, code: 'summary-empty', message: `Row ${row}: issue ${id} has an empty summary.` });
    else if ([...summary].length > 255) errors.push({ row, issueId: id, code: 'summary-too-long', message: `Row ${row}: the summary of issue ${id} is ${[...summary].length} characters; Jira allows 255.` });
    if (id && !seen.has(id)) seen.set(id, type);
  });
  if (!table.rows.length) warnings.push('There is nothing to export yet: the backlog is empty.');
  return { ok: errors.length === 0, rows: table.rows.length, errors, warnings };
}

export function validateProject(ctx: Ctx, projectId: string, opts: { includeTests?: boolean } = {}): ValidationResult {
  const t = buildJiraRows(ctx, projectId, opts);
  return validationOf(t);
}

/** Hierarchy check of the rows plus the plan's own warnings, with the items they concern. */
export function validationOf(t: JiraRows): ValidationResult {
  const v = validateRows(t, t.typeLevels);
  return { ...v, warnings: [...t.plan.warnings, ...v.warnings], notices: t.plan.notices };
}

/** Compact ASCII-only summary for the X-Forge-Validation header (the endpoint has the full result). */
export function validationHeader(v: ValidationResult): string {
  const compact = { ok: v.ok, rows: v.rows, errors: v.errors.length, warnings: v.warnings.length, first: v.errors.slice(0, 3).map((e) => e.message) };
  // (notices are not repeated here: the validate endpoint has them)
  let s = JSON.stringify(compact).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  if (s.length > 4000) s = JSON.stringify({ ok: v.ok, rows: v.rows, errors: v.errors.length, warnings: v.warnings.length });
  return s;
}

// ---------- CSV (RFC 4180, CRLF, UTF-8 BOM, every field quoted) ----------
export function csvField(s: string): string { return `"${String(s ?? '').replace(/"/g, '""')}"`; }

export function toCsv(table: JiraTable): string {
  const lines = [table.headers, ...table.rows].map((r) => r.map(csvField).join(','));
  return '﻿' + lines.join('\r\n') + '\r\n';
}

// ---------- Excel ----------
export async function toXlsx(t: JiraRows): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Document Forge';
  wb.created = new Date();
  const issues = wb.addWorksheet('Issues', { views: [{ state: 'frozen', ySplit: 1 }] });
  issues.addRow(t.headers).font = { bold: true };
  for (const r of t.rows) issues.addRow(r);
  t.headers.forEach((h, i) => {
    const c = issues.getColumn(i + 1);
    c.width = isLinkHeader(h) ? 26 : h === 'Description' || h === 'Acceptance Criteria' ? 60 : h === 'Summary' || h === 'Epic Name' || h === 'Epic Link' ? 45 : h === 'Labels' ? 22 : 14;
    if (h === 'Description' || h === 'Acceptance Criteria') c.alignment = { wrapText: true, vertical: 'top' };
  });

  const guide = wb.addWorksheet('Import guide');
  guide.getColumn(1).width = 6; guide.getColumn(2).width = 110;
  const m = t.plan.mapping;
  const steps = importGuideSteps(t);
  guide.addRow(['', `Importing ${t.plan.project.name} into Jira project ${m.projectKey}`]).font = { bold: true, size: 14 };
  guide.addRow([]);
  steps.forEach((s, i) => guide.addRow([i + 1, s]).alignment = { wrapText: true, vertical: 'top' });
  guide.addRow([]);
  guide.addRow(['', 'Field mapping to choose in the importer']).font = { bold: true };
  const mapStart = guide.rowCount + 1;
  guide.addRow(['', 'CSV column  ->  Jira field']).font = { italic: true };
  for (const [col, field] of fieldMapping(t)) guide.addRow(['', `${col}  ->  ${field}`]).alignment = { wrapText: true };
  guide.getCell(`B${mapStart}`).font = { italic: true };
  if (t.plan.warnings.length) {
    guide.addRow([]);
    guide.addRow(['', 'Notes on this file']).font = { bold: true };
    for (const w of t.plan.warnings) guide.addRow(['', w]).alignment = { wrapText: true };
  }

  const h = wb.addWorksheet('Hierarchy check', { views: [{ state: 'frozen', ySplit: 1 }] });
  h.addRow(['Issue ID', 'Forge ID', 'Issue Type', 'Summary', 'Parent Issue ID', 'Parent summary', 'Forge parent', 'Note']).font = { bold: true };
  for (const r of t.meta) h.addRow([r.issueId, r.nodeId, r.issueType, r.summary, r.parentIssueId, r.parentSummary, r.forgeParentId, r.note]);
  [10, 12, 14, 45, 14, 45, 12, 70].forEach((w, i) => (h.getColumn(i + 1).width = w));

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf as ArrayBuffer);
}

export function fieldMapping(t: JiraRows): [string, string][] {
  return [
    ['Issue ID', 'Work item ID (Cloud) or Issue Id (Data Center)'],
    ['Issue Type', 'Work type (Issue Type)'],
    ['Summary', 'Summary'],
    ['Description', 'Description (written in Jira wiki markup, which both importers read)'],
    ['Parent', 'Cloud only: Parent. On Data Center do not map this column'],
    ['Priority', 'Priority'],
    ['Labels (every Labels column)', 'Labels'],
    ['Story Points', t.plan.mapping.fields.storyPoints ? `Story Points (${t.plan.mapping.fields.storyPoints})` : 'Story Points, or "Story point estimate" in team-managed projects'],
    ['Acceptance Criteria', t.plan.mapping.fields.acceptanceCriteria ? `Acceptance Criteria (${t.plan.mapping.fields.acceptanceCriteria})` : 'Your acceptance criteria field, or do not map (it is also in the Description)'],
    ['Forge ID', t.plan.mapping.fields.forgeId ? `Forge ID (${t.plan.mapping.fields.forgeId})` : 'A text custom field if you have one, otherwise do not map (it is also in the Description)'],
    ['Component', 'Component/s (the component must already exist in the project)'],
    ['Sprint', 'Do not map unless sprints with these exact names already exist'],
    ['Epic Name', 'Data Center only: Epic Name. On Cloud do not map this column'],
    ['Epic Link', 'Data Center only: Epic Link (it holds the Epic Name of the story\'s epic). On Cloud do not map this column'],
    ['Parent (sub-tasks only)', 'Data Center only: Parent Id. On Cloud do not map this column'],
    ...(t.headers.some(isLinkHeader) ? [[testLinkHeader(t.plan.mapping), `Cloud and Data Center: an issue link. Choose the link type "${linkWord(t)}" (Cloud: "Map to a link type", then "${linkWord(t)}"). If your site has no ${t.plan.mapping.testLinkType || 'Tests'} link type, choose "relates to"`] as [string, string]] : []),
  ];
}

export function importGuideSteps(t: JiraRows): string[] {
  const m = t.plan.mapping;
  const s = [
    `In Jira, open the project ${m.projectKey}. Check that it has these work types: ${[...new Set(t.rows.map((r) => r[1]))].join(', ')}.`,
    'Jira Cloud: open Settings (the cog), choose System, then External System Import, then CSV. Project admins can also use the Import work items option from the project\'s create menu. Jira Data Center: open Administration, then System, then External System Import, then CSV.',
    'Upload the "Issues" sheet saved as CSV (or the CSV file from Document Forge). The file is UTF-8 with a comma delimiter.',
    `Choose the existing project ${m.projectKey} as the destination.`,
    'On the field mapping step, map each column as listed below. Map every "Labels" column to Labels: there is one column per label.',
    'Jira Cloud: map "Issue ID" to "Work item ID" and "Parent" to "Parent", and leave Epic Name, Epic Link and "Parent (sub-tasks only)" unmapped. Every parent row is listed before its children, so Jira can link them in one pass.',
    'Jira Data Center: map "Issue ID" to "Issue Id", "Parent (sub-tasks only)" to "Parent Id", "Epic Name" to Epic Name and "Epic Link" to Epic Link, and leave "Parent" unmapped. Stories then join their epic by its Epic Name.',
    'Do not map date columns: the file has none, so the date format setting can stay as it is.',
    'Run the validation step in the importer, then start the import. Keep the import log: it lists the key Jira gave each Issue ID.',
    'Afterwards, compare the result with the "Hierarchy check" sheet: every child should sit under the parent summary shown there.',
    'The direct push from Document Forge works with Jira Cloud only. For Jira Data Center, use this file.',
  ];
  if (m.flattenParentEpic) s.push('The parent epic is not imported as an issue. Each epic carries a label "parent-epic-<id>" instead, so you can filter by it or add a higher level later.');
  if (!m.issueTypes.l2) s.push('Features are not imported as issues, because Jira has no level between epic and story by default. Each story carries the label "feature-<id>" and names its feature in the description, and sits directly under the epic. To import features as issues, map a Feature work type in Document Forge first.');
  if (t.plan.rows.some((r) => r.kind === 'test')) s.push(`Test cases are rows of type "${m.issueTypes.test || 'Test'}". This is a standard work type, not a sub-task type, so Jira cannot put a test under its story: test rows have no Parent. Instead the column "${testLinkHeader(m)}" holds the Issue ID of the story; map it to an issue link of type "${linkWord(t)}" so each test is linked to its story. The link type must already exist in Jira (an admin adds it under Issue linking); if it does not, map the column to "relates to". As a fallback, test rows also carry the label "tests-<story id>", a "Tests story" line in the description, and the label "forge-test". Importing the same file twice creates the links twice.`);
  if (!t.traceIncluded) s.push('The descriptions have no trace link back to Document Forge, because no public address for Document Forge is set. An admin can set one on the Jira screen.');
  return s;
}

/** The outward description of the test link type, as the importer's dropdown shows it. */
function linkWord(t: JiraRows): string { const n = (t.plan.mapping.testLinkType || 'Tests').trim(); return n.toLowerCase() === 'tests' ? 'tests' : n.toLowerCase() === 'relates' ? 'relates to' : n; }

export async function exportBuffer(ctx: Ctx, projectId: string, format: 'csv' | 'xlsx', opts: { includeTests?: boolean } = {}): Promise<{ body: Buffer; validation: ValidationResult; fileName: string; contentType: string }> {
  const t = buildJiraRows(ctx, projectId, opts);
  const validation = validationOf(t);
  const base = `${t.plan.project.key}-jira-import`;
  if (format === 'xlsx') return { body: await toXlsx(t), validation, fileName: `${base}.xlsx`, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  return { body: Buffer.from(toCsv(t), 'utf8'), validation, fileName: `${base}.csv`, contentType: 'text/csv; charset=utf-8' };
}
