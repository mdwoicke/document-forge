// Shared renderer for generated documents (DocModel blocks). Used by the Documents reader and by the
// Plan screen's document-sourced tabs. Each block that cites something is a <TraceTarget> on its first
// reference; assumptions get an amber rule and tag; question callouts are amber. Level-1 and level-2
// headings are numbered like a printed document, and the technical specification's
// "[CARRIED] / [CHANGED] / [NEW]" heading suffix becomes a tag with the section's change note.
import { Fragment, type ReactNode } from 'react';
import type { DocBlock } from '@shared/types.ts';
import type { ServedBlock } from '../../api/client.ts';
import { Mermaid } from '../../components/Mermaid.tsx';
import { DiagramViewer } from '../../components/viewer/DiagramViewer.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Tag } from '../../components/primitives.tsx';
import { TraceTarget } from '../../trace/TraceTarget.tsx';
import '../../styles/screens-documents.css';

export type Carried = 'carried' | 'changed' | 'new';
export const CARRIED_LABEL: Record<Carried, string> = { carried: 'Carried', changed: 'Changed', new: 'New' };
export const CARRIED_TONE: Record<Carried, 'teal' | 'green' | undefined> = { carried: undefined, changed: 'teal', new: 'green' };
const TAG_RE = /\s*\[(CARRIED|CHANGED|NEW)\]\s*$/;

/** Split "Purpose and Scope [CARRIED]" into its text and tag. */
export function headingParts(text: string): { text: string; carried?: Carried } {
  const m = TAG_RE.exec(text);
  return m ? { text: text.replace(TAG_RE, ''), carried: m[1].toLowerCase() as Carried } : { text };
}

export interface HeadingEntry { id: string; level: 1 | 2 | 3; number: string; text: string; carried?: Carried }
/** The numbered outline of a document, as the contents panel and the page show it. */
export function outline(blocks: DocBlock[]): HeadingEntry[] {
  let a = 0, b = 0;
  const out: HeadingEntry[] = [];
  for (const x of blocks) {
    if (x.t !== 'h') continue;
    if (x.level === 1) { a++; b = 0; } else if (x.level === 2) b++;
    const { text, carried } = headingParts(x.text);
    // Generated sections often carry their own number ("1. Purpose and Scope"); the outline numbers them, so drop it.
    const bare = text.replace(/^(\d+\.|\d+(\.\d+)+\.?)\s+(?=\S)/, '');
    out.push({ id: x.id, level: x.level, number: x.level === 1 ? `${a}` : x.level === 2 ? `${a || 1}.${b}` : '', text: x.level === 3 ? text : bare, carried });
  }
  return out;
}

/** Text of the block, for diffs and the "what changed" views. */
export function blockText(b: DocBlock): string {
  switch (b.t) {
    case 'h': return headingParts(b.text).text;
    case 'p': return b.text;
    case 'callout': return b.text;
    case 'list': return b.items.map((i) => `• ${i.text}`).join('\n');
    case 'table': return [b.columns.join(' | '), ...b.rows.map((r) => r.cells.join(' | '))].join('\n');
    case 'mermaid': return b.code;
    default: return '';
  }
}
export const firstRef = (b: DocBlock): string | undefined => ('refs' in b && b.refs?.[0]) || (b.t === 'list' ? b.items.find((i) => i.refs?.length)?.refs?.[0] : undefined) || (b.t === 'table' ? b.rows.find((r) => r.refs?.length)?.refs?.[0] : undefined);

export interface BlockViewProps {
  blocks: ServedBlock[];
  /** change note per section node id (tech spec: heading id `tech-spec:h:sec:SEC-01` -> SEC-01) */
  changeNotes?: Record<string, string>;
  /** id of the block the reader has selected (only it shows the focus ring) */
  selectedId?: string;
  /** replaces a block's normal rendering (the reader's inline editor) */
  renderEditor?: (b: ServedBlock) => ReactNode | undefined;
  /** extra line under a block (edited by, conflict) */
  renderMeta?: (b: ServedBlock) => ReactNode;
  onSelect?: (b: ServedBlock) => void;
  onEdit?: (b: ServedBlock) => void;
  /** heading anchor ids for the contents panel */
  anchors?: boolean;
  /** caption prefix for diagrams */
  label?: string;
}

export function BlockView({ blocks, changeNotes, selectedId, renderEditor, renderMeta, onSelect, onEdit, anchors = true, label = 'Diagram' }: BlockViewProps) {
  const heads = new Map(outline(blocks).map((h) => [h.id, h]));
  let figure = 0;
  let lastHeading = '';
  return (
    <div className="blocks">
      {blocks.map((b) => {
        const editor = renderEditor?.(b);
        if (b.t === 'h') lastHeading = heads.get(b.id)?.text ?? lastHeading;
        if (b.t === 'mermaid') figure++;
        const body = editor ?? renderBlock(b, { heads, changeNotes, figure, caption: lastHeading || label, anchors });
        if (b.t === 'h') return <Fragment key={b.id}>{body}{renderMeta?.(b)}</Fragment>;
        // tables and lists trace per row or item (their own targets); a block-level target would swallow those clicks
        const ref = b.t === 'table' || b.t === 'list' ? undefined : firstRef(b);
        const assumption = b.t === 'p' ? !!b.assumption : b.t === 'callout' ? b.tone === 'assumption' : false;
        const cls = ['blk', `blk-${b.t}`, assumption && 'blk-assumption', b.edited && 'blk-edited', b.conflict && 'blk-conflict', selectedId === b.id && 'blk-selected', editor && 'blk-editing'].filter(Boolean).join(' ');
        const common = {
          className: cls, 'data-block-id': b.id,
          onClick: () => onSelect?.(b),
          onDoubleClick: onEdit ? (e: React.MouseEvent) => { if ((e.target as HTMLElement).closest('button, a, input, textarea')) return; e.preventDefault(); onEdit(b); } : undefined,
        };
        const inner = <>{assumption && <span className="blk-flag"><Tag tone="amber">Assumption</Tag></span>}{body}{renderMeta?.(b)}</>;
        if (ref && !editor) {
          return <TraceTarget key={b.id} id={ref} title={blockText(b).slice(0, 140)} assumption={assumption} as="div" {...common}>{inner}</TraceTarget>;
        }
        return <div key={b.id} tabIndex={onSelect ? 0 : undefined} data-nav={onSelect ? '' : undefined} {...common}>{inner}</div>;
      })}
    </div>
  );
}

function renderBlock(b: ServedBlock, o: { heads: Map<string, HeadingEntry>; changeNotes?: Record<string, string>; figure: number; caption: string; anchors: boolean }): ReactNode {
  switch (b.t) {
    case 'h': {
      const h = o.heads.get(b.id);
      const secId = /:sec:(SEC-[\w-]+)$/.exec(b.id)?.[1];
      const note = secId ? o.changeNotes?.[secId] : undefined;
      const Tagn = b.level === 1 ? 'h2' : b.level === 2 ? 'h3' : 'h4';
      return (
        <div className={`doc-h doc-h${b.level}`} id={o.anchors ? anchorId(b.id) : undefined} data-block-id={b.id}>
          <Tagn>{h?.number && <span className="doc-hn">{h.number}</span>}{h?.text ?? b.text}</Tagn>
          {h?.carried && (
            <p className="doc-change">
              <Tag tone={CARRIED_TONE[h.carried]}>{CARRIED_LABEL[h.carried]}</Tag>
              {note && <span>{note}</span>}
            </p>
          )}
        </div>
      );
    }
    case 'p': return <p>{b.text}</p>;
    case 'list': {
      const L = b.ordered ? 'ol' : 'ul';
      return <L>{b.items.map((i, k) => {
        const body = <>{i.text}{i.assumption && <> <Tag tone="amber">Assumption</Tag></>}</>;
        return i.refs?.[0]
          ? <TraceTarget key={k} as="li" id={i.refs[0]} title={i.text.slice(0, 140)} assumption={i.assumption} className={i.assumption ? 'li-assumption' : undefined}>{body}</TraceTarget>
          : <li key={k} className={i.assumption ? 'li-assumption' : undefined}>{body}</li>;
      })}</L>;
    }
    case 'callout': {
      const tone = b.tone === 'question' || b.tone === 'assumption' ? 'amber' : b.tone === 'risk' ? 'red' : undefined;
      const lead = { question: 'Open question', assumption: 'Assumption', risk: 'Risk', info: 'Note' }[b.tone];
      return (
        <div className={`callout doc-callout ${tone ?? ''}`} role="note">
          <Icon name={b.tone === 'question' ? 'question' : b.tone === 'risk' ? 'alert' : 'info'} />
          <div><b>{lead}.</b> {b.text}</div>
        </div>
      );
    }
    case 'table': return (
      <div className="table-wrap doc-table" tabIndex={0} role="region" aria-label={`Table: ${b.columns.join(', ')}`}>
        <table className="table">
          <thead><tr>{b.columns.map((c, i) => <th key={i} scope="col">{c}</th>)}</tr></thead>
          <tbody>{b.rows.map((r, i) => r.refs?.[0]
            ? <TraceTarget key={i} as="tr" id={r.refs[0]} title={r.cells.join(' · ').slice(0, 140)} assumption={r.assumption} className={r.assumption ? 'amber-row' : undefined}>{r.cells.map((c, k) => <td key={k}>{cell(c, k)}</td>)}</TraceTarget>
            : <tr key={i} className={r.assumption ? 'amber-row' : undefined}>{r.cells.map((c, k) => <td key={k}>{cell(c, k)}</td>)}</tr>)}
          </tbody>
        </table>
      </div>
    );
    case 'mermaid': return (
      <figure className="doc-figure">
        <DiagramViewer variant="compact" label={`Figure ${o.figure}: ${o.caption}`} title={`Figure ${o.figure}. ${o.caption}`} contentKey={b.code} anchor="g.node">
          <Mermaid code={b.code} label={`Figure ${o.figure}: ${o.caption}`} />
        </DiagramViewer>
        <figcaption>Figure {o.figure}. {o.caption}</figcaption>
      </figure>
    );
    default: return null;
  }
}
const ID_RE = /^(REQ|STO|TC|CMP|RSK|SEC|Q|CAP|FLW|INT|DE|EPC|FEA|TSK)-[\w.]+$/;
function cell(c: string, k: number) {
  if (k === 0 && ID_RE.test(c)) return <span className="id">{c}</span>;
  const m = k === 0 ? /^((?:REQ|STO|TC|CMP|RSK|Q)-\d+)\s+(.*)$/.exec(c) : null;
  return m ? <><span className="id">{m[1]}</span> {m[2]}</> : c;
}
export const anchorId = (blockId: string) => `doc-${blockId.replace(/[^a-zA-Z0-9_-]+/g, '-')}`;

/** Compact read-only document for other screens (Plan): the blocks and an "Open as a document" link. */
export function DocExcerpt({ blocks, projectKey, type, title }: { blocks: ServedBlock[]; projectKey: string; type: string; title: string }) {
  return (
    <div className="doc-excerpt">
      <div className="paper paper-inline">
        <BlockView blocks={blocks} anchors={false} label={title} />
      </div>
      <p className="small"><a href={`#/p/${projectKey}/documents/${type}`}>Open {title} as a document</a> to edit it, save a version or export it.</p>
    </div>
  );
}
