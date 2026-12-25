// API calls for Register > Jira file (server/src/routes/reqjira.ts), through the client's `request` so errors read the
// same as everywhere else. A download is fetched and saved from memory, so a refusal (409) shows its message on the
// tab instead of opening an error page. The offline preview (VITE_MOCK=1) shows a small invented profile and tree from
// here and says plainly that saving and downloading need the server.
import { defaultProfile, type RegisterJiraProfile } from '../../../../shared/reqregister.ts';
import { ApiError, MOCK, request } from '../../api/client.ts';
import { fileNameOf, type JiraFileState, type JiraRowsPage, type NodeKind } from './jirafile-logic.ts';

const path = (p: string, rest = '') => `/projects/${encodeURIComponent(p)}/register/jira${rest}`;

export const OFFLINE_MESSAGE = 'The offline preview does not save or download anything. Run Document Forge with its server to change the profile or download the Jira file.';
function offline(): Promise<never> {
  return Promise.reject(new ApiError('invalid', OFFLINE_MESSAGE, 400));
}

export const jiraFileApi = {
  get: (p: string) => (MOCK ? Promise.resolve(previewState(p)) : request<JiraFileState>('GET', path(p))),
  rows: (p: string, offset: number, limit: number) => (MOCK ? Promise.resolve(previewRows(offset, limit)) : request<JiraRowsPage>('GET', path(p, `/rows?offset=${offset}&limit=${limit}`))),
  saveProfile: (p: string, profile: RegisterJiraProfile, rev: number) => (MOCK ? offline() : request<JiraFileState>('PUT', path(p, '/profile'), { profile, rev })),
  resetProfile: (p: string) => (MOCK ? offline() : request<JiraFileState>('DELETE', path(p, '/profile'))),
  setShared: (p: string, on: boolean, teamLabel: string | undefined, rev: number) => (MOCK ? offline() : request<JiraFileState>('PUT', path(p, '/shared'), { on, ...(teamLabel !== undefined ? { teamLabel } : {}), rev })),
  /** Fetches the file and saves it in the browser. Throws the server's refusal as an ApiError. */
  download: async (p: string, format: 'csv' | 'xlsx', syncedOk: boolean): Promise<{ fileName: string; bytes: number }> => {
    if (MOCK) return offline();
    const res = await request<Response>('GET', path(p, `/export?format=${format}${syncedOk ? '&syncedOk=1' : ''}`), undefined, { raw: true });
    const blob = await res.blob();
    const fileName = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? fileNameOf(p, format);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = fileName; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return { fileName, bytes: blob.size };
  },
};

// ---------- offline preview data (invented, synthetic) ----------
export function previewState(p: string): JiraFileState {
  const profile = defaultProfile(p, 'Harbour Dental Plan (preview)');
  return {
    hasRegister: true, rev: 4, profile, profileSaved: false, profileUpdatedAt: null, profileUpdatedByRole: null, profileStoredProblem: null,
    mode: { register: true, sharedJira: true, teamLabel: `team-${p.toLowerCase()}`, teamLabelIsDefault: true },
    defaultTeamLabel: `team-${p.toLowerCase()}`,
    gate: { state: 'passes-with-warnings', errors: 0, warnings: 3, dismissed: 1, warningsHash: 'preview', acknowledged: { byRole: 'reviewer', at: '2026-12-18T09:00:00.000Z' } },
    counts: { initiatives: 1, parentEpics: 1, epics: 1, emptyEpics: 0, featureAnchors: 1, stories: 1, subtasks: 3 },
    bySolution: { dev: 1, config: 0, 'business-process': 0, blank: 0, unknown: 0 },
    labelCounts: { initiative: 0, parentEpic: 0 },
    leftOut: { excluded: { count: 1, ids: ['R-0007'] }, blank: { count: 0, ids: [] }, descoped: { count: 0, ids: [] }, 'no-capability': { count: 0, ids: [] }, 'not-on-map': { count: 0, ids: [] }, 'top-level': { count: 0, ids: [] }, 'no-epic': { count: 0, ids: [] } },
    featuresLeftOut: [],
    verbatim: { noformat: { count: 1, ids: ['R-0004'] }, mayDiffer: { count: 0, ids: [] }, otherMayDiffer: 0 },
    tooLong: [],
    excelMax: 20000,
    syncedHits: [],
    jql: [
      { id: 'team', title: "All of this team's work", jql: `project = ${p} AND labels = "team-${p.toLowerCase()}"` },
      { id: 'solution-dev', title: 'Dev only', jql: `project = ${p} AND labels = "team-${p.toLowerCase()}" AND labels = "solution-dev"` },
      { id: 'solution-config', title: 'Config only', jql: `project = ${p} AND labels = "team-${p.toLowerCase()}" AND labels = "solution-config"` },
      { id: 'solution-business-process', title: 'Business Process only', jql: `project = ${p} AND labels = "team-${p.toLowerCase()}" AND labels = "solution-business-process"` },
      { id: 'dev-without-feature', title: 'Dev without a feature', jql: `project = ${p} AND labels = "team-${p.toLowerCase()}" AND labels = "solution-dev" AND labels not in ("feature-F-1.1.1-01")` },
      { id: 'cap-1.1', title: 'By capability: 1.1 Enrollment', jql: `project = ${p} AND labels = "team-${p.toLowerCase()}" AND labels in ("cap-1.1", "cap-1.1.1")` },
      { id: 'feature-F-1.1.1-01', title: 'Everything of feature F-1.1.1-01', jql: `project = ${p} AND labels = "team-${p.toLowerCase()}" AND labels = "feature-F-1.1.1-01"` },
    ],
    validation: { ok: true, errorCount: 0, errors: [], warnings: [] },
    refusals: [],
    issues: PREVIEW_ROWS.length,
  };
}

const PREVIEW_ROWS: [NodeKind, string, string, string, string[], string][] = [
  ['initiative', 'Initiative', 'Harbour Dental Plan (preview)', '', ['team-preview'], ''],
  ['parent-epic', 'Parent Epic', '1 Member Services', '1', ['team-preview', 'cap-1'], ''],
  ['epic', 'Epic', '1.1 Enrollment', '2', ['team-preview', 'cap-1.1'], ''],
  ['feature', 'Story', 'Feature F-1.1.1-01: One intake queue', '3', ['team-preview', 'feature', 'feature-F-1.1.1-01', 'cap-1.1.1'], ''],
  ['story', 'Story', 'The system shall take in every enrollment application in one queue.', '3', ['team-preview', 'solution-dev', 'feature-F-1.1.1-01', 'cap-1.1.1'], 'R-0001'],
  ['subtask', 'Sub-task', 'Development: The system shall take in every enrollment application in one queue.', '5', ['team-preview'], ''],
  ['subtask', 'Sub-task', 'QA: The system shall take in every enrollment application in one queue.', '5', ['team-preview'], ''],
  ['subtask', 'Sub-task', 'UAT: The system shall take in every enrollment application in one queue.', '5', ['team-preview'], ''],
];

export function previewRows(offset: number, limit: number): JiraRowsPage {
  const headers = ['Issue ID', 'Issue Type', 'Summary', 'Description', 'Parent', 'Labels', 'Labels', 'Labels', 'Labels', 'Register ID', 'Epic Name', 'Epic Link', 'Parent (sub-tasks only)'];
  const all = PREVIEW_ROWS.map(([kind, type, summary, parent, labels, reg], i) => {
    const ls = Array.from({ length: 4 }, (_, k) => labels[k] ?? '');
    return { kind, cells: [String(i + 1), type, summary, `h3. ${kind === 'story' ? 'Requirement' : 'Preview'}\n${summary}`, parent, ...ls, reg, kind === 'epic' ? summary : '', kind === 'story' || kind === 'feature' ? '1.1 Enrollment' : '', kind === 'subtask' ? parent : ''] };
  });
  const slice = all.slice(offset, offset + limit);
  return { headers, rows: slice.map((r) => r.cells), kinds: slice.map((r) => r.kind), total: all.length, offset, limit, rev: 4 };
}
