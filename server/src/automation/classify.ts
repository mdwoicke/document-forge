// Decides how each test case is automated: which mutation a file case needs, which endpoint an API
// case calls, and what a person still has to supply. Keyword rules only, no model.
//
// A file case is "complete" only when all of these hold:
//  (a) the rule it exercises is the one its title and expected result name, matched on specific evidence:
//      the rule's words in the title or expected result, plus the field or limit value in the case's own text;
//  (b) the outcome the generated test asserts (accepted or rejected, file or record, and the reason) agrees
//      with the expected result;
//  (c) the generated data exercises the boundary named: a stated record count is generated in full, never
//      silently scaled down.
// Anything else needs a sample file or a confirmed value, and the generated test is skipped with the reason.
import type { GraphNode, TestData } from '../../../shared/types.ts';
import type { Layout, LayoutField } from './layout.ts';

export type Completeness = 'complete' | 'needs-selector' | 'needs-endpoint' | 'needs-sample-file' | 'needs-confirmed-value' | 'support';
export type Mutation =
  | { kind: 'valid'; count: number }
  | { kind: 'volume'; count: number; seconds: number }
  | { kind: 'max-length'; field: string }
  | { kind: 'each-allowed'; field: string; count: number }
  | { kind: 'empty' }
  | { kind: 'bad-file-name' }
  | { kind: 'duplicate-key' }
  | { kind: 'trailer-count'; delta?: number }
  | { kind: 'over-length' }
  /** `index`: the detail record the case names (0-based), default the first; `value`: the invalid date the case uses. */
  | { kind: 'bad-date'; field: string; index?: number; value?: string }
  | { kind: 'not-allowed'; field: string }
  | { kind: 'missing-required'; field: string; index?: number }
  | { kind: 'structure'; change: 'no-header' | 'extra-header' | 'no-trailer' | 'extra-trailer' }
  | { kind: 'no-details' }
  /** A file of `count` detail records against a limit of `max`, with the limit set on the reference validator. */
  | { kind: 'record-limit'; count: number; max: number }
  /** A small file against a size limit set to its own size plus or minus a byte: the stated limit is too big to build. */
  | { kind: 'file-size'; offset: -1 | 0 | 1; stated: string }
  /** `failing` of `count` detail records with `value` ('' for blank) in `field`, against a failure threshold of `maxPct` percent. */
  | { kind: 'failure-rate'; count: number; failing: number; field: string; value: string; maxPct: number; atLimitRejects: boolean };

/** Limits set on the reference validator for a case, from the case and its requirement. */
export interface ValidatorLimits { maxDetailRecords?: number; minDetailRecords?: number; maxFileBytes?: string; maxFailurePct?: number; failureAtLimitRejects?: boolean }

export interface ApiPlan { method?: string; path?: string; status?: number; params: string[] }
export interface TestPlan {
  testId: string;
  title: string;
  layer: 'file' | 'api' | 'ui' | 'manual';
  completeness: Completeness | 'manual';
  mutation?: Mutation;
  api?: ApiPlan;
  /** What a person must supply, in plain English. Empty when complete. */
  missing: string;
  /** Which rule matched, for the status report. */
  rule?: string;
  /** The outcome the case's own words expect, when they say. */
  outcome?: Outcome;
  /** For a mutation of a valid file: how many detail records the case states (the generated file uses as many). */
  records?: number;
  /** Set when only the reject reason or code is still to be confirmed: the test asserts the outcome, not the reason. */
  reasonOpen?: boolean;
  /** Shown in the generated test and in the manifest, e.g. "Reject reason not asserted: to be confirmed (Q-n)". */
  annotation?: string;
  /** Set when an unresolved conflict between requirements holds the test back, e.g. "conflict Q-01". */
  conflict?: string;
}

export type Outcome = 'accept' | 'reject';

/** The largest file the generated tests build in memory. A larger stated count needs a supplied file. */
export const MAX_GENERATED_RECORDS = 300_000;
/** Detail records in a mutated file when the case states no count. */
export const DEFAULT_RECORDS = 5;

/** Whether the mutation expects the file and every record to be accepted. */
export function expectsAccept(m: Mutation): boolean {
  if (m.kind === 'record-limit') return m.count <= m.max;
  if (m.kind === 'file-size') return m.offset <= 0;
  if (m.kind === 'failure-rate') { const pct = (m.failing / m.count) * 100; return m.atLimitRejects ? pct < m.maxPct : pct <= m.maxPct; }
  return m.kind === 'valid' || m.kind === 'volume' || m.kind === 'max-length' || m.kind === 'each-allowed';
}

export function testText(t: GraphNode<TestData>): string {
  const d = t.data;
  return [t.title, d.testData, d.expected, ...(d.preconditions ?? []), ...(d.steps ?? []).flatMap((s) => [s.action, s.expected])].filter(Boolean).join(' \n ');
}

/** What the case claims: its title, expected result and the expected result of each step. */
export function claimText(t: GraphNode<TestData>): string {
  return [t.title, t.data.expected, ...(t.data.steps ?? []).map((s) => s.expected)].filter(Boolean).join(' \n ');
}

// ---------- outcome wording ----------
const NOT_REJECTED = /\bnot (?:be )?(?:rejected|stopped|refused)\b/i;
const REJECT_WORDS = /\b(?:rejected|rejects?|refused|stopped|set aside|quarantined|not (?:be )?(?:accepted|loaded|processed|delivered|applied)|fails? (?:file-level |record-level )?validation|cannot deliver)\b/i;
const ACCEPT_WORDS = /\b(?:accepted|accepts?|passes|is processed|are processed|is loaded|are loaded|validates|is applied)\b/i;

/** Whether a sentence says the file (or record) is accepted or rejected; undefined when it says neither or both. */
export function outcomeOf(s: string | undefined): Outcome | undefined {
  if (!s) return undefined;
  if (NOT_REJECTED.test(s)) return 'accept';
  const r = REJECT_WORDS.test(s); const a = ACCEPT_WORDS.test(s);
  if (r && !a) return 'reject';
  if (a && !r) return 'accept';
  return undefined;
}

/** The outcome a case expects: its title first, then its expected result, then its steps' expected results. */
export function expectedOutcome(t: GraphNode<TestData>): Outcome | undefined {
  return outcomeOf(t.title) ?? outcomeOf(t.data.expected) ?? outcomeOf((t.data.steps ?? []).map((s) => s.expected).join(' \n '));
}

/** The outcome a planned mutation asserts. */
export function assertedOutcome(m: Mutation): Outcome { return expectsAccept(m) ? 'accept' : 'reject'; }

/** Whether the claim says the whole file or a single record is turned away. */
export function rejectScope(claim: string): 'file' | 'record' | undefined {
  const file = /\bfile\b[^.\n]{0,80}?\b(?:is|are|gets?) (?:rejected|stopped|refused|set aside|sent to the reject)|\brejects? the (?:whole |entire )?file\b/i.test(claim);
  // "Record ... is rejected", but not "fewer records than the trailer count is rejected" (that is the file).
  const record = /\brecords?\b(?:(?!\bthan\b|\bcount\b|\bfile\b)[^.\n]){0,60}?\b(?:is|are) (?:rejected|not accepted|listed)|\brest of the file loads\b/i.test(claim);
  if (file && !record) return 'file';
  if (record && !file) return 'record';
  return undefined;
}

function scopeOf(m: Mutation): 'file' | 'record' {
  return ['empty', 'bad-file-name', 'trailer-count', 'structure', 'no-details', 'record-limit', 'file-size', 'failure-rate'].includes(m.kind) ? 'file' : 'record';
}

/** The words a stated reject reason must contain for the generated reason code to be the same reason. */
const REASON_WORDS: Partial<Record<Mutation['kind'], RegExp>> = {
  'empty': /empty|no content|zero|blank/i,
  'bad-file-name': /name/i,
  'trailer-count': /count/i,
  'duplicate-key': /duplicate|repeat|twice/i,
  'over-length': /length|long|characters/i,
  'bad-date': /date/i,
  'not-allowed': /allowed|code|value|invalid|unknown/i,
  'missing-required': /required|missing|blank/i,
  'structure': /header|trailer|count|structure|layout/i,
  'no-details': /detail|record|empty/i,
  'record-limit': /limit|records|exceed/i,
  'file-size': /size/i,
  'failure-rate': /threshold|failure|rate|percent/i,
};

/** A reject reason the claim names, for example "with the invalid date reason" or "rejected for its name". */
function statedReason(claim: string): string | undefined {
  const m = /\b(?:with|for) (?:the |a |its )?([^.\n[;,]{2,60}?) reason\b/i.exec(claim) ?? /\brejected for (?:its |a |the )?([a-z][a-z -]{1,40})/i.exec(claim) ?? /\breason shown is ([^.\n[]{2,80})/i.exec(claim);
  const reason = m?.[1].trim();
  return reason && !/^(?:its|their|the|a|that|this)$/i.test(reason) ? reason : undefined;
}

/** Words that say the outcome itself is still open, not just the wording of a reason. */
const OUTCOME_OPEN = /to be confirmed which|\bwhether\b[^.\]\n]*\b(?:rejected|stopped|accepted|loaded|refused|whole file)\b[^.\]\n]*\bto be confirmed|\bagreed rule\b|\bhandled as (?:agreed|\[to be confirmed)|\bas agreed\b/i;

/** The limits a planned mutation sets on the reference validator. */
export function limitsOf(m: Mutation): ValidatorLimits | undefined {
  if (m.kind === 'record-limit') return { maxDetailRecords: m.max };
  if (m.kind === 'no-details') return { minDetailRecords: 1 };
  if (m.kind === 'failure-rate') return { maxFailurePct: m.maxPct, failureAtLimitRejects: m.atLimitRejects };
  return undefined;
}

/** Effects only the target system can show; a generated file test against the validator cannot see them. */
const DOWNSTREAM = /PlanCore|core system|\bplatform\b|translat|\bmapped\b|\bmatch(?:ed|ing|es)?\b|standardi[sz]|review queue|database|acknowledg|\bSFTP\b|\bfolder\b|\balert|\breport\b|suspense|quarantine|override|retr(?:y|ied)|escalat|look ?up|\bquery\b|in force|takes effect|\bheld\b|\bhold\b|retroactive|terminat|dependent|register/i;
const FAILURE_WORDS = /\bfail|\binvalid\b|\berrors?\b|\bblank\b|\bmissing\b|\bduplicate|\bthreshold\b|%|\bpercent/i;
/** Details a generated file does not model: a plain valid file does not test them. */
const UNMODELLED = /\bCRLF\b|\bline terminator\b|\bcontrol total\b/i;

// ---------- layout helpers ----------
function detailFields(layout: Layout): LayoutField[] {
  return (layout.records.find((r) => r.role === 'detail') ?? layout.records[0])?.fields ?? [];
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const nameRe = (f: LayoutField) => new RegExp(`\\b${esc(f.name.toLowerCase())}\\b`);

/** The detail field named in the text (longest name first), limited to fields that pass `ok`. */
function namedField(text: string, layout: Layout, ok: (f: LayoutField) => boolean): LayoutField | undefined {
  const lower = text.toLowerCase();
  return detailFields(layout).filter((f) => !f.identifier && ok(f))
    .sort((a, b) => b.name.length - a.name.length)
    .find((f) => nameRe(f).test(lower));
}

/**
 * The detail record a case names, as a 0-based index: "record 99900000025" within "subscribers 99900000001 to
 * 99900000025" is the 25th, and "detail record 3" is the third. Undefined when the case names none.
 */
export function namedRecordIndex(text: string): number | undefined {
  const ord = /\bdetail record (\d{1,4})\b(?! (?:is|are|of) )/i.exec(text);
  const named = /\brecord (\d{6,})\b/i.exec(text)?.[1];
  if (named) {
    for (const r of text.matchAll(/\b(\d{6,}) (?:to|through|-) (\d{6,})\b/g)) {
      if (r[1].length !== named.length) continue;
      const lo = BigInt(r[1]), hi = BigInt(r[2]), n = BigInt(named);
      if (n >= lo && n <= hi && hi - lo < 1_000_000n) return Number(n - lo);
    }
    return undefined;
  }
  return ord ? Number(ord[1]) - 1 : undefined;
}

/** The value the case gives a field ("Hire Date (255-262) of 20300229", "hire date '20300229'"). */
function namedValue(text: string, f: LayoutField): string | undefined {
  for (const s of segments(text)) {
    if (!nameRe(f).test(s.toLowerCase())) continue;
    const v = new RegExp(`${esc(f.name)}[^.;|]{0,30}?['"]?(\\d{4}-?\\d{2}-?\\d{2})['"]?`, 'i').exec(s)?.[1];
    if (v && (!f.length || v.length === f.length)) return v;
  }
  return undefined;
}

/** Text split into sentences, so a field and a word must appear together. */
function segments(text: string): string[] {
  return text.split(/\n|(?<=[.;])\s+|\s\|\s/).map((s) => s.trim()).filter(Boolean);
}

/** Numbers written in the text, commas removed ("249,999" gives 249999). */
function numbersIn(text: string): number[] {
  return [...text.matchAll(/\b\d{1,3}(?:,\d{3})+\b|\b\d+\b/g)].map((m) => Number(m[0].replace(/,/g, '')));
}

const WORD_NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

/** The number of detail records a text states: "two details" or "249,999 detail records" first, then "25 records". */
function detailCount(text: string): number | undefined {
  const m = /\b(\d[\d,]*|one|two|three|four|five|six|seven|eight|nine|ten) (?:valid |standard |well-formed )?(?:details|detail records?)\b/i.exec(text);
  if (m) { const n = WORD_NUMBERS[m[1].toLowerCase()] ?? Number(m[1].replace(/,/g, '')); if (Number.isFinite(n) && n > 0) return n; }
  return parseCount(text);
}

function parseCount(text: string): number | undefined {
  const m = /(\d[\d,]*)\s+(?:valid\s+)?(?:detail\s+|member\s+)?(?:records|members|rows)\b/i.exec(text);
  if (!m) return undefined;
  const n = Number(m[1].replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

const SAMPLE_NEEDED = /\bproduction\b|\breal (?:file|data|extract)\b|\bsample file\b|\bsupplied by\b|\bprovided by\b|\bobtain\b|\bfrom the sponsor\b|\blive data\b/i;

/** Evidence a rule matched on: the claim's words and the case's own text. `build` returns a mutation or what is missing. */
interface Rule { name: string; claim: RegExp; build: (c: { claim: string; text: string; layout: Layout; req: string }) => Mutation | string | undefined }

const hasRole = (layout: Layout, role: 'header' | 'trailer') => layout.records.some((r) => r.role === role);
const num = (s: string) => Number(s.replace(/,/g, ''));

/** A failure threshold in a sentence: "more than 5%" (a file at 5% passes) or "10% or more" (a file at 10% is rejected). */
function threshold(s: string): { maxPct: number; atLimitRejects: boolean } | undefined {
  const atOrAbove = /\b(\d+(?:\.\d+)?)\s*%\s*or (?:more|above|higher)\b|\bat least (\d+(?:\.\d+)?)\s*%|\breach(?:es)? (\d+(?:\.\d+)?)\s*%/i.exec(s);
  if (atOrAbove) return { maxPct: Number(atOrAbove[1] ?? atOrAbove[2] ?? atOrAbove[3]), atLimitRejects: true };
  const above = /\b(?:more than|above|exceeds?|exceeding|over|greater than)\s+(\d+(?:\.\d+)?)\s*%/i.exec(s);
  if (above) return { maxPct: Number(above[1]), atLimitRejects: false };
  return undefined;
}

/** The blank required field a case names ("Member Last Name as all spaces"), or the first required detail field. */
function blankField(text: string, layout: Layout): LayoutField | undefined {
  const blank = /\b(?:blank|missing|spaces|empty|without|omitted|not populated|null)\b/i;
  for (const s of segments(text)) {
    if (!blank.test(s)) continue;
    const f = namedField(s, layout, (x) => x.required && !x.key);
    if (f) return f;
  }
  return undefined;
}

const FILE_RULES: Rule[] = [
  { name: 'header and trailer', claim: /\b(?:no|two|without a|missing) (?:header|trailer) records?\b|\bmore than one (?:header|trailer)\b|\b(?:header|trailer) (?:record )?(?:is )?(?:omitted|missing)\b|\bcut off before its trailer\b/i,
    build: ({ claim, layout }) => {
      const which = /\bheader\b/i.test(claim.split('\n')[0]) ? 'header' : /\btrailer\b/i.test(claim) ? 'trailer' : 'header';
      if (!hasRole(layout, which)) return `The layout has no ${which} record, so a person must supply a file that shows this case.`;
      const extra = new RegExp(`\\b(?:two|more than one) ${which}\\b`, 'i').test(claim);
      return { kind: 'structure', change: `${extra ? 'extra' : 'no'}-${which}` as 'no-header' };
    } },
  { name: 'no detail records', claim: /\b(?:no|zero) detail records\b/i,
    build: ({ layout }) => (hasRole(layout, 'header') || hasRole(layout, 'trailer') ? { kind: 'no-details' } : undefined) },
  { name: 'record limit', claim: /\brecord limit\b|\b(?:more than|exceeding|over) [\d,]+ detail records\b/i,
    build: ({ claim, text, req }) => {
      const limit = /\b(?:no more than|not more than|more than|exceeding|exceeds?|above|at most|up to|maximum of|limit of)\s+([\d,]+)\s+(?:detail )?records\b/i;
      const m = limit.exec(req) ?? limit.exec(text);
      const count = detailCount(claim);
      if (!m || !count) return undefined;
      return { kind: 'record-limit', count, max: num(m[1]) };
    } },
  { name: 'file size', claim: /\b(?:rejected|stopped) for size\b|\bsize check\b|\bone byte (?:under|over)\b[^.\n]*\b(?:MB|GB|KB|bytes)\b|\bexactly [\d.,]+ ?(?:MB|GB|KB)\b/i,
    build: ({ claim }) => {
      const title = claim.split('\n')[0];
      const stated = /\b([\d.,]+ ?(?:MB|GB|KB|bytes))\b/i.exec(title)?.[1];
      if (!stated) return undefined;
      const offset = /\b(?:one byte )?(?:under|below|less than)\b/i.test(title) ? -1 : /\b(?:one byte )?(?:over|above|more than|larger than)\b/i.test(title) ? 1 : /\bexactly\b/i.test(title) ? 0 : undefined;
      return offset === undefined ? undefined : { kind: 'file-size', offset, stated };
    } },
  { name: 'failure threshold', claim: /\b[\d,]+ of [\d,]+ detail records failing\b/i,
    build: ({ claim, text, req, layout }) => {
      const m = /\b([\d,]+) of ([\d,]+) detail records failing\b/i.exec(claim)!;
      const limit = threshold(req) ?? threshold(text);
      if (!limit) return undefined;
      const f = blankField(text, layout);
      if (f) return { kind: 'failure-rate', count: num(m[2]), failing: num(m[1]), field: f.name, value: '', ...limit };
      // "the last 99 records have Gender Code Z": a value outside the field's allowed list.
      for (const s of segments(text)) {
        const g = namedField(s, layout, (x) => !!x.allowedValues?.length);
        const v = g && new RegExp(`\\b${esc(g.name)}\\s+([A-Za-z0-9]{1,${g.length ?? 3}})\\b`, 'i').exec(s)?.[1];
        if (g && v && !g.allowedValues!.includes(v)) return { kind: 'failure-rate', count: num(m[2]), failing: num(m[1]), field: g.name, value: v, ...limit };
      }
      return 'The case does not say which field fails on the failing records, so a person must supply the file.';
    } },
  { name: 'empty file', claim: /\b(?:empty|zero[- ]byte|0[- ]byte|blank) file\b|\bfile is empty\b|\bfile (?:has|with) no content\b/i, build: () => ({ kind: 'empty' }) },
  { name: 'file name', claim: /\bfile ?names?\b|\bunrecogni[sz]ed name\b|\bwrongly named\b|\bname (?:outside|does not match|that does not match)\b/i,
    build: ({ layout }) => (layout.fileNameRegex ? { kind: 'bad-file-name' } : 'The interface has no file name pattern, so a person must state the agreed name before this can be tested.') },
  { name: 'duplicate key', claim: /\bduplicate\b|\brepeat(?:s|ed)?\b|\bappears? (?:twice|more than once)\b|\bshare\b/i,
    build: ({ claim, text, layout }) => {
      // Only a key repeated inside one file: a resent file, a later file or a member already loaded is another rule.
      if (/\b(?:resent|resubmit\w*|later file|second file|copy of|already exists?|existing member|from the hub|pickups?)\b/i.test(claim)) return undefined;
      if (!layout.keyField) return 'No detail field is marked as the unique key, so a person must name the key field.';
      return new RegExp(`\\b${esc(layout.keyField.field.toLowerCase())}\\b`).test(text.toLowerCase()) ? { kind: 'duplicate-key' } : undefined;
    } },
  { name: 'trailer count', claim: /\b(?:trailer|control)\s+(?:detail |record |total )?(?:record )?count\b[^.\n]{0,50}\b(?:higher|lower|greater|less|more|fewer|does not (?:equal|match)|mismatch|off by|wrong|differs?)\b|\b(?:fewer|more) (?:detail )?records than the trailer(?: \w+)? count\b|\bcount mismatch\b/i,
    build: ({ claim, layout }) => {
      if (!layout.countField) return 'The layout has no trailer record count field, so a person must supply a file with a known wrong count.';
      // Which way the count is wrong: a trailer that claims more records than the file holds, or fewer.
      const fewerInTrailer = /\btrailer\b[^.\n]{0,40}\b(?:lower|less|fewer|smaller)\b|\bmore (?:detail )?records than the trailer\b/i.test(claim);
      return { kind: 'trailer-count', delta: fewerInTrailer ? -1 : 1 };
    } },
  { name: 'over length', claim: /\blonger than\b|\bexceeds?\b|\bover[- ]length\b|\btoo long\b|\bcharacters long\b|\bmore than \d+ characters\b/i,
    build: ({ claim, layout }) => {
      // The record (fixed width) or field (delimited) length must be named with the record or field it applies to.
      if (layout.kind === 'fixed-width') {
        const len = layout.recordLength;
        return len && segments(claim).some((s) => /\brecord\b/i.test(s) && /\b(?:longer|exceeds?|too long|characters long|more than)\b/i.test(s) && numbersIn(s).some((n) => n === len || n === len + 1)) ? { kind: 'over-length' } : undefined;
      }
      const f = namedField(claim, layout, (x) => !!x.length && x.dataType !== 'date');
      return f && numbersIn(claim).some((n) => n === f.length || n === f.length! + 1) ? { kind: 'over-length' } : undefined;
    } },
  { name: 'bad date', claim: /\binvalid (?:calendar )?date\b|\bbad date\b|\bdate format\b|\bwrong format\b|\bimpossible (?:calendar )?date\b|\bnot a (?:valid|real) date\b|\binvalid\b[^.\n]*\bdate\b|\bdate\b[^.\n]*\binvalid\b/i,
    build: ({ claim, text, layout }) => {
      const f = namedField(claim, layout, (x) => x.dataType === 'date') ?? namedField(text, layout, (x) => x.dataType === 'date');
      if (!f) return undefined;
      const index = namedRecordIndex(text); const value = namedValue(text, f);
      return { kind: 'bad-date', field: f.name, ...(index ? { index } : {}), ...(value ? { value } : {}) };
    } },
  { name: 'value not allowed', claim: /\bnot in the allowed\b|\boutside the allowed\b|\bnot one of\b|\binvalid code\b|\bunknown code\b|\bnot in (?:the )?(?:allowed |valid )?(?:list|set)\b|\binvalid value\b|\bunsupported value\b/i,
    build: ({ claim, text, layout }) => {
      const f = namedField(claim, layout, (x) => !!x.allowedValues?.length) ?? namedField(text, layout, (x) => !!x.allowedValues?.length);
      return f ? { kind: 'not-allowed', field: f.name } : undefined;
    } },
  { name: 'missing required', claim: /\bmissing\b|\bblank\b|\bwithout\b|\bnot populated\b|\bomitted\b|\brequired field\b/i,
    build: ({ text, layout }) => {
      // The blank field and the blank wording must be in the same sentence: "Member Last Name as 35 spaces".
      const blank = /\b(?:blank|missing|spaces|empty|without|omitted|not populated|null)\b/i;
      for (const s of segments(text)) {
        if (!blank.test(s)) continue;
        const f = namedField(s, layout, (x) => x.required && !x.key);
        if (f) { const index = namedRecordIndex(text); return { kind: 'missing-required', field: f.name, ...(index ? { index } : {}) }; }
      }
      return undefined;
    } },
  { name: 'maximum length', claim: /\bexactly \d+ (?:[a-z]+ )?characters\b|\bmaximum length\b|\bmax(?:imum)? length\b|\bfull length\b|\bfilled to \d+\b/i,
    build: ({ claim, text, layout }) => {
      const f = namedField(claim, layout, (x) => !!x.length && x.dataType !== 'date' && !x.allowedValues) ?? namedField(text, layout, (x) => !!x.length && x.dataType !== 'date' && !x.allowedValues);
      return f && numbersIn(text).includes(f.length!) ? { kind: 'max-length', field: f.name } : undefined;
    } },
  { name: 'each allowed value', claim: /\b(?:each|every|all)\b[^.\n]*\b(?:codes?|values?)\b/i,
    build: ({ claim, text, layout }) => {
      if (DOWNSTREAM.test(claim)) return undefined; // "every code is translated" is checked in the target system
      const f = namedField(claim, layout, (x) => !!x.allowedValues?.length);
      return f ? { kind: 'each-allowed', field: f.name, count: Math.max(parseCount(text) ?? 10, f.allowedValues!.length) } : undefined;
    } },
];

type FilePlan = Omit<TestPlan, 'testId' | 'title' | 'layer'>;
const sample = (missing: string, rule?: string, outcome?: Outcome): FilePlan => ({ completeness: 'needs-sample-file', missing, rule, outcome });
const confirm = (missing: string, rule?: string, outcome?: Outcome): FilePlan => ({ completeness: 'needs-confirmed-value', missing, rule, outcome });

function tooBig(count: number): string {
  return `The case states ${count.toLocaleString('en-US')} records. The generated tests build files of up to ${MAX_GENERATED_RECORDS.toLocaleString('en-US')} records in memory, and a smaller stand-in would not test the stated limit. Supply the file in fixtures/.`;
}

const MISMATCH = 'mismatch';

/**
 * Whether a matched rule fits the case. MISMATCH when the case expects another outcome, scope or reason (so the
 * rule is not the one the case is about), a sentence when a person must confirm the outcome, undefined when it fits.
 */
function disagreement(m: Mutation, claim: string, outcome: Outcome | undefined, rule: string): string | undefined {
  if (OUTCOME_OPEN.test(claim)) return `The case matches the "${rule}" rule, but its expected outcome is still to be confirmed in the case itself. A person must confirm it before this can be automated.`;
  if (!outcome) return `The case matches the "${rule}" rule but does not say whether the file is accepted or rejected. A person must confirm the expected outcome.`;
  const asserted = assertedOutcome(m);
  if (outcome !== asserted) return MISMATCH;
  if (asserted === 'reject') {
    const scope = rejectScope(claim);
    if (scope && scope !== scopeOf(m)) return MISMATCH;
    const reason = statedReason(claim);
    const words = REASON_WORDS[m.kind];
    if (reason && words && !words.test(reason)) return MISMATCH;
  }
  return undefined;
}

export function planFileTest(t: GraphNode<TestData>, layout: Layout, req = ''): FilePlan {
  const text = testText(t);
  const claim = claimText(t);
  const type = t.data.type;
  const outcome = expectedOutcome(t);
  if (!layout.records.length) return sample('The data dictionary has no data elements, so there is no layout to generate data from. Supply a sample file and its layout.', undefined, outcome);
  if (SAMPLE_NEEDED.test(text)) return sample('This case depends on a real or supplied file. Put the file in fixtures/ and remove the skip.', 'sample file', outcome);

  if (type === 'non-functional') {
    const count = parseCount(text);
    const time = /within (\d+(?:\.\d+)?)\s*(seconds?|secs?|minutes?|mins?)\b/i.exec(text);
    if (!count || !time) return sample('This non-functional case does not state both a record count and a time limit. Supply the volume file and the limit.', 'non-functional', outcome);
    if (DOWNSTREAM.test(claim)) return sample('This case times work in the target system, which the generated file tests cannot see. Supply a volume file and run it against the real intake.', 'volume', outcome);
    if (count > MAX_GENERATED_RECORDS) return sample(tooBig(count), 'volume', outcome);
    if (outcome === 'reject') return confirm('This volume case says the file is rejected; a person must confirm the expected outcome.', 'volume', outcome);
    const seconds = Number(time[1]) * (/^min/i.test(time[2]) ? 60 : 1);
    return { completeness: 'complete', mutation: { kind: 'volume', count, seconds }, missing: '', rule: 'volume', outcome: 'accept' };
  }

  let first: FilePlan | undefined;
  for (const rule of FILE_RULES) {
    if (!rule.claim.test(claim)) continue;
    const built = rule.build({ claim, text, layout, req });
    if (built === undefined) continue; // the rule's words appear, but not its evidence
    if (typeof built === 'string') { first ??= sample(built, rule.name, outcome); continue; }
    const why = disagreement(built, claim, outcome, rule.name);
    if (why === MISMATCH) continue; // the case is about something else: its outcome, scope or reason differ
    if (why) { first ??= confirm(why, rule.name, outcome); continue; }
    // Build as many detail records as the case states, so a record-level reject keeps the share of failing
    // records the case intends (one bad record in 25, not one in 5).
    const stated = built.kind === 'record-limit' || built.kind === 'failure-rate' ? built.count : built.kind === 'no-details' ? undefined : detailCount(text);
    if (stated && stated > MAX_GENERATED_RECORDS) return sample(tooBig(stated), rule.name, outcome);
    const at = 'index' in built && built.index !== undefined ? built.index + 1 : 1;
    const records = Math.max(built.kind === 'duplicate-key' ? 2 : 1, at, stated ?? DEFAULT_RECORDS);
    return { completeness: 'complete', mutation: built, missing: '', rule: rule.name, outcome, records };
  }
  if (first) return first;

  // A plain valid file: only when the case is about a well-formed file being accepted, and nothing else.
  const generic = /\bvalid\b[^.\n]{0,30}\bfile\b|\bwell[- ]formed\b/i.test(claim) || parseCount(claim) !== undefined;
  if (outcome === 'accept' && generic && !FAILURE_WORDS.test(claim) && !DOWNSTREAM.test(claim) && !UNMODELLED.test(text) && !/\bbytes?\b|\bMB\b/.test(t.title)) {
    const count = detailCount(claim) ?? detailCount(text) ?? 10;
    if (count > MAX_GENERATED_RECORDS) return sample(tooBig(count), 'valid file', outcome);
    return { completeness: 'complete', mutation: { kind: 'valid', count }, missing: '', rule: 'valid file', outcome };
  }
  if (DOWNSTREAM.test(claim)) return sample('This case checks what happens in the target system (loading, matching, acknowledgements or delivery), which the generated file tests cannot see. Supply a sample file and check the result in the target system.', undefined, outcome);
  return sample(`No generator rule matches this ${type} case on its own evidence. Supply a sample file that shows the condition and the expected outcome.`, undefined, outcome);
}

/**
 * The generator's self-check: a complete case whose title says one outcome while its check asserts the other is
 * downgraded. Returns the plan unchanged when it agrees.
 */
const TO_CONFIRM = /\[?(?:[^[\]]{0,40}\b)?to be confirmed\b[^\]]{0,40}\]?|\[tbc\]|\[tbd\]/i;

/**
 * A case that still has a value to be confirmed in its expected result or any step is not complete, whatever else
 * matches: its test is written but skipped until the value is confirmed in the case.
 */
export function confirmCheck(t: GraphNode<TestData>, plan: TestPlan, reasonQuestion?: string): TestPlan {
  if (plan.completeness !== 'complete') return plan;
  const where = [t.data.expected ?? '', ...(t.data.steps ?? []).flatMap((s) => [s.action ?? '', s.expected ?? ''])];
  const marks = where.flatMap((x) => [...x.matchAll(new RegExp(TO_CONFIRM.source, 'gi'))].map((m) => ({ text: m[0], before: x.slice(Math.max(0, m.index! - 40), m.index) })));
  if (!marks.length) return plan;
  const open = marks.find((m) => !reasonOnly(m.text, m.before));
  if (open) {
    return { ...plan, completeness: 'needs-confirmed-value', mutation: undefined,
      missing: `The case still has a value to be confirmed ("${open.text.trim()}"). Confirm it in the test case, then regenerate.` };
  }
  // Only the reject reason or code is open: the outcome is stated, so the test asserts the outcome and not the reason.
  if (!plan.mutation || expectsAccept(plan.mutation)) return plan;
  return { ...plan, reasonOpen: true, annotation: `Reject reason not asserted: to be confirmed (${reasonQuestion ?? 'no question raised yet'})` };
}

/** A to-be-confirmed marker about the reject reason, code or wording only ("reason [to be confirmed]", "[to be confirmed: reject code]"). */
export function reasonOnly(marker: string, before: string): boolean {
  if (/\b(?:reason|code|wording)\b/i.test(marker)) return true;
  return /\b(?:reason|reasons|code|wording)\s*$/i.test(before.replace(/[\s,]+$/, ' ').trimEnd());
}

/**
 * Two complete tests that set the same validator limit to different values, from requirements in an unresolved
 * conflict, cannot both be right: both need the conflict settled first ("needs a confirmed value (conflict Q-01)").
 * `conflicts` pairs requirement ids with the question that would settle them; `reqsOf` maps test id to requirement ids.
 */
export function conflictCheck(plans: TestPlan[], reqsOf: Map<string, string[]>, conflicts: { a: string; b: string; question?: string }[]): TestPlan[] {
  const limitKey = (p: TestPlan) => { const l = p.mutation && limitsOf(p.mutation); return l ? Object.keys(l).sort().join('+') : undefined; };
  const limitVal = (p: TestPlan) => JSON.stringify(p.mutation && limitsOf(p.mutation));
  const hit = new Map<string, string>();
  const conflictNote = new Map<string, string>();
  const done = plans.filter((p) => p.completeness === 'complete' && limitKey(p));
  for (const c of conflicts) {
    const sideA = done.filter((p) => reqsOf.get(p.testId)?.includes(c.a));
    const sideB = done.filter((p) => reqsOf.get(p.testId)?.includes(c.b));
    for (const x of sideA) for (const y of sideB) {
      if (x.testId === y.testId || limitKey(x) !== limitKey(y) || limitVal(x) === limitVal(y)) continue;
      const label = c.question ? `conflict ${c.question}` : `conflict between ${c.a} and ${c.b}`;
      hit.set(x.testId, label); hit.set(y.testId, label);
      conflictNote.set(label, `${c.a} and ${c.b} state different values for this limit, and each test would set its own, so both would pass.`);
    }
  }
  return plans.map((p) => {
    const why = hit.get(p.testId);
    if (!why) return p;
    return { ...p, completeness: 'needs-confirmed-value', mutation: undefined, conflict: why,
      missing: `${conflictNote.get(why)} Settle the conflict, then regenerate.` };
  });
}

export function selfCheck(t: GraphNode<TestData>, plan: TestPlan): TestPlan {
  if (plan.completeness !== 'complete' || !plan.mutation) return plan;
  const said = outcomeOf(t.title);
  const asserted = assertedOutcome(plan.mutation);
  if (!said || said === asserted) return plan;
  return { ...plan, completeness: 'needs-confirmed-value', mutation: undefined,
    missing: `The title says the file is ${said === 'accept' ? 'accepted' : 'rejected'}, but the generated check asserts it is ${asserted === 'accept' ? 'accepted' : 'rejected'}. A person must confirm the expected outcome.` };
}

export function planApiTest(t: GraphNode<TestData>): Omit<TestPlan, 'testId' | 'title' | 'layer'> {
  const text = testText(t);
  const m = /\b(GET|POST|PUT|PATCH|DELETE)\s+(\/[^\s,;)"']*)/.exec(text);
  const statusMatch = /\b(?:HTTP|status(?: code)?|returns?|responds? with)\s*(?:code\s*)?([1-5]\d\d)\b/i.exec(text) ?? /\b([1-5]\d\d)\b(?=\s*(?:OK|Created|Accepted|No Content|Bad Request|Unauthorized|Forbidden|Not Found|Conflict))/i.exec(text);
  const params = m ? [...m[2].matchAll(/\{(\w+)\}|:(\w+)/g)].map((x) => x[1] ?? x[2]) : [];
  const api: ApiPlan = { method: m?.[1], path: m?.[2].replace(/[.]$/, ''), status: statusMatch ? Number(statusMatch[1]) : undefined, params };
  const missing: string[] = ['Set BASE_URL to the system under test.'];
  if (!api.path) missing.push('The test case does not name the endpoint; write the method and path.');
  if (!api.status) missing.push('The test case does not state the expected HTTP status.');
  if (params.length) missing.push(`Set ${params.map((p) => `PARAM_${p.toUpperCase()}`).join(', ')} for the path parameters.`);
  if (api.method && /POST|PUT|PATCH/.test(api.method)) missing.push('Fill in the request body.');
  return { completeness: 'needs-endpoint', api, missing: missing.join(' ') };
}

/** `req`: the statements of the requirements the case verifies, where limits such as "no more than 250,000" are stated. */
export function planTest(t: GraphNode<TestData>, layout: Layout, req = '', reasonQuestion?: string): TestPlan {
  const base = { testId: t.id, title: t.title };
  const layer = t.data.layer;
  if (layer === 'manual') return { ...base, layer: 'manual', completeness: 'manual', missing: 'Run by a person; record the result with manual entry in Document Forge.' };
  if (layer === 'ui') return { ...base, layer: 'ui', completeness: 'needs-selector', missing: 'Set BASE_URL and replace each TODO selector in the page object, then remove test.fixme.' };
  if (layer === 'api') return confirmCheck(t, { ...base, layer: 'api', ...planApiTest(t) }, reasonQuestion);
  return confirmCheck(t, selfCheck(t, { ...base, layer: 'file', ...planFileTest(t, layout, req) }), reasonQuestion);
}
