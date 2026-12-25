// Register > Rows (design 3.7): the capability tree on the left and the rows on the right, paged by the server (100 a
// page, never every row at once). Filters by capability, Solution, free text and the row filters; totals per Solution
// that also filter; selection with tick boxes and Space and a bulk bar that sets Solution; the panel of rows under a
// descoped capability with its two decisions; and a detail panel with the text exactly as stored. A deep link
// #/p/KEY/register/rows/R-0001 opens that row. Cell text is untrusted and shown as text only.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  FIELD_LABELS, effectiveCapability, trimDescription, type RegisterCapabilityCount, type RegisterRow, type RowsPage, type SolutionFilter,
} from '../../../../shared/reqregister.ts';
import { ApiError, MOCK, messageOf } from '../../api/client.ts';
import { Drawer } from '../../components/Dialog.tsx';
import { Button, Callout } from '../../components/primitives.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import { can, useRole, whyNot } from '../../store/session.ts';
import CapabilityTree from './CapabilityTree.tsx';
import { refreshRegisterMode } from './register-mode.ts';
import { rowsApi } from './rows-api.ts';
import {
  BULK_SOLUTIONS, EMPTY_QUERY, PAGE_SIZE, ROW_FILTER_LIST, SOLUTION_FILTER_LABEL, SOLUTION_FILTER_LIST, ancestorsToExpand, buildTree,
  capabilityStatus, cellFlagSentences, decisionWords, filterKey, hasFilters, initialExpanded, isRowFilter, isSolutionFilter, moveTargets,
  pageLabel, pageMoves, pageTick, plural, rowFlagWords, rowHref, rowIdFromRoute, selectionWords, setPage, sheetRowLabel, solutionSetWords,
  solutionView, toggleId, withFilter, type RowContext, type RowQuery,
} from './rows-logic.ts';
import '../../styles/register-rows.css';

// The screen is mounted again on every change of address (the shell keys it by path), so what a person chose here is
// kept per project for the session: filters, page, selection, open tree nodes and the row to return focus to.
interface Kept { query: RowQuery; selected: Set<string>; expanded: Set<string> | null; selKey: string; returnTo: string | null }
const kept = new Map<string, Kept>();
function keptFor(key: string): Kept {
  let k = kept.get(key);
  if (!k) { k = { query: EMPTY_QUERY, selected: new Set(), expanded: null, selKey: filterKey(EMPTY_QUERY), returnTo: null }; kept.set(key, k); }
  return k;
}

export default function RowsTab({ projectKey }: { projectKey: string }) {
  const { item } = useParams();
  const nav = useNavigate();
  const role = useRole();
  const editReason = can.edit(role) ? undefined : whyNot.edit(role);
  const store = keptFor(projectKey);

  const [query, setQueryState] = useState<RowQuery>(store.query);
  const [selected, setSelectedState] = useState<Set<string>>(store.selected);
  const [expanded, setExpandedState] = useState<Set<string> | null>(store.expanded);
  const [page, setPage_] = useState<RowsPage | null>(null);
  const [caps, setCaps] = useState<RegisterCapabilityCount[] | null>(null);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [announce, setAnnounce] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'amber' | 'green' | 'red'; text: string } | null>(null);
  const [descopedRev, setDescopedRev] = useState(0);
  const deepId = rowIdFromRoute(item);
  const [detailId, setDetailId] = useState<string | null>(deepId);
  const [activeRow, setActiveRow] = useState<string | null>(store.returnTo);
  const tableRef = useRef<HTMLTableSectionElement>(null);
  const [searchText, setSearchText] = useState(store.query.q);

  // the newest filters, for timers and answers that arrive after a later change
  const queryRef = useRef(query);
  const ask = useRef(0);
  const setQuery = (q: RowQuery) => {
    store.query = q; queryRef.current = q; setQueryState(q);
    const k = filterKey(q);
    if (k !== store.selKey) { store.selKey = k; store.selected = new Set(); setSelectedState(new Set()); }
  };
  const setSelected = (s: Set<string>) => { store.selected = s; setSelectedState(s); };
  const setExpanded = (s: Set<string>) => { store.expanded = s; setExpandedState(s); };

  useEffect(() => { if (deepId) setDetailId(deepId); }, [deepId]);

  // only the answer to the newest question is shown, so a slow page never replaces a newer one under the person
  const load = useCallback(async (q: RowQuery) => {
    const n = ++ask.current;
    setError(undefined);
    try {
      const [pg, cp] = await Promise.all([rowsApi.rows(projectKey, q), rowsApi.capabilities(projectKey)]);
      if (n !== ask.current) return null;
      setPage_(pg); setCaps(cp.capabilities);
      return pg;
    } catch (e) { if (n === ask.current) setError(messageOf(e)); return null; } finally { if (n === ask.current) setLoading(false); }
  }, [projectKey]);

  useEffect(() => { void load(query); }, [load, query]);

  // the tree opens its level 1 nodes the first time, and the path to a chosen capability
  const roots = useMemo(() => buildTree(caps ?? []), [caps]);
  useEffect(() => {
    if (!caps || expanded) return;
    const start = initialExpanded(roots);
    if (query.capability) for (const n of ancestorsToExpand(roots, query.capability)) start.add(n);
    setExpanded(start);
  }, [caps]); // eslint-disable-line react-hooks/exhaustive-deps

  // search waits for a pause in typing
  useEffect(() => {
    if (searchText === queryRef.current.q) return;
    const t = setTimeout(() => setQuery(withFilter(queryRef.current, { q: searchText })), 300);
    return () => clearTimeout(t);
  }, [searchText]); // eslint-disable-line react-hooks/exhaustive-deps

  // after coming back from a deep link, focus the row that was opened
  useEffect(() => {
    if (!page || !store.returnTo || detailId) return;
    const id = store.returnTo; store.returnTo = null;
    requestAnimationFrame(() => tableRef.current?.querySelector<HTMLElement>(`tr[data-row="${CSS.escape(id)}"]`)?.focus());
  }, [page, detailId]); // eslint-disable-line react-hooks/exhaustive-deps

  const capMap = useMemo(() => new Map((caps ?? []).map((c) => [c.number, c])), [caps]);
  const ctx: RowContext = useMemo(() => ({
    descopedWith: (n) => {
      if (!n) return undefined;
      const parts = n.split('.');
      for (let i = 1; i <= parts.length; i++) { const c = capMap.get(parts.slice(0, i).join('.')); if (c?.struck) return c.number; }
      return undefined;
    },
    onMap: (n) => !!n && capMap.has(n),
  }), [capMap]);

  const say = (text: string) => { setAnnounce(''); requestAnimationFrame(() => setAnnounce(text)); };

  const afterWrite = async (message: string) => {
    const pg = await load(queryRef.current);
    setDescopedRev((n) => n + 1);
    void refreshRegisterMode(projectKey);
    setNotice({ tone: 'green', text: message });
    say(message);
    return pg;
  };
  const onWriteError = async (e: unknown) => {
    if (e instanceof ApiError && e.code === 'conflict') {
      await load(queryRef.current);
      setDescopedRev((n) => n + 1);
      const text = `${e.message} Your selection is kept, so you can press the same button again.`;
      setNotice({ tone: 'amber', text }); say(text);
      return;
    }
    const text = `Nothing was changed. ${messageOf(e)}`;
    setNotice({ tone: 'red', text }); say(text);
  };

  const bulkSolution = async (value: string, label: string) => {
    if (!page || !selected.size || busy) return;
    setBusy(true);
    try {
      const out = await rowsApi.setSolution(projectKey, [...selected], value, page.rev);
      setSelected(new Set());
      await afterWrite(`Solution set to ${label} on ${plural(out.count, 'row')}.`);
    } catch (e) { await onWriteError(e); } finally { setBusy(false); }
  };

  const closeDetail = () => {
    const id = detailId;
    setDetailId(null);
    if (deepId) { store.returnTo = id; nav(`/p/${encodeURIComponent(projectKey)}/register/rows`); }
  };

  if (loading && !page) return <div data-testid="register-rows"><Loading lines={8} label="Reading the rows" /></div>;
  if (error && !page) {
    return <div data-testid="register-rows"><ErrorState title="The rows could not be loaded" message={error} onRetry={() => void load(query)} /></div>;
  }
  if (!page || !caps) return <div data-testid="register-rows" />;

  if (page.totals.all === 0) {
    return (
      <div data-testid="register-rows">
        <Empty icon="file" title="No rows yet" why="The register has no rows. Import the workbook on Set up: each row under the header row becomes one requirement, kept word for word." />
        <RowDetailDrawer projectKey={projectKey} id={detailId} onClose={closeDetail} capMap={capMap} editReason={editReason} onDone={afterWrite} onError={onWriteError} />
      </div>
    );
  }

  const pageIds = page.rows.map((r) => r.id);
  const tick = pageTick(selected, pageIds);
  const moves = pageMoves(page.offset, page.total);
  const goPage = (offset: number) => { setQuery({ ...query, offset }); say(`Page ${Math.floor(offset / PAGE_SIZE) + 1}.`); };
  const capTitle = (n: string | null) => (n ? capMap.get(n)?.title : undefined);

  const rowKey = (e: KeyboardEvent<HTMLTableRowElement>, r: RegisterRow, i: number) => {
    const to = (j: number) => {
      const id = page.rows[j]?.id;
      if (!id) return;
      setActiveRow(id);
      tableRef.current?.querySelector<HTMLElement>(`tr[data-row="${CSS.escape(id)}"]`)?.focus();
    };
    if (e.key === 'ArrowDown') { e.preventDefault(); to(i + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); to(i - 1); }
    else if (e.key === 'Home') { e.preventDefault(); to(0); }
    else if (e.key === 'End') { e.preventDefault(); to(page.rows.length - 1); }
    else if (e.key === ' ') {
      e.preventDefault();
      // selecting is only for the bulk Solution change, which this role cannot make
      if (editReason) { say(`Rows cannot be selected: ${editReason}`); return; }
      const next = toggleId(selected, r.id);
      setSelected(next);
      say(`${r.id} ${next.has(r.id) ? 'selected' : 'not selected'}. ${selectionWords(next, pageIds)}`);
    } else if (e.key === 'Enter') { e.preventDefault(); setDetailId(r.id); }
  };
  const tabRow = activeRow && pageIds.includes(activeRow) ? activeRow : pageIds[0];

  return (
    <div className="rr" data-testid="register-rows">
      <p className="rr-intro">
        Every row of the register, word for word. Pick a capability on the left to see its rows, filter by Solution or words,
        open a row to read it whole, or tick rows to set their Solution together.
      </p>
      <span className="sr-only" aria-live="polite" role="status" data-testid="rows-announce">{announce}</span>
      {notice && (
        <div data-testid="rows-notice" className="rr-notice">
          <Callout tone={notice.tone} icon={notice.tone === 'green' ? 'check' : 'alert'}>
            <span>{notice.text}</span>
            <Button size="sm" variant="ghost" onClick={() => setNotice(null)}>Hide</Button>
          </Callout>
        </div>
      )}

      <div className="rr-layout">
        <aside className="rr-side card" aria-label="Capability map">
          <h3 className="rr-side-head">Capabilities</h3>
          <CapabilityTree caps={caps} selected={query.capability} onSelect={(n) => { setQuery(withFilter(query, { capability: n })); say(n ? `Showing rows of capability ${n} and under it.` : 'Showing rows of every capability.'); }}
            expanded={expanded ?? new Set()} onExpanded={setExpanded} totalRows={page.totals.all} />
        </aside>

        <section className="rr-main" aria-label="Rows">
          <SolutionLegend totals={page.totals.bySolution} active={query.solution}
            onPick={(s) => { setQuery(withFilter(query, { solution: query.solution === s ? null : s })); say(query.solution === s ? 'Solution filter cleared.' : `Showing rows with Solution ${SOLUTION_FILTER_LABEL[s]}.`); }} />

          <DescopedPanel projectKey={projectKey} caps={caps} editReason={editReason} reloadKey={`${page.rev}-${descopedRev}`}
            onDone={afterWrite} onError={onWriteError} onOpen={(id) => setDetailId(id)} />

          <div className="rr-filters" role="search" aria-label="Filter the rows">
            <label className="rr-filter">
              <span>Words</span>
              <input className="input sm" type="search" value={searchText} placeholder="Row id or words in the requirement, source or notes"
                onChange={(e) => setSearchText(e.target.value)} data-testid="rows-search" />
            </label>
            <label className="rr-filter">
              <span>Solution</span>
              <select className="select sm" value={query.solution ?? ''} data-testid="rows-solution-filter"
                onChange={(e) => setQuery(withFilter(query, { solution: isSolutionFilter(e.target.value) ? e.target.value : null }))}>
                <option value="">Any Solution</option>
                {SOLUTION_FILTER_LIST.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </label>
            <label className="rr-filter">
              <span>Rows</span>
              <select className="select sm" value={query.filter ?? ''} data-testid="rows-row-filter"
                onChange={(e) => setQuery(withFilter(query, { filter: isRowFilter(e.target.value) ? e.target.value : null }))}>
                <option value="">Every row</option>
                {ROW_FILTER_LIST.map((o) => <option key={o.value} value={o.value}>{o.label} ({page.totals.byFilter[o.value].toLocaleString('en-GB')})</option>)}
              </select>
            </label>
            {query.capability && (
              <span className="rr-chip" data-testid="rows-capability-chip">
                Capability {query.capability}{capTitle(query.capability) ? ` ${capTitle(query.capability)}` : ''} and under it
                <Button size="sm" variant="ghost" iconOnly icon="close" aria-label={`Stop filtering by capability ${query.capability}`} onClick={() => setQuery(withFilter(query, { capability: null }))} />
              </span>
            )}
            {hasFilters(query) && <Button size="sm" variant="ghost" onClick={() => { setSearchText(''); setQuery(EMPTY_QUERY); say('Every filter cleared.'); }}>Clear filters</Button>}
          </div>

          <div className="rr-bulk" role="region" aria-label="Selected rows" data-testid="rows-bulk">
            {editReason
              ? <span className="rr-bulk-count muted" id="rr-select-why" data-testid="rows-select-why">Selecting rows is for setting the Solution of many at once. {editReason}</span>
              : <span className="rr-bulk-count" aria-live="polite">{selectionWords(selected, pageIds)}</span>}
            {selected.size > 0 && (
              <>
                <span className="rr-bulk-label" id="rr-bulk-label">Set Solution to</span>
                <span className="rr-bulk-btns" role="group" aria-labelledby="rr-bulk-label">
                  {BULK_SOLUTIONS.map((b) => (
                    <Button key={b.label} size="sm" disabled={busy} disabledReason={editReason} data-testid={`bulk-${b.label.toLowerCase().replace(/\s+/g, '-')}`}
                      onClick={() => void bulkSolution(b.value, b.label)}>{b.label}</Button>
                  ))}
                </span>
                <Button size="sm" variant="ghost" onClick={() => { setSelected(new Set()); say('Selection cleared.'); }}>Clear selection</Button>
              </>
            )}
          </div>

          <div className="rr-pager" data-testid="rows-pager">
            <span aria-live="polite">{pageLabel(page.offset, page.rows.length, page.total)}{hasFilters(query) ? `, filtered from ${page.totals.all.toLocaleString('en-GB')}` : ''}</span>
            <span className="rr-pager-btns">
              <Button size="sm" icon="chevronLeft" disabled={moves.prev === null} onClick={() => moves.prev !== null && goPage(moves.prev)}>Previous page</Button>
              <span className="muted small">Page {moves.page} of {moves.pages}</span>
              <Button size="sm" disabled={moves.next === null} onClick={() => moves.next !== null && goPage(moves.next)}>Next page</Button>
            </span>
          </div>

          {page.rows.length === 0 ? (
            <Empty icon="search" title="No rows match" why="No row matches these filters. Clear a filter or pick another capability." action={<Button onClick={() => { setSearchText(''); setQuery(EMPTY_QUERY); }}>Clear filters</Button>} />
          ) : (
            <div className="table-wrap rr-table-wrap">
              <table className="table rr-table" aria-label={editReason ? 'Register rows. Arrow keys move between rows, Enter opens a row.' : 'Register rows. Arrow keys move between rows, Space selects, Enter opens a row.'} aria-describedby="rr-table-help">
                <thead>
                  <tr>
                    <th className="tight">
                      <input type="checkbox" aria-label="Select all rows on this page" checked={tick === 'all'} data-testid="rows-select-page"
                        disabled={!!editReason} title={editReason} aria-describedby={editReason ? 'rr-select-why' : undefined}
                        ref={(el) => { if (el) el.indeterminate = tick === 'some'; }}
                        onChange={(e) => { const next = setPage(selected, pageIds, e.target.checked); setSelected(next); say(selectionWords(next, pageIds)); }} />
                    </th>
                    <th className="tight">Id, sheet and row</th>
                    <th>Capability</th>
                    <th className="rr-col-req">Requirement</th>
                    <th className="tight">Solution</th>
                    <th className="rr-wide-only">Feature</th>
                    <th className="rr-wide-only">Flags</th>
                  </tr>
                </thead>
                <tbody ref={tableRef}>
                  {page.rows.map((r, i) => {
                    const sv = solutionView(r.solutionText);
                    const cap = effectiveCapability(r);
                    const flags = rowFlagWords(r, ctx);
                    const sel = selected.has(r.id);
                    return (
                      <tr key={r.id} data-row={r.id} tabIndex={r.id === tabRow ? 0 : -1} className={sel ? 'rr-sel' : undefined} aria-selected={sel}
                        onFocus={() => setActiveRow(r.id)} onKeyDown={(e) => rowKey(e, r, i)}
                        onClick={(e) => { if ((e.target as HTMLElement).closest('input,button,a')) return; setActiveRow(r.id); setDetailId(r.id); }}>
                        <td className="tight">
                          <input type="checkbox" tabIndex={-1} checked={sel} aria-label={`Select ${r.id}`} disabled={!!editReason} title={editReason}
                            onChange={() => { const next = toggleId(selected, r.id); setSelected(next); say(selectionWords(next, pageIds)); }} />
                        </td>
                        <td className="tight rr-idcell"><button type="button" className="rr-id" tabIndex={-1} onClick={() => setDetailId(r.id)} aria-label={`Open ${r.id}`}>{r.id}</button>
                          <span className="rr-where">{sheetRowLabel(r)}</span></td>
                        <td className="rr-cap">
                          {cap ? <><span className="rr-mono">{cap}</span> <span>{capTitle(cap) ?? 'not on the map'}</span></> : <span className="muted">None</span>}
                          {r.capabilityOverride && <span className="muted small"> (moved from {r.capabilityNo ?? 'none'})</span>}
                        </td>
                        <td className="rr-col-req"><div className="rr-req-clip">{r.requirement || <span className="muted">Blank in the sheet</span>}</div>
                          <div className="rr-inline-extra small">
                            {(r.featureId || r.featureRaw) && <span className="muted">Feature: {r.featureId ?? `sheet says ${r.featureRaw}`}</span>}
                            {flags.map((f) => <span key={f} className={`tag ${/needs a decision|No capability|struck through|as a number/.test(f) ? 'amber' : ''}`}>{f}</span>)}
                          </div></td>
                        <td className="tight"><SolutionCell text={r.solutionText} /></td>
                        <td className="rr-feat rr-wide-only small">{r.featureId ? <span className="rr-mono">{r.featureId}</span> : r.featureRaw ? <span className="muted" title="Typed in the sheet's Feature column; no feature is confirmed yet">Sheet: {r.featureRaw}</span> : <span className="muted">None</span>}</td>
                        <td className="rr-flags rr-wide-only">{flags.length ? flags.map((f) => <span key={f} className={`tag ${/needs a decision|No capability|struck through|as a number/.test(f) ? 'amber' : ''}`}>{f}</span>) : <span className="muted small">None</span>}
                          {sv.state === 'unknown' && <span className="sr-only">Solution not one of the three</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <p id="rr-table-help" className="sr-only">Tab to the table, then use the arrow keys to move between rows. {editReason ? 'Enter opens a row.' : 'Space selects a row; Enter opens it.'}</p>
            </div>
          )}
          {page.rows.length > 0 && moves.pages > 1 && (
            <div className="rr-pager">
              <span className="muted small">{pageLabel(page.offset, page.rows.length, page.total)}</span>
              <span className="rr-pager-btns">
                <Button size="sm" disabled={moves.prev === null} onClick={() => moves.prev !== null && goPage(moves.prev)}>Previous page</Button>
                <Button size="sm" disabled={moves.next === null} onClick={() => moves.next !== null && goPage(moves.next)}>Next page</Button>
              </span>
            </div>
          )}
        </section>
      </div>

      <RowDetailDrawer projectKey={projectKey} id={detailId} onClose={closeDetail} capMap={capMap} editReason={editReason} onDone={afterWrite} onError={onWriteError} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------

function SolutionCell({ text }: { text: string }) {
  const sv = solutionView(text);
  if (sv.state === 'blank') return <span className="rr-sol blank">Blank</span>;
  return (
    <span className={`rr-sol ${sv.state}`} data-solution-state={sv.state}>
      <span className="rr-sol-text">{sv.text}</span>
      {sv.mark && <span className={`tag ${sv.state === 'unknown' ? 'amber' : ''} rr-sol-mark`}>{sv.state === 'unknown' ? '! ' : ''}{sv.mark}</span>}
    </span>
  );
}

function SolutionLegend({ totals, active, onPick }: { totals: Record<SolutionFilter, number>; active: SolutionFilter | null; onPick: (s: SolutionFilter) => void }) {
  return (
    <div className="rr-legend" data-testid="rows-legend">
      <span className="rr-legend-head" id="rr-legend-head">Solution across the whole register</span>
      <span className="rr-legend-btns" role="group" aria-labelledby="rr-legend-head">
        {SOLUTION_FILTER_LIST.map((o) => (
          <button key={o.value} type="button" className={`rr-legend-btn ${o.value} ${active === o.value ? 'on' : ''}`} aria-pressed={active === o.value}
            data-testid={`legend-${o.value}`} onClick={() => onPick(o.value)}
            title={`Show only rows with Solution ${o.label}. The counts are over every row, whatever the other filters.`}>
            <span className="rr-legend-swatch" aria-hidden="true" />{o.label} <b>{totals[o.value].toLocaleString('en-GB')}</b>
          </button>
        ))}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------

const DESCOPED_LIMIT = 500;
const DECIDE_STEP = 25;

function DescopedPanel({ projectKey, caps, editReason, reloadKey, onDone, onError, onOpen }: {
  projectKey: string; caps: RegisterCapabilityCount[]; editReason?: string; reloadKey: string;
  onDone: (message: string) => Promise<unknown>; onError: (e: unknown) => Promise<void>; onOpen: (id: string) => void;
}) {
  // two lists: the rows still to decide (filter "undecided"), and every row under a descoped capability for the decided
  // ones; asking for the undecided ones on their own keeps them listed however many rows were decided before them
  const [data, setData] = useState<RowsPage | null>(null);
  const [todo, setTodo] = useState<RegisterRow[]>([]);
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState<boolean | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [shown, setShown] = useState(DECIDE_STEP);

  useEffect(() => {
    let live = true;
    Promise.all([
      rowsApi.rowsUpTo(projectKey, { ...EMPTY_QUERY, filter: 'descoped' }, DESCOPED_LIMIT),
      rowsApi.rowsUpTo(projectKey, { ...EMPTY_QUERY, filter: 'undecided' }, DESCOPED_LIMIT),
    ])
      .then(([d, u]) => { if (live) { setData(d); setTodo(u.rows); setError(undefined); } })
      .catch((e) => { if (live) setError(messageOf(e)); });
    return () => { live = false; };
  }, [projectKey, reloadKey]);

  // open at first when something waits for a decision; after that only the person opens or closes it, so it does not
  // fold away under them when they decide the last row
  useEffect(() => {
    if (data && open === null) setOpen(data.totals.byFilter.undecided > 0);
  }, [data, open]);

  if (error) return <div className="rr-descoped card"><ErrorState compact title="The rows under a descoped capability could not be loaded" message={error} /></div>;
  if (!data) return null;
  if (!data.total) return null;
  const undecidedRows = todo;
  const decided = data.rows.filter((r) => r.excluded || r.capabilityOverride);
  const isOpen = open ?? data.totals.byFilter.undecided > 0;
  const targets = moveTargets(caps);
  // counts over every row (the list itself holds at most DESCOPED_LIMIT); long lists show DECIDE_STEP more at a time
  const nUndecided = data.totals.byFilter.undecided;
  const nDecided = Math.max(0, data.totals.byFilter.descoped - nUndecided);
  const listed = [...undecidedRows, ...decided];
  const visible = new Set(listed.slice(0, shown).map((r) => r.id));

  const run = async (id: string, body: Omit<Parameters<typeof rowsApi.decide>[1], 'rev'>, message: string) => {
    setBusyId(id);
    try { await rowsApi.decide(projectKey, { ...body, rev: data.rev }); await onDone(message); }
    catch (e) { await onError(e); } finally { setBusyId(null); }
  };

  return (
    <section className={`rr-descoped card ${nUndecided ? 'amber-edge' : ''}`} data-testid="rows-descoped" aria-labelledby="rr-descoped-head">
      <button type="button" className="rr-descoped-fold" aria-expanded={isOpen} aria-controls="rr-descoped-body" onClick={() => setOpen(!isOpen)}>
        <span className="rr-fold-icon" aria-hidden="true">{isOpen ? '\u25BE' : '\u25B8'}</span>
        <h3 id="rr-descoped-head">Rows under a descoped capability</h3>
        <span className={`pill ${nUndecided ? 'amber' : 'green'}`}><span className="dot" aria-hidden="true" />
          {nUndecided ? `${plural(nUndecided, 'row needs', 'rows need')} a decision` : 'Every row is decided'}</span>
        {nDecided > 0 && <span className="muted small">{plural(nDecided, 'row')} decided</span>}
      </button>
      {isOpen && (
        <div id="rr-descoped-body" className="rr-descoped-body">
          <p className="muted small">
            These rows sit under a capability that is struck through on the capability map. Decide each one: leave it out of
            Jira (it stays in the register and is never exported), or move it to a capability that is in scope. Until then
            the check counts it as an error.
          </p>
          {nUndecided > undecidedRows.length && <p className="muted small">The first {undecidedRows.length.toLocaleString('en-GB')} of the {nUndecided.toLocaleString('en-GB')} rows waiting are listed; decide these and the rest follow.</p>}
          {nDecided > decided.length && <p className="muted small">{decided.length.toLocaleString('en-GB')} of the {nDecided.toLocaleString('en-GB')} decided rows are listed here. Filter the table by "Under a descoped capability" to see them all.</p>}
          <ul className="rr-decide-list">
            {undecidedRows.filter((r) => visible.has(r.id)).map((r) => <DecideRow key={r.id} row={r} caps={caps} targets={targets} editReason={editReason} busy={busyId === r.id} onOpen={onOpen}
              onExclude={(reason) => run(r.id, { ids: [r.id], action: 'exclude', reason: reason || undefined }, `${r.id} is left out of Jira.`)}
              onMove={(to) => run(r.id, { ids: [r.id], action: 'move', capability: to }, `${r.id} moved to capability ${to}.`)} />)}
            {decided.filter((r) => visible.has(r.id)).map((r) => (
              <li key={r.id} className="rr-decide decided" data-decide-row={r.id}>
                <div className="rr-decide-head">
                  <button type="button" className="rr-id" onClick={() => onOpen(r.id)}>{r.id}</button>
                  <span className="muted small">under {r.capabilityNo} {caps.find((c) => c.number === r.capabilityNo)?.title ?? ''}</span>
                  <span className="pill green"><span className="dot" aria-hidden="true" />{decisionWords(r)}</span>
                  <span className="spacer" />
                  <Button size="sm" disabledReason={editReason} disabled={busyId === r.id} data-testid={`put-back-${r.id}`}
                    onClick={() => void run(r.id, { ids: [r.id], action: 'include' }, `${r.id} is put back: it needs a decision again.`)}>Put back</Button>
                </div>
                <div className="rr-decide-text">{r.requirement}</div>
              </li>
            ))}
          </ul>
          {listed.length > shown && (
            <Button size="sm" onClick={() => setShown(shown + DECIDE_STEP)}>
              Show {Math.min(DECIDE_STEP, listed.length - shown)} more of {(listed.length - shown).toLocaleString('en-GB')} not shown
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

function DecideRow({ row, caps, targets, editReason, busy, onOpen, onExclude, onMove }: {
  row: RegisterRow; caps: RegisterCapabilityCount[]; targets: ReturnType<typeof moveTargets>; editReason?: string; busy: boolean;
  onOpen: (id: string) => void; onExclude: (reason: string) => void; onMove: (to: string) => void;
}) {
  const [reason, setReason] = useState('');
  const [to, setTo] = useState('');
  const c = caps.find((x) => x.number === row.capabilityNo);
  const status = c ? capabilityStatus(c) : 'Descoped';
  return (
    <li className="rr-decide" data-decide-row={row.id}>
      <div className="rr-decide-head">
        <button type="button" className="rr-id" onClick={() => onOpen(row.id)} aria-label={`Open ${row.id}`}>{row.id}</button>
        <span className="small">under <span className="rr-mono">{row.capabilityNo}</span> <s>{c?.title ?? ''}</s></span>
        <span className="tag amber">{status}</span>
      </div>
      <div className="rr-decide-text">{row.requirement}</div>
      <div className="rr-decide-actions">
        <span className="rr-decide-group">
          <label className="rr-filter">
            <span>Reason (optional)</span>
            <input className="input sm" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} disabled={!!editReason}
              aria-label={`Reason for leaving ${row.id} out of Jira (optional)`} data-testid={`reason-${row.id}`} />
          </label>
          <Button size="sm" disabledReason={editReason} disabled={busy} data-testid={`exclude-${row.id}`} onClick={() => onExclude(reason.trim())}>Leave out of Jira</Button>
        </span>
        <span className="rr-decide-group">
          <label className="rr-filter">
            <span>Move to</span>
            <select className="select sm" value={to} onChange={(e) => setTo(e.target.value)} disabled={!!editReason}
              aria-label={`Capability to move ${row.id} to`} data-testid={`move-to-${row.id}`}>
              <option value="">Choose a capability in scope</option>
              {targets.map((t) => <option key={t.number} value={t.number}>{t.number} {t.title}</option>)}
            </select>
          </label>
          <Button size="sm" disabledReason={editReason ?? (to ? undefined : 'Choose a capability in scope first.')} disabled={busy} data-testid={`move-${row.id}`}
            onClick={() => to && onMove(to)}>Move to another capability</Button>
        </span>
      </div>
    </li>
  );
}

// ---------------------------------------------------------------------------------------------------------------------

function RowDetailDrawer({ projectKey, id, onClose, capMap, editReason, onDone, onError }: {
  projectKey: string; id: string | null; onClose: () => void; capMap: Map<string, RegisterCapabilityCount>;
  editReason?: string; onDone?: (message: string) => Promise<unknown>; onError?: (e: unknown) => Promise<void>;
}) {
  const [state, setState] = useState<{ id: string; detail?: Awaited<ReturnType<typeof rowsApi.row>>; error?: string; missing?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [again, setAgain] = useState(0);
  // a row left out of Jira can be put back from here, also when it is not under a descoped capability (a struck requirement)
  const putBack = async (rowId: string, rev: number) => {
    setBusy(true);
    try { await rowsApi.decide(projectKey, { ids: [rowId], action: 'include', rev }); setAgain((n) => n + 1); await onDone?.(`${rowId} is put back: the check counts it again.`); }
    catch (e) { await onError?.(e); } finally { setBusy(false); }
  };
  useEffect(() => {
    if (!id) { setState(null); return; }
    let live = true;
    setState({ id });
    rowsApi.row(projectKey, id)
      .then((d) => { if (live) setState({ id, detail: d }); })
      .catch((e) => { if (live) setState({ id, error: messageOf(e), missing: e instanceof ApiError && e.status === 404 }); });
    return () => { live = false; };
  }, [projectKey, id, again]);

  const d = state?.detail;
  const r = d?.row;
  return (
    <Drawer open={!!id} onClose={onClose} title={r ? `${r.id}, ${sheetRowLabel(r)}` : id ? `Row ${id}` : 'Row'}>
      <div className="rr-detail" data-testid="row-detail">
        {!state || (!d && !state.error) ? <Loading lines={5} label="Reading the row" /> : state.error ? (
          state.missing
            ? <Empty icon="file" title="This row is not in the register" why={`There is no row ${state.id} in this register. It may have gone when a newer copy of the workbook replaced the register.`} />
            : <ErrorState compact title="The row could not be loaded" message={state.error} />
        ) : r && d ? (
          <>
            <section aria-labelledby="rr-d-req">
              <h3 id="rr-d-req">Final Requirement, as stored</h3>
              <p className="muted small">This is the text that reaches Jira and the feature form, exactly as kept: spaces and line breaks included.</p>
              {r.requirement
                ? <div className="rr-verbatim" data-testid="row-requirement">{r.requirement}</div>
                : <p className="rr-verbatim empty">Blank in the sheet.</p>}
              {r.trimmed ? (
                <div className="rr-trim" data-testid="row-trimmed">
                  <p className="small"><b>Trimmed at import.</b> {trimDescription(r.trimmed)} Nothing else was changed.</p>
                  <p className="small muted">The cell as read from the sheet:</p>
                  <div className="rr-verbatim raw" data-testid="row-requirement-raw">{r.requirementRaw}</div>
                </div>
              ) : <p className="small muted">Nothing was trimmed: the stored text is the cell as read.</p>}
            </section>

            <section aria-labelledby="rr-d-cap">
              <h3 id="rr-d-cap">Capability</h3>
              {d.chain.length ? (
                <ol className="rr-chain">
                  {d.chain.map((c) => {
                    const st = capabilityStatus(c);
                    return <li key={c.number} className={c.descoped ? 'descoped' : undefined}><span className="rr-mono">{c.number}</span> <span className="rr-chain-title">{c.title}</span>{st && <span className={`tag ${c.descoped ? '' : 'amber'}`}>{st}</span>}</li>;
                  })}
                </ol>
              ) : <p className="small">{effectiveCapability(r) ? `${effectiveCapability(r)} is not on the capability map.` : 'No capability was found for this row.'}</p>}
              {r.capabilityOverride && <p className="small">Moved by a person from {r.capabilityNo ?? 'no capability'}{r.capabilityNo && capMap.get(r.capabilityNo) ? ` ${capMap.get(r.capabilityNo)!.title}` : ''}.</p>}
              {d.descopedWith && !r.capabilityOverride && !r.excluded && <p className="small rr-warn">Under a descoped capability (descoped with {d.descopedWith}). Decide it in the panel "Rows under a descoped capability".</p>}
              {decisionWords(r) && <p className="small">{decisionWords(r)}</p>}
              {r.excluded && onDone && (
                <Button size="sm" disabledReason={editReason} disabled={busy} data-testid="row-put-back" onClick={() => void putBack(r.id, d.rev)}>Put back into Jira</Button>
              )}
            </section>

            <section aria-labelledby="rr-d-sol">
              <h3 id="rr-d-sol">Solution and feature</h3>
              <dl className="rr-dl">
                <dt>Solution now</dt><dd><SolutionCell text={r.solutionText} /> <span className="muted small">{solutionSetWords(r)}</span></dd>
                <dt>Confirmed feature</dt><dd>{d.feature ? <><span className="rr-mono">{d.feature.id}</span> {d.feature.name}</> : <span className="muted">None</span>}</dd>
              </dl>
            </section>

            <section aria-labelledby="rr-d-cells">
              <h3 id="rr-d-cells">Every other cell</h3>
              <dl className="rr-dl">
                {([
                  ['capability', r.capabilityRaw], ['blueprint', r.blueprintRaw], ['source', r.source], ['solution', r.solutionRaw],
                  ['futureMap', r.futureMap], ['techItem', r.techItem], ['feature', r.featureRaw], ['newForNew', r.newForNew], ['notes', r.notes], ['jiraKey', r.jiraKey],
                ] as const).map(([f, v]) => (
                  <div key={f} className="rr-dl-row">
                    <dt>{FIELD_LABELS[f]}{f === 'solution' ? ' (as read)' : ''}</dt>
                    <dd>{v ? <span className="rr-cell">{v}</span> : <span className="muted">Blank</span>}</dd>
                  </div>
                ))}
              </dl>
            </section>

            <section aria-labelledby="rr-d-flags">
              <h3 id="rr-d-flags">What the reader noticed</h3>
              {cellFlagSentences(r).length
                ? <ul className="tight-list small">{cellFlagSentences(r).map((s) => <li key={s}>{s}</li>)}</ul>
                : <p className="small muted">Nothing: no formulas, merged cells, hidden row or removed characters.</p>}
            </section>

            <p className="small"><a href={rowHref(projectKey, r.id)}>Link to this row</a> <span className="muted">(other tabs open rows the same way)</span></p>
            {MOCK && <p className="muted small">Offline preview with an invented register.</p>}
          </>
        ) : null}
      </div>
    </Drawer>
  );
}
