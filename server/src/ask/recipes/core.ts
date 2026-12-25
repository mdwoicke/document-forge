// The ready-made questions of the core areas: overview, sources, requirements, trace, questions, risks, design, backlog,
// tests and activity. No model takes part: every number is counted by the same functions the screens use.
import type { ComponentData, DefectData, InterfaceData, MappingData, RequirementData, RiskData, TestData } from '../../../../shared/types.ts';
import { activity, activityTable, runTable, runsOf } from '../datasets/core/activity.ts';
import { epicFacts, noAcceptance, noEstimate } from '../datasets/core/backlog.ts';
import { componentTable, flowBlock, interfaceTable, mainFlow, mappingTable } from '../datasets/core/design.ts';
import { grouped } from '../datasets/core/items.ts';
import { attention, kindCounts, pointsOf, standing, storyList } from '../datasets/core/overview.ts';
import { NO_ROLE, STATE_LABEL, STATE_TONE, assumptionGroups, noMitigation, questionFacts, questionsByRole, riskList, riskScore, riskTable, type QuestionFact } from '../datasets/core/registers.ts';
import { countOf, hasStatus, itemOf, type Snap } from '../datasets/core/snap.ts';
import { scrubFacts } from '../datasets/core/sources.ts';
import { evidenceRuns, failing, neverRun, notice, runRate } from '../datasets/core/tests.ts';
import { gapFacts, orphanFacts } from '../datasets/core/trace.ts';
import { asItem, callout, clip, day, items, pct, plural, table, tally } from '../lib.ts';
import type { Recipe } from '../types.ts';
import { listOf, lower, recipes, topOf, type Def } from './core/kit.ts';

const has = (kind: Parameters<Snap['g']['kind']>[0]) => (s: Snap) => s.g.kind(kind).length > 0;
const is = (n: number) => (n === 1 ? 'is' : 'are');
const have = (n: number) => (n === 1 ? 'has' : 'have');
const sample = (s: Snap) => { const n = notice(s); return n ? callout('amber', n) : undefined; };
const qItems = (list: QuestionFact[], title: string, max = 8) => items(list.map((x) => ({ ...asItem(x.n, `${x.roleLabel}${x.days !== undefined ? `, open ${plural(x.days, 'working day')}` : ''}${x.blocking ? ', blocking' : ''}`), title: clip(x.question, 180), status: STATE_LABEL[x.state], tone: STATE_TONE[x.state] })), { title, max });
const reqs = (s: Snap) => s.g.kind<RequirementData>('requirement');
const waiting = (q: QuestionFact[]) => q.filter((x) => x.state !== 'answered');

const DEFS: Def[] = [
  // ---------------------------------------------------------------- overview
  {
    id: 'overview.standing', category: 'overview', label: 'Where does it stand?', question: 'Where does this project stand?', starter: 1, next: ['overview.attention', 'overview.size', 'activity.lately'],
    async run({ s, read, show }) {
      const p = await read('project.profile'); const st = standing(s); const late = st.waiting.filter((x) => x.state !== 'running');
      return [`**${st.sentence}**${late.length ? ` ${listOf(late.map((x) => x.label))} ${late.length === 1 ? 'needs' : 'need'} a person now.` : ''}`, ...show(p, 'stages', 'headline')];
    },
  },
  {
    id: 'overview.statusSummary', category: 'overview', label: 'Status summary to send', question: 'Write a short status summary I can send to someone.', next: ['overview.attention', 'questions.waitingOn', 'risks.top'],
    async run({ s, env, read }) {
      await read('project.profile'); await read('project.attention');
      const st = standing(s); const f = gapFacts(s); const q = questionFacts(s, env); const open = q.filter((x) => x.state === 'open'); const assumed = q.filter((x) => x.state === 'assumed'); const sto = storyList(s); const high = riskList(s).filter((n) => n.data.raidType === 'risk' && n.data.impact === 'high'); const runs = evidenceRuns(s, env);
      const l = [`**${env.project.name}, status on ${day(env.now.toISOString())}**`, '', `- **Progress:** ${st.sentence}`];
      if (f.counted) l.push(`- **Scope:** ${countOf(reqs(s).length, 'requirement')}${sto.length ? `, ${plural(sto.length, 'story', 'stories')} worth ${pointsOf(sto)} points` : ''}${s.g.kind('test').length ? `, ${countOf(s.g.kind('test').length, 'test')}` : ''}.`, `- **Coverage:** ${pct(f.withStories, f.counted)}% of the requirements we must build have a story and ${pct(f.withTests, f.counted)}% have a test.`);
      if (q.length) l.push(`- **Questions:** ${open.length} still open${open.some((x) => x.blocking) ? ` (${open.filter((x) => x.blocking).length} blocking work)` : ''}, ${assumed.length} running on an assumption that needs to be confirmed.`);
      if (s.g.kind('risk').length) l.push(`- **Risks:** ${high.length ? `${plural(high.length, 'risk')} with high impact, led by "${clip(high[0].title, 140).replace(/\.$/, '')}".` : 'no risk is rated high impact.'}`);
      if (s.g.kind('test').length) l.push(`- **Testing:** ${!runs.length ? 'no test results have been recorded yet.' : s.dash()?.evidence === 'sample' ? 'only sample results are loaded, so nothing has been proven on your own system yet.' : `${s.dash()!.totals.passed} of ${s.dash()!.totals.planned} tests pass and ${s.dash()!.totals.failed} fail.`}`);
      const need = [open.some((x) => x.blocking) && 'answers to the blocking questions', assumed.length > 0 && 'a yes or no on the assumed answers', st.waiting.some((x) => x.state === 'awaiting-approval') && `approval of ${listOf(st.waiting.filter((x) => x.state === 'awaiting-approval').map((x) => x.label))}`].filter(Boolean) as string[];
      if (need.length) l.push(`- **What we need:** ${listOf(need)}.`);
      return [l.join('\n')];
    },
  },
  {
    id: 'overview.attention', category: 'overview', label: 'What needs my attention?', question: 'What needs my attention in this project?', starter: 2, next: ['questions.open', 'trace.noTest', 'overview.standing'],
    async run({ s, env, read, show }) {
      const r = await read('project.attention'); const a = attention(s, env); if (!a.length) return ['**Nothing needs your attention right now.** There are no errors, open questions, out of date items or failing tests.'];
      const hot = a.filter((x) => x.tone === 'red'); const nodes = a.filter((x) => x.tone !== 'neutral').flatMap((x) => x.nodes.slice(0, 3).map((n) => itemOf(n, x.label)));
      return [`**${plural(a.length, 'kind')} of thing ${a.length === 1 ? 'needs' : 'need'} a look${hot.length ? `, and ${hot.length} of them ${is(hot.length)} urgent` : ''}.** ${hot.length ? `Start with ${listOf(hot.map((x) => `${lower(x.label)} (${x.count})`))}.` : 'None of them is urgent.'}`, ...show(r, 'bars'), nodes.length > 0 && items(nodes, { title: 'Where to start', max: 8 })];
    },
  },
  {
    id: 'overview.size', category: 'overview', label: 'How big is this project?', question: 'How big is this project?', next: ['backlog.pointsByEpic', 'requirements.byType', 'tests.byType'],
    async run({ s, read, show }) {
      const r = await read('graph.counts'); const c = kindCounts(s); if (!c.length) return ['**The project has no items yet.** Upload a source document and run the first stage to begin.']; const sto = storyList(s);
      return [`**The project holds ${s.g.nodes.length} live items.** The largest groups are ${listOf([...c].sort((a, b) => b.n - a.n).slice(0, 3).map((x) => countOf(x.n, x.kind)))}.${sto.length ? ` The ${plural(sto.length, 'story', 'stories')} add up to ${pointsOf(sto)} points.` : ''}`, ...show(r, 'byKind', 'backlogLevels')];
    },
  },
  // ---------------------------------------------------------------- sources
  {
    id: 'sources.documents', category: 'sources', none: 'no source documents', label: 'What is it built from?', question: 'What documents is this project built from?', next: ['sources.scrub', 'requirements.byDocument', 'design.glossary'], available: (s) => s.docs.length > 0,
    async run({ s, read, show }) {
      const r = await read('sources.documents'); const main = s.docs.find((d) => d.doc.primary); const total = s.docs.reduce((t, d) => t + (d.version?.sentenceCount ?? 0), 0);
      return [`**The project is built from ${plural(s.docs.length, 'source document')} with ${total} sentences.** ${main ? `The main one is ${main.doc.name}.` : 'None is marked as the main document.'}`, ...show(r, 'list', 'cited')];
    },
  },
  {
    id: 'sources.scrub', category: 'sources', none: 'no source documents', label: 'What personal data was removed?', question: 'What personal data was removed from the documents?', next: ['sources.documents', 'design.data', 'overview.size'], available: (s) => s.docs.length > 0,
    async run({ s, read, show }) {
      const r = await read('sources.scrub'); const f = scrubFacts(s); const n = f.reduce((t, x) => t + x.total, 0); const docs = f.filter((x) => x.total).length;
      return [n ? `**${plural(n, 'piece')} of personal data ${n === 1 ? 'was' : 'were'} removed from ${docs} of the ${plural(f.length, 'source document')}.** This shows how many of each kind. The removed values are never shown here.` : `**No personal data was found to remove in the ${plural(f.length, 'source document')}.**`, ...show(r, 'byCategory', 'byDocument')];
    },
  },
  // ---------------------------------------------------------------- requirements
  {
    id: 'requirements.byStatus', category: 'requirements', none: 'no requirements', label: 'Requirements by status', question: 'How many requirements are there, by status?', next: ['requirements.byPriority', 'requirements.byType', 'trace.coverage'], available: has('requirement'),
    async run({ s, read, show }) {
      const r = await read('requirements.summary'); const l = reqs(s); const st = grouped(s, l, 'status');
      return [st.length === 1 ? `**All ${countOf(l.length, 'requirement')} are ${lower(st[0].label)}.**` : `**There are ${countOf(l.length, 'requirement')}: ${topOf(st)}.**`, ...show(r, 'byStatus', 'byType')];
    },
  },
  {
    id: 'requirements.byType', category: 'requirements', none: 'no requirements', label: 'Requirements by type', question: 'What types of requirements are there?', next: ['requirements.byPriority', 'requirements.byCapability', 'requirements.assumptions'], available: has('requirement'),
    async run({ s, read, show }) { const r = await read('requirements.summary'); const l = reqs(s); return [`**The ${countOf(l.length, 'requirement')} fall into ${plural(grouped(s, l, 'type').length, 'type')}.** The largest groups are ${listOf(grouped(s, l, 'type').slice(0, 3).map((x) => `${lower(x.label)} (${x.value})`))}.`, ...show(r, 'byType', 'typeByPriority')]; },
  },
  {
    id: 'requirements.byPriority', category: 'requirements', none: 'no requirements', label: 'Requirements by priority', question: 'How are the requirements prioritized (MoSCoW)?', next: ['trace.noTest', 'requirements.byCapability', 'backlog.pointsByEpic'], available: has('requirement'),
    async run({ s, read, show }) {
      const r = await read('requirements.summary'); const l = reqs(s); const must = l.filter((n) => n.data.priority === 'must').length; const rest = grouped(s, l, 'priority').filter((x) => x.label !== 'Must have');
      return [`**${must} of the ${countOf(l.length, 'requirement')} are must-have (${pct(must, l.length)}%).** ${rest.length ? `The rest are ${topOf(rest)}.` : ''}`, ...show(r, 'byPriority', 'typeByPriority')];
    },
  },
  {
    id: 'requirements.byConfidence', category: 'requirements', none: 'no requirements', label: 'Requirements by confidence', question: 'How confident are we in the requirements?', next: ['requirements.lowConfidence', 'requirements.assumptions', 'questions.open'], available: has('requirement'),
    async run({ s, read, show }) {
      const r = await read('requirements.summary'); const l = reqs(s); const n = (c: string) => l.filter((x) => x.confidence === c).length;
      return [`**${n('high')} of the ${countOf(l.length, 'requirement')} have high confidence, ${n('medium')} medium and ${n('low')} low.** Confidence says how plainly the source documents support a requirement.`, ...show(r, 'byConfidence'), n('medium') > 0 && !n('low') && items(l.filter((x) => x.confidence === 'medium').map((x) => asItem(x)), { title: 'Medium confidence', max: 8 })];
    },
  },
  {
    id: 'requirements.byDocument', category: 'requirements', none: 'no requirements', label: 'Requirements by document', question: 'Which documents do the requirements come from?', next: ['sources.documents', 'requirements.byCapability', 'requirements.byType'], available: (s) => s.docs.length > 0 && reqs(s).length > 0,
    async run({ s, read, show }) { const r = await read('requirements.summary'); const by = grouped(s, reqs(s), 'document'); const d = by.filter((x) => x.label !== 'No source sentence'); return [`**${d[0] ? `Most requirements come from ${d[0].label} (${d[0].value} of ${reqs(s).length}).` : 'No requirement cites a source sentence.'}** Each requirement is counted once, under the first document it cites.`, ...show(r, 'byDocument')]; },
  },
  {
    id: 'requirements.assumptions', category: 'requirements', none: 'no requirements that state an assumption', label: 'Requirements we assume', question: 'Which requirements are assumptions?', next: ['risks.assuming', 'questions.open', 'requirements.lowConfidence'], available: (s) => reqs(s).some((n) => hasStatus(s, n, 'assumption')),
    async run({ s, read, show }) { const r = await read('items.list', { kind: 'requirement', status: 'assumption', limit: 15 }); const n = reqs(s).filter((x) => hasStatus(s, x, 'assumption')).length; return [`**${n} of the ${countOf(reqs(s).length, 'requirement')} ${n === 1 ? 'states an assumption' : 'state assumptions'}.** They hold only if the assumption turns out to be true, so someone should confirm them.`, ...show(r, 'list')]; },
  },
  {
    id: 'requirements.lowConfidence', category: 'requirements', none: 'no requirements with low confidence', label: 'Low confidence requirements', question: 'Which requirements have low confidence?', next: ['requirements.byConfidence', 'questions.open', 'requirements.assumptions'], available: (s) => reqs(s).some((n) => n.confidence === 'low'),
    async run({ s, read, show }) { const r = await read('items.list', { kind: 'requirement', status: 'low-confidence', limit: 15 }); const n = reqs(s).filter((x) => x.confidence === 'low').length; return [`**${countOf(n, 'requirement')} ${have(n)} low confidence.** The source documents say little about ${n === 1 ? 'it' : 'them'}, so read ${n === 1 ? 'it' : 'them'} with care.`, ...show(r, 'list')]; },
  },
  {
    id: 'requirements.edited', category: 'requirements', none: 'no requirements changed by hand', label: 'Requirements changed by hand', question: 'Which requirements were changed by hand?', next: ['activity.lately', 'requirements.byStatus', 'overview.attention'], available: (s) => reqs(s).some((n) => n.humanEdited),
    async run({ s, read, show }) { const r = await read('items.list', { kind: 'requirement', status: 'human-edited', limit: 15 }); const n = reqs(s).filter((x) => x.humanEdited).length; return [`**${countOf(n, 'requirement')} ${n === 1 ? 'was' : 'were'} changed by hand.** The app keeps those edits when it drafts again.`, ...show(r, 'list')]; },
  },
  {
    id: 'requirements.byCapability', category: 'requirements', none: 'no requirements tied to capabilities', label: 'Requirements by capability', question: 'Which capabilities have the most requirements?', next: ['trace.coverage', 'backlog.pointsByEpic', 'requirements.byPriority'], available: (s) => has('capability')(s) && reqs(s).length > 0,
    async run({ s, read, show }) {
      const r = await read('requirements.byCapability'); const rows = s.cov().rows.filter((x) => !x.group && x.requirements).sort((a, b) => b.requirements - a.requirements); if (!rows.length) return ['**No requirement is tied to a capability yet.**'];
      return [`**${rows[0].title} has the most requirements, with ${rows[0].requirements}.** ${rows.length} capabilities have at least one. ${gapFacts(s).wont ? "Won't-have requirements are not counted." : ''}`, ...show(r, 'bars')];
    },
  },
  // ---------------------------------------------------------------- trace
  {
    id: 'trace.noTest', category: 'trace', none: 'no requirements', label: 'Requirements with no test', question: 'Which requirements have no test?', starter: 5, next: ['trace.noBacklog', 'trace.coverage', 'tests.byType'], available: has('requirement'),
    async run({ s, read, show }) {
      const r = await read('trace.gaps', { status: 'no-test' }); const f = gapFacts(s); const n = f.noTest.length; const must = f.noTest.filter((x) => (x.data as RequirementData).priority === 'must').length;
      return [n ? `**${n} of the ${countOf(f.counted, 'requirement')} we count ${have(n)} no test.** ${must ? `${must} of them ${is(must)} must-have.` : 'None of them is must-have.'} ${f.aside}` : f.counted ? `**Every one of the ${countOf(f.counted, 'requirement')} we count has at least one test.** ${f.aside}` : '**There is no requirement to count yet.**', ...show(r, 'noTest'), n === 0 && f.counted > 0 && show(await read('trace.coverage'), 'tests')[0]];
    },
  },
  {
    id: 'trace.noBacklog', category: 'trace', none: 'no requirements', label: 'Requirements with no story', question: 'Which requirements have no backlog item?', next: ['trace.noTest', 'trace.orphans', 'trace.coverage'], available: has('requirement'),
    async run({ s, read, show }) { const r = await read('trace.gaps', { status: 'no-backlog' }); const f = gapFacts(s); const n = f.noBacklog.length; return [n ? `**${n} of the ${countOf(f.counted, 'requirement')} we count ${have(n)} no backlog item.** Nobody is set to build ${n === 1 ? 'it' : 'them'} yet. ${f.aside}` : f.counted ? `**Every one of the ${countOf(f.counted, 'requirement')} we count has a backlog item.** ${f.aside}` : '**There is no requirement to count yet.**', ...show(r, 'noBacklog'), n === 0 && f.counted > 0 && show(await read('trace.coverage'), 'stories')[0]]; },
  },
  {
    id: 'trace.coverage', category: 'trace', none: 'no requirements', label: 'How well are we covered?', question: 'How well are the requirements covered by stories and tests?', next: ['trace.noTest', 'trace.noBacklog', 'trace.orphans'], available: has('requirement'),
    async run({ s, read, show }) { const r = await read('trace.coverage'); const f = gapFacts(s); return [f.counted ? `**${f.withTests} of ${countOf(f.counted, 'requirement')} have a test (${pct(f.withTests, f.counted)}%) and ${f.withStories} have a story (${pct(f.withStories, f.counted)}%).** ${f.aside}` : '**There is no requirement to count yet.**', ...show(r, 'tests', 'stories', 'byCapability')]; },
  },
  {
    id: 'trace.orphans', category: 'trace', none: 'no tests or stories', label: 'Work tied to no requirement', question: 'Which tests or backlog items trace to nothing?', next: ['trace.coverage', 'trace.noTest', 'backlog.byLevel'], available: (s) => has('test')(s) || storyList(s).length > 0,
    async run({ s, read, show }) { const r = await read('trace.orphans'); const o = orphanFacts(s); const n = o.tests.length + o.stories.length; return [n ? `**${countOf(o.tests.length, 'test')} and ${plural(o.stories.length, 'story', 'stories')} trace to no requirement.** Each one is either extra work or is missing a link.` : `**Nothing is left loose.** All ${countOf(s.g.kind('test').length, 'test')} and ${plural(storyList(s).length, 'story', 'stories')} trace back to a requirement.`, ...show(r, 'tests', 'stories')]; },
  },
  // ---------------------------------------------------------------- questions
  {
    id: 'questions.open', category: 'questions', none: 'no questions', label: 'Which questions are open?', question: 'Which questions are still open?', starter: 3, next: ['questions.waitingOn', 'questions.oldest', 'questions.settled'], available: has('question'),
    async run({ s, env, read, show }) {
      const r = await read('questions.list', { status: 'open' }); const q = questionFacts(s, env); const open = q.filter((x) => x.state === 'open'); const block = open.filter((x) => x.blocking); const as = q.filter((x) => x.state === 'assumed').length;
      return [open.length ? `**${open.length} of the ${plural(q.length, 'question')} ${is(open.length)} still open${block.length ? `, and ${block.length} of those ${block.length === 1 ? 'blocks' : 'block'} work` : ''}.**${as ? ` Another ${as} ${as === 1 ? 'was' : 'were'} accepted as an assumption and still ${as === 1 ? 'needs' : 'need'} to be confirmed.` : ''}` : `**No question is open.**${as ? ` ${as} ${as === 1 ? 'runs' : 'run'} on an assumption that still needs to be confirmed.` : ' All of them are answered.'}`, ...show(r, 'byState'), open.length > 0 && qItems([...block, ...open.filter((x) => !x.blocking)], 'Open questions, blocking ones first', 10)];
    },
  },
  {
    id: 'questions.waitingOn', category: 'questions', none: 'no questions waiting for an answer', label: 'Who owes us an answer?', question: 'Who are the open questions waiting on?', next: ['questions.oldest', 'questions.open', 'questions.settled'], available: (s, env) => waiting(questionFacts(s, env)).length > 0,
    async run({ s, env, read, show }) {
      const r = await read('questions.byRole'); const rows = questionsByRole(questionFacts(s, env)); const named = rows.filter((x) => x.role !== NO_ROLE); const t = named[0]; const n = t ? t.open.length + t.assumed.length : 0;
      return [`**${plural(waiting(questionFacts(s, env)).length, 'question')} ${waiting(questionFacts(s, env)).length === 1 ? 'waits' : 'wait'} on ${plural(rows.length, 'role')}.** ${t ? `The ${t.role} has the most, with ${n} (${t.open.length} open and ${t.assumed.length} assumed).` : 'None of them names a role to ask.'}`, ...show(r, 'byRole')];
    },
  },
  {
    id: 'questions.oldest', category: 'questions', none: 'no questions waiting for an answer', label: 'Oldest open questions', question: 'Which questions have been open the longest?', next: ['questions.waitingOn', 'questions.open', 'risks.assuming'], available: (s, env) => waiting(questionFacts(s, env)).length > 0,
    async run({ s, env, read }) {
      await read('questions.list'); const all = waiting(questionFacts(s, env)); const l = all.filter((x) => x.since).slice(0, 10); if (!l.length) return ['**The app has no record of when these questions were raised,** so they cannot be put in order of age.', qItems(all, 'Questions still waiting')]; const same = l.length > 1 && l.every((x) => x.days === l[0].days);
      return [`**The oldest question still waiting is ${l[0].id}, open for ${plural(l[0].days ?? 0, 'working day')} (since ${day(l[0].since)}).**${same ? ` The ${l.length} oldest were all raised around the same time.` : ''} This counts open questions and those accepted as an assumption.`, qItems(l, 'Oldest first', 10)];
    },
  },
  {
    id: 'questions.settled', category: 'questions', none: 'no answered or assumed questions', label: 'What was answered or assumed?', question: 'What was answered, and what was only assumed?', next: ['questions.open', 'risks.assuming', 'questions.waitingOn'], available: (s, env) => questionFacts(s, env).some((x) => x.state !== 'open'),
    async run({ s, env, read }) {
      await read('questions.list'); const q = questionFacts(s, env); const an = q.filter((x) => x.state === 'answered'); const as = q.filter((x) => x.state === 'assumed'); const docs = an.filter((x) => x.fromDocuments).length;
      const t = (l: QuestionFact[], head: string, title: string) => l.length > 0 && table([{ key: 'id', label: 'Id', ids: true }, { key: 'q', label: 'Question' }, { key: 'a', label: head }], l.map((x) => ({ id: x.id, q: clip(x.question, 170), a: x.answer ? clip(x.answer, 260) : 'Accepted, but no value was written down' })), { title, max: 12 });
      return [`**${plural(an.length, 'question')} ${an.length === 1 ? 'was' : 'were'} answered and ${as.length} ${as.length === 1 ? 'was' : 'were'} accepted as an assumption.**${docs ? ` ${docs} of the answers came from the source documents.` : ''}${as.length ? ' An assumed answer still has to be confirmed.' : ''}`, t(as, 'What was assumed', 'Assumed, to confirm'), t(an, 'Answer', 'Answered')];
    },
  },
  // ---------------------------------------------------------------- risks
  {
    id: 'risks.top', category: 'risks', none: 'no risks written down', label: 'What are the top risks?', question: 'What are the top risks?', starter: 4, next: ['risks.matrix', 'risks.assuming', 'questions.open'], available: (s) => riskList(s).some((n) => n.data.raidType === 'risk'),
    async run({ s, read }) {
      await read('risks.list', { kind: 'risk' }); const l = riskList(s).filter((n) => n.data.raidType === 'risk'); const top = l.filter((n) => riskScore(n.data) >= 6).length; const bare = l.filter(noMitigation).length;
      return [`**${l.length === 1 ? 'There is 1 risk' : `There are ${l.length} risks`}, and ${top || 'none'} of them ${top > 1 ? 'are' : 'is'} serious (high impact with at least medium likelihood, or the other way round).** The first to watch is ${l[0].id}, "${clip(l[0].title, 120).replace(/\.$/, '')}". ${bare ? `${bare} ${have(bare)} nothing written about how to handle ${bare === 1 ? 'it' : 'them'}.` : 'Each one has a plan written for it.'}`, riskTable(s, l, 8, 'Most serious first')];
    },
  },
  {
    id: 'risks.matrix', category: 'risks', none: 'nothing in its RAID log', label: 'Risks by impact and likelihood', question: 'How do the risks split by impact and likelihood?', next: ['risks.top', 'risks.assuming', 'overview.attention'], available: has('risk'),
    async run({ s, read, show }) { const r = await read('risks.list'); const l = s.g.kind<RiskData>('risk'); const h = l.filter((n) => n.data.impact === 'high'); const hh = h.filter((n) => n.data.probability === 'high').length; return [`**${h.length} of the ${plural(l.length, 'entry', 'entries')} in the RAID log ${have(h.length)} high impact, and ${hh || 'none'} of those ${hh > 1 ? 'are' : 'is'} also likely to happen.** RAID covers risks, assumptions, issues and dependencies.`, ...show(r, 'matrix', 'byType')]; },
  },
  {
    id: 'risks.assuming', category: 'risks', none: 'no recorded assumptions', label: 'What are we assuming?', question: 'What are we assuming in this project?', next: ['questions.settled', 'requirements.assumptions', 'questions.waitingOn'], available: (s) => assumptionGroups(s).length > 0,
    async run({ s, read, show }) { const r = await read('assumptions.all'); const g = assumptionGroups(s); const n = g.reduce((t, x) => t + x.nodes.length, 0); return [`**${plural(n, 'item')} ${n === 1 ? 'rests' : 'rest'} on an assumption.** The largest group is ${lower([...g].sort((a, b) => b.nodes.length - a.nodes.length)[0].label)}. The same point can appear as a question and in the RAID log.`, ...show(r, 'byGroup', ...g.map((x) => x.key))]; },
  },
  // ---------------------------------------------------------------- design
  {
    id: 'design.components', category: 'design', none: 'no components or interfaces', label: 'Components and interfaces', question: 'What components and interfaces are there?', next: ['design.mainFlow', 'design.data', 'backlog.pointsByEpic'], available: (s) => has('component')(s) || has('interface')(s),
    async run({ s, read, show }) {
      const c = s.g.kind<ComponentData>('component'); const i = s.g.kind<InterfaceData>('interface'); const change = tally(c, (n) => n.data.changeType); const r = c.length ? await read('design.components') : undefined; if (i.length) await read('design.interfaces');
      return [`**The design has ${countOf(c.length, 'component')} and ${countOf(i.length, 'interface')}.**${c.length ? ` Of the components, ${listOf(change.map((x) => `${x.value} ${is(x.value)} ${lower(x.label)}`))}.` : ''}`, ...(r ? show(r, 'byType') : []), i.length > 0 && interfaceTable(i, 10, 'Interfaces'), c.length > 0 && componentTable(c, 12, 'Components')];
    },
  },
  {
    id: 'design.mainFlow', category: 'design', none: 'no process flow', label: 'Show me the main flow', question: 'Show me the main process flow.', starter: 6, next: ['design.components', 'design.data', 'tests.byType'], available: (s) => !!mainFlow(s),
    async run({ s, read }) { await read('design.flows'); const f = mainFlow(s); if (!f) return ['**No process flow has been drawn yet.**']; const err = f.data.steps.filter((x) => x.kind === 'error').length; const others = s.g.kind('flow').filter((n) => n.id !== f.id); return [`**${f.id}, ${f.title}, has ${plural(f.data.steps.length, 'step')}${err ? `, ${err} of them for when something goes wrong` : ''}.** It shows ${f.data.state === 'future' ? 'how the work will run' : 'how the work runs today'}.`, flowBlock(f), others.length > 0 && items(others.map((n) => asItem(n)), { title: 'Other flows' })]; },
  },
  {
    id: 'design.data', category: 'design', none: 'no data elements or field mappings', label: 'Data elements and mappings', question: 'What data elements and field mappings are there?', next: ['design.components', 'design.mainFlow', 'design.glossary'], available: (s) => has('data-element')(s) || has('mapping')(s),
    async run({ s, read, show }) {
      const d = s.g.kind('data-element').length; const m = s.g.kind<MappingData>('mapping'); const r = d ? await read('design.dataElements') : undefined; if (m.length) await read('design.mappings'); const pii = s.g.kind<{ pii: boolean }>('data-element').filter((n) => n.data.pii).length;
      return [`**There are ${countOf(d, 'data-element')} and ${countOf(m.length, 'mapping')}.**${d ? ` ${pii || 'None'} of the data elements ${pii > 1 ? 'hold' : 'holds'} personal data.` : ''}`, ...(r ? show(r, 'byRecord') : []), m.length > 0 && mappingTable(m, 12, 'Field mappings'), ...(r && !m.length ? show(r, 'list') : [])];
    },
  },
  {
    id: 'design.glossary', category: 'design', none: 'no glossary terms', label: 'Show the glossary', question: 'What do the terms in this project mean?', next: ['sources.documents', 'design.components', 'design.data'], available: has('term'),
    async run({ s, read, show }) { const r = await read('glossary.terms'); return [`**The glossary explains ${plural(s.g.kind('term').length, 'term')}.** Ask what any one of them means to see it in full.`, ...show(r, 'terms')]; },
  },
  // ---------------------------------------------------------------- backlog
  {
    id: 'backlog.byLevel', category: 'backlog', none: 'no backlog', label: 'Backlog by level', question: 'How many epics, features, stories and sub-tasks are there?', next: ['backlog.pointsByEpic', 'backlog.missing', 'trace.orphans'], available: has('backlog'),
    async run({ s, read, show }) { const r = await read('backlog.summary'); const st = storyList(s); return [`**The backlog has ${countOf(s.g.kind('backlog').length, 'backlog')}, of which ${st.length} ${is(st.length)} ${st.length === 1 ? 'a story' : 'stories'}.** The stories add up to ${pointsOf(st)} points.`, ...show(r, 'byLevel', 'byPriority')]; },
  },
  {
    id: 'backlog.pointsByEpic', category: 'backlog', none: 'no stories', label: 'Story points by epic', question: 'How many story points are in each epic?', starter: 7, next: ['backlog.largest', 'backlog.missing', 'backlog.byLevel'], available: (s) => storyList(s).length > 0,
    async run({ s, read, show }) { const r = await read('backlog.epics'); const f = epicFacts(s); const total = f.reduce((t, x) => t + x.points, 0); const rest = f.length - 15; return [total ? `**${total} points are spread over ${plural(f.length, 'group')} of stories.** ${f[0].epic ? `${f[0].epic.id}, ${f[0].name},` : 'Stories outside any epic'} ${f[0].epic ? 'is the largest' : 'are the largest group'} with ${f[0].points} points (${pct(f[0].points, total)}%).${rest > 0 ? ` The chart shows the 15 largest.` : ''}` : '**No story has an estimate yet,** so there are no points to add up.', ...show(r, total ? 'points' : 'stories')]; },
  },
  {
    id: 'backlog.largest', category: 'backlog', none: 'no epics', label: 'Which epics are largest?', question: 'Which epics are the largest?', next: ['backlog.pointsByEpic', 'backlog.missing', 'requirements.byCapability'], available: (s) => epicFacts(s).some((x) => x.epic),
    async run({ s, read }) { await read('backlog.epics'); const f = epicFacts(s).filter((x) => x.epic); const total = pointsOf(storyList(s)); const three = f.slice(0, 3); return [`**The largest ${three.length === 1 ? 'epic is' : `${three.length} epics are`} ${listOf(three.map((x) => `${x.epic!.id} (${plural(x.points, 'point')})`))}.** Together they hold ${pct(three.reduce((t, x) => t + x.points, 0), total)}% of all points.`, table([{ key: 'id', label: 'Id', ids: true }, { key: 'name', label: 'Epic' }, { key: 'n', label: 'Stories', align: 'right' }, { key: 'pts', label: 'Points', align: 'right' }], f.map((x) => ({ id: x.epic!.id, name: clip(x.name, 110), n: x.stories.length, pts: x.points })), { max: 8 })]; },
  },
  {
    id: 'backlog.missing', category: 'backlog', none: 'no stories', label: 'Stories missing something', question: 'Which stories have no acceptance criteria or no estimate?', next: ['backlog.byLevel', 'backlog.largest', 'trace.noBacklog'], available: (s) => storyList(s).length > 0,
    async run({ s, read, show }) { const r = await read('backlog.gaps'); const a = noAcceptance(s).length; const e = noEstimate(s).length; const n = storyList(s).length; return [a || e ? `**Of ${plural(n, 'story', 'stories')}, ${a || 'none'} ${a > 1 ? 'have' : 'has'} no acceptance criteria and ${e || 'none'} ${e > 1 ? 'have' : 'has'} no estimate.** Both are needed before a story can go into a sprint.` : `**All ${plural(n, 'story', 'stories')} have acceptance criteria and an estimate.**`, ...show(r, 'numbers', 'noAcceptance', 'noEstimate', ...(a || e ? [] : ['oversize']))]; },
  },
  // ---------------------------------------------------------------- tests
  {
    id: 'tests.byType', category: 'tests', none: 'no tests', label: 'Tests by type and priority', question: 'What tests do we have, by type and priority?', next: ['tests.latest', 'trace.noTest', 'tests.ready'], available: has('test'),
    async run({ s, read, show }) { const r = await read('tests.summary'); const l = s.g.kind<TestData>('test'); const c = l.filter((n) => n.data.priority === 'critical').length; return [`**There are ${countOf(l.length, 'test')}, and the largest groups are ${topOf(grouped(s, l, 'type'), 2)}.** ${c || 'None'} of them ${c > 1 ? 'are' : 'is'} critical.`, ...show(r, 'typeByPriority', 'byAutomation')]; },
  },
  {
    id: 'tests.latest', category: 'tests', none: 'no test results', label: 'How did the last run go?', question: 'How did the latest test run go?', next: ['tests.failing', 'tests.trend', 'tests.ready'], available: (s, env) => evidenceRuns(s, env).length > 0,
    async run({ s, env, read, show }) { const r = await read('tests.latestRun'); const x = evidenceRuns(s, env)[0]; const t = s.dash()!.totals; return [sample(s), `**The latest run, on ${day(x.ranAt)}, passed ${x.passed} of ${plural(x.total, 'test')} and failed ${x.failed}.** Counting each test's latest result over all runs, ${t.passed} of ${t.planned} pass, ${t.failed} fail and ${t.notRun} have not been run.`, ...show(r, 'run')]; },
  },
  {
    id: 'tests.failing', category: 'tests', none: 'no test results', label: 'What is failing?', question: 'Which tests are failing, and why?', next: ['tests.latest', 'tests.unsteady', 'tests.defects'], available: (s, env) => evidenceRuns(s, env).length > 0,
    async run({ s, env, read, show }) { const r = await read('tests.failing'); const f = failing(s, env); const q = new Set(f.flatMap((x) => x.requirements)).size; return [sample(s), f.length ? `**${countOf(f.length, 'test')} ${f.length === 1 ? 'fails' : 'fail'} on the latest result.** ${f.length === 1 ? 'It checks' : 'They check'} ${countOf(q, 'requirement')}.` : '**No test fails on its latest result.**', ...show(r, 'list')]; },
  },
  {
    id: 'tests.trend', category: 'tests', none: 'not had two finished test runs', label: 'Pass rate over time', question: 'How has the pass rate changed over the test runs?', next: ['tests.latest', 'tests.unsteady', 'tests.failing'], available: (s, env) => evidenceRuns(s, env).filter((r) => runRate(r) !== null).length > 1,
    async run({ s, env, read, show }) { const r = await read('tests.trend'); const l = evidenceRuns(s, env).filter((x) => runRate(x) !== null); const a = runRate(l[l.length - 1])!; const b = runRate(l[0])!; return [sample(s), `**The pass rate ${b > a ? `rose from ${a}% to ${b}%` : b < a ? `fell from ${a}% to ${b}%` : `is ${b}%, the same as at the start,`} over ${plural(l.length, 'run')}.** It counts only tests that passed or failed.`, ...show(r, 'rate')]; },
  },
  {
    id: 'tests.unsteady', category: 'tests', none: 'no test results', label: 'Flaky or never-run tests', question: 'Which tests are flaky or have never been run?', next: ['tests.failing', 'tests.ready', 'tests.trend'], available: (s, env) => evidenceRuns(s, env).length > 0,
    async run({ s, read, show }) { const r = await read('tests.unsteady'); const f = s.dash()!.flaky.length; const n = neverRun(s).length; return [sample(s), `**${f || 'No'} ${f === 1 ? 'test is' : 'tests are'} flaky, and ${n} of ${s.g.kind('test').length} ${have(n)} never been run.** A flaky test switches between pass and fail.`, ...show(r, 'flaky', 'neverRun')]; },
  },
  {
    id: 'tests.defects', category: 'tests', none: 'no defects', label: 'Open defects by severity', question: 'How many defects are open, by severity?', next: ['tests.failing', 'tests.ready', 'tests.latest'], available: has('defect'),
    async run({ s, read, show }) { const r = await read('defects.list'); const l = s.g.kind<DefectData>('defect'); const o = l.filter((n) => n.data.state === 'open'); return [`**${o.length} of ${plural(l.length, 'defect')} ${is(o.length)} open.**${o.length ? ` By severity: ${topOf(grouped(s, o, 'severity'), 4)}.` : ''}`, ...show(r, 'bySeverity', 'list')]; },
  },
  {
    id: 'tests.ready', category: 'tests', none: 'no tests', label: 'Are we ready to exit testing?', question: 'Are we ready to exit testing?', next: ['tests.failing', 'trace.noTest', 'questions.open'], available: has('test'),
    async run({ s, read, show }) {
      const r = await read('tests.readiness'); if (!s.runCount || s.dash()?.evidence === 'none') return [`**Not yet. No results have been recorded for the ${countOf(s.g.kind('test').length, 'test')}.** Load a results file or record manual results on the Test progress screen, and this will check the exit criteria.`, ...show(await read('tests.summary'), 'typeByPriority')];
      const v = s.dash()!.verdict; const met = v.reasons.filter((x) => x.ok).length;
      return [sample(s), s.dash()!.evidence === 'sample' ? `**There is no evidence yet from your own system, so the answer is no.** On the sample results, ${met} of ${v.reasons.length} exit criteria are met.` : `**${v.sentence}** ${met} of ${v.reasons.length} exit criteria are met.`, ...show(r, 'criteria')];
    },
  },
  // ---------------------------------------------------------------- activity
  {
    id: 'activity.lately', category: 'activity', none: 'nothing in its activity log', label: 'What happened lately?', question: 'What happened in this project lately?', starter: 8, next: ['activity.approvals', 'activity.runs', 'overview.attention'], available: (s, env) => activity(s, env).rows.length > 0,
    async run({ s, env, read }) {
      await read('activity.recent'); const all = activity(s, env); if (!all.rows.length) return ['**Nothing has been recorded in the activity log yet.**']; const newest = all.rows[0]; const from = new Date(Date.parse(newest.at) - 7 * 86400000).toISOString(); const week = activity(s, env, { since: from }); const n = week.rows.reduce((t, r) => t + r.times, 0); const k = tally(week.rows.flatMap((r) => Array<string>(r.times).fill(r.what)), (x) => x);
      return [`**The last thing done was on ${day(newest.at)}: ${lower(newest.what)}${newest.target ? `, ${newest.target}` : ''}.** In the week up to then there were ${plural(n, 'action')}, most often "${lower(k[0].label)}" (${k[0].value}).${week.routine ? ` ${week.routine} more were exports, downloads or chat questions.` : ''}`, activityTable(all.rows, 12)];
    },
  },
  {
    id: 'activity.approvals', category: 'activity', none: 'no approved stages', label: 'Who approved each stage?', question: 'Who approved each stage, and when?', next: ['activity.lately', 'overview.standing', 'activity.runs'], available: (s) => s.stages.some((x) => x.approvedAt),
    async run({ s, read, show }) { const r = await read('project.stages'); const l = s.stages.filter((x) => x.approvedAt).sort((a, b) => b.approvedAt!.localeCompare(a.approvedAt!)); const st = standing(s); return [`**${st.approved.length === st.gated.length ? `All ${st.gated.length}` : `${st.approved.length} of the ${st.gated.length}`} stages that need approval are approved.** ${l.length ? `The latest approval was ${l[0].label} on ${day(l[0].approvedAt)}.` : ''} The table shows who approved each one.`, ...show(r, 'approvals')]; },
  },
  {
    id: 'activity.runs', category: 'activity', none: 'no model runs', label: 'How often did the model run?', question: 'How many times has the model run, and when?', next: ['activity.lately', 'activity.approvals', 'overview.size'], available: (s, env) => runsOf(s, env).length > 0,
    async run({ s, env, read, show }) { const r = await read('activity.runs'); const l = runsOf(s, env); const bad = l.filter((x) => x.status === 'failed').length; return [`**A stage was drafted ${plural(l.length, 'time')}, most recently on ${day(l[0].startedAt)}.** ${bad ? `${bad} of those runs failed.` : 'None of the runs failed.'}`, ...show(r, 'byStage'), runTable(s, l, 10)]; },
  },
];

export const CORE_RECIPES: Recipe[] = recipes(DEFS);
