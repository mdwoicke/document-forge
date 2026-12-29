// What the playground works out on every frame, kept apart from the drawing so it can be tested: the coloured stretches
// of a slider's track, the ticks on it, and the words of the rule editor.
import { criticalValues, evaluate, type Condition, type Member, type Op, type PlayCase, type PlayField, type PlayRule, type Verdict } from '../../../../shared/ruleplay.ts'; // a value import: the unit tests do not resolve @shared

export interface Zone { from: number; to: number; verdict: Verdict; conflict: boolean }
export const place = (f: PlayField, v: number) => Math.min(1, Math.max(0, (v - f.min!) / (f.max! - f.min! || 1)));

/** What each stretch of the track would decide, with every other value left as it is. Places run from 0 to 1. */
export function zones(f: PlayField, member: Member, rules: PlayRule[]): Zone[] {
  const at = criticalValues({ ...f, default: Number(member[f.key] ?? f.default) }, rules) as number[]; const out: (Zone & { last: number })[] = [];
  for (const v of at) {
    const e = evaluate({ ...member, [f.key]: v }, rules); const conflict = e.conflicts.length > 0; const prev = out[out.length - 1];
    if (prev && prev.verdict === e.outcome && prev.conflict === conflict) { prev.to = place(f, v); prev.last = v; continue; }
    const edge = prev ? place(f, (prev.last + v) / 2) : 0;
    if (prev) prev.to = edge;
    out.push({ from: edge, to: 1, verdict: e.outcome, conflict, last: v });
  }
  if (out.length) out[out.length - 1].to = 1;
  return out.map(({ last: _l, ...z }) => z);
}
export interface Tick { value: number; at: number; requirementIds: string[]; live: boolean }
/** The thresholds the rules put on this field, each with the requirements it comes from. */
export function ticks(f: PlayField, rules: PlayRule[]): Tick[] {
  const by = new Map<number, Tick>();
  for (const r of rules) for (const c of r.when) {
    if (r.status === 'dismissed' || c.field !== f.key || typeof c.value !== 'number') continue;
    const t = by.get(c.value) ?? { value: c.value, at: place(f, c.value), requirementIds: [], live: false };
    if (!t.requirementIds.includes(r.requirementId)) t.requirementIds.push(r.requirementId);
    if (r.status === 'confirmed' && !r.changed) t.live = true;
    by.set(c.value, t);
  }
  return [...by.values()].sort((a, b) => a.value - b.value);
}
/** The same rules as if every proposal were confirmed: only for showing what a draft would do. */
export const asIfConfirmed = (rules: PlayRule[]): PlayRule[] => rules.map((r) => (r.status === 'proposed' ? { ...r, status: 'confirmed' as const } : r));

/** Keeps the values the form can still hold, and starts the rest at their default. */
export function fitMember(m: Member | undefined, fields: PlayField[]): Member {
  const out: Member = {};
  for (const f of fields) {
    if (f.scope !== 'member' || f.hidden) continue;
    const v = m?.[f.key];
    out[f.key] = v === undefined ? f.default
      : f.type === 'boolean' ? (typeof v === 'boolean' ? v : f.default)
        : f.type === 'enum' ? (f.options?.some((o) => o.value === v) ? v : f.default)
          : typeof v === 'number' ? Math.min(f.max!, Math.max(f.min!, v)) : f.default;
  }
  return out;
}
/** A member on the way from one to another: numbers slide, the rest changes at once. */
export function between(a: Member, b: Member, fields: PlayField[], p: number): Member {
  if (p >= 1) return b;
  const out: Member = { ...b };
  for (const f of fields) {
    const x = a[f.key], y = b[f.key]; if (typeof x !== 'number' || typeof y !== 'number' || x === y) continue;
    const step = f.step ?? 1; out[f.key] = Math.round((x + (y - x) * p) / step) * step;
  }
  return out;
}
export const caseFor = (cases: PlayCase[], a: string, b: string) => cases.find((c) => c.stillHolds && c.pair && c.pair.includes(a) && c.pair.includes(b));

// ---------- the rule editor: dates are edited as "more than 90 days after", never as a signed number ----------
export type DateWord = 'more' | 'atleast' | 'less' | 'atmost' | 'exactly' | 'not';
export const DATE_WORDS: Record<DateWord, string> = { more: 'more than', atleast: 'at least', less: 'less than', atmost: 'at most', exactly: 'exactly', not: 'not' };
const AFTER: Record<DateWord, Op> = { more: '>', atleast: '>=', less: '<', atmost: '<=', exactly: '=', not: '!=' };
const BEFORE: Record<DateWord, Op> = { more: '<', atleast: '<=', less: '>', atmost: '>=', exactly: '=', not: '!=' };
export function toDate(c: Pick<Condition, 'op' | 'value'>): { word: DateWord; days: number; side: 'after' | 'before' } {
  const n = Number(c.value) || 0; const side = n < 0 || (n === 0 && (c.op === '<' || c.op === '<=')) ? 'before' as const : 'after' as const;
  const map = side === 'before' ? BEFORE : AFTER;
  return { word: (Object.keys(map) as DateWord[]).find((w) => map[w] === c.op) ?? 'more', days: Math.abs(n), side };
}
export const fromDate = (d: { word: DateWord; days: number; side: 'after' | 'before' }): Pick<Condition, 'op' | 'value'> => ({ op: (d.side === 'before' ? BEFORE : AFTER)[d.word], value: d.side === 'before' && d.days ? -d.days : d.days });
export const NUMBER_WORDS: Record<Exclude<Op, 'in'>, string> = { '>': 'more than', '>=': 'at least', '<': 'less than', '<=': 'at most', '=': 'exactly', '!=': 'not' };
/** A condition to start from when a person adds one. */
export const firstCondition = (f: PlayField): Condition => (f.type === 'boolean' ? { field: f.key, op: '=', value: false } : f.type === 'enum' ? { field: f.key, op: '=', value: f.options?.[0]?.value ?? '' } : { field: f.key, op: '>', value: 0 });
