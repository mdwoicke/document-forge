// "Bring in another document" on Change (shared/docchange.ts). The panel takes a file (meeting notes, a transcript, an
// FRD or requirements sheet, a companion guide, a file layout, a current-state flow or a spec template) or a document
// already uploaded, and starts a change. The change view (#/p/KEY/change/doc/:id) walks the person through the same
// steps every time: the ripple or the meeting's proposals inline, the stages that read the document, then the refresh
// that saves new document versions with their deltas. Every state comes from the server, read live.
// Calls in changes-api.ts; wording and pure helpers in changes-logic.ts.
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import type { DocChange, DocChangeSummary, ChangeStep } from '@shared/docchange.ts';
import type { DecisionProposal, DecisionTrail } from '@shared/decisions.ts';
import type { Ripple, SourceDocType, StageId } from '@shared/types.ts';
import { api, messageOf } from '../../api/client.ts';
import { useProject } from '../../store/project.ts';
import { can, useRole, whyNot } from '../../store/session.ts';
import { toast } from '../../store/ui.ts';
import { Button, Callout, Pill, Section } from '../../components/primitives.tsx';
import { Icon } from '../../components/Icon.tsx';
import { ErrorState, Loading } from '../../components/states.tsx';
import { ProposalCard } from '../decisions/DecisionTrail.tsx';
import { decisionsApi } from '../decisions/decisions-api.ts';
import { changesApi } from './changes-api.ts';
import {
  ACCEPT, ACCEPT_WORDS, STATUS_LABEL, STEP_STATE_LABEL, TYPE_CHOICES, TYPE_LABEL, autoTypeLabel, currentStep, effectiveType, guessType,
  iconOf, likelyVersionOf, statusTone, stepTone, stepsDone, typeToSend, typeWord, versionCandidates,
} from './changes-logic.ts';
import '../../styles/changes.css';

const STAGE_NAME: Partial<Record<StageId, string>> = { understand: 'Understand', quality: 'Quality gate', design: 'Design', documents: 'Documents' };
const fmtWhen = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const hashTo = (link: string) => link.replace(/^#/, '');

// =====================================================================================================================
// The panel: bring a document in
// =====================================================================================================================

export function BringInPanel({ projectKey, onClose }: { projectKey: string; onClose: () => void }) {
  const nav = useNavigate();
  const role = useRole();
  const editWhy = can.edit(role) ? undefined : whyNot.edit(role);
  const docs = useProject((s) => s.docs);
  const [file, setFile] = useState<File>();
  const [chosen, setChosen] = useState<SourceDocType | 'auto'>('auto');
  const [versionOf, setVersionOf] = useState('');
  const [existing, setExisting] = useState('');
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState<'upload' | 'existing'>();
  const input = useRef<HTMLInputElement>(null);
  const guess = file ? guessType(file.name) : undefined;
  const type = effectiveType(guess, chosen);
  const candidates = useMemo(() => (file ? versionCandidates(docs, type, file.name) : []), [docs, type, file]);

  const pick = (f?: File) => {
    if (!f) return;
    setFile(f); setChosen('auto');
    setVersionOf(likelyVersionOf(docs, guessType(f.name), f.name) ?? '');
  };
  const choose = (t: SourceDocType | 'auto') => {
    setChosen(t);
    if (file) setVersionOf(likelyVersionOf(docs, effectiveType(guess, t), file.name) ?? '');
  };
  const opened = async (c: DocChange, how: string) => {
    await useProject.getState().refreshDocs();
    toast(`${how} ${c.summary}`, 'green');
    onClose();
    nav(`/p/${projectKey}/change/doc/${c.id}`);
  };
  const upload = async () => {
    if (!file) return;
    setBusy('upload');
    try { await opened(await changesApi.upload(projectKey, file, { type: typeToSend(chosen), versionOf: versionOf || undefined }), 'Brought in.'); }
    catch (e) { toast(messageOf(e), 'red'); setBusy(undefined); }
  };
  const useExisting = async () => {
    if (!existing) return;
    setBusy('existing');
    try { await opened(await changesApi.create(projectKey, existing), 'Started.'); }
    catch (e) { toast(messageOf(e), 'red'); setBusy(undefined); }
  };
  const drop = (e: DragEvent) => { e.preventDefault(); setOver(false); if (!editWhy) pick(e.dataTransfer.files[0]); };

  return (
    <section className="card chg-bring" aria-labelledby="chg-bring-h">
      <div className="chg-bring-head">
        <div>
          <h2 id="chg-bring-h">Bring in another document</h2>
          <p className="small muted">Meeting notes or a transcript, an FRD or requirements sheet, a companion guide, a file layout, a current-state flow or a spec template. The app works out what it can change, and walks you through it to new document versions.</p>
        </div>
        <Button variant="ghost" icon="close" iconOnly aria-label="Close" onClick={onClose} />
      </div>

      <div className={`dropzone${over ? ' over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={drop}>
        <span className="glyph"><Icon name="upload" /></span>
        <div className="grow">
          <b>{file ? file.name : 'Drop a file here'}</b>
          <p className="small muted">{file ? `${Math.max(1, Math.round(file.size / 1024))} KB. Names of people in it are removed before anything is stored.` : `${ACCEPT_WORDS}. Names of people in it are removed before anything is stored.`}</p>
        </div>
        <Button onClick={() => input.current?.click()} disabled={!!busy} disabledReason={editWhy}>{file ? 'Choose another file' : 'Choose a file'}</Button>
        <input ref={input} type="file" hidden accept={ACCEPT} onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
      </div>

      {file && (
        <div className="chg-bring-form">
          <label className="chg-field">
            <span className="small">What it is</span>
            <select className="select" value={chosen} onChange={(e) => choose(e.target.value as SourceDocType | 'auto')}>
              <option value="auto">{autoTypeLabel(guess)}</option>
              {TYPE_CHOICES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
            </select>
          </label>
          <label className="chg-field">
            <span className="small">New document or a new version</span>
            <select className="select" value={versionOf} onChange={(e) => setVersionOf(e.target.value)}>
              <option value="">New document</option>
              {candidates.map((d) => <option key={d.id} value={d.id}>New version of: {d.name} (now version {d.currentVersion})</option>)}
            </select>
          </label>
          <div className="row wrap chg-bring-go">
            <Button variant="primary" icon="upload" onClick={() => void upload()} disabled={!!busy} disabledReason={editWhy}>{busy === 'upload' ? 'Bringing it in…' : 'Bring it in'}</Button>
            <span className="small muted">{versionOf ? 'It is compared with the version before it.' : type ? `Added as a new document: ${typeWord(type)}.` : 'The app reads it to decide what it is.'}</span>
          </div>
        </div>
      )}

      <div className="chg-bring-existing">
        <span className="small muted">Or use a document already uploaded</span>
        <div className="row wrap">
          <select className="select" aria-label="A document already uploaded" value={existing} onChange={(e) => setExisting(e.target.value)}>
            <option value="">Choose a document</option>
            {docs.map((d) => <option key={d.id} value={d.id}>{d.name} ({TYPE_LABEL[d.docType]}, version {d.currentVersion})</option>)}
          </select>
          <Button onClick={() => void useExisting()} disabled={!existing || !!busy} disabledReason={editWhy}>{busy === 'existing' ? 'Starting…' : 'Start the change'}</Button>
        </div>
      </div>
    </section>
  );
}

// =====================================================================================================================
// The change view
// =====================================================================================================================

type RenderRipple = (r: Ripple, onChanged: (r: Ripple) => void) => ReactNode;

export function ChangeDetail({ projectKey, id, renderRipple }: { projectKey: string; id: string; renderRipple: RenderRipple }) {
  const nav = useNavigate();
  const role = useRole();
  const editWhy = can.edit(role) ? undefined : whyNot.edit(role);
  const [c, setC] = useState<DocChange>();
  const [err, setErr] = useState<string>();
  const [ripple, setRipple] = useState<Ripple>();
  const [proposals, setProposals] = useState<DecisionProposal[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const got = await changesApi.get(projectKey, id);
      setC(got); setErr(undefined);
      if (got.rippleId) api.change.ripple(projectKey, got.rippleId).then(setRipple, () => setRipple(undefined));
      if (got.proposalIds?.length) {
        const ids = new Set(got.proposalIds);
        decisionsApi.trail(projectKey).then((t) => setProposals(t.proposals.filter((p) => ids.has(p.id))), () => setProposals([]));
      }
    } catch (e) { setErr(messageOf(e)); }
  }, [projectKey, id]);
  useEffect(() => { void load(); }, [load]);
  // steps done elsewhere in the app (a stage approved, a refresh saved) show here when the person comes back to it.
  // No timer: working out the refresh renders every document, so it is asked for only when someone looks.
  useEffect(() => {
    const again = () => { if (document.visibilityState === 'visible') void load(); };
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, [load]);

  if (err) return <ErrorState title="This change could not be loaded" message={err} onRetry={() => void load()} />;
  if (!c) return <Loading variant="page" label="Loading the change" />;

  const onTrail = (t: DecisionTrail) => { const ids = new Set(c.proposalIds ?? []); setProposals(t.proposals.filter((p) => ids.has(p.id))); void load(); };
  const readNow = async () => {
    setBusy(true);
    try { await decisionsApi.read(projectKey, c.doc.id); await load(); } catch (e) { toast(messageOf(e), 'red'); } finally { setBusy(false); }
  };
  const close = async () => {
    setBusy(true);
    try { const r = await changesApi.close(projectKey, c.id); setC(r); toast(r.status === 'done' ? 'Closed as done.' : 'Closed. Nothing was undone; the document stays uploaded.', 'neutral'); }
    catch (e) { toast(messageOf(e), 'red'); } finally { setBusy(false); }
  };
  const cur = currentStep(c.steps);
  const allDone = c.steps.every((s) => s.state === 'done' || s.state === 'skipped');

  const action = (s: ChangeStep): ReactNode => {
    if (s.kind === 'review-ripple' || s.kind === 'regenerate-stale') {
      return ripple ? <Button size="sm" icon="change" onClick={() => document.getElementById('chg-ripple')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>Show the ripple</Button> : null;
    }
    if (s.kind === 'accept-decisions') {
      if (s.progress?.startsWith('Not read yet')) return <Button size="sm" variant="primary" icon="refresh" onClick={() => void readNow()} disabled={busy} disabledReason={editWhy}>Read it now</Button>;
      return s.link ? <Button size="sm" variant="ghost" onClick={() => nav(hashTo(s.link!))}>Open the decision trail</Button> : null;
    }
    if (s.kind === 'rerun-stage' && s.link) return <Button size="sm" variant={s.state === 'ready' || s.state === 'in-progress' ? 'primary' : 'default'} icon="play" onClick={() => nav(hashTo(s.link!))}>Open {STAGE_NAME[s.stage!] ?? s.stage}</Button>;
    if (s.kind === 'refresh-documents' && s.link) return <Button size="sm" variant={s.state === 'ready' ? 'primary' : 'default'} icon="refresh" onClick={() => nav(hashTo(s.link!))}>{s.state === 'done' ? 'See the new versions' : 'Open Refresh documents'}</Button>;
    return null;
  };

  return (
    <div className="chg-detail">
      <button type="button" className="linklike small chg-back" onClick={() => nav(`/p/${projectKey}/change`)}>← All changes</button>
      <header className="chg-head">
        <span className="chg-head-icon"><Icon name={iconOf(c.doc.type, c.route)} /></span>
        <div className="chg-head-main">
          <span className="eyebrow">Change from a document · {fmtWhen(c.createdAt)} · {c.createdBy}</span>
          <h1>{c.doc.name}</h1>
          <div className="row wrap chg-head-tags">
            <Pill tone="neutral" dot={false}>{TYPE_LABEL[c.doc.type]}</Pill>
            <Pill tone="neutral" dot={false}>{c.doc.isNewVersion ? `Version ${c.doc.version}` : 'New document'}</Pill>
            <Pill tone={statusTone(c.status)}>{STATUS_LABEL[c.status]}</Pill>
            <span className="small muted">{stepsDone(c.steps)}</span>
          </div>
          <p className="chg-summary">{c.summary}</p>
        </div>
        {c.status === 'open' && <Button variant="ghost" onClick={() => void close()} disabled={busy} disabledReason={editWhy}>{allDone ? 'Mark as done' : 'Close this change'}</Button>}
      </header>
      {c.notice && <Callout tone="amber" icon="alert">{c.notice}</Callout>}
      {c.closedAt && <p className="small muted">Closed {fmtWhen(c.closedAt)}{c.closeReason ? `: ${c.closeReason}` : '.'}</p>}

      <Section title="Steps" aside={<span className="small">Each step reads the project as it stands: a step done elsewhere in the app shows done here. <button type="button" className="linklike small" onClick={() => void load()}>Check again</button></span>}>
        <ol className="chg-steps">
          {c.steps.map((s, i) => (
            <li key={`${s.kind}-${s.stage ?? ''}`} className={`chg-step ${s.state}${i === cur ? ' current' : ''}`} aria-current={i === cur ? 'step' : undefined}>
              <span className="chg-mark" aria-hidden="true">{s.state === 'done' ? <Icon name="check" size={14} /> : i + 1}</span>
              <div className="chg-step-body">
                <div className="chg-step-top">
                  <b className="chg-step-title">{s.title}</b>
                  <Pill tone={stepTone(s.state)}>{STEP_STATE_LABEL[s.state]}</Pill>
                  {s.progress && <span className="small chg-progress">{s.progress}</span>}
                  <span className="spacer" />
                  {action(s)}
                </div>
                <p className="small muted chg-step-detail">{s.detail}</p>
                {s.kind === 'accept-decisions' && proposals.length > 0 && (
                  <ul className="dt-cards chg-proposals">
                    {[...proposals].sort((a, b) => Number(a.status !== 'proposed') - Number(b.status !== 'proposed')).map((p) => (
                      <li key={p.id}><ProposalCard projectKey={projectKey} p={p} editReason={editWhy} onTrail={onTrail} /></li>
                    ))}
                  </ul>
                )}
              </div>
            </li>
          ))}
        </ol>
      </Section>

      {ripple && (
        <section id="chg-ripple" className="chg-ripple" aria-label="The ripple">
          <h2 className="chg-sub">The ripple</h2>
          {renderRipple(ripple, (r) => { setRipple(r); void load(); })}
        </section>
      )}

      <Section title="Affected documents" aside={<span className="small">{c.affected.some((a) => a.expected) ? 'Marked “expected” until the refresh can show the real list.' : 'From the refresh: the documents that changed.'}</span>}>
        {c.affected.length ? (
          <ul className="chg-affected">
            {c.affected.map((a) => (
              <li key={a.type} className={a.expected ? 'expected' : ''}>
                <Icon name="doc" size={16} />
                <span className="chg-affected-title">{a.title}</span>
                {a.expected && <Pill tone="quiet" dot={false}>expected</Pill>}
                <span className="small muted chg-affected-why">{a.why}</span>
              </li>
            ))}
          </ul>
        ) : <p className="small muted">No document is affected yet.</p>}
      </Section>
    </div>
  );
}

// =====================================================================================================================
// A change in the Change history
// =====================================================================================================================

export function ChangeHistoryRow({ c, onOpen }: { c: DocChangeSummary; onOpen: () => void }) {
  return (
    <button type="button" className="rp-hist chg-hist" onClick={onOpen}>
      <span className="num small">{fmtWhen(c.createdAt)}</span>
      <Icon name={iconOf(c.doc.type, c.route)} size={16} />
      <span className="grow ellipsis small"><b>{c.doc.name}</b>: {c.summary}</span>
      <Pill tone={statusTone(c.status)}>{STATUS_LABEL[c.status]}</Pill>
    </button>
  );
}
