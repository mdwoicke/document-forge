// The built-in reader: precise rather than plentiful. An answer, a requirement change and a point left open are each
// found; an unrelated chat line is not, and a question the meeting left open gets no answer. Invented data only.
import { describe, expect, test } from 'vitest';
import { asAnswer, quantities, readMeetings, summaryOf, terms, type MeetingInput, type Targets } from './read.ts';

const targets: Targets = {
  questions: [
    { id: 'Q-01', text: 'How soon must the acknowledgement file be returned after an inbound eligibility file is received?', addressedTo: 'Integration Platform Lead', state: 'open' },
    { id: 'Q-02', text: 'What should happen to duplicate member records in the same eligibility file?', addressedTo: 'Enrollment Operations Manager', state: 'open' },
    { id: 'Q-03', text: 'Which encryption standard applies to the SFTP transfer?', addressedTo: 'Security Officer', state: 'open' },
    { id: 'Q-04', text: 'How many retry attempts are made when the clearinghouse connection drops?', addressedTo: 'Integration Platform Lead', state: 'assumed', assumed: 'Three retry attempts, five minutes apart.' },
  ],
  requirements: [
    { id: 'REQ-001', statement: 'The system shall return an acknowledgement file within 2 hours of receipt of the inbound eligibility file.', actor: 'Integration Platform Lead', assumption: false },
    { id: 'REQ-002', statement: 'The system shall validate the termination date format of each member record in the eligibility file.', actor: 'Enrollment Operations Manager', assumption: false },
    { id: 'REQ-003', statement: 'The system shall encrypt every outbound file with the agreed key.', assumption: false },
  ],
};

let n = 0;
const meeting = (lines: [string | undefined, string][], date = '2026-12-09'): MeetingInput => ({
  docId: 'doc_m', docName: 'Weekly sync.vtt', date,
  sentences: lines.map(([speaker, text], i) => ({ id: `doc_m_v1:${i}`, docId: 'doc_m', docName: 'Weekly sync.vtt', idx: i, hash: `h${n++}`, text, kind: 'prose', sectionPath: [], speaker, at: `00:0${i}:00` })),
});

const CALL = meeting([
  ['[Speaker 1]', 'Morning everyone, can you all hear me?'],
  ['[Speaker 2]', "Let's start with the acknowledgement window for inbound eligibility files."],
  ['[Speaker 1]', 'We agreed the acknowledgement file goes back within 30 minutes of receipt, not 2 hours.'],
  ['[Speaker 2]', 'On duplicate member records in the same file, we will reject the duplicate member record and keep the first one.'],
  ['[Staff: Data Lead]', "For the termination date format of each member record, I'm not sure yet; I need to check with the employer group team."],
  ['[Speaker 2]', 'Okay, we agreed to meet again on Thursday, same time.'],
  ['[Speaker 1]', 'The encryption standard for the SFTP transfer is still open, we will come back to it.'],
]);

describe('the built-in reader', () => {
  const found = readMeetings([CALL], targets);
  const of = (kind: string, id?: string) => found.filter((f) => f.kind === kind && (id === undefined || f.target?.id === id));

  test('an answer to an open question is found, citing the sentence and the question asked before it', () => {
    const a = of('answer-question', 'Q-01');
    expect(a).toHaveLength(1);
    expect(a[0].proposed).toBe('We agreed the acknowledgement file goes back within 30 minutes of receipt, not 2 hours.');
    expect(a[0].cites.map((c) => c.idx)).toEqual([1, 2]);
    expect(a[0].cites[1].speaker).toBe('[Speaker 1]');
    expect(['high', 'medium']).toContain(a[0].confidence);
    expect(of('answer-question', 'Q-02')).toHaveLength(1);
    expect(summaryOf(a[0])).toMatch(/^Answer Q-01: We agreed/);
  });

  test('a requirement value change is found, with the current wording kept for a before and after view', () => {
    const e = of('edit-requirement', 'REQ-001');
    expect(e).toHaveLength(1);
    expect(e[0].current).toBe(targets.requirements[0].statement);
    expect(e[0].proposed).toBe('The system shall return an acknowledgement file within 30 minutes of receipt of the inbound eligibility file.');
    expect(e[0].confidence).toBe('high');
    expect(e[0].why).toContain('it is not 2 hours');
  });

  test('a point left open that no question covers becomes a new question for the speaker\'s role', () => {
    const q = of('new-question');
    expect(q).toHaveLength(1);
    expect(q[0]).toMatchObject({ addressedTo: 'Data Lead', relatedId: 'REQ-002' });
    expect(q[0].proposed).toMatch(/^Left open in the meeting on 9 December 2026: For the termination date format/);
  });

  test('an unrelated chat line and a question the meeting left open get nothing', () => {
    expect(found.some((f) => f.cites.some((c) => c.idx === 0 || c.idx === 5))).toBe(false);
    expect(of('answer-question', 'Q-03')).toHaveLength(0);
    expect(of('new-question').some((f) => f.cites.some((c) => c.idx === 6))).toBe(false);
    expect(found).toHaveLength(4);
  });

  test('a working assumption confirmed in a meeting is proposed for confirmation', () => {
    const f = readMeetings([meeting([['[Speaker 3]', 'We confirmed three retry attempts when the clearinghouse connection drops, five minutes apart.']])], targets);
    expect(f.filter((x) => x.kind === 'confirm-assumption').map((x) => x.target?.id)).toEqual(['Q-04']);
  });

  test('an answer later reopened in the same meeting is not proposed', () => {
    const f = readMeetings([meeting([
      ['[Speaker 1]', 'We agreed duplicate member records in the same file are rejected.'],
      ['[Speaker 2]', 'Actually, for duplicate member records in the same file we need to check with the employer group team first.'],
    ])], targets);
    expect(f.filter((x) => x.kind === 'answer-question')).toHaveLength(0);
  });

  test('a sentence that names the question id is enough', () => {
    const f = readMeetings([meeting([['[Speaker 1]', 'On Q-03 we agreed AES-256 with keys rotated yearly.']])], targets);
    expect(f.filter((x) => x.kind === 'answer-question').map((x) => [x.target?.id, x.confidence])).toEqual([['Q-03', 'high']]);
  });
});

describe('helpers', () => {
  test('terms drop filler, numbers and placeholders; quantities read units and what was negated', () => {
    expect([...terms('[Staff: Data Lead] said the acknowledgement files, not 2 hours')]).toEqual(['acknowledg', 'file', 'hour']);
    expect(quantities('within 30 minutes of receipt, not 2 hours').map((q) => [q.text, q.family, q.base, q.negated])).toEqual([['30 minutes', 'time', 30, false], ['2 hours', 'time', 120, true]]);
    expect(quantities('thirty minutes')[0].base).toBe(30);
    expect(asAnswer('So, okay, yes we will reject it.')).toBe('We will reject it.');
  });
  test('rates, a bare amount said to be wrong, and limits that are not negations', () => {
    expect(quantities('no more than 40 transactions per second, not 35').map((q) => [q.text, q.family, q.base, q.negated])).toEqual([['40 transactions per second', 'rate', 40, false], ['35', 'rate', 35, true]]);
    expect(quantities('more than 5% of records').map((q) => q.negated)).toEqual([false]);
    expect(quantities('20 tps')[0].family).toBe('rate');
  });
  test('a changed rate is proposed for the requirement that states the old one, and a new question goes to a person, not a system', () => {
    const t: Targets = {
      questions: [{ id: 'Q-09', text: 'Is the online update limit 40 transactions per second or 35?', addressedTo: 'Platform Owner', state: 'open' }],
      requirements: [
        { id: 'REQ-020', statement: 'Loads through the partner online service shall run at no more than 35 transactions per second.', actor: 'EIS', assumption: false },
        { id: 'REQ-021', statement: 'The system shall reject the whole file when more than 5% of its member records fail validation.', actor: 'EIS', assumption: false },
      ],
    };
    const found = readMeetings([meeting([
      ['[Speaker 1]', 'So we agreed the partner online service runs at no more than 40 transactions per second, not 35.'],
      ['[Speaker 2]', 'The whole file is rejected when more than 5% of its member records fail validation.'],
      ['[Speaker 2]', 'It is still open whether the 5% should count change records too; I need to check with the data team.'],
    ])], t);
    const edit = found.find((f) => f.kind === 'edit-requirement');
    expect(edit?.target?.id).toBe('REQ-020');
    expect(edit?.proposed).toBe('Loads through the partner online service shall run at no more than 40 transactions per second.');
    expect(edit?.confidence).toBe('high');
    const ask = found.find((f) => f.kind === 'new-question');
    expect(ask?.relatedId).toBe('REQ-021');
    expect(ask?.addressedTo).toBe('Business owner');
  });
});
