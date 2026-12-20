// Plan > Stakeholders: the people and roles named anywhere in the uploaded documents (sign-off tables, revision
// history, attendee lists, named owners) and what the project ties to them. Read on the server without a model.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Sentence, StaffNameStatus, Stakeholder, StakeholderMention, StakeholderRegister, StakeholderTie } from '@shared/types.ts';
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

const TIE_WORD: Record<StakeholderTie['kind'], [string, string]> = {
  approval: ['approval', 'approvals'], question: ['question', 'questions'], action: ['action', 'actions'], risk: ['risk', 'risks'], requirement: ['owned item', 'owned items'],
};

/** Open the source panel at one sentence, in whichever document holds it. */
export function openSentence(s: Sentence, title: string) {
  useTrace.setState({
    focusId: s.id, seed: { kind: 'sentence', title }, trace: { focus: s.id, upstream: [], downstream: [], sentences: [s] },
    loading: false, error: undefined, lineage: new Set([s.id]), focusSentence: s.id, stripOpen: false,
  });
  useUi.getState().toggleSource(true);
}

export function StakeholdersRegister({ projectKey }: { projectKey: string }) {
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
  const rows = useMemo(() => {
    if (!reg) return [];
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return reg.stakeholders.filter((s) => (doc === 'all' || s.mentions.some((m) => m.docId === doc))
      && words.every((w) => [s.name, s.role, s.organisation].some((x) => x?.toLowerCase().includes(w))));
  }, [reg, q, doc]);
  if (err) return <ErrorState compact title="The stakeholders could not be read" message={err} onRetry={load} />;
  if (!reg) return <Loading lines={5} label="Reading the documents for stakeholders" />;
  if (!reg.stakeholders.length) return <Empty icon="users" title="No stakeholders found" why="No stakeholders were found in the uploaded documents. Sign-off tables, attendee lists and named owners are read automatically." />;

  const named = reg.stakeholders.filter((s) => s.nameStatus === 'named').length;
  const withheld = reg.stakeholders.filter((s) => s.nameStatus === 'withheld').length;
  const none = reg.stakeholders.filter((s) => s.nameStatus === 'none').length;
  const docsWith = reg.documents.filter((d) => reg.stakeholders.some((s) => s.mentions.some((m) => m.docId === d.id)));
  const cols: Column<Stakeholder>[] = [
    { key: 'name', header: 'Name', sort: (r) => `${r.nameStatus === 'named' ? 0 : r.nameStatus === 'withheld' ? 1 : 2}${r.name ?? r.role ?? ''}`, render: (r) => (
      r.nameStatus === 'named' ? <b>{r.name}</b>
        : r.nameStatus === 'withheld' ? <span className="muted">Name withheld by scrubbing{r.mentions.some((m) => !reg.readDocs?.includes(m.docId)) && <><br /><span className="xsmall">Upload the document again to read names</span></>}</span>
          : <span className="amber-text">No named person yet</span>) },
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
    ) : <span className="small muted">Only as the role questions or risks are routed to</span> },
    { key: 'places', header: 'Places', tight: true, num: true, sort: (r) => r.places, render: (r) => r.places },
    { key: 'ties', header: 'Tied to in the project', sort: (r) => r.ties.length, render: (r) => <Ties ties={r.ties} /> },
  ];
  return (
    <div className="stack sh-tab">
      <p className="small">
        {summarySentence(reg, docsWith.length, named, withheld, none)}
        {' '}Read on this computer from sign-off tables, revision history, attendee lists and named owners; building this list sends nothing to a model.
      </p>
      <StaffNameNotes documents={reg.documents} />
      {none > 0 && <p className="small amber-text">{plural(none, 'role')} {none === 1 ? 'is' : 'are'} named with no person against {none === 1 ? 'it' : 'them'}. Someone has to answer for each.</p>}
      <div className="row wrap sh-filters">
        <label className="sr-only" htmlFor="sh-q">Search stakeholders</label>
        <input id="sh-q" className="input sm" placeholder="Search names, roles and teams" value={q} onChange={(e) => setQ(e.target.value)} />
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
      </div>
      <Table rows={rows} columns={cols} rowKey={(r) => r.key} label="Stakeholders" rowClass={(r) => (r.nameStatus === 'none' ? 'amber-row' : undefined)}
        empty={<Empty icon="users" title="No stakeholders match" why="Clear the search or choose all documents." />} />
    </div>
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

/** Name placeholders the scrubber left in a mention's sentence, such as [NAME-8]. */
const MASK = /\[NAME-\d+\]/g;
function masks(m: StakeholderMention): string[] { return [...new Set(m.sentence.text.match(MASK) ?? [])]; }

/** One sentence: people named, roles with no named person, and places a name is masked in the source text. */
function summarySentence(reg: StakeholderRegister, docs: number, named: number, withheld: number, none: number): string {
  const masked = new Set(reg.stakeholders.flatMap((s) => s.mentions.filter((m) => masks(m).length > 0).map((m) => `${m.docId}:${m.sentenceId}`))).size;
  const people = named + withheld;
  const parts = [
    `${plural(people, 'person is', 'people are')} named${withheld ? ` (${withheld} of them only as a masked placeholder this computer cannot read)` : ''}`,
    `${plural(none, 'role has', 'roles have')} no named person`,
    masked ? `the source text shows a placeholder such as [NAME-1] instead of a name in ${plural(masked, 'place')}` : 'no name is replaced by a placeholder in the source text',
  ];
  return `In the ${plural(docs, 'document')} that name someone: ${parts[0]}, ${parts[1]}, and ${parts[2]}.`;
}

function Ties({ ties }: { ties: StakeholderTie[] }) {
  if (!ties.length) return <span className="small muted">Nothing yet</span>;
  const counts = (Object.keys(TIE_WORD) as StakeholderTie['kind'][]).map((k) => [k, ties.filter((t) => t.kind === k).length] as const).filter(([, n]) => n);
  return (
    <details className="sh-ties">
      <summary className="small">{counts.map(([k, n]) => `${n} ${TIE_WORD[k][n === 1 ? 0 : 1]}`).join(', ')}</summary>
      <ul className="list-plain">
        {ties.slice(0, 20).map((t, i) => <li key={i} className="small">{t.id && <span className="id">{t.id}</span>} {t.kind === 'approval' ? <Tag>{t.text.split(':')[0]}</Tag> : null} {t.kind === 'approval' ? t.text.split(':').slice(1).join(':') : t.text}</li>)}
        {ties.length > 20 && <li className="xsmall muted">and {ties.length - 20} more</li>}
      </ul>
    </details>
  );
}
