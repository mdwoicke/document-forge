// Register > Flows (design 13.1): the team's flow files, their tech-dev callouts, and which features cover them. A
// callout is a candidate feature: a person links it to a feature or makes a feature from the Dev rows that cite its flow.
// Nothing is linked or made by Document Forge on its own. The callout rule is assumed until the team's real flow files
// arrive, and the tab says so. Text from a flow file is shown as text only. Authors and admins change things; everyone
// reads and downloads the coverage.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Callout, Pill, Segmented, Stat, plural, type Tone } from '../../components/primitives.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import { ApiError, MOCK, messageOf } from '../../api/client.ts';
import { useRole } from '../../store/session.ts';
import { refreshRegisterMode } from './register-mode.ts';
import { registerHref } from './register-shell-logic.ts';
import { flowsApi } from './flows-api.ts';
import { aRole } from './forms-logic.ts';
import {
  CALLOUTS_PAGE, CALLOUT_FILTERS, CALLOUT_STATE_LABEL, ROWS_PAGE, bytesText, calloutState, calloutWhere, candidateRows, canWriteFlows, dayText,
  featureOptions, fileFlowText, filterCallouts, flowLabelOf, flowsWhyNot, pageOf, removeWarning, uploadProblem,
  type CalloutFilter, type CalloutView, type FlowPick, type FlowsView, type FlowWriteResult,
} from './flows-logic.ts';
import '../../styles/register-flows.css';

const STATE_TONE: Record<string, Tone> = { linked: 'green', none: 'amber', 'feature-gone': 'red' };
interface Say { text: string; tone: 'ok' | 'bad' }

export default function FlowsTab({ projectKey }: { projectKey: string }) {
  const role = useRole();
  const writer = canWriteFlows(role);
  const why = flowsWhyNot(role);
  const [v, setV] = useState<FlowsView>();
  const [error, setError] = useState<string>();
  const [say, setSay] = useState<Say>();
  const [busy, setBusy] = useState<string>();
  const [filter, setFilter] = useState<CalloutFilter>('all');
  const [flow, setFlow] = useState<FlowPick>('all');
  const [page, setPage] = useState(0);
  const [making, setMaking] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [marker, setMarker] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const host = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try { const r = await flowsApi.get(projectKey); setV(r); setMarker(r.marker.saved ? r.marker.marker : ''); setError(undefined); }
    catch (e) { setError(messageOf(e)); }
  }, [projectKey]);
  useEffect(() => { void load(); }, [load]);

  const focusLater = (sel: string) => window.setTimeout(() => host.current?.querySelector<HTMLElement>(sel)?.focus(), 60);

  /** Runs a write; shows what happened in the status line; refreshes on a refusal that means the page is stale. */
  const act = async (what: string, run: () => Promise<FlowWriteResult>, after?: (r: FlowWriteResult) => void) => {
    setBusy(what);
    try {
      const r = await run();
      setV(r.view);
      setMarker(r.view.marker.saved ? r.view.marker.marker : '');
      setSay({ text: [r.message, ...(r.warnings?.length ? [`The reader said: ${r.warnings.join(' ')}`] : [])].join(' '), tone: 'ok' });
      after?.(r);
      return r;
    } catch (e) {
      setSay({ text: messageOf(e), tone: 'bad' });
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) await load();
      return undefined;
    } finally { setBusy(undefined); }
  };

  const onFiles = async (files: FileList | null) => {
    const list = files ? [...files] : [];
    if (fileRef.current) fileRef.current.value = '';
    for (const f of list) {
      const problem = uploadProblem(f.name, f.size);
      if (problem) { setSay({ text: problem, tone: 'bad' }); return; }
    }
    const said: string[] = [];
    for (const f of list) {
      const rev = (await flowsApi.get(projectKey)).rev;
      const r = await act('upload', () => flowsApi.upload(projectKey, f, rev));
      if (!r) return;
      said.push(r.message);
    }
    if (said.length > 1) setSay({ text: said.join(' '), tone: 'ok' });
  };

  if (error) return <div data-testid="register-flows"><ErrorState compact title="The flows could not be loaded" message={error} onRetry={load} /></div>;
  if (!v) return <div data-testid="register-flows"><Loading lines={6} label="Reading the flow files and their callouts" /></div>;
  if (!v.hasRegister) {
    return (
      <div data-testid="register-flows">
        <Empty icon="file" title="No register yet" why="Flow files are matched to the register's Flow Inventory. Import the register workbook on Set up first."
          action={<a className="btn primary" href={registerHref(projectKey, 'setup')}>Go to Set up</a>} />
      </div>
    );
  }

  const c = v.coverage.counts;
  const shown = filterCallouts(v.callouts, filter, flow);
  const pg = pageOf(shown, page, CALLOUTS_PAGE);
  const making1 = making ? v.callouts.find((x) => x.id === making) : undefined;
  const removing1 = removing ? v.files.find((f) => f.id === removing) : undefined;
  const offlineWhy = MOCK ? 'The offline preview does not read files.' : undefined;

  return (
    <div className="stack flows" data-testid="register-flows" data-project={projectKey} ref={host}>
      <p className="flows-lede">
        The team&apos;s flow files are read here for tech-dev callouts. A callout is a candidate feature: link it to a feature,
        or make a feature from the Dev rows that cite its flow. Nothing is linked or made by Document Forge on its own, and no
        model reads these files. The feature form names the flow file and lists the callouts linked to the feature; the flow
        picture itself is not drawn.
      </p>
      <Callout tone="amber"><span data-testid="flows-assumed"><strong>Assumed:</strong> {v.assumedNote.replace(/^Assumed until/, 'Until')} Marker in use: <span className="mono">{v.marker.marker}</span>{v.marker.saved ? ' (saved by the team)' : ' (the default, not saved by the team)'}.</span></Callout>

      <div className="flows-stats" data-testid="flows-counts">
        <Stat value={c.callouts} label="Callouts" />
        <Stat value={c.linked} label="Linked to a feature" tone={c.callouts > 0 && c.linked === c.callouts ? 'green' : undefined} />
        <Stat value={c.noFeature} label="No feature" tone={c.noFeature ? 'amber' : undefined} />
        <Stat value={`${c.flowsWithoutFile} of ${c.flows}`} label="Flows with no file" tone={c.flowsWithoutFile ? 'amber' : undefined} />
      </div>
      <p data-testid="flows-sentence">{v.sentence}</p>
      {!writer && <p className="small muted" data-testid="flows-role-note">{why}</p>}
      <p role="status" aria-live="polite" className={`flows-say ${say ? say.tone : ''}`} data-testid="flows-said">{say?.text ?? ''}</p>

      {/* ---------------- files ---------------- */}
      <section className="card" aria-labelledby="flows-files-h" data-testid="flows-files">
        <div className="card-head">
          <h3 id="flows-files-h">Flow files</h3>
          <input ref={fileRef} type="file" multiple accept=".drawio,.xml,.vsdx" hidden data-testid="flows-upload-input" onChange={(e) => void onFiles(e.target.files)} />
          <Button icon="upload" variant="primary" onClick={() => fileRef.current?.click()} disabledReason={why ?? offlineWhy} disabled={busy === 'upload'} data-testid="flows-upload">
            {busy === 'upload' ? 'Reading the flow file' : 'Upload flow files'}
          </Button>
        </div>
        <div className="card-body stack">
          <p className="small muted">
            draw.io (.drawio, .drawio.xml) or Visio (.vsdx), up to 20 MB each, with at most 20,000 shapes and 2,000 tech-dev callouts in one
            file. A file is matched to the Flow Inventory entry it is named after; choose the flow yourself when it is not. Uploading a file
            with the same name again (capitals do not count) replaces it and keeps its links; the message says which file it replaced.
          </p>
          {v.files.length === 0 ? (
            <p data-testid="flows-no-files">No flow file is uploaded yet.</p>
          ) : (
            <div className="flows-table-wrap">
              <table className="table flows-files-table">
                <caption className="sr-only">Flow files and the Flow Inventory entry each is matched to</caption>
                <thead><tr><th scope="col">File</th><th scope="col">Flow</th><th scope="col">Callouts</th><th scope="col">Uploaded</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>
                  {v.files.map((f) => (
                    <tr key={f.id} data-file={f.id}>
                      <th scope="row"><span className="flows-text">{f.fileName}</span><span className="flows-sub mono">{f.id}, {bytesText(f.bytes)}</span></th>
                      <td>
                        <label className="sr-only" htmlFor={`flows-match-${f.id}`}>Flow of {f.fileName}</label>
                        <select id={`flows-match-${f.id}`} className="select sm flows-match" value={f.flowOrd ?? ''} disabled={!writer || !!busy || MOCK}
                          title={why} data-testid={`flows-match-${f.id}`}
                          onChange={(e) => { const ord = e.target.value === '' ? null : Number(e.target.value); void act('match', () => flowsApi.match(projectKey, f.id, ord, v.rev)); }}>
                          <option value="">Not matched to a flow</option>
                          {v.flows.map((x) => <option key={x.ord} value={x.ord}>{x.label}</option>)}
                        </select>
                        <span className={`flows-sub ${f.flowOrd === null ? 'flows-warn' : ''}`}>{fileFlowText(v, f)}</span>
                      </td>
                      <td>
                        {f.callouts === 0 ? <Pill tone="amber">None</Pill> : <span>{f.callouts}</span>}
                        {f.noRef > 0 && <span className="flows-sub">{plural(f.noRef, 'callout')} with no reference</span>}
                        {f.duplicateRefs.length > 0 && <span className="flows-sub">Used twice: <span className="mono">{f.duplicateRefs.join(', ')}</span></span>}
                      </td>
                      <td className="small">{dayText(f.uploadedAt)}<span className="flows-sub">by {aRole(f.uploadedByRole)}</span></td>
                      <td><Button size="sm" variant="ghost" icon="trash" disabledReason={why ?? offlineWhy} disabled={!!busy} aria-label={`Remove ${f.fileName}`}
                        data-testid={`flows-remove-${f.id}`} onClick={() => setRemoving(f.id)}>Remove</Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <form className="flows-marker row wrap" onSubmit={(e) => { e.preventDefault(); void act('marker', () => flowsApi.marker(projectKey, marker, v.rev)); }}>
            <label htmlFor="flows-marker-input">Callout marker</label>
            <input id="flows-marker-input" className="input sm" value={marker} placeholder={v.marker.defaultMarker} maxLength={40} disabled={!writer || MOCK}
              title={why} aria-describedby="flows-marker-help" data-testid="flows-marker-input" onChange={(e) => setMarker(e.target.value)} />
            <Button size="sm" type="submit" disabledReason={why ?? offlineWhy} disabled={busy === 'marker'} data-testid="flows-marker-save">Save and read the files again</Button>
            <span id="flows-marker-help" className="small muted">The word that marks a tech-dev shape. Leave it blank for the default, {v.marker.defaultMarker}. Saving reads every file again and keeps the links whose callouts are still found.</span>
          </form>
        </div>
      </section>

      {/* ---------------- callouts ---------------- */}
      <section className="card" aria-labelledby="flows-callouts-h" data-testid="flows-callouts">
        <div className="card-head">
          <h3 id="flows-callouts-h">Tech-dev callouts</h3>
          <Segmented label="Show callouts" value={filter} options={CALLOUT_FILTERS} onChange={(x) => { setFilter(x); setPage(0); }} />
          <label className="sr-only" htmlFor="flows-flow-filter">Flow</label>
          <select id="flows-flow-filter" className="select sm" value={String(flow)} data-testid="flows-flow-filter"
            onChange={(e) => { const x = e.target.value; setFlow(x === 'all' || x === 'unmatched' ? x : Number(x)); setPage(0); }}>
            <option value="all">Every flow</option>
            {v.flows.filter((f) => f.fileIds.length).map((f) => <option key={f.ord} value={f.ord}>{f.label}</option>)}
            {v.files.some((f) => f.flowOrd === null) && <option value="unmatched">Files not matched to a flow</option>}
          </select>
        </div>
        <div className="card-body stack">
          <p className="small muted">
            Green <strong>Linked</strong>: a person linked the callout to a feature. Amber <strong>No feature</strong>: not linked yet. Red
            <strong> Feature no longer exists</strong>: its feature was deleted or merged; link it again. Callout text is shown exactly as read from the file.
          </p>
          {v.callouts.length === 0 ? (
            <p data-testid="flows-no-callouts">{v.files.length ? 'No shape in the uploaded files holds the marker.' : 'Upload flow files to see their callouts.'}</p>
          ) : shown.length === 0 ? (
            <p>No callout fits this choice.</p>
          ) : (
            <>
              <div className="flows-table-wrap">
                <table className="table flows-callouts-table">
                  <caption className="sr-only">Tech-dev callouts, {pg.from} to {pg.to} of {shown.length}</caption>
                  <thead><tr><th scope="col">Reference</th><th scope="col">Callout text</th><th scope="col">Feature</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
                  <tbody>
                    {pg.items.map((x) => <CalloutRow key={x.id} c={x} v={v} projectKey={projectKey} writer={writer} why={why ?? offlineWhy} busy={!!busy}
                      act={act} onMake={() => { setMaking(x.id); focusLater('#flows-make-name'); }} />)}
                  </tbody>
                </table>
              </div>
              {pg.pages > 1 && (
                <div className="row wrap flows-pager">
                  <span className="small muted">Callouts {pg.from} to {pg.to} of {shown.length}.</span>
                  <Button size="sm" disabled={pg.page === 0} onClick={() => setPage(pg.page - 1)}>Previous</Button>
                  <Button size="sm" disabled={pg.page >= pg.pages - 1} onClick={() => setPage(pg.page + 1)}>Next</Button>
                </div>
              )}
            </>
          )}
        </div>
      </section>

      {/* ---------------- coverage ---------------- */}
      <section className="card" aria-labelledby="flows-coverage-h" data-testid="flows-coverage">
        <div className="card-head">
          <h3 id="flows-coverage-h">Coverage per flow</h3>
          {MOCK ? <span className="small muted">The offline preview makes no files.</span>
            : <a className="btn sm" href={flowsApi.coverageUrl(projectKey)} download data-testid="flows-coverage-download">Download the coverage (Excel)</a>}
        </div>
        <div className="card-body stack">
          <div className="flows-table-wrap">
            <table className="table flows-coverage-table">
              <caption className="sr-only">Coverage per flow: callouts with no feature, and features whose rows cite the flow but have no callout</caption>
              <thead><tr><th scope="col">Flow</th><th scope="col">Files</th><th scope="col">Callouts</th><th scope="col">No feature</th><th scope="col">Features with no callout</th><th scope="col">Dev rows citing it</th></tr></thead>
              <tbody>
                {v.coverage.perFlow.map((p) => (
                  <tr key={p.ord ?? 'unmatched'} data-flow={p.ord ?? 'unmatched'}>
                    <th scope="row" className="flows-text">{p.label}</th>
                    <td>{p.fileIds.length ? p.fileIds.length : <Pill tone="amber">No file</Pill>}</td>
                    <td>{p.callouts}</td>
                    <td>{p.noFeature ? <span className="flows-warn">{p.noFeature}</span> : p.callouts ? <span className="flows-ok">0</span> : '0'}</td>
                    <td>{p.featuresWithoutCallout.length ? <span className="flows-warn mono">{p.featuresWithoutCallout.join(', ')}</span> : <span className="muted">None</span>}</td>
                    <td>{p.ord === null ? <span className="muted">Not known</span> : <>{p.devRows}{p.devRowsNotInFeature > 0 && <span className="flows-sub">{p.devRowsNotInFeature} not in a feature</span>}</>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {v.goneLinks.length > 0 && (
            <div data-testid="flows-gone">
              <h4 className="flows-h4">Links whose callout is gone</h4>
              <p className="small muted">A person linked these callouts to a feature, then the file was uploaded again or removed and the callout was not found. The link is kept until a person removes it; uploading the file again with the callout brings it back.</p>
              <ul className="flows-gone-list">
                {v.goneLinks.map((g) => (
                  <li key={g.calloutId}>
                    <span><span className="mono">{g.ref || 'No reference'}</span> to <span className="mono">{g.featureId}</span>{g.featureName ? <span className="flows-text"> {g.featureName}</span> : ''}, from {g.fileName ? <span className="flows-text">{g.fileName}</span> : 'a removed file'}.</span>
                    <Button size="sm" variant="ghost" disabledReason={why ?? offlineWhy} disabled={!!busy} data-testid={`flows-gone-remove-${g.calloutId}`}
                      onClick={() => void act('unlink', () => flowsApi.link(projectKey, g.calloutId, null, v.rev))}>Remove the link</Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </section>

      {making1 && (
        <MakeFeature key={making1.id} c={making1} v={v} busy={busy === 'make'} why={why ?? offlineWhy}
          onClose={() => { const id = making1.id; setMaking(null); focusLater(`[data-testid="flows-make-${id}"]`); }}
          onMake={(rowIds, name) => void act('make', () => flowsApi.newFeature(projectKey, making1.id, { rowIds, name, rev: v.rev }), (r) => {
            setMaking(null);
            void refreshRegisterMode(projectKey);
            focusLater(`tr[data-callout="${making1.id}"] .flows-feature`);
            void r;
          })} />
      )}

      <Dialog open={!!removing1} onClose={() => setRemoving(null)} title={removing1 ? `Remove ${removing1.fileName}?` : 'Remove the file?'}
        description={removing1 ? removeWarning(v, removing1.id) : undefined}
        footer={<>
          <Button onClick={() => setRemoving(null)}>Keep the file</Button>
          <Button variant="danger" data-testid="flows-remove-confirm" disabled={!!busy}
            onClick={() => { const id = removing!; setRemoving(null); void act('remove', () => flowsApi.remove(projectKey, id, v.rev)); }}>Remove the file</Button>
        </>}>
        <p>The file and its callouts are removed from this register. The register rows, the features and the Flow Inventory do not change.</p>
      </Dialog>
    </div>
  );
}

function CalloutRow({ c, v, projectKey, writer, why, busy, act, onMake }: {
  c: CalloutView; v: FlowsView; projectKey: string; writer: boolean; why?: string; busy: boolean;
  act: (what: string, run: () => Promise<FlowWriteResult>) => Promise<FlowWriteResult | undefined>; onMake: () => void;
}) {
  const [pick, setPick] = useState('');
  const state = calloutState(c);
  const options = featureOptions(v, c);
  const live = state === 'linked';
  return (
    <tr data-callout={c.id} data-ref={c.ref} data-state={state}>
      <th scope="row">
        {c.ref ? <span className="mono">{c.ref}</span> : <Pill tone="amber">No reference</Pill>}
        {c.duplicate && <span className="flows-sub">Used twice in this file</span>}
      </th>
      <td><span className="flows-text">{c.text}</span><span className="flows-sub">{calloutWhere(v, c)}</span></td>
      <td className="flows-feature" tabIndex={-1}>
        <Pill tone={STATE_TONE[state]}>{CALLOUT_STATE_LABEL[state]}</Pill>
        {c.featureId && <span className="flows-sub"><span className="mono">{c.featureId}</span>{c.featureName && <span className="flows-text"> {c.featureName}</span>}</span>}
      </td>
      <td>
        <div className="flows-actions">
          {live ? (
            <Button size="sm" variant="ghost" disabledReason={why} disabled={busy} data-testid={`flows-unlink-${c.id}`} aria-label={`Remove the link of ${c.ref || 'this callout'} to ${c.featureId}`}
              onClick={() => void act('unlink', () => flowsApi.link(projectKey, c.id, null, v.rev))}>Unlink</Button>
          ) : (
            <>
              <label className="sr-only" htmlFor={`flows-pick-${c.id}`}>Feature for {c.ref || 'the callout with no reference'}</label>
              <select id={`flows-pick-${c.id}`} className="select sm" value={pick} disabled={!writer || busy || !options.length} title={why ?? (options.length ? undefined : 'No feature exists yet. Make one from this callout.')}
                data-testid={`flows-pick-${c.id}`} onChange={(e) => setPick(e.target.value)}>
                <option value="">{options.length ? 'Choose a feature' : 'No feature yet'}</option>
                {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </select>
              <Button size="sm" disabledReason={why} disabled={busy || !pick} data-testid={`flows-link-${c.id}`}
                onClick={() => void act('link', () => flowsApi.link(projectKey, c.id, pick, v.rev))}>Link</Button>
              <Button size="sm" variant="ghost" disabledReason={why} disabled={busy} data-testid={`flows-make-${c.id}`} onClick={onMake}>Make a feature</Button>
            </>
          )}
        </div>
      </td>
    </tr>
  );
}

function MakeFeature({ c, v, busy, why, onClose, onMake }: {
  c: CalloutView; v: FlowsView; busy: boolean; why?: string; onClose: () => void; onMake: (rowIds: string[], name: string) => void;
}) {
  const { free, inFeature } = candidateRows(v, c);
  const [name, setName] = useState(c.suggestedName);
  const [chosen, setChosen] = useState<Set<string>>(() => new Set());
  const [shown, setShown] = useState(ROWS_PAGE);
  const toggle = (id: string) => setChosen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <section className="card flows-make" aria-labelledby="flows-make-h" data-testid="flows-make-panel">
      <div className="card-head">
        <h3 id="flows-make-h">Make a feature from {c.ref ? <span className="mono">{c.ref}</span> : 'the callout with no reference'}</h3>
        <Button size="sm" variant="ghost" onClick={onClose} data-testid="flows-make-cancel">Cancel</Button>
      </div>
      <div className="card-body stack">
        <p className="flows-text flows-quote">{c.text}</p>
        <p className="small muted">Choose the Dev rows of the new feature from the rows that cite {flowLabelOf(v, c.flowOrd)}. The feature is anchored at their deepest common capability and the callout is linked to it. Rename it as you like.</p>
        <div className="flows-make-name">
          <label htmlFor="flows-make-name">Feature name</label>
          <input id="flows-make-name" className="input" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} data-testid="flows-make-name" />
        </div>
        {free.length === 0 ? (
          <p data-testid="flows-make-none">{c.flowOrd === null
            ? 'This callout\'s file is not matched to a flow, so no rows cite it. Choose the file\'s flow under Flow files first.'
            : 'No Dev row that cites this flow is free: each is in a feature already. Link the callout to one of those features instead.'}</p>
        ) : (
          <fieldset className="flows-rows">
            <legend>Dev rows citing the flow, not in a feature ({free.length})</legend>
            {free.slice(0, shown).map((r) => (
              <label key={r.id} className="flows-row-pick">
                <input type="checkbox" checked={chosen.has(r.id)} onChange={() => toggle(r.id)} data-testid={`flows-row-${r.id}`} />
                <span className="mono">{r.id}</span> <span className="muted small">{r.capability ?? 'No capability'}</span>
                <span className="flows-text flows-row-text">{r.text}{r.more ? '...' : ''}</span>
              </label>
            ))}
            {free.length > shown && <Button size="sm" onClick={() => setShown((n) => n + ROWS_PAGE)}>Show {Math.min(ROWS_PAGE, free.length - shown)} more rows</Button>}
          </fieldset>
        )}
        {inFeature.length > 0 && <p className="small muted">{plural(inFeature.length, 'other Dev row')} citing this flow {inFeature.length === 1 ? 'is' : 'are'} in a feature already: {[...new Set(inFeature.map((r) => r.featureId))].join(', ')}.</p>}
        <div className="row wrap">
          <Button variant="primary" disabledReason={why} disabled={busy || !chosen.size || !name.trim()} data-testid="flows-make-confirm"
            onClick={() => onMake([...chosen], name.trim())}>{busy ? 'Making the feature' : `Make the feature with ${plural(chosen.size, 'row')}`}</Button>
        </div>
      </div>
    </section>
  );
}
