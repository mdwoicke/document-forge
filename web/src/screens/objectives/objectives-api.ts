// API calls for Objectives (routes/objectives.ts; contract in shared/objectives.ts). They go through the client's
// `request`, so errors read the same as everywhere else. The offline preview (VITE_MOCK=1) shows two invented
// objectives from here, and is told plainly that deciding needs the server.
import { DEFINITIONS, type AddObjectiveBody, type DecideBody, type JiraReadResult, type LinkBody, type ObjectivesReport } from '@shared/objectives.ts';
import { ApiError, MOCK, request } from '../../api/client.ts';

const enc = encodeURIComponent;
const path = (p: string, rest = '') => `/projects/${enc(p)}/objectives${rest}`;
const post = <T = ObjectivesReport>(p: string, rest: string, body: unknown): Promise<T> =>
  (MOCK ? Promise.reject(new ApiError('invalid', 'The offline preview does not save decisions. Run Document Forge with its server to do it.', 400)) : request<T>('POST', path(p, rest), body));

export const objectivesApi = {
  get: (p: string) => (MOCK ? Promise.resolve(structuredClone({ ...MOCK_REPORT, projectKey: p })) : request<ObjectivesReport>('GET', path(p))),
  add: (p: string, body: AddObjectiveBody) => post(p, '', body),
  decide: (p: string, key: string, body: DecideBody) => post(p, `/${enc(key)}/decide`, body),
  link: (p: string, key: string, body: LinkBody) => post(p, `/${enc(key)}/links`, body),
  /** Only the suggestions the person was looking at, so one that appeared since is not confirmed unseen. */
  bulkConfirm: (p: string, key: string, reqIds: string[]) => post(p, `/${enc(key)}/links/bulk-confirm`, { reqIds }),
  readJira: (p: string) => post<JiraReadResult>(p, '/jira-status/read', {}),
  exportPath: (p: string, format: 'docx' | 'pdf' | 'xlsx') => path(p, `/export?format=${format}`),
};

// ---------- offline preview data (invented) ----------
const AT = '2027-01-12T09:30:00.000Z';
const SRC = { docId: 'doc_preview_brd', docName: 'Harbour Lane BRD.docx', version: 1, section: '1 Introduction > 1.2 Business Objectives' };
const NO_TESTS = 'No test results yet.';

const MOCK_REPORT: ObjectivesReport = {
  projectKey: 'PREVIEW', generatedAt: AT, evidence: 'none', evidenceText: 'There are no test results yet, so nothing here shows as tested or accepted.',
  jira: { at: AT, asked: 2, withStatus: 2, text: 'Jira gave a status for 2 of 3 stories.' },
  documents: ['Harbour Lane BRD.docx'],
  objectives: [
    {
      key: 'OBJ-1', sourceRef: 'OBJ-1', text: 'Let members renew a library card without visiting a branch', measure: '70% of renewals made online', state: 'confirmed', origin: 'document',
      source: { sentenceId: 'doc_preview_brd_v1:3', ...SRC }, alsoIn: [], decided: { role: 'author', at: AT },
      links: [
        { reqId: 'REQ-001', title: 'The card service shall let a member renew a card online', state: 'stated', shared: ['renew', 'card', 'member'], why: 'Stated in the source: Harbour Lane BRD.docx names OBJ-1 beside this requirement.', counts: true },
        { reqId: 'REQ-002', title: 'The card service shall email a renewal receipt', state: 'confirmed', shared: ['renewal', 'card'], why: 'Suggested by shared words, then confirmed', counts: true, decided: { role: 'reviewer', at: AT } },
        { reqId: 'REQ-003', title: 'The card service shall warn a member before a card expires', state: 'suggested', shared: ['member', 'card'], strength: 'weak', why: 'Weak match: the only telling word shared is member. Also shares common words: card.', counts: false },
      ],
      requirements: 2,
      figures: [
        { key: 'backlog', label: 'In the backlog', total: 2, yes: ['REQ-001', 'REQ-002'], no: [], noData: [], noUat: [], known: true, text: '2 of 2 in the backlog' },
        { key: 'built', label: 'Built', total: 2, yes: ['REQ-001'], no: ['REQ-002'], noData: [], noUat: [], known: true, text: '1 of 2 built, 1 not built' },
        { key: 'tested', label: 'Tested', total: 2, yes: [], no: [], noData: ['REQ-001', 'REQ-002'], noUat: [], known: false, text: 'No data', reason: NO_TESTS },
        { key: 'accepted', label: 'Accepted', total: 2, yes: [], no: [], noData: ['REQ-001'], noUat: ['REQ-002'], known: false, text: 'No data', reason: `${NO_TESTS} 1 of 2 has no acceptance test.` },
      ],
      stale: [],
      open: [
        { key: 'no-test', label: 'No test yet', items: [{ id: 'REQ-002', note: 'No test case verifies it yet.' }] },
        { key: 'not-built', label: 'Not built', items: [{ id: 'REQ-002', note: 'Not done in Jira: STO-002 (In Progress).' }] },
      ],
    },
    {
      key: 'OBJ-2', sourceRef: 'OBJ-2', text: 'Cut the time staff spend on lost cards', measure: 'Under 5 minutes for each lost card', state: 'suggested', origin: 'document',
      source: { sentenceId: 'doc_preview_brd_v1:4', ...SRC }, alsoIn: [],
      stale: [], links: [{ reqId: 'REQ-004', title: 'The card service shall let staff block a lost card', state: 'suggested', shared: ['staff', 'lost', 'card'], strength: 'strong', why: 'Strong match: shares staff, lost, card.', counts: false }],
      requirements: 0, open: [], noFigures: 'Confirm this is an objective to see its figures.',
    },
  ],
  requirements: [
    { id: 'REQ-001', title: 'The card service shall let a member renew a card online', statement: 'The card service shall let a member renew a card online.', built: 'yes', builtWhy: 'Its story is done in Jira', tested: 'no-data', accepted: 'no-data', trace: { key: 'not-run', label: 'Not run' }, stories: [{ id: 'STO-001', title: 'Renew a card online', jiraKey: 'HL-1', jiraStatus: 'Done' }], tests: [{ id: 'TC-0001', title: 'A member renews a card', uat: true }] },
    { id: 'REQ-002', title: 'The card service shall email a renewal receipt', statement: 'The card service shall email a renewal receipt.', built: 'no', builtWhy: 'Not done in Jira: STO-002 (In Progress)', tested: 'no-data', accepted: 'no-uat-test', trace: { key: 'not-covered', label: 'Not covered' }, stories: [{ id: 'STO-002', title: 'Email a receipt', jiraKey: 'HL-2', jiraStatus: 'In Progress' }], tests: [] },
    { id: 'REQ-003', title: 'The card service shall warn a member before a card expires', statement: 'The card service shall warn a member before a card expires.', built: 'no-data', builtWhy: 'No story yet', tested: 'no-data', accepted: 'no-uat-test', trace: { key: 'not-covered', label: 'Not covered' }, stories: [], tests: [] },
    { id: 'REQ-004', title: 'The card service shall let staff block a lost card', statement: 'The card service shall let staff block a lost card.', built: 'no-data', builtWhy: 'No Jira issue for STO-003', tested: 'no-data', accepted: 'no-uat-test', trace: { key: 'not-covered', label: 'Not covered' }, stories: [{ id: 'STO-003', title: 'Block a lost card' }], tests: [] },
  ],
  untied: [
    { id: 'REQ-003', title: 'The card service shall warn a member before a card expires', suggestions: [{ key: 'OBJ-1', shared: ['member', 'card'] }], waitingOn: [], removedFrom: [] },
    { id: 'REQ-004', title: 'The card service shall let staff block a lost card', suggestions: [{ key: 'OBJ-2', shared: ['staff', 'lost', 'card'] }], waitingOn: [], removedFrom: [] },
  ],
  totals: { found: 2, confirmed: 1, waiting: 1, dismissed: 0, requirements: 4, tied: 2, untied: 2, outOfScope: 0, suggestedLinks: 2 },
  definitions: DEFINITIONS,
};
