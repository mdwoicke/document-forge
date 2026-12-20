// API calls for Documents > Refresh documents (routes/refresh.ts; contract in shared/refresh.ts). They go through the
// client's `request`, so errors read the same as everywhere else. The offline preview (VITE_MOCK=1) gets a small plan
// and one earlier refresh from here, and is told plainly that saving needs the server.
import type { DocType, ExportFormat } from '@shared/types.ts';
import type { RefreshBatch, RefreshBatchSummary, RefreshBody, RefreshPlan, RedraftResult } from '@shared/refresh.ts';
import { ApiError, MOCK, request } from '../../api/client.ts';

const enc = encodeURIComponent;
const path = (p: string, rest = '') => `/projects/${enc(p)}/refresh${rest}`;

export const refreshApi = {
  plan: (p: string) => (MOCK ? Promise.resolve(mockPlan()) : request<RefreshPlan>('GET', path(p))),
  create: (p: string, body: RefreshBody) => (MOCK ? offline() : request<RefreshBatch>('POST', path(p), body)),
  redraft: (p: string) => (MOCK ? offline() : request<RedraftResult>('POST', path(p, '/redraft'), { stage: 'documents' })),
  batches: (p: string) => (MOCK ? Promise.resolve([summaryOf(MOCK_BATCH)]) : request<RefreshBatchSummary[]>('GET', path(p, '/batches'))),
  batch: (p: string, id: string) => (MOCK ? Promise.resolve(MOCK_BATCH) : request<RefreshBatch>('GET', path(p, `/batches/${enc(id)}`))),
  exportUrl: (p: string, id: string, format: Extract<ExportFormat, 'docx' | 'pdf' | 'md'>) => `/api${path(p, `/batches/${enc(id)}/export?format=${format}`)}`,
};

function offline(): Promise<never> {
  return Promise.reject(new ApiError('invalid', 'The offline preview does not save document versions. Run Document Forge with its server to refresh the documents.', 400));
}

// ---------- offline preview data ----------
const AT = '2026-12-14T15:05:00.000Z';
const summaryOf = (b: RefreshBatch): RefreshBatchSummary => ({ id: b.id, at: b.at, by: b.by, note: b.note, docs: b.docs, counts: b.counts });

const MOCK_BATCH: RefreshBatch = {
  id: 'rf_preview', at: AT, by: 'Ari Lead', note: 'Refresh: REQ-003 was edited; Q-01 was answered', docs: 2, counts: { added: 1, removed: 0, changed: 2 },
  unchanged: ['ceremonies', 'dor-dod'] as DocType[],
  documents: [
    {
      type: 'rtm', title: 'Requirements Traceability Matrix', fromVersion: 1, toVersion: 2, counts: { added: 0, removed: 0, changed: 1 },
      causes: [{ kind: 'item-edit', id: 'REQ-003', text: 'REQ-003 was edited: reject a member record whose member ID is not 11 digits', at: AT, by: 'Ari Lead' }],
      deltas: [{ blockId: 'rtm:table:matrix', kind: 'changed', section: 'Traceability', refs: ['REQ-003'], before: 'Requirement | Stories | Tests\nREQ-003 Reject a member ID that is not 9 characters | STO-002 | TC-0003', after: 'Requirement | Stories | Tests\nREQ-003 Reject a member ID that is not 11 digits | STO-002 | TC-0003' }],
    },
    {
      type: 'open-questions', title: 'Open Questions Log', fromVersion: 2, toVersion: 3, counts: { added: 1, removed: 0, changed: 1 },
      causes: [{ kind: 'answer', id: 'Q-01', text: 'Q-01 was answered: Should a file be rejected when more than a set share of its records fail?', at: AT, by: 'Ari Lead' }],
      deltas: [
        { blockId: 'open-questions:p:summary', kind: 'changed', section: 'Summary', refs: [], before: '4 questions are open; 1 blocks the design.', after: '3 questions are open; none blocks the design.' },
        { blockId: 'open-questions:table:answered', kind: 'added', section: 'Answered questions', refs: ['Q-01'], after: 'Question | Answer\nQ-01 | Reject the file when more than 5% of records fail.' },
      ],
    },
  ],
};

function mockPlan(): RefreshPlan {
  return {
    at: AT, firstSave: false, newInputs: [],
    summary: '2 documents changed since their last saved version. 1 Technical Specification section needs re-drafting first.',
    redraft: [{
      stage: 'documents', label: 'Documents', items: 1, state: 'approved',
      sections: [{ id: 'SEC-tech-spec-05', heading: 'Validation Rules', marked: false, edited: false, why: 'REQ-003 changed after this section was drafted.', causes: [{ kind: 'item-edit', id: 'REQ-003', text: 'REQ-003 was edited', at: AT, by: 'Ari Lead' }] }],
    }],
    docs: [
      { type: 'tech-spec', title: 'Technical Specification', lastVersion: 2, status: 'unchanged', counts: { added: 0, removed: 0, changed: 0 }, causes: [], redraft: { stage: 'documents', items: ['SEC-tech-spec-05'], text: '1 section of the Technical Specification needs re-drafting: Validation Rules' } },
      { type: 'rtm', title: 'Requirements Traceability Matrix', lastVersion: 2, status: 'changed', counts: { added: 0, removed: 0, changed: 1 }, causes: MOCK_BATCH.documents[0].causes },
      { type: 'open-questions', title: 'Open Questions Log', lastVersion: 3, status: 'changed', counts: { added: 1, removed: 0, changed: 1 }, causes: MOCK_BATCH.documents[1].causes },
      { type: 'ceremonies', title: 'Scrum Events', lastVersion: 1, status: 'unchanged', counts: { added: 0, removed: 0, changed: 0 }, causes: [] },
    ],
  };
}
