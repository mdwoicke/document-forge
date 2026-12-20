// API calls for the decision trail (routes/decisions.ts; contract in shared/decisions.ts). They go through the client's
// `request`, so errors read the same as everywhere else. The offline preview (VITE_MOCK=1) gets a small invented trail
// from here and can accept and dismiss in memory; reading meetings needs the server.
import type { DecisionProposal, DecisionTrail } from '@shared/decisions.ts';
import { ApiError, MOCK, request } from '../../api/client.ts';

const enc = encodeURIComponent;
const path = (p: string, rest = '') => `/projects/${enc(p)}/decisions${rest}`;

export const decisionsApi = {
  trail: (p: string) => (MOCK ? Promise.resolve(mockTrail()) : request<DecisionTrail>('GET', path(p))),
  read: (p: string, docId?: string) => (MOCK ? offline() : request<DecisionTrail>('POST', path(p, '/read'), docId ? { docId } : {})),
  accept: (p: string, id: string, edit?: string) => (MOCK ? Promise.resolve(mockDecide(id, 'accepted', edit)) : request<DecisionTrail>('POST', path(p, `/${enc(id)}/accept`), edit ? { edit } : {})),
  dismiss: (p: string, id: string, reason?: string) => (MOCK ? Promise.resolve(mockDecide(id, 'dismissed', reason)) : request<DecisionTrail>('POST', path(p, `/${enc(id)}/dismiss`), reason ? { reason } : {})),
};

function offline(): Promise<never> {
  return Promise.reject(new ApiError('invalid', 'The offline preview does not read meetings. Run Document Forge with its server to read them.', 400));
}

// ---------- offline preview data (invented) ----------
const AT = '2026-12-10T09:30:00.000Z';
const DOC = { docId: 'doc_preview_sync', docName: 'Weekly intake sync 2026-12-09.vtt' };

const PROPOSALS: DecisionProposal[] = [
  {
    id: 'DEC-001', kind: 'answer-question', status: 'proposed', target: { id: 'Q-01', kind: 'question', text: 'How soon must the acknowledgement file be returned after an inbound eligibility file is received?' },
    summary: 'Answer Q-01: We agreed the acknowledgement file goes back within 30 minutes of receipt, not 2 hours.',
    proposed: 'We agreed the acknowledgement file goes back within 30 minutes of receipt, not 2 hours.',
    cites: [
      { ...DOC, sentenceId: 'S-2', text: "Let's start with the acknowledgement window for inbound eligibility files.", speaker: '[Speaker 2]', at: '00:00:10' },
      { ...DOC, sentenceId: 'S-3', text: 'We agreed the acknowledgement file goes back within 30 minutes of receipt, not 2 hours.', speaker: '[Staff: Integration Platform Lead]', at: '00:14:32' },
    ],
    meetingDate: '2026-12-09', confidence: 'high', foundBy: 'reader', why: "Settled wording, and 3 of the question's terms (acknowledg, file, receiv).",
  },
  {
    id: 'DEC-002', kind: 'edit-requirement', status: 'proposed', target: { id: 'REQ-001', kind: 'requirement', text: 'The system shall return an acknowledgement file within 2 hours of receipt of the inbound eligibility file.' },
    summary: 'Change the wording of REQ-001',
    current: 'The system shall return an acknowledgement file within 2 hours of receipt of the inbound eligibility file.',
    proposed: 'The system shall return an acknowledgement file within 30 minutes of receipt of the inbound eligibility file.',
    cites: [{ ...DOC, sentenceId: 'S-3', text: 'We agreed the acknowledgement file goes back within 30 minutes of receipt, not 2 hours.', speaker: '[Staff: Integration Platform Lead]', at: '00:14:32' }],
    meetingDate: '2026-12-09', confidence: 'high', foundBy: 'reader', why: 'Settled wording with 30 minutes where REQ-001 says 2 hours (the speaker said it is not 2 hours); 4 shared terms.',
  },
  {
    id: 'DEC-003', kind: 'new-question', status: 'proposed', addressedTo: 'Enrollment Operations Manager', relatedId: 'REQ-002',
    summary: 'Ask the Enrollment Operations Manager a new question',
    proposed: "Left open in the meeting on 9 December 2026: For the termination date format of each member record, I'm not sure yet; I need to check with the employer group team. What is the decision?",
    cites: [{ ...DOC, sentenceId: 'S-5', text: "For the termination date format of each member record, I'm not sure yet; I need to check with the employer group team.", speaker: '[Speaker 3]', at: '00:16:00' }],
    meetingDate: '2026-12-09', confidence: 'medium', foundBy: 'reader', why: 'The sentence says the point is still open, and no question covers it; it is about REQ-002.',
  },
  {
    id: 'DEC-004', kind: 'answer-question', status: 'dismissed', target: { id: 'Q-02', kind: 'question', text: 'What should happen to duplicate member records in the same eligibility file?' },
    summary: 'Answer Q-02: We will reject the duplicate member record and keep the first one.',
    proposed: 'We will reject the duplicate member record and keep the first one.',
    cites: [{ ...DOC, sentenceId: 'S-4', text: 'On duplicate member records in the same file, we will reject the duplicate member record and keep the first one.', speaker: '[Speaker 2]', at: '00:15:01' }],
    meetingDate: '2026-12-09', confidence: 'medium', foundBy: 'reader', decidedAt: AT, decidedBy: 'Ari Lead', dismissReason: 'Said in passing; to be confirmed in writing.',
  },
];
let preview: DecisionProposal[] = PROPOSALS.map((p) => ({ ...p }));

function mockTrail(): DecisionTrail {
  const waiting = preview.filter((p) => p.status === 'proposed').length;
  return {
    meetings: [
      { docId: DOC.docId, name: DOC.docName, date: '2026-12-09', kind: 'transcript', sentences: 41, speakers: 4, names: 'removed', readAt: AT },
      { docId: 'doc_preview_notes', name: 'Kickoff notes.docx', date: '2026-11-18', kind: 'notes', sentences: 63, speakers: 0, names: 'removed', readAt: AT },
      { docId: 'doc_preview_old', name: 'Old steering call.vtt', kind: 'transcript', sentences: 88, speakers: 0, names: 'not-removed' },
    ],
    proposals: preview.map((p) => ({ ...p })),
    summary: `2 meetings read: ${waiting} proposal${waiting === 1 ? '' : 's'} waiting.`,
    reader: 'built-in',
  };
}
function mockDecide(id: string, status: 'accepted' | 'dismissed', text?: string): DecisionTrail {
  preview = preview.map((p) => (p.id === id ? { ...p, status, decidedAt: new Date().toISOString(), decidedBy: 'You (preview)', ...(status === 'dismissed' ? { dismissReason: text } : text ? { acceptedText: text } : {}) } : p));
  return mockTrail();
}
