// The chat's header: its name, the buttons, the project picker, and the two small strips under it (switch project, clear).
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { AskProject } from '@shared/ask.ts';
import { Icon } from '../components/Icon.tsx';
import { Button } from '../components/primitives.tsx';
import { toast } from '../store/ui.ts';
import { onEscape } from './keys.ts';
import { closeAsk, loadProjects, newChat, pick, setWide, useAsk } from './store.ts';

export function AskMark({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false">
      <path d="M3 5.5A2.5 2.5 0 0 1 5.5 3h9A2.5 2.5 0 0 1 17 5.5v6a2.5 2.5 0 0 1-2.5 2.5H9l-4 3.5V14A2.5 2.5 0 0 1 3 11.5z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
      <path d="M7 11.5V9.5M10 11.5V6M13 11.5V8" stroke="var(--ask-mark, currentColor)" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

const about = (p: AskProject) => (p.docs === 0 ? 'No documents yet' : p.standing);

function Picker({ projects, current }: { projects: AskProject[] | undefined; current?: AskProject }) {
  const picked = useAsk((s) => s.picked);
  const error = useAsk((s) => s.projectsError);
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const host = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const id = useId();
  const shut = (back = true) => { setOpen(false); if (back) btn.current?.focus(); };
  const show = () => { setAt(Math.max(0, projects?.findIndex((p) => p.key === picked) ?? 0)); setOpen(true); };

  useEffect(() => {
    if (!open) return;
    list.current?.focus();
    const off = onEscape(() => shut());
    const out = (e: PointerEvent) => { if (!host.current?.contains(e.target as Node)) shut(false); };
    document.addEventListener('pointerdown', out);
    return () => { off(); document.removeEventListener('pointerdown', out); };
  }, [open]);
  useLayoutEffect(() => { if (open) list.current?.children[at]?.scrollIntoView({ block: 'nearest' }); }, [open, at]);

  const choose = (p: AskProject) => { pick(p.key); shut(); };
  const onKey = (e: KeyboardEvent) => {
    if (!projects?.length) return;
    const n = projects.length;
    const to = e.key === 'ArrowDown' ? (at + 1) % n : e.key === 'ArrowUp' ? (at - 1 + n) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (to >= 0) { e.preventDefault(); setAt(to); } else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(projects[at]); } else if (e.key === 'Tab') shut(false);
  };

  return (
    <div className="ask-pick" ref={host}>
      <button ref={btn} type="button" className="ask-pick-btn" aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? id : undefined} disabled={!projects?.length} data-testid="ask-project"
        aria-label={current ? `Project: ${current.name}, ${current.key}. ${about(current)}. Change project` : 'Choose a project'} onClick={() => (open ? shut() : show())}
        onKeyDown={(e) => { if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); show(); } }}>
        {current ? <><span className="id">{current.key}</span><span className="who"><b>{current.name}</b><span>{about(current)}</span></span></>
          : projects ? <span className="who"><b>{projects.length ? 'Choose a project' : 'There are no projects yet'}</b></span>
            : error ? <span className="who"><b>The projects could not be loaded</b></span>
              : <span className="who" role="status" aria-label="Loading the projects"><i className="sk" style={{ width: '55%' }} /><i className="sk" style={{ width: '75%' }} /></span>}
        <Icon name="chevronDown" size={14} />
      </button>
      {error && !projects && <div className="ask-strip-note red"><span>{error}</span><Button size="sm" onClick={() => void loadProjects()}>Try again</Button></div>}
      {open && projects && (
        <ul ref={list} id={id} className="ask-pick-list" role="listbox" tabIndex={-1} aria-label="Projects" aria-activedescendant={`${id}-${at}`} onKeyDown={onKey}>
          {projects.map((p, i) => (
            <li key={p.key} id={`${id}-${i}`} role="option" aria-selected={p.key === picked} className={i === at ? 'at' : ''} onPointerMove={() => setAt(i)} onClick={() => choose(p)}>
              <span className="id">{p.key}</span><span className="who"><b>{p.name}</b><span>{about(p)}</span></span>{p.key === picked && <Icon name="check" size={14} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Header({ titleId, appKey, phone, canClear, onCleared }: { titleId: string; appKey?: string; phone: boolean; canClear: boolean; onCleared: () => void }) {
  const { projects, picked, wide, running, hintOff } = useAsk();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const yes = useRef<HTMLButtonElement>(null);
  const current = projects?.find((p) => p.key === picked);
  const other = appKey && appKey !== picked && hintOff !== appKey ? projects?.find((p) => p.key === appKey) : undefined;

  useEffect(() => setAsking(false), [picked]);
  useEffect(() => { if (!asking) return; yes.current?.focus(); return onEscape(() => { setAsking(false); onCleared(); }); }, [asking]); // eslint-disable-line react-hooks/exhaustive-deps
  const clear = async () => {
    if (!picked) return;
    setBusy(true);
    const problem = await newChat(picked);
    setBusy(false); setAsking(false);
    if (problem) toast(`The conversation could not be cleared. ${problem}`, 'red');
    onCleared();
  };

  return (
    <header className="ask-head">
      <div className="ask-top">
        <AskMark />
        <h2 id={titleId}>Ask Forge</h2>
        <span className={`ask-live ${running ? 'busy' : ''}`} aria-hidden="true" />
        <span className="spacer" />
        <Button size="sm" variant="ghost" icon="trash" disabled={!canClear || asking} title={canClear ? 'Clear this conversation and start again' : 'There is nothing to clear yet'} onClick={() => setAsking(true)}>Clear chat</Button>
        {!phone && <Button size="sm" variant="ghost" iconOnly icon={wide ? 'minimize' : 'maximize'} aria-label={wide ? 'Make the chat narrower' : 'Make the chat wider'} onClick={() => setWide(!wide)} />}
        <Button size="sm" variant="ghost" iconOnly icon="close" aria-label="Close Ask Forge" onClick={closeAsk} />
      </div>
      <Picker projects={projects} current={current} />
      {asking && (
        <div className="ask-strip-note" role="group" aria-label="Clear the chat">
          <span>Clear your conversation about {current?.name ?? picked}?</span>
          <Button ref={yes} size="sm" variant="danger" disabled={busy} onClick={() => void clear()}>{busy ? 'Clearing…' : 'Clear it'}</Button>
          <Button size="sm" onClick={() => { setAsking(false); onCleared(); }}>Keep it</Button>
        </div>
      )}
      {other && !asking && (
        <div className="ask-strip-note">
          <span>You are looking at another project.</span>
          <Button size="sm" onClick={() => pick(other.key)} title={`Ask about ${other.name}`}><span className="ellipsis">Switch to {other.name}</span></Button>
          <Button size="sm" variant="ghost" iconOnly icon="close" aria-label="Keep the current project" onClick={() => useAsk.setState({ hintOff: other.key })} />
        </div>
      )}
    </header>
  );
}
