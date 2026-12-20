// Suggests which requirements serve an objective. Rules only, no model: the two share significant words, the suggestion
// shows those words, and it is never counted until a person confirms it. Links the source states are read in report.ts.
import type { LinkRequirement } from '../../../shared/tracelinks.ts';
import { normalise } from './find.ts';

// ---------- words ----------

const STOP = new Set(`about above after again against also another been before being below between both cannot could does doing
down during each either else ever every from have having here hers himself into itself just less like made make makes many more most much
must need needs neither only other others ought over same shall should some such than that their them then there these they this those
through under until upon used uses using very want were what when where which while will with within without would your
system solution project programme program business requirement requirements objective objectives goal goals measure target
able allow allows ensure provide provides support supports including include includes based whole happened hold hand
annual annually month months year years week weeks hour hours minute minutes days median zero percent half spent live time times date dates`.split(/\s+/));

/** Lower-case words of 4 letters or more, without the stop list. */
export function words(text: string): string[] {
  return normalise(text.replace(/['\u2019]s\b/g, '')).split(' ').filter((w) => w.length >= 4 && !/\d/.test(w) && !STOP.has(w));
}

/** A crude stem: plural s, -ing, -ed, -ion, -ment and a final e, so "reject", "rejects", "rejected" and "rejection" meet. */
export function stem(w: string): string {
  let s = w;
  if (s.length > 4 && s.endsWith('ies')) s = `${s.slice(0, -3)}y`;
  else if (s.length > 4 && /(?:ss|sh|ch|x|z)es$/.test(s)) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss') && !s.endsWith('us') && !s.endsWith('is')) s = s.slice(0, -1);
  if (s.length > 6 && s.endsWith('ing')) s = s.slice(0, -3);
  else if (s.length > 5 && s.endsWith('ed')) s = s.slice(0, -2);
  else if (s.length > 7 && s.endsWith('ement')) s = s.slice(0, -5);
  else if (s.length > 6 && /[cst]ion$/.test(s)) s = s.slice(0, -3);
  if (s.length > 4 && /([bdfgmnprt])\1$/.test(s)) s = s.slice(0, -1);
  return s.length > 4 && s.endsWith('e') ? s.slice(0, -1) : s;
}

const stems = (text: string) => { const m = new Map<string, string>(); for (const w of words(text)) if (!m.has(stem(w))) m.set(stem(w), w); return m; };

// ---------- suggestions ----------

export const MIN_SHARED = 2;
export const MIN_SHARE = 0.25;
export const MAX_PER_OBJECTIVE = 15;
/** A word in more than this share of the requirements ("file" in a file intake project) says little by itself. */
export const COMMON_SHARE = 0.12;
const COMMON_FLOOR = 3;
const COMMON_WEIGHT = 0.25;
/** This many shared words make a strong match even when only one of them is telling. */
export const STRONG_SHARED = 4;

/**
 * strong: at least two telling words are shared, or one telling word among four or more shared words, or the requirement
 * uses one telling word that its capability is also named after. A telling word is one that is not common in the project. Otherwise weak: one telling word and a few
 * common ones at most.
 */
export interface Suggestion { reqId: string; shared: string[]; score: number; strong: boolean; /** The telling word its capability is named after, when that alone makes it strong. */ subject?: string }
type Req = Pick<LinkRequirement, 'id' | 'statement' | 'capability'>;

const reqText = (r: Req) => `${r.statement} ${r.capability?.title ?? ''}`;

/**
 * Suggests a requirement in either of two cases:
 *  - at least two distinct words are shared, at least one of them not a common word of the project, and the shared
 *    words carry at least a quarter of the weight of the objective's words (with or without its measure);
 *  - the capability the requirement belongs to is named after an uncommon word of the objective itself ("Reduce manual
 *    reject handling" and the capability "File Rejection"), and the requirement uses that word or one more.
 * A word weighs more the fewer requirements use it, a common word a quarter as much, and an uncommon one twice when it
 * is in the capability's title. A word no requirement uses has no weight, since it cannot tell them apart. Strong
 * matches come first, then the closest; the report keeps the first 15 of those the source does not tie already (MAX_PER_OBJECTIVE).
 */
export function suggestLinks(objectives: { text: string; measure?: string }[], reqs: Req[]): Suggestion[][] {
  const theirs = reqs.map((r) => ({ id: r.id, said: stems(r.statement), subject: stems(r.capability?.title ?? ''), all: stems(reqText(r)) }));
  const used = new Map<string, number>();
  for (const r of theirs) for (const s of r.all.keys()) used.set(s, (used.get(s) ?? 0) + 1);
  const common = (s: string) => (used.get(s) ?? 0) > Math.max(COMMON_FLOOR, reqs.length * COMMON_SHARE);
  const weight = (s: string) => { const n = used.get(s) ?? 0; return n ? Math.log(1 + reqs.length / n) * (common(s) ? COMMON_WEIGHT : 1) : 0; };
  const sum = (list: string[]) => list.reduce((n, s) => n + weight(s), 0);
  return objectives.map((o) => {
    const core = [...stems(o.text).keys()];
    const own = [...stems(`${o.text} ${o.measure ?? ''}`).keys()];
    const out: Suggestion[] = [];
    for (const r of theirs) {
      const shared = own.filter((s) => r.all.has(s));
      if (!shared.length || shared.every(common)) continue;
      const share = (list: string[]) => { const t = sum(list); const hit = list.filter((s) => r.all.has(s)); return t && !hit.every(common) ? (sum(hit) + sum(hit.filter((s) => !common(s) && r.subject.has(s)))) / t : 0; };
      const score = Math.max(share(own), share(core));
      const byWords = shared.length >= MIN_SHARED && score >= MIN_SHARE;
      const bySubject = core.some((s) => !common(s) && r.subject.has(s) && (r.said.has(s) || shared.length >= MIN_SHARED));
      if (!byWords && !bySubject) continue;
      const telling = shared.filter((s) => !common(s));
      const byCount = telling.length >= 2 || shared.length >= STRONG_SHARED;
      const named = byCount ? undefined : telling.find((s) => r.subject.has(s) && r.said.has(s));
      const strong = byCount || !!named;
      out.push({ reqId: r.id, strong, ...(named ? { subject: r.said.get(named)! } : {}), shared: [...shared].sort((a, b) => weight(b) - weight(a)).map((s) => r.said.get(s) ?? `${r.subject.get(s)} (its capability)`), score });
    }
    return out.sort((a, b) => Number(b.strong) - Number(a.strong) || b.score - a.score || a.reqId.localeCompare(b.reqId, 'en', { numeric: true }));
  });
}
