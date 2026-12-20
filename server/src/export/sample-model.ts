// A hand-made document covering every block type, used by the exporter tests.
import type { DocModel } from '../../../shared/types.ts';

export function sampleModel(): DocModel {
  const filler = Array.from({ length: 14 }, (_, i) => ({
    id: `x:p:fill-${i}`, t: 'p' as const,
    text: `Paragraph ${i + 1} describes how the intake service treats each weekly eligibility file, so the section runs long enough to spill onto another page in every export format.`,
  }));
  return {
    type: 'tech-spec', title: 'Technical Specification', projectId: 'prj-elig', version: 3, generatedAt: '2027-01-04T09:00:00.000Z',
    stale: false, staleRefs: [], stats: { cited: 3, assumptions: 3, edited: 0 },
    blocks: [
      { id: 'x:h:purpose', t: 'h', level: 1, text: 'Purpose and Scope' },
      { id: 'x:p:purpose', t: 'p', text: 'This specification describes the weekly eligibility file intake.', refs: ['REQ-001', 'REQ-002'] },
      { id: 'x:p:assume', t: 'p', text: 'The employer group sends one full file each week.', assumption: true, refs: ['RSK-02'] },
      ...filler,
      { id: 'x:h:rules', t: 'h', level: 1, text: 'Validation Rules' },
      { id: 'x:h:record', t: 'h', level: 2, text: 'Record Checks' },
      { id: 'x:list:rules', t: 'list', items: [{ text: 'Member ID must be 9 alphanumeric characters.', refs: ['REQ-003'] }, { text: 'Gender code is F, M or U.', assumption: true }] },
      { id: 'x:h:dob', t: 'h', level: 3, text: 'Date of Birth' },
      { id: 'x:list:steps', t: 'list', ordered: true, items: [{ text: 'Parse the date.' }, { text: 'Reject future dates.' }] },
      { id: 'x:h:elements', t: 'h', level: 1, text: 'Data Elements' },
      {
        id: 'x:table:de', t: 'table', columns: ['ID', 'Element', 'Type | Length'],
        rows: [
          { cells: ['DE-002', 'Member ID', 'Text | 9'], refs: ['DE-002'] },
          { cells: ['DE-006', 'Gender Code', 'Text | 1'], refs: ['DE-006'], assumption: true, tag: 'NEW' },
          ...Array.from({ length: 40 }, (_, i) => ({ cells: [`DE-1${String(i).padStart(2, '0')}`, `Filler element ${i + 1}`, 'Text | 10'] })),
        ],
      },
      { id: 'x:h:flows', t: 'h', level: 1, text: 'Process Flow' },
      { id: 'x:mermaid:flw', t: 'mermaid', code: 'flowchart LR\n  a["Deliver file"] --> b["Validate - NEW"]', flowId: 'FLW-01', refs: ['FLW-01'] },
      { id: 'x:h:questions', t: 'h', level: 1, text: 'Assumptions and Open Questions' },
      { id: 'x:callout:q', t: 'callout', tone: 'question', text: 'Q-01: Should a file be rejected when many records fail? (to Enrollment Operations Lead).', refs: ['Q-01'] },
      { id: 'x:callout:a', t: 'callout', tone: 'assumption', text: 'Business days follow the employer group calendar.' },
      { id: 'x:callout:r', t: 'callout', tone: 'risk', text: 'Late file delivery would delay the acknowledgement.', refs: ['RSK-01'] },
      { id: 'x:callout:i', t: 'callout', tone: 'info', text: 'No interfaces have been identified yet. They are produced by the Design stage.' },
    ],
  };
}

export const SAMPLE_H1 = ['Purpose and Scope', 'Validation Rules', 'Data Elements', 'Process Flow', 'Assumptions and Open Questions'];
