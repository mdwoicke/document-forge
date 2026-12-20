// Stage 11, Test progress: the readiness verdict first, then execution, coverage, failures and defects,
// flaky and blocked tests, run history, and the ways results get in (upload, folder, endpoint, manual).
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { Dashboard, TestRunSummary, Moscow } from '@shared/types.ts';
import { api, messageOf, type DefectNode, type SampleState } from '../../api/client.ts';
import { useProject } from '../../store/project.ts';
import { can, useRole, whyNot } from '../../store/session.ts';
import { toast } from '../../store/ui.ts';
import { useScreenAction, SHORTCUTS } from '../../shell/keyboard.ts';
import { Button, Field, PageHead, Section, Tabs, TabPanel, Tag, plural } from '../../components/primitives.tsx';
import { Table, type Column } from '../../components/Table.tsx';
import { Drawer } from '../../components/Dialog.tsx';
import { ErrorState, Loading, Empty } from '../../components/states.tsx';
import { CoverageMap } from '../../components/CoverageMap.tsx';
import { BurnUp, DefectTrend, SegmentedBar, StatusStrip } from '../../components/charts/charts.tsx';
import { TraceTarget } from '../../trace/TraceTarget.tsx';
import { addShortcutGroup } from '../automation/CommandBlock.tsx';
import { Verdict } from './Verdict.tsx';
import { Icon } from '../../components/Icon.tsx';
import { DefectDialog, DefectList, FailureList, fmtWhen, loadFailures, type FailedResult } from './Defects.tsx';
import { RecordTab } from './Record.tsx';
import { exitDraftChanged, exitDraftOf, exitSummary, isSampleProject, parseExitDraft, type ExitDraft } from './exitCriteria.ts';
import { DeleteDialog } from '../../components/DeleteDialog.tsx';
import { useOnGraphChange } from '../../store/removal.ts';
import TestWall from './TestWall.tsx';
import '../../styles/screens-progress.css';

addShortcutGroup(SHORTCUTS, 'Test progress', [
  { keys: ['Enter'], does: 'On an exit criterion or a verdict phrase: keep its evidence open (Esc closes it)' },
  { keys: ['P', 'F', 'B'], does: 'In the manual results grid: pass, fail, or blocked with a note' },
]);

type TabId = 'coverage' | 'failures' | 'stability' | 'runs' | 'record';
const PRI: Record<Moscow, number> = { must: 0, should: 1, could: 2, wont: 3 };
const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);
const FORMAT: Record<string, string> = { junit: 'JUnit XML', 'playwright-json': 'Playwright JSON', 'cucumber-json': 'Cucumber JSON', manual: 'Manual entry' };
const SOURCE: Record<string, string> = { upload: 'uploaded', folder: 'watched folder', post: 'endpoint', manual: 'entered by hand', sample: 'sample history' };

/** #/p/KEY/progress/wall is the test wall; anything else under progress is the Test progress screen. */
export default function ProgressRoute() {
  const { sub } = useParams();
  return sub === 'wall' ? <TestWall /> : <ProgressScreen />;
}

function ProgressScreen() {
  const { key = '' } = useParams();
  const navigate = useNavigate();
  const role = useRole();
  const project = useProject((s) => s.project);
  const [dash, setDash] = useState<Dashboard>();
  const [defects, setDefects] = useState<DefectNode[]>([]);
  const [fails, setFails] = useState<FailedResult[]>([]);
  const [sample, setSample] = useState<SampleState>();
  const [err, setErr] = useState<string>();
  const [tab, setTab] = useState<TabId>('coverage');
  const [raise, setRaise] = useState<{ resultId?: string; testId?: string }>();
  const [openRun, setOpenRun] = useState<TestRunSummary>();
  const [deletingRun, setDeletingRun] = useState<TestRunSummary>();
  const [replaying, setReplaying] = useState(false);
  const [exitOpen, setExitOpen] = useState(false);
  // The recorded sample runs are offered only on the shipped sample project.
  const isSample = isSampleProject(project, key);

  const load = useCallback(async () => {
    try {
      setErr(undefined);
      const [d, df] = await Promise.all([api.results.dashboard(key), api.results.defects(key)]);
      setDash(d); setDefects(df);
      setFails(await loadFailures(key, d.runs));
    } catch (e) { setErr(messageOf(e)); }
    if (isSample) api.projects.sampleState(key).then(setSample, () => setSample(undefined));
    else setSample(undefined);
  }, [key, isSample]);
  useEffect(() => { void load(); }, [load]);
  // a defect or test removed anywhere changes the counts and the verdict
  useOnGraphChange(() => { void load(); });
  const deleteRun = async (r: TestRunSummary) => {
    await api.results.deleteRun(key, r.id);
    setDeletingRun(undefined); setOpenRun((o) => (o?.id === r.id ? undefined : o));
    toast(`The run “${r.label}” and its ${plural(r.total, 'result')} were deleted. The dashboard and the verdict were worked out again.`, 'neutral');
    await load(); void useProject.getState().refreshStages();
  };
  const runDeleteReason = can.decide(role) ? undefined : whyNot.decide(role);

  const replay = useCallback(async (all: boolean) => {
    setReplaying(true);
    try {
      const r = await api.projects.sampleResults(key, all ? 12 : undefined);
      toast(r.added ? `Loaded ${plural(r.added, 'recorded run')}: ${r.loaded} of ${r.total} are in now.` : 'Every recorded run is already loaded.', r.added ? 'green' : 'neutral');
      await load();
    } catch (e) { toast(messageOf(e), 'red'); }
    finally { setReplaying(false); }
  }, [key, load]);
  const replayNext = useCallback(() => void replay(false), [replay]);
  const goRecord = useCallback(() => setTab('record'), []);
  const canReplay = isSample && !!sample && sample.results.loaded < sample.results.total;
  useScreenAction('progress.replay', 'Replay the next recorded run of the sample', replayNext, { enabled: canReplay, disabledReason: can.decide(role) ? undefined : whyNot.decide(role) });
  useScreenAction('progress.record', 'Record test results', goRecord);

  if (err) return <ErrorState message={err} onRetry={() => void load()} />;
  if (!dash) return <Loading variant="page" label="Loading test progress" />;

  const t = dash.totals;
  return (
    <div className="progress-screen">
      <PageHead eyebrow="Stage 11 · Test progress" title="Test progress"
        lede={<>Whether {project?.name ?? 'this project'} is ready to ship, judged against its exit criteria, with the evidence for every part of the answer.</>}
        actions={<><Button icon="maximize" onClick={() => navigate(`/p/${key}/progress/wall`)}>Test wall</Button><Button icon="upload" onClick={goRecord}>Record results</Button></>} />

      {dash.notice && <div className="callout amber" role="note" aria-label="Reference run" data-testid="reference-run-notice"><Icon name="info" /><div>{dash.notice}</div></div>}

      <Verdict dash={dash} />

      <ExitCriteriaLine onChange={() => setExitOpen(true)} />

      {isSample && sample && <ReplayBar s={sample} busy={replaying} onNext={() => void replay(false)} onAll={() => void replay(true)} />}

      {dash.runs.length === 0 ? (
        <Empty icon="play" title="No results yet" why={<>{plural(t.planned, 'test case')} {t.planned === 1 ? 'is' : 'are'} planned and none has a result. Upload a report, point a pipeline at the endpoint, or record manual results.</>}
          action={<Button variant="primary" icon="upload" onClick={goRecord}>Record results</Button>} />
      ) : (
        <Section title="Execution" aside={<span className="muted small">Latest result per test, across {plural(dash.runs.length, 'run')}.</span>}>
          <div className="exec">
            <div className="exec-nums">
              <div><span className="v num">{t.planned}</span><span className="l">planned</span></div>
              <div><span className="v num">{t.executed}</span><span className="l">executed, {pct(t.executed, t.planned)}%</span></div>
              <div className="passed"><span className="v num">{t.passed}</span><span className="l">passed, {pct(t.passed, t.executed)}% of executed</span></div>
              <div className="minor"><span className="small"><b className="num">{t.failed}</b> failed · <b className="num">{t.blocked}</b> blocked · <b className="num">{t.notRun}</b> not run · <b className="num">{t.automated}</b> automated</span></div>
            </div>
            <SegmentedBar totals={t} />
            <ul className="seg-legend" aria-hidden="true">
              <li><i className="seg-passed" />Passed</li><li><i className="seg-failed" />Failed</li><li><i className="seg-blocked" />Blocked</li><li><i className="seg-notrun" />Not run</li>
            </ul>
          </div>
          <div className="card card-pad"><h3 className="chart-title">Test burn-up</h3><BurnUp points={dash.burnup} /></div>
        </Section>
      )}

      {dash.runs.length > 0 && (
        <>
          <Tabs idBase="prog" label="Test progress details" value={tab} onChange={setTab} tabs={[
            { id: 'coverage', label: 'Coverage' },
            { id: 'failures', label: 'Failures and defects', count: fails.length + defects.filter((d) => d.data.state === 'open').length || undefined, countTone: 'amber' },
            { id: 'stability', label: 'Flaky and blocked', count: dash.flaky.length + dash.blocked.length || undefined },
            { id: 'runs', label: 'Runs', count: dash.runs.length },
            { id: 'record', label: 'Record results' },
          ]} />
          <TabPanel idBase="prog" id={tab}>
            {tab === 'coverage' && <CoverageTab dash={dash} projectKey={key} />}
            {tab === 'failures' && (
              <>
                <Section title="Failed in recent runs" aside={<span className="muted small">Select a failure to see its requirement and source sentence.</span>}>
                  <FailureList items={fails} defects={defects} onRaise={(r) => setRaise({ resultId: r.id, testId: r.testId })} />
                </Section>
                <Section title="Defects">
                  {dash.defects.length > 0 && <div className="card card-pad"><h3 className="chart-title">Defect trend</h3><DefectTrend points={dash.defects} /></div>}
                  <DefectList projectKey={key} defects={defects} onChange={() => void load()} />
                </Section>
              </>
            )}
            {tab === 'stability' && <StabilityTab dash={dash} />}
            {tab === 'runs' && <RunsTab runs={dash.runs} onOpen={setOpenRun} onDelete={runDeleteReason ? undefined : setDeletingRun} />}
            {tab === 'record' && <RecordTab projectKey={key} onChanged={() => void load()} />}
          </TabPanel>
        </>
      )}
      {dash.runs.length === 0 && <div className="record-solo"><RecordTab projectKey={key} onChanged={() => void load()} /></div>}

      <DeleteDialog open={!!deletingRun} title={deletingRun ? `Delete the run “${deletingRun.label}”` : 'Delete the run'} confirmLabel="Delete the run and its results"
        onClose={() => setDeletingRun(undefined)} onConfirm={() => deleteRun(deletingRun!)}>
        {deletingRun && <p className="small">{fmtWhen(deletingRun.ranAt)}: {deletingRun.passed} passed, {deletingRun.failed} failed, {deletingRun.blocked} blocked{deletingRun.unmatched ? `, ${deletingRun.unmatched} unmatched` : ''}. The run and every result in it are deleted, and the dashboard and the verdict are worked out again without it. Defects raised from it stay.</p>}
      </DeleteDialog>
      <ExitCriteriaDrawer open={exitOpen} projectKey={key} onClose={() => setExitOpen(false)} onSaved={() => { setExitOpen(false); void load(); }} />
      <DefectDialog projectKey={key} from={raise} onClose={() => setRaise(undefined)} onSaved={() => void load()} />
      <RunDrawer projectKey={key} run={openRun} onClose={() => setOpenRun(undefined)} onRaise={(r) => { setOpenRun(undefined); setRaise({ resultId: r.id, testId: r.testId }); }} />
    </div>
  );
}

// ---------- exit criteria: the bar the verdict is measured against (project settings) ----------
function ExitCriteriaLine({ onChange }: { onChange: () => void }) {
  const role = useRole();
  const exit = useProject((s) => s.project?.settings.exitCriteria);
  return (
    <div className="row wrap small exit-line" data-testid="exit-criteria-line" style={{ gap: 'var(--s2)', color: 'var(--muted)', padding: 'var(--s2) var(--s3)', background: 'var(--surface-2)', borderRadius: 'var(--radius)', margin: 'var(--s3) 0' }}>
      <b style={{ color: 'var(--ink)' }}>Exit criteria:</b>
      <span style={{ flex: '1 1 360px' }}>{exitSummary(exit).join(' · ')}</span>
      <Button size="sm" variant="ghost" icon="gear" onClick={onChange}>{can.edit(role) ? 'Change' : 'View'}</Button>
    </div>
  );
}

function ExitCriteriaDrawer({ open, projectKey, onClose, onSaved }: { open: boolean; projectKey: string; onClose: () => void; onSaved: () => void }) {
  const project = useProject((s) => s.project);
  const role = useRole();
  const saved = project?.settings.exitCriteria;
  const [d, setD] = useState<ExitDraft>(() => exitDraftOf(saved));
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) setD(exitDraftOf(saved)); }, [open, saved]);
  const editable = can.edit(role);
  const parsed = parseExitDraft(d);
  const problem = parsed.ok ? undefined : parsed.problem;
  const changed = exitDraftChanged(d, saved);
  const reason = !editable ? whyNot.edit(role) : problem ?? (changed ? undefined : 'Nothing has changed yet.');
  const set = (k: keyof ExitDraft) => (e: ChangeEvent<HTMLInputElement>) => setD((x) => ({ ...x, [k]: k === 'requireAllMustHaveCovered' ? e.target.checked : e.target.value }));
  const save = async () => {
    if (!project || !parsed.ok) return;
    setBusy(true);
    try {
      const updated = await api.projects.update(projectKey, { settings: { ...project.settings, exitCriteria: parsed.value } });
      useProject.setState({ project: updated });
      toast('Exit criteria saved. The verdict is worked out again against the new bar.', 'green');
      onSaved();
    } catch (e) { toast(messageOf(e), 'red'); } finally { setBusy(false); }
  };
  const num = (id: keyof ExitDraft, label: string, hint: string, max?: number) => (
    <Field label={label} htmlFor={`ec-${id}`} hint={hint}>
      <input id={`ec-${id}`} className="input" type="number" min={0} max={max} step={max ? 'any' : 1} value={d[id] as string} onChange={set(id)} disabled={!editable} />
    </Field>
  );
  return (
    <Drawer open={open} onClose={onClose} title="Exit criteria"
      footer={<><Button onClick={onClose}>{editable ? 'Cancel' : 'Close'}</Button><span className="spacer" />{editable && <Button variant="primary" icon="check" onClick={() => void save()} disabled={busy} disabledReason={reason}>{busy ? 'Saving' : 'Save'}</Button>}</>}>
      <div className="stack">
        <p className="small muted">These are project settings. The verdict on this page is measured against them, and every change is written to the audit log with its old and new value.{editable ? '' : ` ${whyNot.edit(role)}`}</p>
        {num('minExecutedPct', 'Tests executed (at least, %)', 'Share of planned test cases with a result. Blocked tests count as not executed.', 100)}
        {num('minPassPct', 'Pass rate (at least, % of executed)', 'Share of executed tests whose latest result is a pass.', 100)}
        {num('maxOpenCritical', 'Open critical defects (at most)', 'A failed test with no defect logged counts against this limit too.')}
        {num('maxOpenHigh', 'Open high defects (at most)', 'High-severity defects still open.')}
        {num('maxFlaky', 'Flaky tests (at most)', 'A test is flaky when its last five results flip between pass and fail at least twice.')}
        <label className="check"><input type="checkbox" checked={d.requireAllMustHaveCovered} onChange={set('requireAllMustHaveCovered')} disabled={!editable} /> <span>Every must-have requirement must have a passing test</span></label>
        {editable && problem && <p className="small amber-text" role="alert">{problem}</p>}
      </div>
    </Drawer>
  );
}

function ReplayBar({ s, busy, onNext, onAll }: { s: SampleState; busy: boolean; onNext: () => void; onAll: () => void }) {
  const role = useRole();
  const r = s.results; const left = r.total - r.loaded;
  const next = r.runs.find((x) => !x.loaded);
  return (
    <div className="replay card">
      <div className="replay-marks" aria-hidden="true">{r.runs.map((x) => <i key={x.run} className={x.loaded ? 'on' : ''} />)}</div>
      <div className="grow">
        <b>Sample history: {r.loaded} of {r.total} recorded runs loaded</b>
        <p className="small muted">{left ? `Next: ${next?.label}, ${next ? fmtWhen(next.ranAt) : ''}. Load runs one at a time to watch the verdict change.` : 'Every recorded run is loaded. This is where the sample project ends up.'}</p>
      </div>
      {left > 0 && <Button icon="play" onClick={onNext} disabled={busy} disabledReason={can.decide(role) ? undefined : whyNot.decide(role)}>Load the next run</Button>}
      {left > 1 && <Button variant="ghost" onClick={onAll} disabled={busy} disabledReason={can.decide(role) ? undefined : whyNot.decide(role)}>Load all</Button>}
    </div>
  );
}

type ReqRow = Dashboard['byRequirement'][number];
function CoverageTab({ dash, projectKey }: { dash: Dashboard; projectKey: string }) {
  const cols: Column<ReqRow>[] = [
    { key: 'id', header: 'Requirement', render: (r) => <span className="id">{r.reqId}</span>, sort: (r) => Number(r.reqId.replace(/\D/g, '')), tight: true },
    { key: 'title', header: 'Statement', render: (r) => <span className="clamp2">{r.title}{r.group ? <span className="xsmall muted"> ({r.group === 'assumption' ? 'stated assumption' : 'obligation on another party'}: left out of must-have coverage)</span> : null}</span> },
    { key: 'pri', header: 'Priority', render: (r) => <span className={`pri pri-${r.priority}`}>{r.priority === 'must' ? 'Must' : r.priority === 'should' ? 'Should' : r.priority === 'could' ? 'Could' : "Won't"}</span>, sort: (r) => PRI[r.priority] * 1000 + Number(r.reqId.replace(/\D/g, '')), tight: true },
    { key: 'tests', header: 'Tests', render: (r) => r.tests || (r.priority === 'wont' ? <span className="muted">none</span> : <span className="red-text">none</span>), sort: (r) => r.tests, num: true, tight: true },
    { key: 'passed', header: 'Passed', render: (r) => r.passed, sort: (r) => r.passed, num: true, tight: true },
    { key: 'failed', header: 'Failed', render: (r) => (r.failed ? <span className="red-text">{r.failed}</span> : 0), sort: (r) => r.failed, num: true, tight: true },
    { key: 'notRun', header: 'Not run', render: (r) => r.notRun, sort: (r) => r.notRun, num: true, tight: true },
    { key: 'state', header: 'Covered', label: 'Coverage state', render: (r) => <CovMark r={r} />, sort: (r) => (r.tests === 0 ? 0 : r.failed ? 1 : r.passed === r.tests ? (r.unconfirmed ? 2.5 : 3) : 2), tight: true },
  ];
  const o = dash.orphans;
  return (
    <>
      <Section title="By capability"><CoverageMap projectKey={projectKey} compact /></Section>
      <Section title="By requirement" aside={<span className="muted small">Must-haves first. Select a row to trace it.</span>}>
        <Table rows={dash.byRequirement} columns={cols} rowKey={(r) => r.reqId} label="Coverage by requirement" initialSort={{ key: 'pri', dir: 'asc' }}
          rowTrace={(r) => ({ id: r.reqId, kind: 'requirement', title: r.title })} maxHeight={520} />
      </Section>
      {(o.requirementsWithoutTests.length > 0 || o.testsWithoutRequirement.length > 0) && (
        <Section title="Orphans">
          <div className="orphans">
            {o.requirementsWithoutTests.length > 0 && <div className="card card-pad"><b>{plural(o.requirementsWithoutTests.length, 'requirement')} with no test</b><p className="small muted">Nothing verifies these yet, so their coverage cannot be shown.</p><IdList ids={o.requirementsWithoutTests} kind="requirement" /></div>}
            {o.testsWithoutRequirement.length > 0 && <div className="card card-pad"><b>{plural(o.testsWithoutRequirement.length, 'test')} linked to no requirement</b><p className="small muted">These run, but their results count toward no requirement.</p><IdList ids={o.testsWithoutRequirement} kind="test" /></div>}
          </div>
        </Section>
      )}
    </>
  );
}
function CovMark({ r }: { r: ReqRow }) {
  if (r.priority === 'wont' && r.tests === 0) return <Tag>out of scope, not tested</Tag>;
  if (r.group && r.tests === 0) return <Tag>{r.group === 'assumption' ? 'stated assumption' : 'obligation on another party'}, not counted</Tag>;
  if (r.tests === 0) return <Tag tone="red">no test</Tag>;
  if (r.failed) return <Tag tone="red">failing</Tag>;
  if (r.passed === r.tests && r.unconfirmed) return <span title={`Its tests pass, but ${r.unconfirmed} is still open or unsettled, so it does not count as proven.`}><Tag tone="amber">Passing, but unconfirmed: {r.unconfirmed}</Tag></span>;
  if (r.passed === r.tests) return <Tag tone="green">passing</Tag>;
  if (r.passed) return <Tag tone="amber">partly run</Tag>;
  return <Tag>not run</Tag>;
}
function IdList({ ids, kind }: { ids: string[]; kind: 'requirement' | 'test' }) {
  return <div className="ev-ids">{ids.map((id) => <TraceTarget key={id} id={id} as="span" kind={kind} className="ev-id">{id}</TraceTarget>)}</div>;
}

function StabilityTab({ dash }: { dash: Dashboard }) {
  return (
    <>
      <Section title="Flaky tests" aside={<span className="muted small">A test is flaky when its last five executed results flip between pass and fail at least twice.</span>}>
        {dash.flaky.length === 0 ? <p className="small muted">No test is flaky in its last five results.</p> : (
          <ul className="list-plain plain-rows">
            {dash.flaky.map((f) => (
              <TraceTarget key={f.testId} id={f.testId} kind="test" title={f.title} as="li" className="prow">
                <span className="id">{f.testId}</span><span className="ellipsis grow">{f.title}</span>
                <StatusStrip statuses={f.lastStatuses} /><span className="xsmall muted num">{plural(f.flips, 'flip')}</span>
              </TraceTarget>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Blocked" aside={<span className="muted small">Blocked tests count as not executed.</span>}>
        {dash.blocked.length === 0 ? <p className="small muted">Nothing is blocked in the latest results.</p> : (
          <ul className="list-plain plain-rows">
            {dash.blocked.map((b) => (
              <TraceTarget key={b.testId} id={b.testId} kind="test" title={b.title} as="li" className="prow blocked">
                <span className="id">{b.testId}</span>
                <span className="grow"><b>{b.title}</b><span className="small muted block">{b.reason}</span></span>
              </TraceTarget>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}

function RunsTab({ runs, onOpen, onDelete }: { runs: TestRunSummary[]; onOpen: (r: TestRunSummary) => void; onDelete?: (r: TestRunSummary) => void }) {
  const cols: Column<TestRunSummary>[] = [
    { key: 'at', header: 'When', render: (r) => <span className="num small">{fmtWhen(r.ranAt)}</span>, sort: (r) => r.ranAt, tight: true },
    { key: 'label', header: 'Run', render: (r) => <button type="button" className="linkish" onClick={() => onOpen(r)}>{r.label}</button>, sort: (r) => r.label },
    { key: 'src', header: 'Source', render: (r) => <span className="small muted">{FORMAT[r.format] ?? r.format}, {SOURCE[r.source] ?? r.source}{r.origin === 'reference' && <> <Tag tone="amber" title="These results tested the generated reference validator, not the system under test. They are left out of the verdict.">reference validator</Tag></>}</span> },
    { key: 'p', header: 'Passed', render: (r) => r.passed, sort: (r) => r.passed, num: true, tight: true },
    { key: 'f', header: 'Failed', render: (r) => (r.failed ? <span className="red-text">{r.failed}</span> : 0), sort: (r) => r.failed, num: true, tight: true },
    { key: 'b', header: 'Blocked', render: (r) => r.blocked, sort: (r) => r.blocked, num: true, tight: true },
    { key: 'u', header: 'Unmatched', render: (r) => (r.unmatched ? <span title="Results whose name carried no test case id">{r.unmatched}</span> : 0), sort: (r) => r.unmatched, num: true, tight: true },
    ...(onDelete ? [{ key: 'act', header: <span className="sr-only">Actions</span>, label: 'Actions', tight: true, render: (r: TestRunSummary) => <span className="row-actions"><Button size="sm" variant="ghost" icon="trash" iconOnly aria-label={`Delete the run ${r.label}`} onClick={() => onDelete(r)} /></span> } as Column<TestRunSummary>] : []),
  ];
  return <Table rows={runs} columns={cols} rowKey={(r) => r.id} label="Run history" initialSort={{ key: 'at', dir: 'desc' }} maxHeight={560} />;
}

function RunDrawer({ projectKey, run, onClose, onRaise }: { projectKey: string; run?: TestRunSummary; onClose: () => void; onRaise: (r: FailedResult) => void }) {
  const role = useRole();
  const [res, setRes] = useState<FailedResult[]>();
  const [err, setErr] = useState<string>();
  const last = useRef<string>();
  useEffect(() => {
    if (!run || last.current === run.id) return;
    last.current = run.id; setRes(undefined); setErr(undefined);
    api.results.run(projectKey, run.id).then((d) => setRes(d.results.map((r) => ({ ...r, runLabel: d.run.label }))), (e) => setErr(messageOf(e)));
  }, [projectKey, run]);
  useEffect(() => { if (!run) last.current = undefined; }, [run]);
  const sorted = useMemo(() => [...(res ?? [])].sort((a, b) => ['failed', 'blocked', 'flaky', 'skipped', 'passed'].indexOf(a.status) - ['failed', 'blocked', 'flaky', 'skipped', 'passed'].indexOf(b.status)), [res]);
  return (
    <Drawer open={!!run} onClose={onClose} title={run?.label ?? 'Run'}>
      {run && <p className="small muted">{fmtWhen(run.ranAt)} · {FORMAT[run.format] ?? run.format} · {run.passed} passed, {run.failed} failed, {run.blocked} blocked, {run.unmatched} unmatched</p>}
      {err && <ErrorState compact message={err} />}
      {!res && !err && <Loading lines={6} />}
      {res && (
        <ul className="list-plain run-results">
          {sorted.map((r) => {
            const inner = (
              <>
                <span className={`rmark s-${r.status}`} aria-label={r.status}>{r.status === 'passed' ? 'P' : r.status === 'failed' ? 'F' : r.status === 'blocked' ? 'B' : 'S'}</span>
                <span className="grow"><span className="small">{r.name}</span>{r.message && <span className="xsmall muted block">{r.message}</span>}{!r.testId && <span className="xsmall muted block">Not matched to a test case.</span>}</span>
                {r.status === 'failed' && r.testId && <Button size="sm" onClick={() => onRaise(r)} disabledReason={can.decide(role) ? undefined : whyNot.decide(role)}>Raise defect</Button>}
              </>
            );
            return r.testId ? <TraceTarget key={r.id} id={r.testId} kind="test" title={r.name} as="li" className="rrow">{inner}</TraceTarget> : <li key={r.id} className="rrow">{inner}</li>;
          })}
        </ul>
      )}
    </Drawer>
  );
}
