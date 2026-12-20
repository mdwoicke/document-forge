// Drafted technical-specification text checked against the project data at render time. Stored section text is
// never changed: where a drafted sentence is contradicted by the data (a requirement, a recorded value, an answered
// question, or a later statement that the prior design is replaced), the rendered document shows the correct
// statement in its place, with its sources, and the replacement is logged once for the change-notes appendix.
import type { GraphNode, DataElementData, QuestionData, SectionData, DocBlock } from '../../../../shared/types.ts';
import type { Graph } from '../graph.ts';
import { listText, plural, sentence } from '../builder.ts';
import { questionState } from '../signals.ts';
import { personalData, securityRequirements } from '../facts.ts';

export interface Replacement { where: string; said: string; now: string; refs: string[] }

export interface Reconciler {
  /** The text to show and its sources; changed when a drafted sentence was replaced or confirmed. */
  fix(text: string, refs: string[], where: string, heading?: string, cell?: boolean): { text: string; refs: string[]; changed: boolean };
  replacements: Replacement[];
}

export const CARRIED = /\s*\(\s*carried from the prior[- ]generation specification;?\s*confirm\s*\)/i;
const ASKS = /\b(confirm|does not say|does not state|not (?:yet )?(?:defined|known|stated|specified)|undefined|unclear)\b/i;
const NO_SECURITY = /\b(?:holds?|contains?|has|have|states?|gives?|there (?:are|is))\s+no\s+(?:security|privacy)(?:\s+or\s+(?:security|privacy))?\s+requirements?\b|\bno (?:security|privacy)(?: or (?:security|privacy))? requirements? (?:are|is|were|was) (?:stated|given|recorded|defined)/i;
const NO_PERSONAL = /\b(?:holds?|contains?|carries|has)\s+no\s+personal(?:\s+or\s+health)?\s+data\b|\bno personal data\b/i;
const VALUES_UNDEFINED = /\b(?:allowed |valid |permitted )?(?:code )?values? (?:are|is) not (?:yet )?(?:defined|given|stated|specified|listed)\b|\b(?:allowed |valid )?codes? (?:are|is) not (?:yet )?(?:defined|given|stated|specified|listed)\b/i;

/** Topics a drafted sentence and a question can share. */
const TOPICS: [string, RegExp][] = [
  ['naming', /\b(file[- ]?names?|(?:are|is) named|naming|name pattern|extension)\b/i],
  ['encryption', /\b(pgp|encrypt\w*|decrypt\w*|key pair)\b/i],
  ['authentication', /\b(authenticat\w*|credentials?|mutual tls|mtls|oauth)\b/i],
];
const topicsOf = (s: string) => new Set(TOPICS.filter(([, re]) => re.test(s)).map(([k]) => k));

/** Distinctive tokens: acronyms and coded names (PGP, ELIG_, MMDDYYYY, ELGIN010). */
const tokensOf = (s: string) => [...new Set((s.match(/\b[A-Z][A-Z0-9_]{2,}\b|\b\w+_\w*/g) ?? []).map((t) => t.toUpperCase()))];
const PRIOR = /\b(prior|legacy|previous|old|existing|coexist\w*|transition|history|known issues?|until a group moves|today)\b/i;
const STOP = new Set(['the', 'and', 'for', 'with', 'each', 'when', 'from', 'that', 'this', 'are', 'its', 'into', 'than', 'more', 'only', 'file', 'files']);
const content = (s: string) => [...new Set(s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w.length > 2 && !STOP.has(w)))];

/** Content words two texts share. */
function overlap(a: string, b: string): number {
  const w = new Set(content(b));
  return content(a.replace(/-/g, ' ')).filter((x) => w.has(x)).length;
}
const sentences = (t: string) => t.split(/(?<=[.!?])\s+(?=[A-Z(])/);
const short = (t: string, max = 140) => (t.length > max ? `${t.slice(0, max - 3).replace(/\s+\S*$/, '')}...` : t);
const firstSentence = (t: string) => sentences(t.trim())[0] ?? t;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface Replaces { tokens: string[]; text: string; refs: string[]; where: string }

export function reconciler(g: Graph, sections: GraphNode<SectionData>[]): Reconciler {
  const replacements: Replacement[] = [];
  const shownHere = new Set<string>();
  const answered = g.kind<QuestionData>('question').filter((q) => questionState(q) === 'answered' && (q.data?.answer ?? '').trim());
  const sec = securityRequirements(g);
  const des = g.kind<DataElementData>('data-element').filter((d) => d.data?.allowedValues?.length);

  // statements in the drafted text (not carried assumptions) that the prior design is replaced
  const replaces: Replaces[] = [];
  // names the new design itself uses (systems, interface ends): never a replaced technology
  const current = new Set([
    ...g.kind<{ system?: string }>('component').map((c) => c.data?.system ?? ''),
    ...g.kind<{ source?: string; target?: string }>('interface').flatMap((i) => [i.data?.source ?? '', i.data?.target ?? '', i.title]),
  ].flatMap(tokensOf));
  sections.forEach((s, idx) => {
    for (const blk of s.data.body ?? []) for (const { text, refs } of textsOf(blk)) {
      if (CARRIED.test(text)) continue;
      for (const st of sentences(text)) {
        const m = /\breplaces?\s+(?:the\s+)?(?:prior|previous|existing|legacy|current)?\s*([^.;]+)/i.exec(st);
        // only a replaced technology (encryption, naming, authentication), named by a token the new design does not use
        if (!m || !topicsOf(m[1]).size) continue;
        const tokens = tokensOf(m[1]).filter((t) => !current.has(t) && !new RegExp(`\\b${esc(t)}\\b`, 'i').test(st.slice(0, m.index)));
        if (tokens.length) replaces.push({ tokens, text: st.trim(), refs, where: `section ${idx + 1}` });
      }
    }
  });

  /** An answered question on the same topic as a carried or asking sentence. */
  const answerFor = (st: string) => {
    const t = topicsOf(st);
    if (!t.size) return undefined;
    return answered.find((q) => [...topicsOf(q.data?.question ?? q.title)].some((x) => t.has(x)));
  };
  /** True when the answer restates the sentence rather than contradicting it. */
  const agrees = (st: string, answer: string) => {
    const toks = tokensOf(st.replace(CARRIED, ''));
    if (toks.length) return toks.every((x) => new RegExp(`\\b${esc(x)}`, 'i').test(answer));
    const w = content(st.replace(CARRIED, ''));
    const a = new Set(content(answer));
    return w.length > 0 && w.filter((x) => a.has(x)).length / w.length >= 0.5;
  };

  function fix(text: string, refs: string[], where: string, heading = '', cell = false): { text: string; refs: string[]; changed: boolean } {
    let changed = false;
    // text about the prior generation or the transition describes the old design: only data facts are checked there
    const openList = /\bopen\b|to confirm|unresolved|outstanding/i.test(heading); // items under such a heading are requests
    const aboutPrior = PRIOR.test(heading) || /\b(legacy route|prior route|prior generation|previous design|until a group moves|before cutover)\b/i.test(text);
    const usedQ = new Set<string>();
    const settled = new Set<string>(); // topics already settled in this text: later requests to confirm them are dropped
    const outRefs = [...refs];
    const out: string[] = [];
    const log = (said: string, now: string, r: string[]) => {
      changed = true;
      for (const x of r) if (!outRefs.includes(x)) outRefs.push(x);
      if (!replacements.some((x) => x.where === where && x.said === short(said))) replacements.push({ where, said: short(said), now, refs: r });
    };
    for (const st of sentences(text)) {
      const carried = CARRIED.test(st) || /\bcarried (?:over |forward )?(?:pending|until|subject to) confirmation\b/i.test(st);
      const asks = ASKS.test(st) || openList;
      // a claim that the source has no security requirements, no personal data, or undefined code values
      if (NO_SECURITY.test(st) && sec.length) {
        const now = `The requirements set ${plural(sec.length, 'security requirement')}: ${listText(sec.slice(0, 8).map((r) => `${r.id} (${sentence(r.data?.statement ?? r.title).replace(/\.$/, '')})`))}${sec.length > 8 ? ' and others' : ''}.`;
        out.push(now); log(st, `the security requirements ${sec.slice(0, 8).map((r) => r.id).join(', ')}`, sec.map((r) => r.id)); continue;
      }
      if (NO_PERSONAL.test(st)) {
        const pd = personalData(g);
        if (pd.length) {
          out.push(`The data carries personal data in ${plural(pd.length, 'element')}: ${listText(pd.slice(0, 10).map((x) => `${x.d.data?.name ?? x.d.title} (${x.d.id})`))}${pd.length > 10 ? ' and others' : ''}.`);
          log(st, 'the personal data elements recorded in the design', pd.map((x) => x.d.id)); continue;
        }
      }
      if (VALUES_UNDEFINED.test(st)) {
        const named = des.filter((d) => refs.includes(d.id) || new RegExp(`\\b${esc(d.data?.name ?? d.title)}\\b`).test(text));
        if (named.length) {
          out.push(`Allowed values: ${named.map((d) => `${d.data?.name ?? d.title} ${d.data!.allowedValues!.join(', ')}`).join('; ')}.`);
          log(st, `the allowed values recorded for ${named.map((d) => d.id).join(', ')}`, named.map((d) => d.id)); continue;
        }
      }
      // an open item that the requirements already settle (for example the authentication method)
      if (asks && /\bauthenticat\w*/i.test(st)) {
        const auth = sec.filter((r) => /authenticat|mutual tls|mtls|oauth|credential|key-based/i.test(r.data?.statement ?? ''));
        if (auth.length) {
          const settled = `Authentication is set by ${listText(auth.map((r) => `${r.id} (${sentence(r.data?.statement ?? r.title).replace(/\.$/, '')})`))}.`;
          let rest = st.replace(/,?\s*(?:and\s+)?the\s+authentication(?:\s+method)?(?=[,.;]|\s+and\b)/i, '').replace(/:\s*,/, ':');
          if (rest === st) {
            // "How the feed authenticates, and how credentials are stored": keep the parts that are still open
            const parts = st.split(/,?\s+and\s+(?=how|who|where|when|which|whether)/i).filter((x) => !/authenticat/i.test(x));
            rest = parts.length ? `Still open: ${parts.join('; ').replace(/^./, (c) => c.toLowerCase())}` : '';
          }
          out.push(rest && /\S/.test(rest.replace(/^Still open:\s*/, '')) ? `${settled} ${sentence(rest)}` : settled);
          log(st, `authentication as set by ${auth.map((r) => r.id).join(' and ')}`, auth.map((r) => r.id)); continue;
        }
      }
      // a carried assumption, or a request to confirm, that an answered question settles
      if ((carried || asks) && !aboutPrior) {
        const topics = topicsOf(st);
        if (asks && !carried && topics.size && [...topics].every((t) => settled.has(t))) { changed = true; continue; }
        const q = answerFor(st);
        // a request about who owns or decides something is not settled by an answer about how it works
        const related = q && !(!carried && /\bwho\b|how often|by when/i.test(st)) && (carried || overlap(st, `${q.data?.question ?? ''} ${q.data?.answer ?? ''}`) >= 2);
        if (q && related) {
          topicsOf(q.data?.question ?? '').forEach((t) => { if (topics.has(t)) settled.add(t); });
          const answer = (q.data!.answer ?? '').trim();
          if (carried && agrees(st, answer)) {
            out.push(`${st.replace(CARRIED, '').trim().replace(/\.?$/, '.')} Confirmed by the answer to ${q.id}.`.replace(/\.\./g, '.'));
            log(st, `kept and confirmed by the answer to ${q.id}`, [q.id]); continue;
          }
          // the answer is shown once in a subsection; later sentences it settles there are left out
          const k = `${where}|${q.id}`;
          // a table cell says only that the answer replaces it; the answer itself reads as prose elsewhere
          if (cell) out.push(`No longer applies: superseded by the answer to ${q.id}.`);
          else if (!usedQ.has(q.id) && !shownHere.has(k)) out.push(`Settled by the answer to ${q.id}: ${sentence(answer)}`);
          usedQ.add(q.id); shownHere.add(k);
          log(st, `the answer to ${q.id}`, [q.id]); continue;
        }
        // a carried prior-generation detail that the drafted text elsewhere says is replaced
        const lead = carried ? st : firstSentence(st);
        const rep = replaces.find((x) => x.tokens.some((t) => new RegExp(`\\b${esc(t)}\\b`, 'i').test(lead)) && x.text !== st.trim());
        if (rep && (carried || /\bconfirm\b/i.test(st))) {
          out.push(cell ? `Not carried over: replaced as described in ${rep.where}.` : `Not carried over: ${sentence(rep.text.replace(/^This\s+/i, 'The new design '))} (${rep.where}).`.replace(/\.\s*\(/, ' ('));
          log(st, `${rep.where}, which says the prior ${rep.tokens.join(' and ')} design is replaced`, rep.refs); continue;
        }
      }
      out.push(st);
    }
    return { text: out.join(' '), refs: outRefs, changed };
  }
  return { fix, replacements };
}

/** The texts a block holds, with their sources. */
export function textsOf(blk: DocBlock): { text: string; refs: string[] }[] {
  if (blk.t === 'p' || blk.t === 'callout') return [{ text: blk.text, refs: blk.refs ?? [] }];
  if (blk.t === 'list') return blk.items.map((i) => ({ text: i.text, refs: i.refs ?? [] }));
  if (blk.t === 'table') return blk.rows.flatMap((r) => r.cells.map((c) => ({ text: c, refs: r.refs ?? [] })));
  return [];
}

