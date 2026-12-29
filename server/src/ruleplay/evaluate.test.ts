import { describe, expect, it } from 'vitest';
import { contradicts, evaluate, findTrouble, overlapWords, type Condition, type Outcome, type PlayField, type PlayRule } from '../../../shared/ruleplay.ts';

const F: PlayField[] = [
  { key: 'eff', label: 'Effective date', type: 'date-offset', scope: 'member', default: 0, min: -180, max: 180, step: 1, reference: 'processing', requirementIds: [] },
  { key: 'plan', label: 'Plan', type: 'enum', scope: 'member', default: 'gold', options: [{ value: 'gold', label: 'Gold' }, { value: 'tin', label: 'Tin' }], requirementIds: [] },
  { key: 'ok', label: 'The code is valid', type: 'boolean', scope: 'member', default: true, requirementIds: [] },
];
const c = (field: string, op: Condition['op'], value: Condition['value']): Condition => ({ field, op, value });
const rule = (id: string, outcome: Outcome, when: Condition[], over: Partial<PlayRule> = {}): PlayRule => ({ id, requirementId: `REQ-${id}`, statement: '', sources: [], when, outcome, scope: 'member', origin: 'rules', status: 'confirmed', questions: [], knownConflicts: [], ...over });
const m = (eff = 0, plan = 'gold', ok = true) => ({ eff, plan, ok });

describe('evaluate', () => {
  const late = rule('1', 'reject', [c('eff', '>', 90)]), soon = rule('2', 'accept', [c('eff', '<=', 90)]), bad = rule('3', 'review', [c('ok', '=', false)]);
  it('flips exactly at the threshold and names the decider', () => {
    expect(evaluate(m(90), [late, soon])).toMatchObject({ outcome: 'accept', deciding: ['2'] });
    expect(evaluate(m(91), [late, soon])).toMatchObject({ outcome: 'reject', deciding: ['1'], fired: ['1'] });
  });
  it('is never a silent accept', () => {
    expect(evaluate(m(), [late])).toMatchObject({ outcome: 'none', deciding: [], fired: [] });
    expect(evaluate(m(), [rule('9', 'accept', [])]).outcome).toBe('none');
    expect(evaluate({}, [soon]).outcome).toBe('none');
  });
  it('takes the strictest answer, and does not call unrelated rules a conflict', () => {
    expect(evaluate(m(10, 'gold', false), [soon, bad])).toMatchObject({ outcome: 'review', deciding: ['3'], fired: ['2', '3'], conflicts: [] });
    expect(evaluate(m(100, 'gold', false), [late, bad]).outcome).toBe('reject');
  });
  it('only confirmed, unchanged, member rules decide; proposed ones are reported apart', () => {
    for (const over of [{ status: 'proposed' as const }, { changed: 'reworded' as const }, { changed: 'removed' as const }]) expect(evaluate(m(100), [{ ...late, ...over }])).toMatchObject({ outcome: 'none', fired: [], wouldFire: ['1'] });
    expect(evaluate(m(100), [{ ...late, status: 'dismissed' }, { ...late, scope: 'file' }])).toMatchObject({ outcome: 'none', wouldFire: [] });
  });
  it('flags two requirements that answer differently about the same thing', () => {
    const e = evaluate(m(100, 'tin'), [late, rule('4', 'accept', [c('eff', '>', 0), c('plan', '=', 'tin')])]);
    expect(e).toMatchObject({ outcome: 'reject', deciding: ['1'], conflicts: [{ a: '1', b: '4' }] });
  });
  it('a stricter special case is an exception, a looser one is a conflict', () => {
    const all = rule('5', 'accept', [c('plan', '=', 'tin')]), narrow = rule('6', 'review', [c('plan', '=', 'tin'), c('eff', '<', -60)]);
    expect(contradicts(all, narrow)).toBe(false); expect(evaluate(m(-61, 'tin'), [all, narrow])).toMatchObject({ outcome: 'review', conflicts: [] });
    expect(contradicts(rule('7', 'reject', [c('eff', '>', 90)]), rule('8', 'accept', [c('eff', '>', 90), c('plan', '=', 'tin')]))).toBe(true);
    expect(contradicts(late, rule('10', 'accept', [c('eff', '>', 60)]))).toBe(true);
    expect(contradicts(late, { ...soon, requirementId: late.requirementId })).toBe(false);
  });
});

describe('overlapWords', () => {
  const o = (a: Condition[], b: Condition[]) => overlapWords(rule('a', 'reject', a), rule('b', 'accept', b), F);
  it('says where two rules meet', () => {
    expect(o([c('eff', '>', 60)], [c('eff', '<=', 90)])).toBe('effective date is 61 to 90 days after processing');
    expect(o([c('eff', '>', 60)], [c('eff', '>', 90)])).toBe('effective date is more than 90 days after processing');
    expect(o([c('eff', '<', -60)], [c('eff', '>=', -90)])).toBe('effective date is 61 to 90 days before processing');
    expect(o([c('eff', '>', -10)], [c('eff', '<', 10)])).toBe('effective date is between 9 days before processing and 9 days after processing');
    expect(o([c('eff', '=', 5)], [c('plan', '=', 'tin')])).toBe('effective date is 5 days after processing and plan is Tin');
  });
});

describe('findTrouble', () => {
  const a = rule('1', 'reject', [c('eff', '>', 60)]), b = rule('2', 'accept', [c('eff', '<=', 90), c('plan', '=', 'tin')]);
  it('tries every combination when they fit, and gives the nearest member', () => {
    const t = findTrouble(F, [a, b]);
    expect(t).toMatchObject({ capped: false, tried: t.combinations, pairs: 1, rules: 2 });
    expect(t.conflicts).toHaveLength(1); expect(t.conflicts[0]).toMatchObject({ a: '1', b: '2', member: { eff: 61, plan: 'tin', ok: true } });
    expect(t.gaps[0]).toMatchObject({ member: { eff: 0, plan: 'gold' } }); expect(t.message).toContain('every combination');
  });
  it('says so when it stops at the cap, and still finds a conflict no simple sweep would reach', () => {
    const many: PlayField[] = Array.from({ length: 12 }, (_, i) => ({ key: `n${i}`, label: `Number ${i}`, type: 'number', scope: 'member', default: 0, min: 0, max: 100, step: 1, requirementIds: [] }));
    const filler = many.map((f, i) => rule(`f${i}`, 'review', [c(f.key, '>', 50)]));
    const deep = [rule('x', 'reject', [c('n1', '>', 10), c('n2', '>', 20), c('n3', '>', 30)]), rule('y', 'accept', [c('n1', '<', 12), c('n4', '=', 77), c('n5', '=', 5)])];
    const t = findTrouble(many, [...filler, ...deep], 5000);
    expect(t.capped).toBe(true); expect(t.tried).toBeLessThanOrEqual(5000); expect(t.combinations).toBeGreaterThan(5000); expect(t.message).toContain('not every one');
    const hit = t.conflicts.find((x) => x.a === 'x' && x.b === 'y')!;
    expect(hit.member).toMatchObject({ n1: 11, n4: 77, n5: 5, n0: 0 }); expect(evaluate(hit.member, [...filler, ...deep]).conflicts).toContainEqual({ a: 'x', b: 'y' });
    expect(findTrouble(many, [...filler, ...deep], 5000)).toEqual(t);
    const tiny = findTrouble(many, [...filler, ...deep], 20); expect(tiny.pairsComplete).toBe(false); expect(tiny.message).toContain('could still be hidden');
  });
  it('has nothing to search without a confirmed rule', () => {
    expect(findTrouble(F, [{ ...a, status: 'proposed' }])).toMatchObject({ tried: 0, rules: 0, conflicts: [], gaps: [] });
  });
});
