// Change: the Ripple. A new version of the source document is compared sentence by sentence; three linked
// columns show what changed in the document, which requirements that touches, and what goes stale
// downstream. Selecting a sentence lights exactly what flows from it and dims the rest. Approving marks
// the stale set; then only what is stale is regenerated, stage by stage, with human edits kept.
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { Ripple, SentenceDiff, StageId, Run, NodeKind, RippleLiveLink, RippleLiveRequirement, RippleStageResult, RippleCheck } from '@shared/types.ts';
import { api, ApiError, messageOf, subscribeRun } from '../../api/client.ts';
import type { Proposal } from '../../api/contract.ts';
import { useProject } from '../../store/project.ts';
import { can, useRole, whyNot } from '../../store/session.ts';
import { toast, useUi } from '../../store/ui.ts';
import { useTrace } from '../../store/trace.ts';
import { useScreenAction, SHORTCUTS } from '../../shell/keyboard.ts';
import { Button, Callout, Meter, PageHead, Pill, Section, plural } from '../../components/primitives.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Diff } from '../../components/Diff.tsx';
import { ErrorState, Loading } from '../../components/states.tsx';
import { addShortcutGroup } from '../automation/CommandBlock.tsx';
import { rowText } from './rowText.ts';
import { isSampleProject } from '../progress/exitCriteria.ts';
import type { DocChangeSummary } from '@shared/docchange.ts';
import { BringInPanel, ChangeDetail, ChangeHistoryRow } from './DocChange.tsx';
import { changesApi } from './changes-api.ts';
import { historyOf } from './changes-logic.ts';
import '../../styles/screens-change.css';

addShortcutGroup(SHORTCUTS, 'Change', [
  { keys: ['Enter'], does: 'On a changed sentence or requirement: light up what flows from it' },
  { keys: ['Esc'], does: 'Clear the selection' },
]);

type Stale = Ripple['stale'][number];
type ReqChange = Ripple['requirementChanges'][number];
const STAGE_LABEL: Partial<Record<StageId, string>> = { understand: 'Understand', quality: 'Quality gate', design: 'Design', backlog: 'Backlog', tests: 'Test cases', documents: 'Documents' };
const STAGE_OF_KIND: Partial<Record<NodeKind, StageId>> = { requirement: 'understand', capability: 'design', component: 'design', interface: 'design', 'data-element': 'design', mapping: 'design', flow: 'design', risk: 'design', term: 'design', question: 'quality', backlog: 'backlog', test: 'tests', section: 'documents' };
const GROUPS: { key: string; title: string; one: string; many: string; kinds: NodeKind[]; step: number }[] = [
  { key: 'req', title: 'Requirements', one: 'requirement', many: 'requirements', kinds: ['requirement'], step: 0 },
  { key: 'design', title: 'Design', one: 'design item', many: 'design items', kinds: ['capability', 'component', 'interface', 'data-element', 'mapping', 'flow', 'term'], step: 1 },
  { key: 'qr', title: 'Questions and risks', one: 'question or risk', many: 'questions and risks', kinds: ['question', 'risk'], step: 1 },
  { key: 'stories', title: 'Stories and epics', one: 'story or epic', many: 'stories and epics', kinds: ['backlog'], step: 1 },
  { key: 'tests', title: 'Test cases', one: 'test case', many: 'test cases', kinds: ['test'], step: 2 },
  { key: 'sections', title: 'Spec sections', one: 'spec section', many: 'spec sections', kinds: ['section'], step: 2 },
];
const DOC_TITLE: Record<string, string> = {
  'tech-spec': 'Technical specification', rtm: 'Traceability matrix', nfr: 'Non-functional requirements', 'gap-analysis': 'Gap analysis', 'security-privacy': 'Security and privacy', hld: 'High-level design', lld: 'Low-level design', wbs: 'Work breakdown', 'sprint-plan': 'Sprint plan', 'release-plan': 'Release plan', 'dependency-map': 'Dependency map', 'release-notes': 'Release notes', 'status-report': 'Status report', 'component-inventory': 'Component inventory', runbook: 'Runbook', 'cutover-rollback': 'Cutover and rollback', 'test-plan': 'Test plan', 'uat-plan': 'UAT plan', 'test-strategy': 'Test strategy',
  'data-dictionary': 'Data dictionary', icd: 'Interface control document', 'source-to-target': 'Source-to-target mapping', 'process-flows': 'Process flows', glossary: 'Glossary', 'open-questions': 'Open questions log', raid: 'RAID log', 'training-change': 'Training and change plan', raci: 'RACI matrix', 'dor-dod': 'Definition of ready and done', ceremonies: 'Scrum events', 'stakeholder-update': 'Stakeholder update',
};
const fmtWhen = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const sid = (d: SentenceDiff) => d.before?.id ?? d.after!.id;

export default function ChangeScreen() {
  // #/p/KEY/change/doc/:id is one change brought in from a document (DocChange.tsx)
  const { key = '', sub, item } = useParams();
  const nav = useNavigate();
  const role = useRole();
  const [changes, setChanges] = useState<DocChangeSummary[]>([]);
  const [bringing, setBringing] = useState(false);
  const primary = useProject((s) => s.primary);
  const primaryVersion = useProject((s) => s.primaryVersion);
  // "Use the sample's version 2" is offered only on the shipped sample project.
  const isSample = useProject((s) => isSampleProject(s.project, key));
  const [ripples, setRipples] = useState<Ripple[]>();
  const [openId, setOpenId] = useState<string>();
  const [err, setErr] = useState<string>();
  const [nodeCount, setNodeCount] = useState(0);
  const [sampleV2, setSampleV2] = useState<boolean>(false);

  useEffect(() => {
    const ui = useUi.getState(); const wasFolded = ui.sourceFolded;
    if (!wasFolded) ui.toggleSource(false);
    return () => { if (!wasFolded) useUi.getState().toggleSource(true); };
  }, []);

  const load = useCallback(async (focus?: string) => {
    try {
      setErr(undefined);
      const [r, n] = await Promise.all([api.change.ripples(key), api.graph.nodes(key)]);
      setRipples(r); setNodeCount(n.filter((x) => x.status !== 'retired').length);
      // open the primary document's waiting ripple; a ripple of another document opens from its change
      const primaryId = useProject.getState().primary?.id;
      setOpenId((cur) => focus ?? cur ?? r.find((x) => (x.state === 'proposed' || x.state === 'approved') && (!primaryId || x.docId === primaryId))?.id);
      changesApi.list(key).then(setChanges, () => setChanges([]));
    } catch (e) { setErr(messageOf(e)); }
    if (isSample) api.projects.sampleState(key).then((s) => setSampleV2(!!s.v2 && !s.v2.loaded), () => setSampleV2(false));
    else setSampleV2(false);
  }, [key, isSample]);
  useEffect(() => { void load(); }, [load]);

  const open = ripples?.find((r) => r.id === openId);
  const startNew = useCallback(() => setOpenId(undefined), []);
  useScreenAction('change.new', 'Compare a new version of the source document', startNew, { disabledReason: can.edit(role) ? undefined : whyNot.edit(role) });

  if (sub === 'doc' && item) {
    return (
      <div className="change-screen">
        <ChangeDetail key={item} projectKey={key} id={item} renderRipple={(r, onChanged) => <RippleView key={r.id} projectKey={key} ripple={r} nodeCount={nodeCount} onChanged={(x) => { onChanged(x); setRipples((list) => list?.map((y) => (y.id === x.id ? x : y))); }} />} />
      </div>
    );
  }
  if (err) return <ErrorState message={err} onRetry={() => void load()} />;
  if (!ripples) return <Loading variant="page" label="Loading changes" />;
  return (
    <div className="change-screen">
      <PageHead eyebrow="Change" title="The ripple: what a change touches"
        lede="When the source document changes, see exactly which requirements that touches and what goes stale downstream, before anything is regenerated. Human edits are never overwritten."
        actions={<>
          {open && <Button icon="upload" onClick={startNew} disabledReason={can.edit(role) ? undefined : whyNot.edit(role)}>Compare a new version</Button>}
          <Button icon="plus" onClick={() => setBringing((b) => !b)} aria-expanded={bringing} disabledReason={can.edit(role) ? undefined : whyNot.edit(role)}>Bring in another document</Button>
        </>} />
      {bringing && <BringInPanel projectKey={key} onClose={() => setBringing(false)} />}
      {open
        ? <RippleView key={open.id} projectKey={key} ripple={open} nodeCount={nodeCount} onChanged={(r) => setRipples((list) => list?.map((x) => (x.id === r.id ? r : x)))} />
        : <Start projectKey={key} docName={primaryVersion?.fileName ?? primary?.name} docId={primary?.id} sampleV2={isSample && sampleV2 && (primary?.currentVersion ?? 1) < 2 && !ripples.some((r) => r.state !== 'dismissed')} onRipple={(id) => void load(id)} />}
      {(ripples.length > 0 || changes.length > 0) && <HistoryList ripples={ripples} changes={changes} openId={openId} onOpen={setOpenId} onOpenChange={(id) => nav(`/p/${key}/change/doc/${id}`)} docName={primary?.name} />}
    </div>
  );
}

// ---------- start: drop a new version ----------
function Start({ projectKey, docName, docId, sampleV2, onRipple }: { projectKey: string; docName?: string; docId?: string; sampleV2: boolean; onRipple: (id: string) => void }) {
  const role = useRole();
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const editWhy = can.edit(role) ? undefined : whyNot.edit(role);
  const after = async (r: { rippleId?: string; rippleError?: string }) => {
    await useProject.getState().refreshDocs();
    if (r.rippleId) { toast('Compared. Nothing changes until the ripple is approved.', 'green'); onRipple(r.rippleId); }
    else toast(r.rippleError ?? 'The new version was stored, but no ripple could be worked out.', 'amber');
  };
  const upload = async (f?: File) => {
    if (!f || !docId) return;
    setBusy('upload');
    try { await after(await api.change.uploadVersion(projectKey, f, docId)); }
    catch (e) { toast(messageOf(e), 'red'); }
    finally { setBusy(undefined); }
  };
  const sample = async () => {
    setBusy('sample');
    try { await after(await api.projects.sampleV2(projectKey)); }
    catch (e) { toast(messageOf(e), 'red'); }
    finally { setBusy(undefined); }
  };
  const drop = (e: DragEvent) => { e.preventDefault(); setOver(false); if (!editWhy) void upload(e.dataTransfer.files[0]); };
  return (
    <section className="rp-start">
      <div className={`dropzone big${over ? ' over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={drop}>
        <span className="glyph"><Icon name="change" /></span>
        <div className="grow">
          <b>Drop the new version of {docName ?? 'the source document'}</b>
          <p className="small muted">Word, PDF or Markdown. It is compared sentence by sentence with the current version; nothing downstream changes until someone approves the ripple.</p>
        </div>
        <Button onClick={() => input.current?.click()} disabled={!!busy || !docId} disabledReason={editWhy ?? (docId ? undefined : 'This project has no primary document yet.')}>{busy === 'upload' ? 'Comparing...' : 'Choose a file'}</Button>
        <input ref={input} type="file" hidden accept=".docx,.pdf,.md,.txt" onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} />
      </div>
      {sampleV2 && (
        <div className="rp-sample row">
          <Icon name="doc" size={16} />
          <span className="small">This is the sample project. Its BRD has a recorded version 2 with changed, new and removed requirements; the comparison shows exactly which.</span>
          <span className="spacer" />
          <Button variant="primary" onClick={() => void sample()} disabled={!!busy} disabledReason={editWhy}>{busy === 'sample' ? 'Comparing...' : "Use the sample's version 2"}</Button>
        </div>
      )}
    </section>
  );
}

// ---------- the ripple ----------
/** One change in the source document's requirements: a reworded, added or removed sentence, with the requirements drawn from it. */
type ReqGroup = { key: string; change: ReqChange['change']; ref?: string; nodeIds: string[]; statements: { nodeId: string; text: string }[]; sourceBefore?: string; sourceAfter?: string; reason?: string; sentenceIds: string[]; /** positions in requirementChanges (and in the live view, which has the same order) */ idx: number[] };
export function groupChanges(r: Ripple): ReqGroup[] {
  const out: ReqGroup[] = []; const by = new Map<string, ReqGroup>();
  r.requirementChanges.forEach((c, i) => {
    const key = `${c.change}:${c.sentenceIds.join('|')}`;
    let g = by.get(key);
    if (!g) {
      const row = rowText({ text: c.after ?? '' });
      // Older ripples carry only the cleaned statement and the raw new row: fall back to those.
      g = { key, change: c.change, ref: c.ref ?? row.ref, nodeIds: [], statements: [], sourceBefore: c.sourceBefore, sourceAfter: c.sourceAfter ?? (c.after ? row.text : undefined), reason: c.reason, sentenceIds: c.sentenceIds, idx: [] };
      by.set(key, g); out.push(g);
    }
    g.idx.push(i);
    if (c.nodeId) { g.nodeIds.push(c.nodeId); if (c.before) g.statements.push({ nodeId: c.nodeId, text: c.before }); }
  });
  return out;
}
/** The live view of a group (what its requirements say now and what is linked now), merged over its changes. */
type LiveGroup = { exists: boolean; statements: { nodeId: string; text: string; status: string }[]; stories: RippleLiveLink[]; tests: RippleLiveLink[]; sections: RippleLiveLink[] };
function liveOf(r: Ripple, g: ReqGroup): LiveGroup | undefined {
  const parts = g.idx.map((i) => r.live?.[i]).filter(Boolean) as RippleLiveRequirement[];
  if (!parts.length) return undefined;
  const uniq = <T extends { id?: string; nodeId?: string }>(xs: T[]) => { const seen = new Set<string>(); return xs.filter((x) => { const k = x.id ?? x.nodeId ?? ''; if (seen.has(k)) return false; seen.add(k); return true; }); };
  return {
    exists: parts.some((p) => p.exists),
    statements: uniq(parts.flatMap((p) => p.statements ?? [])),
    stories: uniq(parts.flatMap((p) => p.stories ?? [])),
    tests: uniq(parts.flatMap((p) => p.tests ?? [])),
    sections: uniq(parts.flatMap((p) => p.sections ?? [])),
  };
}
/** Every count on this screen comes from here: one tally of the ripple's own lists. */
function tally(r: Ripple, groups: ReqGroup[], only?: Set<string>) {
  const stale = only ? r.stale.filter((s) => only.has(s.nodeId)) : r.stale;
  const byGroup = GROUPS.map((g) => ({ ...g, items: stale.filter((s) => g.kinds.includes(s.kind)) }));
  const other = stale.filter((s) => !GROUPS.some((g) => g.kinds.includes(s.kind)));
  const rc = { reworded: groups.filter((g) => g.change === 'changed').length, added: groups.filter((g) => g.change === 'added').length, removed: groups.filter((g) => g.change === 'removed').length };
  const docs = only ? 0 : r.staleDocs.length;
  const jira = stale.filter((s) => s.jiraKey).length;
  const parts = [...byGroup.filter((g) => g.items.length).map((g) => plural(g.items.length, g.one, g.many)), other.length && plural(other.length, 'other item')].filter(Boolean) as string[];
  const extra = [docs && plural(docs, 'document'), jira && plural(jira, 'Jira issue')].filter(Boolean) as string[];
  const rcText = [rc.reworded && `${rc.reworded} reworded`, rc.added && `${rc.added} added`, rc.removed && `${rc.removed} removed`].filter(Boolean).join(', ');
  return { stale, byGroup, other, rc, rcText, changes: groups.length, docs, jira, parts, extra };
}
const join = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : xs[0] ?? '');
const overlapsOf = (r: Ripple, g: ReqGroup) => (g.ref ? (r.review ?? []).filter((x) => x.reason.startsWith('May overlap') && x.reason.endsWith(` ${g.ref}.`)) : []);

function RippleView({ projectKey, ripple, nodeCount, onChanged }: { projectKey: string; ripple: Ripple; nodeCount: number; onChanged: (r: Ripple) => void }) {
  const role = useRole();
  const nav = useNavigate();
  const [sel, setSel] = useState<{ type: 'sentence' | 'req'; id: string }>();
  const [busy, setBusy] = useState(false);
  const [site, setSite] = useState<string>();
  useEffect(() => { if (ripple.stale.some((s) => s.jiraKey)) api.jira.mapping(projectKey).then((m) => setSite(m.site || undefined), () => undefined); }, [projectKey, ripple]);
  const [arrive] = useState(() => !sessionStorage.getItem(`forge.ripple.seen.${ripple.id}`));
  useEffect(() => { sessionStorage.setItem(`forge.ripple.seen.${ripple.id}`, '1'); }, [ripple.id]);
  const diffs = ripple.sentenceDiffs;
  const nonSame = diffs.filter((d) => d.op !== 'same');
  const groups = useMemo(() => groupChanges(ripple), [ripple]);
  const v = ripple.toVersion;

  // what flows from the selection
  const lit = useMemo(() => {
    if (!sel) return undefined;
    let gs: ReqGroup[]; let sentences: string[];
    if (sel.type === 'sentence') {
      const d = diffs.find((x) => sid(x) === sel.id);
      const ids = [d?.before?.id, d?.after?.id].filter(Boolean) as string[];
      gs = groups.filter((g) => g.sentenceIds.some((s) => ids.includes(s)));
      sentences = [sel.id];
    } else {
      gs = groups.filter((g) => g.key === sel.id);
      sentences = diffs.filter((d) => gs.some((g) => g.sentenceIds.includes(d.before?.id ?? '') || g.sentenceIds.includes(d.after?.id ?? ''))).map(sid);
    }
    const roots = new Set(gs.flatMap((g) => g.nodeIds));
    const stale = new Set(ripple.stale.filter((s) => roots.has(s.via[0])).map((s) => s.nodeId));
    const review = new Set([...(ripple.review ?? []).filter((x) => roots.has(x.via[0])), ...gs.flatMap((g) => overlapsOf(ripple, g))].map((x) => x.nodeId));
    return { reqs: new Set(gs.map((g) => g.key)), groups: gs, sentences: new Set(sentences), stale, review };
  }, [sel, diffs, groups, ripple]);

  useEffect(() => {
    if (!sel) return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setSel(undefined); e.stopPropagation(); } };
    window.addEventListener('keydown', esc, true);
    return () => window.removeEventListener('keydown', esc, true);
  }, [sel]);

  const whole = useMemo(() => tally(ripple, groups), [ripple, groups]);
  const part = useMemo(() => (lit ? tally(ripple, lit.groups, lit.stale) : undefined), [ripple, lit]);
  const approve = async () => {
    setBusy(true);
    try { const r = await api.change.approve(projectKey, ripple.id); onChanged(r); toast(`Approved. ${plural(ripple.stale.length, 'item')} ${ripple.stale.length === 1 ? 'is' : 'are'} marked stale; regenerate them below.`, 'green'); void useProject.getState().refreshStages(); useTrace.getState().invalidate(); }
    catch (e) { toast(messageOf(e), 'red'); }
    finally { setBusy(false); }
  };
  const dismiss = async () => {
    setBusy(true);
    try { const r = await api.change.dismiss(projectKey, ripple.id); onChanged(r); toast('Dismissed. Nothing was marked stale; the new version stays stored.', 'neutral'); }
    catch (e) { toast(messageOf(e), 'red'); }
    finally { setBusy(false); }
  };
  const approveFn = useCallback(() => void approve(), []); // eslint-disable-line react-hooks/exhaustive-deps
  useScreenAction('change.approve', 'Approve the ripple', approveFn, { enabled: ripple.state === 'proposed', disabledReason: can.edit(role) ? undefined : whyNot.edit(role) });

  const human = ripple.stale.filter((s) => s.humanEdited);
  const selGroup = sel?.type === 'req' ? lit?.groups[0] : undefined;
  const selText = sel ? (sel.type === 'sentence' ? 'This sentence' : selGroup?.ref ?? selGroup?.nodeIds[0] ?? 'This requirement') : undefined;
  const selLive = selGroup ? liveOf(ripple, selGroup) : undefined;
  const untouched = Math.max(0, nodeCount - ripple.stale.length);
  const applied = ripple.state === 'applied';
  return (
    <div className={`ripple${lit ? ' selecting' : ''}${arrive ? ' arrive' : ''}`}>
      <header className="rp-head">
        <div className="row wrap">
          <span className="eyebrow">Version {ripple.fromVersion} to {ripple.toVersion} · {fmtWhen(ripple.createdAt)}</span>
          <Pill tone={ripple.state === 'proposed' ? 'amber' : ripple.state === 'dismissed' ? 'quiet' : 'green'}>{ripple.state === 'proposed' ? 'Waiting for approval' : ripple.state === 'approved' ? 'Approved, stale items marked' : ripple.state === 'applied' ? 'Applied' : 'Dismissed'}</Pill>
          {(ripple.approvedAt || ripple.appliedAt) && (
            <span className="small muted rp-when">
              {ripple.approvedAt && <>Approved {fmtWhen(ripple.approvedAt)}{ripple.approvedBy ? ` by ${ripple.approvedBy}` : ''}. </>}
              {ripple.state === 'applied' && ripple.appliedAt && <>Regenerated and applied {fmtWhen(ripple.appliedAt)}.</>}
            </span>
          )}
        </div>
        <p className="blast" aria-live="polite">
          {selText && part
            ? <><span className="blast-sel">{selText}:</span> {part.stale.length
                ? <>{plural(part.stale.length, 'item')} {part.stale.length === 1 ? 'goes' : 'go'} stale ({join(part.parts)}).</>
                : selGroup?.change === 'added' ? <>new in version {v}. {selLive ? linkedText(selLive) : 'No backlog items yet: they are drafted when you regenerate.'}{overlapsOf(ripple, selGroup).length > 0 && <> Check {join(overlapsOf(ripple, selGroup).map((o) => o.nodeId))}, which may overlap it.</>}</> : <>nothing downstream goes stale.</>}
                {' '}<button type="button" className="linkish small" onClick={() => setSel(undefined)}>Show the whole ripple</button></>
            : whole.changes
              ? <>{plural(whole.changes, 'requirement change')}{whole.rcText ? ` (${whole.rcText})` : ''} {applied ? 'made' : whole.changes === 1 ? 'makes' : 'make'} {plural(whole.stale.length, 'item')} stale{applied ? ', now regenerated' : ''}. <span className="blast-quiet">{whole.parts.length ? `${join(whole.parts)}${whole.extra.length ? `; ${join(whole.extra)} to refresh` : ''}. ` : ''}{plural(untouched, 'item')} {untouched === 1 ? 'is' : 'are'} untouched.</span></>
              : <>No requirement changed. <span className="blast-quiet">{plural(untouched, 'item')} {untouched === 1 ? 'is' : 'are'} untouched.</span></>}
        </p>
      </header>

      {human.length > 0 && (
        <Callout tone="amber" icon="edit"><b>{plural(human.length, 'human-edited item')} {human.length === 1 ? 'is' : 'are'} in the stale set</b> ({human.map((h) => h.nodeId).join(', ')}). {applied
          ? <>{human.length === 1 ? 'It was' : 'They were'} not overwritten: the new draft waits in Governance as a side-by-side diff to accept or dismiss.</>
          : <>{human.length === 1 ? 'It' : 'They'} will not be overwritten; you will get a side-by-side diff of the new draft to accept or dismiss.</>}</Callout>
      )}

      <div className="rp-cols">
        <section className="rp-col" aria-labelledby="rp-doc">
          <h3 id="rp-doc" className="rp-col-head"><span>In the document</span><span className="rp-counts" aria-label={`Sentences in the document: ${ripple.diff.changed} changed, ${ripple.diff.added} added, ${ripple.diff.removed} removed`}><span className="rp-unit">Sentences:</span><i className="op changed">{ripple.diff.changed} changed</i><i className="op added">{ripple.diff.added} added</i><i className="op removed">{ripple.diff.removed} removed</i></span></h3>
          <ol className="list-plain rp-list">
            {diffs.map((d) => {
              const id = sid(d); const on = sel?.type === 'sentence' && sel.id === id;
              if (d.op === 'same') return <li key={id + 'ctx'} className="rp-ctx"><span className="sref">S-{d.after?.idx}</span> {d.after ? rowText(d.after).text : ''}</li>;
              const b = d.before ? rowText(d.before) : undefined; const a = d.after ? rowText(d.after) : undefined;
              const ref = a?.ref ?? b?.ref;
              return (
                <li key={id} className={`rp-item rp-s ${d.op}${lit?.sentences.has(id) ? ' lit' : ''}${on ? ' on' : ''}`}>
                  <button type="button" className="rp-btn" aria-pressed={on} onClick={() => setSel(on ? undefined : { type: 'sentence', id })}>
                    <span className="rp-op" aria-label={d.op}>{d.op === 'changed' ? '~' : d.op === 'added' ? '+' : '-'}</span>
                    <span className="rp-body">
                      <span className="sref">{d.before ? `S-${d.before.idx}` : ''}{d.before && d.after ? ' → ' : ''}{d.after ? `S-${d.after.idx}` : ''}{d.after?.sectionPath?.length ? ` · ${d.after.sectionPath[d.after.sectionPath.length - 1]}` : d.before?.sectionPath?.length ? ` · ${d.before.sectionPath[d.before.sectionPath.length - 1]}` : ''}{ref && <span className="rp-tag">{ref}</span>}</span>
                      {d.op === 'changed' ? <Diff before={b!.text} after={a!.text} mode="inline" /> : <span className={`rp-text ${d.op}`}>{(a ?? b)!.text}</span>}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
          {nonSame.length === 0 && <p className="small muted">No sentence changed.</p>}
        </section>

        <section className="rp-col" aria-labelledby="rp-req">
          <h3 id="rp-req" className="rp-col-head"><span>Requirement changes</span><span className="rp-counts" aria-label={`Requirements: ${whole.rc.reworded} reworded, ${whole.rc.added} added, ${whole.rc.removed} removed`}><span className="rp-unit">Requirements:</span><i className="op changed">{whole.rc.reworded} reworded</i><i className="op added">{whole.rc.added} added</i><i className="op removed">{whole.rc.removed} removed</i></span></h3>
          <ol className="list-plain rp-list">
            {groups.map((g) => {
              const on = sel?.type === 'req' && sel.id === g.key;
              const before = g.sourceBefore ?? g.statements[0]?.text;
              const overlaps = overlapsOf(ripple, g);
              const live = liveOf(ripple, g);
              return (
                <li key={g.key} className={`rp-item rp-r ${g.change}${lit?.reqs.has(g.key) ? ' lit' : ''}${on ? ' on' : ''} mark-in`} style={{ ['--d' as string]: '0ms' }}>
                  <button type="button" className="rp-btn" aria-pressed={on} onClick={() => setSel(on ? undefined : { type: 'req', id: g.key })}>
                    <span className="rp-op">{g.change === 'changed' ? '~' : g.change === 'added' ? '+' : '-'}</span>
                    <span className="rp-body">
                      <span className="sref">{g.ref && <span className="rp-tag first">{g.ref}</span>}{g.change === 'added' ? `New in version ${v}` : g.change === 'removed' ? `Removed in version ${v}` : `Reworded in version ${v}`}</span>
                      {g.change === 'changed' && before && g.sourceAfter
                        ? <Diff before={before} after={g.sourceAfter} mode="inline" />
                        : <span className={`rp-text ${g.change}`}>{g.change === 'added' ? g.sourceAfter : before}</span>}
                      {live && g.change !== 'removed' && live.statements.length > 0 ? (
                        <span className="rp-now"><span className="rp-now-h">{live.statements.length === 1 ? 'The requirement now' : `${live.statements.length} requirements now`}</span>
                          {live.statements.map((s) => <span key={s.nodeId} className="rp-now-s"><b className="mono">{s.nodeId}</b> {s.text}{s.status === 'retired' && <span className="muted"> (retired)</span>}</span>)}</span>
                      ) : !live && g.change === 'changed' && g.statements.length > 0 && (
                        <span className="rp-now"><span className="rp-now-h">{g.statements.length === 1 ? `Requirement drawn from it ${applied ? 'before the change' : 'today'}` : `${g.statements.length} requirements drawn from it ${applied ? 'before the change' : 'today'}`}</span>
                          {g.statements.map((s) => <span key={s.nodeId} className="rp-now-s"><b className="mono">{s.nodeId}</b> {s.text}</span>)}</span>
                      )}
                      {live && g.change !== 'removed' && <LinkedNow live={live} />}
                      {g.change === 'removed' && <span className="rp-note">{live && !live.exists ? `${g.nodeIds.join(', ')} ${g.nodeIds.length === 1 ? 'has been' : 'have been'} retired, with what was drawn only from ${g.nodeIds.length === 1 ? 'it' : 'them'}.` : `${g.nodeIds.join(', ')} will be retired, with what is drawn only from ${g.nodeIds.length === 1 ? 'it' : 'them'}.`}</span>}
                      {g.change === 'added' && !live && <span className="rp-note">No backlog items yet: they are drafted when you regenerate.{overlaps.length > 0 && <> Check {overlaps.map((o) => o.nodeId).join(', ')}, which may overlap it.</>}</span>}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
          {groups.length === 0 && <p className="small muted">No requirement cites the changed sentences.</p>}
        </section>

        <section className="rp-col" aria-labelledby="rp-stale">
          <h3 id="rp-stale" className="rp-col-head"><span>Goes stale downstream</span><span className="rp-counts"><i className="op">{plural(whole.stale.length, 'item')}</i></span></h3>
          <StaleColumn ripple={ripple} t={whole} site={site} lit={lit?.stale} litReview={lit?.review} onTrace={(id) => void useTrace.getState().select(id, {}, { open: true })} />
        </section>
      </div>

      {ripple.state === 'proposed' && (
        <div className="rp-decide card">
          <div className="grow">
            <b>Approve this ripple?</b>
            <p className="small muted">Approving marks the {plural(ripple.stale.length, 'item')} above as stale and the affected stages as needing a re-run. Nothing is regenerated until you choose to, and human edits are kept.</p>
          </div>
          <Button variant="ghost" onClick={() => void dismiss()} disabled={busy} disabledReason={can.edit(role) ? undefined : whyNot.edit(role)}>Dismiss</Button>
          <Button variant="approve" icon="check" onClick={() => void approve()} disabled={busy} disabledReason={can.edit(role) ? undefined : whyNot.edit(role)}>Approve the ripple</Button>
        </div>
      )}
      {ripple.state === 'approved' && <Regenerate projectKey={projectKey} ripple={ripple} onGovernance={() => nav(`/p/${projectKey}/governance`)} />}
      {applied && <Regenerated ripple={ripple} projectKey={projectKey} />}
      {(ripple.checkByHand?.length ?? 0) > 0 && ripple.state !== 'proposed' && <CheckByHand checks={ripple.checkByHand!} onTrace={(id) => void useTrace.getState().select(id, {}, { open: true })} />}
    </div>
  );
}

const plainCount = (n: number | undefined, one: string, many = `${one}s`) => (n ? plural(n, one, many) : '');
/** "2 stories, 3 tests and 1 spec section linked now", from the live view. */
function linkedText(l: LiveGroup): string {
  const parts = [plainCount(l.stories.length, 'story', 'stories'), plainCount(l.tests.length, 'test case'), plainCount(l.sections.length, 'spec section')].filter(Boolean);
  return parts.length ? `${join(parts)} linked now.` : 'Nothing is linked to it yet.';
}
function LinkedNow({ live }: { live: LiveGroup }) {
  const all = [...live.stories, ...live.tests, ...live.sections];
  return (
    <span className="rp-linked">
      <span className="rp-now-h">{all.length ? 'Linked now' : 'Nothing linked yet'}</span>
      {all.length > 0 && (
        <span className="rp-linked-ids">
          {all.slice(0, 12).map((x) => <span key={x.id} className={`rp-tag${x.status === 'retired' ? ' retired' : ''}`} title={x.title}>{x.id}</span>)}
          {all.length > 12 && <span className="xsmall muted">and {all.length - 12} more</span>}
        </span>
      )}
    </span>
  );
}

const STEP_WORD: Record<RippleStageResult['status'], string> = { waiting: 'Not run again yet', running: 'Running', done: 'Done', failed: 'Failed' };
/** After the ripple is applied: what each regeneration run did, from the runs themselves. */
function Regenerated({ ripple, projectKey }: { ripple: Ripple; projectKey: string }) {
  const steps = ripple.regeneration ?? [];
  return (
    <Section title="What was regenerated" aside={<span className="muted small">{ripple.appliedAt ? `Applied ${fmtWhen(ripple.appliedAt)}. ` : ''}Every stage this change touched has been run again and approved.</span>}>
      {steps.length === 0 ? <p className="small muted">The stages it touched have been run again; no per-stage results were recorded.</p> : (
        <ol className="regen list-plain">
          {steps.map((s, i) => {
            const counts = [plainCount(s.created, 'item created', 'items created'), plainCount(s.updated, 'item updated', 'items updated'), plainCount(s.removed, 'item removed', 'items removed'), plainCount(s.flagged, 'assumption flagged', 'assumptions flagged')].filter(Boolean);
            return (
              <li key={s.stage} className={`regen-step ${s.status === 'done' ? 'done' : s.status === 'failed' ? 'error' : s.status}`}>
                <span className="regen-num num">{i + 1}</span>
                <div className="grow">
                  <div className="row wrap">
                    <b>{STAGE_LABEL[s.stage] ?? s.stage}</b>
                    <span className="small muted">{counts.length ? join(counts) : 'no item changed'}</span>
                    <span className="spacer" />
                    <span className="small regen-state">{STEP_WORD[s.status] ?? s.status}</span>
                  </div>
                  <p className="xsmall muted">
                    {s.endedAt ? `Finished ${fmtWhen(s.endedAt)}` : s.startedAt ? `Started ${fmtWhen(s.startedAt)}` : ''}{s.by ? ` by ${s.by}` : ''}{s.endedAt || s.startedAt ? '.' : ''}
                    {s.conflictsWaiting > 0 && <> <a href={`#/p/${projectKey}/governance`}>{plural(s.conflictsWaiting, 'change to a person-edited item')} still {s.conflictsWaiting === 1 ? 'waits' : 'wait'} for a decision</a>.</>}
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </Section>
  );
}

const RULE_WORD: Record<RippleCheck['rule'], string> = { 'removed-source': 'Its source was removed', 'number-mismatch': 'A figure does not match', 'old-value': 'Still states the old value', traced: 'Linked to a changed requirement' };
/** Knock-on effects found by fixed checks: not stale and not regenerated, so a person reads each one. */
function CheckByHand({ checks, onTrace }: { checks: RippleCheck[]; onTrace: (id: string) => void }) {
  return (
    <Section title="Check by hand" aside={<span className="muted small">{plural(checks.length, 'item')} the regeneration did not change but that may no longer read true. Open each and confirm it.</span>}>
      <ul className="list-plain rp-checks">
        {checks.map((c, i) => (
          <li key={`${c.nodeId}-${i}`} className="rp-check">
            <button type="button" className="linklike id" onClick={() => onTrace(c.nodeId)}>{c.nodeId}</button>
            <div className="grow">
              <span className="small"><b>{c.title}</b> <span className="tag amber">{RULE_WORD[c.rule] ?? c.rule}</span></span>
              <span className="small muted rp-check-why">{c.reason}{c.oldValue && c.newValue ? ` (${c.oldValue} became ${c.newValue})` : ''}</span>
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function StaleColumn({ ripple, t, site, lit, litReview, onTrace }: { ripple: Ripple; t: ReturnType<typeof tally>; site?: string; lit?: Set<string>; litReview?: Set<string>; onTrace: (id: string) => void }) {
  const groups = t.byGroup.filter((g) => g.items.length);
  const jira = t.stale.filter((s) => s.jiraKey);
  return (
    <div className="rp-stale">
      {groups.map((g) => (
        <div key={g.key} className="sg">
          <h4 className="sg-head">{g.title} <span className="num muted">{g.items.length}</span></h4>
          <ul className="list-plain">
            {g.items.map((s, i) => <StaleRow key={s.nodeId} s={s} lit={lit?.has(s.nodeId)} delay={g.step * 340 + Math.min(i, 8) * 28} onTrace={onTrace} />)}
          </ul>
        </div>
      ))}
      {t.other.length > 0 && (
        <div className="sg"><h4 className="sg-head">Other <span className="num muted">{t.other.length}</span></h4><ul className="list-plain">{t.other.map((s) => <StaleRow key={s.nodeId} s={s} lit={lit?.has(s.nodeId)} delay={700} onTrace={onTrace} />)}</ul></div>
      )}
      {(ripple.review?.length ?? 0) > 0 && (
        <div className="sg review mark-in" style={{ ['--d' as string]: '720ms' }}>
          <h4 className="sg-head">Check by hand <span className="num muted">{ripple.review!.length}</span></h4>
          <p className="small muted">Not regenerated: parents of changed items, components shared with unchanged stories, questions a person already answered, and existing stories that may overlap a new or reworded requirement. Open each to confirm it still reads true.</p>
          <ul className="list-plain">
            {ripple.review!.map((s) => (
              <li key={s.nodeId}><button type="button" className={`rp-item rp-review${litReview?.has(s.nodeId) ? ' lit' : ''}`} onClick={() => onTrace(s.nodeId)} title={s.reason}><span className="mono small">{s.nodeId}</span> <span className="grow"><span>{s.title}</span>{s.reason.startsWith('May overlap') && <span className="rv-why">{s.reason}</span>}</span></button></li>
            ))}
          </ul>
        </div>
      )}
      {ripple.staleDocs.length > 0 && (
        <div className={`sg docs mark-in${lit ? ' dimmed' : ''}`} style={{ ['--d' as string]: '760ms' }}>
          <h4 className="sg-head">Documents <span className="num muted">{ripple.staleDocs.length}</span></h4>
          {ripple.staleDocItems && <p className="small muted">Only documents that draw on a stale item. The number is how many of its items changed.</p>}
          <p className="doc-chips">{[...ripple.staleDocs].sort((x, y) => (ripple.staleDocItems?.[y] ?? 0) - (ripple.staleDocItems?.[x] ?? 0)).map((d) => {
            const n = ripple.staleDocItems?.[d];
            return <span key={d} className="doc-chip" title={n ? `${plural(n, 'item')} in this document changed` : undefined}>{DOC_TITLE[d] ?? d}{n ? <b className="num doc-n">{n}</b> : null}</span>;
          })}</p>
        </div>
      )}
      {jira.length > 0 && (
        <div className="sg jira mark-in" style={{ ['--d' as string]: '820ms' }}>
          <h4 className="sg-head">Jira issues <span className="num muted">{jira.length}</span></h4>
          <p className="doc-chips">{jira.map((s) => site
            ? <a key={s.nodeId} className={`jkey-chip rp-item${lit?.has(s.nodeId) ? ' lit' : ''}`} href={`${site.replace(/\/+$/, '')}/browse/${s.jiraKey}`} target="_blank" rel="noreferrer" title={`${s.nodeId}: ${s.title}`}>{s.jiraKey}</a>
            : <span key={s.nodeId} className={`jkey-chip rp-item${lit?.has(s.nodeId) ? ' lit' : ''}`} title={`${s.nodeId}: ${s.title}`}>{s.jiraKey}</span>)}</p>
        </div>
      )}
    </div>
  );
}
function StaleRow({ s, lit, delay, onTrace }: { s: Stale; lit?: boolean; delay: number; onTrace: (id: string) => void }) {
  return (
    <li className={`rp-item st${lit ? ' lit' : ''}${s.humanEdited ? ' human' : ''} mark-in`} style={{ ['--d' as string]: `${delay}ms` }}>
      <button type="button" className="st-btn" onClick={() => onTrace(s.nodeId)} title={s.reason}>
        <span className="st-mark" aria-hidden="true" />
        <span className="id">{s.nodeId}</span>
        <span className="st-title ellipsis">{s.title}</span>
        {s.jiraKey && <span className="st-jira">{s.jiraKey}</span>}
      </button>
      {s.kind === 'requirement' && <span className="st-reason">{s.reason}</span>}
      {s.via.length > 1 && <span className="via" aria-label={`Reached via ${s.via.join(', then ')}`}>{s.via.map((v, i) => <span key={v + i}>{i > 0 && <i>›</i>}{v}</span>)}</span>}
      {s.humanEdited && <span className="human-note">Edited by a person: will not be overwritten; you will get a side-by-side diff.</span>}
    </li>
  );
}

// ---------- regenerate only what is stale ----------
type StepState = 'waiting' | 'running' | 'review' | 'done' | 'error';
function Regenerate({ projectKey, ripple, onGovernance }: { projectKey: string; ripple: Ripple; onGovernance: () => void }) {
  const role = useRole();
  const stages = useProject((s) => s.stages);
  const order: StageId[] = useMemo(() => {
    const need = new Set(ripple.stale.map((s) => STAGE_OF_KIND[s.kind]).filter(Boolean) as StageId[]);
    if (ripple.requirementChanges.some((c) => c.change === 'added')) need.add('understand');
    if (ripple.staleDocs.length) need.add('documents');
    // Approving a stage again re-opens every model stage after it, so the run goes through each stage from the
    // first that has stale items to the last one (the quality gate included), as scripts/drive.ts does.
    const all: StageId[] = ['understand', 'quality', 'design', 'backlog', 'tests', 'documents'];
    const idx = all.map((s, i) => (need.has(s) ? i : -1)).filter((i) => i >= 0);
    return idx.length ? all.slice(Math.min(...idx), Math.max(...idx) + 1) : [];
  }, [ripple]);
  // stages already run again since the approval (from the server) start in their real state, not "Waiting"
  const [steps, setSteps] = useState<Record<string, { state: StepState; run?: Run; note?: string }>>(() => Object.fromEntries((ripple.regeneration ?? [])
    .filter((x) => x.status !== 'waiting')
    .map((x) => [x.stage, { state: (x.status === 'done' ? 'done' : x.status === 'failed' ? 'error' : 'running') as StepState, note: x.status === 'failed' ? 'The last run of this stage failed.' : undefined }])));
  const [active, setActive] = useState(false);
  const [props, setProps] = useState<Proposal[]>([]);
  const stop = useRef<() => void>(() => {});
  useEffect(() => () => stop.current(), []);
  const loadProps = useCallback(() => { api.graph.proposals(projectKey).then((p) => setProps(p.filter((x) => ripple.stale.some((s) => s.nodeId === x.nodeId))), () => undefined); }, [projectKey, ripple]);
  useEffect(loadProps, [loadProps]);
  const set = (s: StageId, v: { state: StepState; run?: Run; note?: string }) => setSteps((m) => ({ ...m, [s]: v }));

  const runStage = useCallback(async (s: StageId) => {
    set(s, { state: 'running' }); setActive(true);
    try {
      const r = await api.pipeline.run(projectKey, s, { onlyStale: true });
      set(s, { state: 'running', run: r });
      stop.current = subscribeRun(projectKey, r.id, (ev) => {
        if (ev.type === 'progress') set(s, { state: 'running', run: ev.run });
        else if (ev.type === 'done') { set(s, { state: 'review', run: ev.run }); void useProject.getState().refreshStages(); loadProps(); setActive(false); }
        else if (ev.type === 'error') { set(s, { state: 'error', note: ev.message ?? ev.run.error }); setActive(false); }
      });
    } catch (e) {
      set(s, { state: 'error', note: e instanceof ApiError && e.code === 'provider-unavailable' ? `${messageOf(e)} Open the stage to re-run it with replay or built-in rules.` : messageOf(e) });
      setActive(false);
    }
  }, [projectKey, loadProps]);
  const approveAndNext = async (s: StageId) => {
    const ok = await useProject.getState().approve(s);
    if (!ok) return;
    set(s, { state: 'done' });
    const next = order[order.indexOf(s) + 1];
    if (next) void runStage(next);
    else toast('Everything that was stale has been regenerated and approved.', 'green');
  };
  const first = order.find((s) => !steps[s] || steps[s].state === 'waiting' || steps[s].state === 'error');
  const started = Object.keys(steps).length > 0;
  return (
    <Section title="Regenerate only what is stale" aside={<span className="muted small">Each stage re-drafts only its stale items, in order. You review and approve a stage before the next one runs.</span>}>
      <ol className="regen list-plain">
        {order.map((s, i) => {
          const st = steps[s]?.state ?? 'waiting'; const run = steps[s]?.run;
          const cur = stages.find((x) => x.stage === s);
          const nStale = ripple.stale.filter((x) => STAGE_OF_KIND[x.kind] === s).length;
          return (
            <li key={s} className={`regen-step ${st}`}>
              <span className="regen-num num">{i + 1}</span>
              <div className="grow">
                <div className="row">
                  <b>{STAGE_LABEL[s]}</b>
                  <span className="small muted">{s === 'documents' ? plural(ripple.staleDocs.length, 'document') : nStale ? plural(nStale, 'stale item') : 'no stale items; run again because an earlier stage changed'}{s === 'understand' && ripple.requirementChanges.some((c) => c.change === 'added') ? `, ${ripple.requirementChanges.filter((c) => c.change === 'added').length} new` : ''}</span>
                  <span className="spacer" />
                  <span className="small regen-state">{st === 'waiting' ? (cur?.state === 'stale' ? 'Stale, waiting' : 'Waiting') : st === 'running' ? 'Running' : st === 'review' ? 'Drafted: review and approve' : st === 'done' ? 'Approved' : 'Stopped'}</span>
                </div>
                {st === 'running' && <Meter value={run ? (100 * run.progress.done) / Math.max(1, run.progress.total) : 3} label={`${STAGE_LABEL[s]} progress`} tone="teal" width={320} showValue={false} />}
                {st === 'running' && <p className="xsmall muted">{run?.progress.note ?? 'Starting'}</p>}
                {st === 'error' && <p className="small err">{steps[s]?.note}</p>}
                {st === 'review' && (
                  <div className="row wrap regen-actions">
                    <Button size="sm" variant="approve" icon="check" onClick={() => void approveAndNext(s)} disabledReason={can.decide(role) ? undefined : whyNot.decide(role)}>Approve {STAGE_LABEL[s]}{order[i + 1] ? ` and run ${STAGE_LABEL[order[i + 1]]}` : ''}</Button>
                    <a className="small" href={`#/p/${projectKey}/${s}`}>Open {STAGE_LABEL[s]} to review</a>
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {started && !active && first && !steps[first] && !Object.values(steps).some((x) => x.state === 'running' || x.state === 'review') && (
        <div className="row"><Button variant="primary" icon="play" onClick={() => void runStage(first)} disabledReason={can.edit(role) ? undefined : whyNot.edit(role)}>Continue with {STAGE_LABEL[first]}</Button></div>
      )}
      {(!started || (first && steps[first]?.state === 'error')) && <div className="row">
        {!started && <Button variant="primary" icon="play" onClick={() => first && void runStage(first)} disabled={!first || active} disabledReason={can.edit(role) ? undefined : whyNot.edit(role)}>Regenerate only what is stale</Button>}
        {started && first && steps[first]?.state === 'error' && <Button icon="refresh" onClick={() => void runStage(first)} disabled={active}>Try {STAGE_LABEL[first]} again</Button>}
      </div>}
      {props.length > 0 && (
        <div className="card proposals">
          <div className="card-head"><h3>Proposals for human-edited items</h3><Button size="sm" icon="governance" onClick={onGovernance}>Open Governance</Button></div>
          <ul className="list-plain">
            {props.map((p) => (
              <li key={p.id} className="row">
                <span className="id">{p.nodeId}</span>
                <span className="ellipsis grow">{p.proposed.title}</span>
                <span className="xsmall muted">side-by-side diff waiting</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Section>
  );
}

function HistoryList({ ripples, changes, openId, onOpen, onOpenChange, docName }: { ripples: Ripple[]; changes: DocChangeSummary[]; openId?: string; onOpen: (id: string) => void; onOpenChange: (id: string) => void; docName?: string }) {
  // ripples of the source document and changes brought in from other documents, newest first (changes-logic.ts)
  return (
    <Section title="Change history">
      <ul className="list-plain rp-history">
        {historyOf(ripples, changes).map((e) => e.kind === 'change' ? <li key={e.change.id}><ChangeHistoryRow c={e.change} onOpen={() => onOpenChange(e.change.id)} /></li> : (() => { const r = e.ripple as Ripple; return (
          <li key={r.id}>
            <button type="button" className={`rp-hist${r.id === openId ? ' on' : ''}`} onClick={() => onOpen(r.id)}>
              <span className="num small">{fmtWhen(r.createdAt)}</span>
              <span className="grow ellipsis small">{docName ?? 'Source document'}, version {r.fromVersion} to {r.toVersion}: {r.diff.changed} changed, {r.diff.added} added, {r.diff.removed} removed; {plural(r.stale.length, 'item')} stale</span>
              <Pill tone={r.state === 'proposed' ? 'amber' : r.state === 'dismissed' ? 'quiet' : 'green'}>{r.state}</Pill>
            </button>
          </li>
        ); })())}
      </ul>
    </Section>
  );
}

export type { ReactNode };
