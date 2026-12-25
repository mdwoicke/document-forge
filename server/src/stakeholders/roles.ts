// How alike two role titles are. Words only: no database, no names.

const DROP = new Set(['the', 'a', 'an', 'of', 'and', 'for', 'to']);
/** Near-synonyms: words that name the same kind of role ("Business Sponsor" and "Executive Sponsor"). */
const SAME: Record<string, string> = { executive: 'sponsor-kind', business: 'sponsor-kind', manager: 'lead-kind', lead: 'lead-kind', head: 'lead-kind', owner: 'owner-kind', officer: 'lead-kind' };
const roleWords = (r: string) => r.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w && !DROP.has(w)).map((w) => w.replace(/s$/, ''));

/** True when two role names are the same role: equal words, or every word of one is in the other (at least two words). */
export function sameRole(a: string, b: string): boolean {
  const x = roleWords(a); const y = roleWords(b);
  if (!x.length || !y.length) return false;
  const [small, big] = x.length <= y.length ? [x, y] : [y, x];
  if (small.join(' ') === big.join(' ')) return true;
  return small.length >= 2 && small.every((w) => big.includes(w));
}

/** 0..1: shared words (near-synonyms count as half a word) over all words. */
export function roleCloseness(a: string, b: string): number {
  const x = roleWords(a); const y = roleWords(b);
  if (!x.length || !y.length) return 0;
  let shared = 0;
  const used = new Set<number>();
  for (const w of x) {
    let j = y.findIndex((v, k) => !used.has(k) && v === w);
    if (j >= 0) { used.add(j); shared += 1; continue; }
    j = y.findIndex((v, k) => !used.has(k) && SAME[v] && SAME[v] === SAME[w]);
    if (j >= 0) { used.add(j); shared += 0.75; }
  }
  return shared / (x.length + y.length - shared);
}

/** Titles that name the same kind of job in different words, with the sentence that says so. */
const KINDS: [RegExp, string][] = [
  [/\b(?:sponsor|executive)\b/i, 'Both are sponsor roles.'],
  [/\b(?:project|program|programme|delivery)\s+(?:manager|director|lead)\b|\bscrum master\b/i, 'Both lead the delivery.'],
  [/\barchitect\b/i, 'Both are architect roles.'],
  [/\b(?:test|tester|testing|qa|quality assurance)\b/i, 'Both are testing roles.'],
  [/\bproduct owner\b/i, 'Both are product owner roles.'],
];

/** Why two different titles may be the same kind of role, and how close they are; undefined when they are not. */
export function sameKind(a: string, b: string): { why: string; score: number } | undefined {
  const score = roleCloseness(a, b);
  const kind = KINDS.find(([re]) => re.test(a) && re.test(b));
  if (kind) return { why: kind[1], score: Math.max(score, 0.5) };
  return score >= 0.5 ? { why: 'The role titles are close.', score } : undefined;
}
