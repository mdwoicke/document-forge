// The Jira debt check of the requirements register (design 4.1): rules only, no model, no node or browser imports, so
// the server, the web app and the tests run the same code. Every finding names its rows.
//
// Rows that are excluded (left out of Jira) are skipped; gone rows never reach this function (loadRegister drops them).
// The capability a rule looks at is effectiveCapability(row): a person's move wins over the sheet.
//
// Near-duplicates and reads-like-other-capability never compare every pair: rows are indexed by token, candidates come
// from a rare-token prefix index (two texts at least 0.8 alike must share one of their rarest tokens), each row's
// candidate list is capped, and each of the two rules stops at MAX_PAIR_FINDINGS findings with a finding that says so.
import {
  DATA_FIELDS, FIELD_LABELS, LINT_DISMISSIBLE, LINT_RULES, LINT_SEVERITY, MAX_REQUIREMENT_CHARS, SOLUTION_LABEL, capabilityChain, capabilityByNumber,
  descopedBy, effectiveCapability, epicNumberOf, parentEpicNumberOf, requirementPartlyStruck, requirementStruck, solutionOf, solutionState,
  type Finding, type FindingFix, type Gate, type LintDismissal, type LintRule, type RegisterCapability, type RegisterFeature, type RegisterField,
  type RegisterFlow, type RegisterRow,
} from './reqregister.ts';
import { NAME_WORD, isPersonName } from './person-name.ts';

export interface LintInput {
  rows: RegisterRow[];
  capabilities: RegisterCapability[];
  flows: RegisterFlow[];
  /** Live row id to confirmed feature id. */
  featureByRow: Map<string, string>;
  /** Confirmed features, for feature-anchor-descoped. Optional: without it that rule finds nothing. */
  features?: Pick<RegisterFeature, 'id' | 'name' | 'anchor' | 'rowIds'>[];
}

/** Near-duplicate threshold (token Jaccard) from design 4.1. */
export const NEAR_DUPLICATE_THRESHOLD = 0.8;
/** Each pair rule stops at this many findings and adds one finding that says so. */
export const MAX_PAIR_FINDINGS = 2000;
/** At most this many candidate rows are compared with one row. */
export const MAX_CANDIDATES = 400;

/** What each rule means, in one sentence, for the Check screen and the Excel sheet. */
export const RULE_MEANING: Record<LintRule, string> = {
  'requirement-blank': 'The Final Requirement cell is blank on a row that has other content, so there is no text for the story.',
  'solution-unknown': 'Solution is typed as something other than Dev, Config or Business Process. Forge never maps it: a person chooses the value.',
  'capability-missing': 'No capability could be read for the row, or its number is not on the capability map, so the story has no epic.',
  'capability-top-level': 'The row sits on a level 1 capability. Stories hang under an epic, which is a level 2 capability.',
  'descoped-undecided': 'The row is under a descoped capability. Decide: leave it out of Jira, or move it to a capability that is in scope.',
  'solution-blank': 'Solution is blank. It stays blank: the story gets no Solution label and no sub-tasks until a person sets it.',
  'solution-spelling': 'Solution is one of the three values but not spelled the standard way (case or spacing).',
  'displaced-text': 'Text looks like it was typed into the wrong cell.',
  'dev-without-feature': 'A Dev requirement has no confirmed feature. Every Dev story needs exactly one feature.',
  'feature-on-non-dev': 'A Config or Business Process requirement has a feature. Only Dev stories have a feature.',
  'near-duplicate': 'Two requirements read nearly the same. Check whether one should go.',
  'reads-like-other-capability': "The requirement shares no words with its own capability's titles and several with another epic's.",
  'flow-link-broken': 'The Future State Process Map cell names a flow that is not in the Flow Inventory.',
  'new-for-new-blank': 'New for new system is blank.',
  'person-name': "A data column holds what reads as a person's name. Use a role or team instead.",
  'formula-text': 'A cell is a formula, or starts with a character a spreadsheet reads as a formula. Exports guard it, but check the text.',
  'capability-partly-struck': "Part of the row's capability title is struck through on the map. Check whether the row is still in scope.",
  'requirement-struck': 'The requirement is struck through in the register. Leave it out of Jira, or remove the strike-through in the register and upload it again.',
  'requirement-partly-struck': 'Part of the requirement is struck through in the register, but the whole text, struck words included, would reach Jira.',
  'capability-gap': "The row's capability is on the map, but its epic (level 2) or its level 1 capability is not, so the story has nowhere to sit in Jira.",
  'requirement-too-long': 'The requirement is longer than 30,000 characters. Jira and Excel hold at most 32,767 characters in one field, so it cannot be written word for word.',
  'capability-number-as-number': 'The capability number was typed as a number, so Excel may have dropped a trailing zero (1.10 is stored as 1.1) and the row may sit under the wrong capability.',
  'feature-anchor-descoped': 'The feature is anchored on a capability that is descoped or no longer on the map, so its anchor will not be in the Jira file.',
};

/** What to do, in one sentence, per rule (the Excel sheet's "What to do" column). */
export const RULE_ACTION: Record<LintRule, string> = {
  'requirement-blank': 'Type the requirement into the Final Requirement cell of the register and upload a newer copy.',
  'solution-unknown': 'Set the Solution to Dev, Config or Business Process on the Check or Rows tab.',
  'capability-missing': 'Put a capability number from the map in Capability Blueprint and upload a newer copy.',
  'capability-top-level': 'Put a level 2 or deeper capability number in Capability Blueprint and upload a newer copy.',
  'descoped-undecided': 'Leave the row out of Jira or move it to a capability in scope, on the Check or Rows tab.',
  'solution-blank': 'Set the Solution if it is known. A blank is allowed and stays blank.',
  'solution-spelling': 'Use Normalise on the Check tab: one click fixes every row.',
  'displaced-text': 'Move the text to the right cell in the register and upload a newer copy.',
  'dev-without-feature': 'Link the row to a feature on the Features tab.',
  'feature-on-non-dev': 'Remove the feature link or the Feature cell text, or set the Solution to Dev if that is right.',
  'near-duplicate': 'Remove one of the two rows from the register, or dismiss the finding with a reason if both are needed.',
  'reads-like-other-capability': 'Move the row to the right capability, or dismiss the finding with a reason.',
  'flow-link-broken': 'Correct the flow name or reference in the register, or add the flow to the Flow Inventory.',
  'new-for-new-blank': 'Fill in New for new system in the register.',
  'person-name': 'Replace the name with a role or team in the register, or dismiss the finding with a reason.',
  'formula-text': 'Check the cell. If the text is right, nothing needs doing: exports write it with a guard.',
  'capability-partly-struck': 'Ask whether the struck part of the capability still covers this row, then dismiss or move the row.',
  'requirement-struck': 'Leave the row out of Jira on the Check or Rows tab, or remove the strike-through in the register and upload a newer copy.',
  'requirement-partly-struck': 'Remove the struck words from the requirement in the register and upload a newer copy, or dismiss the finding with a reason.',
  'capability-gap': 'Add the missing capability to the map, or put a capability whose epic is on the map in Capability Blueprint, and upload a newer copy. Or move the row.',
  'requirement-too-long': 'Split the requirement into two or more rows in the register and upload a newer copy.',
  'capability-number-as-number': 'Format the capability column as text in the register, type the numbers again (1.10, not 1.1) and upload a newer copy.',
  'feature-anchor-descoped': 'On the Features tab, link these rows to a feature anchored in scope, or ask whether the capability is really descoped.',
};

/** The short title of each rule for section headings. */
export const RULE_TITLE: Record<LintRule, string> = {
  'requirement-blank': 'Blank requirement',
  'solution-unknown': 'Solution not one of the three',
  'capability-missing': 'No capability',
  'capability-top-level': 'Row on a top level capability',
  'descoped-undecided': 'Under a descoped capability, not decided',
  'solution-blank': 'Solution blank',
  'solution-spelling': 'Solution spelling',
  'displaced-text': 'Text in the wrong cell',
  'dev-without-feature': 'Dev requirement without a feature',
  'feature-on-non-dev': 'Feature on a Config or Business Process requirement',
  'near-duplicate': 'Near-duplicates',
  'reads-like-other-capability': "Reads like another capability's requirement",
  'flow-link-broken': 'Flow not in the Flow Inventory',
  'new-for-new-blank': 'New for new system blank',
  'person-name': "A person's name in a data column",
  'formula-text': 'Starts like a formula',
  'capability-partly-struck': 'Capability partly struck through',
  'requirement-struck': 'Requirement struck through',
  'requirement-partly-struck': 'Requirement partly struck through',
  'capability-gap': 'Epic or level 1 capability not on the map',
  'requirement-too-long': 'Requirement too long for Jira',
  'capability-number-as-number': 'Capability number typed as a number',
  'feature-anchor-descoped': 'Feature anchored on a descoped capability',
};

// ---------------------------------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------------------------------

/** The stop list of server/src/pipeline/common.ts, kept equal so the numbers in the answer key hold. */
const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'and', 'or', 'in', 'on', 'for', 'be', 'is', 'are', 'by', 'with', 'at', 'as', 'that', 'this', 'it']);

/** Words of a text, lower case, punctuation dropped, stop words dropped (same as tokens in pipeline/common.ts). */
export function lintTokens(text: string): string[] {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((t) => t && !STOP.has(t));
}

/** Token Jaccard of two token sets, 0..1. */
export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (!a.size && !b.size) return 1;
  let inter = 0;
  const [s, l] = a.size <= b.size ? [a, b] : [b, a];
  for (const t of s) if (l.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

/** Two 53-bit string hashes joined: a stable, short key that changes when any of its input does. */
function hashKey(s: string): string {
  const one = (seed: number): string => {
    let h1 = 0xdeadbeef ^ seed;
    let h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 2654435761);
      h2 = Math.imul(h2 ^ c, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
  };
  return one(1) + one(7);
}

/**
 * A hash of every register cell of a row as the sheet gave it (the Solution cell as read, not a value set in Forge), so a
 * finding's key changes when any cell of its rows changes in a newer copy, and a dismissal or acknowledgement of the old
 * finding no longer counts. Kept per row object: one run of the check hashes each row once.
 * The Jira key is not read (an empty string stands in its place, so a row with no Jira key hashes exactly as before):
 * recording Jira keys (write-back, design 13.3) must not void dismissals or the acknowledgement.
 */
const cellsHashCache = new WeakMap<object, string>();
export function rowCellsHash(r: Pick<RegisterRow, 'capabilityRaw' | 'blueprintRaw' | 'source' | 'requirement' | 'solutionRaw' | 'futureMap' | 'techItem' | 'featureRaw' | 'newForNew' | 'notes'>): string {
  const hit = cellsHashCache.get(r);
  if (hit) return hit;
  const h = hashKey([r.capabilityRaw, r.blueprintRaw, r.source, r.requirement, r.solutionRaw, r.futureMap, r.techItem, r.featureRaw, r.newForNew, r.notes, '']
    .map((v) => `${(v ?? '').length}:${v ?? ''}`).join('\u0000'));
  cellsHashCache.set(r, h);
  return h;
}

/**
 * The finding key: rule plus the sorted row ids plus each row's text hash, and the hash of all of a row's cells when the
 * row is given whole (rowCellsHash), so it changes when any cell of its rows does.
 */
export function findingKey(rule: LintRule, rows: { id: string; textHash: string; cellsHash?: string }[], extra = ''): string {
  const parts = [...rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((r) => `${r.id}:${r.textHash}${r.cellsHash ? `:${r.cellsHash}` : ''}`);
  return `${rule}:${hashKey(`${rule}\n${parts.join('\n')}\n${extra}`)}`;
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;
const quote = (s: string, max = 60): string => {
  const one = s.replace(/\s+/g, ' ').trim();
  return `"${one.length > max ? `${one.slice(0, max).replace(/\s+\S*$/, '')} ...` : one}"`;
};

function make(rule: LintRule, rows: RegisterRow[], message: string, fix?: FindingFix, extra = ''): Finding {
  const f: Finding = {
    key: findingKey(rule, rows.map((r) => ({ id: r.id, textHash: r.textHash, cellsHash: rowCellsHash(r) })), extra), rule, severity: LINT_SEVERITY[rule], rowIds: rows.map((r) => r.id).sort(),
    message, dismissible: LINT_DISMISSIBLE[rule],
  };
  if (fix) f.fix = fix;
  return f;
}

/** Text fields of a row the rules look at, with their labels. */
const TEXT_FIELDS: { field: RegisterField; get: (r: RegisterRow) => string }[] = [
  { field: 'capability', get: (r) => r.capabilityRaw },
  { field: 'blueprint', get: (r) => r.blueprintRaw },
  { field: 'source', get: (r) => r.source },
  { field: 'requirement', get: (r) => r.requirement },
  { field: 'solution', get: (r) => r.solutionText },
  { field: 'futureMap', get: (r) => r.futureMap },
  { field: 'techItem', get: (r) => r.techItem },
  { field: 'feature', get: (r) => r.featureRaw },
  { field: 'newForNew', get: (r) => r.newForNew },
  { field: 'notes', get: (r) => r.notes },
  { field: 'jiraKey', get: (r) => r.jiraKey },
];
const fieldText = (r: RegisterRow, f: RegisterField): string => TEXT_FIELDS.find((x) => x.field === f)?.get(r) ?? '';

const FORMULA_START = /^[=+\-@\t\r]/;

// ---------------------------------------------------------------------------------------------------------------------
// Person names (design 4.1 person-name)
// ---------------------------------------------------------------------------------------------------------------------

const CUE_RE = new RegExp(String.raw`(?:\b(?:per|ask|owner|contact)\b[\s:,-]*|@\s*)((?:${NAME_WORD}|[A-Z]\.)(?:\s+(?:${NAME_WORD}|[A-Z]\.)){1,2})`, 'g');

/** True when the cell is a person's name, or names one after "per", "ask", "owner", "contact" or "@". */
export function holdsPersonName(cell: string): boolean {
  const v = cell.trim();
  if (!v) return false;
  if (isPersonName(v)) return true;
  CUE_RE.lastIndex = 0;
  for (let m = CUE_RE.exec(v); m; m = CUE_RE.exec(v)) {
    const words = m[1].split(/\s+/);
    for (let n = words.length; n >= 2; n--) if (isPersonName(words.slice(0, n).join(' '))) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------------------------------
// Displaced text (design 4.1)
// ---------------------------------------------------------------------------------------------------------------------

/** The reasons a row's text looks displaced, in words; empty when none. Never says "probably". */
export function displacedReasons(r: RegisterRow): string[] {
  const out: string[] = [];
  const req = r.requirement.trim();
  if (!req) {
    if (r.notes.trim().length >= 40) out.push('the Final Requirement is blank and Notes holds a sentence of 40 characters or more');
    else if (r.source.trim().length >= 40) out.push('the Final Requirement is blank and Source holds a sentence of 40 characters or more');
  }
  if (r.solutionText.trim().length > 30) out.push(`Solution holds ${r.solutionText.trim().length} characters, more than the 30 a Solution value needs`);
  for (const f of TEXT_FIELDS) {
    if (f.field === 'solution') continue;
    const v = f.get(r);
    if (v.trim() && solutionOf(v)) out.push(`${FIELD_LABELS[f.field]} holds the Solution value ${SOLUTION_LABEL[solutionOf(v)!]}`);
  }
  if (r.newForNew.trim().length > 20) out.push(`New for new system holds ${r.newForNew.trim().length} characters, more than a yes, no or short answer`);
  if (req && req.length < 15 && r.notes.trim().length > 80) out.push(`the Final Requirement has only ${req.length} characters while Notes on the same row has ${r.notes.trim().length}`);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Flows
// ---------------------------------------------------------------------------------------------------------------------

/** True when the cell names a flow of the inventory by name or reference (case-blind, trimmed); a list must match each part. */
export function flowCellMatches(cell: string, known: ReadonlySet<string>): boolean {
  const v = cell.trim().toLowerCase();
  if (!v) return true;
  if (known.has(v)) return true;
  const parts = v.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
  return parts.length > 1 && parts.every((p) => known.has(p));
}

// ---------------------------------------------------------------------------------------------------------------------
// Near-duplicates
// ---------------------------------------------------------------------------------------------------------------------

interface Prepared { row: RegisterRow; toks: string[]; set: Set<string>; norm: string; cap: string | null }

function nearDuplicates(items: Prepared[]): Finding[] {
  const out: Finding[] = [];
  const freq = new Map<string, number>();
  for (const it of items) for (const t of it.set) freq.set(t, (freq.get(t) ?? 0) + 1);
  const index = new Map<string, number[]>();
  const sorted: string[][] = items.map((it) => [...it.set].sort((a, b) => (freq.get(a)! - freq.get(b)!) || (a < b ? -1 : 1)));
  // Every pair found, also past the cap: it is part of the limit finding's key, so a change voids an acknowledgement.
  let total = 0;
  let candCapped = false;
  const sameText = new Map<string, number[]>();

  const emit = (i: number, j: number, score: number, equal: boolean): void => {
    total++;
    if (out.length >= MAX_PAIR_FINDINGS) return;
    const a = items[i];
    const b = items[j];
    const same = !!a.cap && a.cap === b.cap;
    const where = same ? `same capability, ${a.cap}` : `across capabilities, ${a.cap ?? 'none'} and ${b.cap ?? 'none'}`;
    const [x, y] = a.row.id < b.row.id ? [a.row, b.row] : [b.row, a.row];
    const msg = equal
      ? `${x.id} and ${y.id} have the same text apart from case and spacing (${where}).`
      : `${x.id} and ${y.id} are ${Math.round(score * 100)}% alike by their words (${where}).`;
    out.push(make('near-duplicate', [x, y], msg));
  };

  // Equal after lower-casing and collapsing white space. Past the cap the remaining pairs of a group are counted, not listed.
  items.forEach((it, i) => { if (it.norm) { const a = sameText.get(it.norm) ?? []; a.push(i); sameText.set(it.norm, a); } });
  for (const list of sameText.values()) {
    const k = list.length;
    if (k < 2) continue;
    let done = 0;
    outer: for (let p = 0; p < k; p++) {
      for (let q = p + 1; q < k; q++) {
        if (out.length >= MAX_PAIR_FINDINGS) break outer;
        emit(list[p], list[q], 1, true);
        done++;
      }
    }
    total += (k * (k - 1)) / 2 - done;
  }

  // Prefix filtering: with Jaccard >= t, two sets share at least one of the first |x| - ceil(t|x|) + 1 rarest tokens.
  // Each pair is met once (a row is compared with earlier rows only); pairs with equal text were counted above.
  for (let i = 0; i < items.length; i++) {
    const toks = sorted[i];
    if (!toks.length) continue;
    const prefix = toks.length - Math.ceil(NEAR_DUPLICATE_THRESHOLD * toks.length) + 1;
    const cands = new Set<number>();
    for (let k = 0; k < prefix; k++) {
      const list = index.get(toks[k]);
      if (list) {
        for (const j of list) {
          if (cands.size >= MAX_CANDIDATES) { candCapped = true; break; }
          cands.add(j);
        }
      }
    }
    for (let k = 0; k < prefix; k++) { const l = index.get(toks[k]) ?? []; l.push(i); index.set(toks[k], l); }
    for (const j of cands) {
      if (items[i].norm === items[j].norm) continue;
      const a = items[i].set;
      const b = items[j].set;
      const small = Math.min(a.size, b.size);
      const big = Math.max(a.size, b.size);
      if (small < NEAR_DUPLICATE_THRESHOLD * big) continue;
      let inter = 0;
      const [s, l] = a.size <= b.size ? [a, b] : [b, a];
      for (const t of s) if (l.has(t)) inter++;
      if (inter * 2 < small) continue; // design: at least half of the smaller row's tokens
      const score = inter / (a.size + b.size - inter);
      if (score >= NEAR_DUPLICATE_THRESHOLD) emit(j, i, score, false);
    }
  }
  const capped = total > out.length;
  if (capped || candCapped) {
    out.push({
      key: `near-duplicate:limit:${capped ? 'findings' : 'candidates'}:${total}`, rule: 'near-duplicate', severity: 'warning', rowIds: [], dismissible: false,
      message: capped
        ? `The check found ${total.toLocaleString('en-GB')} near-duplicate pairs and lists the first ${MAX_PAIR_FINDINGS.toLocaleString('en-GB')}. Work through these, then the check runs again.`
        : `Some rows share words with very many others, so each was compared with at most ${MAX_CANDIDATES} of them. A near-duplicate among the rest may be missed.`,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Reads like another capability
// ---------------------------------------------------------------------------------------------------------------------

/** A light plural fold so "payments" meets "payment". */
const fold = (t: string): string => (t.length > 4 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t);
/** Words too short or too general to tell capabilities apart. */
const GENERIC = new Set(['management', 'manage', 'process', 'processing', 'service', 'system', 'data', 'general', 'other', 'new', 'support', 'detail']);

function readsLikeOther(items: Prepared[], caps: RegisterCapability[]): Finding[] {
  const inScopeCaps = caps.filter((c) => !c.descoped);
  // Title words per epic (a level 2 node and everything under it).
  const epicWords = new Map<string, Set<string>>();
  const titleWords = (c: RegisterCapability) => lintTokens(c.title).map(fold).filter((t) => t.length >= 4 && !GENERIC.has(t) && !/^\d+$/.test(t));
  for (const c of inScopeCaps) {
    const e = epicNumberOf(c.number);
    if (!e) continue;
    const s = epicWords.get(e) ?? new Set<string>();
    for (const t of titleWords(c)) s.add(t);
    epicWords.set(e, s);
  }
  // A word is distinctive to an epic when no other epic's titles have it.
  const owners = new Map<string, string[]>();
  for (const [e, s] of epicWords) for (const t of s) { const a = owners.get(t) ?? []; a.push(e); owners.set(t, a); }
  const distinctive = new Map<string, string>();
  for (const [t, es] of owners) if (es.length === 1) distinctive.set(t, es[0]);

  const out: Finding[] = [];
  let total = 0;
  for (const it of items) {
    const n = it.cap;
    if (!n || !capabilityByNumber(caps, n)) continue;
    const ownEpic = epicNumberOf(n);
    if (!ownEpic) continue;
    const ownWords = new Set<string>();
    for (const a of capabilityChain(n)) { const c = capabilityByNumber(caps, a); if (c) for (const t of titleWords(c)) ownWords.add(t); }
    for (const t of epicWords.get(ownEpic) ?? []) if (distinctive.get(t) === ownEpic) ownWords.add(t);
    const folded = new Set([...it.set].map(fold));
    let sharesOwn = false;
    for (const t of folded) if (ownWords.has(t)) { sharesOwn = true; break; }
    if (sharesOwn) continue;
    const hits = new Map<string, Set<string>>();
    for (const t of folded) {
      const e = distinctive.get(t);
      if (e && e !== ownEpic) { const s = hits.get(e) ?? new Set<string>(); s.add(t); hits.set(e, s); }
    }
    let best: [string, Set<string>] | undefined;
    for (const h of hits) if (h[1].size >= 2 && (!best || h[1].size > best[1].size)) best = h;
    if (!best) continue;
    total++;
    if (out.length >= MAX_PAIR_FINDINGS) continue;
    const other = capabilityByNumber(caps, best[0]);
    const own = capabilityByNumber(caps, n)!;
    out.push(make('reads-like-other-capability', [it.row],
      `${it.row.id} is under ${own.number} ${own.title} but shares none of its title words, and shares ${best[1].size} with ${best[0]}${other ? ` ${other.title}` : ''}: ${[...best[1]].sort().join(', ')}.`,
      undefined, best[0]));
  }
  if (total > out.length) {
    out.push({
      key: `reads-like-other-capability:limit:${total}`, rule: 'reads-like-other-capability', severity: 'warning', rowIds: [], dismissible: false,
      message: `The check found ${total.toLocaleString('en-GB')} rows of this kind and lists the first ${MAX_PAIR_FINDINGS.toLocaleString('en-GB')}.`,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------------------------------------------------

/** Every finding of the check, errors first, then warnings, each in rule order. Pure; rules only. */
export function lint(input: LintInput): Finding[] {
  const { capabilities: caps, flows, featureByRow } = input;
  const rows = input.rows.filter((r) => !r.excluded);
  const byRule = new Map<LintRule, Finding[]>(LINT_RULES.map((r) => [r, []]));
  const push = (f: Finding) => byRule.get(f.rule)!.push(f);
  const knownFlows = new Set<string>();
  for (const f of flows) { if (f.name.trim()) knownFlows.add(f.name.trim().toLowerCase()); if (f.ref.trim()) knownFlows.add(f.ref.trim().toLowerCase()); }

  const unknownByText = new Map<string, RegisterRow[]>();
  const spelling: RegisterRow[] = [];
  const asNumber: RegisterRow[] = [];
  const prepared: Prepared[] = [];

  for (const r of rows) {
    const n = effectiveCapability(r);
    const node = capabilityByNumber(caps, n);
    const hasOther = TEXT_FIELDS.some((f) => f.field !== 'requirement' && f.get(r).trim());
    const reqBlank = !r.requirement.trim();

    if (reqBlank && hasOther) push(make('requirement-blank', [r], `${r.id} has no text in Final Requirement (sheet ${r.sheet}, row ${r.rowNo}).`));
    if (!reqBlank && requirementStruck(r)) {
      push(make('requirement-struck', [r], `${r.id}: the Final Requirement is struck through in the register (sheet ${r.sheet}, row ${r.rowNo}). Leave it out of Jira, or remove the strike-through in the register and upload it again.`, { kind: 'exclude', count: 1 }));
    } else if (!reqBlank && requirementPartlyStruck(r)) {
      push(make('requirement-partly-struck', [r], `${r.id}: part of the Final Requirement is struck through in the register (sheet ${r.sheet}, row ${r.rowNo}). The whole text, struck words included, would reach Jira.`));
    }
    if (r.requirement.length > MAX_REQUIREMENT_CHARS) {
      push(make('requirement-too-long', [r], `${r.id} has a requirement of ${r.requirement.length.toLocaleString('en-GB')} characters, more than the ${MAX_REQUIREMENT_CHARS.toLocaleString('en-GB')} allowed. Jira and Excel stop at 32,767 characters in one field, so it cannot be written word for word.`));
    }
    if (r.cellFlags.capabilityAsNumber && n && n === r.capabilityNo) asNumber.push(r);

    const st = solutionState(r.solutionText);
    if (st === 'unknown') { const k = r.solutionText.trim(); const a = unknownByText.get(k) ?? []; a.push(r); unknownByText.set(k, a); }
    if (st === 'spelling') spelling.push(r);
    if (st === 'blank') push(make('solution-blank', [r], `${r.id} has no Solution. It stays blank: no Solution label and no sub-tasks in the Jira file.`));

    if (!n) push(make('capability-missing', [r], `${r.id} has no capability: neither Capability Blueprint nor Capability gives a number or a title on the map.`));
    else if (!node) push(make('capability-missing', [r], `${r.id} points at capability ${n}, which is not on the capability map.`));
    else if (node.level === 1) push(make('capability-top-level', [r], `${r.id} sits on ${node.number} ${node.title}, a level 1 capability, so it has no epic.`));
    else {
      // Gaps in the map: the node is there but its epic (level 2) or its level 1 capability is not.
      const epic = epicNumberOf(n)!;
      const top = parentEpicNumberOf(n)!;
      const missing = [...new Set([top, epic])].filter((x) => !capabilityByNumber(caps, x));
      if (missing.length) {
        const words = missing.map((x) => `${x} (${x === epic ? 'its epic' : 'its level 1 capability'})`).join(' and ');
        push(make('capability-gap', [r], `${r.id} is on ${n}, but ${words} ${missing.length === 1 ? 'is' : 'are'} not on the capability map, so the story has nowhere to sit in Jira.`, undefined, missing.join(',')));
      }
    }

    // Under a descoped capability and not left out (excluded rows never get here). A row moved to a capability in scope
    // is decided; one moved to a capability that a newer copy of the map strikes through needs a decision again.
    const descopedWith = descopedBy(caps, n);
    if (descopedWith) push(make('descoped-undecided', [r], `${r.id} is under ${n}, which is descoped${descopedWith !== n ? ` with ${descopedWith}` : ''}. No decision yet.`, { kind: 'decide', count: 1 }));

    const reasons = displacedReasons(r);
    if (reasons.length) push(make('displaced-text', [r], `${r.id}: ${reasons.join('; ')}.`));

    const sol = solutionOf(r.solutionText);
    if (sol === 'dev' && !featureByRow.has(r.id)) push(make('dev-without-feature', [r], `${r.id} is Dev and has no confirmed feature.`));
    if ((sol === 'config' || sol === 'business-process') && (featureByRow.has(r.id) || r.featureRaw.trim())) {
      const why = featureByRow.has(r.id) ? `is linked to feature ${featureByRow.get(r.id)}` : 'has text in the Feature column';
      push(make('feature-on-non-dev', [r], `${r.id} is ${SOLUTION_LABEL[sol]} and ${why}.`));
    }

    if (r.futureMap.trim() && !flowCellMatches(r.futureMap, knownFlows)) {
      push(make('flow-link-broken', [r], `${r.id} names the flow ${quote(r.futureMap, 40)} in Future State Process Map, which is not a name or reference in the Flow Inventory.`));
    }

    if (!r.newForNew.trim()) push(make('new-for-new-blank', [r], `${r.id} has New for new system blank.`));

    const nameCols = DATA_FIELDS.filter((f) => holdsPersonName(fieldText(r, f)));
    if (nameCols.length) push(make('person-name', [r], `${r.id}: ${nameCols.map((f) => FIELD_LABELS[f]).join(', ')} ${nameCols.length === 1 ? 'holds' : 'hold'} what reads as a person's name.`, undefined, nameCols.join(',')));

    const formulaCols = TEXT_FIELDS.filter((f) => (r.cellFlags.cells?.[f.field] ?? []).includes('formula') || FORMULA_START.test(f.get(r))).map((f) => FIELD_LABELS[f.field]);
    if (formulaCols.length) push(make('formula-text', [r], `${r.id}: ${formulaCols.join(', ')} ${formulaCols.length === 1 ? 'is a formula or starts' : 'are formulas or start'} with =, +, -, @, a tab or a carriage return.`, undefined, formulaCols.join(',')));

    if (node?.partlyStruck) push(make('capability-partly-struck', [r], `${r.id} is on ${node.number} ${node.title}, which is partly struck through on the map.`));

    if (!reqBlank) {
      const toks = lintTokens(r.requirement);
      prepared.push({ row: r, toks, set: new Set(toks), norm: r.requirement.toLowerCase().replace(/\s+/g, ' ').trim(), cap: n });
    }
  }

  for (const [text, list] of unknownByText) {
    push(make('solution-unknown', list,
      `${plural(list.length, 'row has', 'rows have')} Solution typed as ${quote(text)}. It is not Dev, Config or Business Process, and Forge never maps it.`,
      { kind: 'set-solution', fromText: list[0].solutionText, count: list.length }, text));
  }
  if (spelling.length) {
    push(make('solution-spelling', spelling, `${plural(spelling.length, 'row has', 'rows have')} a Solution that differs from Dev, Config or Business Process only in case or spacing.`,
      { kind: 'normalise', count: spelling.length }));
  }
  if (asNumber.length) {
    const ids = asNumber.map((r) => r.id);
    push(make('capability-number-as-number', asNumber,
      `${plural(asNumber.length, 'row takes its', 'rows take their')} capability from a cell typed as a number, so 1.10 and 1.1 cannot be told apart: ${ids.length > 20 ? `${ids.slice(0, 20).join(', ')} and ${ids.length - 20} more` : ids.join(', ')}.`));
  }
  for (const f of input.features ?? []) {
    const gone = !capabilityByNumber(caps, f.anchor);
    const by = gone ? undefined : descopedBy(caps, f.anchor);
    if (!gone && !by) continue;
    const linked = new Set(f.rowIds);
    const its = rows.filter((r) => linked.has(r.id));
    if (!its.length) continue;
    const why = gone ? `${f.anchor}, which is no longer on the capability map` : `${f.anchor}, which is descoped${by !== f.anchor ? ` with ${by}` : ''}`;
    push(make('feature-anchor-descoped', its, `Feature ${f.id} ${quote(f.name, 50)} is anchored on ${why}, and ${plural(its.length, 'row is', 'rows are')} still linked to it.`, undefined, `${f.id}\n${f.anchor}\n${gone ? 'gone' : by}`));
  }
  for (const f of nearDuplicates(prepared)) push(f);
  for (const f of readsLikeOther(prepared, caps)) push(f);

  const errors: Finding[] = [];
  const warnings: Finding[] = [];
  for (const rule of LINT_RULES) for (const f of byRule.get(rule)!) (f.severity === 'error' ? errors : warnings).push(f);
  return [...errors, ...warnings];
}

/** The sorted keys of the open warnings: findings that are warnings and not dismissed. What an acknowledgement covers. */
export function warningKeys(findings: Finding[], dismissedKeys: Set<string>): string[] {
  return findings.filter((f) => f.severity === 'warning' && !(f.dismissible && dismissedKeys.has(f.key))).map((f) => f.key).sort();
}

// ---------------------------------------------------------------------------------------------------------------------
// What GET /register/check answers (server/src/routes/reqcheck.ts)
// ---------------------------------------------------------------------------------------------------------------------

/** A row a finding names: where it is and the start of its requirement (at most 160 characters). */
export interface CheckRowRef { sheet: string; rowNo: number; capability: string | null; text: string }

export interface CheckReport {
  projectKey: string;
  hasRegister: boolean;
  rev: number;
  gate: Gate;
  /** Open findings: every error, and warnings that are not dismissed. Errors first. */
  open: Finding[];
  /** Dismissed findings that are still found, with the role that dismissed them, the date and the reason. */
  dismissed: (Finding & { dismissal: LintDismissal })[];
  counts: { checked: number; excluded: number; errors: number; warnings: number; dismissed: number };
  /** The rows the findings name. */
  rows: Record<string, CheckRowRef>;
  /** In-scope capabilities at level 2 or deeper that a row under a descoped capability can move to. */
  moveTargets: { number: string; title: string }[];
}

/** The answer of every write of the check: the fresh report and what changed. */
export interface CheckWriteResult { count: number; report: CheckReport }
