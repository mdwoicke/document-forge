// Register > Set up (design 3.7). With an upload waiting: the file, the three sheets, the header row, the table "column
// in your sheet to field" with what Forge found, a sample cell and "not in this sheet", the 10 row sample, the counts,
// the replacement preview when a register exists, then Import or Replace, or Discard. After the import: the saved
// mapping read only, Change the mapping, Upload a newer copy and, for an admin, Remove the register. Cell text from the
// workbook is shown as text only. Nothing is imported until a person presses the button.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  FIELD_LABELS, REGISTER_FIELDS, columnLetter, type ImportPreview, type RegisterField, type RegisterSummary,
} from '../../../../shared/reqregister.ts';
import { messageOf } from '../../api/client.ts';
import { Dialog } from '../../components/Dialog.tsx';
import { Button, Callout } from '../../components/primitives.tsx';
import { ErrorState, Loading } from '../../components/states.tsx';
import { can, useRole, whyNot } from '../../store/session.ts';
import { importRegister, refreshRegisterMode } from './register-mode.ts';
import { registerPath } from './register-shell-logic.ts';
import { rowsApi } from './rows-api.ts';
import WritebackPanel from './WritebackPanel.tsx';
import {
  bytesWords, columnsFromHeaders, headerOption, importBlockReason, importLabel, isDetectedChoice, isReplacementSentence, mappingBody, plural, replacementExtraLines, sheetOptions,
  whenWords, withColumn, type MappingBody,
} from './rows-logic.ts';
import '../../styles/register-rows.css';

type Notice = { tone: 'amber' | 'green' | 'red'; text: string; rowsLink?: boolean };

export default function SetupTab({ projectKey }: { projectKey: string }) {
  const role = useRole();
  const editReason = can.edit(role) ? undefined : whyNot.edit(role);
  const adminReason = can.admin(role) ? undefined : `Your role is ${role ?? 'unknown'}. Only an admin can remove the register.`;
  const [summary, setSummary] = useState<RegisterSummary | null>(null);
  const [pending, setPending] = useState<ImportPreview | null>(null);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [announce, setAnnounce] = useState('');
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [headerRow, setHeaderRow] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);

  const say = (text: string) => { setAnnounce(''); requestAnimationFrame(() => setAnnounce(text)); };
  const tell = (n: Notice) => { setNotice(n); say(n.text); };

  const load = useCallback(async () => {
    setError(undefined);
    try {
      const s = await rowsApi.summary(projectKey);
      const p = s.pending ? await rowsApi.pending(projectKey) : null;
      setSummary(s); setPending(p);
      if (p) setHeaderRow(String(p.mapping.headerRow));
    } catch (e) { setError(messageOf(e)); } finally { setLoading(false); }
  }, [projectKey]);
  useEffect(() => { void load(); }, [load]);

  /** Every write goes through here: one at a time, the result said in words, nothing changed on failure. */
  const act = async (label: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(label);
    try { await fn(); } catch (e) { tell({ tone: 'red', text: `Nothing was changed. ${messageOf(e)}` }); } finally { setBusy(null); }
  };

  const put = async (body: MappingBody, words: string) => {
    const p = await rowsApi.putMapping(projectKey, body);
    setPending(p); setHeaderRow(String(p.mapping.headerRow));
    tell({ tone: 'green', text: `${words} ${p.ready ? `${plural(p.counts.rowsRead, 'row')} would be imported.` : 'The mapping is not ready to import yet.'}` });
    return p;
  };

  /** A new sheet or header row: the columns are found again from that header row's names (never guessed from data). */
  const putAndDetect = async (body: MappingBody, words: string) => {
    const first = await rowsApi.putMapping(projectKey, { ...body, columns: {} });
    const found = columnsFromHeaders(first.headers);
    if (!Object.keys(found).length) {
      setPending(first); setHeaderRow(String(first.mapping.headerRow));
      tell({ tone: 'amber', text: `${words} No header in that row names a register column, so no column is chosen. Choose the columns below, or another header row.` });
      return;
    }
    await put({ ...body, columns: found }, `${words} ${Object.keys(found).length === 1 ? '1 column was found by its header' : `${Object.keys(found).length} columns were found by their headers`}.`);
  };

  const changeSheet = (which: 'registerSheet' | 'capabilitySheet' | 'flowSheet', name: string) => act('mapping', async () => {
    if (!pending) return;
    const base = mappingBody(pending.mapping);
    if (which === 'registerSheet') {
      const det = pending.detected;
      if (det.registerSheet === name) { await put({ ...base, registerSheet: name, headerRow: det.headerRow, columns: { ...det.columns } }, `Register sheet set to ${name}, with the header row and columns Forge found.`); return; }
      await putAndDetect({ ...base, registerSheet: name }, `Register sheet set to ${name}.`);
      return;
    }
    const next: MappingBody = { ...base, [which]: name || null };
    if (which === 'capabilitySheet') delete next.capabilityNumberColumn;
    await put(next, `${which === 'capabilitySheet' ? 'Capability map' : 'Flow inventory'} set to ${name || 'none'}.`);
  });

  const applyHeaderRow = () => act('mapping', async () => {
    if (!pending) return;
    const n = Number.parseInt(headerRow, 10);
    if (!Number.isInteger(n) || n < 1) { tell({ tone: 'red', text: 'The header row is a row number from 1 up. Nothing was changed.' }); return; }
    if (n === pending.mapping.headerRow) return;
    await putAndDetect({ ...mappingBody(pending.mapping), headerRow: n }, `Header row set to ${n}.`);
  });

  const changeColumn = (field: RegisterField, value: string) => act('mapping', async () => {
    if (!pending) return;
    const col = value ? Number(value) : null;
    const base = mappingBody(pending.mapping);
    const { columns, moved } = withColumn(base.columns, field, col);
    await put({ ...base, columns }, col
      ? `${FIELD_LABELS[field]} now reads column ${columnLetter(col)}.${moved ? ` ${FIELD_LABELS[moved]} no longer has a column, since one column holds one field.` : ''}`
      : `${FIELD_LABELS[field]} is marked not in this sheet.`);
  });

  const doImport = () => act('import', async () => {
    setConfirmReplace(false);
    const out = await rowsApi.confirm(projectKey);
    const r = out.result;
    setSummary(out.summary); setPending(null);
    await refreshRegisterMode(projectKey);
    tell({
      tone: 'green', rowsLink: true,
      text: r.first
        ? `${plural(r.rows, 'row')} imported, word for word, with ${plural(r.capabilities, 'capability', 'capabilities')} and ${plural(r.flows, 'flow')}. Shared Jira mode is on for this project.`
        : `The register was replaced: ${plural(r.rows, 'row')} now, ${r.stay.toLocaleString('en-GB')} kept, ${r.added.toLocaleString('en-GB')} new, ${r.gone.toLocaleString('en-GB')} gone.`,
    });
  });

  const discard = () => act('discard', async () => {
    await rowsApi.discard(projectKey);
    await refreshRegisterMode(projectKey);
    await load();
    tell({ tone: 'green', text: 'The upload was dropped. Nothing else changed.' });
  });

  const changeMapping = () => act('mapping', async () => {
    if (!summary?.mapping) return;
    const p = await rowsApi.putMapping(projectKey, mappingBody(summary.mapping));
    setPending(p); setHeaderRow(String(p.mapping.headerRow));
    setSummary({ ...summary, pending: { importId: p.importId, fileName: p.fileName, uploadedAt: p.uploadedAt } });
    await refreshRegisterMode(projectKey);
    tell({ tone: 'green', text: 'The kept copy of the workbook is open again with the saved mapping. Change what you need; the register stays as it is until you press Replace the register.' });
  });

  const uploadNewer = (file: File) => act('upload', async () => {
    await importRegister(projectKey, file);
    await load();
    tell({ tone: 'green', text: `${file.name} was read. Check the sheets and columns below; nothing changes until you press Replace the register.` });
  });

  const remove = () => act('remove', async () => {
    setConfirmRemove(false);
    await rowsApi.remove(projectKey);
    say('The register was removed.');
    await refreshRegisterMode(projectKey);
  });

  if (loading) return <div data-testid="register-setup"><Loading lines={6} label="Reading the register set up" /></div>;
  if (error || !summary) return <div data-testid="register-setup"><ErrorState title="Set up could not be loaded" message={error ?? 'No answer from the server.'} onRetry={() => void load()} /></div>;

  const fileInputEl = (
    <input ref={fileInput} type="file" accept=".xlsx" className="sr-only" aria-label="Upload a newer copy of the register workbook (.xlsx)" data-testid="setup-upload-input"
      onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void uploadNewer(f); }} />
  );

  return (
    <div className="rs" data-testid="register-setup">
      <span className="sr-only" aria-live="polite" role="status" data-testid="setup-announce">{announce}</span>
      {notice && (
        <div className="rr-notice" data-testid="setup-notice">
          <Callout tone={notice.tone} icon={notice.tone === 'green' ? 'check' : 'alert'}>
            <span>{notice.text}</span>{' '}
            {notice.rowsLink && <Link to={registerPath(projectKey, 'rows')} data-testid="setup-open-rows">Open the rows</Link>}{' '}
            <Button size="sm" variant="ghost" onClick={() => setNotice(null)}>Hide</Button>
          </Callout>
        </div>
      )}
      {pending ? (
        <PendingView p={pending} summary={summary} editReason={editReason} busy={busy} headerRow={headerRow} setHeaderRow={setHeaderRow}
          onSheet={changeSheet} onHeaderRow={applyHeaderRow} onColumn={changeColumn}
          onImport={() => (pending.replacement ? setConfirmReplace(true) : void doImport())} onDiscard={() => void discard()} />
      ) : summary.hasRegister ? (
        <ActiveView s={summary} editReason={editReason} adminReason={adminReason} busy={busy}
          onChange={() => void changeMapping()} onUpload={() => fileInput.current?.click()} onRemove={() => setConfirmRemove(true)} />
      ) : (
        <div className="card card-pad">
          <h3>No register yet</h3>
          <p className="muted">Go to Intake, tick "This workbook is a requirements register" and choose the workbook. Or choose it here.</p>
          <Button variant="primary" icon="upload" disabledReason={editReason} onClick={() => fileInput.current?.click()}>Choose the register workbook</Button>
        </div>
      )}
      {fileInputEl}
      {summary.hasRegister && !pending && <WritebackPanel projectKey={projectKey} />}

      <Dialog open={confirmReplace} onClose={() => setConfirmReplace(false)} title="Replace the register?"
        description="The new copy becomes the register. Rows are matched to the stored ones by their text."
        footer={<>
          <Button onClick={() => setConfirmReplace(false)}>Keep the current register</Button>
          <Button variant="primary" disabled={!!busy} onClick={() => void doImport()} data-testid="replace-confirm">Replace the register</Button>
        </>}>
        {pending?.replacement && <ReplacementList r={pending.replacement} />}
      </Dialog>

      <Dialog open={confirmRemove} onClose={() => setConfirmRemove(false)} title="Remove the register?"
        footer={<>
          <Button onClick={() => setConfirmRemove(false)}>Keep the register</Button>
          <Button variant="danger" icon="trash" disabled={!!busy} onClick={() => void remove()} data-testid="remove-confirm">Remove the register</Button>
        </>}>
        <p>This removes, for this project:</p>
        <ul className="tight-list">
          <li>{plural(summary.counts.rows, 'register row')}, with their Solution changes and decisions</li>
          <li>{plural(summary.counts.features, 'feature')} and their links to rows</li>
          <li>the capability map ({plural(summary.counts.capabilities, 'capability', 'capabilities')}) and {plural(summary.counts.flows, 'flow')}</li>
          <li>the check's dismissals and acknowledgement, the Jira file profile and the feature form template</li>
          <li>the kept copy of the workbook{summary.fileName ? ` (${summary.fileName})` : ''} and the saved column mapping</li>
        </ul>
        <p>The project stops being a register project. Nothing in Jira is touched. This cannot be undone; to get the register back, import the workbook again.</p>
      </Dialog>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------

function PendingView({ p, summary, editReason, busy, headerRow, setHeaderRow, onSheet, onHeaderRow, onColumn, onImport, onDiscard }: {
  p: ImportPreview; summary: RegisterSummary; editReason?: string; busy: string | null; headerRow: string; setHeaderRow: (s: string) => void;
  onSheet: (which: 'registerSheet' | 'capabilitySheet' | 'flowSheet', name: string) => void; onHeaderRow: () => void;
  onColumn: (f: RegisterField, v: string) => void; onImport: () => void; onDiscard: () => void;
}) {
  const block = importBlockReason(p, editReason);
  const mapped = REGISTER_FIELDS.filter((f) => p.mapping.columns[f]);
  const off = !!editReason || !!busy;
  // capability numbers typed as numbers lose trailing zeros (1.10 reads as 1.1): shown first and on its own, not in the list
  const numberLine = p.counts.capabilityNumbersAsNumbers ? p.problems.find((x) => /typed as (a )?numbers?, so 1\.10 and 1\.1/.test(x)) : undefined;
  // what a replacement does to dismissals and Jira keys is said in the replacement card and the confirm dialog instead
  const otherProblems = p.problems.filter((x) => x !== numberLine && !(p.replacement && isReplacementSentence(x)));
  const sourceWords = p.mappingSource === 'detected'
    ? 'Forge found the sheets and columns below by their names. Check them and change any that are wrong, then import.'
    : p.mappingSource === 'saved'
      ? 'The mapping saved with the register still fits this copy (its header row says the same), so it is used. Change it if you need to.'
      : 'This is the mapping as chosen. Change it if you need to, then import.';
  return (
    <div className="rs-pending" data-testid="setup-pending">
      <section className="card card-pad rs-file">
        <h3>Upload waiting for its mapping</h3>
        <p><b className="rs-file-name">{p.fileName}</b> <span className="muted">{bytesWords(p.bytes)}, uploaded {whenWords(p.uploadedAt)}</span></p>
        <p className="muted small">{sourceWords} Nothing is imported until you press the button at the end of this page.</p>
        {summary.hasRegister && <p className="small">The register in use{summary.fileName ? ` (${summary.fileName})` : ''} stays exactly as it is until you press Replace the register.</p>}
      </section>

      {numberLine && (
        <div data-testid="setup-numbers-problem">
          <Callout tone="red" icon="alert"><b>{numberLine}</b></Callout>
        </div>
      )}
      {otherProblems.length > 0 && (
        <div data-testid="setup-problems">
          <Callout tone="amber" icon="alert">
            <b>{plural(otherProblems.length, 'thing')} to look at</b>
            <ul className="tight-list">{otherProblems.map((x) => <li key={x}>{x}</li>)}</ul>
          </Callout>
        </div>
      )}

      <section className="card card-pad rs-sheets" aria-labelledby="rs-sheets-h">
        <h3 id="rs-sheets-h">Sheets</h3>
        <div className="rs-sheet-grid">
          <label className="rr-filter">
            <span>Register sheet (one row is one requirement)</span>
            <select className="select" value={p.mapping.registerSheet} disabled={off} title={editReason} data-testid="setup-register-sheet"
              onChange={(e) => onSheet('registerSheet', e.target.value)}>
              {sheetOptions(p.sheets, false).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="rr-filter">
            <span>Capability map (the numbered tree)</span>
            <select className="select" value={p.mapping.capabilitySheet ?? ''} disabled={off} title={editReason} data-testid="setup-capability-sheet"
              onChange={(e) => onSheet('capabilitySheet', e.target.value)}>
              {sheetOptions(p.sheets, true).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="rr-filter">
            <span>Flow inventory</span>
            <select className="select" value={p.mapping.flowSheet ?? ''} disabled={off} title={editReason} data-testid="setup-flow-sheet"
              onChange={(e) => onSheet('flowSheet', e.target.value)}>
              {sheetOptions(p.sheets, true).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <div className="rr-filter">
            <label htmlFor="rs-header-row">Header row of the register sheet</label>
            <span className="rs-header-row">
              <input id="rs-header-row" className="input" type="number" min={1} value={headerRow} disabled={off} title={editReason} data-testid="setup-header-row"
                onChange={(e) => setHeaderRow(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onHeaderRow(); } }} />
              <Button size="sm" disabledReason={editReason} disabled={!!busy || headerRow === String(p.mapping.headerRow)} onClick={onHeaderRow}>Read this row</Button>
            </span>
          </div>
        </div>
        {editReason && <p className="muted small">{editReason}</p>}
      </section>

      <section className="card rs-columns" aria-labelledby="rs-columns-h">
        <div className="card-head"><h3 id="rs-columns-h">Column in your sheet to field</h3></div>
        <div className="card-body">
          <p className="muted small">
            Each field of the register and the column it is read from. "Found by Forge" means the column's header names the field.
            A field Forge could not find is marked "not in this sheet": it is never guessed from the data. Final Requirement must
            have a column before you can import.
          </p>
          <div className="table-wrap">
            <table className="table rs-map" data-testid="setup-columns">
              <thead><tr><th>Field</th><th>Column in your sheet</th><th className="tight">How it was chosen</th><th>First cell under the header</th></tr></thead>
              <tbody>
                {p.fields.map((fc) => {
                  const detected = isDetectedChoice(p, fc.field);
                  return (
                    <tr key={fc.field} data-field={fc.field} className={fc.field === 'requirement' && !fc.column ? 'amber-row' : undefined}>
                      <th scope="row">{fc.label}{fc.field === 'requirement' && <span className="muted small"> (needed)</span>}</th>
                      <td>
                        <select className="select sm" value={fc.column ?? ''} disabled={off} title={editReason}
                          aria-label={`Column for ${fc.label}`} data-testid={`setup-col-${fc.field}`} onChange={(e) => onColumn(fc.field, e.target.value)}>
                          <option value="">Not in this sheet</option>
                          {p.headers.map((h) => <option key={h.column} value={h.column}>{headerOption(h)}</option>)}
                        </select>
                      </td>
                      <td className="tight small">
                        {fc.column ? (detected ? <span className="tag green">Found by Forge</span> : <span className="tag">Chosen by a person</span>)
                          : <span className="muted">Not in this sheet</span>}
                      </td>
                      <td className="small">{fc.sample ? <span className="rs-sample-cell">{fc.sample}</span> : <span className="muted">{fc.column ? 'Every cell is blank' : 'Not in this sheet'}</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="card rs-sample" aria-labelledby="rs-sample-h">
        <div className="card-head"><h3 id="rs-sample-h">The first {plural(p.sample.length, 'row')} as they will be read</h3></div>
        <div className="card-body">
          {p.sample.length === 0 ? <p className="muted">No rows were found under the header row with the chosen columns.</p> : (
            <div className="table-wrap rs-sample-wrap">
              <table className="table" data-testid="setup-sample">
                <thead><tr><th className="tight">Row</th>{mapped.map((f) => <th key={f}>{FIELD_LABELS[f]}</th>)}</tr></thead>
                <tbody>
                  {p.sample.map((r) => (
                    <tr key={r.rowNo}>
                      <td className="tight num">{r.rowNo}</td>
                      {mapped.map((f) => <td key={f} className="small"><span className="rs-sample-cell">{r.cells[f] ?? ''}</span></td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="muted small">Long cells are cut to 300 characters here only. The rows themselves are kept whole.</p>
        </div>
      </section>

      <section className="card card-pad" aria-labelledby="rs-counts-h">
        <h3 id="rs-counts-h">What would be imported</h3>
        <dl className="rs-counts" data-testid="setup-counts">
          <div><dt>Rows read</dt><dd>{p.counts.rowsRead.toLocaleString('en-GB')}</dd></div>
          <div><dt>Blank rows skipped</dt><dd>{p.counts.blankSkipped.toLocaleString('en-GB')}</dd></div>
          {!!p.counts.repeatedHeaders && <div data-testid="setup-repeated-headers"><dt>Header rows repeated further down (skipped)</dt><dd>{p.counts.repeatedHeaders.toLocaleString('en-GB')}</dd></div>}
          <div><dt>Hidden rows (read like any other)</dt><dd>{p.counts.hidden.toLocaleString('en-GB')}</dd></div>
          <div><dt>Capabilities</dt><dd>{p.counts.capabilities.toLocaleString('en-GB')}</dd></div>
          <div><dt>Descoped capabilities</dt><dd>{p.counts.descoped.toLocaleString('en-GB')}</dd></div>
          <div><dt>Partly struck capabilities</dt><dd>{p.counts.partlyStruck.toLocaleString('en-GB')}</dd></div>
          <div><dt>Flows</dt><dd>{p.counts.flows.toLocaleString('en-GB')}</dd></div>
        </dl>
      </section>

      {p.replacement && (
        <section className="card card-pad amber-edge" aria-labelledby="rs-repl-h" data-testid="setup-replacement">
          <h3 id="rs-repl-h">What replacing the register would do</h3>
          <ReplacementList r={p.replacement} />
        </section>
      )}

      <div className="rs-actions">
        <Button variant="primary" disabledReason={block} disabled={!!busy} onClick={onImport} data-testid="setup-import">
          {busy === 'import' ? 'Importing' : importLabel(p)}
        </Button>
        <Button variant="danger" disabledReason={editReason} disabled={!!busy} onClick={onDiscard} data-testid="setup-discard">Discard this upload</Button>
        {block && !editReason && <p className="small rr-warn" data-testid="setup-block-reason">{block}</p>}
      </div>
    </div>
  );
}

function ReplacementList({ r }: { r: NonNullable<ImportPreview['replacement']> }) {
  return (
    <div className="rs-repl">
      <ul className="tight-list">
        <li><b>{plural(r.stay, 'row stays', 'rows stay')}</b>: matched by their text, they keep their id, feature, Solution set by a person, decisions and Jira key.</li>
        <li><b>{plural(r.added, 'row is', 'rows are')} new</b>: they get new ids.</li>
        <li><b>{plural(r.gone, 'row goes', 'rows go')}</b>: kept in the record but never counted or exported again.{r.goneIds.length ? ` ${r.goneIds.slice(0, 20).join(', ')}${r.goneIds.length > 20 ? ` and ${r.goneIds.length - 20} more` : ''}.` : ''}</li>
        {!!r.solutionResets && (
          <li data-testid="setup-solution-resets"><b>{plural(r.solutionResets, 'row where the Solution changed in the sheet replaces', 'rows where the Solution changed in the sheet replace')} a value set in Forge</b>: the sheet&apos;s value stands and the mark of who set it goes.</li>
        )}
        {replacementExtraLines(r).map((l) => <li key={l.key} data-testid={`setup-repl-${l.key}`}>{l.text}</li>)}
      </ul>
      {r.featuresLosingRows.length > 0 ? (
        <>
          <p className="small"><b>Features that lose rows</b></p>
          <table className="table rs-loss">
            <thead><tr><th>Feature</th><th className="num">Rows lost</th><th className="num">Rows left</th></tr></thead>
            <tbody>{r.featuresLosingRows.map((f) => <tr key={f.featureId}><td><span className="rr-mono">{f.featureId}</span> {f.name}</td><td className="num">{f.losing}</td><td className="num">{f.remaining}</td></tr>)}</tbody>
          </table>
        </>
      ) : <p className="small muted">No feature loses a row.</p>}
    </div>
  );
}

function ActiveView({ s, editReason, adminReason, busy, onChange, onUpload, onRemove }: {
  s: RegisterSummary; editReason?: string; adminReason?: string; busy: string | null; onChange: () => void; onUpload: () => void; onRemove: () => void;
}) {
  const m = s.mapping;
  return (
    <div className="rs-active" data-testid="setup-active">
      <section className="card card-pad rs-file">
        <h3>Register in use</h3>
        <p><b className="rs-file-name">{s.fileName ?? 'File name not recorded'}</b> <span className="muted">imported from the copy uploaded {whenWords(s.uploadedAt)}</span></p>
        <dl className="rs-counts" data-testid="setup-summary-counts">
          <div><dt>Rows</dt><dd>{s.counts.rows.toLocaleString('en-GB')}</dd></div>
          <div><dt>Left out of Jira</dt><dd>{s.counts.excluded.toLocaleString('en-GB')}</dd></div>
          <div><dt>Waiting for a decision</dt><dd>{s.counts.undecided.toLocaleString('en-GB')}</dd></div>
          <div><dt>Capabilities</dt><dd>{s.counts.capabilities.toLocaleString('en-GB')}</dd></div>
          <div><dt>Descoped</dt><dd>{s.counts.descoped.toLocaleString('en-GB')}</dd></div>
          <div><dt>Flows</dt><dd>{s.counts.flows.toLocaleString('en-GB')}</dd></div>
          <div><dt>Features</dt><dd>{s.counts.features.toLocaleString('en-GB')}</dd></div>
        </dl>
      </section>

      <section className="card rs-columns" aria-labelledby="rs-saved-h">
        <div className="card-head"><h3 id="rs-saved-h">Saved mapping</h3></div>
        <div className="card-body">
          {m ? (
            <>
              <p className="small">Register sheet <b>{m.registerSheet}</b>, header row <b>{m.headerRow}</b>. Capability map <b>{m.capabilitySheet ?? 'none'}</b>. Flow inventory <b>{m.flowSheet ?? 'none'}</b>.</p>
              <div className="table-wrap">
                <table className="table rs-map" data-testid="setup-saved-mapping">
                  <thead><tr><th>Field</th><th>Column</th><th>Header in the sheet</th></tr></thead>
                  <tbody>
                    {REGISTER_FIELDS.map((f) => (
                      <tr key={f} data-field={f}>
                        <th scope="row">{FIELD_LABELS[f]}</th>
                        <td className="rr-mono">{m.columns[f] ? columnLetter(m.columns[f]!) : <span className="muted">Not in this sheet</span>}</td>
                        <td className="small">{m.columns[f] ? (m.headerTexts[f] ?? '') : ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : <p className="muted">No mapping was saved.</p>}
        </div>
      </section>

      <section className="card card-pad rs-next" aria-labelledby="rs-next-h">
        <h3 id="rs-next-h">Change the register</h3>
        <div className="rs-next-grid">
          <div>
            <Button disabledReason={editReason} disabled={!!busy || !m} onClick={onChange} data-testid="setup-change-mapping">Change the mapping</Button>
            <p className="muted small">Opens the kept copy of the workbook again with this mapping, so you can choose other sheets or columns. The register stays as it is until you press Replace the register.</p>
          </div>
          <div>
            <Button icon="upload" disabledReason={editReason} disabled={!!busy} onClick={onUpload} data-testid="setup-upload">Upload a newer copy</Button>
            <p className="muted small">An Excel workbook (.xlsx). Rows are matched to the stored ones by their text; you see what stays, what is new and what goes before anything changes.</p>
          </div>
          <div>
            <Button variant="danger" icon="trash" disabledReason={adminReason} disabled={!!busy} onClick={onRemove} data-testid="setup-remove">Remove the register</Button>
            <p className="muted small">Admins only. Removes the rows, features and the kept workbook from this project. You are asked first.</p>
          </div>
        </div>
      </section>
    </div>
  );
}
