// Register > Set up, write-back (design 13.3). Two parts:
//   1. Download the kept register workbook with Document Forge's changes written in (Solution where a person set or
//      normalised it, Feature, Jira key and Register ID), every changed cell coloured and listed on a "Forge changes"
//      sheet. The Final Requirement and every other cell are not written. What exceljs keeps and loses is said plainly.
//   2. Record Jira keys from the write-back workbook (keys typed in) or a Jira export (CSV or Excel): Preview writes
//      nothing; Record sends the same file again with the revision and the preview's plan, and is refused when either
//      changed. Every refused line is listed with its reason; a key that would replace a different one needs a tick.
// Viewers and reviewers download, and see the key controls disabled with the reason. Text only: no HTML from the server.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Callout } from '../../components/primitives.tsx';
import { ErrorState, Loading } from '../../components/states.tsx';
import { ApiError, MOCK, messageOf } from '../../api/client.ts';
import { useRole } from '../../store/session.ts';
import { refreshRegisterMode } from './register-mode.ts';
import { writebackApi } from './writeback-api.ts';
import {
  JOIN_WORDS, KEY_FILE_ACCEPT, allShown, canRecordKeys, columnWhys, confirmText, keyFileProblem, plural, previewText, recordWhyNot, refusalGroups,
  refusalLine, resultText, targetRef, targetWords, toggleTick, writesText, type KeyPreview, type WritebackInfo,
} from './writeback-logic.ts';
import '../../styles/register-writeback.css';

interface Say { text: string; tone: 'ok' | 'bad' }

export default function WritebackPanel({ projectKey }: { projectKey: string }) {
  const role = useRole();
  const [info, setInfo] = useState<WritebackInfo>();
  const [error, setError] = useState<string>();
  const [say, setSay] = useState<Say>();
  const [busy, setBusy] = useState<'preview' | 'confirm'>();
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<KeyPreview>();
  const [ticks, setTicks] = useState<Set<string>>(new Set());
  const fileRef = useRef<HTMLInputElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const why = recordWhyNot(role);

  const load = useCallback(async () => {
    try { setInfo(await writebackApi.info(projectKey)); setError(undefined); } catch (e) { setError(messageOf(e)); }
  }, [projectKey]);
  useEffect(() => { void load(); }, [load]);
  // a new preview takes the focus once it is on screen, so a keyboard or screen reader user lands on it
  const [shown, setShown] = useState(0);
  useEffect(() => { if (shown) resultRef.current?.focus(); }, [shown]);

  const clear = () => { setPreview(undefined); setFile(undefined); setTicks(new Set()); };

  const runPreview = async (f: File) => {
    const problem = keyFileProblem(f);
    if (problem) { clear(); setSay({ text: problem, tone: 'bad' }); return; }
    setBusy('preview'); setSay(undefined);
    try {
      const pv = await writebackApi.preview(projectKey, f);
      setFile(f); setPreview(pv); setTicks(new Set()); setShown((x) => x + 1);
      setSay({ text: previewText(pv.plan, pv.sourceLabel), tone: 'ok' });
    } catch (e) { clear(); setSay({ text: messageOf(e), tone: 'bad' }); } finally { setBusy(undefined); }
  };

  const runConfirm = async () => {
    if (!file || !preview) return;
    setBusy('confirm');
    const replaceAll = preview.plan.replaces.length > 0 && !preview.plan.cut.replaces && ticks.size === preview.plan.replaces.length;
    try {
      const r = await writebackApi.confirm(projectKey, file, { rev: preview.rev, planHash: preview.plan.planHash, replace: [...ticks], replaceAll });
      clear();
      setSay({ text: resultText(r), tone: 'ok' });
      await load();
      await refreshRegisterMode(projectKey);
    } catch (e) {
      const stale = e instanceof ApiError && e.code === 'conflict';
      if (stale) clear();
      setSay({ text: messageOf(e), tone: 'bad' });
    } finally { setBusy(undefined); }
  };

  if (error) return <section className="card wb" data-testid="register-writeback"><ErrorState title="Write-back could not be loaded" message={error} onRetry={() => void load()} /></section>;
  if (!info) return <section className="card wb" data-testid="register-writeback"><Loading lines={4} label="Reading the write-back" /></section>;

  const p = preview?.plan;
  const downloadWhy = MOCK ? 'The offline preview makes no files. Run Document Forge with its server to download.' : !info.available ? (info.why ?? 'Nothing to download yet.') : undefined;

  return (
    <section className="card wb" data-testid="register-writeback" aria-labelledby="wb-title">
      <div className="card-head"><h3 id="wb-title">Write back to the register workbook</h3></div>
      <div className="card-body wb-body">
        <p className="sr-only" aria-live="polite" role="status" data-testid="wb-announce">{say?.text ?? ''}</p>

        {/* ---------------- 1. download ---------------- */}
        <div className="wb-part" data-testid="wb-download-part">
          <h4>Download the register with Document Forge&apos;s changes</h4>
          <p className="wb-lede">
            The kept copy of {info.fileName ? <b>{info.fileName}</b> : 'the register workbook'} with these cells written in. The Final Requirement and every other
            cell are not written. Each changed cell is filled {info.fillWords ?? 'light yellow'}, and a sheet called &quot;{info.changesSheet ?? 'Forge changes'}&quot; lists every change with the value before and after.
            {info.changesSheet && info.changesSheet !== 'Forge changes' && ' Your workbook already has a sheet called "Forge changes" that Document Forge did not write, so it is kept and the changes go on this sheet instead.'}
          </p>
          {!info.available && <Callout tone="amber" icon="alert"><span data-testid="wb-unavailable">{info.why}</span></Callout>}
          {info.plan && (
            <ul className="wb-writes" data-testid="wb-writes">
              {writesText(info.plan.counts, info.plan.columns).map((t) => <li key={t}>{t}</li>)}
            </ul>
          )}
          {info.plan && columnWhys(info.plan.columns).length > 0 && (
            <details className="wb-details" data-testid="wb-columns">
              <summary>Which columns Document Forge writes in, and why</summary>
              <ul>{columnWhys(info.plan.columns).map((t) => <li key={t}>{t}</li>)}</ul>
            </details>
          )}
          <p className="wb-note">Solution is written only where someone set or normalised it in Document Forge, and only as Dev, Config or Business Process. A blank or unknown Solution stays as typed.</p>
          {info.skipped.length > 0 && (
            <details className="wb-details" data-testid="wb-skipped">
              <summary>{plural(info.plan?.counts.skipped ?? info.skipped.length, 'cell')} not written, and why</summary>
              <ul>{info.skipped.map((s) => <li key={`${s.registerId}-${s.field}`}>{s.registerId}, cell {s.letter}{s.row}: not written because {s.reason}.</li>)}</ul>
            </details>
          )}
          <div className="wb-actions">
            {downloadWhy
              ? <Button variant="primary" icon="file" disabledReason={downloadWhy}>Download the workbook</Button>
              : <a className="btn primary" href={writebackApi.xlsxUrl(projectKey)} download data-testid="wb-download">Download the workbook</a>}
            {info.downloadName && <span className="wb-file">{info.downloadName}</span>}
          </div>
          <details className="wb-details" data-testid="wb-fidelity">
            <summary>What comes through the download, and what may not</summary>
            <div className="wb-fidelity">
              <div><h5>Tested and kept</h5><ul>{info.survives.map((t) => <li key={t}>{t}</li>)}</ul></div>
              <div><h5>Tested and lost</h5><ul>{info.lost.map((t) => <li key={t}>{t}</li>)}</ul></div>
              <div><h5>Not tested, so not promised</h5><ul>{info.notVerified.map((t) => <li key={t}>{t}</li>)}</ul></div>
            </div>
          </details>
          {info.inYourFile.length > 0 && (
            <Callout tone="amber" icon="alert">
              <span data-testid="wb-in-your-file">Your workbook holds {info.inYourFile.join('; ')}. Open the download in Excel and check these before you share it.</span>
            </Callout>
          )}
        </div>

        {/* ---------------- 2. record Jira keys ---------------- */}
        <div className="wb-part" data-testid="wb-keys-part">
          <h4>Record Jira keys</h4>
          <p className="wb-lede">
            After the Jira file is imported, record each story&apos;s key here so it shows on Rows, on feature forms and in the next download. Choose the downloaded
            workbook with keys typed in its Jira key column, or a Jira export as CSV or Excel ({info.keyFileLimitMb} MB at most). Nothing is guessed: a line that
            does not join to exactly one row is listed with the reason. The file is read once and not kept.
          </p>
          <p className="wb-status" data-testid="wb-key-status">
            Keys recorded now: {plural(info.rowsWithKeys, 'row')} of {plural(info.plan?.rows ?? 0, 'row')}{info.features ? `, ${plural(info.featuresWithKeys, 'feature')} of ${info.features}` : ''}.
          </p>
          <Callout tone="amber" icon="alert"><span data-testid="wb-assumed">{info.jiraExportAssumed}</span></Callout>
          <details className="wb-details" data-testid="wb-join-order">
            <summary>How each line is joined to a row</summary>
            <ol>{info.joinOrder.map((t) => <li key={t}>{t}</li>)}</ol>
          </details>
          <div className="wb-actions">
            <Button variant={p ? 'default' : 'primary'} icon="key" disabledReason={why} disabled={!!busy} onClick={() => fileRef.current?.click()} data-testid="wb-choose">
              {busy === 'preview' ? 'Reading the file' : p ? 'Choose another file' : 'Choose a file to preview'}
            </Button>
            <input ref={fileRef} type="file" accept={KEY_FILE_ACCEPT} className="sr-only" tabIndex={-1} aria-hidden="true" data-testid="wb-file-input" disabled={!canRecordKeys(role)}
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void runPreview(f); }} />
            {file && <span className="wb-file">{file.name}</span>}
          </div>
          {why && <p className="wb-note" data-testid="wb-why">{why}</p>}
          {say && <p className={`wb-say ${say.tone}`} data-testid="wb-say">{say.text}</p>}

          {p && preview && (
            <div className="wb-result" ref={resultRef} tabIndex={-1} data-testid="wb-preview" aria-label="Preview of the keys to record">
              <p className="wb-meta">
                Read as {preview.sourceLabel}{p.sheet ? `, sheet "${p.sheet}"` : ''}; keys from the column &quot;{p.keyColumn}&quot;.
                {p.otherIssues > 0 && ` ${plural(p.otherIssues, 'sub-task, epic or initiative line')} set apart, not joined.`}
                {p.blank > 0 && ` ${plural(p.blank, 'line')} with no key left alone (a blank never removes a key).`}
                {p.repeated > 0 && ` ${plural(p.repeated, 'line')} repeating another line exactly.`}
              </p>

              {p.writes.length > 0 && (
                <div className="wb-block" data-testid="wb-writes-list">
                  <h5>To record ({p.counts.writes.toLocaleString('en-GB')})</h5>
                  <div className="table-wrap wb-table-wrap">
                    <table className="table wb-table">
                      <caption className="sr-only">Keys to record</caption>
                      <thead><tr><th scope="col">Line</th><th scope="col">Row or feature</th><th scope="col">Key</th><th scope="col">Joined by</th></tr></thead>
                      <tbody>{p.writes.map((w) => <tr key={targetRef(w)}><td>{w.line}</td><td>{targetWords(w)}</td><td className="wb-key">{w.key}</td><td>{JOIN_WORDS[w.joinedBy]}</td></tr>)}</tbody>
                    </table>
                  </div>
                  {p.cut.writes && <p className="wb-note">The first {p.writes.length.toLocaleString('en-GB')} are shown; all {p.counts.writes.toLocaleString('en-GB')} are recorded.</p>}
                </div>
              )}

              {p.replaces.length > 0 && (
                <fieldset className="wb-block wb-replace" data-testid="wb-replaces">
                  <legend>Would replace a different key ({p.counts.replaces.toLocaleString('en-GB')}): tick each one to replace</legend>
                  <label className="wb-tick wb-tick-all">
                    <input type="checkbox" checked={ticks.size === p.replaces.length} data-testid="wb-replace-all"
                      onChange={(e) => setTicks(e.target.checked ? allShown(p) : new Set())} />
                    Replace all shown
                  </label>
                  <ul className="wb-replace-list">
                    {p.replaces.map((r) => (
                      <li key={targetRef(r)}>
                        <label className="wb-tick">
                          <input type="checkbox" checked={ticks.has(targetRef(r))} data-testid={`wb-replace-${r.id}`}
                            onChange={(e) => setTicks(toggleTick(ticks, targetRef(r), e.target.checked))} />
                          {targetWords(r)}: replace <span className="wb-key">{r.from}</span> with <span className="wb-key">{r.key}</span> (line {r.line})
                        </label>
                      </li>
                    ))}
                  </ul>
                  {p.cut.replaces && <p className="wb-note">Only the first {p.replaces.length.toLocaleString('en-GB')} are shown and can be ticked.</p>}
                </fieldset>
              )}

              {p.refused.length > 0 && (
                <div className="wb-block wb-refused" data-testid="wb-refused">
                  <h5>Refused ({p.counts.refused.toLocaleString('en-GB')}): nothing is recorded for these lines</h5>
                  {refusalGroups(p.refused).map((g) => (
                    <div key={g.code} className="wb-refusal" data-testid={`wb-refusal-${g.code}`}>
                      <p className="wb-reason">{g.reason} <span className="muted">({plural(g.items.length, 'line')})</span></p>
                      <ul>{g.items.map((r) => <li key={`${r.line}-${r.code}-${r.target?.id ?? ''}`}>{refusalLine(r, p.source)}</li>)}</ul>
                    </div>
                  ))}
                  {p.cut.refused && <p className="wb-note">The first {p.refused.length.toLocaleString('en-GB')} are listed.</p>}
                </div>
              )}

              {p.unchanged > 0 && <p className="wb-note" data-testid="wb-unchanged">{plural(p.unchanged, 'key')} in the file {p.unchanged === 1 ? 'is' : 'are'} already recorded as given.</p>}

              <div className="wb-actions">
                <Button variant="primary" icon="check" disabledReason={why ?? (p.counts.writes + ticks.size === 0 ? 'Nothing to record: no new key, and no replacement ticked.' : undefined)}
                  disabled={!!busy} onClick={() => void runConfirm()} data-testid="wb-confirm">
                  {busy === 'confirm' ? 'Recording' : confirmText(p, ticks.size)}
                </Button>
                <Button variant="ghost" disabled={!!busy} onClick={() => { clear(); setSay({ text: 'Preview closed. Nothing was recorded.', tone: 'ok' }); }} data-testid="wb-cancel">Close the preview</Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
