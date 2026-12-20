// A fictional eligibility file intake graph used by the testing area's unit tests.
// Everything here is invented: the sponsor, the platform, the file name and every figure.
import type { FakeRepo } from './fake-repo.ts';
import type {
  Project, RequirementData, CapabilityData, BacklogData, TestData, InterfaceData, DataElementData, Moscow,
  TestType, TestLayer,
} from '../../../../shared/types.ts';

const BY = 'seed';

export function seedEligibilityGraph(repo: FakeRepo, key = 'ELIG'): Project {
  const p = repo.createProject({ name: 'Eligibility File Intake', key, description: 'Daily eligibility file from the Sponsor Benefits Office into the Enrollment Platform.' }, BY);
  const pid = p.id;

  const caps: [string, string, string][] = [
    ['CAP-1', '1', 'Receive Eligibility File'],
    ['CAP-2', '2', 'Validate Eligibility Records'],
    ['CAP-3', '3', 'Eligibility Load'],
  ];
  for (const [id, number, title] of caps) {
    repo.createNode<CapabilityData>(pid, { id, kind: 'capability', title, data: { number, level: 1, description: title }, stage: 'design', status: 'approved' }, BY);
  }

  const reqs: [string, string, string, Moscow][] = [
    ['REQ-001', '1', 'The intake shall accept a daily eligibility file named ELIG_CCYYMMDD.txt delivered over SFTP.', 'must'],
    ['REQ-002', '1', 'The intake shall reject a file whose name does not match the agreed pattern.', 'must'],
    ['REQ-003', '1', 'The intake shall reject an empty file and notify the sender.', 'should'],
    ['REQ-004', '2', 'Every record shall be 72 characters long and carry all required fields.', 'must'],
    ['REQ-005', '2', 'Dates shall be valid calendar dates in CCYYMMDD format.', 'must'],
    ['REQ-006', '2', 'Coverage Code shall be one of EMP, ESP or FAM.', 'must'],
    ['REQ-007', '2', 'The trailer record count shall equal the number of detail records.', 'must'],
    ['REQ-008', '2', 'A Member ID shall appear only once in a file.', 'should'],
    ['REQ-009', '3', 'Accepted records shall be loaded to the Enrollment Platform within 1 business day.', 'must'],
    ['REQ-010', '3', 'An acknowledgement shall be returned to the sender for every file received.', 'should'],
  ];
  for (const [id, cap, statement, priority] of reqs) {
    repo.createNode<RequirementData>(pid, { id, kind: 'requirement', title: statement.replace(/^The intake shall |\.$/g, ''), data: { statement, type: 'functional', priority, capabilityRef: cap }, stage: 'understand', status: 'approved', citations: [{ sentenceId: `v1:${id.slice(4)}` }] }, BY);
  }

  const de = (id: string, name: string, record: string, start: number, end: number, dataType: string, required: boolean, extra: Partial<DataElementData> = {}): void => {
    repo.createNode<DataElementData>(pid, { id, kind: 'data-element', title: name, stage: 'design', status: 'approved', data: { name, description: `${name} on the ${record} record.`, dataType, length: end - start + 1, required, position: { start, end }, record, pii: false, ...extra } }, BY);
  };
  de('DE-001', 'Record Type', 'header', 1, 1, 'alphanumeric', true, { allowedValues: ['H'] });
  de('DE-002', 'File Creation Date', 'header', 2, 9, 'date', true, { format: 'CCYYMMDD' });
  de('DE-003', 'Record Type', 'detail', 1, 1, 'alphanumeric', true, { allowedValues: ['D'] });
  de('DE-004', 'Member ID', 'detail', 2, 10, 'alphanumeric', true, { rule: 'Unique within the file.' });
  de('DE-005', 'Last Name', 'detail', 11, 30, 'string', true, { pii: true });
  de('DE-006', 'First Name', 'detail', 31, 45, 'string', true, { pii: true });
  de('DE-007', 'Date of Birth', 'detail', 46, 53, 'date', true, { format: 'CCYYMMDD', pii: true });
  de('DE-008', 'Coverage Code', 'detail', 54, 56, 'alphanumeric', true, { allowedValues: ['EMP', 'ESP', 'FAM'] });
  de('DE-009', 'Effective Date', 'detail', 57, 64, 'date', true, { format: 'CCYYMMDD' });
  de('DE-010', 'Termination Date', 'detail', 65, 72, 'date', false, { format: 'CCYYMMDD' });
  de('DE-011', 'Record Type', 'trailer', 1, 1, 'alphanumeric', true, { allowedValues: ['T'] });
  de('DE-012', 'Record Count', 'trailer', 2, 10, 'numeric', true, { rule: 'Number of detail records in the file.' });
  for (const d of ['DE-001', 'DE-002', 'DE-003', 'DE-004', 'DE-005', 'DE-006', 'DE-007', 'DE-008', 'DE-009', 'DE-010', 'DE-011', 'DE-012']) repo.addEdge(pid, 'REQ-004', d, 'derives');

  repo.createNode<InterfaceData>(pid, { id: 'IF-01', kind: 'interface', title: 'Eligibility file from the Sponsor Benefits Office', stage: 'design', status: 'approved', data: { direction: 'inbound', source: 'Sponsor Benefits Office', target: 'Enrollment Platform', protocol: 'SFTP', format: 'Fixed-width text, 72-character records', frequency: 'Daily by 06:00', volume: 'Up to 50,000 records', errorHandling: 'Reject the file or the record and acknowledge.', security: 'SFTP with key authentication', fileNamePattern: 'ELIG_CCYYMMDD.txt' } }, BY);
  repo.createNode<InterfaceData>(pid, { id: 'IF-02', kind: 'interface', title: 'Acknowledgement to the sender', stage: 'design', status: 'approved', data: { direction: 'outbound', source: 'Enrollment Platform', target: 'Sponsor Benefits Office', protocol: 'HTTPS REST', format: 'JSON', frequency: 'Per file', errorHandling: 'Retry three times.', security: 'OAuth client credentials' } }, BY);
  repo.addEdge(pid, 'REQ-001', 'IF-01', 'derives');
  repo.addEdge(pid, 'REQ-010', 'IF-02', 'derives');

  const stories: [string, string, string[], [string, string, string][]][] = [
    ['STO-001', 'Receive the daily file over SFTP', ['REQ-001', 'REQ-002', 'REQ-003'], [['a file arrives in the inbound folder', 'the intake picks it up', 'the file is checked for name and content']]],
    ['STO-002', 'Validate record structure', ['REQ-004'], [['a received file', 'each record is checked', 'records of the wrong length or missing required fields are rejected']]],
    ['STO-003', 'Validate field values', ['REQ-005', 'REQ-006'], [['a detail record', 'dates and codes are checked', 'invalid dates and unknown codes are rejected with a reason']]],
    ['STO-004', 'Reconcile trailer and duplicates', ['REQ-007', 'REQ-008'], [['a file with a trailer', 'the detail records are counted', 'a mismatch rejects the whole file']]],
    ['STO-005', 'Load accepted records', ['REQ-009'], [['accepted records', 'the nightly load runs', 'members appear in the Enrollment Platform']]],
    ['STO-006', 'Send the acknowledgement', ['REQ-010'], [['a processed file', 'processing finishes', 'the sender receives an acknowledgement with counts']]],
  ];
  for (const [id, title, reqIds, ac] of stories) {
    repo.createNode<BacklogData>(pid, { id, kind: 'backlog', title, stage: 'backlog', status: 'approved', data: { level: 3, description: `As an enrollment analyst, I want to ${title.toLowerCase()}, so that members are enrolled correctly.`, acceptance: ac.map(([given, when, then]) => ({ given, when, then })) } }, BY);
    for (const r of reqIds) repo.addEdge(pid, r, id, 'derives');
  }

  type T = [string, string, TestType, TestLayer, string[], string, { action: string; expected: string }[], string, string | null, TestData['priority'], boolean?];
  const tests: T[] = [
    ['TC-0001', 'Valid daily file with 25 members is accepted', 'positive', 'file', ['REQ-001'], 'A valid file with 25 detail records', [{ action: 'Generate a valid eligibility file with 25 detail records and process it', expected: 'All 25 records are accepted' }], 'All records accepted', 'STO-001', 'high'],
    ['TC-0002', 'File with a name outside the pattern is rejected', 'negative', 'file', ['REQ-002'], 'File named eligibility.txt', [{ action: 'Rename the file to eligibility.txt and deliver it', expected: 'The file is rejected for its name' }], 'File rejected', 'STO-001', 'high'],
    ['TC-0003', 'Empty file is rejected', 'negative', 'file', ['REQ-003'], 'Zero-byte file', [{ action: 'Deliver an empty file', expected: 'The file is rejected as empty' }], 'File rejected', 'STO-001', 'medium'],
    ['TC-0004', 'Detail record without Last Name is rejected', 'negative', 'file', ['REQ-004'], 'Last Name blank on one record', [{ action: 'Leave Last Name blank on one detail record', expected: 'That record is rejected as missing a required field' }], 'Record rejected', 'STO-002', 'high'],
    ['TC-0005', 'Last Name of exactly 20 characters is accepted', 'boundary', 'file', ['REQ-004'], 'Last Name filled to 20 characters', [{ action: 'Set Last Name to exactly 20 characters', expected: 'The record is accepted' }], 'Record accepted', 'STO-002', 'medium'],
    ['TC-0006', 'Detail record longer than 72 characters is rejected', 'boundary', 'file', ['REQ-004'], 'One record of 73 characters', [{ action: 'Make one detail record exceed the record length by one character', expected: 'That record is rejected for its length' }], 'Record rejected', 'STO-002', 'medium'],
    ['TC-0007', 'Invalid Date of Birth is rejected', 'negative', 'file', ['REQ-005'], 'Date of Birth 20230230', [{ action: 'Set Date of Birth to an invalid date', expected: 'The record is rejected for a bad date' }], 'Record rejected', 'STO-003', 'high'],
    ['TC-0008', 'Effective Date in the wrong format is rejected', 'negative', 'file', ['REQ-005'], 'Effective Date 01/15/2026', [{ action: 'Write Effective Date in an invalid date format', expected: 'The record is rejected' }], 'Record rejected', 'STO-003', 'medium'],
    ['TC-0009', 'Coverage Code outside the allowed set is rejected', 'negative', 'file', ['REQ-006'], 'Coverage Code XYZ', [{ action: 'Set Coverage Code to a value not in the allowed list', expected: 'The record is rejected' }], 'Record rejected', 'STO-003', 'high'],
    ['TC-0010', 'Each allowed Coverage Code is accepted', 'positive', 'data', ['REQ-006'], 'Records with EMP, ESP and FAM', [{ action: 'Generate a valid file of 12 records covering every coverage code', expected: 'Every record is accepted' }], 'All accepted', 'STO-003', 'medium'],
    ['TC-0011', 'Trailer record count mismatch rejects the file', 'negative', 'file', ['REQ-007'], 'Trailer count one higher than detail count', [{ action: 'Set the trailer record count to one more than the detail records', expected: 'The whole file is rejected' }], 'File rejected', 'STO-004', 'critical'],
    ['TC-0012', 'Duplicate Member ID is rejected', 'negative', 'file', ['REQ-008'], 'Two records share a Member ID', [{ action: 'Repeat a Member ID on a second detail record', expected: 'The duplicate record is rejected' }], 'Duplicate rejected', 'STO-004', 'high'],
    ['TC-0013', 'File of 50,000 records validates within 60 seconds', 'non-functional', 'file', ['REQ-009'], '50,000 detail records', [{ action: 'Generate a valid file of 50,000 records and process it', expected: 'Validation finishes within 60 seconds' }], 'Within 60 seconds', 'STO-005', 'medium'],
    ['TC-0014', 'Last month\'s production extract passes validation', 'positive', 'file', ['REQ-004'], 'Production extract supplied by the sponsor', [{ action: 'Obtain last month\'s production extract from the sponsor and process it', expected: 'All records are accepted' }], 'All accepted', 'STO-002', 'medium'],
    ['TC-0015', 'Acknowledgement is created for an accepted file', 'positive', 'api', ['REQ-010'], 'An accepted file id', [{ action: 'POST /api/v1/acknowledgements with the file id', expected: 'HTTP 201 with status ACCEPTED' }], 'Acknowledgement created', 'STO-006', 'high'],
    ['TC-0016', 'Acknowledgement for an unknown file returns not found', 'negative', 'api', ['REQ-010'], 'Unknown file id', [{ action: 'GET /api/v1/acknowledgements/UNKNOWN-FILE', expected: 'HTTP 404' }], '404', 'STO-006', 'medium'],
    ['TC-0017', 'Load status reports the loaded count', 'positive', 'api', ['REQ-009'], 'A loaded file id', [{ action: 'GET /api/v1/loads/{fileId}', expected: 'Status 200 and loadedCount equals the accepted records' }], '200', 'STO-005', 'medium'],
    ['TC-0018', 'Acknowledgement arrives within 5 minutes of processing', 'non-functional', 'api', ['REQ-010'], 'A processed file', [{ action: 'Process a file and wait for the acknowledgement', expected: 'The acknowledgement arrives within 5 minutes' }], 'Within 5 minutes', 'STO-006', 'low'],
    ['TC-0019', 'Operator sees rejected records on the intake screen', 'positive', 'ui', ['REQ-004'], 'A file with 2 rejected records', [{ action: 'Open the intake screen and select the file', expected: 'Two rejected records are listed with reasons' }], 'Rejections listed', 'STO-002', 'medium'],
    ['TC-0020', 'Operator without permission cannot reprocess a file', 'negative', 'ui', ['REQ-003'], 'An operator without the reprocess permission', [{ action: 'Open a rejected file and look for Reprocess', expected: 'The Reprocess button is not available' }], 'Not available', 'STO-001', 'medium'],
    ['TC-0021', 'Operator downloads the rejection report', 'positive', 'ui', ['REQ-008'], 'A file with a duplicate', [{ action: 'Select Download rejection report', expected: 'A CSV listing the duplicate downloads' }], 'Report downloaded', 'STO-004', 'low'],
    ['TC-0022', 'Enrollment operations confirms loaded members', 'positive', 'manual', ['REQ-009'], 'Yesterday\'s accepted file', [{ action: 'Look up five members from the file in the Enrollment Platform', expected: 'Each member shows the coverage from the file' }], 'Members present', 'STO-005', 'high', true],
    ['TC-0023', 'Sender receives the empty-file notification', 'negative', 'manual', ['REQ-003'], 'An empty file', [{ action: 'Deliver an empty file and check the sender mailbox', expected: 'A notification arrives naming the file' }], 'Notification received', 'STO-001', 'low'],
    ['TC-0024', 'Resend runbook is followed end to end', 'positive', 'manual', [], 'A file that must be resent', [{ action: 'Follow the resend runbook', expected: 'The file is reprocessed once' }], 'Reprocessed once', null, 'low'],
  ];
  for (const [id, title, type, layer, reqIds, testData, steps, expected, story, priority, uat] of tests) {
    const automation: TestData['automation'] = layer === 'manual' ? 'manual' : layer === 'api' ? 'needs-endpoint' : layer === 'ui' ? 'needs-selector' : 'complete';
    repo.createNode<TestData>(pid, { id, kind: 'test', title, stage: 'tests', status: 'approved', data: { type, layer, preconditions: [], steps, testData, expected, priority, automation, uat } }, BY);
    for (const r of reqIds) repo.addEdge(pid, id, r, 'verifies');
    if (story) repo.addEdge(pid, id, story, 'tests');
  }
  return p;
}
