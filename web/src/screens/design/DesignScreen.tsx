// Stage 4, Design: the capability map, components by system, interfaces, the data dictionary,
// source-to-target mappings, future-state flows (drawn with Mermaid, with a step table under each),
// risks and the glossary. Everything is a TraceTarget; anything not supported by the source is amber.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import type {
  CapabilityData, ComponentData, ComponentType, DataElementData, FlowData, GraphEdge, GraphNode, InterfaceData,
  MappingData, RequirementData, RiskData, TermData,
} from '@shared/types.ts';
import { api, messageOf, MOCK } from '../../api/client.ts';
import { useStage } from '../../store/project.ts';
import { can, useRole, whyNot } from '../../store/session.ts';
import { toast } from '../../store/ui.ts';
import { useTrace } from '../../store/trace.ts';
import { Button, Field, PageHead, Segmented, Stat, Tabs, TabPanel, plural } from '../../components/primitives.tsx';
import { Table, type Column } from '../../components/Table.tsx';
import { Drawer } from '../../components/Dialog.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import { RunStage } from '../../components/RunPanel.tsx';
import { Mermaid } from '../../components/Mermaid.tsx';
import { TraceTarget } from '../../trace/TraceTarget.tsx';
import { GateFooter } from '../../shell/Gate.tsx';
import { isTyping, useScreenAction } from '../../shell/keyboard.ts';
import { NodeFlags, cap1, naturalCompare, useShortcutGroup, words } from './common.tsx';
import { RemoveButton } from '../../components/RemoveDialog.tsx';
import { useOnGraphChange } from '../../store/removal.ts';
import '../../styles/screens-design.css';
import '../../styles/pins.css';
import { PinPanel, PinStage, PinTrays, WholeFlowPin, usePinState, usePinsOverview } from './Pins.tsx';
import { emptyFlowPins, pinByStep } from './pins-logic.ts';
import { flowMermaid } from '@shared/flowmermaid.ts';
import { FlowTalk } from './FlowTalk.tsx';
import type { FlowPins } from '@shared/pins.ts';

type TabId = 'capabilities' | 'components' | 'interfaces' | 'data' | 'mappings' | 'flows' | 'risks' | 'glossary';
type N<D> = GraphNode<D>;
interface DesignGraph {
  caps: N<CapabilityData>[]; reqs: N<RequirementData>[]; comps: N<ComponentData>[]; ifs: N<InterfaceData>[]; des: N<DataElementData>[];
  maps: N<MappingData>[]; flows: N<FlowData>[]; risks: N<RiskData>[]; terms: N<TermData>[]; edges: GraphEdge[];
}
const KINDS = ['capability', 'requirement', 'component', 'interface', 'data-element', 'mapping', 'flow', 'risk', 'term'] as const;
const TAB_KEYS: TabId[] = ['capabilities', 'components', 'interfaces', 'data', 'mappings', 'flows', 'risks', 'glossary'];

export default function DesignScreen() {
  const { key = '' } = useParams();
  const role = useRole();
  const st = useStage('design');
  const [g, setG] = useState<DesignGraph>();
  const [err, setErr] = useState<string>();
  const [tab, setTab] = useState<TabId>('capabilities');
  const [editing, setEditing] = useState<N<ComponentData>>();
  const editReason = can.edit(role) ? undefined : whyNot.edit(role);

  const load = useCallback(async () => {
    try {
      setErr(undefined);
      const [n, edges] = await Promise.all([api.graph.nodes(key, { kind: [...KINDS] }), api.graph.edges(key)]);
      const of = <D,>(k: string) => n.filter((x) => x.kind === k).sort((a, b) => naturalCompare(a.id, b.id)) as N<D>[];
      setG({ caps: of('capability'), reqs: of('requirement'), comps: of('component'), ifs: of('interface'), des: of('data-element'), maps: of('mapping'), flows: of('flow'), risks: of('risk'), terms: of('term'), edges });
    } catch (e) { setErr(messageOf(e)); }
  }, [key]);
  useEffect(() => { void load(); }, [load]);
  // a removal or restore anywhere; an open editor for a removed component closes
  useOnGraphChange((ids) => { void load(); setEditing((c) => (c && ids.includes(c.id) ? undefined : c)); });

  const focused = () => (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-trace-id]')?.dataset.traceId;
  const editFocused = useCallback(() => {
    const c = g?.comps.find((x) => x.id === focused());
    if (c) setEditing(c); else toast('Move to a component row first, then press e to edit it.', 'neutral');
  }, [g]);
  useScreenAction('edit', 'Edit the focused component', editFocused, { enabled: tab === 'components', disabledReason: editReason });
  useShortcutGroup('Design', [
    { keys: ['1', '…', '8'], does: 'Switch design tabs (capability map to glossary)' },
    { keys: ['e'], does: 'Edit the focused component' },
    { keys: ['Enter'], does: 'Trace the focused item to its requirements and source sentences' },
  ]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(document.activeElement) || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('.drawer, .dialog')) return;
      const i = Number(e.key);
      if (i >= 1 && i <= TAB_KEYS.length) { e.preventDefault(); setTab(TAB_KEYS[i - 1]); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const saveComponent = async (c: N<ComponentData>, patch: { title: string; data: Partial<ComponentData> }) => {
    try {
      const n = await api.graph.update<ComponentData>(key, c.id, patch);
      setG((x) => x && { ...x, comps: x.comps.map((y) => (y.id === c.id ? n : y)) });
      useTrace.getState().invalidate(); setEditing(undefined);
      toast(`${c.id} is saved and marked as edited by a person.`, 'green');
    } catch (e) { toast(messageOf(e), 'red'); }
  };

  const head = <PageHead eyebrow="Stage 4 · Design" title="What will we build, and how does it fit?"
    lede="The approved requirements become a capability map, the components that deliver it, the file layouts and mappings, and the future-state flows. Every item links back to the requirements and sentences it came from."
    actions={<RunStage stage="design" noun="design items" onDone={load} />} />;

  if (err) return <>{head}<ErrorState title="The design could not be loaded" message={err} onRetry={load} /></>;
  if (!g) return <>{head}<Loading label="Loading the design" /></>;
  const nothing = !g.comps.length && !g.flows.length && !g.des.length && !g.maps.length;
  if (nothing) return <>{head}<Empty icon="network" title="No design yet" why={st?.state === 'running' ? 'The design is being drafted. It appears here when the run finishes.' : 'Run this stage to draft the capability map, components, interfaces, data dictionary, mappings, flows, risks and glossary from the approved requirements.'} /></>;

  const assumed = [...g.comps, ...g.ifs, ...g.des, ...g.maps, ...g.risks, ...g.terms].filter((n) => n.assumption).length;
  const stale = [...g.caps, ...g.comps, ...g.ifs, ...g.des, ...g.maps, ...g.flows, ...g.risks, ...g.terms].filter((n) => n.status === 'stale');
  const tabs = [
    { id: 'capabilities' as const, label: 'Capability map', count: g.caps.length },
    { id: 'components' as const, label: 'Components', count: g.comps.length },
    { id: 'interfaces' as const, label: 'Interfaces', count: g.ifs.length },
    { id: 'data' as const, label: 'Data dictionary', count: g.des.length },
    { id: 'mappings' as const, label: 'Source to target', count: g.maps.length },
    { id: 'flows' as const, label: 'Flows', count: g.flows.length },
    { id: 'risks' as const, label: 'Risks', count: g.risks.length },
    { id: 'glossary' as const, label: 'Glossary', count: g.terms.length },
  ];

  return (
    <div className="design-screen">
      {head}
      <div className="stats">
        <Stat value={g.caps.length} label="capabilities" />
        <Stat value={g.comps.length} label="components" />
        <Stat value={g.comps.reduce((n, c) => n + (c.data.effortDays ?? 0), 0)} label="days of effort, first estimate" />
        <Stat value={g.des.length} label="data elements" />
        <Stat value={assumed} label="assumptions to confirm" tone={assumed ? 'amber' : undefined} />
      </div>
      {stale.length > 0 && <p className="small amber-text" style={{ margin: 0 }}>{plural(stale.length, 'item')} marked “stale: source changed” since the design was drafted: {stale.map((s) => s.id).join(', ')}.</p>}

      <Tabs idBase="dz" label="Design sections" tabs={tabs} value={tab} onChange={setTab} />
      {tab === 'capabilities' && <TabPanel idBase="dz" id="capabilities"><CapabilityMap g={g} /></TabPanel>}
      {tab === 'components' && <TabPanel idBase="dz" id="components"><Components g={g} onEdit={setEditing} editReason={editReason} /></TabPanel>}
      {tab === 'interfaces' && <TabPanel idBase="dz" id="interfaces"><Interfaces g={g} /></TabPanel>}
      {tab === 'data' && <TabPanel idBase="dz" id="data"><DataDictionary g={g} /></TabPanel>}
      {tab === 'mappings' && <TabPanel idBase="dz" id="mappings"><Mappings g={g} /></TabPanel>}
      {tab === 'flows' && <TabPanel idBase="dz" id="flows"><Flows g={g} projectKey={key} /></TabPanel>}
      {tab === 'risks' && <TabPanel idBase="dz" id="risks"><Risks g={g} /></TabPanel>}
      {tab === 'glossary' && <TabPanel idBase="dz" id="glossary"><Glossary g={g} /></TabPanel>}

      <Drawer open={!!editing} onClose={() => setEditing(undefined)} title={editing ? `Edit ${editing.id}` : ''}>
        {editing && <ComponentEditor c={editing} comps={g.comps} onCancel={() => setEditing(undefined)} onSave={(p) => saveComponent(editing, p)} />}
      </Drawer>

      <GateFooter stage="design" what="Approving accepts this design as the basis for the backlog: the components, data layouts, mappings and flows."
        summary={`${plural(g.comps.length, 'component')} · ${plural(g.ifs.length, 'interface')} · ${plural(g.des.length, 'data element')} · ${plural(g.maps.length, 'mapping')} · ${plural(g.flows.length, 'flow')} · ${plural(assumed, 'assumption')}`}
        onApproved={load} />
    </div>
  );
}

// ---------- shared bits ----------
const reqsOf = (g: DesignGraph, id: string) => g.edges.filter((e) => e.to === id && (e.type === 'derives' || e.type === 'raises') && e.from.startsWith('REQ')).map((e) => e.from).sort(naturalCompare);
function ReqIds({ ids }: { ids: string[] }) {
  if (!ids.length) return <span className="xsmall amber-text">no requirement</span>;
  return <span className="id">{ids.length > 3 ? `${ids.slice(0, 3).join(', ')} +${ids.length - 3}` : ids.join(', ')}</span>;
}
const CHANGE_WORDS: Record<ComponentData['changeType'], string> = { new: 'New', changed: 'Changed', reused: 'Reused', retired: 'Retired' };
function ChangeMark({ c }: { c: string }) {
  return <span className={`chg chg-${c}`}>{cap1(c)}</span>;
}

// ---------- capability map ----------
function CapabilityMap({ g }: { g: DesignGraph }) {
  const count = (num: string) => g.reqs.filter((r) => { const ref = String(r.data.capabilityRef ?? ''); return ref === num || ref.startsWith(`${num}.`); });
  const sorted = [...g.caps].sort((a, b) => naturalCompare(String(a.data.number), String(b.data.number)));
  const tops = sorted.filter((c) => !String(c.data.number).includes('.'));
  const max = Math.max(1, ...tops.map((c) => count(String(c.data.number)).length));
  const unassigned = g.reqs.filter((r) => !r.data.capabilityRef || !g.caps.some((c) => String(c.data.number) === String(r.data.capabilityRef)));
  if (!sorted.length) return <Empty icon="outline" title="No capability map yet" why="The capability map is drafted at the start of this stage. Re-run the stage to create it." />;
  return (
    <div className="capmap">
      <ol className="list-plain capmap-list" aria-label="Capability map">
        {tops.map((c) => {
          const num = String(c.data.number);
          const kids = sorted.filter((k) => String(k.data.number).startsWith(`${num}.`));
          const rs = count(num);
          return (
            <li key={c.id} className="capmap-item">
              <TraceTarget id={c.id} kind="capability" title={c.title} assumption={c.assumption} className={`capmap-row top ${c.assumption ? 'is-assumed' : ''}`}>
                <span className="cap-num">{num}.0</span>
                <span className="cap-title">{c.title}{c.data.description && <span className="cap-desc">{c.data.description}</span>}</span>
                <span className="cap-flags"><NodeFlags n={c} compact /></span>
                <span className="cap-bar" aria-hidden="true"><i style={{ width: `${(rs.length / max) * 100}%` }} /></span>
                <span className="cap-count num">{plural(rs.length, 'requirement')}</span>
                <RemoveButton ids={c.id} />
              </TraceTarget>
              {kids.length > 0 && (
                <ol className="list-plain">
                  {kids.map((k) => {
                    const krs = count(String(k.data.number));
                    return (
                      <li key={k.id}>
                        <TraceTarget id={k.id} kind="capability" title={k.title} assumption={k.assumption} className="capmap-row sub">
                          <span className="cap-num">{String(k.data.number)}</span>
                          <span className="cap-title">{k.title}{k.data.description && <span className="cap-desc">{k.data.description}</span>}</span>
                          <span className="cap-flags"><NodeFlags n={k} compact /></span>
                          <span className="cap-reqs id">{krs.map((r) => r.id).join(' · ')}</span>
                          <span className="cap-count num">{plural(krs.length, 'requirement')}</span>
                          <RemoveButton ids={k.id} />
                        </TraceTarget>
                      </li>
                    );
                  })}
                </ol>
              )}
            </li>
          );
        })}
      </ol>
      {unassigned.length > 0 && <p className="small amber-text">{plural(unassigned.length, 'requirement')} sit outside the capability map: {unassigned.map((r) => r.id).join(', ')}.</p>}
    </div>
  );
}

// ---------- components ----------
function Components({ g, onEdit, editReason }: { g: DesignGraph; onEdit: (c: N<ComponentData>) => void; editReason?: string }) {
  const deps = (id: string) => g.edges.filter((e) => e.from === id && e.type === 'depends-on').map((e) => e.to);
  const systems = [...new Set(g.comps.map((c) => c.data.system))];
  const columns: Column<N<ComponentData>>[] = [
    { key: 'id', header: 'ID', render: (c) => <span className="id">{c.id}</span>, sort: (c) => c.id, tight: true },
    { key: 'title', header: 'Component', sort: (c) => c.title, render: (c) => (
      <div className="cell-stack">
        <span style={{ fontWeight: 500 }}>{c.title}</span>
        <span className="xsmall muted">{words(c.data.type)}{c.data.owner ? ` · ${c.data.owner}` : ''}</span>
        {(c.status === 'stale' || c.assumption || c.humanEdited) && <span className="row wrap" style={{ gap: 4 }}><NodeFlags n={c} compact /></span>}
        {c.status === 'stale' && c.staleReason && <span className="xsmall amber-text">{c.staleReason}</span>}
      </div>
    ) },
    { key: 'change', header: 'Change', sort: (c) => c.data.changeType, render: (c) => <ChangeMark c={c.data.changeType} />, tight: true },
    { key: 'effort', header: 'Effort', num: true, sort: (c) => c.data.effortDays ?? 0, render: (c) => (c.data.effortDays != null ? `${c.data.effortDays} d` : <span className="muted">none</span>), tight: true },
    { key: 'deps', header: 'Depends on', render: (c) => { const d = deps(c.id); return d.length ? <span className="id">{d.join(', ')}</span> : <span className="muted xsmall">nothing</span>; }, tight: true },
    { key: 'reqs', header: 'Requirements', render: (c) => <ReqIds ids={reqsOf(g, c.id)} /> },
    { key: 'edit', header: '', label: 'Edit', tight: true, render: (c) => <span className="row-actions"><Button size="sm" variant="ghost" icon="edit" iconOnly aria-label={`Edit ${c.id}`} onClick={() => onEdit(c)} disabledReason={editReason} /><RemoveButton ids={c.id} /></span> },
  ];
  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="sys-strip">
        {systems.map((s) => {
          const cs = g.comps.filter((c) => c.data.system === s);
          return <div key={s} className="sys-chip"><b>{s}</b><span className="xsmall muted">{plural(cs.length, 'component')} · {cs.reduce((n, c) => n + (c.data.effortDays ?? 0), 0)} days · {cs.filter((c) => c.data.changeType === 'new').length} new</span></div>;
        })}
      </div>
      <Table rows={g.comps} columns={columns} rowKey={(c) => c.id} label="Components by system"
        groupBy={(c) => ({ key: c.data.system, label: <b>{c.data.system}</b> })}
        rowTrace={(c) => ({ id: c.id, kind: 'component', title: c.title, assumption: c.assumption })}
        rowClass={(c) => (c.assumption || c.status === 'stale' ? 'amber-row' : undefined)}
        onEdit={editReason ? undefined : onEdit}
        initialSort={{ key: 'id', dir: 'asc' }} />
      <p className="xsmall muted">Change type compares with what exists today: <b>New</b> is built from nothing, <b>Changed</b> alters something that exists, <b>Reused</b> is used as it is, <b>Retired</b> is switched off. Press <kbd>e</kbd> on a row to edit it.</p>
    </div>
  );
}

function ComponentEditor({ c, comps, onSave, onCancel }: { c: N<ComponentData>; comps: N<ComponentData>[]; onSave: (p: { title: string; data: Partial<ComponentData> }) => Promise<void>; onCancel: () => void }) {
  const [title, setTitle] = useState(c.title);
  const [d, setD] = useState<ComponentData>(c.data);
  const [busy, setBusy] = useState(false);
  const systems = [...new Set(comps.map((x) => x.data.system))];
  const types: ComponentType[] = ['code', 'stored-procedure', 'configuration', 'business-process', 'training', 'access', 'data', 'infrastructure', 'interface', 'report'];
  const set = <K extends keyof ComponentData>(k: K, v: ComponentData[K]) => setD((x) => ({ ...x, [k]: v }));
  const missing = !title.trim() ? 'A component needs a name.' : !d.system.trim() ? 'Say which system it belongs to.' : undefined;
  return (
    <form className="stack" style={{ gap: 14 }} onSubmit={async (e) => { e.preventDefault(); if (missing) return; setBusy(true); await onSave({ title: title.trim(), data: d }); setBusy(false); }}>
      <Field label="Name" htmlFor="ce-title"><input id="ce-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus /></Field>
      <Field label="System" htmlFor="ce-sys"><input id="ce-sys" className="input" list="ce-systems" value={d.system} onChange={(e) => set('system', e.target.value)} /><datalist id="ce-systems">{systems.map((s) => <option key={s} value={s} />)}</datalist></Field>
      <div className="form-grid">
        <Field label="Type" htmlFor="ce-type"><select id="ce-type" className="select" value={d.type} onChange={(e) => set('type', e.target.value as ComponentType)}>{types.map((t) => <option key={t} value={t}>{cap1(words(t))}</option>)}</select></Field>
        <Field label="Change" htmlFor="ce-chg"><select id="ce-chg" className="select" value={d.changeType} onChange={(e) => set('changeType', e.target.value as ComponentData['changeType'])}>{Object.entries(CHANGE_WORDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="Effort in days" htmlFor="ce-eff"><input id="ce-eff" className="input" type="number" min={0} step={0.5} value={d.effortDays ?? ''} onChange={(e) => set('effortDays', e.target.value === '' ? undefined : Number(e.target.value))} /></Field>
        <Field label="Owner" htmlFor="ce-own"><input id="ce-own" className="input" value={d.owner ?? ''} onChange={(e) => set('owner', e.target.value)} /></Field>
      </div>
      <Field label="Description" htmlFor="ce-desc"><textarea id="ce-desc" className="textarea" rows={4} value={d.description} onChange={(e) => set('description', e.target.value)} /></Field>
      <div className="row"><RemoveButton ids={c.id} variant="danger" iconOnly={false} label="Remove" aria-label={`Remove ${c.id}`} /><span className="spacer" /><Button onClick={onCancel}>Cancel</Button><Button type="submit" variant="primary" disabled={busy || !!missing} disabledReason={missing}>Save component</Button></div>
    </form>
  );
}

// ---------- interfaces ----------
function Interfaces({ g }: { g: DesignGraph }) {
  if (!g.ifs.length) return <Empty icon="network" title="No interfaces" why="No files or messages cross a system boundary in the approved requirements." />;
  return (
    <div className="if-grid">
      {g.ifs.map((i) => (
        <TraceTarget as="article" key={i.id} id={i.id} kind="interface" title={i.title} assumption={i.assumption} className={`card if-card ${i.assumption ? 'amber-edge' : ''}`}>
          <div className="card-head">
            <span className="id">{i.id}</span><h3>{i.title}</h3>
            <span className={`dir dir-${i.data.direction}`}>{i.data.direction === 'inbound' ? 'Inbound' : 'Outbound'}</span>
            <RemoveButton ids={i.id} />
          </div>
          <div className="card-body stack" style={{ gap: 10 }}>
            <div className="if-route"><span>{i.data.source}</span><span aria-hidden="true" className="muted">→</span><span className="sr-only">to</span><span>{i.data.target}</span></div>
            <dl className="dl">
              <dt>Protocol</dt><dd>{i.data.protocol}</dd>
              <dt>Format</dt><dd>{i.data.format}</dd>
              {i.data.fileNamePattern && <><dt>File name</dt><dd className="mono small">{i.data.fileNamePattern}</dd></>}
              <dt>Frequency</dt><dd>{i.data.frequency}</dd>
              {i.data.volume && <><dt>Volume</dt><dd>{i.data.volume}</dd></>}
              <dt>Errors</dt><dd>{i.data.errorHandling}</dd>
              <dt>Security</dt><dd>{i.data.security}</dd>
              <dt>Requirements</dt><dd><ReqIds ids={reqsOf(g, i.id)} /></dd>
            </dl>
            {(i.assumption || i.status === 'stale') && <div className="row wrap"><NodeFlags n={i} /></div>}
          </div>
        </TraceTarget>
      ))}
    </div>
  );
}

// ---------- data dictionary ----------
function DataDictionary({ g }: { g: DesignGraph }) {
  const records = [...new Set(g.des.map((d) => d.data.record ?? 'Other'))];
  const [rec, setRec] = useState('all');
  const [pii, setPii] = useState(false);
  const rows = g.des.filter((d) => (rec === 'all' || (d.data.record ?? 'Other') === rec) && (!pii || d.data.pii));
  const columns: Column<N<DataElementData>>[] = [
    { key: 'record', header: 'Record', sort: (d) => d.data.record ?? '', render: (d) => <span className="small">{(d.data.record ?? '').replace(/^.*\((\w+)\)$/, '$1') || '—'}</span>, tight: true },
    { key: 'name', header: 'Field', sort: (d) => d.data.name, render: (d) => (
      <div className="cell-stack">
        <span style={{ fontWeight: 500 }}>{d.data.name}</span>
        {d.data.rule && <span className="xsmall muted">{d.data.rule}</span>}
        {(d.assumption || d.status === 'stale') && <span className="row wrap" style={{ gap: 4 }}><NodeFlags n={d} compact /></span>}
      </div>
    ) },
    { key: 'pos', header: 'Positions', num: true, sort: (d) => d.data.position?.start ?? 0, render: (d) => (d.data.position ? <span className="num">{d.data.position.start}–{d.data.position.end}</span> : '—'), tight: true },
    { key: 'len', header: 'Len', num: true, sort: (d) => d.data.length ?? 0, render: (d) => d.data.length ?? '—', tight: true },
    { key: 'type', header: 'Type', sort: (d) => d.data.dataType, render: (d) => <span className="small">{d.data.dataType}{d.data.format ? <span className="muted mono xsmall"> {d.data.format}</span> : null}</span>, tight: true },
    { key: 'req', header: 'Required', sort: (d) => (d.data.required ? 0 : 1), render: (d) => (d.data.required ? <span className="small">Required</span> : <span className="small muted">Optional</span>), tight: true },
    { key: 'vals', header: 'Allowed values', render: (d) => (d.data.allowedValues?.length ? <span className="mono xsmall">{d.data.allowedValues.join(' · ')}</span> : <span className="muted xsmall">any</span>) },
    { key: 'pii', header: 'PII', sort: (d) => (d.data.pii ? 0 : 1), render: (d) => (d.data.pii ? <span className="pii" title="Personal information: masked in logs and test data">PII</span> : null), tight: true },
    { key: 'act', header: <span className="sr-only">Actions</span>, label: 'Actions', tight: true, render: (d) => <span className="row-actions"><RemoveButton ids={d.id} /></span> },
  ];
  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="row wrap" style={{ gap: 12 }}>
        <label className="sr-only" htmlFor="dd-rec">Record</label>
        <select id="dd-rec" className="select" value={rec} onChange={(e) => setRec(e.target.value)}>
          <option value="all">All records ({g.des.length})</option>
          {records.map((r) => <option key={r} value={r}>{r} ({g.des.filter((d) => (d.data.record ?? 'Other') === r).length})</option>)}
        </select>
        <label className="row small" style={{ gap: 6 }}><input type="checkbox" className="rowcheck" checked={pii} onChange={(e) => setPii(e.target.checked)} /> Personal information only</label>
        <span className="spacer" />
        <span className="xsmall muted">{plural(g.des.filter((d) => d.data.pii).length, 'field')} hold personal information</span>
      </div>
      <Table rows={rows} columns={columns} rowKey={(d) => d.id} label="Data dictionary"
        groupBy={rec === 'all' ? (d) => ({ key: d.data.record ?? 'Other', label: <b>{d.data.record ?? 'Other'}</b> }) : undefined}
        rowTrace={(d) => ({ id: d.id, kind: 'data-element', title: d.data.name, assumption: d.assumption })}
        rowClass={(d) => (d.assumption || d.status === 'stale' ? 'amber-row' : undefined)}
        initialSort={{ key: 'pos', dir: 'asc' }} />
    </div>
  );
}

// ---------- source to target ----------
type ChangeFilter = 'all' | 'changed' | 'new' | 'unchanged' | 'dropped';
function Mappings({ g }: { g: DesignGraph }) {
  const [f, setF] = useState<ChangeFilter>('all');
  const n = (c: string) => g.maps.filter((m) => (m.data.changeFromCurrent ?? 'unchanged') === c).length;
  const rows = g.maps.filter((m) => f === 'all' || (m.data.changeFromCurrent ?? 'unchanged') === f);
  const sys = g.maps[0]?.data;
  const columns: Column<N<MappingData>>[] = [
    { key: 'id', header: 'ID', render: (m) => <span className="id">{m.id}</span>, sort: (m) => m.id, tight: true },
    { key: 'src', header: 'Source field', sort: (m) => m.data.sourceField, render: (m) => <span className={`mono small ${m.data.sourceField === '(none)' ? 'muted' : ''}`}>{m.data.sourceField === '(none)' ? 'not in source' : m.data.sourceField}</span>, tight: true },
    { key: 'arrow', header: '', label: 'maps to', render: () => <span aria-hidden="true" className="muted">→</span>, tight: true },
    { key: 'tgt', header: 'Target field', sort: (m) => m.data.targetField, render: (m) => <span className={`mono small ${m.data.targetField === '(none)' ? 'muted' : ''}`}>{m.data.targetField === '(none)' ? 'not carried' : m.data.targetField}</span>, tight: true },
    { key: 'tx', header: 'Transformation', render: (m) => (
      <div className="cell-stack">
        <span className="small">{m.data.transformation}</span>
        {(m.data.rule || m.data.defaultValue) && <span className="xsmall muted">{[m.data.rule, m.data.defaultValue ? `Default ${m.data.defaultValue}.` : ''].filter(Boolean).join(' ')}</span>}
        {(m.assumption || m.status === 'stale') && <span className="row wrap" style={{ gap: 4 }}><NodeFlags n={m} compact /></span>}
      </div>
    ) },
    { key: 'chg', header: 'Change', sort: (m) => m.data.changeFromCurrent ?? 'unchanged', render: (m) => <ChangeMark c={m.data.changeFromCurrent ?? 'unchanged'} />, tight: true },
    { key: 'act', header: <span className="sr-only">Actions</span>, label: 'Actions', tight: true, render: (m) => <span className="row-actions"><RemoveButton ids={m.id} /></span> },
  ];
  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="row wrap" style={{ gap: 12 }}>
        <Segmented label="Show mappings" value={f} onChange={setF} options={[
          { value: 'all', label: `All ${g.maps.length}` }, { value: 'changed', label: `Changed ${n('changed')}` }, { value: 'new', label: `New ${n('new')}` },
          { value: 'unchanged', label: `Unchanged ${n('unchanged')}` }, { value: 'dropped', label: `Dropped ${n('dropped')}` },
        ]} />
        <span className="spacer" />
        {sys && <span className="xsmall muted">{sys.sourceSystem} → {sys.targetSystem}</span>}
      </div>
      <Table rows={rows} columns={columns} rowKey={(m) => m.id} label="Source to target mappings"
        rowTrace={(m) => ({ id: m.id, kind: 'mapping', title: m.title, assumption: m.assumption })}
        rowClass={(m) => (m.assumption || m.status === 'stale' ? 'amber-row' : m.data.changeFromCurrent === 'dropped' ? 'row-dropped' : undefined)}
        empty={<Empty icon="search" title="No mapping of this kind" why="Choose All to see every mapping." />} />
    </div>
  );
}

// ---------- flows ----------
/** Mermaid flowchart text: one subgraph per lane (labelled with its type), NEW and CHANGED written into the label (shared/flowmermaid.ts). */
export function flowToMermaid(f: FlowData): string {
  return flowMermaid(f);
}

function Flows({ g, projectKey }: { g: DesignGraph; projectKey: string }) {
  const pins = usePinsOverview(projectKey);
  if (!g.flows.length) return <Empty icon="network" title="No flows yet" why="Flows are drawn for every process the requirements change. Re-run the stage to draw them." />;
  const download = (withPins: boolean) => {
    if (MOCK) { toast('The draw.io file is made by the server. This demo runs without one, so nothing was downloaded.', 'neutral'); return; }
    const a = document.createElement('a');
    const url = api.documents.exportUrl(projectKey, 'process-flows', 'drawio');
    a.href = withPins ? `${url}${url.includes('?') ? '&' : '?'}pins=1` : url;
    a.download = ''; document.body.appendChild(a); a.click(); a.remove();
  };
  return (
    <div className="stack" style={{ gap: 28 }}>
      <div className="row wrap flow-legend">
        <span className="xsmall muted">Read the labels:</span>
        <span className="flow-key new">[NEW] thick border</span>
        <span className="flow-key changed">[CHANGED] dashed border</span>
        <span className="flow-key">unchanged, thin border</span>
        <span className="xsmall muted">Rounded ends start and finish; diamonds are decisions; slanted boxes are errors.</span>
        <span className="spacer" />
        <span className="row" style={{ gap: 8 }}>
          <Button size="sm" icon="file" onClick={() => download(false)}>Download draw.io</Button>
          <Button size="sm" icon="file" onClick={() => download(true)}>Download draw.io with pins</Button>
        </span>
      </div>
      {g.flows.map((f) => (
        <FlowCard key={f.id} f={f} g={g} projectKey={projectKey}
          fp={pins.byFlow ? (pins.byFlow.get(f.id) ?? (f.data.state === 'future' ? emptyFlowPins(f.id, f.title) : undefined)) : undefined}
          pinsErr={pins.err} pinsLoaded={!!pins.byFlow} onRetry={pins.reload} onPins={pins.update} />
      ))}
    </div>
  );
}

function FlowCard({ f, g, projectKey, fp, pinsErr, pinsLoaded, onRetry, onPins }: {
  f: N<FlowData>; g: DesignGraph; projectKey: string; fp?: FlowPins; pinsErr?: string; pinsLoaded: boolean; onRetry: () => void; onPins: (fp: FlowPins) => void;
}) {
  const code = useMemo(() => flowToMermaid(f.data), [f.data]);
  const pst = usePinState();
  const pinOf = pinByStep(fp);
  // impact pins belong to future-state flows; a current-state flow the server has nothing for shows none
  const showPins = f.data.state === 'future' || !!fp;
  const byId = new Map(f.data.steps.map((s) => [s.id, s]));
  const lanes = [...new Map(f.data.steps.map((s) => [s.lane, s.laneType] as const)).entries()];
  const nNew = f.data.steps.filter((s) => s.change === 'new').length, nChg = f.data.steps.filter((s) => s.change === 'changed').length;
  return (
    <TraceTarget as="section" id={f.id} kind="flow" title={f.title} assumption={f.assumption} className={`flow-card ${f.assumption ? 'is-assumed' : ''}`} aria-labelledby={`fl-${f.id}`}>
      <div className="flow-head">
        <div>
          <div className="row" style={{ gap: 8 }}><span className="id">{f.id}</span><span className="xsmall muted">{f.data.state === 'future' ? 'Future state' : 'Current state'}</span><NodeFlags n={f} compact /></div>
          <h3 id={`fl-${f.id}`} style={{ margin: '4px 0' }}>{f.title}</h3>
          <p className="small muted" style={{ margin: 0 }}>{f.data.description}</p>
          {showPins && <div className="pin-head"><WholeFlowPin fp={fp} st={pst} /></div>}
        </div>
        <div className="flow-facts xsmall">
          <span>{plural(f.data.steps.length, 'step')}</span><span>{nNew} new</span><span>{nChg} changed</span>
          <span><ReqIds ids={reqsOf(g, f.id)} /></span>
          <RemoveButton ids={f.id} />
        </div>
      </div>
      <div className="lane-key">
        {lanes.map(([l, t]) => <span key={l} className={`lane-chip lane-${t}`}><b>{l}</b> <span className="muted">{t}</span></span>)}
      </div>
      {showPins ? (
        <PinStage fp={fp} st={pst} flowTitle={f.title}>
          {(onRendered) => <Mermaid code={code} label={`${f.title}: flow diagram. The same steps are listed in the table below, with their pin numbers.`} onRendered={onRendered} />}
        </PinStage>
      ) : <Mermaid code={code} label={`${f.title}: flow diagram. The same steps are listed in the table below.`} />}
      {showPins && <PinTrays fp={fp} st={pst} err={pinsLoaded ? undefined : pinsErr} onRetry={onRetry} />}
      {showPins && <PinPanel fp={fp} st={pst} steps={f.data.steps} projectKey={projectKey} flowId={f.id} onChanged={onPins} />}
      {f.data.state === 'future' && <FlowTalk projectKey={projectKey} flow={f} onAccepted={onRetry} />}
      <details className="flow-steps" open>
        <summary className="small">Steps as a table</summary>
        <table className="table flow-table">
          <caption className="sr-only">Steps of {f.title}</caption>
          <thead><tr><th scope="col">Step</th>{showPins && <th scope="col">Pin</th>}<th scope="col">Lane</th><th scope="col">What happens</th><th scope="col">Change</th><th scope="col">Then</th></tr></thead>
          <tbody>
            {f.data.steps.map((s, i) => (
              <tr key={s.id} className={s.kind === 'error' ? 'row-error' : undefined}>
                <td className="num">{i + 1}</td>
                {showPins && <td className="num">{pinOf.has(s.id) ? <span className={`pin-cell ${fp?.pins.find((p) => p.stepId === s.id)?.amber ? 'amber' : ''}`}>{pinOf.get(s.id)}</span> : <span className="sr-only">none</span>}</td>}
                <td><span className="small">{s.lane}</span> <span className="xsmall muted">{s.laneType}</span></td>
                <td><span className="small">{s.kind === 'decision' ? 'Decision: ' : s.kind === 'error' ? 'Error: ' : s.kind === 'start' ? 'Start: ' : s.kind === 'end' ? 'End: ' : ''}{s.label}</span></td>
                <td><ChangeMark c={s.change} /></td>
                <td className="small">{s.next.length ? s.next.map((n) => `${n.label ? `${n.label}: ` : ''}step ${f.data.steps.indexOf(byId.get(n.to)!) + 1}`).join('; ') : <span className="muted">ends</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </TraceTarget>
  );
}

// ---------- risks ----------
const LEVEL = { low: 1, medium: 2, high: 3 };
function Risks({ g }: { g: DesignGraph }) {
  if (!g.risks.length) return <Empty icon="shield" title="No risks recorded" why="No design risk, assumption, issue or dependency was found. Add one if you know of it." />;
  const sorted = [...g.risks].sort((a, b) => LEVEL[b.data.probability] * LEVEL[b.data.impact] - LEVEL[a.data.probability] * LEVEL[a.data.impact]);
  return (
    <div className="risk-grid">
      {sorted.map((r) => {
        const score = LEVEL[r.data.probability] * LEVEL[r.data.impact];
        return (
          <TraceTarget as="article" key={r.id} id={r.id} kind="risk" title={r.title} assumption={r.assumption} className={`card risk-card ${r.assumption ? 'amber-edge' : score >= 6 ? 'red-edge' : ''}`}>
            <div className="card-head"><span className="id">{r.id}</span><h3>{r.title}</h3><span className="xsmall muted">{cap1(r.data.raidType)}</span><RemoveButton ids={r.id} /></div>
            <div className="card-body stack" style={{ gap: 10 }}>
              <p className="small" style={{ margin: 0 }}>{r.data.description}</p>
              <div className="risk-pi">
                <span><span className="xsmall muted">Probability</span> <b className={`lvl lvl-${r.data.probability}`}>{r.data.probability}</b></span>
                <span><span className="xsmall muted">Impact</span> <b className={`lvl lvl-${r.data.impact}`}>{r.data.impact}</b></span>
                <span><span className="xsmall muted">Owner</span> {r.data.owner}</span>
              </div>
              <p className="small" style={{ margin: 0 }}><span className="muted">Mitigation: </span>{r.data.mitigation}</p>
              <div className="row wrap"><ReqIds ids={reqsOf(g, r.id)} /><NodeFlags n={r} compact /></div>
            </div>
          </TraceTarget>
        );
      })}
    </div>
  );
}

// ---------- glossary ----------
function Glossary({ g }: { g: DesignGraph }) {
  if (!g.terms.length) return <Empty icon="doc" title="No glossary terms" why="No term in the source needed a definition." />;
  const sorted = [...g.terms].sort((a, b) => a.title.localeCompare(b.title));
  return (
    <dl className="glossary">
      {sorted.map((t) => (
        <TraceTarget key={t.id} id={t.id} kind="term" title={t.title} assumption={t.assumption} className={`gl-row ${t.assumption ? 'is-assumed' : ''}`}>
          <dt>{t.title}{t.data.aliases?.length ? <span className="xsmall muted"> also {t.data.aliases.join(', ')}</span> : null}</dt>
          <dd>
            <span className="small">{t.data.definition}</span>
            <span className="row wrap" style={{ gap: 6, marginTop: 4 }}><ReqIds ids={reqsOf(g, t.id)} /><NodeFlags n={t} compact /><RemoveButton ids={t.id} /></span>
          </dd>
        </TraceTarget>
      ))}
    </dl>
  );
}

