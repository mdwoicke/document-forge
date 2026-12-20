// The built-in reader of the decision trail (shared/decisions.ts): matches meeting sentences to the project's open
// questions, requirements and working assumptions by shared terms, numbers and units, and the DECIDED / NOT_DECIDED
// patterns of the meeting-notes reader (docs/people.ts). Pure: no database, no model, nothing leaves the computer.
//
// Precise rather than plentiful: a sentence must itself say something was settled (or left open), must share
// specific terms with the item, and an item gets at most one proposal per reading (the best sentence).
import { DECIDED, NOT_DECIDED } from '../docs/people.ts';
import { isRole } from '../stakeholders/extract.ts';
import type { Confidence } from '../../../shared/types.ts';
import type { DecisionKind } from '../../../shared/decisions.ts';

export interface MeetingSentence {
  id: string; docId: string; docName: string; idx: number; hash: string; text: string;
  kind: string; sectionPath: string[];
  /** "[Staff: Data Lead]" or "[Speaker 2]": a placeholder, never a name. */
  speaker?: string; at?: string;
  /** True when a Decisions list of meeting notes records it (docs/people.ts readMeetingRecords). */
  listed?: boolean;
}
export interface MeetingInput { docId: string; docName: string; date?: string; sentences: MeetingSentence[] }
export interface QuestionTarget { id: string; text: string; addressedTo: string; state: 'open' | 'assumed'; assumed?: string }
export interface RequirementTarget { id: string; statement: string; actor?: string; assumption: boolean }
export interface Targets { questions: QuestionTarget[]; requirements: RequirementTarget[] }

export interface Found {
  kind: DecisionKind;
  target?: { id: string; kind: 'question' | 'requirement'; text: string };
  proposed: string;
  current?: string;
  addressedTo?: string;
  relatedId?: string;
  cites: MeetingSentence[];
  meetingDate?: string;
  confidence: Confidence;
  /** How it was found, one plain line. */
  why: string;
  score: number;
}

// ---------------------------------------------------------------- words

const STOP = new Set(('the a an and or of to in on for with is are be been being it its that this these those we you i they he she our your their them us me my ' +
  'will would should could can do does did done at by from as so if but not no yes ok okay yeah yep just think know mean like really right well also then ' +
  'than there here what which who whom how when where why all any each every one get got go going gone let lets make made sure need needs needed have has ' +
  'had was were about into out up down over after before still more most some such only other same very too much many shall must may might system ' +
  'thing things way stuff kind sort bit lot actually basically probably maybe guess say said says talk talked agree agreed decide decided confirm confirmed ' +
  'question questions answer requirement requirements item items point points meeting call today now next week team people someone something use used').split(/\s+/));

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15,
  twenty: 20, thirty: 30, forty: 40, 'forty-five': 45, fifty: 50, sixty: 60, ninety: 90, hundred: 100,
};

function stem(w: string): string {
  let s = w.replace(/['’]s$/, '');
  if (s.length > 4 && s.endsWith('ies')) s = `${s.slice(0, -3)}y`;
  else if (s.length > 4 && s.endsWith('sses')) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss')) s = s.slice(0, -1);
  if (s.length > 5 && s.endsWith('ing')) s = s.slice(0, -3);
  else if (s.length > 4 && s.endsWith('ed')) s = s.slice(0, -2);
  else if (s.length > 5 && s.endsWith('ment')) s = s.slice(0, -4);
  if (s.length > 4 && s.endsWith('e')) s = s.slice(0, -1);
  return SAME_AS[s] ?? s;
}
/** Words that mean the same thing here, after stemming. */
const SAME_AS: Record<string, string> = { receipt: 'receiv', arrival: 'receiv', arriv: 'receiv', dupe: 'duplicat', ack: 'acknowledg', acknowledgment: 'acknowledg', enrollee: 'member', subscriber: 'member' };

/** Content words, stemmed, without numbers and placeholders. */
export function terms(text: string): Set<string> {
  const t = text.replace(/\[(?:Staff: [^\]]*|Speaker \d+|[A-Z-]+-\d+)\]/g, ' ').toLowerCase();
  const out = new Set<string>();
  for (const m of t.matchAll(/[a-z][a-z'’-]*[a-z]|[a-z]/g)) {
    for (const part of m[0].split('-')) {
      if (part.length < 3 || STOP.has(part) || NUMBER_WORDS[part] !== undefined) continue;
      out.add(stem(part));
    }
  }
  return out;
}

const ID_RE = /\b(?:Q-\d{1,4}|REQ-\d{1,5}|ASM-\d{1,4})\b/g;
const idsIn = (t: string) => new Set([...t.matchAll(ID_RE)].map((m) => m[0]));

// ---------------------------------------------------------------- numbers and units

type Family = 'time' | 'pct' | 'len' | 'count' | 'size' | 'money' | 'rate';
interface Quantity { value: number; base: number; family: Family; text: string; at: number; negated: boolean }

const UNIT: [RegExp, Family, number][] = [
  [/^(?:business|working) days?$/, 'time', 1440], [/^calendar days?$/, 'time', 1440], [/^days?$/, 'time', 1440],
  [/^(?:hours?|hrs?)$/, 'time', 60], [/^(?:minutes?|mins?)$/, 'time', 1], [/^(?:seconds?|secs?)$/, 'time', 1 / 60],
  [/^weeks?$/, 'time', 10080], [/^months?$/, 'time', 43200], [/^years?$/, 'time', 525600],
  [/^(?:%|percent|per cent)$/, 'pct', 1], [/^(?:characters?|chars?|digits?|bytes?|positions?)$/, 'len', 1],
  [/^(?:transactions?|requests?|messages?|calls?|records?) (?:per|a|\/) ?(?:second|sec)$|^tps$/, 'rate', 1],
  [/^(?:transactions?|requests?|messages?|calls?|records?) (?:per|a|\/) ?(?:minute|min)$/, 'rate', 1 / 60],
  [/^(?:transactions?|requests?|messages?|calls?|records?) (?:per|a|\/) ?(?:hour|hr)$/, 'rate', 1 / 3600],
  [/^(?:records?|rows?|files?|attempts?|retries|times|members?|errors?)$/, 'count', 1], [/^(?:kb)$/, 'size', 1], [/^(?:mb)$/, 'size', 1024], [/^(?:gb)$/, 'size', 1048576],
];
const QTY = /(\$\s?)?\b(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty-five|forty|fifty|sixty|ninety|hundred)\s*((?:transactions?|requests?|messages?|calls?|records?)\s+(?:per|a|\/)\s*(?:seconds?|secs?|minutes?|mins?|hours?|hrs?)\b|tps\b|%|percent\b|per cent\b|(?:business|working|calendar) days?\b|days?\b|hours?\b|hrs?\b|minutes?\b|mins?\b|seconds?\b|secs?\b|weeks?\b|months?\b|years?\b|characters?\b|chars?\b|digits?\b|bytes?\b|positions?\b|records?\b|rows?\b|files?\b|attempts?\b|retries\b|times\b|members?\b|errors?\b|kb\b|mb\b|gb\b)/gi;
const NEGATOR = /\b(?:not|instead of|rather than|from|was|were|used to be|currently|today it'?s|today is|(?<!(?:more|less|fewer|greater|longer|shorter|later|earlier|no) )than)\s*(?:the\s+)?(?:\$\s?)?$/i;

export function quantities(text: string): Quantity[] {
  const out: Quantity[] = [];
  for (const m of text.matchAll(QTY)) {
    const raw = m[2].toLowerCase().replace(/,/g, '');
    const value = NUMBER_WORDS[raw] ?? Number(raw);
    if (!Number.isFinite(value)) continue;
    const unit = m[3].toLowerCase().replace(/\s+/g, ' ').replace(/ ?\/ ?/, ' / ').replace(/(second|minute|hour)s$/, '$1').replace(/ \/ /, ' per ');
    const u = UNIT.find(([re]) => re.test(unit));
    if (!u) continue;
    const before = text.slice(Math.max(0, m.index! - 24), m.index!);
    out.push({ value, base: value * u[2], family: u[1], text: m[0].trim(), at: m.index!, negated: NEGATOR.test(before) });
  }
  // a bare amount the speaker says it is not ("40 transactions per second, not 35") takes the unit of the amount before it
  for (const m of text.matchAll(/\b(?:not|instead of|rather than)\s+(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\b(?!\s*(?:%|\.\d|[a-z]))/gi)) {
    const at = m.index! + m[0].length - m[1].length;
    const prev = out.filter((q) => q.at < at && !q.negated).pop();
    if (!prev || out.some((q) => q.at === at)) continue;
    const value = Number(m[1].replace(/,/g, ''));
    out.push({ value, base: prev.base * (value / prev.value), family: prev.family, text: m[1], at, negated: true });
  }
  return out.sort((a, b) => a.at - b.at);
}

// ---------------------------------------------------------------- what a sentence says

/** Spoken ways of settling something, beside the DECIDED pattern of the notes reader. */
const DECIDE_TALK = /\b(?:we(?:'ve| have)? agreed|we agree|let'?s go with|we(?:'ll| will)? go with|going with|the answer is|final answer|that'?s settled|settled|signed? off|sign-off on|it(?:'s| is) going to be|we(?:'ll| will) (?:use|keep|set|make|send|reject|accept|hold|treat|count|measure|start)|decision is|we decided|confirmed?|approved?|that'?s the rule|so that'?s)\b/i;
/** Spoken ways of leaving something open, beside NOT_DECIDED. */
const OPEN_TALK = /\b(?:not sure|don'?t know|no idea|need to (?:check|confirm|find out|ask|verify)|have to (?:check|confirm|ask)|check with|take (?:it|that|this) offline|park (?:it|that|this)|come back (?:to|on)|still open|leave (?:it|that|this) open|tbd|to be decided|haven'?t decided|no decision|can'?t (?:decide|agree)|undecided|open question|pending|waiting (?:on|for)|unclear|not agreed|not settled|no answer yet|nobody knows|don'?t have an answer)\b/i;
const CHAT = /^(?:hi|hello|hey|thanks|thank you|good (?:morning|afternoon)|can (?:you|everyone) (?:hear|see)|you'?re on mute|let me share|sorry|bye|see you|great,? thanks|cheers)\b/i;

export const settles = (s: string) => (DECIDED.test(s) || DECIDE_TALK.test(s)) && !leavesOpen(s) && !/\?\s*$/.test(s);
export const leavesOpen = (s: string) => NOT_DECIDED.test(s) || OPEN_TALK.test(s);

/** The sentence as an answer: filler words at the start removed, first letter capitalised. */
export function asAnswer(s: string): string {
  let t = s.trim();
  for (let i = 0; i < 4; i++) t = t.replace(/^(?:so|okay|ok|right|yes|yeah|yep|well|alright|great|good|fine|then|and|but)\b[,.]?\s+/i, '');
  t = t.replace(/\s+/g, ' ');
  return t ? t[0].toUpperCase() + t.slice(1) : t;
}

const shorten = (t: string, max: number) => (t.length <= max ? t : `${t.slice(0, max - 1).replace(/\s+\S*$/, '')}…`);

// ---------------------------------------------------------------- matching

interface Doc { id: string; terms: Set<string>; weight: number }
function idfOf(docs: Set<string>[]): Map<string, number> {
  const df = new Map<string, number>();
  for (const d of docs) for (const t of d) df.set(t, (df.get(t) ?? 0) + 1);
  const n = Math.max(1, docs.length);
  return new Map([...df].map(([t, c]) => [t, Math.log(1 + n / c)]));
}
interface Match { shared: string[]; coverage: number; score: number; strong: number }
function match(sentence: Set<string>, target: Doc, idf: Map<string, number>): Match {
  const shared = [...sentence].filter((t) => target.terms.has(t));
  const w = (t: string) => idf.get(t) ?? 0.5;
  const got = shared.reduce((a, t) => a + w(t), 0);
  const median = [...target.terms].map(w).sort((a, b) => a - b)[Math.floor(target.terms.size / 2)] ?? 0;
  return { shared, coverage: target.weight ? got / target.weight : 0, score: got, strong: shared.filter((t) => w(t) >= median).length };
}

/** Shared stems shown as the words they came from ("acknowledg" as "acknowledgement"), the first few only. */
function wordsOf(stems: string[], ...texts: string[]): string {
  const words = texts.join(' ').toLowerCase().match(/[a-z][a-z'’-]*[a-z]/g) ?? [];
  return stems.slice(0, 4).map((st) => words.flatMap((w) => w.split('-')).find((w) => terms(w).has(st)) ?? st).join(', ');
}
const roleOfSpeaker = (s?: string) => (s && /^\[Staff: (.+)\]$/.exec(s)?.[1]) || undefined;
const longDate = (iso?: string) => {
  if (!iso) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  const names = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return m ? `${+m[3]} ${names[+m[2] - 1]} ${m[1]}` : iso;
};

/**
 * Read the meetings against the targets. Returns at most one finding per item and kind (the best sentence), plus
 * new questions for points left open that no question covers.
 */
export function readMeetings(meetings: MeetingInput[], targets: Targets): Found[] {
  const qDocs: Doc[] = targets.questions.map((q) => ({ id: q.id, terms: terms(`${q.text} ${q.assumed ?? ''}`), weight: 0 }));
  const rDocs: Doc[] = targets.requirements.map((r) => ({ id: r.id, terms: terms(r.statement), weight: 0 }));
  const idf = idfOf([...qDocs, ...rDocs].map((d) => d.terms));
  for (const d of [...qDocs, ...rDocs]) d.weight = [...d.terms].reduce((a, t) => a + (idf.get(t) ?? 0.5), 0);
  const qById = new Map(targets.questions.map((q) => [q.id, q]));
  const rById = new Map(targets.requirements.map((r) => [r.id, r]));

  const best = new Map<string, Found>();
  const keep = (key: string, f: Found) => {
    const had = best.get(key);
    // the higher score wins; on a near tie the later sentence (the meeting's last word on it)
    if (!had || f.score > had.score * 1.05 || (f.score >= had.score * 0.95 && f.cites[f.cites.length - 1].idx > had.cites[had.cites.length - 1].idx)) best.set(key, f);
  };
  const reopened = new Set<string>();

  for (const m of meetings) {
    const sents = m.sentences.filter((s) => s.kind !== 'heading' && s.kind !== 'table-row').sort((a, b) => a.idx - b.idx);
    const when = longDate(m.date);
    sents.forEach((s, i) => {
      const words = s.text.split(/\s+/).length;
      if (words < 5 || CHAT.test(s.text)) return;
      const st = terms(s.text);
      const ids = idsIn(s.text);
      const decided = s.listed || settles(s.text);
      const open = !s.listed && leavesOpen(s.text);
      if (!decided && !open) return;
      // the sentence before, by another speaker, often asks what this one answers: cited with it when it is on topic
      const prev = sents[i - 1] && sents[i - 1].idx >= s.idx - 3 ? sents[i - 1] : undefined;
      const prevTerms = prev ? terms(prev.text) : new Set<string>();
      const withPrev = (t: Doc) => (prev && prev.speaker !== s.speaker && match(prevTerms, t, idf).strong >= 1 ? [prev, s] : [s]);
      const heard = (t: Doc) => {
        const own = match(st, t, idf);
        const ctx = prev ? match(new Set([...st, ...prevTerms]), t, idf) : own;
        return { own, ctx };
      };

      // what the sentence is most about: a question, or a requirement no question covers
      let bestReqScore = 0;
      let bestReq: { r: RequirementTarget; m: Match } | undefined;
      for (const rd of rDocs) {
        const mm = match(st, rd, idf);
        if (mm.score > bestReqScore) bestReqScore = mm.score;
        if (mm.strong >= 2 && mm.coverage >= 0.2 && (!bestReq || mm.score > bestReq.m.score)) bestReq = { r: rById.get(rd.id)!, m: mm };
      }
      const onTopicQs = qDocs.map((qd) => ({ qd, q: qById.get(qd.id)!, ...heard(qd) }))
        .filter(({ q, own, ctx }) => ids.has(q.id) || (own.strong >= 2 && own.coverage >= 0.3) || (own.strong >= 1 && own.shared.length >= 2 && ctx.coverage >= 0.45));
      const topQ = onTopicQs.slice().sort((a, b) => b.own.score - a.own.score)[0];
      const aboutQuestion = !!topQ && (ids.has(topQ.q.id) || topQ.own.score >= bestReqScore * 0.8);

      // ---- questions: answered, confirmed, or left open
      if (open && aboutQuestion) reopened.add(`${topQ!.q.id}|${m.docId}|${s.idx}`);
      for (const { qd, q, own, ctx } of decided ? onTopicQs.filter((x) => x === topQ || ids.has(x.q.id)) : []) {
        const named = ids.has(q.id);
        const conf: Confidence = named || own.coverage >= 0.5 ? 'high' : own.coverage >= 0.35 || ctx.coverage >= 0.45 ? 'medium' : 'low';
        const how = named ? `The sentence names ${q.id} and says it was settled.` : `Settled wording, and ${own.shared.length} of the question's terms (${wordsOf(own.shared, q.text)}).`;
        if (q.state === 'assumed') {
          keep(`confirm-assumption|${q.id}`, {
            kind: 'confirm-assumption', target: { id: q.id, kind: 'question', text: q.text },
            proposed: asAnswer(s.text), current: q.assumed, cites: withPrev(qd), meetingDate: m.date, confidence: conf,
            why: `${how} ${q.id} was accepted as an assumption.`, score: own.score + (named ? 5 : 0),
          });
        } else {
          keep(`answer-question|${q.id}`, {
            kind: 'answer-question', target: { id: q.id, kind: 'question', text: q.text },
            proposed: asAnswer(s.text), cites: withPrev(qd), meetingDate: m.date, confidence: conf, why: how, score: own.score + (named ? 5 : 0),
          });
        }
      }

      // ---- requirements: a value changed (same kind of quantity, a different amount)
      const said = quantities(s.text).filter((x) => !x.negated);
      if (decided && said.length) {
        for (const rd of rDocs) {
          const r = rById.get(rd.id)!;
          const named = ids.has(r.id);
          const { own } = heard(rd);
          if (!named && !(own.strong >= 2 && own.coverage >= 0.25)) continue;
          const now = quantities(r.statement);
          const old = quantities(s.text).filter((x) => x.negated);
          for (const nq of said) {
            const same = now.filter((x) => x.family === nq.family);
            if (!same.length || same.some((x) => x.base === nq.base)) continue;
            // which amount in the requirement it replaces: the one the speaker said it is not, else the only one
            const from = same.find((x) => old.some((o) => o.base === x.base)) ?? (same.length === 1 ? same[0] : undefined);
            if (!from) continue;
            const statement = r.statement.slice(0, from.at) + nq.text + r.statement.slice(from.at + from.text.length);
            const conf: Confidence = named || old.some((o) => o.base === from.base) ? 'high' : own.coverage >= 0.4 ? 'medium' : 'low';
            keep(`edit-requirement|${r.id}`, {
              kind: 'edit-requirement', target: { id: r.id, kind: 'requirement', text: r.statement }, proposed: statement, current: r.statement,
              cites: withPrev(rd), meetingDate: m.date, confidence: conf,
              why: `Settled wording with ${nq.text} where ${r.id} says ${from.text}${old.length ? ` (the speaker said it is not ${old.map((o) => o.text).join(' or ')})` : ''}; ${own.shared.length} shared terms.`,
              score: own.score + (named ? 5 : 0) + (old.length ? 2 : 0),
            });
            break;
          }
        }
      }

      // ---- a point left open that no question covers yet: a new question
      if (open && !aboutQuestion && !ids.size) {
        // the requirement it is about: its own words, then with the sentence before when that is the same speaker going on,
        // and an amount the requirement states counts for more than a shared word
        const amounts = quantities(s.text);
        const ctxTerms = prev && prev.speaker === s.speaker ? new Set([...st, ...prevTerms]) : st;
        for (const rd of rDocs) {
          const r = rById.get(rd.id)!;
          const mm = match(ctxTerms, rd, idf);
          const sameAmount = amounts.some((a) => quantities(r.statement).some((x) => x.family === a.family && x.base === a.base));
          const score = mm.score + (sameAmount ? 2 : 0);
          if ((mm.strong >= 2 && mm.coverage >= 0.2) || (sameAmount && mm.strong >= 1)) {
            if (!bestReq || score > bestReq.m.score) bestReq = { r, m: { ...mm, score } };
          }
        }
        if (bestReq) {
          const actor = bestReq.r.actor && isRole(bestReq.r.actor) ? bestReq.r.actor : undefined;
          const role = roleOfSpeaker(s.speaker) ?? actor ?? 'Business owner';
          const text = asAnswer(s.text).replace(/[.!]+$/, '');
          keep(`new-question|${m.docId}|${s.idx}`, {
            kind: 'new-question', proposed: `Left open in the meeting${when ? ` on ${when}` : ''}: ${text}. What is the decision?`,
            addressedTo: role, relatedId: bestReq.r.id, cites: [s], meetingDate: m.date,
            confidence: bestReq.m.coverage >= 0.35 ? 'medium' : 'low',
            why: `The sentence says the point is still open, and no question covers it; it is about ${bestReq.r.id} (${wordsOf(bestReq.m.shared, bestReq.r.statement)}).`,
            score: bestReq.m.score,
          });
        }
      }
    });
  }

  // an answer is not proposed when the same meeting reopened the question after it
  return [...best.values()].filter((f) => {
    if (f.kind !== 'answer-question' || !f.target) return true;
    const last = f.cites[f.cites.length - 1];
    return ![...reopened].some((k) => { const [id, doc, idx] = k.split('|'); return id === f.target!.id && doc === last.docId && Number(idx) > last.idx; });
  }).map((f) => ({ ...f, proposed: shorten(f.proposed, 1500) }));
}

/** "Answer Q-08: 30 minutes, measured from receipt." */
export function summaryOf(f: Pick<Found, 'kind' | 'target' | 'proposed' | 'addressedTo'>): string {
  const p = shorten(f.proposed.replace(/\s+/g, ' '), 140);
  switch (f.kind) {
    case 'answer-question': return `Answer ${f.target!.id}: ${p}`;
    case 'edit-requirement': return `Change the wording of ${f.target!.id}`;
    case 'confirm-assumption': return `Confirm the assumption on ${f.target!.id}: ${p}`;
    case 'new-question': return `Ask the ${!f.addressedTo || f.addressedTo === 'Business owner' ? 'business owner' : f.addressedTo} a new question`;
  }
}
