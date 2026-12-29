// Traceability (#/p/KEY/traceability): every requirement with its source sentence, stories, tests and status, what is
// missing, and the dated review package an auditor asks for. Worked out live; nothing here changes the project.
// A link may name an item (?item=REQ-012): its row is scrolled to and marked.
// Wording, filters and counts live in trace-logic.ts and shared/tracematrix.ts; the calls in trace-api.ts.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import type { Hole, HoleKind, LinkRequirement, LinkStory } from '@shared/tracelinks.ts';
import {
  ACCEPTED_WORD, CLOSED_TEXT, DEFINITIONS, HOLE_KINDS, HOLE_TITLE, TESTED_WORD, countedLine, countsOf, evidenceLine, holeWhy, leftOutReason, linkedText, pendingReason, readableSource, realHoles, stampText, standParts, standText, testedAs,
  type PackageRecord, type TraceMatrixView,
} from '@shared/tracematrix.ts';
import { messageOf } from '../../api/client.ts';
import { can, useRole } from '../../store/session.ts';
import { toast } from '../../store/ui.ts';
import { useOnGraphChange } from '../../store/removal.ts';
import { Button, Callout, PageHead, Stat, Tabs, TabPanel, type TabDef } from '../../components/primitives.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Table, type Column } from '../../components/Table.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import { traceApi } from './trace-api.ts';
import {
  NO_FILTERS, capabilities, changeLine, countedRequirements, deltaLine, filterHoles, filterRequirements, filterStories, filtersFor, holeTiles, idList, isFiltered, leftOut, locate,
  plural, shownLine, statusCounts, statusDetail, statusLook, tabForHole, type Filters, type HoleTile, type TabId,
} from './trace-logic.ts';
import { River } from './river/River.tsx';
import '../../styles/traceability.css';

const PRIORITY: Record<string, string> = { must: 'Must', should: 'Should', could: 'Could', wont: "Won't" };
const kindOf = (h: Hole) => (h.kind.startsWith('requirement-') ? 'requirement' : h.kind.startsWith('story-') ? 'backlog' : 'test') as 'requirement' | 'backlog' | 'test';
/** A link may open a tab (?tab=river). A link that also names an item goes to the tab that lists the item. */
const TAB_IDS: TabId[] = ['matrix', 'river', 'stories', 'holes', 'packages'];
const tabNamed = (name: string | null): TabId | undefined => TAB_IDS.find((t) => t === name);
const idNumber = (x: { id: string }) => Number(x.id.replace(/\D/g, ''));

export default function TraceabilityScreen() {
  const { key = '' } = useParams();
  const [params] = useSearchParams();
  const item = params.get('item') ?? '';
  const role = useRole();
  const [view, setView] = useState<TraceMatrixView>();
  const [err, setErr] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [building, setBuilding] = useState(false);
  const wanted = tabNamed(params.get('tab'));
  const [tab, setTab] = useState<TabId>(wanted ?? 'matrix');
  const [f, setF] = useState<Filters>(NO_FILTERS);
  const [leftOpen, setLeftOpen] = useState(false);
  const [marked, setMarked] = useState<string>();
  const [said, setSaid] = useState('');
  const [missing, setMissing] = useState<string>();
  const root = useRef<HTMLDivElement>(null);
  const handled = useRef('');

  const load = useCallback(async () => {
    setErr(undefined); setBusy(true);
    try { setView(await traceApi.view(key)); return true; } catch (e) { setErr(messageOf(e)); return false; } finally { setBusy(false); }
  }, [key]);
  useEffect(() => { void load(); }, [load]);
  useOnGraphChange(() => void load());

  const refresh = async () => { setSaid((await load()) ? 'The matrix was worked out again.' : 'The matrix could not be loaded.'); };

  useEffect(() => { if (wanted) setTab(wanted); }, [wanted]);

  // a link that names an item: show its row once, with no filter in the way
  useEffect(() => {
    if (!view || handled.current === item) return;
    handled.current = item;
    setMissing(undefined); setMarked(undefined);
    if (!item) return;
    const at = locate(view.links, item, view.ready);
    if (!at) { setMissing(item); return; }
    setF(NO_FILTERS); setTab(at.tab); setLeftOpen(!!at.leftOut); setMarked(at.rowId);
    setSaid(`${at.note ? `${at.note} ` : ''}${at.rowId} is marked in the list.`);
  }, [view, item]);
  useEffect(() => {
    if (!marked) return;
    const t = setTimeout(() => {
      const row = root.current?.querySelector<HTMLElement>(`[data-trace-id="${CSS.escape(marked)}"]`);
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: 'center' });
    }, 0);
    return () => clearTimeout(t);
  }, [marked]);

  const build = async () => {
    setBuilding(true); setSaid('Building the review package.');
    try {
      const out = await traceApi.build(key);
      const url = URL.createObjectURL(out.blob);
      const a = document.createElement('a');
      a.href = url; a.download = out.fileName; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setTab('packages');
      setSaid(`Review package ${out.id} was built and downloaded.`);
      toast(`Review package ${out.id} was built and downloaded.`, 'green');
      await load();
    } catch (e) { setSaid('The review package was not built.'); toast(messageOf(e), 'red'); } finally { setBuilding(false); }
  };

  const none = !!view && !view.links.requirements.length;
  const wrap = (children: ReactNode) => (
    <div className="tm" data-testid="traceability" ref={root}>
      <PageHead title="Traceability"
        lede="Every requirement, the sentence it came from, the stories that build it and the tests that prove it. Worked out from the project as it is now."
        actions={view && !none && !err && (
          <>
            <Button icon="refresh" onClick={() => void refresh()} disabled={busy}>{busy ? 'Working it out' : 'Work it out again'}</Button>
            {can.edit(role) && <Button variant="primary" icon="file" onClick={() => void build()} disabled={building}>{building ? 'Building' : 'Build review package'}</Button>}
          </>
        )} />
      <p className="sr-only" role="status" aria-live="polite" data-testid="tm-said">{said}</p>
      {children}
    </div>
  );

  if (err) return wrap(<ErrorState title="The matrix could not be loaded" message={err} onRetry={() => void load()} />);
  if (!view) return wrap(<Loading lines={8} label="Loading the traceability matrix" />);
  if (none) {
    return wrap(
      <Empty icon="network" title="There are no requirements yet" why="Requirements are drawn from the source documents in stage 2, Understand. Once it has run, each one appears here with its source sentence, and its stories and tests as they are made."
        action={<Link className="btn primary" to={`/p/${key}/understand`}>Go to Understand</Link>} />);
  }
  return wrap(<Matrix view={view} tab={tab} setTab={setTab} f={f} setF={setF} leftOpen={leftOpen} setLeftOpen={setLeftOpen} marked={marked} missing={missing}
    canBuild={can.edit(role)} role={role} building={building} onBuild={() => void build()} />);
}

interface MatrixProps {
  view: TraceMatrixView; tab: TabId; setTab: (t: TabId) => void; f: Filters; setF: (f: Filters) => void;
  leftOpen: boolean; setLeftOpen: (v: boolean) => void; marked?: string; missing?: string; canBuild: boolean; role?: string; building: boolean; onBuild: () => void;
}
function Matrix({ view, tab, setTab, f: all, setF, leftOpen, setLeftOpen, marked, missing, canBuild, role, building, onBuild }: MatrixProps) {
  const { links, ready, meanings } = view;
  const f = useMemo(() => filtersFor(tab, all), [tab, all]);
  const counts = useMemo(() => countsOf(links, ready), [links, ready]);
  const holes = useMemo(() => realHoles(links, ready), [links, ready]);
  const counted = useMemo(() => countedRequirements(links), [links]);
  const left = useMemo(() => leftOut(links), [links]);
  const reqs = useMemo(() => filterRequirements(counted, holes, f), [counted, holes, f]);
  const stories = useMemo(() => filterStories(links, holes, f), [links, holes, f]);
  const shownHoles = useMemo(() => filterHoles(holes, f), [holes, f]);
  const pick = (t: HoleTile) => {
    if (all.hole === t.kind) { setF({ ...all, hole: undefined }); return; }
    setF({ ...NO_FILTERS, hole: t.kind }); setTab(tabForHole(t.kind));
  };
  // a tile's filter belongs to the tab it opened; on a tab whose rows can never match it, the filter is dropped
  const toTab = (t: TabId) => {
    if (all.hole && t !== 'holes' && t !== 'packages' && tabForHole(all.hole) !== t) setF({ ...all, hole: undefined });
    setTab(t);
  };
  // the river's own button goes away with its tab, so the keyboard lands on the tab that opened
  const seeFromRiver = (kind: HoleKind) => {
    const to = tabForHole(kind);
    setF({ ...NO_FILTERS, hole: kind }); setTab(to);
    requestAnimationFrame(() => document.getElementById(`tm-tab-${to}`)?.focus());
  };
  const leftRef = useRef<HTMLDetailsElement>(null);
  const showLeftOut = () => {
    toTab('matrix'); setLeftOpen(true);
    setTimeout(() => { const s = leftRef.current?.querySelector('summary'); s?.focus({ preventScroll: true }); s?.scrollIntoView({ block: 'start' }); }, 0);
  };
  const tabs: TabDef<TabId>[] = [
    { id: 'matrix', label: 'Matrix', count: counted.length }, { id: 'river', label: 'River' }, { id: 'stories', label: 'Stories', count: links.stories.length },
    { id: 'holes', label: 'Holes', count: holes.length, ...(holes.length ? { countTone: 'amber' as const } : {}) }, { id: 'packages', label: 'Review packages', count: view.packages.length },
  ];
  const line = tab === 'matrix' ? shownLine(reqs.length, counted.length, 'requirement', 'requirements')
    : tab === 'stories' ? shownLine(stories.length, links.stories.length, 'story', 'stories') : shownLine(shownHoles.length, holes.length, 'hole', 'holes');

  return (
    <>
      {missing && <Callout tone="amber">{missing} is not in this project now. It may have been removed. The whole matrix is shown instead.</Callout>}
      <Callout icon={links.evidence === 'real' ? 'check' : 'info'}><span data-testid="tm-evidence">{evidenceLine(links.evidence)}</span></Callout>

      <div className="stats" data-testid="tm-totals">
        <Stat value={counts.requirements} label="Requirements counted" />
        <Stat value={linkedText(counts, 'story')} label="With a story" />
        <Stat value={linkedText(counts, 'test')} label="With a test" />
        <Stat value={<Stand parts={standParts(counts, 'tested')} />} label="Tested in a real run" />
        <Stat value={<Stand parts={standParts(counts, 'accepted')} />} label="Accepted in a real run" />
      </div>
      <p className="small muted tm-hint" data-testid="tm-counted">
        {countedLine(counts)}{left.length > 0 && <> Screens that include them show a higher total. <button type="button" className="linklike" onClick={showLeftOut}>See which, and why</button></>}
      </p>
      {counts.tested !== null && counts.accepted !== null && counts.accepted > counts.tested && (
        <p className="small muted tm-hint" data-testid="tm-why-more">More requirements are accepted than tested. Accepted looks only at acceptance tests, so it can be the higher number. Tested needs every test to pass and the value they check to be agreed, with no open question behind it.</p>
      )}

      <section aria-labelledby="tm-missing-h">
        <div className="section-head"><h2 id="tm-missing-h">What is missing</h2><span className="muted small">Choose one to see only those items</span></div>
        <ul className="tm-tiles">
          {holeTiles(counts).map((t) => (
            <li key={t.kind}>
              <button type="button" className={`tm-tile ${t.pending ? 'pending' : t.count ? 'some' : 'none'}`} aria-pressed={all.hole === t.kind} disabled={!!t.pending} onClick={() => pick(t)} data-hole={t.kind}>
                <span className="tm-tile-n">
                  {t.pending ? <><Icon name="info" /><span>Not known yet</span></> : t.count ? <><Icon name="alert" /><b>{t.count}</b></> : <><Icon name="check" /><span>None</span></>}
                </span>
                <span className="tm-tile-t">{t.title}</span>
                {(t.pending ?? t.note) && <span className="xsmall muted">{t.pending ?? t.note}.</span>}
              </button>
            </li>
          ))}
        </ul>
      </section>

      <details className="tm-legend">
        <summary>What the words and colours mean</summary>
        <div className="tm-legend-body">
          <p className="small">Green with a tick is proven. Red with a cross has failed. Amber needs a person to act. Grey is neither: nothing has been shown yet. The word always says the same as the colour.</p>
          <h3>Status of a requirement</h3>
          <dl>{Object.entries(meanings).map(([k, [name, meaning]]) => <div key={k}><dt><StatusMark k={k} name={name} /></dt><dd>{meaning}</dd></div>)}</dl>
          <h3>The figures</h3>
          <dl>{DEFINITIONS.map(([term, meaning]) => <div key={term}><dt>{term}</dt><dd>{meaning}</dd></div>)}</dl>
        </div>
      </details>

      <div>
        <Tabs tabs={tabs} value={tab} onChange={toTab} label="Traceability views" idBase="tm" />
        <TabPanel idBase="tm" id={tab}>
          <div className="stack">
            {tab !== 'packages' && tab !== 'river' && <FilterBar view={view} tab={tab} f={f} all={all} setF={setF} line={line} />}
            {tab === 'matrix' && (
              <>
                <RequirementTable rows={reqs} meanings={meanings} marked={marked} />
                {left.length > 0 && (
                  <details className="tm-left" ref={leftRef} open={leftOpen} onToggle={(e) => setLeftOpen(e.currentTarget.open)}>
                    <summary>Left out of the counts, and why ({left.length})</summary>
                    {leftOpen && <LeftOutTable rows={left} marked={marked} />}
                  </details>
                )}
              </>
            )}
            {tab === 'river' && <River view={view} onSee={seeFromRiver} />}
            {tab === 'stories' && <StoryTable rows={stories} holes={holes} marked={marked} empty={ready.backlog ? 'No story matches these filters.' : 'The backlog has not been generated yet, so there are no stories to show.'} />}
            {tab === 'holes' && <HoleLists holes={shownHoles} view={view} f={f} marked={marked} />}
            {tab === 'packages' && <Packages view={view} canBuild={canBuild} role={role} building={building} onBuild={onBuild} />}
          </div>
        </TabPanel>
      </div>
    </>
  );
}

function FilterBar({ view, tab, f, all, setF, line }: { view: TraceMatrixView; tab: TabId; f: Filters; all: Filters; setF: (f: Filters) => void; line: string }) {
  const caps = useMemo(() => capabilities(view.links), [view.links]);
  const statuses = useMemo(() => statusCounts(view.links, view.meanings), [view]);
  return (
    <div className="tm-filters">
      <label className="tm-f grow">Find<input className="input sm" type="search" value={f.text} placeholder="An id or words" onChange={(e) => setF({ ...all, text: e.target.value })} /></label>
      {tab !== 'holes' && caps.length > 0 && (
        <label className="tm-f">Capability<select className="select sm" value={f.capability} onChange={(e) => setF({ ...all, capability: e.target.value })}><option value="">All</option>{caps.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></label>
      )}
      {tab === 'matrix' && (
        <label className="tm-f">Status<select className="select sm" value={f.status} onChange={(e) => setF({ ...all, status: e.target.value })}><option value="">All</option>{statuses.map((s) => <option key={s.key} value={s.key}>{s.name} ({s.n})</option>)}</select></label>
      )}
      {tab !== 'holes' && <label className="check tm-check"><input type="checkbox" checked={f.holesOnly} onChange={(e) => setF({ ...all, holesOnly: e.target.checked })} /> <span>Holes only</span></label>}
      <div className="tm-shown">
        <span role="status" data-testid="tm-shown">{f.hole ? `${HOLE_TITLE[f.hole]}. ` : ''}{line}</span>
        {isFiltered(f) && <Button size="sm" variant="ghost" icon="close" onClick={() => setF(NO_FILTERS)}>Clear filters</Button>}
      </div>
    </div>
  );
}

/** "3 tested, 2 not yet, 100 no data" in a figure tile: one part to a line when there is more than one. */
function Stand({ parts }: { parts: string[] }) {
  return parts.length < 2 ? <>{parts[0]}</> : <span className="tm-stand">{parts.map((p, i) => <span key={p}>{p}{i < parts.length - 1 ? ', ' : ''}</span>)}</span>;
}
function StatusMark({ k, name }: { k: string; name: string }) {
  const look = statusLook(k);
  return <span className={`tm-status ${look.tone}`}><Icon name={look.icon} size={12} />{name}</span>;
}
function Verdict({ value, word }: { value: string; word: string }) {
  if (value === 'yes') return <span className="tm-yes"><Icon name="check" size={12} />{word}</span>;
  return <span className={value === 'no' ? undefined : 'muted'}>{word}</span>;
}

function SourceCell({ r }: { r: LinkRequirement }) {
  const s = r.sources.find((x) => x.primary) ?? r.sources[0];
  if (!s) return <span className="tm-gap"><Icon name="alert" size={12} />No source sentence</span>;
  return (
    <div className="tm-lines">
      <span className="tm-clamp" title={s.text}>{readableSource(s.text)}</span>
      <span className="xsmall muted">{s.docName}, version {s.version}{s.section ? `, ${s.section}` : ''}{r.sources.length > 1 ? `. And ${plural(r.sources.length - 1, 'more sentence')}.` : ''}</span>
    </div>
  );
}
/** Ids as text: the row's trace opens every one of them, so they add no extra stops for the keyboard. */
function Ids({ ids, none = 'None' }: { ids: string[]; none?: string }) {
  return ids.length ? <span className="tm-ids" title={ids.join(', ')}>{idList(ids)}</span> : <span className="tm-gap"><Icon name="alert" size={12} />{none}</span>;
}

function RequirementTable({ rows, meanings, marked }: { rows: LinkRequirement[]; meanings: TraceMatrixView['meanings']; marked?: string }) {
  const cols: Column<LinkRequirement>[] = [
    { key: 'id', header: 'Requirement', sort: idNumber, render: (r) => (
      <div className="tm-lines">
        <span><span className="id">{r.id}</span>{r.sourceRef && <span className="id"> ({r.sourceRef})</span>}{r.priority && <span className="xsmall muted"> {PRIORITY[r.priority]}</span>}</span>
        <span>{r.statement}</span>
        {r.stale && <span className="tm-gap xsmall"><Icon name="refresh" size={12} />Out of date: {r.stale}</span>}
      </div>
    ) },
    { key: 'source', header: 'Source sentence', render: (r) => <SourceCell r={r} /> },
    { key: 'stories', header: 'Stories', width: 80, sort: (r) => r.stories.length, render: (r) => <Ids ids={r.stories} /> },
    { key: 'tests', header: 'Tests', width: 80, sort: (r) => r.tests.length, render: (r) => <Ids ids={r.tests} /> },
    { key: 'status', header: 'Status', width: 132, sort: (r) => Object.keys(meanings).indexOf(r.trace.key), render: (r) => {
      const name = meanings[r.trace.key]?.[0] ?? r.trace.label;
      const more = statusDetail(r.trace.label, name);
      return <div className="tm-lines" title={meanings[r.trace.key]?.[1]}><StatusMark k={r.trace.key} name={name} />{more && <span className="xsmall muted">{more}</span>}</div>;
    } },
    { key: 'tested', header: 'Tested', width: 64, sort: testedAs, render: (r) => <Verdict value={testedAs(r)} word={TESTED_WORD[testedAs(r)]} /> },
    { key: 'accepted', header: 'Accepted', width: 94, sort: (r) => r.accepted, render: (r) => <Verdict value={r.accepted} word={ACCEPTED_WORD[r.accepted]} /> },
  ];
  return (
    <>
      <p className="small muted tm-hint">Select a row, or press Enter or T on it, to see its whole chain from source sentence to latest result. The arrow keys move between rows.<span className="tm-sideways"> Scroll the table sideways for the status, tested and accepted columns.</span></p>
      <div className="tm-wide">
        <Table rows={rows} columns={cols} rowKey={(r) => r.id} label="Traceability matrix" rowTrace={(r) => ({ id: r.id, kind: 'requirement', title: r.title })}
          rowClass={(r) => (r.id === marked ? 'tm-marked' : undefined)} maxHeight="72vh" empty="No requirement matches these filters." />
      </div>
    </>
  );
}

function LeftOutTable({ rows, marked }: { rows: LinkRequirement[]; marked?: string }) {
  const cols: Column<LinkRequirement>[] = [
    { key: 'id', header: 'Requirement', tight: true, render: (r) => <span className="id">{r.id}</span> },
    { key: 'text', header: 'Statement', render: (r) => r.statement },
    { key: 'why', header: 'Why it is in no count', width: '34%', render: (r) => leftOutReason(r) },
  ];
  return <Table rows={rows} columns={cols} rowKey={(r) => r.id} label="Requirements left out of the counts" rowTrace={(r) => ({ id: r.id, kind: 'requirement', title: r.title })} rowClass={(r) => (r.id === marked ? 'tm-marked' : undefined)} />;
}

function StoryTable({ rows, holes, marked, empty }: { rows: LinkStory[]; holes: Hole[]; marked?: string; empty: string }) {
  const why = useMemo(() => new Map(holes.filter((h) => h.kind === 'story-no-test').map((h) => [h.id, holeWhy(h)])), [holes]);
  const tests = (s: LinkStory) => {
    if (s.tests.length) return <Ids ids={s.tests} />;
    if (!why.has(s.id)) return <span className="muted">Not generated yet</span>;
    return <span className={s.coveredViaRequirement ? 'muted' : 'tm-gap'}>{!s.coveredViaRequirement && <Icon name="alert" size={12} />}{why.get(s.id)}</span>;
  };
  const cols: Column<LinkStory>[] = [
    { key: 'id', header: 'Story', tight: true, sort: idNumber, render: (s) => <span className="id">{s.id}</span> },
    { key: 'title', header: 'Title', sort: (s) => s.title.toLowerCase(), render: (s) => s.title },
    { key: 'reqs', header: 'Requirements', width: '20%', sort: (s) => s.requirements.length, render: (s) => <Ids ids={s.requirements} none="Traces to none" /> },
    { key: 'tests', header: 'Tests', width: '30%', sort: (s) => s.tests.length, render: tests },
    { key: 'jira', header: 'Jira issue', tight: true, sort: (s) => s.jiraKey ?? '', render: (s) => (s.jiraKey ? <span className="id">{s.jiraKey}</span> : <span className="muted">None</span>) },
  ];
  return (
    <Table rows={rows} columns={cols} rowKey={(s) => s.id} label="Stories and what they trace to" rowTrace={(s) => ({ id: s.id, kind: 'backlog', title: s.title })}
      rowClass={(s) => (s.id === marked ? 'tm-marked' : undefined)} maxHeight="72vh" empty={empty} />
  );
}

function HoleLists({ holes, view, f, marked }: { holes: Hole[]; view: TraceMatrixView; f: Filters; marked?: string }) {
  const cols: Column<Hole>[] = [
    { key: 'id', header: 'Item', tight: true, render: (h) => <span className="id">{h.id}</span> },
    { key: 'title', header: 'Title', width: '45%', render: (h) => h.title },
    { key: 'why', header: 'Why it is listed', render: (h) => holeWhy(h) },
  ];
  const kinds: readonly HoleKind[] = f.hole ? [f.hole] : HOLE_KINDS;
  return (
    <div className="stack tm-holes">
      <p className="small muted tm-hint">A hole is a link that should be there and is not. Select a row to open its chain, then add the missing item at the stage that makes it.</p>
      {kinds.map((k) => {
        const list = holes.filter((h) => h.kind === k);
        const pending = pendingReason(k, view.ready);
        return (
          <section key={k} aria-labelledby={`tm-h-${k}`}>
            <h3 id={`tm-h-${k}`}>{HOLE_TITLE[k]} {!pending && <span className="muted">({list.length})</span>}</h3>
            {pending ? <p className="muted small">{pending}.</p> : list.length
              ? <Table rows={list} columns={cols} rowKey={(h) => h.id} label={HOLE_TITLE[k]} rowTrace={(h) => ({ id: h.id, kind: kindOf(h), title: h.title })} rowClass={(h) => (h.id === marked ? 'tm-marked' : undefined)} maxHeight={460} />
              : f.text.trim() ? <p className="small muted">None that match.</p> : <p className="small tm-ok"><Icon name="check" size={12} />None.</p>}
          </section>
        );
      })}
    </div>
  );
}

function Packages({ view, canBuild, role, building, onBuild }: { view: TraceMatrixView; canBuild: boolean; role?: string; building: boolean; onBuild: () => void }) {
  const d = view.lastDelta;
  const cols: Column<PackageRecord>[] = [
    { key: 'id', header: 'Package', tight: true, render: (p) => <span className="id">{p.id}</span> },
    { key: 'at', header: 'Built', width: '18%', render: (p) => <div className="tm-lines"><span>{stampText(p.builtAt)}</span><span className="xsmall muted">by the role {p.builtByRole}</span></div> },
    { key: 'reqs', header: 'Requirements', num: true, tight: true, render: (p) => p.counts.requirements },
    { key: 'tested', header: 'Tested', render: (p) => standText(p.counts, 'tested') },
    { key: 'accepted', header: 'Accepted', render: (p) => standText(p.counts, 'accepted') },
    { key: 'holes', header: 'Holes', render: (p) => <div className="tm-lines"><span>{p.holeCount}</span><span className="xsmall muted">{changeLine(p)}</span></div> },
    { key: 'sha', header: 'Manifest SHA-256', width: '20%', render: (p) => <code className="tm-sha">{p.manifestSha}</code> },
  ];
  return (
    <div className="stack">
      <div className="card card-pad tm-pack">
        <h3>What a review package is</h3>
        <p>One dated zip that holds what an auditor asks for, exactly as the project stands when it is built:</p>
        <ul>
          <li>the full matrix, stories, holes, approvals and definitions as an Excel workbook</li>
          <li>a short review in Word and PDF: totals, holes with reasons, what every figure means, stage approvals, source documents, and what changed since the last package</li>
          <li>the project&apos;s audit log, without failed sign-ins, refused uploads or network addresses</li>
          <li>a manifest with the SHA-256 of every file. A SHA-256 is a fingerprint: if a file is changed, it no longer matches</li>
        </ul>
        <p><b>The zip downloads once and is not kept here.</b> Store it where your reviews are kept. This page keeps the record below, so the manifest in a zip can be checked against it later.</p>
        {canBuild ? <div><Button icon="file" onClick={onBuild} disabled={building}>{building ? 'Building' : 'Build and download'}</Button></div>
          : <p className="muted" data-testid="tm-who-builds">Your role is {role ?? 'unknown'}. An author or an admin can build a package.</p>}
      </div>
      {d && (
        <section aria-labelledby="tm-since-h" className="tm-since">
          <h3 id="tm-since-h">Changes since the last package</h3>
          <p data-testid="tm-delta">{deltaLine(d)}</p>
          {d.notes.map((n) => <p key={n} className="small muted">{n}</p>)}
          {(d.opened.length > 0 || d.closed.length > 0) && (
            <details>
              <summary>See which holes</summary>
              <ul className="tm-delta">
                {d.opened.map((h) => <li key={`o-${h.kind}-${h.id}`}><b>Opened</b> <span className="id">{h.id}</span> {HOLE_TITLE[h.kind]}</li>)}
                {d.closed.map((h) => <li key={`c-${h.kind}-${h.id}`}><b>Closed</b> <span className="id">{h.id}</span> {HOLE_TITLE[h.kind]}. {CLOSED_TEXT[h.how]}</li>)}
              </ul>
            </details>
          )}
        </section>
      )}
      <section aria-labelledby="tm-hist-h" className="tm-since">
        <h3 id="tm-hist-h">Packages built</h3>
        <Table rows={view.packages} columns={cols} rowKey={(p) => p.id} label="Review packages built" empty="No package has been built yet." />
      </section>
    </div>
  );
}
