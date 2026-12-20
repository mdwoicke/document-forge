// The words that suggest a review, per review type. Generic words only, matched by detect.ts with no model.
//   word     whole word or phrase, any case, plural allowed:  "database" matches "databases", "index" not "reindexing"
//   stem     the start of a word, any case:                   "encrypt" matches "encrypted" and "encryption"
//   acronym  whole word, capitals exactly as written:         "SOX" never matches "sox"
// A space in a phrase matches a space, a hyphen or an underscore. A word that is part of a job title or a team's name
// ("Compliance Officer", "Regulatory Affairs", "Head of Compliance") is not a reason for a review and is skipped. A phrase
// with `team` is also skipped where it is a team that is told something ("Compliance is alerted"). A phrase with `near` is
// too common on its own and counts only when one of those word starts is in the same sentence.
import type { GateTypeId } from '../../../shared/gates.ts';

export interface Phrase { text: string; how: 'word' | 'stem' | 'acronym'; near?: string[]; team?: boolean }
const w = (...t: string[]): Phrase[] => t.map((text) => ({ text, how: 'word' }));
const s = (...t: string[]): Phrase[] => t.map((text) => ({ text, how: 'stem' }));
const a = (...t: string[]): Phrase[] => t.map((text) => ({ text, how: 'acronym' }));

export const JOB_TITLES = ['officer', 'auditor', 'manager', 'lead', 'analyst', 'specialist', 'director', 'administrator', 'engineer', 'architect', 'owner', 'team', 'affairs', 'department', 'staff', 'representative'];

export const GATE_NAMES: Record<GateTypeId, string> = {
  compliance: 'Compliance review', privacy: 'Privacy review', security: 'Security review',
  legal: 'Legal review', database: 'Database review', vendor: 'Vendor review',
};

export const GATE_RULES: Record<GateTypeId, Phrase[]> = {
  compliance: [...a('HIPAA', 'CMS', 'SOX'), ...s('regulat'), ...w('retention', 'retained for', 'audit trail', 'audit log', 'statutory'), { text: 'compliance', how: 'word', team: true }],
  privacy: [...a('PHI', 'ePHI', 'PII'), ...w('personal data', 'personal information', 'protected health information', 'date of birth', 'social security', 'member id', 'subscriber id', 'medical record', 'consent'), ...s('de identif')],
  security: [...a('SFTP', 'PGP', 'TLS'), ...s('encrypt', 'decrypt', 'authenticat', 'authoris', 'authoriz', 'vulnerabilit'), ...w('certificate', 'access control', 'password', 'key management', 'penetration test', 'at rest', 'in transit')],
  legal: [...a('SLA'), ...w('contract', 'contractual', 'agreement', 'service level', 'liability', 'terms and conditions', 'licence', 'license'), ...s('indemn')],
  database: [...w('database', 'schema', 'table change', 'stored procedure', 'index', 'indices', 'data migration', 'reference data', 'new column')],
  vendor: [...w('vendor', 'supplier', 'third party', 'third parties', 'external party', 'external parties'), ...s('subcontract'),
    { text: 'clearinghouse', how: 'word', near: ['connect', 'agree', 'onboard', 'confirm', 'coordinat', 'contact', 'certif', 'provid', 'support'] }],
};
