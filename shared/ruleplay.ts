// The rule playground: a made-up member as a form, a decision table drafted from the requirements, and what the
// confirmed rules decide about that member. Everything here is pure and runs in the browser on every slider move; the
// server uses the very same functions, so a saved case never says something else than the screen did.
//
// How a member is decided (evaluate):
//   1. Only a live rule decides: confirmed by a person, about a member (not a whole file), and its requirement has not
//      changed since. Proposed rules that match are reported apart, as "would fire".
//   2. A rule fires when every one of its conditions holds.
//   3. The strictest firing outcome is shown: reject, then manual review, then accept.
//   4. When nothing fires the outcome is 'none'. It is never a silent accept.
//   5. Two firing rules contradict each other when they come from different requirements, give different outcomes, test
//      at least one field in common, and neither is a stricter special case of the other. "Load every addition" with
//      "hold additions more than 60 days back" is a rule and its exception. "Load future changes when received" with
//      "reject anything more than 90 days ahead" is a contradiction. Two rules about unrelated fields (a bad plan code,
//      a good date) are not: the strictest one simply wins.

export type Outcome = 'accept' | 'reject' | 'review';
export type Verdict = Outcome | 'none';
export type FieldType = 'number' | 'date-offset' | 'enum' | 'boolean';
export type RuleScope = 'member' | 'file';
export type RuleOrigin = 'rules' | 'model' | 'person';
export type RuleStatus = 'proposed' | 'confirmed' | 'dismissed';
export type Op = '>' | '>=' | '<' | '<=' | '=' | '!=' | 'in';
export type PlayValue = number | string | boolean;
export type Member = Record<string, PlayValue>;

export interface PlayField {
  key: string;
  /** Sentence case, no full stop. For a boolean it is the statement that is true when the switch is on. */
  label: string;
  type: FieldType;
  scope: RuleScope;
  default: PlayValue;
  min?: number; max?: number; step?: number; unit?: string;
  /** date-offset: what the days are counted from ("the date the file is processed"). */
  reference?: string;
  /** date-offset: set when the reference is another field of the form. */
  relativeTo?: string;
  options?: { value: string; label: string }[];
  /** boolean: the same statement when the switch is off ("the plan code is not valid for the employer group"). */
  falseLabel?: string;
  /** Only a dismissed rule uses it: its words are needed, a control for it is not. */
  hidden?: boolean;
  /** The requirements whose rules mention it. */
  requirementIds: string[];
}
export interface Condition { field: string; op: Op; value: PlayValue | string[] }
export interface RuleSource { sentenceId: string; label: string; doc?: string; text: string }
export interface PlayRule {
  id: string;
  requirementId: string;
  /** The requirement's statement as it is now (as it was, when the requirement was removed). */
  statement: string;
  sources: RuleSource[];
  when: Condition[];
  outcome: Outcome;
  scope: RuleScope;
  origin: RuleOrigin;
  status: RuleStatus;
  /** A role, never a person's name. */
  confirmedBy?: string; confirmedAt?: string;
  /** What the drafter had to assume, or a person's own note. */
  note?: string;
  /** Set when the requirement was reworded or removed after the rule was confirmed or edited. Such a rule does not decide. */
  changed?: 'reworded' | 'removed';
  /** The statement the person confirmed, when it is not the one that stands now. */
  confirmedStatement?: string;
  /** Open questions the quality gate raised about this requirement. */
  questions: { id: string; question: string }[];
  /** Conflicts the quality gate already found between this requirement and another. */
  knownConflicts: { requirementId: string; note?: string }[];
}
export interface PlayCase {
  id: string; member: Member; outcome: Verdict; conflict: boolean;
  /** The rules that fired when it was saved. */
  fired: { ruleId: string; requirementId: string; outcome: Outcome; sentence: string }[];
  /** For a conflict: the two rules that disagree. */
  pair?: [string, string];
  /** For a conflict: one sentence saying which requirements disagree, and when. */
  explanation?: string;
  savedBy: string; savedAt: string; auto: boolean; note?: string;
  /** The question raised from it, when there is one. */
  questionId?: string;
  /** False when the rules have changed and the same member is decided otherwise now. */
  stillHolds: boolean;
}
export interface SkippedRequirement { requirementId: string; statement: string; reason: string }
export interface Playground {
  projectKey: string;
  state: 'no-requirements' | 'not-drafted' | 'ready';
  requirements: number;
  fields: PlayField[];
  rules: PlayRule[];
  cases: PlayCase[];
  counts: { drafted: number; confirmed: number; proposed: number; dismissed: number; changed: number; file: number };
  /** Requirements that were read and gave no rule, each with the reason. */
  skipped: SkippedRequirement[];
  draftedAt?: string;
  /** What the last draft did, in plain sentences. */
  notes: string[];
}
export interface ModelOffer { available: boolean; label?: string; notice: string }
export interface DraftResult { playground: Playground; added: number; kept: number; dropped: number; message: string }
export type RulePatch = { action: 'confirm'; /** the wording on the person's screen */ statement?: string } | { action: 'dismiss' | 'reopen' } | { action: 'edit'; when: Condition[]; outcome: Outcome; note?: string; confirm?: boolean };
export interface SaveCaseBody { member: Member; note?: string; /** the screen saves a conflict by itself */ auto?: boolean }

export const HONESTY = 'This tests the rules as the documents state them. It does not test the system itself.';
export const VERDICT_WORDS: Record<Verdict, string> = { accept: 'Accept', reject: 'Reject', review: 'Route to manual review', none: 'No rule decides this member' };
const SAYS: Record<Outcome, string> = { accept: 'accepts', reject: 'rejects', review: 'sends to manual review' };
const RANK: Record<Outcome, number> = { reject: 0, review: 1, accept: 2 };
export const OPS_FOR: Record<FieldType, Op[]> = { number: ['>', '>=', '<', '<=', '=', '!='], 'date-offset': ['>', '>=', '<', '<=', '=', '!='], enum: ['=', '!=', 'in'], boolean: ['='] };

// ---------- deciding ----------

export function holds(c: Condition, m: Member): boolean {
  const v = m[c.field];
  if (v === undefined) return false;
  if (c.op === 'in') return Array.isArray(c.value) && c.value.includes(String(v));
  if (c.op === '=') return v === c.value;
  if (c.op === '!=') return v !== c.value;
  if (typeof v !== 'number' || typeof c.value !== 'number') return false;
  return c.op === '>' ? v > c.value : c.op === '>=' ? v >= c.value : c.op === '<' ? v < c.value : v <= c.value;
}
export const fires = (r: Pick<PlayRule, 'when'>, m: Member) => r.when.length > 0 && r.when.every((c) => holds(c, m));
/** Whether the rule may decide: confirmed, about a member, and its requirement unchanged. */
export const isLive = (r: Pick<PlayRule, 'status' | 'scope' | 'changed'>) => r.status === 'confirmed' && r.scope === 'member' && !r.changed;

const fieldsOf = (r: Pick<PlayRule, 'when'>) => new Set(r.when.map((c) => c.field));
/** `narrow` is a stricter special case of `wide`: it says everything `wide` says, plus a condition on a field `wide` never tests. */
function isException(narrow: PlayRule, wide: PlayRule): boolean {
  if (RANK[narrow.outcome] >= RANK[wide.outcome]) return false;
  const n = fieldsOf(narrow), w = fieldsOf(wide);
  if (n.size <= w.size || ![...w].every((f) => n.has(f))) return false;
  return wide.when.every((c) => narrow.when.some((d) => d.field === c.field && implies(d, c)));
}
function implies(d: Condition, c: Condition): boolean {
  if (d.op === c.op && JSON.stringify(d.value) === JSON.stringify(c.value)) return true;
  if (d.op === '=' && !Array.isArray(d.value)) return holds(c, { [c.field]: d.value });
  if (typeof d.value !== 'number' || typeof c.value !== 'number') return false;
  const up = (o: Op) => o === '>' || o === '>=', down = (o: Op) => o === '<' || o === '<=';
  if (up(d.op) && up(c.op)) return d.value > c.value || (d.value === c.value && (d.op === '>' || c.op === '>='));
  if (down(d.op) && down(c.op)) return d.value < c.value || (d.value === c.value && (d.op === '<' || c.op === '<='));
  return false;
}
/** Whether two rules disagree about a member they both fire on (rule 5 at the top of this file). */
export function contradicts(a: PlayRule, b: PlayRule): boolean {
  if (a.requirementId === b.requirementId || a.outcome === b.outcome) return false;
  const fb = fieldsOf(b);
  if (![...fieldsOf(a)].some((f) => fb.has(f))) return false;
  return !isException(a, b) && !isException(b, a);
}

export interface Evaluation {
  outcome: Verdict;
  /** Every live rule behind the outcome; the first one is shown as the decider. */
  deciding: string[];
  /** Every live rule that fired. */
  fired: string[];
  /** Proposed rules (and rules whose requirement changed) that match. They decide nothing. */
  wouldFire: string[];
  conflicts: { a: string; b: string }[];
}
export function evaluate(member: Member, rules: PlayRule[]): Evaluation {
  const fired: PlayRule[] = []; const wouldFire: string[] = [];
  for (const r of rules) {
    if (r.scope !== 'member' || r.status === 'dismissed' || !fires(r, member)) continue;
    if (isLive(r)) fired.push(r); else wouldFire.push(r.id);
  }
  const conflicts: Evaluation['conflicts'] = [];
  for (let i = 0; i < fired.length; i++) for (let j = i + 1; j < fired.length; j++) if (contradicts(fired[i], fired[j])) conflicts.push({ a: fired[i].id, b: fired[j].id });
  const top = fired.length ? Math.min(...fired.map((r) => RANK[r.outcome])) : -1;
  const winners = fired.filter((r) => RANK[r.outcome] === top);
  const inConflict = new Set(conflicts.flatMap((c) => [c.a, c.b]));
  winners.sort((x, y) => Number(inConflict.has(y.id)) - Number(inConflict.has(x.id)) || y.when.length - x.when.length);
  return { outcome: winners[0]?.outcome ?? 'none', deciding: winners.map((r) => r.id), fired: fired.map((r) => r.id), wouldFire, conflicts };
}
/** One name for a pair of rules, whichever way round. */
export const pairKey = (a: string, b: string) => [a, b].sort().join('|');
export const defaultMember = (fields: PlayField[]): Member => Object.fromEntries(fields.filter((f) => f.scope === 'member' && !f.hidden).map((f) => [f.key, f.default]));

// ---------- words ----------

const lower = (s: string) => (/^[A-Z][a-z]*(?![A-Za-z])/.test(s) && !/^[A-Z](?![A-Za-z])\S/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);
const upper = (s: string) => s.slice(0, 1).toUpperCase() + s.slice(1);
export const num = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 4 });
const withUnit = (n: number, unit?: string) => (!unit ? num(n) : unit === '%' ? `${num(n)}%` : `${num(n)} ${n === 1 ? unit.replace(/s$/, '') : unit}`);
const days = (n: number) => `${num(Math.abs(n))} ${Math.abs(n) === 1 ? 'day' : 'days'}`;
const optionLabel = (f: PlayField, v: unknown) => f.options?.find((o) => o.value === v)?.label ?? String(v);
const orList = (l: string[]) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} or ${l[l.length - 1]}`);

/** A value as a person says it: "120 days after the date the file is processed". */
export function valueWords(f: PlayField, v: PlayValue | undefined): string {
  if (v === undefined) return 'not set';
  if (f.type === 'boolean') return v ? 'Yes' : 'No';
  if (f.type === 'enum') return optionLabel(f, v);
  if (f.type === 'date-offset') { const n = Number(v), ref = f.reference ?? 'the reference date'; return n === 0 ? `the same day as ${ref}` : `${days(n)} ${n > 0 ? 'after' : 'before'} ${ref}`; }
  return withUnit(Number(v), f.unit);
}
const OP_WORDS: Record<Exclude<Op, 'in'>, string> = { '>': 'more than', '>=': 'at least', '<': 'less than', '<=': 'at most', '=': 'exactly', '!=': 'not' };
export function conditionWords(c: Condition, f: PlayField | undefined): string {
  if (!f) return `${c.field} ${c.op} ${String(c.value)}`;
  const name = lower(f.label);
  if (f.type === 'boolean') return c.value === true ? name : f.falseLabel ? lower(f.falseLabel) : `it is not true that ${name}`;
  if (f.type === 'enum') return c.op === 'in' ? `${name} is ${orList((c.value as string[]).map((v) => optionLabel(f, v)))}` : `${name} is ${c.op === '!=' ? 'not ' : ''}${optionLabel(f, c.value)}`;
  const n = Number(c.value); const op = c.op as Exclude<Op, 'in'>;
  if (f.type === 'date-offset') {
    const ref = f.reference ?? 'the reference date';
    if (n === 0) return `${name} is ${{ '>': 'later than', '>=': 'on or after', '<': 'earlier than', '<=': 'on or before', '=': 'the same day as', '!=': 'not the same day as' }[op]} ${ref}`;
    if (n < 0) return `${name} is ${{ '>': 'less than', '>=': 'at most', '<': 'more than', '<=': 'at least', '=': 'exactly', '!=': 'not' }[op]} ${days(n)} before ${ref}`;
    return `${name} is ${OP_WORDS[op]} ${days(n)} after ${ref}`;
  }
  return `${name} is ${OP_WORDS[op]} ${withUnit(n, f.unit)}`;
}
const LEAD: Record<Outcome, string> = { accept: 'Accept', reject: 'Reject', review: 'Send to manual review' };
/** The rule as a sentence: "Reject when coverage effective date is more than 90 days after the date the file is processed." */
export function ruleSentence(r: Pick<PlayRule, 'when' | 'outcome'>, fields: PlayField[]): string {
  const by = new Map(fields.map((f) => [f.key, f]));
  return `${LEAD[r.outcome]} when ${r.when.map((c) => conditionWords(c, by.get(c.field))).join(' and ')}.`;
}

// ---------- where two rules meet ----------

const tidy = (n: number) => Math.round(n * 1e6) / 1e6;
/** Where all the conditions on one number or date hold: the first and last step inside, and the values left out. */
function span(cs: Condition[], step: number): { lo?: number; hi?: number; not: number[] } {
  let lo: number | undefined, hi: number | undefined; const not: number[] = [];
  const up = (n: number) => { lo = lo === undefined ? n : Math.max(lo, n); }; const down = (n: number) => { hi = hi === undefined ? n : Math.min(hi, n); };
  for (const c of cs) {
    const n = Number(c.value);
    if (c.op === '>') up(tidy(n + step)); else if (c.op === '>=') up(n); else if (c.op === '<') down(tidy(n - step)); else if (c.op === '<=') down(n); else if (c.op === '=') { up(n); down(n); } else if (c.op === '!=') not.push(n);
  }
  return { lo, hi, not };
}
/** The part of the form where both rules fire, in words: "coverage effective date is 61 to 90 days after ... and plan is Gold". */
export function overlapWords(a: PlayRule, b: PlayRule, fields: PlayField[]): string {
  const parts: string[] = [];
  for (const f of fields) {
    const cs = [...a.when, ...b.when].filter((c) => c.field === f.key);
    if (!cs.length) continue;
    const distinct = cs.filter((c, i) => cs.findIndex((d) => d.op === c.op && JSON.stringify(d.value) === JSON.stringify(c.value)) === i);
    if (f.type === 'enum' || f.type === 'boolean') {
      const exact = distinct.find((c) => c.op === '=') ?? distinct[0];
      parts.push(conditionWords(exact, f)); continue;
    }
    const step = f.step ?? 1; const { lo, hi, not } = span(distinct, step);
    const name = lower(f.label); const ref = f.reference ?? 'the reference date';
    if (lo !== undefined && hi !== undefined && lo !== hi) {
      if (f.type === 'number') parts.push(`${name} is ${num(lo)} to ${withUnit(hi, f.unit)}`);
      else if (lo > 0) parts.push(`${name} is ${num(lo)} to ${days(hi)} after ${ref}`);
      else if (hi < 0) parts.push(`${name} is ${num(-hi)} to ${days(lo)} before ${ref}`);
      else parts.push(`${name} is between ${valueWords(f, lo)} and ${valueWords(f, hi)}`);
    } else if (lo !== undefined && hi !== undefined) parts.push(`${name} is ${valueWords(f, lo)}`);
    else if (lo !== undefined) parts.push(conditionWords(distinct.find((c) => c.op === '>=' && c.value === lo) ?? { field: f.key, op: '>', value: tidy(lo - step) }, f));
    else if (hi !== undefined) parts.push(conditionWords(distinct.find((c) => c.op === '<=' && c.value === hi) ?? { field: f.key, op: '<', value: tidy(hi + step) }, f));
    else if (not.length) parts.push(conditionWords({ field: f.key, op: '!=', value: not[0] }, f));
  }
  return parts.join(' and ');
}
/** "REQ-023 rejects and REQ-062 accepts when ..." */
export function conflictSentence(a: PlayRule, b: PlayRule, fields: PlayField[]): string {
  const [x, y] = [a, b].sort((p, q) => RANK[p.outcome] - RANK[q.outcome]);
  return `${x.requirementId} ${SAYS[x.outcome]} and ${y.requirementId} ${SAYS[y.outcome]} the same member when ${overlapWords(x, y, fields)}.`;
}
/** The conflict as a question for the business. */
export function conflictQuestion(a: PlayRule, b: PlayRule, fields: PlayField[]): string {
  const [x, y] = [a, b].sort((p, q) => RANK[p.outcome] - RANK[q.outcome]);
  return `${conflictSentence(a, b, fields)} Which one applies? ${x.requirementId} says: "${x.statement}" ${y.requirementId} says: "${y.statement}"`;
}
/** What a member looks like, shortest first: only the fields that are not at their starting value. */
export function memberWords(m: Member, fields: PlayField[]): string {
  const off = fields.filter((f) => f.scope === 'member' && m[f.key] !== undefined && m[f.key] !== f.default);
  if (!off.length) return 'Every value as the form starts';
  return off.map((f) => (f.type === 'boolean' ? upper(m[f.key] ? f.label : f.falseLabel ?? `Not: ${f.label}`) : `${f.label}: ${valueWords(f, m[f.key])}`)).join('. ');
}

// ---------- find trouble ----------

export const SEARCH_CAP = 20_000;
const MAX_GAPS = 12;
export interface FoundMember { member: Member; explanation: string; seen: number }
export interface FoundConflict extends FoundMember { a: string; b: string; requirements: [string, string] }
export interface Trouble {
  /** Different made-up members tried. */
  tried: number;
  /** How many there would be if every boundary value were combined with every other. */
  combinations: number;
  /** True when that was over the cap, so it was not every combination. */
  capped: boolean;
  /** Pairs of rules with different answers that were each searched at every boundary value of their own fields. */
  pairs: number;
  /** False when a single pair had more combinations than the cap, so a conflict could still be hidden there. */
  pairsComplete: boolean;
  rules: number;
  conflicts: FoundConflict[];
  gaps: FoundMember[];
  moreGaps: number;
  message: string;
}
/** The values where a rule can change its mind: each threshold, one step to either side, every option, both ends. */
export function criticalValues(f: PlayField, rules: Pick<PlayRule, 'when'>[]): PlayValue[] {
  if (f.type === 'boolean') return [true, false];
  if (f.type === 'enum') return (f.options ?? []).map((o) => o.value);
  const step = f.step ?? 1; const lo = f.min ?? -Infinity, hi = f.max ?? Infinity;
  const out = new Set<number>([Number(f.default)]);
  if (f.min !== undefined) out.add(f.min);
  if (f.max !== undefined) out.add(f.max);
  for (const r of rules) for (const c of r.when) if (c.field === f.key && typeof c.value === 'number') for (const d of [-step, 0, step]) out.add(tidy(c.value + d));
  return [...out].filter((n) => n >= lo && n <= hi).sort((a, b) => a - b);
}

/**
 * A bounded search of the boundary values of every live rule. When the full product of the critical values fits the
 * cap it tries all of it. Otherwise it tries, in this order: every pair of rules with different answers, at every
 * boundary value of the fields those two test (which is enough to find any conflict between them, because a rule only
 * changes its mind at a boundary); every pair of fields; then random members up to the cap (a fixed seed, so the same
 * rules always give the same answer).
 */
export function findTrouble(fields: PlayField[], rules: PlayRule[], cap = SEARCH_CAP): Trouble {
  const live = rules.filter(isLive);
  const used = new Set(live.flatMap((r) => r.when.map((c) => c.field)));
  const play = fields.filter((f) => f.scope === 'member' && used.has(f.key));
  const base = defaultMember(fields);
  const crit = new Map(play.map((f) => [f.key, criticalValues(f, live)]));
  const byKey = new Map(play.map((f) => [f.key, f])); const ruleBy = new Map(live.map((r) => [r.id, r]));
  const combinations = play.reduce((n, f) => n * crit.get(f.key)!.length, live.length ? 1 : 0);
  const disagree: [PlayRule, PlayRule][] = [];
  for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) if (contradicts(live[i], live[j])) disagree.push([live[i], live[j]]);

  const seen = new Set<string>();
  const conflicts = new Map<string, { member: Member; cost: number; seen: number; a: string; b: string }>();
  const gaps = new Map<string, { member: Member; cost: number; seen: number }>();
  const enums = play.filter((f) => f.type === 'enum');
  /** How far a member is from the starting one: fewest fields changed first, then the smallest moves. */
  const costOf = (m: Member) => play.reduce((n, f) => {
    if (m[f.key] === base[f.key]) return n;
    return n + 1 + (typeof m[f.key] === 'number' ? Math.min(0.99, Math.abs(Number(m[f.key]) - Number(base[f.key])) / (((f.max ?? 1) - (f.min ?? 0)) || 1)) / 10 : 0);
  }, 0);
  const note = <T extends { member: Member; cost: number; seen: number }>(map: Map<string, T>, key: string, m: Member, extra: Omit<T, 'member' | 'cost' | 'seen'>) => {
    const cost = costOf(m); const had = map.get(key);
    if (!had) map.set(key, { ...extra, member: { ...m }, cost, seen: 1 } as T);
    else { had.seen++; if (cost < had.cost) { had.cost = cost; had.member = { ...m }; } }
  };
  const visit = (m: Member) => {
    const id = play.map((f) => String(m[f.key])).join('\u0001');
    if (seen.has(id)) return;
    seen.add(id);
    const e = evaluate(m, live);
    for (const c of e.conflicts) note(conflicts, pairKey(c.a, c.b), m, { a: c.a, b: c.b });
    if (e.outcome === 'none') note(gaps, enums.map((f) => String(m[f.key])).join('|'), m, {});
  };
  /** Every combination of the critical values of these fields, the rest at their starting value. False when cut short. */
  const product = (list: PlayField[], limit: number, only?: PlayRule[]): boolean => {
    let left = limit; const m: Member = { ...base };
    const go = (i: number): boolean => {
      if (i === list.length) { if (left-- <= 0) return false; visit(m); return true; }
      for (const v of only ? criticalValues(list[i], only) : crit.get(list[i].key)!) { m[list[i].key] = v; if (!go(i + 1)) return false; }
      m[list[i].key] = base[list[i].key];
      return true;
    };
    return go(0);
  };

  const capped = combinations > cap; let pairsComplete = true; // the cap holds for the whole search
  if (live.length && !capped) product(play, cap);
  else if (live.length) {
    visit(base);
    for (const [a, b] of disagree) {
      const keys = new Set([...a.when, ...b.when].map((c) => c.field));
      if (!product([...keys].map((k) => byKey.get(k)!).filter(Boolean), cap - seen.size, [a, b])) pairsComplete = false;
    }
    for (let i = 0; i < play.length && seen.size < cap; i++) for (let j = i + 1; j < play.length && seen.size < cap; j++) product([play[i], play[j]], cap - seen.size);
    let seed = 20261227; const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
    for (let guard = cap * 3; seen.size < cap && guard > 0; guard--) {
      const m: Member = { ...base };
      for (const f of play) { const vs = crit.get(f.key)!; m[f.key] = vs[Math.floor(rnd() * vs.length)]; }
      visit(m);
    }
  }

  const found: FoundConflict[] = [...conflicts.values()].sort((x, y) => x.cost - y.cost).map((c) => {
    const a = ruleBy.get(c.a)!, b = ruleBy.get(c.b)!;
    return { a: c.a, b: c.b, requirements: [a.requirementId, b.requirementId], member: c.member, seen: c.seen, explanation: conflictSentence(a, b, fields) };
  });
  const holes: FoundMember[] = [...gaps.values()].sort((x, y) => x.cost - y.cost).map((g) => ({
    member: g.member, seen: g.seen,
    explanation: `No confirmed rule decides this member${enums.length ? `, whose ${enums.map((f) => `${lower(f.label)} is ${optionLabel(f, g.member[f.key])}`).join(' and ')}` : ''}. None of the ${live.length} confirmed rules matches it.`,
  }));
  const message = !live.length
    ? 'No rule is confirmed yet, so there is nothing to search. Confirm at least one rule first.'
    : `Tried ${num(seen.size)} made-up ${seen.size === 1 ? 'member' : 'members'} at the boundary values of ${num(live.length)} confirmed ${live.length === 1 ? 'rule' : 'rules'}. ${capped
      ? `There are ${combinations > 1e15 ? 'more than a thousand trillion' : num(combinations)} combinations in all, so this is not every one. ${!pairsComplete ? 'Some pairs of rules had too many combinations to try in full, so a conflict could still be hidden.' : disagree.length ? `Each of the ${num(disagree.length)} ${disagree.length === 1 ? 'pair' : 'pairs'} of rules that could disagree was tried at all of its boundary values.` : 'No two confirmed rules test the same thing and give different answers.'}`
      : 'That is every combination of those values.'}`;
  return { tried: seen.size, combinations, capped, pairs: disagree.length, pairsComplete, rules: live.length, conflicts: found, gaps: holes.slice(0, MAX_GAPS), moreGaps: Math.max(0, holes.length - MAX_GAPS), message };
}
