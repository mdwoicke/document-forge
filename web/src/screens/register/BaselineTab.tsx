// Register > Baseline (design 13.4): compare the register with the current system's Jira mapping document. Each row gets
// a suggested tag, Carried, Changed or New, worked out by rules (never a model); a person confirms or changes it. A
// feature whose rows mostly match one old feature is suggested as "existed before", so the old form may be reused; a
// person confirms it and the feature form prints it. Nothing is created on its own and the register's own cells are
// never written.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Callout, Pill, plural } from '../../components/primitives.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import { MOCK, messageOf } from '../../api/client.ts';
import { useRole } from '../../store/session.ts';
import { BASELINE_TAG_LABEL, BASELINE_TAGS, type BaselineMapping, type BaselineTagValue } from '../../../../shared/reqregister.ts';
import {
  BASELINE_ASSUMED_NOTE, BASELINE_PAGE, MEASURE_TEXT, STATE_LABEL, TAG_MEANING, type BaselineRowsPage, type RowStateFilter, type RowTagFilter,
} from '../../../../shared/reqregister-baseline.ts';
import { baselineApi } from './baseline-api.ts';
import {
  BASELINE_COLUMNS, COLUMN_HELP, COLUMN_LABEL, TAG_TONE, canWrite, columnOptions, countText, featureText, fileProblem, mappingWhyNot, pageInfo, percent,
  reasonText, sampleItems, stateText, thresholdText, whyNot, type BaselineRowLine, type BaselineSummary,
} from './baseline-logic.ts';
import { registerHref } from './register-shell-logic.ts';
import '../../styles/register-baseline.css';

interface Say { text: string; tone: 'ok' | 'bad' }
const OFFLINE_FILES = 'The offline preview makes no files. Run Document Forge with its server to download the sheet.';

export default function BaselineTab({ projectKey }: { projectKey: string }) {
  const role = useRole();
  const can = canWrite(role);
  const reason = can ? (MOCK ? 'The offline preview does not save anything.' : undefined) : whyNot(role);
  const [sum, setSum] = useState<BaselineSummary>();
  const [error, setError] = useState<string>();
  const [page, setPage] = useState<BaselineRowsPage>();
  const [rowsError, setRowsError] = useState<string>();
  const [tag, setTag] = useState<RowTagFilter>('all');
  const [state, setState] = useState<RowStateFilter>('all');
  const [q, setQ] = useState('');
  const [offset, setOffset] = useState(0);
  const [say, setSay] = useState<Say>();
  const [busy, setBusy] = useState<string>();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [change, setChange] = useState<{ row: BaselineRowLine; tag: BaselineTagValue; item: string }>();
  const [groupDraft, setGroupDraft] = useState<Record<string, string>>({});
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try { setSum(await baselineApi.get(projectKey)); setError(undefined); } catch (e) { setError(messageOf(e)); }
  }, [projectKey]);
  const loadRows = useCallback(async () => {
    try { setPage(await baselineApi.rows(projectKey, { tag, state, offset, limit: BASELINE_PAGE, q: q.trim() || undefined })); setRowsError(undefined); } catch (e) { setRowsError(messageOf(e)); }
  }, [projectKey, tag, state, offset, q]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (sum?.file?.confirmed) void loadRows(); }, [loadRows, sum?.file?.confirmed, sum?.rev]);

  const run = async (key: string, fn: () => Promise<{ message: string }>) => {
    setBusy(key);
    try {
      const r = await fn();
      setSay({ text: r.message, tone: 'ok' });
    } catch (e) { setSay({ text: messageOf(e), tone: 'bad' }); } finally {
      setBusy(undefined);
      await load();
    }
  };

  const onFile = async (file: File | undefined) => {
    if (fileRef.current) fileRef.current.value = '';
    if (!file || !sum) return;
    const problem = fileProblem(file.name, file.size);
    if (problem) { setSay({ text: problem, tone: 'bad' }); return; }
    await run('upload', () => baselineApi.upload(projectKey, file, sum.rev));
  };

  if (error && !sum) return <div data-testid="register-baseline"><ErrorState title="The baseline compare could not be loaded" message={error} onRetry={() => void load()} /></div>;
  if (!sum) return <div data-testid="register-baseline"><Loading lines={5} label="Reading the baseline compare" /></div>;
  if (!sum.hasRegister) {
    return (
      <div data-testid="register-baseline">
        <Empty icon="file" title="No register yet" why="The baseline compare needs the register's rows. Import the register on Set up first." action={<a className="btn primary" href={registerHref(projectKey, 'setup')}>Go to Set up</a>} />
      </div>
    );
  }

  const f = sum.file;
  const confirmed = !!f?.confirmed;
  const pg = page ? pageInfo(page.total, page.offset, page.limit) : undefined;
  const setFilter = (fn: () => void) => { fn(); setOffset(0); };

  return (
    <div data-testid="register-baseline" className="stack baseline">
      <p className="baseline-lede">
        Compare the register with the current system&apos;s Jira mapping document. Each row gets a suggested tag, Carried, Changed or
        New, worked out by rules from the words alone: no model reads the register or the document. A tag is only a suggestion until
        a person confirms it, and the register&apos;s own cells, New for new system among them, are never changed here.
      </p>
      <p role="status" aria-live="polite" className={`baseline-say ${say ? say.tone : ''}`} data-testid="baseline-say">{say?.text ?? ''}</p>
      <Callout tone="amber"><span data-testid="baseline-assumed">{BASELINE_ASSUMED_NOTE}</span></Callout>

      {/* ---------------- the document ---------------- */}
      <section className="card" aria-labelledby="baseline-doc-h" data-testid="baseline-document">
        <div className="card-head">
          <h3 id="baseline-doc-h">Current-system document</h3>
          <input ref={fileRef} type="file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" hidden
            data-testid="baseline-file-input" onChange={(e) => void onFile(e.target.files?.[0])} />
          {!confirmed && (
            <Button icon="upload" variant={f ? 'default' : 'primary'} onClick={() => fileRef.current?.click()} disabledReason={reason} disabled={busy === 'upload'} data-testid="baseline-upload">
              {busy === 'upload' ? 'Reading the document' : f ? 'Upload a different file' : 'Upload the current-system document'}
            </Button>
          )}
          {confirmed && (MOCK
            ? <Button disabledReason={OFFLINE_FILES}>Download the tags as Excel</Button>
            : <a className="btn" href={baselineApi.xlsxUrl(projectKey)} download data-testid="baseline-download">Download the tags as Excel</a>)}
          {f && <Button variant="ghost" icon="trash" onClick={() => setConfirmDelete(true)} disabledReason={reason} data-testid="baseline-delete">Delete the document</Button>}
        </div>
        <div className="card-body stack">
          {!f && (
            <p className="small">
              Upload the current system&apos;s Jira mapping document: an Excel workbook (.xlsx) or a CSV file, at most 20 MB. It is kept with
              this register only, is never a source document and no model reads it. You then confirm which columns hold the key, the text and the
              old feature or epic name.
            </p>
          )}
          {f && (
            <p className="small" data-testid="baseline-file">
              <strong>{f.fileName}</strong>, uploaded by the {f.uploadedByRole} role on {f.uploadedAt.slice(0, 10)}.{' '}
              {confirmed ? `${plural(sum.items, 'item')} read from sheet "${f.mapping?.sheet ?? ''}", header row ${f.mapping?.headerRow ?? ''}, ${plural(sum.groups.length, 'old feature or epic name')}.` : 'Its columns wait to be confirmed.'}
            </p>
          )}
          {f && !confirmed && sum.pending && <MappingStep key={`${f.uploadedAt}`} sum={sum} can={can} reason={reason} busy={busy === 'confirm'}
            onConfirm={(m) => void run('confirm', () => baselineApi.confirm(projectKey, m, sum.rev))} />}
          {confirmed && sum.hasDecisions && <p className="small muted">The columns can no longer change because tags or feature links are confirmed against these items. To map the document afresh, delete it and upload it again.</p>}
        </div>
      </section>

      {/* ---------------- what the tags mean ---------------- */}
      <section className="card" aria-labelledby="baseline-mean-h" data-testid="baseline-meaning">
        <div className="card-head"><h3 id="baseline-mean-h">What the tags mean</h3></div>
        <div className="card-body stack">
          <dl className="baseline-meaning">
            {BASELINE_TAGS.map((t) => (
              <div key={t}><dt><Pill tone={TAG_TONE[t]}>{BASELINE_TAG_LABEL[t]}</Pill></dt><dd>{TAG_MEANING[t]}</dd></div>
            ))}
          </dl>
          <p className="small">{MEASURE_TEXT}</p>
          <p className="small muted">
            The line for Changed is {thresholdText(sum.threshold)}. The matched current-system text is shown beside each row so you can judge it. Colours
            are only a help: every tag is also written as a word.
          </p>
        </div>
      </section>

      {confirmed && (
        <>
          {/* ---------------- counts and lists that need a look ---------------- */}
          <section className="card" aria-labelledby="baseline-count-h" data-testid="baseline-counts">
            <div className="card-head"><h3 id="baseline-count-h">Tags of {plural(sum.rowsTotal, 'row')}</h3></div>
            <div className="card-body stack">
              <ul className="baseline-counts">
                {BASELINE_TAGS.map((t) => (
                  <li key={t} data-tag={t}>
                    <Pill tone={TAG_TONE[t]}>{BASELINE_TAG_LABEL[t]}</Pill>
                    <span data-testid={`baseline-count-${t}`}>{countText(t, sum.counts[t])}</span>
                  </li>
                ))}
              </ul>
              {sum.stale.length > 0 && (
                <Callout tone="amber">
                  <span data-testid="baseline-stale">{plural(sum.stale.length, 'row')} changed since {sum.stale.length === 1 ? 'its tag was' : 'their tags were'} confirmed: {sum.stale.slice(0, 12).join(', ')}{sum.stale.length > 12 ? ' and more' : ''}. The suggestion stands again until someone looks.</span>{' '}
                  <Button size="sm" onClick={() => setFilter(() => { setState('stale'); setTag('all'); })}>Show them</Button>
                </Callout>
              )}
              {(sum.orphaned?.length ?? 0) > 0 && (
                <Callout tone="amber">
                  <span data-testid="baseline-orphaned">
                    {sum.orphaned!.length === 1 ? '1 confirmed tag was for a row that is' : `${sum.orphaned!.length} confirmed tags were for rows that are`} no longer in the register: {sum.orphaned!.slice(0, 12).join(', ')}{sum.orphaned!.length > 12 ? ' and more' : ''}.
                    A replacement of the register that edits a requirement gives that row a new id, so the tag a person confirmed stays with the old id; the new row shows a suggestion.
                    While these tags are kept they count as decisions, so the columns of the document cannot change.
                  </span>{' '}
                  <Button size="sm" onClick={() => void run('orphans', () => baselineApi.clearOrphans(projectKey, sum.rev))} disabledReason={reason} disabled={busy === 'orphans'} data-testid="baseline-clear-orphans">
                    {busy === 'orphans' ? 'Clearing' : 'Clear them'}
                  </Button>
                </Callout>
              )}
              {sum.capped > 0 && <Callout tone="amber"><span data-testid="baseline-capped">{plural(sum.capped, 'row shares', 'rows share')} words with very many items, so each was compared with the first {(sum.candidateCap ?? 500).toLocaleString('en-GB')} of them only. A closer item may be missed: check those rows by eye (the rows list says &quot;Compared with the first {(sum.candidateCap ?? 500).toLocaleString('en-GB')} items only&quot; on each).</span></Callout>}
              {sum.disagreements.length > 0 && (
                <details className="baseline-disagree" data-testid="baseline-disagree">
                  <summary>{plural(sum.disagreements.length, 'row')} where the register&apos;s New for new system disagrees with a confirmed tag</summary>
                  <p className="small muted">Yes against Carried, or No against New. Forge does not change the register: fix the cell in the workbook or the tag here.</p>
                  <ul className="baseline-list">
                    {sum.disagreements.slice(0, 200).map((d) => <li key={d.rowId}><span className="mono">{d.rowId}</span>: New for new system says &quot;{d.cell}&quot;, confirmed {BASELINE_TAG_LABEL[d.tag]}</li>)}
                  </ul>
                  {sum.disagreements.length > 200 && <p className="small">And {sum.disagreements.length - 200} more: download the sheet for the full list.</p>}
                </details>
              )}
            </div>
          </section>

          {/* ---------------- rows ---------------- */}
          <section className="card" aria-labelledby="baseline-rows-h" data-testid="baseline-rows">
            <div className="card-head">
              <h3 id="baseline-rows-h">Rows and their tags</h3>
              <Button variant="primary" onClick={() => page && void run('all', () => baselineApi.tags(projectKey, { rowIds: page.suggestedIds, confirmed: true, rev: sum.rev }))}
                disabledReason={reason ?? (!page?.suggestedIds.length ? 'Every row shown is already confirmed.' : undefined)} disabled={busy === 'all'} data-testid="baseline-confirm-all">
                {page?.suggestedIds.length ? `Confirm all ${plural(page.suggestedIds.length, 'suggestion')} shown` : 'Confirm all shown'}
              </Button>
            </div>
            <div className="card-body stack">
              <div className="row wrap baseline-filters">
                <label className="baseline-filter">Tag
                  <select className="select" value={tag} onChange={(e) => setFilter(() => setTag(e.target.value as RowTagFilter))} data-testid="baseline-filter-tag">
                    <option value="all">All tags</option>
                    {BASELINE_TAGS.map((t) => <option key={t} value={t}>{BASELINE_TAG_LABEL[t]}</option>)}
                  </select>
                </label>
                <label className="baseline-filter">State
                  <select className="select" value={state} onChange={(e) => setFilter(() => setState(e.target.value as RowStateFilter))} data-testid="baseline-filter-state">
                    <option value="all">All states</option>
                    <option value="suggested">{STATE_LABEL.suggested}</option>
                    <option value="confirmed">{STATE_LABEL.confirmed}</option>
                    <option value="stale">{STATE_LABEL.stale}</option>
                  </select>
                </label>
                <label className="baseline-filter">Find a row id or words
                  <input className="input" type="search" value={q} maxLength={200} onChange={(e) => setFilter(() => setQ(e.target.value))} data-testid="baseline-search" />
                </label>
              </div>
              <p className="small muted">&quot;Confirm all shown&quot; confirms every suggestion this filter shows, on every page, as it stands now. {can ? '' : whyNot(role)}</p>
              {rowsError && <ErrorState title="The rows could not be loaded" message={rowsError} onRetry={() => void loadRows()} compact />}
              {!page && !rowsError && <Loading lines={4} label="Reading the rows" />}
              {page && !page.total && <p className="small" data-testid="baseline-rows-empty">No row matches this filter.</p>}
              {page && page.total > 0 && (
                <div className="baseline-table-wrap">
                  <table className="table baseline-table" aria-label="Register rows with their tags and the matched current-system item">
                    <thead><tr><th scope="col">Row</th><th scope="col">Register requirement</th><th scope="col">Tag</th><th scope="col">Matched current-system item</th><th scope="col">Actions</th></tr></thead>
                    <tbody>
                      {page.rows.map((r) => (
                        <tr key={r.rowId} data-row={r.rowId} data-tag={r.tag} data-state={r.state}>
                          <th scope="row"><span className="mono">{r.rowId}</span><span className="baseline-sub">{r.sheet}, row {r.rowNo}{r.excluded ? ', left out of Jira' : ''}</span></th>
                          <td><span className="baseline-verbatim">{r.requirement || <em className="muted">Blank requirement</em>}</span></td>
                          <td className="baseline-tagcell">
                            <Pill tone={TAG_TONE[r.tag]}>{BASELINE_TAG_LABEL[r.tag]}</Pill>
                            <span className={`baseline-state ${r.state}`} data-testid="baseline-state">{stateText(r)}</span>
                            <span className="baseline-sub">{reasonText(r)}</span>
                            {r.suggestion.capped && <span className="baseline-sub">Compared with the first {(sum.candidateCap ?? 500).toLocaleString('en-GB')} items only.</span>}
                          </td>
                          <td>
                            {r.item ? (
                              <div className="baseline-item">
                                <span className="baseline-sub"><span className="mono">{r.item.key || r.item.id}</span>{r.item.group ? `, ${r.item.group}` : ''}{r.score !== null ? `, ${percent(r.score)} alike` : ''}</span>
                                <span className="baseline-verbatim">{r.item.text}</span>
                              </div>
                            ) : <em className="muted">None</em>}
                          </td>
                          <td>
                            <span className="baseline-actions">
                              {r.state !== 'confirmed' && <Button size="sm" onClick={() => void run(`c-${r.rowId}`, () => baselineApi.tags(projectKey, { rowIds: [r.rowId], confirmed: true, rev: sum.rev }))} disabledReason={reason} disabled={busy === `c-${r.rowId}`} aria-label={`Confirm the suggested tag of ${r.rowId}`}>Confirm</Button>}
                              <Button size="sm" onClick={() => setChange({ row: r, tag: r.tag, item: r.item?.key || r.item?.id || '' })} disabledReason={reason} aria-label={`Change the tag of ${r.rowId}`}>Change</Button>
                              {r.stored && <Button size="sm" variant="ghost" onClick={() => void run(`x-${r.rowId}`, () => baselineApi.tags(projectKey, { rowIds: [r.rowId], confirmed: false, rev: sum.rev }))} disabledReason={reason} aria-label={`Clear the confirmed tag of ${r.rowId}`}>Clear</Button>}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {page && pg && pg.pages > 1 && (
                <nav className="row wrap baseline-pager" aria-label="Pages of rows">
                  <Button size="sm" onClick={() => setOffset(Math.max(0, page.offset - page.limit))} disabled={pg.page === 0}>Previous</Button>
                  <span className="small">Rows {pg.from} to {pg.to} of {page.total}, page {pg.page + 1} of {pg.pages}</span>
                  <Button size="sm" onClick={() => setOffset(page.offset + page.limit)} disabled={pg.page >= pg.pages - 1} data-testid="baseline-next">Next</Button>
                </nav>
              )}
            </div>
          </section>

          {/* ---------------- features that existed before ---------------- */}
          <section className="card" aria-labelledby="baseline-feat-h" data-testid="baseline-features">
            <div className="card-head"><h3 id="baseline-feat-h">Features that existed before</h3></div>
            <div className="card-body stack">
              <p className="small">
                When at least half of a feature&apos;s rows are Carried or Changed against items of one old feature or epic, Forge suggests the feature existed
                before, so its old form may be reused. A confirmed or suggested tag counts; a New tag or an item with no old feature name does not; when two old
                features tie, the first by name is shown. Nothing is recorded until a person confirms it, and then the feature form says so.
              </p>
              {!sum.features.length ? (
                <Empty icon="doc" title="No features yet" why="Group Dev requirements into features on the Features tab; each is then compared here." action={<a className="btn" href={registerHref(projectKey, 'features')}>Go to Features</a>} />
              ) : (
                <div className="baseline-table-wrap">
                  <table className="table baseline-table" aria-label="Features and whether they existed before">
                    <thead><tr><th scope="col">Feature</th><th scope="col">Rows</th><th scope="col">What the rules found</th><th scope="col">Existed before as</th></tr></thead>
                    <tbody>
                      {sum.features.map((x) => {
                        const chosen = groupDraft[x.featureId] ?? x.confirmed?.group ?? x.suggestion?.group ?? '';
                        return (
                          <tr key={x.featureId} data-feature={x.featureId}>
                            <th scope="row"><span className="mono">{x.featureId}</span><span className="baseline-sub">{x.name}</span></th>
                            <td>{x.rows}</td>
                            <td>
                              {x.confirmed ? <Pill tone="green">Confirmed</Pill> : x.suggestion ? <Pill tone="amber">Suggestion</Pill> : <Pill tone="neutral">No suggestion</Pill>}
                              <span className="baseline-sub" data-testid="baseline-feature-text">{featureText(x)}</span>
                            </td>
                            <td>
                              <span className="baseline-actions">
                                <label className="sr-only" htmlFor={`baseline-g-${x.featureId}`}>Old feature or epic {x.featureId} existed as</label>
                                <select id={`baseline-g-${x.featureId}`} className="select baseline-group" value={chosen} disabled={!can || MOCK}
                                  onChange={(e) => setGroupDraft((d) => ({ ...d, [x.featureId]: e.target.value }))}>
                                  <option value="">Choose an old feature or epic</option>
                                  {sum.groups.map((g) => <option key={g} value={g}>{g}</option>)}
                                </select>
                                <Button size="sm" onClick={() => void run(`f-${x.featureId}`, () => baselineApi.feature(projectKey, x.featureId, chosen, sum.rev))}
                                  disabledReason={reason ?? (!chosen ? 'Choose an old feature or epic first.' : undefined)} disabled={busy === `f-${x.featureId}` || chosen === x.confirmed?.group}
                                  aria-label={`Confirm that ${x.featureId} existed before`}>Confirm</Button>
                                {x.confirmed && <Button size="sm" variant="ghost" onClick={() => void run(`f-${x.featureId}`, () => baselineApi.feature(projectKey, x.featureId, null, sum.rev))} disabledReason={reason} aria-label={`Clear what ${x.featureId} existed as`}>Clear</Button>}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {sum.unfeatured.length > 0 && (
                <div data-testid="baseline-unfeatured" className="stack">
                  <h4 className="baseline-h4">Dev rows in no feature that could be a feature that existed before</h4>
                  <p className="small muted">These Dev rows are in no feature yet, and their matches share one old feature. Nothing is created on its own: make a feature on the Features tab if they belong together.</p>
                  <ul className="baseline-list">
                    {sum.unfeatured.slice(0, 100).map((u) => <li key={u.group}>&quot;{u.group}&quot;: {u.rowIds.slice(0, 30).join(', ')}{u.rowIds.length > 30 ? ` and ${u.rowIds.length - 30} more` : ''}</li>)}
                  </ul>
                  <a className="btn sm" href={registerHref(projectKey, 'features')}>Go to Features</a>
                </div>
              )}
            </div>
          </section>
        </>
      )}

      <Dialog open={!!change} onClose={() => setChange(undefined)} title={change ? `Change the tag of ${change.row.rowId}` : 'Change the tag'}
        footer={<>
          <Button onClick={() => setChange(undefined)}>Cancel</Button>
          <Button variant="primary" data-testid="baseline-change-save" disabled={!change || (change.tag !== 'new' && !change.item.trim())} onClick={() => {
            if (!change) return;
            const c = change;
            setChange(undefined);
            void run('change', () => baselineApi.tags(projectKey, { rowIds: [c.row.rowId], tag: c.tag, ...(c.tag !== 'new' ? { itemId: c.item.trim() } : {}), confirmed: true, rev: sum.rev }));
          }}>Confirm this tag</Button>
        </>}>
        {change && (
          <div className="stack">
            <p className="small baseline-verbatim">{change.row.requirement}</p>
            <fieldset className="baseline-radios">
              <legend>Tag</legend>
              {BASELINE_TAGS.map((t) => (
                <label key={t}><input type="radio" name="baseline-tag" value={t} checked={change.tag === t} onChange={() => setChange({ ...change, tag: t })} /> {BASELINE_TAG_LABEL[t]}: <span className="muted">{TAG_MEANING[t]}</span></label>
              ))}
            </fieldset>
            {change.tag !== 'new' && (
              <label className="baseline-filter">Current-system item (its key, or its id B-0001 and up)
                <input className="input" value={change.item} maxLength={200} onChange={(e) => setChange({ ...change, item: e.target.value })} data-testid="baseline-change-item" />
              </label>
            )}
            <p className="small muted">This is stored as a person&apos;s decision. Clear it later to go back to the suggestion.</p>
          </div>
        )}
      </Dialog>

      <Dialog open={confirmDelete} onClose={() => setConfirmDelete(false)} title="Delete the current-system document?"
        footer={<><Button onClick={() => setConfirmDelete(false)}>Keep it</Button><Button variant="danger" data-testid="baseline-delete-confirm" onClick={() => { setConfirmDelete(false); void run('delete', () => baselineApi.remove(projectKey, sum.rev)); }}>Delete the document</Button></>}>
        <p>
          The document, its {plural(sum.items, 'item')}, {plural(BASELINE_TAGS.reduce((n, t) => n + sum.counts[t].confirmed, 0), 'confirmed tag')} and{' '}
          {plural(sum.features.filter((x) => x.confirmed).length, 'feature link')} are deleted. Feature forms stop saying a feature existed before. The register itself
          is not changed. You can upload the document again at any time.
        </p>
      </Dialog>
    </div>
  );
}

/** The mapping step: sheet, header row and the four columns, with the first items they would read. */
function MappingStep({ sum, can, reason, busy, onConfirm }: { sum: BaselineSummary; can: boolean; reason?: string; busy: boolean; onConfirm: (m: BaselineMapping) => void }) {
  const pending = sum.pending!;
  const [m, setM] = useState<BaselineMapping>(() => ({ sheet: pending.guess.sheet || pending.sheets[0]?.name || '', headerRow: pending.guess.headerRow || 1, columns: { ...pending.guess.columns } }));
  const sheet = pending.sheets.find((s) => s.name === m.sheet);
  const options = columnOptions(sheet, m.headerRow);
  const sample = sampleItems(sheet, m);
  const problem = mappingWhyNot(m);
  if (!pending.sheets.length) {
    return (
      <Callout tone="red">
        <span data-testid="baseline-no-preview">{pending.missing
          ? 'This file was uploaded before Document Forge kept a preview of its first rows, so its columns cannot be shown. Delete it and upload it again to map its columns.'
          : 'The file has no rows to show. Delete it and upload it again.'}</span>
      </Callout>
    );
  }
  return (
    <div className="stack baseline-mapping" data-testid="baseline-mapping">
      <p className="small">Forge guessed the columns from the header words. Check them, change any that are wrong, then confirm. The text the rows are compared with is the Description, or the Summary where the Description is blank.</p>
      <div className="baseline-map-grid">
        <label className="baseline-filter">Sheet
          <select className="select" value={m.sheet} disabled={!can} onChange={(e) => setM({ sheet: e.target.value, headerRow: 1, columns: {} })} data-testid="baseline-map-sheet">
            {pending.sheets.map((s) => <option key={s.name} value={s.name}>{s.name} ({plural(s.dataRows, 'row')})</option>)}
          </select>
        </label>
        <label className="baseline-filter">Header row
          <input className="input" type="number" min={1} value={m.headerRow} disabled={!can} onChange={(e) => setM({ ...m, headerRow: Math.max(1, Number.parseInt(e.target.value, 10) || 1) })} data-testid="baseline-map-header" />
        </label>
        {BASELINE_COLUMNS.map((k) => (
          <label key={k} className="baseline-filter">{COLUMN_LABEL[k]}
            <select className="select" value={m.columns[k] ? String(m.columns[k]) : ''} disabled={!can} data-testid={`baseline-map-${k}`}
              onChange={(e) => setM({ ...m, columns: { ...m.columns, [k]: e.target.value ? Number(e.target.value) : undefined } })}>
              {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <span className="baseline-sub">{COLUMN_HELP[k]}</span>
          </label>
        ))}
      </div>
      <div>
        <h4 className="baseline-h4">The first items these columns read</h4>
        {sample.length ? (
          <table className="table baseline-table" aria-label="First items read with these columns">
            <thead><tr><th scope="col">Sheet row</th><th scope="col">Key</th><th scope="col">Text</th><th scope="col">Old feature or epic</th></tr></thead>
            <tbody>{sample.map((s) => <tr key={s.rowNo}><td>{s.rowNo}</td><td className="mono">{s.key}</td><td><span className="baseline-verbatim">{s.text}</span></td><td>{s.group}</td></tr>)}</tbody>
          </table>
        ) : <p className="small muted">No item below that header row with these columns yet.</p>}
      </div>
      <div className="row wrap">
        <Button variant="primary" onClick={() => onConfirm(m)} disabledReason={reason ?? problem} disabled={busy} data-testid="baseline-map-confirm">{busy ? 'Reading the items' : 'Confirm the columns'}</Button>
        {problem && <span className="small muted">{problem}</span>}
      </div>
    </div>
  );
}
