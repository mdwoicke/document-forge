// Bring a reply back: upload the returned Word, Excel or filled-in PDF file, or paste the email text. Every row is shown for review
// next to what is on record now; only the rows the reviewer ticks are recorded, under the name of who replied.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ApplyReplyResult, ReplyImport, ReplyRow, SharePack } from '@shared/share.ts';
import { api, messageOf } from '../../api/client.ts';
import { Dialog } from '../../components/Dialog.tsx';
import { Button, Callout, Field, Segmented, Tag, plural } from '../../components/primitives.tsx';
import { Loading } from '../../components/states.tsx';
import { toast } from '../../store/ui.ts';
import { useProject } from '../../store/project.ts';
import { choicesFor, longDate, tickedByDefault } from './logic.ts';

const STATE_LABEL: Record<ReplyRow['state'], string> = { open: 'Open', 'already-settled': 'Settled since', changed: 'Changed since', removed: 'Removed' };
const MAX_FILE = 10 * 1024 * 1024;
const MAX_TEXT = 200 * 1024;

interface Draft { tick: boolean; text: string; choice?: string; overwrite: boolean }

export function ReplyReview({ projectKey, pack, canRecord, recordReason, onChanged, onClose }: {
  projectKey: string; pack: SharePack; canRecord: boolean; recordReason?: string; onChanged: () => void; onClose: () => void;
}) {
  const [imports, setImports] = useState<ReplyImport[]>();
  const [imp, setImp] = useState<ReplyImport>();
  const [how, setHow] = useState<'file' | 'text'>('file');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const [respondent, setRespondent] = useState('');
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [result, setResult] = useState<ApplyReplyResult>();
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api.share.replies(projectKey, pack.id).then((l) => { setImports(l); }).catch((e) => setErr(messageOf(e)));
  }, [projectKey, pack.id]);

  const open = (i: ReplyImport) => {
    setImp(i); setResult(undefined);
    setDrafts(Object.fromEntries(i.rows.map((r) => [r.ref, { tick: canRecord && tickedByDefault(r), text: r.reply, choice: r.choice, overwrite: false }])));
  };

  const bring = async (file?: File) => {
    setErr(undefined);
    if (file && file.size > MAX_FILE) { setErr('That file is larger than 10 MB. Save the reply without pictures, or paste the text instead.'); return; }
    if (!file && !text.trim()) { setErr('Paste the reply text first.'); return; }
    if (!file && text.length > MAX_TEXT) { setErr('That text is longer than 200 KB. Paste only the reply, without the quoted earlier messages.'); return; }
    setBusy(true);
    try {
      const i = file ? await api.share.importFile(projectKey, pack.id, file) : await api.share.importText(projectKey, pack.id, text);
      setImports((l) => [i, ...(l ?? [])]);
      open(i); setText('');
      onChanged();
    } catch (e) { setErr(messageOf(e)); }
    finally { setBusy(false); if (fileRef.current) fileRef.current.value = ''; }
  };

  const ticked = useMemo(() => (imp ? imp.rows.filter((r) => drafts[r.ref]?.tick) : []), [imp, drafts]);
  const record = async () => {
    if (!imp) return;
    if (!respondent.trim()) { setErr('Say who replied (a name or a role) before recording.'); return; }
    setBusy(true); setErr(undefined);
    try {
      const r = await api.share.apply(projectKey, pack.id, imp.id, { respondent: respondent.trim(), rows: ticked.map((row) => ({ ref: row.ref, text: drafts[row.ref].text, choice: drafts[row.ref].choice, ...(drafts[row.ref].overwrite ? { overwrite: true } : {}) })) });
      setResult(r);
      setImports((l) => l?.map((x) => (x.id === r.import.id ? r.import : x)));
      open(r.import); setResult(r);
      toast(r.applied.length ? `Recorded ${plural(r.applied.length, 'answer')}${r.skipped.length ? `; ${r.skipped.length} not recorded` : ''}.` : 'Nothing was recorded. See the reasons below.', r.applied.length ? 'green' : 'neutral');
      void useProject.getState().refreshStages();
      onChanged();
    } catch (e) { setErr(messageOf(e)); }
    finally { setBusy(false); }
  };

  const set = (ref: string, d: Partial<Draft>) => setDrafts((s) => ({ ...s, [ref]: { ...s[ref], ...d } }));

  return (
    <Dialog open onClose={onClose} wide title={`Import a reply to ${pack.id}`} description={`${pack.title}. Nothing is recorded until you review the rows and press Record.`}>
      {!imp && (
        <div className="stack">
          <p className="muted">Bring a reply back: upload the returned file or paste the email text. Each answer is shown beside what is on record now, and only the rows you tick are recorded.</p>
          <Segmented label="How the reply came back" value={how} onChange={setHow} options={[{ value: 'file', label: 'The returned file' }, { value: 'text', label: 'Pasted email text' }]} />
          {how === 'file' ? (
            <Field label="The Word, Excel or filled-in PDF file that came back" hint="Up to 10 MB. It is read for its answers only; nothing in it is run or sent anywhere.">
              <input ref={fileRef} type="file" accept=".docx,.xlsx,.pdf" disabled={!canRecord || busy} aria-label="Choose the returned file"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) void bring(f); }} />
            </Field>
          ) : (
            <Field label="The reply email, pasted" hint={`Answers are matched by their reference at the start of a line (for example "Q-02: …"). Up to 200 KB.`}>
              <textarea className="input" rows={10} value={text} disabled={!canRecord || busy} onChange={(e) => setText(e.target.value)} aria-label="The reply email, pasted" placeholder={`Q-02: Hold the file for 4 hours.\nQ-08: Yes.`} />
            </Field>
          )}
          {how === 'text' && <div className="row"><span className="spacer" /><Button variant="primary" icon="upload" disabled={busy} disabledReason={canRecord ? undefined : recordReason} onClick={() => void bring()}>Read the reply</Button></div>}
          {!canRecord && <p className="small muted">{recordReason}</p>}
          {err && <Callout tone="red" icon="alert">{err}</Callout>}
          <h3 className="h3">Replies already imported</h3>
          {!imports ? <Loading lines={2} label="Loading the replies" /> : !imports.length ? <p className="small muted">None yet.</p> : (
            <ul className="list-plain stack" style={{ gap: 6 }}>
              {imports.map((i) => {
                const done = i.rows.filter((r) => r.appliedAt).length;
                return <li key={i.id} className="row"><Button size="sm" onClick={() => open(i)}>Review</Button><span className="small">{i.fileName ?? (i.source === 'text' ? 'Pasted text' : i.source)} · {longDate(i.importedAt)} by {i.importedBy} · {plural(i.rows.filter((r) => r.reply || r.choice).length, 'answer')} came back{done ? `, ${done} recorded` : ''}</span></li>;
              })}
            </ul>
          )}
        </div>
      )}
      {imp && (
        <div className="stack">
          <div className="row">
            <Button size="sm" variant="ghost" icon="arrowLeft" onClick={() => { setImp(undefined); setResult(undefined); setErr(undefined); }}>Back</Button>
            <span className="small muted">{imp.fileName ?? 'Pasted text'} · read {longDate(imp.importedAt)} · {plural(imp.rows.length, 'item')}</span>
          </div>
          {result && (
            <Callout tone={result.applied.length ? 'green' : undefined} icon={result.applied.length ? 'check' : 'info'}>
              <div><b>{result.applied.length ? `Recorded: ${result.applied.join(', ')}.` : 'Nothing was recorded.'}</b>
                {result.skipped.length > 0 && <ul className="small" style={{ margin: '4px 0 0' }}>{result.skipped.map((s) => <li key={s.ref}><b>{s.ref}</b>: {s.reason}</li>)}</ul>}</div>
            </Callout>
          )}
          <div className="rr-wrap">
            <table className="table rr-table">
              <caption className="sr-only">Rows of the reply, to review before recording</caption>
              <thead><tr><th scope="col">Record</th><th scope="col">Item</th><th scope="col">On record now</th><th scope="col">The reply</th></tr></thead>
              <tbody>
                {imp.rows.map((r) => {
                  const d = drafts[r.ref] ?? { tick: false, text: r.reply, overwrite: false };
                  const choices = choicesFor(r.itemKind);
                  const off = !canRecord || !!r.appliedAt || r.state === 'removed';
                  return (
                    <tr key={r.ref} className={r.warning && !r.appliedAt ? 'rr-warn' : ''}>
                      <td className="rr-tick">
                        <input type="checkbox" checked={d.tick} disabled={off} onChange={(e) => set(r.ref, { tick: e.target.checked })} aria-label={`Record the reply for ${r.ref}`} />
                      </td>
                      <td className="rr-item">
                        <div className="row" style={{ gap: 6 }}><b className="id">{r.ref}</b><Tag tone={r.state === 'open' ? undefined : r.state === 'removed' ? 'red' : 'amber'}>{STATE_LABEL[r.state]}</Tag>{r.appliedAt && <Tag tone="green">Recorded {longDate(r.appliedAt)}</Tag>}</div>
                        <p className="small">{r.prompt}</p>
                        {r.warning && !r.appliedAt && <p className="small rr-note">{r.warning}</p>}
                      </td>
                      <td className="small">{r.current || <span className="muted">Nothing yet</span>}</td>
                      <td>
                        {choices.length > 0 && (
                          <select className="select sm" value={d.choice ?? ''} disabled={off} aria-label={`Choice for ${r.ref}`} onChange={(e) => set(r.ref, { choice: e.target.value || undefined })}>
                            <option value="">No choice</option>{choices.map((c) => <option key={c} value={c}>{c}</option>)}
                          </select>
                        )}
                        <textarea className="input" rows={Math.min(6, Math.max(2, Math.ceil(d.text.length / 60)))} value={d.text} disabled={off} placeholder="Left blank in the reply" aria-label={`Reply for ${r.ref}`} onChange={(e) => set(r.ref, { text: e.target.value })} />
                        {r.state === 'already-settled' && r.itemKind !== 'decision' && !r.appliedAt && (
                          <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={d.overwrite} disabled={off} onChange={(e) => set(r.ref, { overwrite: e.target.checked })} />Replace the answer on record</label>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {imp.unmatched.length > 0 && (
            <details className="rr-unmatched" open>
              <summary><b>Text that matched no item ({imp.unmatched.length})</b> <span className="small muted">Read it in case an answer was written outside its box; copy it into a row above if so.</span></summary>
              <ul className="list-plain">{imp.unmatched.map((u, i) => <li key={i}><pre>{u}</pre></li>)}</ul>
            </details>
          )}
          {err && <Callout tone="red" icon="alert">{err}</Callout>}
          <div className="row rr-foot">
            <Field label="Who replied (a name or a role)" htmlFor="rr-who"><input id="rr-who" className="input" maxLength={120} value={respondent} disabled={!canRecord} onChange={(e) => setRespondent(e.target.value)} placeholder="For example: Enrollment Operations Manager" /></Field>
            <span className="spacer" />
            <Button onClick={onClose}>Close</Button>
            <Button variant="primary" icon="check" disabled={busy || !ticked.length || !respondent.trim()} disabledReason={canRecord ? undefined : recordReason} onClick={() => void record()}>
              Record selected answers{ticked.length ? ` (${ticked.length})` : ''}
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
