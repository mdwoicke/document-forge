// The rules-only dealer: turns a question or a requirement into two readings with a worked example, or says why it is
// not suited. Pure, and it never guesses: an example is only given when it is simple arithmetic on the words themselves.
//
// Questions: "from A or from B?", "Should X be A or B?", "A, or B?", "… for every file, but … accepted files only. Which
// applies?" and permissions ("May X …?"). Requirements: deadlines, limits and counts whose boundary can be read two ways,
// and the gaps the quality stage wrote down as "It does not say whether …".
import type { NotSuitedReason, Reading, ReadingKey } from '../../../shared/quickfire.ts';
import { addDays, addWorkdays, clock, daysBetween, FRIDAY, isWorkday, minutes, MONDAY, say, weekday, workdaysBetween } from './dates.ts';

export interface RuleReq { id: string; statement: string; /** the quality stage's notes on it */ notes: string[] }
export interface Draft { prompt: string; example?: string; exampleNote?: string; readings: Record<ReadingKey, Reading> }
export type Verdict = { draft: Draft } | { reason: Exclude<NotSuitedReason, 'model'> };
export interface ReqDraft extends Draft { /** same rule and same words: one card for all its requirements */ key: string; requirementIds: string[]; question: string; why: string }

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const low = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);
const an = (s: string) => `${/^[aeiou]/i.test(s) ? 'an' : 'a'} ${s}`;
const squeeze = (s: string) => s.replace(/\s+/g, ' ').trim();
const num = (n: number) => n.toLocaleString('en-US');
const both = (a: Reading, b: Reading): Record<ReadingKey, Reading> => ({ A: a, B: b });
const nth = (n: number) => `${n}${n > 10 && n < 14 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'}`;
const WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const toNumber = (s: string) => WORDS[s.toLowerCase()] ?? Number(s.replace(/,/g, ''));

// ---------- questions ----------

const AUX = 'should|must|may|might|can|could|does|do|did|is|are|was|were|will|would|has|have';
const WH = 'what|which|who|whom|whose|how|where|when|why';
const MORE = new RegExp(`\\band (?:(?:for|by|from|in|on|at|to|with|within) )?(?:${WH}|whether|${AUX})\\b|, (?:(?:for|by|from|in|on|at|to|with|within) )?(?:${WH})\\b`, 'i');
const LEAD = new RegExp(`^(?:when|where|if|while|since|once)\\b[^?]*?, (?=(?:${AUX})\\b)`, 'i');

/** Two readings of a question, or why it cannot be a card. */
export function readQuestion(text: string, reqs: RuleReq[] = []): Verdict {
  const q = squeeze(text);
  if ((q.match(/\?/g) ?? []).length > 1) return { reason: 'several' };
  if (!q.endsWith('?')) return { reason: 'unclear' };
  const parts = q.split(/(?<=[.!])\s+(?=[A-Z])/);
  const last = parts.at(-1)!; const before = parts.slice(0, -1).join(' ');
  if (MORE.test(last.replace(LEAD, '')) || /^what are the [^?]*, [^?]* and /i.test(last)) return { reason: 'several' };

  if (/^which (?:\w+ )?(?:one )?(?:applies|is right|is correct|should apply|do we follow)\?$/i.test(last)) {
    const draft = everyOrSome(before) ?? thisButThat(before);
    return draft ? { draft } : { reason: 'unclear' };
  }
  const ask = last.replace(LEAD, '').replace(/\?$/, '');
  if (new RegExp(`^(?:(?:by|on|in|at|to|from|for|with|within|under) )?(?:${WH})\\b`, 'i').test(ask)) return { reason: refusal(ask) };

  if (/ (?:or|rather than) /i.test(ask)) {
    const alt = alternatives(ask);
    if ('reason' in alt) return alt;
    return { draft: countFrom(ask, alt, reqs) ?? plain(ask, alt) };
  }
  // a permission is a choice; "Is …?" and "Does …?" ask for a fact
  if (/^(?:should|must|may) /i.test(ask)) {
    if (/, and /i.test(ask)) return { reason: 'several' };
    return { draft: { prompt: `${cap(ask)}?`, readings: both({ label: 'Yes', answer: 'Yes.' }, { label: 'No', answer: 'No.' }) } };
  }
  return { reason: new RegExp(`^(?:${AUX})\\b`, 'i').test(ask) ? 'fact' : 'unclear' };
}

function refusal(ask: string): Exclude<NotSuitedReason, 'model'> {
  if (/\b(?:measurable|acceptance criteria|user-friendly|easy to use|appropriate)\b/i.test(ask)) return 'untestable';
  if (/^(?:who|whom|whose)\b|^which (?:role|person|team|user|approver)\b|\bwhen\b|^(?:by|on|at) (?:what|which) (?:date|day|time)|^what (?:date|time)|^how (?:many|much|long|soon|often|quickly|large|big)\b/i.test(ask)) return 'supply';
  return 'fact';
}

interface Alt { a: string; b: string }
/** The two things either side of "or". Refuses rather than cut a phrase in the wrong place. */
export function alternatives(ask: string): Alt | { reason: 'choices' | 'unclear' } {
  const comma = ask.split(/, or /i);
  const cut = comma.length === 2 ? comma : ask.split(/ (?:or|rather than) /i);
  if (cut.length !== 2) return { reason: cut.length > 2 ? 'choices' : 'unclear' };
  const left = cut[0].trim(); const b = cut[1].trim();
  if (comma.length === 2 && !new RegExp(`^(?:${AUX})\\b`, 'i').test(left)) return { a: left, b }; // "Due Monday 6 pm, or end of day Monday?"
  const lead = /^(from|to|by|at|on|in|before|after|for|within|with|as|under|per|the|an?|every|each|only|when|if)\b/i.exec(b)?.[1];
  let a: string | undefined;
  if (lead) {
    const i = left.toLowerCase().lastIndexOf(` ${lead.toLowerCase()} `);
    if (i > 0) a = left.slice(i + 1);
  }
  if (!a && / be /i.test(left)) a = left.slice(left.toLowerCase().lastIndexOf(' be ') + 4);
  if (!a && b.split(' ').length === 1) a = left.split(' ').at(-1);
  if (!a || a.toLowerCase() === b.toLowerCase()) return { reason: 'unclear' };
  const head = left.slice(0, left.length - a.length).trimEnd();
  if (/,/.test(a) || head.endsWith(',')) return { reason: 'choices' }; // "red, amber or green"
  return { a: a.trim(), b };
}

function plain(ask: string, { a, b }: Alt): Draft {
  return { prompt: `${cap(ask)}?`, readings: both({ label: cap(a), answer: `${cap(a)}, not ${low(b)}.` }, { label: cap(b), answer: `${cap(b)}, not ${low(a)}.` }) };
}

// the order things happen to a file or a record, and how each is said
const EVENTS: Record<string, string> = { creation: 'created', signature: 'signed', submission: 'submitted', dispatch: 'sent', receipt: 'received', approval: 'approved', validation: 'validated', processing: 'processed', loading: 'loaded', posting: 'posted' };
const ORDER = Object.keys(EVENTS);
const eventOf = (s: string) => /^(?:from|on|at) (?:the )?(?:date|day) of (?:the )?(\w+)$/i.exec(s)?.[1].toLowerCase();
const ACTIONS: Record<string, [string, string]> = { reject: ['is rejected', 'passes this check'], hold: ['is held', 'is not held'], refuse: ['is refused', 'is not refused'], flag: ['is flagged', 'is not flagged'], close: ['is closed', 'stays open'], archive: ['is archived', 'is not archived'] };

/** "count from the date of receipt or from the date of processing", tried on a day limit one of its requirements states. */
function countFrom(ask: string, { a, b }: Alt, reqs: RuleReq[]): Draft | undefined {
  const ea = eventOf(a); const eb = eventOf(b);
  if (!ea || !eb || ea === eb || !EVENTS[ea] || !EVENTS[eb]) return undefined;
  for (const r of reqs) {
    const m = /\b(reject|hold|refuse|flag|close|archive)\b.*?\b([a-z]+(?: [a-z]+)? date) (?:is |that is )?more than (\d+) (?:calendar )?days (after|before)\b/i.exec(r.statement);
    if (!m) continue;
    const [hit, miss] = ACTIONS[m[1].toLowerCase()]; const limit = Number(m[3]); const after = m[4].toLowerCase() === 'after';
    const [first, second] = ORDER.indexOf(ea) < ORDER.indexOf(eb) ? [ea, eb] : [eb, ea];
    const d1 = FRIDAY; const d2 = addDays(FRIDAY, 3);
    // one day over the limit from one date, and three days nearer from the other
    const date = after ? addDays(d1, limit + 1) : addDays(d2, -(limit + 1));
    const reading = (event: string, label: string, other: string): Reading => {
      const from = event === first ? d1 : d2; const n = Math.abs(daysBetween(from, date)); const over = n > limit;
      return { label: cap(label), example: `That is ${n} days ${m[4].toLowerCase()} ${event}, ${over ? 'over' : 'within'} the limit of ${limit}.`, result: `The record ${over ? hit : miss}`, answer: `Count ${low(label)}, not ${low(other)}.` };
    };
    if (daysBetween(d1, d2) > limit) continue;
    return {
      prompt: `Does the count start ${low(a)} or ${low(b)}?`,
      example: `A file is ${EVENTS[first]} on ${say(d1)} and ${EVENTS[second]} on ${say(d2, false)}. One of its records has ${an(m[2].toLowerCase())} of ${say(date)}.`,
      exampleNote: `The case tries the rule in ${r.id} only. Your answer covers everything the question asks.`,
      readings: both(reading(ea, a, b), reading(eb, b, a)),
    };
  }
  return undefined;
}

/** "an acknowledgement for every file, accepted or rejected, but … acknowledgements for accepted files only". */
function everyOrSome(before: string): Draft | undefined {
  const m = /\ban? ([a-z]+(?: [a-z]+)?) for every ([a-z]+), ([a-z]+) or ([a-z]+)\b/i.exec(before);
  if (!m) return undefined;
  const [, thing, item, one, two] = m.map((s) => s.toLowerCase());
  const only = new RegExp(`\\bfor (${one}|${two}) ${item}s? only(?: (in the [a-z]+(?: [a-z]+)?))?`, 'i').exec(before.slice(m.index + m[0].length));
  if (!only) return undefined;
  const kept = only[1].toLowerCase(); const left = kept === one ? two : one; const scope = only[2]?.toLowerCase();
  return {
    prompt: `${cap(an(item))} is ${left}. Does it get ${an(thing)}?`,
    example: `${scope ? `${cap(scope)}, a` : 'A'} ${item} arrives and is ${left}.`.replace(/\ba (?=[aeiou])/, 'an '),
    readings: both(
      { label: `Every ${item}, ${one} or ${two}`, example: `Every ${item} gets one, so this ${item} does too.`, result: `The ${left} ${item} gets ${an(thing)}`, answer: `Every ${item} gets ${an(thing)}, ${one} or ${two}.` },
      { label: `${cap(kept)} ${item}s only`, example: `Only ${an(kept)} ${item} gets one, and this one was ${left}.`, result: `The ${left} ${item} gets no ${thing}`, answer: `Only ${kept} ${item}s get ${an(thing)}${scope ? ` ${scope}` : ''}. ${cap(an(left))} ${item} gets none.` },
    ),
  };
}

/** Two statements set against each other: "X, but Y. Which applies?" */
function thisButThat(before: string): Draft | undefined {
  const m = before.replace(/[.!]$/, '').split(/,? (?:but|while|whereas) /i);
  if (m.length !== 2 || m.some((s) => s.length < 8)) return undefined;
  const [a, b] = m.map((s) => cap(s.trim()));
  return { prompt: 'Two statements disagree. Which applies?', readings: both({ label: a, answer: `This applies: ${low(a)}. This does not: ${low(b)}.` }, { label: b, answer: `This applies: ${low(b)}. This does not: ${low(a)}.` }) };
}

// ---------- requirements ----------

type ReqRule = (r: RuleReq) => Omit<ReqDraft, 'requirementIds'> | undefined;
const noted = (r: RuleReq, re: RegExp) => { for (const n of r.notes) { const m = re.exec(n); if (m) return m; } return undefined; };

/** "within one business day of receipt": the same time on that day, or its end. */
const businessDay: ReqRule = (r) => {
  const m = /\bwithin (\w+) (business|working) days? (?:of|after|from) (?:the )?(?:date of )?(\w+)/i.exec(r.statement);
  const n = m ? toNumber(m[1]) : NaN;
  if (!m || !Number.isInteger(n) || n < 1 || n > 20) return undefined;
  const day = m[2].toLowerCase(); const phrase = m[0]; const due = addWorkdays(FRIDAY, n);
  const thing = /\b(?:each|every|an?) ([a-z]+(?: [a-z]+)?)\b(?= (?:to|within)\b)/i.exec(r.statement)?.[1].toLowerCase() ?? 'item';
  const days = n === 1 ? `the next ${day} day` : `the ${nth(n)} ${day} day`;
  const starts = m[3].toLowerCase() === 'receipt' ? 'arrives' : 'starts its clock';
  return {
    key: `business-day:${phrase.toLowerCase()}`, why: `"${phrase}" can end at two different times.`,
    question: `Does "${phrase}" mean by the same time on ${days}, or by the end of ${days}?`,
    prompt: `${cap(an(thing))} ${starts} on Friday at 18:00. Is it due by ${weekday(due)} at 18:00, or by the end of ${weekday(due)}?`,
    example: `${cap(an(thing))} ${starts} on ${say(FRIDAY)} at 18:00. The work is finished on ${say(due, false)} at 20:00.`,
    exampleNote: 'There is no public holiday in this case.',
    readings: both(
      { label: `The same time on ${days}`, example: `It was due on ${weekday(due)} at 18:00.`, result: 'Two hours late', answer: `"${cap(phrase)}" means by the same time on ${days}. What arrives on a Friday at 18:00 is due by ${weekday(due)} at 18:00.` },
      { label: `The end of ${days}`, example: `It was due by the end of ${weekday(due)}.`, result: 'On time', answer: `"${cap(phrase)}" means by the end of ${days}. What arrives on a Friday at 18:00 is due by the end of ${weekday(due)}.` },
    ),
  };
};

/** "every 15 minutes between 05:00 and 22:00": is there still a check at 22:00? */
const lastCheck: ReqRule = (r) => {
  const m = /\bevery (\d+) minutes between (\d\d:\d\d) and (\d\d:\d\d)/i.exec(r.statement);
  if (!m) return undefined;
  const step = Number(m[1]); const from = minutes(m[2]); const to = minutes(m[3]);
  if (step < 6 || to <= from || (to - from) % step) return undefined;
  const workdays = /\b(?:business|working) days?\b/i.test(r.statement); const thing = /\bnew ([a-z]+?)s\b/i.exec(r.statement)?.[1].toLowerCase() ?? 'item';
  const lands = clock(to - step + Math.floor(step / 3)); const next = workdays ? addWorkdays(FRIDAY, 1) : addDays(FRIDAY, 1);
  return {
    key: `last-check:${m[0].toLowerCase()}`, why: `It does not say whether the check at ${m[3]} itself still runs.`,
    question: `Is there still a check at ${m[3]}, or is the last one at ${clock(to - step)}?`,
    prompt: `${cap(an(thing))} lands at ${lands}. Is there still a check at ${m[3]}?`,
    example: `${cap(an(thing))} lands on ${say(FRIDAY)} at ${lands}, just after the check at ${clock(to - step)}.`,
    ...(workdays ? { exampleNote: 'The case follows the requirement as it stands: checks on business days only.' } : {}),
    readings: both(
      { label: `The last check is at ${m[3]}`, example: `The check at ${m[3]} finds it.`, result: `Picked up on Friday at ${m[3]}`, answer: `The last check of the day is at ${m[3]}.` },
      { label: `The last check is at ${clock(to - step)}`, example: `The checks have stopped. The next one is at ${m[2]} on ${weekday(next)}.`, result: `Picked up on ${weekday(next)} at ${m[2]}`, answer: `The last check of the day is at ${clock(to - step)}. There is none at ${m[3]}.` },
    ),
  };
};

/** "larger than 200 MB", when the quality stage noted that MB has two meanings. */
const sizeUnit: ReqRule = (r) => {
  const m = /\b(?:larger than|more than|over|exceeding|bigger than) (\d+) ?(KB|MB|GB)\b/i.exec(r.statement);
  if (!m || !noted(r, /\bdecimal or binary\b/i)) return undefined;
  const unit = m[2].toUpperCase(); const p = { KB: 1, MB: 2, GB: 3 }[unit]!; const n = Number(m[1]);
  const dec = n * 1000 ** p; const bin = n * 1024 ** p; const size = n * 1000 ** p * (1 + 0.0125 * p);
  return {
    key: `size:${n}${unit}`, why: `${unit} is used for two different sizes.`, question: `Is ${n} ${unit} counted as ${num(dec)} bytes or as ${num(bin)} bytes?`,
    prompt: `Is ${n} ${unit} exactly ${num(dec)} bytes, or ${num(bin)}?`, example: `A file of ${num(size)} bytes arrives. The limit is ${n} ${unit}.`,
    readings: both(
      { label: `${num(dec)} bytes (decimal)`, example: 'The file is over the limit.', result: 'The file is rejected', answer: `${n} ${unit} means ${num(dec)} bytes (decimal).` },
      { label: `${num(bin)} bytes (binary)`, example: 'The file is within the limit.', result: 'The file passes the size check', answer: `${n} ${unit} means ${num(bin)} bytes (binary).` },
    ),
  };
};

/** "no more than 250,000 records" in one file, when a split file could count as one or as several. */
const splitFile: ReqRule = (r) => {
  const m = /\bno more than ([\d,]+) ((?:[a-z]+ )?[a-z]+s)\b/i.exec(r.statement); const n = m ? toNumber(m[1]) : NaN;
  if (!m || !(n >= 100) || !noted(r, /\bfile split\b.*\bcounts as one file or several\b/i)) return undefined;
  const half = Math.round(n * 0.64); const total = half * 2;
  return {
    key: `split:${n}`, why: 'It does not say whether the parts of a split file are counted together.', question: 'Is a file that was split before it was sent counted as one file, or is each part counted on its own?',
    prompt: 'A large file is sent in two parts. Does the limit apply to the whole, or to each part?', example: `A file of ${num(total)} ${m[2]} is split and arrives as two parts of ${num(half)} each. The limit is ${num(n)}.`,
    readings: both(
      { label: 'The parts count as one file', example: `Together they hold ${num(total)}.`, result: 'Over the limit', answer: `The parts of a split file count as one file, so the limit of ${num(n)} applies to them together.` },
      { label: 'Each part is its own file', example: `Each part holds ${num(half)}.`, result: 'Within the limit', answer: `Each part of a split file counts as its own file, so the limit of ${num(n)} applies to each part.` },
    ),
  };
};

/** Lower-case letters in an identifier of a stated length. */
const lowerCase: ReqRule = (r) => {
  const m = /\b(?:the )?([a-z]+(?: [a-z]+)?) shall be (\d+) alphanumeric characters/i.exec(r.statement); const n = Number(m?.[2]);
  if (!m || n < 4 || n > 40 || !noted(r, /whether lower-?case letters are allowed/i)) return undefined;
  const name = m[1].toLowerCase().replace(/^the /, ''); const id = `ab${Array.from({ length: n - 2 }, (_, i) => (i + 1) % 10).join('')}`;
  return {
    key: `lower-case:${name}`, why: 'It does not say whether lower-case letters are allowed.', question: `Are lower-case letters allowed in the ${name}, or only capitals and digits?`,
    prompt: `Are lower-case letters allowed in the ${name}?`, example: `A record arrives with the ${name} "${id}". It is ${n} characters long.`,
    readings: both(
      { label: 'Lower-case letters are allowed', example: 'Every character is allowed.', result: `The ${name} is valid`, answer: `Lower-case letters are allowed in the ${name}.` },
      { label: 'Capitals and digits only', example: 'The letters "ab" are not allowed.', result: `The ${name} is not valid`, answer: `Only capital letters and digits are allowed in the ${name}.` },
    ),
  };
};

/** A record count that could be counted or copied. */
const countSource: ReqRule = (r) => {
  const m = noted(r, /whether the record count is counted by the system or taken from the (trailer|header)/i);
  if (!m || !/\brecord count\b/i.test(r.statement)) return undefined;
  const part = m[1].toLowerCase();
  return {
    key: `count-source:${part}`, why: 'It does not say where the record count comes from.', question: `Is the record count counted by the system, or taken from the ${part} of the file?`,
    prompt: `Is the record count counted, or copied from the ${part}?`, example: `The ${part} of a file says 1,000 records. The file holds 998.`,
    readings: both(
      { label: 'Counted by the system', example: 'The system counts the records it finds.', result: '998 is recorded', answer: `The record count is counted by the system, not taken from the ${part}.` },
      { label: `Taken from the ${part}`, example: `The system copies the number in the ${part}.`, result: '1,000 is recorded', answer: `The record count is taken from the ${part}, not counted by the system.` },
    ),
  };
};

/** An optional date left blank. */
const blankDate: ReqRule = (r) => {
  const m = noted(r, /whether optional dates such as ([a-z]+(?: [a-z]+)? date) may be blank/i);
  if (!m || !/\bevery date field\b/i.test(r.statement)) return undefined;
  const name = m[1].toLowerCase();
  return {
    key: 'blank-date', why: 'It does not say whether an optional date may be left blank.', question: `May an optional date, such as the ${name}, be left blank, or must every date field be filled in?`,
    prompt: `May an optional date, such as the ${name}, be left blank?`, example: `A record arrives with its ${name} left blank. Everything else on it is valid.`,
    readings: both(
      { label: 'It may be blank', example: 'A blank optional date is not checked.', result: 'The record passes the date check', answer: `An optional date, such as the ${name}, may be left blank. Only dates that are filled in are checked.` },
      { label: 'Every date must be filled in', example: 'A blank is not a valid calendar date.', result: 'The record fails the date check', answer: `Every date field must be filled in, including optional ones such as the ${name}.` },
    ),
  };
};

/** Whether something added in the same file has to come first. */
const sameFile: ReqRule = (r) => {
  const m = noted(r, /whether the (\w+) record must come earlier in the file/i);
  if (!m || !/\bin the same file\b/i.test(r.statement)) return undefined;
  const who = m[1].toLowerCase();
  return {
    key: `same-file:${who}`, why: `It does not say whether the ${who}'s record has to come first.`, question: `May the ${who}'s record come anywhere in the same file, or must it come before the records that need it?`,
    prompt: `Must the ${who}'s record come first in the file?`, example: `Line 10 of a file is a record that needs a ${who} who is not in the system yet. The ${who} is added on line 40 of the same file.`,
    readings: both(
      { label: 'Anywhere in the file', example: `The ${who} is in the file, on line 40.`, result: 'The record on line 10 passes', answer: `The ${who}'s record may come anywhere in the same file.` },
      { label: 'It must come first', example: `At line 10 the ${who} has not been added yet.`, result: 'The record on line 10 fails', answer: `The ${who}'s record must come before the records that need it in the same file.` },
    ),
  };
};

/** "held in suspense for more than 30 calendar days": is the first day day 1? */
const firstDay: ReqRule = (r) => {
  const m = /\b(close|archive|flag) ([a-z]+?)s (?:held|kept|left) (?:in ([a-z]+) )?for more than (\d+) calendar days/i.exec(r.statement);
  if (!m) return undefined;
  const [hit, miss] = ACTIONS[m[1].toLowerCase()]; const item = m[2].toLowerCase(); const n = Number(m[4]); const seen = addDays(MONDAY, n); const place = m[3]?.toLowerCase();
  return {
    key: `first-day:${m[0].toLowerCase()}`, why: 'It does not say whether the first day counts.', question: `Is the day ${an(item)} goes ${place ? `into ${place}` : 'on hold'} counted as day 1, or does the count start the day after?`,
    prompt: `Does the first day count towards the ${n} days?`, example: `${cap(an(item))} goes ${place ? `into ${place}` : 'on hold'} on ${say(MONDAY)}. It is still there on ${say(seen, false)}.`,
    readings: both(
      { label: 'The count starts the day after', example: `${say(seen, false)} is day ${n}, which is not more than ${n}.`, result: `The ${item} ${miss} that day`, answer: `The count starts the day after ${an(item)} goes ${place ? `into ${place}` : 'on hold'}, so day 1 is the next day.` },
      { label: 'The first day is day 1', example: `${say(seen, false)} is day ${n + 1}, which is more than ${n}.`, result: `The ${item} ${hit} that day`, answer: `The day ${an(item)} goes ${place ? `into ${place}` : 'on hold'} counts as day 1.` },
    ),
  };
};

/** "within 10 days", "in the last 30 days": calendar or working days. */
const plainDays: ReqRule = (r) => {
  const m = /\b(within|in the last) (\w+) days?\b/i.exec(r.statement); const n = m ? toNumber(m[2]) : NaN;
  if (!m || !Number.isInteger(n) || n < 2 || n > 60) return undefined;
  const phrase = m[0]; const recent = m[1].toLowerCase() !== 'within'; const thing = /\b(?:every|each) ([a-z]+)\b/i.exec(r.statement)?.[1].toLowerCase() ?? 'item';
  const at = addWorkdays(FRIDAY, n); const cal = daysBetween(FRIDAY, at); const work = workdaysBetween(FRIDAY, at);
  if (cal <= n || work > n || !isWorkday(at)) return undefined;
  const [over, inside] = recent ? [`The ${thing} is no longer included`, `The ${thing} is still included`] : ['Late', 'On time'];
  return {
    key: `plain-days:${phrase.toLowerCase()}`, why: `"${phrase}" does not say which days are counted.`, question: `Does "${phrase}" count calendar days or working days?`,
    prompt: `Does "${phrase}" count every day, or working days only?`,
    example: recent ? `${cap(an(thing))} arrives on ${say(FRIDAY)}. Someone looks on ${say(at)}.` : `The clock starts on ${say(FRIDAY)}. The work is finished on ${say(at)}.`,
    exampleNote: 'There is no public holiday in this case.',
    readings: both(
      { label: 'Calendar days', example: `${cal} calendar days have passed.`, result: over, answer: `"${cap(phrase)}" counts calendar days, weekends included.` },
      { label: 'Working days', example: `${work} working days have passed.`, result: inside, answer: `"${cap(phrase)}" counts working days, Monday to Friday.` },
    ),
  };
};

/** "by the end of the day": when the office closes, or midnight. */
const endOfDay: ReqRule = (r) => {
  const m = /\bby (?:the )?(?:end of (?:the |each |that )?(?:(?:business|working) )?day|close of business)\b/i.exec(r.statement);
  if (!m) return undefined;
  return {
    key: `end-of-day:${m[0].toLowerCase()}`, why: `"${m[0]}" can mean closing time or midnight.`, question: `Does "${m[0]}" mean when the office closes, or midnight?`,
    prompt: `Does "${m[0]}" mean closing time, or midnight?`, example: `Something is due on ${say(FRIDAY)}. It is finished that evening at 20:00.`, exampleNote: 'The case takes 17:00 as closing time.',
    readings: both(
      { label: 'When the office closes', example: 'It was due at 17:00.', result: 'Late', answer: `"${cap(m[0])}" means when the office closes that day.` },
      { label: 'Midnight', example: 'It was due by midnight.', result: 'On time', answer: `"${cap(m[0])}" means by midnight that day.` },
    ),
  };
};

const REQ_RULES: ReqRule[] = [businessDay, lastCheck, sizeUnit, splitFile, sameFile, blankDate, lowerCase, countSource, firstDay, endOfDay, plainDays];

/** One card for each vague boundary, whatever number of requirements share its words. In the order of the requirements. */
export function readRequirements(reqs: RuleReq[]): ReqDraft[] {
  const out = new Map<string, ReqDraft>();
  for (const r of reqs) {
    for (const rule of REQ_RULES) {
      const d = rule({ ...r, statement: squeeze(r.statement) });
      if (!d) continue;
      const had = out.get(d.key);
      if (had) had.requirementIds.push(r.id); else out.set(d.key, { ...d, requirementIds: [r.id] });
      break; // one card a requirement: the clearest rule comes first
    }
  }
  return [...out.values()];
}
