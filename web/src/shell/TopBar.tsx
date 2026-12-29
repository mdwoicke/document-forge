// Top bar: brand, project switcher, current stage title, model status, the internal-use notice,
// theme toggle, shortcuts, and the user menu (with role). Left of the breadcrumb: "Back to <page>".
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useProject } from '../store/project.ts';
import { useSession } from '../store/session.ts';
import { useUi } from '../store/ui.ts';
import { stageMeta } from '../lib/stages.ts';
import type { GraphNode, QuestionData, StageId, StageStatus } from '@shared/types.ts';
import { api } from '../api/client.ts';
import { useTrace } from '../store/trace.ts';
import { Icon, Logo } from '../components/Icon.tsx';
import { Button, Pill } from '../components/primitives.tsx';
import { ChangePasswordDialog } from '../screens/settings/ChangePassword.tsx';
import { useBack } from './navigation.ts';
import { togglePresenter, usePresenter } from '../present/store.ts';

function useOutside(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) close(); };
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    document.addEventListener('mousedown', h); document.addEventListener('keydown', k, true);
    return () => { document.removeEventListener('mousedown', h); document.removeEventListener('keydown', k, true); };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return ref;
}

function ModelPill() {
  const sys = useUi((s) => s.system);
  const active = sys?.providers.find((p) => p.active);
  const presenting = usePresenter((s) => s.on);
  if (!sys || !active) return <Pill tone="quiet">Model status unknown</Pill>;
  const mode = active.id === 'mock' ? 'replay' : 'live';
  const ok = active.reachable !== false;
  return (
    <Link to="/settings" className="model-link" style={{ textDecoration: 'none' }}
      title={presenting ? 'Open the model settings' : active.id === 'mock'
        ? 'Replay, recorded outputs: the app replays model answers recorded earlier for this sample. No model is called, nothing leaves this computer, and every run gives the same result. Open settings to connect a live model.'
        : `${active.label}: ${active.detail}`}
      aria-label={presenting ? `Model, ${ok ? 'available' : 'not reachable'}. Open settings.` : `Model: ${active.label}, ${mode}${mode === 'replay' ? ', recorded outputs: no model is called and nothing leaves this computer' : ''}, ${ok ? 'available' : 'not reachable'}. Open settings.`}>
      <Pill tone={ok ? 'neutral' : 'red'}>
        <span className="num model-text" style={{ fontSize: 11 }}>{active.id === 'mock' ? 'Replay' : active.label}</span>
        <span className="muted model-text">·</span>
        <span className="model-text">{ok ?(mode === 'live' ? `live${active.model ? `, ${active.model}` : ''}` : 'recorded outputs') : 'not reachable'}</span>
      </Pill>
    </Link>
  );
}

/** Open questions, assumptions to confirm and stages waiting for approval, with the first place to look. */
export function needsPerson(stages: StageStatus[]): { n: number; parts: string[]; to: StageId | undefined } {
  const c = (id: StageId) => stages.find((s) => s.stage === id)?.counts ?? {};
  const open = c('quality').questionsOpen ?? 0;
  const assumedQ = c('quality').questionsAssumed ?? 0;
  const assumedR = c('understand').assumptions ?? 0;
  const awaiting = stages.filter((s) => s.state === 'awaiting-approval');
  const parts = [
    open && `${open} open question${open === 1 ? '' : 's'}`,
    assumedQ && `${assumedQ} question${assumedQ === 1 ? '' : 's'} accepted as an assumption, to confirm`,
    assumedR && `${assumedR} requirement${assumedR === 1 ? '' : 's'} resting on an assumption, to confirm`,
    awaiting.length && `${awaiting.length} stage${awaiting.length === 1 ? '' : 's'} waiting for approval`,
  ].filter(Boolean) as string[];
  const to: StageId | undefined = awaiting[0]?.stage ?? (open || assumedQ ? 'quality' : assumedR ? 'understand' : undefined);
  return { n: open + assumedQ + assumedR + awaiting.length, parts, to };
}

/** The badge's words: what is waiting, not who. */
export function needsPersonLabel(stages: StageStatus[]): string {
  const c = (id: StageId) => stages.find((s) => s.stage === id)?.counts ?? {};
  const open = c('quality').questionsOpen ?? 0;
  const confirm = (c('quality').questionsAssumed ?? 0) + (c('understand').assumptions ?? 0);
  const approvals = stages.filter((s) => s.state === 'awaiting-approval').length;
  const words: string[] = [];
  if (open && confirm) words.push(`${open + confirm} answers needed`);
  else if (open) words.push(`${open} question${open === 1 ? '' : 's'} to answer`);
  else if (confirm) words.push(`${confirm} answer${confirm === 1 ? '' : 's'} to confirm`);
  if (approvals) words.push(`${approvals} approval${approvals === 1 ? '' : 's'}`);
  return words.join(', ');
}

interface WaitingItem { id: string; title: string; kind: 'question' | 'requirement' }
const CAP = 8;

/** The amber badge: what waits for a person, and a list of those items grouped by kind, each a link. */
function NeedsPerson({ projectKey }: { projectKey: string }) {
  const stages = useProject((s) => s.stages);
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<{ open: WaitingItem[]; assumedQ: WaitingItem[]; assumedR: WaitingItem[] }>();
  const [err, setErr] = useState(false);
  const ref = useOutside(open, () => setOpen(false));
  const sig = stages?.map((s) => `${s.stage}:${s.state}:${JSON.stringify(s.counts ?? {})}`).join('|');
  useEffect(() => { setItems(undefined); }, [projectKey, sig]);
  useEffect(() => {
    if (!open || items) return;
    let live = true;
    setErr(false);
    Promise.all([api.graph.nodes<QuestionData>(projectKey, { kind: 'question' }), api.graph.nodes<unknown>(projectKey, { kind: 'requirement' })])
      .then(([qs, rs]) => {
        if (!live) return;
        const q = qs.filter((x) => x.status !== 'retired');
        const accepted = /^Accepted as (?:a working |an )?assumption/i;
        const state = (x: GraphNode<QuestionData>) => { const a = x.data?.answer?.trim(); return !a ? 'open' : x.assumption || accepted.test(a) ? 'assumed' : 'answered'; };
        const item = (x: GraphNode<unknown>, kind: WaitingItem['kind']): WaitingItem => ({ id: x.id, title: kind === 'question' ? ((x.data as QuestionData)?.question ?? x.title) : x.title, kind });
        setItems({
          open: q.filter((x) => state(x) === 'open').map((x) => item(x, 'question')),
          assumedQ: q.filter((x) => state(x) === 'assumed').map((x) => item(x, 'question')),
          assumedR: rs.filter((x) => x.status !== 'retired' && x.assumption).map((x) => item(x, 'requirement')),
        });
      })
      .catch(() => { if (live) setErr(true); });
    return () => { live = false; };
  }, [open, items, projectKey]);
  if (!stages?.length) return null;
  const { n, parts, to } = needsPerson(stages);
  if (!n || !to) return null;
  const label = needsPersonLabel(stages);
  const awaiting = stages.filter((s) => s.state === 'awaiting-approval');
  const go = (stage: StageId, it?: WaitingItem) => {
    setOpen(false);
    nav(`/p/${projectKey}/${stage}`);
    if (it) window.setTimeout(() => void useTrace.getState().select(it.id, { kind: it.kind, title: it.title }), 50);
  };
  const group = (title: string, stage: StageId, list: WaitingItem[] | undefined, count: number) => count > 0 && (
    <section className="np-group" key={title}>
      <h4><span>{title}</span><span className="num muted">{count}</span></h4>
      {list ? (
        <ul className="list-plain">
          {list.slice(0, CAP).map((it) => (
            <li key={it.id}><button type="button" role="menuitem" onClick={() => go(stage, it)}><span className="id">{it.id}</span><span className="ellipsis">{it.title}</span></button></li>
          ))}
          {list.length > CAP && <li><button type="button" role="menuitem" className="muted" onClick={() => go(stage)}>and {list.length - CAP} more on {stageMeta(stage)?.label ?? stage}</button></li>}
        </ul>
      ) : err ? <p className="xsmall muted">The list could not be loaded. <button type="button" className="linklike" onClick={() => go(stage)}>Open {stageMeta(stage)?.label ?? stage}</button></p>
        : <p className="xsmall muted">Loading…</p>}
    </section>
  );
  const c = (id: StageId) => stages.find((s) => s.stage === id)?.counts ?? {};
  const text = `${label}. ${parts.join(', ')}. Opens the list.`;
  return (
    <div className="rel np" ref={ref}>
      <button type="button" className="needs-person" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} title={text} aria-label={text}>
        <Icon name="question" /><span className="np-text">{label}</span>
      </button>
      {open && (
        <div className="menu np-menu" role="menu" aria-label="Waiting for a person">
          <div className="menu-head"><b>Waiting for a person</b><div className="muted small">Pick an item to open it where it is answered or approved.</div></div>
          {group('Open questions to answer', 'quality', items?.open, c('quality').questionsOpen ?? 0)}
          {group('Questions accepted as an assumption, to confirm', 'quality', items?.assumedQ, c('quality').questionsAssumed ?? 0)}
          {group('Requirements resting on an assumption, to confirm', 'understand', items?.assumedR, c('understand').assumptions ?? 0)}
          {awaiting.length > 0 && (
            <section className="np-group">
              <h4><span>Stages waiting for approval</span><span className="num muted">{awaiting.length}</span></h4>
              <ul className="list-plain">
                {awaiting.map((s) => { const m = stageMeta(s.stage); return <li key={s.stage}><button type="button" role="menuitem" onClick={() => go(s.stage)}><span className="id">{m?.n}</span><span className="ellipsis">{m?.label ?? s.stage}</span></button></li>; })}
              </ul>
            </section>
          )}
        </div>
      )}
    </div>
  );
}

/** "Back to <page>": the page the person came from in this session (Alt+Left). Hidden when there is none.
 *  The words "Back to" always show; only the page name is cut short, with an ellipsis, when space is short. */
function BackButton() {
  const { label, target, run } = useBack();
  if (!label) return null;
  const page = target?.name ?? label.replace(/^Back to /, '');
  return (
    <button type="button" className="back-btn" onClick={run} title={`${label} (Alt+Left)`} aria-label={label} aria-keyshortcuts="Alt+ArrowLeft">
      <Icon name="arrowLeft" /><span className="back-to" aria-hidden="true">Back to</span><span className="back-page" aria-hidden="true">{page}</span>
    </button>
  );
}

export function TopBar({ section }: { section?: string }) {
  const { key, screen } = useParams();
  const nav = useNavigate();
  const user = useSession((s) => s.user);
  const project = useProject((s) => s.project);
  const list = useProject((s) => s.list);
  const theme = useUi((s) => s.theme);
  const presenting = usePresenter((s) => s.on);
  const [projOpen, setProjOpen] = useState(false);
  const [userOpen, setUserOpen] = useState(false);
  const [pwOpen, setPwOpen] = useState(false);
  const projRef = useOutside(projOpen, () => setProjOpen(false));
  const userRef = useOutside(userOpen, () => setUserOpen(false));
  const meta = screen ? stageMeta(screen) : undefined;
  const title = meta ? meta.label : section ?? (screen === 'change' ? 'Change' : screen === 'governance' ? 'Governance' : screen === 'share' ? 'Share' : screen === 'home' ? 'Home' : screen === 'storyboard' ? 'Storyboard' : screen === 'decisions' ? 'Decisions' : screen === 'traceability' ? 'Traceability' : screen === 'objectives' ? 'Objectives' : screen === 'questions' ? 'Questions' : screen === 'register' ? 'Register' : screen === 'rewind' ? 'Rewind' : screen === 'playground' ? 'Rule playground' : screen === 'tradedesk' ? 'Scope trading desk' : screen === 'quickfire' ? 'Quick-fire cards' : undefined);

  useEffect(() => { if (projOpen && !list) void useProject.getState().loadList(); }, [projOpen, list]);
  const initials = (user?.displayName ?? '?').split(/\s+/).map((w) => w[0]).slice(0, 2).join('');

  return (
    <header className="topbar">
      <Link to="/projects" className="brand" aria-label="Document Forge, all projects"><Logo /><b>Document Forge</b></Link>
      <BackButton />
      {key && (
        <div className="rel proj" ref={projRef}>
          <button type="button" className="project-switch" aria-haspopup="menu" aria-expanded={projOpen} onClick={() => setProjOpen(!projOpen)} title={project?.name} aria-label={`Project: ${project?.name ?? key}. Switch project`}>
            <span className="id">{project?.key ?? key}</span><span className="name">{project?.name ?? 'Loading…'}</span><Icon name="chevronDown" />
          </button>
          {projOpen && (
            <div className="menu" role="menu" style={{ left: 0, right: 'auto', minWidth: 320 }}>
              {(list ?? []).map((p) => (
                <button key={p.id} type="button" role="menuitem" aria-current={p.key === key} onClick={() => { setProjOpen(false); nav(`/p/${p.key}/${screen ?? 'intake'}`); }}>
                  <span className="id">{p.key}</span><span className="ellipsis">{p.name}</span>
                </button>
              ))}
              {!list && <div className="muted small" style={{ padding: 12 }}>Loading projects…</div>}
              <div className="rail-sep" />
              <button type="button" role="menuitem" onClick={() => { setProjOpen(false); nav('/projects'); }}><Icon name="menu" />All projects</button>
            </div>
          )}
        </div>
      )}
      {title && <>
        {key && <span className="crumb-sep" aria-hidden="true">/</span>}
        <div className="stage-title">{meta && <span className="num">{meta.n}</span>}<b>{title}</b></div>
      </>}
      <span className="spacer" />
      {key && <NeedsPerson projectKey={key} />}
      <span className="notice" role="note" title="Internal delivery use only" aria-label="Internal delivery use only" tabIndex={0}><Icon name="shield" /><span className="notice-text" aria-hidden="true">Internal delivery use only</span></span>
      <ModelPill />
      <Button variant="ghost" iconOnly icon="present" className="present-btn" aria-pressed={presenting} aria-keyshortcuts="P" aria-label={presenting ? 'Leave presenter mode (P)' : 'Presenter mode for screen sharing (P)'} onClick={() => togglePresenter()} />
      <Button variant="ghost" iconOnly icon="command" aria-label="Command palette (Ctrl+K)" onClick={() => useUi.getState().set({ paletteOpen: true })} />
      <Button variant="ghost" iconOnly icon={theme === 'dark' ? 'sun' : 'moon'} aria-label={`Switch to the ${theme === 'dark' ? 'light' : 'dark'} theme`} onClick={() => useUi.getState().toggleTheme()} />
      <div className="rel" ref={userRef}>
        <button type="button" className="user-btn" aria-haspopup="menu" aria-expanded={userOpen} onClick={() => setUserOpen(!userOpen)} aria-label={presenting ? 'Presenter. Account menu' : `${user?.displayName ?? 'User'}, ${user?.role ?? ''}. Account menu`}>
          <span className="avatar" aria-hidden="true">{initials}</span>
          <span className="tag">{user?.role}</span>
        </button>
        {userOpen && (
          <div className="menu" role="menu">
            <div className="menu-head" data-present-account><b>{user?.displayName}</b><div className="muted small">{user?.username} · {user?.role}</div></div>
            <button type="button" role="menuitem" onClick={() => { setUserOpen(false); useUi.getState().setTheme('light'); }}><Icon name="sun" />Light theme</button>
            <button type="button" role="menuitem" onClick={() => { setUserOpen(false); useUi.getState().setTheme('dark'); }}><Icon name="moon" />Dark theme</button>
            <button type="button" role="menuitem" onClick={() => { setUserOpen(false); useUi.getState().setTheme('system'); }}><Icon name="gear" />Follow the system setting</button>
            <button type="button" role="menuitem" onClick={() => { setUserOpen(false); useUi.getState().set({ helpOpen: true }); }}><Icon name="keyboard" />Keyboard shortcuts<span className="spacer" /><kbd className="kbd">?</kbd></button>
            <div className="rail-sep" />
            <button type="button" role="menuitem" onClick={() => { setUserOpen(false); setPwOpen(true); }}><Icon name="lock" />Change password</button>
            <button type="button" role="menuitem" onClick={() => void useSession.getState().logout()}><Icon name="logout" />Sign out</button>
          </div>
        )}
        <ChangePasswordDialog open={pwOpen} onClose={() => setPwOpen(false)} />
      </div>
    </header>
  );
}
