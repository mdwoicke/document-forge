// Stage 6, Test cases: every case grouped by requirement or capability, a detail drawer with numbered
// steps and inline edit, and the coverage map that shows which requirements still lack stories, tests
// or passing results.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import type { CapabilityData, GraphEdge, GraphNode, RequirementData, TestData } from '@shared/types.ts';
import { api, messageOf } from '../../api/client.ts';
import { useStage } from '../../store/project.ts';
import { can, useRole, whyNot } from '../../store/session.ts';
import { toast } from '../../store/ui.ts';
import { useTrace } from '../../store/trace.ts';
import { Button, Field, PageHead, Segmented, Stat, Tabs, TabPanel, Tag, plural } from '../../components/primitives.tsx';
import { Table, type Column } from '../../components/Table.tsx';
import { Drawer } from '../../components/Dialog.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import { RunStage } from '../../components/RunPanel.tsx';
import { CoverageMap } from '../../components/CoverageMap.tsx';
import { RemoveButton } from '../../components/RemoveDialog.tsx';
import { useOnGraphChange } from '../../store/removal.ts';
import { GateFooter } from '../../shell/Gate.tsx';
import { isTyping, useScreenAction } from '../../shell/keyboard.ts';
import { NodeFlags, naturalCompare, useShortcutGroup } from '../design/common.tsx';
import '../../styles/screens-tests.css';

type TData = TestData & { lastStatus?: 'passed' | 'failed' | 'flaky' | 'not-run' };
type Tc = GraphNode<TData>;
type TabId = 'cases' | 'coverage';
type GroupBy = 'requirement' | 'capability';

export const AUTOMATION_WORDS: Record<TestData['automation'], string> = {
  complete: 'Complete', 'needs-selector': 'Needs a selector', 'needs-endpoint': 'Needs an endpoint', 'needs-sample-file': 'Needs a sample file', manual: 'Manual',
};
const AUTOMATION_WHY: Record<TestData['automation'], string> = {
  complete: 'The automated script is written and runs without anything else.',
  'needs-selector': 'The screen elements this test clicks are not identified yet.',
  'needs-endpoint': 'The service endpoint this test calls is not available yet.',
  'needs-sample-file': 'A real sample file is needed before this can be automated.',
  manual: 'A person runs this test by hand.',
};
/** The automation status as the generated project reports it, which can also wait on a confirmed value. */
type ShownAutomation = TestData['automation'] | 'needs-confirmed-value';
const SHOWN_WORDS: Record<ShownAutomation, string> = { ...AUTOMATION_WORDS, 'needs-confirmed-value': 'Needs a confirmed value' };
const SHOWN_WHY: Record<ShownAutomation, string> = { ...AUTOMATION_WHY, 'needs-confirmed-value': 'The expected outcome or a value in this case is still to be confirmed; the generated test is skipped until then.' };
const TYPE_WORDS: Record<TestData['type'], string> = { positive: 'Positive', negative: 'Negative', boundary: 'Boundary', 'non-functional': 'Non-functional' };
const LAYER_WORDS: Record<TestData['layer'], string> = { file: 'File', api: 'API', ui: 'Screen', manual: 'Manual', data: 'Data' };
const PRI_ORDER = { critical: 0, high: 1, medium: 2, low: 3 };

/** Derived on the page, never stored: the case still carries a bracketed "[... to be confirmed ...]" value. */
const UNCONFIRMED = /\[[^\]]*\bto be confirmed\b[^\]]*\]/i;
export function hasUnconfirmedValue(t: GraphNode<TestData>): boolean {
  const d = t.data;
  return UNCONFIRMED.test([t.title, d.testData, d.expected, ...(d.preconditions ?? []), ...(d.steps ?? []).flatMap((s) => [s.action, s.expected])].filter(Boolean).join(' \n '));
}

export default function TestsScreen() {
  const { key = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const role = useRole();
  const st = useStage('tests');
  const [tests, setTests] = useState<Tc[]>();
  const [reqs, setReqs] = useState<GraphNode<RequirementData>[]>([]);
  const [caps, setCaps] = useState<GraphNode<CapabilityData>[]>([]);
  const [edges, setEdges] = useState<GraphEdge[]>([]);
  const [err, setErr] = useState<string>();
  const [tab, setTab] = useState<TabId>('cases');
  const [group, setGroup] = useState<GroupBy>('requirement');
  const [q, setQ] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | TestData['type']>('all');
  const [autoFilter, setAutoFilter] = useState<'all' | 'not-complete' | 'unconfirmed'>('all');
  // The automation status the generated project itself reports (the Automation screen's numbers), by test id.
  const [generated, setGenerated] = useState<Map<string, ShownAutomation>>();
  const [openId, setOpenId] = useState<string>();
  const [editing, setEditing] = useState(false);
  const editReason = can.edit(role) ? undefined : whyNot.edit(role);

  const load = useCallback(async () => {
    try {
      setErr(undefined);
      const [n, e] = await Promise.all([api.graph.nodes(key, { kind: ['test', 'requirement', 'capability'] }), api.graph.edges(key)]);
      setTests(n.filter((x) => x.kind === 'test') as Tc[]);
      setReqs(n.filter((x) => x.kind === 'requirement') as GraphNode<RequirementData>[]);
      setCaps(n.filter((x) => x.kind === 'capability') as GraphNode<CapabilityData>[]);
      setEdges(e);
    } catch (e2) { setErr(messageOf(e2)); }
    api.automation.manifest(key).then(
      (m) => setGenerated(new Map(m.tests.map((t) => [t.testId, (t.completeness === 'support' ? 'complete' : t.completeness) as ShownAutomation]))),
      () => setGenerated(undefined),
    );
  }, [key]);
  useEffect(() => { void load(); }, [load]);
  // a removal or restore anywhere; the open case closes when it was removed
  useOnGraphChange((ids) => { void load(); setOpenId((o) => (o && ids.includes(o) ? undefined : o)); });

  // ?item=TC-0041&edit=1 (from the coverage map's "Draft tests") opens that case.
  useEffect(() => {
    const item = params.get('item');
    if (!item || !tests?.some((t) => t.id === item)) return;
    setTab('cases'); setOpenId(item); setEditing(params.get('edit') === '1' && !editReason);
    setParams((p) => { p.delete('item'); p.delete('edit'); return p; }, { replace: true });
  }, [params, tests]); // eslint-disable-line react-hooks/exhaustive-deps

  const reqById = useMemo(() => new Map(reqs.map((r) => [r.id, r])), [reqs]);
  const capByNumber = useMemo(() => new Map(caps.map((c) => [String(c.data.number), c])), [caps]);
  const verifies = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const e of edges) if (e.type === 'verifies') m.set(e.from, [...(m.get(e.from) ?? []), e.to]);
    for (const v of m.values()) v.sort(naturalCompare);
    return m;
  }, [edges]);
  const storyOf = useMemo(() => { const m = new Map<string, string>(); for (const e of edges) if (e.type === 'tests') m.set(e.from, e.to); return m; }, [edges]);
  /** Automation as the generator decides it, so this screen and the Automation screen agree; the stored field until it loads. */
  const autoOf = useCallback((t: Tc): ShownAutomation => generated?.get(t.id) ?? t.data.automation, [generated]);

  const shown = useMemo(() => (tests ?? []).filter((t) => {
    if (typeFilter !== 'all' && t.data.type !== typeFilter) return false;
    if (autoFilter === 'not-complete' && autoOf(t) === 'complete') return false;
    if (autoFilter === 'unconfirmed' && !hasUnconfirmedValue(t)) return false;
    if (q) { const s = q.toLowerCase(); if (!`${t.id} ${t.title} ${(verifies.get(t.id) ?? []).join(' ')}`.toLowerCase().includes(s)) return false; }
    return true;
  }), [tests, typeFilter, autoFilter, q, verifies, autoOf]);

  const capOfTest = (t: Tc) => {
    const r = reqById.get((verifies.get(t.id) ?? [])[0] ?? '');
    const num = r?.data.capabilityRef ? String(r.data.capabilityRef) : undefined;
    return num ? capByNumber.get(num) : undefined;
  };
  const groupBy = useCallback((t: Tc) => {
    const first = (verifies.get(t.id) ?? [])[0];
    if (group === 'requirement') {
      if (!first) return { key: 'zzz', label: <span className="amber-text">No requirement: these tests verify nothing in the requirements</span> };
      const r = reqById.get(first);
      return { key: first, label: <span>{first}<b>{r?.data.statement ?? r?.title}</b></span> };
    }
    const c = capOfTest(t);
    if (!c) return { key: 'zzz', label: <span className="amber-text">No capability</span> };
    return { key: String(c.data.number).split('.').map((x) => x.padStart(3, '0')).join('.'), label: <span>{String(c.data.number)}<b>{c.title}</b></span> };
  }, [group, verifies, reqById, capByNumber]); // eslint-disable-line react-hooks/exhaustive-deps
  // Table sorts within groups by the active sort; keep group order stable by sorting rows by the group key first.
  const rows = useMemo(() => [...shown].sort((a, b) => naturalCompare(groupBy(a).key, groupBy(b).key) || naturalCompare(a.id, b.id)), [shown, groupBy]);

  const open = (tests ?? []).find((t) => t.id === openId);
  const openCase = useCallback((t: Tc, edit = false) => { setOpenId(t.id); setEditing(edit && !editReason); }, [editReason]);
  const save = async (t: Tc, patch: { title: string; data: Partial<TData> }) => {
    try {
      const n = await api.graph.update<TData>(key, t.id, patch);
      setTests((l) => l?.map((x) => (x.id === t.id ? n : x)));
      useTrace.getState().invalidate();
      toast(`${t.id} is saved. It is now marked as edited by a person, so a re-run will not overwrite it.`, 'green');
      setEditing(false);
    } catch (e) { toast(messageOf(e), 'red'); }
  };

  const toCoverage = useCallback(() => setTab((t) => (t === 'cases' ? 'coverage' : 'cases')), []);
  useScreenAction('tests.coverage', tab === 'cases' ? 'Show the coverage map' : 'Show the test cases', toCoverage, { hint: 'v' });
  const editOpen = useCallback(() => { if (open) setEditing(true); }, [open]);
  useScreenAction('edit', open ? `Edit ${open.id}` : 'Edit the open test case', editOpen, { enabled: !!open, disabledReason: editReason });
  useShortcutGroup('Test cases', [
    { keys: ['v'], does: 'Switch between the cases and the coverage map' },
    { keys: ['o'], does: 'Open the focused test case' },
    { keys: ['e'], does: 'Edit the focused or open test case' },
    { keys: ['←', '→', '↑', '↓'], does: 'Move between coverage cells' },
    { keys: ['Enter'], does: 'On a coverage gap, list the requirements behind it' },
  ]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(document.activeElement) || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('.drawer, .dialog')) return;
      if (e.key === 'v') { e.preventDefault(); toCoverage(); }
      if (e.key === 'o') {
        const id = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-trace-id]')?.dataset.traceId;
        const t = (tests ?? []).find((x) => x.id === id);
        if (t) { e.preventDefault(); openCase(t); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toCoverage, tests, openCase]);

  const head = <PageHead eyebrow="Stage 6 · Test cases" title="How will we know it works?"
    lede="Test cases are drafted from each approved requirement: the normal case, the invalid case, every stated limit and the service levels. Each says how it will be run and what still stops it being automated."
    actions={<RunStage stage="tests" noun="test cases" onDone={load} />} />;

  if (err) return <>{head}<ErrorState title="The test cases could not be loaded" message={err} onRetry={load} /></>;
  if (!tests) return <>{head}<Loading label="Loading test cases" /></>;
  if (!tests.length) return <>{head}<Empty icon="check" title="No test cases yet" why={st?.state === 'running' ? 'The test cases are being drafted. They appear here as soon as the run finishes.' : 'Run this stage to draft positive, negative, boundary and non-functional cases for every approved requirement.'} /></>;

  const orphans = tests.filter((t) => !(verifies.get(t.id) ?? []).length);
  const covered = new Set(tests.flatMap((t) => verifies.get(t.id) ?? []));
  // Won't-have requirements are out of scope: they are not expected to have a test.
  const inScope = reqs.filter((r) => r.data.priority !== 'wont');
  const outOfScope = reqs.length - inScope.length;
  const noTest = inScope.filter((r) => !covered.has(r.id));
  const blocked = tests.filter((t) => autoOf(t).startsWith('needs'));
  const unconfirmed = tests.filter(hasUnconfirmedValue);
  const failing = tests.filter((t) => t.data.lastStatus === 'failed');
  const stale = tests.filter((t) => t.status === 'stale');

  const columns: Column<Tc>[] = [
    { key: 'id', header: 'ID', render: (t) => <span className="id">{t.id}</span>, sort: (t) => t.id, tight: true },
    { key: 'title', header: 'Test case', sort: (t) => t.title, render: (t) => (
      <div className="tc-title">
        <span className="t">{t.title}</span>
        {(t.status === 'stale' || t.assumption || t.humanEdited || t.origin === 'heuristic' || t.data.uat || hasUnconfirmedValue(t)) && (
          <span className="tc-flags">{t.data.uat && <Tag tone="teal" title="Also part of user acceptance testing">UAT</Tag>}{hasUnconfirmedValue(t) && <Tag tone="amber" title="A value in this case is still marked to be confirmed, so a pass proves less than it looks">unconfirmed value</Tag>}<NodeFlags n={t} compact /></span>
        )}
        {t.status === 'stale' && t.staleReason && <span className="xsmall amber-text">{t.staleReason}</span>}
      </div>
    ) },
    { key: 'type', header: 'Type', sort: (t) => t.data.type, render: (t) => <span className="tc-kind"><span className={`tc-type ${t.data.type}`}>{TYPE_WORDS[t.data.type]}</span><span className="xsmall muted">{LAYER_WORDS[t.data.layer]} layer</span></span>, tight: true },
    { key: 'pri', header: 'Priority', sort: (t) => PRI_ORDER[t.data.priority], render: (t) => <span className={`small ${t.data.priority === 'critical' ? 'pri-must' : ''}`}>{t.data.priority}</span>, tight: true },
    { key: 'auto', header: 'Automation and last run', sort: (t) => autoOf(t), render: (t) => (
      <span className="tc-status">
        <span className={`auto ${autoOf(t) === 'complete' ? 'complete' : autoOf(t) === 'manual' ? 'manual' : 'needs'}`} title={SHOWN_WHY[autoOf(t)]}>{SHOWN_WORDS[autoOf(t)]}</span>
        <span className={`last-run ${t.data.lastStatus ?? ''}`}>{t.data.lastStatus === 'failed' ? 'Failed last run' : t.data.lastStatus === 'passed' ? 'Passed last run' : t.data.lastStatus === 'flaky' ? 'Flaky' : <span className="muted">Not run</span>}</span>
      </span>
    ), tight: true },
    { key: 'open', header: '', label: 'Open', render: (t) => <span className="row-actions"><Button size="sm" variant="ghost" icon="panelRight" iconOnly onClick={() => openCase(t)} aria-label={`Open ${t.id}`} title={`Open ${t.id}`} /><RemoveButton ids={t.id} /></span>, tight: true },
  ];

  return (
    <div className="tests-screen">
      {head}
      <div className="stats">
        <Stat value={tests.length} label="test cases" />
        <Stat value={`${inScope.length - noTest.length}/${inScope.length}`} label={outOfScope ? "requirements in scope with a test (won't-haves left out)" : 'requirements with a test'} tone={noTest.length ? 'amber' : 'green'} />
        <Stat value={tests.filter((t) => autoOf(t) === 'complete').length} label="automated and runnable now" />
        <Stat value={blocked.length} label="waiting on something to automate" tone={blocked.length ? 'amber' : undefined} />
        <Stat value={failing.length} label="failed on the last run" tone={failing.length ? 'red' : undefined} />
      </div>

      <Tabs idBase="tc" label="Test case views" value={tab} onChange={setTab} tabs={[
        { id: 'cases', label: 'Cases', count: tests.length },
        { id: 'coverage', label: 'Coverage', count: noTest.length + orphans.length || undefined, countTone: noTest.length + orphans.length ? 'amber' : undefined },
      ]} />

      {tab === 'cases' && (
        <TabPanel idBase="tc" id="cases">
          <div className="stack" style={{ gap: 14 }}>
            <div className="tests-toolbar">
              <Segmented label="Group test cases by" value={group} onChange={setGroup} options={[{ value: 'requirement', label: 'By requirement' }, { value: 'capability', label: 'By capability' }]} />
              <label className="sr-only" htmlFor="tc-type">Test type</label>
              <select id="tc-type" className="select" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value as typeof typeFilter)}>
                <option value="all">All types</option>
                {Object.entries(TYPE_WORDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              <label className="sr-only" htmlFor="tc-auto">Automation</label>
              <select id="tc-auto" className="select" value={autoFilter} onChange={(e) => setAutoFilter(e.target.value as typeof autoFilter)}>
                <option value="all">Any automation status</option>
                <option value="not-complete">Not automated yet</option>
                <option value="unconfirmed">Still contains an unconfirmed value</option>
              </select>
              <span className="spacer" />
              <label className="sr-only" htmlFor="tc-q">Search test cases</label>
              <input id="tc-q" className="input" placeholder="Search by ID, title or requirement" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            {unconfirmed.length > 0 && (
              <p className="small amber-text row wrap">
                <span>{plural(unconfirmed.length, 'test case')} still {unconfirmed.length === 1 ? 'contains' : 'contain'} an unconfirmed value (a note in brackets saying it is “to be confirmed”). A pass on one of these proves less than it looks until a person confirms the value.</span>
                <Button size="sm" variant="ghost" onClick={() => setAutoFilter((f) => (f === 'unconfirmed' ? 'all' : 'unconfirmed'))}>{autoFilter === 'unconfirmed' ? 'Show every test case' : 'Show only these'}</Button>
              </p>
            )}
            {stale.length > 0 && <p className="small amber-text">{plural(stale.length, 'test case')} marked “stale: source changed”. Check the expected results against the reworded requirement.</p>}
            <Table rows={rows} columns={columns} rowKey={(t) => t.id} label="Test cases" groupBy={groupBy} onEdit={(t) => openCase(t, true)}
              rowTrace={(t) => ({ id: t.id, kind: 'test', title: t.title, assumption: t.assumption })}
              rowClass={(t) => (t.data.lastStatus === 'failed' ? 'row-failed' : t.status === 'stale' || t.assumption ? 'amber-row' : undefined)}
              empty={<Empty icon="search" title="No test case matches" why="Clear the search or the filters to see every test case." />} />
            <p className="xsmall muted">Automation status in words: <b>Complete</b> runs on its own; <b>Needs a selector</b>, <b>Needs an endpoint</b> and <b>Needs a sample file</b> name what is missing; <b>Manual</b> is run by a person. Press <kbd>o</kbd> on a row to open it, <kbd>e</kbd> to edit it.</p>
          </div>
        </TabPanel>
      )}
      {tab === 'coverage' && (
        <TabPanel idBase="tc" id="coverage">
          <CoverageMap projectKey={key} onChanged={load} />
        </TabPanel>
      )}

      <Drawer open={!!open} onClose={() => { setOpenId(undefined); setEditing(false); }} title={open ? `${open.id} · ${TYPE_WORDS[open.data.type]} test` : ''}
        footer={open && (editing ? undefined : <><RemoveButton ids={open.id} variant="danger" iconOnly={false} label="Remove" aria-label={`Remove ${open.id}`} /><span className="spacer" /><Button onClick={() => setOpenId(undefined)}>Close</Button><Button variant="primary" icon="edit" kbd="e" onClick={() => setEditing(true)} disabledReason={editReason}>Edit</Button></>)}>
        {open && (editing
          ? <TestEditor t={open} onCancel={() => setEditing(false)} onSave={(p) => save(open, p)} />
          : <TestDetail t={open} automation={autoOf(open)} reqs={(verifies.get(open.id) ?? []).map((id) => reqById.get(id)).filter(Boolean) as GraphNode<RequirementData>[]} story={storyOf.get(open.id)} cap={capOfTest(open)} />)}
      </Drawer>

      <GateFooter stage="tests" what={`Approving accepts ${plural(tests.length, 'test case')} as the test set for the build and for user acceptance testing.`}
        summary={`${tests.filter((t) => t.data.type === 'positive').length} positive · ${tests.filter((t) => t.data.type === 'negative').length} negative · ${tests.filter((t) => t.data.type === 'boundary').length} boundary · ${tests.filter((t) => t.data.type === 'non-functional').length} non-functional · ${plural(noTest.length, 'requirement')} without a test${outOfScope ? ` · ${outOfScope} out of scope, not tested` : ''}`}
        onApproved={load} />
    </div>
  );
}

function TestDetail({ t, automation, reqs, story, cap }: { t: Tc; automation: ShownAutomation; reqs: GraphNode<RequirementData>[]; story?: string; cap?: GraphNode<CapabilityData> }) {
  const select = (id: string, kind: 'requirement' | 'backlog', title?: string) => void useTrace.getState().select(id, { kind, title });
  return (
    <div className="tc-detail">
      <div>
        <h3 style={{ margin: '0 0 8px' }}>{t.title}</h3>
        <div className="row wrap">
          <span className={`tc-type ${t.data.type}`}>{TYPE_WORDS[t.data.type]}</span>
          <span className="muted">·</span><span className="small">{LAYER_WORDS[t.data.layer]} layer</span>
          <span className="muted">·</span><span className="small">{t.data.priority} priority</span>
          {t.data.uat && <Tag tone="teal">UAT</Tag>}
          <NodeFlags n={t} />
        </div>
      </div>
      <dl className="dl">
        <dt>Automation</dt><dd><span className={`auto ${automation === 'complete' ? 'complete' : automation === 'manual' ? 'manual' : 'needs'}`}>{SHOWN_WORDS[automation]}</span> <span className="small muted">{SHOWN_WHY[automation]}</span></dd>
        {hasUnconfirmedValue(t) && <><dt>Unconfirmed</dt><dd className="small amber-text">A value in this case is still marked “to be confirmed”. Confirm it with the named owner before relying on a pass.</dd></>}
        <dt>Last run</dt><dd>{t.data.lastStatus === 'failed' ? <span className="last-run failed">Failed</span> : t.data.lastStatus === 'passed' ? <span className="last-run passed">Passed</span> : 'Not run yet'}</dd>
        {cap && <><dt>Capability</dt><dd>{String(cap.data.number)} {cap.title}</dd></>}
      </dl>
      <section>
        <h4>Verifies</h4>
        {reqs.length ? (
          <div className="tc-reqs">
            {reqs.map((r) => <button key={r.id} type="button" className="chip-link" onClick={() => select(r.id, 'requirement', r.title)} title={r.data.statement}><span className="id">{r.id}</span><span className="ellipsis" style={{ maxWidth: 300 }}>{r.data.statement}</span></button>)}
            {story && <button type="button" className="chip-link" onClick={() => select(story, 'backlog')}><span className="id">{story}</span>story</button>}
          </div>
        ) : t.derived?.parentRemoved?.length
          ? <p className="small amber-text">Requirement removed: {t.derived.parentRemoved.join(', ')}. This test now verifies no live requirement. Restore it from Governance, Removed items, link the test to another requirement, or remove the test.</p>
          : <p className="small amber-text">This test verifies no requirement. Link it from the coverage map, or remove it.</p>}
      </section>
      <section>
        <h4>Preconditions</h4>
        {t.data.preconditions.length ? <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>{t.data.preconditions.map((p, i) => <li key={i}>{p}</li>)}</ul> : <p className="small muted">None.</p>}
      </section>
      <section>
        <h4>Steps</h4>
        {t.data.steps.length ? (
          <ol className="tc-steps">{t.data.steps.map((s, i) => <li key={i}><span>{s.action}</span><span className="exp">{s.expected}</span></li>)}</ol>
        ) : <p className="small muted">No steps written yet. Edit the test case to add them.</p>}
      </section>
      <section><h4>Test data</h4><p className="small mono" style={{ margin: 0 }}>{t.data.testData || 'None given.'}</p></section>
      <section><h4>Expected outcome</h4><p className="small" style={{ margin: 0 }}>{t.data.expected}</p></section>
    </div>
  );
}

function TestEditor({ t, onSave, onCancel }: { t: Tc; onSave: (p: { title: string; data: Partial<TData> }) => Promise<void>; onCancel: () => void }) {
  const [title, setTitle] = useState(t.title);
  const [type, setType] = useState(t.data.type);
  const [layer, setLayer] = useState(t.data.layer);
  const [priority, setPriority] = useState(t.data.priority);
  const [automation, setAutomation] = useState(t.data.automation);
  const [pre, setPre] = useState(t.data.preconditions.join('\n'));
  const [steps, setSteps] = useState(t.data.steps.length ? t.data.steps : [{ action: '', expected: '' }]);
  const [testData, setTestData] = useState(t.data.testData);
  const [expected, setExpected] = useState(t.data.expected);
  const [busy, setBusy] = useState(false);
  const setStep = (i: number, k: 'action' | 'expected', v: string) => setSteps((l) => l.map((s, j) => (j === i ? { ...s, [k]: v } : s)));
  const submit = async () => {
    setBusy(true);
    await onSave({ title: title.trim(), data: { type, layer, priority, automation, preconditions: pre.split('\n').map((s) => s.trim()).filter(Boolean), steps: steps.filter((s) => s.action.trim() || s.expected.trim()), testData, expected } });
    setBusy(false);
  };
  const missing = !title.trim() ? 'A test case needs a title.' : !expected.trim() ? 'Say what the expected outcome is.' : undefined;
  return (
    <form className="stack" style={{ gap: 14 }} onSubmit={(e) => { e.preventDefault(); if (!missing) void submit(); }}>
      <Field label="Title" htmlFor="te-title"><input id="te-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus /></Field>
      <div className="form-grid">
        <Field label="Type" htmlFor="te-type"><select id="te-type" className="select" value={type} onChange={(e) => setType(e.target.value as TestData['type'])}>{Object.entries(TYPE_WORDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="Layer" htmlFor="te-layer"><select id="te-layer" className="select" value={layer} onChange={(e) => setLayer(e.target.value as TestData['layer'])}>{Object.entries(LAYER_WORDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="Priority" htmlFor="te-pri"><select id="te-pri" className="select" value={priority} onChange={(e) => setPriority(e.target.value as TestData['priority'])}>{['critical', 'high', 'medium', 'low'].map((p) => <option key={p}>{p}</option>)}</select></Field>
        <Field label="Automation" htmlFor="te-auto"><select id="te-auto" className="select" value={automation} onChange={(e) => setAutomation(e.target.value as TestData['automation'])}>{Object.entries(AUTOMATION_WORDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
      </div>
      <Field label="Preconditions" hint="One per line." htmlFor="te-pre"><textarea id="te-pre" className="textarea" rows={3} value={pre} onChange={(e) => setPre(e.target.value)} /></Field>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="small" style={{ fontWeight: 500, marginBottom: 6 }}>Steps and expected results</legend>
        <div className="stack" style={{ gap: 8 }}>
          {steps.map((s, i) => (
            <div key={i} className="tc-step-edit">
              <span className="n">{i + 1}</span>
              <textarea className="textarea" rows={2} aria-label={`Step ${i + 1} action`} placeholder="What the tester does" value={s.action} onChange={(e) => setStep(i, 'action', e.target.value)} />
              <textarea className="textarea" rows={2} aria-label={`Step ${i + 1} expected result`} placeholder="What should happen" value={s.expected} onChange={(e) => setStep(i, 'expected', e.target.value)} />
              <Button size="sm" variant="ghost" icon="close" iconOnly aria-label={`Remove step ${i + 1}`} onClick={() => setSteps((l) => l.filter((_, j) => j !== i))} disabled={steps.length === 1} />
            </div>
          ))}
          <div><Button size="sm" icon="plus" onClick={() => setSteps((l) => [...l, { action: '', expected: '' }])}>Add a step</Button></div>
        </div>
      </fieldset>
      <Field label="Test data" hint="Synthetic values only." htmlFor="te-data"><textarea id="te-data" className="textarea" rows={2} value={testData} onChange={(e) => setTestData(e.target.value)} /></Field>
      <Field label="Expected outcome" htmlFor="te-exp" error={!expected.trim() ? 'Say what the expected outcome is.' : undefined}><textarea id="te-exp" className="textarea" rows={2} value={expected} onChange={(e) => setExpected(e.target.value)} /></Field>
      <div className="row"><span className="spacer" /><Button onClick={onCancel}>Cancel</Button><Button type="submit" variant="primary" disabled={busy || !!missing} disabledReason={missing}>Save test case</Button></div>
    </form>
  );
}
