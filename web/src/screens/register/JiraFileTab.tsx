// Register > Jira file (design 6.6): the gate banner, shared Jira mode with its sentence and team label, the tree as five
// levels with a count each, the hierarchy profile form, the synced-types warning, Download CSV and Download Excel
// (disabled with the reason while a refusal applies), a paged preview of the exact file rows and the ready JQL with a
// copy button each. Cell text is shown as text only. Nothing is written to Jira and no model is used.
import { useCallback, useEffect, useState } from 'react';
import { SOLUTION_LABEL, SOLUTION_VALUES, type RegisterJiraProfile } from '../../../../shared/reqregister.ts';
import { ApiError, messageOf } from '../../api/client.ts';
import { Dialog } from '../../components/Dialog.tsx';
import { Button, Callout } from '../../components/primitives.tsx';
import { ErrorState, Loading } from '../../components/states.tsx';
import { copyText } from '../../lib/clipboard.ts';
import { can, useRole, whyNot } from '../../store/session.ts';
import { GateBanner } from './GateBanner.tsx';
import { refreshRegisterMode } from './register-mode.ts';
import { jiraFileApi } from './jirafile-api.ts';
import {
  KIND_WORDS, PREVIEW_PAGE, SHARED_OFF_CONFIRM, SHARED_OFF_SENTENCE, SHARED_ON_SENTENCE, copyProfile, downloadBlockReason, labelProblem,
  leftOutLines, levelCountWords, levelLines, pageLabel, plural, previewBlockedText, profileProblems, rowLabels, sameProfile, sharedSwitchReason,
  syncedConfirmLabel, syncedWarning, verbatimLines, type JiraFileState, type JiraRowsPage,
} from './jirafile-logic.ts';
import { rowHref } from './rows-logic.ts';
import { ProfileForm } from './jirafile-profile.tsx';
import '../../styles/register-jira.css';

type Notice = { tone: 'green' | 'amber' | 'red'; text: string };

export default function JiraFileTab({ projectKey }: { projectKey: string }) {
  const role = useRole();
  const editReason = can.edit(role) ? undefined : whyNot.edit(role);
  const [data, setData] = useState<JiraFileState | null>(null);
  const [draft, setDraft] = useState<RegisterJiraProfile | null>(null);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [announce, setAnnounce] = useState('');
  const [syncedOk, setSyncedOk] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const [teamLabel, setTeamLabel] = useState('');
  const [page, setPage] = useState<JiraRowsPage | null>(null);
  const [pageError, setPageError] = useState<string>();
  const [offset, setOffset] = useState(0);
  const [pageTick, setPageTick] = useState(0);

  const say = useCallback((text: string) => { setAnnounce(''); requestAnimationFrame(() => setAnnounce(text)); }, []);
  const tell = (n: Notice) => { setNotice(n); say(n.text); };

  const take = useCallback((s: JiraFileState) => {
    setData(s); setDraft(copyProfile(s.profile)); setTeamLabel(s.mode.teamLabel);
  }, []);

  const load = useCallback(async () => {
    setError(undefined);
    try { take(await jiraFileApi.get(projectKey)); } catch (e) { setError(messageOf(e)); }
  }, [projectKey, take]);
  useEffect(() => { void load(); }, [load]);

  // the preview page follows the saved profile (rev) and the offset; it is not asked for while the file is refused
  useEffect(() => {
    if (!data || previewBlockedText(data)) { setPage(null); return; }
    let live = true;
    setPageError(undefined);
    jiraFileApi.rows(projectKey, offset, PREVIEW_PAGE).then((p) => { if (live) setPage(p); }).catch((e) => { if (live) setPageError(messageOf(e)); });
    return () => { live = false; };
  }, [projectKey, offset, data, pageTick]);

  /** Every write and download goes through here: one at a time, the result said in words. A 409 means the register
   *  or the gate changed: the state is read again (the form keeps what the person typed), as the message says. */
  const act = async (label: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(label); setNotice(null);
    try { await fn(); } catch (e) {
      tell({ tone: 'red', text: messageOf(e) });
      if (e instanceof ApiError && e.status === 409) {
        try { const s = await jiraFileApi.get(projectKey); setData(s); } catch { /* the message above stands */ }
      }
    } finally { setBusy(null); }
  };

  if (error) return <ErrorState title="The Jira file could not be loaded" message={error} onRetry={() => void load()} />;
  if (!data || !draft) return <Loading lines={6} label="Making the Jira file" />;

  const dirty = !sameProfile(draft, data.profile);
  const problems = profileProblems(draft);
  const blockReason = downloadBlockReason(data, syncedOk, dirty, 'csv');
  const xlsxReason = downloadBlockReason(data, syncedOk, dirty, 'xlsx');
  const previewBlocked = previewBlockedText(data);
  const verbatim = verbatimLines(data);
  const synced = data.syncedHits.length > 0;
  const shared = data.mode.sharedJira;
  const switchReason = sharedSwitchReason(role, shared);
  const labelWhy = labelProblem(teamLabel);
  const labelChanged = teamLabel.trim() !== data.mode.teamLabel;

  const save = () => act('save', async () => {
    const s = await jiraFileApi.saveProfile(projectKey, draft, data.rev);
    take(s); setOffset(0);
    tell({ tone: 'green', text: `Profile saved. The tree, the preview and the file now follow it: ${plural(s.issues, 'issue')} in the file.` });
  });
  const reset = () => act('reset', async () => {
    const s = await jiraFileApi.resetProfile(projectKey);
    take(s); setOffset(0);
    tell({ tone: 'green', text: 'The saved profile was removed. The default profile is used again.' });
  });
  const download = (format: 'csv' | 'xlsx') => act(format, async () => {
    const r = await jiraFileApi.download(projectKey, format, syncedOk);
    tell({ tone: 'green', text: `Downloaded ${r.fileName} (${Math.max(1, Math.round(r.bytes / 1024)).toLocaleString('en-GB')} KB, ${plural(data.issues, 'issue')}). Import it into Jira yourself; the Import guide sheet of the Excel file says how.` });
  });
  const setShared = (on: boolean, label?: string) => act('shared', async () => {
    const s = await jiraFileApi.setShared(projectKey, on, label, data.rev);
    take(s);
    await refreshRegisterMode(projectKey);
    tell({ tone: 'green', text: on !== shared ? (on ? 'Shared Jira mode is on. Nothing is pushed to Jira from Document Forge for this project.' : 'Shared Jira mode is off. The Jira stage may push to Jira again.') : `Team label saved: ${s.mode.teamLabel}. It is on every row of the file.` });
  });
  const copy = async (title: string, jql: string) => {
    const ok = await copyText(jql);
    say(ok ? `Copied the JQL for ${title}.` : 'The browser did not allow copying. Select the JQL and copy it by hand.');
  };

  const levels = levelLines(data);
  const leftOut = leftOutLines(data);

  return (
    <div className="rj" data-testid="register-jira" data-project={projectKey}>
      <span className="sr-only" aria-live="polite" role="status" data-testid="rj-announce">{announce}</span>

      <div className="rj-intro">
        <p>The Jira file of this register: one Initiative, a Parent Epic per top capability, an Epic per capability in scope, one Story per row word for word, and sub-tasks per Solution. Download it as CSV or Excel and import it into Jira yourself: Document Forge never writes to Jira.</p>
      </div>

      <GateBanner gate={data.gate} projectKey={projectKey} linkToCheck />

      {notice && <div className={`rj-notice ${notice.tone}`} data-testid="rj-notice">{notice.text}</div>}

      {/* ---- shared Jira mode ---- */}
      <section className={`card card-pad rj-shared ${shared ? 'on' : 'off'}`} aria-labelledby="rj-shared-h" data-testid="rj-shared" data-on={shared}>
        <div className="rj-shared-head">
          <h3 id="rj-shared-h">Shared Jira mode <span className={`rj-state ${shared ? 'on' : 'off'}`} data-testid="rj-shared-state">{shared ? 'On' : 'Off'}</span></h3>
          <Button variant={shared ? 'default' : 'primary'} disabledReason={busy ? undefined : switchReason} disabled={!!busy} data-testid="rj-shared-toggle"
            onClick={() => (shared ? setConfirmOff(true) : setShared(true))}>
            {shared ? 'Switch shared Jira mode off' : 'Switch shared Jira mode on'}
          </Button>
        </div>
        <p data-testid="rj-shared-sentence">{shared ? SHARED_ON_SENTENCE : SHARED_OFF_SENTENCE}</p>
        <div className="rj-team">
          <div className="field rj-field">
            <label htmlFor="rj-team-label">Team label</label>
            <input id="rj-team-label" className="input sm" value={teamLabel} maxLength={255} disabled={!!editReason} title={editReason} data-testid="rj-team-label"
              aria-invalid={!!labelWhy} aria-describedby="rj-team-hint" onChange={(e) => setTeamLabel(e.target.value)} />
            <span className={labelWhy ? 'err' : 'hint'} id="rj-team-hint">
              {labelWhy ?? `On every row of the file, so this team's work can be filtered in or out of the roadmap sync.${data.mode.teamLabelIsDefault ? ' This is the default.' : ''}${editReason ? ` ${editReason}` : ''}`}
            </span>
          </div>
          <Button size="sm" disabledReason={editReason ?? (labelWhy ? labelWhy : !labelChanged ? 'The team label has not changed.' : undefined)} disabled={!!busy} data-testid="rj-team-save"
            onClick={() => setShared(shared, teamLabel.trim())}>Save the team label</Button>
        </div>
      </section>

      <Dialog open={confirmOff} onClose={() => setConfirmOff(false)} title="Switch shared Jira mode off?"
        footer={<><Button onClick={() => setConfirmOff(false)}>Keep it on</Button><Button variant="danger" data-testid="rj-shared-off-confirm" onClick={() => { setConfirmOff(false); void setShared(false); }}>Switch it off</Button></>}>
        <p>{SHARED_OFF_CONFIRM}</p>
        <p className="muted small">Only an admin can do this, and it is recorded in the audit trail.</p>
      </Dialog>

      <div className="rj-two">
        {/* ---- the tree ---- */}
        <section className="card card-pad rj-tree" aria-labelledby="rj-tree-h" data-testid="rj-tree">
          <h3 id="rj-tree-h">What the file holds</h3>
          {dirty && <p className="rj-dirty-note">The tree shows the saved profile. Save your changes to see them here.</p>}
          <ol className="rj-levels">
            {levels.map((l, i) => (
              <li key={l.id} className={`rj-level ${l.asLabel ? 'as-label' : ''}`} style={{ marginLeft: `calc(${i} * var(--s4))` }} data-testid={`rj-level-${l.id}`} data-count={l.count} data-label={l.asLabel}>
                <div className="rj-level-head">
                  <strong>{l.name}</strong>
                  <span className="rj-level-count">{levelCountWords(l)}</span>
                  {l.type && <span className="rj-level-type">type {l.type}</span>}
                </div>
                <p className="rj-level-detail">{l.detail}</p>
              </li>
            ))}
          </ol>
          <h4>Stories per Solution</h4>
          <ul className="rj-sol-counts" data-testid="rj-solution-counts">
            {SOLUTION_VALUES.map((v) => <li key={v}><strong>{data.bySolution[v].toLocaleString('en-GB')}</strong> {SOLUTION_LABEL[v]}</li>)}
            <li><strong>{data.bySolution.blank.toLocaleString('en-GB')}</strong> blank (no label, no sub-tasks)</li>
            {data.bySolution.unknown > 0 && <li><strong>{data.bySolution.unknown.toLocaleString('en-GB')}</strong> not one of the three</li>}
          </ul>
          {leftOut.length > 0 && (
            <>
              <h4>Rows not in the file</h4>
              <ul className="rj-left-out" data-testid="rj-left-out">
                {leftOut.map((x) => (
                  <li key={x.reason} className={x.reason === 'excluded' ? 'decided' : 'refused'} data-reason={x.reason}>
                    <strong>{x.count.toLocaleString('en-GB')}</strong> {x.words}{x.reason === 'excluded' ? '' : ' (the file is refused until this is fixed)'}:{' '}
                    <span className="rj-ids">{x.ids.map((id, i) => <span key={id}>{i ? ', ' : ''}<a href={rowHref(projectKey, id)}>{id}</a></span>)}{x.count > x.ids.length ? ` and ${(x.count - x.ids.length).toLocaleString('en-GB')} more` : ''}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {data.featuresLeftOut.length > 0 && (
            <ul className="rj-left-out">
              {data.featuresLeftOut.map((f) => <li key={f.id}>Feature <span className="rj-ids">{f.id}</span> has no anchor issue: {f.reason}.</li>)}
            </ul>
          )}
        </section>

        {/* ---- download ---- */}
        <section className="card card-pad rj-download" aria-labelledby="rj-dl-h" data-testid="rj-download">
          <h3 id="rj-dl-h">Download</h3>
          <p>{plural(data.issues, 'issue')} in parent-first order. The Excel file adds an import guide, the ready JQL, a hierarchy check with the counts per level and the requirement text exactly as stored.</p>
          {synced && (
            <div className="rj-synced" data-testid="rj-synced-warning">
              <Callout tone="amber" icon="alert">{syncedWarning(data.syncedHits)}</Callout>
              <label className="rj-check">
                <input type="checkbox" checked={syncedOk} onChange={(e) => setSyncedOk(e.target.checked)} data-testid="rj-synced-ok" />
                <span>{syncedConfirmLabel(data.syncedHits)}</span>
              </label>
            </div>
          )}
          <div className="rj-dl-actions">
            <Button variant="primary" icon="file" disabledReason={busy ? undefined : blockReason} disabled={!!busy} onClick={() => void download('csv')} data-testid="rj-download-csv">
              {busy === 'csv' ? 'Making the CSV...' : 'Download CSV'}
            </Button>
            <Button icon="file" disabledReason={busy ? undefined : xlsxReason} disabled={!!busy} onClick={() => void download('xlsx')} data-testid="rj-download-xlsx">
              {busy === 'xlsx' ? 'Making the Excel file...' : 'Download Excel'}
            </Button>
          </div>
          {blockReason && <p className="rj-block-reason" data-testid="rj-download-reason"><strong>Why the buttons are off:</strong> {blockReason}</p>}
          {!blockReason && xlsxReason && <p className="rj-block-reason" data-testid="rj-download-xlsx-reason"><strong>Why Download Excel is off:</strong> {xlsxReason}</p>}
          {verbatim.length > 0 && (
            <div className="rj-verbatim" data-testid="rj-verbatim">
              <h4>Word for word</h4>
              <ul>
                {verbatim.map((v) => (
                  <li key={v.id} className={`rj-verbatim-line ${v.tone}`} data-testid={`rj-verbatim-${v.id}`}>
                    <span className="rj-verbatim-tag">{v.tone === 'amber' ? 'Check these' : 'Note'}</span> {v.text}
                    {v.ids.length > 0 && (
                      <span className="rj-ids"> Rows: {v.ids.map((id, i) => <span key={id}>{i ? ', ' : ''}<a href={rowHref(projectKey, id)}>{id}</a></span>)}{v.more > 0 ? ` and ${v.more.toLocaleString('en-GB')} more` : ''}.</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {!data.validation.ok && (
            <div className="rj-validation" data-testid="rj-validation">
              <p><strong>The hierarchy check finds {plural(data.validation.errorCount, 'problem')}:</strong></p>
              <ul>{data.validation.errors.slice(0, 5).map((e) => <li key={`${e.row}-${e.code}`}>{e.message}</li>)}</ul>
            </div>
          )}
        </section>
      </div>

      {/* ---- the profile ---- */}
      <section className="card rj-profile" aria-labelledby="rj-profile-h" data-testid="rj-profile">
        <div className="card-head rj-profile-head">
          <h3 id="rj-profile-h">Jira hierarchy profile</h3>
          {data.profileSaved
            ? <span className="rj-saved" data-testid="rj-profile-state">Saved{data.profileUpdatedByRole ? ` by an ${data.profileUpdatedByRole}` : ''}{data.profileUpdatedAt ? ` on ${new Date(data.profileUpdatedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}` : ''}</span>
            : <span className="rj-default" data-testid="rj-profile-state">Default, not saved yet</span>}
          {dirty && <span className="rj-unsaved" data-testid="rj-profile-dirty">Changes not saved</span>}
        </div>
        <div className="card-body">
          {data.profileStoredProblem && <Callout tone="amber" icon="alert">{data.profileStoredProblem}</Callout>}
          {editReason && <p className="rj-readonly">{editReason} The profile is shown read only.</p>}
          <ProfileForm profile={draft} set={(fn) => setDraft((d) => (d ? fn(d) : d))} editReason={editReason} say={say} />
          {problems.length > 0 && (
            <div className="rj-problems" role="alert" data-testid="rj-profile-problems">
              <p><strong>Fix these before saving:</strong></p>
              <ul>{problems.map((p) => <li key={p}>{p}</li>)}</ul>
            </div>
          )}
          <div className="rj-profile-actions">
            <Button variant="primary" onClick={save} disabled={!!busy} data-testid="rj-profile-save"
              disabledReason={editReason ?? (problems.length ? 'Fix the problems listed above first.' : !dirty && data.profileSaved ? 'Nothing has changed since the last save.' : undefined)}>
              {busy === 'save' ? 'Saving...' : data.profileSaved ? 'Save the profile' : 'Save this profile'}
            </Button>
            <Button onClick={() => { setDraft(copyProfile(data.profile)); say('Changes discarded. The form shows the profile in force.'); }} disabledReason={!dirty ? 'There are no changes to discard.' : undefined}>Discard changes</Button>
            {data.profileSaved && (
              <Button variant="ghost" onClick={reset} disabled={!!busy} disabledReason={editReason} data-testid="rj-profile-reset">Go back to the default profile</Button>
            )}
          </div>
        </div>
      </section>

      {/* ---- preview ---- */}
      <section className="card rj-preview" aria-labelledby="rj-preview-h" data-testid="rj-preview">
        <div className="card-head"><h3 id="rj-preview-h">Preview of the file rows</h3></div>
        <div className="card-body">
          {previewBlocked && <p className="rj-preview-blocked" data-testid="rj-preview-blocked">{previewBlocked}</p>}
          {!previewBlocked && pageError && <ErrorState compact title="The preview could not be loaded" message={pageError} onRetry={() => setPageTick((t) => t + 1)} />}
          {!previewBlocked && !page && !pageError && <Loading lines={4} label="Reading the file rows" />}
          {!previewBlocked && page && page.total === 0 && <p className="muted">The file has no rows yet.</p>}
          {!previewBlocked && page && page.total > 0 && (
            <>
              <div className="rj-pager">
                <span aria-live="polite" data-testid="rj-page-label">{pageLabel(page.offset, page.rows.length, page.total)}</span>
                <Button size="sm" disabled={page.offset === 0} onClick={() => setOffset(Math.max(0, page.offset - PREVIEW_PAGE))}>Previous rows</Button>
                <Button size="sm" disabled={page.offset + page.rows.length >= page.total} onClick={() => setOffset(page.offset + PREVIEW_PAGE)}>Next rows</Button>
              </div>
              <div className="table-wrap rj-table-wrap" tabIndex={0} role="region" aria-label="File rows">
                <table className="table rj-table" data-testid="rj-preview-table">
                  <thead>
                    <tr>
                      <th scope="col">Issue ID</th><th scope="col">Issue Type</th><th scope="col">Summary</th><th scope="col">Parent</th>
                      <th scope="col">Labels</th><th scope="col">Register ID</th>
                    </tr>
                  </thead>
                  <tbody>
                    {page.rows.map((r, i) => {
                      const h = page.headers;
                      const kind = page.kinds[i];
                      return (
                        <tr key={r[0]} className={`rj-row ${kind}`} data-kind={kind}>
                          <td className="mono">{r[h.indexOf('Issue ID')]}</td>
                          <td>{r[h.indexOf('Issue Type')]}<span className="sr-only">, {KIND_WORDS[kind]}</span></td>
                          <td className="rj-sum">{r[h.indexOf('Summary')]}</td>
                          <td className="mono">{r[h.indexOf('Parent')] || r[h.indexOf('Parent (sub-tasks only)')]}</td>
                          <td className="rj-labels">{rowLabels(h, r).map((l) => <span key={l} className="rj-label">{l}</span>)}</td>
                          <td className="mono">{r[h.indexOf('Register ID')]}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </section>

      {/* ---- ready JQL ---- */}
      <section className="card rj-jql" aria-labelledby="rj-jql-h" data-testid="rj-jql">
        <div className="card-head"><h3 id="rj-jql-h">Ready JQL</h3></div>
        <div className="card-body">
          <p className="hint">Paste a line into Jira's issue search (switch it to JQL) after the import. The project key and the labels are filled in from the profile.</p>
          <ul className="rj-jql-list">
            {data.jql.map((l) => (
              <li key={l.id} className="rj-jql-line" data-jql={l.id}>
                <div className="rj-jql-head">
                  <strong>{l.title}</strong>
                  {l.jql && <Button size="sm" icon="copy" onClick={() => void copy(l.title, l.jql)} aria-label={`Copy the JQL for ${l.title}`}>Copy</Button>}
                </div>
                {l.jql && <code className="rj-jql-code">{l.jql}</code>}
                {l.note && <p className="hint">{l.note}</p>}
              </li>
            ))}
          </ul>
        </div>
      </section>
    </div>
  );
}
