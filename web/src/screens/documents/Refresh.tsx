// Documents > Refresh documents (#/p/KEY/documents/refresh). Three parts:
//   1. What will change: every document against its last saved version, with the reasons; the re-draft step for the
//      Technical Specification comes first when a section is out of date; new inputs waiting on the Quality gate.
//   2. Create new versions: one button and an optional note. It saves a new version of each changed document.
//   3. Changes by document: the latest refresh and earlier ones, each document "v3 → v4" with its changes, filters,
//      "Expand all" and the change report download.
// Wording and filters live in refresh-logic.ts; the calls in refresh-api.ts.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { DeltaKind, DocDelta, DocImpact, RedraftStep, RefreshBatch, RefreshBatchSummary, RefreshPlan, Cause } from '@shared/refresh.ts';
import type { ExportFormat } from '@shared/types.ts';
import { ApiError, messageOf } from '../../api/client.ts';
import { useProject } from '../../store/project.ts';
import { can, useRole, whyNot } from '../../store/session.ts';
import { toast } from '../../store/ui.ts';
import { useTrace } from '../../store/trace.ts';
import { Button, Callout, PageHead, Pill, Tag } from '../../components/primitives.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Diff } from '../../components/Diff.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import { RunStage } from '../../components/RunPanel.tsx';
import { ExportMenu, download } from './DocumentsScreen.tsx';
import { refreshApi } from './refresh-api.ts';
import {
  CAUSE_TONE, KIND_LABEL, KIND_TONE, batchHeadline, causeLabel, causeTarget, countsText, filterDocs, kindCounts, leadStep, plural,
  readableNote, sectionLine, sortImpacts, STATUS_LABEL, toSave, totals, versionStep, type DeltaFilter,
} from './refresh-logic.ts';
import '../../styles/refresh.css';

const REPORT_FORMATS: ExportFormat[] = ['docx', 'pdf', 'md'];

export default function Refresh({ projectKey }: { projectKey: string }) {
  const nav = useNavigate();
  const role = useRole();
  const [plan, setPlan] = useState<RefreshPlan>();
  const [batches, setBatches] = useState<RefreshBatchSummary[]>();
  const [err, setErr] = useState<string>();
  const [batchId, setBatchId] = useState<string>();

  const load = useCallback(async () => {
    setErr(undefined);
    try {
      const [p, b] = await Promise.all([refreshApi.plan(projectKey), refreshApi.batches(projectKey)]);
      setPlan(p); setBatches(b);
      setBatchId((cur) => (cur && b.some((x) => x.id === cur) ? cur : b[0]?.id));
    } catch (e) { setErr(messageOf(e)); }
  }, [projectKey]);
  useEffect(() => { void load(); }, [load]);

  const head = (
    <PageHead eyebrow="Documents" title="Refresh documents"
      lede="Compare every document with its last saved version, see why it changed, and save new versions in one step. Text people edited in a document is kept."
      actions={<Button icon="arrowLeft" onClick={() => nav(`/p/${projectKey}/documents`)}>Back to the documents</Button>} />
  );
  if (err) return <div className="refresh">{head}<ErrorState title="The refresh could not be worked out" message={err} onRetry={load} /></div>;
  if (!plan || !batches) return <div className="refresh">{head}<Loading lines={8} label="Comparing every document with its saved version" /></div>;

  const created = (b: RefreshBatch) => {
    toast(`Saved ${plural(b.docs, 'new version')}.`, 'green');
    setBatchId(b.id);
    void load();
    requestAnimationFrame(() => document.getElementById('refresh-deltas')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };
  return (
    <div className="refresh">
      {head}
      <WhatWillChange projectKey={projectKey} plan={plan} onPlan={setPlan} onReload={load} canEdit={can.edit(role)} editReason={can.edit(role) ? undefined : whyNot.edit(role)} />
      <CreateVersions projectKey={projectKey} plan={plan} onCreated={created} canEdit={can.edit(role)} editReason={can.edit(role) ? undefined : whyNot.edit(role)} />
      <Deltas projectKey={projectKey} batches={batches} batchId={batchId} onPick={setBatchId} />
    </div>
  );
}

// ---------- cause chips ----------
function CauseChips({ projectKey, causes, max = 6 }: { projectKey: string; causes: Cause[]; max?: number }) {
  const [all, setAll] = useState(false);
  if (!causes.length) return null;
  const shown = all ? causes : causes.slice(0, max);
  return (
    <ul className="rf-causes" aria-label="Why it changed">
      {shown.map((c, i) => {
        const t = causeTarget(projectKey, c);
        const label = causeLabel(c);
        const title = `${c.text}${c.by ? ` (${c.by})` : ''}`;
        const chip = <span className={`rf-chip ${CAUSE_TONE[c.kind] ?? ''}`}><b>{label}</b><span>{c.text.replace(new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*`), '')}</span></span>;
        return (
          <li key={`${c.kind}-${c.id}-${i}`}>
            {t.kind === 'trace' ? <button type="button" className="rf-chip-btn" title={`${title}. Open its trace.`} onClick={() => void useTrace.getState().select(t.id, {}, { open: true })}>{chip}</button>
              : t.kind === 'href' ? <a className="rf-chip-btn" href={t.href} title={title}>{chip}</a>
                : <span title={title}>{chip}</span>}
          </li>
        );
      })}
      {causes.length > max && <li><button type="button" className="linklike xsmall" onClick={() => setAll((v) => !v)}>{all ? 'Show fewer' : `Show ${causes.length - max} more`}</button></li>}
    </ul>
  );
}

// ---------- 1. what will change ----------
function WhatWillChange({ projectKey, plan, onPlan, onReload, canEdit, editReason }: { projectKey: string; plan: RefreshPlan; onPlan: (p: RefreshPlan) => void; onReload: () => void; canEdit: boolean; editReason?: string }) {
  const [showSame, setShowSame] = useState(false);
  const lead = leadStep(plan);
  const docs = useMemo(() => sortImpacts(plan.docs), [plan.docs]);
  const moving = docs.filter((d) => d.status !== 'unchanged' || d.redraft);
  const same = docs.filter((d) => d.status === 'unchanged' && !d.redraft);
  return (
    <section className="section rf-part" aria-labelledby="rf-what">
      <div className="section-head"><h2 id="rf-what"><span className="rf-step">1</span> What will change</h2><span className="muted small">Checked {new Date(plan.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</span></div>
      <p className="rf-summary">{plan.summary}</p>

      {plan.newInputs.length > 0 && (
        <Callout tone="amber" icon="upload">
          <b>New input is waiting for the Quality gate.</b> The documents cannot show it until the Quality gate has read it.
          <ul className="rf-inputs">{plan.newInputs.map((c) => <li key={c.id}>{c.text}{c.by ? <span className="muted"> Uploaded by {c.by}.</span> : null}</li>)}</ul>
          <a href={`#/p/${projectKey}/quality`}>Go to the Quality gate</a>
        </Callout>
      )}

      {plan.redraft.map((r) => <RedraftCard key={r.stage} projectKey={projectKey} step={r} lead={lead} onPlan={onPlan} onReload={onReload} canEdit={canEdit} editReason={editReason} />)}

      {lead === 'up-to-date' && !plan.redraft.length && (
        <Callout tone="green">Every document matches its last saved version. Nothing needs a new version.</Callout>
      )}

      {moving.length > 0 && (
        <ul className="rf-docs" aria-label="Documents that will get a new version">
          {moving.map((d) => <ImpactRow key={d.type} projectKey={projectKey} d={d} />)}
        </ul>
      )}
      {same.length > 0 && (
        <div className="rf-same">
          <button type="button" className="linklike small" aria-expanded={showSame} onClick={() => setShowSame((v) => !v)}>
            <Icon name={showSame ? 'chevronDown' : 'chevronRight'} size={12} /> {plural(same.length, 'document')} up to date
          </button>
          {showSame && <ul className="rf-same-list">{same.map((d) => <li key={d.type}><a href={`#/p/${projectKey}/documents/${d.type}`}>{d.title}</a> <span className="muted xsmall">v{d.lastVersion}</span></li>)}</ul>}
        </div>
      )}
    </section>
  );
}

function ImpactRow({ projectKey, d }: { projectKey: string; d: DocImpact }) {
  const tone = d.status === 'changed' ? 'amber' : d.status === 'new' ? 'teal' : 'quiet';
  return (
    <li className={`rf-doc ${d.status}`}>
      <div className="rf-doc-head">
        <a className="rf-doc-title" href={`#/p/${projectKey}/documents/${d.type}`}>{d.title}</a>
        <Pill tone={tone}>{STATUS_LABEL[d.status]}</Pill>
        <span className="muted small num">{d.status === 'new' ? 'Will be v1' : d.status === 'changed' ? `v${d.lastVersion} → v${d.lastVersion + 1}` : `v${d.lastVersion}`}</span>
        <span className="spacer" />
        {d.status === 'changed' && <DeltaCounts c={d.counts} />}
      </div>
      {d.redraft && <p className="rf-doc-redraft small"><Icon name="alert" size={14} /> {d.redraft.text}</p>}
      <CauseChips projectKey={projectKey} causes={d.causes} />
    </li>
  );
}

function DeltaCounts({ c }: { c: { added: number; removed: number; changed: number } }) {
  if (!c.added && !c.removed && !c.changed) return <span className="muted xsmall">{countsText(c)}</span>;
  return (
    <span className="rf-counts" aria-label={countsText(c)}>
      {c.changed > 0 && <Tag tone="amber">{c.changed} changed</Tag>}
      {c.added > 0 && <Tag tone="green">{c.added} added</Tag>}
      {c.removed > 0 && <Tag tone="red">{c.removed} removed</Tag>}
    </span>
  );
}

function RedraftCard({ projectKey, step, lead, onPlan, onReload, canEdit, editReason }: { projectKey: string; step: RedraftStep; lead: ReturnType<typeof leadStep>; onPlan: (p: RefreshPlan) => void; onReload: () => void; canEdit: boolean; editReason?: string }) {
  const [busy, setBusy] = useState(false);
  const setStageState = useProject((s) => s.refreshStages);
  if (step.stage !== 'documents') {
    return (
      <div className="card rf-redraft">
        <h3><Icon name="refresh" size={16} /> First: bring the {step.label} stage up to date</h3>
        <p className="small">{plural(step.items, 'item')} in the {step.label} stage {step.items === 1 ? 'is' : 'are'} out of date. Run it again for the out-of-date items and approve it; the documents then show the new text.</p>
        <a className="small" href={`#/p/${projectKey}/${step.stage}`}>Go to the {step.label} stage</a>
      </div>
    );
  }
  const sections = step.sections ?? [];
  const unmarked = sections.filter((s) => !s.marked);
  const mark = async () => {
    setBusy(true);
    try {
      const r = await refreshApi.redraft(projectKey);
      onPlan(r.plan); void setStageState();
      toast(`${plural(r.marked.length, 'section')} marked for re-drafting.`, 'green');
    } catch (e) { toast(messageOf(e), 'red'); if (e instanceof ApiError && e.code === 'conflict') onReload(); }
    finally { setBusy(false); }
  };
  if (!sections.length && step.awaitingApproval) {
    return (
      <div className="card rf-redraft lead">
        <h3><Icon name="check" size={16} /> Next: approve the re-drafted sections</h3>
        <p className="small">The Technical Specification sections were drafted again. Read them and approve the Documents stage; then save the new versions here.</p>
        <a className="small" href={`#/p/${projectKey}/documents/tech-spec`}>Open the Technical Specification</a>
        <span className="muted small"> · the approval is at the foot of the <a href={`#/p/${projectKey}/documents`}>documents page</a></span>
      </div>
    );
  }
  return (
    <div className={`card rf-redraft ${lead === 'redraft' ? 'lead' : ''}`}>
      <h3><Icon name="refresh" size={16} /> First: re-draft {plural(sections.length, 'section')} of the Technical Specification</h3>
      <p className="small">These sections were written before the items they draw on changed. Re-draft them so the specification says the same as the requirements, then save the new versions.</p>
      <ul className="rf-sections">
        {sections.map((s) => (
          <li key={s.id}>
            <span className="rf-sec-line">{sectionLine(s)}</span>
            {s.marked ? <Pill tone="amber">Marked for re-drafting</Pill> : null}
            {s.edited ? <Tag title="A person edited this section. A re-draft is offered beside it as a proposal; their text is not overwritten.">Edited by a person</Tag> : null}
            <CauseChips projectKey={projectKey} causes={s.causes} max={4} />
          </li>
        ))}
      </ul>
      <ol className="rf-howto small">
        <li className={unmarked.length ? 'now' : 'done'}>Mark the sections for re-drafting.</li>
        <li className={unmarked.length ? '' : 'now'}>Re-draft only the marked sections with the model.</li>
        <li>Read and approve the Documents stage, then create the new versions below.</li>
      </ol>
      <div className="row wrap">
        {unmarked.length > 0
          ? <Button variant="primary" icon="refresh" onClick={mark} disabled={busy} disabledReason={editReason}>{busy ? 'Marking' : `Mark ${plural(unmarked.length, 'section')} for re-drafting`}</Button>
          : <RunStage stage="documents" noun="specification sections" onlyStale onDone={onReload}><span className="xsmall muted">Only the marked sections are sent to the model.</span></RunStage>}
        {!canEdit && <span className="xsmall muted">{editReason}</span>}
      </div>
    </div>
  );
}

// ---------- 2. create new versions ----------
function CreateVersions({ projectKey, plan, onCreated, canEdit, editReason }: { projectKey: string; plan: RefreshPlan; onCreated: (b: RefreshBatch) => void; canEdit: boolean; editReason?: string }) {
  const [note, setNote] = useState('');
  const [skip, setSkip] = useState(false);
  const [busy, setBusy] = useState(false);
  const targets = toSave(plan);
  const changed = targets.filter((d) => d.status === 'changed').length;
  const held = plan.redraft.length > 0 && changed > 0 && !plan.firstSave;
  const go = async () => {
    setBusy(true);
    try { const b = await refreshApi.create(projectKey, { ...(note.trim() ? { note: note.trim() } : {}), ...(held && skip ? { skipRedraft: true } : {}) }); setNote(''); setSkip(false); onCreated(b); }
    catch (e) { toast(messageOf(e), 'red'); }
    finally { setBusy(false); }
  };
  const label = plan.firstSave ? `Save a starting version of ${plural(targets.length, 'document')}` : `Create ${plural(targets.length, 'new version')}`;
  const reason = editReason ?? (!targets.length ? 'Every document already matches its last saved version.' : held && !skip ? 'Re-draft the out-of-date sections first, or tick the box to save without waiting.' : undefined);
  return (
    <section className="section rf-part" aria-labelledby="rf-create">
      <div className="section-head"><h2 id="rf-create"><span className="rf-step">2</span> Create new versions</h2><span className="muted small">Each document keeps its earlier versions</span></div>
      <div className="card rf-create">
        <label className="rf-note">
          <span>Note for these versions <span className="muted">(optional)</span></span>
          <input className="input" value={note} maxLength={500} placeholder="For example: member ID is now 11 digits" onChange={(e) => setNote(e.target.value)} disabled={!canEdit} />
        </label>
        <p className="xsmall muted">Without a note, the reasons are used: {plan.firstSave ? 'starting version' : (plan.summary.split('. ')[0] || 'what changed')}.</p>
        {held && (
          <label className="rf-skip small">
            <input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} disabled={!canEdit} />
            Save without waiting for the re-draft. The Technical Specification then keeps its older wording until it is re-drafted and refreshed again.
          </label>
        )}
        <div className="row wrap">
          <Button variant="primary" icon="check" onClick={go} disabled={busy} disabledReason={reason}>{busy ? 'Saving' : label}</Button>
          {targets.length > 0 && <span className="small muted">{targets.map((d) => d.title).slice(0, 4).join(', ')}{targets.length > 4 ? ` and ${targets.length - 4} more` : ''}</span>}
        </div>
      </div>
    </section>
  );
}

// ---------- 3. changes by document ----------
function Deltas({ projectKey, batches, batchId, onPick }: { projectKey: string; batches: RefreshBatchSummary[]; batchId?: string; onPick: (id: string) => void }) {
  const [batch, setBatch] = useState<RefreshBatch>();
  const [err, setErr] = useState<string>();
  const [filter, setFilter] = useState<DeltaFilter>({ doc: 'all', kind: 'all', q: '' });
  const [open, setOpen] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!batchId) { setBatch(undefined); return; }
    let alive = true; setErr(undefined);
    refreshApi.batch(projectKey, batchId).then((b) => {
      if (!alive) return;
      setBatch(b); setFilter({ doc: 'all', kind: 'all', q: '' });
      // a short refresh opens whole; a long one opens its first document
      const withDeltas = b.documents.filter((d) => d.deltas.length);
      setOpen(new Set(withDeltas.length <= 3 ? withDeltas.map((d) => d.type) : withDeltas.slice(0, 1).map((d) => d.type)));
    }).catch((e) => alive && setErr(messageOf(e)));
    return () => { alive = false; };
  }, [projectKey, batchId]);

  const docs = useMemo(() => (batch ? filterDocs(batch.documents, filter) : []), [batch, filter]);
  const kinds = useMemo(() => kindCounts(batch ? filterDocs(batch.documents, { ...filter, kind: 'all' }) : []), [batch, filter]);
  const allOpen = docs.length > 0 && docs.every((d) => open.has(d.type));
  const toggle = (t: string) => setOpen((s) => { const n = new Set(s); if (n.has(t)) n.delete(t); else n.add(t); return n; });

  return (
    <section className="section rf-part" id="refresh-deltas" aria-labelledby="rf-deltas">
      <div className="section-head"><h2 id="rf-deltas"><span className="rf-step">3</span> Changes by document</h2><span className="muted small">What each refresh changed, document by document</span></div>
      {!batches.length ? <Empty icon="doc" title="No refresh yet" why="When new versions are created, the changes in each document are listed here." />
        : (
          <div className="rf-deltas">
            <nav className="rf-batches" aria-label="Refreshes">
              <h3 className="eyebrow">Refreshes</h3>
              <ul>
                {batches.map((b, i) => (
                  <li key={b.id}>
                    <button type="button" className={`rf-batch ${b.id === batchId ? 'on' : ''}`} aria-current={b.id === batchId ? 'true' : undefined} onClick={() => onPick(b.id)}>
                      <span className="rf-batch-when">{i === 0 ? 'Latest · ' : ''}{batchHeadline(b)}</span>
                      <span className="rf-batch-note">{readableNote(b.note)}</span>
                      <span className="xsmall muted">{countsText(b.counts)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </nav>
            <div className="rf-batch-view">
              {err ? <ErrorState compact message={err} /> : !batch ? <Loading lines={5} label="Loading the changes" /> : (
                <>
                  <div className="rf-batch-head">
                    <div>
                      <h3>{readableNote(batch.note)}</h3>
                      <p className="small muted">{batchHeadline(batch)} · {countsText(totals(batch.documents))}{batch.unchanged.length ? ` · ${plural(batch.unchanged.length, 'document')} unchanged` : ''}</p>
                    </div>
                    <ExportMenu formats={REPORT_FORMATS} onPick={(f) => download(refreshApi.exportUrl(projectKey, batch.id, f as 'docx' | 'pdf' | 'md'), 'The change report')} />
                  </div>
                  <div className="rf-filters" role="group" aria-label="Filter the changes">
                    <label className="small">Document{' '}
                      <select className="input sm" value={filter.doc} onChange={(e) => setFilter({ ...filter, doc: e.target.value })}>
                        <option value="all">All documents ({batch.documents.length})</option>
                        {batch.documents.map((d) => <option key={d.type} value={d.type}>{d.title}</option>)}
                      </select>
                    </label>
                    <div className="rf-kinds" role="radiogroup" aria-label="Kind of change">
                      {(['all', 'changed', 'added', 'removed'] as const).map((k) => (
                        <button key={k} type="button" role="radio" aria-checked={filter.kind === k} className={`rf-kind ${k} ${filter.kind === k ? 'on' : ''}`} onClick={() => setFilter({ ...filter, kind: k })}>
                          {k === 'all' ? 'All' : KIND_LABEL[k]} <span className="num">{k === 'all' ? kinds.added + kinds.changed + kinds.removed : kinds[k]}</span>
                        </button>
                      ))}
                    </div>
                    <input className="input sm rf-find" type="search" placeholder="Find text or an ID" aria-label="Find text or an ID in the changes" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} />
                    <span className="spacer" />
                    <Button size="sm" icon={allOpen ? 'shrinkDown' : 'growUp'} onClick={() => setOpen(allOpen ? new Set() : new Set(docs.map((d) => d.type)))} disabled={!docs.length}>{allOpen ? 'Collapse all' : 'Expand all'}</Button>
                  </div>
                  {!docs.length ? <p className="muted small rf-none">No change matches the filter.</p> : (
                    <ul className="rf-batch-docs">
                      {docs.map((d) => <DocDeltaCard key={d.type} projectKey={projectKey} d={d} open={open.has(d.type)} onToggle={() => toggle(d.type)} />)}
                    </ul>
                  )}
                </>
              )}
            </div>
          </div>
        )}
    </section>
  );
}

function DocDeltaCard({ projectKey, d, open, onToggle }: { projectKey: string; d: DocDelta; open: boolean; onToggle: () => void }) {
  const id = `rf-doc-${d.type}`;
  return (
    <li className="card rf-dd">
      <div className="rf-dd-head">
        <button type="button" className="rf-dd-toggle" aria-expanded={open} aria-controls={id} onClick={onToggle}>
          <Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} />
          <span className="rf-dd-title">{d.title}</span>
          <span className="rf-ver num">{versionStep(d)}</span>
        </button>
        <span className="spacer" />
        <DeltaCounts c={d.counts} />
        <a className="xsmall" href={`#/p/${projectKey}/documents/${d.type}`}>Open</a>
      </div>
      <CauseChips projectKey={projectKey} causes={d.causes} max={4} />
      {open && (
        <div id={id} className="rf-dd-body">
          {!d.deltas.length ? <p className="small muted">{d.fromVersion ? 'No wording changed; only the saved version was renewed.' : 'The starting version. Later refreshes list its changes here.'}</p> : (
            <ol className="rf-dl">
              {d.deltas.map((x) => <DeltaItem key={`${x.blockId}-${x.kind}`} projectKey={projectKey} kind={x.kind} section={x.section} before={x.before} after={x.after} refs={x.refs} />)}
            </ol>
          )}
        </div>
      )}
    </li>
  );
}

function DeltaItem({ kind, section, before, after, refs }: { projectKey: string; kind: DeltaKind; section: string; before?: string; after?: string; refs: string[] }) {
  return (
    <li className={`rf-delta ${kind}`}>
      <div className="rf-delta-head">
        <Tag tone={KIND_TONE[kind]}>{KIND_LABEL[kind]}</Tag>
        <span className="rf-section">{section || 'Start of the document'}</span>
        <span className="spacer" />
        {refs.slice(0, 4).map((r) => <button key={r} type="button" className="rf-ref" title={`Open the trace for ${r}`} onClick={() => void useTrace.getState().select(r, {}, { open: true })}>{r}</button>)}
        {refs.length > 4 && <span className="xsmall muted">+{refs.length - 4}</span>}
      </div>
      {kind === 'changed' ? <Diff before={before ?? ''} after={after ?? ''} mode="auto" beforeLabel="Saved version" afterLabel="New version" />
        : <pre className={`rf-text ${kind}`}>{kind === 'added' ? after : before}</pre>}
    </li>
  );
}
