// Gap analysis: a summary table first, then traceability between the source documents (business requirements with
// no detailing requirement, detailing requirements with no business parent), one row per requirement with all of
// its issues combined, open and settled conflicts, duplicates and coverage. Open conflicts are shown as conflicts.
import type { GraphNode, RequirementData, TestData, QuestionData, DataElementData, MappingData } from '../../../../shared/types.ts';
import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import { cap, plural, listText } from '../builder.ts';
import { purpose, testsOf, storiesOf, label } from './common.ts';
import { sourceIdText, definedTermsInNote, unresolvedRequirements, provenanceOf, PROVENANCE_TEXT, questionState } from '../signals.ts';
import { NEXT_STEP, plainWords, questionStatus, questionImpact, roleOrUnassigned } from './plain.ts';
import { isBlockingQuestion, mappingsOf } from '../facts.ts';

/**
 * A layout field is covered when a requirement derives it or names it, a mapping carries it from an existing field, or it is a key field
 * (an identifier or a name) of a record the requirements talk about. Fillers and record types need no cover.
 */
export function fieldCovered(g: Graph, d: GraphNode<DataElementData>): boolean {
  const name = `${d.data?.name ?? ''} ${d.title}`;
  if (/\bfiller\b|record type/i.test(name)) return true;
  if (g.in(d.id, 'derives').some((x) => x.kind === 'requirement')) return true;
  // a mapping from a field that exists today carries it; a new field mapped from nothing still needs a requirement
  if (mappingsOf(g.kind<MappingData>('mapping'), d).some((m) => !/^\s*\(?\s*(none|n\/a|not applicable)?\s*\)?\s*$/i.test(m.data?.sourceField ?? ''))) return true;
  const words = (d.data?.name ?? d.title).replace(/([a-z])([A-Z0-9])/g, '$1 $2').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').trim();
  const statements = g.kind<RequirementData>('requirement').map((r) => (r.data?.statement ?? '').toLowerCase()).join('\n');
  if (words.split(' ').length > 1 && statements.includes(words)) return true;
  const rec = (d.data?.record ?? '').replace(/\([^)]*\)/g, '').trim().toLowerCase();
  const key = /(\bid\b|identifier|\bname\b|number|\bkey\b)/i.test(words) || d.data?.required === true && /\b(id|name)\b/.test(words);
  return key && !!rec && new RegExp(`\\b${rec}`).test(statements);
}

const LOW_SCORE = 60;
const MINOR_SCORE = 75;
const KIND_NAME: Record<string, string> = { backlog: 'backlog item', test: 'test case', 'data-element': 'data element', flow: 'process flow', section: 'specification section', capability: 'capability' };
const ID_TOKEN = /\b[A-Z][A-Z0-9]{1,6}-\d{1,4}\b/g;
const SUPERSEDED = /\b(supersed\w*|replaced|withdrawn|obsolete|retired|no longer applies)\b/i;
const TRACE_HEADER = /trac|parent|derived from|business req|brd ref/i;

const versionOf = (sentenceId: string) => sentenceId.slice(0, sentenceId.lastIndexOf(':'));

export interface Traceability {
  /** Source ids of business requirements (cited in the primary document). */
  businessIds: Map<string, GraphNode<RequirementData>[]>;
  /** Requirements cited only in a supporting document, with the business ids they trace to. */
  detailing: { r: GraphNode<RequirementData>; parents: string[]; sameCapability: string[] }[];
  /** True when at least one detailing requirement names a business parent: the documents carry traceability. */
  traced: boolean;
  /** Business ids a detailing document names only as superseded, with the requirements that say so. */
  superseded: Map<string, string[]>;
}

/** Traceability between the primary document (the BRD) and the documents that detail it (an FRD, a requirements sheet). */
export function traceability(g: Graph): Traceability {
  const reqs = g.kind<RequirementData>('requirement');
  const primary = g.sources.primaryVersionIds;
  const inPrimary = (r: GraphNode) => r.citations.some((c) => primary.has(versionOf(c.sentenceId)));
  const businessIds = new Map<string, GraphNode<RequirementData>[]>();
  for (const r of reqs.filter(inPrimary)) {
    const id = r.data?.sourceRef?.trim();
    if (id) (businessIds.get(id) ?? businessIds.set(id, []).get(id)!).push(r);
  }
  const superseded = new Map<string, string[]>();
  const detailing = reqs.filter((r) => primary.size && r.citations.length && !inPrimary(r)).map((r) => {
    const parents = new Set<string>();
    for (const c of r.citations) {
      const s = g.sources.sentence(c.sentenceId);
      if (!s) continue;
      const col = s.table?.headers.findIndex((h) => TRACE_HEADER.test(h)) ?? -1;
      // in prose, an id named only as superseded, replaced or withdrawn is not a parent
      const clauses = col >= 0 ? [s.table!.cells[col] ?? ''] : s.text.split(/[;.]\s+|,\s+(?:and|but|while)\s+/);
      for (const cl of clauses) for (const m of cl.match(ID_TOKEN) ?? []) {
        if (!businessIds.has(m) || m === r.data?.sourceRef) continue;
        if (col < 0 && SUPERSEDED.test(cl)) (superseded.get(m) ?? superseded.set(m, []).get(m)!).push(r.id);
        else parents.add(m);
      }
    }
    const caps = g.out(r.id, 'derives').filter((n) => n.kind === 'capability').map((n) => n.id);
    const sameCapability = [...new Set(caps.flatMap((cid) => g.in<RequirementData>(cid, 'derives').filter((x) => x.kind === 'requirement' && inPrimary(x) && x.data?.sourceRef).map((x) => x.data.sourceRef!)))];
    return { r, parents: [...parents].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })), sameCapability: sameCapability.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })) };
  });
  return { businessIds, detailing, traced: detailing.some((d) => d.parents.length), superseded };
}

function firstSentence(s: string, max = 180): string {
  const t = (s ?? '').trim();
  const m = /^(.+?[.!?])(\s|$)/.exec(t);
  const one = m ? m[1] : t;
  return one.length > max ? `${one.slice(0, max - 3).replace(/\s+\S*$/, '')}...` : one;
}

export function render(b: DocBuilder, g: Graph): void {
  const reqs = g.kind<RequirementData>('requirement');
  purpose(b, `This gap analysis lists what needs attention in the ${g.project.name} requirements before build: how the business and detailing documents trace to each other, unclear or untestable requirements, open conflicts, duplicates, and requirements not yet covered by stories or tests. Each requirement appears once, with all of its issues together.`);

  if (!reqs.length) {
    b.h('summary', 1, 'Summary');
    b.missing('reqs', 'No requirements have been extracted yet, so there is nothing to analyse.', NEXT_STEP.requirement);
    return;
  }

  const inScope = reqs.filter((r) => r.data?.priority !== 'wont');
  const scored = inScope.filter((r) => r.data?.quality);
  const unresolved = unresolvedRequirements(g);
  const conflicts = g.edges.filter((e) => e.type === 'conflicts');
  const openConflicts = conflicts.filter((e) => unresolved.get(e.from)?.conflicts.some((c) => c.other === e.to));
  const hasStories = g.kind('backlog').length > 0;
  const hasTests = g.kind('test').length > 0;
  const noStories = hasStories ? inScope.filter((r) => !storiesOf(g, r.id).length && r.data?.type !== 'assumption') : [];
  const noTests = hasTests ? inScope.filter((r) => !testsOf(g, r.id).length) : [];
  const mustNoNeg = hasTests ? inScope.filter((r) => r.data?.priority === 'must' && r.data?.type !== 'non-functional'
    && !testsOf(g, r.id).some((t) => (t as GraphNode<TestData>).data?.type === 'negative')) : [];
  const tr = traceability(g);
  const orphanDetail = tr.traced ? tr.detailing.filter((d) => !d.parents.length) : [];
  const parentIds = new Set(tr.detailing.flatMap((d) => d.parents));
  const childless = tr.traced ? [...tr.businessIds.entries()].filter(([id, rs]) => !parentIds.has(id) && rs.some((r) => r.data?.priority !== 'wont' && r.data?.type !== 'assumption')) : [];
  const assumedNodes = g.nodes.filter((n) => n.assumption && n.kind !== 'question');

  // ---- one issue list per requirement
  const issues = new Map<string, string[]>();
  const add = (id: string, text: string) => (issues.get(id) ?? issues.set(id, []).get(id)!).push(text);
  let glossaryAnswered = 0;
  let minorOnly = 0;
  for (const r of scored) {
    const q = r.data.quality!;
    const overall = q.overall ?? 100;
    if (overall < LOW_SCORE) add(r.id, `Quality score ${overall} is below ${LOW_SCORE}.`);
    const findings = (q.issues ?? []).filter((i) => i.dimension !== 'conflict' && i.dimension !== 'duplicate'); // conflicts and duplicates come from their links
    const kept = findings.filter((i) => {
      if (!definedTermsInNote(g, i.note).length) return true;
      glossaryAnswered++;
      return false;
    });
    // below 60 every finding is listed; up to 74 only the weakest dimension; from 75 the wording notes are minor and only counted
    const weakest = kept.slice().sort((a, c) => (q[a.dimension as 'ambiguity'] ?? 100) - (q[c.dimension as 'ambiguity'] ?? 100))[0];
    const shownFindings = overall < LOW_SCORE ? kept : overall < MINOR_SCORE ? (weakest ? [weakest] : []) : [];
    if (kept.length && !shownFindings.length) minorOnly++;
    for (const i of shownFindings) add(r.id, `${cap(i.dimension)}: ${firstSentence(plainWords(i.note))}`);
  }
  // a business requirement and the requirement that details it say the same thing on purpose: not duplicates
  const detailOf = new Map(tr.detailing.map((d) => [d.r.id, new Set(d.parents)]));
  const isDetailPair = (a: string, c: string) => {
    const ra = g.get<RequirementData>(a), rc = g.get<RequirementData>(c);
    return !!(detailOf.get(a)?.has(rc?.data?.sourceRef ?? '') || detailOf.get(c)?.has(ra?.data?.sourceRef ?? ''));
  };
  const allDups = g.edges.filter((e) => e.type === 'duplicates');
  const detailPairs = allDups.filter((e) => isDetailPair(e.from, e.to));
  const dups = allDups.filter((e) => !detailPairs.includes(e));
  for (const e of dups) add(e.to, `May duplicate ${e.from}.`);
  for (const r of inScope) {
    const p = provenanceOf(g, r);
    if (p === 'stated-assumption') add(r.id, `${PROVENANCE_TEXT[p]}: confirm before build.`);
  }
  for (const d of orphanDetail) add(d.r.id, `No business parent in the BRD${d.sameCapability.length ? ` (same capability as ${d.sameCapability.slice(0, 6).join(', ')}${d.sameCapability.length > 6 ? ' and others' : ''})` : ''}: confirm scope.`);
  if (!tr.traced) for (const d of tr.detailing) add(d.r.id, `${PROVENANCE_TEXT['not-in-primary']}.`);
  const issueRows = inScope.filter((r) => issues.get(r.id)?.length);

  // ---- summary
  b.h('summary', 1, 'Summary');
  b.table('summary', ['Check', 'Findings', 'Where'], [
    { cells: ['Requirements analysed (won\'t-have scope statements excluded)', inScope.length, `${reqs.length - inScope.length} won't-have`] },
    { cells: ['Requirements with a quality issue', issueRows.length, 'Requirement Issues'] },
    { cells: ['Open conflicts', openConflicts.length, 'Conflicts'] },
    { cells: ['Settled conflicts', conflicts.length - openConflicts.length, 'Conflicts'] },
    { cells: ['Requirements resting on a blocking question that is open or only assumed', [...unresolved.values()].filter((u) => u.questions.length).length, 'Blocking Questions'] },
    { cells: ['Blocking questions not settled (open or only assumed)', g.kind<QuestionData>('question').filter((q) => isBlockingQuestion(g, q)).length, 'Blocking Questions'] },
    { cells: ['Possible duplicate pairs', dups.length, 'Duplicates'] },
    { cells: ['Layout fields no requirement or mapping covers', g.kind<DataElementData>('data-element').filter((d) => !fieldCovered(g, d)).length, 'Layout Fields'] },
    { cells: ['Scored below ' + LOW_SCORE, scored.length ? scored.filter((r) => (r.data.quality!.overall ?? 100) < LOW_SCORE).length : 'Not scored yet', 'Requirement Issues'] },
    { cells: ['Business requirements with no detailing requirement', tr.traced ? childless.length : 'Not applicable: no detailing document traces to the BRD', 'Traceability'] },
    { cells: ['Detailing requirements with no business parent', tr.traced ? orphanDetail.length : tr.detailing.length ? `${tr.detailing.length} cited only outside the BRD` : 'None', 'Traceability'] },
    { cells: ['Requirements without stories', hasStories ? noStories.length : 'No stories yet', 'Coverage'] },
    { cells: ['Requirements without tests', hasTests ? noTests.length : 'No tests yet', 'Coverage'] },
    { cells: ['Must-haves without a negative test', hasTests ? mustNoNeg.length : 'No tests yet', 'Coverage'] },
    { cells: ['Items not supported by a source sentence', assumedNodes.length, 'Coverage'] },
  ]);
  if (glossaryAnswered) b.p('summary-glossary', `${plural(glossaryAnswered, 'quality finding')} called a term undefined that the BRD's own glossary defines; ${glossaryAnswered === 1 ? 'it is' : 'they are'} left out. The definitions are in the Glossary document.`);

  // ---- traceability
  b.h('traceability', 1, 'Traceability Between Source Documents');
  if (!tr.detailing.length) {
    b.p('trace-none', 'Every requirement is cited from the BRD itself; no supporting document adds requirements of its own.', { refs: reqs.map((r) => r.id), assumption: false });
  } else if (!tr.traced) {
    b.p('trace-untraced', `${plural(tr.detailing.length, 'requirement')} ${tr.detailing.length === 1 ? 'is' : 'are'} cited only from a supporting document, and that document names no BRD parent for ${tr.detailing.length === 1 ? 'it' : 'them'}. Confirm with the business that ${tr.detailing.length === 1 ? 'it is' : 'they are'} in scope: ${tr.detailing.map((d) => `${d.r.id} (${sourceIdText(g, d.r)})`).join(', ')}.`, { refs: tr.detailing.map((d) => d.r.id), assumption: true });
  } else {
    const tracedCount = tr.detailing.length - orphanDetail.length;
    b.p('trace-summary', `${plural(tr.detailing.length, 'requirement')} come from a document that details the BRD; ${tracedCount} name the BRD requirement they detail, so they are in scope through their parent. ${tr.businessIds.size} BRD requirement ids are in scope for tracing.`, { refs: tr.detailing.map((d) => d.r.id), assumption: false });
    b.h('trace-childless', 2, 'Business requirements with no detailing requirement');
    if (childless.length) {
      b.table('trace-childless', ['BRD id', 'Requirements', 'Statement', 'Note'], childless.map(([id, rs]) => ({ cells: [id, rs.map((r) => r.id).join(', '), firstSentence(rs[0].data?.statement ?? rs[0].title),
        tr.superseded.has(id) ? `Named only as superseded, by ${tr.superseded.get(id)!.join(', ')}; no decision is recorded` : 'Not detailed'], refs: [...rs.map((r) => r.id), ...(tr.superseded.get(id) ?? [])] })));
      b.p('trace-childless-note', 'These are built straight from the BRD wording. Confirm with the author of the detailing document whether each needs a detailed requirement or is fully specified as written.', { assumption: false });
    } else b.p('trace-childless-none', 'Every BRD requirement is detailed by at least one requirement in the detailing document.', { assumption: false });
    b.h('trace-orphans', 2, 'Detailing requirements with no business parent');
    if (orphanDetail.length) {
      b.table('trace-orphans', ['ID', 'Source id', 'Requirement', 'Same capability as'], orphanDetail.map((d) => ({
        cells: [d.r.id, sourceIdText(g, d.r), firstSentence(d.r.data?.statement ?? d.r.title), d.sameCapability.length ? d.sameCapability.join(', ') : 'No capability shared'], nodes: [d.r],
      })));
      b.p('trace-orphans-note', 'These come from the detailing document without naming a BRD requirement. Confirm with the business that each is in scope; the capability column shows the BRD requirements they most likely support.', { assumption: false });
    } else b.p('trace-orphans-none', 'Every detailing requirement names the BRD requirement it details.', { assumption: false });
  }

  // ---- issues
  b.h('issues', 1, 'Requirement Issues');
  if (!issueRows.length) b.p('issues-none', 'No requirement has an open issue.', { refs: inScope.map((r) => r.id), assumption: false });
  else {
    b.p('issues-intro', `${plural(issueRows.length, 'requirement')} of ${inScope.length} ${issueRows.length === 1 ? 'has' : 'have'} at least one quality issue (unclear or untestable wording, a low score, a possible duplicate, a stated assumption or no business parent). Conflicts, blocking questions and coverage are shown in their own sections. Quality findings are shortened to their first sentence: all of them for a score below ${LOW_SCORE}, the weakest one for a score below ${MINOR_SCORE}.${minorOnly ? ` ${plural(minorOnly, 'requirement')} scoring ${MINOR_SCORE} or more ${minorOnly === 1 ? 'has' : 'have'} only minor wording notes, which are not listed.` : ''}`, { assumption: false });
    b.table('issues', ['ID', 'Source id', 'Requirement', 'Score', 'Issues'], issueRows.map((r) => ({
      cells: [r.id, sourceIdText(g, r), firstSentence(r.data?.statement ?? r.title, 160), r.data?.quality?.overall ?? 'Not scored', issues.get(r.id)!.map((x, i) => `${i + 1}. ${x}`).join(' ')],
      nodes: [r],
    })));
  }

  // ---- blocking questions: one line per question rather than one per requirement
  // every unsettled blocking question (the shared definition), open or only assumed, with what it holds up
  const blockingQs = g.kind<QuestionData>('question').filter((q) => isBlockingQuestion(g, q))
    .map((q) => ({ q, reqs: g.in(q.id, 'raises').filter((n) => n.kind === 'requirement').map((n) => n.id).sort((a, c) => a.localeCompare(c, 'en', { numeric: true })) }))
    .sort((a, c) => c.reqs.length - a.reqs.length || a.q.id.localeCompare(c.q.id, 'en', { numeric: true }));
  b.h('blocking', 1, 'Blocking Questions');
  if (blockingQs.length) {
    const open = blockingQs.filter((x) => questionState(x.q) === 'open').length;
    b.p('blocking-intro', `${plural(blockingQs.length, 'blocking question')} ${blockingQs.length === 1 ? 'is' : 'are'} not settled: ${open} still open and ${blockingQs.length - open} accepted only as working assumptions. Together they hold up ${plural(new Set(blockingQs.flatMap((x) => x.reqs)).size, 'requirement')}. Each question is listed once, with the requirements it holds up.`, { assumption: false });
    b.table('blocking', ['Question', 'Addressed to', 'Status', 'Why it blocks', 'Requirements held up', 'Requirements'], blockingQs.map(({ q, reqs: rs }) => ({
      cells: [q.id, roleOrUnassigned(q.data?.addressedTo), questionStatus(q, g).text, questionImpact(g, q).reason || 'Raised as blocking', rs.length, rs.length ? rs.join(', ') : 'None linked'],
      refs: [q.id, ...rs], assumption: false,
    })));
  } else b.p('blocking-none', 'No blocking question is open or only assumed.', { assumption: false });

  // ---- conflicts
  b.h('conflicts', 1, 'Conflicts');
  if (conflicts.length) {
    if (openConflicts.length) b.callout('conflicts-open', 'question', `${plural(openConflicts.length, 'conflict')} ${openConflicts.length === 1 ? 'is' : 'are'} still open and must be settled before the requirements involved are built: ${openConflicts.map((e) => `${e.from} and ${e.to}`).join('; ')}.`, [...new Set(openConflicts.flatMap((e) => [e.from, e.to]))]);
    b.table('conflicts', ['Requirement', 'Conflicts with', 'Why they conflict', 'Status'], conflicts.map((e) => {
      const open = openConflicts.includes(e);
      const qs = g.out<QuestionData>(e.from, 'raises').filter((q) => q.kind === 'question' && g.out(e.to, 'raises').some((x) => x.id === q.id));
      const status = open
        ? `Open: ${qs.length ? qs.map((q) => `${q.id} ${statusPhrase(g, q.id)}`).join('; ') : 'no question settles it yet'}`
        : `Settled: ${qs.map((q) => `${q.id} ${questionStatus(q, g).text.charAt(0).toLowerCase()}${questionStatus(q, g).text.slice(1)}`).join('; ')}`;
      return { cells: [label(g.get(e.from)!), label(g.get(e.to)!), plainWords(e.note ?? ''), status], nodes: [g.get(e.from)!, g.get(e.to)!], refs: qs.map((q) => q.id) };
    }));
  } else b.p('conflicts-none', 'No conflicting requirements have been found.', { assumption: false });

  b.h('duplicates', 1, 'Duplicates');
  if (dups.length) {
    b.table('duplicates', ['Requirement', 'Duplicates', 'Note', 'Action'], dups.map((e) => ({
      cells: [`${e.from} (${sourceIdText(g, g.get<RequirementData>(e.from)!)})`, `${e.to} (${sourceIdText(g, g.get<RequirementData>(e.to)!)})`, plainWords(e.note ?? ''), 'Merge, or keep both and record why'], nodes: [g.get(e.from)!, g.get(e.to)!],
    })));
  } else b.p('duplicates-none', 'No duplicate requirements have been found.', { assumption: false });
  if (detailPairs.length) b.p('duplicates-detail', `${plural(detailPairs.length, 'further pair')} ${detailPairs.length === 1 ? 'was' : 'were'} marked as possible duplicates but ${detailPairs.length === 1 ? 'is' : 'are'} a business requirement and the requirement that details it, which is intended, so ${detailPairs.length === 1 ? 'it is' : 'they are'} not listed: ${detailPairs.map((e) => `${e.from} and ${e.to}`).join('; ')}.`, { refs: detailPairs.flatMap((e) => [e.from, e.to]), assumption: false });

  // ---- layout fields no requirement covers
  const des = g.kind<DataElementData>('data-element');
  const uncovered = des.filter((d) => !fieldCovered(g, d));
  b.h('fields', 1, 'Layout Fields No Requirement or Mapping Covers');
  if (!des.length) b.p('fields-none', 'No file layout has been designed yet, so field coverage cannot be checked.', { assumption: false });
  else if (uncovered.length) {
    b.p('fields-intro', `${plural(uncovered.length, 'field')} of ${des.length} in the designed layout ${uncovered.length === 1 ? 'has' : 'have'} no requirement behind ${uncovered.length === 1 ? 'it' : 'them'}. Confirm with the business whether each is needed and what rule applies, or remove it.`, { assumption: false });
    b.table('fields', ['ID', 'Field', 'Record', 'Required in the layout', 'Description'], uncovered.map((d) => ({
      cells: [d.id, d.data?.name ?? d.title, d.data?.record ?? '', d.data?.required ? 'Yes' : 'No', firstSentence(plainWords(d.data?.description ?? ''), 140)], nodes: [d],
    })));
  } else b.p('fields-all', 'Every field in the designed layout is backed by at least one requirement.', { assumption: false });

  // ---- coverage
  b.h('coverage', 1, 'Coverage');
  const ids = (rs: { id: string }[]) => rs.map((r) => r.id).join(', ');
  const cov: { text: string; refs: string[] }[] = [];
  if (!hasStories) cov.push({ text: `No stories exist yet, so story coverage cannot be checked. ${NEXT_STEP.backlog}`, refs: [] });
  else cov.push({ text: noStories.length ? `${plural(noStories.length, 'requirement')} with no story: ${ids(noStories)}.` : 'Every requirement is built by at least one story.', refs: noStories.map((r) => r.id) });
  if (!hasTests) cov.push({ text: `No tests exist yet, so test coverage cannot be checked. ${NEXT_STEP.test}`, refs: [] });
  else {
    cov.push({ text: noTests.length ? `${plural(noTests.length, 'requirement')} with no test: ${ids(noTests)}.` : 'Every requirement is verified by at least one test.', refs: noTests.map((r) => r.id) });
    cov.push({ text: mustNoNeg.length ? `${plural(mustNoNeg.length, 'must-have requirement')} with no negative test: ${ids(mustNoNeg)}.` : 'Every must-have requirement has a negative test.', refs: mustNoNeg.map((r) => r.id) });
  }
  const byKind = new Map<string, string[]>();
  for (const n of assumedNodes) (byKind.get(n.kind) ?? byKind.set(n.kind, []).get(n.kind)!).push(n.id);
  cov.push({ text: assumedNodes.length ? `${plural(assumedNodes.length, 'item')} ${assumedNodes.length === 1 ? 'is' : 'are'} not supported by a source sentence and need${assumedNodes.length === 1 ? 's' : ''} confirmation: ${listText([...byKind.entries()].map(([k, v]) => `${plural(v.length, KIND_NAME[k] ?? k.replace(/-/g, ' '))}${v.length <= 12 ? ` (${v.join(', ')})` : ''}`))}.` : 'Every item is supported by at least one source sentence.', refs: [] });
  b.list('coverage', cov.map((c) => ({ text: c.text, refs: c.refs, assumption: c.refs.length > 0 && c.refs.every((id) => g.get(id)?.assumption) ? true : undefined })));
}

function statusPhrase(g: Graph, qid: string): string {
  const q = g.get<QuestionData>(qid);
  if (!q) return 'not found';
  const st = questionState(q);
  if (st === 'open') return 'is still open';
  if (st === 'assumed') return /no position/.test(questionStatus(q, g).text) ? 'is accepted only as a working assumption, with no position recorded' : `is accepted only as a working assumption (${questionStatus(q, g).text.replace(/^Assumed: /, '')})`;
  return 'is answered';
}
