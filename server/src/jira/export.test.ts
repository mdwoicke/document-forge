import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { adfToText, blocksToAdf, blocksToText, blocksToWiki, escapeWiki, normaliseText } from './adf.ts';
import { DATA_CENTER_LABELS, FIXED_AFTER_LABELS, buildJiraRows, fieldMapping, importGuideSteps, toCsv, toXlsx, validateProject, validateRows } from './export.ts';
import { getParentChoices, setParentChoice } from './store.ts';
import { makeCtx } from './test-support.ts';

/** Small RFC 4180 parser: quoted fields, doubled quotes, CRLF records, newlines inside quotes. */
function parseCsv(s: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = '', i = 0, quoted = false;
  while (i < s.length) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { field += '"'; i += 2; continue; }
      if (c === '"') { quoted = false; i++; continue; }
      field += c; i++; continue;
    }
    if (c === '"') { quoted = true; i++; continue; }
    if (c === ',') { row.push(field); field = ''; i++; continue; }
    if (c === '\r' && s[i + 1] === '\n') { row.push(field); rows.push(row); row = []; field = ''; i += 2; continue; }
    if (c === '\n') throw new Error(`bare LF outside quotes at ${i}`);
    field += c; i++;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

describe('Jira CSV export', () => {
  const ctx = makeCtx();
  const t = buildJiraRows(ctx, 'p1');

  it('writes a BOM, CRLF records and parses back to the same table', () => {
    const csv = toCsv(t);
    expect(csv.startsWith('﻿')).toBe(true);
    expect(csv.endsWith('\r\n')).toBe(true);
    const parsed = parseCsv(csv.slice(1));
    expect(parsed[0]).toEqual(t.headers);
    expect(parsed.slice(1)).toEqual(t.rows);
    expect(parsed.every((r) => r.length === t.headers.length)).toBe(true);
  });

  it('has the SPEC columns with one Labels column per label', () => {
    const h = t.headers;
    expect(h.slice(0, 6)).toEqual(['Issue ID', 'Issue Type', 'Summary', 'Description', 'Parent', 'Priority']);
    expect(h.slice(-9)).toEqual([...FIXED_AFTER_LABELS, ...DATA_CENTER_LABELS, 'Outward issue link (Tests)']);
    expect(h.slice(-4, -1)).toEqual(['Epic Name', 'Epic Link', 'Parent (sub-tasks only)']);
    const nLabels = h.filter((x) => x === 'Labels').length;
    expect(nLabels).toBe(Math.max(...t.plan.rows.map((r) => r.labels.length)));
    expect(nLabels).toBeGreaterThan(1);
  });

  it('quotes commas, quotes and multi-line descriptions', () => {
    const csv = toCsv(t);
    expect(csv).toContain('""on time""'); // the story statement has a quoted phrase
    const sto = t.rows.find((r) => r[t.headers.indexOf('Forge ID')] === 'STO-001')!;
    const desc = sto[3];
    expect(desc).toContain('\n');
    expect(desc).toMatch(/h3\. Acceptance criteria\n\nGiven a well-formed enrollment file, with 3 records\nWhen the nightly intake runs\nThen all 3 records are processed/);
    expect(desc).toContain('h3. Source requirements');
    expect(desc).toContain('REQ-001');
    expect(desc).toContain('Feature: FEA-01 Receive and validate files');
    // No public address is set, so there is no localhost trace link in the file.
    expect(desc).toContain('Forge ID: STO-001.');
    expect(desc).not.toContain('Trace:');
    expect(desc).not.toContain('localhost');
    expect(t.traceIncluded).toBe(false);
    expect(importGuideSteps(t).join(' ')).toMatch(/no trace link/);
    expect(desc).toContain('3 points.');
    expect(sto[t.headers.indexOf('Story Points')]).toBe('3');
    expect(sto[t.headers.indexOf('Component')]).toBe('Intake gateway adapter');
    expect(sto[t.headers.indexOf('Sprint')]).toBe('Sprint 1');
    expect(sto[t.headers.indexOf('Priority')]).toBe('High');
  });

  it('lists parents before children with the default mapping (parent epic flattened, features as labels, tests unparented)', () => {
    const id = (n: string) => t.rows.find((r) => r[t.headers.indexOf('Forge ID')] === n)!;
    const col = (n: string, c: string) => id(n)[t.headers.indexOf(c)];
    expect(t.rows.some((r) => r[t.headers.indexOf('Forge ID')] === 'EPI-01')).toBe(false);
    // Features are not issues by default: no empty Story-level rows.
    expect(t.rows.some((r) => r[t.headers.indexOf('Forge ID')].startsWith('FEA-'))).toBe(false);
    const labels = (n: string) => id(n).filter((_, i) => t.headers[i] === 'Labels').filter(Boolean);
    expect(labels('EPI-02')).toContain('parent-epic-EPI-01');
    expect(labels('EPI-02')).toContain('forge-FRG');
    expect(col('STO-001', 'Parent')).toBe(col('EPI-02', 'Issue ID'));
    expect(labels('STO-001')).toContain('feature-FEA-01');
    expect(col('SUB-001', 'Issue Type')).toBe('Sub-task');
    expect(col('SUB-001', 'Parent')).toBe(col('STO-001', 'Issue ID'));
    // A Test is a standard type: never parented to its story; the link is a label and a line.
    expect(col('TC-0001', 'Issue Type')).toBe('Test');
    expect(col('TC-0001', 'Parent')).toBe('');
    expect(labels('TC-0001')).toContain('tests-STO-001');
    expect(col('TC-0001', 'Description')).toContain('Tests story STO-001 (label tests-STO-001).');
    expect(col('TC-0001', 'Description')).toContain('||\\#||Action||Expected result||');
    // ...and the issue link column names the story's Issue ID, so the importer links them.
    expect(col('TC-0001', 'Outward issue link (Tests)')).toBe(col('STO-001', 'Issue ID'));
    expect(col('STO-001', 'Outward issue link (Tests)')).toBe('');
    // Every story row comes before every test row, so the link target is already in the file.
    const typeIdx = t.headers.indexOf('Issue Type');
    const lastStory = t.rows.map((r) => r[typeIdx]).lastIndexOf('Story');
    const firstTest = t.rows.map((r) => r[typeIdx]).indexOf('Test');
    expect(lastStory).toBeLessThan(firstTest);
    expect(fieldMapping(t).find(([c]) => c === 'Outward issue link (Tests)')?.[1]).toMatch(/issue link.*"tests".*relates to/);
    expect(importGuideSteps(t).join(' ')).toMatch(/Outward issue link \(Tests\)" holds the Issue ID of the story/);
    // Data Center columns.
    expect(col('EPI-02', 'Epic Name')).toBe('Enrollment file intake');
    expect(col('STO-001', 'Epic Link')).toBe('Enrollment file intake');
    expect(col('STO-001', 'Epic Name')).toBe('');
    expect(col('SUB-001', 'Epic Link')).toBe('');
    expect(col('SUB-001', 'Parent (sub-tasks only)')).toBe(col('STO-001', 'Issue ID'));
    expect(col('STO-001', 'Parent (sub-tasks only)')).toBe('');
    expect(col('TC-0001', 'Epic Link')).toBe('');
    // 2 epics + 8 stories + 6 sub-tasks + 5 tests
    expect(t.rows).toHaveLength(21);
    const v = validateRows(t, t.typeLevels);
    expect(v.errors).toEqual([]);
    expect(v.ok).toBe(true);
  });

  it('flags a Test (or any standard type) parented to a Story, and other parents at the wrong level', () => {
    const table = {
      headers: ['Issue ID', 'Issue Type', 'Summary', 'Parent'],
      rows: [
        ['1', 'Epic', 'An epic', ''],
        ['2', 'Story', 'A story', '1'],
        ['3', 'Test', 'A test under the story', '2'],
        ['4', 'Story', 'A story under a story', '2'],
        ['5', 'Sub-task', 'A sub-task under the epic', '1'],
        ['6', 'Epic', 'An epic under an epic', '1'],
        ['7', 'Sub-task', 'A sub-task under the story', '2'],
      ],
    };
    const v = validateRows(table, { epic: 1, story: 0, test: 0, 'sub-task': -1 });
    expect(v.ok).toBe(false);
    expect(v.errors.map((e) => `${e.issueId}:${e.code}`).sort()).toEqual(['3:parent-wrong-level', '4:parent-wrong-level', '5:parent-wrong-level', '6:parent-wrong-level']);
    expect(v.errors.find((e) => e.issueId === '3')!.message).toMatch(/only have an epic as its parent/);
    // With a level above epic mapped, an epic may have a parent.
    const t2 = { headers: table.headers, rows: [['1', 'Initiative', 'Top', ''], ['2', 'Epic', 'Under top', '1']] };
    expect(validateRows(t2, { initiative: 2, epic: 1 }).ok).toBe(true);
    // A test type that really is a sub-task type may sit under its story.
    const t3 = { headers: table.headers, rows: [['1', 'Story', 'S', ''], ['2', 'Test Sub-task', 'T', '1']] };
    expect(validateRows(t3).ok).toBe(true);
  });

  it('uses the public address for trace links when one is set', () => {
    const c2 = makeCtx();
    c2.repo.setSetting('server.publicUrl', 'https://forge.example.test/');
    const t2 = buildJiraRows(c2, 'p1');
    const desc = t2.rows.find((r) => r[t2.headers.indexOf('Forge ID')] === 'STO-001')![3];
    expect(desc).toContain('Trace: https://forge.example.test/#/p/FRG/trace/STO-001');
    expect(t2.traceIncluded).toBe(true);
  });

  it('names the business requirement id and flags open questions and conflicts on stories', () => {
    const c2 = makeCtx();
    const r1 = c2.repo.node<{ sourceRef?: string }>('p1', 'REQ-001')!;
    c2.repo.updateNode('p1', 'REQ-001', { data: { ...r1.data, sourceRef: 'BR-011' } }, 'u1');
    c2.repo.createNode('p1', { id: 'Q-001', kind: 'question', title: 'Which cut-off time applies to late files?', data: { question: 'Which cut-off time applies to late files?', addressedTo: 'Enrollment Operations Lead', why: 'Late files.', blocking: true }, stage: 'quality' }, 'u1');
    c2.repo.addEdge('p1', 'REQ-001', 'Q-001', 'raises');
    c2.repo.createNode('p1', { id: 'Q-002', kind: 'question', title: 'Is the layout version fixed?', data: { question: 'Is the layout version fixed?', addressedTo: 'Data Architect', why: 'Layout.', blocking: true, answer: 'Accepted as a working assumption; still to be confirmed with the Data Architect.' }, stage: 'quality' }, 'u1');
    c2.repo.updateNode('p1', 'Q-002', { assumption: true }, 'u1');
    c2.repo.addEdge('p1', 'REQ-002', 'Q-002', 'raises');
    c2.repo.createNode('p1', { id: 'Q-003', kind: 'question', title: 'Answered', data: { question: 'Answered?', addressedTo: 'X', why: 'Y', blocking: true, answer: 'Yes, every night.' }, stage: 'quality' }, 'u1');
    c2.repo.addEdge('p1', 'REQ-003', 'Q-003', 'raises');
    c2.repo.addEdge('p1', 'REQ-002', 'REQ-003', 'conflicts');
    const t2 = buildJiraRows(c2, 'p1');
    const row = (n: string) => t2.rows.find((r) => r[t2.headers.indexOf('Forge ID')] === n)!;
    const labels = (n: string) => row(n).filter((_, i) => t2.headers[i] === 'Labels').filter(Boolean);
    expect(row('STO-001')[3]).toContain('REQ-001 (BR-011)');
    expect(row('TC-0001')[3]).toContain('REQ-001 (BR-011)');
    expect(labels('STO-001')).toContain('open-question');
    expect(row('STO-001')[3]).toContain('Open blocking question Q-001 (from REQ-001 (BR-011)): Which cut-off time applies to late files?');
    expect(labels('STO-002')).toEqual(expect.arrayContaining(['open-question', 'open-conflict']));
    expect(row('STO-002')[3]).toMatch(/Blocking question Q-002 .* only accepted as a working assumption/);
    expect(row('STO-002')[3]).toContain('Unresolved conflict between REQ-002 and REQ-003');
    // STO-006 derives (through EPI-03) from REQ-003, whose question is answered, but REQ-003 is in conflict.
    expect(labels('STO-006')).toEqual(expect.arrayContaining(['open-question', 'open-conflict']));
    for (const r of t2.rows) expect(r[3]).not.toContain('Answered?');
    expect(labels('SUB-001')).not.toContain('open-question');
  });

  it('emits the parent epic and nests stories under a mapped Feature type when configured', () => {
    const c2 = makeCtx();
    c2.repo.updateProject('p1', { settings: { ...c2.repo.getProject('p1')!.settings, jira: { projectKey: 'FRG', issueTypes: { l0: 'Initiative', l1: 'Epic', l2: 'Feature', l3: 'Story', l4: 'Sub-task', test: 'Test' }, fields: {}, testTarget: 'issue-type', labels: ['team alpha'], flattenParentEpic: false } as never } });
    const t2 = buildJiraRows(c2, 'p1', { includeTests: false });
    const get = (n: string, c: string) => t2.rows.find((r) => r[t2.headers.indexOf('Forge ID')] === n)![t2.headers.indexOf(c)];
    expect(get('EPI-01', 'Issue Type')).toBe('Initiative');
    expect(get('EPI-02', 'Parent')).toBe(get('EPI-01', 'Issue ID'));
    expect(get('FEA-01', 'Issue Type')).toBe('Feature');
    // A Feature is guessed at the standard level without site metadata, so stories still go to the epic.
    expect(get('STO-001', 'Parent')).toBe(get('EPI-02', 'Issue ID'));
    expect(t2.rows.flat()).toContain('team-alpha');
    expect(validateRows(t2, t2.typeLevels).ok).toBe(true);
  });

  it('catches a deliberately broken hierarchy', () => {
    const broken = {
      headers: ['Issue ID', 'Issue Type', 'Summary', 'Parent'],
      rows: [
        ['1', 'Epic', 'Epic one', ''],
        ['2', 'Story', 'Child listed before its parent', '3'],
        ['3', 'Epic', 'Late parent', ''],
        ['4', 'Sub-task', 'Orphan sub-task', ''],
        ['5', 'Story', '', '1'],
        ['6', 'Story', 'x'.repeat(256), '1'],
        ['7', 'Story', 'Missing parent', '99'],
        ['7', 'Story', 'Duplicate id', '1'],
      ],
    };
    const v = validateRows(broken);
    expect(v.ok).toBe(false);
    const codes = v.errors.map((e) => `${e.issueId}:${e.code}`);
    expect(codes).toEqual(expect.arrayContaining(['2:parent-after-child', '4:subtask-without-parent', '5:summary-empty', '6:summary-too-long', '7:parent-missing', '7:duplicate-id']));
    expect(v.errors.every((e) => e.message.length > 10)).toBe(true);
  });

  it('flags an issue link to an Issue ID that is not in the file', () => {
    const v = validateRows({ headers: ['Issue ID', 'Issue Type', 'Summary', 'Parent', 'Outward issue link (Tests)'], rows: [['1', 'Story', 'S', '', ''], ['2', 'Test', 'T', '', '1'], ['3', 'Test', 'U', '', '9'], ['4', 'Test', 'V', '', 'FRG-12']] });
    expect(v.errors.map((e) => `${e.issueId}:${e.code}`)).toEqual(['3:link-missing']);
  });

  it('reports every item with two parents and every test without a story as a notice, and uses a person\'s parent choice', () => {
    const c = makeCtx();
    c.repo.addEdge('p1', 'STO-003', 'SUB-001', 'parent'); // SUB-001 now has STO-001 (first) and STO-003
    c.repo.createNode('p1', { id: 'TC-0099', kind: 'test', title: 'Orphan test', stage: 'tests', data: { type: 'positive', layer: 'manual', steps: [], priority: 'low' } }, 'seed');
    const v = validateProject(c, 'p1');
    expect(v.ok).toBe(true);
    const two = v.notices!.find((n) => n.code === 'two-parents')!;
    expect(two.choice).toMatchObject({ childId: 'SUB-001', chosen: 'STO-001', why: 'first-linked' });
    expect(two.choice!.candidates.map((x) => x.id)).toEqual(['STO-001', 'STO-003']);
    expect(two.message).toMatch(/STO-001 is used because it was linked first/);
    expect(v.warnings).toContain(two.message);
    const orphan = v.notices!.find((n) => n.code === 'test-without-story')!;
    expect(orphan.items).toEqual([{ id: 'TC-0099', kind: 'test', title: 'Orphan test' }]);
    const rowsBefore = buildJiraRows(c, 'p1');
    const parentOf = (t: typeof rowsBefore, id: string) => { const row = t.rows.find((r) => r[t.headers.indexOf('Forge ID')] === id)!; return t.rows.find((r) => r[0] === row[t.headers.indexOf('Parent')])![t.headers.indexOf('Forge ID')]; };
    expect(parentOf(rowsBefore, 'SUB-001')).toBe('STO-001');
    // A person picks the other parent: the next export uses it, and says why. The backlog edges are untouched.
    const edgesBefore = JSON.stringify(c.repo._edges);
    setParentChoice(c.db, 'p1', 'SUB-001', 'STO-003', 'u1', '2026-12-14T00:00:00.000Z');
    const after = validateProject(c, 'p1');
    expect(after.notices!.find((n) => n.code === 'two-parents')!.choice).toMatchObject({ chosen: 'STO-003', why: 'person', chosenBy: 'u1' });
    expect(parentOf(buildJiraRows(c, 'p1'), 'SUB-001')).toBe('STO-003');
    expect(JSON.stringify(c.repo._edges)).toBe(edgesBefore);
    // A stale choice (no longer a parent) is ignored; clearing it restores the default.
    setParentChoice(c.db, 'p1', 'SUB-001', null, 'u1', '2026-12-14T00:00:00.000Z');
    expect(getParentChoices(c.db, 'p1').size).toBe(0);
    expect(parentOf(buildJiraRows(c, 'p1'), 'SUB-001')).toBe('STO-001');
  });

  it('builds an xlsx with Issues, Import guide and Hierarchy check sheets', async () => {
    const buf = await toXlsx(t);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as never);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Issues', 'Import guide', 'Hierarchy check']);
    const issues = wb.getWorksheet('Issues')!;
    expect((issues.getRow(1).values as unknown[]).slice(1)).toEqual(t.headers);
    expect(issues.rowCount).toBe(t.rows.length + 1);
    const guideText = (wb.getWorksheet('Import guide')!.getSheetValues() as unknown[][]).flat().join(' ');
    expect(guideText).toContain('External System Import');
    expect(guideText).toContain('Work item ID');
    expect(guideText).toContain('parent-epic-');
    expect(guideText).toContain('Jira Data Center');
    expect(guideText).toContain('Jira Cloud only');
    expect(guideText).toContain('Epic Link');
    const h = wb.getWorksheet('Hierarchy check')!;
    const rows = (h.getSheetValues() as unknown[][]).filter(Boolean).map((r) => r.slice(1));
    const sto = rows.find((r) => r[1] === 'STO-001')!;
    expect(sto[5]).toBe('Enrollment file intake'); // parent summary
    expect(sto[6]).toBe('FEA-01');                 // Forge parent
  });
});

describe('Jira wiki markup for the CSV', () => {
  it('escapes text that would turn into lists, links or macros, and writes real tables', () => {
    expect(escapeWiki('# not a list')).toBe('\\# not a list');
    expect(escapeWiki('- not a rule\n* not a bullet')).toBe('\\- not a rule\n\\* not a bullet');
    expect(escapeWiki('Cut-off [to be confirmed] in {code}')).toBe('Cut-off \\[to be confirmed\\] in \\{code\\}');
    expect(escapeWiki('h1. not a heading')).toBe('h1\\. not a heading');
    const w = blocksToWiki([
      { t: 'h', level: 3, text: 'Steps' },
      { t: 'p', text: '# First line\nSecond [x]' },
      { t: 'list', items: ['One', '# Two'] },
      { t: 'table', columns: ['#', 'Action'], rows: [['1', 'Pick a | b']] },
    ]);
    expect(w).toBe('h3. Steps\n\n\\# First line\nSecond \\[x\\]\n\n* One\n* \\# Two\n\n||\\#||Action||\n|1|Pick a \\| b|');
  });
});

describe('ADF', () => {
  it('renders blocks to ADF whose flattened text matches the plain text', () => {
    const blocks = [
      { t: 'h' as const, level: 3 as const, text: 'Steps' },
      { t: 'p' as const, text: 'Line one\nLine two' },
      { t: 'list' as const, items: ['First', 'Second'] },
      { t: 'table' as const, columns: ['#', 'Action'], rows: [['1', 'Drop the file']] },
    ];
    const adf = blocksToAdf(blocks);
    expect(adf).toMatchObject({ version: 1, type: 'doc' });
    const table = adf.content[3];
    expect(table.type).toBe('table');
    expect(table.content![0].content![0]).toMatchObject({ type: 'tableHeader', content: [{ type: 'paragraph' }] });
    expect(adf.content[2].content![0]).toMatchObject({ type: 'listItem', content: [{ type: 'paragraph' }] });
    expect(adf.content[1].content!.map((n) => n.type)).toEqual(['text', 'hardBreak', 'text']);
    expect(adfToText(adf)).toBe(normaliseText(blocksToText(blocks)));
  });
});
