// The test wall (#/p/KEY/progress/wall): one square tile per test case, grouped by capability, coloured by its latest
// state, with the readiness verdict in large type and the daily change line. Made for a screen in the team room: a
// full-screen mode that pages through the capability groups on its own, and a refresh every 15 seconds while the page
// is visible. The figures are the dashboard's own (GET /wall), so the wall and Test progress never disagree.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { TestWall as Wall, WallTile } from '@shared/wall.ts';
import { api, messageOf } from '../../api/client.ts';
import { useProject } from '../../store/project.ts';
import { useOnGraphChange } from '../../store/removal.ts';
import { Button, PageHead, Tag } from '../../components/primitives.tsx';
import { Drawer } from '../../components/Dialog.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import { Icon } from '../../components/Icon.tsx';
import { TraceTarget } from '../../trace/TraceTarget.tsx';
import {
  CYCLE_MS, LEGEND, POLL_MS, SAMPLE_BANNER, announcement, countsParts, fmtRun, groupSummary, landed, movedTiles, nextGroup, stateLabel,
  tileAria, verdictWord,
} from './wall-logic.ts';
import '../../styles/wall.css';

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const FLIP_MS = 1600;

export default function TestWall() {
  const { key = '' } = useParams();
  const nav = useNavigate();
  const project = useProject((s) => s.project);
  const [wall, setWall] = useState<Wall>();
  const [err, setErr] = useState<string>();
  const [sel, setSel] = useState<string>();
  const [full, setFull] = useState(false);
  const [cycle, setCycle] = useState(true);
  const [held, setHeld] = useState(false);
  const [flipped, setFlipped] = useState<Set<string>>(new Set());
  const [said, setSaid] = useState('');
  const [groupIdx, setGroupIdx] = useState(0);
  const prev = useRef<Wall>();
  const box = useRef<HTMLDivElement>(null);
  const usedApi = useRef(false);

  const load = useCallback(async () => {
    try {
      const next = await api.wall.get(key);
      const before = prev.current;
      if (before && landed(before, next)) {
        const moved = movedTiles(before, next);
        if (moved.length) {
          setFlipped(new Set(moved));
          window.setTimeout(() => setFlipped(new Set()), FLIP_MS);
        }
        setSaid(announcement(next, moved.length));
      }
      prev.current = next;
      setWall(next); setErr(undefined);
    } catch (e) { if (!prev.current) setErr(messageOf(e)); }
  }, [key]);

  useEffect(() => { void load(); }, [load]);
  // a test removed anywhere changes the wall
  useOnGraphChange(() => { void load(); });
  // live refresh: every 15 seconds while the page is visible, and at once when it becomes visible again
  useEffect(() => {
    const tick = () => { if (document.visibilityState === 'visible') void load(); };
    const t = window.setInterval(tick, POLL_MS);
    const onVis = () => { if (document.visibilityState === 'visible') void load(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { window.clearInterval(t); document.removeEventListener('visibilitychange', onVis); };
  }, [load]);

  // ---- full screen: the Fullscreen API on the page, with the wall laid over the app chrome. The panel opens in
  // document.body, so the page (not the wall alone) is what goes full screen; without the API it is a fixed overlay.
  const enter = useCallback(async () => {
    setFull(true); setGroupIdx(0);
    const el = document.documentElement;
    if (el.requestFullscreen && document.fullscreenEnabled !== false) {
      try { await el.requestFullscreen(); usedApi.current = true; } catch { usedApi.current = false; }
    }
  }, []);
  const leave = useCallback(() => {
    setFull(false);
    if (document.fullscreenElement && document.exitFullscreen) void document.exitFullscreen().catch(() => undefined);
    usedApi.current = false;
  }, []);
  useEffect(() => {
    const onChange = () => { if (!document.fullscreenElement && usedApi.current) { usedApi.current = false; setFull(false); } };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);
  // Escape leaves the overlay (the browser handles it for real full screen); with the panel open, Escape closes the panel first
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !sel && !e.defaultPrevented) leave(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [full, sel, leave]);
  // leaving the screen leaves full screen
  useEffect(() => () => { if (document.fullscreenElement && usedApi.current) void document.exitFullscreen().catch(() => undefined); }, []);

  // ---- the cycle: in full screen, the next capability group every 8 seconds, held while hovered, focused or a panel is open
  const groups = wall?.groups.length ?? 0;
  useEffect(() => {
    if (!full || !cycle || held || sel || groups < 2) return;
    const t = window.setInterval(() => setGroupIdx((i) => nextGroup(i, groups)), CYCLE_MS);
    return () => window.clearInterval(t);
  }, [full, cycle, held, sel, groups]);
  useEffect(() => {
    if (!full) return;
    const target = box.current?.querySelector<HTMLElement>(`[data-group-index="${groupIdx}"]`);
    const scroller = box.current;
    if (!target || !scroller) return;
    scroller.scrollTo({ top: target.offsetTop - (box.current?.querySelector<HTMLElement>('.wall-top')?.offsetHeight ?? 0) - 8, behavior: reducedMotion() ? 'auto' : 'smooth' });
  }, [groupIdx, full]);

  // the chosen test went away on a refresh (removed or retired): drop the choice, so the cycle and Escape work again
  useEffect(() => {
    if (sel && wall && !wall.groups.some((g) => g.tiles.some((t) => t.testId === sel))) setSel(undefined);
  }, [sel, wall]);

  if (err) return <ErrorState message={err} onRetry={() => void load()} />;
  if (!wall) return <Loading variant="page" label="Loading the test wall" />;

  const tile = sel ? wall.groups.flatMap((g) => g.tiles).find((t) => t.testId === sel) : undefined;
  const back = <Link className="btn" to={`/p/${key}/progress`}><Icon name="arrowLeft" />Test progress</Link>;
  const fullBtn = <Button icon={full ? 'minimize' : 'maximize'} onClick={() => void (full ? leave() : enter())}>{full ? 'Leave full screen' : 'Full screen'}</Button>;
  const cycleBtn = (
    <Button aria-pressed={cycle} icon={cycle ? 'check' : 'play'} onClick={() => setCycle((c) => !c)} title="In full screen, move to the next group every 8 seconds">
      Cycle
    </Button>
  );

  return (
    <div
      ref={box}
      className={`wall ${full ? 'wall-full' : ''}`}
      data-testid="test-wall"
      aria-label="Test wall"
      role="region"
    >
      {!full && (
        <PageHead eyebrow="Stage 11 · Test progress" title="Test wall"
          lede={<>Every test case for {project?.name ?? 'this project'} at a glance: one square each, grouped by capability, coloured by its latest result.</>}
          actions={<>{back}{cycleBtn}{fullBtn}</>} />
      )}

      <div className="wall-top">
        {full && <div className="wall-full-bar">{cycleBtn}{fullBtn}</div>}
        <div className={`wall-verdict ${wall.verdict.ready ? 'ready' : 'not-ready'}`} data-testid="wall-verdict">
          <span className="wall-verdict-word">{verdictWord(wall.verdict.ready)}</span>
          <p className="wall-verdict-sentence">{wall.verdict.sentence}</p>
        </div>
        {wall.evidence === 'sample' && <div className="callout amber" role="note" data-testid="wall-sample-banner"><Icon name="info" /><div>{SAMPLE_BANNER}</div></div>}
        <p className="wall-counts">
          <b className="num">{wall.total}</b> {wall.total === 1 ? 'test case' : 'test cases'}
          {countsParts(wall.counts).map((c) => <span key={c.state} className={`wall-count c-${c.state}`}><i className={`wall-swatch s-${c.state}`} aria-hidden="true" /><b className="num">{c.n}</b> {c.text}</span>)}
        </p>
        <p className="wall-change" data-testid="wall-change">{wall.changeLine}</p>
        <ul className="wall-legend" aria-label="What the colours mean">
          {LEGEND.map((l) => <li key={l.state} title={l.hint}><i className={`wall-swatch s-${l.state}`} aria-hidden="true" />{l.label}</li>)}
          <li title="Its state is different from the day before"><i className="wall-swatch s-not-run is-changed" aria-hidden="true" />Changed since the day before</li>
        </ul>
      </div>

      {wall.evidence === 'none' && !full && (
        <Empty icon="play" title="No results yet"
          why={<>None of the {wall.total} test cases has a result. Results get in on the Test progress screen: upload a report, point a pipeline at the results endpoint, or record manual results under Record results. The wall fills in on its own when they land.</>}
          action={<Link className="btn primary" to={`/p/${key}/progress`}>Go to Test progress</Link>} />
      )}

      {/* the cycle holds while the person points at or moves through the tiles */}
      <div className="wall-groups"
        onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)}
        onFocus={() => setHeld(true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setHeld(false); }}>
        {wall.groups.map((g, i) => (
          <section key={g.key} className={`wall-group ${full && i === groupIdx ? 'is-current' : ''}`} data-group-index={i} aria-labelledby={`wg-${i}`}>
            <h2 id={`wg-${i}`} className="wall-group-title"><span>{g.key}</span><span className="wall-group-sum">{groupSummary(g)}</span></h2>
            <div className="wall-grid" role="list">
              {g.tiles.map((t) => (
                <span role="listitem" key={t.testId} className="wall-cell">
                  <button type="button" data-test-id={t.testId}
                    className={`wall-tile s-${t.state} ${t.changed ? 'is-changed' : ''} ${flipped.has(t.testId) ? 'is-flipped' : ''} ${sel === t.testId ? 'is-open' : ''}`}
                    aria-label={tileAria(t)} title={`${t.testId}: ${t.title}`} onClick={() => setSel(t.testId)} />
                </span>
              ))}
            </div>
          </section>
        ))}
      </div>

      <div className="sr-only" aria-live="polite" role="status" data-testid="wall-live">{said}</div>

      <Drawer open={!!tile} onClose={() => setSel(undefined)} title={tile ? `${tile.testId} ${tile.title}` : 'Test case'}>
        {tile && <TilePanel t={tile} projectKey={key} onOpen={(to) => { leave(); setSel(undefined); nav(to); }} onTrace={() => { leave(); setSel(undefined); }} />}
      </Drawer>
    </div>
  );
}

const TONE: Partial<Record<WallTile['state'], 'green' | 'red' | 'amber'>> = { passed: 'green', failed: 'red', blocked: 'amber', flaky: 'amber' };

/** Choosing a story or requirement id traces it in the lineage strip, so the panel closes (and full screen ends) to show it. */
function TilePanel({ t, projectKey, onOpen, onTrace }: { t: WallTile; projectKey: string; onOpen: (to: string) => void; onTrace: () => void }) {
  const to = `/p/${projectKey}/tests?item=${encodeURIComponent(t.testId)}`;
  return (
    <div className="wall-panel" data-testid="wall-panel">
      <p className="wall-panel-state">
        <Tag tone={TONE[t.state]}>{stateLabel(t.state)}</Tag>
        <span className="muted small">{t.priority.charAt(0).toUpperCase() + t.priority.slice(1)} priority</span>
      </p>
      {t.state === 'reference' && <p className="small">It passed only against the reference, not against your system, so it does not count as a pass.</p>}
      {t.changed && <p className="small">Changed since the day before: it was {LEGEND.find((l) => l.state === t.changed!.from)!.label.toLowerCase()}.</p>}
      <dl className="wall-panel-facts">
        <dt>Last run</dt><dd>{t.lastRunAt ? fmtRun(t.lastRunAt) : 'Not run yet'}</dd>
        {t.message && <><dt>{t.state === 'blocked' ? 'Why it is blocked' : 'What failed'}</dt><dd className="wall-msg">{t.message}</dd></>}
        <dt>Stories</dt>
        <dd>{t.storyIds.length ? <ul className="wall-ids" onClick={onTrace} onKeyDown={(e) => { if (e.key === 'Enter') onTrace(); }}>{t.storyIds.map((id) => <li key={id}><TraceTarget as="span" id={id} kind="backlog" className="id">{id}</TraceTarget></li>)}</ul> : <span className="muted">None linked</span>}</dd>
        <dt>Requirements</dt>
        <dd>{t.reqIds.length ? <ul className="wall-ids" onClick={onTrace} onKeyDown={(e) => { if (e.key === 'Enter') onTrace(); }}>{t.reqIds.map((id) => <li key={id}><TraceTarget as="span" id={id} kind="requirement" className="id">{id}</TraceTarget></li>)}</ul> : <span className="muted">Not linked to a requirement</span>}</dd>
      </dl>
      <a className="btn" href={`#${to}`} onClick={(e) => { e.preventDefault(); onOpen(to); }}><Icon name="arrowRight" />Open {t.testId} in Test cases</a>
    </div>
  );
}
