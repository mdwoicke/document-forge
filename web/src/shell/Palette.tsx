// Command palette (Ctrl+K): go to any stage, screen or document; find any item by id or text; run the
// current screen's actions and the global ones.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRailFolded, useSourceFolded } from '../present/store.ts';
import { useNavigate, useParams } from 'react-router-dom';
import type { DocMeta, GraphNode } from '@shared/types.ts';
import { api } from '../api/client.ts';
import { STAGES, stageOfKind } from '../lib/stages.ts';
import { useUi } from '../store/ui.ts';
import { useTrace } from '../store/trace.ts';
import { useSession } from '../store/session.ts';
import { Icon, type IconName } from '../components/Icon.tsx';
import { useBack } from './navigation.ts';

interface Cmd { id: string; group: string; label: string; hint?: string; icon: IconName; disabled?: string; run(): void }

export function Palette() {
  const open = useUi((s) => s.paletteOpen);
  if (!open) return null;
  return <PaletteBody />;
}

function PaletteBody() {
  const nav = useNavigate();
  const { key } = useParams();
  const ui = useUi();
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const [nodes, setNodes] = useState<GraphNode[]>([]);
  const [docTypes, setDocTypes] = useState<DocMeta[]>([]);
  const list = useRef<HTMLUListElement>(null);
  const back = useBack();
  const close = () => ui.set({ paletteOpen: false });

  useEffect(() => { if (key) api.documents.types().then(setDocTypes).catch(() => setDocTypes([])); }, [key]);
  useEffect(() => {
    if (!key || q.trim().length < 2) { setNodes([]); return; }
    const t = window.setTimeout(() => api.graph.nodes(key, { q: q.trim() }).then((n) => setNodes(n.slice(0, 12))).catch(() => setNodes([])), 140);
    return () => clearTimeout(t);
  }, [q, key]);

  // while presenting, the panels follow the presentation's own folded state, not the saved one
  const sourceFolded = useSourceFolded();
  const railFolded = useRailFolded();
  const cmds = useMemo<Cmd[]>(() => {
    const out: Cmd[] = [];
    for (const a of Object.values(ui.actions)) if (!a.id.startsWith('source.')) out.push({ id: `a-${a.id}`, group: 'Actions', label: a.label, hint: a.hint, icon: a.id === 'approve' ? 'check' : 'play', disabled: a.disabledReason, run: a.run });
    if (key) for (const s of STAGES) out.push({ id: `s-${s.id}`, group: 'Stages', label: `${s.n}. ${s.label}`, hint: s.key, icon: 'arrowRight', run: () => nav(`/p/${key}/${s.id}`) });
    if (key) {
      out.push({ id: 'g-home', group: 'Go to', label: 'Home: what waits on you, by role', icon: 'users', run: () => nav(`/p/${key}/home`) });
      out.push({ id: 'g-story', group: 'Go to', label: 'Storyboard: play the project stage by stage', icon: 'play', run: () => nav(`/p/${key}/storyboard`) });
      out.push({ id: 'g-questions', group: 'Go to', label: 'Questions: what the project is waiting on, by role, and for how long', icon: 'question', run: () => nav(`/p/${key}/questions`) });
      out.push({ id: 'g-share', group: 'Go to', label: 'Share: packs for the people who must answer, and their replies', icon: 'users', run: () => nav(`/p/${key}/share`) });
      out.push({ id: 'g-change', group: 'Go to', label: 'Change: new source versions and their ripple', icon: 'change', run: () => nav(`/p/${key}/change`) });
      out.push({ id: 'g-decisions', group: 'Go to', label: 'Decisions: what meetings settled, to accept or dismiss', icon: 'thread', run: () => nav(`/p/${key}/decisions`) });
      out.push({ id: 'g-traceability', group: 'Go to', label: 'Traceability: every requirement, its stories and tests, and what is missing', icon: 'network', run: () => nav(`/p/${key}/traceability`) });
      out.push({ id: 'g-objectives', group: 'Go to', label: 'Objectives: how far each business objective has got', icon: 'growUp', run: () => nav(`/p/${key}/objectives`) });
      out.push({ id: 'g-gov', group: 'Go to', label: 'Governance: audit log, agent cards, evaluations', icon: 'governance', run: () => nav(`/p/${key}/governance`) });
      out.push({ id: 'g-removed', group: 'Go to', label: 'Removed items: restore what was removed', icon: 'restore', run: () => nav(`/p/${key}/governance?tab=removed`) });
    }
    if (back.target) out.push({ id: 'g-back', group: 'Go to', label: `Go back to ${back.target.name}`, hint: 'Alt ←', icon: 'arrowLeft', run: back.run });
    out.push({ id: 'g-projects', group: 'Go to', label: 'All projects', icon: 'menu', run: () => nav('/projects') });
    out.push({ id: 'g-settings', group: 'Go to', label: 'Settings', icon: 'gear', run: () => nav('/settings') });
    if (key) for (const d of docTypes) out.push({ id: `d-${d.type}`, group: 'Documents', label: d.title, hint: d.group, icon: 'doc', run: () => nav(`/p/${key}/documents/${d.type}`) });
    out.push({ id: 'x-theme', group: 'Actions', label: `Switch to the ${ui.theme === 'dark' ? 'light' : 'dark'} theme`, icon: ui.theme === 'dark' ? 'sun' : 'moon', run: ui.toggleTheme });
    if (key) out.push({ id: 'x-source', group: 'Actions', label: sourceFolded ? 'Open the source panel' : 'Fold the source panel', hint: ']', icon: 'panelRight', run: () => ui.toggleSource() });
    if (key) out.push({ id: 'x-rail', group: 'Actions', label: railFolded ? 'Expand the stage list' : 'Collapse the stage list', hint: '[', icon: 'panelLeft', run: () => ui.toggleRail() });
    if (useTrace.getState().focusId) out.push({ id: 'x-clear', group: 'Actions', label: 'Clear the trace', hint: 'Esc', icon: 'close', run: () => useTrace.getState().clear() });
    out.push({ id: 'x-help', group: 'Actions', label: 'Keyboard shortcuts', hint: '?', icon: 'keyboard', run: () => ui.set({ helpOpen: true }) });
    out.push({ id: 'x-out', group: 'Actions', label: 'Sign out', icon: 'logout', run: () => void useSession.getState().logout() });
    return out;
  }, [ui.actions, ui.theme, sourceFolded, railFolded, key, docTypes, back.target?.name, back.run]); // eslint-disable-line react-hooks/exhaustive-deps

  const ql = q.trim().toLowerCase();
  const shown: Cmd[] = [
    ...nodes.map<Cmd>((n) => ({ id: `n-${n.id}`, group: 'Items', label: `${n.id}  ${n.title}`, hint: n.kind, icon: n.assumption ? 'question' : 'thread',
      run: () => { nav(`/p/${key}/${stageOfKind(n.kind)}`); void useTrace.getState().select(n.id, { kind: n.kind, title: n.title, assumption: n.assumption }); } })),
    ...(ql ? cmds.filter((c) => (c.label + ' ' + (c.hint ?? '') + ' ' + c.group).toLowerCase().includes(ql)) : cmds),
  ].slice(0, 60);
  const pick = (c?: Cmd) => { if (!c) return; if (c.disabled) { ui.toast(c.disabled, 'neutral'); return; } close(); c.run(); };

  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [i]);

  let lastGroup = '';
  return (
    <div className="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="palette" role="dialog" aria-label="Command palette">
        <input autoFocus aria-label="Search commands, stages, documents and items" placeholder="Go to a stage, find REQ-014, or type an action…" value={q}
          role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant={shown[i] ? `pal-${shown[i].id}` : undefined}
          onChange={(e) => { setQ(e.target.value); setI(0); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setI((i + 1) % Math.max(1, shown.length)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setI((i - 1 + shown.length) % Math.max(1, shown.length)); }
            else if (e.key === 'Enter') { e.preventDefault(); pick(shown[i]); }
            else if (e.key === 'Escape') { e.preventDefault(); close(); }
          }} />
        <ul id="palette-list" role="listbox" ref={list} aria-label="Results">
          {shown.map((c, k) => {
            const head = c.group !== lastGroup ? (lastGroup = c.group) : null;
            return [
              head && <li key={`g-${c.group}`} className="grp eyebrow" role="presentation">{head}</li>,
              <li key={c.id} id={`pal-${c.id}`} role="option" data-move-id={c.group === 'Items' ? c.id.slice(2) : undefined} data-move-title={c.group === 'Items' ? c.label.slice(c.id.length) : undefined} aria-selected={k === i} aria-disabled={!!c.disabled} onMouseEnter={() => setI(k)} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(c)}>
                <Icon name={c.icon} /><span className="lbl">{c.label}</span>{c.disabled ? <span className="hint">{c.disabled.length > 48 ? 'not allowed' : c.disabled}</span> : c.hint && <span className="hint">{c.hint}</span>}
              </li>,
            ];
          })}
          {!shown.length && <li className="empty" role="presentation">Nothing matches “{q}”. Try a stage name, a document, or an id such as REQ-014.</li>}
        </ul>
        <div className="foot"><span><kbd className="kbd">↑</kbd> <kbd className="kbd">↓</kbd> move</span><span><kbd className="kbd">Enter</kbd> choose</span><span><kbd className="kbd">Esc</kbd> close</span></div>
      </div>
    </div>
  );
}
