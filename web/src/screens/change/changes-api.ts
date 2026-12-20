// API calls for "Bring in another document" on Change (routes/changes.ts; contract in shared/docchange.ts). They go
// through the client's `request`, so errors read the same as everywhere else. The offline preview (VITE_MOCK=1) gets
// one invented change from here, and is told plainly that bringing a document in needs the server.
import type { DocChange, DocChangeSummary } from '@shared/docchange.ts';
import type { SourceDocType } from '@shared/types.ts';
import { ApiError, MOCK, request } from '../../api/client.ts';

const enc = encodeURIComponent;
const path = (p: string, rest = '') => `/projects/${enc(p)}/changes${rest}`;

export const changesApi = {
  list: (p: string) => (MOCK ? Promise.resolve([summaryOf(MOCK_CHANGE)]) : request<DocChangeSummary[]>('GET', path(p))),
  get: (p: string, id: string) => (MOCK ? (id === MOCK_CHANGE.id ? Promise.resolve(structuredClone(MOCK_CHANGE)) : Promise.reject(new ApiError('not-found', 'There is no such change in this project.', 404))) : request<DocChange>('GET', path(p, `/${enc(id)}`))),
  /** Bring in a file: the normal intake upload, then the change. `type` only when the person chose one. */
  upload: (p: string, file: File, opts: { type?: SourceDocType; versionOf?: string } = {}) => {
    if (MOCK) return offline();
    const fd = new FormData();
    fd.append('file', file, file.name);
    if (opts.type) fd.append('type', opts.type);
    if (opts.versionOf) fd.append('versionOf', opts.versionOf);
    return request<DocChange>('POST', path(p, '/upload'), fd);
  },
  /** A document already uploaded (its current version unless one is named). */
  create: (p: string, docId: string, version?: number) => (MOCK ? offline() : request<DocChange>('POST', path(p), version ? { docId, version } : { docId })),
  close: (p: string, id: string, reason?: string) => (MOCK ? offline() : request<DocChange>('POST', path(p, `/${enc(id)}/close`), reason ? { reason } : {})),
};

function offline(): Promise<never> {
  return Promise.reject(new ApiError('invalid', 'The offline preview does not bring documents in. Run Document Forge with its server to do it.', 400));
}

// ---------- offline preview data (invented) ----------
const AT = '2026-12-10T09:40:00.000Z';
const summaryOf = (c: DocChange): DocChangeSummary => ({ id: c.id, createdAt: c.createdAt, createdBy: c.createdBy, doc: c.doc, route: c.route, status: c.status, summary: c.summary });

const MOCK_CHANGE: DocChange = {
  id: 'chg_preview', createdAt: AT, createdBy: 'Ari Lead',
  doc: { id: 'doc_preview_sync', name: 'Weekly intake sync 2026-12-09.vtt', type: 'meeting-notes', version: 1, isNewVersion: false },
  route: ['decisions', 'stages'], status: 'open', stages: ['quality'],
  summary: 'Meeting transcript: 3 proposals; Quality gate to re-run; then refresh.',
  proposalIds: ['DEC-001', 'DEC-002', 'DEC-003'],
  steps: [
    { kind: 'accept-decisions', title: 'Accept or dismiss 3 proposals', detail: 'Answers, wording changes and new questions found in it, each citing what was said and by which role. Nothing changes until a person accepts.', state: 'in-progress', progress: '1 of 3 decided', link: '#/p/PREVIEW/decisions' },
    { kind: 'rerun-stage', stage: 'quality', title: 'Re-run the Quality gate', detail: 'The Quality gate reads meeting notes documents. Reopen it, run it and approve it so it reads this one; stages after it that were approved are marked out of date and need the same.', state: 'waiting', progress: 'Approved before this document arrived: reopen, run and approve it', link: '#/p/PREVIEW/quality' },
    { kind: 'refresh-documents', title: 'Refresh documents', detail: 'Saves a new version of every document that changed, the Technical Specification included, with the changes listed document by document.', state: 'waiting', progress: 'After the steps above', link: '#/p/PREVIEW/documents/refresh' },
  ],
  affected: [
    { type: 'open-questions', title: 'Open Questions Log', expected: false, why: 'Cites Q-01, which a proposal changes' },
    { type: 'rtm', title: 'Requirements Traceability Matrix', expected: false, why: 'Cites REQ-001, which a proposal changes' },
    { type: 'gap-analysis', title: 'Gap Analysis', expected: true, why: 'Built from the Quality gate' },
  ],
};
