// Scrub before send: pattern detectors replace personal data in sentences with stable placeholders.
// The model and the UI only ever see the scrubbed text; the unscrubbed original upload is not kept.
// What counts as personal data depends on the scrub profile recorded on each document version (see ScrubProfile).
import type { OutlineNode, ScrubFinding, ScrubReport, Sentence, StaffNameStatus } from '../../../shared/types.ts';
import { createHmac, randomBytes } from 'node:crypto';
import { renderRow, sentenceHash } from '../intake/segment.ts';

type Category = ScrubFinding['category'];
export interface ScrubMemory { secret: string; entries: Record<string, string> }

/**
 * Scrub profiles. The profile used is stored on each document version (ScrubReport.profile).
 *  1: personal data of members and patients (identifiers, dates of birth, phones, addresses, labelled names).
 *  2: profile 1 plus the names of staff and business stakeholders: every person the stakeholder reader found in the
 *     unscrubbed document (and earlier documents of the project) is replaced everywhere, with obvious variants, by a
 *     stable role placeholder such as "[Staff: Enrollment Operations Manager]", and names after Owner, Author,
 *     Approver, Reviewer, Attendee, Prepared by and Sponsor labels are replaced too.
 * The shipped sample is pinned to profile 1: it is synthetic and its recorded model calls were made with profile 1
 * text, matched byte for byte. Every other upload uses CURRENT_SCRUB_PROFILE.
 */
export type ScrubProfile = 1 | 2;
export const CURRENT_SCRUB_PROFILE: ScrubProfile = 2;
/** A person read from the unscrubbed text by the stakeholder reader (name and, when known, role). */
export interface StaffName {
  name: string; role?: string;
  /**
   * Transcripts only (intake/transcript.ts): the project's "[Speaker N]" for a speaker label. Used when the document's
   * memory has no placeholder for the person and no role is known; it also lets a one-word label ("Jordan") be replaced.
   */
  placeholder?: string;
}
/**
 * `terms`: organisation, system and glossary names known not to be people (organisations read by the stakeholder
 * reader); they are never taken for a name in running text.
 */
export interface ScrubOptions { profile?: ScrubProfile; staff?: StaffName[]; terms?: string[] }

/**
 * Whether a document version's stored text (what models are sent) had staff names removed. Decided from what was
 * recorded when it was scrubbed: profile 2 alone is not enough when the stakeholder reader failed on the version.
 */
export function staffNameStatus(report: ScrubReport | undefined): StaffNameStatus {
  if ((report?.profile ?? 1) >= 2) return report?.staffCaptureFailed ? 'failed' : 'removed';
  return report?.pinnedFor === 'sample' ? 'sample' : 'not-removed';
}

const PLACEHOLDER_LABEL: Record<Category, string> = {
  ssn: 'SSN', phone: 'PHONE', email: 'EMAIL', dob: 'DOB', 'member-id': 'MEMBER-ID', mrn: 'MRN',
  name: 'NAME', address: 'ADDRESS', npi: 'NPI', account: 'ACCOUNT', ip: 'IP',
};

/** Words right after a labelled value that show it is a field definition, not data ("9 characters"). */
const DEFINITION_WORDS = /^\s*(?:characters?|chars?|bytes?|digits?|positions?|alphanumeric|numeric|alpha|bytes|columns?|cols?|long|max|maximum|min|minimum|fixed|varchar|char|string|integer|int|text)\b/i;

interface Hit { start: number; end: number; category: Category; value: string; placeholder?: string; staff?: boolean }

/** Placeholder state shared across one document so the same value always gets the same placeholder. */
export class Scrubber {
  private map = new Map<string, string>();
  private counters = new Map<Category, number>();
  private secret: string;
  readonly profile: ScrubProfile;
  private staff?: StaffMatcher;
  findings: ScrubFinding[] = [];
  /** Profile 2: staff names replaced so far (people read from the document, and names after staff labels). */
  staffReplaced = 0;

  /**
   * `memory` carries placeholders from an earlier version of the same document, so a value keeps its
   * placeholder across versions (and unchanged sentences keep their hash). Keys are HMACs of the
   * normalised value, never the value itself.
   */
  constructor(memory?: ScrubMemory, opts: ScrubOptions = {}) {
    this.secret = memory?.secret ?? randomBytes(16).toString('hex');
    this.profile = opts.profile ?? 1;
    for (const [k, p] of Object.entries(memory?.entries ?? {})) {
      this.map.set(k, p);
      const m = /^\[([A-Z-]+)-(\d+)\]$/.exec(p);
      const cat = m && (Object.keys(PLACEHOLDER_LABEL) as Category[]).find((c) => PLACEHOLDER_LABEL[c] === m[1]);
      if (cat) this.counters.set(cat, Math.max(this.counters.get(cat) ?? 0, Number(m![2])));
    }
    if (this.profile >= 2 && opts.staff?.length) this.staff = buildStaffMatcher(opts.staff, this.secret, this.map);
  }

  memory(): ScrubMemory {
    return { secret: this.secret, entries: Object.fromEntries(this.map) };
  }

  placeholder(category: Category, value: string): string {
    const key = createHmac('sha256', this.secret).update(`${category}:${normaliseValue(category, value)}`).digest('hex');
    let p = this.map.get(key);
    if (!p) {
      const n = (this.counters.get(category) ?? 0) + 1;
      this.counters.set(category, n);
      p = `[${PLACEHOLDER_LABEL[category]}-${n}]`;
      this.map.set(key, p);
    }
    return p;
  }

  /** Scrub one piece of text. When `sentenceIdx` is given, findings are recorded against it. */
  scrubText(text: string, sentenceIdx?: number): string {
    let hits = detect(text, this.profile);
    if (this.staff) {
      // names of people read from the document win over any overlapping detector hit ("Mr Whitlow", "Owner: G. Whitlow")
      const staffHits = this.staff.find(text);
      if (staffHits.length) {
        const rest = hits.filter((h) => !staffHits.some((s) => h.start < s.end && s.start < h.end));
        hits = [...staffHits, ...rest].sort((a, b) => a.start - b.start);
      }
    }
    if (hits.length === 0) return text;
    let out = '';
    let at = 0;
    for (const h of hits) {
      const p = h.placeholder ?? this.placeholder(h.category, h.value);
      out += text.slice(at, h.start) + p;
      at = h.end;
      if (h.staff || h.placeholder) this.staffReplaced++;
      if (sentenceIdx !== undefined) this.findings.push({ category: h.category, sentenceIdx, placeholder: p, preview: mask(h.category, h.value) });
    }
    return out + text.slice(at);
  }

  /** A table cell under a person-name column ("First Name", "Member Last Name"): one word is enough. */
  scrubNameCell(cell: string, sentenceIdx: number): string | undefined {
    const v = cell.trim();
    if (!/^[A-Za-z][A-Za-z'’ -]{0,60}$/.test(v)) return undefined;
    const words = v.split(/[\s-]+/).filter(Boolean);
    if (words.length > 4 || words.some((w) => NAME_STOP.has(w.toLowerCase()))) return undefined;
    const p = this.placeholder('name', v);
    this.findings.push({ category: 'name', sentenceIdx, placeholder: p, preview: mask('name', v) });
    return p;
  }
}

// ---------------------------------------------------------------- staff names (profile 2)

interface StaffMatcher { find(text: string): Hit[] }

/** Role words: a captured role is used in the placeholder only when it reads as a role ("Senior" alone does not). */
const ROLE_WORD = /\b(?:manager|lead|leader|director|officer|owner|sponsor|analyst|architect|developer|engineer|administrator|admin|coordinator|specialist|controller|president|vp|head|chief|representative|consultant|tester|auditor|steward|supervisor|clerk|advisor|adviser|counsel|executive|accountant|scientist|designer|facilitator|secretary|chair|champion|liaison|planner|programmer|dba|reviewer|approver|author|scrum master)\b/i;
/** Given names and surnames that are also ordinary words: replaced only as part of a full name, never alone. */
const COMMON_WORD_NAMES = new Set(['will', 'may', 'mark', 'grace', 'rose', 'bill', 'art', 'june', 'april', 'august', 'faith', 'hope', 'joy', 'dawn', 'summer', 'case', 'chase', 'page', 'lane', 'frank', 'rich', 'young', 'long', 'white', 'green', 'brown', 'black', 'gray', 'grey', 'hall', 'field', 'cook', 'baker', 'wood', 'stone', 'king', 'price', 'bell', 'rule', 'ward', 'love', 'sterling', 'guy', 'pat', 'max', 'ray', 'park', 'hill', 'banks', 'walker', 'bishop', 'mason', 'cash', 'chance', 'dean', 'drew', 'hunter', 'lance', 'miles', 'penny', 'reed', 'sandy', 'skip', 'early', 'english', 'french', 'north', 'south', 'west', 'east', 'new', 'best', 'good', 'little', 'small', 'short', 'strong', 'sharp', 'swift', 'fair', 'free', 'gold', 'silver', 'day', 'night', 'march', 'monday', 'friday', 'sunday']);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const nameKey = (s: string) => s.toLowerCase().replace(/[^a-z' -]+/g, ' ').replace(/\s+/g, ' ').trim();

/** "[Staff: Enrollment Operations Manager]". The colon keeps it apart from template gaps such as "[owner name]". */
function staffLabel(role: string | undefined): string | undefined {
  const r = (role ?? '').replace(/\((?:[^)]*)\)/g, ' ').replace(/[^A-Za-z0-9&/'’ .-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!r || r.length > 60 || !ROLE_WORD.test(r) || r.split(' ').length > 7) return undefined;
  return r;
}

/**
 * Build the matcher for the people read from the document. Each person gets one placeholder, kept in the document's
 * placeholder memory (an HMAC of the name, never the name), so later versions reuse it. Variants replaced: the full
 * name, "Last, First", "G. Whitlow", a title and surname ("Mr Whitlow"), and the given name or surname alone when it is
 * not an ordinary word and belongs to only one person.
 */
function buildStaffMatcher(staff: StaffName[], secret: string, map: Map<string, string>): StaffMatcher | undefined {
  // one entry per person; an initial form ("J. Pike") joins the full name with the same initial and surname
  const people = new Map<string, { name: string; roles: Map<string, number>; placeholder?: string }>();
  const full = staff.filter((s) => s.name && !/^[A-Z]\.?\s/.test(s.name.trim()));
  const initials = staff.filter((s) => s.name && /^[A-Z]\.?\s/.test(s.name.trim()));
  for (const s of [...full, ...initials]) {
    const name = s.name.replace(/\s+/g, ' ').trim();
    if (name.split(' ').length < 2 && !s.placeholder) continue;
    let k = nameKey(name);
    if (!people.has(k) && /^[A-Z]\.?\s/.test(name)) {
      const words = k.split(' ');
      const hit = [...people.keys()].find((x) => x[0] === words[0][0] && x.split(' ').pop() === words[words.length - 1]);
      if (hit) k = hit;
    }
    const p = people.get(k) ?? people.set(k, { name, roles: new Map() }).get(k)!;
    if (s.placeholder) p.placeholder ??= s.placeholder;
    const role = staffLabel(s.role);
    if (role) p.roles.set(role, (p.roles.get(role) ?? 0) + 1);
  }
  if (!people.size) return undefined;

  // placeholders: the memory first, then "[Staff: <role>]", numbered when two people share a role, else "[Staff: Person n]"
  const keyFor = (k: string) => createHmac('sha256', secret).update(`staff:${k}`).digest('hex');
  const used = new Set([...map.values()]);
  let personN = 0;
  for (const p of used) { const m = /^\[Staff: Person (\d+)\]$/.exec(p); if (m) personN = Math.max(personN, Number(m[1])); }
  const roleOf = (p: { roles: Map<string, number> }) => [...p.roles.entries()].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)[0]?.[0];
  const roleCount = new Map<string, number>();
  for (const p of people.values()) { const r = roleOf(p); if (r) roleCount.set(r.toLowerCase(), (roleCount.get(r.toLowerCase()) ?? 0) + 1); }
  const placeholderOf = new Map<string, string>();
  for (const [k, p] of people) {
    const hk = keyFor(k);
    let ph = map.get(hk);
    if (!ph) {
      const r = roleOf(p);
      if (r) {
        const shared = (roleCount.get(r.toLowerCase()) ?? 0) > 1;
        let n = shared ? 1 : 0;
        do { ph = `[Staff: ${r}${n ? ` ${n}` : ''}]`; n++; } while (used.has(ph));
      } else if (p.placeholder) {
        ph = p.placeholder;
      } else {
        ph = `[Staff: Person ${++personN}]`;
      }
      map.set(hk, ph);
      used.add(ph);
    }
    placeholderOf.set(k, ph);
  }

  // variants: text -> placeholder; a single word shared by two people becomes "[Staff: person]"
  const variants = new Map<string, string>();
  const single = new Map<string, Set<string>>();
  const addSingle = (w: string, ph: string) => {
    if (w.length < 3 || !/^[A-Z][a-z]/.test(w) || COMMON_WORD_NAMES.has(w.toLowerCase()) || NAME_STOP.has(w.toLowerCase()) || SPEC_NOUNS.has(w.toLowerCase())) return;
    (single.get(w) ?? single.set(w, new Set()).get(w)!).add(ph);
  };
  for (const [k, p] of people) {
    const ph = placeholderOf.get(k)!;
    const words = p.name.split(' ');
    const first = words[0]; const last = words[words.length - 1];
    variants.set(p.name, ph);
    // a speaker label may be written in capitals ("JORDAN PIKE") wherever it is quoted
    if (p.placeholder) variants.set(p.name.toUpperCase(), ph);
    if (words.length < 2) continue;
    if (!/^[A-Z]\.?$/.test(first)) {
      variants.set(`${last}, ${first}`, ph);
      variants.set(`${first[0]}. ${last}`, ph);
      variants.set(`${first[0]} ${last}`, ph);
      if (words.length > 2) variants.set(`${first} ${last}`, ph);
      addSingle(first, ph);
    }
    for (const t of ['Mr', 'Mrs', 'Ms', 'Mx', 'Dr', 'Miss']) { variants.set(`${t}. ${last}`, ph); variants.set(`${t} ${last}`, ph); }
    addSingle(last, ph);
  }
  for (const [w, phs] of single) if (!variants.has(w)) variants.set(w, phs.size === 1 ? [...phs][0] : '[Staff: person]');
  const alts = [...variants.keys()].sort((a, b) => b.length - a.length).map((v) => escapeRe(v).replace(/ /g, '\\s+'));
  const re = new RegExp(String.raw`(?<![A-Za-z0-9'’-])(?:${alts.join('|')})(?![A-Za-z0-9-]|['’][A-Za-z]{2})`, 'g');
  return {
    find(text: string): Hit[] {
      const out: Hit[] = [];
      for (const m of text.matchAll(re)) {
        const value = m[0];
        const ph = variants.get(value.replace(/\s+/g, ' '));
        if (ph) out.push({ start: m.index!, end: m.index! + value.length, category: 'name', value, placeholder: ph });
      }
      return out;
    },
  };
}

/** The role placeholder text a captured role gives, or undefined when it does not read as a role. */
export function staffRoleLabel(role: string | undefined): string | undefined { return staffLabel(role); }

/** The placeholder a document's memory holds for a person read before scrubbing (the key the staff matcher uses). */
export function staffPlaceholderFor(memory: ScrubMemory, name: string): string | undefined {
  return memory.entries[createHmac('sha256', memory.secret).update(`staff:${nameKey(name.replace(/\s+/g, ' ').trim())}`).digest('hex')];
}

/** Column headers whose cells are person names even when they hold one word. */
const PERSON_NAME_HEADER = /^(?:(?:member|patient|subscriber|enrollee|veteran|insured|dependent|beneficiary|contact)\s+)?(?:first|last|given|family|middle|sur)\s*name$|^surname$|^(?:member|patient|subscriber|enrollee|veteran|insured|dependent|beneficiary)\s+name$/i;

export function normaliseValue(category: Category, value: string): string {
  switch (category) {
    case 'ssn': case 'phone': case 'npi': case 'account': return value.replace(/\D/g, '').replace(/^1(\d{10})$/, '$1');
    case 'member-id': case 'mrn': return value.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    default: return value.toLowerCase().replace(/\s+/g, ' ').trim();
  }
}

/** A masked preview that never shows the raw value. */
export function mask(category: Category, value: string): string {
  const digits = value.replace(/\D/g, '');
  const last4 = digits.slice(-4);
  switch (category) {
    case 'ssn': return `***-**-${last4}`;
    case 'phone': return `(***) ***-${last4}`;
    case 'npi': case 'account': case 'member-id': case 'mrn': {
      const alnum = value.replace(/[^A-Za-z0-9]/g, '');
      return '*'.repeat(Math.max(3, alnum.length - 4)) + alnum.slice(-4);
    }
    case 'email': {
      const [local, domain] = value.split('@');
      return `${local[0]}***@${domain}`;
    }
    case 'dob': return '**/**/****';
    case 'ip': return `***.***.***.${value.split('.').pop()}`;
    case 'name': return value.split(/\s+/).map((w) => `${w[0]}${'*'.repeat(Math.max(2, w.length - 1))}`).join(' ');
    case 'address': return value.replace(/[A-Za-z0-9]/g, '*').replace(/\*{4,}/g, '****');
  }
}

// ---------------------------------------------------------------- detectors

const DATE = String.raw`(?:\d{1,2}[\/.-]\d{1,2}[\/.-](?:\d{4}|\d{2})|\d{4}-\d{2}-\d{2}|(?:19|20)\d{6}|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{1,2},?\s+\d{4}|\d{1,2}\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{4})`;
const DOB_LABEL = String.raw`(?:DOB|D\.O\.B\.?|date\s+of\s+birth|birth\s*date|birthdate|born(?:\s+on)?)`;
// up to four letter-only words between the label and the date ("date of birth for the member is")
// The gap stops at another kind of date ("DOB and effective date 01/01/2027" is not a birth date).
const OTHER_DATE_WORD = String.raw`(?:dates?|effective|termination|term|start|end|hire|coverage|enrollment|eligibility|paid|service|admission|discharge|issue|expiration|renewal|received|sent|due)\b`;
const FEW_WORDS = String.raw`(?:[\s:#=(),-]+(?!${OTHER_DATE_WORD})[A-Za-z'’]+){0,4}?[\s:#=(),-]*`;

const NAME_LABEL_WORDS = '(?:Patient|Member|Subscriber|Enrollee|Veteran|Beneficiary|Insured|Dependent|Name)';
// Only these words may stand directly before "Name:" ("Member Name:" yes, "Field Name:" no).
const PERSON_NAME_PREFIX = /(?:^|[^A-Za-z])(?:Patient|Member|Subscriber|Enrollee|Veteran|Beneficiary|Insured|Dependent|First|Last|Full|Contact|Legal|Given|Family)\s+$/i;
const NAME_STOP = new Set(['id', 'identifier', 'number', 'date', 'name', 'file', 'field', 'required', 'optional', 'primary', 'secondary', 'yes', 'no', 'none', 'active', 'inactive', 'self', 'spouse', 'child', 'code', 'type', 'status', 'record', 'level', 'information', 'details', 'data', 'portal', 'services', 'plan', 'eligibility', 'enrollment', 'see', 'refer', 'not', 'n/a', 'null', 'blank', 'first', 'last', 'middle', 'full', 'string', 'text', 'value']);

/** Person words that may stand right before a name without a colon (case-sensitive: "Member Jane Doe"). */
const PERSON_WORD_NO_COLON = 'Patient|Member|Subscriber|Dependent|Enrollee|Beneficiary|Insured|Veteran';
/** A proper-case name word: "Jane", "O'Neil", "Smith-Jones"; never ALL CAPS. */
const PROPER = String.raw`[A-Z][a-z]+(?:['’-][A-Za-z][a-z]+)?`;
/** Words that may follow a name that has no colon label and no punctuation after it. */
const NAME_FOLLOW = 'is|was|has|had|lives|lived|called|calls|said|reported|and|at|on|born|aged|age|who|whose';
/** Title Case nouns that follow a person word in specifications ("Member Services", "Subscriber Record"). */
const SPEC_NOUNS = new Set(['services', 'service', 'record', 'records', 'file', 'files', 'portal', 'team', 'support', 'account', 'accounts', 'eligibility', 'enrollment', 'enrolment', 'coverage', 'benefit', 'benefits', 'plan', 'plans', 'group', 'groups', 'communications', 'experience', 'operations', 'relations', 'master', 'management', 'maintenance', 'segment', 'segments', 'loop', 'level', 'detail', 'details', 'demographics', 'demographic', 'address', 'addresses', 'contact', 'contacts', 'phone', 'email', 'identifier', 'key', 'keys', 'table', 'tables', 'store', 'lookup', 'match', 'matching', 'count', 'counts', 'summary', 'report', 'reports', 'roster', 'list', 'history', 'change', 'changes', 'update', 'updates', 'add', 'adds', 'term', 'terms', 'termination', 'terminations', 'status', 'type', 'types', 'relationship', 'number', 'numbers', 'id', 'ids', 'information', 'data', 'premium', 'premiums', 'billing', 'claims', 'claim', 'card', 'cards', 'handbook', 'months', 'month', 'days', 'day', 'date', 'dates', 'centre', 'center', 'facing', 'self', 'spouse', 'child', 'children', 'reference', 'quality', 'validation', 'validations', 'rules', 'rule', 'field', 'fields', 'layout', 'layouts', 'intake', 'feed', 'feeds', 'load', 'loads', 'loader', 'notice', 'notices', 'letter', 'letters', 'outreach']);

function push(hits: Hit[], start: number, end: number, category: Category, value: string) {
  hits.push({ start, end, category, value });
}

function labelled(text: string, hits: Hit[], re: RegExp, category: Category, ok: (value: string, after: string) => boolean = () => true) {
  for (const m of text.matchAll(re)) {
    const value = m.groups!.v;
    const vStart = m.index! + m[0].lastIndexOf(value);
    const after = text.slice(vStart + value.length);
    if (!ok(value, after)) continue;
    push(hits, vStart, vStart + value.length, category, value);
  }
}

function idLike(minDigits: number) {
  return (value: string, after: string) => {
    if (DEFINITION_WORDS.test(after)) return false;
    if (/^\d{1,4}\s*-\s*\d{1,4}$/.test(value)) return false;              // a position range "10-18"
    return value.replace(/\D/g, '').length >= minDigits;
  };
}

// Profile 2: names after staff labels ("Owner: Graham Whitlow", "Attendees, NVCA: Renata Folau (Data Lead), ...").
const STAFF_LABEL = /(?<![A-Za-z])(?:(?:Business|Product|Data|Process|System|Action|Risk|Document|Executive)\s+)?(?:Owners?|Authors?|Approvers?|Approved\s+by|Reviewers?|Reviewed\s+by|Attendees?|Prepared\s+by|Written\s+by|Sponsors?|Facilitator|Note\s*taker|Signed(?:\s+off)?\s+by)(?:,\s*[A-Z][A-Za-z&'’ -]{0,40}?)?\s*:\s*/gi;
const NEXT_LABEL = /(?<=[\s.;)])[A-Z][A-Za-z]+(?:[ ,]+[A-Za-z][A-Za-z]*){0,3}:\s/g;
const STAFF_NAME = new RegExp(String.raw`(?<![A-Za-z'’-])(?:[A-Z]\.\s+${PROPER_WORD()}|${PROPER_WORD()}(?:\s+[A-Z]\.)?(?:\s+${PROPER_WORD()}){1,2})(?![A-Za-z'’-])`, 'g');
function PROPER_WORD() { return String.raw`[A-Z][a-z]+(?:['’-][A-Za-z][a-z]+)?`; }
const NOT_STAFF_WORD = new Set(['business', 'operations', 'operation', 'enrollment', 'enrolment', 'systems', 'system', 'program', 'programme', 'project', 'platform', 'security', 'quality', 'assurance', 'integration', 'finance', 'core', 'network', 'provider', 'identity', 'government', 'technical', 'senior', 'junior', 'department', 'office', 'health', 'version', 'document', 'control', 'committee', 'board', 'council', 'steering', 'working', 'user', 'users', 'release', 'test', 'testing', 'design', 'the', 'and', 'of', 'for', 'all', 'every', 'each', 'tbd', 'pending', 'approved', 'signed', 'draft', 'final', 'open', 'closed', 'yes', 'no', 'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday']);

function staffLabelled(text: string, hits: Hit[]) {
  for (const m of text.matchAll(STAFF_LABEL)) {
    const from = m.index! + m[0].length;
    NEXT_LABEL.lastIndex = from;
    const next = NEXT_LABEL.exec(text);
    const to = next ? next.index : text.length;
    const region = text.slice(from, to);
    for (const n of region.matchAll(STAFF_NAME)) {
      const value = n[0];
      const words = value.replace(/[.,]/g, ' ').split(/\s+/).filter(Boolean);
      if (ROLE_WORD.test(value) || words.some((w) => { const l = w.toLowerCase(); return NAME_STOP.has(l) || SPEC_NOUNS.has(l) || NOT_STAFF_WORD.has(l); })) continue;
      hits.push({ start: from + n.index!, end: from + n.index! + value.length, category: 'name', value, staff: true });
    }
  }
}

// Profile 2: names of people in running text the stakeholder reader does not catch: "Kenji Watanabe (QA lead) owns
// the regression pack", "Call Maria Gonzalez before cutover", "per Dana Whitfield, the data steward".
/** Words that mark an organisation, system, product or glossary term, never a person's name. */
const TERM_WORD = new Set(['inc', 'llc', 'ltd', 'corp', 'corporation', 'company', 'co', 'group', 'partners', 'associates', 'consulting', 'solutions', 'technologies', 'technology', 'labs', 'bank', 'trust', 'agency', 'authority', 'ministry', 'state', 'county', 'city', 'federal', 'national', 'university', 'college', 'hospital', 'clinic', 'medical', 'healthcare', 'care', 'medicaid', 'medicare', 'cross', 'shield', 'dental', 'vision', 'pharmacy', 'insurance', 'mutual', 'life', 'administrators', 'administration', 'holdings', 'international', 'global', 'systems', 'foundation', 'institute', 'center', 'centre', 'exchange', 'gateway', 'portal', 'hub', 'engine', 'server', 'database', 'warehouse', 'lake', 'cloud', 'api', 'service', 'services', 'application', 'app', 'tool', 'suite', 'studio', 'console', 'dashboard', 'pipeline', 'queue', 'bus', 'factory', 'feed', 'file', 'extract', 'layout', 'spec', 'specification', 'requirements', 'requirement', 'tracker', 'register', 'log', 'pack', 'plan', 'schedule', 'calendar', 'channel', 'team', 'teams', 'unit', 'division', 'branch', 'region', 'desk', 'help', 'support', 'data', 'governance', 'architecture', 'analytics', 'reporting', 'compliance', 'privacy', 'legal', 'audit', 'risk', 'change', 'advisory', 'production', 'staging', 'environment', 'microsoft', 'azure', 'aws', 'amazon', 'google', 'oracle', 'salesforce', 'workday', 'sap', 'jira', 'confluence', 'sharepoint', 'outlook', 'excel', 'word', 'powerpoint', 'slack', 'zoom', 'webex', 'github', 'gitlab', 'snowflake', 'databricks', 'kafka', 'informatica', 'mulesoft', 'tableau', 'power', 'secure', 'transfer', 'sftp', 'edi', 'claims', 'claim', 'member', 'members', 'provider', 'providers', 'directory', 'network', 'eligibility', 'enrollment', 'enrolment', 'encounter', 'encounters', 'payer', 'payers', 'plan', 'benefit', 'benefits', 'veterans', 'affairs', 'department', 'office', 'operations', 'week', 'weekly', 'daily', 'monthly', 'quarter', 'phase', 'sprint', 'wave', 'release', 'go', 'live', 'cutover', 'day', 'one', 'two', 'three', 'next', 'gen', 'legacy', 'current', 'new', 'old', 'section', 'appendix', 'table', 'figure', 'step', 'item', 'version', 'note', 'notes']);
const LEAD_WORD = new Set(['the', 'a', 'an', 'our', 'their', 'your', 'his', 'her', 'this', 'that', 'these', 'those', 'mr', 'mrs', 'ms', 'mx', 'dr', 'miss', 'prof']);
/** A pattern source with every letter matched in either case (for a role word inside a case-sensitive pattern). */
const anyCase = (src: string) => src.replace(/\\[a-z]|[a-z]/gi, (c) => (c.length > 1 ? c : `[${c.toLowerCase()}${c.toUpperCase()}]`));
/** A run of two or three proper-case words ("Kenji Watanabe", "Mary Ann Holt", "J. Pike" is caught elsewhere). */
const RUN_NAME = String.raw`${PROPER}(?:\s+[A-Z]\.)?(?:\s+${PROPER}){1,2}`;
/** "First Last (role)": the bracket must hold a role word ("(QA lead)"), so "Exchange Service (VEES)" is not a name. */
const NAME_THEN_ROLE = new RegExp(String.raw`(?<![A-Za-z'’-])(?<n>${RUN_NAME})\s*\((?<r>[^()]{1,60})\)`, 'g');
/**
 * A name after per, with, from, by or to, then a role word, a comma or the end of a clause; after call, contact, ask,
 * email or cc (verbs whose object is a person) the name may also go straight on into the sentence ("Call Maria
 * Gonzalez before cutover").
 */
const RUN_VERB = String.raw`(?:[Pp]er|[Ww]ith|[Ff]rom|[Bb]y|[Tt]o)`;
const PERSON_VERB = String.raw`(?:[Cc]all(?:s|ed)?|[Cc]ontact(?:s|ed)?|[Aa]sk(?:s|ed)?|[Ee]-?mail(?:s|ed)?|[Cc][Cc](?:'d|’d)?|CC)`;
const CLAUSE_END = String.raw`\s*(?:[,;.!?)]|$|\(|\s(?:-|–)\s)|\s+(?:(?:the|our|a|an|as|is)\s+)?(?:[A-Za-z&/-]+\s+){0,3}?${anyCase(ROLE_WORD.source)}`;
const VERB_THEN_NAME = new RegExp(String.raw`(?<![A-Za-z'’-])(?:${RUN_VERB}:?\s+(?<n>${RUN_NAME})(?=${CLAUSE_END})|${PERSON_VERB}:?\s+(?<p>${RUN_NAME})(?=${CLAUSE_END}|\s+[a-z]))`, 'g');

/**
 * People named in running text, for profile 2: "First Last (role)" and a two or three word name after call, contact,
 * ask, email, per, cc, with, from, by or to. A candidate is dropped when any word is a role, specification noun,
 * organisation or system word, or when it is a known term (`terms`, and every phrase the document itself defines
 * with an acronym such as "Veterans Eligibility Exchange Service (VEES)").
 */
export function namesInRunningText(sentences: Pick<Sentence, 'text' | 'table'>[], terms: string[] = []): StaffName[] {
  const texts = sentences.flatMap((s) => (s.table ? s.table.cells : [s.text])).filter(Boolean);
  const known = new Set(terms.map(nameKey).filter(Boolean));
  for (const t of texts) for (const m of t.matchAll(/((?:[A-Z][A-Za-z&-]*\s+){1,6})\(\s*[A-Z][A-Z0-9&-]{1,9}s?\s*\)/g)) {
    const words = m[1].trim().split(/\s+/);
    for (let i = 0; i < words.length - 1; i++) known.add(nameKey(words.slice(i).join(' ')));
  }
  // a short form in brackets ("Cedar Ridge Dental Administrators (Cedar Ridge)"), and any two or three proper words
  // that the document also uses as the start of a longer proper name ("Cedar Ridge Dental"), are names of things
  for (const t of texts) {
    for (const m of t.matchAll(/\(\s*([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2})\s*\)/g)) if (!ROLE_WORD.test(m[1])) known.add(nameKey(m[1]));
    for (const m of t.matchAll(new RegExp(String.raw`(?<![A-Za-z'’-])(${RUN_NAME})(?=\s+([A-Z][a-z]+|[A-Z]{2,}\b)((?:\s+[A-Za-z]+){0,3}))`, 'g'))) {
      if (ROLE_WORD.test(m[2] + m[3])) continue;
      const words = m[1].split(/\s+/);
      for (let i = 0; i < words.length - 1; i++) for (let j = i + 2; j <= words.length; j++) known.add(nameKey(words.slice(i, j).join(' ')));
    }
  }
  // the organisation after a role: "Keiko Danvers, Integration Architect, Cedar Ridge"
  for (const t of texts) for (const m of t.matchAll(new RegExp(String.raw`${anyCase(ROLE_WORD.source)}\s*,\s*(${RUN_NAME})`, 'g'))) known.add(nameKey(m[1]));
  // cells under an organisation, team or system column
  for (const s of sentences) s.table?.headers.forEach((h, i) => {
    if (/\b(?:organi[sz]ation|company|vendor|team|system|application|platform|agency|department)s?\b/i.test(h) && s.table!.cells[i]) known.add(nameKey(s.table!.cells[i]));
  });
  const out = new Map<string, StaffName>();
  const take = (raw: string, role?: string) => {
    let words = raw.replace(/\s+/g, ' ').trim().split(' ');
    while (words.length && LEAD_WORD.has(words[0].toLowerCase())) words = words.slice(1);
    if (words.length < 2 || words.length > 4) return;
    const name = words.join(' ');
    if (known.has(nameKey(name)) || ROLE_WORD.test(name)) return;
    if (words.some((w) => { const l = w.toLowerCase().replace(/\.$/, ''); return NAME_STOP.has(l) || SPEC_NOUNS.has(l) || NOT_STAFF_WORD.has(l) || TERM_WORD.has(l) || LEAD_WORD.has(l); })) return;
    if (!out.has(nameKey(name)) || (role && !out.get(nameKey(name))!.role)) out.set(nameKey(name), { name, role });
  };
  for (const t of texts) {
    for (const m of t.matchAll(NAME_THEN_ROLE)) if (ROLE_WORD.test(m.groups!.r) && !/\d/.test(m.groups!.r)) take(m.groups!.n, m.groups!.r.trim());
    for (const m of t.matchAll(VERB_THEN_NAME)) {
      const after = t.slice(m.index! + m[0].length);
      const role = /^\s*\(([^()]{1,60})\)/.exec(after)?.[1] ?? /^\s*,\s*(?:the\s+|our\s+)?([^,;.()]{1,60})/.exec(after)?.[1];
      take(m.groups!.n ?? m.groups!.p, role && ROLE_WORD.test(role) ? role.trim() : undefined);
    }
  }
  return [...out.values()];
}

/** Run every detector over a text; returns non-overlapping hits in order. Exported for tests. */
export function detect(text: string, profile: ScrubProfile = 1): Hit[] {
  const hits: Hit[] = [];
  if (profile >= 2) staffLabelled(text, hits);
  // email
  for (const m of text.matchAll(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g)) push(hits, m.index!, m.index! + m[0].length, 'email', m[0]);
  // labelled SSN (with or without dashes)
  labelled(text, hits, /\b(?:SSN|SS#|Social\s+Security(?:\s+(?:Number|No\.?|#))?)\s*[:#=]?\s*(?:is\s+)?(?<v>\d{3}[- ]?\d{2}[- ]?\d{4})\b(?![\d-])/gi, 'ssn');
  // date of birth: a date within a few words after (or before) a birth label
  labelled(text, hits, new RegExp(String.raw`\b${DOB_LABEL}${FEW_WORDS}(?<v>${DATE})\b`, 'gi'), 'dob');
  labelled(text, hits, new RegExp(String.raw`(?<v>${DATE})\s*\(?\s*${DOB_LABEL}\b`, 'gi'), 'dob');
  // member / subscriber / enrollee id
  labelled(text, hits, /\b(?:member|subscriber|enrollee|enrolee|beneficiary)\s*(?:id|identifier|number|no\.?|#)\s*[:#=]?\s*(?:is\s+)?(?<v>[A-Z0-9](?:[A-Z0-9-]{3,18}[A-Z0-9]))\b/gi, 'member-id', idLike(4));
  // MRN
  labelled(text, hits, /\b(?:MRN|medical\s+record\s+(?:number|no\.?|#))\s*[:#=]?\s*(?:is\s+)?(?<v>[A-Z0-9](?:[A-Z0-9-]{3,18}[A-Z0-9]))\b/gi, 'mrn', idLike(4));
  // NPI: exactly ten digits after an NPI label
  labelled(text, hits, /\bNPI\s*(?:number|no\.?|#)?\s*[:#=]?\s*(?:is\s+)?(?<v>\d{10})\b/gi, 'npi');
  // bank / account / routing numbers
  labelled(text, hits, /\b(?:bank\s+)?(?:account|acct\.?|routing)(?:\s*(?:number|no\.?|#))?\s*(?:[:#=]|\s+is)?\s*(?<v>\d[\d -]{4,20}\d)\b/gi, 'account', idLike(6));
  // names after labels ("Patient: John Smith, MRN ..."): the name stops at a comma, except the
  // "Last, First" form ("Member Name: Holloway, Casey Q.") when the clause ends there
  const LAST_FIRST = String.raw`[A-Z][a-zA-Z'’-]+,\s+${PROPER}(?:\s+${PROPER})?(?:\s+[A-Z]\.)?(?=\s*(?:[,;)]|\.?\s*$|\.\s))`;
  for (const m of text.matchAll(new RegExp(String.raw`\b(?<label>${NAME_LABEL_WORDS})\s*:\s*(?<v>${LAST_FIRST}|[A-Z][a-zA-Z'’-]+(?:\s+[A-Z]\.)?(?:\s+(?![A-Z][a-zA-Z'’-]+\s*:)[A-Z][a-zA-Z'’-]+){1,2})`, 'g'))) {
    const label = m.groups!.label;
    const before = text.slice(0, m.index!);
    if (label === 'Name' && before.trim() && !PERSON_NAME_PREFIX.test(before) && !/[;,(.]\s*$/.test(before)) continue;
    const value = m.groups!.v;
    const words = value.replace(/[,.]/g, ' ').split(/\s+/).filter(Boolean);
    if (words.some((w) => NAME_STOP.has(w.toLowerCase()) || /^[A-Z]{2,}$/.test(w))) continue;
    const vStart = m.index! + m[0].length - value.length;
    push(hits, vStart, vStart + value.length, 'name', value);
  }
  // a person word or title right before a name, no colon ("Member Jane Doe, ID ...", "Dr. Ana Ruiz").
  // Title Case phrases are common in specifications ("Member Services Team"), so after a person word
  // the name must be two or three proper-case words that end the clause.
  for (const m of text.matchAll(new RegExp(String.raw`\b(?:${PERSON_WORD_NO_COLON})\s+(?<v>${PROPER}(?:\s+[A-Z]\.)?(?:\s+${PROPER}){1,2})(?=\s*(?:[,;.)(]|$)|\s+(?:${NAME_FOLLOW})\b)`, 'g'))) {
    const value = m.groups!.v;
    if (value.split(/\s+/).some((w) => NAME_STOP.has(w.toLowerCase()) || SPEC_NOUNS.has(w.toLowerCase()))) continue;
    const vStart = m.index! + m[0].length - value.length;
    push(hits, vStart, vStart + value.length, 'name', value);
    // "Member Jane Doe, ID 9981234": the bare ID right after such a name is that person's id
    const id = /^,\s*(?:ID|Id|id)\s*(?:#|:|no\.?)?\s*(?<v>[A-Z0-9][A-Z0-9-]{3,18}[A-Z0-9])\b/.exec(text.slice(vStart + value.length));
    if (id && /\d{4}/.test(id.groups!.v)) {
      const idStart = vStart + value.length + id[0].length - id.groups!.v.length;
      push(hits, idStart, idStart + id.groups!.v.length, 'member-id', id.groups!.v);
    }
  }
  for (const m of text.matchAll(new RegExp(String.raw`\b(?:Dr|Mr|Mrs|Ms|Mx)\.?\s+(?<v>${PROPER}(?:\s+[A-Z]\.)?(?:\s+${PROPER}){0,2})`, 'g'))) {
    const value = m.groups!.v;
    if (value.split(/\s+/).some((w) => NAME_STOP.has(w.toLowerCase()) || SPEC_NOUNS.has(w.toLowerCase()))) continue;
    const vStart = m.index! + m[0].length - value.length;
    push(hits, vStart, vStart + value.length, 'name', value);
  }
  // a bare ten-digit phone number after a phone label ("phone 5551234567")
  labelled(text, hits, /\b(?:phone|telephone|tel|mobile|cell|fax)(?:\s*(?:number|no\.?|#))?\s*[:#=]?\s*(?:is\s+)?(?<v>(?:\+?1)?[2-9]\d{9})\b/gi, 'phone', (_v, after) => !DEFINITION_WORDS.test(after));
  // an address after "lives at" or "address" even without a street suffix ("lives at 12 Harbor View, Springfield")
  labelled(text, hits, new RegExp(String.raw`(?:\b(?:[Ll]ives|[Ll]iving|[Rr]esides|[Rr]esiding)\s+at|\b[Aa]ddress(?:\s+is)?\s*[:#=]?)\s+(?<v>\d{1,6}\s+(?:[NSEW]\.?\s+)?[A-Z][a-zA-Z0-9'’-]*(?:\s+[A-Z][a-zA-Z0-9'’-]*){0,4}(?:,\s*[A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+){0,2})?(?:,?\s+[A-Z]{2}\b)?(?:\s+\d{5}(?:-\d{4})?)?)`, 'g'), 'address',
    (v) => !DEFINITION_WORDS.test(v.replace(/^\d+/, '')));
  // unlabelled SSN with dashes
  for (const m of text.matchAll(/(?<![\d-])(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}(?![\d-])/g)) push(hits, m.index!, m.index! + m[0].length, 'ssn', m[0]);
  // US phone (needs a separator between the last two groups, so bare 10-digit ids are not phones)
  for (const m of text.matchAll(/(?<![\d-])(?:\+?1[\s.-]?)?(?:\(\s*[2-9]\d{2}\s*\)|[2-9]\d{2})[\s.-]?[2-9]\d{2}[\s.-]\d{4}(?![\d-])/g)) push(hits, m.index!, m.index! + m[0].length, 'phone', m[0]);
  // street address
  // Unambiguous suffixes stand alone; words that are also ordinary nouns ("Audit Trail", "Shared Drive",
  // "Intake Lane") count only with a unit or a city/state tail. A number after "." or a digit is a
  // section number ("4.2 Audit Trail"), not a house number.
  const STRONG = '(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Parkway|Pkwy|Terrace|Ter|Highway|Hwy)';
  const WEAK = '(?:Lane|Ln|Drive|Dr|Court|Ct|Way|Place|Pl|Circle|Cir|Trail|Trl|Square|Sq)';
  const UNIT = String.raw`,?\s*(?:Apt|Suite|Ste|Unit|#)\.?\s*[A-Z0-9-]+`;
  const CITY = String.raw`,\s*[A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+)*,?\s+[A-Z]{2}(?:\s+\d{5}(?:-\d{4})?)?`;
  const HOUSE = String.raw`(?<![\d.])\b\d{1,6}\s+(?:[NSEW]\.?\s+)?(?:[A-Z][a-zA-Z0-9'’-]*\s+){1,4}`;
  const addr = new RegExp(String.raw`${HOUSE}${STRONG}\b\.?(?:${UNIT})?(?:${CITY})?|${HOUSE}${WEAK}\b\.?(?:(?:${UNIT})(?:${CITY})?|${CITY})|\bP\.?\s?O\.?\s+Box\s+\d+\b`, 'g');
  for (const m of text.matchAll(addr)) push(hits, m.index!, m.index! + m[0].length, 'address', m[0]);
  // IPv4: section numbers such as 1.2.3.4 are skipped unless an IP label is near
  for (const m of text.matchAll(/(?<![\d.])(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?![\d.]*\d)/g)) {
    const before = text.slice(Math.max(0, m.index! - 30), m.index!);
    const labelledIp = /\b(?:IP|IPv4|address|host|server|gateway|subnet)\b[^.]*$/i.test(before);
    const sectionLike = /\b(?:section|sec\.?|§|version|ver\.?|v|release|step|item)\s*$/i.test(before);
    const multiDigit = m[0].split('.').some((o) => o.length >= 2);
    if (sectionLike || (!labelledIp && !multiDigit)) continue;
    push(hits, m.index!, m.index! + m[0].length, 'ip', m[0]);
  }
  // keep the earliest (then longest) hit at each overlap; earlier detectors win ties by order
  hits.sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start));
  const kept: Hit[] = [];
  for (const h of hits) {
    const last = kept[kept.length - 1];
    if (last && h.start < last.end) continue;
    kept.push(h);
  }
  return kept;
}

// ---------------------------------------------------------------- sentences

export interface ScrubResult { sentences: Sentence[]; report: ScrubReport; outline?: OutlineNode[]; memory: ScrubMemory; scrubHeading: (t: string) => string }

/**
 * Scrub every sentence. Table rows are scrubbed cell by cell with the column header as the label,
 * then re-rendered, so "SSN" columns are caught and `table.cells` never keeps a raw value.
 * Heading trails (`sectionPath`) and outline titles get the same placeholders. Hashes are recomputed.
 * Pass the `memory` of the previous version to keep placeholders stable across versions.
 * `opts.profile` defaults to 1 (see ScrubProfile); intake passes the profile explicitly and records it in the report.
 */
export function scrubSentences(sentences: Sentence[], outline?: OutlineNode[], memory?: ScrubMemory, opts: ScrubOptions = {}): ScrubResult {
  if ((opts.profile ?? 1) >= 2) opts = { ...opts, staff: [...(opts.staff ?? []), ...namesInRunningText(sentences, opts.terms)] };
  const s = new Scrubber(memory, opts);
  const headingCache = new Map<string, string>();
  const scrubHeading = (t: string) => {
    let v = headingCache.get(t);
    if (v === undefined) { v = s.scrubText(t); headingCache.set(t, v); }
    return v;
  };
  const out = sentences.map((sen) => {
    let text: string;
    let table = sen.table;
    if (sen.table) {
      const cells = sen.table.cells.map((cell, i) => {
        if (!cell.trim()) return cell;
        const header = (sen.table!.headers[i] ?? '').trim() || `Column ${i + 1}`;
        const prefix = `${header}: `;
        const scrubbed = s.scrubText(prefix + cell, sen.idx);
        const value = scrubbed.startsWith(prefix) ? scrubbed.slice(prefix.length) : s.scrubText(cell, sen.idx);
        if (value === cell && PERSON_NAME_HEADER.test(header)) return s.scrubNameCell(cell, sen.idx) ?? cell;
        return value;
      });
      table = { ...sen.table, cells };
      text = renderRow(sen.table.headers, cells);
    } else {
      text = s.scrubText(sen.text, sen.idx);
      if (sen.kind === 'heading') headingCache.set(sen.text, text);
    }
    return { ...sen, text, table, hash: sentenceHash(text), sectionPath: sen.sectionPath.map(scrubHeading) };
  });
  const counts: Record<string, number> = {};
  for (const f of s.findings) counts[f.category] = (counts[f.category] ?? 0) + 1;
  const report: ScrubReport = { findings: s.findings, counts, scrubbedAt: new Date().toISOString(), profile: s.profile };
  if (s.profile >= 2) report.staffNamesReplaced = s.staffReplaced;
  return { sentences: out, report, outline: outline?.map((o) => ({ ...o, title: scrubHeading(o.title) })), memory: s.memory(), scrubHeading };
}
