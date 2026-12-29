// Source panel: the primary document as addressable sentence spans (S-n). Docked right, folds to a
// strip with `]`, resizable by drag or with the arrow keys on its edge. It never overlays the work.
// When a trace is focused it scrolls to the cited sentences: the focused citation is underlined in
// teal, the other citations get a quiet tint. Clicking a sentence picks it; the current screen may
// offer an action for a picked sentence (registered as ui action "source.sentence").
import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as RPointerEvent } from 'react';
import type { ScrubReport, Sentence, StaffNameStatus } from '@shared/types.ts';
import { useProject } from '../store/project.ts';
import { api } from '../api/client.ts';
import { useTrace } from '../store/trace.ts';
import { useUi } from '../store/ui.ts';
import { Button } from '../components/primitives.tsx';
import { Loading } from '../components/states.tsx';
import { Icon } from '../components/Icon.tsx';
import { sentenceLabel } from '../lib/stages.ts';
import { useSourceFolded } from '../present/store.ts';
import { useRegisterMode } from '../screens/register/register-mode.ts';
import { registerSourceLines } from '../screens/register/register-shell-logic.ts';

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Staff names: removed with scrub profile 2 (unless the stakeholder reader failed on the version); the sample is pinned
 * to profile 1; older uploads, and any version with no profile recorded, were scrubbed with profile 1.
 */
function staffStatus(scrub?: ScrubReport): StaffNameStatus {
  if ((scrub?.profile ?? 1) >= 2) return scrub?.staffCaptureFailed ? 'failed' : 'removed';
  return scrub?.pinnedFor === 'sample' ? 'sample' : 'not-removed';
}
function staffLabel(scrub?: ScrubReport): string {
  const st = staffStatus(scrub);
  if (st !== 'removed') return 'scrubbed text, staff names not removed';
  const n = scrub?.staffNamesReplaced;
  return n === undefined ? 'scrubbed text, staff names removed' : `scrubbed text, staff names removed (${n} replaced)`;
}
const STAFF_NOTE: Record<StaffNameStatus, string> = {
  removed: '',
  'not-removed': 'Staff names were not removed for this document; it was uploaded before name removal was added. Upload it again to apply it.',
  failed: 'Staff names were not removed for this document: the stakeholder reader failed on it, so names it would have found are still in the text. Upload it again to retry.',
  sample: 'This is the shipped synthetic sample. It is pinned to the earlier scrub rules so its recorded model calls replay offline; its names are invented.',
};

export function SourcePanel() {
  const folded = useSourceFolded();
  const width = useUi((s) => s.sourceWidth);
  const toggle = useUi((s) => s.toggleSource);
  const picked = useUi((s) => s.pickedSentence);
  const sentenceAction = useUi((s) => s.actions['source.sentence']);
  const { key, docs, primary, primaryVersion, sentences: primarySentences, sentencesLoading } = useProject();
  // When the focused citation is in another document, or in another version of this one (a new version uploaded
  // but its ripple not yet approved), the panel shows that document instead, with a way back.
  const [other, setOther] = useState<{ docId: string; version: number; name: string; fileName?: string; sentences: Sentence[]; scrub?: ScrubReport }>();
  const sentences = other?.sentences ?? primarySentences;
  const cited = useTrace((s) => s.trace?.sentences);
  const focusSentence = useTrace((s) => s.focusSentence);
  const traceFocus = useTrace((s) => s.focusId);
  const body = useRef<HTMLDivElement>(null);
  const citedSet = useMemo(() => new Set((cited ?? []).map((s) => s.id)), [cited]);
  // a register project has no primary document: the pane names the register workbook and where rows are cited
  const registerSummary = useRegisterMode(key ?? '').summary;
  const reg = primary ? undefined : registerSourceLines(registerSummary);

  useEffect(() => { if (!traceFocus) setOther(undefined); }, [traceFocus]);
  useEffect(() => {
    if (!focusSentence || !key) return;
    if (primarySentences.some((s) => s.id === focusSentence)) { setOther(undefined); return; }
    if (other?.sentences.some((s) => s.id === focusSentence)) return;
    const s = cited?.find((x) => x.id === focusSentence);
    if (!s) return;
    const doc = docs.find((d) => d.id === s.docId);
    const version = Number(/_v(\d+)$/.exec(s.docVersionId)?.[1] ?? doc?.currentVersion ?? 0);
    if (!version) return;
    let live = true;
    api.intake.sentences(key, s.docId, version).then((list) => { if (live) setOther({ docId: s.docId, version, name: doc?.name ?? s.docId, sentences: list }); }, () => undefined);
    api.intake.version(key, s.docId, version).then((v) => { if (live) setOther((o) => (o && o.docId === s.docId && o.version === version ? { ...o, scrub: v.scrub, fileName: v.fileName } : o)); }, () => undefined);
    return () => { live = false; };
  }, [focusSentence, cited, key, docs, primarySentences, other]);

  // scroll to the focused citation whenever the trace changes (or the document holding it has loaded)
  useEffect(() => {
    if (!focusSentence || folded) return;
    const el = body.current?.querySelector<HTMLElement>(`[data-sid="${CSS.escape(focusSentence)}"]`);
    el?.scrollIntoView({ block: 'center', behavior: reduced() ? 'auto' : 'smooth' });
  }, [focusSentence, traceFocus, folded, sentences]);

  const sections = useMemo(() => {
    const out: { title: string; items: Sentence[] }[] = [];
    for (const s of sentences) {
      const t = s.sectionPath[0] ?? '';
      if (!out.length || out[out.length - 1].title !== t) out.push({ title: t, items: [] });
      out[out.length - 1].items.push(s);
    }
    return out;
  }, [sentences]);

  // --- resize ---
  const startDrag = (e: RPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const app = document.querySelector('.app'); app?.classList.add('resizing');
    const move = (ev: PointerEvent) => useUi.getState().setSourceWidth(window.innerWidth - ev.clientX);
    const up = () => { app?.classList.remove('resizing'); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  const keyResize = (e: KeyboardEvent) => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); useUi.getState().setSourceWidth(width + 24); }
    if (e.key === 'ArrowRight') { e.preventDefault(); useUi.getState().setSourceWidth(width - 24); }
  };

  // the scrub report of the document shown: says whether staff names were removed before model calls
  const shownScrub = other ? other.scrub : primaryVersion?.scrub;
  const shownName = other ? (other.fileName ?? other.name) : (primaryVersion?.fileName ?? primary?.name);

  const pick = (s: Sentence) => {
    useUi.getState().set({ pickedSentence: { id: s.id, text: s.text } });
    useTrace.getState().focusCitation(s.id);
  };

  const renderSentence = (s: Sentence) => {
    const cls = ['sent', citedSet.has(s.id) && 'cited', s.id === focusSentence && citedSet.has(s.id) && 'focused', picked?.id === s.id && 'picked'].filter(Boolean).join(' ');
    return (
      <span key={s.id} className={cls} data-sid={s.id} tabIndex={0} role="button"
        aria-label={`${sentenceLabel(s.id)}: ${s.text}${citedSet.has(s.id) ? ' (cited by the focused item)' : ''}`}
        aria-pressed={picked?.id === s.id}
        onClick={() => pick(s)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(s); } }}>
        <span className="sid" aria-hidden="true">{sentenceLabel(s.id)}</span>{s.text}{' '}
      </span>
    );
  };

  return (
    <aside className={`source ${folded ? 'folded' : ''}`} aria-label="Source document">
      {!folded && <div className="source-resize" role="separator" aria-orientation="vertical" aria-label="Resize the source panel" aria-valuenow={width} aria-valuemin={300} aria-valuemax={640} tabIndex={0} onPointerDown={startDrag} onKeyDown={keyResize} />}
      <div className="source-strip">
        <Button variant="ghost" iconOnly icon="panelRight" aria-label="Open the source panel (])" onClick={() => toggle(true)} />
        <span className="vlabel">Source</span>
        {citedSet.size > 0 && <span className="hits" title={`${citedSet.size} cited sentences`}>{citedSet.size}</span>}
      </div>
      <div className="source-head">
        <Icon name="doc" />
        <div className="t">
          {/* the file of the version shown: version 2 shows version 2's file name, not the first upload's */}
          <b title={shownName ?? reg?.title}>{shownName ?? reg?.title ?? 'No primary document yet'}</b>
          <span>{other
            ? <>Version {other.version} · cited by the trace · <button type="button" className="linkish" style={{ padding: 0, border: 0, background: 'none', color: 'inherit', font: 'inherit', textDecoration: 'underline', cursor: 'pointer' }} onClick={() => setOther(undefined)}>Back to {other.docId === primary?.id ? `version ${primary?.currentVersion}` : 'the primary document'}</button></>
            : primaryVersion ? <>Version {primaryVersion.version} · <span className="num">{primaryVersion.sentenceCount}</span> sentences · {staffStatus(primaryVersion.scrub) === 'removed' ? staffLabel(primaryVersion.scrub) : 'scrubbed text'}</> : reg ? reg.line : 'Upload a BRD or FRD in Intake'}</span>
          {/* one quiet line that opens to the reason, instead of a paragraph on every page */}
          {shownScrub && staffStatus(shownScrub) !== 'removed' && (
            <details className="source-staff xsmall">
              <summary><Icon name="info" size={12} /> Staff names kept in this text</summary>
              <span role="note" className="muted">{STAFF_NOTE[staffStatus(shownScrub)]}</span>
            </details>
          )}
        </div>
        <Button variant="ghost" iconOnly icon="chevronRight" aria-label="Fold the source panel (])" onClick={() => toggle(false)} />
      </div>
      {/* with no sentences the body below says what the panel is for */}
      {!folded && sentences.length > 0 && <p className="source-caption" data-testid="source-caption">The source document, sentence by sentence. Select an item in the work area to see the sentences it came from.</p>}
      {picked && (
        <div className="source-act" role="region" aria-label="Picked sentence">
          <span className="grow ellipsis"><b className="num">{sentenceLabel(picked.id)}</b> picked</span>
          {sentenceAction && <Button size="sm" variant="primary" onClick={sentenceAction.run} disabledReason={sentenceAction.disabledReason}>{sentenceAction.label}</Button>}
          <Button size="sm" variant="ghost" iconOnly icon="close" aria-label="Clear the picked sentence" onClick={() => useUi.getState().set({ pickedSentence: undefined })} />
        </div>
      )}
      <div className="source-body" ref={body}>
        {sentencesLoading && <Loading lines={8} label="Loading the source document" />}
        {!sentencesLoading && !sentences.length && <p className="muted" style={{ fontFamily: 'var(--font-sans)', fontSize: 'var(--fs-sm)' }} data-testid={reg ? 'source-register' : undefined}>{reg ? `This is a register project. ${reg.line} Each row is kept word for word as one requirement.` : 'When a primary BRD or FRD is uploaded in Intake, its text appears here with every sentence numbered, so any item can point back to the words that justify it.'}</p>}
        {sections.map((sec) => (
          <Fragment key={sec.title}>
            {sec.items.map((s, i) => {
              if (s.kind === 'heading') { const [num] = sec.title.split(' '); const shown = /^\d/.test(num) && !s.text.trim().startsWith(num.replace(/\.$/, '')) ? num : ''; return <h4 key={s.id} data-sid={s.id}><span className="num">{shown}</span>{s.text}</h4>; }
              if (s.kind === 'list-item') {
                if (sec.items[i - 1]?.kind === 'list-item') return null;
                const run: Sentence[] = []; for (let j = i; j < sec.items.length && sec.items[j].kind === 'list-item'; j++) run.push(sec.items[j]);
                return <ul key={s.id}>{run.map((x) => <li key={x.id}>{renderSentence(x)}</li>)}</ul>;
              }
              const prev = sec.items[i - 1];
              if (prev && prev.kind !== 'heading' && prev.kind !== 'list-item' && s.kind === prev.kind) return null; // rendered with its paragraph
              const para: Sentence[] = []; for (let j = i; j < sec.items.length && sec.items[j].kind === s.kind; j++) para.push(sec.items[j]);
              return <p key={s.id}>{para.map(renderSentence)}</p>;
            })}
          </Fragment>
        ))}
      </div>
    </aside>
  );
}
