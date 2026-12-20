// A model-drafted suggestion for what to assume on one question. It is shown, never used: the question changes only
// when the person presses "Approve and record" (which records them, not the model, as having accepted it).
import { useEffect, useState } from 'react';
import { Button, Tag } from './primitives.tsx';
import { useDrafts } from '../store/drafts.ts';

export function DraftSuggestion({ projectKey, id, disabledReason, onApprove, onEdit }: {
  projectKey: string; id: string; disabledReason?: string;
  /** Record the suggestion as the stated assumption. */
  onApprove: (text: string) => Promise<void>;
  /** Put the suggestion in the answer box so it can be changed before saving. */
  onEdit: (text: string) => void;
}) {
  const key = useDrafts((s) => s.key);
  const loaded = useDrafts((s) => s.loaded);
  const draft = useDrafts((s) => s.byId[id]);
  const job = useDrafts((s) => s.job);
  const unavailable = useDrafts((s) => s.unavailable);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (key !== projectKey || !loaded) void useDrafts.getState().load(projectKey); }, [projectKey, key, loaded]);

  const running = !!job?.running;
  const mine = running && job!.ids.includes(id);
  const now = running && job!.current === id;
  const draftOne = () => useDrafts.getState().run(projectKey, [id]);
  const blocked = disabledReason ?? unavailable ?? (running && !mine ? 'Another suggestion is being drafted. Wait for it to finish.' : undefined);

  if (!loaded) return null;
  if (mine) return (
    <div className="draft" role="status" data-no-trace>
      <span className="spin" aria-hidden="true" /> <span className="small">{now ? `The model is drafting a suggestion for ${id}. This can take a minute.` : `${id} is waiting its turn (${job!.done} of ${job!.total} drafted).`}</span>
    </div>
  );
  if (!draft) return (
    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }} data-no-trace>
      <Button size="sm" icon="sparkle" onClick={draftOne} disabledReason={blocked} aria-label={`Draft a suggested assumption for ${id}`}
        title="Asks the model for a suggested assumption, from this question and its requirements. Nothing is used until you approve it.">Draft a suggestion</Button>
      {unavailable && !disabledReason && <span className="xsmall muted">{unavailable}</span>}
    </div>
  );
  return (
    <div className="draft" role="group" aria-label={`Suggested assumption for ${id}`} data-no-trace>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <Tag tone="amber">{draft.canAssume ? 'suggestion, not used yet' : 'no safe assumption'}</Tag>
        <span className="xsmall muted">Drafted by the model ({draft.model}) from the question and its requirements. Review it before you use it.</span>
      </div>
      {draft.canAssume
        ? <p className="draft-text">{draft.text}</p>
        : <p className="small" style={{ margin: 0 }}>The model found nothing in the requirements to base an assumption on. This one needs a real answer.</p>}
      {draft.basis && <p className="small muted" style={{ margin: 0 }}><b>Why:</b> {draft.basis}{draft.requirementIds.length ? ` (${draft.requirementIds.join(', ')})` : ''}</p>}
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <span className="spacer" />
        <Button size="sm" variant="ghost" onClick={() => useDrafts.getState().discard(projectKey, id)} disabledReason={disabledReason} aria-label={`Discard the suggestion for ${id}`}>Discard</Button>
        <Button size="sm" variant="ghost" onClick={draftOne} disabledReason={blocked} aria-label={`Draft the suggestion for ${id} again`}>Draft again</Button>
        {draft.canAssume && <Button size="sm" onClick={() => onEdit(draft.text)} disabledReason={disabledReason} aria-label={`Edit the suggestion for ${id} first`} title="Puts the suggestion in the box so you can change it. Nothing is saved yet.">Edit first</Button>}
        {draft.canAssume && <Button size="sm" variant="primary" disabled={busy} disabledReason={disabledReason} aria-label={`Approve the suggestion for ${id} and record it`}
          title="Records this as the working assumption, accepted by you. The question stays on record for the role to confirm."
          onClick={async () => { setBusy(true); try { await onApprove(draft.text); } finally { setBusy(false); void useDrafts.getState().load(projectKey); } }}>Approve and record</Button>}
      </div>
    </div>
  );
}

/** "Draft for all" bar for a list of questions: starts, shows progress and stops a drafting run. */
export function DraftAllBar({ projectKey, disabledReason }: { projectKey: string; disabledReason?: string }) {
  const key = useDrafts((s) => s.key);
  const loaded = useDrafts((s) => s.loaded);
  const job = useDrafts((s) => s.job);
  const pending = useDrafts((s) => s.pending);
  const ready = useDrafts((s) => Object.values(s.byId).filter((d) => d.canAssume).length);
  const unavailable = useDrafts((s) => s.unavailable);
  useEffect(() => { if (key !== projectKey || !loaded) void useDrafts.getState().load(projectKey); }, [projectKey, key, loaded]);
  if (!loaded || (!pending && !ready && !job?.running)) return null;
  return (
    <div className="draft-all" role="region" aria-label="Suggested assumptions">
      {job?.running ? (
        <>
          <span className="spin" aria-hidden="true" />
          <span className="small" role="status"><b>Drafting suggestions:</b> {job.done} of {job.total} done{job.current ? `, now ${job.current}` : ''}. You can keep working; each one appears on its question.</span>
          <span className="spacer" />
          <Button size="sm" onClick={() => useDrafts.getState().cancel(projectKey)} disabledReason={disabledReason}>Stop</Button>
        </>
      ) : (
        <>
          <span className="small">
            {pending > 0 && <><b>{pending} {pending === 1 ? 'question has' : 'questions have'} no answer or stated assumption.</b> The model can draft a suggestion for each, one after another. </>}
            {ready > 0 && <>{ready} {ready === 1 ? 'suggestion is' : 'suggestions are'} waiting for your review below. </>}
            <span className="muted">Nothing is used until you approve it.</span>
          </span>
          <span className="spacer" />
          {pending > 0 && <Button size="sm" icon="sparkle" onClick={() => useDrafts.getState().run(projectKey)} disabledReason={disabledReason ?? unavailable}
            title="Sends each question and its requirement statements to the model. About a minute per question.">Draft for all {pending}</Button>}
        </>
      )}
    </div>
  );
}
