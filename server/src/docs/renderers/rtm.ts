import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import type { GraphNode, RequirementData, TestData } from '../../../../shared/types.ts';
import { purpose, PRODUCED_BY, moscow, testsOf, storiesOf } from './common.ts';
import { cap, plural } from '../builder.ts';
import { signalFor, signalLabel, provenanceOf, notTestableReason, sourceIdText, type NodeSignal } from '../signals.ts';
import { resultView, resultKeyText, hintLastTable, isStatedAssumption, sortById, traceStatus, TRACE_MEANING, type TraceKey, runFiguresText, evidenceMode, flakyTestIds } from './testing-common.ts';
import { REFERENCE_RUN_NOTICE } from '../../results/dashboard.ts';

/**
 * The honest coverage status of a requirement: out of scope (Won't have), resting on an unresolved conflict or an
 * open or assumed blocking question, a missing story or test, not testable as written, or covered.
 */
export function coverageStatus(g: Graph, r: GraphNode<RequirementData>, st: GraphNode[], ts: GraphNode[]): { status: string; covered: boolean; signal?: NodeSignal; why?: string } {
  if (r.data?.priority === 'wont') return { status: 'Out of scope', covered: false, why: "It is a Won't-have requirement for this release." };
  const signal = signalFor(g, r.id);
  if (signal) return { status: signalLabel(signal), covered: false, signal };
  if (!st.length || !ts.length) return { status: !st.length && !ts.length ? 'No stories or tests' : !st.length ? 'No stories' : 'No tests', covered: false };
  const nt = notTestableReason(g, r);
  if (nt) return { status: 'Not testable as written', covered: false, why: `${cap(nt)}.` };
  return { status: 'Covered', covered: true };
}

export function resultLabel(g: Graph, testId: string): string {
  const r = g.results.get(testId);
  return r ? cap(r.status) : 'Not run';
}

// ---------- trace status: one definition, shared with the release documents ----------

export { traceStatus, TRACE_MEANING, isRequirementVerified, type TraceKey, type TraceStatus } from './testing-common.ts';
const TRACE_ORDER: TraceKey[] = ['failing', 'flaky', 'not-run', 'not-testable', 'unconfirmed', 'passing', 'not-covered', 'out-of-scope'];

// ---------- lineage: the business requirement a detailed requirement traces to ----------

const TRACE_HEADER = /^(?:traces? to|trace(?:s|ability)?|parent(?: requirement| id)?|business requirements?(?: id| ref)?|br(?: id| ref| no\.?)?|source requirement|derived from|related (?:br|business requirements?)|satisfies|refines|realises|realizes)$/i;
const ID_RE = /\b[A-Z][A-Z0-9]{0,7}-\d+(?:\.\d+)*\b/g;

/** Parent ids a requirement's cited source rows name in a "Traces to" (or similar) column. */
export function parentRefs(g: Graph, r: GraphNode<RequirementData>): string[] {
  const out = new Set<string>();
  const own = r.data?.sourceRef?.trim();
  for (const c of r.citations ?? []) {
    const s = g.sources.sentence(c.sentenceId);
    const tbl = s?.table;
    if (tbl) {
      tbl.headers.forEach((h, i) => { if (TRACE_HEADER.test(h.trim())) for (const m of (tbl.cells[i] ?? '').match(ID_RE) ?? []) out.add(m); });
    } else {
      const text = s?.text ?? c.quote ?? '';
      const m = /\btraces? to:\s*([^;]+)/i.exec(text);
      if (m) for (const id of m[1].match(ID_RE) ?? []) out.add(id);
    }
  }
  if (own) out.delete(own);
  return [...out].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}

function primaryCited(g: Graph, r: GraphNode): boolean {
  const ids = g.sources.primaryVersionIds;
  return !ids.size || r.citations.some((c) => ids.has(c.sentenceId.slice(0, c.sentenceId.lastIndexOf(':'))));
}

const QTY = /\b(\d+(?:\.\d+)?)(?:st|nd|rd|th)?\s+(calendar days?|business days?|working days?|days?|minutes?|hours?|weeks?|months?|seconds?|years?)\b((?:\s+[a-z]+){0,3})/gi;

/** Figures stated for the same thing ("10th calendar day after quarter end") keyed by unit and the words that follow. */
function figures(text: string): Map<string, Set<string>> {
  const m = new Map<string, Set<string>>();
  for (const x of text.matchAll(QTY)) {
    const unit = x[2].toLowerCase().replace(/s$/, '');
    const ctx = (x[3] ?? '').toLowerCase().trim().split(/\s+/).filter(Boolean).slice(0, 3).join(' ');
    if (!ctx) continue;
    const k = `${unit} ${ctx}`;
    (m.get(k) ?? m.set(k, new Set()).get(k)!).add(x[1]);
  }
  return m;
}

/** A figure a detailed requirement states differently from its business requirement, as "10th calendar day versus 15th in REQ-026". */
export function figureConflicts(child: GraphNode<RequirementData>, parents: GraphNode<RequirementData>[]): { parent: string; text: string }[] {
  const out: { parent: string; text: string }[] = [];
  const mine = figures(child.data?.statement ?? child.title);
  for (const p of parents) {
    const theirs = figures(p.data?.statement ?? p.title);
    for (const [k, vs] of mine) {
      const ws = theirs.get(k);
      if (ws && ![...vs].some((v) => ws.has(v))) out.push({ parent: p.id, text: `${[...vs].join('/')} versus ${[...ws].join('/')} (${k})` });
    }
  }
  return out;
}

export function render(b: DocBuilder, g: Graph): void {
  const reqs = g.kind<RequirementData>('requirement');
  purpose(b, `This traceability matrix links every requirement of ${g.project.name} to the business requirement it details, the stories that build it, the tests that verify it and the latest result of each test, so coverage gaps are visible before release.`);
  if (!reqs.length) {
    b.missing('rtm', 'No requirements have been extracted yet, so there is nothing to trace.', PRODUCED_BY.requirement);
    return;
  }
  const allTests = g.kind<TestData>('test');
  const parentsOf = new Map(reqs.map((r) => [r.id, parentRefs(g, r)] as const));
  const lineage = [...parentsOf.values()].some((p) => p.length > 0);
  const bySourceRef = new Map<string, GraphNode<RequirementData>[]>();
  for (const r of reqs) { const k = r.data?.sourceRef?.trim(); if (k) (bySourceRef.get(k) ?? bySourceRef.set(k, []).get(k)!).push(r); }
  const parentText = (r: GraphNode<RequirementData>) => {
    const ps = parentsOf.get(r.id)!;
    if (!ps.length) return primaryCited(g, r) ? 'None (top level)' : 'None found';
    return ps.map((p) => { const ns = bySourceRef.get(p) ?? []; return ns.length ? `${p} (${ns.map((n) => n.id).join(', ')})` : p; }).join('; ');
  };

  const rows = reqs.map((r) => {
    const st = storiesOf(g, r.id);
    const ts = testsOf(g, r.id);
    const ts2 = traceStatus(g, r, ts, st);
    const assumed = isStatedAssumption(r);
    const signal = signalFor(g, r.id);
    const prov = provenanceOf(g, r);
    const noParentOutsideBrd = prov === 'not-in-primary' && !parentsOf.get(r.id)!.length;
    const results = ts.length ? ts.map((t) => `${t.id}: ${resultView(g, t).label}`).join('; ') : 'No tests';
    // an open conflict with the business requirement this one details
    const parentReqs = parentsOf.get(r.id)!.flatMap((p) => bySourceRef.get(p) ?? []).map((n) => n.id);
    const edgeConflicts = g.edges.filter((e) => e.type === 'conflicts' && ((e.from === r.id && parentReqs.includes(e.to)) || (e.to === r.id && parentReqs.includes(e.from))))
      .map((e) => ({ parent: e.from === r.id ? e.to : e.from, text: e.note ?? 'recorded conflict' }));
    const figs = figureConflicts(r, parentReqs.map((id) => g.get<RequirementData>(id)).filter((n): n is GraphNode<RequirementData> => !!n));
    const pcs = [...edgeConflicts, ...figs.filter((f) => !edgeConflicts.some((e) => e.parent === f.parent))];
    const parentConflicts = [...new Set(pcs.map((c) => c.parent))].sort();
    const status = pcs.length ? `${ts2.label}; conflicts with its business requirement: ${pcs.map((c) => `${c.parent}, ${c.text}`).join('; ')}` : ts2.label;
    return {
      r, st, ts, status: ts2, assumed, signal, noParentOutsideBrd, parentConflicts,
      row: {
        cells: [r.id, sourceIdText(g, r), lineage ? parentText(r) : undefined, r.data?.statement ?? r.title,
          assumed ? `${moscow(r.data?.priority)} (stated as an assumption)` : r.assumption && !r.citations.length ? `${moscow(r.data?.priority)} (inferred; not in the source)` : moscow(r.data?.priority),
          st.map((s) => s.id).join(', ') || 'None', ts.map((t) => t.id).join(', ') || 'None', results, status].filter((_, i) => lineage || i !== 2) as string[],
        // the "(assumption)" marker means only "stated as an assumption in the source"; an unconfirmed value is said in the status
        // or a requirement inferred with no source sentence at all
        assumption: assumed || (r.assumption && !r.citations.length) || undefined,
      },
    };
  });

  // ---------- summary ----------
  b.h('summary', 1, 'Coverage summary');
  const count = (k: TraceKey) => rows.filter((x) => x.status.key === k).length;
  const views = allTests.map((t) => resultView(g, t));
  const real = views.filter((v) => v.status).length;
  const refOnly = views.filter((v) => v.reference && !v.status).length;
  const isAre = (n: number) => `${n} ${n === 1 ? 'is' : 'are'}`;
  const hasHave = (n: number) => `${n} ${n === 1 ? 'has' : 'have'}`;
  // One source for every count of untestable requirements: the summary, the status table and the gaps list.
  const notTestable = rows.filter((x) => x.status.notTestable);
  const figures = runFiguresText(g);
  const unconfAll = rows.filter((x) => x.status.key !== 'out-of-scope' && (x.status.questions.length || x.status.conflicts.length || x.status.label.includes('expected value unconfirmed') || x.status.key === 'unconfirmed')).length;
  b.p('summary', `${plural(reqs.length, 'requirement')} ${reqs.length === 1 ? 'is' : 'are'} traced. ${isAre(count('passing'))} verified (passed in a real run with the expected value confirmed), ${hasHave(count('failing'))} a failing or blocked test, ${hasHave(count('flaky'))} a flaky test, ${isAre(count('not-run'))} not run yet, ${count('not-testable') ? `${isAre(count('not-testable'))} run and passed but not testable as written, ` : ''}${isAre(count('unconfirmed'))} passed but with the expected value not agreed, ${hasHave(count('not-covered'))} no test and ${isAre(count('out-of-scope'))} out of scope. Across all of them, ${unconfAll} rest on an expected value that is not yet confirmed${notTestable.length ? ` and ${notTestable.length} ${notTestable.length === 1 ? 'is' : 'are'} not testable as written` : ''}${(() => { const rf = rows.filter((x) => x.status.referenceFailures.length).length; return rf ? `; ${rf} ${rf === 1 ? 'has' : 'have'} a test whose reference result failed` : ''; })()}. ${allTests.length ? (figures ?? `${real} of ${plural(allTests.length, 'test')} ${real === 1 ? 'has' : 'have'} a result from a real run${refOnly ? `; ${refOnly} more ${refOnly === 1 ? 'has' : 'have'} only a reference result, which does not count` : ''}.`) : 'No tests have been written yet.'}`);
  const flakyRef = evidenceMode(g) === 'sample' ? flakyTestIds(g) : [];
  if (flakyRef.length) b.p('summary-flaky', `In the reference run, ${plural(flakyRef.length, 'test')} ${flakyRef.length === 1 ? 'is' : 'are'} flaky (${flakyRef.join(', ')}), as on the dashboard; they count as flaky only once a real run shows the same.`);
  b.table('status-key', ['Status', 'Requirements', 'What it means'], TRACE_ORDER.map((k) => ({ cells: k === 'not-testable'
    ? [TRACE_MEANING[k][0], String(notTestable.length), `${TRACE_MEANING[k][1]}${notTestable.length > count(k) ? ` Counted here whatever its run status, so ${notTestable.length - count(k) === 1 ? 'one of these is' : `${notTestable.length - count(k)} of these are`} also counted in another row.` : ''}`]
    : [TRACE_MEANING[k][0], String(count(k)), TRACE_MEANING[k][1]] })));
  hintLastTable(b, { sheet: 'Status summary' });
  const assumedRows = rows.filter((x) => x.assumed);
  if (assumedRows.length) b.callout('assumed', 'assumption', `${plural(assumedRows.length, 'statement')} ${assumedRows.length === 1 ? 'is' : 'are'} an assumption in the source documents, not an obligation the solution must meet: ${assumedRows.map((x) => x.r.id).join(', ')}. ${assumedRows.length === 1 ? 'It is' : 'They are'} shown with the priority the source gives, marked "stated as an assumption"; ${assumedRows.length === 1 ? 'its' : 'their'} tests check that the assumption still holds.`, assumedRows.map((x) => x.r.id));
  if (evidenceMode(g) === 'sample') b.callout('no-results', 'info', `${REFERENCE_RUN_NOTICE} Every covered requirement therefore shows "Not run", with the reference result beside it. ${PRODUCED_BY.results}`);
  else if (!real) b.callout('no-results', 'info', `No test has a result from a real run yet, so every covered requirement shows "Not run"${refOnly ? ' (reference results are shown beside it but do not count)' : ''}. ${PRODUCED_BY.results}`);
  const key = resultKeyText(g, allTests);
  if (key) b.callout('result-key', 'info', key);

  // ---------- matrix ----------
  b.h('matrix', 1, 'Traceability matrix');
  const cols = ['Requirement', 'Source id', 'Business parent', 'Statement', 'Priority', 'Stories', 'Tests', 'Latest results', 'Status'].filter((c) => lineage || c !== 'Business parent');
  b.table('rtm', cols, rows.map((x) => x.row));
  hintLastTable(b, { wide: true, sheet: 'Matrix', amber: 'the requirement is stated as an assumption in the source, or was inferred with no source sentence; the Priority column says which', amberMark: 'assumption or inferred' });

  // ---------- lineage ----------
  b.h('lineage', 1, 'Business requirements and their detailed requirements');
  if (lineage) {
    const tracedTo = new Set([...parentsOf.values()].flat());
    const primaryBusiness = reqs.filter((r) => primaryCited(g, r) && !parentsOf.get(r.id)!.length && r.data?.priority !== 'wont' && !isStatedAssumption(r) && r.data?.type !== 'constraint');
    const noDetail = new Map<string, GraphNode<RequirementData>[]>();
    for (const r of primaryBusiness) { const k = r.data?.sourceRef?.trim(); if (k && !tracedTo.has(k)) (noDetail.get(k) ?? noDetail.set(k, []).get(k)!).push(r); }
    const orphans = sortById(reqs.filter((r) => !primaryCited(g, r) && !parentsOf.get(r.id)!.length && r.data?.priority !== 'wont'));
    const unknownParents = [...tracedTo].filter((p) => !bySourceRef.has(p)).sort((a, c) => a.localeCompare(c, 'en', { numeric: true }));
    const detailed = reqs.filter((r) => parentsOf.get(r.id)!.length).length;
    b.p('lineage', `${detailed} requirements name the business requirement they detail (a "traces to" column in the source). The business parent column of the matrix shows it. Detailed requirements that trace to a business requirement are in scope through their parent and are not flagged for scope.`);
    if (noDetail.size) {
      b.p('no-detail-h', `Business requirements with no detailed requirement (${noDetail.size}): the detailed specification does not trace to these, so their detail rests on the business wording alone.`);
      b.list('no-detail', [...noDetail].sort((a, c) => a[0].localeCompare(c[0], 'en', { numeric: true })).map(([ref, ns]) => ({ text: `${ref} (${ns.map((n) => n.id).join(', ')}): ${ns[0].data?.statement ?? ns[0].title}` })));
    } else b.p('no-detail-none', 'Every business requirement in scope has at least one detailed requirement tracing to it.');
    if (orphans.length) {
      b.p('orphans-h', `Requirements with no business parent (${orphans.length}): they come from a supporting document and name no business requirement. To be confirmed by the business analyst: each needs a parent, or a decision that it is in scope on its own.`);
      b.list('orphan-reqs', orphans.map((r) => ({ text: `${r.id}${r.data?.sourceRef ? ` (${r.data.sourceRef})` : ''}: ${r.data?.statement ?? r.title}`, assumption: isStatedAssumption(r) || undefined })));
    } else b.p('orphans-none', 'Every requirement from a supporting document names a business parent.');
    if (unknownParents.length) b.callout('unknown-parents', 'question', `To be confirmed by the business analyst: ${unknownParents.join(', ')} ${unknownParents.length === 1 ? 'is' : 'are'} named as a parent but no requirement with that id was found.`);
  } else {
    const outside = sortById(rows.filter((x) => x.noParentOutsideBrd).map((x) => x.r));
    b.p('lineage-none', 'The source documents give no parent business requirement for any requirement (no "traces to" column), so each requirement is traced by its own source id.');
    if (outside.length) {
      b.p('outside-h', `Requirements found only in a supporting document, not in the primary document (${outside.length}). To be confirmed by the business analyst: in scope or not.`);
      b.list('outside', outside.map((r) => ({ text: `${r.id}${r.data?.sourceRef ? ` (${r.data.sourceRef})` : ''}: ${r.data?.statement ?? r.title}`, assumption: isStatedAssumption(r) || undefined })));
    }
  }

  // ---------- unagreed values ----------
  const resting = rows.filter((x) => x.signal);
  if (resting.length) {
    b.h('resting', 1, 'Requirements resting on an open question or conflict');
    b.p('resting', 'A passed test does not settle these requirements: the figure or rule they test is not agreed yet. Their stories and tests inherit the same status until the question is answered.');
    b.table('resting', ['Requirement', 'Source id', 'Question or conflict', 'What is assumed'], resting.map((x) => {
      const s = x.signal!;
      const what = s.conflicts.map((c) => `Conflicts with ${c.other}${c.note ? `: ${c.note}` : ''}`)
        .concat(s.questions.map((q) => `${q.id}: ${q.question}`)).join(' ');
      const assumed = s.questions.length ? s.questions.map((q) => `${q.id}: ${q.state === 'open' ? 'still open' : q.assumed ?? 'no value stated'}`).join('; ') : 'Nothing agreed yet';
      return { cells: [x.r.id, sourceIdText(g, x.r), what, assumed], assumption: x.assumed || undefined };
    }));
    hintLastTable(b, { sheet: 'Open questions', amber: 'the requirement is stated as an assumption in the source documents', amberMark: 'stated assumption' });
  }

  // ---------- gaps ----------
  b.h('gaps', 1, 'Gaps');
  const gaps = rows.filter((x) => x.status.key === 'not-covered' || x.status.notTestable);
  if (gaps.length) {
    b.list('gaps', sortById(gaps.map((x) => ({ id: x.r.id, x }))).map(({ x }) => ({
      text: `${x.r.id} (${sourceIdText(g, x.r)}, ${moscow(x.r.data?.priority)}): ${x.status.label.charAt(0).toLowerCase()}${x.status.label.slice(1)}. ${x.r.data?.statement ?? x.r.title}`,
      assumption: x.assumed || undefined,
    })));
  } else {
    b.p('gaps-none', 'Every requirement in scope has at least one test and is testable as written.');
  }
  const outOfScope = rows.filter((x) => x.status.key === 'out-of-scope');
  if (outOfScope.length) b.p('out-of-scope', `Out of scope for this release (Won't have): ${outOfScope.map((x) => x.r.id).join(', ')}.`);
  const mustGaps = gaps.filter((x) => x.r.data?.priority === 'must' && !x.ts.length && !x.assumed);
  if (mustGaps.length) b.callout('must-gaps', 'risk', `${plural(mustGaps.length, 'must-have requirement')} ${mustGaps.length === 1 ? 'has' : 'have'} no test: ${mustGaps.map((x) => x.r.id).join(', ')}. The release exit criteria require every must-have requirement to be covered.`, mustGaps.map((x) => x.r.id));
  const failing = allTests.filter((t) => ['failed', 'blocked'].includes(resultView(g, t).status ?? ''));
  if (failing.length) b.callout('failing', 'risk', `Tests failing or blocked in a real run: ${failing.map((t) => `${t.id} (${resultView(g, t).label.toLowerCase()})`).join(', ')}.`, failing.map((t) => t.id));
  const refFailing = allTests.filter((t) => { const v = resultView(g, t); return !v.status && v.reference && (v.recorded === 'failed' || v.recorded === 'blocked'); });
  if (refFailing.length) b.callout('ref-failing', 'risk', `Tests whose reference result failed (not yet run on the delivered system): ${refFailing.map((t) => t.id).join(', ')}. Their requirements show "reference result failed" in the status.`, refFailing.map((t) => t.id));
  const pc = rows.filter((x) => x.parentConflicts.length);
  if (pc.length) b.callout('parent-conflicts', 'risk', `Detailed requirements in open conflict with the business requirement they detail: ${pc.map((x) => `${x.r.id} with ${x.parentConflicts.join(', ')}`).join('; ')}. To be confirmed by the business analyst which one stands; the status column gives the figures.`, pc.flatMap((x) => [x.r.id, ...x.parentConflicts]));
  const orphans = allTests.filter((t) => !g.out(t.id, 'verifies').length);
  if (orphans.length) {
    b.h('orphans', 2, 'Tests without a requirement');
    b.list('orphans', orphans.map((t) => ({ text: `${t.id} ${t.title}`, nodes: [t as GraphNode] })));
  }
}
