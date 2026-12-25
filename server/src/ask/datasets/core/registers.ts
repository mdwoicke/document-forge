// Open questions, the RAID log, assumptions and the glossary.
import type { AskTone } from '../../../../../shared/ask.ts';
import type { GraphNode, QuestionData, RequirementData, RiskData, TermData } from '../../../../../shared/types.ts';
import { assumedValue, questionState, SOURCE_ANSWERER, type QuestionState } from '../../../docs/signals.ts';
import { requirementGroup } from '../../../graph/unsettled.ts';
import { homeRoles, normRole, questionRole, sameRole } from '../../../home/home.ts';
import { questionClock } from '../../../questionqueue/clock.ts';
import { roleShown } from '../../../questionqueue/queue.ts';
import { questionHistory } from '../../../questionqueue/store.ts';
import { raidParty } from '../../../waitmap/parties.ts';
import { asItem, bars, clip, day, items, plural, ring, screenRef, stats, table, tally, words } from '../../lib.ts';
import type { AskEnv, Dataset } from '../../types.ts';
import { LOOSE, bestHits, byId, dataset, findIds, guardOf, hasStatus, itemOf, limitOf, missingText, none, norm, pick, refsOf, route, rowsText, search, tallyText, type Snap } from './snap.ts';

export interface QuestionFact {
  id: string; n: GraphNode<QuestionData>; question: string; why: string; state: QuestionState; blocking: boolean; role: string; roleLabel: string;
  /** Start of the current open spell and its age in working days, as the Questions screen counts it. Absent when not recorded. */
  since?: string; days?: number; answer?: string; fromDocuments?: boolean; requirements: string[];
}
export const STATE_LABEL: Record<QuestionState, string> = { open: 'Open', assumed: 'Assumed, to confirm', answered: 'Answered' };
export const STATE_TONE: Record<QuestionState, AskTone> = { open: 'red', assumed: 'amber', answered: 'green' };
export const NO_ROLE = 'No role named';

const kept = new WeakMap<AskEnv, QuestionFact[]>();
/** Every live question, oldest first and undated last. The state, role and age come from the functions the Questions screen uses. */
export function questionFacts(s: Snap, env: AskEnv): QuestionFact[] {
  const had = kept.get(env); if (had) return had;
  const guard = guardOf(env); const history = questionHistory(env.ctx.db, s.pid); const shown = (r: string) => roleShown(r, guard);
  const names = homeRoles(s.g, []).map((r) => r.role).filter((r) => !guard.has(r));
  const label = (r: string) => (!r ? NO_ROLE : names.find((n) => normRole(n) === normRole(r)) ?? names.find((n) => sameRole(n, r)) ?? r);
  const out = s.g.kind<QuestionData>('question').map((n): QuestionFact => {
    const state = questionState(n); const role = shown(questionRole(n));
    const c = state === 'answered' ? undefined : questionClock(n, history.get(n.id) ?? [], env.now, shown).openSince;
    const value = state === 'assumed' ? assumedValue(n) : undefined;
    return {
      id: n.id, n, question: n.data.question ?? n.title, why: n.data.why ?? '', state, blocking: !!n.data.blocking, role, roleLabel: label(role),
      ...(c?.at ? { since: c.at, days: c.workingDays } : {}),
      ...(state === 'answered' ? { answer: n.data.answer, fromDocuments: n.data.answeredBy === SOURCE_ANSWERER } : value ? { answer: value } : {}),
      requirements: s.g.in(n.id, 'raises').filter((r) => r.kind === 'requirement').map((r) => r.id),
    };
  }).sort((a, b) => (a.since ?? '9999').localeCompare(b.since ?? '9999') || byId(a, b));
  kept.set(env, out);
  return out;
}
/** Roles still waited on, with the open and assumed questions each holds, most first. */
export function questionsByRole(q: QuestionFact[]): { role: string; open: QuestionFact[]; assumed: QuestionFact[]; oldest?: number }[] {
  const m = new Map<string, QuestionFact[]>();
  for (const x of q) if (x.state !== 'answered') m.set(x.roleLabel, [...(m.get(x.roleLabel) ?? []), x]);
  return [...m].map(([role, l]) => ({ role, open: l.filter((x) => x.state === 'open'), assumed: l.filter((x) => x.state === 'assumed'), oldest: l.reduce<number | undefined>((d, x) => (x.days === undefined ? d : Math.max(d ?? 0, x.days)), undefined) }))
    .sort((a, b) => b.open.length + b.assumed.length - a.open.length - a.assumed.length || a.role.localeCompare(b.role));
}

const LEVEL: Record<string, number> = { low: 1, medium: 2, high: 3 };
export const riskScore = (d: RiskData) => (LEVEL[d.probability] ?? 0) * (LEVEL[d.impact] ?? 0);
/** RAID entries, the most serious first: likelihood times impact, then impact. */
export const riskList = (s: Snap) => [...s.g.kind<RiskData>('risk')].sort((a, b) => riskScore(b.data) - riskScore(a.data) || (LEVEL[b.data.impact] ?? 0) - (LEVEL[a.data.impact] ?? 0) || byId(a, b));
export const RAID_WORD: Record<string, string> = { risk: 'Risks', assumption: 'Assumptions', issue: 'Issues', dependency: 'Dependencies' };
export const noMitigation = (n: GraphNode<RiskData>) => !n.data.mitigation?.trim();
export const riskTable = (s: Snap, list: GraphNode<RiskData>[], max: number, title?: string) => table(
  [{ key: 'id', label: 'Id', ids: true }, { key: 'title', label: 'Entry' }, { key: 'type', label: 'Type' }, { key: 'p', label: 'Likelihood' }, { key: 'i', label: 'Impact' }, { key: 'owner', label: 'Owner (role)' }, { key: 'm', label: 'What is being done' }],
  list.map((n) => ({ id: n.id, title: clip(n.title, 160), type: words(n.data.raidType), p: words(n.data.probability), i: words(n.data.impact), owner: raidParty(s.g, n).name, m: clip(n.data.mitigation, 160) || 'Nothing written' })), { max, ...(title ? { title } : {}) });

export interface AssumptionGroup { key: string; label: string; nodes: GraphNode[] }
/** Each item once, under the first heading that fits. */
export function assumptionGroups(s: Snap): AssumptionGroup[] {
  const seen = new Set<string>();
  const take = (key: string, label: string, list: GraphNode[]): AssumptionGroup => ({ key, label, nodes: list.filter((n) => !seen.has(n.id) && !!seen.add(n.id)) });
  return [
    take('requirements', 'Requirements that state an assumption', s.g.kind<RequirementData>('requirement').filter((n) => n.assumption || requirementGroup(n) === 'assumption')),
    take('questions', 'Questions accepted as an assumption', s.g.kind<QuestionData>('question').filter((n) => questionState(n) === 'assumed')),
    take('raid', 'Assumptions in the RAID log', s.g.kind<RiskData>('risk').filter((n) => n.assumption || n.data.raidType === 'assumption')),
    take('other', 'Other items with no source sentence behind them', s.g.nodes.filter((n) => n.assumption)),
  ].filter((x) => x.nodes.length);
}

export const REGISTERS: Dataset[] = [
  dataset({
    id: 'questions.list', title: 'Questions',
    describe: 'Questions raised about the requirements, oldest first: id, wording, why it matters, state, role asked, how long open, the answer or what was assumed, and the requirements behind it. Params: status = open | assumed | answered | blocking (default all); q = topic words or a role; ids = question ids (Q-007) or requirement ids to get their questions; limit (default 20, max 60).',
    available: (s) => s.g.kind('question').length > 0,
    run(s, p, env) {
      const all = questionFacts(s, env); const { found, missing } = findIds(s, p.ids);
      let list = all; let loose = false;
      if (found.length) list = list.filter((x) => found.some((n) => n.id === x.id || x.requirements.includes(n.id)));
      else if (missing.length) return none('Questions', missingText(missing));
      if (p.status) list = list.filter((x) => hasStatus(s, x.n, p.status!));
      if (p.q) {
        const role = list.filter((x) => x.roleLabel !== NO_ROLE && (sameRole(x.roleLabel, p.q!) || norm(x.roleLabel).includes(norm(p.q))));
        if (role.length) list = role; else { const b = bestHits(search(list, p.q, (x) => s.hay(x.n)), p.q); list = b.hits.map((h) => h.item); loose = b.loose; }
      }
      const max = limitOf(p, 20, 60); const n = (st: QuestionState) => all.filter((x) => x.state === st).length;
      const counts = `The project has ${plural(all.length, 'question')}: ${n('open')} open, ${n('assumed')} accepted as an assumption and still to confirm, ${n('answered')} answered. ${all.filter((x) => x.blocking && x.state !== 'answered').length} of the open and assumed ones block work.`;
      return {
        label: `Questions (${list.length} of ${all.length})`,
        text: [counts, missingText(missing), list.length ? `${plural(list.length, 'question')} matched. Ages are working days.` : 'No question matches that.', loose ? LOOSE : '',
          rowsText(list.map((x) => `${x.id} [${STATE_LABEL[x.state]}${x.blocking ? ', blocking' : ''}] ${clip(x.question, 300)} | Asked of: ${x.roleLabel}${x.since ? ` | Waiting ${plural(x.days ?? 0, 'working day')}, since ${day(x.since)}` : ''}${x.state === 'answered' ? ` | Answer${x.fromDocuments ? ' (from the source documents)' : ''}: ${clip(x.answer, 260)}` : x.state === 'assumed' ? ` | Assumed: ${x.answer ? clip(x.answer, 220) : 'no value was written down'}` : ''}${x.requirements.length ? ` | About: ${x.requirements.slice(0, 8).join(', ')}` : ''}${list.length <= 8 && x.why ? ` | Why it matters: ${clip(x.why, 240)}` : ''}`), max, 'questions')].filter(Boolean).join('\n'),
        visuals: pick({
          byState: ring('Questions by state', (['open', 'assumed', 'answered'] as const).map((k) => ({ label: STATE_LABEL[k], value: n(k), tone: STATE_TONE[k] })), { value: String(all.length), label: 'questions' }),
          numbers: stats([{ label: 'Open', value: n('open'), tone: n('open') ? 'red' : 'green' }, { label: 'Assumed, to confirm', value: n('assumed'), tone: n('assumed') ? 'amber' : 'green' }, { label: 'Answered', value: n('answered'), tone: 'green' }]),
          list: list.length > 0 && items(list.map((x) => ({ ...asItem(x.n, `${x.roleLabel}${x.since ? `, open ${plural(x.days ?? 0, 'working day')}` : ''}${x.blocking ? ', blocking' : ''}`), title: clip(x.question, 180), status: STATE_LABEL[x.state], tone: STATE_TONE[x.state] })), { max: Math.min(max, 20) }),
          answers: list.some((x) => x.state !== 'open') && table([{ key: 'id', label: 'Id', ids: true }, { key: 'q', label: 'Question' }, { key: 'state', label: 'State' }, { key: 'a', label: 'Answer or assumption' }],
            list.filter((x) => x.state !== 'open').map((x) => ({ id: x.id, q: clip(x.question, 170), state: STATE_LABEL[x.state], a: x.answer ? clip(x.answer, 260) : 'Accepted, but no value was written down' })), { max: Math.min(max, 25) }),
        }),
        refs: [...refsOf(list.map((x) => x.n)), screenRef(s.key, 'questions', 'Questions')],
      };
    },
  }),
  dataset({
    id: 'questions.byRole', title: 'Questions by role',
    describe: 'Which roles still owe an answer: open and assumed questions for each role, and the age of the oldest. Pick it for "who are the questions waiting on". Reads no params.',
    available: (s) => s.g.kind('question').length > 0,
    run(s, _p, env) {
      const rows = questionsByRole(questionFacts(s, env));
      if (!rows.length) return none('Questions by role', 'No question is open or waiting to be confirmed.');
      return {
        label: `Questions by role (${plural(rows.length, 'role')})`,
        text: [`${plural(rows.length, 'role')} with a question that is open or still to confirm. Ages are working days. An old question can mean its owner has too much to answer, or was never asked.`, ...rows.map((r) => `${r.role}: ${r.open.length} open${r.open.length ? ` (${r.open.map((x) => x.id).join(', ')})` : ''}, ${r.assumed.length} assumed${r.assumed.length ? ` (${r.assumed.map((x) => x.id).join(', ')})` : ''}${r.oldest !== undefined ? `, oldest ${plural(r.oldest, 'working day')}` : ''}`)].join('\n'),
        visuals: { byRole: { type: 'stacked', title: 'Questions waiting, by role', categories: rows.slice(0, 15).map((r) => r.role), series: [{ label: 'Open', tone: 'red', values: rows.slice(0, 15).map((r) => r.open.length) }, { label: 'Assumed, to confirm', tone: 'amber', values: rows.slice(0, 15).map((r) => r.assumed.length) }] } },
        refs: [screenRef(s.key, 'questions', 'Questions')],
      };
    },
  }),
  dataset({
    id: 'risks.list', title: 'Risks and RAID log',
    describe: 'The RAID log (risks, assumptions, issues, dependencies), most serious first by likelihood times impact, with owner role and mitigation, plus counts by likelihood and impact. Params: kind = risk | issue | assumption | dependency (default all); status = high | medium | low (impact) or no-mitigation; q = topic words; ids; limit (default 25, max 60).',
    available: (s) => s.g.kind('risk').length > 0,
    run(s, p) {
      const all = riskList(s); const { found, missing } = findIds(s, p.ids);
      const kind = norm(p.kind).replace(/ies$/, 'y').replace(/s$/, ''); const st = norm(p.status);
      let list = found.length ? all.filter((n) => found.some((f) => f.id === n.id || s.g.out(f.id, 'raises').some((x) => x.id === n.id))) : missing.length ? [] : all;
      if (kind && kind !== 'raid' && kind !== 'all') list = list.filter((n) => n.data.raidType === kind);
      if (st) list = list.filter((n) => (st === 'no-mitigation' ? noMitigation(n) : hasStatus(s, n, st)));
      let loose = false;
      if (p.q) { const b = bestHits(search(list, p.q, (n) => s.hay(n)), p.q); list = b.hits.map((h) => h.item); loose = b.loose; }
      const types = tally(all, (n) => RAID_WORD[n.data.raidType] ?? n.data.raidType); const max = limitOf(p, 25, 60); const lv = ['high', 'medium', 'low'] as const;
      return {
        label: `RAID log (${list.length} of ${all.length} entries)`,
        text: [`The RAID log has ${plural(all.length, 'entry', 'entries')}: ${tallyText(types)}. ${all.filter(noMitigation).length} have no mitigation written.`, missingText(missing), list.length ? `${plural(list.length, 'entry', 'entries')} matched, most serious first.` : 'No entry matches that.', loose ? LOOSE : '',
          rowsText(list.map((n) => `${n.id} [${n.data.raidType}, likelihood ${n.data.probability}, impact ${n.data.impact}] ${clip(n.title, 200)} | Owner: ${raidParty(s.g, n).name} | Mitigation: ${clip(n.data.mitigation, 200) || 'none written'}${list.length <= 6 ? ` | ${clip(n.data.description, 500)}` : ''}`), max, 'entries')].filter(Boolean).join('\n'),
        visuals: pick({
          byType: bars('RAID entries by type', types),
          matrix: list.length > 0 && { type: 'stacked', title: 'Impact, split by likelihood', categories: lv.map((x) => `${words(x)} impact`), series: lv.map((q) => ({ label: `${words(q)} likelihood`, tone: q === 'high' ? 'red' as const : q === 'medium' ? 'amber' as const : 'neutral' as const, values: lv.map((i) => list.filter((n) => n.data.impact === i && n.data.probability === q).length) })) },
          list: list.length > 0 && riskTable(s, list, Math.min(max, 25)),
        }),
        refs: refsOf(list),
      };
    },
  }),
  dataset({
    id: 'assumptions.all', title: 'Everything assumed',
    describe: 'Everything the project is assuming, in one list: requirements that state an assumption, questions accepted as an assumption (with the value assumed), assumptions in the RAID log, and other items with no source sentence behind them. Params: q = topic words; limit (rows per group, default 20, max 40).',
    available: (s) => assumptionGroups(s).length > 0,
    run(s, p) {
      const groups = assumptionGroups(s).map((x) => ({ ...x, nodes: p.q ? bestHits(search(x.nodes, p.q, (n) => s.hay(n)), p.q).hits.map((h) => h.item) : x.nodes })).filter((x) => x.nodes.length);
      const total = groups.reduce((t, x) => t + x.nodes.length, 0); const max = limitOf(p, 20, 40);
      if (!total) return none('Everything assumed', 'No assumption matches that.');
      const said = (n: GraphNode) => (n.kind === 'question' ? `Assumed: ${assumedValue(n as GraphNode<QuestionData>) ?? 'no value was written down'}` : '');
      return {
        label: `Everything assumed (${plural(total, 'item')})`,
        text: [`${plural(total, 'item')} rest on an assumption. A question accepted as an assumption can also have an entry in the RAID log, so the same point may appear under both.`, ...groups.map((x) => `${x.label}: ${x.nodes.length}\n${rowsText(x.nodes.map((n) => `${n.id} ${clip(n.title, 200)}${said(n) ? ` | ${clip(said(n), 200)}` : ''}`), max, 'items')}`)].join('\n'),
        visuals: {
          byGroup: bars('Where the assumptions are', groups.map((x) => ({ label: x.label, value: x.nodes.length, tone: 'amber' }))),
          ...Object.fromEntries(groups.map((x) => [x.key, items(x.nodes.map((n) => itemOf(n, clip(said(n), 140) || undefined)), { title: x.label, max: 8 })])),
        },
        refs: refsOf(groups.flatMap((x) => x.nodes)),
      };
    },
  }),
  dataset({
    id: 'glossary.terms', title: 'Glossary',
    describe: 'Glossary terms with their meaning and other names. Pick it for "what does X mean" and "what is X". Params: q = the term or words to look for (leave empty for the whole glossary); limit (default 50, max 80).',
    available: (s) => s.g.kind('term').length > 0,
    run(s, p) {
      const all = s.g.kind<TermData>('term'); let list = [...all].sort((a, b) => a.title.localeCompare(b.title)); let loose = false;
      if (p.q) { const b = bestHits(search(all, p.q, (n) => s.hay(n)), p.q); list = b.hits.map((h) => h.item); loose = b.loose; }
      const max = limitOf(p, 50, 80);
      if (!list.length) return none(`Glossary (0 of ${plural(all.length, 'term')})`, `The glossary has ${plural(all.length, 'term')}, but none matches "${clip(p.q, 80)}".`);
      return {
        label: `Glossary (${list.length} of ${plural(all.length, 'term')})`,
        text: [`${list.length} of ${plural(all.length, 'glossary term')}.`, loose ? LOOSE : '', rowsText(list.map((n) => `${n.id} ${n.title}: ${clip(n.data.definition, 260)}${n.data.aliases?.length ? ` (also called ${n.data.aliases.join(', ')})` : ''}`), max, 'terms')].filter(Boolean).join('\n'),
        visuals: { terms: table([{ key: 'id', label: 'Id', ids: true }, { key: 'term', label: 'Term' }, { key: 'def', label: 'Meaning' }, { key: 'also', label: 'Also called' }], list.map((n) => ({ id: n.id, term: n.title, def: clip(n.data.definition, 400), also: n.data.aliases?.join(', ') || null })), { max: Math.min(max, 50) }) },
        refs: [...refsOf(list), { id: 'screen:design', kind: 'screen', title: 'Design', route: route(s, 'design') }],
      };
    },
  }),
];
