// Test support for the register lane: the synthetic register (Cedar Ridge Dental Administrators, Veterans Community
// Dental Program; every organisation, programme, system and person is invented), a workbook builder for it, seeding
// a project's register without the HTTP route, a large generated register for the 5,000 row budgets, and hostile rows.
//
// The same data builds test-docs/04-requirements-register/requirements-register.xlsx (test-docs/build-register-docs.ts),
// so the file on disk and what the tests seed are the same rows.
//
// Two ways to use it:
//   1. No server:   const fx = registerFixture(); await seedRegister(fx.ctx, fx.pid); ... fx.close();
//   2. Over HTTP:   const h = await startHarness('x', ['reqregister']);           // ../decisions/test-fixtures.ts
//                   const p = makeRegisterProject(h.ctx); await seedRegister(h.ctx, p.pid); ... h.call(...)
// seedRegister and seedLargeRegister are async (the workbook reader is).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import ExcelJS from 'exceljs';
import type { Ctx } from '../context.ts';
import { loadSecretKey } from '../auth/crypto.ts';
import { openDb } from '../db/open.ts';
import { createRepo } from '../db/repo.ts';
import {
  REGISTER_FIELDS, trimCell, type BaselineMapping, type RegisterBaselineItem, type RegisterCallout, type RegisterField, type RegisterFlow,
} from '../../../shared/reqregister.ts';
import { confirmImport, detect, parseWithMapping, stagePendingImport, writeParsed, type Actor, type Parsed, type ParsedRow } from './importer.ts';
import {
  baselineDir, bumpRev, ensureRegisterTables, flowFilesDir, insertImport, loadCallouts, loadFlows, sha256, type ImportRecord,
} from './store.ts';
import { readWorkbook } from './workbook.ts';

export const SYNTHETIC_LINE = 'Synthetic test document. Not real programme data.';
export const ORG = 'Cedar Ridge Dental Administrators';
export const PROGRAMME = 'Veterans Community Dental Program (VCDP)';
export const FIXTURE_ACTOR: Actor = { userId: 'u-fixture', role: 'author' };

// ---------------------------------------------------------------------------------------------------------------------
// The capability map (sheet "Blueprint"). strike: 'number' or 'title' strikes that cell; 'part' strikes part of the title.
// ---------------------------------------------------------------------------------------------------------------------

export interface BlueprintNode { number: string; title: string; strike?: 'number' | 'title' | 'part'; struckPart?: string; description: string }

export const BLUEPRINT: BlueprintNode[] = [
  { number: '1', title: 'Member Services', description: 'Everything a member sees, from enrollment to correspondence.' },
  { number: '1.1', title: 'Enrollment', description: 'Taking in and checking enrollment applications.' },
  { number: '1.1.1', title: 'Enrollment intake', description: 'One queue for every application.' },
  { number: '1.1.1.1', title: 'Paper application capture', description: 'Scanning and keying paper applications.' },
  { number: '1.1.2', title: 'Eligibility verification', description: 'Checking members against the state file.' },
  { number: '1.2', title: 'Member correspondence', description: 'Cards, letters and kits sent to members.' },
  { number: '1.2.1', title: 'ID card fulfilment', description: 'Card files to the card vendor.' },
  { number: '1.2.2', title: 'Welcome kit', strike: 'number', description: 'Descoped at the second blueprint review.' },
  { number: '1.3', title: 'Member portal', strike: 'title', description: 'Descoped: the portal stays on the current system.' },
  { number: '1.3.1', title: 'Portal account setup', description: 'Member accounts on the portal.' },
  { number: '1.3.2', title: 'Online claim status', description: 'Claim status for members online.' },
  { number: '2', title: 'Provider Management', description: 'Providers from credentialing to the directory.' },
  { number: '2.1', title: 'Provider enrollment', description: 'Bringing providers into the network.' },
  { number: '2.1.1', title: 'Credentialing', description: 'Licences and verifications.' },
  { number: '2.1.1.1', title: 'Primary source verification', description: 'Checks with the issuing bodies.' },
  { number: '2.1.2', title: 'Contracting', description: 'Contracts and fee schedules.' },
  { number: '2.2', title: 'Provider directory', description: 'The directory members search.' },
  { number: '2.2.1', title: 'Directory publishing', description: 'Publishing the directory each night.' },
  { number: '2.3', title: 'Referrals', description: 'Referrals from general dentists to specialists.' },
  { number: '2.3.1', title: 'Specialist referral intake', description: 'Taking in specialist referrals.' },
  { number: '2.3.2', title: 'Referral authorisation and appeals', strike: 'part', struckPart: ' and appeals', description: 'Appeals were struck at the review; authorisation stays.' },
  { number: '3', title: 'Claims and Reporting', description: 'Claims, payment and reports.' },
  { number: '3.1', title: 'Claims intake', description: 'Electronic and paper claims.' },
  { number: '3.1.1', title: 'Electronic claim receipt', description: '837D claims and acknowledgements.' },
  { number: '3.1.2', title: 'Paper claim scanning', description: 'Paper claims scanned and keyed.' },
  { number: '3.2', title: 'Payment', description: 'Payment cycles and remittance.' },
  { number: '3.2.1', title: 'Remittance advice', description: '835 files and paper remittance.' },
  { number: '3.3', title: 'Reporting', description: 'Operational and regulatory reports.' },
  { number: '3.3.1', title: 'Operational reports', description: 'Daily counts for the operations team.' },
  { number: '3.3.2', title: 'Regulatory reports', description: 'Reports the state asks for.' },
];

// ---------------------------------------------------------------------------------------------------------------------
// The Flow Inventory (sheet "Flow Inventory")
// ---------------------------------------------------------------------------------------------------------------------

export const FLOWS: { ref: string; name: string; capability: string; file: string }[] = [
  { ref: 'FL-01', name: 'Enrollment intake to eligibility', capability: '1.1', file: 'FL-01-enrollment-intake.drawio' },
  { ref: 'FL-02', name: 'Eligibility verification nightly', capability: '1.1.2', file: 'FL-02-eligibility-nightly.drawio' },
  { ref: 'FL-03', name: 'ID card fulfilment', capability: '1.2.1', file: 'FL-03-id-cards.drawio' },
  { ref: 'FL-04', name: 'Provider credentialing', capability: '2.1.1', file: 'FL-04-credentialing.drawio' },
  { ref: 'FL-05', name: 'Provider directory publish', capability: '2.2.1', file: 'FL-05-directory.drawio' },
  { ref: 'FL-06', name: 'Specialist referral', capability: '2.3.1', file: 'FL-06-referral.drawio' },
  { ref: 'FL-07', name: 'Electronic claim intake', capability: '3.1.1', file: 'FL-07-claims-intake.drawio' },
  { ref: 'FL-08', name: 'Remittance and payment', capability: '3.2.1', file: 'FL-08-remittance.vsdx' },
];
export const FLOW_LINK_BASE = 'https://files.example.test/vcdp/flows/';

// ---------------------------------------------------------------------------------------------------------------------
// The register (sheet "Register"): a title on row 1, the synthetic line on row 2, the header on row 3.
// One blank row sits after the 30th data row (it is skipped and counted).
// ---------------------------------------------------------------------------------------------------------------------

export const REGISTER_HEADER = ['Capability', 'Capability Blueprint', 'Source', 'Final Requirement', 'Solution', 'Future State Process Map', 'Technical Inventory Item', 'Feature', 'New for new system', 'Notes'];
export const REGISTER_HEADER_ROW = 3;
/** Data rows before the blank row. */
export const BLANK_AFTER = 30;

export type RegisterLine = [capability: string, blueprint: string, source: string, requirement: string, solution: string, futureMap: string, techItem: string, feature: string, newForNew: string, notes: string];

// The Future State Process Map cells name a flow by its reference or by its name, as teams do.
const F1 = 'FL-01';
const F2 = 'Eligibility verification nightly';
const F3 = 'FL-03';
const F4 = 'Provider credentialing';
const F5 = 'FL-05';
const F6 = 'Specialist referral';
const F8 = 'Remittance and payment';

/** The 62 register rows, in sheet order. Row ids R-0001 to R-0062 follow this order on a first import. */
export const REGISTER_ROWS: RegisterLine[] = [
  // 1.1 Enrollment
  ['Enrollment', '1.1.1 Enrollment intake', 'BRD 3.1', 'The system shall accept enrollment applications from the employer group portal and the paper mail room in one intake queue.', 'Dev', F1, 'Intake queue service', 'Unified enrollment intake', 'Yes', 'Assumption: the employer group portal keeps sending files in the current layout.'],
  ['Enrollment', '1.1.1 Enrollment intake', 'BRD 3.1', 'The system shall assign every enrollment application a tracking number when it is received.', 'dev', F1, 'Intake queue service', 'Unified enrollment intake', 'Yes', ''],
  ['Enrollment', '1.1.1 Enrollment intake', 'BRD 3.2', 'The system shall reject an enrollment application that has no member date of birth and tell the sender why.', 'DEV', F1, 'Intake queue service', 'Unified enrollment intake', 'Yes', ''],
  ['Enrollment', '1.1.1.1 Paper application capture', 'Workshop 2', 'The mail room shall scan paper applications on the day they arrive.', 'Business Process', '', '', '', 'No', ''],
  ['Enrollment', '1.1.1.1 Paper application capture', 'Workshop 2', 'The system shall read the scanned paper application and fill the member name, address and date of birth for a clerk to check.', ' Dev ', F1, 'Document capture engine', '', 'Yes', ''],
  ['Enrollment', '1.1.1.1 Paper application capture', 'Workshop 2', 'The system shall keep the scanned image of each paper application with the member record.', 'Dev', F1, 'Document capture engine', '', 'Yes', ''],
  ['Enrollment', '1.1.2 Eligibility verification', 'BRD 3.4', 'The system shall check each new member against the state eligibility file every night.', 'Dev', F2, '', '', 'Yes', ''],
  ['Enrollment', '1.1.2 Eligibility verification', 'BRD 3.4', 'The system shall list members who failed the nightly eligibility check for an enrollment clerk to work.', 'Dev', F2, '', '', 'Yes', ''],
  ['Enrollment', '1.1.2 Eligibility verification', 'BRD 3.5', 'The system shall store the eligibility start and end dates sent by the state.', 'config', '', 'Eligibility rules table', '', 'Yes', ''],
  ['Enrollment', '1.1.2 Eligibility verification', 'BRD 3.5', 'The system shall store the eligibility start and end dates sent by the state agency.', 'Config', '', 'Eligibility rules table', '', '', ''],
  ['Enrollment', '1.1.2 Eligibility verification', 'Policy manual', 'Eligibility clerks shall call the member when the state file and the application disagree.', 'business process', '', '', '', 'No', ''],
  ['Enrollment', '1.1.2 Eligibility verification', 'BRD 3.6', '', 'Dev', '', '', '', 'Yes', 'The system shall send the member a letter when eligibility ends, at least 30 days before the end date.'],
  // 1.2 Member correspondence (1.2.2 descoped)
  ['Member correspondence', '1.2.1 ID card fulfilment', 'BRD 4.1', 'The system shall send a new ID card file to the card vendor within one business day of enrollment.', 'Dev', F3, 'Card vendor interface', 'ID card file', 'Yes', ''],
  ['Member correspondence', '1.2.1 ID card fulfilment', 'BRD 4.1', "The system shall resend the ID card file when a member's address changes.", 'Dev', F3, 'Card vendor interface', 'ID card file', 'Yes', ''],
  ['Member correspondence', '1.2.1 ID card fulfilment', 'BRD 4.2', 'The card vendor shall return a status for each card printed.', 'Config', F3, 'Card vendor interface', 'ID card file', 'Yes', ''],
  ['Member correspondence', '1.2.2 Welcome kit', 'BRD 4.3', 'The system shall send a welcome kit to each new member household.', 'Dev', '', '', '', 'Yes', ''],
  ['Member correspondence', '1.2.1 ID card fulfilment', 'Workshop 4', 'The system shall allow a member to ask for a replacement ID card.', 'Development', F3, '', '', 'Yes', ''],
  // 1.3 Member portal (descoped as a whole)
  ['Member portal', '1.3.1 Portal account setup', 'Workshop 1', 'The member portal shall let a member create an account with an email address.', 'Dev', '', '', '', 'Yes', ''],
  // a row on a level 1 capability
  ['Member Services', '1 Member Services', 'Steering notes', 'The programme shall report member satisfaction every quarter.', 'Business  Process', '', '', '', 'No', ''],
  // 2.1 Provider enrollment
  ['Provider enrollment', '2.1.1 Credentialing', 'BRD 5.1', "The system shall track each provider's licence number, licence state and expiry date.", 'Dev', F4, 'Credentialing database', 'Provider credential tracking', 'Yes', 'Open question: do we track dental hygienist licences too?'],
  ['Provider enrollment', '2.1.1 Credentialing', 'BRD 5.1', 'The system shall warn the credentialing team 90 days before a provider licence expires.', 'Dev', F4, 'Credentialing database', 'Provider credential tracking', 'Yes', ''],
  ['Provider enrollment', '2.1.1.1 Primary source verification', 'BRD 5.2', 'The system shall record the date and the source of every primary source verification.', 'Dev', F4, 'Credentialing database', '', 'Yes', ''],
  ['Provider enrollment', '2.1.1.1 Primary source verification', 'BRD 5.2', 'The system shall store a copy of each verification letter with the provider record.', 'dev', F4, 'Credentialing database', '', 'Yes', ''],
  ['Provider enrollment', '2.1.1.1 Primary source verification', 'Workshop 5', 'Credentialing staff shall verify board certification with the issuing board.', 'Business Process', '', '', '', 'No', ''],
  ['Provider enrollment', '2.1.2 Contracting', 'BRD 5.4', 'The system shall hold the fee schedule of each provider contract.', 'Config', '', 'Fee schedule tables', '', 'Yes', ''],
  ['Provider enrollment', '2.1.2 Contracting', 'BRD 5.4', "The system shall hold each provider contract's start date and end date.", 'config', '', 'Fee schedule tables', '', 'Yes', ''],
  ['Provider enrollment', '2.1.2 Contracting', 'Workshop 5', 'Contract changes shall be approved by the network manager before they are loaded.', 'TBD', '', '', '', 'Yes', ''],
  ['Provider enrollment', '2.1.2 Contracting', 'BRD 5.5', 'The system shall load a signed provider contract.', 'Dev', '', 'Contract loader', '', 'Dev', ''],
  // 2.2 Provider directory
  ['Provider directory', '2.2.1 Directory publishing', 'BRD 6.1', 'The system shall publish the provider directory to the member website every night.', 'Dev', F5, 'Directory publisher', '', 'Yes', ''],
  ['Provider directory', '2.2.1 Directory publishing', 'BRD 6.1', "The system shall show each provider's office hours, languages and whether new patients are accepted.", 'Dev', F5, 'Directory publisher', '', 'Yes', ''],
  // (blank row here)
  ['Provider directory', '2.2.1 Directory publishing', 'BRD 6.2', 'The system shall send a remittance advice with every payment run to the billing office.', 'Dev', '', '', '', 'Yes', ''],
  ['Provider directory', '2.2.1 Directory publishing', 'BRD 6.3', 'The system shall publish the provider directory to the member website every single night.', 'Dev', F5, 'Directory publisher', '', 'Yes', ''],
  ['Provider directory', '2.2.1 Directory publishing', 'Workshop 6', 'Network staff shall review directory corrections reported by members.', 'Business Process', 'FL-99', '', '', 'No', ''],
  ['Provider directory', '2.2 Provider directory', 'BRD 6.4', "The directory search shall find providers by distance from the member's home address.", 'Dev', F5, 'Directory search', '', '', ''],
  // 2.3 Referrals (2.3.2 partly struck)
  ['Referrals', '2.3.1 Specialist referral intake', 'BRD 7.1', "The system shall accept a specialist referral from the general dentist's office.", 'Dev', F6, 'Referral service', 'Referral intake', 'Yes', ''],
  ['Referrals', '2.3.1 Specialist referral intake', 'BRD 7.1', 'The system shall check that the referred specialist is in network before the referral is saved.', 'Dev', F6, 'Referral service', 'Referral intake', 'Yes', ''],
  ['Referrals', '2.3.2 Referral authorisation', 'BRD 7.2', 'The system shall route referrals that need prior authorisation to a dental consultant.', 'Dev', F6, 'Authorisation workflow', '', 'Yes', ''],
  ['Referrals', '2.3.2 Referral authorisation', 'BRD 7.2', 'Referral decisions shall be recorded within two business days.', 'Config', '', 'Marisol Okafor', '', 'Yes', ''],
  ['Referrals', '2.3.1', 'Workshop 7', 'The system shall accept enrollment applications from the employer group portal and the paper mail room in a single intake queue.', 'Dev', '', '', '', 'Yes', ''],
  // a number that is not on the map
  ['Provider network', '2.4.1 Network adequacy', 'BRD 8.1', 'The system shall measure the distance from each member to the nearest general dentist.', 'Dev', '', 'Network analytics', '', 'Yes', ''],
  // 3.1 Claims intake: nine Dev rows on one node with no feature, item or flow (a rule 4 group of more than 8)
  ['Claims intake', '3.1.1 Electronic claim receipt', 'BRD 9.1', 'The system shall accept 837D electronic dental claims from the clearinghouse.', 'Dev', '', '', '', 'Yes', ''],
  ['Claims intake', '3.1.1 Electronic claim receipt', 'BRD 9.1', 'The system shall accept 837D electronic dental claims from providers who submit directly.', 'Dev', '', '', '', 'Yes', ''],
  ['Claims intake', '3.1.1 Electronic claim receipt', 'BRD 9.2', 'The system shall send a 999 acknowledgement for every electronic claim file received.', 'dev', '', '', '', 'Yes', ''],
  ['Claims intake', '3.1.1 Electronic claim receipt', 'BRD 9.2', 'The system shall send a 277CA acknowledgement for every electronic claim accepted.', 'Dev', '', '', '', 'Yes', ''],
  ['Claims intake', '3.1.1 Electronic claim receipt', 'BRD 9.3', 'The system shall reject an electronic claim file that fails the envelope checks and say why.', 'Dev', '', '', '', 'Yes', ''],
  ['Claims intake', '3.1.1 Electronic claim receipt', 'BRD 9.3', 'The system shall reject an electronic claim that has no rendering provider and say why.', 'Dev', '', '', '', 'Yes', ''],
  ['Claims intake', '3.1.1 Electronic claim receipt', 'BRD 9.4', 'The system shall store every electronic claim file as received for seven years.', 'Dev', '', '', '', 'Yes', ''],
  ['Claims intake', '3.1.1 Electronic claim receipt', 'BRD 9.4', 'The system shall store every electronic claim as received with its file name and receipt time.', 'Dev', '', '', '', 'Yes', ''],
  ['Claims intake', '3.1.1 Electronic claim receipt', 'BRD 9.5', 'The system shall count the electronic claims received each day by submitter.', 'Dev', '', '', '', 'Yes', ''],
  ['Claims intake', '3.1.1 Electronic claim receipt', 'BRD 9.6', '=Claim total must equal the sum of all service line amounts.', 'Config', '', 'Claims edit table', '', 'Yes', ''],
  ['Claims intake', '3.1.2 Paper claim scanning', 'BRD 9.7', 'The mail room shall scan paper claims each day.\nEach scanned claim shall show:\n- the member ID\n- the provider ID\n- the date received', 'Business Process', '', '', '', 'No', 'Assumption: scanning stays with the current mail room vendor.'],
  ['Claims intake', '3.1.2 Paper claim scanning', 'BRD 9.7', 'The system shall read scanned paper claims and key the claim lines for a clerk to check.', 'Dev', '', 'Document capture engine', '', 'Yes', ''],
  ['Claims intake', '3.1 Claims intake', 'BRD 9.8', 'Claims edits', 'Dev', '', '', '', 'Yes', 'The system shall run the claim edits in the agreed order and stop at the first edit that denies the claim line.'],
  // 3.2 Payment
  ['Payment', '3.2.1 Remittance advice', 'BRD 10.1', 'The system shall produce an 835 remittance advice for every payment cycle.', 'Dev', F8, 'Payment engine', 'Remittance file', 'Yes', ''],
  ['Payment', '3.2.1 Remittance advice', 'BRD 10.1', "The system shall send the 835 file to each provider's clearinghouse on the payment date.", 'Dev', F8, 'Payment engine', 'Remittance file', 'Yes', ''],
  ['Payment', '3.2 Payment', 'BRD 10.2', 'Finance shall approve each payment cycle before funds are released.', 'Business Process', F8, '', '', '', ''],
  ['Payment', '3.2.1 Remittance advice', 'Workshop 8', 'The system shall print a paper remittance advice for providers who ask for one.', '', '', '', '', 'Yes', 'TBC with finance: does paper remittance stay after go-live?'],
  ['Payment', '3.2.1 Remittance advice', 'BRD 10.3', 'The system shall hold payment for a provider whose licence has expired.', 'Dev for the hold, config for the release date', '', 'Payment engine', '', 'Yes', ''],
  // 3.3 Reporting
  ['Reporting', '3.3.1 Operational reports', 'BRD 11.1', 'The system shall report daily claim counts received, paid and denied.', 'Config', '', 'Report studio', '', 'Yes', ''],
  ['Reporting', '3.3.2 Regulatory reports', 'BRD 11.2', "The system shall produce the quarterly regulatory utilisation report in the state's format.", 'Dev', '', 'Report studio', '', 'Yes', ''],
  ['Operational reports', '', 'BRD 11.3', 'The system shall report member grievances by category every month.', 'Config', '', 'Report studio', '', 'Yes', ''],
  // no capability at all
  ['', '', 'Workshop 9', 'The system shall keep an audit trail of every change to a member record.', 'Dev', '', 'Audit log service', '', 'Yes', ''],
];

/** Row id of the n-th register row (1-based) on a first import. */
export const rid = (n: number): string => `R-${String(n).padStart(4, '0')}`;

// ---------------------------------------------------------------------------------------------------------------------
// Hostile rows (design 6.3 round trip). The documented non-invertible cases of unescapeWiki are left out on purpose.
// ---------------------------------------------------------------------------------------------------------------------

export interface HostileRow { name: string; requirement: string }

export function hostileRows(): HostileRow[] {
  const long = `${Array.from({ length: 6000 }, (_, i) => `word${i % 97}`).join(' ').slice(0, 29_999)}.`;
  return [
    { name: 'starts with =', requirement: '=HYPERLINK("http://bad.example.test","click")' },
    { name: 'starts with +', requirement: '+1 the claim total' },
    { name: 'starts with -', requirement: '-2 days before the cut-off the file is sent' },
    { name: 'starts with @', requirement: '@SUM(A1:A9) must not run' },
    { name: 'starts with a tab (trimming removes it, so the stored text starts with =)', requirement: '\t=1+1 after a tab' },
    { name: 'tabs inside', requirement: 'Tab\tinside the text\tstays' },
    { name: 'white space around the cell (trimmed)', requirement: '  padded text with spaces around  ' },
    { name: 'brackets and braces', requirement: 'Keep [these] {braces} and [[double]] {{curly}} as typed.' },
    { name: 'pipes', requirement: 'Columns a | b || c stay as typed' },
    { name: 'quotes', requirement: 'He said "keep it" and \'this\' and “curly” and ‘single’ quotes.' },
    { name: 'CRLF', requirement: 'First line\r\nSecond line\rThird line' },
    { name: 'emoji', requirement: 'Members like the new card 😀👍 and the ✓ mark.' },
    { name: 'wiki markup', requirement: 'h1. Not a heading\n* not a bullet\n# not a number\n- not a dash\nbq. not a quote\n{code}not code{code}\n[link|http://x.example.test]' },
    { name: 'html and script', requirement: '<b>bold</b> <script>alert("x")</script> <img src=x onerror=alert(1)>' },
    { name: 'xml entities', requirement: 'Fish &amp; chips &lt;tag&gt; &#x27; & < > stay as typed' },
    { name: 'inner spaces', requirement: 'Two  spaces   and\ttabs stay' },
    { name: 'backslashes', requirement: 'A path C:\\temp\\file and \\[ escaped bracket' },
    { name: 'thirty thousand characters', requirement: long },
  ];
}

// ---------------------------------------------------------------------------------------------------------------------
// The workbook
// ---------------------------------------------------------------------------------------------------------------------

export const FIXED_DATE = new Date('2026-12-08T15:00:00Z');

export interface WorkbookOptions {
  /** Rows appended to the register after the synthetic ones: [capability blueprint, requirement, solution]. */
  extra?: { blueprint: string; requirement: string; solution?: string }[];
  /** Leave out the synthetic rows (only `extra` is written). */
  onlyExtra?: boolean;
  /** Replace the requirement of synthetic rows: row number (1 for R-0001) to the new text. A newer copy of the register. */
  requirements?: Record<number, string>;
}

/**
 * The register work that clears the synthetic register's errors, as a newer copy would: R-0012's requirement typed
 * into Final Requirement (it sat in Notes). The other errors are cleared in Forge: the two rows under a descoped
 * capability are left out of Jira, R-0019, R-0040 and R-0062 are moved to an in-scope capability, and the three unknown
 * Solution values are set. Leaving out any other row is refused (finding 3), so tests reach a passing gate this way.
 */
export const SYNTHETIC_FIXED_COPY: WorkbookOptions = { requirements: { 12: REGISTER_ROWS[11][9] } };
/** Rows the synthetic register's errors are fixed on by a move, and an in-scope capability to move them to. */
export const SYNTHETIC_MOVES = { ids: [rid(19), rid(40), rid(62)], to: '1.1.1' };

/** The synthetic register workbook as an ExcelJS workbook (not yet written). Capability numbers are text cells. */
export function registerWorkbook(opts: WorkbookOptions = {}): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = `${ORG} (synthetic test data)`;
  wb.lastModifiedBy = wb.creator;
  wb.created = FIXED_DATE;
  wb.modified = FIXED_DATE;
  wb.title = 'VCDP requirements register (synthetic)';

  const reg = wb.addWorksheet('Register');
  reg.getCell('A1').value = `${PROGRAMME}: requirements register`;
  reg.getCell('A1').font = { bold: true, size: 14 };
  reg.getCell('A2').value = SYNTHETIC_LINE;
  reg.getCell('A2').font = { italic: true };
  const head = reg.getRow(REGISTER_HEADER_ROW);
  REGISTER_HEADER.forEach((h, i) => { head.getCell(i + 1).value = h; });
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2F5D46' } };
  let rowNo = REGISTER_HEADER_ROW + 1;
  const lines: RegisterLine[] = opts.onlyExtra ? [] : REGISTER_ROWS;
  lines.forEach((line0, i) => {
    const r = reg.getRow(rowNo++);
    const line = opts.requirements?.[i + 1] !== undefined ? line0.map((v, c) => (c === 3 ? opts.requirements![i + 1] : v)) : line0;
    line.forEach((v, c) => { if (v !== '') r.getCell(c + 1).value = v; });
    if (i + 1 === BLANK_AFTER) rowNo++;
  });
  for (const x of opts.extra ?? []) {
    const r = reg.getRow(rowNo++);
    r.getCell(1).value = 'Hostile';
    if (x.blueprint) r.getCell(2).value = x.blueprint;
    r.getCell(3).value = 'Test';
    if (x.requirement) r.getCell(4).value = x.requirement;
    if (x.solution) r.getCell(5).value = x.solution;
    r.getCell(9).value = 'Yes';
  }
  [22, 34, 14, 70, 18, 38, 28, 28, 14, 50].forEach((w, i) => { reg.getColumn(i + 1).width = w; });
  reg.views = [{ state: 'frozen', ySplit: REGISTER_HEADER_ROW }];

  const bp = wb.addWorksheet('Blueprint');
  bp.addRow(['Capability No', 'Capability', 'Description']);
  bp.getRow(1).font = { bold: true };
  for (const n of BLUEPRINT) {
    const r = bp.addRow([n.number, n.title, n.description]);
    if (n.strike === 'number') r.getCell(1).font = { strike: true };
    if (n.strike === 'title') r.getCell(2).font = { strike: true };
    if (n.strike === 'part' && n.struckPart) {
      r.getCell(2).value = { richText: [{ text: n.title.slice(0, n.title.length - n.struckPart.length) }, { text: n.struckPart, font: { strike: true } }] };
    }
  }
  bp.addRow([]);
  bp.addRow(['', SYNTHETIC_LINE]);
  [14, 38, 60].forEach((w, i) => { bp.getColumn(i + 1).width = w; });

  const fl = wb.addWorksheet('Flow Inventory');
  fl.addRow(['Flow ID', 'Flow Name', 'Capability', 'File']);
  fl.getRow(1).font = { bold: true };
  for (const f of FLOWS) {
    const r = fl.addRow([f.ref, f.name, f.capability, '']);
    r.getCell(4).value = { text: f.file, hyperlink: FLOW_LINK_BASE + f.file };
  }
  fl.addRow([]);
  fl.getCell(FLOWS.length + 3, 6).value = SYNTHETIC_LINE;
  [10, 38, 12, 36].forEach((w, i) => { fl.getColumn(i + 1).width = w; });
  return wb;
}

/** The synthetic register workbook as .xlsx bytes. */
export async function registerWorkbookBytes(opts: WorkbookOptions = {}): Promise<Buffer> {
  return Buffer.from(await registerWorkbook(opts).xlsx.writeBuffer());
}

/** A register with the hostile rows appended, each placed on capability 2.2.1 with Solution Dev. */
export async function hostileWorkbookBytes(): Promise<Buffer> {
  return registerWorkbookBytes({ extra: hostileRows().map((h) => ({ blueprint: '2.2.1 Directory publishing', requirement: h.requirement, solution: 'Dev' })) });
}

/** A generated register of n rows on the synthetic capability map, as .xlsx bytes (for the reader's time budget). */
export async function largeWorkbookBytes(n: number): Promise<Buffer> {
  return registerWorkbookBytes({ onlyExtra: true, extra: largeLines(n).map((l) => ({ blueprint: l.blueprint, requirement: l.requirement, solution: l.solution })) });
}

const SUBJECTS = ['enrollment application', 'eligibility file', 'ID card file', 'provider licence', 'fee schedule', 'directory entry', 'specialist referral', 'electronic claim', 'paper claim', 'remittance advice', 'payment cycle', 'grievance report'];
const VERBS = ['accept', 'check', 'store', 'send', 'reject', 'list', 'report', 'publish', 'hold', 'record'];
const WHEN = ['every night', 'when it is received', 'within one business day', 'before it is saved', 'each month', 'on the payment date', 'for seven years', 'for a clerk to work'];
const SOL = ['Dev', 'Config', 'Business Process', 'Dev', 'dev', '', 'Dev', 'Config'];

/** Deterministic generated rows on the in-scope leaves of the synthetic map. */
export function largeLines(n: number): { blueprint: string; requirement: string; solution: string }[] {
  const leaves = BLUEPRINT.filter((b) => b.number.split('.').length >= 2 && !b.number.startsWith('1.3') && b.number !== '1.2.2');
  return Array.from({ length: n }, (_, i) => {
    const leaf = leaves[i % leaves.length];
    return {
      blueprint: `${leaf.number} ${leaf.title}`,
      requirement: `The system shall ${VERBS[i % VERBS.length]} the ${SUBJECTS[(i * 7) % SUBJECTS.length]} ${WHEN[(i * 3) % WHEN.length]} (item ${i + 1}).`,
      solution: SOL[i % SOL.length],
    };
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Seeding
// ---------------------------------------------------------------------------------------------------------------------

export interface SeedResult { importId: string; rows: number; capabilities: number; flows: number; first: boolean }

export interface SeedOptions {
  /** The workbook to import instead of the synthetic one. */
  bytes?: Uint8Array;
  fileName?: string;
  /** Append the hostile rows to the synthetic register. */
  hostile?: boolean;
  actor?: Actor;
}

/**
 * Loads a register into a project through the importer, without the HTTP route: stage, then confirm, with the detected
 * (or saved) mapping. A second call replaces the register (design 3.5). The project must exist. Async.
 */
export async function seedRegister(ctx: Pick<Ctx, 'db' | 'dataDir'>, projectId: string, opts: SeedOptions = {}): Promise<SeedResult> {
  ensureRegisterTables(ctx.db);
  const bytes = opts.bytes ?? (opts.hostile ? await hostileWorkbookBytes() : await registerWorkbookBytes());
  const actor = opts.actor ?? FIXTURE_ACTOR;
  await stagePendingImport(ctx.db, ctx.dataDir, projectId, bytes, opts.fileName ?? 'requirements-register.xlsx', actor);
  const r = await confirmImport(ctx.db, projectId, actor);
  return { importId: r.importId, rows: r.rows, capabilities: r.capabilities, flows: r.flows, first: r.first };
}

/**
 * Seeds n generated rows straight into the store (no workbook is written or read), on the synthetic capability map and
 * flows. Row ids R-0001 to R-n. For the 5,000 row budgets of the check, the Jira file and the forms. Async.
 */
export async function seedLargeRegister(ctx: Pick<Ctx, 'db' | 'dataDir'>, projectId: string, n: number): Promise<SeedResult> {
  ensureRegisterTables(ctx.db);
  const empty = Object.fromEntries(REGISTER_FIELDS.map((f) => [f, ''])) as Record<RegisterField, string>;
  const rows: ParsedRow[] = largeLines(n).map((l, i) => {
    const t = trimCell(l.requirement);
    const cells = { ...empty, capability: 'Generated', blueprint: l.blueprint, source: 'Generated', requirement: t.text, solution: trimCell(l.solution).text, newForNew: 'Yes' };
    return { sheet: 'Register', rowNo: i + 2, ord: i + 1, hidden: false, cells, requirementRaw: l.requirement, trim: t.trim, flags: {}, capabilityNo: l.blueprint.split(' ')[0], textHash: sha256(t.text) };
  });
  const flows: RegisterFlow[] = FLOWS.map((f, i) => ({ ord: i + 1, name: f.name, ref: f.ref, link: FLOW_LINK_BASE + f.file, capability: f.capability, sheet: 'Flow Inventory', rowNo: i + 2 }));
  const parsed: Parsed = {
    mapping: { registerSheet: 'Register', capabilitySheet: 'Blueprint', flowSheet: 'Flow Inventory', headerRow: 1, columns: { capability: 1, blueprint: 2, source: 3, requirement: 4, solution: 5, newForNew: 9 }, headerTexts: {} },
    rows,
    capabilities: BLUEPRINT.map((b, i) => ({ number: b.number, title: b.title, struck: b.strike === 'number' || b.strike === 'title', partlyStruck: b.strike === 'part', sheet: 'Blueprint', rowNo: i + 2, ord: i + 1 })),
    flows, counts: { rowsRead: n, blankSkipped: 0, hidden: 0, capabilities: BLUEPRINT.length, descoped: 0, partlyStruck: 1, flows: flows.length },
    headers: [], fields: [], problems: [],
  };
  const rec: ImportRecord = {
    id: `imp-large-${n}-${randomBytes(4).toString('hex')}`, projectId, fileName: `generated-${n}.xlsx`, sha256: sha256(String(n)), bytes: 0, uploadedBy: FIXTURE_ACTOR.userId,
    uploadedByRole: FIXTURE_ACTOR.role, uploadedAt: FIXED_DATE.toISOString(), rawPath: join(ctx.dataDir, 'register', 'generated.xlsx'),
    sheets: [{ name: 'Register', rows: n + 1, columns: 10, hidden: false }], mapping: parsed.mapping, mappingConfirmed: true, status: 'pending',
  };
  ctx.db.exec('savepoint reqreg_large');
  try {
    insertImport(ctx.db, rec);
    const r = writeParsed(ctx.db, projectId, rec, parsed, FIXTURE_ACTOR);
    ctx.db.exec('release reqreg_large');
    return { importId: r.importId, rows: r.rows, capabilities: r.capabilities, flows: r.flows, first: r.first };
  } catch (e) {
    ctx.db.exec('rollback to reqreg_large'); ctx.db.exec('release reqreg_large');
    throw e;
  }
}

/** Parses the synthetic workbook with its detected mapping, without a database (reader and importer tests). */
export async function parsedSynthetic(): Promise<Parsed> {
  const wb = await readWorkbook(await registerWorkbookBytes());
  return parseWithMapping(wb, detect(wb).mapping);
}

// ---------------------------------------------------------------------------------------------------------------------
// Projects and a database without HTTP
// ---------------------------------------------------------------------------------------------------------------------

let keySeq = 0;
/** A new project for a register test, with a unique key (REG1, REG2 ...). */
export function makeRegisterProject(ctx: Pick<Ctx, 'repo'>, name = 'Register test'): { pid: string; key: string } {
  let key = '';
  do { key = `REG${++keySeq}`; } while (ctx.repo.getProject(key));
  const p = ctx.repo.createProject({ name, key }, 'u-fixture');
  return { pid: p.id, key: p.key };
}

export interface RegisterFixture { ctx: Ctx; pid: string; key: string; close(): void }

/** A fresh database in a temporary folder with one empty project and the lane's tables. No HTTP layer. */
export function registerFixture(): RegisterFixture {
  const dir = mkdtempSync(join(tmpdir(), 'forge-reqreg-'));
  const db = openDb(dir);
  const repo = createRepo(db, { secretKey: loadSecretKey(dir) });
  const noHttp = (): never => { throw new Error('registerFixture has no HTTP layer. Use startHarness(..., [\'reqregister\']) for routes.'); };
  const ctx: Ctx = {
    db, repo, dataDir: dir, rootDir: dir, port: 0,
    requireRole: noHttp, user: noHttp, fail: noHttp, project: noHttp, h: noHttp,
    emit: () => undefined, on: () => () => undefined,
  };
  ensureRegisterTables(db);
  const p = makeRegisterProject(ctx);
  return { ctx, ...p, close: () => { db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } };
}

// ---------------------------------------------------------------------------------------------------------------------
// Wave 2 test data (design 13.0 item 6): flow files with tech-dev callouts, the current-system baseline, Jira keys.
// The files test-docs/04-requirements-register/flows/*.drawio and current-system-baseline.xlsx are built from these
// (test-docs/build-register-docs.ts --wave2), so the files on disk and what the seeders write are the same data.
// ---------------------------------------------------------------------------------------------------------------------

/** Folder of the flow files in the pack, and the baseline workbook's file name. */
export const FLOW_FILES_FOLDER = 'flows';
export const BASELINE_FILE = 'current-system-baseline.xlsx';

/**
 * A shape of a flow file. `label` is the draw.io value attribute as stored (it may hold markup); `text` is what the
 * intake reader (parseDrawio) gives for it. `callout` is what the ASSUMED callout rule of design 13.1 finds: the shape's
 * text holds the marker (tech-dev, tech dev or techdev, any case) and its reference is the first white-space token after
 * the marker that holds a digit, with a trailing : ; , . or ) dropped ('' when there is none). The Flows builder's
 * reader must find exactly these.
 */
export interface FlowShape { id: string; page: string; label: string; text: string; callout: { ref: string } | null; edgeTo?: string }
export interface FlowPage { name: string; compressed: boolean }
export interface FlowFileFixture {
  fileName: string;
  /** The Flow Inventory reference this file matches by its name, or null for the file that matches no flow. */
  flowRef: string | null;
  pages: FlowPage[];
  shapes: FlowShape[];
}

const plainShape = (id: string, page: string, text: string, edgeTo?: string): FlowShape => ({ id, page, label: text, text, callout: null, edgeTo });
const callout = (id: string, page: string, label: string, text: string, ref: string): FlowShape => ({ id, page, label, text, callout: { ref } });

/** Three flow files named after three Flow Inventory entries (FL-01, FL-04, FL-06, all cited by Dev rows) and one
 *  that matches no flow. Callouts: references spelled TD-012, #14, 15, TD-40 and "ref 41"; one callout with no
 *  reference (FL-01); one reference used twice (TD-021 in FL-04, on two pages); a shape with markup (TD-020) and one with markup whose
 *  label starts like a formula (TD-030) (FL-04, page 2, which is stored compressed as draw.io does). */
export const FLOW_FILES: FlowFileFixture[] = [
  {
    fileName: 'FL-01-enrollment-intake.drawio', flowRef: 'FL-01', pages: [{ name: 'Enrollment intake', compressed: false }],
    shapes: [
      plainShape('s1', 'Enrollment intake', 'Employer group portal file arrives', 's2'),
      plainShape('s2', 'Enrollment intake', 'Mail room scans the paper application', 's3'),
      plainShape('s3', 'Enrollment intake', 'Clerk checks the keyed fields'),
      callout('c1', 'Enrollment intake', 'tech-dev TD-012: one intake queue for portal and paper applications', 'tech-dev TD-012: one intake queue for portal and paper applications', 'TD-012'),
      callout('c2', 'Enrollment intake', 'Tech Dev #14 assign a tracking number on receipt', 'Tech Dev #14 assign a tracking number on receipt', '#14'),
      callout('c3', 'Enrollment intake', 'TECHDEV 15 - read the scanned application and fill the member fields', 'TECHDEV 15 - read the scanned application and fill the member fields', '15'),
      callout('c4', 'Enrollment intake', 'tech-dev: keep the scanned image with the member record', 'tech-dev: keep the scanned image with the member record', ''),
    ],
  },
  {
    fileName: 'FL-04-credentialing.drawio', flowRef: 'FL-04', pages: [{ name: 'Credentialing', compressed: false }, { name: 'Verification', compressed: true }],
    shapes: [
      plainShape('p1', 'Credentialing', 'Provider sends licence details', 'p2'),
      plainShape('p2', 'Credentialing', 'Credentialing team reviews'),
      callout('c1', 'Credentialing', '<b>tech-dev</b> TD-020 <i>track licence number, state and expiry</i>', 'tech-dev TD-020 track licence number, state and expiry', 'TD-020'),
      callout('c2', 'Credentialing', 'tech-dev TD-021 warn 90 days before a licence expires', 'tech-dev TD-021 warn 90 days before a licence expires', 'TD-021'),
      plainShape('v1', 'Verification', 'Board confirms certification'),
      callout('v2', 'Verification', 'tech dev TD-021 record the date and source of each verification', 'tech dev TD-021 record the date and source of each verification', 'TD-021'),
      callout('v3', 'Verification', '=SUM(A1:A9) <b>tech-dev</b> TD-030 <i>store each verification letter</i>', '=SUM(A1:A9) tech-dev TD-030 store each verification letter', 'TD-030'),
    ],
  },
  {
    fileName: 'FL-06-referral.drawio', flowRef: 'FL-06', pages: [{ name: 'Specialist referral', compressed: false }],
    shapes: [
      plainShape('r1', 'Specialist referral', 'General dentist sends a referral', 'r2'),
      plainShape('r2', 'Specialist referral', 'Dental consultant decides'),
      callout('r3', 'Specialist referral', 'tech-dev TD-40 check the specialist is in network', 'tech-dev TD-40 check the specialist is in network', 'TD-40'),
      callout('r4', 'Specialist referral', 'Tech-Dev ref 41: route referrals that need prior authorisation', 'Tech-Dev ref 41: route referrals that need prior authorisation', '41'),
    ],
  },
  {
    fileName: 'whiteboard-sketch.drawio', flowRef: null, pages: [{ name: 'Sketch', compressed: false }],
    shapes: [
      plainShape('w1', 'Sketch', 'Ideas from the design workshop'),
      callout('w2', 'Sketch', 'tech-dev TD-900 a dashboard nobody asked for', 'tech-dev TD-900 a dashboard nobody asked for', 'TD-900'),
    ],
  },
];

const xmlAttr = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The mxGraphModel of one page. */
function pageModel(f: FlowFileFixture, page: string): string {
  const shapes = f.shapes.filter((s) => s.page === page);
  const cells: string[] = ['<mxCell id="0" />', '<mxCell id="1" parent="0" />'];
  shapes.forEach((s, i) => {
    const style = s.callout ? 'shape=callout;whiteSpace=wrap;html=1;fillColor=#FFF2CC;' : 'rounded=1;whiteSpace=wrap;html=1;';
    cells.push(`<mxCell id="${xmlAttr(s.id)}" value="${xmlAttr(s.label)}" style="${style}" vertex="1" parent="1"><mxGeometry x="${40 + (i % 4) * 220}" y="${60 + Math.floor(i / 4) * 140}" width="180" height="70" as="geometry" /></mxCell>`);
  });
  for (const s of shapes) {
    if (s.edgeTo) cells.push(`<mxCell id="e-${xmlAttr(s.id)}" style="edgeStyle=orthogonalEdgeStyle;html=1;" edge="1" parent="1" source="${xmlAttr(s.id)}" target="${xmlAttr(s.edgeTo)}"><mxGeometry relative="1" as="geometry" /></mxCell>`);
  }
  cells.push(`<mxCell id="note" value="${xmlAttr(SYNTHETIC_LINE)}" style="text;html=1;fontStyle=2;" vertex="1" parent="1"><mxGeometry x="40" y="420" width="400" height="24" as="geometry" /></mxCell>`);
  return `<mxGraphModel dx="1200" dy="800" grid="1" gridSize="10" page="1" pageWidth="1100" pageHeight="850"><root>${cells.join('')}</root></mxGraphModel>`;
}

/** The .drawio file of a fixture (plain pages written as XML, compressed pages deflated as draw.io stores them). */
export function drawioXml(f: FlowFileFixture): string {
  const pages = f.pages.map((p, i) => {
    const model = pageModel(f, p.name);
    const body = p.compressed ? deflateRawSync(Buffer.from(encodeURIComponent(model), 'latin1'), { level: 9 }).toString('base64') : model;
    return `  <diagram id="page-${i + 1}" name="${xmlAttr(p.name)}">${body}</diagram>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<mxfile host="build-register-docs.ts" modified="${FIXED_DATE.toISOString()}" agent="synthetic test data" version="24.7.17" type="device">\n${pages.join('\n')}\n</mxfile>\n`;
}

/** The callouts the assumed rule finds in a file, in shape order. */
export const expectedCallouts = (f: FlowFileFixture): FlowShape[] => f.shapes.filter((s) => s.callout);

// ---- the current-system baseline (sheet "Current system": title on row 1, synthetic line on row 2, header on row 3)

export const BASELINE_SHEET = 'Current system';
export const BASELINE_HEADER = ['Key', 'Summary', 'Description', 'Feature'];
export const BASELINE_HEADER_ROW = 3;

/** One item of the baseline. `match` says what it is against the register (by register row number, 1 for R-0001). */
export interface BaselineFixtureItem { key: string; summary: string; description: string; group: string; match: { kind: 'exact' | 'near'; row: number } | { kind: 'unrelated' } }

const reqOf = (n: number): string => REGISTER_ROWS[n - 1][3];
/** A near copy: a few words changed in the register row's requirement, the rest word for word. */
const near = (n: number, edits: [string, string][]): string => {
  let t = reqOf(n);
  for (const [a, b] of edits) { if (!t.includes(a)) throw new Error(`near(${n}): "${a}" is not in the requirement`); t = t.replace(a, b); }
  return t;
};
const exact = (key: string, n: number, summary: string, group: string): BaselineFixtureItem => ({ key, summary, description: reqOf(n), group, match: { kind: 'exact', row: n } });
const nearItem = (key: string, n: number, summary: string, group: string, edits: [string, string][]): BaselineFixtureItem => ({ key, summary, description: near(n, edits), group, match: { kind: 'near', row: n } });
const other = (key: string, summary: string, description: string, group: string): BaselineFixtureItem => ({ key, summary, description, group, match: { kind: 'unrelated' } });

/** 40 items: 15 word for word equal to register rows, 8 near, 17 unrelated (hostile cells among them), under 6 old
 *  feature names (and a few with no feature). Derived from REGISTER_ROWS by row number, never retyped. */
export const BASELINE_ITEMS: BaselineFixtureItem[] = [
  exact('LEG-101', 1, 'Single intake queue', 'Legacy enrollment intake'),
  exact('LEG-102', 2, 'Tracking number on receipt', 'Legacy enrollment intake'),
  exact('LEG-103', 3, 'Reject applications with no date of birth', 'Legacy enrollment intake'),
  nearItem('LEG-104', 5, 'Read scanned applications', 'Legacy enrollment intake', [['fill the member name, address and date of birth', 'fill the member name and address']]),
  nearItem('LEG-105', 7, 'Nightly eligibility check', 'Legacy enrollment intake', [['every night', 'every night at midnight']]),
  exact('LEG-106', 9, 'Eligibility dates', 'Legacy enrollment intake'),
  exact('LEG-201', 13, 'Card file to the vendor', 'Card vendor feed'),
  exact('LEG-202', 14, 'Resend card file on address change', 'Card vendor feed'),
  nearItem('LEG-203', 17, 'Replacement card request', 'Card vendor feed', [['allow a member to ask for', 'let a member request']]),
  exact('LEG-301', 20, 'Licence details', 'Provider licence tracking'),
  exact('LEG-302', 21, 'Licence expiry warning', 'Provider licence tracking'),
  exact('LEG-303', 22, 'Verification record', 'Provider licence tracking'),
  nearItem('LEG-304', 23, 'Verification letters', 'Provider licence tracking', [['store a copy of each verification letter', 'keep a scanned copy of every verification letter']]),
  exact('LEG-401', 29, 'Nightly directory publish', 'Directory export'),
  exact('LEG-402', 30, 'Office hours and languages', 'Directory export'),
  nearItem('LEG-403', 34, 'Distance search', 'Directory export', [["from the member's home address", "from the member's home or work address"]]),
  exact('LEG-501', 35, 'Referral from the general dentist', 'Referral desk'),
  exact('LEG-502', 36, 'In-network check on referral', 'Referral desk'),
  nearItem('LEG-503', 37, 'Prior authorisation routing', 'Referral desk', [['to a dental consultant', 'to the dental consultant on duty']]),
  exact('LEG-601', 54, '835 for every cycle', 'Remittance run'),
  exact('LEG-602', 55, '835 to the clearinghouse', 'Remittance run'),
  nearItem('LEG-603', 57, 'Paper remittance', 'Remittance run', [['print a paper remittance advice', 'print and mail a paper remittance advice']]),
  nearItem('LEG-604', 58, 'Payment hold', 'Remittance run', [['whose licence has expired', 'whose licence has lapsed']]),
  other('LEG-701', 'Green screen member lookup', 'Clerks look members up on the green screen by social security number.', 'Legacy enrollment intake'),
  other('LEG-702', 'Fax intake of claim attachments', 'Claim attachments arrive by fax and are matched by hand.', ''),
  other('LEG-703', 'Weekly tape to the state', 'A weekly tape of enrollment changes is couriered to the state agency.', 'Legacy enrollment intake'),
  other('LEG-704', 'Card stock reorder', 'The mail room reorders blank card stock when fewer than 500 cards remain.', 'Card vendor feed'),
  other('LEG-705', 'Provider newsletter', 'A quarterly newsletter is printed and mailed to every network provider.', 'Directory export'),
  other('LEG-706', 'Referral pad printing', 'Paper referral pads are printed for general dentists on request.', 'Referral desk'),
  other('LEG-707', 'Cheque printing', 'Provider payments are printed as cheques on the old laser printer.', 'Remittance run'),
  other('LEG-708', 'Overnight batch window', 'The nightly batch runs between 1 am and 4 am and blocks every screen.', ''),
  other('LEG-709', '=SUM(1,2)', '=HYPERLINK("http://bad.example.test","click here")', 'Provider licence tracking'),
  other('LEG-710', '+cmd', "+cmd|' /C calc'!A0 is not a requirement", ''),
  other('LEG-711', '@SUM(A1:A3)', '@SUM(A1:A3) must stay text', 'Remittance run'),
  other('LEG-712', '-2+3', '-2+3 days after the cut-off', ''),
  other('LEG-713', 'Script in a cell', '<script>alert("x")</script> <b>bold</b> stays as typed', 'Directory export'),
  other('LEG-714', 'Tab and new lines', '\tStarts with a tab\nthen a line break inside the cell\nand another', ''),
  other('=1+1', 'A key that looks like a formula', 'The key cell of this item starts with an equals sign.', ''),
  other('LEG-716', 'Emoji and quotes', 'Members like the old card 😀 and “curly” quotes.', 'Card vendor feed'),
  other('LEG-717', 'Retired claims screen', 'The claims entry screen retired in 2019 is still listed here.', ''),
];

/** The baseline workbook (sheet "Current system" and a sheet "About"), as an ExcelJS workbook. */
export function baselineWorkbook(items: BaselineFixtureItem[] = BASELINE_ITEMS): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = `${ORG} (synthetic test data)`;
  wb.lastModifiedBy = wb.creator;
  wb.created = FIXED_DATE;
  wb.modified = FIXED_DATE;
  wb.title = 'VCDP current-system Jira mapping (synthetic)';
  const ws = wb.addWorksheet(BASELINE_SHEET);
  ws.getCell('A1').value = `${PROGRAMME}: current-system Jira mapping`;
  ws.getCell('A1').font = { bold: true, size: 14 };
  ws.getCell('A2').value = SYNTHETIC_LINE;
  ws.getCell('A2').font = { italic: true };
  const head = ws.getRow(BASELINE_HEADER_ROW);
  BASELINE_HEADER.forEach((h, i) => { head.getCell(i + 1).value = h; });
  head.font = { bold: true };
  items.forEach((it, i) => {
    const r = ws.getRow(BASELINE_HEADER_ROW + 1 + i);
    [it.key, it.summary, it.description, it.group].forEach((v, c) => { if (v !== '') r.getCell(c + 1).value = v; });
  });
  [12, 40, 90, 30].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  const about = wb.addWorksheet('About');
  about.getCell('A1').value = SYNTHETIC_LINE;
  about.getCell('A2').value = 'Map the columns: Key is the key, Description is the text (Summary is a short title), Feature is the group.';
  return wb;
}

export async function baselineWorkbookBytes(items?: BaselineFixtureItem[]): Promise<Buffer> {
  return Buffer.from(await baselineWorkbook(items).xlsx.writeBuffer());
}

// ---- seeders (write the wave 2 tables directly, as the tab builders' stores will; tests only)

export interface SeededFlows { files: { id: string; fileName: string; flowOrd: number | null }[]; callouts: RegisterCallout[] }

/**
 * Seeds flow files and their callouts as the answer key says (FLOW_FILES), without the Flows route: each file is written
 * under <dataDir>/register/<pid>/flows/, matched by name to its Flow Inventory entry (the one with no match stays not
 * matched), with its callouts. Ids: files FF-001 and up, callouts CO-0001 and up, in FLOW_FILES order. Needs a
 * register (the Flow Inventory) seeded first. Raises the register's revision once.
 */
export function seedFlows(ctx: Pick<Ctx, 'db' | 'dataDir'>, projectId: string, opts: { files?: string[]; role?: string } = {}): SeededFlows {
  ensureRegisterTables(ctx.db);
  const flows = loadFlows(ctx.db, projectId);
  const dir = flowFilesDir(ctx.dataDir, projectId);
  mkdirSync(dir, { recursive: true });
  const role = opts.role ?? FIXTURE_ACTOR.role;
  const at = FIXED_DATE.toISOString();
  const chosen = FLOW_FILES.filter((f) => !opts.files || opts.files.includes(f.fileName));
  const out: SeededFlows = { files: [], callouts: [] };
  let n = 0;
  let c = 0;
  ctx.db.exec('savepoint reqreg_flows');
  try {
    for (const f of chosen) {
      const id = `FF-${String(++n).padStart(3, '0')}`;
      const bytes = Buffer.from(drawioXml(f), 'utf8');
      const rawPath = join(dir, `${id}.drawio`);
      writeFileSync(rawPath, bytes);
      const flowOrd = f.flowRef ? flows.find((x) => x.ref === f.flowRef)?.ord ?? null : null;
      ctx.db.prepare(`insert into reqreg_flowfile (project_id, id, file_name, sha256, bytes, raw_path, flow_ord, matched_by, uploaded_at, uploaded_by_role)
        values (?,?,?,?,?,?,?,?,?,?)`).run(projectId, id, f.fileName, sha256(bytes), bytes.length, rawPath, flowOrd, flowOrd === null ? null : 'name', at, role);
      out.files.push({ id, fileName: f.fileName, flowOrd });
      expectedCallouts(f).forEach((s, i) => {
        const co: RegisterCallout = { id: `CO-${String(++c).padStart(4, '0')}`, fileId: id, flowOrd, ref: s.callout!.ref, text: s.text, shapeId: s.id, page: s.page, ord: i + 1 };
        ctx.db.prepare('insert into reqreg_callout (project_id, id, file_id, flow_ord, ref, text, shape_id, page, ord) values (?,?,?,?,?,?,?,?,?)')
          .run(projectId, co.id, co.fileId, co.flowOrd, co.ref, co.text, co.shapeId, co.page, co.ord);
        out.callouts.push(co);
      });
    }
    bumpRev(ctx.db, projectId);
    ctx.db.exec('release reqreg_flows');
  } catch (e) {
    ctx.db.exec('rollback to reqreg_flows'); ctx.db.exec('release reqreg_flows');
    throw e;
  }
  return out;
}

/** Links callouts to features as a person would (tests only). */
export function seedFeatureCallouts(ctx: Pick<Ctx, 'db'>, projectId: string, links: { calloutId: string; featureId: string }[], role = FIXTURE_ACTOR.role): void {
  const byId = new Map(loadCallouts(ctx.db, projectId).map((x) => [x.id, x]));
  const st = ctx.db.prepare(`insert into reqreg_feature_callout (project_id, flow_ord, ref, callout_id, feature_id, by_role, at) values (?,?,?,?,?,?,?)
    on conflict(project_id, callout_id) do update set feature_id = excluded.feature_id, by_role = excluded.by_role, at = excluded.at`);
  for (const l of links) { const co = byId.get(l.calloutId); st.run(projectId, co?.flowOrd ?? null, co?.ref ?? '', l.calloutId, l.featureId, role, FIXED_DATE.toISOString()); }
  bumpRev(ctx.db, projectId);
}

export interface SeededBaseline { items: RegisterBaselineItem[]; rawPath: string }

/**
 * Seeds the current-system baseline as the answer key says (BASELINE_ITEMS), without the Baseline route: the workbook is
 * written under <dataDir>/register/<pid>/baseline/, the mapping confirmed (Key, Description as the text, Feature as the
 * group), one item per data row with ids B-0001 and up in sheet order. Item text is the Description cell exactly as
 * typed (the hostile one with a leading tab and line breaks included); text_hash is its sha256. (An .xlsx file keeps
 * line breaks as \n only, so no item holds a carriage return.) No tag and no feature link
 * is stored (suggestions are computed on read). Raises the register's revision once.
 */
export async function seedBaseline(ctx: Pick<Ctx, 'db' | 'dataDir'>, projectId: string, opts: { role?: string } = {}): Promise<SeededBaseline> {
  ensureRegisterTables(ctx.db);
  const bytes = await baselineWorkbookBytes();
  const dir = baselineDir(ctx.dataDir, projectId);
  mkdirSync(dir, { recursive: true });
  const rawPath = join(dir, BASELINE_FILE);
  writeFileSync(rawPath, bytes);
  const role = opts.role ?? FIXTURE_ACTOR.role;
  const at = FIXED_DATE.toISOString();
  const mapping: BaselineMapping = {
    sheet: BASELINE_SHEET, headerRow: BASELINE_HEADER_ROW, columns: { key: 1, summary: 2, description: 3, group: 4 },
    headerTexts: { key: 'Key', summary: 'Summary', description: 'Description', group: 'Feature' },
  };
  const items: RegisterBaselineItem[] = BASELINE_ITEMS.map((it, i) => ({
    id: `B-${String(i + 1).padStart(4, '0')}`, key: it.key, text: it.description, textHash: sha256(it.description), group: it.group,
    sheet: BASELINE_SHEET, rowNo: BASELINE_HEADER_ROW + 1 + i, ord: i + 1,
  }));
  ctx.db.exec('savepoint reqreg_baseline');
  try {
    ctx.db.prepare('delete from reqreg_baseline_item where project_id = ?').run(projectId);
    ctx.db.prepare(`insert into reqreg_baseline (project_id, file_name, sha256, bytes, raw_path, sheet, header_row, mapping, confirmed, uploaded_at, uploaded_by_role)
      values (?,?,?,?,?,?,?,?,1,?,?) on conflict(project_id) do update set file_name = excluded.file_name, sha256 = excluded.sha256, bytes = excluded.bytes,
      raw_path = excluded.raw_path, sheet = excluded.sheet, header_row = excluded.header_row, mapping = excluded.mapping, confirmed = 1,
      uploaded_at = excluded.uploaded_at, uploaded_by_role = excluded.uploaded_by_role`)
      .run(projectId, BASELINE_FILE, sha256(bytes), bytes.length, rawPath, BASELINE_SHEET, BASELINE_HEADER_ROW, JSON.stringify(mapping), at, role);
    const ins = ctx.db.prepare('insert into reqreg_baseline_item (project_id, id, key, text, text_hash, group_name, sheet, row_no, ord) values (?,?,?,?,?,?,?,?,?)');
    for (const x of items) ins.run(projectId, x.id, x.key, x.text, x.textHash, x.group, x.sheet, x.rowNo, x.ord);
    bumpRev(ctx.db, projectId);
    ctx.db.exec('release reqreg_baseline');
  } catch (e) {
    ctx.db.exec('rollback to reqreg_baseline'); ctx.db.exec('release reqreg_baseline');
    throw e;
  }
  return { items, rawPath };
}

/**
 * Records Jira keys as a confirmed write-back would (tests only): `rows` maps row ids to keys; by default every live row
 * that is not left out of Jira gets <prefix>-<100 + its number> (R-0007 gets VCDP-107). `features` maps feature ids to
 * their anchor issue's key. Returns how many rows got a key. Raises the register's revision once.
 */
export function seedKeys(ctx: Pick<Ctx, 'db'>, projectId: string, opts: { rows?: Record<string, string>; features?: Record<string, string>; prefix?: string } = {}): number {
  const prefix = opts.prefix ?? 'VCDP';
  const rows = opts.rows ?? Object.fromEntries((ctx.db.prepare("select id from reqreg_row where project_id = ? and gone = 0 and excluded = 0 and id like 'R-%' order by ord").all(projectId) as { id: string }[])
    .map((r) => [r.id, `${prefix}-${100 + Number(r.id.slice(2))}`]));
  const up = ctx.db.prepare('update reqreg_row set jira_key = ? where project_id = ? and id = ?');
  const upF = ctx.db.prepare('update reqreg_feature set jira_key = ? where project_id = ? and id = ?');
  let n = 0;
  for (const [id, k] of Object.entries(rows)) n += Number(up.run(k, projectId, id).changes);
  for (const [id, k] of Object.entries(opts.features ?? {})) upF.run(k, projectId, id);
  bumpRev(ctx.db, projectId);
  return n;
}
