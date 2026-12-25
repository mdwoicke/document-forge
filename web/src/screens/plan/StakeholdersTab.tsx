// Plan > Stakeholders: the people and roles named anywhere in the uploaded documents (sign-off tables, revision
// history, attendee lists, named owners) and what the project ties to them. Read on the server without a model.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Sentence, StaffNameStatus, Stakeholder, StakeholderMention, StakeholderRegister, StakeholderTie } from '@shared/types.ts';
import type { StakeholderChange } from '@shared/stakeholder-edit.ts';
import { queueDate } from '@shared/questionqueue.ts';
import { api, messageOf } from '../../api/client.ts';
import { Button, Tag, plural } from '../../components/primitives.tsx';
import { can, useRole, whyNot } from '../../store/session.ts';
import { toast } from '../../store/ui.ts';
import { Table, type Column } from '../../components/Table.tsx';
import { ErrorState, Loading, Empty } from '../../components/states.tsx';
import { useTrace } from '../../store/trace.ts';
import { useUi } from '../../store/ui.ts';
import { sentenceLabel } from '../../lib/stages.ts';
import { Icon } from '../../components/Icon.tsx';
import { useProject } from '../../store/project.ts';
import { GapsPanel, type Drafts, type SetDrafts } from './stakeholders/GapsPanel.tsx';
import { EditDialog } from './stakeholders/EditDialog.tsx';
import { DownloadDialog } from './stakeholders/DownloadDialog.tsx';
import { NAMES_LIST, PRIVATE_INPUT } from './stakeholders/RowControls.tsx';
import { conflictSentence, conflictText, gapRows, gapsOf, knownNames, masksIn, noRoleText, rowKeys, summarySentence, tagsOf, tiesText } from './stakeholders/logic.ts';
import '../../styles/stakeholders.css';

const WHY_ID = 'sh-why';

/** Open the source panel at one sentence, in whichever document holds it. */
export function openSentence(s: Sentence, title: string) {
  useTrace.setState({
    focusId: s.id, seed: { kind: 'sentence', title }, trace: { focus: s.id, upstream: [], downstream: [], sentences: [s] },
    loading: false, error: undefined, lineage: new Set([s.id]), focusSentence: s.id, stripOpen: false,
  });
  useUi.getState().toggleSource(true);
}

/** `drafts` are the names typed in the top panel and not saved yet. The Plan screen holds them, so another tab does not lose them. */
export function StakeholdersRegister({ projectKey, drafts, setDrafts }: { projectKey: string; drafts: Drafts; setDrafts: SetDrafts }) {
  const [reg, setReg] = useState<StakeholderRegister>();
  const [err, setErr] = useState<string>();
  const [q, setQ] = useState('');
  const [doc, setDoc] = useState('all');
  const role = useRole();
  const fileRef = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const reread = async (files: File[]) => {
    if (!files.length) return;
    setReading(true);
    try {
      const r = await api.plan.rereadStakeholders(projectKey, files);
      const people = r.read.reduce((n, x) => n + x.people, 0);
      toast(r.read.length ? `Read ${plural(r.read.length, 'file')} again and found ${plural(people, 'named person', 'named people')}.${r.skipped.length ? ` ${plural(r.skipped.length, 'file')} skipped: ${r.skipped[0].reason}` : ''}` : `No names were read. ${r.skipped[0]?.reason ?? ''}`);
      load();
    } catch (e) { toast(messageOf(e)); } finally { setReading(false); if (fileRef.current) fileRef.current.value = ''; }
  };
  const load = useCallback(() => { setErr(undefined); api.plan.stakeholders(projectKey).then(setReg).catch((e) => setErr(messageOf(e))); }, [projectKey]);
  useEffect(() => { load(); }, [load]);

  const projectName = useProject((s) => s.project?.name) ?? projectKey;
  const [editing, setEditing] = useState<Stakeholder>();
  const [downloading, setDownloading] = useState(false);
  const [said, setSaid] = useState('');
  const saidRef = useRef<HTMLParagraphElement>(null);
  const tabRef = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);
  const editedRecord = useRef<string>();
  const keys = useMemo(() => rowKeys(reg?.stakeholders ?? []), [reg]);
  const names = useMemo(() => (reg ? knownNames(reg) : []), [reg]);
  /** Every change goes through here: one call, then the register from the answer. A refusal is thrown to whoever asked. */
  const save = useCallback(async (changes: StakeholderChange[], words: string) => {
    setSaid('');
    try { setReg(await api.plan.editStakeholders(projectKey, changes)); }
    catch (e) { if ((e as { code?: string }).code === 'not-found') load(); throw e; }
    setSaid(words); refocus.current = true;
  }, [projectKey, load]);
  // The control that saved may be gone or disabled now. A dialog gives the keyboard back to its button; otherwise it goes to the result line.
  useEffect(() => {
    if (!refocus.current || editing) return;
    refocus.current = false;
    // a second person for the role can take the place of the row that was open: stay with the record
    const same = editedRecord.current && tabRef.current?.querySelector<HTMLElement>(`[data-record="${editedRecord.current}"]`);
    editedRecord.current = undefined;
    if (same) { same.focus(); return; }
    const at = document.activeElement as HTMLButtonElement | null;
    if (!at || at === document.body || at.disabled) saidRef.current?.focus();
  }, [reg, editing, said]);
  const rows = useMemo(() => {
    if (!reg) return [];
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return reg.stakeholders.filter((s) => (doc === 'all' || s.mentions.some((m) => m.docId === doc))
      && words.every((w) => [s.name, s.role, s.organisation, ...(s.roles ?? [])].some((x) => x?.toLowerCase().includes(w))));
  }, [reg, q, doc]);
  if (err) return <ErrorState compact title="The stakeholders could not be read" message={err} onRetry={load} />;
  if (!reg) return <Loading lines={5} label="Reading the documents for stakeholders" />;
  if (!reg.stakeholders.length && !reg.hidden?.length) return <Empty icon="users" title="No stakeholders found" why="No stakeholders were found in the uploaded documents. Sign-off tables, attendee lists and named owners are read automatically." />;

  const canEdit = can.edit(role);
  const gaps = gapsOf(reg);
  const hasGaps = gapRows(reg).length > 0;
  const edit = (r: Stakeholder) => { editedRecord.current = r.edit?.recordId; setEditing(r); };
  const goToConflict = () => {
    setQ(''); setDoc('all');
    requestAnimationFrame(() => tabRef.current?.querySelector<HTMLElement>('[data-conflict]')?.focus());
  };
  const docsWith = reg.documents.filter((d) => reg.stakeholders.some((s) => s.mentions.some((m) => m.docId === d.id)));
  const cols: Column<Stakeholder>[] = [
    { key: 'name', header: 'Name', width: 150, sort: (r) => `${r.nameStatus === 'named' ? 0 : r.nameStatus === 'withheld' ? 1 : 2}${r.name ?? r.role ?? ''}`, render: (r) => <>
      {r.nameStatus === 'named' ? <b>{r.name}</b>
        : r.nameStatus === 'withheld' ? <span className="muted">Name withheld by scrubbing{r.mentions.some((m) => !reg.readDocs?.includes(m.docId)) && <><br /><span className="xsmall">Upload the document again to read names</span></>}</span>
          : <span className="amber-text">No named person yet</span>}
      {tagsOf(r).map((t) => <span key={t.id} className={`tag stk-tag ${t.tone ?? ''}`} data-testid="sh-tag">{t.text}</span>)}
      {r.edit?.conflict && <span className="stk-conflict" data-testid="sh-conflict-line"><Icon name="alert" size={13} /> {conflictText(r)}</span>}
    </> },
    { key: 'role', header: 'Role or title', sort: (r) => r.role ?? '', render: (r) => <>{r.role ?? <span className="muted">Not stated</span>}{r.organisation && <span className="sh-org-inline xsmall muted">{r.organisation}</span>}</> },
    { key: 'org', header: 'Organisation or team', sort: (r) => r.organisation ?? '', render: (r) => r.organisation ?? '' },
    { key: 'where', header: 'Where found', render: (r) => r.mentions.length ? (
      <ul className="list-plain sh-where">
        {r.mentions.slice(0, 3).map((m) => (
          <li key={m.sentenceId}>
            <button type="button" className="linklike small" onClick={() => openSentence(m.sentence, `${m.docName}, ${sentenceLabel(m.sentenceId)}`)} title="Open the source at this sentence">
              {m.docName}, {sentenceLabel(m.sentenceId)}
            </button> <span className="xsmall muted">{m.source}</span>
            {masks(m).length > 0 && (
              <span className="xsmall sh-mask"> The source shows {masks(m).join(', ')}{r.nameStatus === 'named' && r.name ? <>: shown as <b>{r.name}</b> on this computer only.</> : '.'}</span>
            )}
          </li>
        ))}
        {r.mentions.length > 3 && <li className="xsmall muted">and {r.mentions.length - 3} more</li>}
      </ul>
    ) : <span className="small muted">{r.ties.length ? 'Only as the role questions or risks are routed to' : 'Not named in a document'}</span> },
    { key: 'places', header: 'Places', tight: true, num: true, sort: (r) => r.places, render: (r) => r.places },
    { key: 'ties', header: 'Tied to in the project', sort: (r) => r.ties.length, render: (r) => <Ties ties={r.ties} /> },
    { key: 'change', header: 'Change', tight: true, render: (r) => {
      const blocked = !canEdit ? whyNot.edit(role) : r.nameStatus !== 'named' && !r.role ? 'The document states no role here, so nothing can be recorded against it.' : undefined;
      return (
        <Button size="sm" icon="edit" data-testid="sh-edit" data-conflict={r.edit?.conflict ? '' : undefined} aria-label={`Change ${r.name ?? r.role ?? 'this entry'}`} disabled={!!blocked} title={blocked}
          aria-describedby={canEdit ? undefined : WHY_ID} data-record={r.edit?.recordId} onClick={() => edit(r)}>Change</Button>
      );
    } },
  ];
  return (
    <div className="stack sh-tab" ref={tabRef}>
      <p className="small" data-testid="sh-summary">
        {summarySentence(reg, docsWith.length)}
        {' '}Read on this computer from sign-off tables, revision history, attendee lists and named owners; building this list sends nothing to a model.
      </p>
      <StaffNameNotes documents={reg.documents} />
      {gaps.conflicts > 0 && (
        <div className="callout amber stk-banner" data-testid="sh-conflicts">
          <Icon name="alert" />
          <p>{conflictSentence(gaps.conflicts, canEdit)}</p>
          {canEdit && <Button size="sm" onClick={goToConflict}>{gaps.conflicts === 1 ? 'Go to the row' : 'Go to the first row'}</Button>}
        </div>
      )}
      {hasGaps && <GapsPanel key={projectKey} reg={reg} keys={keys} projectName={projectName} canEdit={canEdit} whyId={WHY_ID} why={whyNot.edit(role)} drafts={drafts} setDrafts={setDrafts} save={save} say={setSaid} />}
      {!hasGaps && noRoleText(reg) && <p className="small muted" data-testid="sh-no-role">{noRoleText(reg)}</p>}
      {!hasGaps && !canEdit && <p id={WHY_ID} className="small muted" data-testid="sh-why"><Icon name="lock" size={13} /> {whyNot.edit(role)}</p>}
      <p ref={saidRef} className="small stk-said" role="status" aria-live="polite" tabIndex={-1} data-testid="sh-said">{said}</p>
      <datalist id={NAMES_LIST}>{names.map((n) => <option key={n} value={n} />)}</datalist>
      <details className="sh-staff" data-testid="sh-privacy">
        <summary className="small"><Icon name="lock" size={13} /> Names typed here are stored encrypted on this computer. <span className="linklike">Where they appear</span></summary>
        <p className="small muted stk-privacy">They are never sent to a model and never written to the audit log. A typed name written in plain letters as two or three capitalised words, such as Dana Whitfield, is also removed from documents uploaded from now on. A name of another form (one word, an accent, an apostrophe or a capital inside a word, another script) is not, and the screen says so under the name when you type it. Text already stored is not changed. A saved version of a document keeps the names it showed, until that version is deleted. Typed names appear where register names already appear: the RACI, the RAID log and the other documents that list people. Those documents and the download below can leave this computer.</p>
      </details>
      <div className="row wrap sh-filters">
        <label className="sr-only" htmlFor="sh-q">Search stakeholders</label>
        <input id="sh-q" className="input sm" placeholder="Search names, roles and teams" {...PRIVATE_INPUT} value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="sr-only" htmlFor="sh-doc">Show stakeholders found in</label>
        <select id="sh-doc" className="select sm" value={doc} onChange={(e) => setDoc(e.target.value)}>
          <option value="all">All documents</option>
          {docsWith.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <span className="xsmall muted">{rows.length === reg.stakeholders.length ? '' : `${rows.length} of ${reg.stakeholders.length} shown`}</span>
        <span className="spacer" />
        <input ref={fileRef} type="file" multiple hidden onChange={(e) => reread([...(e.target.files ?? [])])} aria-hidden="true" tabIndex={-1} />
        <Button size="sm" icon="upload" disabled={!can.edit(role) || reading} title={can.edit(role) ? 'Choose the original files to read names from them again. Only names are kept, encrypted, on this computer.' : whyNot.edit(role)}
          onClick={() => fileRef.current?.click()}>{reading ? 'Reading names' : 'Read names again from a file'}</Button>
        <Button size="sm" icon="doc" data-testid="sh-csv" onClick={() => setDownloading(true)}>Download the register (CSV)</Button>
      </div>
      <div className="sh-register" data-testid="sh-register">
        <Table rows={rows} columns={cols} rowKey={(r) => keys.get(r) ?? r.key} label="Stakeholders" rowClass={(r) => (r.nameStatus === 'none' || r.edit?.conflict ? 'amber-row' : undefined)}
          onEdit={canEdit ? (r) => { if (r.nameStatus === 'named' || r.role) edit(r); } : undefined}
          empty={<Empty icon="users" title="No stakeholders match" why="Clear the search or choose all documents." />} />
      </div>
      <LeftOut hidden={reg.hidden ?? []} canEdit={canEdit} save={save} say={setSaid} />
      {editing && <EditDialog row={editing} reg={reg} save={save} onClose={() => setEditing(undefined)} />}
      {downloading && <DownloadDialog projectKey={projectKey} onClose={() => setDownloading(false)} onDone={() => setSaid('The register was downloaded. The file holds real names.')} />}
    </div>
  );
}

/** Entries a person left out, each with a way back, and records about somebody no document names now, which can be removed. */
function LeftOut({ hidden, canEdit, save, say }: { hidden: NonNullable<StakeholderRegister['hidden']>; canEdit: boolean; save: (c: StakeholderChange[], said: string) => Promise<void>; say: (t: string) => void }) {
  const [busy, setBusy] = useState(false);
  if (!hidden.length) return null;
  const clear = async (recordId: string, words: string) => {
    setBusy(true);
    try { await save([{ op: 'remove', recordId }], words); }
    catch (e) { say(`Nothing was saved. ${messageOf(e)}`); } finally { setBusy(false); }
  };
  return (
    <details className="stk-left" data-testid="sh-left-out">
      <summary className="small">Left out ({hidden.length})</summary>
      <ul className="list-plain small">
        {hidden.map((h) => h.kind === 'unmatched' ? (
          <li key={h.recordId} data-testid="sh-unmatched">
            <span>A correction or left-out entry about <b>{h.label}</b>. <span className="muted">No document names this person now.</span></span>
            <Button size="sm" icon="trash" aria-label={`Remove the entry about ${h.label}`} title={canEdit ? undefined : 'Only an author or an admin can remove this entry.'} aria-describedby={canEdit ? undefined : WHY_ID} disabled={!canEdit || busy} onClick={() => clear(h.recordId, 'Saved: 1 record cleared.')}>Remove</Button>
          </li>
        ) : (
          <li key={h.recordId}>
            <span><b>{h.label}</b> <span className="muted">{h.kind === 'role' ? 'Role' : 'Person read from a document'}, left out on {queueDate(h.at)}</span></span>
            <Button size="sm" icon="restore" aria-label={`Restore ${h.label}`} title={canEdit ? undefined : 'Only an author or an admin can put an entry back.'} aria-describedby={canEdit ? undefined : WHY_ID} disabled={!canEdit || busy} onClick={() => clear(h.recordId, 'Saved: 1 entry put back in the register.')}>Restore</Button>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Per document: were staff names removed from the text before model calls? Said plainly, document by document. */
const STAFF_NOTE: Record<StaffNameStatus, string> = {
  removed: 'Staff names were removed before model calls.',
  'not-removed': 'Staff names were not removed for this document; it was uploaded before name removal was added. Upload it again to apply it.',
  failed: 'Staff names were not removed for this document: the stakeholder reader failed on it, so names it would have found are still in the text. Upload it again to retry.',
  sample: 'This is the shipped synthetic sample. It is pinned to the earlier scrub rules so its recorded model calls replay offline; its names are invented.',
};
/** One quiet line rolled up over the documents, opening to the reason for each (the count is the length of that list). */
function StaffNameNotes({ documents }: { documents: StakeholderRegister['documents'] }) {
  if (!documents.length) return null;
  const kept = documents.filter((d) => (d.staffNames ?? 'not-removed') !== 'removed').length;
  const line = !kept ? `Staff names were removed before model calls in all ${plural(documents.length, 'document')}.`
    : kept === documents.length ? `Staff names were not removed before model calls in any of the ${plural(documents.length, 'document')}.`
    : `Staff names were removed before model calls in ${documents.length - kept} of ${plural(documents.length, 'document')}, not in the other ${kept}.`;
  return (
    <details className="sh-staff">
      <summary className="small"><Icon name="info" size={13} /> {line} <span className="linklike">Why, by document</span></summary>
    <ul className="list-plain small sh-staff-notes" aria-label="Staff names and model calls, by document">
      {documents.map((d) => {
        const st = d.staffNames ?? 'not-removed';
        const note = st === 'removed' && d.staffNamesReplaced !== undefined
          ? `Staff names were removed before model calls (${d.staffNamesReplaced} replaced).` : STAFF_NOTE[st];
        return <li key={d.id} className={st === 'removed' ? undefined : 'muted'}><b>{d.name}</b>: {note}</li>;
      })}
    </ul>
    </details>
  );
}

const masks = (m: StakeholderMention): string[] => masksIn(m.sentence.text);

function Ties({ ties }: { ties: StakeholderTie[] }) {
  if (!ties.length) return <span className="small muted">Nothing yet</span>;
  return (
    <details className="sh-ties">
      <summary className="small">{tiesText(ties)}</summary>
      <ul className="list-plain">
        {ties.slice(0, 20).map((t, i) => <li key={i} className="small">{t.id && <span className="id">{t.id}</span>} {t.kind === 'approval' ? <Tag>{t.text.split(':')[0]}</Tag> : null} {t.kind === 'approval' ? t.text.split(':').slice(1).join(':') : t.text}</li>)}
        {ties.length > 20 && <li className="xsmall muted">and {ties.length - 20} more</li>}
      </ul>
    </details>
  );
}
