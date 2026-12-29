// Draws the blocks of an answer (shared/ask.ts AskBlock). Text goes through md.ts and becomes React elements here.
import { Fragment, useState, type ReactNode } from 'react';
import type { AskAnswer, AskBlock, AskRef, AskTone } from '@shared/ask.ts';
import { Dialog } from '../components/Dialog.tsx';
import { Icon } from '../components/Icon.tsx';
import { Mermaid } from '../components/Mermaid.tsx';
import { Button } from '../components/primitives.tsx';
import { Bars, Figure, Line, Ring, Stacked, Stages, type OnRef } from './charts/Charts.tsx';
import { num } from './charts/math.ts';
import { splitIds } from './ids.ts';
import { parseMd, type Inline } from './md.ts';
import type { Opener } from './open.ts';
import { quoteSource } from './plain.ts';
import { PinBlock } from '../screens/home/tiles/PinBlock.tsx';

type Of<T extends AskBlock['type']> = Extract<AskBlock, { type: T }>;
interface Shared { projectKey: string; refs: AskRef[]; open: Opener }

const KIND_WORD: Record<string, string> = { 'data-element': 'data element', term: 'glossary term', backlog: 'backlog item', test: 'test case' };
const STATUS_WORD: Record<string, string> = { retired: 'removed', stale: 'needs a check' };

export function IdLink({ id, refs, open, title }: { id: string; refs: AskRef[]; open: Opener; title?: string }) {
  const known = title ?? refs.find((r) => r.id === id)?.title;
  return <button type="button" className="ask-id" data-move-id={id} data-move-title={known ?? ''} onClick={() => open.item(id)} title={known ? `${id}: ${known}` : `Open ${id}`} aria-label={known ? `Open ${id}, ${known}` : `Open ${id}`}>{id}</button>;
}

/** The ids an answer lists that are items; a screen or a document is a link of its own under the answer. */
const itemIds = (refs: AskRef[]) => refs.filter((r) => r.kind !== 'screen').map((r) => r.id);

function Words({ c, refs, open }: { c: Inline[]; refs: AskRef[]; open: Opener }) {
  return <>{c.map((x, i) => (
    x.t === 'text' ? <Fragment key={i}>{x.v}</Fragment>
      : x.t === 'code' ? <code key={i}>{x.v}</code>
        : x.t === 'id' ? <IdLink key={i} id={x.v} refs={refs} open={open} />
          : x.t === 'b' ? <strong key={i}><Words c={x.c} refs={refs} open={open} /></strong> : <em key={i}><Words c={x.c} refs={refs} open={open} /></em>
  ))}</>;
}
export function Md({ md, refs, open }: { md: string; refs: AskRef[]; open: Opener }) {
  const say = (c: Inline[]) => <Words c={c} refs={refs} open={open} />;
  return (
    <div className="ask-md">
      {parseMd(md, itemIds(refs)).map((b, i) => (
        b.t === 'h' ? <h3 key={i}>{say(b.c)}</h3>
          : b.t === 'p' ? <p key={i}>{say(b.c)}</p>
            : b.t === 'ul' ? <ul key={i}>{b.items.map((c, k) => <li key={k}>{say(c)}</li>)}</ul>
              : <ol key={i} start={b.start}>{b.items.map((c, k) => <li key={k}>{say(c)}</li>)}</ol>
      ))}
    </div>
  );
}

const TONE_ICON: Record<AskTone, string> = { teal: 'info', neutral: 'info', amber: 'alert', red: 'alert', green: 'check' };

function Stats({ block, onRef }: { block: Of<'stats'>; onRef: OnRef }) {
  return (
    <ul className="ask-stats">
      {block.items.map((s, i) => {
        const inner = <><span className={`v ${String(s.value).length > 7 ? 'long' : ''}`}>{s.value}</span><span className="l">{s.label}</span>{s.note && <span className="n">{s.note}</span>}</>;
        return <li key={i} className={s.tone ?? ''}>{s.ref ? <button type="button" data-move-id={s.ref} data-move-title={s.label} onClick={() => onRef(s.ref!, s.label)} title={`Open ${s.ref.startsWith('/') ? s.label : s.ref}`}>{inner}</button> : <div>{inner}</div>}</li>;
      })}
    </ul>
  );
}

function DataTable({ block: b, refs, open }: Shared & { block: Of<'table'> }) {
  const right = (key: string, align?: string) => align === 'right' || (!align && b.rows.some((r) => typeof r[key] === 'number') && b.rows.every((r) => r[key] == null || typeof r[key] === 'number'));
  const cell = (v: string | number | null | undefined, ids?: boolean): ReactNode => {
    if (v === null || v === undefined || v === '') return <span className="muted" aria-label="nothing">-</span>;
    if (typeof v === 'number') return num(v);
    // an id column may hold several ids, and an id whose shape this file does not know
    if (ids) return v.split(/(,\s*|\s+)/).map((p, i) => (!p.trim() || p.trim() === ',' ? p : splitIds(p, itemIds(refs)).some((x) => 'id' in x) || /^[A-Z]{1,6}-[\w.-]+$/.test(p) ? <IdLink key={i} id={p} refs={refs} open={open} /> : <Fragment key={i}>{p}</Fragment>));
    return v;
  };
  const label = b.title ?? 'Table';
  return (
    <Figure title={b.title}>
      {!b.rows.length ? <p className="ask-none">There are no rows to show.</p> : (
        <div className="ask-table" tabIndex={0} role="group" aria-label={label}>
          <table>
            <thead><tr>{b.columns.map((c) => <th key={c.key} scope="col" className={right(c.key, c.align) ? 'r' : ''}>{c.label}</th>)}</tr></thead>
            <tbody>{b.rows.map((r, i) => <tr key={i}>{b.columns.map((c) => <td key={c.key} className={`${right(c.key, c.align) ? 'r' : ''} ${c.ids ? 'ids' : ''}`}>{cell(r[c.key], c.ids)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      )}
      {!!b.total && b.total > b.rows.length && <p className="ask-cut">Showing {num(b.rows.length)} of {num(b.total)} rows</p>}
    </Figure>
  );
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function Items({ block: b, open }: Shared & { block: Of<'items'> }) {
  return (
    <Figure title={b.title}>
      {!b.items.length ? <p className="ask-none">There are no items to show.</p> : (
        <ul className="ask-items">
          {b.items.map((it) => (
            <li key={it.id}>
              <button type="button" data-move-id={it.id} data-move-title={it.title} onClick={() => open.item(it.id, { kind: it.kind, title: it.title })}>
                <span className="top"><span className="ask-chip-id">{it.id}</span><span className="kind">{KIND_WORD[it.kind] ?? it.kind}</span>{it.status && <span className={`stat-word ${it.tone ?? ''}`}><i aria-hidden="true" />{capital(STATUS_WORD[it.status] ?? it.status.replace(/-/g, ' '))}</span>}</span>
                <span className="ttl">{it.title}</span>
                {it.note && <span className="note">{it.note}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {!!b.total && b.total > b.items.length && <p className="ask-cut">and {num(b.total - b.items.length)} more</p>}
    </Figure>
  );
}

function Drawing({ block: b }: { block: Of<'mermaid'> }) {
  const [big, setBig] = useState(false);
  const [bad, setBad] = useState(false);
  const label = b.title ?? 'Diagram';
  return (
    <Figure title={b.title}>
      <div className="ask-draw"><Mermaid code={b.code} label={label} onFailed={() => setBad(true)} onRendered={() => setBad(false)} /></div>
      {!bad && <Button size="sm" icon="maximize" onClick={() => setBig(true)} aria-label={`View large: ${label}`}>View large</Button>}
      <Dialog open={big} onClose={() => setBig(false)} title={label} wide><div className="ask-draw-big"><Mermaid code={b.code} label={label} /></div></Dialog>
    </Figure>
  );
}

function Quote({ block: b, open }: Shared & { block: Of<'quote'> }) {
  return (
    <figure className="ask-quote">
      <blockquote>{b.text}</blockquote>
      <figcaption>
        <Icon name="doc" size={13} /><span>{quoteSource(b)}</span>
        {b.sentenceId && <button type="button" className="ask-link" onClick={() => open.quote({ sentenceId: b.sentenceId!, text: b.text, section: b.section, idx: b.sentenceIdx })}>Show it in the document</button>}
      </figcaption>
    </figure>
  );
}

/** One block of an answer. Also drawn outside the chat (a pinned tile on Home). */
export function One({ block, ...s }: Shared & { block: AskBlock }) {
  const onRef: OnRef = s.open.ref;
  switch (block.type) {
    case 'text': return <Md md={block.md} refs={s.refs} open={s.open} />;
    case 'callout': return <div className={`ask-note ${block.tone}`}><Icon name={TONE_ICON[block.tone] ?? 'info'} /><Md md={block.md} refs={s.refs} open={s.open} /></div>;
    case 'stats': return <Stats block={block} onRef={onRef} />;
    case 'bars': return <Bars block={block} onRef={onRef} />;
    case 'ring': return <Ring block={block} onRef={onRef} />;
    case 'stacked': return <Stacked block={block} />;
    case 'line': return <Line block={block} />;
    case 'stages': return <Stages block={block} projectKey={s.projectKey} onRef={onRef} />;
    case 'table': return <DataTable block={block} {...s} />;
    case 'items': return <Items block={block} {...s} />;
    case 'mermaid': return <Drawing block={block} />;
    case 'quote': return <Quote block={block} {...s} />;
    default: return null; // a block type newer than this page
  }
}

export function Blocks({ answer, projectKey, open }: { answer: AskAnswer; projectKey: string; open: Opener }) {
  return <>{answer.blocks.map((b, i) => (
    <div key={i} className="ask-block" data-block={b.type}>
      <One block={b} projectKey={projectKey} refs={answer.refs} open={open} />
      <PinBlock answer={answer} block={b} index={i} projectKey={projectKey} />
    </div>
  ))}</>;
}
