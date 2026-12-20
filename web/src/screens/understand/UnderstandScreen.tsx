// Stage 2, Understand: "Here is what I understood". The requirement set, before anything else is
// generated: grouped by capability or by source section, inline edit, split, merge, add from a source
// sentence, re-run with live progress, proposals beside human edits, and the approval gate.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { GraphNode, RequirementData, RequirementType, Moscow, CapabilityData, Citation } from '@shared/types.ts';
import { api, messageOf } from '../../api/client.ts';
import type { Proposal } from '../../api/contract.ts';
import { useProject } from '../../store/project.ts';
import { can, useRole, whyNot } from '../../store/session.ts';
import { toast, useUi } from '../../store/ui.ts';
import { useTrace } from '../../store/trace.ts';
import { Button, Callout, Field, PageHead, Segmented, Stat, Tag, plural } from '../../components/primitives.tsx';
import { Table, type Column } from '../../components/Table.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { Diff } from '../../components/Diff.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import { RunStage } from '../../components/RunPanel.tsx';
import { GateFooter } from '../../shell/Gate.tsx';
import { useScreenAction } from '../../shell/keyboard.ts';
import { sentenceLabel } from '../../lib/stages.ts';
import { RemoveButton } from '../../components/RemoveDialog.tsx';
import { requestRemove, useOnGraphChange } from '../../store/removal.ts';

type Req = GraphNode<RequirementData>;
export const REQ_TYPES: RequirementType[] = ['functional', 'non-functional', 'business-rule', 'data-element', 'interface', 'error-handling', 'assumption', 'constraint'];
export const MOSCOW: { v: Moscow; label: string }[] = [{ v: 'must', label: 'Must' }, { v: 'should', label: 'Should' }, { v: 'could', label: 'Could' }, { v: 'wont', label: "Won't" }];
const PRI_ORDER: Record<Moscow, number> = { must: 0, should: 1, could: 2, wont: 3 };
const CONF_ORDER = { high: 0, medium: 1, low: 2 };
const typeLabel = (t: string) => t.replace('-', ' ');

export default function UnderstandScreen() {
  const { key = '' } = useParams();
  const nav = useNavigate();
  const role = useRole();
  const sentences = useProject((s) => s.sentences);
  const [reqs, setReqs] = useState<Req[]>();
  const [caps, setCaps] = useState<GraphNode<CapabilityData>[]>([]);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [err, setErr] = useState<string>();
  const [group, setGroup] = useState<'capability' | 'section'>('capability');
  const [filter, setFilter] = useState('');
  const [editing, setEditing] = useState<string>();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [splitting, setSplitting] = useState<Req>();
  const [merging, setMerging] = useState(false);
  const [adding, setAdding] = useState<{ text: string; cite?: string }>();
  const editReason = can.edit(role) ? undefined : whyNot.edit(role);

  const load = useCallback(async () => {
    try {
      setErr(undefined);
      const [r, c, p] = await Promise.all([
        api.graph.nodes<RequirementData>(key, { kind: 'requirement' }), api.graph.nodes<CapabilityData>(key, { kind: 'capability' }), api.graph.proposals(key).catch(() => []),
      ]);
      setReqs(r); setCaps(c); setProposals(p.filter((x) => x.stage === 'understand'));
    } catch (e) { setErr(messageOf(e)); }
  }, [key]);
  useEffect(() => { void load(); }, [load]);
  // a removal, restore or Undo from anywhere (this screen, the trace panel, Governance)
  useOnGraphChange(() => { void load(); });

  // "Make this a requirement" from a sentence picked in the source panel
  const picked = useUi((s) => s.pickedSentence);
  const fromSource = useCallback(() => { const p = useUi.getState().pickedSentence; if (p) setAdding({ text: p.text, cite: p.id }); }, []);
  useScreenAction('source.sentence', 'Make this a requirement', fromSource, { disabledReason: editReason, enabled: !!picked });
  useScreenAction('add-req', 'Add a requirement', useCallback(() => setAdding({ text: '' }), []), { disabledReason: editReason });

  const sectionOf = useMemo(() => { const m = new Map(sentences.map((s) => [s.id, s.sectionPath[0] ?? 'Other'])); return (r: Req) => (r.citations[0] ? m.get(r.citations[0].sentenceId) ?? 'Other document' : 'Not in the source'); }, [sentences]);
  const capTitle = useMemo(() => new Map(caps.map((c) => [c.data.number, c.title])), [caps]);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return (reqs ?? []).filter((r) => !q || r.id.toLowerCase().includes(q) || r.data.statement.toLowerCase().includes(q) || r.data.type.includes(q));
  }, [reqs, filter]);

  const save = async (r: Req, patch: Partial<RequirementData>) => {
    try {
      const n = await api.graph.update<RequirementData>(key, r.id, { data: patch, title: patch.statement ?? r.title });
      setReqs((list) => list?.map((x) => (x.id === r.id ? n : x))); setEditing(undefined);
      useTrace.getState().invalidate();
      toast(`${r.id} saved and marked as edited by a person.`, 'neutral');
    } catch (e) { toast(messageOf(e), 'red'); }
  };
  const create = async (statement: string, data: Partial<RequirementData>, citations: Citation[]) => {
    return api.graph.create<RequirementData>(key, {
      kind: 'requirement', title: statement, stage: 'understand', citations, assumption: citations.length === 0,
      data: { statement, type: data.type ?? 'functional', priority: data.priority ?? 'should', capabilityRef: data.capabilityRef },
    });
  };
  const doSplit = async (r: Req, parts: string[]) => {
    try {
      const made = [];
      for (const p of parts.filter((x) => x.trim())) made.push(await create(p.trim(), r.data, r.citations));
      await api.graph.retire(key, r.id);
      toast(`${r.id} was split into ${made.map((m) => m.id).join(' and ')}. ${r.id} is removed and kept in its history.`, 'neutral');
      setSplitting(undefined); await load(); void useProject.getState().refreshStages();
    } catch (e) { toast(messageOf(e), 'red'); }
  };
  const doMerge = async (statement: string) => {
    const list = (reqs ?? []).filter((r) => selected.has(r.id));
    try {
      const cites = [...new Map(list.flatMap((r) => r.citations).map((c) => [c.sentenceId, c])).values()];
      const first = list[0];
      const n = await create(statement, { ...first.data, priority: list.map((r) => r.data.priority).sort((a, b) => PRI_ORDER[a] - PRI_ORDER[b])[0] }, cites);
      for (const r of list) await api.graph.retire(key, r.id);
      toast(`${list.map((r) => r.id).join(', ')} were merged into ${n.id}.`, 'neutral');
      setMerging(false); setSelected(new Set()); await load(); void useProject.getState().refreshStages();
    } catch (e) { toast(messageOf(e), 'red'); }
  };
  const doAdd = async (statement: string, type: RequirementType, priority: Moscow, capabilityRef: string | undefined, cite?: string) => {
    try {
      const n = await create(statement, { type, priority, capabilityRef }, cite ? [{ sentenceId: cite }] : []);
      toast(`${n.id} added${cite ? `, citing ${sentenceLabel(cite)}` : ' as an assumption, because it cites no sentence'}.`, cite ? 'neutral' : 'amber');
      setAdding(undefined); useUi.getState().set({ pickedSentence: undefined }); await load(); void useProject.getState().refreshStages();
      void useTrace.getState().select(n.id, { kind: 'requirement', title: n.title, assumption: n.assumption });
    } catch (e) { toast(messageOf(e), 'red'); }
  };
  const resolveProposal = async (p: Proposal, accept: boolean) => {
    try {
      if (accept) await api.graph.acceptProposal(key, p.id); else await api.graph.dismissProposal(key, p.id);
      toast(accept ? `${p.nodeId} now uses the regenerated wording.` : `Your wording of ${p.nodeId} was kept.`, 'neutral'); await load();
    } catch (e) { toast(messageOf(e), 'red'); }
  };

  const toggleSel = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const columns: Column<Req>[] = [
    { key: 'sel', header: <span className="sr-only">Select</span>, label: 'Select', tight: true, render: (r) => <input type="checkbox" className="rowcheck" aria-label={`Select ${r.id}`} checked={selected.has(r.id)} onChange={() => toggleSel(r.id)} disabled={!!editReason} /> },
    { key: 'id', header: 'ID', tight: true, sort: (r) => r.id, render: (r) => <span className="id">{r.id}</span> },
    { key: 'statement', header: 'Requirement', sort: (r) => r.data.statement, render: (r) => editing === r.id
      ? <InlineEdit r={r} onCancel={() => setEditing(undefined)} onSave={(p) => save(r, p)} />
      : (
        <div className="req-cell">
          <p>{r.data.statement}</p>
          <div className="row wrap" style={{ gap: 6 }}>
            {r.assumption && <Tag tone="amber" title="No sentence in the source supports this">Assumption: not stated in the source</Tag>}
            {r.humanEdited && <Tag title={`Edited by a person (revision ${r.rev})`}>edited</Tag>}
            {r.origin === 'heuristic' && <Tag title="Drafted by built-in rules, not a model">rule draft</Tag>}
            {r.data.sourceRef && <span className="id">{r.data.sourceRef}</span>}
          </div>
        </div>
      ) },
    { key: 'type', header: 'Type', sort: (r) => r.data.type, render: (r) => <span className="small nowrap">{typeLabel(r.data.type)}</span> },
    { key: 'priority', header: 'Priority', sort: (r) => PRI_ORDER[r.data.priority], render: (r) => <span className={`pri pri-${r.data.priority}`}>{MOSCOW.find((m) => m.v === r.data.priority)?.label}</span> },
    { key: 'confidence', header: 'Confidence', sort: (r) => CONF_ORDER[r.confidence], render: (r) => <span className={`conf conf-${r.confidence}`}><span className="bars" aria-hidden="true"><i /><i /><i /></span>{r.confidence}</span> },
    { key: 'cites', header: 'Cites', num: true, sort: (r) => r.citations.length, render: (r) => r.citations.length ? <span title={r.citations.map((c) => sentenceLabel(c.sentenceId)).join(', ')}>{r.citations.length}</span> : <span className="muted">0</span> },
    { key: 'act', header: <span className="sr-only">Actions</span>, label: 'Actions', tight: true, render: (r) => editing === r.id ? null : (
      <div className="row row-actions" style={{ gap: 2 }}>
        <Button size="sm" variant="ghost" iconOnly icon="edit" aria-label={`Edit ${r.id} (E)`} onClick={() => setEditing(r.id)} disabledReason={editReason} />
        <Button size="sm" variant="ghost" iconOnly icon="split" aria-label={`Split ${r.id} into two requirements`} onClick={() => setSplitting(r)} disabledReason={editReason} />
        <Button size="sm" variant="ghost" onClick={() => nav(`/p/${key}/backlog/split/${r.id}`)} title={`See the stories behind ${r.id} on the backlog`}>See the work</Button>
        <RemoveButton ids={r.id} onDone={(gone) => setSelected((s) => { const n = new Set(s); for (const g of gone) n.delete(g); return n; })} />
      </div>
    ) },
  ];

  if (err) return <ErrorState title="The requirements could not be loaded" message={err} onRetry={load} />;
  const all = reqs ?? [];
  const assumptions = all.filter((r) => r.assumption).length;
  const low = all.filter((r) => r.confidence === 'low').length;
  const edited = all.filter((r) => r.humanEdited).length;

  return (
    <>
      <PageHead eyebrow="Stage 2 · Understand" title="Here is what I understood"
        lede="Each requirement is one obligation, cited to the sentences that state it. Check them before design, backlog and tests are generated from them. Click a row, or press Enter, to see where it came from."
        actions={<RunStage stage="understand" noun="requirements" onDone={load} />} />

      {!reqs && <Loading label="Loading requirements" />}
      {reqs && reqs.length === 0 && (
        <Empty icon="doc" title="No requirements yet" why="Draft them from the primary document. Each one will cite the sentences it comes from; anything the source does not state is marked as an assumption for a person to confirm." />
      )}
      {reqs && reqs.length > 0 && (
        <>
          <div className="stats" style={{ marginBottom: 20 }}>
            <Stat value={all.length} label="requirements" />
            <Stat value={assumptions} label="assumptions to confirm" tone={assumptions ? 'amber' : undefined} />
            <Stat value={low} label="low confidence" />
            <Stat value={edited} label="edited by a person" />
            <Stat value={caps.length} label="capabilities" />
          </div>

          {proposals.map((p) => (
            <div key={p.id} className="card proposal" style={{ marginBottom: 20 }}>
              <div className="card-head"><h3>A regenerated wording waits beside your edit of {p.nodeId}</h3><span className="muted small">Your edit was kept. Choose which wording to use.</span></div>
              <div className="card-body stack">
                <Diff mode="side" before={(p.current?.data as RequirementData | undefined)?.statement ?? ''} after={(p.proposed.data as RequirementData).statement} beforeLabel="Your wording (kept)" afterLabel="Regenerated" />
                <div className="row"><span className="spacer" /><Button onClick={() => resolveProposal(p, false)} disabledReason={editReason}>Keep mine</Button><Button variant="primary" onClick={() => resolveProposal(p, true)} disabledReason={editReason}>Use regenerated</Button></div>
              </div>
            </div>
          ))}

          <div className="toolbar">
            <Segmented label="Group requirements by" value={group} onChange={setGroup} options={[{ value: 'capability', label: 'By capability' }, { value: 'section', label: 'By source section' }]} />
            <input className="input sm" style={{ maxWidth: 260 }} type="search" placeholder="Filter by id, word or type" aria-label="Filter requirements" value={filter} onChange={(e) => setFilter(e.target.value)} />
            <span className="spacer" />
            {selected.size > 0 && <span className="small muted">{selected.size} selected</span>}
            {!editReason && <Button icon="trash" onClick={() => requestRemove([...selected], () => setSelected(new Set()))} disabled={selected.size < 1} title={selected.size < 1 ? 'Select one or more rows to remove them' : undefined}>Remove{selected.size > 1 ? ` ${selected.size}` : ''}</Button>}
            <Button icon="merge" onClick={() => setMerging(true)} disabled={selected.size < 2} disabledReason={editReason} title={selected.size < 2 ? 'Select two or more rows to merge them' : undefined}>Merge</Button>
            <Button icon="plus" onClick={() => setAdding({ text: '' })} disabledReason={editReason}>Add</Button>
          </div>
          {picked && !editReason && <p className="small muted hint-line">Picked {sentenceLabel(picked.id)} in the source panel. Use “Make this a requirement” there to add it with its citation.</p>}

          <Table<Req> label="Requirements" rows={shown} columns={columns} rowKey={(r) => r.id}
            rowTrace={(r) => ({ id: r.id, kind: 'requirement', title: r.data.statement, assumption: r.assumption })}
            rowClass={(r) => (r.assumption ? 'amber-row' : undefined)}
            onEdit={editReason ? undefined : (r) => setEditing(r.id)}
            initialSort={{ key: 'id', dir: 'asc' }}
            groupBy={group === 'capability'
              ? (r) => ({ key: r.data.capabilityRef ?? '~', label: <>{r.data.capabilityRef ? `CAP-${r.data.capabilityRef}` : 'No capability'}<b>{capTitle.get(r.data.capabilityRef ?? '') ?? ''}</b>{r.data.capabilityRef && !capTitle.has(r.data.capabilityRef) && <span className="parent-removed"> capability removed</span>}</> })
              : (r) => { const s = sectionOf(r); return { key: s === 'Not in the source' ? '~' : s.padStart(30, '0'), label: <b style={{ marginLeft: 0 }}>{s}</b> }; }}
            empty={filter ? `No requirement matches “${filter}”.` : 'No requirements.'} />
        </>
      )}

      <SplitDialog req={splitting} onClose={() => setSplitting(undefined)} onSplit={doSplit} />
      <MergeDialog open={merging} reqs={(reqs ?? []).filter((r) => selected.has(r.id))} onClose={() => setMerging(false)} onMerge={doMerge} />
      <AddDialog state={adding} caps={caps} onClose={() => setAdding(undefined)} onAdd={doAdd} />

      <GateFooter stage="understand" approveLabel="Approve requirements"
        what={`Approve ${plural(all.length, 'requirement')} as the basis for design, backlog and tests`}
        summary={`${plural(all.length, 'requirement')} · ${plural(assumptions, 'assumption')} · ${low} low confidence · ${edited} edited by a person`} />
    </>
  );
}

function InlineEdit({ r, onSave, onCancel }: { r: Req; onSave: (p: Partial<RequirementData>) => void; onCancel: () => void }) {
  const [statement, setStatement] = useState(r.data.statement);
  const [type, setType] = useState(r.data.type);
  const [priority, setPriority] = useState(r.data.priority);
  return (
    <div className="inline-edit" data-no-trace onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel(); } if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) onSave({ statement, type, priority }); }}>
      <label className="sr-only" htmlFor={`st-${r.id}`}>Statement of {r.id}</label>
      <textarea id={`st-${r.id}`} className="textarea" value={statement} onChange={(e) => setStatement(e.target.value)} autoFocus rows={3} />
      <div className="row wrap">
        <label className="small">Type <select className="select sm" style={{ width: 'auto' }} value={type} onChange={(e) => setType(e.target.value as RequirementType)}>{REQ_TYPES.map((t) => <option key={t} value={t}>{typeLabel(t)}</option>)}</select></label>
        <label className="small">Priority <select className="select sm" style={{ width: 'auto' }} value={priority} onChange={(e) => setPriority(e.target.value as Moscow)}>{MOSCOW.map((m) => <option key={m.v} value={m.v}>{m.label}</option>)}</select></label>
        <span className="spacer" />
        <Button size="sm" onClick={onCancel}>Cancel</Button>
        <Button size="sm" variant="primary" onClick={() => onSave({ statement: statement.trim(), type, priority })} disabled={!statement.trim()} kbd="Ctrl ↵">Save</Button>
      </div>
      <span className="xsmall muted">Saving marks {r.id} as edited by a person. A later re-run will not overwrite it; it shows its proposal beside your wording instead.</span>
    </div>
  );
}

function SplitDialog({ req, onClose, onSplit }: { req?: Req; onClose: () => void; onSplit: (r: Req, parts: string[]) => void }) {
  const [parts, setParts] = useState<string[]>(['', '']);
  useEffect(() => {
    if (!req) return;
    const s = req.data.statement; const cut = s.match(/^(.+?)(?:;|, and | and )(.+)$/);
    setParts(cut ? [cut[1].trim().replace(/[,;]$/, '') + '.', cut[2].trim().charAt(0).toUpperCase() + cut[2].trim().slice(1)] : [s, '']);
  }, [req]);
  if (!req) return null;
  const ok = parts.filter((p) => p.trim()).length >= 2;
  return (
    <Dialog open onClose={onClose} title={`Split ${req.id}`} description="Each part becomes its own requirement with the same citations, type and priority. The original is removed and kept in its history, so it can be restored."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={() => onSplit(req, parts)} disabled={!ok}>Split into {parts.filter((p) => p.trim()).length}</Button></>}>
      <p className="small muted">Original: {req.data.statement}</p>
      {parts.map((p, i) => (
        <Field key={i} label={`Part ${i + 1}`} htmlFor={`part-${i}`}><textarea id={`part-${i}`} className="textarea" rows={2} value={p} onChange={(e) => setParts(parts.map((x, j) => (j === i ? e.target.value : x)))} /></Field>
      ))}
      <Button size="sm" variant="ghost" icon="plus" onClick={() => setParts([...parts, ''])}>Add a part</Button>
    </Dialog>
  );
}

function MergeDialog({ open, reqs, onClose, onMerge }: { open: boolean; reqs: Req[]; onClose: () => void; onMerge: (s: string) => void }) {
  const [text, setText] = useState('');
  useEffect(() => { if (open) setText(reqs.map((r) => r.data.statement.replace(/\.$/, '')).join('; ') + '.'); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const cites = new Set(reqs.flatMap((r) => r.citations.map((c) => c.sentenceId)));
  return (
    <Dialog open={open} onClose={onClose} title={`Merge ${reqs.length} requirements`} description={`The merged requirement keeps all ${cites.size} citations and the highest priority. ${reqs.map((r) => r.id).join(', ')} are removed and kept in their history, so they can be restored.`}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={() => onMerge(text.trim())} disabled={!text.trim()}>Merge</Button></>}>
      <ul className="list-plain stack" style={{ gap: 6 }}>{reqs.map((r) => <li key={r.id} className="small"><span className="id">{r.id}</span> {r.data.statement}</li>)}</ul>
      <Field label="Merged statement" htmlFor="merged"><textarea id="merged" className="textarea" rows={3} value={text} onChange={(e) => setText(e.target.value)} /></Field>
    </Dialog>
  );
}

function AddDialog({ state, caps, onClose, onAdd }: { state?: { text: string; cite?: string }; caps: GraphNode<CapabilityData>[]; onClose: () => void; onAdd: (s: string, t: RequirementType, p: Moscow, cap: string | undefined, cite?: string) => void }) {
  const [text, setText] = useState(''); const [type, setType] = useState<RequirementType>('functional'); const [pri, setPri] = useState<Moscow>('should'); const [cap, setCap] = useState('');
  useEffect(() => { if (state) { setText(state.text); setType('functional'); setPri('should'); setCap(''); } }, [state]);
  if (!state) return null;
  return (
    <Dialog open onClose={onClose} title={state.cite ? `Make ${sentenceLabel(state.cite)} a requirement` : 'Add a requirement'}
      description={state.cite ? 'Rewrite the sentence as one obligation. It will cite this sentence.' : 'This requirement cites no sentence, so it is stored as an assumption until someone confirms it.'}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={() => onAdd(text.trim(), type, pri, cap || undefined, state.cite)} disabled={!text.trim()}>Add requirement</Button></>}>
      {!state.cite && <Callout tone="amber">To cite the source instead, close this, pick a sentence in the source panel and choose “Make this a requirement”.</Callout>}
      <Field label="Statement" htmlFor="add-st"><textarea id="add-st" className="textarea" rows={3} value={text} onChange={(e) => setText(e.target.value)} autoFocus /></Field>
      <div className="row wrap" style={{ gap: 16 }}>
        <Field label="Type" htmlFor="add-type"><select id="add-type" className="select" value={type} onChange={(e) => setType(e.target.value as RequirementType)}>{REQ_TYPES.map((t) => <option key={t} value={t}>{typeLabel(t)}</option>)}</select></Field>
        <Field label="Priority" htmlFor="add-pri"><select id="add-pri" className="select" value={pri} onChange={(e) => setPri(e.target.value as Moscow)}>{MOSCOW.map((m) => <option key={m.v} value={m.v}>{m.label}</option>)}</select></Field>
        <Field label="Capability" htmlFor="add-cap"><select id="add-cap" className="select" value={cap} onChange={(e) => setCap(e.target.value)}><option value="">None yet</option>{caps.map((c) => <option key={c.id} value={c.data.number}>{c.data.number}. {c.title}</option>)}</select></Field>
      </div>
    </Dialog>
  );
}
