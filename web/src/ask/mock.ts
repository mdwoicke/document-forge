// Canned chat data for VITE_MOCK=1 (the same two projects as api/fixtures.ts). `KITCHEN` holds one of every block and is
// what the widget is looked at with; the longer cases (20 bars, one slice, zeros) sit behind the other questions.
import type { AskAnswer, AskBlock, AskEvent, AskProject, AskRequest, AskSuggestion, AskSuggestions, AskThread, AskTurn } from '@shared/ask.ts';

const PROJECTS: AskProject[] = [
  { key: 'HEFI', name: 'Harborview Eligibility File Intake', description: 'Daily eligibility files from employer groups.', sample: true, docs: 3, items: 186, updatedAt: '2026-12-24T15:00:00Z', standing: '6 of 11 stages approved, now at Documents' },
  { key: 'SCSF', name: 'Saltmarsh Claims Status Feed', description: 'Hourly claims status feed.', sample: false, docs: 0, items: 0, updatedAt: '2026-12-22T15:00:00Z', standing: 'No stage approved yet, now at Intake' },
];

const S = (id: string, category: AskSuggestion['category'], label: string, question: string): AskSuggestion => ({ id, category, label, question });
const every = S('overview.standing', 'overview', 'Where the project stands', 'Where does this project stand?');
const wide = S('requirements.byCapability', 'requirements', 'Busiest capabilities', 'Which capabilities have the most requirements?');
const edge = S('tests.edge', 'tests', 'Latest test run', 'How did the latest test run go?');
const GROUPS: AskSuggestions['groups'] = [
  { category: 'overview', title: 'Where things stand', items: [every, S('overview.attention', 'overview', 'What needs my attention', 'What needs my attention?'), S('overview.size', 'overview', 'How big is this project', 'How big is this project?')] },
  { category: 'sources', title: 'Source documents', items: [S('sources.list', 'sources', 'What it is built from', 'What documents is this built from?'), S('sources.scrub', 'sources', 'Personal data removed', 'What personal data was removed from the documents?')] },
  { category: 'requirements', title: 'Requirements', items: [wide, S('requirements.assumed', 'requirements', 'Requirements that are assumptions', 'Which requirements are assumptions?'), S('requirements.low', 'requirements', 'Low confidence requirements', 'Which requirements are low confidence?')] },
  { category: 'trace', title: 'Coverage and impact', items: [S('trace.untested', 'trace', 'Requirements with no test', 'Which requirements have no test?'), S('trace.coverage', 'trace', 'Coverage summary', 'How much of the project is covered by tests?')] },
  { category: 'questions', title: 'Open questions', items: [S('questions.open', 'questions', 'Questions still open', 'What questions are still open?')] },
  { category: 'risks', title: 'Risks and assumptions', items: [S('risks.top', 'risks', 'Top risks', 'What are the top risks?')] },
  { category: 'tests', title: 'Tests and results', items: [edge, S('tests.failing', 'tests', 'What is failing', 'What is failing?')] },
];

export const KITCHEN: AskBlock[] = [
  { type: 'text', md: '### Harborview is past the halfway mark\n\n**6 of 11 stages** are approved and *Documents* is waiting for a person. The open work sits in three places:\n\n- REQ-012 and REQ-014 rest on an assumption nobody has confirmed.\n- Two tests fail in the latest run, **TC-0004** first.\n- `CAP-2.1` has no owner yet.\n\n1. Answer Q-02 with Enrollment Operations.\n2. Approve the documents.' },
  { type: 'stats', items: [{ label: 'Requirements', value: '26', note: '2 are assumptions', ref: '/p/HEFI/understand' }, { label: 'Tests passing', value: '91%', tone: 'green' }, { label: 'Open questions', value: '4', tone: 'amber' }, { label: 'Failing tests', value: '2', tone: 'red' }] },
  { type: 'stages', items: [
    { stage: 'intake', n: 1, label: 'Intake', state: 'approved' }, { stage: 'understand', n: 2, label: 'Understand', state: 'approved' }, { stage: 'quality', n: 3, label: 'Quality gate', state: 'approved' },
    { stage: 'design', n: 4, label: 'Design', state: 'approved' }, { stage: 'backlog', n: 5, label: 'Backlog', state: 'approved' }, { stage: 'tests', n: 6, label: 'Test cases', state: 'approved' },
    { stage: 'documents', n: 7, label: 'Documents', state: 'awaiting-approval' }, { stage: 'plan', n: 8, label: 'Plan', state: 'ready' }, { stage: 'jira', n: 9, label: 'Jira', state: 'locked' },
    { stage: 'automation', n: 10, label: 'Automation', state: 'stale' }, { stage: 'progress', n: 11, label: 'Test progress', state: 'error' }] },
  { type: 'bars', title: 'Items by kind', data: [{ label: 'Backlog items', value: 74, ref: '/p/HEFI/backlog' }, { label: 'Test cases', value: 48, ref: '/p/HEFI/tests' }, { label: 'Requirements', value: 26, ref: '/p/HEFI/understand' }, { label: 'Data elements and field mappings', value: 21 }, { label: 'Open questions', value: 4, tone: 'amber', note: '2 block a stage' }, { label: 'Defects', value: 0 }] },
  { type: 'ring', title: 'Requirements covered by a test', center: { value: '81%', label: 'covered' }, data: [{ label: 'Covered', value: 21, tone: 'green' }, { label: 'Only partly covered', value: 3, tone: 'amber' }, { label: 'No test', value: 2, tone: 'red', ref: 'REQ-014' }] },
  { type: 'ring', title: 'Requirements by type', data: [{ label: 'Functional', value: 14 }, { label: 'Data', value: 6 }, { label: 'Interface', value: 3 }, { label: 'Security', value: 2 }, { label: 'Reporting', value: 1 }] },
  { type: 'stacked', title: 'Story points by epic', unit: 'points', categories: ['File intake and validation', 'Enrollment load', 'Notices', 'Reporting'], series: [{ label: 'Done', tone: 'green', values: [21, 8, 0, 1] }, { label: 'In progress', values: [5, 13, 3, 0] }, { label: 'On hold', tone: 'amber', values: [0, 2, 5, 0] }] },
  { type: 'line', title: 'Pass rate over the last runs', unit: '%', x: ['1 Dec', '4 Dec', '8 Dec', '11 Dec', '15 Dec', '18 Dec', '22 Dec'], series: [{ label: 'Pass rate', tone: 'green', values: [52, 61, 58, null, 77, 84, 91] }] },
  { type: 'table', title: 'Requirements with no test', columns: [{ key: 'id', label: 'Item', ids: true }, { key: 'title', label: 'Requirement' }, { key: 'pri', label: 'Priority' }, { key: 'stories', label: 'Stories', align: 'right' }, { key: 'by', label: 'Came from', ids: true }], total: 12,
    rows: [{ id: 'REQ-012', title: 'Hold a file when more than 5 percent of its records fail', pri: 'Must have', stories: 3, by: 'CAP-2.1' }, { id: 'REQ-014', title: 'Tell the employer group about a rejected file on the same day', pri: 'Should have', stories: 1, by: 'CAP-3' }, { id: 'REQ-019', title: 'Daily intake summary by 7:00 AM Eastern', pri: 'Must have', stories: 1204, by: null }] },
  { type: 'items', title: 'Waiting for an answer', total: 6, items: [{ id: 'Q-02', kind: 'question', title: 'Who approves a held file outside business hours?', status: 'open', tone: 'amber', note: 'Asked 12 days ago, Enrollment Operations' }, { id: 'REQ-012', kind: 'requirement', title: 'Hold a file when more than 5 percent of its records fail', status: 'approved', tone: 'green' }, { id: 'TC-0004', kind: 'test', title: 'A file with one bad record in ten is held', status: 'failed', tone: 'red' }] },
  { type: 'mermaid', title: 'How a daily file is taken in', code: 'flowchart LR\n  A[Group sends file] --> B{File readable?}\n  B -- yes --> C[Check every record]\n  B -- no --> R[Reject and tell the group]\n  C --> D{More than 5% fail?}\n  D -- no --> E[Load to Ledgerline]\n  D -- yes --> H[Hold for review]' },
  { type: 'quote', text: 'If more than 5 percent of the records in a file fail validation, the whole file is held for review.', docName: 'Harborview eligibility intake BRD v1.2.docx', section: '4 Validation', sentenceIdx: 16, sentenceId: 'd-hv-brd-v1:16' },
  { type: 'callout', tone: 'amber', md: '**Two requirements rest on an assumption.** Confirm them before you approve Documents.' },
  { type: 'callout', tone: 'green', md: 'Every must-have requirement has at least one story.' },
];

const REFS: AskAnswer['refs'] = [
  { id: 'REQ-012', kind: 'requirement', title: 'Hold a file when more than 5 percent of its records fail' },
  { id: 'screen:documents', kind: 'screen', title: 'Documents', route: '/p/HEFI/documents' },
  { id: 'screen:tests', kind: 'screen', title: 'Test cases', route: '/p/HEFI/tests' },
];
const NAMES = ['File intake', 'Record validation', 'Enrollment load', 'Holds and review', 'Notices to employer groups', 'Daily intake summary', 'Audit trail', 'Access control', 'Error correction', 'Retention', 'Member lookup', 'Late files', 'Duplicate files', 'Dependents', 'Terminations', 'Plan changes', 'Effective dates', 'Address changes', 'Monitoring', 'Support desk'];
const BLOCKS: Record<string, AskBlock[]> = {
  [every.id]: KITCHEN,
  [wide.id]: [{ type: 'text', md: 'File intake carries the most requirements.' }, { type: 'bars', title: 'Requirements by capability', unit: 'requirements', data: NAMES.map((label, i) => ({ label, value: Math.round(64 / (i + 1)), ref: `CAP-${i + 1}` })) }],
  [edge.id]: [
    { type: 'ring', title: 'Latest run', data: [{ label: 'Passed', value: 48, tone: 'green' }, { label: 'Failed', value: 0, tone: 'red' }] },
    { type: 'ring', title: 'Defects', data: [] }, { type: 'bars', title: 'Defects by severity', data: [{ label: 'High', value: 0 }, { label: 'Low', value: 0 }] },
    { type: 'line', title: 'Passed and failed by run', x: Array.from({ length: 24 }, (_, i) => `Run ${i + 1}`), series: [{ label: 'Passed', tone: 'green', values: Array.from({ length: 24 }, (_, i) => 12 + Math.round(i * 1.5)) }, { label: 'Failed', tone: 'red', values: Array.from({ length: 24 }, (_, i) => Math.max(0, 14 - i)) }] },
    { type: 'line', title: 'One run so far', x: ['Run 1'], series: [{ label: 'Passed', values: [12] }] },
    { type: 'table', columns: [{ key: 'a', label: 'Nothing here' }], rows: [] },
    { type: 'mermaid', title: 'A drawing with a mistake', code: 'flowchart LR\n  A[ --> ' },
  ],
};

const kept: Record<string, AskTurn[]> = JSON.parse(sessionStorage.getItem('ask.mock.kept') ?? '{}'); // a reload keeps the conversation, as the server does
const keep = () => sessionStorage.setItem('ask.mock.kept', JSON.stringify(kept));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let n = 0;

export const projects = async () => { await wait(150); return PROJECTS; };
export async function suggestions(projectKey: string): Promise<AskSuggestions> {
  await wait(250);
  if (projectKey !== 'HEFI') return { projectKey, starters: [], groups: [], model: { available: true, label: 'Claude' } };
  return { projectKey, starters: [every, GROUPS[0].items[1], wide, GROUPS[3].items[0], edge], groups: GROUPS, model: localStorage.getItem('ask.mock.offline') ? { available: false, notice: 'No model is connected, so typed questions show the closest data. Ready-made questions work as usual.' } : { available: true, label: 'Claude' } };
}
export const thread = async (projectKey: string): Promise<AskThread> => { await wait(200); return { projectKey, turns: kept[projectKey] ?? [] }; };
export const clear = async (projectKey: string) => { await wait(120); kept[projectKey] = []; keep(); };

/** The stream as the server sends it, cut at awkward places. A question with "break" in it ends in an error, "drop" ends with no answer. */
export function answer(key: string, body: AskRequest, signal: AbortSignal): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const instant = !!body.suggestionId && !body.about;
  const offline = !!localStorage.getItem('ask.mock.offline');
  return new ReadableStream<Uint8Array>({
    async start(c) {
      signal.addEventListener('abort', () => c.error(new DOMException('Stopped', 'AbortError')));
      const send = (e: AskEvent) => { if (signal.aborted) return; const b = enc.encode(`${JSON.stringify(e)}\n`); c.enqueue(b.slice(0, 9)); c.enqueue(b.slice(9)); };
      const started = Date.now();
      if (!instant) {
        for (const [step, text] of [['plan', 'Choosing what to read'], ['read', 'Reading 3 parts of the project'], ['write', 'Writing the answer']] as const) { send({ type: 'status', step, text }); send({ type: 'ping' }); await wait(1100); }
      }
      if (signal.aborted) return;
      if (/\bdrop\b/i.test(body.question)) { c.close(); return; }
      if (/\bbreak\b/i.test(body.question)) { send({ type: 'error', message: 'The model took too long to answer. Please try again.' }); c.close(); return; }
      const at = new Date().toISOString();
      const id = `ans-${started}-${++n}`;
      const a: AskAnswer = {
        id, question: body.question, blocks: BLOCKS[body.suggestionId ?? ''] ?? [{ type: 'text', md: 'The rule comes from REQ-012: a file is held when more than **5 percent** of its records fail. The test for it, TC-0004, fails in the latest run.' }, KITCHEN[11]], refs: REFS,
        followUps: ['Which requirements have no test?', 'What are the top risks?', 'Who decides whether a held file is loaded?'], mode: instant ? 'instant' : offline ? 'fallback' : 'model', ...(instant || offline ? {} : { model: 'Claude' }),
        sources: ['Stages and approvals (11 stages)', 'Item counts (186 items)', 'Latest test run (48 results)'], durationMs: instant ? 14 : Date.now() - started, at, ...(offline && !instant ? { notice: 'No model is connected, so this shows the data closest to your question.' } : {}),
      };
      const userTurn: AskTurn = { id: `u-${id}`, role: 'user', text: body.question, ...(body.about ? { about: body.about } : {}), at };
      const assistantTurn: AskTurn = { id: `a-${id}`, role: 'assistant', answer: a, at };
      kept[key] = [...(kept[key] ?? []), userTurn, assistantTurn]; keep();
      send({ type: 'answer', answer: a, userTurn, assistantTurn });
      if (!signal.aborted) c.close();
    },
  });
}
