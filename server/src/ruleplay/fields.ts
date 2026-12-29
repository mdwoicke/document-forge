// The form, worked out from the rules that are on the table: one control per field, with a range wide enough to cross
// every threshold and a starting value that no rejecting or reviewing rule fires on.
import { holds, type Condition, type FieldType, type Outcome, type PlayField, type PlayValue, type RuleScope } from '../../../shared/ruleplay.ts';
import type { FieldDef } from './draft-rules.ts';

export interface FieldRule { requirementId: string; when: Condition[]; fields: FieldDef[]; outcome: Outcome; scope: RuleScope }

const ORDER: Record<FieldType, number> = { 'date-offset': 0, enum: 1, number: 2, boolean: 3 };
const nice = (n: number) => { if (n <= 0) return 0; const p = 10 ** Math.floor(Math.log10(n)); const x = n / p; return (x <= 1 ? 1 : x <= 2 ? 2 : x <= 5 ? 5 : 10) * p; };

export function buildFields(rules: FieldRule[]): PlayField[] {
  const defs = new Map<string, FieldDef>(); const reqs = new Map<string, Set<string>>(); const conds = new Map<string, { c: Condition; outcome: Outcome; alone: boolean }[]>();
  for (const r of rules) {
    for (const f of r.fields) {
      const had = defs.get(f.key);
      if (!had) defs.set(f.key, { ...f, ...(f.options ? { options: f.options.map((o) => ({ ...o })) } : {}) });
      else for (const o of f.options ?? []) if (!had.options?.some((x) => x.value === o.value)) (had.options ??= []).push({ ...o });
    }
    for (const c of r.when) {
      (reqs.get(c.field) ?? reqs.set(c.field, new Set()).get(c.field)!).add(r.requirementId);
      (conds.get(c.field) ?? conds.set(c.field, []).get(c.field)!).push({ c, outcome: r.outcome, alone: r.when.length === 1 });
    }
  }
  const out: PlayField[] = [];
  for (const [key, d] of defs) {
    const mine = conds.get(key); if (!mine) continue;
    const ts = mine.map(({ c }) => c.value).filter((v): v is number => typeof v === 'number');
    // a code that only matters together with something else is still an ordinary starting value
    const strict = mine.filter((x) => x.outcome !== 'accept' && (x.alone || (d.type !== 'enum' && d.type !== 'boolean'))).map((x) => x.c);
    const start = (tries: PlayValue[]): PlayValue => tries.find((v) => !strict.some((c) => holds(c, { [key]: v }))) ?? tries[0];
    const base = { ...d, requirementIds: [...reqs.get(key)!].sort() };
    if (d.type === 'boolean') out.push({ ...base, default: start([true, false]) });
    else if (d.type === 'enum') out.push({ ...base, default: start((d.options ?? []).map((o) => o.value)) });
    else {
      const far = Math.max(0, ...ts.map(Math.abs)); const step = ts.some((n) => !Number.isInteger(n)) ? 0.1 : 1;
      if (d.type === 'date-offset') {
        const edge = Math.max(120, far * 2);
        out.push({ ...base, step: 1, min: -edge, max: edge, default: start([d.relativeTo ? 90 : 14, 7, 1, 0, -1, -7, -14, edge, -edge]) });
      } else {
        const max = d.unit === '%' ? 100 : Math.max(far <= 5 ? 5 : nice(far * 1.5), far + 5 * step); const near = [...new Set(ts.flatMap((n) => [n, n - step, n + step]))].filter((n) => n >= 0);
        out.push({ ...base, step, min: 0, max, default: start([...mine.filter(({ c }) => c.op === '!=' && typeof c.value === 'number').map(({ c }) => c.value as number), 0, ...near, max]) });
      }
    }
  }
  // the reference of a relative date must itself be on the form; without it the words alone say what it is counted from
  for (const f of out) if (f.relativeTo && !out.some((x) => x.key === f.relativeTo)) delete f.relativeTo;
  return out.sort((a, b) => ORDER[a.type] - ORDER[b.type] || Number(!!a.relativeTo) - Number(!!b.relativeTo));
}
