// Stage 1, Intake: "What I read". Upload, detected type (changeable), parse warnings, outline,
// sentence count and the scrub report, then the confirmation gate.
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { SourceDocType, SourceDocVersion, ScrubFinding } from '@shared/types.ts';
import { api, inUseItems, messageOf } from '../../api/client.ts';
import type { SourceDocWithSignals, DetectionSignal, Detection } from '../../api/contract.ts';
import { useProject, useStage } from '../../store/project.ts';
import { can, useRole, whyNot } from '../../store/session.ts';
import { toast } from '../../store/ui.ts';
import { Button, Callout, Meter, PageHead, Section, Stat, Tag, plural } from '../../components/primitives.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import { Icon } from '../../components/Icon.tsx';
import { GateFooter } from '../../shell/Gate.tsx';
import { DeleteDialog } from '../../components/DeleteDialog.tsx';
import { useTrace } from '../../store/trace.ts';
import { DocViewer } from './DocViewer.tsx';
import { RegisterTick, useRegisterIntake } from '../register/RegisterTick.tsx';

export const DOC_TYPE_LABEL: Record<SourceDocType, string> = {
  brd: 'Business requirements (BRD)', frd: 'Functional requirements (FRD)', 'requirements-sheet': 'Requirements spreadsheet', 'spec-template': 'Specification template',
  'file-layout': 'File layout', 'current-state-flow': 'Current-state flow', 'companion-guide': 'Companion guide', 'meeting-notes': 'Meeting notes', other: 'Other',
};
const SCRUB_LABEL: Record<ScrubFinding['category'], string> = {
  ssn: 'Social security numbers', phone: 'Phone numbers', email: 'Email addresses', dob: 'Dates of birth', 'member-id': 'Member or subscriber ids', mrn: 'Medical record numbers',
  name: 'Personal names', address: 'Street addresses', npi: 'Provider numbers (NPI)', account: 'Account numbers', ip: 'IP addresses',
};
const ACCEPT = '.docx,.pdf,.xlsx,.md,.txt,.csv,.drawio,.vsdx,.vtt,.srt';

export default function IntakeScreen() {
  const { key = '' } = useParams();
  const nav = useNavigate();
  const role = useRole();
  const st = useStage('intake');
  const docs = useProject((s) => s.docs);
  const [versions, setVersions] = useState<Record<string, SourceDocVersion | 'error'>>({});
  const [over, setOver] = useState(false);
  const [uploading, setUploading] = useState<string[]>([]);
  const [loadErr, setLoadErr] = useState<string>();
  const [loaded, setLoaded] = useState(false);
  const [deleting, setDeleting] = useState<SourceDocWithSignals>();
  const [viewing, setViewing] = useState<{ doc: SourceDocWithSignals; at?: number }>();
  const input = useRef<HTMLInputElement>(null);
  const versionInput = useRef<HTMLInputElement>(null);
  const editReason = can.edit(role) ? undefined : whyNot.edit(role);
  const reg = useRegisterIntake(key, editReason);

  const refresh = async () => {
    try { setLoadErr(undefined); await useProject.getState().refreshDocs(); setLoaded(true); }
    catch (e) { setLoadErr(messageOf(e)); }
  };
  useEffect(() => { void refresh(); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    for (const d of docs) {
      const k = `${d.id}:${d.currentVersion}`;
      if (versions[k]) continue;
      api.intake.version(key, d.id, d.currentVersion).then((v) => setVersions((m) => ({ ...m, [k]: v }))).catch(() => setVersions((m) => ({ ...m, [k]: 'error' })));
    }
  }, [docs, key]); // eslint-disable-line react-hooks/exhaustive-deps

  const upload = async (files: File[], docId?: string) => {
    if (!files.length) return;
    if (reg.on && !docId) { void reg.send(files); return; } // ticked: the requirements register lane, never the ordinary upload
    if (editReason) { toast(editReason); return; }
    setUploading(files.map((f) => f.name));
    try {
      const out = await api.intake.upload(key, files, { docId });
      await useProject.getState().refreshDocs();
      await useProject.getState().refreshStages();
      const primary = docs.find((d) => d.primary);
      if (docId && primary && docId === primary.id) {
        toast(`Version ${out[0]?.currentVersion ?? ''} of ${primary.name} was read. Review what changed and what it affects.`, 'neutral');
        nav(`/p/${key}/change`);
        return;
      }
      toast(`${plural(out.length, 'document')} read. Check the detected types below.`, 'green');
    } catch (e) { toast(`The upload did not finish. ${messageOf(e)}`, 'red'); }
    finally { setUploading([]); }
  };
  const onDrop = (e: DragEvent) => { e.preventDefault(); setOver(false); void upload(Array.from(e.dataTransfer.files)); };

  const setType = async (d: SourceDocWithSignals, docType: SourceDocType) => {
    try { await api.intake.updateDoc(key, d.id, { docType }); await useProject.getState().refreshDocs(); toast(`${d.name} is now treated as ${DOC_TYPE_LABEL[docType]}.`, 'neutral'); }
    catch (e) { toast(messageOf(e), 'red'); }
  };
  const makePrimary = async (d: SourceDocWithSignals) => {
    try { await api.intake.updateDoc(key, d.id, { primary: true }); await useProject.getState().refreshDocs(); toast(`${d.name} now drives the requirements.`, 'neutral'); }
    catch (e) { toast(messageOf(e), 'red'); }
  };

  const primary = docs.find((d) => d.primary);
  const vs = docs.map((d) => versions[`${d.id}:${d.currentVersion}`]).filter((v): v is SourceDocVersion => !!v && v !== 'error');
  const sentences = vs.reduce((n, v) => n + v.sentenceCount, 0);
  const masked = vs.reduce((n, v) => n + v.scrub.findings.length, 0);
  const warnings = vs.reduce((n, v) => n + v.parseWarnings.length, 0);

  return (
    <>
      <PageHead eyebrow="Stage 1 · Intake" title="What I read"
        lede="Before anything is generated, check that every document was read as the right kind of document, that the outline looks right, and that personal details were masked." />

      <div className={`dropzone ${over ? 'over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={onDrop}>
        <span className="glyph"><Icon name="upload" /></span>
        <div className="grow">
          <b>{uploading.length ? `Reading ${uploading.join(', ')}…` : 'Drop documents here'}</b>
          <p className="muted small">The BRD or FRD, plus any file layouts, current-state flows, meeting notes or a specification template. Word, PDF, Excel, Markdown, text, CSV, draw.io and Visio, and meeting transcripts (.vtt, .srt). Personal details and staff names are masked before anything else sees the text.</p>
        </div>
        <input ref={input} type="file" multiple accept={ACCEPT} className="sr-only" id="intake-files" onChange={(e) => { void upload(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
        <Button variant={docs.length ? 'default' : 'primary'} icon="upload" onClick={() => input.current?.click()} disabledReason={editReason} disabled={!!uploading.length}>Choose files</Button>
      </div>
      <RegisterTick on={reg.on} onChange={reg.setOn} editReason={editReason} busy={reg.busy} />

      {loadErr && <ErrorState title="The documents could not be loaded" message={loadErr} onRetry={refresh} />}
      {!loadErr && !loaded && !docs.length && <Loading variant="cards" lines={2} label="Loading documents" />}
      {!loadErr && loaded && !docs.length && (
        <Empty icon="doc" title="No documents yet" why="Intake reads the source documents and shows what it understood before any requirement is drafted. Start with the BRD or FRD; the other files are optional context." />
      )}

      {docs.length > 0 && (
        <>
          <div className="stats" style={{ margin: '24px 0' }}>
            <Stat value={docs.length} label="documents" />
            <Stat value={sentences} label="sentences read" />
            <Stat value={masked} label="personal details masked" />
            <Stat value={warnings} label="reading warnings" />
          </div>
          {docs.some((d) => d.docType === 'meeting-notes') && (
            <p className="row wrap small" style={{ gap: 8, margin: '0 0 16px' }}>
              <Icon name="thread" />
              <span>{plural(docs.filter((d) => d.docType === 'meeting-notes').length, 'meeting record')} uploaded. The decision trail can read {docs.filter((d) => d.docType === 'meeting-notes').length === 1 ? 'it' : 'them'} for answers, changed values and points left open.</span>
              <Button size="sm" icon="arrowRight" onClick={() => nav(`/p/${key}/decisions`)}>See what the meetings decided</Button>
            </p>
          )}
          {!primary && <Callout tone="amber"><b>Which document drives the requirements?</b> None of these was recognised as a BRD or FRD. Mark the right one as primary below.</Callout>}
          <Section title="Documents" aside="Primary first">
            <input ref={versionInput} type="file" accept={ACCEPT} className="sr-only" aria-label="Upload a new version of the primary document"
              onChange={(e) => { const f = Array.from(e.target.files ?? []); e.target.value = ''; if (primary) void upload(f, primary.id); }} />
            {[...docs].sort((a, b) => Number(b.primary) - Number(a.primary)).map((d) => (
              <DocCard key={d.id} doc={d} version={versions[`${d.id}:${d.currentVersion}`]} editReason={editReason}
                onType={(t) => setType(d, t)} onPrimary={() => makePrimary(d)} onNewVersion={() => versionInput.current?.click()} onView={(at) => setViewing({ doc: d, at })} onDelete={editReason ? undefined : () => setDeleting(d)} />
            ))}
          </Section>
          <DocViewer projectKey={key} doc={viewing?.doc} startAt={viewing?.at} onClose={() => setViewing(undefined)} />
          <DeleteDialog open={!!deleting} title={deleting ? `Delete ${deleting.name}` : 'Delete the document'} confirmLabel="Delete the document"
            onClose={() => setDeleting(undefined)}
            onConfirm={async () => {
              const d = deleting!;
              await api.intake.deleteDoc(key, d.id);
              setDeleting(undefined);
              await useProject.getState().refreshDocs(); void useProject.getState().refreshStages();
              toast(`${d.name} was deleted with all ${plural(d.currentVersion, 'version')}.`, 'neutral');
            }}
            onRefused={(e) => { const items = inUseItems(e); return items.length ? <InUse message={messageOf(e)} items={items} onShow={(id) => { setDeleting(undefined); void useTrace.getState().select(id); }} /> : undefined; }}>
            {deleting && <p className="small">{deleting.name}, {plural(deleting.currentVersion, 'version')}. The file, its sentences and its scrub report are deleted. A document that items still cite cannot be deleted; remove those items first.</p>}
          </DeleteDialog>
        </>
      )}

      <GateFooter stage="intake" approveLabel="Confirm what I read"
        what={primary ? `Confirm that ${primary.name} and ${plural(docs.length - 1, 'other document')} were read correctly` : 'Upload the BRD or FRD to continue'}
        summary={docs.length ? `${plural(docs.length, 'document')} · ${sentences} sentences · ${plural(masked, 'personal detail')} masked · ${plural(warnings, 'reading warning')}` : undefined}
        blockedReason={!primary ? 'Mark one document as the primary BRD or FRD first.' : st?.state === 'ready' && !docs.length ? 'Upload a document first.' : undefined} />
    </>
  );
}

/** The refusal for a document still in use: the message, then the items on request, each one opening its trace. */
function InUse({ message, items, onShow }: { message: string; items: string[]; onShow: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="stack" style={{ gap: 8 }}>
      <span>{message}</span>
      {!open ? <span><Button size="sm" onClick={() => setOpen(true)}>Show the items</Button></span> : (
        <ul className="list-plain row wrap" style={{ gap: 6 }} aria-label="Items that cite this document">
          {items.slice(0, 60).map((id) => <li key={id}><Button size="sm" variant="ghost" onClick={() => onShow(id)} title={`Trace ${id}`}><span className="mono">{id}</span></Button></li>)}
          {items.length > 60 && <li className="small muted">and {items.length - 60} more</li>}
        </ul>
      )}
    </div>
  );
}

function DocCard({ doc, version, editReason, onType, onPrimary, onNewVersion, onView, onDelete }: { onView: (at?: number) => void; doc: SourceDocWithSignals; version?: SourceDocVersion | 'error'; editReason?: string; onType: (t: SourceDocType) => void; onPrimary: () => void; onNewVersion: () => void; onDelete?: () => void }) {
  const [outlineOpen, setOutlineOpen] = useState(doc.primary);
  const conf = Math.round(doc.docTypeConfidence * 100);
  const v = version && version !== 'error' ? version : undefined;
  // The server puts detection signals on the version; the list may carry them too.
  const signals: DetectionSignal[] = doc.signals?.length ? doc.signals : ((v as (SourceDocVersion & { detection?: Detection }) | undefined)?.detection?.signals ?? []);
  const lowConf = doc.docTypeConfidence < 0.6;
  return (
    <article className="card doc-card" aria-labelledby={`doc-${doc.id}`}>
      <header className="card-head">
        <Icon name="file" />
        <h3 id={`doc-${doc.id}`} className="ellipsis" title={doc.name}><button type="button" className="doc-open" onClick={() => onView()} title={`Read ${doc.name}`}>{doc.name}</button></h3>
        <Tag>{doc.format}</Tag>
        <span className="id">v{doc.currentVersion}</span>
        <Button size="sm" icon="doc" onClick={() => onView()} aria-label={`View ${doc.name}`} title="Read the text as it was read, with every sentence numbered">View</Button>
        {doc.primary ? <Tag>primary</Tag> : <Button size="sm" variant="ghost" onClick={onPrimary} disabledReason={editReason}>Make primary</Button>}
        {doc.primary && <Button size="sm" icon="upload" onClick={onNewVersion} disabledReason={editReason} title="Upload a new version; the Change screen then shows what it affects">New version</Button>}
        {onDelete && <Button size="sm" variant="ghost" icon="trash" iconOnly aria-label={`Delete ${doc.name}`} title={`Delete ${doc.name}`} onClick={onDelete} />}
      </header>
      <div className="doc-grid">
        <div className="stack">
          <div className="doc-type">
            <label className="eyebrow" htmlFor={`type-${doc.id}`}>Detected type</label>
            <div className="row wrap">
              <select id={`type-${doc.id}`} className="select sm" style={{ width: 'auto', minWidth: 240 }} value={doc.docType} onChange={(e) => onType(e.target.value as SourceDocType)} disabled={!!editReason} title={editReason}>
                {Object.entries(DOC_TYPE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
              <Meter value={conf} label={`Confidence in the detected type: ${conf} percent`} width={140} />
              {lowConf && <span className="tag amber">check the type</span>}
            </div>
            {signals.length ? (
              <ul className="signals list-plain">
                {signals.map((s) => typeof s === 'string'
                  ? <li key={s}>{s}</li>
                  : <li key={s.label}><span className="num muted">+{Math.round(s.weight * 100)}</span> {s.label}</li>)}
              </ul>
            ) : <p className="muted small">No detection signals were reported for this document.</p>}
          </div>
          {version === 'error' && <Callout tone="red">The details of this version could not be loaded. Reload the page to try again.</Callout>}
          {!version && <Loading lines={2} label="Loading document details" />}
          {v && (
            <>
              <dl className="dl">
                <dt>Sentences</dt><dd className="num">{v.sentenceCount}</dd>
                <dt>Uploaded</dt><dd>{(v as { uploadedByName?: string }).uploadedByName ?? v.uploadedBy}, {new Date(v.uploadedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</dd>
                <dt>Size</dt><dd className="num">{(v.bytes / 1024).toFixed(1)} KB</dd>
              </dl>
              {v.parseWarnings.length > 0 && (
                <div className="callout" role="note"><Icon name="info" /><div><b>{plural(v.parseWarnings.length, 'thing')} to know about how this was read</b><ul className="tight-list">{v.parseWarnings.map((w) => <li key={w}>{w}</li>)}</ul></div></div>
              )}
              <div>
                <button type="button" className="disclosure" aria-expanded={outlineOpen} onClick={() => setOutlineOpen(!outlineOpen)}>
                  <Icon name={outlineOpen ? 'chevronDown' : 'chevronRight'} /> Outline <span className="muted num">{v.outline.length} sections</span>
                </button>
                {outlineOpen && (
                  <ol className="outline list-plain">
                    {v.outline.map((o) => <li key={o.id} style={{ paddingLeft: (o.level - 1) * 16 }}><span className="num muted">{o.number && !o.title.startsWith(o.number.replace(/\.$/, '')) ? o.number : ''}</span> <button type="button" className="doc-open" onClick={() => onView(o.firstSentence)} title={`Read this section of ${doc.name}`}>{o.title}</button> <span className="muted num xsmall">S-{o.firstSentence}–{o.lastSentence}</span></li>)}
                  </ol>
                )}
              </div>
            </>
          )}
        </div>
        <div>{v && <ScrubReport v={v} />}</div>
      </div>
    </article>
  );
}

function ScrubReport({ v }: { v: SourceDocVersion }) {
  const f = v.scrub.findings;
  if (!f.length) return (
    <div className="scrub">
      <span className="eyebrow">Scrub report</span>
      <Callout tone="green"><b>Nothing personal was found.</b> No numbers, names, addresses or contact details matched the personal-data patterns, so the text is used as written.</Callout>
      <p className="muted small">Automatic scrubbing catches identifiers, dates, phones, e-mails and labelled names. Unlabelled names may remain: check before running a live model.</p>
    </div>
  );
  const cats = Object.entries(v.scrub.counts).sort((a, b) => b[1] - a[1]);
  return (
    <div className="scrub">
      <span className="eyebrow">Scrub report</span>
      <p className="small">{plural(f.length, 'personal detail')} {f.length === 1 ? 'was' : 'were'} replaced with placeholders. The model and every screen see only the placeholders; the original file is not kept.</p>
      <p className="muted small">Automatic scrubbing catches identifiers, dates, phones, e-mails and labelled names. Unlabelled names may remain: check before running a live model.</p>
      <table className="table scrub-table" aria-label="Personal details masked, by category">
        <thead><tr><th scope="col">Category</th><th scope="col" className="num">Found</th><th scope="col">Masked preview</th></tr></thead>
        <tbody>
          {cats.map(([cat, n]) => {
            const ex = f.filter((x) => x.category === cat);
            return (
              <tr key={cat}>
                <td>{SCRUB_LABEL[cat as ScrubFinding['category']] ?? cat}</td>
                <td className="num">{n}</td>
                <td>{ex.slice(0, 2).map((x) => <div key={x.placeholder} className="mono small"><span className="muted">S-{x.sentenceIdx}</span> {x.preview}<span className="ph">→ {x.placeholder}</span></div>)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
