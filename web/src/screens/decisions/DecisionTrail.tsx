// Decision trail (#/p/KEY/decisions): what the project's meetings settled, proposed one by one. At the top the
// meetings read, with their date, kind, size, speakers and whether staff names were removed, and "Read meetings".
// Below, the proposals grouped by kind: each with its summary, the item it changes (a before and after for a
// requirement), the cited sentences with the speaker's role and time, a confidence badge and how it was found, and
// Accept (with an optional edit) or Dismiss (with a reason). Nothing changes until a person accepts.
// Wording and grouping live in decisions-logic.ts; the calls in decisions-api.ts.
import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { DecisionProposal, DecisionTrail as Trail, MeetingDoc } from '@shared/decisions.ts';
import { messageOf } from '../../api/client.ts';
import { can, useRole, whyNot } from '../../store/session.ts';
import { toast } from '../../store/ui.ts';
import { useTrace } from '../../store/trace.ts';
import { Button, PageHead, Pill, Segmented, Tag } from '../../components/primitives.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Diff } from '../../components/Diff.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import { decisionsApi } from './decisions-api.ts';
import {
  ACCEPT_LABEL, EDIT_LABEL, KIND_SHORT, STATUS_LABEL, acceptedToast, citeWho, confidenceBadge, decidedLine, editStart, foundByText, groupProposals,
  cardTitle, meetingLine, namesStatus, plural, proposedLabel, readText, showRefreshLink, statusCounts, targetWord, type StatusFilter,
} from './decisions-logic.ts';
import '../../styles/decisions.css';

export default function DecisionTrail() {
  const { key = '' } = useParams();
  const nav = useNavigate();
  const role = useRole();
  const editReason = can.edit(role) ? undefined : whyNot.edit(role);
  const [trail, setTrail] = useState<Trail>();
  const [err, setErr] = useState<string>();
  const [reading, setReading] = useState(false);
  const [filter, setFilter] = useState<StatusFilter>('proposed');

  const load = useCallback(async () => {
    setErr(undefined);
    try { setTrail(await decisionsApi.trail(key)); } catch (e) { setErr(messageOf(e)); }
  }, [key]);
  useEffect(() => { void load(); }, [load]);

  const read = async () => {
    setReading(true);
    try {
      const before = trail?.proposals.length ?? 0;
      const t = await decisionsApi.read(key);
      setTrail(t);
      const added = t.proposals.length - before;
      toast(added > 0 ? `${plural(added, 'new proposal')} to look at.` : 'Nothing new was found in the meetings.', added > 0 ? 'green' : 'neutral');
      setFilter('proposed');
    } catch (e) { toast(messageOf(e), 'red'); } finally { setReading(false); }
  };

  const head = (
    <PageHead eyebrow="Decisions" title="Decision trail"
      lede="What your meetings settled, proposed one at a time with the words that settled it. Nothing changes until you accept it."
      actions={<Button variant="primary" icon="refresh" onClick={() => void read()} disabled={reading || !trail?.meetings.length} disabledReason={editReason}>{reading ? 'Reading the meetings…' : 'Read meetings'}</Button>} />
  );
  if (err) return <div className="decisions">{head}<ErrorState title="The decision trail could not be loaded" message={err} onRetry={load} /></div>;
  if (!trail) return <div className="decisions">{head}<Loading lines={6} label="Loading the decision trail" /></div>;

  const counts = statusCounts(trail.proposals);
  const groups = groupProposals(trail.proposals, filter);
  return (
    <div className="decisions">
      {head}
      <section className="dt-part" aria-labelledby="dt-meetings-h">
        <div className="section-head"><h2 id="dt-meetings-h">Meetings</h2><span className="muted">{trail.reader === 'model' ? 'Last read by the model' : 'Read by the built-in reader'}</span></div>
        {trail.meetings.length ? <Meetings meetings={trail.meetings} /> : (
          <Empty icon="thread" title="No meetings yet" why="Upload a meeting transcript (.vtt or .srt from Teams or Zoom, or a .docx or .txt with “Name: words” turns) or meeting notes on Intake. Speaker names are removed before anything is stored."
            action={<Button icon="upload" onClick={() => nav(`/p/${key}/intake`)}>Go to Intake</Button>} />
        )}
        <p className="dt-summary">{trail.summary}</p>
        <p className="small muted dt-reader">
          {trail.reader === 'model'
            ? 'The model was sent the meeting sentences with speaker roles only, the open questions and the requirements involved.'
            : 'The built-in reader matches meeting sentences to open questions and requirements by shared words, numbers and units, on this computer.'}
        </p>
      </section>

      {trail.proposals.length > 0 && (
        <section className="dt-part" aria-labelledby="dt-proposals-h">
          <div className="section-head dt-proposals-head">
            <h2 id="dt-proposals-h">Proposals</h2>
            <Segmented label="Show proposals" value={filter} onChange={setFilter}
              options={(['proposed', 'accepted', 'dismissed'] as StatusFilter[]).map((s) => ({ value: s, label: `${STATUS_LABEL[s]} (${counts[s]})` }))} />
          </div>
          {showRefreshLink(trail.proposals) && (
            <p className="dt-refresh">
              <Icon name="doc" />
              <span>Documents changed: refresh them so the new answers and wording are saved in new versions.</span>
              <button type="button" className="linklike" onClick={() => nav(`/p/${key}/documents/refresh`)}>Refresh the documents</button>
            </p>
          )}
          {!groups.length && <p className="muted">{filter === 'proposed' ? 'Nothing is waiting. Read the meetings again after a new one is uploaded.' : `Nothing ${STATUS_LABEL[filter].toLowerCase()} yet.`}</p>}
          {groups.map((g) => (
            <div key={g.kind} className="dt-group">
              <h3>{g.label} <span className="muted">{g.items.length}</span></h3>
              <ul className="dt-cards">
                {g.items.map((p) => <li key={p.id}><ProposalCard projectKey={key} p={p} editReason={editReason} onTrail={setTrail} /></li>)}
              </ul>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

function Meetings({ meetings }: { meetings: MeetingDoc[] }) {
  return (
    <ul className="dt-meetings">
      {meetings.map((m) => {
        const names = namesStatus(m);
        return (
          <li key={m.docId} className={`dt-meeting ${m.names === 'removed' ? '' : 'refused'}`}>
            <Icon name={m.kind === 'transcript' ? 'thread' : 'doc'} />
            <div className="dt-meeting-main">
              <b>{m.name}</b>
              <span className="small muted">{meetingLine(m)}</span>
              {names.help && <span className="small">{names.help}</span>}
            </div>
            <Pill tone={names.tone}>{names.text}</Pill>
            <span className="small muted dt-read">{readText(m)}</span>
          </li>
        );
      })}
    </ul>
  );
}

export function ProposalCard({ projectKey, p, editReason, onTrail }: { projectKey: string; p: DecisionProposal; editReason?: string; onTrail: (t: Trail) => void }) {
  const [mode, setMode] = useState<'view' | 'accept' | 'dismiss'>('view');
  const [text, setText] = useState(editStart(p));
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const badge = confidenceBadge(p.confidence);
  const open = p.status === 'proposed';

  const accept = async () => {
    setBusy(true);
    try {
      const edit = text.trim() && text.trim() !== p.proposed ? text.trim() : undefined;
      onTrail(await decisionsApi.accept(projectKey, p.id, edit));
      toast(acceptedToast(p), 'green');
    } catch (e) { toast(messageOf(e), 'red'); setBusy(false); }
  };
  const dismiss = async () => {
    setBusy(true);
    try { onTrail(await decisionsApi.dismiss(projectKey, p.id, reason.trim() || undefined)); toast(`${p.id} was dismissed. It will not be proposed again.`, 'neutral'); }
    catch (e) { toast(messageOf(e), 'red'); setBusy(false); }
  };

  return (
    <article className={`card dt-card ${p.kind} ${p.status}`} aria-labelledby={`${p.id}-h`}>
      <header className="dt-card-head">
        <Tag>{KIND_SHORT[p.kind]}</Tag>
        <h4 id={`${p.id}-h`}>{cardTitle(p)}</h4>
        <Pill tone={badge.tone}>{badge.text}</Pill>
      </header>

      {p.target && p.kind !== 'edit-requirement' && (
        <p className="dt-target">
          <button type="button" className="linklike mono" onClick={() => void useTrace.getState().select(p.target!.id)} title={`Trace ${p.target.id}`}>{p.target.id}</button>
          <span className="muted"> {targetWord(p)}: </span>{p.target.text}
        </p>
      )}
      {p.kind === 'edit-requirement' && p.target && (
        <div className="dt-diff">
          <p className="dt-target">
            <button type="button" className="linklike mono" onClick={() => void useTrace.getState().select(p.target!.id)} title={`Trace ${p.target.id}`}>{p.target.id}</button>
            <span className="muted">{p.status === 'accepted' ? ' wording before and after' : ' wording now and as proposed'}</span>
          </p>
          <Diff before={p.current ?? p.target.text} after={p.acceptedText ?? p.proposed} mode="auto" beforeLabel={p.status === 'accepted' ? 'Before' : 'Now'} afterLabel={p.status === 'accepted' ? 'After' : 'Proposed'} />
        </div>
      )}
      {p.kind !== 'edit-requirement' && (
        <div className="dt-proposed">
          <span className="eyebrow">{proposedLabel(p)}</span>
          <p>{p.acceptedText ?? p.proposed}</p>
          {p.kind === 'confirm-assumption' && p.current && <p className="small muted">Assumed until now: {p.current}</p>}
        </div>
      )}

      <ul className="dt-cites" aria-label="What was said">
        {p.cites.map((c) => (
          <li key={`${c.docId}-${c.sentenceId}`}>
            <span className="dt-who">{citeWho(c)}</span>
            <q>{c.text}</q>
            <span className="small muted">{c.docName}, {c.sentenceId}</span>
          </li>
        ))}
      </ul>
      <p className="small muted dt-why">{foundByText(p)}</p>

      {!open && <p className={`small dt-decided ${p.status}`}>{decidedLine(p)}</p>}
      {open && mode === 'view' && (
        <div className="row wrap dt-actions">
          <Button variant="approve" icon="check" onClick={() => setMode('accept')} disabledReason={editReason}>{ACCEPT_LABEL[p.kind]}</Button>
          <Button icon="close" onClick={() => setMode('dismiss')} disabledReason={editReason}>Dismiss</Button>
        </div>
      )}
      {open && mode === 'accept' && (
        <div className="dt-form">
          <label htmlFor={`${p.id}-edit`}>{EDIT_LABEL[p.kind]}<span className="muted small"> (change it first if you need to)</span></label>
          <textarea id={`${p.id}-edit`} className="textarea" rows={p.kind === 'edit-requirement' ? 3 : 4} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="row wrap">
            <Button variant="approve" icon="check" onClick={() => void accept()} disabled={busy || !text.trim()}>{busy ? 'Saving…' : ACCEPT_LABEL[p.kind]}</Button>
            <Button variant="ghost" onClick={() => { setMode('view'); setText(editStart(p)); }} disabled={busy}>Cancel</Button>
          </div>
        </div>
      )}
      {open && mode === 'dismiss' && (
        <div className="dt-form">
          <label htmlFor={`${p.id}-why`}>Why it does not apply<span className="muted small"> (optional, kept with the proposal)</span></label>
          <input id={`${p.id}-why`} className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: said in passing, not a decision" />
          <div className="row wrap">
            <Button variant="danger" icon="close" onClick={() => void dismiss()} disabled={busy}>{busy ? 'Saving…' : 'Dismiss'}</Button>
            <Button variant="ghost" onClick={() => setMode('view')} disabled={busy}>Cancel</Button>
          </div>
        </div>
      )}
    </article>
  );
}
