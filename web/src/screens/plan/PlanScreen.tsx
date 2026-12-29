// Stage 8, Plan: the approved backlog sequenced into sprints, the release timeline, dependencies and
// the critical path, the RAID log (editable), and the Scrum documents (RACI, ready and done,
// ceremonies, status report, stakeholder update) rendered with the shared document renderer.
// There is no gate: the plan is a view the Delivery Manager adjusts.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import type { DocModel, DocType, GraphNode, RiskData } from '@shared/types.ts';
import { api, messageOf, type ServedBlock } from '../../api/client.ts';
import { useProject, useStage } from '../../store/project.ts';
import { can, useRole, whyNot } from '../../store/session.ts';
import { toast, useUi } from '../../store/ui.ts';
import { Button, Callout, Field, Meter, PageHead, Segmented, Stat, Tabs, TabPanel, Tag, plural } from '../../components/primitives.tsx';
import { Drawer } from '../../components/Dialog.tsx';
import { Table, type Column } from '../../components/Table.tsx';
import { ErrorState, Loading, Empty } from '../../components/states.tsx';
import { TraceTarget } from '../../trace/TraceTarget.tsx';
import { DocExcerpt, blockText, headingParts } from '../documents/BlockView.tsx';
import { ExportMenu, download } from '../documents/DocumentsScreen.tsx';
import type { SprintPlan, PlannedStory, Milestone } from './types.ts';
import { DependencyMap } from './DependencyMap.tsx';
import { LongPoles } from './LongPoles.tsx';
import { ReviewGates } from './ReviewGates.tsx';
import { WaitMap } from './waitmap/WaitMap.tsx';
import { useOpenSlipCount } from './waitmap/waitmap-api.ts';
import { tightCount } from './longpole-logic.ts';
import type { LongPoles as LongPolesData } from '@shared/longpole.ts';
import { Icon } from '../../components/Icon.tsx';
import { analyseDependencies, type DepAnalysis, type DepEdge, type DepNode } from '@shared/depgraph.ts';
import { StakeholdersRegister } from './StakeholdersTab.tsx';
import type { Drafts, SetDrafts } from './stakeholders/GapsPanel.tsx';
import { RemoveButton } from '../../components/RemoveDialog.tsx';
import { useOnGraphChange } from '../../store/removal.ts';
import '../../styles/screens-plan.css';

type TabId = 'sprints' | 'release' | 'deps' | 'waits' | 'poles' | 'gates' | 'raid' | 'raci' | 'ready' | 'ceremonies' | 'status' | 'update';
type Risk = GraphNode<RiskData>;
const LENGTHS = [2, 3, 5, 10, 15];
const PRIO: Record<string, string> = { must: 'Must', should: 'Should', could: 'Could', wont: "Won't" };
/** The dependency analysis Plan > Dependencies shows (the same shared code and the same inputs), so the summary tile
 *  and the Sprints tab tags name the same chain and the same slack. */
function chainAnalysis(plan: SprintPlan): DepAnalysis {
  const nodes: DepNode[] = plan.sprints.flatMap((s) => s.stories.map((x) => ({ id: x.id, points: x.points, sprint: s.number })));
  const placed = new Set(nodes.map((n) => n.id));
  const edges: DepEdge[] = plan.sprints.flatMap((s) => s.stories.flatMap((x) => x.dependsOn.filter((b) => placed.has(b)).map((b) => ({ before: b, after: x.id }))));
  return analyseDependencies(nodes, edges);
}
const d = (iso: string, year = false) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });

export default function PlanScreen() {
  const { key = '' } = useParams();
  const role = useRole();
  const project = useProject((s) => s.project);
  const st = useStage('plan');
  // the open tab is in the address (?tab=gates), so a link from Home, the rail or a copied message opens the right one
  const [params, setParams] = useSearchParams();
  const wanted = params.get('tab');
  const tab: TabId = TABS('').find((t) => t.id === wanted)?.id ?? 'sprints';
  const setTab = useCallback((t: TabId) => setParams((p) => { if (t === 'sprints') p.delete('tab'); else p.set('tab', t); return p; }, { replace: true }), [setParams]);
  const slips = useOpenSlipCount(key);
  const [plan, setPlan] = useState<SprintPlan>();
  const [err, setErr] = useState<string>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [risks, setRisks] = useState<Risk[]>();
  const [poles, setPoles] = useState<LongPolesData>();
  const [polesErr, setPolesErr] = useState<string>();
  const raidLabel = project?.settings.raidLabel || 'RAID';
  // names typed on Stakeholders and not saved yet: kept while this screen is open, for one project, in memory only
  const [typed, setTyped] = useState<{ project: string; drafts: Drafts }>({ project: key, drafts: {} });
  const setDrafts: SetDrafts = useCallback((next) => setTyped((t) => ({ project: key, drafts: next(t.project === key ? t.drafts : {}) })), [key]);

  const load = useCallback(async () => {
    setErr(undefined);
    try {
      const [p, r] = await Promise.all([api.plan.get(key), api.graph.nodes<RiskData>(key, { kind: 'risk' }).catch(() => [] as Risk[])]);
      setPlan(p); setRisks(r.filter((x) => x.status !== 'retired'));
    } catch (e) { setErr(messageOf(e)); }
  }, [key]);
  useEffect(() => { void load(); }, [load]);
  // removing a story or a RAID item anywhere changes the sprints and the log
  useOnGraphChange(() => { void load(); });
  // the long poles follow the plan: worked out again whenever it is loaded or replanned
  const loadPoles = useCallback(() => { setPolesErr(undefined); api.plan.longPoles(key).then(setPoles).catch((e) => setPolesErr(messageOf(e))); }, [key]);
  useEffect(() => { if (plan) loadPoles(); }, [loadPoles, plan]);

  const editReason = can.edit(role) ? undefined : whyNot.edit(role);
  const openSettings = useCallback(() => setSettingsOpen(true), []);
  useEffect(() => useUi.getState().registerAction({ id: 'plan-settings', label: 'Change sprint length, capacity or start date', run: openSettings, disabledReason: editReason }), [openSettings, editReason]);
  useEffect(() => {
    const offs = TABS(raidLabel).map((t) => useUi.getState().registerAction({ id: `plan-tab-${t.id}`, label: `Plan: ${t.label}`, run: () => setTab(t.id) }));
    return () => offs.forEach((f) => f());
  }, [raidLabel, setTab]);

  if (err) return <ErrorState title="The plan could not be loaded" message={err} onRetry={load} />;
  if (!plan) return <Loading variant="page" label="Sequencing the backlog into sprints" />;
  const goLive = plan.release.goLive;
  const deps = chainAnalysis(plan);
  const longest = deps.critical;
  const tabs = TABS(raidLabel).map((t) => (t.id === 'sprints' && plan.unplaceable.length ? { ...t, count: plan.unplaceable.length, countTone: 'amber' as const } : t.id === 'waits' && slips ? { ...t, count: slips, countTone: 'amber' as const } : t.id === 'raid' && risks?.length ? { ...t, count: risks.length } : t.id === 'poles' && tightCount(poles) ? { ...t, count: tightCount(poles), countTone: 'amber' as const } : t));

  return (
    <div className="plan-screen">
      <PageHead eyebrow="Stage 8 · Plan" title="Plan"
        lede={<>When the work can be delivered, and what could move the date. The approved backlog in {plural(plan.sprints.length, 'sprint')} of {plan.settings.sprintLengthDays} working days at {Math.min(plan.settings.velocityAssumption, plan.settings.teamCapacityPerSprint)} story points each (capacity {plan.settings.teamCapacityPerSprint}), in dependency and priority order, cutover last. This is a forecast, not a commitment: change the settings and the plan is redrawn.</>}
        actions={<Button icon="gear" onClick={openSettings} disabledReason={editReason}>Sprint settings</Button>} />
      <div className="stats">
        <Stat value={plan.totals.placed} label={`of ${plan.totals.stories} stories in sprints${plan.afterGoLive?.length ? `, ${plan.afterGoLive.length} after go-live` : ''}`} tone={plan.unplaceable.length ? 'amber' : undefined} />
        <Stat value={plan.totals.placedPoints} label={`of ${plan.totals.points} story points planned`} />
        <Stat value={plan.sprints.length} label={plan.sprints.length === 1 ? 'sprint' : 'sprints'} />
        <Stat value={goLive ? d(goLive) : 'Not set'} label={goLive ? `go-live, ${goLive.slice(0, 4)}` : 'go-live'} />
        <Stat value={longest?.points ?? 0} label={!longest ? 'story points on a dependency chain: no story waits on another' : longest.slack === 0 ? `story points on the critical path, no slack; go-live set by ${longest.ids[longest.ids.length - 1]}` : `story points on the longest chain; its first story has ${plural(longest.slack, 'sprint')} of slack`} />
      </div>
      {st?.state === 'locked' && <Callout tone="amber" icon="lock">Earlier stages are not approved, so this plan may change.</Callout>}
      {(plan.gap || (plan.targets?.length ?? 0) > 0) && <CommittedDates plan={plan} />}
      {plan.sprints.length > 0 && <p className="small" style={{ margin: 0 }}><Link to={`/p/${key}/tradedesk`}>Open the scope trading desk</Link> <span className="muted">to see what moving requirements after go-live does to the date.</span></p>}

      <Tabs idBase="plan" label="Plan views" tabs={tabs} value={tab} onChange={setTab} />
      <TabPanel idBase="plan" id={tab}>
        {tab === 'sprints' && <SprintsTab plan={plan} deps={deps} onSettings={openSettings} editReason={editReason} />}
        {tab === 'release' && <ReleaseTab plan={plan} />}
        {tab === 'deps' && <DependencyMap plan={plan} projectKey={key} />}
        {tab === 'waits' && <WaitMap />}
        {tab === 'poles' && <LongPoles data={poles} err={polesErr} onRetry={loadPoles} />}
        {tab === 'gates' && <ReviewGates />}
        {tab === 'raid' && <RaidTab label={raidLabel} risks={risks ?? []} projectKey={key} editReason={editReason} onSaved={(n) => setRisks((rs) => rs?.map((x) => (x.id === n.id ? n : x)))} />}
        {tab === 'raci' && <DocTab projectKey={key} type="raci" lead="Who is responsible, accountable, consulted and informed for each area of work. Each row has exactly one accountable role." />}
        {tab === 'ready' && <DocTab projectKey={key} type="dor-dod" lead="The checklists every story passes before it enters a sprint and before it is called done." />}
        {tab === 'ceremonies' && <DocTab projectKey={key} type="ceremonies" lead={<CeremonyNote days={plan.settings.sprintLengthDays} />} />}
        {tab === 'status' && <DocTab projectKey={key} type="status-report" copy lead="The weekly status report, built live from the graph: stages, counts, blocking questions, risks and next steps. Copy it into an email or export it." />}
        {tab === 'update' && (
          <div className="stack">
            <StakeholdersRegister projectKey={key} drafts={typed.project === key ? typed.drafts : {}} setDrafts={setDrafts} />
            <section className="stack sh-update" aria-labelledby="sh-update-h">
              <h3 id="sh-update-h">Update for sponsors</h3>
              <DocTab projectKey={key} type="stakeholder-update" copy lead="A short, plain update for sponsors and business stakeholders, without delivery jargon." />
            </section>
          </div>
        )}
      </TabPanel>

      <SettingsDrawer open={settingsOpen} onClose={() => setSettingsOpen(false)} plan={plan} projectKey={key} onPlanned={(p) => { setPlan(p); setSettingsOpen(false); }} />
    </div>
  );
}

/** The plan's gap against dates the sources commit to (amber: a person has to decide), and those dates. */
function CommittedDates({ plan }: { plan: SprintPlan }) {
  const targets = plan.targets ?? [];
  const list = targets.length > 0 && (
    <details className="plan-targets">
      <summary>Dates the sources commit to ({targets.length})</summary>
      <ul className="list-plain">
        {targets.map((t, i) => (
          <li key={`${t.kind}-${t.date}-${i}`} className="plan-target">
            <span className="plan-target-head">
              <b>{t.kind.charAt(0).toUpperCase() + t.kind.slice(1)}</b> by {t.dateText || d(t.date, true)}
              {t.met ? <Tag tone="green">The plan meets it</Tag> : <Tag tone="amber">{t.weeksLate > 0 ? `${plural(t.weeksLate, 'week')} late` : 'Missed'}</Tag>}
              {t.planDate && <span className="muted small">plan: {d(t.planDate, true)}</span>}
            </span>
            {t.sentence && <span className="small">"{t.sentence}"{t.source && <span className="muted"> ({t.source})</span>}</span>}
          </li>
        ))}
      </ul>
    </details>
  );
  // the gap is long: one line until opened, so the plan itself stays above the fold
  return plan.gap ? (
    <details className="plan-gap">
      <summary><Icon name="alert" size={14} /><span className="plan-gap-line">{plan.gap}</span><span className="plan-gap-more">Show</span></summary>
      <p>{plan.gap}</p>
      {list}
    </details>
  ) : <div className="card plan-targets-card">{list}</div>;
}

const TABS = (raid: string): { id: TabId; label: string; count?: number; countTone?: 'amber' }[] => [
  { id: 'sprints', label: 'Sprints' }, { id: 'release', label: 'Release' }, { id: 'deps', label: 'Dependencies' }, { id: 'waits', label: 'Who waits on whom' }, { id: 'poles', label: 'Long poles' }, { id: 'gates', label: 'Review gates' }, { id: 'update', label: 'Stakeholders' },
  { id: 'raid', label: raid }, { id: 'raci', label: 'RACI' }, { id: 'ready', label: 'Ready and done' }, { id: 'ceremonies', label: 'Scrum events' },
  { id: 'status', label: 'Status' },
];

// ---------- sprint plan ----------
function SprintsTab({ plan, deps, onSettings, editReason }: { plan: SprintPlan; deps: DepAnalysis; onSettings: () => void; editReason?: string }) {
  const onLongest = new Set(deps.critical?.ids ?? []);
  const chainTag = (id: string): ChainTag | undefined => {
    const slack = deps.slack[id];
    if (slack === 0 && (onLongest.has(id) || deps.chains.some((c) => c.ids.includes(id)))) return { critical: true, slack };
    return onLongest.has(id) ? { critical: false, slack: slack ?? 0 } : undefined;
  };
  if (!plan.totals.stories) return <Empty icon="rules" title="There are no stories to plan" why="The plan is built from the approved backlog. Approve the Backlog stage, with estimates, and the stories appear here in sprints." />;
  return (
    <div className="stack sprints-tab">
      <div className="row wrap plan-settings-line small">
        <span><b>{plan.settings.sprintLengthDays}</b> working days per sprint</span><span className="sep" aria-hidden="true">·</span>
        <span><b>{plan.settings.teamCapacityPerSprint}</b> points capacity</span><span className="sep" aria-hidden="true">·</span>
        <span><b>{plan.settings.velocityAssumption}</b> points velocity</span><span className="sep" aria-hidden="true">·</span>
        <span>starts <b>{d(plan.settings.sprintStartDate, true)}</b></span>
        <span className="spacer" />
        <Button size="sm" variant="ghost" icon="gear" onClick={onSettings} disabledReason={editReason}>Change</Button>
      </div>
      {plan.unplaceable.length > 0 && (
        <section className="card amber-edge unplaced" aria-labelledby="unplaced-h">
          <div className="card-head"><h3 id="unplaced-h">{plural(plan.unplaceable.length, 'story', 'stories')} not placed</h3><span className="muted small">Fix these in the Backlog stage and the plan picks them up.</span></div>
          <ul className="list-plain card-body">
            {plan.unplaceable.map((u) => (
              <TraceTarget key={u.id} as="li" id={u.id} kind="backlog" title={u.title} className="unplaced-row">
                <span className="id">{u.id}</span><span className="grow"><b>{u.title}</b><span className="small muted">{u.reason}</span></span>
              </TraceTarget>
            ))}
          </ul>
        </section>
      )}
      <div className="sprint-list">
        {plan.sprints.map((s) => (
          <section key={s.number} className="card sprint" aria-labelledby={`sp-${s.number}`}>
            <div className="sprint-head">
              <div>
                <h3 id={`sp-${s.number}`}>{s.name}</h3>
                <span className="muted small">{d(s.start)} to {d(s.end, true)}</span>
              </div>
              <div className="sprint-load">
                <span className="small num" title={`Planned to ${s.target ?? plan.settings.velocityAssumption} points (the velocity${s.holidayNote ? ', less the holidays' : ''}); capacity ${s.availableCapacity ?? s.capacity}${s.availableCapacity !== undefined && s.availableCapacity !== s.capacity ? ` after holidays (${s.capacity} without them)` : ''}.`}><b>{s.points}</b> of {s.target ?? plan.settings.velocityAssumption} points planned{s.points > plan.settings.velocityAssumption && <span className="amber-text"> · above the velocity of {plan.settings.velocityAssumption}</span>}</span>
                <Meter value={Math.min(100, s.loadPct)} label={`${s.points} points, ${s.loadPct} percent of the ${s.availableCapacity !== undefined && s.availableCapacity !== s.capacity ? 'available ' : ''}capacity of ${s.availableCapacity ?? s.capacity}`} showValue={false} />
              </div>
            </div>
            {s.holidayNote && <p className="small muted" style={{ margin: '0 0 6px' }}>{s.holidayNote}</p>}
            <ol className="list-plain sprint-stories">
              {s.stories.map((x) => <StoryRow key={x.id} s={x} chain={chainTag(x.id)} />)}
            </ol>
          </section>
        ))}
      </div>
      {(plan.afterGoLive?.length ?? 0) > 0 && (
        <section className="card sprint after-go-live" aria-labelledby="sp-agl">
          <div className="sprint-head">
            <div>
              <h3 id="sp-agl">After go-live / hypercare</h3>
              <span className="muted small">{plan.release.goLive ? `From go-live, ${d(plan.release.goLive, true)}. ` : ''}Not in a numbered sprint: {plan.afterGoLive!.some((x) => x.reason.startsWith('Moved after go-live by the trade')) ? 'each story says why.' : 'acceptance needs time after go-live or longer than one sprint.'}</span>
            </div>
            <div className="sprint-load"><span className="small num"><b>{plan.totals.afterGoLivePoints ?? plan.afterGoLive!.reduce((a, x) => a + x.points, 0)}</b> points</span></div>
          </div>
          <ol className="list-plain sprint-stories">
            {plan.afterGoLive!.map((x) => (
              <TraceTarget key={x.id} as="li" id={x.id} kind="backlog" title={x.title} assumption={x.assumption} className="story-row">
                <span className="id">{x.id}</span>
                <span className="grow story-title">{x.title}<span className="xsmall muted"> {x.reason}</span></span>
                <span className="prio xsmall muted">{PRIO[x.priority]}</span>
                <span className="story-pts num" title={`${x.points} points`}>{x.points}</span>
              </TraceTarget>
            ))}
          </ol>
        </section>
      )}
      {(plan.oversize?.length ?? 0) > 0 && (
        <Callout tone="amber">{plural(plan.oversize!.length, 'story', 'stories')} above 8 points: split before sprint planning ({plan.oversize!.map((x) => `${x.id}, ${x.points} points`).join('; ')}).</Callout>
      )}
      <details className="assumptions">
        <summary>How this plan was worked out ({plan.assumptions.length} planning assumptions)</summary>
        <ul>{plan.assumptions.map((a, i) => <li key={i}>{a}</li>)}</ul>
      </details>
    </div>
  );
}
interface ChainTag { critical: boolean; slack: number }
function StoryRow({ s, chain }: { s: PlannedStory; chain?: ChainTag }) {
  return (
    <TraceTarget as="li" id={s.id} kind="backlog" title={s.title} assumption={s.assumption} className="story-row">
      <span className="id">{s.id}</span>
      <span className="grow story-title">{s.title}{s.dependsOn.length > 0 && <span className="xsmall muted"> after {s.dependsOn.join(', ')}</span>}
        {s.notBefore && <span className="xsmall muted story-wait"> Not before {d(s.notBefore, true)}{s.waitsFor ? `: waits for ${s.waitsFor}` : ''}.</span>}
      </span>
      {s.assumption && <Tag tone="amber">Assumption</Tag>}
      {s.ready === false && <Tag tone="amber" title="A blocking question or conflict behind this story is still open">Not ready</Tag>}
      {chain?.critical && <Tag tone="teal" title="No slack: if this story slips, go-live moves">Critical</Tag>}
      {chain && !chain.critical && <Tag title={`On the longest dependency chain. It can slip ${plural(chain.slack, 'sprint')}, with what waits on it, before go-live moves.`}>Longest chain · {plural(chain.slack, 'sprint')} slack</Tag>}
      <span className="prio xsmall muted">{PRIO[s.priority]}</span>
      <span className="story-pts num" title={`${s.points} points`}>{s.points}</span>
    </TraceTarget>
  );
}

// ---------- settings drawer ----------
function SettingsDrawer({ open, onClose, plan, projectKey, onPlanned }: { open: boolean; onClose: () => void; plan: SprintPlan; projectKey: string; onPlanned: (p: SprintPlan) => void }) {
  const project = useProject((s) => s.project);
  const role = useRole();
  const [len, setLen] = useState(String(plan.settings.sprintLengthDays));
  const [cap, setCap] = useState(String(plan.settings.teamCapacityPerSprint));
  const [vel, setVel] = useState(String(plan.settings.velocityAssumption));
  const [start, setStart] = useState(plan.settings.sprintStartDate.slice(0, 10));
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setLen(String(plan.settings.sprintLengthDays)); setCap(String(plan.settings.teamCapacityPerSprint)); setVel(String(plan.settings.velocityAssumption)); setStart(plan.settings.sprintStartDate.slice(0, 10)); } }, [open, plan]);
  const capN = Number(cap), velN = Number(vel);
  const problem = !(capN >= 1) ? 'Capacity must be at least 1 point.' : !(velN >= 1) ? 'Velocity must be at least 1 point.' : !/^\d{4}-\d{2}-\d{2}$/.test(start) ? 'Choose a start date.' : undefined;
  const reason = can.edit(role) ? problem : whyNot.edit(role);
  const save = async () => {
    if (!project) return;
    setBusy(true);
    try {
      const updated = await api.projects.update(projectKey, { settings: { ...project.settings, sprintLengthDays: Number(len), teamCapacityPerSprint: capN, velocityAssumption: velN, sprintStartDate: start } });
      useProject.setState({ project: updated });
      const p = await api.plan.replan(projectKey);
      onPlanned(p);
      toast(`Replanned: ${p.totals.placed} of ${p.totals.stories} stories in ${plural(p.sprints.length, 'sprint')}${p.release.goLive ? `, go-live ${d(p.release.goLive, true)}` : ''}.`, 'green');
    } catch (e) { toast(messageOf(e), 'red'); } finally { setBusy(false); }
  };
  return (
    <Drawer open={open} onClose={onClose} title="Sprint settings"
      footer={<><Button onClick={onClose}>Cancel</Button><span className="spacer" /><Button variant="primary" icon="refresh" onClick={save} disabled={busy} disabledReason={reason}>{busy ? 'Replanning' : 'Save and replan'}</Button></>}>
      <div className="stack plan-settings">
        <p className="small muted">These are project settings. Saving them redraws the sprint plan, the release dates and the Scrum event timings for everyone.</p>
        <Field label="Sprint length (working days)" hint={Number(len) <= 3 ? 'Very short sprints: the Scrum events are compressed and the review and retrospective are combined.' : 'Monday to Friday, less US federal public holidays and the year-end break from 24 December to 1 January.'}>
          <Segmented label="Sprint length in working days" value={len} onChange={setLen} options={(plan.supportedSprintLengths ?? LENGTHS).map((n) => ({ value: String(n), label: String(n) }))} />
        </Field>
        <Field label="Team capacity per sprint (points)" htmlFor="ps-cap" hint="The most the team could take. The plan fills each sprint to the velocity, which is usually lower."><input id="ps-cap" className="input" type="number" min={1} value={cap} onChange={(e) => setCap(e.target.value)} /></Field>
        <Field label="Velocity assumption (points per sprint)" htmlFor="ps-vel" hint="What the team is expected to finish. Sprints loaded above it are flagged."><input id="ps-vel" className="input" type="number" min={1} value={vel} onChange={(e) => setVel(e.target.value)} /></Field>
        <Field label="First sprint starts" htmlFor="ps-start" hint="A weekend date moves to the next Monday."><input id="ps-start" className="input" type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        {problem && <p className="small amber-text">{problem}</p>}
      </div>
    </Drawer>
  );
}

// ---------- release timeline ----------
function ReleaseTab({ plan }: { plan: SprintPlan }) {
  if (!plan.sprints.length) return <Empty icon="rules" title="No release dates yet" why="Release milestones follow the last sprint. Once stories are placed in sprints, build, testing, cutover and hypercare dates appear here." />;
  const ms = plan.release.milestones;
  const t0 = Date.parse(plan.sprints[0].start); const t1 = Date.parse((ms[ms.length - 1] ?? plan.sprints[plan.sprints.length - 1]).end) + 86400000;
  const W = 760, L = 178, R = 12, span = t1 - t0;
  const x = (iso: string, end = false) => L + ((Date.parse(iso) + (end ? 86400000 : 0) - t0) / span) * (W - L - R);
  const rows: { label: string; items: { s: string; e: string; text: string; cls: string; m?: Milestone }[] }[] = [
    { label: 'Build sprints', items: plan.sprints.map((s) => ({ s: s.start, e: s.end, text: `S${s.number}`, cls: `bar sprint-bar n${s.number % 2}` })) },
    ...ms.filter((m) => m.key !== 'build-complete').map((m) => ({ label: m.name, items: [{ s: m.start, e: m.end, text: '', cls: `bar ms-${m.key}`, m }] })),
  ];
  const H = 40 + rows.length * 40 + 24;
  // month ticks
  const ticks: { at: number; label: string }[] = [];
  const c = new Date(t0); c.setUTCDate(1); c.setUTCMonth(c.getUTCMonth() + 1);
  while (c.getTime() < t1) { ticks.push({ at: c.getTime(), label: c.toLocaleDateString('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' }) }); c.setUTCMonth(c.getUTCMonth() + 1); }
  const bc = plan.release.buildComplete; const gl = plan.release.goLive;
  return (
    <div className="stack release-tab">
      <figure className="timeline card">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Release timeline: ${plan.sprints.length} sprints from ${d(plan.sprints[0].start, true)}, go-live ${gl ? d(gl, true) : 'not set'}.`}>
          {ticks.map((t) => { const tx = L + ((t.at - t0) / span) * (W - L - R); return <g key={t.at}><line className="tick" x1={tx} x2={tx} y1={24} y2={H - 6} /><text className="tick-label" x={tx + 4} y={16}>{t.label}</text></g>; })}
          {rows.map((r, i) => {
            const y = 36 + i * 40;
            return (
              <g key={r.label}>
                <text className="row-label" x={0} y={y + 17}>{r.label}</text>
                {r.items.map((it, k) => {
                  const a = x(it.s), b = Math.max(x(it.e, true), a + 6);
                  if (it.m?.key === 'cutover') return <g key={k}><path className="diamond" d={`M${a} ${y + 3} l9 10 l-9 10 l-9 -10 z`} /><text className="bar-note" x={a + 14} y={y + 17}>{d(it.s)}</text></g>;
                  const right = b + 120 > W - R;
                  return <g key={k}><rect className={it.cls} x={a} y={y + 4} width={b - a - 2} height={18} rx={3} />{it.text && b - a > 26 && <text className="bar-text" x={a + 6} y={y + 17}>{it.text}</text>}{it.m && <text className="bar-note" x={right ? a - 6 : b + 6} y={y + 17} textAnchor={right ? 'end' : 'start'}>{d(it.s)} to {d(it.e)}</text>}</g>;
                })}
              </g>
            );
          })}
          {bc && <g><line className="marker" x1={x(bc, true)} x2={x(bc, true)} y1={26} y2={H - 6} /><text className="marker-label" x={x(bc, true) - 4} y={H - 8} textAnchor="end">Build complete {d(bc)}</text></g>}
        </svg>
        <figcaption className="xsmall muted">Each sprint is {plan.settings.sprintLengthDays} working days. Integration and acceptance testing each take {Math.max(5, plan.settings.sprintLengthDays)} working days; hypercare runs 10 working days after go-live.</figcaption>
      </figure>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th scope="col">Milestone</th><th scope="col">Start</th><th scope="col">End</th><th scope="col">What it means</th></tr></thead>
          <tbody>{ms.map((m) => <tr key={m.key}><td><b>{m.name}</b></td><td className="tight num">{d(m.start, true)}</td><td className="tight num">{d(m.end, true)}</td><td>{m.description}</td></tr>)}</tbody>
        </table>
      </div>
    </div>
  );
}

// ---------- RAID ----------
const LEVELS: RiskData['probability'][] = ['low', 'medium', 'high'];
const LEVEL_WORD: Record<RiskData['probability'], string> = { low: 'Low', medium: 'Medium', high: 'High' };
function RaidTab({ label, risks, projectKey, editReason, onSaved }: { label: string; risks: Risk[]; projectKey: string; editReason?: string; onSaved: (n: Risk) => void }) {
  const [editing, setEditing] = useState<string>();
  const [draft, setDraft] = useState<RiskData>();
  const [type, setType] = useState<'all' | RiskData['raidType']>('all');
  const start = (r: Risk) => { if (editReason) { toast(editReason, 'amber'); return; } setEditing(r.id); setDraft({ ...r.data }); };
  const save = async () => {
    if (!editing || !draft) return;
    try { const n = await api.graph.update<RiskData>(projectKey, editing, { data: draft }); onSaved(n); setEditing(undefined); toast(`${editing} saved.`, 'green'); }
    catch (e) { toast(messageOf(e), 'red'); }
  };
  const rows = risks.filter((r) => type === 'all' || r.data.raidType === type);
  const ed = (r: Risk) => editing === r.id && draft;
  const cols: Column<Risk>[] = [
    { key: 'id', header: 'ID', tight: true, sort: (r) => r.id, render: (r) => <span className="id">{r.id}</span> },
    { key: 'type', header: 'Type', tight: true, sort: (r) => r.data.raidType, render: (r) => <span className="raid-type">{r.data.raidType}</span> },
    { key: 'desc', header: 'Description', render: (r) => ed(r) ? (
      <div className="raid-edit" data-no-trace>
        <label className="field"><span className="label">Description</span><textarea className="textarea" rows={3} value={draft!.description} onChange={(e) => setDraft({ ...draft!, description: e.target.value })} /></label>
        <div className="raid-edit-row">
          <label className="field"><span className="label">Probability</span><select className="select sm" value={draft!.probability} onChange={(e) => setDraft({ ...draft!, probability: e.target.value as RiskData['probability'] })}>{LEVELS.map((l) => <option key={l} value={l}>{LEVEL_WORD[l]}</option>)}</select></label>
          <label className="field"><span className="label">Impact</span><select className="select sm" value={draft!.impact} onChange={(e) => setDraft({ ...draft!, impact: e.target.value as RiskData['impact'] })}>{LEVELS.map((l) => <option key={l} value={l}>{LEVEL_WORD[l]}</option>)}</select></label>
          <label className="field grow"><span className="label">Owner</span><input className="input sm" value={draft!.owner} onChange={(e) => setDraft({ ...draft!, owner: e.target.value })} /></label>
        </div>
        <label className="field"><span className="label">Mitigation</span><textarea className="textarea" rows={3} value={draft!.mitigation} onChange={(e) => setDraft({ ...draft!, mitigation: e.target.value })} /></label>
        <div className="row"><Button size="sm" variant="primary" icon="check" onClick={save}>Save</Button><Button size="sm" onClick={() => setEditing(undefined)}>Cancel</Button><span className="xsmall muted">Saved to the graph as a human edit.</span></div>
      </div>
    ) : <><b className="raid-title">{r.title}</b><span className="small">{r.data.description}</span>{r.assumption && <> <Tag tone="amber">Assumption</Tag></>}</> },
    { key: 'p', header: 'Probability', tight: true, sort: (r) => LEVELS.indexOf(r.data.probability), render: (r) => ed(r) ? <span className="muted xsmall">Editing</span> : <span className={`lvl lvl-${r.data.probability}`}>{LEVEL_WORD[r.data.probability]}</span> },
    { key: 'i', header: 'Impact', tight: true, sort: (r) => LEVELS.indexOf(r.data.impact), render: (r) => ed(r) ? null : <span className={`lvl lvl-${r.data.impact}`}>{LEVEL_WORD[r.data.impact]}</span> },
    { key: 'owner', header: 'Owner', sort: (r) => r.data.owner, render: (r) => ed(r) ? null : r.data.owner },
    { key: 'mit', header: 'Mitigation', render: (r) => ed(r) ? null : <span className="small">{r.data.mitigation}</span> },
    { key: 'edit', header: '', label: 'Edit', tight: true, render: (r) => editing === r.id ? null : <span className="row-actions"><Button size="sm" variant="ghost" icon="edit" iconOnly aria-label={`Edit ${r.id}`} onClick={() => start(r)} disabledReason={editReason} /><RemoveButton ids={r.id} /></span> },
  ];
  if (!risks.length) return <Empty icon="alert" title={`The ${label} log is empty`} why="Risks, assumptions, issues and dependencies are raised by the quality gate and design stages. None have been raised for this project yet." />;
  const count = (t: RiskData['raidType']) => risks.filter((r) => r.data.raidType === t).length;
  return (
    <div className="stack raid-tab">
      <div className="row wrap">
        <Segmented label="Show" value={type} onChange={setType} options={[{ value: 'all', label: `All ${risks.length}` }, { value: 'risk', label: `Risks ${count('risk')}` }, { value: 'assumption', label: `Assumptions ${count('assumption')}` }, { value: 'issue', label: `Issues ${count('issue')}` }, { value: 'dependency', label: `Dependencies ${count('dependency')}` }]} />
        <span className="spacer" />
        <span className="xsmall muted">Select the pencil, or a row and press E, to edit probability, impact, owner and mitigation.</span>
      </div>
      <Table rows={rows} columns={cols} rowKey={(r) => r.id} label={`${label} log`} onEdit={start}
        rowTrace={(r) => ({ id: r.id, kind: 'risk', title: r.title, assumption: r.assumption })}
        rowClass={(r) => (r.assumption || r.data.raidType === 'assumption' ? 'amber-row' : undefined)}
        initialSort={{ key: 'i', dir: 'desc' }} />
      <p className="small"><a href={`#/p/${projectKey}/documents/raid`}>Open the {label} log as a document</a> to export it to Excel or Word.</p>
    </div>
  );
}

// ---------- document-sourced tabs ----------
function CeremonyNote({ days }: { days: number }) {
  return days <= 3
    ? <>Sprints are {days} working days, so the Scrum events are compressed: planning takes {days === 2 ? '30' : '45'} minutes, the Daily Scrum is 10 minutes, refinement is one short session, and the review and retrospective are combined into one meeting at the end of the last day.</>
    : <>Timeboxes are scaled to the {days}-working-day sprint. If the sprint length is set to 2 or 3 days, the Scrum events are compressed: planning shrinks to under an hour, and the review and retrospective become one combined meeting on the last day.</>;
}
function DocTab({ projectKey, type, lead, copy }: { projectKey: string; type: DocType; lead: React.ReactNode; copy?: boolean }) {
  const [doc, setDoc] = useState<DocModel>();
  const [err, setErr] = useState<string>();
  const [meta, setMeta] = useState<{ formats: import('@shared/types.ts').ExportFormat[] }>();
  const load = useCallback(() => { setErr(undefined); setDoc(undefined); api.documents.get(projectKey, type).then(setDoc).catch((e) => setErr(messageOf(e))); }, [projectKey, type]);
  useEffect(() => { load(); api.documents.types().then((ts) => setMeta(ts.find((t) => t.type === type))).catch(() => undefined); }, [load, projectKey, type]);
  const text = useMemo(() => doc ? [doc.title, '', ...doc.blocks.map((b) => (b.t === 'h' ? `\n${headingParts(b.text).text.toUpperCase()}` : blockText(b)))].join('\n').replace(/\n{3,}/g, '\n\n').trim() : '', [doc]);
  const copyText = async () => {
    try { await navigator.clipboard.writeText(text); toast('Copied as plain text. Paste it into an email or a chat message.', 'green'); }
    catch { toast('The browser did not allow copying. Select the text and copy it instead.', 'amber'); }
  };
  if (err) return <ErrorState compact title="This document could not be loaded" message={err} onRetry={load} />;
  if (!doc) return <Loading lines={6} label="Loading the document" />;
  return (
    <div className="stack doc-tab">
      <div className="row wrap doc-tab-head">
        <p className="small doc-tab-lead">{lead}</p>
        <span className="spacer" />
        {copy && <Button size="sm" icon="copy" onClick={copyText}>Copy as text</Button>}
        {copy && <ExportMenu formats={meta?.formats ?? ['docx', 'pdf', 'md']} onPick={(f) => download(api.documents.exportUrl(projectKey, type, f), `${doc.title} as ${f}`)} />}
      </div>
      <DocExcerpt blocks={doc.blocks as ServedBlock[]} projectKey={projectKey} type={type} title={doc.title} />
    </div>
  );
}
