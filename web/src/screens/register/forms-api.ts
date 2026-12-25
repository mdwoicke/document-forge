// API calls for Register > Feature forms (server/src/routes/reqforms.ts), through the client's `request` so errors read
// the same as everywhere else. Sign-off is recorded through the Features route (PUT /register/features/:id/signoff).
// The offline preview (VITE_MOCK=1) shows a small invented register from here and says plainly that changes need the
// server.
import { OUTLINE_ASSUMED_NOTE, DEFAULT_OUTLINE } from '@shared/reqregister.ts';
import { ApiError, downloadUrl, MOCK, request } from '../../api/client.ts';
import type { FeatureForm, FormsList } from './forms-logic.ts';

const path = (p: string, rest = '') => `/projects/${encodeURIComponent(p)}/register${rest}`;

export const formsApi = {
  list: (p: string) => (MOCK ? Promise.resolve(previewList()) : request<FormsList>('GET', path(p, '/forms'))),
  preview: (p: string, id: string) => (MOCK ? Promise.resolve(previewForm(id)) : request<FeatureForm>('GET', path(p, `/forms/${encodeURIComponent(id)}`))),
  uploadTemplate: (p: string, file: File) => {
    if (MOCK) return offline();
    const fd = new FormData();
    fd.append('file', file, file.name);
    return request<unknown>('POST', path(p, '/forms/template'), fd);
  },
  removeTemplate: (p: string) => (MOCK ? offline() : request<unknown>('DELETE', path(p, '/forms/template'))),
  /** Records the state a person set. `rev` is the feature's revision the person saw. */
  setSignoff: (p: string, id: string, state: string, rev: number) => (MOCK ? offline() : request<{ message?: string }>('PUT', path(p, `/features/${encodeURIComponent(id)}/signoff`), { state, rev })),
  docxUrl: (p: string, id: string) => downloadUrl(path(p, `/forms/${encodeURIComponent(id)}.docx`)),
  zipUrl: (p: string) => downloadUrl(path(p, '/forms/all.zip')),
};

function offline(): Promise<never> {
  return Promise.reject(new ApiError('invalid', 'The offline preview does not save anything. Run Document Forge with its server to upload a template or record a sign-off state.', 400));
}

// ---------- offline preview data (invented: Juniper Row Lockers, no real organisation) ----------
function previewList(): FormsList {
  const slots = DEFAULT_OUTLINE.map((h, i) => ({ heading: h.text, level: h.level, kind: 'block' as const, block: (['summary', 'requirements', 'process', 'new', 'assumptions', 'size', 'jira', 'signoff'] as const)[i] }));
  return {
    outline: { source: 'default', fileName: null, headings: DEFAULT_OUTLINE, assumed: true, uploadedAt: null, uploadedByRole: null },
    slots, assumedNote: OUTLINE_ASSUMED_NOTE, zipLimit: 200, checkAvailable: true, hasRegister: true, rev: 3,
    features: [
      { id: 'F-2.1-01', name: 'Locker booking', anchor: '2.1', rows: 2, size: 'M', signoff: 'sent', signoffLabel: 'Sent for sign-off', signoffSetByRole: 'author', signoffSetAt: '2026-12-14T10:00:00.000Z', rev: 2, openItems: 1, fileName: 'PREVIEW-feature-form-F-2.1-01.docx' },
      { id: 'F-2.2.1-01', name: 'Courier hand-over', anchor: '2.2.1', rows: 1, size: '', signoff: 'not-sent', signoffLabel: 'Not sent', signoffSetByRole: null, signoffSetAt: null, rev: 1, openItems: 0, fileName: 'PREVIEW-feature-form-F-2.2.1-01.docx' },
    ],
  };
}

function previewForm(id: string): FeatureForm {
  const req = id === 'F-2.1-01'
    ? [
      { id: 'R-0004', where: 'Register, row 7', source: 'Workshop 1', capability: '2.1 Locker booking', paragraphs: ['A resident shall book a locker for a parcel.', 'The booking shall show:', '- the locker number', '- the time it is held until'], excluded: false, solutionNote: null },
      { id: 'R-0005', where: 'Register, row 8', source: 'BRD 2.2', capability: '2.1 Locker booking', paragraphs: ['The hub shall free a locker that is not used within 48 hours.'], excluded: false, solutionNote: null },
    ]
    : [{ id: 'R-0009', where: 'Register, row 12', source: 'BRD 3.1', capability: '2.2.1 Courier hand-over', paragraphs: ['The courier shall scan each parcel into its locker.'], excluded: false, solutionNote: null }];
  const ids = req.map((r) => r.id);
  return {
    featureId: id, featureName: id === 'F-2.1-01' ? 'Locker booking' : 'Courier hand-over', projectKey: 'PREVIEW', projectName: 'Juniper Row Lockers',
    title: `Feature form: ${id}`, assumedNote: OUTLINE_ASSUMED_NOTE, anchorNote: null, outlineSource: 'default', templateName: null,
    fileName: `PREVIEW-feature-form-${id}.docx`, rowCount: req.length, madeAt: '2026-12-19T09:00:00.000Z',
    footer: 'Made by Document Forge from the requirements register on 19 December 2026. Rules only: no model wrote or changed any of it, and every requirement is word for word as stored.',
    sections: [
      { heading: 'Feature summary', level: 1, kind: 'block', note: null, block: { id: 'summary', facts: [{ label: 'Feature', value: id }, { label: 'Owner (a role or team)', value: 'Resident services product owner' }, { label: 'Sign-off state as recorded', value: 'Sent for sign-off, set by an author on 14 December 2026.' }] } },
      { heading: 'Requirements in this feature', level: 1, kind: 'block', note: null, block: { id: 'requirements', columns: ['Register ID', 'Sheet and row', 'Source', 'Capability', 'Requirement'], rows: req } },
      { heading: 'Future-state process', level: 1, kind: 'block', note: null, block: { id: 'process', note: 'The flow picture and its tech-dev callouts are added when flow files are linked (next release).', flows: [{ cited: 'FL-02', inInventory: true, name: 'Locker booking', ref: 'FL-02', link: 'FL-02-booking.drawio', capability: '2.1', rowIds: ids }], noFlow: [] } },
      { heading: 'What is new against the current system', level: 1, kind: 'block', note: null, block: { id: 'new', items: ids.map((x) => ({ id: x, text: 'Yes', stated: true })) } },
      { heading: 'Assumptions and open questions', level: 1, kind: 'block', note: null, block: { id: 'assumptions', note: 'Highlighted by rules only.', items: id === 'F-2.1-01' ? [{ kind: 'note', rowIds: ['R-0005'], paragraphs: ['Open question: is 48 hours right for large parcels?'], why: 'Notes hold an open question' }] : [] } },
      { heading: 'Size', level: 1, kind: 'block', note: null, block: { id: 'size', text: id === 'F-2.1-01' ? 'M' : 'Not sized yet', sized: id === 'F-2.1-01' } },
      { heading: 'Jira', level: 1, kind: 'block', note: null, block: { id: 'jira', label: `feature-${id}`, featureKey: '', rows: ids.map((x) => ({ id: x, key: '', state: 'not-imported' as const })), note: 'Keys come from the register once a Jira import is recorded.' } },
      { heading: 'Sign-off', level: 1, kind: 'block', note: null, block: { id: 'signoff', sentence: 'Sign-off happens on this form. Document Forge only records the state a person sets.', recorded: 'State recorded in Document Forge: Sent for sign-off.', columns: ['Name', 'Role', 'Decision', 'Date', 'Signature'], emptyRows: 3 } },
    ],
  };
}
