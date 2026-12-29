// What the browser works out on every frame (web/src/screens/playground/play-logic.ts), against the sample's rules.
import { describe, expect, it } from 'vitest';
import { defaultMember, evaluate, type PlayRule } from '../../../shared/ruleplay.ts';
import { asIfConfirmed, between, fitMember, fromDate, place, ticks, toDate, zones } from '../../../web/src/screens/playground/play-logic.ts';
import { draftFromRules } from './draft-rules.ts';
import { buildFields } from './fields.ts';
import { HEFI, HEFI_ELEMENTS } from './fixture.ts';

const d = draftFromRules(HEFI, HEFI_ELEMENTS); const fields = buildFields(d.rules);
const rules: PlayRule[] = d.rules.map((r) => ({ ...r, id: `${r.requirementId}-R1`, statement: '', sources: [], origin: 'rules', status: 'confirmed', questions: [], knownConflicts: [] }));
const eff = fields.find((f) => f.key === 'coverage-effective-date')!; const change = { ...defaultMember(fields), 'maintenance-type-code': 'change' };

describe('the painted track', () => {
  it('agrees with the outcome at every single value', () => {
    for (const m of [defaultMember(fields), change]) {
      const zs = zones(eff, m, rules); expect(zs[0].from).toBe(0); expect(zs.at(-1)!.to).toBe(1);
      zs.slice(1).forEach((z, i) => expect(z.from).toBe(zs[i].to));
      for (let v = eff.min!; v <= eff.max!; v++) {
        const at = place(eff, v); const z = zs.find((x) => at >= x.from && at <= x.to)!; const e = evaluate({ ...m, [eff.key]: v }, rules);
        expect([v, z.verdict, z.conflict]).toEqual([v, e.outcome, e.conflicts.length > 0]);
      }
    }
    expect(zones(eff, change, rules).some((z) => z.conflict)).toBe(true);
  });
  it('marks each threshold once, with where it comes from, and whether it is live', () => {
    const t = ticks(eff, rules.map((r) => (r.requirementId === 'REQ-061' ? { ...r, status: 'proposed' } : r)));
    expect(t.map((x) => [x.value, x.live])).toEqual([[-60, false], [0, true], [90, true]]); expect(t[2].requirementIds).toEqual(['REQ-023']);
  });
  it('previews proposals without ever confirming a dismissed rule', () => {
    expect(asIfConfirmed([{ ...rules[0], status: 'proposed' }, { ...rules[1], status: 'dismissed' }]).map((r) => r.status)).toEqual(['confirmed', 'dismissed']);
  });
});

describe('moving a member', () => {
  it('keeps what fits and never leaves the range of a control', () => {
    const m = fitMember({ [eff.key]: 5000, 'maintenance-type-code': 'nonsense', gone: 1 }, fields); expect(m[eff.key]).toBe(eff.max); expect(m['maintenance-type-code']).toBe('addition'); expect('gone' in m).toBe(false);
  });
  it('slides numbers on whole steps and lands exactly', () => {
    const b = { ...change, [eff.key]: 91 }; const half = between(defaultMember(fields), b, fields, 0.5);
    expect(half[eff.key]).toBe(53); expect(half['maintenance-type-code']).toBe('change'); expect(between(defaultMember(fields), b, fields, 1)).toBe(b);
  });
});

describe('dates in the rule editor', () => {
  it('reads and writes a rule without changing what it means', () => {
    for (const op of ['>', '>=', '<', '<=', '=', '!='] as const) for (const value of [-60, 0, 90]) expect(fromDate(toDate({ op, value }))).toEqual({ op, value });
    expect(toDate({ op: '<', value: -60 })).toEqual({ word: 'more', days: 60, side: 'before' });
  });
});
