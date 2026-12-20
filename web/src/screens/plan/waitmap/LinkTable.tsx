// The list of Plan > Who waits on whom: every fact of the map as one table row per link, with filters, sorting and
// pages, so nothing on this screen needs the drawing. The rows come with the map; turning a page fetches nothing.
import { useId, useMemo, useState } from 'react';
import type { LinkBasis, MapItem, MapLink, WaitMap } from '@shared/waitmap.ts';
import { Button } from '../../../components/primitives.tsx';
import { Table, type Column } from '../../../components/Table.tsx';
import {
  BASIS, decidedText, filterLinks, isFiltered, itemMeta, kindWord, NO_FILTERS, pageOf, plural, ruleWord, sortLinks, STATE_WORD,
  type Filters, type Lens, type MapIndex, type SortBy,
} from './waitmap-logic.ts';
import { AlsoLines, BasisMark, Evidence, ItemName, LinkButtons, Moved, PlannedMark, StateMark, type Act } from './parts.tsx';

function End({ i, id }: { i?: MapItem; id: string }) {
  return (
    <div className="wm-end">
      <ItemName i={i} id={id} />
      {i && <span className="xsmall muted">{[...(i.kind === 'story' || i.kind === 'party' ? [] : [kindWord(i)]), ...itemMeta(i)].join(' · ')}</span>}
      <Moved i={i} />
    </div>
  );
}

export function LinkTable({ map, ix, lens, act, filters: f, setFilters }: { map: WaitMap; ix: MapIndex; lens: Lens; act: Act; filters: Filters; setFilters: (f: Filters) => void }) {
  const id = useId();
  const [by, setBy] = useState<SortBy>('sprint');
  const [page, setPage] = useState(0);
  const found = useMemo(() => sortLinks(filterLinks(map, ix, lens, f), ix, by), [map, ix, lens, f, by]);
  const p = pageOf(found, page);
  const set = (patch: Partial<Filters>) => { setFilters({ ...f, ...patch }); setPage(0); };
  const filtered = isFiltered(f);
  const columns: Column<MapLink>[] = [
    { key: 'waiting', header: 'Waits', width: '22%', render: (l) => <div data-link={l.id}><End i={ix.item.get(l.waiting)} id={l.waiting} /></div> },
    { key: 'on', header: 'Waits on', width: '21%', render: (l) => <End i={ix.item.get(l.on)} id={l.on} /> },
    {
      key: 'why', header: 'Where it comes from', render: (l) => (
        <div className="wm-end">
          <span className="wm-line-marks"><BasisMark l={l} />{l.rule !== 'person' && <span className="xsmall muted">{ruleWord(l.rule)}</span>}</span>
          <Evidence list={l.evidence} reason={l.reason} />
          {l.recheck && <span className="xsmall wm-note">{l.recheck}</span>}
        </div>
      ),
    },
    {
      key: 'state', header: 'State', width: '25%', render: (l) => (
        <div className="wm-end">
          <StateMark state={l.state} />
          <PlannedMark l={l} />
          {l.decided && <span className="xsmall muted">{decidedText(l)}{l.state === 'dismissed' && l.reason ? `: "${l.reason}"` : ''}</span>}
          <AlsoLines l={l} act={act} />
          <LinkButtons l={l} ix={ix} act={act} />
        </div>
      ),
    },
  ];
  return (
    <div className="stack wm-list" data-testid="wait-list">
      <div className="wm-filters" role="group" aria-label="Filter the list">
        <span><label htmlFor={`${id}-q`}>Find</label><input id={`${id}-q`} className="input sm" placeholder="Id, title or source words" value={f.text} onChange={(e) => set({ text: e.target.value })} /></span>
        <span><label htmlFor={`${id}-g`}>Group</label>
          <select id={`${id}-g`} className="select sm" value={f.group} onChange={(e) => set({ group: e.target.value })}>
            <option value="all">All groups</option>{map.groups.filter((g) => g.lens === lens).map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}
          </select></span>
        <span><label htmlFor={`${id}-b`}>Where it comes from</label>
          <select id={`${id}-b`} className="select sm" value={f.basis} onChange={(e) => set({ basis: e.target.value as Filters['basis'] })}>
            <option value="all">Any</option>{(Object.keys(BASIS) as LinkBasis[]).map((b) => <option key={b} value={b}>{BASIS[b].word}</option>)}
          </select></span>
        <span><label htmlFor={`${id}-s`}>State</label>
          <select id={`${id}-s`} className="select sm" value={f.state} onChange={(e) => set({ state: e.target.value as Filters['state'] })}>
            <option value="all">Any</option>{(Object.keys(STATE_WORD) as MapLink['state'][]).map((s) => <option key={s} value={s}>{STATE_WORD[s]}</option>)}
          </select></span>
        <span><label htmlFor={`${id}-o`}>Order by</label>
          <select id={`${id}-o`} className="select sm" value={by} onChange={(e) => { setBy(e.target.value as SortBy); setPage(0); }}>
            <option value="sprint">Sprint of the waiting item</option><option value="waiting">Waiting item</option><option value="on">What it waits on</option>
          </select></span>
        {map.baseline && <label className="wm-check small"><input type="checkbox" checked={f.movedOnly} onChange={(e) => set({ movedOnly: e.target.checked })} /> Only what moved since the baseline</label>}
        {filtered && <Button size="sm" variant="ghost" onClick={() => { setFilters(NO_FILTERS); setPage(0); }}>Clear filters</Button>}
      </div>
      <p className="small muted" role="status" data-testid="wait-list-count" data-found={found.length}>
        {filtered ? `${found.length} of ${plural(map.links.length, 'link')} match. ` : `${plural(map.links.length, 'link')}: ${map.totals.counted} counted, ${map.totals.suggested} suggested, ${map.totals.dismissed} dismissed. `}
        {found.length > 0 && `Showing ${p.from} to ${p.to}.`}
      </p>
      <Table rows={p.rows} columns={columns} rowKey={(l) => l.id} label="What waits on what, one row per link" rowClass={(l) => `wm-row ${l.state}`}
        empty={filtered ? 'No link matches these filters.' : 'Nothing waits on anything yet.'} />
      {p.pages > 1 && (
        <nav className="row wm-pages" aria-label="Pages of the list">
          <Button size="sm" icon="chevronLeft" disabled={p.page === 0} onClick={() => setPage(p.page - 1)}>Previous</Button>
          <span className="small">Page {p.page + 1} of {p.pages}</span>
          <Button size="sm" disabled={p.page === p.pages - 1} onClick={() => setPage(p.page + 1)}>Next</Button>
        </nav>
      )}
    </div>
  );
}
