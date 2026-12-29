// VITE_MOCK=1 only: a small table kept in memory, so the screen can be opened without a server. The deciding itself is
// the real thing (shared/ruleplay.ts).
import { conflictSentence, defaultMember, evaluate, findTrouble, type DraftResult, type ModelOffer, type PlayField, type PlayRule, type Playground, type RulePatch, type SaveCaseBody, type Trouble } from '@shared/ruleplay.ts';

const fields: PlayField[] = [
  { key: 'effective', label: 'Coverage effective date', type: 'date-offset', scope: 'member', default: 14, min: -180, max: 180, step: 1, reference: 'the date the file is processed', requirementIds: ['REQ-023', 'REQ-061', 'REQ-062'] },
  { key: 'maintenance', label: 'Maintenance type code', type: 'enum', scope: 'member', default: 'addition', options: [{ value: 'addition', label: 'Addition' }, { value: 'change', label: 'Change' }, { value: 'termination', label: 'Termination' }], requirementIds: ['REQ-061', 'REQ-062'] },
];
const row = (id: string, statement: string, outcome: PlayRule['outcome'], when: PlayRule['when']): PlayRule => ({ id: `${id}-R1`, requirementId: id, statement, sources: [], when, outcome, scope: 'member', origin: 'rules', status: 'proposed', questions: [], knownConflicts: [] });
let rules: PlayRule[] = [
  row('REQ-023', 'The system shall reject a record whose coverage effective date is more than 90 days after the date the file is processed.', 'reject', [{ field: 'effective', op: '>', value: 90 }]),
  row('REQ-061', 'The system shall hold an addition whose coverage effective date is more than 60 days in the past for manual review.', 'review', [{ field: 'maintenance', op: '=', value: 'addition' }, { field: 'effective', op: '<', value: -60 }]),
  row('REQ-062', 'The system shall load changes with a future coverage effective date when received.', 'accept', [{ field: 'maintenance', op: '=', value: 'change' }, { field: 'effective', op: '>', value: 0 }]),
];
let cases: Playground['cases'] = [];
const view = (key: string): Playground => {
  const n = (s: PlayRule['status']) => rules.filter((r) => r.status === s).length;
  return { projectKey: key, state: 'ready', requirements: 3, fields, rules, cases, counts: { drafted: rules.length - n('dismissed'), confirmed: n('confirmed'), proposed: n('proposed'), dismissed: n('dismissed'), changed: 0, file: 0 }, skipped: [], notes: ['Sample data kept in this browser tab only.'] };
};
export const get = async (key: string) => view(key);
export const model = async (): Promise<ModelOffer> => ({ available: false, notice: 'No model is connected.' });
export const draft = async (key: string): Promise<DraftResult> => ({ playground: view(key), added: 0, kept: rules.length, dropped: 0, message: 'The sample rules are already drafted.' });
export const patch = async (key: string, id: string, p: RulePatch) => {
  rules = rules.map((r) => (r.id !== id ? r : p.action === 'edit' ? { ...r, when: p.when, outcome: p.outcome, note: p.note, origin: 'person', status: p.confirm ? 'confirmed' : 'proposed' } : { ...r, status: p.action === 'confirm' ? 'confirmed' : p.action === 'dismiss' ? 'dismissed' : 'proposed' }));
  return view(key);
};
export const save = async (key: string, body: SaveCaseBody) => {
  const member = { ...defaultMember(fields), ...body.member }; const e = evaluate(member, rules); const c = e.conflicts[0]; const by = (id: string) => rules.find((r) => r.id === id)!;
  cases = [{ id: `case-${cases.length + 1}`, member, outcome: e.outcome, conflict: !!c, fired: [], ...(c ? { pair: [c.a, c.b] as [string, string], explanation: conflictSentence(by(c.a), by(c.b), fields) } : {}), savedBy: 'an author', savedAt: new Date().toISOString(), auto: !!body.auto, stillHolds: true }, ...cases];
  return { added: 1, playground: view(key) };
};
export const remove = async (key: string, id: string) => { cases = cases.filter((c) => c.id !== id); return view(key); };
export const ask = async (key: string, id: string) => { cases = cases.map((c) => (c.id === id ? { ...c, questionId: 'Q-99' } : c)); return { questionId: 'Q-99', playground: view(key) }; };
export const trouble = async (): Promise<Trouble> => findTrouble(fields, rules);
