// The register Jira file (design 6.1 to 6.3) on the synthetic register and the hostile rows, without HTTP: the tree and
// its counts, descoped capabilities producing nothing, the label fallback for each level, validateRows clean for every
// combination of the two modes, parent before child, sub-tasks per Solution, the team label on every row, the synced
// types, the verbatim round trip into CSV and Excel, safeCell on every cell class, and the 5,000 row budget.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { SOLUTION_JIRA_LABEL, defaultProfile, solutionOf, solutionState, type RegisterJiraProfile } from '../../../shared/reqregister.ts';
import { validateRows } from '../jira/export.ts';
import { REGISTER_ROWS, hostileRows, registerFixture, rid, seedLargeRegister, seedRegister, makeRegisterProject, type RegisterFixture } from './fixture.ts';
import { descriptionOf, jiraTable, jqlValue, planJiraFile, registerTextRows, tooLongIssues, validatePlan, type RegisterJiraPlan } from './jira-file.ts';
import { registerCsv, registerXlsx } from './jira-xlsx.ts';
import { levelPlan, typeLevels } from './profile.ts';
import { loadRegister } from './store.ts';
import { carrierOf, extractRequirementBlock, requirementFromDescription } from './verbatim.ts';
import { REVIEWER_TEXTS, notationHits } from './verbatim-check.ts';
import { trimCell } from '../../../shared/reqregister.ts';

const TEAM = 'team-vcdp';
const DANGER = /^[=+\-@\t\r]/;

let fx: RegisterFixture;
beforeAll(async () => {
  fx = registerFixture();
  await seedRegister(fx.ctx, fx.pid);
}, 60_000);
afterAll(() => fx?.close());

const profile = (over: Partial<RegisterJiraProfile> = {}): RegisterJiraProfile => ({ ...defaultProfile('VCDP', 'Veterans Community Dental Program'), ...over });
const plan = (p = profile(), pid = fx.pid) => planJiraFile(loadRegister(fx.ctx.db, pid), p, { teamLabel: TEAM });

/** The decisions a person makes so every row can be placed (what the e2e spec does through the routes). */
function decide(pid: string) {
  const db = fx.ctx.db;
  db.prepare("update reqreg_row set excluded = 1 where project_id = ? and id in (?, ?)").run(pid, rid(12), rid(16));
  const mv = db.prepare('update reqreg_row set capability_override = ? where project_id = ? and id = ?');
  mv.run('1.1.1', pid, rid(18)); mv.run('1.1', pid, rid(19)); mv.run('2.1', pid, rid(40)); mv.run('3.3.1', pid, rid(62));
}

function addFeature(pid: string, id: string, anchor: string, seq: number, name: string, rowIds: string[]) {
  const at = '2026-12-10T10:00:00.000Z';
  fx.ctx.db.prepare(`insert into reqreg_feature (project_id, id, anchor, seq, name, size, created_at, updated_at) values (?,?,?,?,?,?,?,?)`).run(pid, id, anchor, seq, name, 'M', at, at);
  const ins = fx.ctx.db.prepare('insert into reqreg_feature_row (project_id, row_id, feature_id) values (?,?,?)');
  for (const r of rowIds) ins.run(pid, r, id);
}

/** RFC 4180 reader for the tests: quoted fields, "" inside quotes, CRLF and new lines inside quotes. */
function parseCsv(text: string): string[][] {
  const s = text.replace(/^\uFEFF/, '');
  const out: string[][] = [];
  let row: string[] = []; let f = ''; let q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\r' && s[i + 1] === '\n') { row.push(f); out.push(row); row = []; f = ''; i++; }
    else f += c;
  }
  if (f || row.length) { row.push(f); out.push(row); }
  return out;
}

async function readXlsx(buf: Buffer): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  return wb;
}
const cellText = (v: ExcelJS.CellValue): string => (v === null || v === undefined ? '' : typeof v === 'object' && 'richText' in (v as object) ? (v as ExcelJS.CellRichTextValue).richText.map((r) => r.text).join('') : String(v));

describe('the tree (6.1)', () => {
  it('counts every level on the raw synthetic register and leaves out what cannot be placed, by reason', () => {
    const p = plan();
    expect(p.counts).toMatchObject({ initiatives: 1, parentEpics: 3, epics: 8, featureAnchors: 0, stories: 56 });
    expect(p.leftOut).toEqual({ excluded: [], blank: [rid(12)], descoped: [rid(16), rid(18)], 'no-capability': [rid(62)], 'not-on-map': [rid(40)], 'top-level': [rid(19)], 'no-epic': [] });
    // 1.3 Member portal is descoped: no epic, and nothing under it
    expect(p.nodes.filter((n) => n.kind === 'epic').map((n) => n.capability!.number)).toEqual(['1.1', '1.2', '2.1', '2.2', '2.3', '3.1', '3.2', '3.3']);
    expect(p.nodes.some((n) => n.capability && (n.capability.number.startsWith('1.3') || n.capability.number === '1.2.2'))).toBe(false);
    // sub-tasks: one per template name of each story's Solution, none for blank or unknown
    const live = loadRegister(fx.ctx.db, fx.pid).rows.filter((r) => p.nodes.some((n) => n.kind === 'story' && n.row!.id === r.id));
    const want = live.reduce((a, r) => { const v = solutionState(r.solutionText) === 'unknown' ? undefined : solutionOf(r.solutionText); return a + (v === 'dev' ? 3 : v === 'config' ? 3 : v === 'business-process' ? 1 : 0); }, 0);
    expect(p.counts.subtasks).toBe(want);
    expect(p.bySolution.blank).toBe(1);
    expect(p.bySolution.unknown).toBe(3);
  });

  it('lists every parent before its children and every row has the team label', () => {
    const p = plan();
    const seen = new Set<string>();
    for (const n of p.nodes) {
      if (n.parentId) expect(seen.has(n.parentId), `${n.issueId} after its parent`).toBe(true);
      seen.add(n.issueId);
      expect(n.labels[0]).toBe(TEAM);
    }
    expect(validatePlan(p).errors).toEqual([]);
  });

  it('gives a blank or unknown Solution no Solution label and no sub-tasks, and labels known ones', () => {
    const p = plan();
    const story = (id: string) => p.nodes.find((n) => n.kind === 'story' && n.row!.id === id)!;
    const subs = (id: string) => p.nodes.filter((n) => n.kind === 'subtask' && n.parentId === story(id).issueId);
    expect(story(rid(57)).labels.some((l) => l.startsWith('solution-'))).toBe(false);
    expect(subs(rid(57))).toEqual([]);
    expect(subs(rid(17))).toEqual([]); // "Development" is not one of the three
    expect(story(rid(1)).labels).toEqual([TEAM, 'solution-dev', 'cap-1.1.1']);
    expect(subs(rid(1)).map((n) => n.subtaskName)).toEqual(['Development', 'QA', 'UAT']);
    expect(subs(rid(2)).map((n) => n.subtaskName)).toEqual(['Development', 'QA', 'UAT']); // "dev" is Dev spelled another way
    expect(subs(rid(4)).map((n) => n.subtaskName)).toEqual(['UAT']);
    expect(story(rid(9)).labels).toContain(SOLUTION_JIRA_LABEL.config);
    expect(subs(rid(1))[0].summaryText).toMatch(/^Development: The system shall accept enrollment applications/);
    expect(subs(rid(1))[0].summaryText.length).toBeLessThanOrEqual('Development: '.length + 80);
  });

  it('follows the profile: empty epics, edited sub-task templates, Solution as a field', () => {
    const none = plan(profile({ emptyEpics: false }));
    expect(none.counts.epics).toBe(8); // every in-scope epic of the synthetic register has stories
    const p = plan(profile({ subtasks: { dev: ['Build'], config: [], 'business-process': ['UAT', 'Training'] }, solution: { as: 'field', fieldName: 'Solution' } }));
    const s1 = p.nodes.find((n) => n.kind === 'story' && n.row!.id === rid(1))!;
    expect(s1.labels.some((l) => l.startsWith('solution-'))).toBe(false);
    expect(p.nodes.filter((n) => n.kind === 'subtask' && n.parentId === s1.issueId).map((n) => n.subtaskName)).toEqual(['Build']);
    const t = jiraTable(p, { offset: 0, limit: 50 });
    expect(t.headers).toContain('Solution');
    const iSol = t.headers.indexOf('Solution');
    const row1 = t.rows.find((r) => r[t.headers.indexOf('Register ID')] === rid(1))!;
    expect(row1[iSol]).toBe('Dev');
  });

  it('a feature becomes one anchor under the epic of its anchor; its stories carry feature-<id>', async () => {
    const f = makeRegisterProject(fx.ctx, 'With features');
    await seedRegister(fx.ctx, f.pid);
    addFeature(f.pid, 'F-2.1.1-01', '2.1.1', 1, 'Provider credential tracking', [rid(20), rid(21)]);
    addFeature(f.pid, 'F-1.2.2-01', '1.2.2', 1, 'Welcome kit', [rid(16)]); // only a descoped row: no anchor
    const p = plan(profile(), f.pid);
    const anchors = p.nodes.filter((n) => n.kind === 'feature');
    expect(anchors).toHaveLength(1);
    expect(anchors[0]).toMatchObject({ type: 'Story', labels: [TEAM, 'feature', 'feature-F-2.1.1-01', 'cap-2.1.1'] });
    const epic = p.nodes.find((n) => n.issueId === anchors[0].parentId)!;
    expect(epic.capability!.number).toBe('2.1');
    const stories = p.nodes.filter((n) => n.kind === 'story' && n.labels.includes('feature-F-2.1.1-01'));
    expect(stories.map((n) => n.row!.id)).toEqual([rid(20), rid(21)]);
    expect(stories.every((n) => n.parentId === epic.issueId)).toBe(true);
    expect(p.featuresLeftOut).toEqual([{ id: 'F-1.2.2-01', reason: 'its anchor capability is descoped' }]);
    expect(p.jql.find((l) => l.id === 'dev-without-feature')!.jql).toContain('labels not in ("feature-F-2.1.1-01")');
    expect(p.jql.find((l) => l.id === 'feature-F-2.1.1-01')!.jql).toBe('project = VCDP AND labels = "team-vcdp" AND labels = "feature-F-2.1.1-01"');
  });
});

describe('features whose anchor is gone, and rows that are not Dev (finding 6)', () => {
  it('gives no anchor and no feature label for a descoped anchor or one no longer on the map; a non-Dev row never gets the label', async () => {
    const f = makeRegisterProject(fx.ctx, 'Feature edge cases');
    await seedRegister(fx.ctx, f.pid);
    decide(f.pid);
    addFeature(f.pid, 'F-2.1.1-01', '2.1.1', 1, 'Credentials', [rid(20), rid(24)]); // R-0024 is Business Process
    addFeature(f.pid, 'F-1.3.1-01', '1.3.1', 1, 'Portal', [rid(18)]); // 1.3.1 is descoped; R-0018 was moved to 1.1.1
    addFeature(f.pid, 'F-9.9.9-01', '9.9.9', 1, 'Gone', [rid(1)]); // the anchor is not on the map
    addFeature(f.pid, 'F-2.1.2-01', '2.1.2', 1, 'Only config', [rid(25), rid(26)]);
    const p = plan(profile(), f.pid);
    const story = (id: string) => p.nodes.find((n) => n.kind === 'story' && n.row!.id === id)!;
    expect(p.nodes.filter((n) => n.kind === 'feature').map((n) => n.feature!.id)).toEqual(['F-2.1.1-01']);
    expect(p.featuresLeftOut).toEqual(expect.arrayContaining([
      { id: 'F-1.3.1-01', reason: 'its anchor capability is descoped' },
      { id: 'F-9.9.9-01', reason: 'its anchor capability is no longer on the map' },
      { id: 'F-2.1.2-01', reason: 'none of its rows in the file is Dev' },
    ]));
    const all = p.nodes.flatMap((n) => n.labels);
    for (const gone of ['feature-F-1.3.1-01', 'feature-F-9.9.9-01', 'feature-F-2.1.2-01']) expect(all).not.toContain(gone);
    expect(story(rid(20)).labels).toContain('feature-F-2.1.1-01');
    expect(story(rid(24)).labels).not.toContain('feature-F-2.1.1-01');
    expect(story(rid(24)).note).toMatch(/Solution is not Dev/);
    expect(story(rid(1)).labels.some((l) => l.startsWith('feature-'))).toBe(false);
    const anchor = p.nodes.find((n) => n.kind === 'feature')!;
    expect(anchor.featureRowIds).toEqual([rid(20)]);
    expect(descriptionOf(anchor)).toContain(`* Requirements in this file with its label: ${rid(20).replace("-", "\\-")}`);
    expect(descriptionOf(story(rid(24)))).not.toContain('Feature');
  });
});

describe('the verbatim report and the long Description (findings 1, 2 and 5)', () => {
  it('names the rows written in a no-format block and the ones that may not show word for word', async () => {
    const v = makeRegisterProject(fx.ctx, 'Verbatim report');
    await seedRegister(fx.ctx, v.pid, { hostile: true });
    decide(v.pid);
    const rows = loadRegister(fx.ctx.db, v.pid).rows;
    const back = rows.find((r) => r.requirement.startsWith('A path C:'))!;
    const wiki = rows.find((r) => r.requirement.startsWith('h1. Not a heading'))!;
    const odd = rows.find((r) => r.id === rid(30))!;
    fx.ctx.db.prepare('update reqreg_row set requirement = ?, source = ? where project_id = ? and id = ?').run('A backslash \\ and a {noformat} tag', 'C:\\docs', v.pid, odd.id);
    const p = plan(profile(), v.pid);
    expect(p.verbatim.noformat).toEqual(expect.arrayContaining([back.id, wiki.id]));
    expect(p.verbatim.mayDiffer).toEqual([odd.id]);
    expect(carrierOf(loadRegister(fx.ctx.db, v.pid).rows.find((r) => r.id === odd.id)!.requirement)).toBe('fallback');
    const story = p.nodes.find((n) => n.kind === 'story' && n.row!.id === odd.id)!;
    expect(story.note).toMatch(/May not show word for word/);
    expect(p.nodes.find((n) => n.kind === 'story' && n.row!.id === back.id)!.note).toMatch(/no-format block/);
  });
  it('finds a Description over 32,767 characters, and only then', async () => {
    const l = makeRegisterProject(fx.ctx, 'Long text');
    await seedRegister(fx.ctx, l.pid);
    decide(l.pid);
    expect(tooLongIssues(plan(profile(), l.pid))).toEqual([]);
    // 20,000 characters that each need a backslash: 40,000 once escaped
    fx.ctx.db.prepare('update reqreg_row set requirement = ? where project_id = ? and id = ?').run('(x)'.repeat(6700), l.pid, rid(5));
    const long = tooLongIssues(plan(profile(), l.pid));
    expect(long).toHaveLength(1);
    expect(long[0].rowId).toBe(rid(5));
    expect(long[0].length).toBeGreaterThan(32_767);
  });
});

describe('the label fallback and the level map (6.2)', () => {
  const combos: [string, 'issue' | 'label', 'issue' | 'label'][] = [['both issues', 'issue', 'issue'], ['initiative a label', 'label', 'issue'], ['parent epic a label', 'issue', 'label'], ['both labels', 'label', 'label']];
  for (const [name, im, pm] of combos) {
    it(`validateRows is clean with ${name}`, async () => {
      const p = profile({ initiative: { name: 'Veterans Community Dental Program', mode: im, type: 'Initiative' }, parentEpic: { mode: pm, type: 'Parent Epic' } });
      const fp = plan(p);
      const table = jiraTable(fp);
      const v = validateRows(table, typeLevels(p));
      expect(v.errors, JSON.stringify(v.errors.slice(0, 3))).toEqual([]);
      expect(fp.nodes.some((n) => n.kind === 'initiative')).toBe(im === 'issue');
      expect(fp.nodes.some((n) => n.kind === 'parent-epic')).toBe(pm === 'issue');
      const epics = fp.nodes.filter((n) => n.kind === 'epic');
      const stories = fp.nodes.filter((n) => n.kind === 'story');
      if (im === 'label') for (const n of [...epics, ...stories]) expect(n.labels).toContain('initiative-veterans-community-dental-program');
      if (pm === 'label') {
        expect(epics.find((n) => n.capability!.number === '2.1')!.labels).toContain('parent-epic-2');
        expect(stories.find((n) => n.row!.id === rid(1))!.labels).toContain('parent-epic-1');
        expect(fp.labelCounts.parentEpic).toBe(3);
      }
      // the parent of an epic: the parent epic, else the initiative (shifted down to level 2), else none
      const epicParent = fp.nodes.find((n) => n.issueId === epics[0].parentId);
      expect(epicParent?.kind).toBe(pm === 'issue' ? 'parent-epic' : im === 'issue' ? 'initiative' : undefined);
      const lv = levelPlan(p);
      expect(lv).toMatchObject({ initiative: im === 'issue' ? (pm === 'issue' ? 3 : 2) : null, parentEpic: pm === 'issue' ? 2 : null });
      // the same holds on the CSV as Jira reads it
      expect(validateRows({ headers: table.headers, rows: parseCsv(registerCsv(fp).body.toString('utf8')).slice(1) }, typeLevels(p)).errors).toEqual([]);
    });
  }
});

describe('the ready JQL', () => {
  it('fills in the project key and labels, quoted where needed', () => {
    const p = plan();
    const j = Object.fromEntries(p.jql.map((l) => [l.id, l.jql]));
    expect(j.team).toBe('project = VCDP AND labels = "team-vcdp"');
    expect(j['solution-dev']).toBe('project = VCDP AND labels = "team-vcdp" AND labels = "solution-dev"');
    expect(j['solution-business-process']).toContain('labels = "solution-business-process"');
    expect(j['dev-without-feature']).toBe(j['solution-dev']);
    expect(j['cap-2.1']).toBe('project = VCDP AND labels = "team-vcdp" AND labels in ("cap-2.1", "cap-2.1.1", "cap-2.1.1.1", "cap-2.1.2")');
    expect(p.jql.filter((l) => l.id.startsWith('cap-'))).toHaveLength(8);
    expect(jqlValue('AND')).toBe('"AND"');
    expect(jqlValue('say "hi"')).toBe('"say \\"hi\\""');
    const f = plan(profile({ solution: { as: 'field', fieldName: 'Delivery "Solution"' } }));
    expect(f.jql.find((l) => l.id === 'solution-config')!.jql).toBe('project = VCDP AND labels = "team-vcdp" AND "Delivery \\"Solution\\"" = Config');
    const off = plan(profile({ capabilityLabel: false }));
    expect(off.jql.find((l) => l.id === 'cap-off')!.note).toMatch(/no capability labels/);
  });
});

describe('synced types', () => {
  it('counts the issues of each type marked as synced', () => {
    const p = plan(profile({ syncedTypes: ['epic', 'Initiative'] }));
    expect(p.syncedHits).toEqual([{ type: 'Initiative', count: 1 }, { type: 'epic', count: 8 }]);
    expect(plan().syncedHits).toEqual([]);
  });
});

describe('the verbatim round trip and the formula guard (6.3)', () => {
  let hp: RegisterJiraPlan; let hostilePid: string;
  beforeAll(async () => {
    const h = makeRegisterProject(fx.ctx, 'Hostile');
    hostilePid = h.pid;
    await seedRegister(fx.ctx, h.pid, { hostile: true });
    decide(h.pid);
    hp = plan(profile(), h.pid);
  }, 60_000);

  it('exports every row it should, hostile ones included (so the checks below are not empty)', () => {
    const exported = registerTextRows(hp).map((r) => r.requirement);
    const want = hostileRows().map((x) => x.requirement.replace(/\r\n?/g, '\n').trim());
    for (const w of want) expect(exported, w.slice(0, 40)).toContain(w);
    expect(exported).toContain(REGISTER_ROWS[49][3]); // R-0050 starts with =
    expect(exported).toContain(REGISTER_ROWS[50][3]); // R-0051 multi-line
    expect(hp.counts.stories).toBe(60 + want.length);
  });

  it('Description, CSV and Excel give the requirement back byte for byte; no cell can run as a formula', async () => {
    const rows = loadRegister(fx.ctx.db, hostilePid).rows;
    const byId = new Map(rows.map((r) => [r.id, r]));
    const { body: csv, table } = registerCsv(hp);
    const cDesc = table.headers.indexOf('Description'); const cReg = table.headers.indexOf('Register ID'); const cSum = table.headers.indexOf('Summary');
    let stories = 0;
    for (const r of table.rows) {
      if (!r[cReg]) continue;
      stories++;
      const row = byId.get(r[cReg])!;
      expect(requirementFromDescription(r[cDesc]), row.id).toBe(row.requirement);
      expect(notationHits(extractRequirementBlock(r[cDesc])!), row.id).toEqual([]);
      if (row.requirement.includes('\\')) expect(r[cDesc].startsWith('h3. Requirement\n{noformat}\n'), row.id).toBe(true);
      expect(r[cSum].length).toBeLessThanOrEqual(255);
    }
    expect(stories).toBe(hp.counts.stories);
    // CSV parsed back gives the same cells, and no cell starts with a formula character
    const back = parseCsv(csv.toString('utf8'));
    expect(back[0]).toEqual(table.headers);
    expect(back.slice(1)).toEqual(table.rows);
    for (const line of back) for (const cell of line) expect(DANGER.test(cell), cell.slice(0, 30)).toBe(false);
    // a summary that would start with = gets the apostrophe
    const r50 = table.rows.find((r) => r[cReg] === rid(50))!;
    expect(r50[cSum]).toBe(`'${REGISTER_ROWS[49][3]}`);

    // Excel: read back with exceljs
    const { body } = await registerXlsx(hp, { projectName: 'Hostile', sharedJira: true });
    const wb = await readXlsx(body);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Issues', 'Import guide', 'Ready JQL', 'Hierarchy check', 'Register text']);
    const rt = wb.getWorksheet('Register text')!;
    let n = 0;
    rt.eachRow((row, i) => {
      if (i === 1) return;
      n++;
      const id = cellText(row.getCell(2).value);
      const v = row.getCell(5).value;
      expect(typeof v, id).toBe('string');
      expect(v, id).toBe(byId.get(id)!.requirement);
    });
    expect(n).toBe(hp.counts.stories);
    // every cell of every sheet is a string or empty, and none starts with a formula character, except the
    // Register text requirement column (the documented exception)
    for (const ws of wb.worksheets) {
      ws.eachRow((row) => row.eachCell((c, col) => {
        const v = c.value;
        expect(v === null || typeof v === 'string' || (typeof v === 'object' && 'richText' in (v as object)), `${ws.name} ${c.address}`).toBe(true);
        if (ws.name === 'Register text' && col === 5) return;
        expect(DANGER.test(cellText(v)), `${ws.name} ${c.address}: ${cellText(v).slice(0, 30)}`).toBe(false);
      }));
    }
    // the Issues sheet holds the same cells as the CSV
    const is = wb.getWorksheet('Issues')!;
    const r2 = is.getRow(2).values as ExcelJS.CellValue[];
    expect(r2.slice(1).map(cellText)).toEqual(table.rows[0]);
    const multi = rows.find((r) => r.id === rid(51))!;
    let found = false;
    rt.eachRow((row) => { if (cellText(row.getCell(2).value) === rid(51)) { found = true; expect(row.getCell(5).value).toBe(multi.requirement); } });
    expect(found).toBe(true);
    expect(multi.requirement).toContain('\n- the member ID\n');
  }, 60_000);

  it('a feature name that starts like a formula (the Flows tab pre-fills names from callout text) is text in CSV and Excel', async () => {
    const NAME = '=HYPERLINK("http://bad.example.test","x") intake';
    addFeature(hostilePid, 'F-2.1.1-01', '2.1.1', 1, NAME, [rid(20), rid(21)]);
    const fp = plan(profile(), hostilePid);
    const { body: csv } = registerCsv(fp);
    const back = parseCsv(csv.toString('utf8'));
    expect(back.flat().some((c) => c.includes(NAME))).toBe(true);
    for (const line of back) for (const cell of line) expect(DANGER.test(cell), cell.slice(0, 30)).toBe(false);
    const wb = await readXlsx((await registerXlsx(fp, { projectName: 'Hostile', sharedJira: true })).body);
    let seen = 0;
    for (const ws of wb.worksheets) {
      ws.eachRow((row) => row.eachCell((c, col) => {
        const t = cellText(c.value);
        if (t.includes(NAME)) seen++;
        expect(c.formula ?? null, `${ws.name} ${c.address}`).toBeNull();
        if (ws.name === 'Register text' && col === 5) return;
        expect(DANGER.test(t), `${ws.name} ${c.address}: ${t.slice(0, 30)}`).toBe(false);
      }));
    }
    expect(seen).toBeGreaterThan(0);
    fx.ctx.db.prepare('delete from reqreg_feature_row where project_id = ?').run(hostilePid);
    fx.ctx.db.prepare('delete from reqreg_feature where project_id = ?').run(hostilePid);
  }, 60_000);

  it('the Hierarchy check sheet starts with the counts per level and per Solution; the guide names what 6.3 asks', async () => {
    const { body } = await registerXlsx(hp, { projectName: 'Hostile', sharedJira: true });
    const wb = await readXlsx(body);
    const hc = wb.getWorksheet('Hierarchy check')!;
    expect(cellText(hc.getCell('A1').value)).toBe('Counts per level');
    const col = (c: string) => { const out: string[] = []; hc.eachRow((r) => out.push(cellText(r.getCell(c).value))); return out; };
    const a = col('A'); const b = col('B');
    expect(b[a.indexOf('Stories')]).toBe(String(hp.counts.stories));
    expect(b[a.indexOf('Sub-tasks')]).toBe(String(hp.counts.subtasks));
    expect(b[a.indexOf('Epics')]).toBe('8');
    expect(b[a.indexOf('Dev')]).toBe(String(hp.bySolution.dev));
    const guide: string[] = []; wb.getWorksheet('Import guide')!.eachRow((r) => guide.push(cellText(r.getCell(2).value)));
    const g = guide.join('\n');
    for (const want of [/Levels above Epic/, /Register ID/, /Shared Jira mode is on/, /Word for word/, /Known limits/, /team label team-vcdp/, /32,767/]) expect(g).toMatch(want);
    const jq: string[] = []; wb.getWorksheet('Ready JQL')!.eachRow((r) => jq.push(cellText(r.getCell(2).value)));
    expect(jq).toContain('project = VCDP AND labels = "team-vcdp" AND labels = "solution-dev"');
  }, 60_000);
});

describe('the reviewer texts through the whole file (finding 1)', () => {
  it('CSV, Excel Issues and Register text give every reviewer text back exactly, with no notation Jira could read', async () => {
    const v = makeRegisterProject(fx.ctx, 'Reviewer texts');
    await seedRegister(fx.ctx, v.pid);
    decide(v.pid);
    const up = fx.ctx.db.prepare("update reqreg_row set requirement = ?, solution_text = 'Dev' where project_id = ? and id = ?");
    // R-0012 is the blank row that decide() leaves out, so the texts go on the rows that are placed
    const target = loadRegister(fx.ctx.db, v.pid).rows.filter((r) => !r.excluded && r.id !== rid(12)).map((r) => r.id);
    const texts = [...REVIEWER_TEXTS, 'A backslash \\ and a {noformat} tag', 'Cheeky :P and &amp; here'].map((t) => trimCell(t).text);
    texts.forEach((t, i) => up.run(t, v.pid, target[i]));
    const p = plan(profile(), v.pid);
    expect(tooLongIssues(p)).toEqual([]); // the 30,599 character text needs no escape, so it fits
    const { body: csv, table } = registerCsv(p);
    const back = parseCsv(csv.toString('utf8'));
    expect(back.slice(1)).toEqual(table.rows);
    const cD = table.headers.indexOf('Description'); const cR = table.headers.indexOf('Register ID');
    const stored = new Map(loadRegister(fx.ctx.db, v.pid).rows.map((r) => [r.id, r.requirement]));
    let seen = 0;
    for (const r of back.slice(1)) {
      if (!r[cR] || !texts.includes(stored.get(r[cR])!)) continue;
      seen++;
      const req = stored.get(r[cR])!;
      if (carrierOf(req) === 'fallback') { expect(p.verbatim.mayDiffer).toContain(r[cR]); continue; }
      expect(requirementFromDescription(r[cD]), r[cR]).toBe(req);
      expect(notationHits(extractRequirementBlock(r[cD])!), r[cR]).toEqual([]);
      expect(r[cD].length).toBeLessThanOrEqual(32_767);
    }
    expect(seen).toBe(texts.length);
    const wb = await readXlsx((await registerXlsx(p, { projectName: 'Reviewer', sharedJira: false })).body);
    let rt = 0;
    wb.getWorksheet('Register text')!.eachRow((row, i) => { if (i === 1) return; const id = cellText(row.getCell(2).value); if (texts.includes(stored.get(id)!)) { rt++; expect(row.getCell(5).value, id).toBe(stored.get(id)); } });
    expect(rt).toBe(texts.length);
    const is = wb.getWorksheet('Issues')!;
    const xD: string[] = []; is.eachRow((row, i) => { if (i > 1) xD.push(cellText(row.getCell(cD + 1).value)); });
    expect(xD).toEqual(table.rows.map((r) => r[cD]));
  }, 60_000);
});

describe('the 5,000 row budget', () => {
  // Integration fix: measured alone about 0.2 s (plan), 0.25 s (CSV) and 2.5 s (Excel). The plan's 2 s and the CSV's 10 s
  // are many times that; the Excel limit goes from 10 s to 25 s (about 10 times the measured time) so a loaded machine
  // does not fail it. Writing a file grows with its cells; no step compares rows with rows.
  it('builds the CSV in under 10 seconds and the Excel file in under 25 seconds for 5,000 rows (measured 0.25 s and 2.5 s alone), and the plan fast', async () => {
    const big = makeRegisterProject(fx.ctx, 'Large');
    await seedLargeRegister(fx.ctx, big.pid, 5000);
    let t = performance.now();
    const reg = loadRegister(fx.ctx.db, big.pid);
    const p = planJiraFile(reg, profile(), { teamLabel: TEAM });
    const v = validatePlan(p);
    const tPlan = performance.now() - t;
    expect(p.counts.stories).toBe(5000);
    expect(v.errors).toEqual([]);
    t = performance.now();
    const csv = registerCsv(planJiraFile(loadRegister(fx.ctx.db, big.pid), profile(), { teamLabel: TEAM }));
    const tCsv = performance.now() - t;
    t = performance.now();
    const xlsx = await registerXlsx(planJiraFile(loadRegister(fx.ctx.db, big.pid), profile(), { teamLabel: TEAM }), { projectName: 'Large', sharedJira: true });
    const tXlsx = performance.now() - t;
    console.log(`[budget] 5,000 rows: load+plan+validate ${Math.round(tPlan)} ms, CSV ${Math.round(tCsv)} ms (${csv.body.length} bytes, ${csv.table.rows.length} issues), Excel ${Math.round(tXlsx)} ms (${xlsx.body.length} bytes)`);
    expect(tPlan).toBeLessThan(2000);
    expect(tCsv).toBeLessThan(10_000);
    expect(tXlsx).toBeLessThan(25_000);
  }, 120_000);
});
