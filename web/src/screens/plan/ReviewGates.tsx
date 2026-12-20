// Plan > Review gates: which outside reviews the work needs, why (the words are quoted), and the latest date each
// request must go in. The rules only suggest; a reviewer, author or admin confirms or dismisses. Lead times belong to
// an author or admin, and until one is saved the number and its dates are called a placeholder (shared/gates.ts).
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  headerText, hiddenText, leadText, recheckText, lineText, MAX_LEAD_DAYS, requestByText, STATE_WORDS, summaryText, TIMING_MEANING, TIMING_WORDS, waitingText, GATE_ASSUMPTION,
  type GateAction, type GateLine, type GateRow, type GatesReport, type GateTiming, type GateType, type GateTypeId,
} from '@shared/gates.ts';
import { ApiError, messageOf } from '../../api/client.ts';
import { Dialog } from '../../components/Dialog.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Button, Callout, Field, Segmented, Tag } from '../../components/primitives.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import { useProject } from '../../store/project.ts';
import { useOnGraphChange } from '../../store/removal.ts';
import { can, useRole } from '../../store/session.ts';
import { useTrace } from '../../store/trace.ts';
import { toast } from '../../store/ui.ts';
import { download } from '../documents/DocumentsScreen.tsx';
import { gatesApi } from './gates-api.ts';
import {
  bulkRows, decidedText, findItem, groupCounts, groups, hitLabel, leadSetText, parseLead, plural, quoteParts, rowKey,
  type GateGroup, type StateFilter, type TypeFilter,
} from './gates-logic.ts';
import '../../styles/gates.css';

const SHAPE: Record<GateTiming, string> = { overdue: '▲', 'due-soon': '◆', later: '○', 'no-date': '–' };
const QUOTES_SHOWN = 2;

/** Run a change, show the page the server sends back, say what happened. Resolves true when it worked. */
type Act = (run: () => Promise<GatesReport>, done: string | ((r: GatesReport) => string), focus?: string) => Promise<boolean>;

export function ReviewGates() {
  const { key = '' } = useParams();
  const role = useRole();
  const settings = useProject((s) => s.project?.settings);
  const [data, setData] = useState<GatesReport>();
  const [err, setErr] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [picked, setType] = useState<TypeFilter>('all');
  const [pickedState, setState] = useState<StateFilter>('all');
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [leads, setLeads] = useState(false);
  const [adding, setAdding] = useState(false);
  const [dismissing, setDismissing] = useState<GateRow>();
  const [bulk, setBulk] = useState<GateType>();
  const host = useRef<HTMLDivElement>(null);
  const leadsId = useId();
  const ask = useRef(0);

  const load = useCallback(async () => {
    const mine = ++ask.current;
    setErr(undefined);
    try { const r = await gatesApi.get(key); if (mine === ask.current) setData(r); }
    catch (e) { if (mine === ask.current) setErr(messageOf(e)); }
  }, [key]);
  // the sprint settings move the dates, so they are read again when those are saved
  useEffect(() => { void load(); }, [load, settings]);
  useOnGraphChange(() => { void load(); });

  const act: Act = async (run, done, focus) => {
    setBusy(true);
    const mine = ++ask.current;
    // the button that was pressed has gone: move to the row it was on, or to its review type
    const refocus = () => focus && window.setTimeout(() => {
      const at = (sel: string) => host.current?.querySelector<HTMLElement>(sel);
      const row = at(`[data-row-key="${focus}"]`);
      // a row inside a closed list cannot take the focus
      (row?.checkVisibility() ? row : at(`[data-type-head="${focus.split('-')[0]}"]`))?.focus();
    }, 50);
    try {
      const r = await run();
      if (mine === ask.current) setData(r);
      toast(typeof done === 'string' ? done : done(r), 'green');
      refocus();
      return true;
    } catch (e) {
      // the page was out of date: show it as it is now, and drop a question that was about the old state
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
        await load();
        setDismissing(undefined); setBulk(undefined);
        toast(messageOf(e), 'amber');
        refocus();
      } else toast(messageOf(e), 'red');
      return false;
    } finally { setBusy(false); }
  };

  // a review that was switched off while it was picked falls back to all reviews
  const type = data?.types.some((t) => t.id === picked && t.enabled) ? picked : 'all';
  const state = pickedState === 'recheck' && !data?.counts.recheck ? 'all' : pickedState;
  const shown = useMemo(() => (data ? groups(data, type, state) : []), [data, type, state]);
  if (err) return <ErrorState compact title="The review gates could not be worked out" message={err} onRetry={load} />;
  if (!data) return <Loading lines={6} label="Reading the requirements and stories for review words" />;

  const decide = can.decide(role);
  const edit = can.edit(role);
  const c = data.counts;
  // the counts on the state filter follow the chosen review
  const inState = (s: GateRow['state']) => data.rows.filter((r) => r.state === s && (type === 'all' || r.typeId === type)).length;
  const first = shown.find((g) => g.lines.length)?.type.id;
  const isOpen = (id: GateTypeId) => open[id] ?? (state === 'recheck' || type === id || id === first);
  const flag = (r: GateRow, action: GateAction, done: string, reason?: string) =>
    act(() => gatesApi.flag(key, { itemId: r.itemId, typeId: r.typeId, action, textHash: r.textHash, expectedState: r.state, ...(reason ? { reason } : {}) }), done, rowKey(r));
  const copy = async () => {
    try { await navigator.clipboard.writeText(summaryText(data)); toast('Summary copied. Paste it into an email or a status note.', 'green'); }
    catch { toast('The browser did not allow copying. Export the CSV instead.', 'amber'); }
  };

  return (
    <div className="stack gates" data-testid="review-gates" ref={host}>
      <div className="gates-top">
        <p className="gates-lead">Compliance, privacy, security, legal, database and vendor teams review work on their own calendars. This page suggests which reviews the work needs, quotes the words that say so, and gives the latest date to send each request.</p>
        <p className="small muted">{GATE_ASSUMPTION} {edit || decide ? 'Confirm or dismiss each suggestion: only confirmed ones count as requests.' : 'A reviewer, author or admin confirms or dismisses each suggestion: only confirmed ones count as requests.'}</p>
      </div>

      {c.placeholderTypes > 0 && (
        <Callout tone="amber">
          <span data-testid="gates-placeholder"><b>Lead times are placeholders until someone who knows them sets them.</b> They are not in the source documents. Dates from a placeholder are marked.{' '}
            {edit ? 'Ask each review team how long it needs, then save it under Lead times.' : 'An author or admin can set them.'}</span>
        </Callout>
      )}

      <div className="gates-headline" data-testid="gates-header">
        <p className="gates-header">{headerText(c)}</p>
        {c.recheck > 0 && <p className="small gates-note" data-testid="gates-recheck"><Icon name="info" /> {recheckText(c)}{' '}
          <button type="button" className="gates-link underline" onClick={() => { setType('all'); setOpen({}); setState(state === 'recheck' ? 'all' : 'recheck'); }}>{state === 'recheck' ? 'Show everything' : c.recheck === 1 ? 'Show it' : 'Show them'}</button></p>}
        {data.hidden.map((h) => <p key={h.typeId} className={`small ${h.confirmed || h.recheck ? 'gates-note' : 'muted'}`} data-testid="gates-hidden">{h.confirmed || h.recheck ? <><Icon name="info" /> </> : null}{hiddenText(h)}</p>)}
        {waitingText(c) && <p className="small muted">{waitingText(c)}</p>}
      </div>

      <section className="card gates-leads">
        <h3><button type="button" className="gates-fold" aria-expanded={leads} aria-controls={leadsId} onClick={() => setLeads(!leads)}>
          <Icon name={leads ? 'chevronDown' : 'chevronRight'} />Lead times
          <span className="small muted">{c.placeholderTypes ? `${plural(c.placeholderTypes, 'placeholder')} to confirm` : 'All confirmed'}</span>
        </button></h3>
        {leads && <div id={leadsId}><LeadTimes types={data.types} edit={edit} busy={busy} save={(t, body, done) => act(() => gatesApi.setType(key, t.id, body), done)} /></div>}
      </section>

      <div className="row wrap gates-controls">
        <span className="gates-pick small"><label htmlFor={`${leadsId}-type`}>Review</label>
          <select id={`${leadsId}-type`} className="select" value={type} onChange={(e) => setType(e.target.value as TypeFilter)}>
            <option value="all">All reviews</option>
            {data.types.filter((t) => t.enabled).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </span>
        <Segmented label="State" value={state} onChange={setState} options={[
          { value: 'all', label: 'All' }, { value: 'suggested', label: `Suggested ${inState('suggested')}` }, { value: 'confirmed', label: `Confirmed ${inState('confirmed')}` }, { value: 'dismissed', label: `Dismissed ${inState('dismissed')}` },
          ...(c.recheck ? [{ value: 'recheck' as const, label: `Check again ${data.rows.filter((r) => r.was === 'confirmed' && (type === 'all' || r.typeId === type)).length}` }] : []),
        ]} />
        <span className="spacer" />
        {decide && data.items.length > 0 && <Button size="sm" icon="plus" onClick={() => setAdding(true)}>Add a review</Button>}
        <Button size="sm" icon="copy" onClick={copy}>Copy summary</Button>
        <Button size="sm" icon="doc" onClick={() => download(gatesApi.csvUrl(key), 'Review gates CSV')}>Export CSV</Button>
      </div>
      {data.rows.length > 0 && (
        <ul className="list-plain gates-legend xsmall muted" aria-label="What the date marks mean">
          {(Object.keys(SHAPE) as GateTiming[]).map((t) => <li key={t}><Timing t={t} /> {TIMING_MEANING[t]}</li>)}
        </ul>
      )}

      {!data.items.length ? (
        <Empty icon="shield" title="There is nothing to review yet" why="Review gates are read from the requirements and stories. Run Understand and Backlog first, then come back here." />
      ) : !data.types.some((t) => t.enabled) ? (
        <Empty icon="shield" title="Every review is switched off" why="Switch a review on under Lead times to see what it would cover." />
      ) : !data.rows.length ? (
        <Empty icon="check" title="No review words were found" why="None of the requirements or stories use the words these reviews look for. That is not proof that no review is needed: add one by hand if you know of it." />
      ) : !shown.some((g) => g.lines.length || g.dismissed.length) ? (
        <p className="small muted" role="status">Nothing matches these filters.</p>
      ) : (
        <div className="gates-groups">
          {shown.map((g) => (
            <Group key={g.type.id} g={g} projectKey={key} open={isOpen(g.type.id)} onToggle={() => setOpen({ ...open, [g.type.id]: !isOpen(g.type.id) })}
              bulkCount={decide && (state === 'all' || state === 'suggested') ? bulkRows(data, g.type.id).length : 0} onBulk={() => setBulk(g.type)} showDismissed={state === 'dismissed'} openLines={state === 'recheck'}
              actions={decide ? (r) => <Actions r={r} name={g.type.name} busy={busy} onDismiss={() => setDismissing(r)} flag={flag} /> : undefined} />
          ))}
        </div>
      )}

      <ul className="list-plain gates-notes xsmall muted">{data.notes.filter((n) => n !== GATE_ASSUMPTION).map((n) => <li key={n}>{n}</li>)}</ul>

      {dismissing && (
        <ReasonDialog title={`Dismiss the ${nameOf(data, dismissing.typeId).toLowerCase()} for ${dismissing.itemId}`} description={dismissing.title} label="Why is this review not needed?" button="Dismiss" busy={busy}
          onClose={() => setDismissing(undefined)} onSave={async (reason) => { if (await flag(dismissing, 'dismiss', `${nameOf(data, dismissing.typeId)} dismissed for ${dismissing.itemId}.`, reason)) setDismissing(undefined); }} />
      )}
      {bulk && (
        <Dialog open onClose={() => setBulk(undefined)} title={`Confirm ${plural(bulkRows(data, bulk.id).length, 'suggestion')}?`}
          footer={<><Button onClick={() => setBulk(undefined)}>Cancel</Button><span className="spacer" />
            <Button variant="primary" icon="check" disabled={busy} onClick={async () => {
              const seen = bulkRows(data, bulk.id);
              if (await act(() => gatesApi.bulkConfirm(key, bulk.id, seen), (r) => {
                const left = seen.filter((s) => !r.rows.some((x) => x.typeId === bulk.id && x.itemId === s.itemId && x.state === 'confirmed')).length;
                return `${bulk.name}: ${plural(seen.length - left, 'suggestion')} confirmed.${left ? ` ${left} changed after you opened this page and ${left === 1 ? 'was' : 'were'} left alone.` : ''}`;
              }, `${bulk.id}-`)) setBulk(undefined);
            }}>Confirm all</Button></>}>
          <p>Every suggestion for the {bulk.name.toLowerCase()} becomes a confirmed request. You can still dismiss one afterwards. Suggestions whose text changed after an earlier decision are left for you to read.</p>
        </Dialog>
      )}
      {adding && <AddDialog data={data} busy={busy} onClose={() => setAdding(false)} onSave={async (itemId, typeId, reason) => {
        if (await act(() => gatesApi.flag(key, { itemId, typeId, action: 'add', reason }), `${nameOf(data, typeId)} added for ${itemId}.`, `${typeId}-${itemId}`)) { setAdding(false); setOpen({ ...open, [typeId]: true }); }
      }} />}
    </div>
  );
}

const nameOf = (d: GatesReport, id: GateTypeId) => d.types.find((t) => t.id === id)?.name ?? id;

function Timing({ t }: { t: GateTiming }) {
  return <span className={`gates-timing ${t}`}><span aria-hidden="true">{SHAPE[t]}</span> {TIMING_WORDS[t]}</span>;
}

// ---------- one review type ----------
function Group({ g, projectKey, open, onToggle, bulkCount, onBulk, showDismissed, openLines, actions }: {
  g: GateGroup; projectKey: string; open: boolean; onToggle: () => void; bulkCount: number; onBulk: () => void; showDismissed: boolean; openLines: boolean; actions?: (r: GateRow) => ReactNode;
}) {
  const id = useId();
  return (
    <section className="card gates-group" data-type={g.type.id} aria-labelledby={`${id}-h`}>
      <div className="gates-group-head">
        <h3 id={`${id}-h`}><button type="button" className="gates-fold" data-type-head={g.type.id} aria-expanded={open} aria-controls={`${id}-b`} onClick={onToggle}>
          <Icon name={open ? 'chevronDown' : 'chevronRight'} />{g.type.name}<span className="small muted">{groupCounts(g.counts)}</span>
        </button></h3>
        <span className={`xsmall gates-lead-note${g.type.leadConfirmed ? ' muted' : ' placeholder'}`}>Lead time: {leadText(g.type)}</span>
        {bulkCount > 1 && <Button size="sm" onClick={onBulk} aria-label={`Confirm all ${bulkCount} suggested for the ${g.type.name.toLowerCase()}`}>Confirm all {bulkCount}</Button>}
      </div>
      {open && (
        <div id={`${id}-b`} className="gates-group-body">
          {!g.lines.length && !g.dismissed.length && <p className="small muted">No requirement or story uses the words this review looks for.</p>}
          <ul className="list-plain gates-lines">
            {g.lines.map((l) => <Line key={l.key} line={l.line} rows={l.rows} projectKey={projectKey} startOpen={openLines} actions={actions} />)}
          </ul>
          {g.dismissed.length > 0 && (
            <details className="gates-dismissed" open={showDismissed || undefined}>
              <summary className="small">Dismissed ({g.dismissed.length})</summary>
              <ul className="list-plain gates-rows">{g.dismissed.map((r) => <Row key={r.itemId} r={r} projectKey={projectKey} actions={actions} />)}</ul>
            </details>
          )}
        </div>
      )}
    </section>
  );
}

// ---------- one request line: a review type and a sprint ----------
function Line({ line, rows, projectKey, startOpen, actions }: { line: GateLine; rows: GateRow[]; projectKey: string; startOpen: boolean; actions?: (r: GateRow) => ReactNode }) {
  const [chosen, setOpen] = useState<boolean>();
  const open = chosen ?? startOpen;
  const id = useId();
  const real = line.confirmed.length > 0;
  return (
    <li className={`gates-line${real ? ' real' : ''}`} data-sprint={line.sprint?.number ?? 'none'}>
      <button type="button" className="gates-line-btn" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} />
        {real ? <Timing t={line.timing} /> : <span className="gates-timing waiting"><span aria-hidden="true">?</span> Suggested</span>}
        <span className="gates-line-text">{lineText(line, true)}</span>
      </button>
      {open && <ul id={id} className="list-plain gates-rows">{rows.map((r) => <Row key={r.itemId} r={r} projectKey={projectKey} actions={actions} />)}</ul>}
    </li>
  );
}

function Row({ r, projectKey, actions }: { r: GateRow; projectKey: string; actions?: (r: GateRow) => ReactNode }) {
  const [all, setAll] = useState(false);
  const hits = all ? r.hits : r.hits.slice(0, QUOTES_SHOWN);
  const trace = (id: string, kind: 'backlog' | 'requirement', title?: string) => void useTrace.getState().select(id, { kind, title }, { open: true });
  const tone = r.state === 'confirmed' ? 'green' as const : r.state === 'suggested' ? 'amber' as const : undefined;
  return (
    <li className="gates-row" data-row-key={rowKey(r)} data-state={r.state} tabIndex={-1} aria-label={`${r.itemId}, ${STATE_WORDS[r.state].toLowerCase()}`}>
      <div className="gates-row-head">
        <button type="button" className="gates-link" onClick={() => trace(r.itemId, r.kind === 'story' ? 'backlog' : 'requirement', r.title)} title={`Show ${r.itemId} and what it touches`}><span className="id">{r.itemId}</span> {r.title}</button>
        <Tag tone={tone}>{STATE_WORDS[r.state]}</Tag>
        {r.origin === 'person' && <Tag>Added by a person</Tag>}
        <span className="spacer" />
        {actions?.(r)}
      </div>
      {r.note && <p className="small gates-note"><Icon name="info" /> {r.note}</p>}
      {hits.length > 0 && (
        <ul className="list-plain gates-hits" aria-label="Why this review is suggested">
          {hits.map((h, i) => (
            <li key={i} className="small">
              {h.field === 'group' ? h.quote : <>
                <q>{quoteParts(h).map((p, j) => (p.strong ? <mark key={j}>{p.text}</mark> : <span key={j}>{p.text}</span>))}</q>
                <span className="xsmall muted"> {hitLabel(h)}</span>
              </>}
            </li>
          ))}
        </ul>
      )}
      {r.hits.length > QUOTES_SHOWN && <button type="button" className="gates-link xsmall" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show fewer quotes' : `Show ${plural(r.hits.length - QUOTES_SHOWN, 'more quote')}`}</button>}
      <p className="xsmall muted gates-foot">
        {r.state !== 'dismissed' && <span data-testid="gates-request-by">{requestByText(r)}</span>}
        {decidedText(r) && <span>{decidedText(r)}{r.reason ? `: "${r.reason}"` : ''}</span>}
        {r.kind === 'story' && r.requirements.length > 0 && (
          <span>From {r.requirements.map((id, i) => <span key={id}>{i > 0 && ', '}<button type="button" className="gates-link" onClick={() => trace(id, 'requirement')}><span className="id">{id}</span></button></span>)}</span>
        )}
        {r.requirements[0] && <Link to={`/p/${projectKey}/traceability?item=${r.requirements[0]}`} aria-label={`Full trace row of ${r.requirements[0]}`}>Full trace row</Link>}
      </p>
    </li>
  );
}

function Actions({ r, name, busy, onDismiss, flag }: { r: GateRow; name: string; busy: boolean; onDismiss: () => void; flag: (r: GateRow, a: GateAction, done: string) => void }) {
  const what = `${name.toLowerCase()} for ${r.itemId}`;
  const undo = r.origin === 'person' ? `${name} taken off ${r.itemId}.` : `${name} for ${r.itemId} is a suggestion again.`;
  return (
    <span className="gates-actions">
      {r.state === 'suggested' && <Button size="sm" icon="check" disabled={busy} aria-label={`Confirm the ${what}`} onClick={() => flag(r, 'confirm', `${name} confirmed for ${r.itemId}.`)}>Confirm</Button>}
      {r.state !== 'dismissed' && !(r.state === 'confirmed' && r.origin === 'person') && <Button size="sm" variant="ghost" disabled={busy} aria-label={`Dismiss the ${what}`} onClick={onDismiss}>Dismiss</Button>}
      {r.state !== 'suggested' && <Button size="sm" variant="ghost" disabled={busy} aria-label={`${r.origin === 'person' ? 'Remove' : 'Reopen'} the ${what}`} onClick={() => flag(r, 'reopen', undo)}>{r.origin === 'person' ? 'Remove' : 'Reopen'}</Button>}
    </span>
  );
}

// ---------- lead times ----------
function LeadTimes({ types, edit, busy, save }: { types: GateType[]; edit: boolean; busy: boolean; save: (t: GateType, body: { leadDays?: number; enabled?: boolean }, done: string) => Promise<boolean> }) {
  return (
    <div className="gates-leads-body">
      <p className="small muted">How many working days before a sprint starts the request must be with the review team. Saving a number, even the same one, says it is right.{edit ? '' : ' Only an author or admin can change these.'}</p>
      <div className="table-wrap">
        <table className="table" aria-label="Lead time of each review">
          <thead><tr><th scope="col">Review</th><th scope="col">Lead time in working days</th><th scope="col">Status</th><th scope="col">Used on this project</th></tr></thead>
          <tbody>{types.map((t) => <LeadRow key={t.id} t={t} edit={edit} busy={busy} save={save} />)}</tbody>
        </table>
      </div>
    </div>
  );
}

function LeadRow({ t, edit, busy, save }: { t: GateType; edit: boolean; busy: boolean; save: Parameters<typeof LeadTimes>[0]['save'] }) {
  const [text, setText] = useState(String(t.leadDays));
  const id = useId();
  useEffect(() => setText(String(t.leadDays)), [t.leadDays]);
  const { days, problem } = parseLead(text);
  const same = t.leadConfirmed && days === t.leadDays;
  const submit = () => { if (days !== undefined && !same) void save(t, { leadDays: days }, `${t.name}: lead time saved as ${plural(days, 'working day')}.`); };
  return (
    <tr data-lead={t.id} className={t.enabled ? undefined : 'off'}>
      <th scope="row">{t.name}</th>
      <td>{edit ? (
        <form className="gates-lead-form" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <input className="input" type="number" inputMode="numeric" min={0} max={MAX_LEAD_DAYS} step={1} value={text} onChange={(e) => setText(e.target.value)}
            aria-label={`${t.name}: lead time in working days`} aria-invalid={!!problem} aria-describedby={problem ? id : undefined} />
          <Button size="sm" type="submit" disabled={busy || !!problem || same} aria-label={`Save the lead time of the ${t.name.toLowerCase()}`}>Save</Button>
          {problem && <span id={id} role="alert" className="xsmall gates-problem">{problem}</span>}
        </form>
      ) : leadText(t)}</td>
      <td><span className={`small${t.leadConfirmed ? '' : ' gates-placeholder'}`} data-testid="gates-lead-status">{leadSetText(t)}</span></td>
      <td>{edit ? (
        <label className="small gates-used"><input type="checkbox" checked={t.enabled} disabled={busy} aria-label={`Use the ${t.name.toLowerCase()} on this project`}
          onChange={(e) => void save(t, { enabled: e.target.checked }, `${t.name} switched ${e.target.checked ? 'on' : 'off. Its decisions are kept'}.`)} /> {t.enabled ? 'Yes' : 'No'}</label>
      ) : t.enabled ? 'Yes' : 'No'}</td>
    </tr>
  );
}

// ---------- dialogs ----------
function ReasonDialog({ title, description, label, button, busy, onClose, onSave }: { title: string; description: string; label: string; button: string; busy: boolean; onClose: () => void; onSave: (reason: string) => void }) {
  const [reason, setReason] = useState('');
  const id = useId();
  return (
    <Dialog open onClose={onClose} title={title} description={description}
      footer={<><Button onClick={onClose}>Cancel</Button><span className="spacer" /><Button variant="primary" disabled={busy} disabledReason={reason.trim() ? undefined : 'Give a short reason first.'} onClick={() => onSave(reason.trim())}>{button}</Button></>}>
      <Field label={label} htmlFor={id} hint="A short reason. It is shown beside the decision."><textarea id={id} className="textarea" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </Dialog>
  );
}

function AddDialog({ data, busy, onClose, onSave }: { data: GatesReport; busy: boolean; onClose: () => void; onSave: (itemId: string, typeId: GateTypeId, reason: string) => void }) {
  const used = data.types.filter((t) => t.enabled);
  const [typeId, setTypeId] = useState<GateTypeId | undefined>(used[0]?.id);
  const [text, setText] = useState('');
  const [reason, setReason] = useState('');
  const id = useId();
  const item = findItem(data, text);
  const there = item && data.rows.find((r) => r.typeId === typeId && r.itemId === item.id);
  const problem = !typeId ? 'Every review is switched off.' : !item ? 'Pick a story or requirement from the list.' : there ? `${item.id} already has this review on the page (${STATE_WORDS[there.state].toLowerCase()}).` : !reason.trim() ? 'Say why this review is needed.' : undefined;
  return (
    <Dialog open onClose={onClose} title="Add a review" description="For a review the words did not suggest. It counts as confirmed."
      footer={<><Button onClick={onClose}>Cancel</Button><span className="spacer" /><Button variant="primary" disabled={busy} disabledReason={problem} onClick={() => onSave(item!.id, typeId!, reason.trim())}>Add</Button></>}>
      <div className="stack">
        <Field label="Review" htmlFor={`${id}-t`}><select id={`${id}-t`} className="select" value={typeId} onChange={(e) => setTypeId(e.target.value as GateTypeId)}>{used.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
        <Field label="Story, or a requirement with no story" htmlFor={`${id}-i`} hint={item ? item.title : 'Type an id or part of a title and pick from the list.'} error={there ? problem : undefined}>
          <input id={`${id}-i`} className="input" list={`${id}-l`} value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" />
          <datalist id={`${id}-l`}>{data.items.map((x) => <option key={x.id} value={`${x.id} ${x.title}`} />)}</datalist>
        </Field>
        <Field label="Why is it needed?" htmlFor={`${id}-r`}><textarea id={`${id}-r`} className="textarea" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Dialog>
  );
}
