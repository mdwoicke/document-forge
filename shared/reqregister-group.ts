// The feature register's rules (design 5.1 and 5.2): which register rows may be in a feature, which capability a
// feature may be anchored at, and the proposed groupings of Dev rows. Pure TypeScript with no imports from node or the
// browser, so the server and the web app run the same rules. Rules only: no model reads a register row.
//
// A proposal is never a feature. It is not stored and it is not counted anywhere (Check, Jira file, forms): a person
// confirms it, and only then does a feature exist.
import {
  capabilityByNumber, capabilityChain, capabilityLevel, compareCapability, descopedBy, effectiveCapability, epicNumberOf,
  isUnder, solutionOf, type CapabilityLookup, type FeatureProposal, type ProposalRule, type RegisterCapability, type RegisterFeature,
  type RegisterFlow, type RegisterRow,
} from './reqregister.ts';

/** The row fields the rules read. */
export type GroupRow = Pick<RegisterRow, 'id' | 'capabilityNo' | 'capabilityOverride' | 'solutionText' | 'excluded' | 'featureRaw' | 'techItem' | 'futureMap' | 'requirement'>;
export type FeatureByRow = ReadonlyMap<string, string> | Readonly<Record<string, string>>;

export interface ProposeInput {
  rows: readonly GroupRow[];
  capabilities: CapabilityLookup;
  flows: readonly RegisterFlow[];
  featureByRow: FeatureByRow;
}

/** Two rows are "alike" for the similar wording sub-groups when at least half their words are the same. */
export const SIMILAR_AT = 0.5;
/** Similar wording is looked for inside a rule 4 group of more than this many rows. */
export const SUBGROUP_OVER = 8;
/** At most this many similar wording sub-groups are offered per capability, so one big node cannot flood the screen. */
export const MAX_SUBGROUPS_PER_NODE = 20;
/** Rows of a proposal or a feature show this many characters of their requirement. */
export const ROW_TEXT_CHARS = 160;
export const MAX_FEATURE_NAME = 200;
export const MAX_OWNER = 120;
export const MAX_WAVE = 999;

export const RULE_LABEL: Record<ProposalRule, string> = {
  'feature-column': 'Same Feature column text',
  'tech-item': 'Same technical inventory item',
  flow: 'Same flow',
  capability: 'Same capability',
  'similar-wording': 'Similar wording',
};

const featureOf = (m: FeatureByRow, id: string): string | undefined =>
  (m instanceof Map ? m.get(id) : (m as Readonly<Record<string, string>>)[id]);

// ---------------------------------------------------------------------------------------------------------------------
// Words (the same token Jaccard and stop list as server/src/pipeline/common.ts, copied so the web can run it)
// ---------------------------------------------------------------------------------------------------------------------

const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'and', 'or', 'in', 'on', 'for', 'be', 'is', 'are', 'by', 'with', 'at', 'as', 'that', 'this', 'it']);

export function wordTokens(text: string): string[] {
  return String(text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((t) => t && !STOP.has(t));
}

/** Token Jaccard similarity, 0 to 1. Two texts with no words are identical. */
export function wordSimilarity(a: string, b: string): number {
  return jaccard(new Set(wordTokens(a)), new Set(wordTokens(b)));
}

function jaccard(ta: ReadonlySet<string>, tb: ReadonlySet<string>): number {
  if (!ta.size && !tb.size) return 1;
  const [small, big] = ta.size <= tb.size ? [ta, tb] : [tb, ta];
  // the share can never reach the threshold when one set is much smaller than the other
  if (small.size / big.size < SIMILAR_AT) return small.size / big.size;
  let inter = 0;
  for (const t of small) if (big.has(t)) inter++;
  return inter / (ta.size + tb.size - inter);
}

/** Trimmed, inner white space collapsed, no case: how Feature column text, items and flows are compared. */
export function sameText(s: string | null | undefined): string {
  return String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** A short stable hash (53 bits, base 36). Not for security: it names a proposal. */
export function shortHash(s: string): string {
  let h1 = 0xdeadbeef ^ s.length;
  let h2 = 0x41c6ce57 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** The key of a proposal: its rule, anchor and rows. Any change to one of them makes a new key. */
export function proposalKey(rule: ProposalRule, anchor: string, rowIds: readonly string[]): string {
  return `${rule}-${shortHash(`${rule}|${anchor}|${rowIds.join(',')}`)}`;
}

/** The first characters of a requirement, cut at ROW_TEXT_CHARS. */
export function rowText(requirement: string): { text: string; more: boolean } {
  const s = String(requirement ?? '');
  return s.length > ROW_TEXT_CHARS ? { text: s.slice(0, ROW_TEXT_CHARS), more: true } : { text: s, more: false };
}

// ---------------------------------------------------------------------------------------------------------------------
// Which rows may be in a feature, and where a feature may be anchored (design 5.1)
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Why a row cannot be linked to a feature, as one plain sentence, or undefined when it can. `self` is the feature the
 * row may already be in (adding a row to the feature it is in is not a problem).
 */
export function rowProblem(row: GroupRow, caps: CapabilityLookup, featureByRow: FeatureByRow, self?: string): string | undefined {
  if (row.excluded) return `${row.id} is left out of Jira, so it cannot be in a feature.`;
  if (solutionOf(row.solutionText) !== 'dev') {
    const t = String(row.solutionText ?? '').trim();
    return `${row.id} is not a Dev row (its Solution is ${t ? `"${t.length > 40 ? `${t.slice(0, 40)}...` : t}"` : 'blank'}). Only Dev rows go in a feature.`;
  }
  const n = effectiveCapability(row);
  if (!n) return `${row.id} has no capability, so it cannot be in a feature. Give it a capability on the Rows tab first.`;
  if (!capabilityByNumber(caps, n)) return `${row.id} is on capability ${n}, which is not on the capability map.`;
  const by = descopedBy(caps, n);
  if (by) return `${row.id} is under ${by}, which is descoped, so it cannot be in a feature.`;
  if (capabilityLevel(n) < 2) return `${row.id} sits on ${n}, a level 1 capability. A feature is anchored at level 2 or deeper, so move the row first.`;
  const f = featureOf(featureByRow, row.id);
  if (f && f !== self) return `${row.id} is already in feature ${f}. A row is in one feature at most: remove it there first.`;
  return undefined;
}

/** True when the row is a Dev row in scope with no feature: the rows proposals are made of. */
export function isGroupable(row: GroupRow, caps: CapabilityLookup, featureByRow: FeatureByRow): boolean {
  return !rowProblem(row, caps, featureByRow);
}

/**
 * The deepest capability at or above every given number that is on the map, in scope and at level 2 or deeper, or
 * undefined when there is none (rows in two epics, or a common ancestor at level 1).
 */
export function deepestCommonCapability(caps: CapabilityLookup, numbers: readonly (string | null | undefined)[]): string | undefined {
  const list = numbers.filter((n): n is string => !!n);
  if (!list.length || list.length !== numbers.length) return undefined;
  let common = capabilityChain(list[0]);
  for (const n of list.slice(1)) {
    const c = capabilityChain(n);
    let i = 0;
    while (i < common.length && i < c.length && common[i] === c[i]) i++;
    common = common.slice(0, i);
  }
  for (let i = common.length - 1; i >= 1; i--) {
    const n = common[i];
    if (capabilityByNumber(caps, n) && !descopedBy(caps, n)) return n;
  }
  return undefined;
}

/**
 * Why `anchor` cannot anchor a feature holding rows on these capabilities, as one plain sentence, or undefined when it
 * can: an in-scope capability at level 2 or deeper, at or above every row's capability.
 */
export function anchorProblem(caps: CapabilityLookup, anchor: string, rows: readonly Pick<GroupRow, 'id' | 'capabilityNo' | 'capabilityOverride'>[]): string | undefined {
  if (!capabilityByNumber(caps, anchor)) return `${anchor} is not on the capability map, so it cannot anchor a feature.`;
  const by = descopedBy(caps, anchor);
  if (by) return `${anchor} is ${by === anchor ? '' : `under ${by}, which is `}descoped, so it cannot anchor a feature.`;
  if (capabilityLevel(anchor) < 2) return `${anchor} is a level 1 capability. A feature is anchored at level 2 or deeper.`;
  for (const r of rows) {
    const n = effectiveCapability(r);
    if (!n || !isUnder(n, anchor)) return `${r.id} sits ${n ? `under ${n}` : 'on no capability'}, which is not at or under ${anchor}. A feature's rows all sit at or under its anchor.`;
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------------------------------
// Proposals (design 5.2)
// ---------------------------------------------------------------------------------------------------------------------

const titleOf = (caps: CapabilityLookup, n: string): string => capabilityByNumber(caps, n)?.title ?? '';
const named = (caps: CapabilityLookup, n: string): string => { const t = titleOf(caps, n); return t ? `${n} ${t}` : n; };
const listIds = (ids: readonly string[]): string => (ids.length <= 1 ? ids.join('') : `${ids.slice(0, -1).join(', ')} and ${ids[ids.length - 1]}`);

/**
 * Proposed groupings of the Dev rows in scope that have no feature. In this order, each row taken by the first rule
 * that groups it with at least one other row: 1 the same Feature column text in one epic, 2 the same technical
 * inventory item in one epic, 3 the same flow in one epic, 4 the same capability node (a group of one is offered).
 * Inside a rule 4 group of more than 8 rows, each row with the later rows at least half alike to it is offered as a
 * similar wording sub-group (sub-groups overlap each other and their rule 4 group; confirming one makes the others go).
 *
 * Order: rule 1 to 4, inside a rule by anchor then sheet order; each sub-group straight after its rule 4 group.
 */
export function proposeFeatures(input: ProposeInput): FeatureProposal[] {
  const { capabilities: caps, featureByRow } = input;
  const free = input.rows.filter((r) => isGroupable(r, caps, featureByRow));
  const order = new Map(free.map((r, i) => [r.id, i]));
  const capOf = (r: GroupRow) => effectiveCapability(r)!;
  const epicOf = (r: GroupRow) => epicNumberOf(capOf(r))!;
  const taken = new Set<string>();
  const out: FeatureProposal[] = [];

  const flowByText = new Map<string, RegisterFlow>();
  for (const f of input.flows) {
    if (f.ref.trim()) flowByText.set(sameText(f.ref), f);
    if (f.name.trim() && !flowByText.has(sameText(f.name))) flowByText.set(sameText(f.name), f);
  }

  const make = (rule: ProposalRule, rows: GroupRow[], reason: (anchor: string) => string, name: string): FeatureProposal | undefined => {
    const ids = rows.map((r) => r.id);
    const anchor = deepestCommonCapability(caps, rows.map(capOf));
    if (!anchor) return undefined;
    return { key: proposalKey(rule, anchor, ids), rule, reason: reason(anchor), anchor, suggestedName: name || titleOf(caps, anchor) || anchor, rowIds: ids };
  };

  // rules 1 to 3: a non-blank key inside one epic; groups of two or more
  const byKey = (rule: ProposalRule, keyOf: (r: GroupRow) => string | undefined, describe: (rows: GroupRow[], epic: string) => { reason: string; name: string }) => {
    const groups = new Map<string, GroupRow[]>();
    for (const r of free) {
      if (taken.has(r.id)) continue;
      const k = keyOf(r);
      if (!k) continue;
      const g = `${epicOf(r)}\u0000${k}`;
      const a = groups.get(g) ?? [];
      a.push(r);
      groups.set(g, a);
    }
    const made: FeatureProposal[] = [];
    for (const rows of groups.values()) {
      if (rows.length < 2) continue;
      const d = describe(rows, epicOf(rows[0]));
      const p = make(rule, rows, () => d.reason, d.name);
      if (!p) continue;
      for (const r of rows) taken.add(r.id);
      made.push(p);
    }
    out.push(...sortProposals(made, order));
  };

  byKey('feature-column', (r) => sameText(r.featureRaw) || undefined, (rows, epic) => {
    const t = rows[0].featureRaw.trim();
    return { reason: `These Dev rows have the same text in the register's Feature column, "${t}", and sit in the same epic, ${named(caps, epic)}.`, name: t };
  });
  byKey('tech-item', (r) => sameText(r.techItem) || undefined, (rows, epic) => {
    const t = rows[0].techItem.trim();
    return { reason: `These Dev rows name the same technical inventory item, "${t}", and sit in the same epic, ${named(caps, epic)}.`, name: t };
  });
  byKey('flow', (r) => {
    const t = sameText(r.futureMap);
    if (!t) return undefined;
    const f = flowByText.get(t);
    return f ? `flow:${f.ord}` : `text:${t}`;
  }, (rows, epic) => {
    const t = rows[0].futureMap.trim();
    const f = flowByText.get(sameText(t));
    const what = f ? (f.ref && f.name ? `${f.name} (${f.ref})` : f.name || f.ref) : `"${t}" (not in the Flow Inventory)`;
    return { reason: `These Dev rows point to the same flow, ${what}, and sit in the same epic, ${named(caps, epic)}.`, name: f?.name || t };
  });

  // rule 4: the same capability node, whatever is left
  const byNode = new Map<string, GroupRow[]>();
  for (const r of free) {
    if (taken.has(r.id)) continue;
    const a = byNode.get(capOf(r)) ?? [];
    a.push(r);
    byNode.set(capOf(r), a);
  }
  const nodes = [...byNode.entries()].sort((a, b) => compareCapability(a[0], b[0]) || order.get(a[1][0].id)! - order.get(b[1][0].id)!);
  for (const [n, rows] of nodes) {
    const subs = rows.length > SUBGROUP_OVER ? similarGroups(rows) : { groups: [], more: false };
    const reason = rows.length === 1
      ? `This is the only Dev row on ${named(caps, n)} that no other rule grouped. A feature may hold one row.`
      : `These ${rows.length} Dev rows sit on the same capability, ${named(caps, n)}, and no earlier rule (Feature column, inventory item, flow) grouped them.${rows.length > SUBGROUP_OVER
        ? subs.groups.length
          ? ` Rows inside it with similar wording are offered as smaller groupings below${subs.more ? ` (the first ${MAX_SUBGROUPS_PER_NODE})` : ''}.`
          : ' No two of them are worded alike, so no smaller grouping is offered.'
        : ''}`;
    const p = make('capability', rows, () => reason, titleOf(caps, n));
    if (!p) continue;
    out.push(p);
    for (const g of subs.groups) {
      const [seed, ...like] = g;
      const sp = make('similar-wording', g,
        () => `Inside the ${rows.length} rows on ${named(caps, n)}, ${seed.id} reads like ${listIds(like.map((r) => r.id))}: at least half their words are the same.`,
        titleOf(caps, n));
      if (sp) out.push(sp);
    }
  }
  return out;
}

function sortProposals(list: FeatureProposal[], order: ReadonlyMap<string, number>): FeatureProposal[] {
  return list.sort((a, b) => compareCapability(a.anchor, b.anchor) || order.get(a.rowIds[0])! - order.get(b.rowIds[0])!);
}

/**
 * Each row with the later rows at least SIMILAR_AT alike to it, in sheet order, leaving out groups of one and groups
 * inside an earlier group. Stops at MAX_SUBGROUPS_PER_NODE (`more` says so).
 */
function similarGroups(rows: GroupRow[]): { groups: GroupRow[][]; more: boolean } {
  const toks = rows.map((r) => new Set(wordTokens(r.requirement)));
  const groups: GroupRow[][] = [];
  const sets: Set<string>[] = [];
  for (let i = 0; i < rows.length; i++) {
    const g = [rows[i]];
    for (let j = i + 1; j < rows.length; j++) if (jaccard(toks[i], toks[j]) >= SIMILAR_AT) g.push(rows[j]);
    if (g.length < 2) continue;
    if (sets.some((s) => g.every((r) => s.has(r.id)))) continue;
    if (groups.length === MAX_SUBGROUPS_PER_NODE) return { groups, more: true };
    groups.push(g);
    sets.push(new Set(g.map((r) => r.id)));
  }
  return { groups, more: false };
}

/** The capabilities a set of proposals and features refer to, by number, for titles on screen. */
export function capabilityTitles(caps: readonly RegisterCapability[], numbers: Iterable<string>): Record<string, string> {
  const want = new Set(numbers);
  const out: Record<string, string> = {};
  for (const c of caps) if (want.has(c.number)) out[c.number] = c.title;
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// What GET /register/features serves (server/src/routes/reqfeatures.ts)
// ---------------------------------------------------------------------------------------------------------------------

/** A row as the Features tab shows it: never the whole requirement, only its first ROW_TEXT_CHARS characters. */
export interface FeatureRowInfo {
  id: string;
  sheet: string;
  rowNo: number;
  ord: number;
  capability: string | null;
  text: string;
  /** True when the requirement is longer than `text`. */
  more: boolean;
  featureId: string | null;
  /** For a row in a feature: why it would not be allowed in one now (no longer Dev, descoped ...), else null. */
  problem: string | null;
}

export interface FeatureCounts {
  /** Live rows, not left out of Jira, whose Solution is Dev (whatever their capability). */
  dev: number;
  /** Of those, rows linked to a feature. */
  inFeature: number;
  /** dev less inFeature. */
  notInFeature: number;
  /** Of the rows not in a feature, those that cannot be grouped yet (no capability in scope, or a level 1 one). */
  notGroupable: number;
  /** Confirmed features. */
  features: number;
  /** Rows of a feature whose Solution is no longer Dev or whose capability is no longer in scope. */
  linkedWithProblem: number;
}

export interface FeaturesPage {
  features: RegisterFeature[];
  /** Suggestions only: never stored and never counted as features. */
  proposals: FeatureProposal[];
  /** Every row a feature or a proposal holds, plus every Dev row that could be added to a feature, by id. */
  rows: Record<string, FeatureRowInfo>;
  /** Capability titles by number for the anchors and rows shown. */
  titles: Record<string, string>;
  counts: FeatureCounts;
  rev: number;
}

/** The answer of every feature write. */
export interface FeatureWriteResult {
  /** The feature made or changed, when there is one. */
  feature: RegisterFeature | null;
  /** What happened, in one sentence for the screen. */
  message: string;
  rev: number;
  /** confirm-all only. */
  confirmed?: string[];
  skipped?: number;
}

export const FEATURE_LEDE = 'A feature groups Dev requirements for sign-off and the developer handshake. It is linked to stories; it is not a level above them.';
export const SIGNOFF_NOTE = 'Sign-off happens on the form. Document Forge only records the state a person sets.';
export const OWNER_LABEL = "Owner (a role or team, not a person's name)";
