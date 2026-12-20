// Fixture data for the dev mock (VITE_MOCK=1). Everything here is invented: Tidewater Benefit Partners,
// the Ledgerline enrollment platform and every group, file and figure are fictional.
import type {
  Project, ProjectSettings, SourceDocVersion, Sentence, OutlineNode, ScrubFinding, GraphNode, GraphEdge,
  RequirementData, QuestionData, CapabilityData, BacklogData, TestData, ComponentData, StageId, StageState,
  RequirementType, Moscow, Confidence, QualityScore, User,
} from '@shared/types.ts';
import type { SourceDocWithSignals } from './contract.ts';

export const NOW = '2026-12-13T15:20:00.000Z';
const ago = (min: number) => new Date(Date.parse(NOW) - min * 60000).toISOString();

export const USERS: User[] = [
  { id: 'u-admin', username: 'admin', displayName: 'Dana Whitfield', role: 'admin', createdAt: ago(60 * 24 * 20) },
  { id: 'u-author', username: 'author', displayName: 'Priya Raman', role: 'author', createdAt: ago(60 * 24 * 20) },
  { id: 'u-reviewer', username: 'reviewer', displayName: 'Marcus Oyelaran', role: 'reviewer', createdAt: ago(60 * 24 * 19) },
  { id: 'u-viewer', username: 'viewer', displayName: 'Elena Kovac', role: 'viewer', createdAt: ago(60 * 24 * 18) },
];

export const defaultSettings = (): ProjectSettings => ({
  levelNames: { l0: 'Parent Epic', l1: 'Epic', l2: 'Feature', l3: 'Story', l4: 'Sub-task' },
  featureMeaning: 'sub-capability', raidLabel: 'RAID', sprintLengthDays: 10, teamCapacityPerSprint: 34, velocityAssumption: 30,
  sprintStartDate: '2027-01-11', estimateScale: 'fibonacci',
  exitCriteria: { minExecutedPct: 95, minPassPct: 95, maxOpenCritical: 0, maxOpenHigh: 2, requireAllMustHaveCovered: true, maxFlaky: 3 },
});

// ---------------------------------------------------------------------------------------------
// Source document definition: sections of sentences. `{...}` marks a scrubbed placeholder.
interface SrcSection { number: string; title: string; sentences: (string | { t: string; kind: Sentence['kind'] })[] }
export interface ReqDef {
  id: string; s: string; type: RequirementType; pri: Moscow; cap: string; cites: number[]; conf: Confidence;
  src?: string; edited?: boolean; q?: Partial<QualityScore> & { issues?: QualityScore['issues'] };
}
export interface QDef { id: string; q: string; to: string; why: string; blocking: boolean; about: string[]; answer?: string }
export interface ProjectDef {
  project: Omit<Project, 'settings'>;
  doc: { id: string; name: string; format: SourceDocWithSignals['format']; sections: SrcSection[]; scrub: ScrubFinding[]; warnings: string[] };
  extraDocs: SourceDocWithSignals[];
  caps: { number: string; title: string; description: string }[];
  reqs: ReqDef[];
  questions: QDef[];
  stageStates: Partial<Record<StageId, StageState>>;
  downstream: boolean;
  conflicts: [string, string, string][];
  duplicates: [string, string, string][];
}

// ---------- Harborview Eligibility File Intake ----------
const HV_SECTIONS: SrcSection[] = [
  { number: '1', title: 'Purpose', sentences: [
    'This document describes the business requirements for receiving daily eligibility files from participating employer groups into the Ledgerline enrollment platform.',
    'Tidewater Benefit Partners administers coverage for these groups and needs eligibility to be current by the start of each business day.',
  ] },
  { number: '2', title: 'Scope', sentences: [
    'In scope are file receipt, validation, loading, acknowledgement and the daily intake summary.',
    'Changes to the member portal and to premium billing are out of scope.',
  ] },
  { number: '3', title: 'File receipt', sentences: [
    'Harborview will receive a full eligibility file from each participating employer group once per business day.',
    'Files arrive over the secure file transfer gateway between 6:00 PM and 11:00 PM Eastern.',
    'The file name must follow the pattern HVEF_<groupId>_<YYYYMMDD>.txt.',
    'A file that arrives after 11:00 PM is processed in the next business day\'s cycle.',
  ] },
  { number: '4', title: 'Validation', sentences: [
    'Each record must contain a subscriber identifier, member last name, date of birth, coverage start date and plan code.',
    { t: 'Records missing a subscriber identifier are rejected and listed on the error report.', kind: 'list-item' },
    { t: 'Dates must use the format CCYYMMDD.', kind: 'list-item' },
    { t: 'The coverage end date, when present, must not be earlier than the coverage start date.', kind: 'list-item' },
    'If more than 5 percent of the records in a file fail validation, the whole file is held for review.',
    'The plan code must match an active plan in the Ledgerline plan table.',
  ] },
  { number: '5', title: 'Loading', sentences: [
    'Valid records are loaded into the Ledgerline enrollment platform the same night.',
    'A change to an existing member\'s coverage replaces the prior coverage segment.',
    'Terminated members keep their coverage history for seven years.',
    'The load should be fast.',
  ] },
  { number: '6', title: 'Acknowledgement', sentences: [
    'An acknowledgement file is returned to the employer group within 1 business day of receipt.',
    'The acknowledgement lists the accepted, rejected and held record counts.',
    'Each rejected record in the acknowledgement includes the reason code and the field that failed.',
    'For groups on the expedited schedule, the acknowledgement is returned within 4 hours of receipt.',
  ] },
  { number: '7', title: 'Exceptions and notifications', sentences: [
    'When a file is held, the Enrollment Operations team is notified by email at {EMAIL-1}.',
    'Questions about a held file are routed to the duty analyst at {PHONE-1}.',
    'Held files must be released or rejected within 2 business days.',
  ] },
  { number: '8', title: 'Reporting', sentences: [
    'A daily intake summary report shows files received, records loaded and records rejected for each group.',
    'The summary report is available to Member Services by 7:00 AM Eastern.',
    'Reports show load counts per employer group.',
  ] },
  { number: '9', title: 'Non-functional requirements', sentences: [
    'The intake process must handle files of up to 250,000 records.',
    'All eligibility files are encrypted at rest.',
    'Access to raw eligibility files is limited to the integration support role.',
    'The operations screens should be user friendly.',
  ] },
  { number: '10', title: 'Example record', sentences: [
    { t: 'Subscriber {MEMBER-ID-1}, born {DOB-1}, social security number {SSN-1}, plan code GLD-200.', kind: 'table-row' },
  ] },
];

const HV_CAPS = [
  { number: '1', title: 'File receipt', description: 'Receive and register inbound eligibility files from employer groups.' },
  { number: '2', title: 'Validation', description: 'Check every record against the layout and the business rules.' },
  { number: '3', title: 'Loading', description: 'Load valid records into the enrollment platform.' },
  { number: '4', title: 'Acknowledgement', description: 'Tell each group what was accepted, rejected and held.' },
  { number: '5', title: 'Exception handling', description: 'Hold, route and resolve files that cannot be loaded.' },
  { number: '6', title: 'Reporting', description: 'Daily intake summary for operations and member services.' },
  { number: '7', title: 'Platform and security', description: 'Volume, encryption and access.' },
];

const good = (a: number, t: number, c: number): Partial<QualityScore> => ({ ambiguity: a, testability: t, completeness: c });
const HV_REQS: ReqDef[] = [
  { id: 'REQ-001', s: 'Receive a full eligibility file from each participating employer group once per business day.', type: 'functional', pri: 'must', cap: '1', cites: [7], conf: 'high', src: 'BR-001', q: good(92, 88, 86) },
  { id: 'REQ-002', s: 'Accept files only between 6:00 PM and 11:00 PM Eastern; process a later file in the next business day\'s cycle.', type: 'business-rule', pri: 'must', cap: '1', cites: [8, 10], conf: 'high', src: 'BR-002', q: good(90, 92, 84) },
  { id: 'REQ-003', s: 'Reject a file whose name does not match HVEF_<groupId>_<YYYYMMDD>.txt.', type: 'interface', pri: 'must', cap: '1', cites: [9], conf: 'medium', src: 'BR-003', q: { ...good(88, 90, 62), issues: [{ dimension: 'completeness', note: 'The source gives the pattern but not what happens to a file that does not match it.', suggestion: 'Reject a file whose name does not match HVEF_<groupId>_<YYYYMMDD>.txt and notify Enrollment Operations within 15 minutes.' }] } },
  { id: 'REQ-004', s: 'Each record must contain a subscriber identifier, member last name, date of birth, coverage start date and plan code.', type: 'data-element', pri: 'must', cap: '2', cites: [12], conf: 'high', src: 'BR-004', q: good(94, 93, 90) },
  { id: 'REQ-005', s: 'Reject a record that has no subscriber identifier and list it on the error report.', type: 'error-handling', pri: 'must', cap: '2', cites: [13], conf: 'high', src: 'BR-005', q: good(91, 94, 88) },
  { id: 'REQ-006', s: 'Every date in the file uses the format CCYYMMDD.', type: 'data-element', pri: 'must', cap: '2', cites: [14], conf: 'high', src: 'BR-006', q: good(95, 96, 92) },
  { id: 'REQ-007', s: 'Reject a record whose coverage end date is earlier than its coverage start date.', type: 'business-rule', pri: 'must', cap: '2', cites: [15], conf: 'medium', src: 'BR-007', q: good(89, 91, 80) },
  { id: 'REQ-008', s: 'Hold the whole file for review when more than 5 percent of its records fail validation.', type: 'business-rule', pri: 'must', cap: '2', cites: [16], conf: 'high', src: 'BR-008', edited: true, q: good(90, 92, 86) },
  { id: 'REQ-009', s: 'The plan code on each record must match an active plan in the Ledgerline plan table.', type: 'business-rule', pri: 'should', cap: '2', cites: [17], conf: 'medium', src: 'BR-009', q: { ...good(78, 74, 55), issues: [{ dimension: 'completeness', note: 'It does not say which date decides whether a plan is active: the file date or the coverage start date.', suggestion: 'The plan code on each record must match a plan that is active in the Ledgerline plan table on the record\'s coverage start date.' }] } },
  { id: 'REQ-010', s: 'Load valid records into the Ledgerline enrollment platform on the night the file is received.', type: 'functional', pri: 'must', cap: '3', cites: [19], conf: 'medium', src: 'BR-010', q: good(84, 82, 78) },
  { id: 'REQ-011', s: 'A coverage change for an existing member replaces the prior coverage segment.', type: 'functional', pri: 'must', cap: '3', cites: [20], conf: 'medium', src: 'BR-011', q: good(80, 79, 72) },
  { id: 'REQ-012', s: 'Keep the coverage history of a terminated member for seven years.', type: 'constraint', pri: 'should', cap: '3', cites: [21], conf: 'high', src: 'BR-012', q: good(92, 85, 88) },
  { id: 'REQ-013', s: 'The load should be fast.', type: 'non-functional', pri: 'should', cap: '3', cites: [22], conf: 'low', src: 'BR-013', q: { ...good(22, 18, 40), issues: [{ dimension: 'ambiguity', note: '"Fast" has no measure, so nobody can test it.', suggestion: 'Load every valid record of a file of up to 250,000 records within 90 minutes of receipt.' }, { dimension: 'testability', note: 'There is no target time or volume to test against.' }] } },
  { id: 'REQ-014', s: 'Return an acknowledgement file to the employer group within 1 business day of receipt.', type: 'functional', pri: 'must', cap: '4', cites: [24], conf: 'high', src: 'BR-014', q: { ...good(88, 90, 82), issues: [{ dimension: 'conflict', note: 'REQ-016 asks for 4 hours for groups on the expedited schedule; the source does not say which groups those are.' }] } },
  { id: 'REQ-015', s: 'The acknowledgement lists accepted, rejected and held record counts, and the reason code and failed field for each rejected record.', type: 'functional', pri: 'must', cap: '4', cites: [25, 26], conf: 'high', src: 'BR-015', q: good(90, 92, 90) },
  { id: 'REQ-016', s: 'Return the acknowledgement within 4 hours of receipt for groups on the expedited schedule.', type: 'functional', pri: 'must', cap: '4', cites: [27], conf: 'medium', src: 'BR-016', q: { ...good(70, 76, 48), issues: [{ dimension: 'conflict', note: 'Overlaps REQ-014 (1 business day). The expedited schedule is not defined anywhere in the source.' }, { dimension: 'completeness', note: 'No list or rule says which groups are on the expedited schedule.' }] } },
  { id: 'REQ-017', s: 'Notify Enrollment Operations by email when a file is held.', type: 'functional', pri: 'must', cap: '5', cites: [29], conf: 'high', src: 'BR-017', q: good(86, 88, 76) },
  { id: 'REQ-018', s: 'Release or reject a held file within 2 business days.', type: 'business-rule', pri: 'must', cap: '5', cites: [31], conf: 'high', src: 'BR-018', q: { ...good(85, 80, 64), issues: [{ dimension: 'completeness', note: 'It does not say what happens when a held file is still unresolved after 2 business days.' }] } },
  { id: 'REQ-019', s: 'Produce a daily intake summary of files received, records loaded and records rejected per group, available to Member Services by 7:00 AM Eastern.', type: 'functional', pri: 'should', cap: '6', cites: [33, 34], conf: 'high', src: 'BR-019', q: good(88, 86, 84) },
  { id: 'REQ-020', s: 'Reports show load counts per employer group.', type: 'functional', pri: 'could', cap: '6', cites: [35], conf: 'medium', src: 'BR-020', q: { ...good(70, 66, 60), issues: [{ dimension: 'duplicate', note: 'Says the same as part of REQ-019.', suggestion: 'Merge into REQ-019.' }] } },
  { id: 'REQ-021', s: 'Process a file of up to 250,000 records.', type: 'non-functional', pri: 'must', cap: '7', cites: [37], conf: 'high', src: 'NFR-001', q: good(90, 84, 78) },
  { id: 'REQ-022', s: 'Encrypt every eligibility file at rest.', type: 'non-functional', pri: 'must', cap: '7', cites: [38], conf: 'high', src: 'NFR-002', q: good(92, 82, 86) },
  { id: 'REQ-023', s: 'Only the integration support role can open raw eligibility files.', type: 'non-functional', pri: 'must', cap: '7', cites: [39], conf: 'high', src: 'NFR-003', q: good(90, 88, 86) },
  { id: 'REQ-024', s: 'Keep each raw inbound file for 90 days so it can be reprocessed.', type: 'constraint', pri: 'should', cap: '5', cites: [], conf: 'low', q: { ...good(80, 78, 30), issues: [{ dimension: 'completeness', note: 'Not stated in the source. The 90 days is a working assumption until Enrollment Operations confirms it.' }] } },
  { id: 'REQ-025', s: 'Reject a second file for the same group and file date.', type: 'business-rule', pri: 'should', cap: '1', cites: [], conf: 'low', q: { ...good(82, 84, 28), issues: [{ dimension: 'completeness', note: 'Not stated in the source. A replacement file may be legitimate; this needs a rule from the Integration Architect.' }] } },
  { id: 'REQ-026', s: 'The operations screens should be user friendly.', type: 'non-functional', pri: 'could', cap: '7', cites: [40], conf: 'low', q: { ...good(15, 12, 30), issues: [{ dimension: 'ambiguity', note: '"User friendly" cannot be measured.', suggestion: 'An operations analyst can release or reject a held file in no more than three steps from the intake summary.' }, { dimension: 'testability', note: 'No acceptance measure.' }] } },
];

const HV_QUESTIONS: QDef[] = [
  { id: 'Q-01', q: 'Which groups are on the expedited schedule, and is their acknowledgement due within 4 hours instead of 1 business day?', to: 'Enrollment Operations Lead', why: 'REQ-014 and REQ-016 set different deadlines and the source never defines the expedited schedule.', blocking: true, about: ['REQ-014', 'REQ-016'] },
  { id: 'Q-02', q: 'How long must raw inbound files be kept so a file can be reprocessed?', to: 'Enrollment Operations Lead', why: 'REQ-024 assumes 90 days; nothing in the source states a period.', blocking: true, about: ['REQ-024'] },
  { id: 'Q-03', q: 'What should happen when a second file arrives for the same group and file date: replace the first, reject it, or hold both?', to: 'Integration Architect', why: 'REQ-025 assumes rejection, but a corrected replacement file may be normal practice.', blocking: true, about: ['REQ-025'] },
  { id: 'Q-04', q: 'What is the target load time for a file of 250,000 records?', to: 'Integration Architect', why: 'REQ-013 says only that the load should be fast.', blocking: false, about: ['REQ-013', 'REQ-021'] },
  { id: 'Q-05', q: 'Must subscriber identifiers be masked on the error report before it is emailed?', to: 'Compliance Officer', why: 'REQ-005 puts rejected records on the error report and REQ-017 emails notifications.', blocking: false, about: ['REQ-005', 'REQ-017'] },
  { id: 'Q-06', q: 'Does Member Services need the 7:00 AM summary delivered to them, or only available to open?', to: 'Member Services Manager', why: 'REQ-019 says "available", which could mean either.', blocking: false, about: ['REQ-019'], answer: 'Available to open is enough; they check it at the 7:30 AM stand-up.' },
];

const HARBORVIEW: ProjectDef = {
  project: { id: 'p-hefi', key: 'HEFI', name: 'Harborview Eligibility File Intake', description: 'Daily eligibility files from employer groups into the Ledgerline enrollment platform for Tidewater Benefit Partners.', createdAt: ago(60 * 24 * 6), updatedAt: ago(14), createdBy: 'u-author', sample: true },
  doc: {
    id: 'd-hv-brd', name: 'Harborview eligibility intake BRD v1.2.docx', format: 'docx', sections: HV_SECTIONS,
    scrub: [
      { category: 'email', sentenceIdx: 29, placeholder: '{EMAIL-1}', preview: 'e***********@tidewater.example' },
      { category: 'phone', sentenceIdx: 30, placeholder: '{PHONE-1}', preview: '(***) ***-0142' },
      { category: 'member-id', sentenceIdx: 42, placeholder: '{MEMBER-ID-1}', preview: 'HV******318' },
      { category: 'dob', sentenceIdx: 42, placeholder: '{DOB-1}', preview: '**/**/1984' },
      { category: 'ssn', sentenceIdx: 42, placeholder: '{SSN-1}', preview: '***-**-6621' },
    ],
    warnings: ['Section 10 is a table with merged header cells; each row was read as one sentence.', 'Two tracked changes were present; the accepted text was used.'],
  },
  extraDocs: [
    { id: 'd-hv-layout', projectId: 'p-hefi', name: 'HVEF file layout v3.xlsx', docType: 'file-layout', docTypeConfidence: 0.86, format: 'xlsx', currentVersion: 1, createdAt: ago(60 * 24 * 6), primary: false, signals: [{ label: 'Columns named Field, Start, End and Length', weight: 0.5 }, { label: '42 rows with numeric positions', weight: 0.3 }, { label: 'File name contains "layout"', weight: 0.06 }] },
    { id: 'd-hv-notes', projectId: 'p-hefi', name: 'Kickoff meeting notes 2026-11-30.docx', docType: 'meeting-notes', docTypeConfidence: 0.58, format: 'docx', currentVersion: 1, createdAt: ago(60 * 24 * 5), primary: false, signals: [{ label: 'Attendee list and a date in the first lines', weight: 0.34 }, { label: 'Lines starting with "Action:"', weight: 0.24 }] },
    { id: 'd-hv-template', projectId: 'p-hefi', name: 'Technical specification template.docx', docType: 'spec-template', docTypeConfidence: 0.91, format: 'docx', currentVersion: 1, createdAt: ago(60 * 24 * 5), primary: false, signals: [{ label: 'Numbered headings with empty bodies', weight: 0.55 }, { label: 'Phrases such as "Describe the" in each section', weight: 0.36 }] },
  ],
  caps: HV_CAPS, reqs: HV_REQS, questions: HV_QUESTIONS,
  stageStates: { intake: 'approved', understand: 'approved', quality: 'awaiting-approval' },
  downstream: false,
  conflicts: [['REQ-014', 'REQ-016', 'Two different acknowledgement deadlines for what may be the same groups.']],
  duplicates: [['REQ-019', 'REQ-020', 'REQ-020 repeats the per-group counts already in REQ-019.']],
};

// ---------- Saltmarsh Claims Status Feed (a finished project, so the full lineage can be shown) ----------
const SM_SECTIONS: SrcSection[] = [
  { number: '1', title: 'Purpose', sentences: ['Tidewater Benefit Partners will send a claims status feed to the Saltmarsh provider network every hour.'] },
  { number: '2', title: 'Feed content', sentences: [
    'Each status message carries the claim number, provider number, status code and status date.',
    'Status codes follow the Tidewater status table, version 4.',
    'A claim that has not changed since the last feed is not sent again.',
  ] },
  { number: '3', title: 'Delivery', sentences: [
    'The feed is delivered as a JSON file to the provider network gateway at the top of every hour.',
    'A delivery that fails is retried three times, five minutes apart.',
    'After the third failed retry, the integration support team is alerted.',
  ] },
  { number: '4', title: 'Controls', sentences: [
    'Every feed file carries a trailer with the record count and a checksum.',
    'The provider network confirms receipt of each file within 30 minutes.',
    'Feed history is kept for 13 months.',
  ] },
];
const SM_REQS: ReqDef[] = [
  { id: 'REQ-001', s: 'Send a claims status feed to the Saltmarsh provider network every hour.', type: 'functional', pri: 'must', cap: '1', cites: [1], conf: 'high', q: good(92, 90, 88) },
  { id: 'REQ-002', s: 'Each status message carries claim number, provider number, status code and status date.', type: 'data-element', pri: 'must', cap: '1', cites: [3], conf: 'high', q: good(94, 92, 90) },
  { id: 'REQ-003', s: 'Status codes follow the Tidewater status table, version 4.', type: 'business-rule', pri: 'must', cap: '1', cites: [4], conf: 'high', q: good(90, 88, 86) },
  { id: 'REQ-004', s: 'Do not resend a claim whose status has not changed since the last feed.', type: 'business-rule', pri: 'should', cap: '1', cites: [5], conf: 'medium', q: good(86, 84, 80) },
  { id: 'REQ-005', s: 'Deliver the feed as a JSON file to the provider network gateway at the top of every hour.', type: 'interface', pri: 'must', cap: '2', cites: [7], conf: 'high', q: good(92, 90, 88) },
  { id: 'REQ-006', s: 'Retry a failed delivery three times, five minutes apart, then alert integration support.', type: 'error-handling', pri: 'must', cap: '2', cites: [8, 9], conf: 'high', q: good(90, 92, 88) },
  { id: 'REQ-007', s: 'Every feed file carries a trailer with the record count and a checksum.', type: 'data-element', pri: 'must', cap: '3', cites: [11], conf: 'high', q: good(92, 94, 90) },
  { id: 'REQ-008', s: 'Alert integration support when receipt is not confirmed within 30 minutes.', type: 'error-handling', pri: 'should', cap: '3', cites: [12], conf: 'medium', q: good(80, 82, 70) },
  { id: 'REQ-009', s: 'Keep feed history for 13 months.', type: 'constraint', pri: 'should', cap: '3', cites: [13], conf: 'high', q: good(90, 80, 84) },
  { id: 'REQ-010', s: 'Mask provider tax identifiers in support logs.', type: 'non-functional', pri: 'should', cap: '3', cites: [], conf: 'low', q: good(80, 76, 40) },
];
const SALTMARSH: ProjectDef = {
  project: { id: 'p-scsf', key: 'SCSF', name: 'Saltmarsh Claims Status Feed', description: 'Hourly claims status feed from Tidewater Benefit Partners to the Saltmarsh provider network.', createdAt: ago(60 * 24 * 40), updatedAt: ago(60 * 26), createdBy: 'u-admin' },
  doc: { id: 'd-sm-frd', name: 'Saltmarsh claims status feed FRD v2.0.docx', format: 'docx', sections: SM_SECTIONS, scrub: [], warnings: [] },
  extraDocs: [],
  caps: [
    { number: '1', title: 'Feed content', description: 'What each status message carries.' },
    { number: '2', title: 'Delivery', description: 'Hourly delivery and retries.' },
    { number: '3', title: 'Controls', description: 'Trailers, receipts and history.' },
  ],
  reqs: SM_REQS, questions: [],
  stageStates: { intake: 'approved', understand: 'approved', quality: 'approved', design: 'approved', backlog: 'approved', tests: 'approved', documents: 'approved', plan: 'approved', jira: 'approved', automation: 'approved', progress: 'ready' },
  downstream: true, conflicts: [], duplicates: [],
};

export const PROJECT_DEFS: ProjectDef[] = [HARBORVIEW, SALTMARSH];

// ---------------------------------------------------------------------------------------------
// Builders: turn a definition into the records the API returns.
export interface BuiltProject {
  project: Project;
  docs: SourceDocWithSignals[];
  versions: Record<string, SourceDocVersion>;   // key `${docId}:${v}`
  sentences: Record<string, Sentence[]>;        // key docVersionId
  nodes: GraphNode[];
  edges: GraphEdge[];
  stageStates: Partial<Record<StageId, StageState>>;
  approvals: Partial<Record<StageId, { by: string; at: string }>>;
}

const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(16).padStart(8, '0'); };

function buildSentences(def: ProjectDef, versionId: string): { sentences: Sentence[]; outline: OutlineNode[] } {
  const sentences: Sentence[] = []; const outline: OutlineNode[] = [];
  let idx = 0;
  for (const sec of def.doc.sections) {
    const first = idx + 1;
    sentences.push({ id: `${versionId}:${idx}`, docId: def.doc.id, docVersionId: versionId, idx, sectionPath: [`${sec.number} ${sec.title}`], kind: 'heading', text: sec.title, hash: hash(sec.title) });
    idx++;
    for (const raw of sec.sentences) {
      const t = typeof raw === 'string' ? raw : raw.t; const kind = typeof raw === 'string' ? 'prose' : raw.kind;
      sentences.push({ id: `${versionId}:${idx}`, docId: def.doc.id, docVersionId: versionId, idx, sectionPath: [`${sec.number} ${sec.title}`], kind, text: t, hash: hash(t) });
      idx++;
    }
    outline.push({ id: `o-${sec.number}`, level: 1, number: sec.number, title: sec.title, firstSentence: first - 1, lastSentence: idx - 1 });
  }
  return { sentences, outline };
}

export function buildProject(def: ProjectDef): BuiltProject {
  const p: Project = { ...def.project, settings: defaultSettings() };
  const versionId = `${def.doc.id}-v1`;
  const { sentences, outline } = buildSentences(def, versionId);
  // map "content sentence number" (1-based, headings included) used in ReqDef.cites to sentence ids:
  // cites use the absolute idx so the source panel numbering (S-n) matches the fixture.
  const sid = (n: number) => `${versionId}:${n}`;
  const counts: Record<string, number> = {};
  for (const f of def.doc.scrub) counts[f.category] = (counts[f.category] ?? 0) + 1;
  const primary: SourceDocWithSignals = {
    id: def.doc.id, projectId: p.id, name: def.doc.name, docType: 'brd', docTypeConfidence: 0.94, format: def.doc.format, currentVersion: 1,
    createdAt: p.createdAt, primary: true,
    signals: [{ label: 'Numbered requirement ids such as BR-001', weight: 0.42 }, { label: 'Sections named Purpose, Scope and Non-functional requirements', weight: 0.34 }, { label: '"must" and "will" in most sentences', weight: 0.18 }],
  };
  const versions: Record<string, SourceDocVersion> = {
    [`${def.doc.id}:1`]: {
      id: versionId, docId: def.doc.id, version: 1, fileName: def.doc.name, sha256: hash(def.doc.name) + hash(def.doc.name + '1') + '9c1e',
      bytes: 48213, uploadedBy: 'Priya Raman', uploadedAt: p.createdAt, outline, sentenceCount: sentences.filter((s) => s.kind !== 'heading').length,
      scrub: { findings: def.doc.scrub, counts, scrubbedAt: p.createdAt }, parseWarnings: def.doc.warnings,
    },
  };
  const sentMap: Record<string, Sentence[]> = { [versionId]: sentences };
  for (const d of def.extraDocs) {
    const vid = `${d.id}-v1`;
    const extra: Sentence[] = d.docType === 'file-layout'
      ? ['Field', 'Subscriber identifier, positions 1 to 12, alphanumeric, required.', 'Member last name, positions 13 to 47, text, required.', 'Date of birth, positions 48 to 55, CCYYMMDD, required.', 'Plan code, positions 56 to 63, alphanumeric, required.'].map((t, i) => ({ id: `${vid}:${i}`, docId: d.id, docVersionId: vid, idx: i, sectionPath: ['Layout'], kind: i ? 'table-row' : 'heading', text: t, hash: hash(t) }))
      : ['Attendees and actions', 'Action: Enrollment Operations to confirm which groups are on the expedited schedule.', 'Action: Integration Architect to describe replacement file handling.', 'Decision: the summary report keeps the existing 7:00 AM time.'].map((t, i) => ({ id: `${vid}:${i}`, docId: d.id, docVersionId: vid, idx: i, sectionPath: ['Notes'], kind: i ? 'list-item' : 'heading', text: t, hash: hash(t) }));
    sentMap[vid] = extra;
    versions[`${d.id}:1`] = {
      id: vid, docId: d.id, version: 1, fileName: d.name, sha256: hash(d.name) + 'a7f3', bytes: d.docType === 'file-layout' ? 22140 : 15602, uploadedBy: 'Priya Raman', uploadedAt: d.createdAt,
      outline: [{ id: 'o-1', level: 1, title: extra[0].text, firstSentence: 0, lastSentence: extra.length - 1 }], sentenceCount: extra.length - 1,
      scrub: { findings: [], counts: {}, scrubbedAt: d.createdAt },
      parseWarnings: d.docType === 'meeting-notes' ? ['The document has no headings, so the outline is a single section.'] : d.docType === 'spec-template' ? [] : ['Hidden sheet "Old layout" was skipped.'],
    };
  }

  const base = { projectId: p.id, createdAt: p.createdAt, updatedAt: p.updatedAt, updatedBy: 'u-author', rev: 1, runId: 'run-0' } as const;
  const nodes: GraphNode[] = []; const edges: GraphEdge[] = [];
  let e = 0; const edge = (from: string, to: string, type: GraphEdge['type'], note?: string) => edges.push({ id: `e-${++e}`, projectId: p.id, from, to, type, note });

  for (const c of def.caps) nodes.push({ ...base, id: `CAP-${c.number}`, kind: 'capability', title: c.title, data: { number: c.number, level: 1, description: c.description } satisfies CapabilityData, status: 'approved', origin: 'generated', confidence: 'high', assumption: false, citations: [], humanEdited: false, stage: 'understand' });

  const reqApproved = def.stageStates.understand === 'approved';
  for (const r of def.reqs) {
    const issues = r.q?.issues ?? [];
    const amb = r.q?.ambiguity ?? 85, tst = r.q?.testability ?? 85, cmp = r.q?.completeness ?? 85;
    const data: RequirementData = {
      statement: r.s, type: r.type, priority: r.pri, capabilityRef: r.cap, sourceRef: r.src, actor: undefined,
      quality: { ambiguity: amb, testability: tst, completeness: cmp, overall: Math.round((amb + tst + cmp) / 3), issues },
    };
    nodes.push({
      ...base, id: r.id, kind: 'requirement', title: r.s, data, status: reqApproved ? 'approved' : 'draft', origin: r.edited ? 'generated' : 'generated',
      confidence: r.conf, assumption: r.cites.length === 0, citations: r.cites.map((n) => ({ sentenceId: sid(n) })), humanEdited: !!r.edited,
      stage: 'understand', rev: r.edited ? 3 : 1, updatedBy: r.edited ? 'u-author' : 'u-author',
    });
    edge(r.id, `CAP-${r.cap}`, 'derives');
  }
  for (const [a, b, note] of def.conflicts) edge(a, b, 'conflicts', note);
  for (const [a, b, note] of def.duplicates) edge(a, b, 'duplicates', note);
  for (const q of def.questions) {
    const d: QuestionData = { question: q.q, addressedTo: q.to, why: q.why, blocking: q.blocking, ...(q.answer ? { answer: q.answer, answeredBy: 'Marcus Oyelaran', answeredAt: ago(90) } : {}) };
    nodes.push({ ...base, id: q.id, kind: 'question', title: q.q, data: d, status: 'draft', origin: 'generated', confidence: 'medium', assumption: false, citations: [], humanEdited: false, stage: 'quality' });
    for (const r of q.about) edge(r, q.id, 'raises');
  }

  if (def.downstream) {
    // a small, deterministic downstream graph: stories, components, tests, Jira keys and results
    let sto = 0, tc = 0, cmp = 0;
    def.caps.forEach((c, ci) => {
      const cmpId = `CMP-${String(++cmp).padStart(2, '0')}`;
      nodes.push({ ...base, id: cmpId, kind: 'component', title: `${c.title} service`, data: { type: 'code', description: c.description, system: 'Feed service', changeType: 'new', effortDays: 4 + ci } satisfies ComponentData, status: 'approved', origin: 'generated', confidence: 'high', assumption: false, citations: [], humanEdited: false, stage: 'design' });
    });
    for (const r of def.reqs) {
      const works: BacklogData['workType'][] = ['receive', 'validate', 'error-handling'];
      const stories: string[] = [];
      for (const w of works.slice(0, r.cites.length > 1 ? 3 : 2)) {
        const id = `STO-${String(++sto).padStart(3, '0')}`; stories.push(id);
        const title = `${w === 'receive' ? 'Build' : w === 'validate' ? 'Validate' : 'Handle errors for'}: ${r.s.replace(/\.$/, '').toLowerCase()}`;
        nodes.push({ ...base, id, kind: 'backlog', title: title.charAt(0).toUpperCase() + title.slice(1), data: { level: 3, description: `As the integration team, I want to ${r.s.charAt(0).toLowerCase()}${r.s.slice(1, -1)}, so that providers see current claim status.`, acceptance: [{ given: 'a feed is due', when: 'the hour starts', then: 'the file is delivered' }], workType: w, estimate: { points: 3, reasoning: 'Similar to earlier feed work.' }, labels: [`jira:SCSF-${100 + sto}`] } satisfies BacklogData, status: 'approved', origin: 'generated', confidence: 'high', assumption: r.cites.length === 0, citations: r.cites.map((n) => ({ sentenceId: sid(n) })), humanEdited: false, stage: 'backlog' });
        edge(r.id, id, 'derives');
        edge(id, `CMP-${r.cap.padStart(2, '0')}`, 'implements');
      }
      for (const ty of ['positive', 'negative'] as const) {
        const id = `TC-${String(++tc).padStart(4, '0')}`;
        const status = (tc % 7 === 3) ? 'failed' : (tc % 5 === 4) ? 'blocked' : 'passed';
        nodes.push({ ...base, id, kind: 'test', title: `${ty === 'positive' ? 'Accepts' : 'Rejects'}: ${r.s.replace(/\.$/, '')}`, data: { type: ty, layer: 'file', preconditions: [], steps: [], testData: '', expected: '', priority: r.pri === 'must' ? 'high' : 'medium', automation: 'complete', lastStatus: status, jiraKey: `SCSF-${300 + tc}` } as unknown as TestData, status: 'approved', origin: 'generated', confidence: 'high', assumption: false, citations: [], humanEdited: false, stage: 'tests' });
        edge(id, r.id, 'verifies'); edge(id, stories[0], 'tests');
      }
    }
  }

  const approvals: BuiltProject['approvals'] = {};
  for (const [s, st] of Object.entries(def.stageStates)) if (st === 'approved') approvals[s as StageId] = { by: s === 'intake' ? 'Priya Raman' : 'Marcus Oyelaran', at: ago(60 * 24 * (s === 'intake' ? 5 : 3)) };
  return { project: p, docs: [primary, ...def.extraDocs.map((d) => ({ ...d, projectId: p.id }))], versions, sentences: sentMap, nodes, edges, stageStates: { ...def.stageStates }, approvals };
}

export const STAGE_LABELS: [StageId, string][] = [
  ['intake', 'Intake'], ['understand', 'Understand'], ['quality', 'Quality gate'], ['design', 'Design'], ['backlog', 'Backlog'],
  ['tests', 'Test cases'], ['documents', 'Documents'], ['plan', 'Plan'], ['jira', 'Jira'], ['automation', 'Automation'], ['progress', 'Test progress'],
];

// ---------------------------------------------------------------------------------------------
// Documents, Plan and Governance screens (stage 7, stage 8, Governance). Appended block: every name
// starts with DF_ / df so it cannot collide with other screens' additions. All content is invented.
// Used by the mock (mock.ts) when localStorage['forge.mock.stage7'] = '1' advances Harborview to the
// Documents stage; without the flag Harborview stays at the quality gate and these stages are locked.

/** The 31 document types, as server/src/docs/registry.ts lists them. */
const DF_BASE: DFT.ExportFormat[] = ['docx', 'pdf', 'md'];
const DF_TAB: DFT.ExportFormat[] = ['docx', 'xlsx', 'pdf', 'md'];
export const DF_DOC_TYPES: DFT.DocMeta[] = [
  { type: 'tech-spec', title: 'Technical Specification', group: 'Specification', description: 'The build specification: scope, interfaces, file layout, validation, mapping, load, errors and operations, with appendices drawn from the graph.', formats: DF_BASE },
  { type: 'nfr', title: 'Non-Functional Requirements', group: 'Specification', description: 'Performance, security, availability and other quality requirements with how each will be verified.', formats: DF_BASE },
  { type: 'security-privacy', title: 'Security and Privacy Assessment', group: 'Specification', description: 'Personal data elements, interface security and the requirements that protect them.', formats: DF_BASE },
  { type: 'glossary', title: 'Glossary', group: 'Specification', description: 'Business and technical terms used across the project, with their definitions and aliases.', formats: DF_TAB },
  { type: 'gap-analysis', title: 'Gap Analysis', group: 'Specification', description: 'Requirement quality issues, conflicts, duplicates and low scores that need attention before build.', formats: DF_BASE },
  { type: 'open-questions', title: 'Open Questions Log', group: 'Specification', description: 'Unanswered questions grouped by the role they are addressed to, with what each one blocks.', formats: DF_TAB },
  { type: 'hld', title: 'High-Level Design', group: 'Design', description: 'Systems, capabilities, interfaces and the main flow of the solution at a level for architects and leads.', formats: DF_BASE },
  { type: 'lld', title: 'Low-Level Design', group: 'Design', description: 'Components grouped by system with their dependencies, responsibilities and a component diagram.', formats: DF_BASE },
  { type: 'icd', title: 'Interface Control Document', group: 'Design', description: 'One section per interface: parties, protocol, format, schedule, volumes, security and error handling.', formats: DF_BASE },
  { type: 'data-dictionary', title: 'Data Dictionary', group: 'Design', description: 'Every data element with type, length, position, format, allowed values, privacy flag and rule.', formats: DF_TAB },
  { type: 'source-to-target', title: 'Source-to-Target Mapping', group: 'Design', description: 'Field-by-field mapping from the source file to the target system with transformation rules.', formats: DF_TAB },
  { type: 'process-flows', title: 'Process Flows', group: 'Design', description: 'Future-state process flows with swimlanes, new and changed steps marked, and a step table per flow.', formats: ['docx', 'pdf', 'md', 'drawio'] },
  { type: 'component-inventory', title: 'Component Inventory', group: 'Design', description: 'Every component to build, change, reuse or retire, with type, system, owner and effort.', formats: DF_TAB },
  { type: 'dependency-map', title: 'Dependency Map', group: 'Design', description: 'Story and component dependencies as a diagram and a list, with the critical path.', formats: DF_BASE },
  { type: 'wbs', title: 'Work Breakdown Structure', group: 'Planning', description: 'Capabilities broken into work items, including configuration, process, training and access work, in sequence.', formats: DF_TAB },
  { type: 'sprint-plan', title: 'Sprint Plan', group: 'Planning', description: 'Stories packed into sprints by dependency order and priority, with dates, points and load.', formats: DF_TAB },
  { type: 'release-plan', title: 'Release Plan', group: 'Planning', description: 'Build, integration testing, user acceptance testing, cutover and hypercare milestones with dates.', formats: DF_BASE },
  { type: 'raid', title: 'RAID Log', group: 'Planning', description: 'Risks, assumptions, issues and dependencies with probability, impact, mitigation and owner.', formats: DF_TAB },
  { type: 'raci', title: 'RACI Matrix', group: 'Planning', description: 'Who is responsible, accountable, consulted and informed for each area of work.', formats: DF_TAB },
  { type: 'test-strategy', title: 'Test Strategy', group: 'Testing', description: 'How the solution will be tested: levels, types, environments, data, automation and exit criteria.', formats: DF_BASE },
  { type: 'test-plan', title: 'Test Plan and Test Cases', group: 'Testing', description: 'Every test case with its steps, data, expected result, priority and automation status.', formats: DF_TAB },
  { type: 'rtm', title: 'Requirements Traceability Matrix', group: 'Testing', description: 'Each requirement traced to its stories, tests and latest test result.', formats: DF_TAB },
  { type: 'uat-plan', title: 'User Acceptance Test Plan', group: 'Testing', description: 'User acceptance scripts for business testers with sign-off columns.', formats: DF_TAB },
  { type: 'runbook', title: 'Operations Runbook', group: 'Release', description: 'How to run, monitor and recover the solution day to day.', formats: DF_BASE },
  { type: 'cutover-rollback', title: 'Cutover and Rollback Plan', group: 'Release', description: 'The ordered steps to go live and the steps to back out if go-live fails.', formats: DF_BASE },
  { type: 'release-notes', title: 'Release Notes', group: 'Release', description: 'What is new and changed in this release, known limitations and open items.', formats: DF_BASE },
  { type: 'training-change', title: 'Training and Change Plan', group: 'Release', description: 'Who is affected by the change, what they need to learn and how they will be supported.', formats: DF_BASE },
  { type: 'dor-dod', title: 'Definition of Ready and Done', group: 'Scrum', description: 'The checklists a story must pass before the sprint and before it is called done.', formats: DF_BASE },
  { type: 'ceremonies', title: 'Scrum Events', group: 'Scrum', description: 'Agendas and timings for planning, the Daily Scrum, refinement, review and retrospective, scaled to the sprint length.', formats: DF_BASE },
  { type: 'status-report', title: 'Status Report', group: 'Scrum', description: 'Live project status: stages, counts, blocking questions, risks, test progress and next steps.', formats: DF_BASE },
  { type: 'stakeholder-update', title: 'Stakeholder Update', group: 'Scrum', description: 'A short, non-technical update for sponsors and business stakeholders.', formats: DF_BASE },
];

/** A block in a fixture body: like DFT.DocBlock without the id (the mock assigns builder-style ids). */
export type DFBlock = DistributiveOmit<DFT.DocBlock, 'id'> & { key?: string };
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export interface DFSection { id: string; heading: string; carried: DFT.SectionData['carried']; changeNote: string; reqs: string[]; body: DFBlock[]; questions?: string[] }

/** Harborview technical specification: 13 sections drafted against "Technical specification template.docx". */
export const DF_HV_SECTIONS: DFSection[] = [
  { id: 'SEC-01', heading: 'Purpose and Scope', carried: 'carried', changeNote: 'No change from the prior generation: the scope is still one full file per group per business day.', reqs: ['REQ-001'], body: [
    { t: 'p', text: 'This specification describes how the Harborview intake service receives a full eligibility file from each participating employer group every business day, validates every record, loads the valid records into the Ledgerline enrollment platform and tells each group what happened to its file.', refs: ['REQ-001'] },
    { t: 'p', text: 'In scope are file receipt, validation, loading, acknowledgement, the held-file workflow and the daily intake summary. Changes to the member portal and to premium billing are out of scope and are not described here.', refs: ['REQ-001', 'REQ-019'] },
    { t: 'list', items: [{ text: 'Integration developers building the intake service.' }, { text: 'The Ledgerline platform team, who own the enrollment API.' }, { text: 'Enrollment Operations, who work held files.' }, { text: 'The test team, who verify each section against its requirements.' }] },
  ] },
  { id: 'SEC-02', heading: 'System Context', carried: 'changed', changeNote: 'The prior generation loaded files straight into Ledgerline; the intake service now sits between the gateway and the platform.', reqs: ['REQ-001', 'REQ-014'], body: [
    { t: 'p', text: 'Files arrive on the secure file transfer gateway, are picked up by the Harborview intake service and are loaded through the Ledgerline enrollment API. Acknowledgements go back to each group through the same gateway, and the held-file notice goes to Enrollment Operations by email.', refs: ['REQ-001', 'REQ-014', 'REQ-017'] },
    { t: 'mermaid', code: 'flowchart LR\n  G["Employer group"] -->|"HVEF file"| SFTG["Secure file transfer gateway"]\n  SFTG --> HIS["Harborview intake service"]\n  HIS -->|"valid records"| LL["Ledgerline enrollment platform"]\n  HIS -->|"acknowledgement"| SFTG\n  HIS -->|"held-file email"| EO["Enrollment Operations"]\n  HIS --> RPT["Daily intake summary"]', refs: ['REQ-001', 'REQ-010', 'REQ-014'] },
    { t: 'table', columns: ['System', 'Role in this solution', 'Owner'], rows: [
      { cells: ['Secure file transfer gateway', 'Receives inbound files and returns acknowledgements', 'Platform Engineering'], refs: ['REQ-001'] },
      { cells: ['Harborview intake service', 'Registers, validates, transforms and loads files; builds acknowledgements', 'Integration team'], refs: ['REQ-004'] },
      { cells: ['Ledgerline enrollment platform', 'System of record for members and coverage', 'Ledgerline platform team'], refs: ['REQ-010'] },
      { cells: ['Operations mailbox', 'Receives held-file notices', 'Enrollment Operations'], refs: ['REQ-017'] },
    ] },
  ] },
  { id: 'SEC-03', heading: 'Inbound File Interface', carried: 'changed', changeNote: 'The receipt window now closes at 11:00 PM Eastern instead of midnight.', reqs: ['REQ-001', 'REQ-002', 'REQ-003', 'REQ-025'], questions: ['Q-03'], body: [
    { t: 'p', text: 'Each participating group sends one full file per business day. A full file replaces the group\'s eligibility as of the file date; it is not a list of changes.', refs: ['REQ-001'] },
    { t: 'table', columns: ['Attribute', 'Value'], rows: [
      { cells: ['Protocol', 'SFTP through the secure file transfer gateway'], refs: ['REQ-001'] },
      { cells: ['Format', 'Fixed-width text, one record per line, HVEF layout version 3'], refs: ['REQ-004'] },
      { cells: ['File name', 'HVEF_<groupId>_<YYYYMMDD>.txt; any other name is rejected'], refs: ['REQ-003'] },
      { cells: ['Receipt window', '6:00 PM to 11:00 PM Eastern'], refs: ['REQ-002'] },
      { cells: ['Late files', 'Processed in the next business day\'s cycle'], refs: ['REQ-002'] },
      { cells: ['Volume', 'Up to 250,000 records per file'], refs: ['REQ-021'] },
    ] },
    { t: 'p', text: 'A second file for the same group and file date is rejected, and the acknowledgement tells the group why. The source does not state this rule; it is a working assumption until the Integration Architect answers Q-03.', refs: ['REQ-025'], assumption: true },
  ] },
  { id: 'SEC-04', heading: 'File Layout and Data Elements', carried: 'carried', changeNote: 'No change from the prior generation: layout version 3 is reused field for field.', reqs: ['REQ-004', 'REQ-006', 'REQ-007', 'REQ-009'], body: [
    { t: 'p', text: 'Every record carries the six fields below in fixed positions. The full layout, including filler and trailer fields, is in the Data Dictionary.', refs: ['REQ-004'] },
    { t: 'table', columns: ['Field', 'Positions', 'Type', 'Required', 'Rule'], rows: [
      { cells: ['Subscriber identifier', '1 to 12', 'Alphanumeric', 'Yes', 'A record without it is rejected'], refs: ['REQ-004', 'REQ-005'] },
      { cells: ['Member last name', '13 to 47', 'Text', 'Yes', 'Trimmed; upper-cased on load'], refs: ['REQ-004'] },
      { cells: ['Date of birth', '48 to 55', 'Date, CCYYMMDD', 'Yes', 'Must be a real calendar date'], refs: ['REQ-004', 'REQ-006'] },
      { cells: ['Plan code', '56 to 63', 'Alphanumeric', 'Yes', 'Active in the Ledgerline plan table'], refs: ['REQ-009'] },
      { cells: ['Coverage start date', '64 to 71', 'Date, CCYYMMDD', 'Yes', 'Must be a real calendar date'], refs: ['REQ-006'] },
      { cells: ['Coverage end date', '72 to 79', 'Date, CCYYMMDD', 'No', 'Not earlier than the coverage start date'], refs: ['REQ-007'] },
    ] },
  ] },
  { id: 'SEC-05', heading: 'Validation Rules', carried: 'changed', changeNote: 'Adds the 5 percent hold threshold, which the prior generation did not have.', reqs: ['REQ-005', 'REQ-006', 'REQ-007', 'REQ-008', 'REQ-009'], body: [
    { t: 'p', text: 'Validation runs record by record in the order below. A record that fails any rule is rejected with the reason code of the first rule it fails.', refs: ['REQ-005'] },
    { t: 'list', ordered: true, items: [
      { text: 'The subscriber identifier is present (reason code R01).', refs: ['REQ-005'] },
      { text: 'Every date uses the format CCYYMMDD and is a real calendar date (R02).', refs: ['REQ-006'] },
      { text: 'The coverage end date, when present, is not earlier than the coverage start date (R03).', refs: ['REQ-007'] },
      { text: 'The plan code is active in the Ledgerline plan table on the coverage start date (R04).', refs: ['REQ-009'] },
    ] },
    { key: 'threshold', t: 'p', text: 'Validation runs on the whole file before anything is loaded. A file in which more than 5 percent of records fail is held for review, Ledgerline is left untouched and Enrollment Operations is told by email.', refs: ['REQ-008', 'REQ-017'] },
  ] },
  { id: 'SEC-06', heading: 'Transformation and Mapping', carried: 'changed', changeNote: 'Plan codes are now checked on the coverage start date rather than on the file date.', reqs: ['REQ-004', 'REQ-006', 'REQ-009'], body: [
    { t: 'p', text: 'Each valid record is mapped field by field to the Ledgerline member and coverage objects. Names are trimmed and upper-cased, and dates are converted from CCYYMMDD to ISO 8601. The full mapping is in the Source-to-Target Mapping.', refs: ['REQ-004', 'REQ-006'] },
    { t: 'table', columns: ['Source field', 'Ledgerline field', 'Transformation'], rows: [
      { cells: ['Subscriber identifier', 'member.subscriberId', 'Copied as is'], refs: ['REQ-004'] },
      { cells: ['Member last name', 'member.lastName', 'Trimmed and upper-cased'], refs: ['REQ-004'] },
      { cells: ['Date of birth', 'member.birthDate', 'CCYYMMDD to ISO 8601'], refs: ['REQ-006'] },
      { cells: ['Plan code', 'coverage.planId', 'Looked up in the plan table on the coverage start date'], refs: ['REQ-009'] },
      { cells: ['Coverage start and end dates', 'coverage.start, coverage.end', 'CCYYMMDD to ISO 8601; an empty end date stays open'], refs: ['REQ-006', 'REQ-007'] },
    ] },
  ] },
  { id: 'SEC-07', heading: 'Load Processing', carried: 'carried', changeNote: 'No change from the prior generation.', reqs: ['REQ-010', 'REQ-011', 'REQ-012', 'REQ-013'], questions: ['Q-04'], body: [
    { t: 'p', text: 'Valid records are loaded into the Ledgerline enrollment platform on the night the file is received, through the enrollment API in batches of 1,000 records.', refs: ['REQ-010'] },
    { t: 'list', items: [
      { text: 'A coverage change for an existing member replaces the prior coverage segment.', refs: ['REQ-011'] },
      { text: 'A terminated member keeps their coverage history for seven years.', refs: ['REQ-012'] },
      { text: 'A load that stops part way is restarted from the first batch not yet committed.', refs: ['REQ-010'], assumption: true },
    ] },
    { t: 'p', text: 'The load finishes within 90 minutes for a file of 250,000 records. The source says only that the load should be fast; the 90-minute target is a working assumption until Q-04 is answered.', refs: ['REQ-013', 'REQ-021'], assumption: true },
  ] },
  { id: 'SEC-08', heading: 'Error Handling and Rejects', carried: 'changed', changeNote: 'Rejected records now carry a reason code and the field that failed.', reqs: ['REQ-005', 'REQ-015'], questions: ['Q-05'], body: [
    { t: 'p', text: 'A record that fails validation is rejected on its own and the rest of the file carries on, unless the file crosses the hold threshold in section 5.', refs: ['REQ-005', 'REQ-008'] },
    { t: 'table', columns: ['Reason code', 'Meaning', 'Field reported'], rows: [
      { cells: ['R01', 'The subscriber identifier is missing', 'Subscriber identifier'], refs: ['REQ-005'] },
      { cells: ['R02', 'A date is not in CCYYMMDD format or is not a real date', 'The date field that failed'], refs: ['REQ-006'] },
      { cells: ['R03', 'The coverage end date is earlier than the start date', 'Coverage end date'], refs: ['REQ-007'] },
      { cells: ['R04', 'The plan code is not active on the coverage start date', 'Plan code'], refs: ['REQ-009'] },
      { cells: ['F01', 'The file name does not match the pattern (the whole file is rejected)', 'File name'], refs: ['REQ-003'] },
    ] },
    { t: 'p', text: 'The error report lists every rejected record with its reason code and the field that failed, and is attached to the acknowledgement for the group.', refs: ['REQ-005', 'REQ-015'] },
  ] },
  { id: 'SEC-09', heading: 'Acknowledgements', carried: 'new', changeNote: 'New section: the template had nothing on acknowledgements.', reqs: ['REQ-014', 'REQ-015', 'REQ-016'], questions: ['Q-01'], body: [
    { t: 'p', text: 'An acknowledgement file goes back to the group within 1 business day of receipt. It lists the accepted, rejected and held record counts and, for each rejected record, the reason code and the field that failed.', refs: ['REQ-014', 'REQ-015'] },
    { t: 'p', text: 'Groups on the expedited schedule receive the acknowledgement within 4 hours of receipt.', refs: ['REQ-016'] },
  ] },
  { id: 'SEC-10', heading: 'Exception Workflow and Notifications', carried: 'new', changeNote: 'New section: the held-file workflow did not exist in the prior generation.', reqs: ['REQ-017', 'REQ-018'], body: [
    { t: 'list', ordered: true, items: [
      { text: 'When a file is held, Enrollment Operations is told by email with the group, file name and failure rate.', refs: ['REQ-017'] },
      { text: 'The duty analyst reviews the held file in the held-file queue.', refs: ['REQ-018'] },
      { text: 'The analyst releases or rejects the file within 2 business days.', refs: ['REQ-018'] },
      { text: 'A released file is validated again and loaded in the next cycle.', refs: ['REQ-018'] },
    ] },
    { t: 'p', text: 'A held file still unresolved after 2 business days is escalated to the Enrollment Operations Lead and rejected at the end of the third business day. The source does not say what happens after 2 business days.', refs: ['REQ-018'], assumption: true },
  ] },
  { id: 'SEC-11', heading: 'Reporting', carried: 'changed', changeNote: 'The summary moves from 8:00 AM to 7:00 AM Eastern and now shows held files.', reqs: ['REQ-019', 'REQ-020'], body: [
    { key: 'summary', t: 'p', text: 'The daily intake summary shows, for each group, the files received, records loaded, records rejected and records held. It is available to Member Services by 7:00 AM Eastern.', refs: ['REQ-019'] },
    { t: 'table', columns: ['Column', 'What it shows'], rows: [
      { cells: ['Group', 'The employer group identifier and name'], refs: ['REQ-019'] },
      { cells: ['Files received', 'Files received in the last cycle, including late files'], refs: ['REQ-019'] },
      { cells: ['Records loaded', 'Records loaded into Ledgerline'], refs: ['REQ-019', 'REQ-020'] },
      { cells: ['Records rejected', 'Records rejected, with a link to the error report'], refs: ['REQ-019'] },
      { cells: ['Records held', 'Records in held files awaiting a decision'], refs: ['REQ-019'] },
    ] },
  ] },
  { id: 'SEC-12', heading: 'Security, Privacy and Retention', carried: 'changed', changeNote: 'Raw files are now encrypted at rest and readable only by the integration support role.', reqs: ['REQ-022', 'REQ-023', 'REQ-024'], questions: ['Q-02'], body: [
    { t: 'list', items: [
      { text: 'Every eligibility file is encrypted at rest.', refs: ['REQ-022'] },
      { text: 'Only the integration support role can open raw eligibility files.', refs: ['REQ-023'] },
      { text: 'Subscriber identifiers and dates of birth never appear in application logs.', refs: ['REQ-023'] },
    ] },
    { t: 'p', text: 'Each raw inbound file is kept for 90 days so it can be reprocessed, then deleted. Nothing in the source states a period; 90 days is a working assumption until Enrollment Operations answers Q-02.', refs: ['REQ-024'], assumption: true },
  ] },
  { id: 'SEC-13', heading: 'Operations, Scheduling and Monitoring', carried: 'new', changeNote: 'New section: the template had no operations section.', reqs: ['REQ-002', 'REQ-019'], body: [
    { t: 'table', columns: ['Job', 'Schedule', 'Alert when'], rows: [
      { cells: ['Receipt watcher', 'Continuous, 6:00 PM to 11:00 PM Eastern', 'No file from an expected group by 11:00 PM'], refs: ['REQ-002'] },
      { cells: ['Validate and load', 'After each file is registered', 'A load fails or runs past 90 minutes'], refs: ['REQ-010', 'REQ-013'] },
      { cells: ['Acknowledgement builder', 'After each load', 'An acknowledgement is not sent within its deadline'], refs: ['REQ-014'] },
      { cells: ['Daily intake summary', '6:30 AM Eastern', 'The report is not published by 7:00 AM'], refs: ['REQ-019'] },
      { cells: ['Held-file ageing', 'Hourly', 'A held file is older than 2 business days'], refs: ['REQ-018'] },
    ] },
    { t: 'p', text: 'Day-to-day procedures, restart steps and contacts are in the Operations Runbook.', refs: ['REQ-019'] },
  ] },
];
/** The human-edited blocks seeded into the tech spec, and what the generator said when they were edited. */
export const DF_HV_EDITS: { section: string; key: string; by: string; minutesAgo: number; text: string; generatedWhenEdited?: string }[] = [
  { section: 'SEC-05', key: 'threshold', by: 'u-author', minutesAgo: 60 * 30,
    text: 'Validation runs on the whole file before anything is loaded, so a file that crosses the 5 percent threshold leaves Ledgerline untouched and Enrollment Operations decides what happens next.',
    generatedWhenEdited: 'Validation runs on the whole file before anything is loaded. A file in which more than 5 percent of records fail is held, and Ledgerline is left untouched.' },
  { section: 'SEC-11', key: 'summary', by: 'u-admin', minutesAgo: 60 * 6,
    text: 'The daily intake summary shows, for each group, the files received, records loaded, records rejected and records held. Member Services can open it from 7:00 AM Eastern; it is not emailed.' },
];

/** Harborview stories for the sprint plan (seeded under the stage-7 flag when no backlog exists). */
export const DF_HV_STORIES: { id: string; title: string; req: string; points?: number; work: BacklogData['workType']; deps?: string[] }[] = [
  { id: 'STO-001', title: 'Register inbound files from the transfer gateway', req: 'REQ-001', points: 5, work: 'receive' },
  { id: 'STO-002', title: 'Enforce the 6 PM to 11 PM receipt window', req: 'REQ-002', points: 3, work: 'validate', deps: ['STO-001'] },
  { id: 'STO-003', title: 'Validate the file name pattern', req: 'REQ-003', points: 3, work: 'validate', deps: ['STO-001'] },
  { id: 'STO-004', title: 'Parse the fixed-width record layout', req: 'REQ-004', points: 8, work: 'transform', deps: ['STO-001'] },
  { id: 'STO-005', title: 'Reject records without a subscriber identifier', req: 'REQ-005', points: 3, work: 'validate', deps: ['STO-004'] },
  { id: 'STO-006', title: 'Check date formats and coverage date order', req: 'REQ-006', points: 5, work: 'validate', deps: ['STO-004'] },
  { id: 'STO-007', title: 'Hold a file above the 5 percent failure threshold', req: 'REQ-008', points: 5, work: 'error-handling', deps: ['STO-005', 'STO-006'] },
  { id: 'STO-008', title: 'Look up plan codes on the coverage start date', req: 'REQ-009', points: 5, work: 'validate', deps: ['STO-004'] },
  { id: 'STO-009', title: 'Load valid records into Ledgerline', req: 'REQ-010', points: 13, work: 'load', deps: ['STO-006', 'STO-008'] },
  { id: 'STO-010', title: 'Replace the prior coverage segment on change', req: 'REQ-011', points: 8, work: 'load', deps: ['STO-009'] },
  { id: 'STO-011', title: 'Keep terminated members\' coverage history', req: 'REQ-012', points: 3, work: 'load', deps: ['STO-009'] },
  { id: 'STO-012', title: 'Build the acknowledgement file', req: 'REQ-015', points: 8, work: 'acknowledge', deps: ['STO-009'] },
  { id: 'STO-013', title: 'Send acknowledgements within 1 business day', req: 'REQ-014', points: 5, work: 'acknowledge', deps: ['STO-012'] },
  { id: 'STO-014', title: 'Send expedited acknowledgements within 4 hours', req: 'REQ-016', points: 5, work: 'acknowledge', deps: ['STO-013'] },
  { id: 'STO-015', title: 'Email Enrollment Operations when a file is held', req: 'REQ-017', points: 3, work: 'error-handling', deps: ['STO-007'] },
  { id: 'STO-016', title: 'Release or reject a held file', req: 'REQ-018', points: 13, work: 'process', deps: ['STO-015'] },
  { id: 'STO-017', title: 'Publish the daily intake summary', req: 'REQ-019', points: 13, work: 'reporting', deps: ['STO-009'] },
  { id: 'STO-018', title: 'Volume test harness for 250,000-record files', req: 'REQ-021', points: 5, work: 'infrastructure', deps: ['STO-009'] },
  { id: 'STO-019', title: 'Encrypt eligibility files at rest', req: 'REQ-022', points: 3, work: 'infrastructure' },
  { id: 'STO-020', title: 'Restrict raw files to integration support', req: 'REQ-023', points: 2, work: 'access' },
  { id: 'STO-021', title: 'Keep raw files 90 days for reprocessing', req: 'REQ-024', points: 3, work: 'config', deps: ['STO-001'] },
  { id: 'STO-022', title: 'Train Enrollment Operations on held files', req: 'REQ-018', points: 3, work: 'training', deps: ['STO-016'] },
  { id: 'STO-023', title: 'Error report for rejected records', req: 'REQ-005', points: 5, work: 'reporting', deps: ['STO-005'] },
  { id: 'STO-024', title: 'Reprocess a released file', req: 'REQ-018', points: 13, work: 'process', deps: ['STO-016'] },
  { id: 'STO-025', title: 'Operations alerts and runbook', req: 'REQ-019', points: 5, work: 'config', deps: ['STO-017'] },
  { id: 'STO-026', title: 'Reject a second file for the same group and date', req: 'REQ-025', work: 'validate', deps: ['STO-003'] },
  { id: 'STO-027', title: 'Tune the load for the nightly window', req: 'REQ-013', points: 40, work: 'load', deps: ['STO-009'] },
];

export const DF_HV_COMPONENTS: { id: string; title: string; type: ComponentData['type']; system: string; change: ComponentData['changeType']; owner: string; days: number; stories: string[]; deps?: string[] }[] = [
  { id: 'CMP-01', title: 'File receipt watcher', type: 'code', system: 'Harborview intake service', change: 'new', owner: 'Integration team', days: 4, stories: ['STO-001', 'STO-002', 'STO-003'] },
  { id: 'CMP-02', title: 'Record validator', type: 'code', system: 'Harborview intake service', change: 'new', owner: 'Integration team', days: 6, stories: ['STO-005', 'STO-006', 'STO-007', 'STO-008'], deps: ['CMP-01'] },
  { id: 'CMP-03', title: 'Ledgerline loader', type: 'interface', system: 'Ledgerline enrollment platform', change: 'changed', owner: 'Ledgerline platform team', days: 8, stories: ['STO-009', 'STO-010', 'STO-011'], deps: ['CMP-02'] },
  { id: 'CMP-04', title: 'Acknowledgement builder', type: 'code', system: 'Harborview intake service', change: 'new', owner: 'Integration team', days: 5, stories: ['STO-012', 'STO-013', 'STO-014'], deps: ['CMP-03'] },
  { id: 'CMP-05', title: 'Held-file queue procedure', type: 'business-process', system: 'Enrollment Operations', change: 'new', owner: 'Enrollment Operations Lead', days: 3, stories: ['STO-015', 'STO-016', 'STO-022'], deps: ['CMP-02'] },
  { id: 'CMP-06', title: 'Raw file access role', type: 'access', system: 'Secure file transfer gateway', change: 'changed', owner: 'Platform Engineering', days: 1, stories: ['STO-020'] },
];

export const DF_HV_RISKS: { id: string; title: string; data: DFT.RiskData; reqs: string[]; assumption?: boolean }[] = [
  { id: 'RSK-01', title: 'Expedited schedule is not defined', reqs: ['REQ-014', 'REQ-016'], data: { raidType: 'risk', description: 'The source asks for 4-hour acknowledgements for groups on the expedited schedule but never says which groups those are, so the acknowledgement builder may be built to the wrong deadline.', probability: 'high', impact: 'medium', mitigation: 'Q-01 is with the Enrollment Operations Lead; build the deadline as a per-group setting so the answer is configuration, not code.', owner: 'Enrollment Operations Lead' } },
  { id: 'RSK-02', title: 'Nightly load may not fit the window for the largest groups', reqs: ['REQ-013', 'REQ-021'], data: { raidType: 'risk', description: 'A 250,000-record file has not been loaded through the Ledgerline enrollment API before; the load could run past the start of the business day.', probability: 'medium', impact: 'high', mitigation: 'Run the volume harness (STO-018) in sprint 3 and agree a target time through Q-04.', owner: 'Integration Architect' } },
  { id: 'RSK-03', title: 'Raw files kept for 90 days', reqs: ['REQ-024'], assumption: true, data: { raidType: 'assumption', description: 'Raw inbound files are kept 90 days for reprocessing. Nothing in the source states a period.', probability: 'medium', impact: 'medium', mitigation: 'Confirm through Q-02 before cutover; the retention period is a setting.', owner: 'Enrollment Operations Lead' } },
  { id: 'RSK-04', title: 'Second file for the same group and date is rejected', reqs: ['REQ-025'], assumption: true, data: { raidType: 'assumption', description: 'A second file for the same group and file date is rejected. A corrected replacement may be normal practice for some groups.', probability: 'medium', impact: 'low', mitigation: 'Confirm through Q-03 with the Integration Architect.', owner: 'Integration Architect' } },
  { id: 'RSK-05', title: 'Nobody owns the plan table refresh', reqs: ['REQ-009'], data: { raidType: 'issue', description: 'Validation depends on the Ledgerline plan table being current, but no team has said it refreshes the table before each cycle.', probability: 'high', impact: 'medium', mitigation: 'Raise at the next steering meeting and name an owner in the RACI.', owner: 'Delivery Manager' } },
  { id: 'RSK-06', title: 'Gateway certificate renewal before integration testing', reqs: ['REQ-001'], data: { raidType: 'dependency', description: 'The secure file transfer gateway certificate expires on 2027-03-19, during system integration testing.', probability: 'low', impact: 'high', mitigation: 'Platform Engineering renews it in sprint 4; the renewal is on their change calendar.', owner: 'Platform Engineering' } },
  { id: 'RSK-07', title: 'Ledgerline test environment for integration testing', reqs: ['REQ-010'], data: { raidType: 'dependency', description: 'Integration testing needs a Ledgerline environment with production-sized plan data for two weeks.', probability: 'medium', impact: 'medium', mitigation: 'Booked with the Ledgerline platform team for the integration testing window.', owner: 'Ledgerline platform team' } },
];

/** Governance audit log for Harborview: minutes before NOW, user, action, target, detail, model fields. */
export const DF_HV_AUDIT: [number, string, string, string, string?, string?, string?, string?][] = [
  [8640, 'u-author', 'project.create', 'HEFI', 'Harborview Eligibility File Intake'],
  [8630, 'u-author', 'intake.upload', 'd-hv-brd', 'Harborview eligibility intake BRD v1.2.docx, 33 sentences, 5 personal data findings scrubbed'],
  [8628, 'u-author', 'intake.upload', 'd-hv-layout', 'HVEF file layout v3.xlsx'],
  [7200, 'u-author', 'intake.upload', 'd-hv-template', 'Technical specification template.docx'],
  [7190, 'u-author', 'stage.approve', 'intake', 'This is what I read: 4 documents'],
  [7100, 'u-author', 'stage.run', 'understand', '26 requirements drafted, 2 flagged as assumptions', 'claude-opus-5-5', 'extract@3'],
  [6800, 'u-author', 'node.edit', 'REQ-008', 'Changed data, title (rev 3)'],
  [6600, 'u-reviewer', 'stage.approve', 'understand', '26 requirements'],
  [6500, 'u-author', 'stage.run', 'quality', 'Scored 26 requirements, 6 questions raised', 'claude-opus-5-5', 'quality@2'],
  [6200, 'u-reviewer', 'question.answer', 'Q-06', 'Available to open is enough; they check it at the 7:30 AM stand-up.'],
  [5000, 'u-reviewer', 'stage.approve', 'quality', 'Accepted 3 blocking questions as assumptions'],
  [4900, 'u-author', 'stage.run', 'design', '6 components, 4 interfaces, 14 data elements', 'claude-opus-5-5', 'design@2'],
  [4300, 'u-admin', 'stage.approve', 'design', 'Design approved'],
  [4200, 'u-author', 'stage.run', 'backlog', '27 stories across 7 capabilities', 'claude-opus-5-5', 'backlog@4'],
  [3600, 'u-reviewer', 'stage.approve', 'backlog', 'Backlog approved'],
  [3500, 'u-author', 'stage.run', 'tests', '58 test cases', 'claude-opus-5-5', 'tests@2'],
  [2900, 'u-reviewer', 'stage.approve', 'tests', 'Test set approved'],
  [2880, 'u-author', 'stage.run', 'documents', '13 technical specification sections drafted against the template', 'claude-opus-5-5', 'techspec@2'],
  [2400, 'u-author', 'document.snapshot', 'tech-spec:v1', 'First draft for review'],
  [1800, 'u-author', 'document.edit', 'tech-spec:tech-spec:p:sec:SEC-05:threshold'],
  [1500, 'u-admin', 'document.snapshot', 'tech-spec:v2', 'Reviewed by Dana Whitfield'],
  [1300, 'u-author', 'stage.run', 'documents', 'Re-drafted 2 sections after the design change; 1 human edit now differs from the new text', 'claude-opus-5-5', 'techspec@2'],
  [900, 'u-author', 'plan.replan', 'HEFI', '25 of 27 stories placed in 5 sprints'],
  [600, 'u-admin', 'evals.run', 'HEFI', 'Scored 8.6 of 11 (previously 7.4).', 'claude-opus-5-5', 'extract@3, quality@2, design@2, backlog@4, tests@2, techspec@2'],
  [360, 'u-admin', 'document.edit', 'tech-spec:tech-spec:p:sec:SEC-11:summary'],
  [240, 'u-reviewer', 'document.export', 'rtm:v1', 'xlsx'],
  [180, 'u-author', 'document.export', 'tech-spec:v3', 'docx'],
  [95, 'u-viewer', 'auth.login', ''],
  [40, 'u-author', 'document.export-package', 'HEFI', '58 files'],
];

export const DF_EVAL_CASES: DFT.EvalCase[] = [
  { id: 'extract-one-business-day', stage: 'understand', name: 'Finds the one-business-day requirement', description: 'Extraction produces a requirement about processing within one business day, cited to a source sentence that says it.' },
  { id: 'cited-or-flagged', stage: 'understand', name: 'Every generated item is cited or flagged', description: 'No generated item is left without a citation, a requirement link, or an amber assumption flag.' },
  { id: 'no-duplicate-requirements', stage: 'understand', name: 'No duplicate requirement statements', description: 'No two requirements state the same obligation (token similarity 0.92 or more).' },
  { id: 'vague-raises-question', stage: 'quality', name: 'Quality gate questions a vague requirement', description: 'At least one requirement using a vague word (timely, appropriate, user-friendly ...) has a question raised against it.' },
  { id: 'questions-addressed', stage: 'quality', name: 'Open questions go to named roles with a reason', description: 'Every question names the role it is addressed to and why it matters.' },
  { id: 'stories-gwt', stage: 'backlog', name: 'Every story has given/when/then criteria', description: 'Each story has at least two acceptance criteria with non-empty given, when and then.' },
  { id: 'duration-splits', stage: 'backlog', name: 'A requirement with a duration splits into three or more stories', description: 'Every requirement with a time limit produces three or more stories with distinct work types.' },
  { id: 'one-business-day-decomposed', stage: 'backlog', name: 'The one-business-day requirement is decomposed', description: 'The one-business-day requirement produced three or more stories with distinct work types.' },
  { id: 'must-negative-test', stage: 'tests', name: 'Every must-have requirement has a negative test', description: 'Each requirement with priority must is verified by at least one negative test case.' },
  { id: 'numbers-get-boundaries', stage: 'tests', name: 'Requirements with numbers get boundary tests', description: 'A requirement that states a number, length or threshold is verified by at least one boundary case.' },
  { id: 'invest-pass-rate', stage: 'backlog', name: 'Stories pass the INVEST rules', description: 'Share of stories with no INVEST failures.' },
];
const DF_PV2 = { understand: 'extract@2', quality: 'quality@2', design: 'design@2', backlog: 'backlog@3', tests: 'tests@2', documents: 'techspec@1' };
const DF_PV3 = { understand: 'extract@3', quality: 'quality@2', design: 'design@2', backlog: 'backlog@4', tests: 'tests@2', documents: 'techspec@2' };
export const DF_EVAL_RUNS: (DFT.EvalRun & { projectId?: string })[] = [
  { id: 'eval_hv2', projectId: 'p-hefi', ranAt: ago(600), provider: 'claude', model: 'claude-opus-5-5', promptVersions: DF_PV3, total: 8.6, max: 11, previousTotal: 7.4, scores: [
    { caseId: 'extract-one-business-day', score: 1, max: 1, notes: ['REQ-014 says "within 1 business day of receipt" and cites S-24, which says it.'] },
    { caseId: 'cited-or-flagged', score: 1, max: 1, notes: ['All 26 requirements are cited or flagged; REQ-024 and REQ-025 are flagged as assumptions.'] },
    { caseId: 'no-duplicate-requirements', score: 0.8, max: 1, notes: ['REQ-020 repeats part of REQ-019 (similarity 0.81, below the duplicate line but raised by the quality gate).'] },
    { caseId: 'vague-raises-question', score: 1, max: 1, notes: ['"The load should be fast" (REQ-013) has Q-04 raised against it.'] },
    { caseId: 'questions-addressed', score: 1, max: 1, notes: ['All 6 questions name a role and give a reason.'] },
    { caseId: 'stories-gwt', score: 0.7, max: 1, notes: ['19 of 27 stories have two or more complete given/when/then criteria.', 'STO-026 and STO-027 have one criterion each.'] },
    { caseId: 'duration-splits', score: 1, max: 1, notes: ['REQ-014, REQ-016 and REQ-018 each produced three or more stories with distinct work types.'] },
    { caseId: 'one-business-day-decomposed', score: 1, max: 1, notes: ['REQ-014 produced build, send and expedited stories (acknowledge, process, config).'] },
    { caseId: 'must-negative-test', score: 0.6, max: 1, notes: ['12 of 20 must-have requirements have a negative test.', 'Missing: REQ-001, REQ-010, REQ-011, REQ-012, REQ-017, REQ-021, REQ-022, REQ-023.'] },
    { caseId: 'numbers-get-boundaries', score: 0.5, max: 1, notes: ['The 5 percent threshold (REQ-008) has boundary cases at 5.0 and 5.1 percent.', 'The 250,000-record volume (REQ-021) has no boundary case yet.'] },
    { caseId: 'invest-pass-rate', score: 0, max: 1, notes: ['STO-027 is larger than a sprint and STO-026 has no estimate, so the pass rate is 0.93, under the 0.95 line.'] },
  ] },
  { id: 'eval_hv1', projectId: 'p-hefi', ranAt: ago(60 * 24 * 5), provider: 'claude', model: 'claude-opus-5-5', promptVersions: DF_PV2, total: 7.4, max: 11, scores: [
    { caseId: 'extract-one-business-day', score: 1, max: 1, notes: ['REQ-014 cites S-24.'] },
    { caseId: 'cited-or-flagged', score: 1, max: 1, notes: ['All requirements are cited or flagged.'] },
    { caseId: 'no-duplicate-requirements', score: 0.8, max: 1, notes: ['REQ-020 repeats part of REQ-019.'] },
    { caseId: 'vague-raises-question', score: 1, max: 1, notes: ['REQ-013 has Q-04.'] },
    { caseId: 'questions-addressed', score: 1, max: 1, notes: ['All questions name a role.'] },
    { caseId: 'stories-gwt', score: 0.6, max: 1, notes: ['16 of 27 stories have two complete criteria.'] },
    { caseId: 'duration-splits', score: 0.5, max: 1, notes: ['REQ-016 produced only two stories.'] },
    { caseId: 'one-business-day-decomposed', score: 0.5, max: 1, notes: ['REQ-014 produced two stories with the same work type.'] },
    { caseId: 'must-negative-test', score: 0.5, max: 1, notes: ['10 of 20 must-have requirements have a negative test.'] },
    { caseId: 'numbers-get-boundaries', score: 0.5, max: 1, notes: ['The 5 percent threshold has boundary cases; volume does not.'] },
    { caseId: 'invest-pass-rate', score: 0, max: 1, notes: ['Pass rate 0.89.'] },
  ] },
];

/** Agent cards as server/src/pipeline/cards.ts defines them. */
export const DF_AGENT_CARDS: DFT.AgentCard[] = [
  { stage: 'intake', agentName: 'Intake reader', supportsRole: 'Business Analyst', purpose: 'Reads every uploaded file, detects its type, rebuilds the heading outline, splits it into numbered sentences and removes personal data before anything else sees it.', inputs: ['BRD or FRD (Word, PDF, Markdown, text)', 'Supporting files: requirements sheet, file layout, spec template, current-state flow, companion guide, meeting notes'], deliverables: ['Document type with confidence', 'Outline', 'Numbered, scrubbed sentences', 'Scrub report', 'Parse warnings'], promptVersion: 'rules (no model)', humanGate: 'A person confirms "this is what I read" before extraction starts.' },
  { stage: 'understand', agentName: 'Requirements analyst', supportsRole: 'Business Analyst', purpose: 'Turns the source documents into atomic requirements: one obligation each, typed, prioritised by MoSCoW, tied to a capability number and cited back to the exact sentence. Anything implied but not stated is stored as an assumption.', inputs: ['Primary document sentences', 'Requirements sheet, file layout, companion guide and meeting notes sentences'], deliverables: ['Requirement set with type, priority, capability and source ids', 'Citations to source sentences', 'Assumptions flagged amber'], promptVersion: 'extract@3', humanGate: 'The requirement set is approved by a Business Analyst or Product Owner.' },
  { stage: 'quality', agentName: 'Quality gate reviewer', supportsRole: 'Senior Business Analyst and Test Lead', purpose: 'Scores every requirement for ambiguity, testability and completeness, finds conflicts and duplicates, lists what a delivery team needs that the source never says, and raises open questions to named roles.', inputs: ['Approved requirement set with source quotes'], deliverables: ['Quality scores with suggested rewrites', 'Conflict and duplicate links', 'Gap analysis', 'Open questions addressed to roles', 'Working assumptions in the RAID log'], promptVersion: 'quality@2', humanGate: 'Blocking questions are answered, or explicitly accepted as assumptions, before design starts.' },
  { stage: 'design', agentName: 'Solution designer', supportsRole: 'Solution Architect', purpose: 'Builds the capability map and the design: components of every kind (code, configuration, process, training, access), interfaces, data elements, source-to-target mappings, future-state flows, risks and the glossary.', inputs: ['Approved requirements', 'File layout', 'Current-state flow'], deliverables: ['Capability map', 'Component inventory', 'Interface list', 'Data dictionary entries', 'Source-to-target mappings', 'Future-state swim-lane flows', 'Design risks', 'Glossary'], promptVersion: 'design@2', humanGate: 'The design is approved by the Solution Architect.' },
  { stage: 'backlog', agentName: 'Backlog builder', supportsRole: 'Product Owner and Scrum Master', purpose: 'Decomposes each capability into a parent epic, epics, features, stories and subtasks. Every requirement is split into the real units of work behind it (receive, validate, transform, load, acknowledge, handle errors, monitor, configure, train). Stories get given/when/then acceptance criteria and estimates, then a rule-based INVEST check.', inputs: ['Requirements per capability', 'Design components', 'Project level names, feature meaning and estimate scale'], deliverables: ['Backlog hierarchy', 'User stories with acceptance criteria', 'Story point estimates with reasoning', 'Dependencies and component links', 'INVEST findings'], promptVersion: 'backlog@4', humanGate: 'The backlog is approved by the Product Owner.' },
  { stage: 'tests', agentName: 'Test designer', supportsRole: 'Test Lead', purpose: 'Writes positive, negative, boundary and non-functional test cases for every requirement, with concrete synthetic test data, and marks which can be automated now and which need an endpoint, a selector or a person.', inputs: ['Requirements in batches of about twelve', 'Stories derived from them'], deliverables: ['Test cases with steps and expected results', 'UAT flags', 'Automation readiness', 'Links to requirements and stories'], promptVersion: 'tests@2', humanGate: 'The test set is approved by the Test Lead.' },
  { stage: 'documents', agentName: 'Specification writer', supportsRole: 'Technical Writer and Solution Architect', purpose: 'Drafts the technical specification section by section from the uploaded template (or a built-in outline), using only the project graph, and marks each section as carried, changed or new against the prior generation. All other documents are rendered directly from the graph.', inputs: ['Spec template headings and text', 'The graph slice relevant to each section'], deliverables: ['Technical specification sections with references', 'Carried / changed / new marks', '31 rendered document views'], promptVersion: 'techspec@2', humanGate: 'Each document can be signed off by its owner.' },
  { stage: 'plan', agentName: 'Delivery planner', supportsRole: 'Delivery Manager', purpose: 'Sequences the approved backlog into sprints against the configured capacity and velocity, and produces the release plan, dependency map, RAID log, RACI, Scrum events and status views.', inputs: ['Approved backlog with estimates and dependencies', 'Sprint length, capacity and start date'], deliverables: ['Sprint plan', 'Release plan', 'Dependency map', 'RAID', 'RACI', 'Scrum events', 'Status report'], promptVersion: 'rules (no model)', humanGate: 'No gate: the plan is a view the Delivery Manager adjusts.' },
  { stage: 'jira', agentName: 'Jira publisher', supportsRole: 'Scrum Master', purpose: 'Exports the backlog and tests to Jira as CSV or Excel, or pushes them through the Jira API after a dry run, keeping one Jira issue per graph item and allowing a rollback.', inputs: ['Approved backlog and tests', 'Jira mapping and credentials'], deliverables: ['CSV and Excel import files', 'Dry-run plan', 'Pushed issues with links', 'Rollback'], promptVersion: 'rules (no model)', humanGate: 'A person confirms the dry run before anything is written to Jira.' },
  { stage: 'automation', agentName: 'Automation scaffolder', supportsRole: 'Test Automation Engineer', purpose: 'Generates a runnable test project from the approved test cases, honestly marking scripts that still need an endpoint, a selector or a sample file.', inputs: ['Approved test cases', 'Data dictionary'], deliverables: ['Downloadable automation project', 'Completeness manifest'], promptVersion: 'templates (no model)', humanGate: 'No gate.' },
  { stage: 'progress', agentName: 'Readiness tracker', supportsRole: 'Test Manager', purpose: 'Ingests test results, matches them to test cases and requirements, and gives a go or no-go readiness verdict against the exit criteria with the evidence behind it.', inputs: ['JUnit, Playwright and Cucumber reports', 'Manual results', 'Exit criteria'], deliverables: ['Progress dashboard', 'Readiness verdict with reasons', 'Flaky and blocked test lists'], promptVersion: 'rules (no model)', humanGate: 'No gate: the verdict informs the go-live decision.' },
];
export const dfAgo = ago;

import type * as DFT from "@shared/types.ts";

// ---------------------------------------------------------------------------------------------
// Harborview stages 4 to 6 (design, backlog, test cases). Opt-in so the default tour still shows
// Harborview waiting at the quality gate: set localStorage['forge.mock.hv'] to 'design', 'backlog' or
// 'tests' and that stage is awaiting approval with every earlier stage approved. All invented.
import type {
  InterfaceData as HvdInterfaceData, DataElementData as HvdDataElementData, MappingData as HvdMappingData,
  FlowData as HvdFlowData, FlowStep as HvdFlowStep, RiskData as HvdRiskData, TermData as HvdTermData, InvestCheck as HvdInvestCheck,
} from '@shared/types.ts';

export const HVD_FLAG = 'forge.mock.hv';
export type HvdThrough = 'design' | 'backlog' | 'tests';

interface HvdStory {
  id: string; fea: string; title: string; asA: string; iWant: string; soThat: string | null;
  ac: [string, string, string][]; pts?: number; why?: string; work: NonNullable<BacklogData['workType']>;
  deps?: string[]; cmp?: string; reqs: string[]; subs: string[]; ready?: boolean;
  stale?: string; heuristic?: boolean;
}
interface HvdTest {
  id: string; title: string; type: TestData['type']; layer: TestData['layer']; reqs: string[]; story?: string;
  pri: TestData['priority']; auto?: TestData['automation']; pre: string[]; steps: [string, string][]; data: string; expected: string;
  uat?: boolean; last?: 'passed' | 'failed'; stale?: string; heuristic?: boolean;
}

const HVD_SUBCAPS = [
  { number: '2.1', parent: '2', title: 'Record layout checks', description: 'Required fields, identifiers and date formats on every record.', reqs: ['REQ-004', 'REQ-005', 'REQ-006'] },
  { number: '2.2', parent: '2', title: 'Business rule checks', description: 'Coverage dates, the hold threshold and active plan codes.', reqs: ['REQ-007', 'REQ-008', 'REQ-009'] },
  { number: '4.1', parent: '4', title: 'Standard acknowledgement', description: 'Acknowledgement within one business day with counts and reasons.', reqs: ['REQ-014', 'REQ-015'] },
  { number: '4.2', parent: '4', title: 'Expedited acknowledgement', description: 'Four-hour acknowledgement for groups on the expedited schedule.', reqs: ['REQ-016'] },
];

const HVD_COMPONENTS: { id: string; title: string; d: ComponentData; reqs: string[]; deps: string[]; assumption?: boolean; stale?: string }[] = [
  { id: 'CMP-01', title: 'Group folders on the secure file transfer gateway', d: { type: 'infrastructure', system: 'Secure file transfer gateway', changeType: 'changed', effortDays: 2, sequence: 1, owner: 'Integration Support', description: 'One inbound folder per employer group with the agreed permissions and the 6:00 PM to 11:00 PM window.' }, reqs: ['REQ-001', 'REQ-002'], deps: [] },
  { id: 'CMP-02', title: 'File registration and naming check', d: { type: 'code', system: 'Harborview intake service', changeType: 'new', effortDays: 3, sequence: 2, owner: 'Intake team', description: 'Registers each arriving file with its group, file date and arrival time, and rejects names that do not match the pattern.' }, reqs: ['REQ-002', 'REQ-003', 'REQ-025'], deps: ['CMP-01'] },
  { id: 'CMP-03', title: 'Record validator', d: { type: 'code', system: 'Harborview intake service', changeType: 'new', effortDays: 8, sequence: 3, owner: 'Intake team', description: 'Applies the layout and business rules to every record, writes rejects with reason codes and holds the file above the 5 percent threshold.' }, reqs: ['REQ-004', 'REQ-005', 'REQ-006', 'REQ-007', 'REQ-008'], deps: ['CMP-02'] },
  { id: 'CMP-04', title: 'Active plan lookup', d: { type: 'configuration', system: 'Ledgerline enrollment platform', changeType: 'reused', effortDays: 1, sequence: 3, owner: 'Ledgerline team', description: 'Reuses the plan table lookup that premium billing already calls; configured to check activity on the coverage start date.' }, reqs: ['REQ-009'], deps: [], stale: 'REQ-009 was reworded at the quality gate: a plan must be active on the coverage start date, not the file date.' },
  { id: 'CMP-05', title: 'Coverage segment loader', d: { type: 'stored-procedure', system: 'Ledgerline enrollment platform', changeType: 'changed', effortDays: 6, sequence: 4, owner: 'Ledgerline team', description: 'Applies adds, changes and terminations to the member store the same night, replacing the prior segment on a change.' }, reqs: ['REQ-010', 'REQ-011', 'REQ-012'], deps: ['CMP-03', 'CMP-04'] },
  { id: 'CMP-06', title: 'Acknowledgement builder', d: { type: 'code', system: 'Harborview intake service', changeType: 'new', effortDays: 5, sequence: 5, owner: 'Intake team', description: 'Builds and sends the acknowledgement with accepted, rejected and held counts and a reason code and field for each reject.' }, reqs: ['REQ-014', 'REQ-015', 'REQ-016'], deps: ['CMP-03'] },
  { id: 'CMP-07', title: 'Held file work queue and analyst procedure', d: { type: 'business-process', system: 'Enrollment Operations', changeType: 'new', effortDays: 3, sequence: 5, owner: 'Enrollment Operations Lead', description: 'A queue item for every held file, the email to Enrollment Operations, and the release-or-reject procedure within 2 business days.' }, reqs: ['REQ-017', 'REQ-018'], deps: ['CMP-03'] },
  { id: 'CMP-08', title: 'Daily intake summary report', d: { type: 'report', system: 'Ledgerline enrollment platform', changeType: 'changed', effortDays: 3, sequence: 6, owner: 'Ledgerline team', description: 'Adds per-group files received, records loaded and records rejected to the existing 7:00 AM report.' }, reqs: ['REQ-019', 'REQ-020'], deps: ['CMP-05'] },
  { id: 'CMP-09', title: 'Encryption at rest and raw file access', d: { type: 'access', system: 'Secure file transfer gateway', changeType: 'changed', effortDays: 2, sequence: 2, owner: 'Information Security', description: 'Encrypts the inbound folders and restricts raw file access to the integration support role.' }, reqs: ['REQ-022', 'REQ-023'], deps: ['CMP-01'] },
  { id: 'CMP-10', title: 'Legacy nightly eligibility import job', d: { type: 'infrastructure', system: 'Ledgerline enrollment platform', changeType: 'retired', effortDays: 1, sequence: 7, owner: 'Ledgerline team', description: 'The current import job is switched off once the new loader has run in parallel for one full cycle. The source does not mention it.' }, reqs: [], deps: ['CMP-05'], assumption: true },
];

const HVD_INTERFACES: { id: string; title: string; d: HvdInterfaceData; reqs: string[]; assumption?: boolean }[] = [
  { id: 'IF-01', title: 'Inbound eligibility file', reqs: ['REQ-001', 'REQ-002', 'REQ-003', 'REQ-021', 'REQ-022'], d: { direction: 'inbound', source: 'Employer group', target: 'Harborview intake service', protocol: 'SFTP through the secure file transfer gateway', format: 'Fixed-width text, HVEF layout v3', frequency: 'Daily, 6:00 PM to 11:00 PM Eastern', volume: 'Up to 250,000 records per file', errorHandling: 'A bad file name rejects the whole file; failed records go to the error report; above 5 percent failed, the file is held for review.', security: 'Encrypted at rest; raw files readable only by the integration support role.', fileNamePattern: 'HVEF_<groupId>_<YYYYMMDD>.txt' } },
  { id: 'IF-02', title: 'Outbound acknowledgement file', reqs: ['REQ-014', 'REQ-015', 'REQ-016'], assumption: true, d: { direction: 'outbound', source: 'Harborview intake service', target: 'Employer group', protocol: 'SFTP through the secure file transfer gateway', format: 'Fixed-width text, acknowledgement layout [to be confirmed]', frequency: 'One per received file, within 1 business day (4 hours for expedited groups)', errorHandling: 'A failed delivery is retried and Enrollment Operations is alerted [to be confirmed].', security: 'Same folder permissions as the inbound file.', fileNamePattern: 'HVAK_<groupId>_<YYYYMMDD>.txt [to be confirmed]' } },
];

type HvdDe = [string, string, string, number, number, number, boolean, boolean, string?, string[]?, string?];
// name, record, type, start, end, length, required, pii, format, allowed values, rule
const HVD_DATA: HvdDe[] = [
  ['Record type', 'Header (HDR)', 'alpha', 1, 3, 3, true, false, undefined, ['HDR']],
  ['Group identifier', 'Header (HDR)', 'alphanumeric', 4, 13, 10, true, false, undefined, undefined, 'Must match the group in the file name.'],
  ['File date', 'Header (HDR)', 'date', 14, 21, 8, true, false, 'CCYYMMDD', undefined, 'Must match the date in the file name.'],
  ['File type', 'Header (HDR)', 'alpha', 22, 22, 1, true, false, undefined, ['F']],
  ['Record type', 'Member detail (DTL)', 'alpha', 1, 3, 3, true, false, undefined, ['DTL']],
  ['Subscriber identifier', 'Member detail (DTL)', 'alphanumeric', 4, 15, 12, true, true, undefined, undefined, 'Reject the record when blank.'],
  ['Member suffix', 'Member detail (DTL)', 'numeric', 16, 17, 2, true, false, '00 to 09'],
  ['Member last name', 'Member detail (DTL)', 'text', 18, 52, 35, true, true],
  ['Member first name', 'Member detail (DTL)', 'text', 53, 77, 25, false, true],
  ['Date of birth', 'Member detail (DTL)', 'date', 78, 85, 8, true, true, 'CCYYMMDD'],
  ['Gender', 'Member detail (DTL)', 'alpha', 86, 86, 1, false, false, undefined, ['M', 'F', 'U']],
  ['Relationship code', 'Member detail (DTL)', 'numeric', 87, 88, 2, true, false, undefined, ['18', '01', '19']],
  ['Coverage start date', 'Member detail (DTL)', 'date', 89, 96, 8, true, false, 'CCYYMMDD'],
  ['Coverage end date', 'Member detail (DTL)', 'date', 97, 104, 8, false, false, 'CCYYMMDD', undefined, 'Not earlier than the coverage start date.'],
  ['Plan code', 'Member detail (DTL)', 'alphanumeric', 105, 112, 8, true, false, undefined, undefined, 'Active in the Ledgerline plan table on the coverage start date.'],
  ['Maintenance type', 'Member detail (DTL)', 'numeric', 113, 115, 3, true, false, undefined, ['021', '001', '024']],
  ['Address line 1', 'Member detail (DTL)', 'text', 116, 170, 55, false, true],
  ['Postal code', 'Member detail (DTL)', 'alphanumeric', 171, 180, 10, false, true],
  ['Record type', 'Trailer (TRL)', 'alpha', 1, 3, 3, true, false, undefined, ['TRL']],
  ['Record count', 'Trailer (TRL)', 'numeric', 4, 12, 9, true, false, undefined, undefined, 'Equals the number of DTL records.'],
];
const HVD_DATA_REQ: Record<string, string[]> = { 'Subscriber identifier': ['REQ-004', 'REQ-005'], 'Member last name': ['REQ-004'], 'Date of birth': ['REQ-004', 'REQ-006'], 'Coverage start date': ['REQ-004', 'REQ-006', 'REQ-007'], 'Coverage end date': ['REQ-006', 'REQ-007'], 'Plan code': ['REQ-004', 'REQ-009'], 'File date': ['REQ-003', 'REQ-006'], 'Group identifier': ['REQ-003'], 'Record count': ['REQ-021'] };

const HVD_MAPPINGS: { id: string; d: HvdMappingData; reqs: string[]; assumption?: boolean }[] = [
  { id: 'MAP-001', reqs: ['REQ-004', 'REQ-005'], d: { sourceSystem: 'Legacy group file v2', sourceField: 'SUB_ID', targetSystem: 'Ledgerline member store', targetField: 'subscriber_id', transformation: 'Copy as text keeping leading zeros; widened from 9 to 12 characters.', changeFromCurrent: 'changed' } },
  { id: 'MAP-002', reqs: ['REQ-004'], d: { sourceSystem: 'Legacy group file v2', sourceField: 'LAST_NM', targetSystem: 'Ledgerline member store', targetField: 'last_name', transformation: 'Copy and trim trailing spaces.', changeFromCurrent: 'unchanged' } },
  { id: 'MAP-003', reqs: ['REQ-004'], d: { sourceSystem: 'Legacy group file v2', sourceField: 'FIRST_NM', targetSystem: 'Ledgerline member store', targetField: 'first_name', transformation: 'Copy and trim trailing spaces.', changeFromCurrent: 'unchanged' } },
  { id: 'MAP-004', reqs: ['REQ-006'], assumption: true, d: { sourceSystem: 'Legacy group file v2', sourceField: 'DOB', targetSystem: 'Ledgerline member store', targetField: 'birth_date', transformation: 'Convert MMDDYY to CCYYMMDD; two-digit years 00 to 29 become 20xx [to be confirmed].', changeFromCurrent: 'changed' } },
  { id: 'MAP-005', reqs: ['REQ-006', 'REQ-011'], d: { sourceSystem: 'Legacy group file v2', sourceField: 'EFF_DT', targetSystem: 'Ledgerline member store', targetField: 'coverage_start', transformation: 'Convert MMDDYY to CCYYMMDD.', changeFromCurrent: 'changed' } },
  { id: 'MAP-006', reqs: ['REQ-006', 'REQ-007'], d: { sourceSystem: 'Legacy group file v2', sourceField: 'TERM_DT', targetSystem: 'Ledgerline member store', targetField: 'coverage_end', transformation: 'Convert MMDDYY to CCYYMMDD; blank stays empty.', changeFromCurrent: 'changed' } },
  { id: 'MAP-007', reqs: ['REQ-009'], d: { sourceSystem: 'Legacy group file v2', sourceField: 'PLAN', targetSystem: 'Ledgerline member store', targetField: 'plan_code', transformation: 'Look up the 4-character legacy plan in the plan crosswalk to get the 8-character plan code.', rule: 'Reject the record when the crosswalk has no match.', changeFromCurrent: 'changed' } },
  { id: 'MAP-008', reqs: ['REQ-004'], d: { sourceSystem: 'Legacy group file v2', sourceField: '(none)', targetSystem: 'Ledgerline member store', targetField: 'member_suffix', transformation: 'New in layout v3: copy from the file.', defaultValue: '00', changeFromCurrent: 'new' } },
  { id: 'MAP-009', reqs: ['REQ-011'], d: { sourceSystem: 'Legacy group file v2', sourceField: '(none)', targetSystem: 'Ledgerline member store', targetField: 'maintenance_type', transformation: 'New in layout v3: 021 add, 001 change, 024 termination.', changeFromCurrent: 'new' } },
  { id: 'MAP-010', reqs: ['REQ-004'], d: { sourceSystem: 'Legacy group file v2', sourceField: 'REL_CD', targetSystem: 'Ledgerline member store', targetField: 'relationship_code', transformation: 'Copy as it is.', changeFromCurrent: 'unchanged' } },
  { id: 'MAP-011', reqs: [], d: { sourceSystem: 'Legacy group file v2', sourceField: 'PHONE', targetSystem: 'Ledgerline member store', targetField: '(none)', transformation: 'Not carried forward; phone numbers are kept in the member portal.', changeFromCurrent: 'dropped' }, assumption: true },
  { id: 'MAP-012', reqs: [], d: { sourceSystem: 'Legacy group file v2', sourceField: 'SEX', targetSystem: 'Ledgerline member store', targetField: 'gender', transformation: 'Copy as it is; blank becomes U.', defaultValue: 'U', changeFromCurrent: 'unchanged' }, assumption: true },
];

const hvdStep = (id: string, lane: string, laneType: HvdFlowStep['laneType'], label: string, kind: HvdFlowStep['kind'], change: HvdFlowStep['change'], next: [string, string?][] = []): HvdFlowStep =>
  ({ id, lane, laneType, label, kind, change, next: next.map(([to, l]) => (l ? { to, label: l } : { to })) });
const HVD_FLOWS: { id: string; title: string; reqs: string[]; d: HvdFlowData }[] = [
  { id: 'FLW-01', title: 'Eligibility file intake (future state)', reqs: ['REQ-001', 'REQ-003', 'REQ-008', 'REQ-010', 'REQ-014'], d: { state: 'future', description: 'From the group sending its daily file to the group receiving its acknowledgement.', steps: [
    hvdStep('s1', 'Employer group', 'people', 'Send the daily eligibility file', 'start', 'unchanged', [['s2']]),
    hvdStep('s2', 'Secure file transfer gateway', 'system', 'Receive the file into the group folder', 'step', 'changed', [['s3']]),
    hvdStep('s3', 'Harborview intake service', 'system', 'Is the file name valid?', 'decision', 'new', [['s4', 'Yes'], ['e1', 'No']]),
    hvdStep('s4', 'Harborview intake service', 'system', 'Validate every record', 'step', 'new', [['s5']]),
    hvdStep('s5', 'Harborview intake service', 'system', 'More than 5 percent failed?', 'decision', 'new', [['s6', 'No'], ['e2', 'Yes']]),
    hvdStep('s6', 'Ledgerline enrollment platform', 'system', 'Load valid records the same night', 'step', 'changed', [['s7']]),
    hvdStep('s7', 'Harborview intake service', 'system', 'Build the acknowledgement', 'step', 'new', [['s8']]),
    hvdStep('s8', 'Employer group', 'people', 'Receive the acknowledgement', 'end', 'changed'),
    hvdStep('e1', 'Harborview intake service', 'system', 'Reject the file and notify the group', 'error', 'new'),
    hvdStep('e2', 'Harborview intake service', 'system', 'Hold the file for review', 'error', 'new'),
  ] } },
  { id: 'FLW-02', title: 'Held file review (future state)', reqs: ['REQ-008', 'REQ-017', 'REQ-018'], d: { state: 'future', description: 'What happens after a file is held: notification, review and the release-or-reject decision within 2 business days.', steps: [
    hvdStep('h1', 'Harborview intake service', 'system', 'File is held', 'start', 'new', [['h2']]),
    hvdStep('h2', 'Harborview intake service', 'system', 'Email Enrollment Operations', 'step', 'new', [['h3']]),
    hvdStep('h3', 'Held file work queue', 'process', 'Open a queue item with the error summary', 'step', 'new', [['h4']]),
    hvdStep('h4', 'Enrollment Operations', 'people', 'Review the errors with the group', 'step', 'changed', [['h5']]),
    hvdStep('h5', 'Enrollment Operations', 'people', 'Release or reject?', 'decision', 'new', [['h6', 'Release'], ['h7', 'Reject']]),
    hvdStep('h6', 'Harborview intake service', 'system', 'Load the valid records', 'end', 'unchanged'),
    hvdStep('h7', 'Held file work queue', 'process', 'Close the item and send the reject acknowledgement', 'end', 'new'),
  ] } },
];

const HVD_RISKS: { id: string; title: string; d: HvdRiskData; reqs: string[]; assumption?: boolean }[] = [
  { id: 'RSK-01', title: 'The expedited schedule is not defined', reqs: ['REQ-016'], d: { raidType: 'risk', probability: 'high', impact: 'high', owner: 'Enrollment Operations Lead', description: 'Nobody has said which groups get a 4-hour acknowledgement, so the expedited path cannot be built or tested.', mitigation: 'Get the list of expedited groups (Q-01) before sprint 2 starts; build the standard path first.' } },
  { id: 'RSK-02', title: 'Month-end files may exceed the overnight window', reqs: ['REQ-010', 'REQ-021'], d: { raidType: 'risk', probability: 'medium', impact: 'high', owner: 'Integration Architect', description: 'Several large groups send 250,000-record files on the last business day of the month.', mitigation: 'Load-test three 250,000-record files in parallel in sprint 3 and agree a fallback order.' } },
  { id: 'RSK-03', title: 'The legacy plan crosswalk is incomplete', reqs: ['REQ-009'], d: { raidType: 'issue', probability: 'medium', impact: 'medium', owner: 'Ledgerline Product Owner', description: 'Eleven legacy plan codes have no 8-character equivalent in the crosswalk.', mitigation: 'Ledgerline team to complete the crosswalk before the first parallel run.' } },
  { id: 'RSK-04', title: 'Replacement files are assumed to be rejected', reqs: ['REQ-025'], assumption: true, d: { raidType: 'assumption', probability: 'medium', impact: 'medium', owner: 'Integration Architect', description: 'The design rejects a second file for the same group and date; a corrected replacement may be normal practice.', mitigation: 'Confirm the rule with the Integration Architect (Q-03); the check is one switch in the registration step.' } },
];

const HVD_TERMS: { id: string; term: string; d: HvdTermData; reqs: string[]; assumption?: boolean }[] = [
  { id: 'TRM-01', term: 'Eligibility file', reqs: ['REQ-001'], d: { definition: 'The full daily list of covered members an employer group sends to Harborview.', aliases: ['HVEF file', 'group file'] } },
  { id: 'TRM-02', term: 'Coverage segment', reqs: ['REQ-011'], d: { definition: 'One continuous period of coverage for a member under one plan, with a start date and an optional end date.' } },
  { id: 'TRM-03', term: 'Held file', reqs: ['REQ-008', 'REQ-018'], d: { definition: 'A file stopped before loading because more than 5 percent of its records failed validation; it waits for a person to release or reject it.' } },
  { id: 'TRM-04', term: 'Acknowledgement file', reqs: ['REQ-014', 'REQ-015'], d: { definition: 'The file returned to a group listing accepted, rejected and held record counts and the reason for each reject.', aliases: ['ack'] } },
  { id: 'TRM-05', term: 'Expedited schedule', reqs: ['REQ-016'], assumption: true, d: { definition: 'The groups whose acknowledgement is due within 4 hours. The source uses the term without defining it.' } },
  { id: 'TRM-06', term: 'Subscriber identifier', reqs: ['REQ-004', 'REQ-005'], d: { definition: 'The identifier of the employee who holds the coverage; dependants share it and differ by member suffix.', aliases: ['subscriber ID'] } },
];

const HVD_EPICS = [
  { id: 'EPI-01', title: 'Receive and validate eligibility files', caps: ['1', '2'], description: 'Every daily file is picked up, registered, checked and either passed on, rejected or held.' },
  { id: 'EPI-02', title: 'Load eligibility into Ledgerline', caps: ['3'], description: 'Valid records reach the member store the same night with coverage history kept.' },
  { id: 'EPI-03', title: 'Acknowledge files and resolve exceptions', caps: ['4', '5'], description: 'Groups hear back on time and held files are resolved within 2 business days.' },
  { id: 'EPI-04', title: 'Report on and secure the intake', caps: ['6', '7'], description: 'Operations and Member Services see what happened overnight; raw files stay protected.' },
];
const HVD_FEATURES = [
  { id: 'FEA-01', epic: 'EPI-01', cap: '1', title: 'File receipt' },
  { id: 'FEA-02', epic: 'EPI-01', cap: '2.1', title: 'Record layout checks' },
  { id: 'FEA-03', epic: 'EPI-01', cap: '2.2', title: 'Business rule checks' },
  { id: 'FEA-04', epic: 'EPI-02', cap: '3', title: 'Coverage loading' },
  { id: 'FEA-05', epic: 'EPI-03', cap: '4.1', title: 'Standard acknowledgement' },
  { id: 'FEA-06', epic: 'EPI-03', cap: '4.2', title: 'Expedited acknowledgement' },
  { id: 'FEA-07', epic: 'EPI-03', cap: '5', title: 'Held file handling' },
  { id: 'FEA-08', epic: 'EPI-04', cap: '6', title: 'Intake reporting and security' },
];

const HVD_OPS = 'Enrollment Operations Analyst';
const HVD_HUB = 'Harborview intake service';
const HVD_STORIES: HvdStory[] = [
  { id: 'STO-001', fea: 'FEA-01', title: "Pick up each group's daily file and log its arrival", asA: HVD_HUB, iWant: "to pick up each group's file from its gateway folder and record the arrival time", soThat: 'every file starts the one-business-day clock from a recorded time', ac: [['a file lands in the folder of group 104 at 7:15 PM', 'the pickup runs', 'the file is registered with group 104, file date and arrival time 19:15 Eastern'], ['no file has arrived from group 221 by 11:00 PM', 'the receipt window closes', 'the intake summary lists group 221 as missing a file']], pts: 3, why: 'Folder polling exists on the gateway; the work is registration and the arrival log.', work: 'receive', cmp: 'CMP-01', reqs: ['REQ-001', 'REQ-014'], subs: ['Configure one inbound folder per group', 'Write the arrival log entry', 'Unit test the pickup schedule'], ready: true },
  { id: 'STO-002', fea: 'FEA-01', title: "Move late files to the next business day's cycle", asA: HVD_HUB, iWant: 'to put a file that arrives after 11:00 PM into the next business day\'s cycle', soThat: 'a late file is never half-processed in the wrong night', ac: [['a file arrives at 10:59 PM', 'the cycle is assigned', 'it joins tonight\'s cycle'], ['a file arrives at 11:01 PM on a Friday', 'the cycle is assigned', 'it joins Monday\'s cycle and the group is told in the acknowledgement']], pts: 2, why: 'A single cut-off rule with the business-day calendar.', work: 'receive', deps: ['STO-001'], cmp: 'CMP-02', reqs: ['REQ-002'], subs: ['Load the business-day calendar', 'Add the cut-off rule'] },
  { id: 'STO-003', fea: 'FEA-01', title: 'Reject files with a malformed name', asA: HVD_HUB, iWant: 'to reject a file whose name does not match HVEF_<groupId>_<YYYYMMDD>.txt', soThat: 'files from unknown senders or dates are never loaded', ac: [['a file named HVEF_104_20300115.txt', 'it is registered', 'it is accepted for validation'], ['a file named eligibility_final.txt', 'it is registered', 'it is rejected with reason FILE-NAME and Enrollment Operations is notified']], pts: 2, why: 'Pattern check in the registration step.', work: 'validate', deps: ['STO-001'], cmp: 'CMP-02', reqs: ['REQ-003'], subs: ['Implement the name pattern check', 'Add the FILE-NAME reason code'], ready: true },
  { id: 'STO-004', fea: 'FEA-01', title: 'Reject a second file for the same group and date', asA: HVD_HUB, iWant: 'to reject a second file for a group and file date already received', soThat: 'the same members are not loaded twice', ac: [['group 104 already sent its 2030-01-15 file', 'a second 2030-01-15 file arrives', 'it is rejected with reason DUPLICATE-FILE'], ['group 104 sends a 2030-01-16 file', 'it is registered', 'it is accepted']], pts: 3, why: 'Depends on the answer to Q-03; a switch keeps both behaviours possible.', work: 'validate', deps: ['STO-003'], cmp: 'CMP-02', reqs: ['REQ-025'], subs: ['Add the duplicate check', 'Make the rule switchable'] },
  { id: 'STO-005', fea: 'FEA-02', title: 'Check every record carries the five required fields', asA: HVD_HUB, iWant: 'to check each record has a subscriber identifier, last name, date of birth, coverage start date and plan code', soThat: 'incomplete records are caught before they reach Ledgerline', ac: [['a record with all five fields', 'the file is validated', 'the record passes the required-field rule'], ['a record with no plan code', 'the file is validated', 'the record is rejected with reason REQUIRED-FIELD naming Plan code']], pts: 3, why: 'Five field checks driven by the data dictionary.', work: 'validate', cmp: 'CMP-03', reqs: ['REQ-004'], subs: ['Read required flags from the data dictionary', 'Implement the required-field rule'], ready: true },
  { id: 'STO-006', fea: 'FEA-02', title: 'Reject records without a subscriber identifier', asA: HVD_OPS, iWant: 'records with no subscriber identifier rejected and listed on the error report', soThat: 'I can send the group a precise list to correct', ac: [['a record with a blank subscriber identifier', 'the file is validated', 'the record is rejected and listed on the error report with its line number'], ['a file with 3 such records', 'the error report is produced', 'it lists exactly 3 rejects for this reason']], pts: 2, why: 'Error report exists; one new reason code.', work: 'error-handling', cmp: 'CMP-03', reqs: ['REQ-005'], subs: ['Add the reason code', 'Add the rejects to the error report'] },
  { id: 'STO-007', fea: 'FEA-02', title: 'Check every date uses CCYYMMDD', asA: HVD_HUB, iWant: 'to check every date field uses CCYYMMDD', soThat: 'dates load without guessing the century', ac: [['a record with date of birth 01/15/2030', 'the file is validated', 'the record is rejected with reason DATE-FORMAT']], pts: 2, why: 'One shared date rule for four fields.', work: 'validate', cmp: 'CMP-03', reqs: ['REQ-006'], subs: ['Implement the date format rule'] },
  { id: 'STO-008', fea: 'FEA-03', title: 'Reject records whose coverage ends before it starts', asA: HVD_HUB, iWant: 'to reject a record whose coverage end date is earlier than its start date', soThat: 'impossible coverage periods never reach the member store', ac: [['start 20300101 and end 20300101', 'the file is validated', 'the record passes'], ['start 20300201 and end 20300131', 'the file is validated', 'the record is rejected with reason COVERAGE-DATES']], pts: 2, why: 'Simple comparison once dates are valid.', work: 'validate', deps: ['STO-007'], cmp: 'CMP-03', reqs: ['REQ-007'], subs: ['Implement the date order rule'] },
  { id: 'STO-009', fea: 'FEA-03', title: 'Hold the file when more than 5 percent of records fail', asA: HVD_OPS, iWant: 'a file held for review when more than 5 percent of its records fail validation', soThat: 'a badly broken file does not overwrite good coverage', ac: [['a 1,000-record file with 50 failures', 'validation ends', 'the valid records go on to loading'], ['a 1,000-record file with 51 failures', 'validation ends', 'the whole file is held and nothing is loaded']], pts: 3, why: 'Threshold check plus a held state in the registration record.', work: 'error-handling', deps: ['STO-005', 'STO-006'], cmp: 'CMP-03', reqs: ['REQ-008'], subs: ['Count failures per file', 'Add the held state', 'Unit test 5.0 and 5.1 percent'] },
  { id: 'STO-010', fea: 'FEA-03', title: 'Check the plan code with the plan table stored procedure', asA: HVD_HUB, iWant: 'to check each plan code is active in the Ledgerline plan table', soThat: 'members are only enrolled in plans that exist', ac: [['plan code GLD-200 active on the coverage start date', 'the record is validated', 'it passes'], ['plan code SLV-090 ended last year', 'the record is validated', 'it is rejected with reason PLAN-INACTIVE']], pts: 5, why: 'Reuses the billing lookup but needs a date parameter.', work: 'validate', cmp: 'CMP-04', reqs: ['REQ-009'], subs: ['Add the coverage start date parameter', 'Call the lookup from the validator'], stale: 'REQ-009 changed at the quality gate: the plan must be active on the coverage start date, not the file date.' },
  { id: 'STO-011', fea: 'FEA-04', title: 'Load valid records the night the file arrives', asA: HVD_HUB, iWant: 'to load every valid record into the Ledgerline member store the same night', soThat: 'coverage is current by the start of the next business day and the acknowledgement can be sent', ac: [['a validated file at 11:40 PM', 'the overnight load runs', 'all valid records are in the member store by 5:00 AM'], ['the member store is unavailable', 'the load starts', 'the load retries and Enrollment Operations is alerted after the third failure']], pts: 5, why: 'Changed loader; most risk is in the retry and restart.', work: 'load', deps: ['STO-009'], cmp: 'CMP-05', reqs: ['REQ-010', 'REQ-014'], subs: ['Wire the validator output to the loader', 'Add retry and alerting', 'Restart from the last committed record'] },
  { id: 'STO-012', fea: 'FEA-04', title: 'Replace the prior coverage segment on a change', asA: HVD_HUB, iWant: 'a coverage change for an existing member to replace their prior segment', soThat: 'a member never has two overlapping coverages', ac: [['member 99900000001 has GLD-200 from 20300101', 'a change to SLV-100 from 20300301 loads', 'GLD-200 ends 20300228 and SLV-100 starts 20300301'], ['a change for a member not in the store', 'the file loads', 'the record is rejected with reason MEMBER-NOT-FOUND']], pts: 8, why: 'Segment arithmetic across plans is the hardest rule in the loader.', work: 'transform', deps: ['STO-011'], cmp: 'CMP-05', reqs: ['REQ-011'], subs: ['Implement segment replacement', 'Handle back-dated changes', 'Regression test existing members'] },
  { id: 'STO-013', fea: 'FEA-04', title: "Keep terminated members' coverage history for seven years", asA: 'Member Services Manager', iWant: 'the coverage history of a terminated member kept for seven years', soThat: 'past claims questions can still be answered', ac: [['a member terminated on 20300131', 'the nightly purge runs on 20370130', 'the history is still there'], ['a member terminated on 20300131', 'the nightly purge runs on 20370201', 'the history is removed and the purge is logged']], work: 'config', cmp: 'CMP-05', reqs: ['REQ-012'], subs: ['Set the retention period', 'Log purges'] },
  { id: 'STO-014', fea: 'FEA-05', title: 'Build the acknowledgement file in the agreed layout', asA: HVD_HUB, iWant: 'to turn each file\'s validation and load results into an acknowledgement file', soThat: 'every group gets the same, readable answer', ac: [['a file with 980 accepted, 15 rejected and 5 held records', 'the acknowledgement is built', 'it carries those three counts in the header'], ['a rejected record', 'the acknowledgement is built', 'its line shows the reason code and the field that failed']], pts: 5, why: 'New layout; waits on the acknowledgement layout being confirmed.', work: 'transform', deps: ['STO-015'], cmp: 'CMP-06', reqs: ['REQ-014', 'REQ-015'], subs: ['Write the acknowledgement layout', 'Map results to the layout'] },
  { id: 'STO-015', fea: 'FEA-05', title: 'Count accepted, rejected and held records per file', asA: HVD_HUB, iWant: 'to count accepted, rejected and held records for every file as it is validated', soThat: 'the acknowledgement and the summary report agree', ac: [['a file of 1,000 records with 20 rejects', 'validation ends', 'the counts are 980 accepted, 20 rejected, 0 held'], ['a held file of 1,000 records', 'validation ends', 'the counts are 0 accepted, 60 rejected, 940 held']], pts: 3, why: 'Counters in the validator plus a results record.', work: 'validate', cmp: 'CMP-06', reqs: ['REQ-014', 'REQ-015'], subs: ['Add the results record', 'Unit test the counts'] },
  { id: 'STO-016', fea: 'FEA-05', title: 'Send the acknowledgement within one business day', asA: 'Employer group', iWant: 'my acknowledgement file within one business day of sending my eligibility file', soThat: 'I can correct rejected members before their coverage date', ac: [['a file received at 7:15 PM on Tuesday', 'processing ends', 'the acknowledgement is in the group folder by 7:15 PM on Wednesday'], ['a file received at 9:00 PM on Friday', 'processing ends', 'the acknowledgement is due by 9:00 PM on Monday']], pts: 3, why: 'Delivery uses the existing outbound folder.', work: 'acknowledge', deps: ['STO-014', 'STO-011'], cmp: 'CMP-06', reqs: ['REQ-014'], subs: ['Write to the outbound folder', 'Record the delivery time'] },
  { id: 'STO-017', fea: 'FEA-05', title: 'Alert operations before the one-day acknowledgement limit is missed', asA: HVD_OPS, iWant: 'to see the receipt-to-acknowledgement time of every file and be alerted when one is at risk', soThat: 'no group waits longer than one business day', ac: [['a file received at 7:15 PM on Tuesday and acknowledged at 2:00 AM', 'the dashboard refreshes', 'it shows the file as on time with 6 hours 45 minutes elapsed'], ['a file received at 7:15 PM on Tuesday with no acknowledgement by 3:15 PM on Wednesday', 'the alert check runs', 'the operations queue gets an alert naming the file and the group']], pts: 3, why: 'Uses the existing alerting tool; the work is the business-day clock.', work: 'reporting', deps: ['STO-016'], reqs: ['REQ-014'], subs: ['Add the business-day clock', 'Configure the at-risk alert'] },
  { id: 'STO-018', fea: 'FEA-06', title: 'Send expedited acknowledgements within four hours', asA: 'Employer group on the expedited schedule', iWant: 'my acknowledgement within 4 hours of receipt', soThat: 'urgent enrolments are confirmed the same evening', ac: [['an expedited group\'s file received at 6:30 PM', 'processing ends', 'the acknowledgement is in its folder by 10:30 PM'], ['a standard group\'s file received at 6:30 PM', 'processing ends', 'it follows the one-business-day rule']], pts: 13, why: 'Needs a separate fast path through validation and load; size is uncertain until Q-01 is answered.', work: 'acknowledge', deps: ['STO-016'], cmp: 'CMP-06', reqs: ['REQ-016'], subs: ['Mark expedited groups', 'Prioritise expedited files', 'Load-test the fast path'] },
  { id: 'STO-019', fea: 'FEA-07', title: 'Email Enrollment Operations when a file is held', asA: HVD_OPS, iWant: 'an email as soon as a file is held, with the group, file and failure rate', soThat: 'I can start the review the same morning', ac: [['a file is held at 11:50 PM', 'the hold is recorded', 'an email reaches the operations mailbox within 15 minutes'], ['the mail service is down', 'the hold is recorded', 'the notification is retried and shown on the intake summary']], pts: 2, why: 'Existing mail service; template only.', work: 'process', deps: ['STO-009'], cmp: 'CMP-07', reqs: ['REQ-017'], subs: ['Write the email template', 'Send on hold'] },
  { id: 'STO-020', fea: 'FEA-07', title: 'Work held files from a queue within two business days', asA: HVD_OPS, iWant: 'each held file as a queue item showing its age, errors and a release or reject choice', soThat: null, ac: [['a file held on Monday night', 'I open the queue on Tuesday', 'it shows the file, its errors and an age of 1 business day'], ['a held file I release', 'I choose Release', 'its valid records load in the next cycle']], pts: 5, why: 'New queue in the operations tool.', work: 'process', deps: ['STO-019'], cmp: 'CMP-07', reqs: ['REQ-018'], subs: ['Create the queue', 'Add release and reject actions', 'Show age in business days'] },
  { id: 'STO-021', fea: 'FEA-07', title: 'Train analysts on releasing and rejecting held files', asA: 'Enrollment Operations Lead', iWant: 'every analyst trained on the held file procedure before go-live', soThat: 'held files are resolved the same way by everyone', ac: [['the procedure is written', 'the training session runs', 'every analyst on the rota has attended'], ['an analyst misses the session', 'go-live is one week away', 'a recorded session and a short check are assigned']], pts: 2, why: 'One session plus a written procedure.', work: 'training', deps: ['STO-020'], cmp: 'CMP-07', reqs: ['REQ-018'], subs: ['Write the procedure', 'Run the session'] },
  { id: 'STO-022', fea: 'FEA-08', title: 'Publish the daily intake summary by 7:00 AM', asA: 'Member Services Manager', iWant: 'the intake summary by 7:00 AM showing files received, records loaded and rejected per group', soThat: 'my team knows which members may call about missing coverage', ac: [['three groups sent files overnight', 'the summary is published at 6:45 AM', 'it lists all three with their counts'], ['the load is still running at 6:55 AM', 'the summary is published', 'it marks the group as still loading instead of leaving it out']], pts: 5, why: 'Changes an existing report; the counts come from STO-015.', work: 'reporting', deps: ['STO-015'], cmp: 'CMP-08', reqs: ['REQ-019'], subs: ['Add the per-group section', 'Schedule for 6:45 AM'] },
  { id: 'STO-023', fea: 'FEA-08', title: 'Encrypt eligibility files at rest', asA: 'Information Security Officer', iWant: 'every eligibility file encrypted where it is stored', soThat: 'a copied disk does not expose member data', ac: [['a file in the inbound folder', 'the storage is inspected', 'the file is encrypted with the managed key'], ['the key is rotated', 'a file is read by the intake service', 'it is still readable']], pts: 3, why: 'Gateway feature; configuration and evidence.', work: 'infrastructure', cmp: 'CMP-09', reqs: ['REQ-022'], subs: ['Enable folder encryption', 'Record the evidence'] },
  { id: 'STO-024', fea: 'FEA-08', title: 'Limit raw file access to integration support', asA: 'Information Security Officer', iWant: 'only the integration support role able to open raw eligibility files', soThat: 'member data in raw files is seen by as few people as possible', ac: [['a user with the integration support role', 'they open a raw file', 'it opens'], ['an operations analyst', 'they try to open a raw file', 'access is refused and logged']], pts: 2, why: 'Drafted by the built-in rules from the requirement wording.', work: 'access', cmp: 'CMP-09', reqs: ['REQ-023'], subs: ['Create the access group', 'Remove other access'], heuristic: true },
];

const HVD_TESTS: HvdTest[] = [
  { id: 'TC-0001', title: 'A daily file from a participating group is picked up and registered', type: 'positive', layer: 'file', reqs: ['REQ-001'], story: 'STO-001', pri: 'critical', pre: ['Group 104 is set up on the gateway'], steps: [['Place HVEF_104_20300115.txt in the group 104 folder at 7:15 PM', 'The file is picked up within 5 minutes'], ['Open the arrival log', 'The file is registered with group 104 and arrival time 19:15']], data: 'HVEF_104_20300115.txt with 10 synthetic members 99900000001 to 99900000010', expected: 'The file is registered with its group, date and arrival time.', uat: true, last: 'passed' },
  { id: 'TC-0002', title: 'A group with no file by 11:00 PM shows as missing', type: 'negative', layer: 'manual', reqs: ['REQ-001'], story: 'STO-001', pri: 'high', pre: ['Group 221 is set up and sends nothing'], steps: [['Wait until 11:05 PM', 'The receipt window has closed'], ['Open the intake summary', 'Group 221 is listed as missing a file']], data: 'No file for group 221 on 2030-01-15', expected: 'The missing file is visible to Enrollment Operations.', uat: true },
  { id: 'TC-0003', title: 'A file arriving at 10:59 PM joins tonight\'s cycle', type: 'boundary', layer: 'file', reqs: ['REQ-002'], story: 'STO-002', pri: 'critical', pre: ['Business-day calendar for 2030 loaded'], steps: [['Place a file at 10:59 PM on Tuesday 2030-01-15', 'It is registered'], ['Check its cycle', 'Cycle date is 2030-01-15']], data: 'HVEF_104_20300115.txt, arrival 22:59', expected: 'The file is processed in the same night\'s cycle.', last: 'passed' },
  { id: 'TC-0004', title: 'A file arriving at 11:01 PM on Friday joins Monday\'s cycle', type: 'boundary', layer: 'file', reqs: ['REQ-002'], story: 'STO-002', pri: 'critical', pre: ['Business-day calendar for 2030 loaded'], steps: [['Place a file at 11:01 PM on Friday 2030-01-18', 'It is registered'], ['Check its cycle', 'Cycle date is Monday 2030-01-21']], data: 'HVEF_104_20300118.txt, arrival 23:01', expected: 'The late file is processed in the next business day\'s cycle.', last: 'passed' },
  { id: 'TC-0005', title: 'A correctly named file is accepted for validation', type: 'positive', layer: 'file', reqs: ['REQ-003'], story: 'STO-003', pri: 'critical', pre: [], steps: [['Place HVEF_104_20300115.txt', 'The file is registered'], ['Check its state', 'State is accepted for validation']], data: 'HVEF_104_20300115.txt', expected: 'The name check passes.', last: 'passed' },
  { id: 'TC-0006', title: 'A file with a malformed name is rejected', type: 'negative', layer: 'file', reqs: ['REQ-003'], story: 'STO-003', pri: 'critical', pre: [], steps: [['Place eligibility_final.txt in the group 104 folder', 'The file is registered'], ['Check its state', 'State is rejected with reason FILE-NAME'], ['Check the operations mailbox', 'A notification names the file']], data: 'eligibility_final.txt', expected: 'The file is rejected and Enrollment Operations is told.', last: 'failed' },
  { id: 'TC-0007', title: 'A record with all five required fields passes', type: 'positive', layer: 'file', reqs: ['REQ-004'], story: 'STO-005', pri: 'critical', pre: ['Validator deployed with data dictionary v3'], steps: [['Submit a one-record file with all required fields', 'The file is validated'], ['Open the validation report', 'The record is accepted']], data: 'DTL record: subscriber 999000000011, Mcfakerson, 20300101, start 20300201, plan GLD-200', expected: 'The record passes the required-field rule.', last: 'passed' },
  { id: 'TC-0008', title: 'A record without a plan code is rejected', type: 'negative', layer: 'file', reqs: ['REQ-004'], story: 'STO-005', pri: 'critical', pre: ['Validator deployed with data dictionary v3'], steps: [['Submit a one-record file with positions 105 to 112 blank', 'The file is validated'], ['Open the reject report', 'The record shows REQUIRED-FIELD, Plan code']], data: 'DTL record with blank plan code', expected: 'The record is rejected naming the missing field.' },
  { id: 'TC-0009', title: 'A record without a subscriber identifier is listed on the error report', type: 'negative', layer: 'file', reqs: ['REQ-005'], story: 'STO-006', pri: 'critical', pre: [], steps: [['Submit a file where record 3 has blank positions 4 to 15', 'The file is validated'], ['Open the error report', 'Record 3 is listed as rejected for a missing subscriber identifier']], data: 'Three-record file, record 3 subscriber blank', expected: 'The record is rejected and listed with its line number.', last: 'passed' },
  { id: 'TC-0010', title: 'Dates in CCYYMMDD are accepted', type: 'positive', layer: 'file', reqs: ['REQ-006'], story: 'STO-007', pri: 'critical', pre: [], steps: [['Submit a record with date of birth 20300115', 'The record passes']], data: 'Date of birth 20300115', expected: 'The date format rule passes.', last: 'passed' },
  { id: 'TC-0011', title: 'A date written as 01/15/2030 is rejected', type: 'negative', layer: 'file', reqs: ['REQ-006'], story: 'STO-007', pri: 'critical', pre: [], steps: [['Submit a record with date of birth 01/15/2030', 'The record is rejected with DATE-FORMAT']], data: 'Date of birth 01/15/2030', expected: 'The record is rejected for its date format.', last: 'passed' },
  { id: 'TC-0012', title: 'Coverage ending on its start date is accepted', type: 'boundary', layer: 'file', reqs: ['REQ-007'], story: 'STO-008', pri: 'critical', pre: [], steps: [['Submit start 20300101 and end 20300101', 'The record passes']], data: 'Start 20300101, end 20300101', expected: 'Equal dates pass the date order rule.', last: 'passed' },
  { id: 'TC-0013', title: 'Coverage ending one day before it starts is rejected', type: 'boundary', layer: 'file', reqs: ['REQ-007'], story: 'STO-008', pri: 'critical', pre: [], steps: [['Submit start 20300201 and end 20300131', 'The record is rejected with COVERAGE-DATES']], data: 'Start 20300201, end 20300131', expected: 'The record is rejected for its date order.', last: 'passed' },
  { id: 'TC-0014', title: 'A file with exactly 5 percent failures is loaded', type: 'boundary', layer: 'file', reqs: ['REQ-008'], story: 'STO-009', pri: 'critical', pre: [], steps: [['Submit 1,000 records with 50 invalid', 'Validation ends'], ['Check the file state', 'The file goes on to loading']], data: '1,000 records, 50 with blank plan code', expected: 'The file is not held at exactly 5 percent.', last: 'passed' },
  { id: 'TC-0015', title: 'A file with 5.1 percent failures is held', type: 'boundary', layer: 'file', reqs: ['REQ-008'], story: 'STO-009', pri: 'critical', pre: [], steps: [['Submit 1,000 records with 51 invalid', 'Validation ends'], ['Check the file state', 'The file is held and nothing is loaded']], data: '1,000 records, 51 with blank plan code', expected: 'The whole file is held above 5 percent.', last: 'failed' },
  { id: 'TC-0016', title: 'A file with 4.9 percent failures is loaded', type: 'boundary', layer: 'file', reqs: ['REQ-008'], story: 'STO-009', pri: 'high', pre: [], steps: [['Submit 1,000 records with 49 invalid', 'The file goes on to loading']], data: '1,000 records, 49 with blank plan code', expected: 'The file is not held below 5 percent.' },
  { id: 'TC-0017', title: 'A plan active on the coverage start date passes', type: 'positive', layer: 'api', reqs: ['REQ-009'], story: 'STO-010', pri: 'medium', pre: ['Plan GLD-200 active from 20300101'], steps: [['Validate a record with plan GLD-200 starting 20300201', 'The plan check passes']], data: 'Plan GLD-200, start 20300201', expected: 'The plan code check passes.' },
  { id: 'TC-0018', title: 'A plan that ended before the coverage start date is rejected', type: 'negative', layer: 'api', reqs: ['REQ-009'], story: 'STO-010', pri: 'medium', pre: ['Plan SLV-090 ended 20291231'], steps: [['Validate a record with plan SLV-090 starting 20300201', 'The record is rejected with PLAN-INACTIVE']], data: 'Plan SLV-090, start 20300201', expected: 'The record is rejected for an inactive plan.', stale: 'REQ-009 changed: the plan must be active on the coverage start date, so the expected result needs checking.' },
  { id: 'TC-0019', title: 'Valid records are in the member store the next morning', type: 'positive', layer: 'data', reqs: ['REQ-010'], story: 'STO-011', pri: 'critical', pre: ['Member store test copy refreshed'], steps: [['Submit a 500-record file at 7:00 PM', 'It is validated'], ['Query the member store at 5:00 AM', 'All 500 members are present']], data: '500 synthetic members 99900000001 to 99900000500, plan PLAN-ZZ1', expected: 'Every valid record is loaded the same night.', uat: true },
  { id: 'TC-0020', title: 'A coverage change replaces the prior segment', type: 'positive', layer: 'data', reqs: ['REQ-011'], story: 'STO-012', pri: 'critical', pre: ['Member 99900000001 has GLD-200 from 20300101'], steps: [['Load a change to SLV-100 from 20300301', 'The load succeeds'], ['Query the member\'s segments', 'GLD-200 ends 20300228; SLV-100 starts 20300301']], data: 'Member 99900000001, Testy Mcfakerson', expected: 'There is exactly one segment per period.' },
  { id: 'TC-0021', title: 'A change for an unknown member is rejected', type: 'negative', layer: 'data', reqs: ['REQ-011'], story: 'STO-012', pri: 'high', pre: [], steps: [['Load a change for member 99999999999', 'The record is rejected with MEMBER-NOT-FOUND']], data: 'Member 99999999999 (not in the store)', expected: 'No segment is created for an unknown member.' },
  { id: 'TC-0022', title: 'A Tuesday file is acknowledged by Wednesday evening', type: 'non-functional', layer: 'manual', reqs: ['REQ-014'], story: 'STO-016', pri: 'critical', pre: ['Business-day calendar for 2030 loaded'], steps: [['Place a file at 7:15 PM on Tuesday 2030-01-15', 'Arrival is logged'], ['Check the group folder at 7:15 PM on Wednesday', 'The acknowledgement is there']], data: 'HVEF_104_20300115.txt, 200 records', expected: 'The acknowledgement arrives within one business day.', uat: true },
  { id: 'TC-0023', title: 'An at-risk acknowledgement raises an alert', type: 'negative', layer: 'manual', reqs: ['REQ-014'], story: 'STO-017', pri: 'high', pre: ['Acknowledgement delivery paused in the test environment'], steps: [['Place a file at 7:15 PM on Tuesday', 'Arrival is logged'], ['Wait until 3:15 PM on Wednesday', 'An alert names the file and group']], data: 'HVEF_221_20300115.txt', expected: 'Operations is alerted before the limit is missed.', uat: true },
  { id: 'TC-0024', title: 'A Friday 10:55 PM file is due on Monday', type: 'boundary', layer: 'manual', reqs: ['REQ-014', 'REQ-002'], story: 'STO-016', pri: 'high', pre: ['Business-day calendar for 2030 loaded'], steps: [['Place a file at 10:55 PM on Friday 2030-01-18', 'Arrival is logged'], ['Check the due time on the dashboard', 'Due 10:55 PM on Monday 2030-01-21']], data: 'HVEF_104_20300118.txt', expected: 'Weekends do not count toward the one business day.' },
  { id: 'TC-0025', title: 'The acknowledgement carries accepted, rejected and held counts', type: 'positive', layer: 'file', reqs: ['REQ-015'], story: 'STO-014', pri: 'critical', pre: [], steps: [['Process a file of 1,000 records with 20 rejects', 'Processing ends'], ['Open the acknowledgement header', 'Counts read 980, 20, 0']], data: '1,000 records, 20 with blank plan code', expected: 'The counts match the validation results.', uat: true, last: 'passed' },
  { id: 'TC-0026', title: 'Each rejected record shows its reason code and failed field', type: 'positive', layer: 'file', reqs: ['REQ-015'], story: 'STO-014', pri: 'critical', pre: [], steps: [['Process a file with one DATE-FORMAT reject', 'Processing ends'], ['Open the acknowledgement detail', 'The line shows DATE-FORMAT and Date of birth']], data: 'One record with date of birth 01/15/2030', expected: 'Every reject line names its reason and field.', last: 'passed' },
  { id: 'TC-0027', title: 'An expedited group is acknowledged within 4 hours', type: 'non-functional', layer: 'file', auto: 'needs-sample-file', reqs: ['REQ-016'], story: 'STO-018', pri: 'critical', pre: ['Group on the expedited schedule [to be confirmed]'], steps: [['Place a file for the expedited group at 6:30 PM', 'Arrival is logged'], ['Check the folder at 10:30 PM', 'The acknowledgement is there']], data: 'A sample file from an expedited group is needed', expected: 'The acknowledgement arrives within 4 hours.' },
  { id: 'TC-0028', title: 'Enrollment Operations is emailed when a file is held', type: 'positive', layer: 'api', reqs: ['REQ-017'], story: 'STO-019', pri: 'critical', pre: ['Test mailbox configured'], steps: [['Hold a file by submitting 6 percent failures', 'The file is held'], ['Check the test mailbox', 'An email names the group, file and failure rate within 15 minutes']], data: '1,000 records, 60 invalid', expected: 'The hold notification arrives.', uat: true },
  { id: 'TC-0029', title: 'A held file is released within 2 business days', type: 'positive', layer: 'manual', reqs: ['REQ-018'], story: 'STO-020', pri: 'critical', pre: ['A held file exists'], steps: [['Open the held file queue', 'The file shows with its age'], ['Choose Release', 'Valid records load in the next cycle']], data: 'Held file HVEF_104_20300115.txt', expected: 'The analyst can release a held file.', uat: true },
  { id: 'TC-0030', title: 'The queue shows each held file\'s age in business days', type: 'positive', layer: 'ui', reqs: ['REQ-018'], story: 'STO-020', pri: 'high', pre: ['Files held on Monday and Thursday'], steps: [['Open the queue on the following Tuesday', 'Ages read 1 and 3 business days']], data: 'Two held files', expected: 'Ages exclude weekends.' },
  { id: 'TC-0031', title: 'The intake summary is available by 7:00 AM', type: 'non-functional', layer: 'ui', reqs: ['REQ-019'], story: 'STO-022', pri: 'medium', pre: ['Three groups sent files overnight'], steps: [['Open the summary at 7:00 AM', 'It is published and lists the three groups']], data: 'Groups 104, 118 and 221', expected: 'Member Services can open the summary at 7:00 AM.', uat: true },
  { id: 'TC-0032', title: 'Intake summary counts match the load log', type: 'positive', layer: 'data', reqs: [], pri: 'medium', pre: [], steps: [['Compare the summary counts with the load log for 2030-01-15', 'They match for every group']], data: 'Load log for 2030-01-15', expected: 'The report and the load agree.' },
  { id: 'TC-0033', title: 'A file of 249,999 records is processed', type: 'boundary', layer: 'file', reqs: ['REQ-021'], pri: 'critical', pre: ['Performance environment'], steps: [['Submit a file of 249,999 records', 'It is validated and loaded']], data: 'Generated file, members 99900000001 upward', expected: 'The file is processed completely.', last: 'passed' },
  { id: 'TC-0034', title: 'A file of exactly 250,000 records is processed', type: 'boundary', layer: 'file', reqs: ['REQ-021'], pri: 'critical', pre: ['Performance environment'], steps: [['Submit a file of 250,000 records', 'It is validated and loaded']], data: 'Generated file of 250,000 records', expected: 'The file at the limit is processed completely.' },
  { id: 'TC-0035', title: 'A file of 250,001 records is handled as the requirements say', type: 'boundary', layer: 'file', reqs: ['REQ-021'], pri: 'high', pre: ['Performance environment'], steps: [['Submit a file of 250,001 records', 'The outcome is [to be confirmed]']], data: 'Generated file of 250,001 records', expected: 'Behaviour above the limit is [to be confirmed].' },
  { id: 'TC-0036', title: 'Eligibility files are encrypted at rest', type: 'non-functional', layer: 'manual', reqs: ['REQ-022'], story: 'STO-023', pri: 'critical', pre: ['Access to the storage console'], steps: [['Inspect a stored file on the gateway volume', 'It is encrypted with the managed key']], data: 'Any stored file', expected: 'Files are unreadable without the key.' },
  { id: 'TC-0037', title: 'An operations analyst cannot open a raw file', type: 'negative', layer: 'ui', reqs: ['REQ-023'], story: 'STO-024', pri: 'critical', pre: ['Analyst test account'], steps: [['Sign in as the analyst and open a raw file', 'Access is refused'], ['Check the access log', 'The attempt is logged']], data: 'Analyst account test-analyst-01', expected: 'Raw files are refused to everyone but integration support.' },
  { id: 'TC-0038', title: 'Integration support can open a raw file', type: 'positive', layer: 'ui', reqs: ['REQ-023'], story: 'STO-024', pri: 'high', pre: ['Integration support test account'], steps: [['Sign in as integration support and open a raw file', 'It opens']], data: 'Account test-integration-01', expected: 'The permitted role keeps access.', heuristic: true },
  { id: 'TC-0039', title: 'A second file for the same group and date is rejected', type: 'negative', layer: 'file', auto: 'needs-sample-file', reqs: ['REQ-025'], story: 'STO-004', pri: 'medium', pre: ['Group 104 already sent its 2030-01-15 file'], steps: [['Place a second HVEF_104_20300115.txt', 'It is rejected with DUPLICATE-FILE']], data: 'A replacement file sample is needed from a group', expected: 'The duplicate file is rejected.' },
  { id: 'TC-0040', title: 'Pickup continues when the gateway rotates its host key', type: 'non-functional', layer: 'manual', reqs: [], pri: 'low', pre: ['Gateway administrator available'], steps: [['Rotate the gateway host key at 6:00 PM', 'Rotation completes'], ['Place a file at 7:00 PM', 'It is picked up as usual']], data: 'HVEF_104_20300115.txt', expected: 'Key rotation does not stop file pickup.' },
];

/** Same rules as server/src/pipeline/invest.ts, so the fixture marks match what the server would store. */
function hvdInvest(s: HvdStory, deps: number): HvdInvestCheck {
  const failures: string[] = [];
  const independent = deps <= 2;
  if (!independent) failures.push(`Independent: the story depends on ${deps} other stories (at most 2 allowed).`);
  const valuable = !!s.soThat;
  if (!valuable) failures.push('Valuable: the description has no "so that" stating the benefit.');
  const estimable = !!s.pts;
  if (!estimable) failures.push('Estimable: the story has no estimate.');
  const small = estimable && s.pts! <= 8;
  if (estimable && !small) failures.push(`Small: ${s.pts} points is more than 8; split the story.`);
  const testable = s.ac.length >= 2;
  if (!testable) failures.push('Testable: fewer than two acceptance criteria.');
  const word = /stored procedure|table|endpoint|sql/i.exec(s.title)?.[0]?.toLowerCase();
  const negotiable = !word;
  if (word) failures.push(`Negotiable: the title names an implementation detail ("${word}").`);
  return { independent, negotiable, valuable, estimable, small, testable, failures };
}

/** Add the stage 4 to 6 graph to the built Harborview project and move its stages on. */
export function hvdApply(b: BuiltProject, through: HvdThrough): void {
  const order: HvdThrough[] = ['design', 'backlog', 'tests'];
  const upto = order.indexOf(through);
  const pid = b.project.id;
  const at = (min: number) => new Date(Date.parse(NOW) - min * 60000).toISOString();
  const reqNodes = new Map(b.nodes.filter((n) => n.kind === 'requirement').map((n) => [n.id, n] as const));
  let ei = 0;
  const edge = (from: string, to: string, type: GraphEdge['type']) => b.edges.push({ id: `hvd-e-${++ei}`, projectId: pid, from, to, type });
  const cites = (reqs: string[]) => [...new Map(reqs.flatMap((r) => reqNodes.get(r)?.citations ?? []).map((c) => [c.sentenceId, c] as const)).values()];
  const stageApproved = (s: HvdThrough) => order.indexOf(s) < upto;
  const put = (id: string, kind: GraphNode['kind'], title: string, data: unknown, stage: HvdThrough, reqs: string[], o: { assumption?: boolean; stale?: string; heuristic?: boolean } = {}) => {
    const assumption = !!o.assumption || !reqs.length;
    const n: GraphNode = {
      id, projectId: pid, kind, title, data, stage, runId: `run-hvd-${stage}`,
      status: o.stale ? 'stale' : stageApproved(stage) ? 'approved' : 'draft',
      origin: o.heuristic ? 'heuristic' : 'generated', confidence: o.heuristic ? 'low' : assumption ? 'low' : 'high', assumption,
      citations: assumption ? [] : cites(reqs), humanEdited: false, createdAt: at(60 * 30), updatedAt: at(60 * 2), updatedBy: 'u-author', rev: 1,
    };
    if (o.stale) n.staleReason = o.stale;
    b.nodes.push(n);
    for (const r of reqs) if (reqNodes.has(r)) edge(r, id, kind === 'risk' ? 'raises' : 'derives');
    return n;
  };

  // ---- capability map: four sub-capabilities, requirements moved onto them
  for (const c of b.nodes.filter((n) => n.kind === 'capability')) { c.stage = 'design'; c.status = 'approved'; }
  for (const sc of HVD_SUBCAPS) {
    put(`CAP-${sc.number}`, 'capability', sc.title, { number: sc.number, level: 2, description: sc.description } satisfies CapabilityData, 'design', []);
    const cap = b.nodes[b.nodes.length - 1]; cap.assumption = false; cap.confidence = 'high'; cap.citations = cites(sc.reqs);
    edge(`CAP-${sc.parent}`, `CAP-${sc.number}`, 'parent');
    for (const r of sc.reqs) {
      const rn = reqNodes.get(r); if (!rn) continue;
      (rn.data as RequirementData).capabilityRef = sc.number;
      const e = b.edges.find((x) => x.from === r && x.type === 'derives' && x.to === `CAP-${sc.parent}`);
      if (e) e.to = `CAP-${sc.number}`; else edge(r, `CAP-${sc.number}`, 'derives');
    }
  }
  for (const c of HVD_COMPONENTS) put(c.id, 'component', c.title, c.d, 'design', c.reqs, { assumption: c.assumption, stale: c.stale });
  for (const c of HVD_COMPONENTS) for (const d of c.deps) edge(c.id, d, 'depends-on');
  for (const i of HVD_INTERFACES) put(i.id, 'interface', i.title, i.d, 'design', i.reqs, { assumption: i.assumption });
  HVD_DATA.forEach(([name, record, dataType, start, end, length, required, pii, format, allowedValues, rule], i) => {
    const d: HvdDataElementData = { name, description: `${name} in the ${record.replace(/ \(.*\)$/, '').toLowerCase()} record.`, dataType, length, required, pii, position: { start, end }, record, ...(format ? { format } : {}), ...(allowedValues ? { allowedValues } : {}), ...(rule ? { rule } : {}) };
    put(`DE-${String(i + 1).padStart(3, '0')}`, 'data-element', name, d, 'design', HVD_DATA_REQ[name] ?? (record.startsWith('Member') ? ['REQ-004'] : ['REQ-003']), { assumption: name === 'Address line 1' || name === 'Postal code' });
  });
  for (const m of HVD_MAPPINGS) put(m.id, 'mapping', `${m.d.sourceField} to ${m.d.targetSystem}.${m.d.targetField}`, m.d, 'design', m.reqs, { assumption: m.assumption });
  for (const f of HVD_FLOWS) put(f.id, 'flow', f.title, f.d, 'design', f.reqs);
  for (const r of HVD_RISKS) put(r.id, 'risk', r.title, r.d, 'design', r.reqs, { assumption: r.assumption });
  for (const t of HVD_TERMS) put(t.id, 'term', t.term, t.d, 'design', t.reqs, { assumption: t.assumption });

  if (upto >= 1) {
    // ---- backlog: parent epic, 4 epics, 8 features, 24 stories, sub-tasks
    const allReqs = [...reqNodes.keys()];
    const reqsOfCaps = (caps: string[]) => allReqs.filter((r) => caps.some((c) => { const ref = (reqNodes.get(r)!.data as RequirementData).capabilityRef ?? ''; return ref === c || ref.startsWith(`${c}.`); }));
    const root = put('EPI-00', 'backlog', 'Deliver Harborview Eligibility File Intake', { level: 0, description: 'Parent epic for everything delivered from the Harborview eligibility intake BRD.', acceptance: [], labels: ['parent-epic'] } satisfies BacklogData, 'backlog', []);
    root.assumption = false; root.confidence = 'high';
    for (const e of HVD_EPICS) { put(e.id, 'backlog', e.title, { level: 1, description: e.description, acceptance: [], labels: e.caps.map((c) => `capability-${c}`) } satisfies BacklogData, 'backlog', reqsOfCaps(e.caps)); edge('EPI-00', e.id, 'parent'); }
    for (const f of HVD_FEATURES) { put(f.id, 'backlog', f.title, { level: 2, description: `Everything for capability ${f.cap}, ${f.title.toLowerCase()}.`, acceptance: [], labels: [`capability-${f.cap}`] } satisfies BacklogData, 'backlog', reqsOfCaps([f.cap === '6' ? '6' : f.cap]).concat(f.cap === '6' ? reqsOfCaps(['7']) : [])); edge(f.epic, f.id, 'parent'); }
    let sub = 0;
    for (const s of HVD_STORIES) {
      const deps = s.deps ?? [];
      const description = s.soThat ? `As a ${s.asA}, I want ${s.iWant}, so that ${s.soThat}.` : `As a ${s.asA}, I want ${s.iWant}.`;
      const data: BacklogData = {
        level: 3, description, acceptance: s.ac.map(([given, when, then]) => ({ given, when, then })), workType: s.work,
        ...(s.pts ? { estimate: { points: s.pts, reasoning: s.why ?? '' } } : {}), invest: hvdInvest(s, deps.length), labels: s.ready ? ['ready'] : [],
      };
      put(s.id, 'backlog', s.title, data, 'backlog', s.reqs, { stale: s.stale, heuristic: s.heuristic, assumption: s.reqs.every((r) => reqNodes.get(r)?.assumption) });
      edge(s.fea, s.id, 'parent');
      if (s.cmp) edge(s.id, s.cmp, 'implements');
      for (const t of s.subs) {
        const id = `SUB-${String(++sub).padStart(3, '0')}`;
        put(id, 'backlog', t, { level: 4, description: `${t} for ${s.id}.`, acceptance: [] } satisfies BacklogData, 'backlog', s.reqs);
        edge(s.id, id, 'parent');
      }
    }
    for (const s of HVD_STORIES) for (const d of s.deps ?? []) edge(s.id, d, 'depends-on');
  }

  if (upto >= 2) {
    const auto = (l: TestData['layer']): TestData['automation'] => (l === 'file' || l === 'data' ? 'complete' : l === 'api' ? 'needs-endpoint' : l === 'ui' ? 'needs-selector' : 'manual');
    for (const t of HVD_TESTS) {
      const data = { type: t.type, layer: t.layer, preconditions: t.pre, steps: t.steps.map(([action, expected]) => ({ action, expected })), testData: t.data, expected: t.expected, priority: t.pri, automation: t.auto ?? auto(t.layer), ...(t.uat ? { uat: true } : {}), ...(t.last ? { lastStatus: t.last } : {}) };
      const n = put(t.id, 'test', t.title, data, 'tests', [], { stale: t.stale, heuristic: t.heuristic });
      n.assumption = t.reqs.some((r) => reqNodes.get(r)?.assumption) || !t.reqs.length;
      n.confidence = t.heuristic ? 'low' : 'high';
      n.citations = cites(t.reqs);
      for (const r of t.reqs) edge(t.id, r, 'verifies');
      if (t.story) edge(t.id, t.story, 'tests');
    }
  }

  // ---- questions: the quality gate was approved with the blocking ones accepted as assumptions
  for (const q of b.nodes.filter((n) => n.kind === 'question') as GraphNode<QuestionData & { acceptedAsAssumption?: boolean }>[]) {
    if (q.data.blocking && !q.data.answer && q.id !== 'Q-01') q.data = { ...q.data, answer: 'Accepted as an assumption: the requirement stands as written until this is confirmed.', answeredBy: 'Marcus Oyelaran', answeredAt: at(60 * 40), acceptedAsAssumption: true };
    if (q.id === 'Q-01') q.data = { ...q.data, answer: 'Accepted as an assumption until Enrollment Operations sends the list of expedited groups.', answeredBy: 'Marcus Oyelaran', answeredAt: at(60 * 40), acceptedAsAssumption: true };
  }
  for (const s of ['intake', 'understand', 'quality'] as StageId[]) { b.stageStates[s] = 'approved'; b.approvals[s] ??= { by: 'Marcus Oyelaran', at: at(60 * 48) }; }
  order.forEach((s, i) => {
    if (i < upto) { b.stageStates[s] = 'approved'; b.approvals[s] = { by: 'Marcus Oyelaran', at: at(60 * (20 - i * 6)) }; }
    else if (i === upto) b.stageStates[s] = 'awaiting-approval';
  });
}

// ---------------------------------------------------------------------------------------------
// Jira, Automation, Test progress and Change screens. Appended block: every name starts with D_ or
// dx so it cannot collide with other screens' additions. All content is invented.
// localStorage['forge.mock.delivered'] = '1'  -> Harborview is delivered through Automation (uses hvdApply)
// localStorage['forge.mock.runs'] = '0'..'12' -> how many of the twelve recorded result runs are loaded (default 9)
// localStorage['forge.mock.jira'] = 'down' | 'unset' -> Jira unreachable, or not set up yet
export const D_FLAGS = { delivered: 'forge.mock.delivered', runs: 'forge.mock.runs', jira: 'forge.mock.jira' } as const;

/** The twelve recorded result runs of the sample history (dates are run mornings, Eastern). */
export const D_RUNS: { n: number; ranAt: string; label: string; format: 'junit' | 'playwright-json' | 'cucumber-json' | 'manual'; source: 'upload' | 'folder' | 'post' | 'manual' }[] = [
  '2026-11-26', '2026-11-27', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03',
  '2026-12-04', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11',
].map((d, i) => {
  const n = i + 1;
  const uat = n >= 10;
  return {
    n, ranAt: `${d}T${uat ? '19' : '10'}:${String(12 + i * 3).padStart(2, '0')}:00.000Z`,
    label: uat ? `UAT session ${n - 9} with Enrollment Operations` : n % 3 === 0 ? `Cucumber file scenarios on build 1.3.${n}` : `Nightly regression on build 1.3.${n}`,
    format: uat ? 'manual' : n % 3 === 0 ? 'cucumber-json' : n === 5 ? 'junit' : 'playwright-json',
    source: uat ? 'manual' : n % 2 ? 'post' : 'folder',
  };
});

/** Failure messages by test role in the recorded history. */
export const D_FAIL: Record<string, string> = {
  ack: 'No acknowledgement file was produced for HVEF_G1042_20261203.txt, received at 10:14 PM Eastern; one was due by the end of the next business day.',
  plan: 'Plan code SLV-110 was accepted although it ended on 2026-10-31, before the coverage start date 2026-11-01.',
  email: 'A held-file email was sent for HVEF_G2210_20261204.txt, which was loaded, not held.',
  report: 'The error report listed record 14 twice; it was rejected for two reasons.',
  summary: 'The intake summary counted 37 held records as loaded for group G1042.',
  flakyA: 'Timed out after 30000 ms waiting for the cut-off check; the gateway clock was 14 seconds behind.',
  flakyB: 'The load finished in 97 minutes; the limit is 90 minutes.',
  generic: 'The expected result was not observed; see the attached log.',
};
export const D_BLOCK: string[] = [
  'The Ledgerline test environment has no member with an existing coverage segment; a data refresh is requested (ENV-2214).',
  'Operations screen build 1.4 is not deployed to the test environment yet.',
  'The 250,001-record sample file has not been supplied by Enrollment Operations.',
];

/** BRD version 2 for the Ripple: sentence edits by v1 sentence index. */
export const D_V2 = {
  file: 'Harborview eligibility intake BRD v1.3.docx',
  changed: {
    8: 'Files arrive over the secure file transfer gateway between 5:00 PM and 10:00 PM Eastern.',
    16: 'If more than 3 percent of the records in a file fail validation, the whole file is held for review.',
    24: 'An acknowledgement file is returned to the employer group by 6:00 AM Eastern on the next business day.',
    31: 'Held files must be released or rejected within 1 business day.',
    37: 'The intake process must handle files of up to 400,000 records.',
  } as Record<number, string>,
  removed: [27, 35],
  added: [
    { after: 15, text: 'Records with a duplicate subscriber identifier within one file must be rejected.', kind: 'list-item' as Sentence['kind'] },
    { after: 26, text: 'The acknowledgement file must be encrypted with the employer group\'s public key.', kind: 'prose' as Sentence['kind'] },
    { after: 31, text: 'A held file that is not resolved within 1 business day must be escalated to the Enrollment Operations Lead.', kind: 'prose' as Sentence['kind'] },
  ],
};
export const dxHash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(16).padStart(8, '0'); };
