// Register > Feature forms (design 8): one Word form per feature, for business sign-off and the developer handshake.
// The outline comes from the team's template once it is uploaded (until then the built-in outline is used and every
// form says so); the list of features with Preview and Download Word; Download all; the sign-off state, recorded here
// or on Features (Forge only records what a person sets). Rules only: no model writes any part of a form.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Callout, Pill, plural, type Tone } from '../../components/primitives.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import { MOCK, messageOf } from '../../api/client.ts';
import { useRole } from '../../store/session.ts';
import { formsApi } from './forms-api.ts';
import {
  FEATURES_PAGE, SIGNOFF_OPTIONS, canSetSignoff, canWriteTemplate, dayText, openItemsText, outlineSourceText, pageOf, signoffText, signoffWhyNot,
  sizeText, slotCounts, slotText, templateFileProblem, templateWhyNot, zipText, type FeatureForm, type FormsFeature, type FormsList,
} from './forms-logic.ts';
import { registerHref } from './register-shell-logic.ts';
import FormPreview from './forms-preview.tsx';
import '../../styles/register-forms.css';

const STATE_TONE: Record<string, Tone> = { 'not-sent': 'neutral', sent: 'teal', 'signed-off': 'green', 'changes-asked': 'amber' };

const OFFLINE_FILES = 'The offline preview makes no files. Run Document Forge with its server to download forms.';

interface Say { text: string; tone: 'ok' | 'bad' }

export default function FormsTab({ projectKey }: { projectKey: string }) {
  const role = useRole();
  const [list, setList] = useState<FormsList>();
  const [error, setError] = useState<string>();
  const [page, setPage] = useState(0);
  const [say, setSay] = useState<Say>();
  const [busy, setBusy] = useState<string>();
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [preview, setPreview] = useState<{ id: string; form?: FeatureForm; error?: string }>();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const fileRef = useRef<HTMLInputElement>(null);
  const previewRef = useRef<HTMLElement>(null);
  const canTemplate = canWriteTemplate(role);
  const canSign = canSetSignoff(role);

  const load = useCallback(async () => {
    try { setList(await formsApi.list(projectKey)); setError(undefined); } catch (e) { setError(messageOf(e)); }
  }, [projectKey]);
  useEffect(() => { void load(); }, [load]);

  const openPreview = useCallback(async (id: string, focus = true) => {
    setPreview({ id });
    try {
      const form = await formsApi.preview(projectKey, id);
      setPreview({ id, form });
    } catch (e) { setPreview({ id, error: messageOf(e) }); }
    if (focus) requestAnimationFrame(() => previewRef.current?.focus());
  }, [projectKey]);

  const afterChange = async (text: string) => {
    setSay({ text, tone: 'ok' });
    await load();
    if (preview?.id) await openPreview(preview.id, false);
  };

  const onFile = async (file: File | undefined) => {
    if (fileRef.current) fileRef.current.value = '';
    if (!file) return;
    const problem = templateFileProblem(file.name, file.size);
    if (problem) { setSay({ text: problem, tone: 'bad' }); return; }
    setBusy('upload');
    try {
      const r = await formsApi.uploadTemplate(projectKey, file) as { outline?: { headings?: unknown[] }; slots?: { kind: string }[] };
      const n = r.outline?.headings?.length ?? 0;
      const team = r.slots?.filter((s) => s.kind === 'unmatched').length ?? 0;
      await afterChange(`Template uploaded: ${plural(n, 'heading')} read and used as the outline${team ? `; ${plural(team, 'heading')} to be completed by the team` : ''}. Every form now follows it.`);
    } catch (e) { setSay({ text: messageOf(e), tone: 'bad' }); } finally { setBusy(undefined); }
  };

  const removeTemplate = async () => {
    setConfirmRemove(false);
    setBusy('remove');
    try {
      await formsApi.removeTemplate(projectKey);
      await afterChange('Template removed. The forms use the built-in outline again and say it is assumed.');
    } catch (e) { setSay({ text: messageOf(e), tone: 'bad' }); } finally { setBusy(undefined); }
  };

  const recordSignoff = async (f: FormsFeature) => {
    const state = draft[f.id] ?? f.signoff;
    setBusy(`signoff-${f.id}`);
    try {
      await formsApi.setSignoff(projectKey, f.id, state, f.rev);
      setDraft((d) => { const n = { ...d }; delete n[f.id]; return n; });
      await afterChange(`Sign-off state of ${f.id} recorded as ${SIGNOFF_OPTIONS.find((o) => o.value === state)?.label ?? state}. Sign-off itself happens on the form.`);
    } catch (e) { setSay({ text: messageOf(e), tone: 'bad' }); await load(); } finally { setBusy(undefined); }
  };

  if (error && !list) return <div data-testid="register-forms"><ErrorState title="The feature forms could not be loaded" message={error} onRetry={() => void load()} /></div>;
  if (!list) return <div data-testid="register-forms"><Loading lines={5} label="Reading the feature forms" /></div>;

  const o = list.outline;
  const counts = slotCounts(list.slots);
  const pg = pageOf(list.features, page, FEATURES_PAGE);
  const zip = zipText(list);

  return (
    <div data-testid="register-forms" className="stack forms">
      <p className="forms-lede">
        A feature form is a Word document for business sign-off and the developer handshake, one per feature. Document Forge
        fills it by rules from the register: every requirement word for word, with its sheet, row and source. Sign-off happens on
        the form; here you only record the state a person set.
      </p>
      <p role="status" aria-live="polite" className={`forms-say ${say ? say.tone : ''}`} data-testid="forms-say">{say?.text ?? ''}</p>

      {/* ---------------- the outline ---------------- */}
      <section className="card forms-outline" aria-labelledby="forms-outline-h" data-testid="forms-outline">
        <div className="card-head">
          <h3 id="forms-outline-h">Outline of every form</h3>
          <input ref={fileRef} type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" hidden
            data-testid="forms-template-input" onChange={(e) => void onFile(e.target.files?.[0])} />
          <Button icon="upload" onClick={() => fileRef.current?.click()} disabledReason={canTemplate ? (MOCK ? 'The offline preview does not read files.' : undefined) : templateWhyNot(role)}
            disabled={busy === 'upload'} data-testid="forms-template-upload">
            {busy === 'upload' ? 'Reading the template' : o.source === 'template' ? 'Upload a newer template' : "Upload the team's template"}
          </Button>
          {o.source === 'template' && (
            <Button variant="ghost" icon="trash" onClick={() => setConfirmRemove(true)} disabledReason={canTemplate ? undefined : templateWhyNot(role)}
              disabled={busy === 'remove'} data-testid="forms-template-remove">Remove the template</Button>
          )}
        </div>
        <div className="card-body stack">
          {o.assumed
            ? <Callout tone="amber"><span data-testid="forms-assumed-note">{outlineSourceText(o)}</span></Callout>
            : <p data-testid="forms-outline-source">{outlineSourceText(o)}</p>}
          <p className="small muted">
            A template is a Word file (.docx, at most 20 MB) whose section titles use the styles Heading 1, Heading 2 or Heading 3.
            Each heading gets the part of the form whose words it uses (requirement, flow or process, new or current, assumption or
            question, size or estimate, Jira or story, sign or approval, summary or overview). Nothing is ever left out.
          </p>
          <p className="small"><strong>{plural(counts.filled, 'heading')} filled by Document Forge</strong>{counts.team ? `, ${plural(counts.team, 'heading')} to be completed by the team` : ''}{counts.added ? `, ${plural(counts.added, 'part')} added at the end` : ''}.</p>
          <ol className="forms-outline-list" aria-label="Headings of the form, in order">
            {list.slots.map((s, i) => (
              <li key={i} className={`level-${s.level} ${s.kind}`} data-kind={s.kind}>
                <span className="forms-outline-head">{s.heading}</span>
                <span className={`forms-outline-what ${s.kind}`}>
                  {s.kind === 'unmatched' && <span className="forms-flag">For the team</span>}
                  {s.kind === 'added' && <span className="forms-flag added">Added</span>}
                  {slotText(s)}
                </span>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* ---------------- features and their forms ---------------- */}
      <section className="card forms-list" aria-labelledby="forms-list-h" data-testid="forms-list">
        <div className="card-head">
          <h3 id="forms-list-h">Features and their forms</h3>
          {zip.ok && !MOCK
            ? <a className="btn" href={formsApi.zipUrl(projectKey)} download data-testid="forms-download-all">Download all</a>
            : <Button disabledReason={MOCK ? OFFLINE_FILES : zip.text} data-testid="forms-download-all">Download all</Button>}
        </div>
        <div className="card-body stack">
          {!list.features.length ? (
            <Empty icon="doc" title="No features yet, so no forms"
              why="A form is made for each feature. Group Dev requirements into features on the Features tab first; their forms appear here."
              action={<a className="btn primary" href={registerHref(projectKey, 'features')}>Go to Features</a>} />
          ) : (
            <>
              <p className="small muted">{zip.text} {canSign ? 'Choose a sign-off state and press Record to keep what a person decided on the form.' : signoffWhyNot(role)}</p>
              {!list.checkAvailable && <Callout tone="amber">The check could not be read, so open warnings are not counted and the forms say so.</Callout>}
              <div className="forms-table-wrap">
                <table className="table forms-features" aria-label="Features and their forms">
                  <thead>
                    <tr><th scope="col">Feature</th><th scope="col">Rows</th><th scope="col">Size</th><th scope="col">Assumptions and open questions</th><th scope="col">Sign-off state</th><th scope="col">Form</th></tr>
                  </thead>
                  <tbody>
                    {pg.items.map((f) => {
                      const st = signoffText(f);
                      const chosen = draft[f.id] ?? f.signoff;
                      return (
                        <tr key={f.id} data-feature={f.id}>
                          <th scope="row"><span className="mono">{f.id}</span><span className="forms-name">{f.name}</span></th>
                          <td>{f.rows}</td>
                          <td>{f.size ? f.size : <em className="muted">{sizeText(f.size)}</em>}</td>
                          <td>{f.openItems ? <span className="forms-open-count">{openItemsText(f.openItems)}</span> : <span className="muted">{openItemsText(f.openItems)}</span>}</td>
                          <td>
                            <div className="forms-signoff-cell">
                              <span><Pill tone={STATE_TONE[f.signoff] ?? 'neutral'}>{st.word}</Pill></span>
                              <span className="small muted">{st.by}</span>
                              <span className="row wrap">
                                <label className="sr-only" htmlFor={`forms-so-${f.id}`}>Sign-off state of {f.id}</label>
                                <select id={`forms-so-${f.id}`} className="select forms-so-select" value={chosen} disabled={!canSign || busy === `signoff-${f.id}`}
                                  onChange={(e) => setDraft((d) => ({ ...d, [f.id]: e.target.value }))}>
                                  {SIGNOFF_OPTIONS.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
                                </select>
                                <Button size="sm" onClick={() => void recordSignoff(f)} disabledReason={canSign ? undefined : signoffWhyNot(role)}
                                  disabled={chosen === f.signoff || busy === `signoff-${f.id}`}>Record</Button>
                              </span>
                            </div>
                          </td>
                          <td>
                            <span className="row wrap">
                              <Button size="sm" icon="doc" onClick={() => void openPreview(f.id)} aria-label={`Preview the form of ${f.id}`}>Preview</Button>
                              {MOCK
                                ? <Button size="sm" disabledReason={OFFLINE_FILES}>Download Word</Button>
                                : <a className="btn sm" href={formsApi.docxUrl(projectKey, f.id)} download aria-label={`Download the Word form of ${f.id}`} data-testid={`forms-docx-${f.id}`}>Download Word</a>}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {pg.pages > 1 && (
                <nav className="row wrap forms-pager" aria-label="Pages of features">
                  <Button size="sm" onClick={() => setPage(pg.page - 1)} disabled={pg.page === 0}>Previous</Button>
                  <span className="small">Features {pg.from} to {pg.to} of {list.features.length}, page {pg.page + 1} of {pg.pages}</span>
                  <Button size="sm" onClick={() => setPage(pg.page + 1)} disabled={pg.page >= pg.pages - 1}>Next</Button>
                </nav>
              )}
            </>
          )}
        </div>
      </section>

      {/* ---------------- the preview ---------------- */}
      {preview && (
        <section className="card forms-preview" aria-labelledby="forms-preview-h" ref={previewRef} tabIndex={-1} data-testid="forms-preview">
          <div className="card-head">
            <h3 id="forms-preview-h">Preview of the form of {preview.id}</h3>
            {!MOCK && <a className="btn sm" href={formsApi.docxUrl(projectKey, preview.id)} download>Download Word</a>}
            <Button size="sm" variant="ghost" icon="close" onClick={() => setPreview(undefined)}>Close the preview</Button>
          </div>
          <div className="card-body">
            <p className="small muted">The same headings and parts as the Word file, made from the same data. Text is shown exactly as stored.</p>
            {preview.error ? <ErrorState title="The form could not be made" message={preview.error} onRetry={() => void openPreview(preview.id)} compact />
              : !preview.form ? <Loading lines={4} label="Making the form" />
                : <FormPreview form={preview.form} />}
          </div>
        </section>
      )}

      <Dialog open={confirmRemove} onClose={() => setConfirmRemove(false)} title="Remove the template?"
        description={o.fileName ? `The template ${o.fileName}${o.uploadedAt ? `, uploaded on ${dayText(o.uploadedAt)}` : ''}, is removed.` : undefined}
        footer={<><Button onClick={() => setConfirmRemove(false)}>Keep it</Button><Button variant="danger" onClick={() => void removeTemplate()} data-testid="forms-template-remove-confirm">Remove the template</Button></>}>
        <p>The forms go back to the built-in outline and say again that it is assumed until the team&apos;s template arrives. You can upload the template again at any time.</p>
      </Dialog>
    </div>
  );
}
