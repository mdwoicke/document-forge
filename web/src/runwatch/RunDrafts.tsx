// Inside the run card: what the part that is out is reading, how long its answer has been awaited, and the drafts that
// have come back. Nothing here is saved, and it says so. It draws nothing until the server sends a preview.
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Callout, Tag } from '../components/primitives.tsx';
import { useSourceFolded } from '../present/store.ts';
import { still } from '../showme/paint.ts';
import { backing, clockText, draftCount, kindWord, moreLine, readingLine, SHOW_AFTER_MS, trayShown, trayTitle, type TrayDraft } from './logic.ts';
import { useRunWatch } from './store.ts';

export function RunDrafts() {
  const s = useRunWatch();
  const folded = useSourceFolded();
  const [, look] = useState(0);
  // look again when the run has been watched long enough for the drafts to be listed
  useEffect(() => {
    if (!s.live) return;
    const t = setTimeout(() => look((n) => n + 1), Math.max(0, s.since + SHOW_AFTER_MS - Date.now()) + 5);
    return () => clearTimeout(t);
  }, [s.live, s.since, s.runId]);

  if (!s.live || !s.parts?.length) return null;
  const line = readingLine(s, !folded);
  return (
    <>
      {line && (
        <div className="rwd-reading small">
          <span>{line}</span>
          {/* a screen reader hears the line once, not a count every second */}
          {s.readingAt && <Clock at={s.readingAt} />}
        </div>
      )}
      {s.linkLost && <Callout tone="amber" icon="alert">The live connection dropped. Trying again. The drafts below may be behind.</Callout>}
      {s.returned && <span className="sr-only">{s.returned}</span>}
      {trayShown(s, Date.now()) && <Tray drafts={s.drafts} more={s.more} of={s.of} count={draftCount(s)} pinned={s.pinned} />}
    </>
  );
}

function Clock({ at }: { at: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { setNow(Date.now()); const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [at]);
  return <span className="rwd-clock" aria-hidden="true">Waiting for the answer: {clockText(at, now)}</span>;
}

const Tray = memo(function Tray({ drafts, more, of, count, pinned }: { drafts: TrayDraft[]; more: number; of: number; count: number; pinned?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  // stay at the newest row, unless the person has scrolled up to read
  useLayoutEffect(() => { const el = box.current; if (el && atEnd.current) el.scrollTop = el.scrollHeight; }, [drafts.length, more]);
  useEffect(() => () => useRunWatch.getState().setPick(undefined), []);
  return (
    <div className="rwd-wrap" aria-live="off">
      <div className="row"><b>{trayTitle(count)}</b><Tag tone="amber">Not saved yet</Tag></div>
      <p className="xsmall muted rwd-note">Drafts are checked against what is already here, matched and numbered when the run ends. Some may merge or be dropped.</p>
      <div className="rwd" ref={box} onScroll={(e) => { const el = e.currentTarget; atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}>
        <ul aria-label="Drafts so far, not saved yet">
          {drafts.map((d, i) => (
            <li key={d.key}>
              {of > 1 && drafts[i - 1]?.part !== d.part && <div className="rwd-part">Part {d.part}</div>}
              <Row d={d} pressed={pinned === d.key} />
            </li>
          ))}
        </ul>
        {more > 0 && <p className="rwd-more xsmall muted">{moreLine(more)}</p>}
      </div>
    </div>
  );
});

const Row = memo(function Row({ d, pressed }: { d: TrayDraft; pressed: boolean }) {
  const { setPick, togglePin } = useRunWatch.getState();
  return (
    <button type="button" className="rwd-row" aria-pressed={pressed} data-draft={d.key} style={d.delayMs ? { ['--rwd-delay' as string]: `${Math.round(d.delayMs)}ms` } : undefined}
      onPointerEnter={() => setPick(d.key)} onPointerLeave={() => setPick(undefined)} onFocus={() => setPick(d.key)} onBlur={() => setPick(undefined)}
      onClick={() => { togglePin(d.key); if (!pressed) showSentence(d.sentenceIds); }}>
      <span className="rwd-kind">{kindWord(d.kind)}</span>
      <span className="rwd-title">{d.title}</span>
      <span className={`rwd-back ${d.assumption ? 'none' : ''}`}>{backing(d)}</span>
    </button>
  );
});

/** Brings the first of these sentences to the middle of the source panel. Only the panel scrolls; a folded one stays folded. */
function showSentence(ids: string[]) {
  const body = document.querySelector<HTMLElement>('.source-body');
  if (!body || !body.getClientRects().length) return;
  const el = ids.map((id) => body.querySelector<HTMLElement>(`[data-sid="${CSS.escape(id)}"]`)).find(Boolean);
  if (!el) return;
  const b = body.getBoundingClientRect(), r = el.getBoundingClientRect();
  body.scrollTo({ top: body.scrollTop + r.top - b.top - (b.height - r.height) / 2, behavior: still() ? 'auto' : 'smooth' });
}
