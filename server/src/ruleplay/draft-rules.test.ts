import { describe, expect, it } from 'vitest';
import { conflictSentence, criticalValues, defaultMember, evaluate, findTrouble, ruleSentence, type PlayRule } from '../../../shared/ruleplay.ts';
import { draftFromRules, type DraftRequirement } from './draft-rules.ts';
import { buildFields } from './fields.ts';
import { HEFI, HEFI_ELEMENTS } from './fixture.ts';

const req = (statement: string, id = 'REQ-001', type: DraftRequirement['type'] = 'business-rule', sentences: string[] = []): DraftRequirement => ({ id, statement, type, sentences });
const said = (...s: string[]) => { const d = draftFromRules(s.map((x, i) => req(x, `REQ-${i + 1}`))); const f = buildFields(d.rules); return d.rules.map((r) => ruleSentence(r, f)); };
const live = (d: ReturnType<typeof draftFromRules>): PlayRule[] => d.rules.map((r) => ({ ...r, id: `${r.requirementId}-R1`, statement: '', sources: [], origin: 'rules', status: 'confirmed', questions: [], knownConflicts: [] }));

describe('the shipped sample', () => {
  const d = draftFromRules(HEFI, HEFI_ELEMENTS); const fields = buildFields(d.rules); const rules = live(d);
  const text = (id: string) => ruleSentence(d.rules.find((r) => r.requirementId === id)!, fields);
  it('gives a playable table of member rules, and lists the file rules apart', () => {
    const member = d.rules.filter((r) => r.scope === 'member').map((r) => r.requirementId);
    expect(member).toEqual(['REQ-017', 'REQ-021', 'REQ-022', 'REQ-023', 'REQ-024', 'REQ-025', 'REQ-026', 'REQ-027', 'REQ-028', 'REQ-030', 'REQ-031', 'REQ-041', 'REQ-042', 'REQ-045', 'REQ-046', 'REQ-047', 'REQ-061', 'REQ-062']);
    expect(d.rules.filter((r) => r.scope === 'file').map((r) => r.requirementId)).toEqual(expect.arrayContaining(['REQ-007', 'REQ-008', 'REQ-011', 'REQ-018', 'REQ-020', 'REQ-055', 'REQ-068']));
  });
  it('reads thresholds, directions and codes as they are written', () => {
    expect(text('REQ-023')).toBe('Reject when coverage effective date is more than 90 days after the date the file is processed.');
    expect(text('REQ-030')).toBe('Reject when coverage termination date is earlier than the coverage effective date.');
    expect(text('REQ-061')).toBe('Send to manual review when maintenance type code is Addition (A) and coverage effective date is more than 60 days before the date the file is processed.');
    expect(text('REQ-062')).toBe('Accept when maintenance type code is Change (C) and coverage effective date is later than the date the file is processed.');
    expect(text('REQ-011')).toBe('Reject when header environment indicator is Test (T).');
    expect(text('REQ-018')).toBe('Reject when detail records that fail record-level validation is more than 5%.');
    expect(text('REQ-068')).toContain('at least 10%');
    expect(text('REQ-027')).toBe('Send to manual review when length of the subscriber identifier is not 11 characters.');
  });
  it('says what it had to assume', () => {
    const note = (id: string) => d.rules.find((r) => r.requirementId === id)!.note ?? '';
    expect(note('REQ-024')).toContain('REQ-069 says such records are set aside');
    expect(note('REQ-061')).toContain('REQ-061 counts from the date of receipt');
    expect(d.rules.find((r) => r.requirementId === 'REQ-042')!.outcome).toBe('review');
    expect(note('REQ-042')).toContain('REQ-041');
    expect(note('REQ-023')).toBe('');
  });
  it('lists what cannot be tested, with the reason', () => {
    const why = new Map(d.skipped.map((s) => [s.requirementId, s.reason]));
    expect(why.get('REQ-029')).toContain('"appropriately"'); expect(why.get('REQ-059')).toContain('"timely"'); expect(why.has('REQ-060')).toBe(true);
  });
  it('builds a form that starts on an ordinary member and reaches past every threshold', () => {
    const m = defaultMember(fields); const e = evaluate(m, rules);
    expect(e.outcome).toBe('accept'); expect(e.conflicts).toEqual([]);
    const f = (k: string) => fields.find((x) => x.key === k)!;
    expect(f('coverage-effective-date')).toMatchObject({ min: -180, max: 180, default: 14, requirementIds: ['REQ-023', 'REQ-061', 'REQ-062'] });
    expect(f('coverage-termination-date').relativeTo).toBe('coverage-effective-date');
    expect(f('maintenance-type-code').options!.map((o) => o.value)).toEqual(['addition', 'change', 'termination']);
    expect(criticalValues(f('coverage-effective-date'), rules)).toEqual([-180, -61, -60, -59, -1, 0, 1, 14, 89, 90, 91, 180]);
  });
  it('finds the one contradiction the documents hold about a member, and no false one', () => {
    const t = findTrouble(fields, rules);
    expect(t.conflicts.map((c) => c.requirements)).toEqual([['REQ-023', 'REQ-062']]);
    expect(t.conflicts[0].explanation).toBe('REQ-023 rejects and REQ-062 accepts the same member when coverage effective date is more than 90 days after the date the file is processed and maintenance type code is Change (C).');
    expect(t.conflicts[0].member).toMatchObject({ 'coverage-effective-date': 91, 'maintenance-type-code': 'change' });
    expect(t).toMatchObject({ capped: true, pairsComplete: true, tried: 20_000, gaps: [] });
    const by = (id: string) => rules.find((r) => r.requirementId === id)!;
    expect(conflictSentence(by('REQ-062'), by('REQ-023'), fields)).toBe(t.conflicts[0].explanation);
  });
  it('drafts the same rules before Design has named the codes', () => {
    const bare = draftFromRules(HEFI);
    expect(bare.rules.map((r) => [r.requirementId, r.when, r.outcome]).filter(([id]) => id !== 'REQ-011')).toEqual(d.rules.map((r) => [r.requirementId, r.when, r.outcome]).filter(([id]) => id !== 'REQ-011'));
  });
});

describe('other wordings', () => {
  it('reads limits and passive sentences', () => {
    expect(said(
      'The member must live within 30 miles of the clinic.', 'Applicants must be at least 18 years old.', 'The plan code must be one of Gold, Silver or Bronze.', 'A referral is valid for 90 days.',
      'Claims whose billed amount exceeds $5,000 shall be routed to an examiner for manual review.', 'The system shall not accept a request when the service date is more than 6 months before the date of submission.',
    )).toEqual([
      'Reject when distance from the member to the clinic is more than 30 miles.', 'Reject when age of the applicants is less than 18 years.', 'Reject when plan code is Something else.', 'Reject when days since the referral was issued is more than 90 days.',
      'Send to manual review when billed amount is more than 5,000.', 'Reject when service date is more than 180 days before the date of submission.',
    ]);
  });
  it('never drafts from vague words, plans or actions', () => {
    const d = draftFromRules(['Reports shall be sent in a timely manner.', 'The system shall produce a daily report.', 'The system shall load files in the order received.', 'The vendor must build the new connection.'].map((s, i) => req(s, `REQ-${i}`)));
    expect(d.rules).toEqual([]); expect(d.skipped).toHaveLength(4);
  });
});
