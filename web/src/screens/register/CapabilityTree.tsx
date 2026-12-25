// The capability map as a tree (WAI-ARIA tree pattern): arrow keys move, Right opens, Left closes or goes to the parent,
// Enter or Space filters the rows to the node and everything under it. A descoped node is greyed, struck through and
// says "Descoped" (or "Descoped with 1.3") in words; a partly struck node says so. Titles come from the sheet and are
// shown as text only.
import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { RegisterCapabilityCount } from '../../../../shared/reqregister.ts';
import { Icon } from '../../components/Icon.tsx';
import { buildTree, capabilityStatus, plural, treeItemLabel, treeKey, visibleItems } from './rows-logic.ts';

export interface CapabilityTreeProps {
  caps: RegisterCapabilityCount[];
  selected: string | null;
  onSelect: (number: string | null) => void;
  expanded: ReadonlySet<string>;
  onExpanded: (next: Set<string>) => void;
  /** Live rows in the register, for the "All capabilities" line. */
  totalRows: number;
}

export default function CapabilityTree({ caps, selected, onSelect, expanded, onExpanded, totalRows }: CapabilityTreeProps) {
  const roots = useMemo(() => buildTree(caps), [caps]);
  const items = useMemo(() => visibleItems(roots, expanded), [roots, expanded]);
  const [focusNo, setFocusNo] = useState<string | null>(null);
  const host = useRef<HTMLUListElement>(null);
  // the one tree item in the tab order: the focused one, else the selected one if visible, else the first
  const tabStop = (focusNo && items.some((x) => x.node.cap.number === focusNo) && focusNo)
    || (selected && items.some((x) => x.node.cap.number === selected) && selected)
    || items[0]?.node.cap.number;

  const focus = (n: string) => {
    setFocusNo(n);
    requestAnimationFrame(() => host.current?.querySelector<HTMLElement>(`[data-cap="${CSS.escape(n)}"]`)?.focus());
  };
  const toggle = (n: string) => {
    const next = new Set(expanded);
    if (next.has(n)) next.delete(n); else next.add(n);
    onExpanded(next);
  };

  const onKey = (e: KeyboardEvent<HTMLLIElement>, n: string) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const m = treeKey(items, n, e.key, expanded);
    if (m.kind === 'none') return;
    e.preventDefault();
    e.stopPropagation();
    if (m.kind === 'focus') focus(m.number);
    else if (m.kind === 'expand' || m.kind === 'collapse') toggle(m.number);
    else if (m.kind === 'select') onSelect(selected === m.number ? null : m.number);
  };

  if (!caps.length) {
    return (
      <div className="rr-tree-empty">
        <p className="muted small">No capability map was read. The rows are still listed; choose a capability sheet on Set up to see the tree.</p>
      </div>
    );
  }

  return (
    <div className="rr-tree-wrap">
      <button type="button" className={`rr-tree-all ${selected === null ? 'on' : ''}`} aria-pressed={selected === null} onClick={() => onSelect(null)}>
        <span className="rr-tree-title">All capabilities</span>
        <span className="rr-tree-count">{totalRows.toLocaleString('en-GB')}</span>
      </button>
      <ul className="rr-tree" role="tree" aria-label="Capability map. Enter or Space shows the rows of a capability and everything under it." ref={host}>
        {items.map(({ node, pos, size }) => {
          const c = node.cap;
          const kids = node.children.length > 0;
          const open = kids && expanded.has(c.number);
          const status = capabilityStatus(c);
          const isSel = selected === c.number;
          const cls = ['rr-tree-item', c.descoped && 'descoped', c.partlyStruck && 'partly', isSel && 'selected'].filter(Boolean).join(' ');
          return (
            <li key={c.number} role="treeitem" data-cap={c.number} className={cls}
              aria-level={node.depth} aria-posinset={pos} aria-setsize={size} aria-selected={isSel}
              aria-expanded={kids ? open : undefined} aria-label={treeItemLabel(c)}
              tabIndex={c.number === tabStop ? 0 : -1}
              onFocus={() => setFocusNo(c.number)}
              onKeyDown={(e) => onKey(e, c.number)}
              onClick={() => { setFocusNo(c.number); onSelect(isSel ? null : c.number); }}
              style={{ paddingLeft: `calc(${node.depth - 1} * var(--s4) + var(--s1))` }}>
              <span className="rr-tree-row">
                {kids
                  ? <span className="rr-tree-twisty" aria-hidden="true" onClick={(e) => { e.stopPropagation(); toggle(c.number); }}>
                      <Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} />
                    </span>
                  : <span className="rr-tree-twisty" aria-hidden="true" />}
                <span className="rr-tree-no">{c.number}</span>
                <span className="rr-tree-title">{c.title}</span>
                <span className="rr-tree-count" title={`${plural(c.rowsBelow, 'row')} on this capability and under it; ${plural(c.rows, 'row')} on it directly`}>{c.rowsBelow.toLocaleString('en-GB')}</span>
              </span>
              {status && <span className={`rr-tree-status ${c.descoped ? 'descoped' : 'partly'}`}>{status}</span>}
            </li>
          );
        })}
      </ul>
      <p className="rr-tree-key muted small">
        The number beside each capability counts its rows and the rows under it. <span className="rr-struck-sample">Struck through and greyed</span> means
        descoped on the capability map: those capabilities produce nothing in the Jira file.
      </p>
    </div>
  );
}
