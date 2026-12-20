// The pack as it will be sent, laid out like the Intake document preview: a section list on the left, a search box,
// and the page itself, where the opening, every paragraph and every table cell that is not protected can be edited in
// place. Nothing is saved or downloaded until a Save button is pressed; downloads always save first.
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { DocBlock } from '@shared/types.ts';
import type { NewPackBody, PackEdits, PackKind, PackModel, SharePack } from '@shared/share.ts';
import { api, messageOf, MOCK } from '../../api/client.ts';
import { Dialog } from '../../components/Dialog.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Button, Callout, Tag } from '../../components/primitives.tsx';
import { Loading } from '../../components/states.tsx';
import { toast } from '../../store/ui.ts';
import { applyEdits, cellKey, editCount, ITEM_NOUN, KIND_LABEL, lockReason, longDate, rowRef, tidyEdits, workingDaysFrom } from './logic.ts';

type TableBlock = Extract<DocBlock, { t: 'table' }>;
export type EditorTarget = { kind: PackKind; audienceKey: string; audienceLabel: string; alreadyOut?: { ref: string; packId: string }[] } | { pack: SharePack };

/** Start a download of a server-built file. */
export function download(url: string, what: string) {
  if (MOCK) { toast(`${what}: files are built by the server. This preview runs without one, so nothing was downloaded.`, 'neutral'); return; }
  const a = document.createElement('a'); a.href = url; a.rel = 'noopener'; a.download = ''; document.body.appendChild(a); a.click(); a.remove();
}

/** Highlight search words in plain text. */
function marked(text: string, q: string): ReactNode {
  const t = q.trim();
  if (!t) return text;
  const parts = text.split(new RegExp(`(${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'));
  return parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : <Fragment key={i}>{p}</Fragment>));
}

/** One piece of wording that can be edited in place: click (or Enter) to edit, Esc or leaving the box to finish. */
function Editable({ value, label, edited, onChange, onRestore, readOnly, multiline = true, query = '', as = 'span' }: {
  value: string; label: string; edited: boolean; onChange: (v: string) => void; onRestore: () => void; readOnly: boolean; multiline?: boolean; query?: string; as?: 'span' | 'div';
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const box = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  useEffect(() => { if (!editing) setDraft(value); }, [value, editing]);
  useEffect(() => { if (editing) { box.current?.focus(); box.current?.select(); } }, [editing]);
  const finish = () => { setEditing(false); if (draft.trim() && draft !== value) onChange(draft.trim()); };
  const W = as;
  if (readOnly) return <W className="pe-text">{marked(value, query)}</W>;
  if (editing) {
    const common = {
      ref: box, className: 'pe-input', value: draft, 'aria-label': label,
      onChange: (e: { target: { value: string } }) => setDraft(e.target.value),
      onBlur: finish,
      onKeyDown: (e: React.KeyboardEvent) => {
        if (e.key === 'Enter' && (!multiline || e.ctrlKey || e.metaKey)) { e.preventDefault(); finish(); }
      },
    };
    return <W className="pe-field editing">{multiline ? <textarea {...common} rows={Math.min(10, Math.max(2, Math.ceil(draft.length / 70)))} /> : <input {...common} />}</W>;
  }
  return (
    <W className={`pe-field ${edited ? 'edited' : ''}`}>
      <span role="button" tabIndex={0} className="pe-text editable" aria-label={`${label}: ${value}. Press Enter to edit.`} title="Click to edit"
        onClick={() => setEditing(true)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setEditing(true); } }}>{marked(value, query)}</span>
      {edited && (
        <span className="pe-marks">
          <span className="pe-edited">edited</span>
          <button type="button" className="pe-restore" onClick={onRestore} aria-label={`Restore the generated wording of ${label}`}>Restore generated wording</button>
        </span>
      )}
    </W>
  );
}

function Locked({ text, reason }: { text: string; reason: string }) {
  return (
    <span className="pe-locked" title={reason}>
      <Icon name="lock" size={12} />
      <span>{text || <span className="pe-blank">left empty</span>}</span>
      <span className="sr-only"> (locked: {reason})</span>
    </span>
  );
}

/** The reference a pack has in the preview before it is saved. */
const PLACEHOLDER = /\b[A-Z][A-Z0-9]*-PK-NEW\b/;
const PLACEHOLDER_G = /\b[A-Z][A-Z0-9]*-PK-NEW\b/g;
/** A preview model with the placeholder reference replaced by a saved pack's own. */
function withRef(m: PackModel, ref: string): PackModel {
  return JSON.parse(JSON.stringify(m).replace(PLACEHOLDER_G, ref)) as PackModel;
}

interface Fields { edits: PackEdits; refs?: string[]; replyBy: string; note: string; from: string }
const sig = (f: Fields) => JSON.stringify({ e: tidyEdits(f.edits) ?? {}, r: f.refs ?? null, b: f.replyBy, n: f.note, f: f.from });

export function PackEditor({ projectKey, target, canChange, changeReason, onSaved, onClose }: {
  projectKey: string; target: EditorTarget; canChange: boolean; changeReason?: string; onSaved: (p: SharePack) => void; onClose: () => void;
}) {
  const [pack, setPack] = useState<SharePack | undefined>('pack' in target ? target.pack : undefined);
  const kind = pack?.kind ?? ('kind' in target ? target.kind : 'questions');
  const audienceKey = pack?.audienceKey ?? ('audienceKey' in target ? target.audienceKey : '');
  const audienceLabel = pack?.audienceLabel ?? ('audienceLabel' in target ? target.audienceLabel : '');
  const [base, setBase] = useState<PackModel>();
  const [baseExact, setBaseExact] = useState(true);
  const [err, setErr] = useState<string>();
  const [editing, setEditing] = useState(!pack && canChange);
  const [busy, setBusy] = useState(false);
  const [askLeave, setAskLeave] = useState(false);
  const [query, setQuery] = useState('');
  const initial = useRef<string>('');
  const [f, setF] = useState<Fields>(() => ({
    edits: pack?.edits ? (JSON.parse(JSON.stringify(pack.edits).replace(PLACEHOLDER_G, pack.id)) as PackEdits) : {}, refs: undefined,
    replyBy: pack ? pack.replyBy ?? '' : workingDaysFrom(new Date(), 5), note: pack?.note ?? '', from: pack?.from ?? '',
  }));
  const body = useRef<HTMLDivElement>(null);

  // the generated wording (no edits): from the preview for a new pack; for a saved one, the same items built afresh
  const load = async (p?: SharePack) => {
    setErr(undefined);
    try {
      if (!p) {
        setBase(await api.share.preview(projectKey, { kind, audienceKey }));
        setBaseExact(true);
      } else {
        // the generated wording of the same items, carrying this pack's real reference and date
        try { const m = withRef(await api.share.preview(projectKey, { kind: p.kind, audienceKey: p.audienceKey, refs: p.items.map((i) => i.ref), replyBy: p.replyBy, note: p.note, from: p.from }), p.id); m.pack.date = p.createdAt; setBase(m); setBaseExact(true); }
        catch { setBase(await api.share.packPreview(projectKey, p.id)); setBaseExact(false); }
      }
    } catch (e) { setErr(messageOf(e)); }
  };
  useEffect(() => { void load(pack); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (base && !initial.current) initial.current = sig(f); }, [base]); // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = !!initial.current && sig(f) !== initial.current;
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const allRefs = useMemo(() => {
    if (!base) return [] as string[];
    const out: string[] = [];
    for (const b of base.blocks) if (b.t === 'table' && b.reply) for (const r of b.rows) { const ref = rowRef(b, r.cells); if (ref && !out.includes(ref)) out.push(ref); }
    return out;
  }, [base]);
  // items already in another pack not yet closed start unticked, so one question is not sent twice; a person can tick
  // them again. When every item is already out, they all start ticked and the note says so.
  const outRefs = useMemo(() => new Map((('alreadyOut' in target && target.alreadyOut) || []).map((x) => [x.ref, x.packId])), [target]);
  const freshRefs = useMemo(() => allRefs.filter((r) => !outRefs.has(r)), [allRefs, outRefs]);
  const included = f.refs ?? (pack ? pack.items.map((i) => i.ref) : freshRefs.length ? freshRefs : allRefs);
  const outShown = pack ? [] : allRefs.filter((r) => outRefs.has(r));
  const model = useMemo(() => (base ? applyEdits(base, f.edits) : undefined), [base, f.edits]);
  const ro = !editing;

  // edits
  const setHeader = (k: 'title' | 'ask', v: string | undefined) => setF((s) => { const header = { ...(s.edits.header ?? {}) }; if (v === undefined) delete header[k]; else header[k] = v; return { ...s, edits: { ...s.edits, header } }; });
  const setSteps = (steps: string[] | undefined) => setF((s) => { const header = { ...(s.edits.header ?? {}) }; if (!steps) delete header.howToReply; else header.howToReply = steps; return { ...s, edits: { ...s.edits, header } }; });
  const setMap = (which: 'blocks' | 'cells', k: string, v: string | undefined) => setF((s) => { const m = { ...(s.edits[which] ?? {}) }; if (v === undefined) delete m[k]; else m[k] = v; return { ...s, edits: { ...s.edits, [which]: m } }; });
  const toggleRef = (ref: string) => setF((s) => { const cur = s.refs ?? included; const next = cur.includes(ref) ? cur.filter((r) => r !== ref) : allRefs.filter((r) => r === ref || cur.includes(r)); return { ...s, refs: next }; });

  const save = async (): Promise<SharePack | undefined> => {
    if (!included.length) { toast('Leave at least one item in the pack.', 'neutral'); return undefined; }
    setBusy(true);
    try {
      const edits = tidyEdits(f.edits);
      let saved: SharePack;
      if (!pack) {
        const b: NewPackBody = { kind, audienceKey, replyBy: f.replyBy || undefined, note: f.note.trim() || undefined, from: f.from.trim() || undefined, edits };
        b.refs = included;
        saved = await api.share.create(projectKey, b);
        // wording edited in the review still carries the placeholder reference: put the real one in
        if (edits && PLACEHOLDER.test(JSON.stringify(edits))) saved = await api.share.update(projectKey, saved.id, { edits: JSON.parse(JSON.stringify(edits).replace(PLACEHOLDER_G, saved.id)) as PackEdits });
        toast(`${saved.id} is saved. Download it or copy the email from the packs list.`, 'green');
      } else {
        const refsChanged = f.refs && JSON.stringify(f.refs) !== JSON.stringify(pack.items.map((i) => i.ref));
        saved = await api.share.update(projectKey, pack.id, { edits: edits ?? {}, replyBy: f.replyBy, note: f.note, from: f.from, ...(refsChanged ? { refs: f.refs } : {}) });
        toast(`${saved.id} is saved.`, 'green');
      }
      setPack(saved);
      const next: Fields = { edits: saved.edits ?? {}, refs: undefined, replyBy: saved.replyBy ?? '', note: saved.note ?? '', from: saved.from ?? '' };
      setF(next); initial.current = sig(next);
      onSaved(saved);
      await load(saved);
      return saved;
    } catch (e) { toast(messageOf(e), 'red'); return undefined; }
    finally { setBusy(false); }
  };
  const saveAndDownload = async (format: 'docx' | 'pdf') => {
    const p = editing && (dirty || !pack) ? await save() : pack;
    if (p) download(api.share.exportUrl(projectKey, p.id, format), `${p.id} as ${format === 'docx' ? 'Word' : 'PDF'}`);
  };
  const close = () => {
    // Esc while a wording box is open finishes that box (the dialog hears Esc first), it does not close the pack
    const a = document.activeElement as HTMLElement | null;
    if (a?.classList.contains('pe-input')) { a.blur(); return; }
    if (dirty) setAskLeave(true); else onClose();
  };

  const jump = (id: string) => body.current?.querySelector(`[data-sec="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  const hits = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q || !model) return undefined;
    const texts = [model.pack.title, model.pack.ask, ...model.pack.howToReply, ...model.blocks.flatMap((b) => (b.t === 'table' ? b.rows.flatMap((r) => r.cells) : b.t === 'list' ? b.items.map((i) => i.text) : 'text' in b ? [b.text] : []))];
    return texts.reduce((n, t) => n + (t.toLowerCase().split(q).length - 1), 0);
  }, [query, model]);

  const h = model?.pack;
  const nEdits = editCount(tidyEdits(f.edits));
  const [one, many] = ITEM_NOUN[kind];
  const title = pack ? `${pack.id}: ${h?.title ?? pack.title}` : `Review: ${h?.title ?? `${KIND_LABEL[kind]} for ${audienceLabel}`}`;

  return (
    <Dialog open onClose={close} wide title={title}
      description={pack ? `Saved ${longDate(pack.createdAt)}${pack.editedAt ? `, wording last changed ${longDate(pack.editedAt)}` : ''}. The app never sends it: you download it or copy the email.`
        : 'The pack exactly as it will be sent. Click any wording to change it. Nothing is saved until you press Save.'}>
      <div className="dv-bar">
        <Tag>{KIND_LABEL[kind]}</Tag>
        <span className="small muted" style={{ order: 9, flexBasis: '100%' }}>{audienceLabel} · {included.length} of {allRefs.length || included.length} {allRefs.length === 1 ? one : many}{nEdits ? ` · ${nEdits} wording ${nEdits === 1 ? 'edit' : 'edits'}` : ''}{dirty ? ' · not saved' : ''}</span>
        <input className="input sm" style={{ flex: '1 1 140px', maxWidth: 260 }} type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find words in this pack" aria-label="Find words in this pack" />
        {hits !== undefined && <span className="small muted num" aria-live="polite">{hits} {hits === 1 ? 'match' : 'matches'}</span>}
        {pack && !editing && <Button size="sm" icon="edit" disabledReason={canChange ? undefined : changeReason} onClick={() => setEditing(true)}>Edit</Button>}
        {editing && <Button size="sm" variant="primary" icon="check" disabled={busy || !base || (!!pack && !dirty)} onClick={() => void save()}>Save pack</Button>}
        {editing
          ? <><Button size="sm" icon="file" disabled={busy || !base} onClick={() => void saveAndDownload('docx')}>Save and download Word</Button><Button size="sm" icon="file" disabled={busy || !base} onClick={() => void saveAndDownload('pdf')}>Save and download PDF</Button></>
          : pack && <><Button size="sm" icon="file" onClick={() => download(api.share.exportUrl(projectKey, pack.id, 'docx'), `${pack.id} as Word`)}>Download Word</Button><Button size="sm" icon="file" onClick={() => download(api.share.exportUrl(projectKey, pack.id, 'pdf'), `${pack.id} as PDF`)}>Download PDF</Button></>}
      </div>
      {!baseExact && editing && <p className="xsmall muted" style={{ margin: 0 }}>Some items changed since this pack was saved, so a restored wording shows here once you save.</p>}
      <div className="dv-cols">
        {model && (
          <nav className="dv-toc" aria-label="Sections of this pack">
            <ol className="list-plain">
              <li><button type="button" className="dv-link" onClick={() => jump('opening')}>The opening</button></li>
              {model.blocks.filter((b) => b.t === 'h').map((b) => <li key={b.id} style={{ paddingLeft: ((b as { level: number }).level - 1) * 12 }}><button type="button" className="dv-link" onClick={() => jump(b.id)}>{(b as { text: string }).text}</button></li>)}
            </ol>
          </nav>
        )}
        <div className={`dv-body pe-body ${editing ? 'is-editing' : ''}`} ref={body} tabIndex={0} aria-label="The pack as it will be sent">
          {err && <Callout tone="red" icon="alert">The pack could not be prepared. {err}</Callout>}
          {!err && !model && <Loading lines={10} label="Preparing the pack" />}
          {model && outShown.length > 0 && (
            <Callout tone="amber" icon="alert">
              {freshRefs.length
                ? `${outShown.length} ${outShown.length === 1 ? 'item is' : 'items are'} already in ${[...new Set(outShown.map((r) => outRefs.get(r)))].join(', ')}, which is not closed yet, so ${outShown.length === 1 ? 'it is' : 'they are'} left out: ${outShown.join(', ')}. Tick ${outShown.length === 1 ? 'it' : 'them'} to send again.`
                : `Every item here is already in ${[...new Set(outShown.map((r) => outRefs.get(r)))].join(', ')}, which is not closed yet. Saving this pack sends them a second time.`}
            </Callout>
          )}
          {model && h && (
            <>
              <section className="pe-opening" data-sec="opening" aria-label="The opening">
                <p className="pe-eyebrow">{h.projectName} · {h.ref.endsWith('-PK-NEW') ? 'reference given on saving' : h.ref}</p>
                <h3 className="dv-h l1"><Editable as="span" value={h.title} label="Title" readOnly={ro} multiline={false} query={query} edited={!!f.edits.header?.title} onChange={(v) => setHeader('title', v)} onRestore={() => setHeader('title', undefined)} /></h3>
                <p className="small">Prepared for <b>{h.preparedFor}</b> · {longDate(h.date)}</p>
                <div className="pe-meta">
                  <label className="pe-meta-f">Reply by
                    {ro ? <span>{f.replyBy ? longDate(f.replyBy) : 'no date'}</span> : <input type="date" className="input sm" value={f.replyBy} onChange={(e) => setF((s) => ({ ...s, replyBy: e.target.value }))} />}
                  </label>
                  <label className="pe-meta-f">Sent by (a role, not a name)
                    {ro ? <span>{f.from || 'not given'}</span> : <input className="input sm" maxLength={120} value={f.from} placeholder="For example: Business analyst" onChange={(e) => setF((s) => ({ ...s, from: e.target.value }))} />}
                  </label>
                </div>
                {h.figures && h.figures.length > 0 && <p className="pe-figures">{h.figures.map((x) => <span key={x.label}><b className="num">{x.value}</b> {x.label.toLowerCase()}</span>)}</p>}
                <h4 className="pe-label">What we need from you</h4>
                <Editable as="div" value={h.ask} label="What we need from you" readOnly={ro} query={query} edited={!!f.edits.header?.ask} onChange={(v) => setHeader('ask', v)} onRestore={() => setHeader('ask', undefined)} />
                <h4 className="pe-label">How to reply {f.edits.header?.howToReply && !ro && <button type="button" className="pe-restore" onClick={() => setSteps(undefined)}>Restore generated steps</button>}</h4>
                <ol className="pe-steps">
                  {h.howToReply.map((s, i) => (
                    <li key={i}><Editable value={s} label={`Reply step ${i + 1}`} readOnly={ro} query={query} edited={!!f.edits.header?.howToReply && s !== base?.pack.howToReply[i]}
                      onChange={(v) => setSteps(h.howToReply.map((x, j) => (j === i ? v : x)))}
                      onRestore={() => { const g = base?.pack.howToReply[i]; const next = h.howToReply.map((x, j) => (j === i && g !== undefined ? g : x)); setSteps(JSON.stringify(next) === JSON.stringify(base?.pack.howToReply) ? undefined : next); }} /></li>
                  ))}
                </ol>
                <h4 className="pe-label">A line from the sender (optional)</h4>
                {ro ? <p className="pe-text">{f.note || <span className="muted small">None.</span>}</p>
                  : <textarea className="input pe-note" rows={2} maxLength={1000} value={f.note} placeholder="For example: Thank you for your help with these." aria-label="A line from the sender" onChange={(e) => setF((s) => ({ ...s, note: e.target.value }))} />}
              </section>
              {model.blocks.map((b) => {
                const gen = base?.blocks.find((x) => x.id === b.id);
                if (b.t === 'h') { const H = (`h${Math.min(5, b.level + 2)}`) as 'h3' | 'h4' | 'h5'; return <H key={b.id} data-sec={b.id} className={`dv-h l${b.level}`}><Editable as="span" value={b.text} label={`Heading ${b.text}`} readOnly={ro} multiline={false} query={query} edited={!!f.edits.blocks?.[b.id]} onChange={(v) => setMap('blocks', b.id, v === (gen as { text?: string })?.text ? undefined : v)} onRestore={() => setMap('blocks', b.id, undefined)} /></H>; }
                if (b.t === 'p') return <div key={b.id} className="pe-p"><Editable as="div" value={b.text} label="Paragraph" readOnly={ro} query={query} edited={!!f.edits.blocks?.[b.id]} onChange={(v) => setMap('blocks', b.id, v === (gen as { text?: string })?.text ? undefined : v)} onRestore={() => setMap('blocks', b.id, undefined)} /></div>;
                if (b.t === 'callout') return <div key={b.id} className="callout pe-callout"><Editable as="div" value={b.text} label="Note" readOnly={ro} query={query} edited={!!f.edits.blocks?.[b.id]} onChange={(v) => setMap('blocks', b.id, v)} onRestore={() => setMap('blocks', b.id, undefined)} /></div>;
                if (b.t === 'list') return <ul key={b.id}>{b.items.map((it, i) => <li key={i}>{marked(it.text, query)}</li>)}</ul>;
                if (b.t === 'table') return <PackTable key={b.id} b={b} gen={gen as TableBlock | undefined} ro={ro} query={query} edits={f.edits} included={included} onToggle={toggleRef} onCell={(k, v) => setMap('cells', k, v)} />;
                return null;
              })}
            </>
          )}
        </div>
      </div>
      <div className="row">
        <span className="xsmall muted"><Icon name="lock" size={12} /> Locked cells are the references and the spaces left for the reply; they are printed as they are so the reply can be matched back.</span>
        <span className="spacer" /><Button onClick={close}>Close</Button>
      </div>
      <Dialog open={askLeave} onClose={() => setAskLeave(false)} title="Leave without saving?"
        footer={<><Button onClick={() => setAskLeave(false)}>Keep editing</Button><Button variant="danger" onClick={() => { setAskLeave(false); onClose(); }}>Leave without saving</Button></>}>
        <p>Your changes to this pack are not saved. If you leave now they are lost.</p>
      </Dialog>
    </Dialog>
  );
}

function PackTable({ b, gen, ro, query, edits, included, onToggle, onCell }: {
  b: TableBlock; gen?: TableBlock; ro: boolean; query: string; edits: PackEdits; included: string[]; onToggle: (ref: string) => void; onCell: (key: string, v: string | undefined) => void;
}) {
  const hint = b.reply;
  return (
    <div className="dv-table" data-sec={b.id}>
      <table className="table pe-table">
        <thead><tr>{hint && <th scope="col" className="pe-inc">In the pack</th>}{b.columns.map((c, i) => <th key={i} scope="col">{c}{lockReason(hint, i) ? <Icon name="lock" size={11} /> : null}</th>)}</tr></thead>
        <tbody>
          {b.rows.map((r, ri) => {
            const ref = hint ? rowRef(b, r.cells) : '';
            const isIn = !hint || !ref || included.includes(ref);
            const genRow = gen?.rows.find((g) => (hint ? rowRef(gen, g.cells) === ref : false));
            return (
              <tr key={ref || ri} className={isIn ? '' : 'pe-out'}>
                {hint && <td className="pe-inc">{ref && <input type="checkbox" checked={isIn} disabled={ro} onChange={() => onToggle(ref)} aria-label={`Include ${ref} in the pack`} />}</td>}
                {r.cells.map((c, ci) => {
                  const lock = lockReason(hint, ci);
                  if (lock) return <td key={ci}><Locked text={c} reason={lock} /></td>;
                  if (!hint || !ref) return <td key={ci}>{marked(c, query)}</td>;
                  const k = cellKey(b.id, ref, ci);
                  return <td key={ci}><Editable value={c} label={`${b.columns[ci]} for ${ref}`} readOnly={ro || !isIn} query={query} edited={k in (edits.cells ?? {})}
                    onChange={(v) => onCell(k, genRow && v === genRow.cells[ci] ? undefined : v)} onRestore={() => onCell(k, undefined)} /></td>;
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      {!ro && hint && <p className="xsmall muted" style={{ margin: '4px 0 0' }}>Untick a row to leave that item out of the pack.</p>}
    </div>
  );
}
