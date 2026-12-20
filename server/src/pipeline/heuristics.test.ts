import { describe, it, expect } from 'vitest';
import type { Sentence } from '../../../shared/types.ts';
import { heuristicBacklog, heuristicDesign, heuristicExtract, heuristicQuality, heuristicTechspec, heuristicTests, priorityFromModal, typeFromKeywords } from './heuristics.ts';
import { extractSchema } from './stages/extract.ts';
import { qualitySchema } from './stages/quality.ts';
import { designSchema } from './stages/design.ts';
import { backlogSchema } from './stages/backlog.ts';
import { testsSchema } from './stages/tests.ts';
import { techspecSchema } from './stages/techspec.ts';
import { defaultSettings } from './testing/fake.ts';

const s = (idx: number, text: string, path: string[], extra: Partial<Sentence> = {}): Sentence => ({
  id: `v1:${idx}`, docId: 'd', docVersionId: 'v1', idx, sectionPath: path, kind: 'prose', text, hash: String(idx), ...extra,
});

const SAMPLE: Sentence[] = [
  s(0, '3.1 Timeliness', ['3 Processing', '3.1 Timeliness'], { kind: 'heading' }),
  s(1, 'The Enrollment Hub shall process eligibility updates within one business day of receipt and shall send an acknowledgement file to the sending plan.', ['3 Processing', '3.1 Timeliness']),
  s(2, 'Rejected records should be reported in a timely manner.', ['3 Processing', '3.1 Timeliness']),
  s(3, 'The plan liaison may request a copy of the summary report.', ['4 Reporting']),
  s(4, 'Files arrive in the inbound folder.', ['2 Intake']),
  s(5, 'BR-021 Member date of birth must be a valid date in CCYYMMDD format.', ['2 Intake', '2.2 Validate']),
  s(6, 'ID: BR-030 | Capability: 2.2 | Requirement: Coverage end date must not be before the start date | Priority: Must', ['Sheet'], {
    kind: 'table-row', table: { row: 1, headers: ['ID', 'Capability', 'Requirement', 'Priority'], cells: ['BR-030', '2.2', 'Coverage end date must not be before the start date', 'Must'] },
  }),
];

describe('heuristic extraction', () => {
  const out = extractSchema.parse(heuristicExtract({ lines: SAMPLE.map((x) => ({ label: `S-${x.idx}`, sentence: x, docType: 'brd' })) }));
  const reqs = out.requirements;

  it('finds obligations by modal verb and splits compound sentences', () => {
    const fromS1 = reqs.filter((r) => r.cites[0] === 'S-1');
    expect(fromS1).toHaveLength(2);
    expect(fromS1[0].statement).toBe('The Enrollment Hub shall process eligibility updates within one business day of receipt.');
    expect(fromS1[1].statement).toBe('The Enrollment Hub shall send an acknowledgement file to the sending plan.');
    expect(fromS1[0].type).toBe('non-functional');
    expect(fromS1[1].type).toBe('interface');
    expect(fromS1[0].capabilityRef).toBe('3.1');
    expect(fromS1[0].actor).toBe('The Enrollment Hub');
  });

  it('assigns MoSCoW from the modal verb and skips sentences with none', () => {
    expect(reqs.find((r) => r.cites[0] === 'S-2')!.priority).toBe('should');
    expect(reqs.find((r) => r.cites[0] === 'S-3')!.priority).toBe('could');
    expect(reqs.some((r) => r.cites[0] === 'S-4' || r.cites[0] === 'S-0')).toBe(false);
  });

  it('reads a source id and a requirements table row', () => {
    const br = reqs.find((r) => r.cites[0] === 'S-5')!;
    expect(br.sourceRef).toBe('BR-021');
    expect(br.type).toBe('data-element');
    const row = reqs.find((r) => r.cites[0] === 'S-6')!;
    expect(row).toMatchObject({ sourceRef: 'BR-030', capabilityRef: '2.2', priority: 'must', statement: 'Coverage end date must not be before the start date.' });
    expect(reqs.every((r) => r.confidence === 'low')).toBe(true);
  });

  it('classifies by keyword', () => {
    expect(typeFromKeywords('Invalid records shall be rejected.')).toBe('error-handling');
    expect(typeFromKeywords('The system shall calculate the premium only if the member is eligible.')).toBe('business-rule');
    expect(priorityFromModal('Real-time inquiry is out of scope.')).toBe('wont');
  });
});

describe('heuristic quality', () => {
  const out = qualitySchema.parse(heuristicQuality({ requirements: [
    { id: 'REQ-001', statement: 'Rejected records should be reported in a timely manner.', type: 'error-handling', priority: 'must', quotes: [] },
    { id: 'REQ-002', statement: 'The Enrollment Hub shall reject any record whose member id is not 11 digits.', type: 'business-rule', priority: 'must', actor: 'Enrollment Hub', quotes: [] },
    { id: 'REQ-003', statement: 'The Enrollment Hub shall reject any record whose member id is not 11 digits.', type: 'business-rule', priority: 'must', actor: 'Enrollment Hub', quotes: [] },
    { id: 'REQ-004', statement: 'The Enrollment Hub shall reject any record whose member id is not 12 digits.', type: 'business-rule', priority: 'must', actor: 'Enrollment Hub', quotes: [] },
  ] }));
  it('scores vague, unmeasurable, actor-less requirements low and raises a question', () => {
    const vague = out.scores.find((x) => x.id === 'REQ-001')!;
    const clear = out.scores.find((x) => x.id === 'REQ-002')!;
    expect(vague.ambiguity).toBeLessThan(clear.ambiguity);
    expect(vague.testability).toBeLessThan(clear.testability);
    expect(vague.completeness).toBeLessThan(clear.completeness);
    expect(vague.issues.map((i) => i.dimension)).toEqual(expect.arrayContaining(['ambiguity', 'testability', 'completeness']));
    const q = out.questions.find((x) => x.relatedIds.includes('REQ-001'))!;
    expect(q.question).toMatch(/in a timely manner|timely/);
    expect(q.blocking).toBe(true);
  });
  it('finds duplicates, figure conflicts and gaps', () => {
    expect(out.duplicates).toEqual([expect.objectContaining({ a: 'REQ-002', b: 'REQ-003' })]);
    expect(out.conflicts.some((c) => c.a === 'REQ-002' && c.b === 'REQ-004')).toBe(true);
    const topics = out.gaps.map((g) => g.topic);
    expect(topics).toEqual(expect.arrayContaining(['volumes', 'retention', 'security', 'file-naming', 'schedule', 'reconciliation']));
    expect(out.gaps.every((g) => g.addressedTo && g.why)).toBe(true);
  });
});

describe('heuristic design, backlog, tests and tech spec', () => {
  const reqs = [
    { id: 'REQ-001', statement: 'The Enrollment Hub shall receive a weekly eligibility file over SFTP.', type: 'interface', priority: 'must', capabilityRef: '2.1' },
    { id: 'REQ-002', statement: 'The Enrollment Hub shall reject any record whose member id is not 11 digits.', type: 'business-rule', priority: 'must', capabilityRef: '2.2' },
    { id: 'REQ-003', statement: 'The Enrollment Hub shall process eligibility updates within one business day of receipt.', type: 'non-functional', priority: 'must', capabilityRef: '3.1' },
  ];
  it('drafts a capability map, components, flows and layout fields', () => {
    const out = designSchema.parse(heuristicDesign({ part: 'all', requirements: reqs, hasCurrentState: false, supportLines: [
      { label: 'B:S-3', text: 'Field: Member ID | Start: 1 | End: 11 | Type: Numeric | Required: Y', docType: 'file-layout', sectionPath: ['Detail'] },
    ] }));
    expect(out.capabilities.map((c) => c.number)).toEqual(['2', '2.1', '2.2', '3', '3.1']);
    expect(out.capabilities.find((c) => c.number === '2.2')!.parent).toBe('2');
    expect(out.components.length).toBeGreaterThanOrEqual(3);
    expect(out.flows.map((f) => f.title)).toEqual(expect.arrayContaining([expect.stringMatching(/intake/i), expect.stringMatching(/error/i)]));
    expect(out.dataElements[0]).toMatchObject({ name: 'Member ID', start: 1, end: 11, length: 11, required: true, pii: true, cites: ['B:S-3'] });
    expect(out.interfaces[0]).toMatchObject({ direction: 'inbound', protocol: 'SFTP', frequency: 'Weekly' });
  });

  it('decomposes a one-business-day requirement into several work types', () => {
    const out = backlogSchema.parse(heuristicBacklog({
      capability: { number: '3', title: 'Processing' }, subCapabilities: [{ number: '3.1', title: 'Timeliness' }],
      requirements: [reqs[2]], components: [{ id: 'CMP-01', title: 'Loader', type: 'code', system: 'Hub' }],
      levelNames: defaultSettings().levelNames, featureMeaning: 'sub-capability', estimateScale: 'fibonacci',
    }));
    const types = new Set(out.stories.map((x) => x.workType));
    expect(types.size).toBeGreaterThanOrEqual(3);
    for (const t of ['receive', 'validate', 'load', 'acknowledge', 'reporting']) expect(types.has(t as never)).toBe(true);
    expect(out.features[0].title).toBe('Timeliness');
    expect(out.stories.every((x) => x.acceptance.length >= 2 && x.soThat)).toBe(true);
    expect(out.stories[1].dependsOn).toEqual([out.stories[0].ref]);
  });

  it('writes positive, negative and boundary tests from numbers found', () => {
    const out = testsSchema.parse(heuristicTests({ requirements: reqs, stories: [{ id: 'STO-001', title: 'Reject bad ids', requirementIds: ['REQ-002'] }] }));
    const forId = out.tests.filter((t) => t.requirementIds[0] === 'REQ-002');
    expect(forId.map((t) => t.type)).toEqual(['positive', 'negative', 'boundary', 'boundary', 'boundary']);
    expect(forId.filter((t) => t.type === 'boundary').map((t) => t.title)).toEqual([
      expect.stringContaining('(10)'), expect.stringContaining('(11)'), expect.stringContaining('(12)'),
    ]);
    expect(forId[0].storyRef).toBe('STO-001');
    expect(forId[0].layer).toBe('file');
    expect(out.tests.some((t) => t.requirementIds[0] === 'REQ-003' && t.type === 'non-functional')).toBe(true);
    expect(out.tests.every((t) => !/\b\d{3}-\d{2}-\d{4}\b/.test(t.testData))).toBe(true);
  });

  it('drafts a tech spec section that is honest about being rule-based', () => {
    const out = techspecSchema.parse(heuristicTechspec({ sectionKey: '5', heading: 'Validation Rules', order: 5, templateText: ['Member id must be numeric.'], slice: [
      { id: 'REQ-002', kind: 'requirement', title: 'Reject member ids that are not 11 digits', detail: '' },
      { id: 'DE-001', kind: 'data-element', title: 'Member ID', detail: 'dataType: numeric; length: 11' },
    ] }));
    expect(out.blocks[0]).toMatchObject({ kind: 'callout', assumption: true });
    expect(out.blocks.some((b) => b.kind === 'table' && b.rows![0].refs[0] === 'DE-001')).toBe(true);
    expect(['carried', 'changed']).toContain(out.carried);
  });
});

describe('heuristic design from a layout workbook', () => {
  it('reads "Name: value; Name (note): value" rows into data elements and mappings', () => {
    const out = heuristicDesign({ part: 'data', requirements: [], hasCurrentState: true, supportLines: [
      { label: 'B:S-1', docType: 'file-layout', sectionPath: ['Header (HDR)'], text: 'Field No: 2; Field Name: Sender ID; Start: 4; End: 18; Length: 15; Type (AN/N/DT): AN; Required (Y/N): Y; Format: Left-justified, space-filled; Allowed Values: TIDEWATERDX; Description: Identifier of the sending clearinghouse.' },
    ] });
    expect(out.dataElements).toHaveLength(1);
    expect(out.dataElements[0]).toMatchObject({ name: 'Sender ID', start: 4, end: 18, length: 15, dataType: 'alphanumeric', required: true, record: 'Header (HDR)', allowedValues: ['TIDEWATERDX'], cites: ['B:S-1'] });
    expect(out.mappings).toHaveLength(1);
    expect(out.mappings[0]).toMatchObject({ sourceField: 'Sender ID', changeFromCurrent: 'unchanged' });
  });
});
