// API calls for Plan > Who waits on whom (routes/waitmap.ts; contract in shared/waitmap.ts), through the client's
// `request` so errors read the same as everywhere else, and the one small store of open alerts that the Plan tab count,
// the rail badge and the Role home line all read. The offline preview (VITE_MOCK=1) shows an invented project from
// waitmap-mock.ts and says plainly that decisions need the server.
import { useEffect } from 'react';
import { create } from 'zustand';
import type { AlertSummary, JiraReadAnswer, LinkRule, WaitMap } from '@shared/waitmap.ts';
import { ApiError, downloadUrl, MOCK, request } from '../../../api/client.ts';
import { useProject } from '../../../store/project.ts';
import { useRemoval } from '../../../store/removal.ts';
import { planSignature, slipCount } from './waitmap-logic.ts';

const path = (p: string, rest = '') => `/projects/${encodeURIComponent(p)}/wait-map${rest}`;

export type NewOn = { kind: 'story'; id: string } | { kind: 'party'; name: string } | { kind: 'delivery'; label: string; party?: string; date: string };

const offline = (): Promise<never> =>
  Promise.reject(new ApiError('invalid', 'The offline preview does not save anything. Run Document Forge with its server to save a baseline, decide about links and acknowledge alerts.', 400));
const mock = () => import('./waitmap-mock.ts');
/** Every write answers with the whole map as it is afterwards. */
const write = <T = WaitMap>(method: 'POST' | 'PUT', p: string, body?: unknown): Promise<T> => (MOCK ? offline() : request<T>(method, p, body));

export const waitmapApi = {
  get: (p: string): Promise<WaitMap> => (MOCK ? mock().then((m) => m.mockWaitMap(p)) : request<WaitMap>('GET', path(p))),
  alerts: (p: string): Promise<AlertSummary> => (MOCK ? mock().then((m) => m.mockAlerts(p)) : request<AlertSummary>('GET', path(p, '/alerts'))),
  saveBaseline: (p: string, note?: string) => write('POST', path(p, '/baselines'), note ? { note } : {}),
  link: (p: string, action: 'confirm' | 'dismiss' | 'reopen' | 'remove', linkId: string, reason?: string) => write('POST', path(p, '/links'), { action, linkId, ...(reason ? { reason } : {}) }),
  addLink: (p: string, body: { waiting: string; on: NewOn; reason: string }) => write('POST', path(p, '/links/add'), body),
  setDate: (p: string, linkId: string, body: { date: string; reason: string }) => write('PUT', path(p, `/links/${encodeURIComponent(linkId)}/date`), body),
  bulkConfirm: (p: string, rule: LinkRule, on: string) => write('POST', path(p, '/links/bulk-confirm'), { rule, on }),
  ack: (p: string, body: { key: string; fingerprint: string; note?: string }) => write('POST', path(p, '/alerts/ack'), body),
  readJira: (p: string) => write<JiraReadAnswer>('POST', path(p, '/jira/read')),
  csvUrl: (p: string) => downloadUrl(path(p, '/export.csv')),
};

// ---------- the store of open alerts ----------
interface SlipState {
  key?: string;
  summary?: AlertSummary;
  /** Read the count for a project. Callers that arrive while it is being read share that read, unless `fresh`. */
  load(key: string, fresh?: boolean): void;
}
let asked = 0;
let reading: string | undefined;
export const useSlips = create<SlipState>((set, get) => ({
  load(key, fresh = false) {
    if (reading === key && !fresh) return;
    const mine = ++asked;
    reading = key;
    // the count of another project never shows while this one is read
    if (get().key !== key) set({ key, summary: undefined });
    waitmapApi.alerts(key)
      .then((summary) => { if (mine === asked) set({ summary }); })
      // no count is better than a wrong one: the page itself says what went wrong
      .catch(() => { if (mine === asked) set({ summary: undefined }); })
      .finally(() => { if (mine === asked) reading = undefined; });
  },
}));

// One place listens for changes made in this browser tab, so three readers never make three reads.
useRemoval.subscribe((s, before) => {
  const { key, load } = useSlips.getState();
  if (key && s.version !== before.version) load(key, true);
});
let signature: string | undefined;
useProject.subscribe((s) => {
  const now = planSignature(s.key, s.project?.settings, s.stages);
  if (!now || now === signature) return;
  const before = signature;
  signature = now;
  const { key, load } = useSlips.getState();
  // the first reading of a project is not a change
  if (before && key === s.key && before.startsWith(JSON.stringify([s.key]).slice(0, -1))) load(key!, true);
});

/** The alert summary of a project, read once for everyone who shows it. Undefined until it is known. */
export function useSlipSummary(projectKey: string): AlertSummary | undefined {
  const summary = useSlips((s) => (s.key === projectKey ? s.summary : undefined));
  useEffect(() => {
    const s = useSlips.getState();
    if (projectKey && (s.key !== projectKey || !s.summary)) s.load(projectKey);
  }, [projectKey]);
  return summary;
}

/** How many slip alerts are open on a project: the amber count on the Plan tab. 0 until it is known, and with no baseline. */
export function useOpenSlipCount(projectKey: string): number {
  return slipCount(useSlipSummary(projectKey));
}
