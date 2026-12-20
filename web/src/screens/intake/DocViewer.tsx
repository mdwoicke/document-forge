// Read an uploaded document from Intake: the text exactly as Document Forge read it (personal details masked),
// with its headings, every sentence numbered, a section list to jump with and a version picker.
// The original file is not kept on the server, so this is the one place the uploaded text can be read in full.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Sentence, SourceDocVersion } from '@shared/types.ts';
import { api, messageOf } from '../../api/client.ts';
import type { SourceDocWithSignals } from '../../api/contract.ts';
import { Dialog } from '../../components/Dialog.tsx';
import { Button, Tag } from '../../components/primitives.tsx';
import { Loading } from '../../components/states.tsx';
import { rowText } from '../change/rowText.ts';
import { matches, searchBlocks } from '../../lib/docView.ts';

export function DocViewer({ projectKey, doc, startAt, onClose }: { projectKey: string; doc?: SourceDocWithSignals; startAt?: number; onClose: () => void }) {
  const [version, setVersion] = useState<number>();
  const [sentences, setSentences] = useState<Sentence[]>();
  const [meta, setMeta] = useState<SourceDocVersion>();
  const [err, setErr] = useState<string>();
  const [query, setQuery] = useState('');
  const body = useRef<HTMLDivElement>(null);
  const shown = version ?? doc?.currentVersion;

  useEffect(() => { setVersion(undefined); setQuery(''); }, [doc?.id]);
  useEffect(() => {
    if (!doc || !shown) return;
    let live = true;
    setSentences(undefined); setMeta(undefined); setErr(undefined);
    api.intake.sentences(projectKey, doc.id, shown).then((l) => { if (live) setSentences(l); }).catch((e) => { if (live) setErr(messageOf(e)); });
    api.intake.version(projectKey, doc.id, shown).then((v) => { if (live) setMeta(v); }).catch(() => undefined);
    return () => { live = false; };
  }, [projectKey, doc?.id, shown]); // eslint-disable-line react-hooks/exhaustive-deps

  const jump = (idx: number) => body.current?.querySelector(`[data-idx="${idx}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  useEffect(() => { if (sentences && startAt !== undefined) requestAnimationFrame(() => jump(startAt)); }, [sentences, startAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const blocks = useMemo(() => searchBlocks(sentences ?? [], query), [sentences, query]);
  const hits = query.trim() ? (sentences ?? []).filter((s) => s.kind !== 'heading' && matches(s, query)).length : undefined;
  const text = (s: Sentence) => { const r = rowText(s); return <>{r.ref && <span className="dv-ref">{r.ref}</span>}{r.text}</>; };
  const num = (s: Sentence) => <span className="dv-n" aria-hidden="true">S-{s.idx}</span>;

  if (!doc) return null;
  const versions = Array.from({ length: doc.currentVersion }, (_, i) => doc.currentVersion - i);
  return (
    <Dialog open onClose={onClose} wide title={doc.name}
      description={<>The text as it was read, with personal details masked. The original file is not kept. {meta ? `${meta.fileName} · ${meta.sentenceCount} sentences · uploaded ${new Date(meta.uploadedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}` : ''}</>}>
      <div className="dv-bar">
        <Tag>{doc.format}</Tag>
        {doc.primary && <Tag>primary</Tag>}
        {versions.length > 1 ? (
          <label className="row small" style={{ gap: 6 }}>Version
            <select className="select sm" style={{ width: 'auto' }} value={shown} onChange={(e) => setVersion(Number(e.target.value))} aria-label={`Version of ${doc.name} to read`}>
              {versions.map((n) => <option key={n} value={n}>{n}{n === doc.currentVersion ? ' (current)' : ''}</option>)}
            </select>
          </label>
        ) : <span className="id">v{doc.currentVersion}</span>}
        <input className="input sm" style={{ flex: 1, minWidth: 160 }} type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find words in this document" aria-label="Find words in this document" />
        {hits !== undefined && <span className="small muted num" aria-live="polite">{hits} {hits === 1 ? 'sentence' : 'sentences'}</span>}
      </div>
      <div className="dv-cols">
        {meta && meta.outline.length > 1 && !query.trim() && (
          <nav className="dv-toc" aria-label="Sections of this document">
            <ol className="list-plain">
              {meta.outline.map((o) => <li key={o.id} style={{ paddingLeft: (o.level - 1) * 12 }}><button type="button" className="dv-link" onClick={() => jump(o.firstSentence)} title={`Go to ${o.title}`}>{o.title}</button></li>)}
            </ol>
          </nav>
        )}
        <div className="dv-body" ref={body} tabIndex={0} aria-label={`Text of ${doc.name}`}>
          {err && <p className="small" style={{ color: 'var(--red)' }}>The document could not be loaded. {err}</p>}
          {!err && !sentences && <Loading lines={10} label="Loading the document" />}
          {sentences && !sentences.length && <p className="muted">No text was read from this file.</p>}
          {sentences && sentences.length > 0 && !blocks.length && <p className="muted">No sentence contains those words.</p>}
          {blocks.map((b) => {
            if (b.kind === 'heading') { const H = (`h${b.level + 2}`) as 'h3' | 'h4' | 'h5'; return <H key={b.s.id} data-idx={b.s.idx} className={`dv-h l${b.level}`}>{b.s.text}</H>; }
            if (b.kind === 'list') return <ul key={b.items[0].id}>{b.items.map((s) => <li key={s.id} data-idx={s.idx}>{num(s)}{text(s)}</li>)}</ul>;
            if (b.kind === 'table') return (
              <div key={b.items[0].id} className="dv-table">
                <table className="table">
                  <thead><tr><th scope="col" className="dv-n">S</th>{b.headers.map((h, i) => <th key={i} scope="col">{h}</th>)}</tr></thead>
                  <tbody>{b.items.map((s) => <tr key={s.id} data-idx={s.idx}><td className="dv-n">{s.idx}</td>{s.table!.cells.map((c, i) => <td key={i}>{c}</td>)}</tr>)}</tbody>
                </table>
              </div>
            );
            if (b.kind === 'rows') return <div key={b.items[0].id} className="dv-rows">{b.items.map((s) => <p key={s.id} data-idx={s.idx}>{num(s)}{text(s)}</p>)}</div>;
            return <p key={b.items[0].id}>{b.items.map((s) => <span key={s.id} data-idx={s.idx}>{num(s)}{text(s)} </span>)}</p>;
          })}
        </div>
      </div>
      <div className="row"><span className="spacer" /><Button onClick={onClose}>Close</Button></div>
    </Dialog>
  );
}
