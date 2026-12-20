// <Table>: sortable, sticky header, keyboard rows. Rows become TraceTargets when `rowTrace` is given.
// Keyboard: j / k or Arrow keys move between rows, Enter or T trace the row, e calls onEdit.
import { Fragment, useMemo, useState, type ReactNode, type KeyboardEvent } from 'react';
import { TraceTarget } from '../trace/TraceTarget.tsx';
import type { TraceSeed } from '../store/trace.ts';

export interface Column<T> {
  key: string;
  header: ReactNode;
  render: (row: T) => ReactNode;
  /** value used for sorting; omit to make the column unsortable */
  sort?: (row: T) => string | number;
  num?: boolean;
  tight?: boolean;
  width?: number | string;
  label?: string; // accessible name when header is not text
}
export interface TableProps<T> {
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T) => string;
  label: string;
  rowTrace?: (row: T) => TraceSeed & { id: string };
  rowClass?: (row: T) => string | undefined;
  groupBy?: (row: T) => { key: string; label: ReactNode };
  onEdit?: (row: T) => void;
  initialSort?: { key: string; dir: 'asc' | 'desc' };
  empty?: ReactNode;
  maxHeight?: number | string;
}

export function Table<T>({ rows, columns, rowKey, label, rowTrace, rowClass, groupBy, onEdit, initialSort, empty, maxHeight }: TableProps<T>) {
  const [sort, setSort] = useState(initialSort);
  const sorted = useMemo(() => {
    const col = sort && columns.find((c) => c.key === sort.key);
    if (!col?.sort) return rows;
    const f = col.sort; const d = sort!.dir === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => { const x = f(a), y = f(b); return (x < y ? -1 : x > y ? 1 : 0) * d; });
  }, [rows, sort, columns]);

  const groups = useMemo(() => {
    if (!groupBy) return [{ key: '', label: null as ReactNode, rows: sorted }];
    const m = new Map<string, { key: string; label: ReactNode; rows: T[] }>();
    for (const r of sorted) { const g = groupBy(r); if (!m.has(g.key)) m.set(g.key, { ...g, rows: [] }); m.get(g.key)!.rows.push(r); }
    return [...m.values()];
  }, [sorted, groupBy]);

  const onRowKey = (e: KeyboardEvent<HTMLTableRowElement>, row: T) => {
    if (e.target !== e.currentTarget) return;
    const tr = e.currentTarget;
    const rowsEls = () => Array.from(tr.closest('tbody')?.querySelectorAll<HTMLElement>('tr[data-row]') ?? []);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const list = rowsEls(); const i = list.indexOf(tr);
      list[Math.max(0, Math.min(list.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
    } else if ((e.key === 'e' || e.key === 'E') && onEdit && !e.ctrlKey && !e.altKey && !e.metaKey) { e.preventDefault(); onEdit(row); }
  };

  const toggle = (key: string) => setSort((s) => (s?.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }));

  return (
    <div className="table-wrap" style={maxHeight ? { maxHeight } : undefined}>
      <table className="table" aria-label={label}>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={[c.num && 'num', c.tight && 'tight'].filter(Boolean).join(' ')} style={c.width ? { width: c.width } : undefined}
                aria-sort={sort?.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                {c.sort ? (
                  <button type="button" onClick={() => toggle(c.key)} aria-label={`Sort by ${c.label ?? (typeof c.header === 'string' ? c.header : c.key)}`}>
                    {c.header}<span className="sort" aria-hidden="true">{sort?.key === c.key ? (sort.dir === 'asc' ? '▲' : '▼') : ''}</span>
                  </button>
                ) : c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={columns.length} className="muted" style={{ padding: 24 }}>{empty ?? 'Nothing to show.'}</td></tr>}
          {groups.map((g) => (
            <Fragment key={g.key}>
              {groupBy && <tr className="group-row"><td colSpan={columns.length}>{g.label}</td></tr>}
              {g.rows.map((row) => {
                const cells = columns.map((c) => <td key={c.key} className={[c.num && 'num', c.tight && 'tight'].filter(Boolean).join(' ')}>{c.render(row)}</td>);
                const k = rowKey(row);
                if (rowTrace) {
                  const t = rowTrace(row);
                  return (
                    <TraceTarget key={k} as="tr" id={t.id} kind={t.kind} title={t.title} assumption={t.assumption} className={rowClass?.(row)} data-row=""
                      onKeyDown={(e) => onRowKey(e as KeyboardEvent<HTMLTableRowElement>, row)}>
                      {cells}
                    </TraceTarget>
                  );
                }
                return <tr key={k} data-row="" data-nav="" tabIndex={0} className={rowClass?.(row)} onKeyDown={(e) => onRowKey(e, row)}>{cells}</tr>;
              })}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}
