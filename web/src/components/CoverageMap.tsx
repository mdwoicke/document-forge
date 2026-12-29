// <CoverageMap>: GET /projects/:p/coverage as a heat map. Rows are capabilities in map order
// (sub-capabilities indented, parents rolled up); columns are Requirements, With stories, With tests,
// Executed and Passing. Every cell prints its count and ratio; the fill only reinforces it (teal scale).
// A cell with a gap is a button: it opens the requirements missing that thing, each with one-click
// fixes. Below the map (not in compact mode): requirements with no test and tests with no requirement.
// Won't-have requirements are out of scope: the server leaves them out of every count and gap, and the
// map lists them apart as "out of scope, not tested". Red holes are must-haves with a failing test.
// Keyboard: arrow keys move between cells, Home/End to the row ends, Enter opens a gap.
//   <CoverageMap projectKey="HEFI" />            full, with orphan lists
//   <CoverageMap projectKey="HEFI" compact />    for reuse on other screens
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import type { BacklogData, CapabilityData, GraphNode, RequirementData, TestData } from '@shared/types.ts';
import { api, messageOf, type CoverageReport, type CoverageRequirementItem } from '../api/client.ts';
import { can, useRole, whyNot } from '../store/session.ts';
import { toast } from '../store/ui.ts';
import { useTrace } from '../store/trace.ts';
import { Button, Tag, plural } from './primitives.tsx';
import { Drawer } from './Dialog.tsx';
import { RemoveButton } from './RemoveDialog.tsx';
import { useOnGraphChange } from '../store/removal.ts';
import { Empty, ErrorState, Loading } from './states.tsx';
import { TraceTarget } from '../trace/TraceTarget.tsx';
import '../styles/screens-tests.css';

type ColKey = 'requirements' | 'withStories' | 'withTests' | 'executed' | 'passing';
type FixKind = 'story' | 'tests' | 'results';
interface ColDef { key: ColKey; label: string; short: string; missingWord: string; missing?: (i: CoverageRequirementItem) => boolean }
const COLS: ColDef[] = [
  { key: 'requirements', label: 'Requirements', short: 'Reqs', missingWord: '' },
  { key: 'withStories', label: 'With stories', short: 'Stories', missingWord: 'no story', missing: (i) => i.stories.length === 0 },
  { key: 'withTests', label: 'With tests', short: 'Tests', missingWord: 'no test', missing: (i) => i.tests.length === 0 },
  { key: 'executed', label: 'Executed', short: 'Run', missingWord: 'not run', missing: (i) => i.executed === 0 },
  { key: 'passing', label: 'Passing', short: 'Pass', missingWord: 'not passing', missing: (i) => i.state !== 'passed' },
];

interface MapRow { id: string; number: string; title: string; depth: number; capId?: string; items: CoverageRequirementItem[]; hasChildren: boolean; total?: boolean; group?: 'assumption' | 'third-party' }

const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);
const PRI: Record<string, string> = { must: 'Must have', should: 'Should have', could: 'Could have', wont: 'Will not have' };

export function CoverageMap({ projectKey, compact, onChanged }: { projectKey: string; compact?: boolean; onChanged?: () => void }) {
  const role = useRole();
  const nav = useNavigate();
  const [cov, setCov] = useState<CoverageReport>();
  const [reqs, setReqs] = useState<GraphNode<RequirementData>[]>([]);
  const [tests, setTests] = useState<GraphNode<TestData>[]>([]);
  const [caps, setCaps] = useState<GraphNode<CapabilityData>[]>([]);
  const [features, setFeatures] = useState<GraphNode<BacklogData>[]>([]);
  const [err, setErr] = useState<string>();
  const [open, setOpen] = useState<{ row: MapRow; col: ColDef }>();
  const [busy, setBusy] = useState<string>();
  const [pos, setPos] = useState<[number, number]>([0, 1]);
  const grid = useRef<HTMLDivElement>(null);
  const editReason = can.edit(role) ? undefined : whyNot.edit(role);

  const load = useCallback(async () => {
    try {
      setErr(undefined);
      const [c, n] = await Promise.all([
        api.graph.coverage(projectKey),
        api.graph.nodes(projectKey, { kind: ['requirement', 'test', 'capability', 'backlog'] }),
      ]);
      setCov(c);
      setReqs(n.filter((x) => x.kind === 'requirement') as GraphNode<RequirementData>[]);
      setTests(n.filter((x) => x.kind === 'test') as GraphNode<TestData>[]);
      setCaps(n.filter((x) => x.kind === 'capability') as GraphNode<CapabilityData>[]);
      setFeatures(n.filter((x) => x.kind === 'backlog' && (x.data as BacklogData).level === 2) as GraphNode<BacklogData>[]);
    } catch (e2) { setErr(messageOf(e2)); }
  }, [projectKey]);
  useEffect(() => { void load(); }, [load]);
  useOnGraphChange(() => { void load(); });

  // Parents are rolled up from their sub-capabilities: the server attaches each requirement to its exact capability.
  const rows = useMemo<MapRow[]>(() => {
    if (!cov) return [];
    // The "without a capability" row can be left holding only out-of-scope requirements: hide it then.
    // Stated assumptions and obligations on other parties sit in their own rows, after the total, outside it.
    const out: MapRow[] = cov.rows.filter((r) => !r.group && (r.capabilityId || r.items.length)).map((r) => {
      const number = r.capability;
      const kids = number ? cov.rows.filter((x) => x.capability.startsWith(`${number}.`)) : [];
      return {
        id: r.capabilityId ?? '__unassigned__', number, title: r.title, capId: r.capabilityId,
        depth: number ? number.split('.').length - 1 : 0, hasChildren: kids.length > 0,
        items: [...r.items, ...kids.flatMap((k) => k.items)],
      };
    });
    const top = cov.rows.filter((r) => !r.group && (!r.capability || !r.capability.includes('.')));
    out.push({ id: '__total__', number: '', title: 'All capabilities', depth: 0, hasChildren: false, total: true, items: top.flatMap((r) => {
      const n = r.capability; return [...r.items, ...(n ? cov.rows.filter((x) => x.capability.startsWith(`${n}.`)).flatMap((k) => k.items) : [])];
    }) });
    for (const r of cov.rows.filter((x) => x.group && x.items.length)) out.push({ id: `__group__${r.group}`, number: '', title: `${r.title} (not counted above)`, depth: 0, hasChildren: false, group: r.group, items: r.items });
    return out;
  }, [cov]);

  const allItems = rows.find((r) => r.total)?.items ?? [];
  const apart = rows.filter((r) => r.group).flatMap((r) => r.items);
  // The server lists tests that verify no live requirement (coverage.orphanTests); the nodes give the full items.
  const orphanIds = useMemo(() => new Set((cov?.orphanTests ?? []).map((o) => o.testId)), [cov]);
  const orphanTests = tests.filter((t) => orphanIds.has(t.id));
  const noTest = allItems.filter((i) => i.tests.length === 0);
  const outOfScope = useMemo(() => (cov?.rows ?? []).flatMap((r) => r.outOfScope ?? []), [cov]);
  const reqById = useMemo(() => new Map(reqs.map((r) => [r.id, r])), [reqs]);

  // ---------- one-click fixes ----------
  const changed = async () => { await load(); onChanged?.(); useTrace.getState().invalidate(); };
  const capNumberOf = (reqId: string) => reqById.get(reqId)?.data.capabilityRef;
  const draftStory = async (item: CoverageRequirementItem) => {
    const r = reqById.get(item.reqId);
    setBusy(`${item.reqId}:story`);
    try {
      const statement = r?.data.statement ?? item.title;
      const want = statement.charAt(0).toLowerCase() + statement.slice(1).replace(/\.$/, '');
      const num = capNumberOf(item.reqId);
      const fea = num ? features.find((f) => (f.data.labels ?? []).includes(`capability-${num}`)) : undefined;
      // The story and its links are made in one call, so it is never left unlinked.
      const n = await api.graph.create<BacklogData>(projectKey, {
        kind: 'backlog', stage: 'backlog', title: statement.replace(/\.$/, ''), citations: r?.citations ?? [], assumption: r?.assumption ?? false, confidence: 'medium',
        data: { level: 3, description: `As a ${r?.data.actor ?? 'delivery team member'}, I want the system to ${want}, so that ${item.reqId} is met.`, acceptance: [{ given: 'the normal operating conditions', when: `the behaviour ${item.reqId} describes happens`, then: statement }], workType: 'other' },
        edges: [{ from: item.reqId, type: 'derives' }, ...(fea ? [{ from: fea.id, type: 'parent' as const }] : [])],
      });
      toast(`${n.id} was drafted from ${item.reqId}${fea ? ` under ${fea.id}` : ''}. Edit it so it describes one real unit of work.`, 'green');
      setOpen(undefined); await changed();
      nav(`/p/${projectKey}/backlog?item=${encodeURIComponent(n.id)}&edit=1`);
    } catch (e) { toast(messageOf(e), 'red'); }
    finally { setBusy(undefined); }
  };
  const draftTests = async (item: CoverageRequirementItem) => {
    const r = reqById.get(item.reqId);
    setBusy(`${item.reqId}:tests`);
    try {
      const statement = (r?.data.statement ?? item.title).replace(/\.$/, '');
      const made: string[] = [];
      for (const type of ['positive', 'negative'] as const) {
        const n = await api.graph.create<TestData>(projectKey, {
          kind: 'test', stage: 'tests', citations: r?.citations ?? [], assumption: r?.assumption ?? false, confidence: 'medium',
          title: type === 'positive' ? `${item.reqId} works as stated: ${statement}` : `${item.reqId} handles invalid or missing input`,
          data: {
            type, layer: 'manual', priority: r?.data.priority === 'must' ? 'high' : 'medium', automation: 'manual', preconditions: ['The test environment is set up with synthetic data'],
            steps: [{ action: type === 'positive' ? `Exercise the behaviour: ${statement}` : 'Repeat with input that breaks the rule', expected: type === 'positive' ? 'It behaves as the requirement states' : 'The input is rejected or handled as the requirements say' }],
            testData: 'Synthetic records only (member ids from 99900000001).', expected: type === 'positive' ? `${statement}.` : 'Invalid input is handled without loading bad data.',
          },
          edges: [{ to: item.reqId, type: 'verifies' }],
        });
        made.push(n.id);
      }
      toast(`${made.join(' and ')} were drafted for ${item.reqId}. Fill in the steps and data before they are run.`, 'green');
      setOpen(undefined); await changed();
      nav(`/p/${projectKey}/tests?item=${encodeURIComponent(made[0])}&edit=1`);
    } catch (e) { toast(messageOf(e), 'red'); }
    finally { setBusy(undefined); }
  };
  const openReq = (id: string) => {
    setOpen(undefined);
    nav(`/p/${projectKey}/understand`);
    window.setTimeout(() => void useTrace.getState().select(id, { kind: 'requirement', title: reqById.get(id)?.title }), 450);
  };
  const traceReq = (id: string) => { setOpen(undefined); void useTrace.getState().select(id, { kind: 'requirement', title: reqById.get(id)?.title, assumption: reqById.get(id)?.assumption }); };
  const fixFor = (col: ColKey, i: CoverageRequirementItem): FixKind | undefined => {
    if (col === 'withStories') return 'story';
    if (col === 'withTests') return 'tests';
    if (col === 'executed' || col === 'passing') return i.tests.length ? 'results' : 'tests';
    return undefined;
  };

  // ---------- keyboard ----------
  const nRows = rows.length, nCols = COLS.length + 1;
  const focusCell = (r: number, c: number) => {
    const rr = Math.max(0, Math.min(nRows - 1, r)), cc = Math.max(0, Math.min(nCols - 1, c));
    setPos([rr, cc]);
    requestAnimationFrame(() => grid.current?.querySelector<HTMLElement>(`[data-r="${rr}"][data-c="${cc}"]`)?.focus());
  };
  const onGridKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-r]');
    if (!el) return;
    const r = Number(el.dataset.r), c = Number(el.dataset.c);
    const move: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (move[e.key]) { e.preventDefault(); e.stopPropagation(); focusCell(r + move[e.key][0], c + move[e.key][1]); }
    else if (e.key === 'Home') { e.preventDefault(); focusCell(r, e.ctrlKey ? 0 : 0); }
    else if (e.key === 'End') { e.preventDefault(); focusCell(r, nCols - 1); }
  };

  if (err) return <ErrorState title="The coverage map could not be loaded" message={err} onRetry={load} compact={compact} />;
  if (!cov) return <Loading lines={compact ? 4 : 7} label="Loading the coverage map" />;
  if (!cov.rows.length || !allItems.length) return <Empty icon="outline" title="Nothing to map yet" why="The coverage map needs a capability map and requirements. It fills in as stories, tests and results are added." />;

  const openList = open ? open.row.items.filter((i) => open.col.missing?.(i)) : [];
  const capNode = (id?: string) => caps.find((c) => c.id === id);

  return (
    <div className={`covmap ${compact ? 'compact' : ''}`}>
      {!compact && (
        <div className="cov-legend" aria-hidden="true">
          <span className="small muted">Fill shows how much of a capability has it:</span>
          <span className="cov-swatch" style={{ ['--cov' as string]: 0 }}>0%</span>
          <span className="cov-swatch" style={{ ['--cov' as string]: 0.5 }}>50%</span>
          <span className="cov-swatch" style={{ ['--cov' as string]: 1 }}>100%</span>
          <span className="cov-swatch gap-sample">missing</span><span className="small muted">a gap a person must close; click it for fixes</span>
          <span className="cov-fail small">must-have failing</span><span className="small muted">a must-have requirement whose latest result failed</span>
          <span className="amber-text small">passing, but unconfirmed</span><span className="small muted">its tests pass but an open question or an unsettled conflict sits behind it, so it does not count as passing</span>
        </div>
      )}
      <div className="cov-grid" role="grid" ref={grid} aria-label="Coverage by capability" aria-rowcount={nRows + 1} aria-colcount={nCols} onKeyDown={onGridKey}>
        <div className="cov-row cov-head" role="row">
          <div className="cov-cap" role="columnheader">Capability</div>
          {COLS.map((c) => <div key={c.key} className="cov-th" role="columnheader" title={c.label}>{compact || c.key === 'requirements' ? c.short : c.label}<span className="sr-only">{compact || c.key === 'requirements' ? ` (${c.label})` : ''}</span></div>)}
        </div>
        {rows.map((row, ri) => {
          const total = row.items.length;
          const cap = capNode(row.capId);
          return (
            <div key={row.id} role="row" className={`cov-row ${row.total ? 'cov-total' : ''} ${row.hasChildren ? 'is-parent' : ''}`} aria-rowindex={ri + 2}>
              {row.capId ? (
                <TraceTarget as="div" id={row.capId} kind="capability" title={row.title} className="cov-cap" role="rowheader"
                  data-r={ri} data-c={0} tabIndex={pos[0] === ri && pos[1] === 0 ? 0 : -1} onFocus={() => setPos([ri, 0])}
                  style={{ paddingLeft: 10 + row.depth * 18 }} aria-label={`Capability ${row.number}, ${row.title}${row.hasChildren ? ', including its sub-capabilities' : ''}`}>
                  <span className="num cov-no">{row.number}</span><span className="cov-title">{row.title}</span>
                  {cap?.status === 'stale' && <Tag tone="amber">stale</Tag>}
                </TraceTarget>
              ) : (
                <div className="cov-cap" role="rowheader" data-r={ri} data-c={0} tabIndex={pos[0] === ri && pos[1] === 0 ? 0 : -1} onFocus={() => setPos([ri, 0])}>
                  <span className="cov-title">{row.title}</span>
                </div>
              )}
              {COLS.map((col, ci) => {
                const c = ci + 1;
                const active = pos[0] === ri && pos[1] === c;
                if (col.key === 'requirements') return (
                  <div key={col.key} role="gridcell" className="cov-cell base" data-r={ri} data-c={c} tabIndex={active ? 0 : -1} onFocus={() => setPos([ri, c])} aria-label={`${row.title}: ${plural(total, 'requirement')}`}>
                    <span className="cov-n num">{total}</span>
                  </div>
                );
                if (!total) return <div key={col.key} role="gridcell" className="cov-cell none" data-r={ri} data-c={c} tabIndex={active ? 0 : -1} onFocus={() => setPos([ri, c])} aria-label={`${row.title}: no requirements`}><span className="muted xsmall">none</span></div>;
                const missing = row.items.filter((i) => col.missing!(i)).length;
                const have = total - missing;
                // Red is kept for must-haves whose latest result failed; other failures are ordinary gaps.
                const failing = col.key === 'passing' ? row.items.filter((i) => i.state === 'failed' && i.priority === 'must').length : 0;
                const unconf = col.key === 'passing' ? row.items.filter((i) => i.state === 'unconfirmed').length : 0;
                const label = `${row.title}, ${col.label.toLowerCase()}: ${have} of ${total} (${pct(have, total)} percent)${missing ? `, ${missing} ${col.missingWord}${failing ? `, ${failing} must-have failing` : ''}${unconf ? `, ${unconf} passing, but unconfirmed` : ''}. Press Enter to list them.` : '.'}`;
                const body = (
                  <>
                    <span className="cov-line"><span className="cov-n num">{have}<span className="cov-of">/{total}</span></span>{!compact && <span className="cov-pct num">{pct(have, total)}%</span>}</span>
                    {missing > 0 && <span className="cov-miss">{failing ? <span className="cov-fail">{failing} must-have failing</span> : unconf ? <span className="amber-text">{unconf} unconfirmed{missing > unconf ? `, ${missing - unconf} ${compact ? 'gap' : 'missing'}` : ''}</span> : `${missing} ${compact ? 'gap' : 'missing'}`}</span>}
                  </>
                );
                return missing > 0 ? (
                  <div key={col.key} role="gridcell" className="cov-cell-wrap">
                    <button type="button" className={`cov-cell gap ${failing ? 'has-fail' : ''}`} style={{ ['--cov' as string]: have / total }} data-r={ri} data-c={c} tabIndex={active ? 0 : -1}
                      onFocus={() => setPos([ri, c])} onClick={() => setOpen({ row, col })} aria-label={label} aria-haspopup="dialog">{body}</button>
                  </div>
                ) : (
                  <div key={col.key} role="gridcell" className="cov-cell full" style={{ ['--cov' as string]: 1 }} data-r={ri} data-c={c} tabIndex={active ? 0 : -1} onFocus={() => setPos([ri, c])} aria-label={label}>{body}</div>
                );
              })}
            </div>
          );
        })}
      </div>
      {!compact && <p className="xsmall muted cov-foot">Parent capabilities include their sub-capabilities. Arrow keys move between cells; Enter on a cell marked “missing” lists the requirements behind it.</p>}
      {apart.length > 0 && (
        <p className="xsmall muted cov-foot">{plural(apart.length, 'stated assumption or obligation on another party', 'stated assumptions and obligations on other parties')} {apart.length === 1 ? 'is' : 'are'} shown in {apart.length === 1 ? 'its' : 'their'} own rows and left out of the total: our tests cannot prove what someone else must do or what is only assumed.</p>
      )}
      {outOfScope.length > 0 && (
        <p className="xsmall muted cov-foot">{plural(outOfScope.length, "won't-have requirement")} {outOfScope.length === 1 ? 'is' : 'are'} out of scope, not tested, and left out of the map: {outOfScope.map((o) => o.reqId).join(', ')}.</p>
      )}

      {!compact && (
        <div className="cov-orphans">
          <section className="card" aria-labelledby="cov-notest">
            <div className="card-head"><h3 id="cov-notest">Requirements with no test</h3><span className={`num ${noTest.length ? 'amber-text' : 'muted'}`}>{noTest.length}</span></div>
            {noTest.length === 0 ? <p className="card-body small muted">Every requirement in scope has at least one test.</p> : (
              <ul className="list-plain cov-list">
                {noTest.map((i) => (
                  <TraceTarget as="li" key={i.reqId} id={i.reqId} kind="requirement" title={i.title} assumption={reqById.get(i.reqId)?.assumption} className="cov-item">
                    <div className="row"><span className="id">{i.reqId}</span>{i.priority && <span className={`pri pri-${i.priority} xsmall`}>{PRI[i.priority] ?? i.priority}</span>}{reqById.get(i.reqId)?.assumption && <Tag tone="amber">assumption</Tag>}</div>
                    <p className="small">{reqById.get(i.reqId)?.data.statement ?? i.title}</p>
                    <div className="row wrap" data-no-trace>
                      <Button size="sm" variant="primary" icon="plus" onClick={() => draftTests(i)} disabled={busy === `${i.reqId}:tests`} disabledReason={editReason}>Draft tests</Button>
                      <Button size="sm" variant="ghost" onClick={() => openReq(i.reqId)}>Open requirement</Button>
                    </div>
                  </TraceTarget>
                ))}
              </ul>
            )}
          </section>
          <section className="card" aria-labelledby="cov-orphan">
            <div className="card-head"><h3 id="cov-orphan">Tests with no requirement</h3><span className={`num ${orphanTests.length ? 'amber-text' : 'muted'}`}>{orphanTests.length}</span></div>
            {orphanTests.length === 0 ? <p className="card-body small muted">Every test verifies at least one requirement.</p> : (
              <ul className="list-plain cov-list">
                {orphanTests.map((t) => <OrphanTest key={t.id} t={t} reqs={reqs} projectKey={projectKey} editReason={editReason} onDone={changed} />)}
              </ul>
            )}
          </section>
        </div>
      )}

      <Drawer open={!!open} onClose={() => setOpen(undefined)} title={open ? `${open.row.title}: ${plural(openList.length, 'requirement')} ${open.col.missingWord}` : ''}>
        {open && (
          <>
            <p className="small muted">{open.col.key === 'withStories' ? 'These requirements have no story in the backlog yet, so nobody will build them.' : open.col.key === 'withTests' ? 'These requirements have no test case, so nobody can show they are met.' : open.col.key === 'executed' ? 'These requirements have no executed test result yet.' : 'These requirements are not yet passing: their tests failed, have not all run, or do not exist, or they pass but rest on an open question or an unsettled conflict.'} Drafting creates the item with the requirement linked and opens it for editing.</p>
            <ul className="list-plain cov-list in-drawer">
              {openList.map((i) => {
                const fix = fixFor(open.col.key, i);
                const r = reqById.get(i.reqId);
                return (
                  <li key={i.reqId} className={`cov-item ${i.state === 'failed' ? 'failed' : ''}`}>
                    <div className="row wrap">
                      <span className="id">{i.reqId}</span>
                      {i.priority && <span className={`pri pri-${i.priority} xsmall`}>{PRI[i.priority] ?? i.priority}</span>}
                      {r?.assumption && <Tag tone="amber">assumption</Tag>}
                      <span className="spacer" />
                      <span className="xsmall muted">{plural(i.stories.length, 'story', 'stories')} · {plural(i.tests.length, 'test')}{i.executed ? ` · ${i.passed} passed, ${i.failed} failed` : ''}</span>
                    </div>
                    <p className="small">{r?.data.statement ?? i.title}</p>
                    {i.state === 'failed' && <p className="xsmall"><Tag tone="red">failing</Tag> {plural(i.failed, 'test')} failed on the last run.</p>}
                    {i.state === 'unconfirmed' && <p className="xsmall amber-text">Passing, but unconfirmed: {i.unconfirmed}</p>}
                    <div className="row wrap">
                      {fix === 'story' && <Button size="sm" variant="primary" icon="plus" onClick={() => draftStory(i)} disabled={busy === `${i.reqId}:story`} disabledReason={editReason}>Draft a story</Button>}
                      {fix === 'tests' && <Button size="sm" variant="primary" icon="plus" onClick={() => draftTests(i)} disabled={busy === `${i.reqId}:tests`} disabledReason={editReason}>Draft tests</Button>}
                      {fix === 'results' && <Button size="sm" icon="arrowRight" data-move-id={i.tests[0]} data-move-title="" onClick={() => { setOpen(undefined); nav(`/p/${projectKey}/tests?item=${encodeURIComponent(i.tests[0])}`); }}>Open its tests</Button>}
                      <Button size="sm" variant="ghost" onClick={() => openReq(i.reqId)}>Open requirement</Button>
                      <Button size="sm" variant="ghost" icon="thread" onClick={() => traceReq(i.reqId)}>Trace</Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </Drawer>
    </div>
  );
}

function OrphanTest({ t, reqs, projectKey, editReason, onDone }: { t: GraphNode<TestData>; reqs: GraphNode<RequirementData>[]; projectKey: string; editReason?: string; onDone: () => Promise<void> }) {
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const link = async () => {
    setBusy(true);
    try { await api.graph.addEdge(projectKey, { from: t.id, to, type: 'verifies' }); toast(`${t.id} now verifies ${to}.`, 'green'); await onDone(); }
    catch (e) { toast(messageOf(e), 'red'); }
    finally { setBusy(false); }
  };
  return (
    <TraceTarget as="li" id={t.id} kind="test" title={t.title} className="cov-item">
      <div className="row"><span className="id">{t.id}</span><span className="xsmall muted">{t.data.type} · {t.data.layer}</span></div>
      <p className="small">{t.title}</p>
      <div className="row wrap" data-no-trace>
        <label className="sr-only" htmlFor={`link-${t.id}`}>Requirement for {t.id} to verify</label>
        <select id={`link-${t.id}`} className="select sm cov-pick" value={to} onChange={(e) => setTo(e.target.value)} disabled={!!editReason}>
          <option value="">Choose a requirement…</option>
          {reqs.map((r) => <option key={r.id} value={r.id}>{r.id} {r.data.statement.length > 60 ? `${r.data.statement.slice(0, 60)}…` : r.data.statement}</option>)}
        </select>
        <Button size="sm" variant="primary" onClick={link} disabled={!to || busy} disabledReason={editReason}>Link</Button>
        <RemoveButton ids={t.id} variant="danger" iconOnly={false} label="Remove" aria-label={`Remove ${t.id}`} />
      </div>
    </TraceTarget>
  );
}
