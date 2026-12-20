// Non-functional requirements grouped by quality category (security first), each with its target or measure, how it
// is verified and its verifying tests. Won't-have scope statements are not quality requirements and are left out;
// conflicting targets are flagged.
import type { GraphNode, RequirementData, TestData, QuestionData } from '../../../../shared/types.ts';
import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import { plural, listText, cap } from '../builder.ts';
import { purpose, moscow, testsOf } from './common.ts';
import { unresolvedRequirements, questionState } from '../signals.ts';
import { NEXT_STEP, plainWords, questionCallouts, unsettledFor, roleOrUnassigned, questionStatus } from './plain.ts';
import { securityKind, securityRequirements } from '../facts.ts';

export interface NfrCategory { key: string; title: string; test: RegExp }

/** Checked in order: the first category whose pattern matches the statement wins. Security is tested before performance. */
export const NFR_CATEGORIES: NfrCategory[] = [
  { key: 'security', title: 'Security and Privacy', test: /\b(m?tls|oauth|certificates?|encrypt\w*|aes-?\d*|sftp|pgp|key-based|authenti\w*|authori[sz]\w*|roles?|access|audit\w*|manual action|passwords?|credentials\b|firewall|security|privacy|personal data|member data|pii|mask\w*|data cent(?:re|er)|tenancy)\b/i },
  { key: 'retention', title: 'Data Retention and Disposal', test: /\b(retain\w*|retention|destroy\w*|destruction|purg\w*|archiv\w*|delete\w*)\b/i },
  { key: 'availability', title: 'Availability and Recovery', test: /\b(availab\w*|uptime|recover\w*|restart\w*|backup|failover|resilien\w*|retr(?:y|ies)|point of failure)\b/i },
  { key: 'outcome', title: 'Business Outcome Measures', test: /\b(reduce|increase|improve)\b|\b100%|\bzero\b/i },
  { key: 'performance', title: 'Performance, Volume and Timeliness', test: /\b(reports?|deadline|on time|timel\w*|daily|nightly|weekly|quarterly|by the \d+\w*|by \d{1,2} \w+ \d{4}|calendar days?|within \d|within one|within (?:a|an) |throughput|per hour|an hour|minutes?|seconds?|hours?|business days?|latency|response time|no more than [\d,]+|[\d,]+ (?:detail )?records|volume)\b/i },
  { key: 'usability', title: 'Usability', test: /\b(user[- ]friendly|easy to use|usab\w*|accessib\w*|intuitive)\b/i },
  { key: 'maintainability', title: 'Maintainability and Configuration', test: /\b(maintain\w*|configur\w*|without a code release|code change)\b/i },
  { key: 'operating', title: 'Operating Constraints', test: /\b(shall not run|must not run|cycle|window|system of record|retired|decommission\w*)\b/i },
];

const OTHER_PARTY_WORK = /\b(?:must|shall|will) (?:build|install|provide|issue|confirm|supply|approve|deliver|sign)\b/i;
const OUR_SYSTEM = /^\s*(?:the )?(?:system|solution|intake|service|project|application)\b/i;

/** The category a requirement falls in, or 'dependency' for work another party must do, or 'other'. */
export function nfrCategory(r: GraphNode<RequirementData>): string {
  const s = r.data?.statement ?? r.title;
  const sec = securityKind(r); // shared with the security assessment and the technical specification
  if (sec) return sec;
  if (otherPartyWork(r)) return 'dependency';
  if (/\b(user[- ]friendly|easy to use|usab\w*|intuitive)\b/i.test(s)) return 'usability'; // ease of use is never a performance target
  if (/\breports?\b/i.test(s)) return 'performance'; // reports are about timeliness and content, whatever else they mention
  return NFR_CATEGORIES.filter((c) => c.key !== 'security' && c.key !== 'retention').find((c) => c.test.test(s))?.key ?? 'other';
}

/** Work another party must do (build, supply, issue, approve): tracked as a dependency, not tested as behaviour. */
export function otherPartyWork(r: GraphNode<RequirementData>): boolean {
  const s = r.data?.statement ?? r.title;
  return r.data?.type === 'constraint' && OTHER_PARTY_WORK.test(s) && !OUR_SYSTEM.test(s);
}

const NUM = String.raw`(?:\d[\d,.]*|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|thirty|sixty)`;
const MONTH = String.raw`(?:January|February|March|April|May|June|July|August|September|October|November|December)`;
const LEAD = String.raw`(?:(?:within|in|after|for|every|at least|up to|no more than|no later than|more than|fewer than|at most|under|less than|by|before|on|until|at)\s+)?`;
/** Measurable phrases only: percentages, durations, dates, deadlines, clock times and limits. Protocol names are not targets. */
const MEASURE = new RegExp([
  String.raw`\bbetween\s+\d{2}:\d{2}\s+and\s+\d{2}:\d{2}(?:\s+[A-Z][a-z]+\s+Time)?`,
  String.raw`\b(?:until|by|before|after|from)(?:\s+at\s+least)?\s+(?:${MONTH}\s+)?(?:19|20)\d{2}\b`,
  String.raw`(?<![\w.])\d[\d,.]*\s?%(?:,?\s+measured\s+\w+)?`,
  String.raw`\b${LEAD}\d{1,2}\s+${MONTH}\s+\d{4}\b`,
  String.raw`\b${LEAD}the\s+\d+(?:st|nd|rd|th)\s+(?:calendar\s+|business\s+|working\s+)?day(?:\s+(?:after|of|before)\s+(?:the\s+)?[a-z]+(?:\s+end)?)?`,
  String.raw`\b${LEAD}${NUM}\s?(?:minutes?|hours?|seconds?|business days?|calendar days?|working days?|days?|weeks?|months?|years?|MB|GB|KB|bytes|decimal places)\b`,
  String.raw`\b${LEAD}${NUM}(?:\s+[a-z-]+){0,3}\s+(?:records|events|files|transactions|requests|calls|users)(?:\s+(?:an|per|a)\s+(?:hour|minute|second|day|month))?\b`,
  String.raw`\b${LEAD}\d{2}:\d{2}(?:\s+[A-Z][a-z]+\s+Time)?`,
  String.raw`\bno high findings\b`, String.raw`\bzero\b`,
].join('|'), 'gi');
const FREQUENCY = /\b(daily|nightly|weekly|monthly|quarterly|annually|each (?:day|night|week|month|quarter|year)|every (?:day|night|week|month|quarter|year))\b/i;

/** The measurable parts of a statement ("99.5%; 05:00; 22:00; monthly"), or undefined when it has none. */
export function targetOf(statement: string): string | undefined {
  // a baseline ("from 31 hours to under 8 hours") is not a target: keep only what the requirement asks for
  const all = [...statement.matchAll(new RegExp(MEASURE.source, MEASURE.flags.includes('g') ? MEASURE.flags : `${MEASURE.flags}g`))];
  const kept = all.filter((m, k) => !(k < all.length - 1 && /\b(?:from|currently|today|down from|instead of)\s+$/i.test(statement.slice(0, m.index))));
  const found = [...new Set(kept.map((m) => m[0].trim()))];
  if (found.length) return found.join('; ');
  return FREQUENCY.exec(statement)?.[1];
}

const VAGUE = /\b(accurate|user[- ]friendly|easy to use|timely|appropriate|without delay|quickly|fast|efficient\w*|always current|robust|intuitive|as soon as possible|in a timely manner)\b/i;
/** Categories whose requirements need a number to be testable; the rest are pass-or-fail statements of behaviour. */
const NEEDS_NUMBER = new Set(['performance', 'outcome', 'usability']);

/** The target cell of a requirement: its measurable parts, "pass or fail", or a gap a role must close. */
export function targetCell(r: GraphNode<RequirementData>, category: string): { text?: string; gap?: string } {
  const s = r.data?.statement ?? r.title;
  const vague = VAGUE.exec(s)?.[1];
  const t = targetOf(s);
  if (vague) return { gap: `"${vague}" is not measurable as written` };
  if (t) return { text: t };
  if (NEEDS_NUMBER.has(category) || category === 'other') return { gap: 'no measurable target is stated' };
  return { text: 'Pass or fail: the behaviour as stated' };
}

const LAYER: Record<string, string> = { file: 'file-level', api: 'interface', ui: 'screen', manual: 'manual', data: 'data' };

function howVerified(tests: GraphNode<TestData>[]): string {
  const kinds = [...new Set(tests.map((t) => `${t.data?.type === 'non-functional' ? 'non-functional' : t.data?.type ?? 'functional'} ${LAYER[t.data?.layer ?? ''] ?? ''} test`.replace(/\s+/g, ' ')))];
  return `${plural(tests.length, 'test')}: ${listText(kinds)}`;
}

export function render(b: DocBuilder, g: Graph): void {
  const reqsAll = g.kind<RequirementData>('requirement');
  const base = reqsAll.filter((r) => r.data?.type === 'non-functional' || r.data?.type === 'constraint');
  const wont = base.filter((r) => r.data?.priority === 'wont');
  const unresolved = unresolvedRequirements(g);
  // every security requirement (shared with the security assessment), and the other side of any conflict a quality
  // requirement is in, so both targets of a conflict are shown
  const chosen = new Map<string, GraphNode<RequirementData>>();
  for (const r of [...base.filter((x) => x.data?.priority !== 'wont'), ...securityRequirements(g)]) chosen.set(r.id, r);
  const coreIds = new Set(chosen.keys());
  for (const r of [...chosen.values()]) for (const c of unresolved.get(r.id)?.conflicts ?? []) {
    const o = g.get<RequirementData>(c.other);
    if (o && o.kind === 'requirement' && o.data?.priority !== 'wont') chosen.set(o.id, o);
  }
  const nfrs = [...chosen.values()].sort((a, c) => a.id.localeCompare(c.id, 'en', { numeric: true }));
  purpose(b, `This document lists the quality requirements of ${g.project.name}: how secure, how fast, how available and how long-lived the solution and its data must be, the target or measure each sets and how each will be verified.`);

  if (!nfrs.length) {
    b.h('nfrs', 1, 'Non-Functional Requirements');
    b.missing('nfrs', 'No non-functional requirements have been identified yet.', NEXT_STEP.requirement);
    return;
  }

  const ids = new Set(nfrs.map((r) => r.id));
  const conflictPairs = new Map<string, { a: string; b: string; note?: string; question?: string }>();
  for (const r of nfrs) for (const c of unresolved.get(r.id)?.conflicts ?? []) {
    const [x, y] = [r.id, c.other].sort((p, q) => p.localeCompare(q, 'en', { numeric: true }));
    if (!conflictPairs.has(`${x}|${y}`)) conflictPairs.set(`${x}|${y}`, { a: x, b: y, note: c.note, question: c.question });
  }
  const partners = (id: string) => [...conflictPairs.values()].filter((p) => p.a === id || p.b === id);
  const roleFor = (r: GraphNode<RequirementData>) => {
    const asked = unsettledFor(g, [r.id]);
    const role = roleOrUnassigned(asked[0]?.data?.addressedTo);
    return role === 'Unassigned role' ? 'the Product Owner' : role;
  };

  b.h('summary', 1, 'Summary');
  const untested = nfrs.filter((r) => !testsOf(g, r.id).length && nfrCategory(r) !== 'dependency' && !otherPartyWork(r));
  const noTarget = nfrs.filter((r) => !!targetCell(r, nfrCategory(r)).gap);
  b.p('summary', `There are ${plural(nfrs.length, 'quality requirement')}. ${nfrs.length - untested.length} of them ${nfrs.length - untested.length === 1 ? 'is' : 'are'} verified by a test or tracked as a dependency, ${noTarget.length} ${noTarget.length === 1 ? 'has' : 'have'} no measurable target yet${conflictPairs.size ? ` and ${plural(conflictPairs.size, 'pair')} of targets conflict` : ''}. The Security and Privacy group lists the same requirements as the Security and Privacy Assessment.${wont.length ? ` ${plural(wont.length, "won't-have scope statement")} (${wont.map((r) => r.id).join(', ')}) ${wont.length === 1 ? 'is' : 'are'} not quality requirements and ${wont.length === 1 ? 'is' : 'are'} left out of this document.` : ''}`, { refs: nfrs.map((r) => r.id), assumption: false });

  const byCat = new Map<string, GraphNode<RequirementData>[]>();
  for (const r of nfrs) { const c = nfrCategory(r); (byCat.get(c) ?? byCat.set(c, []).get(c)!).push(r); }
  const groups = [...NFR_CATEGORIES.map((c) => ({ key: c.key, title: c.title })), { key: 'other', title: 'Other Quality Requirements' }, { key: 'dependency', title: 'Constraints and Dependencies' }];
  b.table('categories', ['Category', 'Requirements'], groups.filter((c) => byCat.get(c.key)?.length).map((c) => ({ cells: [c.title, byCat.get(c.key)!.map((r) => r.id).join(', ')] })));

  const recovery = reqsAll.some((r) => /\b(RTO|RPO|recovery (?:time|point)|restor\w* (?:within|in)|data loss)\b/i.test(r.data?.statement ?? ''));
  const architect = g.kind<QuestionData>('question').map((q) => q.data?.addressedTo ?? '').find((x) => /architect/i.test(x)) || 'the Product Owner';
  const shownPairs = new Set<string>();
  for (const grp of groups) {
    const reqs = byCat.get(grp.key) ?? [];
    if (!reqs.length && !(grp.key === 'availability' && !recovery)) continue;
    b.h(grp.key, 1, grp.title);
    if (grp.key === 'dependency') b.p(`${grp.key}-note`, 'These are commitments other parties must meet for the solution to work. They are tracked as dependencies in the plan rather than tested as system behaviour.', { refs: reqs.map((r) => r.id), assumption: false });
    if (reqs.length) b.table(grp.key, ['ID', 'Requirement', 'Priority', 'Target or measure', 'How verified', 'Verified by'], reqs.map((r) => {
      const tests = testsOf(g, r.id);
      const tc = targetCell(r, grp.key);
      const dep = grp.key === 'dependency' || otherPartyWork(r);
      const open = unsettledFor(g, [r.id]).map((q) => q.id);
      const notes = [
        partners(r.id).length ? `Conflicts with ${partners(r.id).map((p) => (p.a === r.id ? p.b : p.a)).join(', ')}.` : '',
        open.length ? `Open question ${open.join(', ')}.` : '',
        !coreIds.has(r.id) ? 'Shown here because it sets a target that conflicts with a quality requirement.' : '',
      ].filter(Boolean).join(' ');
      return {
        cells: [r.id, `${plainWords(r.data?.statement ?? r.title)}${notes ? ` ${notes}` : ''}`, moscow(r.data?.priority),
          tc.text ?? `${cap(tc.gap!)}: to be confirmed by ${roleFor(r)}`,
          dep ? 'Tracked as a dependency' : tests.length ? howVerified(tests as GraphNode<TestData>[]) : 'No test yet: to be added by the Test Lead',
          dep ? 'Not applicable' : tests.length ? tests.map((t) => t.id).join(', ') : 'None'],
        nodes: [r], refs: dep ? [] : tests.map((t) => t.id),
      };
    }));
    for (const p of [...conflictPairs.values()].filter((x) => !shownPairs.has(`${x.a}|${x.b}`) && reqs.some((r) => r.id === x.a || r.id === x.b))) {
      shownPairs.add(`${p.a}|${p.b}`);
      const q = p.question ? g.get<QuestionData>(p.question) : undefined;
      const ta = targetOf(g.get<RequirementData>(p.a)?.data?.statement ?? '') ?? 'no stated target';
      const tb = targetOf(g.get<RequirementData>(p.b)?.data?.statement ?? '') ?? 'no stated target';
      const status = q ? ` ${q.id} (to ${roleOrUnassigned(q.data?.addressedTo)}) is ${questionState(q) === 'assumed' ? `only assumed: ${questionStatus(q, g).text.replace(/^Assumed: /, '')}` : 'open'}.` : ' No question settles it yet.';
      b.callout(`conflict:${p.a}:${p.b}`, 'question', `Conflicting targets: ${p.a} (${ta}) and ${p.b} (${tb}). ${plainWords(p.note ?? '')}${status} Agree one target before build.`.replace(/\s+/g, ' ').replace(/\.\./g, '.'), [p.a, p.b, ...(q ? [q.id] : [])]);
    }
    if (grp.key === 'availability' && !recovery) b.callout('recovery-gap', 'question', `No recovery targets are stated: neither a recovery time objective (RTO, how quickly the service must be restored after a failure) nor a recovery point objective (RPO, how much data may be lost). To be confirmed by ${architect}.`);
  }

  if (untested.length || noTarget.length) {
    b.h('gaps', 1, 'Verification Gaps');
    if (noTarget.length) b.callout('no-target', 'question', `Targets to be confirmed: ${noTarget.map((r) => `${r.id} (${targetCell(r, nfrCategory(r)).gap}; by ${roleFor(r)})`).join('; ')}.`, noTarget.map((r) => r.id));
    if (untested.length) b.callout('untested', 'question', `No test verifies ${listText(untested.map((r) => r.id))} yet. The Test Lead should add ${untested.length === 1 ? 'one' : 'them'} before the test plan is approved.`, untested.map((r) => r.id));
  }
  const qs = unsettledFor(g, [...ids]);
  if (qs.length) {
    b.h('questions', 1, 'Open Questions on Quality Requirements');
    questionCallouts(b, 'questions', g, qs);
  }
}
