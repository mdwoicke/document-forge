// The planning and Scrum documents: RAID log, RACI, Definition of Ready and Done, ceremonies, status report and
// stakeholder update, rendered from the seeded fixture with a stakeholder register and kickoff notes attached.
import { describe, it, expect } from 'vitest';
import type { DocBlock, DocType, QuestionData, Sentence, Stakeholder, StakeholderRegister } from '../../../../shared/types.ts';
import { eligibilityFixture } from '../fixture.ts';
import { loadGraph, type Graph } from '../graph.ts';
import { renderFromGraph } from '../registry.ts';
import { readMeetingRecords, datesIn, longDate } from '../people.ts';
import { RACI_RULES } from './raci.ts';
import { raidId, decisionsNeeded, withoutPlaceholder, planOf, roleGroup, functionWords, holderOf, raidOwner } from './delivery.ts';
import { shortDecision } from './status-report.ts';
import { readerText } from './plan-facts.ts';
import { decidedBy } from './raid.ts';

type Table = Extract<DocBlock, { t: 'table' }>;
const text = (b: DocBlock): string => b.t === 'table' ? [b.columns.join(' '), ...b.rows.map((r) => r.cells.join(' '))].join('\n') : b.t === 'list' ? b.items.map((i) => i.text).join('\n') : b.t === 'mermaid' ? b.code : b.text;
const all = (g: Graph, t: DocType) => renderFromGraph(g, t).blocks.map(text).join('\n');
const table = (g: Graph, t: DocType, id: string) => renderFromGraph(g, t).blocks.find((b) => b.id === id) as Table;

let n = 0;
const sent = (doc: string, section: string, kind: Sentence['kind'], txt: string, table?: { headers: string[]; cells: string[] }): Sentence =>
  ({ id: `${doc}:${n}`, docId: doc, docVersionId: doc, idx: n++, sectionPath: [section], kind, text: txt, hash: String(n), ...(table ? { table: { row: n, ...table } } : {}) });

const KICKOFF: Sentence[] = [
  sent('k', 'Kickoff', 'prose', 'Date: 16 November 2026, 10:00 to 11:30 Eastern Time'),
  sent('k', 'Decisions', 'list-item', 'Files arriving on a holiday are loaded with the next business day\'s files.'),
  sent('k', 'Actions', 'table-row', 'No.: A-1; Action: Confirm the reject threshold.; Owner: Enrollment Operations Lead; Due: 25 November 2026', { headers: ['No.', 'Action', 'Owner', 'Due'], cells: ['A-1', 'Confirm the reject threshold.', 'Enrollment Operations Lead', '25 November 2026'] }),
  sent('k', 'Actions', 'table-row', 'No.: 2; Action: Bring the policy reference.; Owner: Dana Whitfield; Due: Next session', { headers: ['No.', 'Action', 'Owner', 'Due'], cells: ['2', 'Bring the policy reference.', 'Dana Whitfield', 'Next session'] }),
  sent('k', 'Next', 'prose', 'Next meeting: 30 November 2026, same time.'),
];

const person = (name: string | undefined, role: string, interest = ''): Stakeholder => ({
  key: role, name, nameStatus: name ? 'named' : 'withheld', role, mentions: [{ docId: 'b', docName: 'BRD.docx', version: 1, sentenceId: 'b:1', idx: 1, source: 'Stakeholder table', sentence: sent('b', 'Stakeholders', 'table-row', `Role: ${role}; Interest: ${interest}`) }],
  places: 1, documents: ['BRD.docx'], ties: [],
});
const REGISTER: StakeholderRegister = {
  stakeholders: [person('Dana Whitfield', 'Enrollment Operations Lead'), person(undefined, 'Director, Member Services', 'Business owner'), person('Priya Raman', 'Product Owner'), person('Tom Hale', 'Tidewater Account Manager')],
  documents: [{ id: 'b', name: 'BRD.docx' }], restored: 0,
};

function graph(over: { register?: StakeholderRegister; files?: boolean; start?: string } = {}) {
  const { ctx, project, repo } = eligibilityFixture(over.start ? { sprintStartDate: over.start } : {});
  const g = loadGraph(ctx, project.id);
  g.stakeholders = () => over.register ?? REGISTER;
  if (over.files !== false) g.sources = { ...g.sources, files: [{ docId: 'k', name: 'Kickoff-Notes.md', format: 'md', versionId: 'k', primary: false, sentences: () => KICKOFF }] };
  return { g, ctx, project, repo };
}

describe('meeting records and dates', () => {
  it('reads action tables and decision lists, resolving "Next session" to the next meeting date', () => {
    const r = readMeetingRecords([{ name: 'Kickoff-Notes.md', sentences: KICKOFF }]);
    expect(r.actions.map((a) => [a.ref, a.owner, a.due])).toEqual([['A-1', 'Enrollment Operations Lead', '2026-11-25'], ['A-2', 'Dana Whitfield', '2026-11-30']]);
    expect(r.actions[0].raised).toBe('2026-11-16');
    expect(r.decisions).toHaveLength(1);
    expect(datesIn('by 31 December 2027 or March 3, 2028')).toEqual(['2027-12-31', '2028-03-03']);
    expect(longDate('2027-01-04')).toBe('4 January 2027');
  });

  it('replaces a bracketed placeholder with the question that would fill it', () => {
    const r = withoutPlaceholder('No channel is set. Working assumption: alerts go by [channel].', 'How is the analyst alerted?');
    expect(r.incomplete).toBe(true);
    expect(r.text).not.toMatch(/\[channel\]/);
    expect(r.text).toContain('How is the analyst alerted?');
  });
});

describe('RAID log', () => {
  const { g } = graph();
  it('shows ids by type, with raised, due and status on every row, and probability only on risks', () => {
    expect(raidId(g.get('RSK-02')!as never)).toBe('ASM-02');
    expect(raidId(g.get('RSK-03')!as never)).toBe('DEP-03');
    for (const id of ['raid:table:risks', 'raid:table:assumptions', 'raid:table:dependencies']) {
      const t = table(g, 'raid', id);
      const c = (name: string) => t.columns.findIndex((x) => x === name);
      expect(t.columns.includes('Probability')).toBe(id === 'raid:table:risks');
      for (const r of t.rows) {
        expect(r.cells[c('Raised')]).toMatch(/\d{4}/);
        expect(r.cells[c('Status')]).toMatch(/^Open/);
        expect(r.cells[t.columns.length - 2] || r.cells[c('Status') - 1]).toBeTruthy();
        expect(r.refs ?? [], 'a row never cites its own id').not.toContain(r.cells[0]);
      }
    }
    expect(table(g, 'raid', 'raid:table:assumptions').rows[0].cells[0]).toBe('ASM-02');
  });

  it('brings in the kickoff actions with owners and due dates, and the decisions', () => {
    const a = table(g, 'raid', 'raid:table:actions');
    expect(a.rows.map((r) => r.cells[0])).toEqual(['A-1', 'A-2']);
    expect(a.rows[1].cells[2]).toMatch(/^Dana Whitfield/);
    expect(a.rows[0].cells[4]).toBe('25 Nov 2026');
    expect(table(g, 'raid', 'raid:table:decisions').rows[0].cells[0]).toMatch(/holiday/);
  });

  it('says plainly when no meeting notes exist', () => {
    expect(all(graph({ files: false }).g, 'raid')).toMatch(/None of the source documents holds an action table/);
  });
});

describe('RACI matrix', () => {
  const { g } = graph();
  const m = table(g, 'raci', 'raci:table:matrix');
  it('has exactly one A and at least one R on every row', () => {
    for (const r of m.rows) {
      const cells = r.cells.slice(1).flatMap((c) => c.split('/'));
      expect(cells.filter((c) => c === 'A'), r.cells[0]).toHaveLength(1);
      expect(cells.filter((c) => c === 'R').length, r.cells[0]).toBeGreaterThan(0);
    }
  });
  it('takes A from the rule table: the business owner signs off requirements and UAT, the product owner the backlog', () => {
    const col = (h: string) => m.columns.findIndex((c) => c.startsWith(h));
    const row = (label: string) => m.rows.find((r) => r.cells[0] === label)!;
    expect(row(RACI_RULES.requirements.label).cells[col('Sponsor')]).toBe('A');
    expect(row(RACI_RULES.uat.label).cells[col('Sponsor')]).toBe('A');
    expect(row(RACI_RULES.backlog.label).cells[col('Product owner')]).toBe('A');
    expect(row(RACI_RULES.build.label).cells[col('Build team')]).toMatch(/A/);
  });
  it('never makes an external party responsible or accountable, and names people from the register', () => {
    const ext = m.columns.findIndex((c) => c.startsWith('External'));
    expect(ext).toBeGreaterThan(0);
    for (const r of m.rows) expect(r.cells[ext]).not.toMatch(/[AR]/);
    const roles = all(g, 'raci');
    expect(roles).toContain('Priya Raman');
    expect(roles).toMatch(/Tidewater Account Manager/);
    expect(m.rows.filter((r) => r.assumption).length).toBeLessThan(m.rows.length);
  });
});

describe('Definition of Ready and Done', () => {
  const { g } = graph();
  const t = all(g, 'dor-dod');
  it('ties the sprint limit to the velocity and keeps release rules out of the story checklist', () => {
    expect(t).toContain(`velocity of ${Math.min(g.settings.velocityAssumption, g.settings.teamCapacityPerSprint)} points`);
    const dod = renderFromGraph(g, 'dor-dod').blocks.find((b) => b.id === 'dor-dod:list:dod')!;
    expect(text(dod)).not.toMatch(/across the release/);
    expect(text(renderFromGraph(g, 'dor-dod').blocks.find((b) => b.id === 'dor-dod:list:release-dod')!)).toMatch(/high defects are open across the release/);
    expect(text(dod)).toMatch(/Deployment:/);
  });
  it('lists each conflict once by id', () => {
    const c = table(g, 'dor-dod', 'dor-dod:table:conflicts');
    expect(c.rows).toHaveLength(1);
    expect(c.rows[0].cells[0]).toMatch(/REQ-004 \/ REQ-005|REQ-004, REQ-005/);
  });
});

describe('ceremonies', () => {
  const { g } = graph();
  it('dates the first occurrence from sprint 1 and names the product owner', () => {
    const first = planOf(g).sprints[0];
    const cal = table(g, 'ceremonies', 'ceremonies:table:cadence');
    expect(cal.rows[0].cells[3]).toContain(longDate(first.start, true));
    const roles = table(g, 'ceremonies', 'ceremonies:table:scrum-roles');
    expect(roles.rows[0].cells[1]).toBe('Priya Raman (Product Owner)');
    expect(roles.rows[1].assumption).toBe(true); // no Scrum master named
  });
  it('marks the product owner to be named when the register has none', () => {
    const roles = table(graph({ register: { stakeholders: [], documents: [], restored: 0 } }).g, 'ceremonies', 'ceremonies:table:scrum-roles');
    expect(roles.rows[0].assumption).toBe(true);
  });
});

describe('status report and stakeholder update', () => {
  it('gives one overall rating with its reason and no internal words or user ids', () => {
    const { g } = graph();
    const t = all(g, 'status-report');
    expect(t).toMatch(/Overall: (Red|Amber|Green)\. \S/);
    expect(t).not.toMatch(/\bstage\b|\bgraph\b|\bstale\b|pipeline|Jira/i);
    expect(t).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    expect(t).toMatch(/go-live \d+ \w+ \d{4}/i);
  });

  it('counts a blocking question accepted only as an assumption as a decision still needed, as the DoR does', () => {
    const { g: g0, ctx, project, repo } = graph();
    const q = repo.node<QuestionData>(project.id, 'Q-01')!;
    repo.updateNode<QuestionData>(project.id, 'Q-01', { data: { ...q.data, answer: 'Accepted as a working assumption at the quality gate; still to be confirmed.' }, assumption: true }, 'x');
    void g0;
    const g = loadGraph(ctx, project.id);
    // accepted with no working value recorded: still an open question, and still a decision needed
    expect(decisionsNeeded(g).some((d) => d.id === 'Q-01' && d.kind === 'open question')).toBe(true);
    const blocking = table(g, 'raid', 'raid:table:blocking');
    expect(blocking.rows.find((r) => r.cells[0] === 'Q-01')?.cells[6]).toMatch(/^Open: no working assumption recorded/);
    const u = all(g, 'stakeholder-update');
    expect(u).not.toMatch(/No decision is holding the team up/);
    expect(u).not.toMatch(/on plan/);
    expect(u).toContain('Enrollment Operations Lead');
    expect(u).not.toMatch(/STO-\d+/);
  });
});

describe('round 2: owners, roles and the calendar', () => {
  it('keeps working labels such as "c6 and c7" out of reader text', () => {
    expect(readerText('Agree the criteria. Treat REQ-015 as met by c6 and c7. Review monthly.')).toBe('Agree the criteria. Review monthly.');
  });

  it('treats the owner of a source system as consulted, not the build team, and matches a role to its named holder', () => {
    const { g } = graph({ register: { ...REGISTER, stakeholders: [...REGISTER.stakeholders, person('Felix Turnbull', 'ProvMaster Product Owner'), person('Helena Sorvino', 'Director, Network Management')] } });
    expect(roleGroup(g, 'ProvMaster Product Owner')).toBe('operations');
    expect(roleGroup(g, 'IT Director')).toBe('operations');
    expect(functionWords('Network Management Lead')).toBe(functionWords('Director, Network Management'));
    expect(holderOf(g, 'Network Management Lead')?.names).toEqual(['Helena Sorvino']);
    expect(holderOf(g, 'ProvMaster system owner')?.names).toEqual(['Felix Turnbull']);
  });

  it('credits a decision to the person who agreed it, not the outside party who asked for it', () => {
    const { g } = graph();
    expect(decidedBy(g, 'Acks. The Tidewater Account Manager said they only want acks for accepted files. The Product Owner agreed to this.')).toMatch(/^Product Owner/);
  });

  it('moves ceremonies off US federal holidays (Memorial Day 31 May 2027)', () => {
    const { g } = graph({ start: '2027-05-31' });
    const cal = table(g, 'ceremonies', 'ceremonies:table:cadence');
    expect(cal.rows[0].cells[3]).not.toContain('31 May 2027');
    expect(cal.rows[0].cells[3]).toContain('1 Jun 2027');
  });

  it('lists every decision due by the first date in the status report', () => {
    const { g } = graph();
    const ds = decisionsNeeded(g);
    const first = ds.find((d) => d.needed)?.needed?.date;
    const due = ds.filter((d) => d.needed && d.needed.date <= first!).length;
    expect(table(g, 'status-report', 'status-report:table:decisions').rows.length).toBeGreaterThanOrEqual(Math.min(ds.length, Math.max(due, 3)));
  });
});

describe('final round: one owner everywhere, consistent matrix and counts', () => {
  it('shows the same owner for a RAID item in the RAID log and in the risk tables of other documents', () => {
    const { g } = graph();
    const r = g.get('RSK-01') as never;
    const owner = raidOwner(g, r);
    const raid = table(g, 'raid', 'raid:table:risks').rows.find((x) => x.cells[0] === 'RSK-01')!;
    expect(raid.cells[5]).toBe(owner);
    for (const t of ['hld', 'release-plan'] as DocType[]) {
      for (const b of renderFromGraph(g, t).blocks) if (b.t === 'table' && b.columns.at(-1) === 'Owner') for (const row of b.rows) if (row.cells[0] === 'RSK-01') expect(row.cells.at(-1)).toBe(owner);
    }
  });

  it('fills every RACI column the rules table names, even for a group still to be named', () => {
    const { g } = graph();
    const m = table(g, 'raci', 'raci:table:matrix');
    const col = (h: string) => m.columns.findIndex((c) => c.startsWith(h));
    const cut = m.rows.find((r) => r.cells[0] === 'Cutover')!;
    expect(cut.cells[col('Support')]).toBe('R');
    expect(cut.cells[col('Build team')]).toMatch(/R/);
  });

  it('keeps the sentence that says what a short question is about', () => {
    expect(shortDecision('REQ-094 requires 10 years while REQ-095 requires 7. Which period applies, and from when?')).toMatch(/^REQ-094 requires 10 years/);
  });

  it('counts a date as to be confirmed only when the row has none, and names the sheets of a second table', () => {
    const { g } = graph();
    const doc = renderFromGraph(g, 'raid');
    const blocking = doc.blocks.find((b) => b.id === 'raid:table:blocking');
    if (blocking?.t === 'table') expect(blocking.sheet).toBe('Blocking questions');
    const sum = table(g, 'raid', 'raid:table:summary');
    for (const row of sum.rows) expect(Number(row.cells[3])).toBeLessThanOrEqual(Number(row.cells[1]));
  });
});
