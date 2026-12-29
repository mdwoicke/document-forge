import { describe, expect, it } from 'vitest';
import type { NotSuitedReason } from '../../../shared/quickfire.ts';
import { addDays, addWorkdays, daysBetween, say, weekday, workdaysBetween } from './dates.ts';
import { HEFI_QUESTIONS, HEFI_REQS } from './hefi-fixture.ts';
import { alternatives, readQuestion, readRequirements, type Draft, type RuleReq } from './rules.ts';

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const read = (id: string) => { const q = HEFI_QUESTIONS.find((x) => x[0] === id)!; return readQuestion(q[1], HEFI_REQS.filter((r) => q[2].includes(r.id))); };
const draft = (id: string): Draft => { const v = read(id); if (!('draft' in v)) throw new Error(`${id}: ${v.reason}`); return v.draft; };
const reason = (text: string) => { const v = readQuestion(text); return 'reason' in v ? v.reason : 'card'; };
const req = (statement: string, notes: string[] = []): RuleReq => ({ id: 'REQ-001', statement, notes });

describe('dates of the worked examples', () => {
  it('knows its weekdays and crosses weekends', () => {
    expect(weekday('2027-03-05')).toBe('Friday');
    expect(addWorkdays('2027-03-05', 1)).toBe('2027-03-08');
    expect(addWorkdays('2027-03-05', 6)).toBe('2027-03-15');
    expect(addWorkdays('2027-03-06', 1)).toBe('2027-03-08'); // from a Saturday
    expect(workdaysBetween('2027-03-05', '2027-03-08')).toBe(1);
    expect(daysBetween('2027-03-05', '2027-06-04')).toBe(91);
    expect(addDays('2027-02-28', 1)).toBe('2027-03-01'); // 2027 is no leap year
    expect(say('2027-03-08', false)).toBe('Monday 8 March');
  });
});

describe('questions of the sample project', () => {
  it('works out the 90 day case both ways', () => {
    const d = draft('Q-19');
    expect(d.example).toBe('A file is received on Friday 5 March 2027 and processed on Monday 8 March. One of its records has a coverage effective date of Friday 4 June 2027.');
    expect(d.readings.A).toMatchObject({ label: 'From the date of receipt', result: 'The record is rejected' });
    expect(d.readings.A.example).toContain('91 days after receipt');
    expect(d.readings.B).toMatchObject({ label: 'From the date of processing', result: 'The record passes this check' });
    expect(d.readings.B.example).toContain('88 days after processing');
    expect(d.exampleNote).toContain('REQ-023');
  });
  it('tries "every file" against "accepted files only" on a rejected file', () => {
    const d = draft('Q-04');
    expect(d.example).toBe('In the first release, a file arrives and is rejected.');
    expect(d.readings.A.result).toBe('The rejected file gets an acknowledgement');
    expect(d.readings.B.result).toBe('The rejected file gets no acknowledgement');
    expect(d.readings.B.answer).toBe('Only accepted files get an acknowledgement in the first release. A rejected file gets none.');
  });
  it('refuses the rest, with the right reason', () => {
    const open = HEFI_QUESTIONS.filter((q) => q[3] !== 'answered');
    const cards = open.filter((q) => 'draft' in read(q[0])).map((q) => q[0]);
    expect(cards).toEqual(['Q-04', 'Q-19']);
    const why = Object.fromEntries(open.flatMap((q): [string, NotSuitedReason][] => { const v = read(q[0]); return 'reason' in v ? [[q[0], v.reason]] : []; }));
    expect(why).toMatchObject({ 'Q-01': 'several', 'Q-10': 'supply', 'Q-18': 'several', 'Q-23': 'fact', 'Q-25': 'untestable', 'Q-28': 'supply' });
  });
});

describe('reading a question', () => {
  it('finds both sides of an "or"', () => {
    expect(alternatives('Should the code be sent by text or by e-mail')).toEqual({ a: 'by text', b: 'by e-mail' });
    expect(alternatives('Due Monday 6 pm, or end of day Monday')).toEqual({ a: 'Due Monday 6 pm', b: 'end of day Monday' });
    const v = readQuestion('Should the notice be red or blue?');
    expect('draft' in v && v.draft.readings.A.answer).toBe('Red, not blue.');
    expect('draft' in v && v.draft.example).toBeUndefined(); // two readings, no example it could stand behind
  });
  it('says why a question is not a card', () => {
    expect(reason('Should it be red, amber or green?')).toBe('choices');
    expect(reason('What is the limit? Who sets it?')).toBe('several');
    expect(reason('Who approves the file, and by when?')).toBe('several');
    expect(reason('Who approves the file?')).toBe('supply');
    expect(reason('How long is the history kept?')).toBe('supply');
    expect(reason('Is a paper code allowed?')).toBe('fact');
    expect(reason('Which languages are the text messages in?')).toBe('fact');
    expect(reason('Should the system check the total, and reject the file when it is wrong?')).toBe('several');
    expect(reason('Tell us about the retention period.')).toBe('unclear');
    expect(reason('')).toBe('unclear');
  });
  it('gives a permission two plain readings and no example', () => {
    const v = readQuestion('May a courier see the name of a resident?');
    expect('draft' in v && v.draft).toMatchObject({ prompt: 'May a courier see the name of a resident?', readings: { A: { label: 'Yes' }, B: { label: 'No' } } });
  });
});

describe('requirements of the sample project', () => {
  const cards = readRequirements(HEFI_REQS);
  const by = (id: string) => cards.find((c) => c.requirementIds.includes(id))!;
  it('deals ten cards, one for each boundary', () => {
    expect(cards.map((c) => c.requirementIds[0])).toEqual(['REQ-002', 'REQ-006', 'REQ-007', 'REQ-008', 'REQ-022', 'REQ-025', 'REQ-027', 'REQ-049', 'REQ-074', 'REQ-088']);
    expect(new Set(cards.map((c) => c.key)).size).toBe(cards.length);
  });
  it('puts requirements with the same words on one card', () => {
    expect(by('REQ-049').requirementIds).toEqual(['REQ-049', 'REQ-050', 'REQ-051', 'REQ-052', 'REQ-053']);
    expect(by('REQ-049').prompt).toBe('An eligibility update arrives on Friday at 18:00. Is it due by Monday at 18:00, or by the end of Monday?');
  });
  it('gets the arithmetic right', () => {
    expect(by('REQ-007').readings.A.label).toBe('200,000,000 bytes (decimal)');
    expect(by('REQ-007').readings.B.label).toBe('209,715,200 bytes (binary)');
    expect(by('REQ-007').example).toContain('205,000,000 bytes'); // between the two
    expect(by('REQ-074').readings.A.example).toContain('day 30');
    expect(by('REQ-074').readings.B.example).toContain('day 31');
    expect(by('REQ-088').readings.A.example).toBe('42 calendar days have passed.');
    expect(by('REQ-088').readings.B.example).toBe('30 working days have passed.');
  });
  it('keeps to its rules on other wording', () => {
    const one = readRequirements([req('The system shall answer each request within 12 working days of receipt.')])[0];
    expect(one.readings.A.label).toBe('The same time on the 12th working day');
    expect(one.example).toContain('Tuesday 23 March');
    expect(readRequirements([req('Files larger than 200 MB shall be rejected.')])).toEqual([]); // nobody noted that MB is vague
    expect(readRequirements([req('The report shall be sent by end of day.')])[0].readings.B.label).toBe('Midnight');
    expect(readRequirements([req('The report shall be sent within 10 days.')])[0].readings.A.result).toBe('Late');
    expect(readRequirements([req('The system shall load the file.')])).toEqual([]);
  });
});

it('never deals two readings with the same result, label or answer, or an answer that reads as an assumption', () => {
  const all: Draft[] = [...readRequirements(HEFI_REQS), ...HEFI_QUESTIONS.flatMap((q) => { const v = read(q[0]); return 'draft' in v ? [v.draft] : []; })];
  expect(all.length).toBeGreaterThan(11);
  for (const { readings: { A, B }, example } of all) {
    expect(words(A.label)).not.toBe(words(B.label));
    expect(words(A.answer)).not.toBe(words(B.answer));
    expect(!!A.result && !!B.result && !!A.example && !!B.example).toBe(!!example);
    if (example) expect(words(A.result!)).not.toBe(words(B.result!));
    for (const r of [A, B]) { expect(r.answer).not.toMatch(/^accepted as/i); expect([r.label, r.example, r.result, r.answer].filter(Boolean).join(' ')).not.toMatch(/undefined|NaN|\u2014/); }
  }
});
