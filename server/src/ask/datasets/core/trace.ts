// Coverage, gaps, and what an item leads to or came from.
import type { AskBlock } from '../../../../../shared/ask.ts';
import type { GraphNode, NodeKind, RequirementData, Trace } from '../../../../../shared/types.ts';
import { requirementsOf } from '../../../docs/graph.ts';
import { staleWalk } from '../../../pipeline/ripple.ts';
import { bars, clip, items, pct, plural, ring, screenRef, stats, table, words } from '../../lib.ts';
import type { Dataset } from '../../types.ts';
import { gist } from './items.ts';
import { storyList } from './overview.ts';
import { KIND_MANY, bestHits, byId, countOf, dataset, findIds, itemOf, lineOf, limitOf, missingText, moscowWord, none, norm, pick, refsOf, rowsText, search, type Snap } from './snap.ts';

export interface GapFacts { counted: number; withStories: number; withTests: number; noTest: GraphNode[]; noBacklog: GraphNode[]; assumptions: number; obligations: number; wont: number; aside: string }
/**
 * The coverage map's own counts. Won't-have requirements, stated assumptions and obligations on other parties are left
 * out of the counts and of the gap lists alike, and `aside` says so wherever a figure is shown.
 */
export function gapFacts(s: Snap): GapFacts {
  const c = s.cov(); const own = c.rows.filter((r) => !r.group); const get = (ids: string[]) => ids.map((id) => s.g.get(id)!).filter(Boolean).sort(byId);
  const group = (k: string) => c.rows.filter((r) => r.group === k).reduce((t, r) => t + r.requirements, 0);
  const assumptions = group('assumption'); const obligations = group('third-party'); const wont = c.totals.outOfScope;
  const parts = [wont && `${wont} won't-have`, assumptions && `${assumptions} stated as ${assumptions === 1 ? 'an assumption' : 'assumptions'}`, obligations && `${obligations} that another party must meet`].filter(Boolean) as string[];
  return {
    counted: c.totals.requirements, withStories: c.totals.withStories, withTests: c.totals.withTests, noTest: get(own.flatMap((r) => r.gaps.noTest)), noBacklog: get(own.flatMap((r) => r.gaps.noStory)), assumptions, obligations, wont,
    aside: parts.length ? `${parts.join(', ').replace(/, ([^,]*)$/, ' and $1')} ${wont + assumptions + obligations === 1 ? 'is' : 'are'} left out.` : '',
  };
}
/** Tests that check no live requirement, and stories with no live requirement behind them or behind anything above them. */
export function orphanFacts(s: Snap): { tests: { n: GraphNode; reason: string }[]; stories: GraphNode[] } {
  return { tests: s.cov().orphanTests.map((t) => ({ n: s.g.get(t.testId)!, reason: t.reason })), stories: storyList(s).filter((n) => !requirementsOf(s.g, n.id).length) };
}

const safe = (t: string, n = 48) => clip(t.replace(/["'`\[\]{}()<>|#;&\\]+/g, ' ').replace(/\s+/g, ' ').trim(), n);
const SHOW: Partial<Record<NodeKind, number>> = { requirement: 5, backlog: 6, component: 4, test: 6, question: 3, risk: 2, capability: 1, section: 0 };
/** A small flowchart of a trace: source document, requirements, the item, and what hangs off it. At most 26 boxes. */
export function traceChart(s: Snap, t: Trace): AskBlock {
  const focus = s.g.get(t.focus)!; const box = new Map<string, string>(); const code: string[] = []; const add = (id: string, label: string, shape: [string, string] = ['["', '"]']) => { if (!box.has(id)) { box.set(id, `n${box.size}`); code.push(`  ${box.get(id)}${shape[0]}${label}${shape[1]}`); } return box.get(id)!; };
  const line1 = (n: GraphNode) => `${n.id}: ${safe(n.title)}`;
  add(focus.id, line1(focus)); const more: string[] = [];
  const side = (cols: Trace['upstream'], up: boolean) => {
    const by = new Map<NodeKind, GraphNode[]>();
    for (const x of cols.flat()) { const n = s.g.get(x.id); if (!n || n.id === focus.id || (n.kind === 'backlog' && Number((n.data as { level: number }).level) === 4 && focus.kind !== 'backlog')) continue; by.set(n.kind, [...(by.get(n.kind) ?? []), n]); }
    for (const [kind, list] of by) {
      const max = SHOW[kind] ?? 2; if (!max) continue;
      const near = new Set((up ? s.idx.upstreamOf(focus.id) : s.idx.downstreamOf(focus.id)).map((x) => x.id));
      for (const n of [...list].sort((a, b) => Number(near.has(b.id)) - Number(near.has(a.id))).slice(0, max)) add(n.id, line1(n));
      if (list.length > max) { const m = add(`more:${kind}:${up}`, `${list.length - max} more ${KIND_MANY[kind]}`, ['(["', '"])']); more.push(up ? `  ${m} -.-> ${box.get(focus.id)}` : `  ${box.get(focus.id)} -.-> ${m}`); }
    }
  };
  side(t.upstream, true); side(t.downstream, false);
  const links = new Set<string>(); const joined = new Set<string>([focus.id]);
  for (const [id, me] of box) for (const d of s.idx.downstreamOf(id)) { const to = box.get(d.id); if (to) { links.add(`  ${me} --> ${to}`); joined.add(id); joined.add(d.id); } }
  const downIds = new Set(t.downstream.flat().map((x) => x.id));
  for (const [id, me] of box) if (!joined.has(id) && !id.startsWith('more:')) links.add(downIds.has(id) ? `  ${box.get(focus.id)} -.-> ${me}` : `  ${me} -.-> ${box.get(focus.id)}`);
  const docs = new Map<string, string[]>();
  for (const x of t.sentences) for (const n of s.g.nodes) if (box.has(n.id) && (n.kind === 'requirement' || n.id === focus.id) && n.citations.some((c) => c.sentenceId === x.id)) { const l = docs.get(x.docId) ?? docs.set(x.docId, []).get(x.docId)!; if (!l.includes(n.id)) l.push(n.id); }
  for (const [d, to] of [...docs].slice(0, 2)) { const b = add(`doc:${d}`, safe(s.docs.find((x) => x.doc.id === d)?.doc.name ?? 'Source document', 60), ['[("', '")]']); for (const id of to) links.add(`  ${b} --> ${box.get(id)}`); }
  return { type: 'mermaid', title: `Where ${focus.id} comes from and what it leads to`, code: ['flowchart LR', ...code, ...links, ...more, '  classDef focus stroke-width:4px', `  class ${box.get(focus.id)} focus`].join('\n') };
}
export interface TraceFact { trace: Trace; up: GraphNode[]; down: GraphNode[] }
export function traceOf(s: Snap, env: Parameters<Dataset['run']>[0], id: string): TraceFact {
  const trace = env.ctx.repo.trace(s.pid, id); const get = (c: Trace['upstream']) => c.flat().map((x) => s.g.get(x.id)).filter((n): n is GraphNode => !!n && n.id !== id);
  return { trace, up: get(trace.upstream), down: get(trace.downstream) };
}
const kindRows = (list: GraphNode[], max: number) => (Object.keys(KIND_MANY) as NodeKind[]).map((k) => ({ k, l: list.filter((n) => n.kind === k) })).filter((x) => x.l.length)
  .map(({ k, l }) => `  ${countOf(l.length, k)}: ${l.slice(0, max).map((n) => `${n.id} ${clip(n.title, 90)}`).join('; ')}${l.length > max ? `; and ${l.length - max} more` : ''}`);

export const TRACE: Dataset[] = [
  dataset({
    id: 'trace.coverage', title: 'Requirement coverage',
    describe: 'How well requirements are covered: how many have a backlog story, how many have a test, how many have passing results, overall and for each capability. Pick it for "coverage", "how much is tested". Reads no params. For the ids behind each gap use trace.gaps.',
    available: (s) => s.g.kind('requirement').length > 0,
    run(s) {
      const f = gapFacts(s); const c = s.cov(); const rows = c.rows.filter((r) => !r.group && r.requirements);
      const ran = s.runCount > 0; const note = s.dash()?.notice;
      const cover = (title: string, yes: number, a: string, b: string) => ring(title, [{ label: a, value: yes, tone: 'green' }, { label: b, value: f.counted - yes, tone: 'red' }], { value: `${pct(yes, f.counted)}%`, label: 'covered' });
      return {
        label: `Requirement coverage (${countOf(f.counted, 'requirement')})`, empty: !f.counted,
        text: [`${f.withTests} of ${f.counted} requirements have at least one test (${pct(f.withTests, f.counted)}%), and ${f.withStories} of ${f.counted} have a backlog story (${pct(f.withStories, f.counted)}%). ${f.aside}`,
          ran ? `By results: ${c.totals.passed} have every test passing and nothing unsettled, ${c.totals.unconfirmed} pass but rest on an open question or a conflict, ${c.totals.failed} have a failing test, ${c.totals.notRun} are not fully run. ${note ?? ''}` : 'No test results have been recorded, so nothing is proven by a run yet.',
          ...rows.map((r) => `${r.capability} ${r.title}: ${countOf(r.requirements, 'requirement')}, ${r.withStories} with a story, ${r.withTests} with a test${ran ? `, ${r.passed} proven, ${r.failed} failing` : ''}`)].join('\n'),
        visuals: f.counted ? pick({
          tests: cover('Requirements with a test', f.withTests, 'Has a test', 'No test'), stories: cover('Requirements with a backlog story', f.withStories, 'Has a story', 'No story'),
          results: ran && ring('Requirements by test result', [{ label: 'Proven by passing tests', value: c.totals.passed, tone: 'green' }, { label: 'Passing, but unconfirmed', value: c.totals.unconfirmed, tone: 'amber' }, { label: 'Has a failing test', value: c.totals.failed, tone: 'red' }, { label: 'Not fully run', value: c.totals.notRun, tone: 'neutral' }, { label: 'No test', value: f.noTest.length, tone: 'neutral' }]),
          byCapability: rows.length > 0 && { type: 'stacked', title: 'Requirements with and without a test, by capability', categories: [...rows].sort((a, b) => b.requirements - a.requirements).slice(0, 15).map((r) => clip(`${r.capability} ${r.title}`.trim(), 50)), series: [{ label: 'Has a test', tone: 'green', values: [...rows].sort((a, b) => b.requirements - a.requirements).slice(0, 15).map((r) => r.withTests) }, { label: 'No test', tone: 'red', values: [...rows].sort((a, b) => b.requirements - a.requirements).slice(0, 15).map((r) => r.requirements - r.withTests) }] },
        }) : {},
        refs: [screenRef(s.key, 'traceability', 'Traceability')],
      };
    },
  }),
  dataset({
    id: 'trace.gaps', title: 'Requirements with a gap',
    describe: 'The requirements that have no test, or no backlog item, with ids and titles. Pick it for "which requirements have no test / no story". Params: status = no-test | no-backlog (default both); q = topic words; limit (default 40, max 80).',
    available: (s) => s.g.kind('requirement').length > 0,
    run(s, p) {
      const f = gapFacts(s); const st = norm(p.status); const only = st.includes('test') ? 'test' : /backlog|story/.test(st) ? 'backlog' : ''; const max = limitOf(p, 40, 80);
      const cut = (l: GraphNode[]) => (p.q ? bestHits(search(l, p.q, (n) => s.hay(n)), p.q).hits.map((h) => h.item) : l); const t = cut(f.noTest); const b = cut(f.noBacklog);
      const list = (l: GraphNode[], title: string) => l.length > 0 && items(l.map((n) => itemOf(n, moscowWord[(n.data as RequirementData).priority])), { title, max: 15 });
      const part = (l: GraphNode[], what: string) => `${countOf(l.length, 'requirement')} ${l.length === 1 ? 'has' : 'have'} ${what}, out of ${f.counted} counted.${l.length ? `\n${rowsText(l.map((n) => lineOf(n, gist(s, n))), max, 'requirements')}` : ''}`;
      return {
        label: only === 'backlog' ? `Requirements with no backlog item (${b.length})` : only === 'test' ? `Requirements with no test (${t.length})` : `Requirements with a gap (${t.length} with no test, ${b.length} with no backlog item)`,
        text: [f.aside, only !== 'backlog' ? part(t, 'no test') : '', only !== 'test' ? part(b, 'no backlog item') : ''].filter(Boolean).join('\n'),
        visuals: pick({ numbers: stats([{ label: 'No test', value: t.length, tone: t.length ? 'red' : 'green' }, { label: 'No backlog item', value: b.length, tone: b.length ? 'red' : 'green' }]), noTest: only !== 'backlog' && list(t, 'Requirements with no test'), noBacklog: only !== 'test' && list(b, 'Requirements with no backlog item') }),
        refs: [...refsOf([...(only !== 'backlog' ? t : []), ...(only !== 'test' ? b : [])]), screenRef(s.key, 'traceability', 'Traceability')],
      };
    },
  }),
  dataset({
    id: 'trace.orphans', title: 'Tests and stories tied to nothing',
    describe: 'Tests that check no requirement and stories that come from no requirement (sub-tasks follow their story). Pick it for "which tests or backlog items trace to nothing". Params: kind = test | story (default both); limit (default 40, max 80).',
    available: (s) => s.g.kind('test').length + storyList(s).length > 0,
    run(s, p) {
      const o = orphanFacts(s); const k = norm(p.kind); const t = /^(story|stories|backlog)/.test(k) ? [] : o.tests; const b = /^test/.test(k) ? [] : o.stories; const max = limitOf(p, 40, 80);
      return {
        label: `Tests and stories tied to nothing (${t.length + b.length})`,
        text: [`${t.length} of ${countOf(s.g.kind('test').length, 'test')} check no live requirement. ${b.length} of ${storyList(s).length} stories come from no live requirement, counting the feature and epic above them.`, t.length ? rowsText(t.map((x) => `${x.n.id} ${clip(x.n.title, 130)} | ${x.reason}`), max, 'tests') : '', b.length ? rowsText(b.map((n) => lineOf(n)), max, 'stories') : ''].filter(Boolean).join('\n'),
        visuals: pick({ tests: t.length > 0 && items(t.map((x) => itemOf(x.n, x.reason)), { title: 'Tests that check no requirement', max: 15 }), stories: b.length > 0 && items(b.map((n) => itemOf(n)), { title: 'Stories that come from no requirement', max: 15 }) }),
        refs: refsOf([...t.map((x) => x.n), ...b]),
      };
    },
  }),
  dataset({
    id: 'trace.item', title: 'Trace of an item',
    describe: 'Where an item came from (requirements and source sentences) and everything it leads to (stories, components, tests, results, Jira issues), with a drawn trace in the visual "chart". Pick it for "what does REQ-012 lead to", "where did STO-031 come from", "draw the trace". Params: ids (the first 3 are traced).',
    run(s, p, env) {
      if (!p.ids?.length) return none('Trace of an item', 'No item id was given.');
      const { found, missing } = findIds(s, p.ids); if (!found.length) return none('Trace of an item', missingText(missing));
      const three = found.slice(0, 3); const f = three.map((n) => ({ n, t: traceOf(s, env, n.id) })); const max = three.length > 1 ? 8 : 16;
      return {
        label: `Trace of ${three.map((n) => n.id).join(', ')}`,
        text: [missingText(missing), ...f.map(({ n, t }) => {
          const out = t.trace.downstream.flat().filter((x) => x.kind === 'jira'); const res = t.trace.downstream.flat().filter((x) => x.kind === 'result');
          return [lineOf(n, gist(s, n)), t.trace.sentences.length ? `Source sentences:\n${t.trace.sentences.slice(0, 5).map((x) => `  "${clip(x.text, 320)}" (${s.docs.find((d) => d.doc.id === x.docId)?.doc.name}, S-${x.idx})`).join('\n')}` : 'No source sentence is behind it.', t.up.length ? `Comes from:\n${kindRows(t.up, max).join('\n')}` : n.kind === 'requirement' ? '' : 'It comes from no other item.', t.down.length ? `Leads to:\n${kindRows(t.down, max).join('\n')}` : 'Nothing comes after it.',
            out.length ? `Jira issues: ${out.slice(0, 20).map((x) => x.id).join(', ')}.` : '', res.length ? `Latest results of its tests: ${['passed', 'failed', 'flaky', 'blocked', 'skipped'].map((k) => [k, res.filter((x) => x.status === k).length] as const).filter(([, c]) => c).map(([k, c]) => `${c} ${k}`).join(', ')}.` : ''].filter(Boolean).join('\n');
        }), found.length > 3 ? `Only the first 3 of ${found.length} items were traced.` : ''].filter(Boolean).join('\n\n'),
        visuals: Object.fromEntries(f.flatMap(({ n, t }, i) => { const x = i ? String(i + 1) : ''; return [[`chart${x}`, traceChart(s, t.trace)], ...(t.down.length ? [[`leadsTo${x}`, items([...t.down].sort((a, b) => Number(b.kind !== 'section') - Number(a.kind !== 'section')).map((d) => itemOf(d, clip(gist(s, d), 90) || undefined)), { title: `What ${n.id} leads to`, max: 20 })]] : []), ...(t.up.length ? [[`comesFrom${x}`, items(t.up.map((d) => itemOf(d)), { title: `What ${n.id} comes from`, max: 12 })]] : [])] as [string, AskBlock][]; })),
        refs: refsOf([...three, ...f.flatMap((x) => [...x.t.up, ...x.t.down])]),
      };
    },
  }),
  dataset({
    id: 'trace.impact', title: 'What a change would affect',
    describe: 'What would be affected if given items changed: what would need writing again and what a person should look over, by kind, using the same rule the Change screen uses. Pick it for "what breaks if REQ-012 changes". Params: ids (up to 10 items changing together); limit (default 40, max 80).',
    run(s, p, env) {
      if (!p.ids?.length) return none('What a change would affect', 'No item id was given.');
      const { found, missing } = findIds(s, p.ids); if (!found.length) return none('What a change would affect', missingText(missing));
      const roots = found.slice(0, 10); const ids = new Set(roots.map((n) => n.id)); const w = staleWalk(env.ctx, s.pid, roots.map((n) => ({ id: n.id, reason: 'It is the item being changed.' })));
      const get = (m: Map<string, unknown>) => [...m.keys()].filter((id) => !ids.has(id)).map((id) => s.g.get(id)).filter((n): n is GraphNode => !!n);
      const redo = get(w); const look = get(w.review); const all = new Set([...redo, ...look].map((n) => n.id));
      const jira = (env.ctx.db.prepare('select node_id, jira_key from jira_links where project_id = ?').all(s.pid) as { node_id: string; jira_key: string }[]).filter((x) => all.has(x.node_id) || ids.has(x.node_id));
      const rel = s.g.edges.filter((e) => (e.type === 'conflicts' || e.type === 'duplicates' || e.type === 'depends-on') && (ids.has(e.from) !== ids.has(e.to)) && !(e.type === 'depends-on' && ids.has(e.from))).map((e) => s.g.get(ids.has(e.from) ? e.to : e.from)!);
      const kinds = (l: GraphNode[]) => (Object.keys(KIND_MANY) as NodeKind[]).map((k) => ({ label: words(KIND_MANY[k]), value: l.filter((n) => n.kind === k).length })).filter((x) => x.value); const max = limitOf(p, 40, 80);
      return {
        label: `What a change to ${roots.map((n) => n.id).join(', ')} would affect (${plural(redo.length + look.length, 'item')})`,
        text: [missingText(missing), ...roots.map((n) => lineOf(n)), `${plural(redo.length, 'item')} would be marked out of date and need writing again, and ${look.length} more would need a look from a person.`, redo.length ? `Would need writing again:\n${kindRows(redo, Math.ceil(max / 4)).join('\n')}` : '', look.length ? `Worth a look:\n${kindRows(look, Math.ceil(max / 4)).join('\n')}` : '', rel.length ? `Also linked as a conflict, an overlap or something that depends on it: ${[...new Set(rel)].slice(0, 15).map((n) => `${n.id} ${clip(n.title, 70)}`).join('; ')}.` : '', jira.length ? `Already in Jira and would need updating there: ${jira.slice(0, 20).map((x) => `${x.jira_key} (${x.node_id})`).join(', ')}.` : ''].filter(Boolean).join('\n'),
        visuals: pick({ byKind: redo.length + look.length > 0 && bars('Items affected, by kind', kinds([...redo, ...look])), redo: redo.length > 0 && items(redo.map((n) => itemOf(n, clip(gist(s, n), 90) || undefined)), { title: 'Would need writing again', max: 20 }), look: look.length > 0 && items(look.map((n) => itemOf(n)), { title: 'Worth a look', max: 12 }), related: rel.length > 0 && table([{ key: 'id', label: 'Id', ids: true }, { key: 't', label: 'Also linked' }], [...new Set(rel)].map((n) => ({ id: n.id, t: clip(n.title, 140) })), { max: 12 }), ...(roots.length === 1 ? { chart: traceChart(s, traceOf(s, env, roots[0].id).trace) } : {}) }),
        refs: refsOf([...roots, ...redo, ...look]),
      };
    },
  }),
];
