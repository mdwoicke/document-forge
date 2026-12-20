// The plain-words reader: each phrasing it handles, several instructions in one request, fuzzy names, and what it
// cannot read going to notUnderstood.
import { describe, expect, it } from 'vitest';
import type { FlowData, FlowStep } from '../../../shared/types.ts';
import { clauses, parseRequest } from './parse.ts';

const st = (id: string, lane: string, laneType: FlowStep['laneType'], label: string, next: FlowStep['next'], kind: FlowStep['kind'] = 'step'): FlowStep =>
  ({ id, lane, laneType, label, kind, change: 'unchanged', next });
const FLOW: FlowData = {
  state: 'future', description: 'x',
  steps: [
    st('s1', 'Employer Group', 'people', 'Deliver weekly file', [{ to: 's2' }], 'start'),
    st('s2', 'Intake Service', 'system', 'Pick up new file', [{ to: 's3' }]),
    st('s3', 'Intake Service', 'system', 'Header and trailer valid?', [{ to: 's4', label: 'Yes' }, { to: 's7', label: 'No' }], 'decision'),
    st('s4', 'Eligibility Team', 'process', 'Manual review of exceptions', [{ to: 's5' }]),
    st('s5', 'Intake Service', 'system', 'Load valid records', [{ to: 's6' }]),
    st('s6', 'Gateway', 'system', 'Send acknowledgement', [], 'end'),
    st('s7', 'Intake Service', 'system', 'Reject the file', [], 'error'),
  ],
};
const read = (t: string) => parseRequest(FLOW, t);

describe('plain-words reader', () => {
  it('rename X to Y, with quotes and any case', () => {
    expect(read('Rename "pick up new file" to "Collect the file"')).toEqual({ edits: [{ op: 'rename', step: 's2', label: 'Collect the file' }], notUnderstood: [] });
    // the quoted old name holds the word 'to' itself
    expect(read('Rename "Send acknowledgement" to "Send acknowledgement to the group"').edits).toEqual([{ op: 'rename', step: 's6', label: 'Send acknowledgement to the group' }]);
    expect(read('change Load valid records to load accepted records').edits).toEqual([{ op: 'rename', step: 's5', label: 'Load accepted records' }]);
  });

  it('add X after Y in lane Z, the lane before or after the position', () => {
    expect(read('Add a check for duplicate files after the file is picked up, in the Gateway lane').edits)
      .toEqual([{ op: 'add-step', label: 'Check for duplicate files', lane: 'Gateway', laneType: 'system', after: 's2' }]);
    expect(read('add Scan for viruses in the gateway lane after pick up new file').edits[0]).toMatchObject({ label: 'Scan for viruses', lane: 'Gateway', after: 's2' });
    // no lane named: the lane of the step it follows
    expect(read('add Log receipt after Pick up new file').edits[0]).toMatchObject({ lane: 'Intake Service', laneType: 'system' });
    // a lane nobody has yet is made, by the name given
    expect(read('add Approve exceptions after manual review in the Supervisors lane').edits[0]).toMatchObject({ lane: 'Supervisors', after: 's4' });
  });

  it('add X between Y and Z, and before Z', () => {
    expect(read('insert Validate each record between header and trailer valid and load valid records').edits)
      .toEqual([{ op: 'add-step', label: 'Validate each record', lane: 'Intake Service', laneType: 'system', after: 's3', before: 's5' }]);
    expect(read('add Notify the employer before reject the file').edits[0]).toMatchObject({ op: 'add-step', after: 's3', before: 's7' });
    expect(read('add a decision Duplicate? after pick up new file').edits[0]).toMatchObject({ label: 'Duplicate?', kind: 'decision' });
  });

  it('move X to [lane] Z', () => {
    expect(read('move manual review to the Intake Service lane').edits).toEqual([{ op: 'move-lane', step: 's4', lane: 'Intake Service', laneType: 'system' }]);
    expect(read('Move send acknowledgement to lane intake').edits[0]).toMatchObject({ op: 'move-lane', step: 's6', lane: 'Intake Service' });
  });

  it('send/route X to Y, and X goes to Y instead of Z', () => {
    expect(read('Send pick up new file to load valid records').edits).toEqual([{ op: 'reroute', from: 's2', to: 's5' }]);
    expect(read('Header and trailer valid goes to Send acknowledgement instead of manual review').edits)
      .toEqual([{ op: 'reroute', from: 's3', to: 's6', replaces: 's4' }]);
  });

  it('remove/drop/delete X', () => {
    for (const t of ['remove the manual review step', 'Drop manual review', 'delete "Manual review of exceptions"']) {
      expect(read(t).edits).toEqual([{ op: 'remove-step', step: 's4' }]);
    }
  });

  it('finds the lane after a step name holding "in" and a comma, and prefers the one name that starts with the words typed', () => {
    const f: FlowData = { ...FLOW, steps: [
      st('a1', 'SXG', 'system', 'Place file in /vcdp/enroll/in', [{ to: 'a2' }], 'start'),
      st('a2', 'EIS', 'system', 'Write file-level acknowledgement within 30 minutes', [{ to: 'a3' }]),
      st('a3', 'EIS', 'system', 'Write file-level rejection acknowledgement', [], 'end'),
    ] };
    expect(parseRequest(f, 'Add Scan for viruses after place file in /vcdp/enroll/in, in the SXG lane').edits[0]).toMatchObject({ lane: 'SXG', after: 'a1' });
    expect(parseRequest(f, 'remove write file-level acknowledgement').edits).toEqual([{ op: 'remove-step', step: 'a2' }]);
  });

  it('several instructions joined by and, ; and full stops', () => {
    const r = read('Rename pick up new file to Collect file and drop the manual review step; move send acknowledgement to the intake service lane. Add Archive file after load valid records');
    expect(r.edits.map((e) => e.op)).toEqual(['rename', 'remove-step', 'move-lane', 'add-step']);
    expect(r.notUnderstood).toEqual([]);
    expect(clauses('add A between B and C and remove D')).toEqual(['add A between B and C', 'remove D']);
  });

  it('puts what it cannot read in notUnderstood, never guessing', () => {
    const r = read('Route the file through the gateway and drop the manual review step. Make it faster');
    expect(r.edits).toEqual([{ op: 'remove-step', step: 's4' }]);
    expect(r.notUnderstood).toHaveLength(2);
    expect(r.notUnderstood[0]).toContain('Route the file through the gateway');
    expect(read('remove the payroll export').notUnderstood[0]).toContain("No step called 'payroll export'");
    // trailing words that are not part of any step name are not guessed away
    expect(read('remove manual review and make it faster')).toMatchObject({ edits: [] });
    // a name matching two steps equally is not guessed
    expect(read('remove file').notUnderstood[0]).toMatch(/could mean/);
  });
});
