// Recording Jira keys from a Jira export: a line joined by a Register ID column or a Description ID line must also agree
// with this register (fixer D, finding 1). Every register numbers its rows from R-0001 and a shared Jira site holds other
// teams' issues, so an ID alone is never enough: the Summary, the team label (shared Jira mode) or the Description must
// show the issue is this register's, and every one of them that the file can show must agree.
import { afterEach, describe, expect, it } from 'vitest';
import { registerFixture, rid, seedRegister, type RegisterFixture } from './fixture.ts';
import { insertFeature } from './form-readback.ts';
import { getImport, getRev, loadFeatures, loadRowRecords } from './store.ts';
import { clearWorkbookCache } from './importer.ts';
import { registerDescription, storySummary, wikiBlock } from './verbatim.ts';
import { REFUSAL_TEXT, SUMMARY_DETAIL, planKeys, readKeyFile, type KeyPlan, type RegisterView } from './keyload.ts';

let fx: RegisterFixture | undefined;
afterEach(() => { fx?.close(); fx = undefined; clearWorkbookCache(); });

const TEAM = 'team-vcdp';
function view(f: RegisterFixture, teamLabel: string | null = TEAM): RegisterView {
  return {
    mapping: getImport(f.ctx.db, f.pid, 'active')!.mapping!, teamLabel,
    rows: loadRowRecords(f.ctx.db, f.pid).map((r) => ({ id: r.id, sheet: r.sheet, rowNo: r.row_no, requirement: r.requirement, textHash: r.text_hash, jiraKey: r.jira_key, excluded: !!r.excluded, gone: !!r.gone })),
    features: loadFeatures(f.ctx.db, f.pid).map((x) => ({ id: x.id, name: x.name, jiraKey: x.jiraKey })),
    rev: getRev(f.ctx.db, f.pid),
  };
}
const csvCell = (s: string) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const csv = (rows: string[][]) => Buffer.from(rows.map((r) => r.map(csvCell).join(',')).join('\r\n'), 'utf8');
const plan = async (f: RegisterFixture, rows: string[][], team: string | null = TEAM): Promise<KeyPlan> => planKeys(await readKeyFile(csv(rows)), view(f, team), 'sha');
const req = (f: RegisterFixture, id: string) => loadRowRecords(f.ctx.db, f.pid).find((r) => r.id === id)!.requirement;
const desc = (f: RegisterFixture, id: string) => registerDescription(req(f, id), [['Register ID', id]]);
const codes = (p: KeyPlan) => p.refused.map((r) => [r.line, r.code]);

describe('a line joined by its Register ID must agree with this register', () => {
  it('another team\'s export line is refused; this team\'s own line is recorded', async () => {
    fx = registerFixture();
    await seedRegister(fx.ctx, fx.pid);
    const p = await plan(fx, [
      ['Issue key', 'Summary', 'Register ID', 'Labels', 'Labels'],
      ['OTHER-11', 'Another team\'s unrelated story', rid(33), 'team-other', ''], // 2: the reviewer's line
      ['OTHER-12', storySummary(req(fx, rid(34))), rid(34), 'team-other', ''], // 3: even a Summary that agrees: not our label
      ['VCDP-135', storySummary(req(fx, rid(35))), rid(35), 'backend', TEAM], // 4: ours (the label in the second Labels column)
    ]);
    expect(codes(p)).toEqual([[2, 'summary-differs'], [3, 'label-missing']]);
    expect(p.refused[1].detail).toBe(`The team label is ${TEAM}.`);
    expect(p.refused[0].detail).toBe(SUMMARY_DETAIL.cannotTell);
    expect(p.writes.map((w) => [w.id, w.key, w.joinedBy])).toEqual([[rid(35), 'VCDP-135', 'register-id']]);
    for (const r of p.refused) expect(r.reason).toBe(REFUSAL_TEXT[r.code]);
  });

  it('outside shared Jira mode the label is not checked; the Summary still is', async () => {
    fx = registerFixture();
    await seedRegister(fx.ctx, fx.pid);
    const p = await plan(fx, [
      ['Issue key', 'Summary', 'Register ID', 'Labels'],
      ['OTHER-11', 'unrelated', rid(33), 'team-other'],
      ['VCDP-134', storySummary(req(fx, rid(34))), rid(34), 'team-other'],
    ], null);
    expect(codes(p)).toEqual([[2, 'summary-differs']]);
    expect(p.writes.map((w) => w.id)).toEqual([rid(34)]);
  });

  it('a Summary edited in Jira is refused with its own reason, and the Description tells which it was', async () => {
    fx = registerFixture();
    await seedRegister(fx.ctx, fx.pid);
    const p = await plan(fx, [
      ['Issue key', 'Summary', 'Description', 'Register ID'],
      ['VCDP-101', `${storySummary(req(fx, rid(1)))} (edited)`, desc(fx, rid(1)), rid(1)], // 2: edited in Jira
      ['VCDP-102', 'changed in the register', registerDescription('An older text of the row.', [['Register ID', rid(2)]]), rid(2)], // 3
      ['VCDP-103', storySummary(req(fx, rid(3))), registerDescription('An older text of the row.', [['Register ID', rid(3)]]), rid(3)], // 4
      ['VCDP-104', storySummary(req(fx, rid(4))), desc(fx, rid(4)).replace(/\n/g, '\r\n'), rid(4)], // 5: CRLF read as LF
    ]);
    expect(codes(p)).toEqual([[2, 'summary-differs'], [3, 'summary-differs'], [4, 'description-differs']]);
    expect(p.refused.map((r) => r.detail)).toEqual([SUMMARY_DETAIL.editedInJira, SUMMARY_DETAIL.textChanged, undefined]);
    expect(p.writes.map((w) => w.id)).toEqual([rid(4)]);
  });

  it('a file with no column to check by refuses every line joined by an ID, in plain words', async () => {
    fx = registerFixture();
    await seedRegister(fx.ctx, fx.pid);
    const p = await plan(fx, [['Issue key', 'Register ID', 'Status'], ['VCDP-101', rid(1), 'Done'], ['VCDP-102', rid(2), 'Done']]);
    expect(codes(p)).toEqual([[2, 'not-this-register'], [3, 'not-this-register']]);
    expect(p.refused[0].reason).toMatch(/^The Register ID matches but nothing else shows this issue belongs to this register/);
    expect(p.writes).toEqual([]);
    // a blank Summary is not a check; the labels are, in shared Jira mode
    const q = await plan(fx, [['Issue key', 'Register ID', 'Summary', 'Labels'], ['VCDP-101', rid(1), '', TEAM], ['VCDP-102', rid(2), '', '']]);
    expect(codes(q)).toEqual([[3, 'label-missing']]);
    expect(q.writes.map((w) => w.id)).toEqual([rid(1)]);
  });

  it('a Description ID line is checked the same way; a feature anchor by its name', async () => {
    fx = registerFixture();
    await seedRegister(fx.ctx, fx.pid);
    const f = insertFeature(fx.ctx.db, fx.pid, { anchor: '2.1.1', name: 'Provider credential tracking', rowIds: [rid(20)] });
    const fd = (name: string) => `h3. Feature\n${wikiBlock(name)}\n\nh3. From the register\n* Feature ID: ${f.replace(/-/g, '\\-')}`;
    const p = await plan(fx, [
      ['Issue key', 'Summary', 'Description'],
      ['VCDP-105', storySummary(req(fx, rid(5))), desc(fx, rid(5))], // 2: ours
      ['OTHER-6', 'Another register\'s story', desc(fx, rid(6)).replace(req(fx, rid(6)), 'Another register\'s requirement.')], // 3
      ['VCDP-107', storySummary(req(fx, rid(7))), `* Register ID: ${rid(7)}`], // 4: no Requirement block
      ['VCDP-900', storySummary(`Feature ${f}: Provider credential tracking`), fd('Provider credential tracking')], // 5
      ['OTHER-901', storySummary(`Feature ${f}: Provider credential tracking`), fd('Some other feature')], // 6
    ]);
    expect(codes(p)).toEqual([[3, 'summary-differs'], [4, 'description-differs'], [6, 'description-differs']]);
    expect(p.refused[0].detail).toBe(SUMMARY_DETAIL.textChanged);
    expect(p.writes.map((w) => [w.kind, w.id, w.joinedBy])).toEqual([['row', rid(5), 'description'], ['feature', f, 'description']]);
  });

  it('a line joined by an exact Summary needs nothing more (the Summary is the check)', async () => {
    fx = registerFixture();
    await seedRegister(fx.ctx, fx.pid);
    const p = await plan(fx, [['Issue key', 'Summary', 'Labels'], ['VCDP-108', storySummary(req(fx, rid(8))), 'team-other']]);
    expect(p.writes.map((w) => [w.id, w.joinedBy])).toEqual([[rid(8), 'summary']]);
  });
});
