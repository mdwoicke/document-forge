import { describe, it, expect, beforeEach } from 'vitest';
import type { BacklogData, CapabilityData, ComponentData, DataElementData, FlowData, GraphNode, RequirementData, SectionData, TestData } from '../../../shared/types.ts';
import { approveStage, runStage, waitForRun } from './engine.ts';
import { fakeCtx, fakeHub, addDoc } from './testing/fake.ts';
import { CANNED_EXTRACT, label, setupProject } from './testing/fixture.ts';
import type { DesignOutput } from './stages/design.ts';
import type { BacklogOutput } from './stages/backlog.ts';
import type { TestsOutput } from './stages/tests.ts';
import type { TechspecOutput } from './stages/techspec.ts';
import { sliceFor } from './stages/techspec.ts';

const EMPTY_QUALITY = { scores: [], conflicts: [], duplicates: [], gaps: [], questions: [] };

let ctx: ReturnType<typeof fakeCtx>;
let pid: string;
let R: Record<string, string>; // short name -> REQ id
let hubOutputs: Record<string, unknown>;

async function run(stage: Parameters<typeof runStage>[3]) {
  const r = runStage(ctx, fakeHub(hubOutputs), pid, stage, 'u-author');
  const done = (await waitForRun(r.id))!;
  expect(done.status, done.error).toBe('succeeded');
  approveStage(ctx, pid, stage, 'u-reviewer', { acceptOpenQuestions: true });
  return done;
}

beforeEach(async () => {
  ctx = fakeCtx();
  const project = setupProject(ctx.repo);
  pid = project.id;
  hubOutputs = { extract: CANNED_EXTRACT, quality: EMPTY_QUALITY };
  approveStage(ctx, pid, 'intake', 'u');
  await run('understand');
  await run('quality');
  const reqs = ctx.repo.nodes<RequirementData>(pid, { kind: 'requirement' });
  const find = (t: string) => reqs.find((r) => r.data.statement.includes(t))!.id;
  R = { receive: find('receive a full'), memberId: find('11 digits'), dob: find('CCYYMMDD'), timely: find('timely'), sla: find('one business day'), ack: find('acknowledgement'), archive: find('archive') };
});

function designOutput(): DesignOutput {
  return {
    capabilities: [
      { number: '2', title: 'Eligibility intake', level: 1, description: 'Receive and validate files.', parent: null, requirementIds: [], cites: [] },
      { number: '2.1', title: 'Receive files', level: 2, description: 'Accept weekly files.', parent: '2', requirementIds: [R.receive], cites: [] },
      { number: '2.2', title: 'Validate records', level: 2, description: 'Record rules.', parent: '2', requirementIds: [R.memberId, R.dob, R.timely], cites: [] },
      { number: '3', title: 'Processing', level: 1, description: 'Load and acknowledge.', parent: null, requirementIds: [], cites: [] },
      { number: '3.1', title: 'Timeliness', level: 2, description: 'One-day processing.', parent: '3', requirementIds: [R.sla, R.ack], cites: [] },
    ],
    components: [
      { ref: 'c1', title: 'SFTP landing zone', type: 'infrastructure', system: 'Enrollment Hub', changeType: 'changed', description: 'Per-plan folders.', effortDays: 2, requirementIds: [R.receive], dependsOn: [], cites: [] },
      { ref: 'c2', title: 'Member record validator', type: 'code', system: 'Enrollment Hub', changeType: 'new', description: 'Record rules.', effortDays: 5, requirementIds: [R.memberId, R.dob], dependsOn: ['c1'], cites: [label('11 digits')] },
      { ref: 'c3', title: 'Unsupported widget', type: 'code', system: 'Enrollment Hub', changeType: 'new', description: 'Nothing supports this.', effortDays: null, requirementIds: ['REQ-404'], dependsOn: [], cites: ['S-500'] },
    ],
    interfaces: [{ title: 'Weekly eligibility file', direction: 'inbound', source: 'Sending plan', target: 'Enrollment Hub', protocol: 'SFTP', format: 'Fixed width', frequency: 'Weekly', volume: null, errorHandling: 'Rejects reported', security: 'Encrypted', fileNamePattern: null, requirementIds: [R.receive], cites: [] }],
    dataElements: [{ name: 'Member ID', description: 'Plan member id.', dataType: 'numeric', length: 11, required: true, format: '11 digits', allowedValues: [], start: 1, end: 11, record: 'Detail', pii: true, rule: 'Reject when not 11 digits.', requirementIds: [R.memberId], cites: [] }],
    mappings: [{ sourceSystem: 'Plan file', sourceField: 'Member ID', targetSystem: 'Member store', targetField: 'member_id', transformation: 'Copy as text.', defaultValue: null, rule: null, changeFromCurrent: null, requirementIds: [R.memberId], cites: [] }],
    flows: [{ title: 'File intake', description: 'Arrival to load.', requirementIds: [R.receive, R.sla], cites: [], steps: [
      { id: 's1', lane: 'Plan', laneType: 'people', label: 'Send file', kind: 'start', change: 'unchanged', next: [{ to: 's2', label: null }, { to: 'nowhere', label: null }] },
      { id: 's2', lane: 'Enrollment Hub', laneType: 'system', label: 'Load', kind: 'end', change: 'new', next: [] },
    ] }],
    risks: [{ title: 'Plans late to test', raidType: 'risk', description: 'Plans may not be ready.', probability: 'medium', impact: 'high', mitigation: 'Early connectivity test.', owner: 'Plan Integration Analyst', requirementIds: [R.receive], cites: [] }],
    terms: [{ term: 'SFTP', definition: 'Secure file transfer protocol.', aliases: [], cites: [label('SFTP')] }],
  };
}

describe('design apply', () => {
  it('writes the capability map, components, design items and their edges', async () => {
    hubOutputs.design = designOutput();
    await run('design');
    const caps = ctx.repo.nodes<CapabilityData>(pid, { kind: 'capability' });
    expect(caps.map((c) => c.id).sort()).toEqual(['CAP-2', 'CAP-2.1', 'CAP-2.2', 'CAP-3', 'CAP-3.1']);
    expect(ctx.repo.edges(pid, { from: 'CAP-2', to: 'CAP-2.1', type: 'parent' })).toHaveLength(1);
    expect(ctx.repo.edges(pid, { from: R.receive, to: 'CAP-2.1', type: 'derives' })).toHaveLength(1);
    // Top-level capabilities with no requirement or citation are structural but flagged.
    expect(caps.find((c) => c.id === 'CAP-2')!.assumption).toBe(true);
    const comps = ctx.repo.nodes<ComponentData>(pid, { kind: 'component' });
    const validator = comps.find((c) => c.title === 'Member record validator')!;
    const landing = comps.find((c) => c.title === 'SFTP landing zone')!;
    expect(ctx.repo.edges(pid, { from: validator.id, to: landing.id, type: 'depends-on' })).toHaveLength(1);
    expect(validator.citations).toHaveLength(1);
    const widget = comps.find((c) => c.title === 'Unsupported widget')!;
    expect(widget.assumption).toBe(true);
    expect(ctx.repo.edges(pid, { to: widget.id })).toHaveLength(0);
    const de = ctx.repo.nodes<DataElementData>(pid, { kind: 'data-element' })[0];
    expect(de.data.position).toEqual({ start: 1, end: 11 });
    const flow = ctx.repo.nodes<FlowData>(pid, { kind: 'flow' })[0];
    expect(flow.data.steps[0].next).toEqual([{ to: 's2' }]); // dangling link dropped
    expect(ctx.repo.nodes(pid, { kind: 'interface' })).toHaveLength(1);
    expect(ctx.repo.nodes(pid, { kind: 'mapping' })).toHaveLength(1);
    expect(ctx.repo.edges(pid, { from: R.receive, type: 'raises' }).length).toBe(1);
    expect(ctx.repo.nodes(pid, { kind: 'term' })[0].assumption).toBe(false);
  });
});

function backlogOutputs(): Record<string, BacklogOutput> {
  const ac = [{ given: 'a valid file', when: 'it arrives', then: 'it is logged' }, { given: 'a missing file', when: 'the cut-off passes', then: 'an alert is raised' }];
  const story = (ref: string, title: string, workType: BacklogOutput['stories'][number]['workType'], reqIds: string[], extra: Partial<BacklogOutput['stories'][number]> = {}): BacklogOutput['stories'][number] => ({
    ref, featureRef: 'f1', title, asA: 'Enrollment Operations Analyst', iWant: 'to do the thing', soThat: 'members are current', acceptance: ac, points: 3,
    estimateReasoning: 'Small rule.', workType, dependsOn: [], componentRef: null, requirementIds: reqIds, cites: [], subtasks: [{ title: 'Build', description: 'Build it.' }], ...extra,
  });
  return {
    'backlog|cap-none': { epic: { title: 'Other requirements', description: 'Not under a capability.' }, features: [], stories: [] },
    'backlog|cap-2': {
      epic: { title: 'Eligibility intake', description: 'Receive and validate.' },
      features: [{ ref: 'f1', title: 'Receive files', description: 'Sub-capability 2.1', capabilityNumber: '2.1', requirementIds: [R.receive] }],
      stories: [
        story('s1', 'Pick up weekly plan files', 'receive', [R.receive], { componentRef: 'CMP-01' }),
        story('s2', 'Reject malformed member ids', 'validate', [R.memberId], { dependsOn: ['s1'], points: 13, acceptance: [ac[0]] }),
        story('s3', 'Write a SQL stored procedure for dates', 'validate', [R.dob], { soThat: '' }),
      ],
    },
    'backlog|cap-3': {
      epic: { title: 'Processing', description: 'Load within one day.' },
      features: [{ ref: 'f1', title: 'Timeliness', description: '3.1', capabilityNumber: '3.1', requirementIds: [R.sla] }],
      stories: [
        story('s1', 'Receive and time-stamp each file', 'receive', [R.sla]),
        story('s2', 'Validate records before load', 'validate', [R.sla], { dependsOn: ['s1'] }),
        story('s3', 'Load valid member changes', 'load', [R.sla], { dependsOn: ['s2'] }),
        story('s4', 'Send acknowledgement file', 'acknowledge', [R.ack, R.sla], { dependsOn: ['s3'] }),
        story('s5', 'Alert before the one-day limit is missed', 'reporting', [R.sla], { dependsOn: ['s3', 's4', 's1'] }),
      ],
    },
  };
}

describe('backlog apply and INVEST', () => {
  it('builds the hierarchy once per project, links stories, and stores INVEST failures', async () => {
    hubOutputs.design = designOutput();
    await run('design');
    Object.assign(hubOutputs, backlogOutputs());
    const done = await run('backlog');
    expect(done.progress.note).toMatch(/INVEST/);
    const backlog = ctx.repo.nodes<BacklogData>(pid, { kind: 'backlog' });
    const roots = backlog.filter((n) => n.data.level === 0);
    expect(roots).toHaveLength(1);
    expect(roots[0].id).toBe('EPI-01');
    const epics = backlog.filter((n) => n.data.level === 1);
    expect(epics).toHaveLength(3);
    for (const e of epics) expect(ctx.repo.edges(pid, { from: roots[0].id, to: e.id, type: 'parent' })).toHaveLength(1);
    const stories = backlog.filter((n) => n.data.level === 3) as GraphNode<BacklogData>[];
    expect(stories).toHaveLength(8);
    expect(backlog.filter((n) => n.data.level === 4)).toHaveLength(8);
    const pick = stories.find((s) => s.title === 'Pick up weekly plan files')!;
    expect(pick.data.description).toBe('As an Enrollment Operations Analyst, I want to do the thing, so that members are current.');
    expect(ctx.repo.edges(pid, { from: pick.id, type: 'implements' })).toHaveLength(1);
    expect(ctx.repo.edges(pid, { from: R.receive, to: pick.id, type: 'derives' })).toHaveLength(1);
    // INVEST
    const big = stories.find((s) => s.title === 'Reject malformed member ids')!;
    expect(big.data.invest!.small).toBe(false);
    expect(big.data.invest!.testable).toBe(false);
    const sql = stories.find((s) => s.title.includes('SQL'))!;
    expect(sql.data.invest!.negotiable).toBe(false);
    const alert = stories.find((s) => s.title.startsWith('Alert'))!;
    expect(alert.data.invest!.independent).toBe(false); // three dependencies
    const load = stories.find((s) => s.title.startsWith('Load'))!;
    expect(load.data.invest!.failures).toEqual([]);
    // The SLA requirement decomposed into 5 stories with distinct work types.
    const slaStories = ctx.repo.edges(pid, { from: R.sla, type: 'derives' }).map((e) => ctx.repo.node<BacklogData>(pid, e.to)!).filter((n) => n.kind === 'backlog');
    expect(new Set(slaStories.map((s) => s.data.workType)).size).toBe(5);

    // Re-running the backlog keeps the same parent epic and story ids.
    const ids = backlog.map((n) => n.id).sort();
    hubOutputs = { ...hubOutputs };
    const again = runStage(ctx, fakeHub(hubOutputs), pid, 'backlog', 'u-author');
    expect((await waitForRun(again.id))!.status).toBe('succeeded');
    expect(ctx.repo.nodes(pid, { kind: 'backlog' }).map((n) => n.id).sort()).toEqual(ids);
  });
});

describe('tests apply', () => {
  it('writes cases with rule-based automation status and verifies/tests edges', async () => {
    hubOutputs.design = designOutput();
    await run('design');
    Object.assign(hubOutputs, backlogOutputs());
    await run('backlog');
    const story = ctx.repo.nodes<BacklogData>(pid, { kind: 'backlog' }).find((s) => s.title === 'Reject malformed member ids')!;
    const base = { preconditions: ['Validator deployed'], steps: [{ action: 'Submit file', expected: 'Processed' }], testData: 'Member id 99900000001', expected: 'Accepted.', priority: 'critical' as const, uat: false };
    const out: TestsOutput = { tests: [
      { ...base, title: '11-digit id accepted', type: 'boundary', layer: 'file', requirementIds: [R.memberId], storyRef: story.id },
      { ...base, title: '10-digit id rejected', type: 'negative', layer: 'data', requirementIds: [R.memberId], storyRef: 'STO-999' },
      { ...base, title: 'Ack via API', type: 'positive', layer: 'api', requirementIds: [R.ack], storyRef: null },
      { ...base, title: 'Report screen', type: 'positive', layer: 'ui', requirementIds: [R.timely], storyRef: null, uat: true },
      { ...base, title: 'Business-day check', type: 'non-functional', layer: 'manual', requirementIds: [R.sla], storyRef: null },
      { ...base, title: 'Orphan', type: 'positive', layer: 'manual', requirementIds: ['REQ-404'], storyRef: null },
    ] };
    hubOutputs.tests = out;
    await run('tests');
    const tests = ctx.repo.nodes<TestData>(pid, { kind: 'test' });
    expect(tests.map((t) => t.id).sort()[0]).toBe('TC-0001');
    const byTitle = (t: string) => tests.find((x) => x.title === t)!;
    expect(byTitle('11-digit id accepted').data.automation).toBe('complete');
    expect(byTitle('10-digit id rejected').data.automation).toBe('complete');
    expect(byTitle('Ack via API').data.automation).toBe('needs-endpoint');
    expect(byTitle('Report screen').data.automation).toBe('needs-selector');
    expect(byTitle('Report screen').data.uat).toBe(true);
    expect(byTitle('Business-day check').data.automation).toBe('manual');
    expect(ctx.repo.edges(pid, { from: byTitle('11-digit id accepted').id, to: story.id, type: 'tests' })).toHaveLength(1);
    expect(ctx.repo.edges(pid, { from: byTitle('10-digit id rejected').id, type: 'tests' })).toHaveLength(0);
    expect(ctx.repo.edges(pid, { from: byTitle('10-digit id rejected').id, to: R.memberId, type: 'verifies' })).toHaveLength(1);
    expect(byTitle('Orphan').assumption).toBe(true);
  });
});

describe('techspec apply', () => {
  it('drafts one section per template heading with refs, carried marks and derives edges', async () => {
    addDoc(ctx.repo, pid, {
      docId: 'docT', name: 'Spec template', docType: 'spec-template',
      lines: [[['1 Validation Rules'], '# 1 Validation Rules'], [['1 Validation Rules'], 'Today the member id must be numeric.'], [['2 Scheduling'], '# 2 Scheduling'], [['2 Scheduling'], 'Describe the schedule here.']],
      outline: [{ id: 'o1', level: 1, number: '1', title: 'Validation Rules', firstSentence: 0, lastSentence: 1 }, { id: 'o2', level: 1, number: '2', title: 'Scheduling', firstSentence: 2, lastSentence: 3 }],
    });
    hubOutputs.design = designOutput();
    await run('design');
    Object.assign(hubOutputs, backlogOutputs());
    await run('backlog');
    hubOutputs.tests = { tests: [] };
    await run('tests');
    const empty = { level: null, text: null, ordered: null, items: null, columns: null, rows: null, tone: null };
    const sec1: TechspecOutput = { heading: 'Validation Rules', carried: 'changed', changeNote: 'Member id tightened to 11 digits.', blocks: [
      { ...empty, kind: 'p', text: 'Each record is validated before load.', refs: [R.memberId], assumption: false },
      { ...empty, kind: 'table', columns: ['Field', 'Rule'], rows: [{ cells: ['Member ID', '11 digits'], refs: [R.memberId, 'DE-001'], assumption: false }, { cells: ['Plan code', '[to be confirmed]'], refs: ['XX-1'], assumption: false }], refs: [], assumption: false },
      { ...empty, kind: 'p', text: 'Unsupported claim.', refs: ['REQ-999'], assumption: false },
    ] };
    hubOutputs['techspec|sec-1'] = sec1;
    hubOutputs['techspec|sec-2'] = { heading: 'Scheduling', carried: 'new', changeNote: 'New.', blocks: [{ ...empty, kind: 'callout', tone: 'question', text: 'Schedule unknown.', refs: [], assumption: true }] };
    const done = await run('documents');
    expect(done.calls).toBe(2);
    const sections = ctx.repo.nodes<SectionData & { changeNote: string }>(pid, { kind: 'section' });
    expect(sections).toHaveLength(2);
    const v = sections.find((s) => s.data.sectionKey === '1')!;
    expect(v.data.docType).toBe('tech-spec');
    expect(v.data.carried).toBe('changed');
    expect(v.data.changeNote).toMatch(/11 digits/);
    expect(v.data.body[0]).toMatchObject({ t: 'p', refs: [R.memberId] });
    const table = v.data.body[1] as Extract<SectionData['body'][number], { t: 'table' }>;
    expect(table.rows[1].assumption).toBe(true);
    expect(v.data.body[2]).toMatchObject({ t: 'p', assumption: true });
    expect(ctx.repo.edges(pid, { from: R.memberId, to: v.id, type: 'derives' })).toHaveLength(1);
    const s2 = sections.find((s) => s.data.sectionKey === '2')!;
    expect(s2.assumption).toBe(true);
  });

  it('picks a relevant graph slice for a heading', () => {
    const nodes = ctx.repo.nodes(pid);
    const slice = sliceFor('Error Handling and Rejects', nodes);
    expect(slice.some((n) => n.id === R.timely)).toBe(true);
  });
});

describe('quality regeneration after the gate', () => {
  it('keeps gate-accepted questions regenerable and person-answered ones protected', async () => {
    const { qualityStage, GATE_ACCEPTED, SOURCE_ANSWER, humanAnswered } = await import('./stages/quality.ts');
    const q = (answer?: string, answeredBy?: string) => ({ stage: 'quality', kind: 'question', data: { question: 'Q?', addressedTo: 'Lead', why: '', blocking: true, ...(answer ? { answer, answeredBy } : {}) } }) as unknown as GraphNode;
    expect(qualityStage.owns!(q())).toBe(true);
    expect(qualityStage.owns!(q(`${GATE_ACCEPTED}; still to be confirmed.`, 'u-reviewer'))).toBe(true);
    expect(qualityStage.owns!(q('Kickoff note 2 says holidays are skipped.', SOURCE_ANSWER))).toBe(true);
    expect(qualityStage.owns!(q('Use 5 percent.', 'Pat Reviewer'))).toBe(false);
    expect(humanAnswered(q('Use 5 percent.', 'Pat Reviewer').data as never)).toBe(true);
  });
});
