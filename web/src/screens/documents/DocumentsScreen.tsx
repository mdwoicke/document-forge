// Stage 7, Documents: the library of 31 generated documents and a reader that feels like a printed
// document. The reader is addressed as #/p/:key/documents/<type> (or ?doc=<type>). Editing is per
// block; edited blocks keep a mark with revert; a block whose generated text changed after a human
// edit is a conflict resolved side by side. Versions are snapshots that can be opened and compared.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useSearchParams, useNavigate } from 'react-router-dom';
import type { DocBlock, DocModel, DocSnapshot, DocType, ExportFormat, DocMeta, GraphNode } from '@shared/types.ts';
import { api, messageOf, MOCK, type DocSummary, type ServedBlock } from '../../api/client.ts';
import { useProject, useStage } from '../../store/project.ts';
import { can, useRole, useSession, whyNot } from '../../store/session.ts';
import { toast, useUi } from '../../store/ui.ts';
import { useTrace } from '../../store/trace.ts';
import { Button, Callout, PageHead, Pill, Stat, Tag, plural } from '../../components/primitives.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Dialog, Drawer } from '../../components/Dialog.tsx';
import { Diff } from '../../components/Diff.tsx';
import { ErrorState, Loading, Empty } from '../../components/states.tsx';
import { RunStage } from '../../components/RunPanel.tsx';
import { GateFooter } from '../../shell/Gate.tsx';
import { SHORTCUTS } from '../../shell/keyboard.ts';
import { BlockView, CARRIED_LABEL, CARRIED_TONE, blockText, outline, anchorId, type HeadingEntry } from './BlockView.tsx';
import { DeleteDialog } from '../../components/DeleteDialog.tsx';
import { useOnGraphChange } from '../../store/removal.ts';
import Generations from './Generations.tsx';
import Refresh from './Refresh.tsx';
import { refreshApi } from './refresh-api.ts';
import { bannerText } from './refresh-logic.ts';
import '../../styles/screens-documents.css';

// ---------- shortcuts shown in the help overlay (added once) ----------
if (!SHORTCUTS.some((g) => g.group === 'Documents')) {
  SHORTCUTS.push({ group: 'Documents', items: [
    { keys: ['E'], does: 'Edit the selected paragraph, list or table (or double-click it)' },
    { keys: ['Ctrl', 'Enter'], does: 'Save the block you are editing' },
    { keys: ['Esc'], does: 'Stop editing without saving' },
    { keys: ['Ctrl', 'K'], does: 'Then type "Open document" to jump to any of the 31 documents' },
  ] });
}

const GROUPS: DocMeta['group'][] = ['Specification', 'Design', 'Planning', 'Testing', 'Release', 'Scrum'];
const GROUP_WHY: Record<DocMeta['group'], string> = {
  Specification: 'What the solution must do, how well, and what is still unknown.',
  Design: 'How it is built: systems, components, interfaces, data and flows.',
  Planning: 'When it is built, by whom, and what could stop it.',
  Testing: 'How every requirement is proved.',
  Release: 'How it goes live and how people are supported.',
  Scrum: 'How the team works sprint to sprint, and how progress is reported.',
};
export const FORMAT_LABEL: Record<ExportFormat, string> = { docx: 'Word (.docx)', pdf: 'PDF', md: 'Markdown (.md)', xlsx: 'Excel (.xlsx)', drawio: 'draw.io diagram (.drawio)', csv: 'CSV (.csv)' } as Record<ExportFormat, string>;

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const fmtWhen = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Download through the API (same origin, session cookie). The mock has no files to give. */
export function download(url: string, what: string) {
  if (MOCK) { toast(`${what}: exports are built by the server. This preview runs without one, so nothing was downloaded.`, 'neutral'); return; }
  const a = document.createElement('a'); a.href = url; a.rel = 'noopener'; a.download = ''; document.body.appendChild(a); a.click(); a.remove();
}

/** Display names for user ids (edited by, saved by). Falls back to the audit log when the user list is admin-only. */
function useNames() {
  const me = useSession((s) => s.user);
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    api.users.list().then((us) => alive && setNames(Object.fromEntries(us.map((u) => [u.id, u.displayName]))))
      .catch(() => api.governance.audit().then((a) => alive && setNames(Object.fromEntries(a.map((x) => [x.userId, x.userName])))).catch(() => undefined));
    return () => { alive = false; };
  }, []);
  return useCallback((id?: string) => (!id ? 'someone' : id === me?.id ? `${me.displayName} (you)` : names[id] ?? id), [names, me]);
}

export default function DocumentsScreen() {
  // #/p/HEFI/documents/tech-spec is the link to one document; ?doc=tech-spec still works for older links.
  const { key = '', sub } = useParams();
  const [sp, setSp] = useSearchParams();
  // #/p/HEFI/documents/refresh is the refresh page: what changed since the saved versions, and the new versions made
  const refresh = sub === 'refresh';
  const doc = (refresh ? null : sub ?? sp.get('doc')) as DocType | null;
  const [metas, setMetas] = useState<DocMeta[]>();

  useEffect(() => { api.documents.types().then(setMetas).catch(() => setMetas([])); }, []);
  // The command palette (shell) already lists all 31 documents under "Documents", so no duplicates are registered here.
  // a new document starts at the top with no trace
  useEffect(() => { document.querySelector('.work-scroll')?.scrollTo({ top: 0 }); useTrace.getState().clear(); }, [doc, refresh]);

  if (refresh) return <Refresh projectKey={key} />;

  // #/p/HEFI/documents/tech-spec?view=generations compares the current-generation template with the drafted sections
  if (doc === 'tech-spec' && sp.get('view') === 'generations') {
    return <Generations projectKey={key} onBack={() => { const next = new URLSearchParams(sp); next.delete('view'); setSp(next); }} />;
  }
  return doc ? <Reader key={doc} projectKey={key} type={doc} meta={metas?.find((m) => m.type === doc)} /> : <Library projectKey={key} />;
}

// =====================================================================================================
// Library
// =====================================================================================================
function Library({ projectKey }: { projectKey: string }) {
  const nav = useNavigate();
  const st = useStage('documents');
  const docs = useProject((s) => s.docs);
  const [list, setList] = useState<DocSummary[]>();
  const [err, setErr] = useState<string>();
  const [sections, setSections] = useState<GraphNode<{ carried: 'carried' | 'changed' | 'new' }>[]>([]);
  const load = useCallback(async () => {
    setErr(undefined);
    try {
      const [l, secs] = await Promise.all([api.documents.list(projectKey), api.graph.nodes<{ docType: string; carried: 'carried' | 'changed' | 'new' }>(projectKey, { kind: 'section' }).catch(() => [])]);
      setList(l); setSections(secs.filter((s) => s.data.docType === 'tech-spec'));
    } catch (e) { setErr(messageOf(e)); }
  }, [projectKey]);
  useEffect(() => { void load(); }, [load]);
  // what changed since the saved versions: fetched after the list, so the library never waits for it
  const [banner, setBanner] = useState<string>();
  useEffect(() => {
    if (!list?.length) return;
    let alive = true;
    refreshApi.plan(projectKey).then((p) => alive && setBanner(bannerText(p))).catch(() => undefined);
    return () => { alive = false; };
  }, [projectKey, list]);

  const template = docs.find((d) => d.docType === 'spec-template');
  const totals = useMemo(() => (list ?? []).reduce((a, d) => ({ cited: a.cited + d.stats.cited, assumptions: a.assumptions + d.stats.assumptions, edited: a.edited + d.stats.edited, conflicts: a.conflicts + d.conflicts, stale: a.stale + (d.stale ? 1 : 0) }), { cited: 0, assumptions: 0, edited: 0, conflicts: 0, stale: 0 }), [list]);
  const counts = useMemo(() => ({ carried: sections.filter((s) => s.data.carried === 'carried').length, changed: sections.filter((s) => s.data.carried === 'changed').length, new: sections.filter((s) => s.data.carried === 'new').length }), [sections]);

  // the heading shows at once; only the list waits for its data, as skeleton rows
  const head = (
    <PageHead eyebrow="Stage 7 · Documents" title="Documents"
      lede="Thirty-one delivery documents written from the approved requirements, design, backlog and test cases. Every paragraph traces to a requirement or a design item; anything not stated in the source is marked as an assumption. Open a document to read it, edit it or export it."
      actions={<>
        <Button icon="refresh" disabled={!list?.length} onClick={() => nav(`/p/${projectKey}/documents/refresh`)}>Refresh documents</Button>
        <Button icon="file" disabled={!list?.length} onClick={() => download(api.documents.packageUrl(projectKey), 'The whole package')}>Download the whole package (.zip)</Button>
      </>} />
  );
  if (err) return <div className="docs-library">{head}<ErrorState title="The document library could not be loaded" message={err} onRetry={load} /></div>;
  if (!list) return <div className="docs-library">{head}<Loading lines={8} label="Loading the document library" /></div>;
  if (!list.length) return <div className="docs-library">{head}<Empty icon="doc" title="No documents yet" why="Documents are rendered from the approved graph. Approve the test cases stage first." /></div>;

  const spec = list.find((d) => d.type === 'tech-spec');
  const open = (t: string) => nav(`/p/${projectKey}/documents/${t}`);
  return (
    <div className="docs-library">
      {head}

      {banner && (
        <div className="refresh-banner" role="status">
          <Icon name="refresh" size={16} />
          <span>{banner}</span>
          <button type="button" className="linklike" onClick={() => nav(`/p/${projectKey}/documents/refresh`)}>See what changed</button>
        </div>
      )}

      <div className="stats">
        <Stat value={totals.cited} label="cited blocks" />
        <Stat value={totals.assumptions} label="assumptions" tone={totals.assumptions ? 'amber' : undefined} />
        <Stat value={totals.edited} label="human edits" />
        <Stat value={totals.conflicts} label={totals.conflicts === 1 ? 'conflict' : 'conflicts'} tone={totals.conflicts ? 'red' : undefined} />
        <Stat value={totals.stale} label="out of date" tone={totals.stale ? 'amber' : undefined} />
      </div>

      {spec && (
        <article className="card spec-feature">
          <div className="spec-feature-main">
            <span className="eyebrow">The build specification</span>
            <h2><button type="button" className="linklike" onClick={() => open('tech-spec')}>{spec.title}</button></h2>
            <p className="muted">{spec.description}</p>
            <dl className="dl spec-facts">
              <dt>Template followed</dt>
              <dd>{template ? <><Icon name="file" size={14} /> {template.name}</> : 'Built-in outline (no spec template uploaded)'}</dd>
              <dt>Version</dt><dd>Version {spec.version}{spec.stats.edited ? `, ${plural(spec.stats.edited, 'human edit')}` : ''}</dd>
              <dt>Sections</dt>
              <dd className="row wrap">
                {sections.length ? (['carried', 'changed', 'new'] as const).map((c) => <span key={c} className="legend-item"><Tag tone={CARRIED_TONE[c]}>{CARRIED_LABEL[c]}</Tag> {counts[c]}</span>) : <span className="muted">Not drafted yet</span>}
              </dd>
            </dl>
            <p className="xsmall muted spec-legend"><b>Carried</b>: same as the prior generation. <b>Changed</b>: reworded because a requirement or design item moved; the change note says what. <b>New</b>: a section the template did not have.</p>
            <div className="row wrap">
              <Button variant="primary" icon="doc" onClick={() => open('tech-spec')}>Open the specification</Button>
              <Button icon="split" onClick={() => nav(`/p/${projectKey}/documents/tech-spec?view=generations`)} disabledReason={sections.length ? undefined : 'Draft the specification sections first; then the two generations can be compared.'}>Compare generations</Button>
              <RunStage stage="documents" noun="specification sections" onDone={() => void load()}><span className="xsmall muted">Redraft the sections from the template</span></RunStage>
              {spec.conflicts > 0 && <Tag tone="red">{plural(spec.conflicts, 'conflict')} to resolve</Tag>}
            </div>
          </div>
          <aside className="spec-template-note">
            <h3><Icon name="outline" size={16} /> How the outline is chosen</h3>
            <p className="small">Upload a Word document marked as a <b>spec template</b> in Intake and the specification follows its headings and order. Without one, a built-in outline is used: scope, context, interfaces, data, rules, load, errors, security and operations.</p>
            <a className="small" href={`#/p/${projectKey}/intake`}>Go to Intake to upload or replace the template</a>
          </aside>
        </article>
      )}

      {GROUPS.map((g) => {
        const items = list.filter((d) => d.group === g && d.type !== 'tech-spec');
        if (!items.length) return null;
        return (
          <section key={g} className="section doc-group" aria-labelledby={`dg-${g}`}>
            <div className="section-head"><h2 id={`dg-${g}`}>{g}</h2><span className="muted small">{GROUP_WHY[g]}</span></div>
            <div className="doc-grid">
              {items.map((d) => <DocCard key={d.type} d={d} onOpen={() => open(d.type)} />)}
            </div>
          </section>
        );
      })}

      <GateFooter stage="documents" what="Approving signs off the document set as fit to build from and to share with the delivery team."
        summary={`${list.length} documents · ${totals.assumptions} assumptions · ${totals.conflicts ? plural(totals.conflicts, 'conflict') + ' open' : 'no conflicts'}`}
        blockedReason={totals.conflicts ? `Resolve the ${plural(totals.conflicts, 'conflict')} between human edits and regenerated text first.` : st?.state === 'running' ? 'The documents are being drafted.' : undefined}
        approveLabel="Approve the documents" />
    </div>
  );
}

function DocCard({ d, onOpen }: { d: DocSummary; onOpen: () => void }) {
  return (
    <button type="button" className={`lib-card${d.conflicts ? ' has-conflict' : d.stale ? ' is-stale' : ''}`} onClick={onOpen} data-nav="">
      <span className="lib-card-title">{d.title}</span>
      <span className="lib-card-desc">{d.description}</span>
      <span className="lib-card-meta">
        <span>v{d.version}</span>
        <span>{d.stats.cited} cited</span>
        <span className={d.stats.assumptions ? 'amber-text' : undefined}>{plural(d.stats.assumptions, 'assumption')}</span>
        {d.stats.edited > 0 && <span>{d.stats.edited} edited</span>}
        {d.stale && <Tag tone="amber" title={`Changed since generated: ${d.staleRefs.join(', ')}`}>Out of date</Tag>}
        {d.conflicts > 0 && <Tag tone="red">{plural(d.conflicts, 'conflict')}</Tag>}
      </span>
    </button>
  );
}

// =====================================================================================================
// Reader
// =====================================================================================================
type Pick = number | 'live';
function Reader({ projectKey, type, meta }: { projectKey: string; type: DocType; meta?: DocMeta }) {
  const nav = useNavigate();
  const role = useRole();
  const me = useSession((s) => s.user);
  const project = useProject((s) => s.project);
  const docs = useProject((s) => s.docs);
  const name = useNames();
  const [doc, setDoc] = useState<DocModel>();
  const [err, setErr] = useState<string>();
  const [snaps, setSnaps] = useState<DocSnapshot[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<string>();
  const [editing, setEditing] = useState<string>();
  const [draft, setDraft] = useState<DocBlock>();
  const [saving, setSaving] = useState(false);
  const [viewing, setViewing] = useState<{ version: number; model: DocModel; snap: DocSnapshot }>();
  const [conflict, setConflict] = useState<ServedBlock>();
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [snapOpen, setSnapOpen] = useState(false);
  const [deletingSnap, setDeletingSnap] = useState<DocSnapshot>();
  const [compare, setCompare] = useState<{ a: Pick; b: Pick }>();

  const load = useCallback(async () => {
    setErr(undefined);
    try {
      const [d, s] = await Promise.all([api.documents.get(projectKey, type), api.documents.snapshots(projectKey, type).catch(() => [])]);
      setDoc(d); setSnaps(s);
      if (type === 'tech-spec') {
        const secs = await api.graph.nodes<{ changeNote?: string }>(projectKey, { kind: 'section' }).catch(() => []);
        setNotes(Object.fromEntries(secs.filter((x) => x.data.changeNote).map((x) => [x.id, x.data.changeNote!])));
      }
    } catch (e) { setErr(messageOf(e)); }
  }, [projectKey, type]);
  useEffect(() => { void load(); }, [load]);
  // a removal from the trace panel changes what the document says
  useOnGraphChange(() => { void load(); });

  const editReason = can.edit(role) ? undefined : whyNot.edit(role);
  const shown = viewing?.model ?? doc;
  const blocks = useMemo(() => (shown?.blocks ?? []) as ServedBlock[], [shown]);
  const heads = useMemo(() => outline(blocks), [blocks]);
  const conflicts = useMemo(() => (doc?.blocks ?? []).filter((b) => (b as ServedBlock).conflict) as ServedBlock[], [doc]);
  const template = docs.find((d) => d.docType === 'spec-template');
  const title = shown?.title ?? meta?.title ?? 'Document';

  const startEdit = useCallback((b: ServedBlock) => {
    if (viewing) { toast('This is a saved version and cannot be edited. Return to the current version to edit.', 'neutral'); return; }
    if (editReason) { toast(editReason, 'amber'); return; }
    if (b.conflict) { setConflict(b); return; }
    const { edited: _e, conflict: _c, generated: _g, editedBy: _b, editedAt: _a, ...clean } = b;
    setEditing(b.id); setSelected(b.id); setDraft(structuredClone(clean) as DocBlock);
  }, [viewing, editReason]);
  const cancel = useCallback(() => { setEditing(undefined); setDraft(undefined); }, []);
  const save = useCallback(async () => {
    if (!editing || !draft) return;
    setSaving(true);
    try {
      const next = await api.documents.editBlock(projectKey, type, editing, draft);
      setDoc(next); setEditing(undefined); setDraft(undefined);
      toast('Saved. The block keeps your text when the document is generated again.', 'green');
    } catch (e) { toast(messageOf(e), 'red'); } finally { setSaving(false); }
  }, [editing, draft, projectKey, type]);
  const revert = async (b: ServedBlock) => {
    try { setDoc(await api.documents.revertBlock(projectKey, type, b.id)); toast('Reverted to the generated text.', 'neutral'); }
    catch (e) { toast(messageOf(e), 'red'); }
  };
  const resolve = async (b: ServedBlock, action: 'accept' | 'keep') => {
    try {
      setDoc(await api.documents.resolve(projectKey, type, b.id, action)); setConflict(undefined);
      toast(action === 'keep' ? 'Kept your edit. It now counts as reviewed against the new text.' : 'Took the new text. Your edit was removed.', 'green');
    } catch (e) { toast(messageOf(e), 'red'); }
  };

  // E edits the selected or focused block
  const editSelected = useCallback(() => {
    const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-block-id]')?.dataset.blockId;
    const id = focused ?? selected;
    const b = blocks.find((x) => x.id === id && x.t !== 'h') ?? undefined;
    if (!b) { toast('Select a paragraph, list or table first, then press E.', 'neutral'); return; }
    startEdit(b);
  }, [blocks, selected, startEdit]);
  useEffect(() => {
    if (editing) return;
    return useUi.getState().registerAction({ id: 'edit', label: 'Edit the selected block', hint: 'E', run: editSelected, disabledReason: editReason });
  }, [editSelected, editReason, editing]);
  useEffect(() => useUi.getState().registerAction({ id: 'doc-versions', label: `Versions of ${title}`, run: () => setVersionsOpen(true) }), [title]);
  useEffect(() => useUi.getState().registerAction({ id: 'doc-library', label: 'Back to the document library', run: () => nav(`/p/${projectKey}/documents`) }), [nav, projectKey]);

  const markReviewed = async () => {
    try {
      await api.documents.snapshot(projectKey, type, `Reviewed by ${me?.displayName ?? 'a reviewer'}`);
      setSnaps(await api.documents.snapshots(projectKey, type)); await load();
      toast(`Marked as reviewed. Version saved with the note "Reviewed by ${me?.displayName}".`, 'green');
    } catch (e) { toast(messageOf(e), 'red'); }
  };
  const openVersion = async (s: DocSnapshot) => {
    try { setViewing({ version: s.version, model: await api.documents.snapshotModel(projectKey, type, s.version), snap: s }); setVersionsOpen(false); setSelected(undefined); cancel(); }
    catch (e) { toast(messageOf(e), 'red'); }
  };

  if (err) return <ErrorState title={`${meta?.title ?? 'This document'} could not be loaded`} message={err} onRetry={load} />;
  if (!doc || !shown) return <Loading variant="page" label="Loading the document" />;

  const formats = meta?.formats ?? ['docx', 'pdf', 'md'];
  return (
    <div className="doc-reader">
      <div className="reader-bar">
        <a className="small back" href={`#/p/${projectKey}/documents`}><Icon name="chevronLeft" size={14} /> All documents</a>
        <span className="spacer" />
        {type === 'tech-spec' && <Button size="sm" icon="split" onClick={() => nav(`/p/${projectKey}/documents/tech-spec?view=generations`)}>Compare generations</Button>}
        <Button size="sm" icon="refresh" onClick={() => setVersionsOpen(true)}>Versions{snaps.length ? ` (${snaps.length})` : ''}</Button>
        <Button size="sm" icon="check" onClick={markReviewed} disabledReason={viewing ? 'Return to the current version to mark it as reviewed.' : can.edit(role) ? undefined : `Your role is ${role ?? 'unknown'}. Marking as reviewed saves a version, and only an author or an admin can save versions.`}>Mark as reviewed</Button>
        <ExportMenu formats={formats} onPick={(f) => download(api.documents.exportUrl(projectKey, type, f, viewing?.version), `${title} as ${FORMAT_LABEL[f]}`)} />
      </div>

      {viewing && (
        <Callout icon="info">
          <b>You are reading version {viewing.version}</b>, saved {fmtWhen(viewing.snap.createdAt)} by {name(viewing.snap.createdBy)}{viewing.snap.note ? `: "${viewing.snap.note}"` : ''}. It is read-only.{' '}
          <button type="button" className="linklike" onClick={() => setViewing(undefined)}>Return to the current version</button>
        </Callout>
      )}
      {!viewing && doc.stale && (
        <Callout tone="amber" icon="change">
          <b>This document is out of date.</b> {plural(doc.staleRefs.length, 'item')} it is built from changed since it was generated: {doc.staleRefs.join(', ')}. Review the change and regenerate the affected stages.{' '}
          <a href={`#/p/${projectKey}/change`}>Open the Change screen</a>
        </Callout>
      )}
      {!viewing && conflicts.length > 0 && (
        <Callout tone="red" icon="split">
          <b>{plural(conflicts.length, 'block')} edited by a person now differ{conflicts.length === 1 ? 's' : ''} from the regenerated text.</b> Choose which text to keep.{' '}
          <button type="button" className="linklike" onClick={() => setConflict(conflicts[0])}>Resolve {conflicts.length === 1 ? 'it' : 'the first one'}</button>
        </Callout>
      )}

      <div className="reader-grid">
        <Contents heads={heads} />
        <article className={`paper${viewing ? ' is-snapshot' : ''}`} aria-label={title}>
          <header className="paper-head">
            <span className="eyebrow">{project?.name ?? projectKey} · {meta?.group ?? 'Document'}</span>
            <h1>{title}</h1>
            <p className="paper-meta">
              Version {shown.version}{viewing ? ' (saved)' : ''} · generated {fmtDate(shown.generatedAt)} · {plural(shown.stats.cited, 'cited block')} · <span className={shown.stats.assumptions ? 'amber-text' : undefined}>{plural(shown.stats.assumptions, 'assumption')}</span>{shown.stats.edited ? ` · ${plural(shown.stats.edited, 'human edit')}` : ''}
            </p>
            {type === 'tech-spec' && (
              <>
                <p className="paper-template"><Icon name="outline" size={14} /> {template ? <span>Follows the uploaded template <b>{template.name}</b>.</span> : <span>Follows the built-in outline; no spec template was uploaded.</span>}</p>
                <p className="paper-legend"><span>Section marks against the prior generation:</span><Tag>{CARRIED_LABEL.carried}</Tag><Tag tone="teal">{CARRIED_LABEL.changed}</Tag><Tag tone="green">{CARRIED_LABEL.new}</Tag></p>
              </>
            )}
          </header>
          <BlockView
            blocks={blocks}
            changeNotes={notes}
            selectedId={selected}
            label={title}
            onSelect={(b) => setSelected(b.id)}
            onEdit={viewing ? undefined : startEdit}
            renderEditor={(b) => (editing === b.id && draft ? <BlockEditor block={draft} onChange={setDraft} onSave={save} onCancel={cancel} saving={saving} /> : undefined)}
            renderMeta={(b) => viewing || editing === b.id ? null : b.conflict ? (
              <p className="blk-meta conflict" data-no-trace>
                <Icon name="split" size={14} /> Edited by {name(b.editedBy)}; the regenerated text is different.{' '}
                <button type="button" className="linklike" onClick={() => setConflict(b)}>Compare and choose</button>
              </p>
            ) : b.edited ? (
              <p className="blk-meta" data-no-trace>
                <Icon name="edit" size={13} /> Edited by {name(b.editedBy)}{b.editedAt ? `, ${fmtWhen(b.editedAt)}` : ''}.{' '}
                {can.edit(role) && <button type="button" className="linklike" onClick={() => void revert(b)}>Revert to generated text</button>}
              </p>
            ) : null}
          />
          <footer className="paper-foot xsmall muted">
            {title} · {project?.name} · Version {shown.version}. Generated from the project graph; edits by people are kept when it is generated again.
          </footer>
        </article>
      </div>

      {!viewing && !editing && can.edit(role) && <p className="xsmall muted reader-hint">Double-click a paragraph, list or table to edit it, or select it and press <kbd className="kbd">E</kbd>.</p>}

      <Dialog open={!!conflict} onClose={() => setConflict(undefined)} wide title="Choose the text to keep"
        description={conflict ? `Edited by ${name(conflict.editedBy)}${conflict.editedAt ? ` on ${fmtWhen(conflict.editedAt)}` : ''}. The document was generated again afterwards and the generated text for this block changed.` : undefined}
        footer={conflict && <>
          <Button onClick={() => setConflict(undefined)}>Decide later</Button>
          <span className="spacer" />
          <Button onClick={() => void resolve(conflict, 'accept')} disabledReason={editReason}>Take the new text</Button>
          <Button variant="primary" icon="check" onClick={() => void resolve(conflict, 'keep')} disabledReason={editReason}>Keep mine</Button>
        </>}>
        {conflict && <Diff mode="side" before={blockText(conflict)} after={blockText(conflict.generated ?? conflict)} beforeLabel="Your edit (now in the document)" afterLabel="New generated text" />}
      </Dialog>

      <Drawer open={versionsOpen} onClose={() => setVersionsOpen(false)} title={`Versions of ${title}`}
        footer={<><Button onClick={() => setCompare({ a: snaps[0]?.version ?? 'live', b: 'live' })} disabled={!snaps.length} disabledReason={snaps.length ? undefined : 'Save a version first; then you can compare it with the current text.'}>Compare versions</Button><span className="spacer" /><Button variant="primary" icon="plus" onClick={() => setSnapOpen(true)} disabledReason={editReason}>Save a version</Button></>}>
        <ol className="versions list-plain">
          <li className="version current">
            <div className="row"><b>Version {doc.version}</b><Pill tone="teal">Current</Pill></div>
            <p className="small muted">The live document, including every edit so far.</p>
            {viewing && <Button size="sm" onClick={() => { setViewing(undefined); setVersionsOpen(false); }}>Open</Button>}
          </li>
          {snaps.map((s) => (
            <li key={s.id} className="version">
              <div className="row"><b>Version {s.version}</b><span className="muted small">{fmtWhen(s.createdAt)}</span></div>
              <p className="small">{s.note || <span className="muted">No note</span>}</p>
              <p className="xsmall muted">Saved by {name(s.createdBy)}</p>
              <div className="row"><Button size="sm" onClick={() => void openVersion(s)}>Open read-only</Button><Button size="sm" variant="ghost" onClick={() => setCompare({ a: s.version, b: 'live' })}>Compare with current</Button>{!editReason && <><span className="spacer" /><Button size="sm" variant="ghost" icon="trash" onClick={() => setDeletingSnap(s)} aria-label={`Delete version ${s.version}`}>Delete</Button></>}</div>
            </li>
          ))}
          {!snaps.length && <li className="muted small">No versions saved yet. Save one before sharing the document so you can compare later edits against it.</li>}
        </ol>
      </Drawer>

      <DeleteDialog open={!!deletingSnap} title={deletingSnap ? `Delete version ${deletingSnap.version} of ${title}` : 'Delete the version'} confirmLabel={`Delete version ${deletingSnap?.version ?? ''}`.trim()}
        onClose={() => setDeletingSnap(undefined)}
        onConfirm={async () => {
          const v = deletingSnap!;
          await api.documents.deleteSnapshot(projectKey, type, v.version);
          setDeletingSnap(undefined);
          if (viewing?.version === v.version) setViewing(undefined);
          setSnaps(await api.documents.snapshots(projectKey, type));
          toast(`Version ${v.version} of ${title} was deleted. The live document is unchanged.`, 'neutral');
        }}>
        {deletingSnap && <p className="small">Saved {fmtWhen(deletingSnap.createdAt)} by {name(deletingSnap.createdBy)}{deletingSnap.note ? `: “${deletingSnap.note}”` : ''}. The saved copy is deleted; the live document and its edits are not touched.</p>}
      </DeleteDialog>
      <SnapshotDialog open={snapOpen} onClose={() => setSnapOpen(false)} onSave={async (note) => {
        try { const s = await api.documents.snapshot(projectKey, type, note); setSnaps(await api.documents.snapshots(projectKey, type)); setSnapOpen(false); await load(); toast(`Saved version ${s.version}.`, 'green'); }
        catch (e) { toast(messageOf(e), 'red'); }
      }} />
      {compare && <CompareDialog projectKey={projectKey} type={type} snaps={snaps} live={doc} initial={compare} onClose={() => setCompare(undefined)} name={name} />}
    </div>
  );
}

// ---------- contents panel with scroll tracking ----------
function Contents({ heads }: { heads: HeadingEntry[] }) {
  const [current, setCurrent] = useState<string>();
  useEffect(() => {
    const scroller = document.querySelector('.work-scroll') ?? window;
    const onScroll = () => {
      const top = (scroller instanceof Element ? scroller.getBoundingClientRect().top : 0) + 96;
      let cur: string | undefined;
      for (const h of heads) { const el = document.getElementById(anchorId(h.id)); if (el && el.getBoundingClientRect().top <= top) cur = h.id; }
      setCurrent(cur ?? heads[0]?.id);
    };
    onScroll();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
  }, [heads]);
  const jump = (id: string) => {
    const el = document.getElementById(anchorId(id));
    if (!el) return;
    el.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    setCurrent(id);
  };
  if (!heads.length) return <nav className="contents" aria-label="Contents"><p className="xsmall muted">This document has no headings.</p></nav>;
  return (
    <nav className="contents" aria-label="Contents">
      <span className="eyebrow">Contents</span>
      <ol className="list-plain">
        {heads.filter((h) => h.level <= 2).map((h) => (
          <li key={h.id} className={`lvl${h.level}${current === h.id ? ' current' : ''}`}>
            <button type="button" onClick={() => jump(h.id)} aria-current={current === h.id ? 'location' : undefined}>
              <span className="n">{h.number}</span><span className="t">{h.text}</span>
              {h.carried && h.carried !== 'carried' && <span className={`dotmark ${h.carried}`} title={CARRIED_LABEL[h.carried]} aria-label={CARRIED_LABEL[h.carried]} />}
            </button>
          </li>
        ))}
      </ol>
      <p className="xsmall muted contents-note">Word and PDF exports open with a contents page that carries page numbers.</p>
    </nav>
  );
}

// ---------- inline block editor ----------
function BlockEditor({ block, onChange, onSave, onCancel, saving }: { block: DocBlock; onChange: (b: DocBlock) => void; onSave: () => void; onCancel: () => void; saving: boolean }) {
  const first = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  useEffect(() => { first.current?.focus(); }, []);
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); onSave(); }
  };
  const grow = (el: HTMLTextAreaElement | null) => { if (el) { el.style.height = 'auto'; el.style.height = `${el.scrollHeight + 2}px`; } };
  let body: React.ReactNode = null;
  switch (block.t) {
    case 'p': case 'callout':
      body = <textarea ref={(el) => { (first as React.MutableRefObject<HTMLTextAreaElement | null>).current = el; grow(el); }} className="textarea blk-textarea" aria-label="Paragraph text" value={block.text} onChange={(e) => { grow(e.target); onChange({ ...block, text: e.target.value }); }} />;
      break;
    case 'h':
      body = <input ref={first} className="input" aria-label="Heading text" value={block.text} onChange={(e) => onChange({ ...block, text: e.target.value })} />;
      break;
    case 'mermaid':
      body = <textarea ref={first} className="textarea mono blk-textarea" rows={8} aria-label="Diagram source" value={block.code} onChange={(e) => onChange({ ...block, code: e.target.value })} />;
      break;
    case 'list':
      body = (
        <ol className="list-plain edit-items">
          {block.items.map((it, i) => (
            <li key={i} className="row">
              <span className="muted xsmall">{i + 1}</span>
              <textarea ref={i === 0 ? (el) => { (first as React.MutableRefObject<HTMLTextAreaElement | null>).current = el; grow(el); } : grow} className="textarea blk-textarea" aria-label={`Item ${i + 1}`} value={it.text}
                onChange={(e) => { grow(e.target); onChange({ ...block, items: block.items.map((x, k) => (k === i ? { ...x, text: e.target.value } : x)) }); }} />
            </li>
          ))}
        </ol>
      );
      break;
    case 'table':
      body = (
        <div className="table-wrap doc-table edit-table">
          <table className="table">
            <thead><tr>{block.columns.map((c, i) => <th key={i} scope="col">{c}</th>)}</tr></thead>
            <tbody>{block.rows.map((r, ri) => (
              <tr key={ri}>{r.cells.map((c, ci) => (
                <td key={ci}><input ref={ri === 0 && ci === 0 ? first : undefined} className="input sm" aria-label={`${block.columns[ci]}, row ${ri + 1}`} value={c}
                  onChange={(e) => onChange({ ...block, rows: block.rows.map((x, k) => (k === ri ? { ...x, cells: x.cells.map((y, j) => (j === ci ? e.target.value : y)) } : x)) })} /></td>
              ))}</tr>
            ))}</tbody>
          </table>
        </div>
      );
      break;
  }
  return (
    <div className="blk-editor" onKeyDown={keys} data-no-trace>
      {body}
      <div className="row">
        <Button size="sm" variant="primary" icon="check" onClick={onSave} disabled={saving}>{saving ? 'Saving' : 'Save'}</Button>
        <Button size="sm" onClick={onCancel}>Cancel</Button>
        <span className="xsmall muted">Ctrl+Enter saves, Esc cancels. Your text is kept when the document is generated again.</span>
      </div>
    </div>
  );
}

// ---------- export menu ----------
export function ExportMenu({ formats, onPick }: { formats: ExportFormat[]; onPick: (f: ExportFormat) => void }) {
  const [open, setOpen] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (!host.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    document.addEventListener('mousedown', off); document.addEventListener('keydown', esc, true);
    host.current?.querySelector<HTMLButtonElement>('[role=menuitem]')?.focus();
    return () => { document.removeEventListener('mousedown', off); document.removeEventListener('keydown', esc, true); };
  }, [open]);
  return (
    <div className="xmenu-host" ref={host}>
      <Button size="sm" icon="file" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>Export <Icon name="chevronDown" size={12} /></Button>
      {open && (
        <div className="xmenu" role="menu" aria-label="Export formats">
          {formats.map((f) => (
            <button key={f} type="button" role="menuitem" onClick={() => { setOpen(false); onPick(f); }}
              onKeyDown={(e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const items = [...(host.current?.querySelectorAll<HTMLButtonElement>('[role=menuitem]') ?? [])]; const i = items.indexOf(e.currentTarget); items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus(); } }}>
              {FORMAT_LABEL[f]}
              <span className="xsmall muted">{f === 'drawio' ? 'Process flows as editable diagrams' : f === 'xlsx' ? 'Every table as a sheet' : f === 'md' ? 'Plain text for a repository' : f === 'pdf' ? 'With a contents page and page numbers' : 'Editable, with a contents page'}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function SnapshotDialog({ open, onClose, onSave }: { open: boolean; onClose: () => void; onSave: (note: string) => void }) {
  const [note, setNote] = useState('');
  useEffect(() => { if (open) setNote(''); }, [open]);
  return (
    <Dialog open={open} onClose={onClose} title="Save a version" description="A saved version is a read-only copy of the document as it is now. Later edits and regenerations can be compared against it."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" icon="check" onClick={() => onSave(note.trim())} disabled={!note.trim()} disabledReason={note.trim() ? undefined : 'Write a short note so others know why this version was saved.'}>Save version</Button></>}>
      <label className="field"><span className="label">Note</span>
        <textarea className="textarea" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: Sent to the Ledgerline platform team for comment" autoFocus />
      </label>
    </Dialog>
  );
}

// ---------- block-level version compare ----------
function CompareDialog({ projectKey, type, snaps, live, initial, onClose, name }: { projectKey: string; type: DocType; snaps: DocSnapshot[]; live: DocModel; initial: { a: Pick; b: Pick }; onClose: () => void; name: (id?: string) => string }) {
  const [a, setA] = useState<Pick>(initial.a);
  const [b, setB] = useState<Pick>(initial.b);
  const [models, setModels] = useState<Record<string, DocModel>>({ live });
  const [err, setErr] = useState<string>();
  useEffect(() => {
    for (const v of [a, b]) if (v !== 'live' && !models[v]) api.documents.snapshotModel(projectKey, type, v).then((m) => setModels((s) => ({ ...s, [v]: m }))).catch((e) => setErr(messageOf(e)));
  }, [a, b, models, projectKey, type]);
  const A = models[String(a)]; const B = models[String(b)];
  const rows = useMemo(() => {
    if (!A || !B) return undefined;
    const am = new Map(A.blocks.map((x) => [x.id, x])); const bm = new Map(B.blocks.map((x) => [x.id, x]));
    const order = [...B.blocks.map((x) => x.id), ...A.blocks.filter((x) => !bm.has(x.id)).map((x) => x.id)];
    let section = '';
    const out: { id: string; kind: 'added' | 'removed' | 'changed'; before: string; after: string; section: string }[] = [];
    for (const id of order) {
      const x = am.get(id), y = bm.get(id); const h = (y ?? x)!;
      if (h.t === 'h' && h.level === 1) section = blockText(h);
      const tx = x ? blockText(x) : '', ty = y ? blockText(y) : '';
      if (!x) out.push({ id, kind: 'added', before: '', after: ty, section });
      else if (!y) out.push({ id, kind: 'removed', before: tx, after: '', section });
      else if (tx !== ty) out.push({ id, kind: 'changed', before: tx, after: ty, section });
    }
    return out;
  }, [A, B]);
  const label = (v: Pick) => (v === 'live' ? `Version ${live.version} (current)` : `Version ${v}`);
  const opts: Pick[] = ['live', ...snaps.map((s) => s.version)];
  const Sel = ({ v, set, id }: { v: Pick; set: (p: Pick) => void; id: string }) => (
    <select id={id} className="select sm" value={String(v)} onChange={(e) => set(e.target.value === 'live' ? 'live' : Number(e.target.value))}>
      {opts.map((o) => <option key={String(o)} value={String(o)}>{label(o)}{o !== 'live' ? ` · ${snaps.find((s) => s.version === o)?.note?.slice(0, 40) ?? ''}` : ''}</option>)}
    </select>
  );
  return (
    <Dialog open onClose={onClose} wide title="Compare versions" description="Block by block: what was added, removed or reworded between the two versions."
      footer={<Button onClick={onClose}>Close</Button>}>
      <div className="row wrap compare-pick">
        <label htmlFor="cmp-a" className="small">From</label><Sel id="cmp-a" v={a} set={setA} />
        <Icon name="arrowRight" size={14} />
        <label htmlFor="cmp-b" className="small">To</label><Sel id="cmp-b" v={b} set={setB} />
        {a !== 'live' && <span className="xsmall muted">Saved by {name(snaps.find((s) => s.version === a)?.createdBy)}</span>}
      </div>
      {err && <ErrorState compact message={err} />}
      {!rows ? <Loading lines={4} label="Loading both versions" /> : !rows.length ? (
        <p className="muted compare-same">{label(a)} and {label(b)} have the same text.</p>
      ) : (
        <>
          <p className="small compare-sum">{plural(rows.filter((r) => r.kind === 'changed').length, 'block')} reworded, {rows.filter((r) => r.kind === 'added').length} added, {rows.filter((r) => r.kind === 'removed').length} removed.</p>
          <ol className="list-plain compare-list">
            {rows.map((r) => (
              <li key={r.id} className={`compare-row ${r.kind}`}>
                <div className="row"><Tag tone={r.kind === 'added' ? 'green' : r.kind === 'removed' ? 'red' : 'teal'}>{r.kind === 'added' ? 'Added' : r.kind === 'removed' ? 'Removed' : 'Reworded'}</Tag><span className="xsmall muted">{r.section}</span></div>
                {r.kind === 'changed' ? <Diff mode="inline" before={r.before} after={r.after} /> : <p className={`small compare-text ${r.kind}`}>{r.kind === 'added' ? r.after : r.before}</p>}
              </li>
            ))}
          </ol>
        </>
      )}
    </Dialog>
  );
}

