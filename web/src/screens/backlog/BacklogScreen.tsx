// Stage 5, Backlog: the hierarchy (with the project's own level names), the selected item in detail,
// a split view that shows the units of work one requirement became, and a refinement session that walks
// the stories one at a time in large type. Keyboard first: arrows and j / k in the tree, g to refine.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { BacklogData, ComponentData, GraphEdge, GraphNode, InvestCheck, ProjectSettings, QuestionData, RequirementData, StorySignal } from '@shared/types.ts';
import { api, messageOf } from '../../api/client.ts';
import { useProject, useStage } from '../../store/project.ts';
import { can, useRole, whyNot } from '../../store/session.ts';
import { toast } from '../../store/ui.ts';
import { useTrace } from '../../store/trace.ts';
import { useSpotlight } from '../../showme/store.ts';
import { Button, Callout, Field, PageHead, Segmented, Stat, Tag, plural } from '../../components/primitives.tsx';
import { Drawer } from '../../components/Dialog.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import { RunStage } from '../../components/RunPanel.tsx';
import { useTraceTarget } from '../../trace/TraceTarget.tsx';
import { GateFooter } from '../../shell/Gate.tsx';
import { isTyping, useScreenAction } from '../../shell/keyboard.ts';
import { subtaskDuplicatesOf, type SubtaskDuplicate } from './subtaskDuplicates.ts';
import { DEFAULT_LEVELS, NodeFlags, StaleTag, countOf, levelName, nounPlural, naturalCompare, useShortcutGroup } from '../design/common.tsx';
import { INVEST_LETTERS, cycleIds, investOf } from './invest.ts';
import { RemoveButton } from '../../components/RemoveDialog.tsx';
import { useOnGraphChange } from '../../store/removal.ts';
import WatchItSplit from './SplitView.tsx';
import '../../styles/screens-backlog.css';

type Item = GraphNode<BacklogData>;
type Req = GraphNode<RequirementData>;
type Mode = 'tree' | 'split';
type Filter = 'invest' | 'nocomp' | 'unest' | 'openq' | 'dup' | 'subdup';
interface Model {
  items: Item[]; byId: Map<string, Item>; children: Map<string, string[]>; parent: Map<string, string>; roots: string[];
  deps: Map<string, string[]>; neededBy: Map<string, string[]>; comp: Map<string, string>; reqsOf: Map<string, string[]>; storiesOf: Map<string, string[]>;
  points: Map<string, number>; invest: Map<string, InvestCheck>; failsBelow: Map<string, number>; stories: Item[];
  /** Read-time signals from the server: open or assumed questions, unresolved conflicts, likely duplicates, stories to split. */
  sig?: Record<string, StorySignal>;
  /** Sub-tasks with the same title as a sub-task under another story. */
  subDup: Map<string, SubtaskDuplicate>;
  /** Hours per sub-task, only when the data carries them. */
  subHours: Map<string, number>;
}

/** Hours on a sub-task, if the data has them (an `hours` field or `estimate.hours`). */
function hoursOf(i: Item): number | undefined {
  const d = i.data as BacklogData & { hours?: number; estimate?: { hours?: number } };
  const h = d.hours ?? d.estimate?.hours;
  return typeof h === 'number' && h > 0 ? h : undefined;
}
const WORK_ORDER: NonNullable<BacklogData['workType']>[] = ['receive', 'validate', 'transform', 'load', 'acknowledge', 'error-handling', 'process', 'reporting', 'config', 'access', 'infrastructure', 'training', 'other'];
const WORK_WORDS: Record<NonNullable<BacklogData['workType']>, string> = {
  receive: 'Receive', validate: 'Validate', transform: 'Transform', load: 'Load', acknowledge: 'Acknowledge', 'error-handling': 'Handle errors',
  reporting: 'Report', config: 'Configure', process: 'Business process', training: 'Train', access: 'Control access', infrastructure: 'Infrastructure', other: 'Other',
};
const SCALE = [1, 2, 3, 5, 8, 13];
const article = (w: string) => (/^[aeiou]/i.test(w.trim()) ? 'As an' : 'As a');
const TSHIRT: Record<number, string> = { 1: 'XS', 2: 'S', 3: 'M', 5: 'L', 8: 'XL', 13: 'XXL' };
const ptsLabel = (n: number | undefined, s?: ProjectSettings) => (n == null ? 'unestimated' : s?.estimateScale === 'tshirt' && TSHIRT[n] ? `${TSHIRT[n]} (${n} pts)` : `${n} pts`);

/** "As a X, I want Y, so that Z." split into its parts; null when the description does not follow the form. */
export function parseStatement(desc: string): { asA: string; iWant: string; soThat?: string } | null {
  const m = /^\s*As an?\s+(.+?),\s*I want\s+(.+?)(?:,?\s*so that\s+(.+?))?\.?\s*$/is.exec(desc);
  return m ? { asA: m[1], iWant: m[2], soThat: m[3] } : null;
}

function buildModel(items: Item[], edges: GraphEdge[], reqIds: Set<string>): Model {
  const byId = new Map(items.map((i) => [i.id, i]));
  const children = new Map<string, string[]>(), parent = new Map<string, string>(), deps = new Map<string, string[]>(), neededBy = new Map<string, string[]>();
  const comp = new Map<string, string>(), reqsOf = new Map<string, string[]>(), storiesOf = new Map<string, string[]>();
  const push = (m: Map<string, string[]>, k: string, v: string) => m.set(k, [...(m.get(k) ?? []), v]);
  for (const e of edges) {
    if (e.type === 'parent' && byId.has(e.from) && byId.has(e.to)) { push(children, e.from, e.to); parent.set(e.to, e.from); }
    else if (e.type === 'depends-on' && byId.has(e.from) && byId.has(e.to)) { push(deps, e.from, e.to); push(neededBy, e.to, e.from); }
    else if (e.type === 'implements' && byId.has(e.from)) comp.set(e.from, e.to);
    else if (e.type === 'derives' && reqIds.has(e.from) && byId.has(e.to)) { push(reqsOf, e.to, e.from); if (byId.get(e.to)!.data.level === 3) push(storiesOf, e.from, e.to); }
  }
  const order = (a: string, b: string) => (byId.get(a)!.data.rank ?? 0) - (byId.get(b)!.data.rank ?? 0) || naturalCompare(a, b);
  for (const v of [...children.values(), ...deps.values(), ...neededBy.values(), ...reqsOf.values(), ...storiesOf.values()]) v.sort(naturalCompare);
  for (const v of children.values()) v.sort(order);
  const roots = items.filter((i) => !parent.has(i.id)).map((i) => i.id).sort((a, b) => byId.get(a)!.data.level - byId.get(b)!.data.level || order(a, b));
  const cyc = cycleIds(deps);
  const invest = new Map<string, InvestCheck>();
  // The server stores the INVEST check and recomputes it on every edit; a story without one (an older draft) is checked here.
  for (const i of items) if (i.data.level === 3) invest.set(i.id, i.data.invest ?? investOf(i.title, i.data, (deps.get(i.id) ?? []).length, cyc.has(i.id)));
  const points = new Map<string, number>(), failsBelow = new Map<string, number>();
  const roll = (id: string): [number, number] => {
    const i = byId.get(id)!;
    if (i.data.level >= 3) { const p = i.data.level === 3 ? i.data.estimate?.points ?? 0 : 0; const f = invest.get(id)?.failures.length ? 1 : 0; points.set(id, p); failsBelow.set(id, f); return [p, f]; }
    let p = 0, f = 0;
    for (const c of children.get(id) ?? []) { const [cp, cf] = roll(c); p += cp; f += cf; }
    points.set(id, p); failsBelow.set(id, f); return [p, f];
  };
  roots.forEach(roll);
  const stories: Item[] = [];
  const walk = (id: string) => { const i = byId.get(id)!; if (i.data.level === 3) stories.push(i); for (const c of children.get(id) ?? []) walk(c); };
  roots.forEach(walk);
  const storyAbove = (id: string) => { let p = parent.get(id); while (p && byId.get(p)!.data.level > 3) p = parent.get(p); return p && byId.get(p)!.data.level === 3 ? p : undefined; };
  const subs = items.filter((i) => i.data.level === 4);
  const subDup = subtaskDuplicatesOf(subs.map((s) => ({ id: s.id, title: s.title, story: storyAbove(s.id) })));
  const subHours = new Map(subs.flatMap((s) => { const h = hoursOf(s); return h === undefined ? [] : [[s.id, h] as const]; }));
  return { items, byId, children, parent, roots, deps, neededBy, comp, reqsOf, storiesOf, points, invest, failsBelow, stories, subDup, subHours };
}

/** #/p/KEY/backlog/split/REQ-xxx is "Watch it split"; anything else under backlog is the Backlog screen. */
export default function BacklogRoute() {
  const { sub } = useParams();
  return sub === 'split' ? <WatchItSplit /> : <BacklogScreen />;
}

function BacklogScreen() {
  const { key = '' } = useParams();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const role = useRole();
  const st = useStage('backlog');
  const project = useProject((s) => s.project);
  const settings = project?.settings;
  const [items, setItems] = useState<Item[]>();
  const [reqs, setReqs] = useState<Req[]>([]);
  const [comps, setComps] = useState<GraphNode<ComponentData>[]>([]);
  const [questions, setQuestions] = useState<GraphNode<QuestionData>[]>([]);
  const [edges, setEdges] = useState<GraphEdge[]>([]);
  const [signals, setSignals] = useState<Record<string, StorySignal>>({});
  const [err, setErr] = useState<string>();
  const [mode, setMode] = useState<Mode>('tree');
  const [grooming, setGrooming] = useState(false);
  const [filters, setFilters] = useState<Set<Filter>>(new Set());
  const [sel, setSel] = useState<string>();
  const [editing, setEditing] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [splitReq, setSplitReq] = useState<string>();
  const editReason = can.edit(role) ? undefined : whyNot.edit(role);

  const load = useCallback(async () => {
    try {
      setErr(undefined);
      const [n, e] = await Promise.all([api.graph.nodes(key, { kind: ['backlog', 'requirement', 'component', 'question'] }), api.graph.edges(key)]);
      setItems(n.filter((x) => x.kind === 'backlog') as Item[]);
      setReqs((n.filter((x) => x.kind === 'requirement') as Req[]).sort((a, b) => naturalCompare(a.id, b.id)));
      setComps(n.filter((x) => x.kind === 'component') as GraphNode<ComponentData>[]);
      setQuestions(n.filter((x) => x.kind === 'question') as GraphNode<QuestionData>[]);
      setEdges(e);
      // signals are an extra: the backlog still works when they cannot be loaded
      api.plan.signals(key).then((x) => setSignals(x.stories ?? {})).catch(() => setSignals({}));
    } catch (e2) { setErr(messageOf(e2)); }
  }, [key]);
  useEffect(() => { void load(); }, [load]);
  useOnGraphChange(() => { void load(); });

  const reqById = useMemo(() => new Map(reqs.map((r) => [r.id, r])), [reqs]);
  const compById = useMemo(() => new Map(comps.map((c) => [c.id, c])), [comps]);
  const m = useMemo(() => (items ? { ...buildModel(items, edges, new Set(reqs.map((r) => r.id))), sig: signals } : undefined), [items, edges, reqs, signals]);
  const questionsFor = useCallback((reqIds: string[]) => {
    const ids = new Set(edges.filter((e) => e.type === 'raises' && reqIds.includes(e.from)).map((e) => e.to));
    return questions.filter((q) => ids.has(q.id) && !q.data.answer);
  }, [edges, questions]);

  // first selection: ?item=, else the first story
  useEffect(() => {
    if (!m) return;
    const want = params.get('item');
    if (want && m.byId.has(want)) {
      setSel(want); setMode('tree'); setEditing(params.get('edit') === '1' && !editReason);
      setParams((p) => { p.delete('item'); p.delete('edit'); return p; }, { replace: true });
    } else if (!sel || !m.byId.has(sel)) setSel(m.stories[0]?.id ?? m.roots[0]);
  }, [m, params]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useCallback(async (id: string, patch: { title?: string; data?: Partial<BacklogData> }, note?: string) => {
    try {
      const n = await api.graph.update<BacklogData>(key, id, patch);
      setItems((l) => l?.map((x) => (x.id === id ? n : x)));
      useTrace.getState().invalidate();
      if (note) toast(note, 'green');
      return true;
    } catch (e) { toast(messageOf(e), 'red'); return false; }
  }, [key]);

  const toggleFilter = (f: Filter) => setFilters((s) => { const n = new Set(s); if (n.has(f)) n.delete(f); else n.add(f); return n; });
  const startGroom = useCallback(() => { if (m?.stories.length) setGrooming(true); }, [m]);
  const showSplit = useCallback(() => setMode((x) => (x === 'split' ? 'tree' : 'split')), []);
  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const editSel = useCallback(() => { if (sel) setEditing(true); }, [sel]);
  useScreenAction('backlog.groom', 'Start a refinement session', startGroom, { hint: 'g', enabled: !grooming && !!m?.stories.length });
  useScreenAction('backlog.split', mode === 'split' ? 'Back to the backlog tree' : 'Show how a requirement was split', showSplit, { hint: 'v', enabled: !grooming });
  useScreenAction('backlog.settings', 'Backlog settings: level names and estimate scale', openSettings, { disabledReason: editReason });
  useScreenAction('edit', sel ? `Edit ${sel}` : 'Edit the selected item', editSel, { enabled: !grooming && !!sel && mode === 'tree', disabledReason: editReason });
  useShortcutGroup('Backlog', [
    { keys: ['↑', '↓'], does: 'Move up and down the backlog tree (j and k work too)' },
    { keys: ['→', '←'], does: 'Expand or collapse the item in the tree' },
    { keys: ['g'], does: 'Start or leave the refinement session' },
    { keys: ['v'], does: 'Switch between the tree and the split view' },
    { keys: ['e'], does: 'Edit the selected item' },
  ]);
  useShortcutGroup('Refinement session', [
    { keys: ['n', 'p'], does: 'Next or previous story' },
    { keys: ['1', '2', '3', '5', '8', '13'], does: 'Set the story points (type 1 then 3 for 13)' },
    { keys: ['r'], does: 'Mark the story ready' },
    { keys: ['s'], does: 'Skip the story for now' },
    { keys: ['e'], does: 'Edit the story' },
    { keys: ['Esc'], does: 'Leave the refinement session' },
  ]);
  useEffect(() => {
    if (grooming) return;
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(document.activeElement) || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('[role="dialog"]')) return;
      if (e.key === 'g') { e.preventDefault(); startGroom(); }
      if (e.key === 'v') { e.preventDefault(); showSplit(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [grooming, startGroom, showSplit]);

  // "Watch it split" opens on the requirement in the split view, else the first requirement of the selected item
  const watchReq = (mode === 'split' && splitReq) || (sel ? m?.reqsOf.get(sel)?.[0] : undefined);
  const groomButton = <Button variant="primary" icon="play" kbd="g" onClick={startGroom} disabledReason={m?.stories.length ? undefined : 'There are no stories to refine yet.'}>Refinement session</Button>;
  const head = <PageHead eyebrow="Stage 5 · Backlog" title="What exactly gets built, in what pieces?"
    lede="Each capability is split into units of work: receive, validate, transform, load, acknowledge and the rest. Every story carries acceptance criteria, an estimate with its reasoning, its dependencies and an INVEST check."
    actions={<><Button icon="gear" onClick={openSettings} disabledReason={editReason}>Settings</Button><Button icon="split" onClick={() => nav(`/p/${key}/backlog/split${watchReq ? `/${watchReq}` : ''}`)}>Watch it split</Button>{m?.stories.length ? groomButton : null}<RunStage stage="backlog" noun="stories" onDone={load} /></>} />;

  if (err) return <>{head}<ErrorState title="The backlog could not be loaded" message={err} onRetry={load} /></>;
  if (!m) return <>{head}<Loading label="Loading the backlog" /></>;
  if (!m.items.length) return <>{head}<Empty icon="split" title="No backlog yet" why={st?.state === 'running' ? 'The stories are being drafted. They appear here when the run finishes.' : 'Run this stage to split the approved design into epics, features, stories and sub-tasks.'} /></>;

  const settingsDrawer = (
    <Drawer open={settingsOpen} onClose={() => setSettingsOpen(false)} title="Backlog settings">
      {settingsOpen && project && <SettingsForm settings={project.settings} onCancel={() => setSettingsOpen(false)} onSave={async (s) => {
        try {
          const p = await api.projects.update(key, { settings: s });
          useProject.setState({ project: p }); setSettingsOpen(false);
          toast('Backlog settings saved. The new names show at once; a re-run uses the new estimate scale.', 'green');
        } catch (e) { toast(messageOf(e), 'red'); }
      }} />}
    </Drawer>
  );

  if (grooming) return <>{<Grooming m={m} settings={settings} reqById={reqById} compById={compById} questionsFor={questionsFor} start={sel} save={save} editReason={editReason} onExit={(last) => { setGrooming(false); if (last) setSel(last); }} />}{settingsDrawer}</>;

  const stories = m.stories;
  const nFail = stories.filter((s) => m.invest.get(s.id)?.failures.length).length;
  const nNoComp = stories.filter((s) => !m.comp.has(s.id)).length;
  const nUnest = stories.filter((s) => !s.data.estimate?.points).length;
  const nReady = stories.filter((s) => s.data.labels?.includes('ready')).length;
  const total = m.roots.reduce((n, r) => n + (m.points.get(r) ?? 0), 0);
  const nStale = m.items.filter((i) => i.status === 'stale').length;
  const nOpenQ = stories.filter((s) => m.sig?.[s.id]?.restsOn).length;
  const nDup = stories.filter((s) => m.sig?.[s.id]?.duplicateOf?.length).length;
  const nSubs = m.items.filter((i) => i.data.level === 4).length;
  const nSubDup = m.subDup.size;

  return (
    <div className="backlog-screen">
      {head}
      <div className="stats">
        <Stat value={stories.length} label={m.items.some((i) => i.data.level === 1) ? `${nounPlural(levelName(settings, 3)).toLowerCase()} under ${countOf(m.items.filter((i) => i.data.level === 1).length, levelName(settings, 1).toLowerCase())}` : `${nounPlural(levelName(settings, 3)).toLowerCase()}, not grouped yet`} />
        <Stat value={total} label="points in all" />
        <Stat value={nFail} label="fail the INVEST check" tone={nFail ? 'amber' : 'green'} />
        <Stat value={nUnest} label="not estimated" tone={nUnest ? 'amber' : undefined} />
        <Stat value={`${nReady}/${stories.length}`} label="marked ready" />
        <Stat value={nOpenQ} label="rest on an open question" tone={nOpenQ ? 'amber' : undefined} />
        {nSubs > 0 && <Stat value={nSubDup} label={`${nounPlural(levelName(settings, 4)).toLowerCase()} repeat work under another ${levelName(settings, 3).toLowerCase()}`} tone={nSubDup ? 'amber' : undefined} />}
      </div>
      {nSubs > 0 && m.subHours.size === 0 && <p className="small muted" style={{ margin: 0 }}>{nounPlural(levelName(settings, 4))} are not estimated; {levelName(settings, 3).toLowerCase()} points are the estimate.</p>}
      <div className="bl-toolbar">
        <Segmented label="Backlog view" value={mode} onChange={setMode} options={[{ value: 'tree', label: 'Backlog' }, { value: 'split', label: 'Split view' }]} />
        {mode === 'tree' && (
          <div className="bl-filters" role="group" aria-label="Show only">
            <span className="xsmall muted">Show only</span>
            <FilterChip on={filters.has('invest')} onClick={() => toggleFilter('invest')} n={nFail}>INVEST failures</FilterChip>
            <FilterChip on={filters.has('nocomp')} onClick={() => toggleFilter('nocomp')} n={nNoComp}>No component</FilterChip>
            <FilterChip on={filters.has('unest')} onClick={() => toggleFilter('unest')} n={nUnest}>Unestimated</FilterChip>
            <FilterChip on={filters.has('openq')} onClick={() => toggleFilter('openq')} n={nOpenQ}>Open question</FilterChip>
            <FilterChip on={filters.has('dup')} onClick={() => toggleFilter('dup')} n={nDup}>Possible duplicate</FilterChip>
            {nSubDup > 0 && <FilterChip on={filters.has('subdup')} onClick={() => toggleFilter('subdup')} n={nSubDup}>{`Repeated ${levelName(settings, 4).toLowerCase()}`}</FilterChip>}
          </div>
        )}
      </div>
      {nStale > 0 && <p className="small amber-text" style={{ margin: 0 }}>{plural(nStale, 'item')} marked “stale: source changed”. Their requirement was reworded after they were drafted.</p>}

      {mode === 'tree' ? (
        <div className="bl-split">
          <Tree m={m} settings={settings} filters={filters} sel={sel} onSelect={setSel} />
          <div className="bl-detail" aria-live="polite">
            {sel && m.byId.get(sel) ? (
              <Detail item={m.byId.get(sel)!} m={m} settings={settings} reqById={reqById} compById={compById} questionsFor={questionsFor}
                editing={editing} setEditing={setEditing} editReason={editReason} onSelect={setSel} save={save} />
            ) : <Empty icon="split" title="Pick an item" why="Choose an item in the tree to see its detail." />}
          </div>
        </div>
      ) : (
        <SplitView m={m} reqs={reqs} reqId={splitReq} setReqId={setSplitReq} compById={compById} settings={settings} onOpen={(id) => { setSel(id); setMode('tree'); }} onWatch={(id) => nav(`/p/${key}/backlog/split/${id}`)} />
      )}
      {settingsDrawer}

      <GateFooter stage="backlog" what={`Approving accepts ${plural(stories.length, 'story', 'stories')} (${total} points) as the backlog for sprint planning and Jira.`}
        summary={`${nFail} fail INVEST · ${nUnest} unestimated · ${nNoComp} without a component · ${nReady} marked ready`} onApproved={load} />
    </div>
  );
}

function FilterChip({ on, onClick, n, children }: { on: boolean; onClick: () => void; n: number; children: string }) {
  return <button type="button" className={`fchip ${on ? 'on' : ''}`} aria-pressed={on} onClick={onClick}>{on && <Icon name="check" />}{children}<span className="num">{n}</span></button>;
}

// ---------- tree ----------
function Tree({ m, settings, filters, sel, onSelect }: { m: Model; settings?: ProjectSettings; filters: Set<Filter>; sel?: string; onSelect: (id: string) => void }) {
  const [open, setOpen] = useState<Set<string>>(() => new Set(m.items.filter((i) => i.data.level < 3).map((i) => i.id)));
  const box = useRef<HTMLDivElement>(null);
  const match = useCallback((i: Item) => {
    if (!filters.size) return true;
    if (filters.has('subdup')) return i.data.level === 4 && m.subDup.has(i.id) && [...filters].every((f) => f === 'subdup');
    if (i.data.level !== 3) return false;
    if (filters.has('invest') && !m.invest.get(i.id)?.failures.length) return false;
    if (filters.has('openq') && !m.sig?.[i.id]?.restsOn) return false;
    if (filters.has('dup') && !m.sig?.[i.id]?.duplicateOf?.length) return false;
    if (filters.has('nocomp') && m.comp.has(i.id)) return false;
    if (filters.has('unest') && i.data.estimate?.points) return false;
    return true;
  }, [filters, m]);
  const keep = useMemo(() => {
    const k = new Set<string>();
    for (const i of m.items) if (match(i)) { let id: string | undefined = i.id; while (id) { k.add(id); id = m.parent.get(id); } }
    return k;
  }, [m, match]);
  const visible = useMemo(() => {
    const out: { id: string; depth: number }[] = [];
    const walk = (id: string, depth: number) => {
      if (!keep.has(id)) return;
      out.push({ id, depth });
      if (open.has(id) || filters.size) for (const c of m.children.get(id) ?? []) if (filters.size && !filters.has('subdup') ? m.byId.get(c)!.data.level <= 3 : true) walk(c, depth + 1);
    };
    m.roots.forEach((r) => walk(r, 0));
    return out;
  }, [m, keep, open, filters]);

  useEffect(() => {
    // keep the selected item visible: open its ancestors
    if (!sel) return;
    setOpen((o) => { let p = m.parent.get(sel); const n = new Set(o); let changed = false; while (p) { if (!n.has(p)) { n.add(p); changed = true; } p = m.parent.get(p); } return changed ? n : o; });
  }, [sel, m]);
  // "Show me" on an Ask Forge answer: open what holds the lit items
  const spot = useSpotlight((s) => s.ids);
  useEffect(() => {
    if (!spot.length) return;
    setOpen((o) => { const n = new Set(o); for (const id of spot) for (let p = m.parent.get(id); p; p = m.parent.get(p)) n.add(p); return n.size === o.size ? o : n; });
  }, [spot, m]);
  const focusRow = (id: string) => requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(`[data-tree-id="${CSS.escape(id)}"]`)?.focus());
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const i = visible.findIndex((v) => v.id === sel);
    const go = (j: number) => { const v = visible[Math.max(0, Math.min(visible.length - 1, j))]; if (v) { onSelect(v.id); focusRow(v.id); } };
    const cur = sel ? m.byId.get(sel) : undefined;
    const kids = sel ? m.children.get(sel) ?? [] : [];
    let handled = true;
    switch (e.key) {
      case 'ArrowDown': case 'j': go(i + 1); break;
      case 'ArrowUp': case 'k': go(i - 1); break;
      case 'Home': go(0); break;
      case 'End': go(visible.length - 1); break;
      case 'ArrowRight':
        if (cur && kids.length && !open.has(cur.id)) setOpen((o) => new Set(o).add(cur.id));
        else if (kids.length) go(i + 1);
        break;
      case 'ArrowLeft':
        if (cur && open.has(cur.id) && kids.length) setOpen((o) => { const n = new Set(o); n.delete(cur.id); return n; });
        else if (sel && m.parent.has(sel)) { const p = m.parent.get(sel)!; onSelect(p); focusRow(p); }
        break;
      default: handled = false;
    }
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  };
  const names = settings?.levelNames ?? DEFAULT_LEVELS;
  return (
    <div className="bl-tree" ref={box}>
      <div className="bl-tree-head xsmall muted"><span>{[names.l0, names.l1, names.l2, names.l3, names.l4].join(' › ')}</span><span>points</span></div>
      {visible.length === 0 ? <p className="small muted" style={{ padding: 16 }}>No story matches every filter that is on.</p> : (
        <div role="tree" aria-label="Backlog hierarchy" onKeyDown={onKey}>
          {visible.map((v) => (
            <TreeRow key={v.id} item={m.byId.get(v.id)!} depth={v.depth} m={m} settings={settings} selected={sel === v.id} expanded={open.has(v.id)}
              onSelect={() => onSelect(v.id)} onToggle={() => setOpen((o) => { const n = new Set(o); if (n.has(v.id)) n.delete(v.id); else n.add(v.id); return n; })} dimmed={filters.size > 0 && !match(m.byId.get(v.id)!)} />
          ))}
        </div>
      )}
    </div>
  );
}

function TreeRow({ item, depth, m, settings, selected, expanded, onSelect, onToggle, dimmed }: { item: Item; depth: number; m: Model; settings?: ProjectSettings; selected: boolean; expanded: boolean; onSelect: () => void; onToggle: () => void; dimmed: boolean }) {
  const { props, inLineage, isFocus, select } = useTraceTarget(item.id, { kind: 'backlog', title: item.title, assumption: item.assumption });
  const kids = m.children.get(item.id) ?? [];
  const fails = m.invest.get(item.id)?.failures.length ?? 0;
  const below = m.failsBelow.get(item.id) ?? 0;
  const pts = m.points.get(item.id) ?? 0;
  const lvl = item.data.level;
  const sig = m.sig?.[item.id];
  const marks = [
    item.status === 'stale' && <span key="st" className="mk amber" title={item.staleReason}>stale</span>,
    !!item.derived?.parentRemoved?.length && <span key="pr" className="mk amber" title={`Removed: ${item.derived.parentRemoved.join(', ')}. Restore it from Governance, Removed items, or remove this item too.`}>parent removed</span>,
    lvl === 3 && sig?.restsOn && <span key="oq" className="mk amber" title={restsOnTitle(sig.restsOn)}>{sig.restsOn.questionIds.length ? `open question ${sig.restsOn.questionIds.join(', ')}` : 'unresolved conflict'}</span>,
    lvl === 4 && m.subDup.has(item.id) && <span key="sdup" className="mk amber" title="The same title as a sub-task under another story: the same work may be planned twice. Check at refinement; nothing is deleted.">{m.subDup.get(item.id)!.text}</span>,
    lvl === 3 && sig?.duplicateOf?.length && <span key="dup" className="mk amber" title="Its title or description is at least 40% alike to a story in another epic. Check at refinement; nothing is deleted.">possible duplicate of {sig.duplicateOf.join(', ')}</span>,
    lvl === 3 && sig?.split && <span key="spl" className="mk amber" title={sig.split}>split before sprint planning</span>,
    lvl === 3 && fails > 0 && <span key="iv" className="mk amber" title={m.invest.get(item.id)!.failures.join(' ')}>✕ {fails} INVEST</span>,
    lvl < 3 && below > 0 && <span key="bl" className="mk amber-soft" title={`${plural(below, 'story', 'stories')} below fail INVEST`}>{below} below fail INVEST</span>,
    lvl === 3 && item.data.labels?.includes('ready') && <span key="rd" className="mk ok">ready</span>,
    lvl === 3 && !item.data.estimate?.points && <span key="ue" className="mk amber">unestimated</span>,
    lvl === 3 && !m.comp.has(item.id) && <span key="nc" className="mk" title="Not linked to a design component">no component</span>,
  ].filter(Boolean);
  return (
    <div role="treeitem" aria-level={depth + 1} aria-selected={selected} aria-expanded={kids.length ? expanded : undefined} tabIndex={selected ? 0 : -1}
      data-tree-id={item.id} data-trace-id={props['data-trace-id']}
      className={['bl-node', `lvl-${lvl}`, selected && 'sel', inLineage && 'in-lineage', isFocus && 'trace-focus', dimmed && 'dim', item.assumption && 'is-assumed'].filter(Boolean).join(' ')}
      style={{ paddingLeft: 8 + depth * 16 }}
      onClick={(e) => { if ((e.target as HTMLElement).closest('.twisty')) return; onSelect(); }}
      onDoubleClick={() => select()}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 't' || e.key === 'T') { e.preventDefault(); select(); } }}>
      {kids.length ? <button type="button" className="twisty" tabIndex={-1} aria-label={expanded ? `Collapse ${item.id}` : `Expand ${item.id}`} onClick={onToggle}><Icon name={expanded ? 'chevronDown' : 'chevronRight'} /></button> : <span className="twisty" aria-hidden="true" />}
      <span className="lvl-mark" title={levelName(settings, lvl)} aria-hidden="true">{levelName(settings, lvl).split(/\s|-/).map((w) => w[0]).join('').toUpperCase().slice(0, 2)}</span>
      <span className="bl-main">
        <span className="bl-line"><span className="id">{item.id}</span><span className="bl-title">{item.title}</span></span>
        {marks.length > 0 && <span className="bl-marks">{marks}</span>}
      </span>
      <span className={`bl-pts num ${lvl === 3 && !item.data.estimate?.points ? 'amber-text' : ''}`}>{lvl === 4 ? (m.subHours.has(item.id) ? `${m.subHours.get(item.id)} h` : '') : lvl === 3 && !item.data.estimate?.points ? '?' : pts}</span>
      <span className="sr-only">{levelName(settings, lvl)}{lvl < 4 ? `, ${pts} points` : ''}{fails ? `, fails ${fails} INVEST checks` : ''}{sig?.restsOn ? `, ${sig.restsOn.label}` : ''}{sig?.duplicateOf?.length ? `, possible duplicate of ${sig.duplicateOf.join(', ')}` : ''}{m.subDup.has(item.id) ? `, ${m.subDup.get(item.id)!.text}` : ''}</span>
    </div>
  );
}

// ---------- read-time signals ----------
function restsOnTitle(r: NonNullable<StorySignal['restsOn']>): string {
  const parts = [
    ...r.conflicts.map((c) => `${c.requirement} conflicts with ${c.other}${c.note ? `: ${c.note}` : '.'}`),
    ...r.questions.map((q) => `${q.id}: ${q.question} ${q.state === 'open' ? 'Still open.' : q.assumed ? `Accepted as an assumption: ${q.assumed}` : 'Accepted as an assumption, no value stated.'}`),
  ];
  return `${r.label}. ${parts.join(' ')}`;
}

/** The amber note on a story whose requirements rest on an open question, plus likely duplicates and size. */
function SignalCallout({ sig, onSelect }: { sig?: StorySignal; onSelect?: (id: string) => void }) {
  if (!sig || (!sig.restsOn && !sig.duplicateOf?.length && !sig.split)) return null;
  const r = sig.restsOn;
  return (
    <Callout tone="amber">
      {r && <>
        <b>Not ready: {r.questionIds.length ? `open question ${r.questionIds.join(', ')}` : 'unresolved conflict'}.</b>{' '}
        {r.conflicts.map((c) => <span key={`${c.requirement}-${c.other}`}>{c.requirement} conflicts with {c.other}{c.note ? `: ${c.note}` : '.'} </span>)}
        {r.questions.map((q) => <span key={q.id}><span className="id">{q.id}</span> {q.question} <i>{q.state === 'open' ? 'Still open.' : q.assumed ? `Accepted as an assumption: ${q.assumed}` : 'Accepted as an assumption, no value stated.'}</i> </span>)}
      </>}
      {sig.duplicateOf?.length ? <div>Possible duplicate of {sig.duplicateOf.map((id, i) => <span key={id}>{i ? ', ' : ''}{onSelect ? <button type="button" className="linkish" onClick={() => onSelect(id)}>{id}</button> : id}</span>)}: check at refinement before both are built.</div> : null}
      {sig.split && <div>{sig.split}</div>}
    </Callout>
  );
}

// ---------- detail ----------
interface DetailProps {
  item: Item; m: Model; settings?: ProjectSettings; reqById: Map<string, Req>; compById: Map<string, GraphNode<ComponentData>>; questionsFor: (ids: string[]) => GraphNode<QuestionData>[];
  editing: boolean; setEditing: (v: boolean) => void; editReason?: string; onSelect: (id: string) => void;
  save: (id: string, patch: { title?: string; data?: Partial<BacklogData> }, note?: string) => Promise<boolean>;
}
function Detail({ item, m, settings, reqById, compById, questionsFor, editing, setEditing, editReason, onSelect, save }: DetailProps) {
  const lvl = item.data.level;
  const trace = (id: string, kind: 'requirement' | 'component' | 'question', title?: string) => void useTrace.getState().select(id, { kind, title });
  const reqIds = m.reqsOf.get(item.id) ?? [];
  const head = (
    <div className="bl-dhead">
      <div className="row wrap" style={{ gap: 8 }}>
        <span className="eyebrow">{levelName(settings, lvl)}</span><span className="id">{item.id}</span>
        {item.data.workType && <span className="xsmall muted">· {WORK_WORDS[item.data.workType]}</span>}
        <span className="spacer" />
        {!editing && <RemoveButton ids={item.id} variant="default" iconOnly={false} label="Remove" aria-label={`Remove ${item.id}`} />}
        {!editing && <Button size="sm" icon="edit" kbd="e" onClick={() => setEditing(true)} disabledReason={editReason}>Edit</Button>}
      </div>
      <h2 className="bl-dtitle">{item.title}</h2>
      {!!item.derived?.parentRemoved?.length && <p className="small amber-text" style={{ margin: 0 }}>Parent removed: {item.derived.parentRemoved.join(', ')}. Restore it from Governance, Removed items, or remove {item.id} too.</p>}
      <SignalCallout sig={m.sig?.[item.id]} onSelect={onSelect} />
      {(item.status === 'stale' || item.assumption || item.humanEdited || item.origin === 'heuristic' || item.data.labels?.includes('ready')) && (
        <div className="row wrap" style={{ gap: 6 }}>{item.data.labels?.includes('ready') && <Tag tone="green">ready</Tag>}<NodeFlags n={item} /></div>
      )}
    </div>
  );
  if (editing) return <div className="bl-dcard">{head}<StoryEditor item={item} settings={settings} onCancel={() => setEditing(false)} onSave={async (p) => { if (await save(item.id, p, `${item.id} is saved and marked as edited by a person.`)) setEditing(false); }} /></div>;
  if (lvl !== 3) {
    const kids = (m.children.get(item.id) ?? []).map((id) => m.byId.get(id)!);
    return (
      <div className="bl-dcard">
        {head}
        {item.data.description && <p className="small" style={{ margin: 0 }}>{item.data.description}</p>}
        <div className="bl-facts">
          <div><b className="num">{m.points.get(item.id) ?? 0}</b><span className="xsmall muted">points rolled up</span></div>
          <div><b className="num">{kids.length}</b><span className="xsmall muted">{(kids.length === 1 ? levelName(settings, Math.min(4, lvl + 1)) : nounPlural(levelName(settings, Math.min(4, lvl + 1)))).toLowerCase()}</span></div>
          <div><b className={`num ${m.failsBelow.get(item.id) ? 'amber-text' : ''}`}>{m.failsBelow.get(item.id) ?? 0}</b><span className="xsmall muted">fail INVEST below</span></div>
        </div>
        {kids.length > 0 && (
          <section><h4 className="bl-h">{nounPlural(levelName(settings, Math.min(4, lvl + 1)))}</h4>
            <ul className="list-plain bl-kids">{kids.map((k) => <li key={k.id}><button type="button" className="linkish" onClick={() => onSelect(k.id)}><span className="id">{k.id}</span> {k.title}</button>{k.data.level < 4 && <span className="num xsmall muted">{m.points.get(k.id) ?? 0} pts</span>}{m.subDup.has(k.id) && <> <Tag tone="amber">{m.subDup.get(k.id)!.text}</Tag></>}</li>)}</ul>
          </section>
        )}
        {reqIds.length > 0 && <section><h4 className="bl-h">Source requirements</h4><ReqList ids={reqIds} reqById={reqById} onTrace={(id, t) => trace(id, 'requirement', t)} /></section>}
      </div>
    );
  }
  const stmt = parseStatement(item.data.description);
  const inv = m.invest.get(item.id)!;
  const deps = m.deps.get(item.id) ?? [];
  const neededBy = m.neededBy.get(item.id) ?? [];
  const comp = m.comp.get(item.id);
  const subs = (m.children.get(item.id) ?? []).map((id) => m.byId.get(id)!);
  const qs = questionsFor(reqIds);
  return (
    <div className="bl-dcard">
      {head}
      {stmt ? (
        <div className="bl-stmt">
          <span className="k">{article(stmt.asA)}</span><span>{stmt.asA}</span>
          <span className="k">I want</span><span>{stmt.iWant}</span>
          <span className="k">so that</span>{stmt.soThat ? <span>{stmt.soThat}</span> : <span className="amber-text">Not stated. Say who benefits and how.</span>}
        </div>
      ) : <p className="small">{item.data.description}</p>}

      <section>
        <h4 className="bl-h">Acceptance criteria <span className="muted xsmall">{item.data.acceptance.length}</span></h4>
        <AcList ac={item.data.acceptance} />
      </section>

      <div className="bl-facts">
        <div><b className={`num ${!item.data.estimate?.points ? 'amber-text' : ''}`}>{item.data.estimate?.points ? ptsLabel(item.data.estimate.points, settings) : 'Not estimated'}</b><span className="xsmall muted">{item.data.estimate?.reasoning || 'No reasoning recorded.'}</span></div>
        <div><b>{item.data.workType ? WORK_WORDS[item.data.workType] : 'Not set'}</b><span className="xsmall muted">work type</span></div>
      </div>

      <section className="bl-links">
        <div><h4 className="bl-h">Depends on</h4>{deps.length ? <div className="chips">{deps.map((d) => <button key={d} type="button" className="chip-link" onClick={() => onSelect(d)} title={m.byId.get(d)?.title}><span className="id">{d}</span><span className="ellipsis">{m.byId.get(d)?.title}</span></button>)}</div> : <p className="xsmall muted">Nothing. It can start at once.</p>}</div>
        <div><h4 className="bl-h">Needed by</h4>{neededBy.length ? <div className="chips">{neededBy.map((d) => <button key={d} type="button" className="chip-link" onClick={() => onSelect(d)} title={m.byId.get(d)?.title}><span className="id">{d}</span><span className="ellipsis">{m.byId.get(d)?.title}</span></button>)}</div> : <p className="xsmall muted">No other story waits on this one.</p>}</div>
        <div><h4 className="bl-h">Component</h4>{comp ? <button type="button" className="chip-link" onClick={() => trace(comp, 'component', compById.get(comp)?.title)}><span className="id">{comp}</span><span className="ellipsis">{compById.get(comp)?.title ?? 'component'}</span></button> : <p className="xsmall amber-text">Not linked to a design component.</p>}</div>
      </section>

      <section><h4 className="bl-h">Source requirements</h4>{reqIds.length ? <ReqList ids={reqIds} reqById={reqById} onTrace={(id, t) => trace(id, 'requirement', t)} /> : <p className="xsmall amber-text">No requirement: this story is an assumption.</p>}</section>
      {qs.length > 0 && <section><h4 className="bl-h">Open questions on its requirements</h4><ul className="list-plain stack" style={{ gap: 6 }}>{qs.map((q) => <li key={q.id} className="bl-q"><button type="button" className="linkish" onClick={() => trace(q.id, 'question', q.title)}><span className="id">{q.id}</span> {q.data.question}</button><span className="xsmall muted">for {q.data.addressedTo}</span></li>)}</ul></section>}

      <section><h4 className="bl-h">INVEST check</h4><InvestList inv={inv} /></section>
      {subs.length > 0 && <section><h4 className="bl-h">{nounPlural(levelName(settings, 4))}</h4><ul className="list-plain bl-kids">{subs.map((s) => <li key={s.id}><button type="button" className="linkish" onClick={() => onSelect(s.id)}><span className="id">{s.id}</span> {s.title}</button>{m.subDup.has(s.id) && <> <Tag tone="amber">{m.subDup.get(s.id)!.text}</Tag></>}</li>)}</ul></section>}
    </div>
  );
}

function ReqList({ ids, reqById, onTrace }: { ids: string[]; reqById: Map<string, Req>; onTrace: (id: string, title?: string) => void }) {
  return (
    <ul className="list-plain stack" style={{ gap: 6 }}>
      {ids.map((id) => { const r = reqById.get(id); return (
        <li key={id}><button type="button" className="req-link" onClick={() => onTrace(id, r?.title)}><span className="id">{id}</span><span className="small">{r?.data.statement ?? r?.title ?? id}</span>{r?.assumption && <Tag tone="amber">assumption</Tag>}</button></li>
      ); })}
    </ul>
  );
}

function AcList({ ac, large }: { ac: BacklogData['acceptance']; large?: boolean }) {
  if (!ac.length) return <p className="small amber-text">No acceptance criteria. Add at least two so the story can be tested.</p>;
  return (
    <ol className={`ac-list ${large ? 'large' : ''}`}>
      {ac.map((a, i) => (
        <li key={i}>
          <span className="ac-n num">{i + 1}</span>
          <span className="ac-k">Given</span><span>{a.given}</span>
          <span className="ac-k">When</span><span>{a.when}</span>
          <span className="ac-k">Then</span>{a.then.trim() ? <span>{a.then}</span> : <span className="amber-text">No result stated.</span>}
        </li>
      ))}
    </ol>
  );
}

function InvestList({ inv, large }: { inv: InvestCheck; large?: boolean }) {
  const fail = (k: string) => inv.failures.find((f) => f.toLowerCase().startsWith(k.toLowerCase()));
  return (
    <ul className={`list-plain invest ${large ? 'large' : ''}`}>
      {INVEST_LETTERS.map((l) => {
        const ok = inv[l.key];
        const why = fail(l.word);
        return (
          <li key={l.key} className={ok ? 'ok' : 'bad'}>
            <span className="inv-letter" aria-hidden="true">{l.letter}</span>
            <span className="inv-word">{l.word}<span className="sr-only">: {ok ? 'passes' : 'fails'}</span></span>
            <span className="inv-state">{ok ? <><Icon name="check" /> passes</> : <><span aria-hidden="true">✕</span> fails</>}</span>
            <span className="inv-why xsmall">{ok ? <span className="muted">{l.means}</span> : <span>{why ? why.replace(/^[A-Za-z]+:\s*/, '') : l.means}</span>}</span>
          </li>
        );
      })}
    </ul>
  );
}

function StoryEditor({ item, settings, onSave, onCancel }: { item: Item; settings?: ProjectSettings; onSave: (p: { title: string; data: Partial<BacklogData> }) => Promise<void>; onCancel: () => void }) {
  const story = item.data.level === 3;
  const stmt = parseStatement(item.data.description);
  const [title, setTitle] = useState(item.title);
  const [asA, setAsA] = useState(stmt?.asA ?? '');
  const [iWant, setIWant] = useState(stmt?.iWant ?? '');
  const [soThat, setSoThat] = useState(stmt?.soThat ?? '');
  const [desc, setDesc] = useState(stmt ? '' : item.data.description);
  const [ac, setAc] = useState(item.data.acceptance.length ? item.data.acceptance : story ? [{ given: '', when: '', then: '' }] : []);
  const [points, setPoints] = useState<number | undefined>(item.data.estimate?.points);
  const [reasoning, setReasoning] = useState(item.data.estimate?.reasoning ?? '');
  const [work, setWork] = useState(item.data.workType ?? 'other');
  const [busy, setBusy] = useState(false);
  const setAcf = (i: number, k: 'given' | 'when' | 'then', v: string) => setAc((l) => l.map((a, j) => (j === i ? { ...a, [k]: v } : a)));
  const description = stmt || (!desc && story) ? `As a ${asA.trim()}, I want ${iWant.trim()}${soThat.trim() ? `, so that ${soThat.trim()}` : ''}.` : desc;
  const missing = !title.trim() ? 'Give it a title.' : story && (stmt || !desc) && (!asA.trim() || !iWant.trim()) ? 'Fill in "As a" and "I want".' : undefined;
  const submit = async () => {
    setBusy(true);
    const data: Partial<BacklogData> = { description, acceptance: ac.filter((a) => a.given.trim() || a.when.trim() || a.then.trim()) };
    if (story) { data.workType = work; if (points) data.estimate = { points, reasoning: reasoning.trim() }; }
    await onSave({ title: title.trim(), data });
    setBusy(false);
  };
  return (
    <form className="stack bl-edit" style={{ gap: 14 }} onSubmit={(e) => { e.preventDefault(); if (!missing) void submit(); }}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel(); } if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !missing) { e.preventDefault(); void submit(); } }}>
      <Field label="Title" htmlFor="se-title"><input id="se-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus /></Field>
      {story && (stmt || !desc) ? (
        <div className="bl-stmt-edit">
          <label htmlFor="se-as">As a</label><input id="se-as" className="input" value={asA} onChange={(e) => setAsA(e.target.value)} />
          <label htmlFor="se-want">I want</label><textarea id="se-want" className="textarea" rows={2} value={iWant} onChange={(e) => setIWant(e.target.value)} />
          <label htmlFor="se-so">so that</label><textarea id="se-so" className="textarea" rows={2} value={soThat} onChange={(e) => setSoThat(e.target.value)} placeholder="Who benefits, and how" />
        </div>
      ) : <Field label="Description" htmlFor="se-desc"><textarea id="se-desc" className="textarea" rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>}
      {(story || ac.length > 0) && (
        <fieldset className="ac-edit">
          <legend className="small">Acceptance criteria</legend>
          {ac.map((a, i) => (
            <div key={i} className="ac-edit-row">
              <span className="ac-n num">{i + 1}</span>
              <label className="sr-only" htmlFor={`ac-g-${i}`}>Given, criterion {i + 1}</label>
              <span className="ac-k">Given</span><input id={`ac-g-${i}`} className="input" value={a.given} onChange={(e) => setAcf(i, 'given', e.target.value)} />
              <span className="ac-k">When</span><input id={`ac-w-${i}`} aria-label={`When, criterion ${i + 1}`} className="input" value={a.when} onChange={(e) => setAcf(i, 'when', e.target.value)} />
              <span className="ac-k">Then</span><input id={`ac-t-${i}`} aria-label={`Then, criterion ${i + 1}`} className="input" value={a.then} onChange={(e) => setAcf(i, 'then', e.target.value)} />
              <Button size="sm" variant="ghost" icon="close" iconOnly aria-label={`Remove criterion ${i + 1}`} onClick={() => setAc((l) => l.filter((_, j) => j !== i))} />
            </div>
          ))}
          <div><Button size="sm" icon="plus" onClick={() => setAc((l) => [...l, { given: '', when: '', then: '' }])}>Add a criterion</Button></div>
        </fieldset>
      )}
      {story && (
        <div className="form-grid">
          <Field label={settings?.estimateScale === 'tshirt' ? 'Size' : 'Points'} htmlFor="se-pts">
            <select id="se-pts" className="select" value={points ?? ''} onChange={(e) => setPoints(e.target.value ? Number(e.target.value) : undefined)}>
              <option value="">Not estimated</option>{SCALE.map((p) => <option key={p} value={p}>{ptsLabel(p, settings)}</option>)}
            </select>
          </Field>
          <Field label="Work type" htmlFor="se-work"><select id="se-work" className="select" value={work} onChange={(e) => setWork(e.target.value as typeof work)}>{WORK_ORDER.map((w) => <option key={w} value={w}>{WORK_WORDS[w]}</option>)}</select></Field>
        </div>
      )}
      {story && <Field label="Why this estimate" htmlFor="se-why"><textarea id="se-why" className="textarea" rows={2} value={reasoning} onChange={(e) => setReasoning(e.target.value)} /></Field>}
      <div className="row"><span className="xsmall muted">Ctrl+Enter saves, Esc cancels.</span><span className="spacer" /><Button onClick={onCancel}>Cancel</Button><Button type="submit" variant="primary" disabled={busy || !!missing} disabledReason={missing}>Save</Button></div>
    </form>
  );
}

// ---------- split view ----------
function SplitView({ m, reqs, reqId, setReqId, compById, settings, onOpen, onWatch }: { m: Model; reqs: Req[]; reqId?: string; setReqId: (id: string) => void; compById: Map<string, GraphNode<ComponentData>>; settings?: ProjectSettings; onOpen: (id: string) => void; onWatch: (id: string) => void }) {
  const ranked = [...reqs].sort((a, b) => (m.storiesOf.get(b.id)?.length ?? 0) - (m.storiesOf.get(a.id)?.length ?? 0) || naturalCompare(a.id, b.id));
  const id = reqId && reqs.some((r) => r.id === reqId) ? reqId : ranked[0]?.id;
  const req = reqs.find((r) => r.id === id);
  const stories = (m.storiesOf.get(id ?? '') ?? []).map((s) => m.byId.get(s)!).filter(Boolean)
    .sort((a, b) => WORK_ORDER.indexOf(a.data.workType ?? 'other') - WORK_ORDER.indexOf(b.data.workType ?? 'other') || naturalCompare(a.id, b.id));
  const pts = stories.reduce((n, s) => n + (s.data.estimate?.points ?? 0), 0);
  const inSplit = new Set(stories.map((s) => s.id));
  return (
    <div className="splitv">
      <div className="splitv-pick row wrap">
        <label htmlFor="sv-req" className="small" style={{ fontWeight: 500 }}>Requirement</label>
        <select id="sv-req" className="select" value={id} onChange={(e) => setReqId(e.target.value)}>
          {ranked.map((r) => <option key={r.id} value={r.id}>{r.id} · {plural(m.storiesOf.get(r.id)?.length ?? 0, 'story', 'stories')} · {r.data.statement.length > 70 ? `${r.data.statement.slice(0, 70)}…` : r.data.statement}</option>)}
        </select>
      </div>
      {req && (
        <div className="splitv-req">
          <span className="id">{req.id}</span>
          <p>{req.data.statement}</p>
          <span className="xsmall muted">became {plural(stories.length, 'unit of work', 'units of work')} · {pts} points · {new Set(stories.map((s) => m.comp.get(s.id)).filter(Boolean)).size} components</span>
          <div className="row"><Button size="sm" icon="split" onClick={() => onWatch(req.id)}>Watch it split</Button></div>
        </div>
      )}
      {stories.length === 0 ? <Empty icon="split" title="Not split yet" why="No story derives from this requirement. Draft one from the coverage map on the test cases screen, or re-run this stage." /> : (
        <ol className="splitv-lanes list-plain" aria-label={`Units of work for ${id}`}>
          {stories.map((s, i) => {
            const inv = m.invest.get(s.id);
            const deps = (m.deps.get(s.id) ?? []);
            const comp = m.comp.get(s.id);
            return (
              <li key={s.id} className={`sv-card ${inv?.failures.length ? 'has-fail' : ''}`}>
                <div className="sv-step"><span className="sv-n num">{i + 1}</span><span className="sv-work">{s.data.workType ? WORK_WORDS[s.data.workType] : 'Other'}</span><span className="spacer" /><span className="num small">{s.data.estimate?.points ? ptsLabel(s.data.estimate.points, settings) : <span className="amber-text">?</span>}</span></div>
                <button type="button" className="sv-title" onClick={() => onOpen(s.id)}><span className="id">{s.id}</span>{s.title}</button>
                <dl className="sv-dl">
                  <dt>Component</dt><dd>{comp ? <><span className="id">{comp}</span> {compById.get(comp)?.title}</> : <span className="amber-text">none linked</span>}</dd>
                  <dt>After</dt><dd>{deps.length ? deps.map((d) => <span key={d} className={`id ${inSplit.has(d) ? 'in-split' : ''}`}>{d} </span>) : <span className="muted">can start at once</span>}</dd>
                  <dt>Criteria</dt><dd>{plural(s.data.acceptance.length, 'criterion', 'criteria')}</dd>
                </dl>
                <div className="sv-foot">
                  {inv?.failures.length ? <span className="xsmall amber-text">✕ {inv.failures.map((f) => f.split(':')[0]).join(', ')}</span> : <span className="xsmall muted"><Icon name="check" /> passes INVEST</span>}
                  {s.status === 'stale' && <Tag tone="amber">stale</Tag>}
                  {s.data.labels?.includes('ready') && <Tag tone="green">ready</Tag>}
                  {m.sig?.[s.id]?.restsOn && <Tag tone="amber" title={restsOnTitle(m.sig[s.id].restsOn!)}>{m.sig[s.id].restsOn!.questionIds.length ? `open question ${m.sig[s.id].restsOn!.questionIds.join(', ')}` : 'unresolved conflict'}</Tag>}
                  {m.sig?.[s.id]?.duplicateOf?.length ? <Tag tone="amber">possible duplicate of {m.sig[s.id].duplicateOf!.join(', ')}</Tag> : null}
                </div>
              </li>
            );
          })}
        </ol>
      )}
      <p className="xsmall muted">Units of work run left to right in the usual order: receive, validate, transform, load, acknowledge, then the supporting work. “After” names what each one waits for; ids in bold are part of this split.</p>
    </div>
  );
}

// ---------- refinement session ----------
function Grooming({ m, settings, reqById, compById, questionsFor, start, save, editReason, onExit }: {
  m: Model; settings?: ProjectSettings; reqById: Map<string, Req>; compById: Map<string, GraphNode<ComponentData>>; questionsFor: (ids: string[]) => GraphNode<QuestionData>[];
  start?: string; save: DetailProps['save']; editReason?: string; onExit: (last?: string) => void;
}) {
  const list = m.stories;
  const [i, setI] = useState(() => { const s = list.findIndex((x) => x.id === start); return s >= 0 ? s : Math.max(0, list.findIndex((x) => !x.data.labels?.includes('ready'))); });
  const [editing, setEditing] = useState(false);
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<string>();
  const buf = useRef<{ d: string; t?: number }>({ d: '' });
  const exitRef = useRef(onExit);
  exitRef.current = onExit;
  const story = list[Math.min(i, list.length - 1)];
  const reqIds = m.reqsOf.get(story.id) ?? [];
  const ready = list.filter((s) => s.data.labels?.includes('ready')).length;

  useEffect(() => { void useTrace.getState().select(story.id, { kind: 'backlog', title: story.title }, { open: false }); }, [story.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { window.clearTimeout(buf.current.t); }, []);

  const go = useCallback((d: number) => { setEditing(false); setI((x) => Math.max(0, Math.min(list.length - 1, x + d))); }, [list.length]);
  const setPoints = useCallback(async (p: number) => {
    if (editReason) { toast(editReason, 'neutral'); return; }
    const reasoning = story.data.estimate?.reasoning || 'Set in a refinement session.';
    await save(story.id, { data: { estimate: { points: p, reasoning } } }, `${story.id} is now ${ptsLabel(p, settings)}.`);
  }, [story, save, editReason, settings]);
  const markReady = useCallback(async () => {
    if (editReason) { toast(editReason, 'neutral'); return; }
    const labels = story.data.labels ?? [];
    if (labels.includes('ready')) { await save(story.id, { data: { labels: labels.filter((l) => l !== 'ready') } }, `${story.id} is no longer marked ready.`); return; }
    if (await save(story.id, { data: { labels: [...labels, 'ready'] } }, `${story.id} is marked ready.`)) go(1);
  }, [story, save, go, editReason]);
  const skip = useCallback(() => { setSkipped((s) => new Set(s).add(story.id)); go(1); }, [story.id, go]);
  useScreenAction('edit', `Edit ${story.id}`, useCallback(() => setEditing(true), []), { disabledReason: editReason });
  useScreenAction('backlog.groom.exit', 'Leave the refinement session', useCallback(() => exitRef.current(story.id), [story.id]), { hint: 'Esc' });

  useEffect(() => {
    if (editing) return;
    const flush = () => { const d = buf.current.d; buf.current.d = ''; setPending(undefined); if (d && SCALE.includes(Number(d))) void setPoints(Number(d)); };
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(document.activeElement) || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('[role="dialog"]')) return;
      if (/^\d$/.test(e.key)) {
        e.preventDefault(); window.clearTimeout(buf.current.t);
        const d = buf.current.d + e.key;
        if (d === '1') { buf.current.d = d; setPending('1'); buf.current.t = window.setTimeout(flush, 600); return; }
        buf.current.d = d; flush(); return;
      }
      if (buf.current.d) flush();
      switch (e.key) {
        case 'n': case 'ArrowRight': e.preventDefault(); go(1); break;
        case 'p': case 'ArrowLeft': e.preventDefault(); go(-1); break;
        case 'r': e.preventDefault(); void markReady(); break;
        case 's': e.preventDefault(); skip(); break;
        case 'g': case 'Escape': e.preventDefault(); e.stopPropagation(); exitRef.current(story.id); break;
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [editing, go, markReady, skip, setPoints, story.id]);

  const stmt = parseStatement(story.data.description);
  const inv = m.invest.get(story.id)!;
  const deps = m.deps.get(story.id) ?? [];
  const qs = questionsFor(reqIds);
  const comp = m.comp.get(story.id);
  const pts = story.data.estimate?.points;
  const feature = m.parent.get(story.id);

  return (
    <div className="groom" role="region" aria-label="Refinement session">
      <div className="groom-bar">
        <span className="eyebrow">Refinement session</span>
        <span className="groom-count"><b className="num">{i + 1}</b> of <span className="num">{list.length}</span></span>
        <span className="groom-progress" aria-hidden="true"><i style={{ width: `${((i + 1) / list.length) * 100}%` }} /><i className="rd" style={{ width: `${(ready / list.length) * 100}%` }} /></span>
        <span className="xsmall muted">{ready} ready{skipped.size ? ` · ${skipped.size} skipped` : ''}</span>
        <span className="spacer" />
        <Button size="sm" icon="chevronLeft" onClick={() => go(-1)} disabled={i === 0}>Previous</Button>
        <Button size="sm" onClick={() => go(1)} disabled={i >= list.length - 1}>Next<Icon name="chevronRight" /></Button>
        <Button size="sm" variant="ghost" icon="close" onClick={() => exitRef.current(story.id)}>Leave</Button>
      </div>

      <div className="groom-body">
        <div className="groom-main">
          <div className="row wrap" style={{ gap: 8 }}>
            <span className="id groom-id">{story.id}</span>
            {feature && <span className="xsmall muted">{levelName(settings, 2)} {feature} · {m.byId.get(feature)?.title}</span>}
            {story.data.workType && <span className="xsmall muted">· {WORK_WORDS[story.data.workType]}</span>}
            {story.data.labels?.includes('ready') && <Tag tone="green">ready</Tag>}
            {skipped.has(story.id) && <Tag>skipped earlier</Tag>}
            <NodeFlags n={story} compact />
          </div>
          {editing ? (
            <StoryEditor item={story} settings={settings} onCancel={() => setEditing(false)} onSave={async (p) => { if (await save(story.id, p, `${story.id} is saved.`)) setEditing(false); }} />
          ) : (
            <>
              <h2 className="groom-title">{story.title}</h2>
              {story.status === 'stale' && story.staleReason && <StaleTag reason={story.staleReason} />}
              <SignalCallout sig={m.sig?.[story.id]} />
              {stmt ? (
                <p className="groom-stmt"><span className="k">{article(stmt.asA)}</span> {stmt.asA}, <span className="k">I want</span> {stmt.iWant}{stmt.soThat ? <>, <span className="k">so that</span> {stmt.soThat}.</> : <>. <span className="amber-text">No “so that”: who benefits?</span></>}</p>
              ) : <p className="groom-stmt">{story.data.description}</p>}
              <section><h3 className="groom-h">Acceptance criteria</h3><AcList ac={story.data.acceptance} large /></section>
            </>
          )}
        </div>

        <aside className="groom-side">
          <section className="groom-est">
            <h3 className="groom-h">Estimate</h3>
            <div className="pts-pick" role="group" aria-label="Set story points">
              {SCALE.map((p) => <button key={p} type="button" className={`pts ${pts === p ? 'on' : ''} ${pending === '1' && p === 13 ? 'pending' : ''}`} aria-pressed={pts === p} onClick={() => void setPoints(p)} disabled={!!editReason} title={editReason ?? `Set ${ptsLabel(p, settings)} (key ${p})`}>{settings?.estimateScale === 'tshirt' ? TSHIRT[p] : p}</button>)}
            </div>
            <p className="small" style={{ margin: 0 }}>{pts ? <b>{ptsLabel(pts, settings)}.</b> : <b className="amber-text">Not estimated.</b>} {story.data.estimate?.reasoning}</p>
          </section>
          <section>
            <h3 className="groom-h">INVEST</h3>
            {inv.failures.length ? <ul className="list-plain groom-fails">{inv.failures.map((f) => <li key={f}><span aria-hidden="true">✕</span> {f}</li>)}</ul> : <p className="small"><Icon name="check" /> Passes all six checks.</p>}
          </section>
          <section>
            <h3 className="groom-h">Depends on</h3>
            {deps.length ? <ul className="list-plain small stack" style={{ gap: 4 }}>{deps.map((d) => <li key={d}><span className="id">{d}</span> {m.byId.get(d)?.title} {m.byId.get(d)?.data.labels?.includes('ready') && <span className="xsmall muted">(ready)</span>}</li>)}</ul> : <p className="small muted">Nothing.</p>}
            <p className="xsmall muted" style={{ marginTop: 6 }}>Component: {comp ? `${comp} ${compById.get(comp)?.title ?? ''}` : <span className="amber-text">none linked</span>}</p>
          </section>
          <section>
            <h3 className="groom-h">Open questions</h3>
            {qs.length ? <ul className="list-plain small stack" style={{ gap: 6 }}>{qs.map((q) => <li key={q.id} className="bl-q"><span className="id">{q.id}</span> {q.data.question} <span className="xsmall muted">for {q.data.addressedTo}</span></li>)}</ul> : <p className="small muted">None open on {reqIds.length ? reqIds.join(', ') : 'its requirements'}.</p>}
          </section>
          <section>
            <h3 className="groom-h">From</h3>
            <ul className="list-plain small stack" style={{ gap: 4 }}>{reqIds.map((r) => <li key={r}><span className="id">{r}</span> {reqById.get(r)?.data.statement}</li>)}</ul>
          </section>
        </aside>
      </div>

      <div className="groom-keys xsmall">
        <span><kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> <kbd>5</kbd> <kbd>8</kbd> <kbd>1</kbd><kbd>3</kbd> points</span>
        <span><kbd>r</kbd> {story.data.labels?.includes('ready') ? 'unmark ready' : 'mark ready'}</span>
        <span><kbd>s</kbd> skip</span>
        <span><kbd>e</kbd> edit</span>
        <span><kbd>n</kbd> <kbd>p</kbd> next, previous</span>
        <span><kbd>Esc</kbd> leave</span>
        <span className="spacer" />
        <Button size="sm" variant="approve" icon="check" onClick={() => void markReady()} disabledReason={editReason} kbd="r">{story.data.labels?.includes('ready') ? 'Unmark ready' : 'Mark ready'}</Button>
      </div>
    </div>
  );
}

// ---------- settings ----------
function SettingsForm({ settings, onSave, onCancel }: { settings: ProjectSettings; onSave: (s: ProjectSettings) => Promise<void>; onCancel: () => void }) {
  const [names, setNames] = useState(settings.levelNames ?? DEFAULT_LEVELS);
  const [meaning, setMeaning] = useState(settings.featureMeaning ?? 'sub-capability');
  const [scale, setScale] = useState(settings.estimateScale ?? 'fibonacci');
  const [busy, setBusy] = useState(false);
  const keys: [keyof typeof names, string][] = [['l0', 'Top level, above epics'], ['l1', 'Second level'], ['l2', 'Third level'], ['l3', 'The unit a team delivers'], ['l4', 'Pieces of that unit']];
  const blank = keys.find(([k]) => !names[k].trim());
  return (
    <form className="stack" style={{ gap: 16 }} onSubmit={async (e) => { e.preventDefault(); if (blank) return; setBusy(true); await onSave({ ...settings, levelNames: { ...names }, featureMeaning: meaning, estimateScale: scale }); setBusy(false); }}>
      <p className="small muted" style={{ margin: 0 }}>These names are used in the tree, the documents and the Jira export. Use the words your organisation already uses.</p>
      <fieldset className="stack" style={{ gap: 10, border: 0, padding: 0, margin: 0 }}>
        <legend className="small" style={{ fontWeight: 600, marginBottom: 8 }}>Level names</legend>
        {keys.map(([k, hint], i) => (
          <Field key={k} label={`Level ${i}`} hint={hint} htmlFor={`ln-${k}`}><input id={`ln-${k}`} className="input" value={names[k]} onChange={(e) => setNames((n) => ({ ...n, [k]: e.target.value }))} /></Field>
        ))}
      </fieldset>
      <Field label={`What a "${names.l2 || 'feature'}" means`} htmlFor="fm" hint="Decides how the backlog stage groups stories on the next run.">
        <select id="fm" className="select" value={meaning} onChange={(e) => setMeaning(e.target.value as ProjectSettings['featureMeaning'])}>
          <option value="sub-capability">One sub-capability from the capability map</option>
          <option value="capability">One whole capability</option>
          <option value="release-slice">A slice that can be released on its own</option>
        </select>
      </Field>
      <Field label="Estimate scale" htmlFor="es">
        <select id="es" className="select" value={scale} onChange={(e) => setScale(e.target.value as ProjectSettings['estimateScale'])}>
          <option value="fibonacci">Story points: 1, 2, 3, 5, 8, 13</option>
          <option value="tshirt">T-shirt sizes: XS, S, M, L, XL, XXL (kept as 1 to 13 points)</option>
        </select>
      </Field>
      <div className="row"><span className="spacer" /><Button onClick={onCancel}>Cancel</Button><Button type="submit" variant="primary" disabled={busy || !!blank} disabledReason={blank ? `Level ${keys.indexOf(blank)} needs a name.` : undefined}>Save settings</Button></div>
    </form>
  );
}

