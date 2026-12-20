// A small fictional eligibility file intake BRD (invented organisations only) used by the pipeline tests.
import type { Repo } from '../../context.ts';
import type { Project } from '../../../../shared/types.ts';
import { addDoc } from './fake.ts';
import type { ExtractOutput } from '../stages/extract.ts';

const P = (...p: string[]) => p;

/** 30 lines: headings start with '#'. */
export const BRD_V1: [string[], string][] = [
  [P('1 Introduction'), '# 1 Introduction'],
  [P('1 Introduction'), 'This document describes the weekly eligibility file intake for the Bluegill Dental Cooperative.'],
  [P('1 Introduction'), 'The Enrollment Hub is the system that receives and stores member eligibility.'],
  [P('2 Intake', '2.1 Receive files'), '# 2.1 Receive files'],
  [P('2 Intake', '2.1 Receive files'), 'The Enrollment Hub shall receive a full eligibility file from each sending plan every week over SFTP.'],
  [P('2 Intake', '2.1 Receive files'), 'Each file shall contain a header record, member detail records and a trailer record.'],
  [P('2 Intake', '2.1 Receive files'), 'Files arrive in the inbound folder assigned to the sending plan.'],
  [P('2 Intake', '2.2 Validate records'), '# 2.2 Validate records'],
  [P('2 Intake', '2.2 Validate records'), 'The Enrollment Hub shall reject any record whose member id is not 11 digits.'],
  [P('2 Intake', '2.2 Validate records'), 'Member date of birth must be a valid date in CCYYMMDD format.'],
  [P('2 Intake', '2.2 Validate records'), 'Rejected records should be reported in a timely manner.'],
  [P('2 Intake', '2.2 Validate records'), 'The coverage end date must not be earlier than the coverage start date.'],
  [P('3 Processing', '3.1 Timeliness'), '# 3.1 Timeliness'],
  [P('3 Processing', '3.1 Timeliness'), 'The Enrollment Hub shall process eligibility updates within one business day of receipt.'],
  [P('3 Processing', '3.1 Timeliness'), 'The Enrollment Hub shall send an acknowledgement file to the sending plan for every file received.'],
  [P('3 Processing', '3.2 Load'), '# 3.2 Load'],
  [P('3 Processing', '3.2 Load'), 'Valid member records shall be loaded into the member store.'],
  [P('3 Processing', '3.2 Load'), 'A termination record shall end the member coverage on the termination date.'],
  [P('3 Processing', '3.2 Load'), 'Address changes are applied in the same run as other changes.'],
  [P('4 Reporting'), '# 4 Reporting'],
  [P('4 Reporting'), 'The Enrollment Hub shall produce a daily summary report of files received and records rejected.'],
  [P('4 Reporting'), 'The operations team reviews the summary report each morning.'],
  [P('4 Reporting'), 'The report may be emailed to the plan liaison.'],
  [P('5 Security'), '# 5 Security'],
  [P('5 Security'), 'Eligibility files shall be encrypted in transit and at rest.'],
  [P('5 Security'), 'Only the operations team may view rejected member records.'],
  [P('6 Out of scope'), '# 6 Out of scope'],
  [P('6 Out of scope'), 'Real-time eligibility inquiry is out of scope for this release.'],
  [P('6 Out of scope'), 'Paper enrollment forms are not part of this project.'],
  [P('6 Out of scope'), 'Historical file conversion will be handled by a separate team.'],
];

export function setupProject(repo: Repo, name = 'Bluegill eligibility intake'): Project {
  const project = repo.createProject({ name, key: 'BLUE' }, 'u-author');
  addDoc(repo, project.id, { docId: 'docA', name: 'Eligibility intake BRD', docType: 'brd', primary: true, lines: BRD_V1 });
  return project;
}

/** The S-label of the first BRD line containing `text`. */
export function label(text: string, lines = BRD_V1): string {
  const idx = lines.findIndex((l) => l[1].includes(text));
  if (idx < 0) throw new Error(`No fixture line contains "${text}"`);
  return `S-${idx}`;
}

const req = (statement: string, cites: string[], extra: Partial<ExtractOutput['requirements'][number]> = {}): ExtractOutput['requirements'][number] => ({
  statement, cites, type: 'functional', priority: 'must', capabilityRef: null, sourceRef: null, actor: 'Enrollment Hub', confidence: 'high', ...extra,
});

/** A canned extraction of BRD_V1: six cited requirements, one with bogus cites, one implied. */
export const CANNED_EXTRACT: ExtractOutput = {
  requirements: [
    req('The Enrollment Hub shall receive a full eligibility file from each sending plan every week over SFTP.', [label('receive a full')], { type: 'interface', capabilityRef: '2.1' }),
    req('The Enrollment Hub shall reject any record whose member id is not 11 digits.', [label('11 digits')], { type: 'business-rule', capabilityRef: '2.2', sourceRef: 'BR-002' }),
    req('The Enrollment Hub shall accept a member date of birth only when it is a valid date in CCYYMMDD format.', [label('CCYYMMDD')], { type: 'data-element', capabilityRef: '2.2' }),
    req('The Enrollment Hub should report rejected records in a timely manner.', [label('timely')], { type: 'error-handling', priority: 'should', capabilityRef: '2.2' }),
    req('The Enrollment Hub shall process each eligibility update within one business day of receipt.', [label('one business day')], { type: 'non-functional', capabilityRef: '3.1' }),
    req('The Enrollment Hub shall send an acknowledgement file to the sending plan for every file received.', [`[${label('acknowledgement file')}]`], { type: 'interface', capabilityRef: '3.1' }),
    req('The Enrollment Hub shall archive every received file for audit.', ['S-999', 'Q:S-1'], { type: 'non-functional' }),
    req('The Enrollment Hub shall tell the sending plan which records were rejected and why.', [], { type: 'error-handling', confidence: 'low' }),
  ],
};

