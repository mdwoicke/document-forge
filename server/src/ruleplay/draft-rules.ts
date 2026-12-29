// Drafts decision table rows from requirement statements by pattern matching, with no model. A statement is only
// turned into a rule when its wording holds a test a computer can make; the rest is listed with the reason. Every
// row is a proposal: a person confirms it before it decides anything.
import type { Condition, Op, Outcome, PlayField, PlayValue, RuleScope, SkippedRequirement } from '../../../shared/ruleplay.ts';
import type { RequirementType } from '../../../shared/types.ts';

export interface DraftRequirement { id: string; statement: string; type: RequirementType; sentences: string[] }
export interface DraftElement { name: string; allowedValues?: string[] }
/** Fields here hold what the wording says; ranges, defaults and the list of requirements are worked out later (fields.ts). */
export type FieldDef = Omit<PlayField, 'default' | 'requirementIds' | 'min' | 'max' | 'step'>;
export interface DraftRule { requirementId: string; when: Condition[]; fields: FieldDef[]; outcome: Outcome; scope: RuleScope; note?: string }
export interface Draft { rules: DraftRule[]; skipped: SkippedRequirement[] }

const TYPES: RequirementType[] = ['business-rule', 'error-handling', 'constraint', 'functional', 'data-element'];
const WORDS: Record<string, number> = { no: 0, zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, twenty: 20, thirty: 30, sixty: 60, ninety: 90 };
const N = String.raw`(\d[\d,]*(?:\.\d+)?|${Object.keys(WORDS).join('|')})`;
export const toNumber = (s: string): number => WORDS[s.toLowerCase()] ?? Number(s.replace(/,/g, ''));
const VAGUE = /\b(appropriate(?:ly)?|timely|where possible|if possible|as needed|(?<!marked )as required|reasonabl[ey]|as soon as possible|user-friendly|easy to use)\b/i;

const REJECT = /^(?:reject|deny|decline|refuse|disallow|exclude)$/, REVIEW = /^(?:route|send|refer|hold|flag|pend|queue|escalate|suspend|forward)$/;
const ACCEPT = /^(?:accept|approve|load|apply|admit|enrol|enroll|pay|process)$/, CHECK = /^(?:confirm|validate|verify|check|ensure)$/;
const REVIEW_WORDS = /\b(review|approval|approve|investigat\w+|manual\w*|suspense)\b/i;
const PASSIVE: Record<string, string> = { rejected: 'reject', denied: 'deny', declined: 'decline', refused: 'refuse', excluded: 'exclude', routed: 'route', sent: 'send', referred: 'refer', held: 'hold', flagged: 'flag', pended: 'pend', queued: 'queue', escalated: 'escalate', suspended: 'suspend', forwarded: 'forward', accepted: 'accept', approved: 'approve', loaded: 'load', applied: 'apply', admitted: 'admit', enrolled: 'enroll', paid: 'pay', processed: 'process' };

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
const sentenceCase = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60).replace(/-$/, '');
/** "its coverage effective date on the record" -> "coverage effective date" */
const noun = (s: string) => squash(s.replace(/\b(?:on|of|in|for|from) (?:the|each|every|that|a) (?:detail )?(?:record|member|row|transaction)\b/gi, ' ').replace(/^(?:the|a|an|its|their|any|each|every|whose)\s+/i, ''));
const isDate = (s: string) => /\b(date|day)\b/i.test(s);
/** Whether the words are about a whole file rather than one record in it. */
const aboutFile = (s: string) => /\b(?:whole|each|every|any|a|the|single|only|inbound|rejected)\s+(?:inbound |whole |single )?files?\b(?! layout)|\b(?:header|trailer)\b/i.test(s);

interface Parsed { conditions: Condition[]; fields: FieldDef[]; note?: string }
interface Env { enums: Map<string, FieldDef>; elements: DraftElement[]; scope: RuleScope }

// ---------- conditions ----------

/** "A = addition" -> { value: 'addition', label: 'Addition (A)' }. A list of ranges or free text gives nothing. */
function optionsOf(e: DraftElement | undefined): { value: string; label: string; code: string }[] {
  const out: { value: string; label: string; code: string }[] = [];
  for (const raw of e?.allowedValues ?? []) {
    const m = raw.match(/^\s*([A-Za-z0-9]{1,6})\s*=\s*(.+?)\s*$/); if (!m) continue;
    out.push({ value: m[2].toLowerCase(), label: `${sentenceCase(m[2])} (${m[1]})`, code: m[1] });
  }
  return out.length >= 2 ? out : [];
}
function enumField(name: string, said: string, env: Env): { field: FieldDef; value: string } {
  const key = slug(name);
  const el = env.elements.find((e) => name.toLowerCase().endsWith(e.name.toLowerCase()) && optionsOf(e).length);
  const known = optionsOf(el); const w = said.toLowerCase();
  const hit = known.find((o) => o.code.toLowerCase() === w || o.value === w || o.value.startsWith(`${w} `));
  const value = hit?.value ?? w;
  const had = env.enums.get(key);
  const options = had?.options ?? known.map(({ value: v, label }) => ({ value: v, label }));
  if (!options.some((o) => o.value === value)) options.push({ value, label: /^[A-Z0-9]{1,6}$/.test(said) ? said : sentenceCase(said) });
  const field: FieldDef = had ?? { key, label: sentenceCase(name), type: 'enum', scope: env.scope, options };
  env.enums.set(key, field);
  return { field, value };
}
const PER: Record<string, number> = { day: 1, week: 7, month: 30, year: 365 };
function dateField(name: string, reference: string, env: Env): FieldDef {
  const ref = squash(reference.replace(/^(?:its|their)\s+/i, 'the ')); const other = noun(ref);
  const label = noun(name);
  // counted from another date of the same record: that date is a slider of its own
  const relative = isDate(other) && !/\b(?:file|receipt|received|process\w*|today|current|request|submission|run)\b/i.test(other) && slug(other) !== slug(label);
  return { key: slug(label), label: sentenceCase(label), type: 'date-offset', scope: env.scope, reference: /^(?:the|a|an|today)\b/i.test(ref) ? ref : `the ${ref}`, ...(relative ? { relativeTo: slug(other) } : {}) };
}
const cmp = (w: string): Op => {
  const s = w.toLowerCase();
  return /no more than|at most|up to|within|not exceed/.test(s) ? '<=' : /at least|no less than|no fewer than|minimum/.test(s) ? '>=' : /less|fewer|under|below|smaller|shorter|younger/.test(s) ? '<' : /exactly/.test(s) ? '=' : '>';
};
const COMPARE = String.raw`(?:more than|greater than|larger than|longer than|older than|higher than|over|above|less than|fewer than|smaller than|shorter than|younger than|under|below|at least|at most|no more than|no less than|no fewer than|up to|exactly)`;
const FLIP: Record<Op, Op> = { '>': '<=', '>=': '<', '<': '>=', '<=': '>', '=': '!=', '!=': '=', in: 'in' };
const one = (field: FieldDef, op: Op, value: PlayValue, note?: string): Parsed => ({ conditions: [{ field: field.key, op, value }], fields: [field], note });

/** One test in words. Undefined when the wording holds none this can read. */
export function parseCondition(raw: string, env: Env): Parsed | undefined {
  const s = squash(raw.replace(/[.,;]+$/, '').replace(/\s+to (?:the )?[A-Z][\w]*(?: [\dA-Z][\w]*)*$/, ''));
  let m: RegExpMatchArray | null;
  // "coverage effective date (is) more than 90 days after the date the file is processed"
  if ((m = s.match(new RegExp(`^(.+?)(?:\\s+(?:is|are|falls|was))?\\s+(${COMPARE}|within)?\\s*${N}\\s+(?:calendar |business |working )?(day|week|month|year)s?\\s+(after|before|from|prior to|past)\\s+(.+)$`, 'i'))) && isDate(m[1])) {
    const after = !/before|prior/i.test(m[5]); const n = toNumber(m[3]) * PER[m[4].toLowerCase()]; const op = cmp(m[2] ?? 'exactly');
    const f = dateField(m[1], m[6], env);
    const note = [/month|year/i.test(m[4]) ? `One ${m[4].toLowerCase()} is counted as ${PER[m[4].toLowerCase()]} days.` : '', /\b(?:business|working) /i.test(s) ? 'Business days are counted as calendar days here.' : ''].filter(Boolean).join(' ') || undefined;
    return one(f, after ? op : ({ '>': '<', '>=': '<=', '<': '>', '<=': '>=', '=': '=', '!=': '!=', in: 'in' } as Record<Op, Op>)[op], after ? n : -n, note);
  }
  // "termination date is earlier than its effective date"
  if ((m = s.match(/^(.+?)\s+(?:is|are|falls|comes)\s+(earlier than|before|prior to|later than|after)\s+(.+)$/i)) && isDate(m[1])) return one(dateField(m[1], m[3], env), /earlier|before|prior/i.test(m[2]) ? '<' : '>', 0);
  // "a future coverage effective date"
  if ((m = s.match(/^(?:a |an |the )?(future|past)\s+(.+? date)$/i))) return one(dateField(m[2], 'the date the file is processed', env), /future/i.test(m[1]) ? '>' : '<', 0, `"${sentenceCase(m[1])}" is read as ${/future/i.test(m[1]) ? 'after' : 'before'} the day of processing.`);
  // "more than 5% of its detail records fail validation", "10% or more of ..."
  if ((m = s.match(new RegExp(`^(${COMPARE})?\\s*(\\d+(?:\\.\\d+)?)\\s*%(\\s+or more)?\\s+of\\s+(?:its|the|their)\\s+(.+?)\\s+((?:fail|pass|is|are|have|has|were|contain|exceed|miss)\\w*)\\s*(.*)$`, 'i')))) {
    const name = squash(`${m[4]} that ${m[5]} ${m[6]}`);
    return one({ key: slug(name), label: sentenceCase(name), type: 'number', scope: env.scope, unit: '%' }, m[3] ? '>=' : cmp(m[1] ?? 'exactly'), Number(m[2]));
  }
  // "a match on name and date of birth finds more than one PlanCore 6 member", "each file has exactly one header record"
  if ((m = s.match(new RegExp(`^(.+?)\\s+(finds?|returns?|has|have|contains?|holds?|includes?)\\s+(${COMPARE})\\s+${N}\\s+(.+)$`, 'i')))) {
    const found = /find|return/i.test(m[2]); const things = m[5].replace(/s$/, ''); const subject = noun(m[1]);
    const name = `number of ${things}s ${found ? `found by ${m[1]}` : `in the ${subject}`}`;
    return one({ key: slug(name), label: sentenceCase(name), type: 'number', scope: env.scope }, cmp(m[3]), toNumber(m[4]));
  }
  // "distance exceeds 30 miles", "age is at least 18 years"
  if ((m = s.match(new RegExp(`^(.+?)\\s+(?:(?:is|are|was)\\s+)?(${COMPARE}|exceeds?|does not exceed)\\s+\\$?${N}\\s*(%|[A-Za-z]+(?: old)?)?$`, 'i')))) {
    const name = noun(m[1]); const unit = m[4]?.replace(/ old$/i, '');
    return one({ key: slug(name), label: sentenceCase(name), type: 'number', scope: env.scope, ...(unit ? { unit } : {}) }, /not exceed/i.test(m[2]) ? '<=' : /exceed/i.test(m[2]) ? '>' : cmp(m[2]), toNumber(m[3]));
  }
  // "header environment indicator is T", "maintenance type code indicates an addition"
  if ((m = s.match(/^(.+?)\s+(is|equals|indicates|says|shows)\s+(not\s+)?(?:an?\s+)?["']?([A-Za-z0-9][\w-]*)["']?$/i))) {
    const name = noun(m[1]); const el = env.elements.find((e) => name.toLowerCase().endsWith(e.name.toLowerCase()) && optionsOf(e).length);
    if (/^[A-Z0-9]{1,6}$/.test(m[4]) || /indicat|equal|says|shows/i.test(m[2]) || /\b(code|status|type|indicator|plan|level|category|tier|class|flag)$/i.test(name) || el) {
      if (!/^(?:valid|invalid|missing|blank|empty|present|required|unknown)$/i.test(m[4])) { const { field, value } = enumField(name, m[4], env); return one(field, m[3] ? '!=' : '=', value); }
    }
  }
  return undefined;
}

/** Turn a negative statement round, so that a switch always reads as the good state. */
export function positive(s: string): { yes: string; no: string; negated: boolean } {
  const t = squash(s);
  const base = (v: string) => (/(?:s|x|ch|sh)$/.test(v) || /[^aeiou]o$/.test(v) ? `${v}es` : /[^aeiou]y$/.test(v) ? `${v.slice(0, -1)}ies` : `${v}s`);
  let m: RegExpMatchArray | null;
  if ((m = t.match(/^(.*?)\bdoes not (\w+)(.*)$/i))) return { yes: `${m[1]}${base(m[2])}${m[3]}`, no: t, negated: true };
  if ((m = t.match(/^(.*?)\bdo not (\w+)(.*)$/i))) return { yes: `${m[1]}${m[2]}${m[3]}`, no: t, negated: true };
  if ((m = t.match(/^(.*?)\b(is|are|has|have|was) not\b(.*)$/i))) return { yes: `${m[1]}${m[2]}${m[3]}`, no: t, negated: true };
  if ((m = t.match(/^(.*?)\bis (missing|blank|empty|invalid)\b(.*)$/i))) return { yes: `${m[1]}is ${/invalid/i.test(m[2]) ? 'valid' : 'filled in'}${m[3]}`, no: t, negated: true };
  if (/\bor (?:is|are|has|have|was|does)\b/i.test(t)) return { yes: t, no: `it is not true that ${t}`, negated: false };
  if (/^every\b/i.test(t)) return { yes: t, no: `not ${t[0].toLowerCase()}${t.slice(1)}`, negated: false };
  if ((m = t.match(/^(.*?)\b(?:(is|are|was|has|have)(?= (?:passed|been|\w+ed)\b| \w+)|(holds|exists|equals|meets|follows|matches|contains|carries|appears|passes)|(hold|exist|equal|meet|follow|match|contain|carry|appear|pass))\b(.*)$/i))) {
    const root = ({ matches: 'match', passes: 'pass', carries: 'carry' } as Record<string, string>)[m[3]?.toLowerCase()] ?? m[3]?.replace(/s$/, '');
    return { yes: t, no: `${m[1]}${m[2] ? `${m[2]} not` : m[3] ? `does not ${root}` : `do not ${m[4]}`}${m[5]}`, negated: false };
  }
  return { yes: t, no: `it is not true that ${t}`, negated: false };
}
/** A yes or no question for wording that has no number or code in it. `bad` is the state in which the rule fires. */
function yesNo(text: string, firesWhenTrue: boolean, env: Env): Parsed {
  const s = squash(text.replace(/\bon each (?:detail )?record\b/gi, 'on the record').replace(/\bthe (plan code|relationship code|subscriber) on the record\b/gi, 'the $1').replace(/^(?:each|its)\s+/i, 'the '));
  const p = positive(s); const key = slug(p.yes);
  return one({ key, label: sentenceCase(p.yes), falseLabel: sentenceCase(p.no), type: 'boolean', scope: env.scope }, '=', p.negated ? !firesWhenTrue : firesWhenTrue);
}
function invert(p: Parsed): Parsed | undefined {
  const c = p.conditions[0]; if (p.conditions.length !== 1 || c.op === 'in') return undefined;
  return { ...p, conditions: [typeof c.value === 'boolean' ? { ...c, value: !c.value } : { ...c, op: FLIP[c.op] }] };
}
/** Several tests joined by "and": each part must be readable by itself, else the whole is tried as one. */
function parseAll(text: string, env: Env): Parsed | undefined {
  const whole = parseCondition(text, env); if (whole) return whole;
  const parts = text.split(/\s+and\s+(?:whose\s+|that\s+)?/i); if (parts.length < 2) return undefined;
  const got = parts.map((x) => parseCondition(x, env));
  return got.every((x) => x) ? merge(got as Parsed[]) : undefined;
}
const merge = (l: Parsed[]): Parsed => ({ conditions: l.flatMap((p) => p.conditions), fields: l.flatMap((p) => p.fields), note: [...new Set(l.map((p) => p.note).filter(Boolean))].join(' ') || undefined });

// ---------- statements ----------

/** What the documents say happens to something that fails a check, read from the requirement that says so. */
interface Failure { outcome: Outcome; from?: string }
function failureRule(reqs: DraftRequirement[]): Failure {
  for (const r of reqs) if (/\b(?:records?|members?|transactions?|rows?|applications?|claims?|requests?)\s+(?:that|which)\s+fail\w*\b.*\b(?:validation|checks?|edits?)\b/i.test(r.statement)) {
    if (/\b(?:suspense|review|queue|hold|held|manual)\b/i.test(r.statement)) return { outcome: 'review', from: r.id };
    if (/\breject/i.test(r.statement)) return { outcome: 'reject', from: r.id };
  }
  return { outcome: 'reject' };
}
interface Main { verb: string; not: boolean; object: string; conds: string[]; until?: string; onlyAccept?: boolean }
/** Splits "Where COND, the system shall VERB OBJECT when COND" into its parts. */
function readMain(statement: string): Main | undefined {
  let s = squash(statement).replace(/\.$/, ''); const conds: string[] = [];
  const lead = s.match(/^(?:when|where|if)\s+(.+?),\s+(?=(?:the|a|an|each|any|every|enrol\w*|it)\b)(.+)$/i);
  if (lead) { conds.push(lead[1]); s = lead[2]; }
  const m = s.match(/^(.*?)\b(?:shall|should|must|will|may|can)\s+(not\s+|never\s+)?(\w+)\b\s*(.*)$/i); if (!m) return undefined;
  let verb = m[3].toLowerCase(), object = m[4]; const not = !!m[2];
  if (verb === 'be') {
    const p = object.match(/^(not\s+)?(\w+)\b\s*(.*)$/i); const act = p && PASSIVE[p[2].toLowerCase()]; if (!p || !act) return undefined;
    const tail = p[3].match(/^(.*?)\b((?:when|where|if|until|unless)\b.*)$/i);
    verb = act; object = squash(`${m[1]} ${tail?.[2] ?? ''}`);
    if (REVIEW.test(verb)) object = `${object} [${tail ? tail[1] : p[3]}]`;
  }
  let until: string | undefined;
  const tail = object.match(/^(.*?)\s+(when|where|if|until|unless)\s+(.+?)(\s*\[.*\])?$/i);
  if (tail) { object = tail[1] + (tail[4] ?? ''); if (/until|unless/i.test(tail[2])) until = tail[3]; else if (!/^(?:received|requested|ready|needed|available)$/i.test(tail[3])) conds.push(tail[3]); }
  const onlyAccept = /^only\b/i.test(object);
  return { verb, not, object: object.replace(/^only\s+/i, ''), conds, until, onlyAccept };
}
/** Tests held in the object itself: "any record whose X is more than ...", "additions with a X date more than ...", "any file larger than 200 MB". */
function objectTests(object: string): { head: string; tests: string[]; size?: string } {
  const o = squash(object.replace(/\s*\[.*\]$/, '').replace(/\s+(?:for|to)\s+[^,]*\b(?:review|approval|suspense)\b.*$/i, '').replace(/\s+without\s+.*$/i, '').replace(/\s+to (?:the )?[A-Z][\w]*(?: [\dA-Z][\w]*)*$/, ''));
  const q = o.match(/^(.+?)\s+(?:whose|with|that have|which have|having)\s+(.+)$/i);
  if (q) return { head: q[1], tests: [q[2]] };
  const size = o.match(new RegExp(`^(.+?)\\s+((?:larger|smaller|longer|greater|older|younger|more|less)\\s+than\\s+.+)$`, 'i'));
  if (size) return { head: size[1], tests: [], size: `${/old|young/i.test(size[2]) ? 'age of the' : 'size of the'} ${noun(size[1])} ${size[2]}` };
  return { head: o, tests: [] };
}

/** Requirements that are a limit rather than an instruction: "shall be 11 characters", "must be one of A, B or C". */
function readLimit(statement: string, env0: Env): (Parsed & { scope: RuleScope }) | undefined {
  const s = squash(statement).replace(/\.$/, '');
  const m = s.match(/^(.+?)\s+(?:shall|must|should|may|can)\s+(?:only\s+)?(.+)$/i);
  const env = (subject: string): Env => ({ ...env0, scope: aboutFile(subject) && !/^(?:every|each|any|a|the) (?:detail )?record/i.test(subject) ? 'file' : 'member' });
  let v: RegExpMatchArray | null;
  if ((v = s.match(new RegExp(`^(.+?)\\s+(?:is|are|(?:shall|must|should) (?:be|remain))\\s+valid for\\s+(?:up to\\s+)?${N}\\s+(day|week|month|year)s?`, 'i')))) {
    const e = env(v[1]); const name = `days since the ${noun(v[1])} was issued`;
    return { ...one({ key: slug(name), label: sentenceCase(name), type: 'number', scope: e.scope, unit: 'days' }, '>', toNumber(v[2]) * PER[v[3].toLowerCase()]), scope: e.scope };
  }
  if (!m) return undefined;
  const subject = m[1], rest = m[2]; const e = env(subject); const out = (p: Parsed) => ({ ...p, scope: e.scope });
  if ((v = rest.match(new RegExp(`^be (?:exactly )?${N}\\s+(?:alphanumeric |numeric )?(characters?|digits?|bytes?)\\b`, 'i')))) {
    const about = noun(subject.replace(/\s+in an? (?:inbound )?file$/i, '')); const name = `length of the ${about}`; const unit = v[2].replace(/s$/i, '') + 's';
    return out(one({ key: slug(name), label: sentenceCase(name), type: 'number', scope: e.scope, unit }, '!=', toNumber(v[1])));
  }
  if ((v = rest.match(new RegExp(`^(?:contain|hold|have|include)\\s+(${COMPARE})\\s+${N}\\s+(.+)$`, 'i')))) {
    const name = `number of ${v[3]} in the ${noun(subject).replace(/^(?:single|inbound)\s+/i, '')}`;
    return out(one({ key: slug(name), label: sentenceCase(name), type: 'number', scope: e.scope }, FLIP[cmp(v[1])], toNumber(v[2])));
  }
  if ((v = rest.match(new RegExp(`^(?:be|live|reside|work) within\\s+${N}\\s+(\\w+)\\s+of\\s+(.+)$`, 'i')))) {
    const name = `${/mile|kilomet|km/i.test(v[2]) ? 'distance' : v[2]} from the ${noun(subject)} to ${v[3]}`;
    return out(one({ key: slug(name), label: sentenceCase(name), type: 'number', scope: e.scope, unit: v[2] }, '>', toNumber(v[1])));
  }
  if ((v = rest.match(new RegExp(`^be (?:aged )?(${COMPARE})\\s+${N}(?:\\s+(\\w+))?( old)?$`, 'i')))) {
    const name = v[4] || /years?/i.test(v[3] ?? '') ? `age of the ${noun(subject).replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())}` : noun(subject);
    return out(one({ key: slug(name), label: sentenceCase(name), type: 'number', scope: e.scope, ...(v[3] ? { unit: v[3] } : {}) }, FLIP[cmp(v[1])], toNumber(v[2])));
  }
  if ((v = rest.match(/^be one of (?:the following:?\s*)?(.+)$/i))) {
    const list = v[1].split(/\s*,\s*(?:or\s+|and\s+)?|\s+or\s+|\s+and\s+/i).map(squash).filter((x) => x && x.length <= 30);
    if (list.length >= 2) {
      const name = noun(subject); const field: FieldDef = { key: slug(name), label: sentenceCase(name), type: 'enum', scope: e.scope, options: [...list.map((x) => ({ value: x.toLowerCase(), label: sentenceCase(x) })), { value: 'something else', label: 'Something else' }] };
      return out(one(field, '=', 'something else'));
    }
  }
  if (/^(?:be (?:present|provided|populated|filled in|supplied)|have an? .+)$/i.test(rest) && !VAGUE.test(rest)) return out(yesNo(/^be/i.test(rest) ? `${subject} is ${rest.slice(3)}` : `${subject} has ${rest.slice(5)}`, false, e));
  return undefined;
}

const says = (r: DraftRequirement, f: Failure) => (f.from ? `${r.id} does not say what happens when the check fails. ${f.from} says such records are ${f.outcome === 'review' ? 'set aside for a person to look at, so this is drafted as manual review' : 'rejected, so this is drafted as a rejection'}.` : `${r.id} does not say what happens when the check fails. It is drafted as a rejection.`);

function draftOne(r: DraftRequirement, env0: Omit<Env, 'scope'>, fail: Failure): DraftRule | string {
  if (VAGUE.test(r.statement)) return `Its wording has no exact test ("${r.statement.match(VAGUE)![0]}").`;
  const main = readMain(r.statement);
  const act: Outcome | 'check' | undefined = !main ? undefined
    : CHECK.test(main.verb) && !main.not ? 'check'
      : REJECT.test(main.verb) ? (main.not ? 'accept' : 'reject')
        : ACCEPT.test(main.verb) ? (main.not ? 'reject' : 'accept')
          : REVIEW.test(main.verb) && !main.not && REVIEW_WORDS.test(main.object) ? 'review' : undefined;
  if (!main || !act) {
    const l = readLimit(r.statement, { ...env0, scope: 'member' });
    if (!l) return 'It does not say when to accept, reject or review something.';
    const f: Failure = l.scope === 'file' ? { outcome: 'reject' } : fail;
    return { requirementId: r.id, when: l.conditions, fields: l.fields, outcome: f.outcome, scope: l.scope, note: [l.note, says(r, f)].filter(Boolean).join(' ') };
  }
  if (act === 'check') {
    const that = main.object.match(/^that\s+(.+)$/i); const against = main.object.match(/^(.+?)\s+against\s+(.+)$/i);
    if (!that && !against) return 'It asks for a check but does not say what must be true.';
    const pred = squash([that ? that[1] : `${against![1]} meet ${against![2]}`, ...main.conds].join(' when '));
    const scope: RuleScope = aboutFile(pred) ? 'file' : 'member'; const env: Env = { ...env0, scope };
    const p = parseCondition(pred.replace(/^each /i, ''), env); const bad = (p && invert(p)) ?? yesNo(pred, false, env);
    const f: Failure = scope === 'file' ? { outcome: 'reject' } : fail;
    return { requirementId: r.id, when: bad.conditions, fields: bad.fields, outcome: f.outcome, scope, note: [bad.note, says(r, f)].filter(Boolean).join(' ') };
  }
  const obj = objectTests(main.object); const texts = [...obj.tests, ...(obj.size ? [obj.size] : []), ...main.conds];
  const scope: RuleScope = /\bfiles?\b/i.test(obj.head.replace(/\s+(?:from|in) (?:a|the|any|each) (?:inbound )?file\b.*$/i, '')) || (main.until && aboutFile(main.until)) || (!obj.tests.length && !obj.size && main.conds.some(aboutFile) && !/\b(?:record|member)s?\b/i.test(obj.head)) ? 'file' : 'member';
  const env: Env = { ...env0, scope }; const got: Parsed[] = [];
  // "additions", "changes": the kind of record, when a code elsewhere in the requirements has that value
  const kind = obj.head.toLowerCase().split(' ').pop()!.replace(/s$/, '');
  const byKind = [...env.enums.values()].filter((f) => f.scope === scope && f.options?.some((o) => o.value === kind));
  if (byKind.length === 1 && !main.conds.some((c) => new RegExp(`\\b${kind}\\b`, 'i').test(c))) got.push(one(byKind[0], '=', kind));
  for (const t of texts) {
    const p = parseAll(t, env);
    if (p) got.push(p);
    else if (act === 'accept' && !main.onlyAccept) return 'The condition it accepts on is not a test this can read.';
    else got.push(yesNo(t, !main.onlyAccept, env));
  }
  if (main.until) got.push(yesNo(main.until, false, env));
  if (!texts.length && !main.until) return 'It does not say under what condition.';
  if (main.onlyAccept) {
    const p = got.length === 1 ? texts.length === 1 && got[0].conditions[0].value !== true && typeof got[0].conditions[0].value !== 'boolean' ? invert(got[0]) : got[0] : undefined;
    if (!p) return 'It accepts on several conditions at once, which has to be split by hand.';
    return { requirementId: r.id, when: p.conditions, fields: p.fields, outcome: 'reject', scope, note: 'Drafted from "only": everything else is rejected.' };
  }
  const p = merge(got);
  return { requirementId: r.id, when: p.conditions, fields: p.fields, outcome: act, scope, ...(p.note ? { note: p.note } : {}) };
}

export function draftFromRules(requirements: DraftRequirement[], elements: DraftElement[] = []): Draft {
  const reqs = requirements.filter((r) => TYPES.includes(r.type));
  const env = { enums: new Map<string, FieldDef>(), elements }; const fail = failureRule(requirements);
  for (const r of reqs) draftOne(r, env, fail); // a first read, so that every code and its values are known
  const rules: DraftRule[] = []; const skipped: SkippedRequirement[] = [];
  for (const r of reqs) {
    const d = r.id === fail.from ? 'It says what happens to records that fail a check. The other rules use it.' : draftOne(r, env, fail);
    if (typeof d === 'string') skipped.push({ requirementId: r.id, statement: r.statement, reason: d }); else rules.push(d);
  }
  // "shall not load it" beside "shall route it for review" in one source sentence is one instruction, not a rejection
  const cites = new Map(reqs.map((r) => [r.id, new Set(r.sentences)]));
  for (const d of rules) {
    if (d.outcome !== 'reject') continue;
    const twin = rules.find((x) => x !== d && x.outcome === 'review' && JSON.stringify(x.when) === JSON.stringify(d.when) && [...cites.get(x.requirementId)!].some((s) => cites.get(d.requirementId)!.has(s)));
    if (twin) { d.outcome = 'review'; d.note = [d.note, `The same source sentence sends the record to review (${twin.requirementId}), so "not loaded" is read as waiting for that review, not as a rejection.`].filter(Boolean).join(' '); }
  }
  // two requirements that count the same date from different days share one slider: say so on the later one
  const first = new Map<string, string>();
  for (const d of rules) for (const f of d.fields) {
    if (f.type !== 'date-offset' || !f.reference) continue;
    const had = first.get(f.key); if (!had) { first.set(f.key, f.reference); continue; }
    if (had !== f.reference) d.note = [d.note, `${d.requirementId} counts from ${f.reference}. The form has one slider, counted from ${had}, as if both were the same day.`].filter(Boolean).join(' ');
  }
  return { rules, skipped };
}
