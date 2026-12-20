// "Watch it split" (#/p/KEY/backlog/split/REQ-xxx): one requirement on top and the stories behind it as cards with
// five readiness lights, joined to it by short lines. A person regroups the work here (split a story by moving some
// acceptance criteria to a new one, merge two stories, move a story under another parent) and switches the level
// names to see the same backlog, and its Jira tree, in another team's words. Contract: shared/split.ts.
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { LevelNames, RequirementData } from '@shared/types.ts';
import type { NamingPreset, NamingPreview, SplitStory, SplitView as View } from '@shared/split.ts';
import { api, messageOf } from '../../api/client.ts';
import { useProject } from '../../store/project.ts';
import { can, useRole, whyNot } from '../../store/session.ts';
import { toast } from '../../store/ui.ts';
import { useTrace } from '../../store/trace.ts';
import { useOnGraphChange, useRemoval } from '../../store/removal.ts';
import { Button, Field, PageHead, Segmented, Tag, plural } from '../../components/primitives.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import {
  CRUMB_SEP, LIGHT_MARK, LIGHT_NAME, LIGHT_WORD, PRESET_OPTIONS, crumbOf, criterionText, filterRequirements, levelWord, mergePreview, mergeProblem,
  mergeToast, moveTargets, moveToast, readiness, sameNames, splitPreview, splitProblem, splitToast, splitUndoToast, type CardPreview, type ReqOption,
} from './split-logic.ts';
import '../../styles/split.css';

/** The naming switch keeps its place while the person moves between requirements. */
let lastPreset: NamingPreset = 'project';
const FRESH_MS = 450;

export default function WatchItSplit() {
  const { key = '', item } = useParams();
  const nav = useNavigate();
  const role = useRole();
  const editReason = can.edit(role) ? undefined : whyNot.edit(role);
  const project = useProject((s) => s.project);
  const [reqs, setReqs] = useState<(ReqOption & { priority: string })[]>();
  const [view, setView] = useState<View>();
  const [err, setErr] = useState<string>();
  const [preset, setPresetState] = useState<NamingPreset>(lastPreset);
  const [preview, setPreview] = useState<NamingPreview>();
  const [splitting, setSplitting] = useState<SplitStory>();
  const [merging, setMerging] = useState<{ keep: string; absorb: string }>();
  const [savingNames, setSavingNames] = useState(false);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const seen = useRef<Set<string>>();
  const reqId = item ?? '';

  // the requirement list for the picker; with no requirement in the address, open the first
  useEffect(() => {
    api.graph.nodes<RequirementData>(key, { kind: 'requirement' })
      .then((n) => {
        const list = n.filter((r) => r.status !== 'retired').map((r) => ({ id: r.id, statement: r.data.statement ?? r.title, priority: r.data.priority }))
          .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
        setReqs(list);
        if (!item && list[0]) nav(`/p/${key}/backlog/split/${list[0].id}`, { replace: true });
      })
      .catch((e) => setErr(messageOf(e)));
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const show = useCallback((v: View) => {
    // cards that were not on the screen before get a short entrance
    const before = seen.current;
    const ids = new Set(v.stories.map((s) => s.id));
    if (before) {
      const added = [...ids].filter((id) => !before.has(id));
      if (added.length) { setFresh(new Set(added)); window.setTimeout(() => setFresh(new Set()), FRESH_MS); }
    }
    seen.current = ids;
    setView(v);
  }, []);

  const load = useCallback(async () => {
    if (!reqId) return;
    try { setErr(undefined); show(await api.split.view(key, reqId)); } catch (e) { setErr(messageOf(e)); }
  }, [key, reqId, show]);
  useEffect(() => { seen.current = undefined; setView(undefined); void load(); }, [load]);
  useOnGraphChange(() => { void load(); });

  const loadNames = useCallback(async () => {
    if (!reqId) return;
    try { setPreview(await api.split.previewNames(key, { preset, reqId })); } catch { setPreview(undefined); }
  }, [key, reqId, preset]);
  useEffect(() => { void loadNames(); }, [loadNames]);
  const setPreset = (p: NamingPreset) => { lastPreset = p; setPresetState(p); };

  const names: LevelNames = (preset === 'project' ? undefined : preview?.names) ?? view?.names ?? preview?.names ?? { l0: 'Parent Epic', l1: 'Epic', l2: 'Feature', l3: 'Story', l4: 'Sub-task' };
  const storyWord = levelWord(names, 3).toLowerCase();

  /** After a change: show the new view, refresh the names and tell other screens. */
  const after = useCallback((v: View, ids: string[]) => {
    show(v);
    void loadNames();
    useTrace.getState().invalidate();
    useRemoval.getState().changed(ids);
  }, [show, loadNames]);

  const doMove = useCallback(async (s: SplitStory, parent: string, undo?: boolean) => {
    const from = s.parent?.id;
    try {
      const v = await api.split.move(key, s.id, { parent }, reqId);
      after(v, [s.id, parent, ...(from ? [from] : [])]);
      if (undo) { toast(`Moved ${s.id} back under ${parent}.`, 'green'); return; }
      const back = v.stories.find((x) => x.id === s.id);
      const canUndo = !!from && !!back;
      toast(moveToast(s.id, parent), 'green', canUndo ? { label: 'Undo', run: () => { void doMove(back!, from!, true); } } : undefined);
    } catch (e) { toast(messageOf(e), 'red'); }
  }, [key, reqId, after]);

  const doMerge = useCallback(async (keep: string, absorb: string, title?: string) => {
    try {
      const r = await api.split.merge(key, { keep, absorb, ...(title ? { title } : {}) }, reqId);
      after(r.view, [keep, absorb]);
      setMerging(undefined);
      toast(mergeToast(r), 'green', { label: 'Open removed items', run: () => nav(`/p/${key}/governance?tab=removed`) });
    } catch (e) { toast(messageOf(e), 'red'); }
  }, [key, reqId, after, nav]);

  const doSplit = useCallback(async (s: SplitStory, move: number[], title: string) => {
    try {
      const r = await api.split.split(key, s.id, { move, title }, reqId);
      after(r.view, [r.kept, r.created]);
      setSplitting(undefined);
      toast(splitToast(r), 'green', {
        label: 'Undo',
        run: () => {
          api.split.merge(key, { keep: r.kept, absorb: r.created }, reqId)
            .then((m) => { after(m.view, [r.kept, r.created]); toast(splitUndoToast(r), 'green'); })
            .catch((e) => toast(messageOf(e), 'red'));
        },
      });
    } catch (e) { toast(messageOf(e), 'red'); }
  }, [key, reqId, after]);

  const saveNames = async () => {
    if (!project) return;
    try {
      const p = await api.projects.update(key, { settings: { ...project.settings, levelNames: { ...names } } });
      useProject.setState({ project: p });
      setSavingNames(false);
      setPreset('project');
      await load();
      toast("Saved as this project's level names. Only the labels changed: the backlog and its links are as they were.", 'green');
    } catch (e) { toast(messageOf(e), 'red'); }
  };

  const head = (
    <PageHead eyebrow="Backlog" title="Watch it split"
      lede="One requirement and the real units of work behind it. Regroup the work here, or switch the level names to see the same backlog in another team's words."
      actions={<Button icon="split" onClick={() => nav(`/p/${key}/backlog`)}>Back to the backlog</Button>} />
  );

  if (err) return <>{head}<ErrorState title="This view could not be loaded" message={err} onRetry={load} /></>;
  if (reqs && !reqs.length) return <>{head}<Empty icon="split" title="No requirements yet" why="Approve the requirements on the Understand screen, then draft the backlog. The work behind each requirement shows here." /></>;
  if (!view || !reqs) return <>{head}<Loading label="Loading the work behind the requirement" /></>;

  const projectNames = view.names;
  const canSave = !editReason && preset !== 'project' && !sameNames(names, projectNames);
  const byId = new Map(view.stories.map((s) => [s.id, s]));

  return (
    <div className="ws">
      {head}
      <div className="ws-bar">
        <RequirementPicker reqs={reqs} current={view.requirement.id} onPick={(id) => nav(`/p/${key}/backlog/split/${id}`)} />
        <div className="ws-naming">
          <Segmented label="Level names" value={preset} onChange={setPreset} options={PRESET_OPTIONS} />
          {canSave && <Button size="sm" onClick={() => setSavingNames(true)}>Use these names for the project</Button>}
        </div>
      </div>

      <details className="ws-jira" open>
        <summary>In Jira</summary>
        {preview?.crumbs.length ? <p className="ws-jira-crumb small" data-testid="ws-jira-crumb">{preview.crumbs.join(CRUMB_SEP)}</p> : null}
        <ul className="list-plain small">{(preview?.jira ?? []).map((l) => <li key={l}>{l}</li>)}</ul>
        <p className="xsmall muted">{preset === 'project' ? "These are this project's names." : 'A preview: nothing is saved until someone uses these names for the project.'}</p>
      </details>

      <div className="ws-body">
        <div className="ws-tree">
          <section className="ws-req" aria-label={`Requirement ${view.requirement.id}`}>
            <div className="ws-req-head"><span className="id">{view.requirement.id}</span><span className={`pri pri-${view.requirement.priority}`}>{view.requirement.priority}</span></div>
            <p className="ws-statement">{view.requirement.statement}</p>
            {view.requirement.quote && view.requirement.quote !== view.requirement.statement && <blockquote className="ws-quote">{view.requirement.quote}</blockquote>}
          </section>
          <p className="ws-summary" data-testid="ws-summary">{view.summary}</p>
          {view.hints.map((h) => <p key={h} className="ws-hint small">{h}</p>)}
          {view.stories.length > 0 && <div className="ws-stem" aria-hidden="true" />}
          {view.stories.length === 0 ? (
            <Empty icon="split" title={`No ${storyWord} yet`} why="Nothing in the backlog carries this requirement. Draft the backlog stage again, or pick another requirement." />
          ) : (
            <ol className={`ws-cards ${view.stories.length === 1 ? 'one' : ''}`} aria-label={`The work behind ${view.requirement.id}`}>
              {view.stories.map((s) => (
                <StoryCard key={s.id} s={s} view={view} names={names} fresh={fresh.has(s.id)} editReason={editReason}
                  onSplit={() => setSplitting(s)} onMergeInto={(target) => setMerging({ keep: target, absorb: s.id })} onDropped={(from) => setMerging({ keep: s.id, absorb: from })} onMove={(p) => void doMove(s, p)}
                  onOpenReq={(id) => nav(`/p/${key}/backlog/split/${id}`)} />
              ))}
            </ol>
          )}
          {view.stories.length > 1 && !editReason && <p className="xsmall muted">Drag a card onto another to merge them, or use “Merge into…” on a card.</p>}
        </div>
      </div>

      {splitting && <SplitDialog s={splitting} storyWord={storyWord} onClose={() => setSplitting(undefined)} onSave={(move, title) => doSplit(splitting, move, title)} />}
      {merging && byId.get(merging.keep) && byId.get(merging.absorb) && (
        <MergeDialog keep={byId.get(merging.keep)!} absorb={byId.get(merging.absorb)!} onClose={() => setMerging(undefined)} onSave={(title) => doMerge(merging.keep, merging.absorb, title)} />
      )}
      <Dialog open={savingNames} onClose={() => setSavingNames(false)} title="Use these names for the project?"
        footer={<><Button onClick={() => setSavingNames(false)}>Cancel</Button><Button variant="primary" onClick={() => void saveNames()}>Use these names</Button></>}>
        <p className="small" style={{ marginTop: 0 }}>This changes labels only. The backlog, its links and the Jira mapping stay exactly as they are; the tree, the documents and the Jira export use the new words.</p>
        <dl className="ws-names">
          {(['l0', 'l1', 'l2', 'l3', 'l4'] as const).map((k, i) => <div key={k}><dt>Level {i}</dt><dd><s className="muted">{projectNames[k]}</s> {names[k]}</dd></div>)}
        </dl>
      </Dialog>
    </div>
  );
}

// ---------- the requirement picker ----------
function RequirementPicker({ reqs, current, onPick }: { reqs: (ReqOption & { priority: string })[]; current: string; onPick: (id: string) => void }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const hits = useMemo(() => filterRequirements(reqs, q), [reqs, q]);
  const pick = (id: string) => { setQ(''); setOpen(false); if (id !== current) onPick(id); };
  return (
    <div className="ws-pick" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false); }}>
      <label htmlFor="ws-find" className="small">Requirement</label>
      <input id="ws-find" className="input" type="search" placeholder={`${current}: find another by id or words`} value={q} autoComplete="off"
        role="combobox" aria-expanded={open && hits.length > 0} aria-controls="ws-find-list"
        onFocus={() => setOpen(true)} onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onKeyDown={(e) => { if (e.key === 'Enter' && hits[0]) { e.preventDefault(); pick(hits[0].id); } if (e.key === 'Escape') setOpen(false); }} />
      {open && hits.length > 0 && (
        <ul id="ws-find-list" className="ws-find-list" role="listbox" aria-label="Matching requirements">
          {hits.map((r) => (
            <li key={r.id} role="option" aria-selected={r.id === current}>
              <button type="button" onClick={() => pick(r.id)}><span className="id">{r.id}</span> {r.statement.length > 90 ? `${r.statement.slice(0, 90)}…` : r.statement}</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------- one story ----------
function StoryCard({ s, view, names, fresh, editReason, onSplit, onMergeInto, onDropped, onMove, onOpenReq }: {
  s: SplitStory; view: View; names: LevelNames; fresh: boolean; editReason?: string;
  onSplit: () => void; onMergeInto: (target: string) => void; onDropped: (from: string) => void; onMove: (parent: string) => void; onOpenReq: (id: string) => void;
}) {
  const [over, setOver] = useState(false);
  const crumb = crumbOf(s, names);
  const up = crumb.slice(0, -1);
  const others = view.stories.filter((x) => x.id !== s.id);
  const targets = moveTargets(view, s, names);
  const drag = !editReason && others.length > 0;
  const onDrop = (e: DragEvent) => {
    e.preventDefault(); setOver(false);
    const from = e.dataTransfer.getData('text/x-story');
    // the card dropped here merges into this one: this one is kept
    if (from && from !== s.id) onDropped(from);
  };
  return (
    <li className={`ws-card ${fresh ? 'fresh' : ''} ${over ? 'drop' : ''}`} data-story-id={s.id}
      draggable={drag} onDragStart={(e) => { e.dataTransfer.setData('text/x-story', s.id); e.dataTransfer.effectAllowed = 'move'; }}
      onDragOver={(e) => { if (drag && e.dataTransfer.types.includes('text/x-story')) { e.preventDefault(); setOver(true); } }}
      onDragLeave={() => setOver(false)} onDrop={onDrop}>
      <p className="ws-crumb" data-testid="ws-crumb">{up.length ? up.join(CRUMB_SEP) : `Not under a ${levelWord(names, 2).toLowerCase()} yet`}</p>
      <div className="ws-card-head">
        <span className="ws-level">{levelWord(names, 3)}</span>
        <span className="id">{s.id}</span>
        {s.edited && <Tag>edited</Tag>}
        <span className="spacer" />
        <span className="ws-pts num">{s.points ? plural(s.points, 'point') : 'no estimate'}</span>
      </div>
      <h3 className="ws-title">{s.title}</h3>
      <ul className="ws-lights" aria-label={`Readiness: ${readiness(s)}`}>
        {s.lights.map((l) => (
          <li key={l.key} className={`ws-light ${l.light}`} title={`${LIGHT_NAME[l.key]}: ${LIGHT_WORD[l.light]}`}>
            <span className="ws-dot" aria-hidden="true">{LIGHT_MARK[l.light]}</span>
            <span><span className="sr-only">{LIGHT_NAME[l.key]}, {LIGHT_WORD[l.light]}: </span>{l.label}</span>
          </li>
        ))}
      </ul>
      {s.alsoServes.length > 0 && (
        <div className="ws-also"><span className="xsmall muted">Also serves</span>{s.alsoServes.map((r) => <button key={r} type="button" className="ws-chip" onClick={() => onOpenReq(r)}>{r}</button>)}</div>
      )}
      <div className="ws-acts">
        <Button size="sm" icon="split" onClick={onSplit} disabledReason={editReason ?? (s.acceptance.length < 2 ? `${s.id} has only one acceptance criterion, so there is nothing to split.` : undefined)}>Split</Button>
        {others.length > 0 && (
          <select className="select ws-sel" aria-label={`Merge ${s.id} into another ${levelWord(names, 3).toLowerCase()}`} value="" disabled={!!editReason} title={editReason}
            onChange={(e) => { if (e.target.value) onMergeInto(e.target.value); }}>
            <option value="">Merge into…</option>
            {others.map((o) => <option key={o.id} value={o.id}>{o.id} · {o.title}</option>)}
          </select>
        )}
        {targets.length > 0 && (
          <select className="select ws-sel" aria-label={`Move ${s.id} under another ${levelWord(names, 2).toLowerCase()}`} value="" disabled={!!editReason} title={editReason}
            onChange={(e) => { if (e.target.value) onMove(e.target.value); }}>
            <option value="">Move under…</option>
            {targets.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
        )}
      </div>
    </li>
  );
}

// ---------- the split dialog ----------
function SplitDialog({ s, storyWord, onClose, onSave }: { s: SplitStory; storyWord: string; onClose: () => void; onSave: (move: number[], title: string) => Promise<void> }) {
  const [move, setMove] = useState<Set<number>>(new Set());
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const problem = splitProblem(s, move, title);
  const cards = splitPreview(s, move, title, storyWord);
  const toggle = (i: number) => setMove((m) => { const n = new Set(m); if (n.has(i)) n.delete(i); else n.add(i); return n; });
  return (
    <Dialog open onClose={onClose} wide title={`Split ${s.id}`} description={s.title}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabledReason={busy ? 'Saving…' : problem} onClick={async () => { setBusy(true); await onSave([...move].sort((a, b) => a - b), title.trim()); setBusy(false); }}>Save the split</Button></>}>
      <fieldset className="ws-ac">
        <legend className="small">Tick the acceptance criteria that move to the new {storyWord}</legend>
        {s.acceptance.map((a, i) => (
          <label key={i} className="ws-ac-row"><input type="checkbox" checked={move.has(i)} onChange={() => toggle(i)} /><span>{criterionText(a)}</span></label>
        ))}
      </fieldset>
      <Field label={`Title of the new ${storyWord}`} htmlFor="ws-new-title"><input id="ws-new-title" className="input" value={title} maxLength={255} onChange={(e) => setTitle(e.target.value)} /></Field>
      <p className="small" style={{ margin: '12px 0 6px', fontWeight: 500 }}>What you will get</p>
      <div className="ws-preview two">{cards.map((c) => <PreviewCard key={c.id} c={c} />)}</div>
      {problem && <p className="xsmall amber-text" role="status">{problem}</p>}
    </Dialog>
  );
}

// ---------- the merge dialog ----------
function MergeDialog({ keep, absorb, onClose, onSave }: { keep: SplitStory; absorb: SplitStory; onClose: () => void; onSave: (title?: string) => Promise<void> }) {
  const [title, setTitle] = useState(keep.title);
  const [busy, setBusy] = useState(false);
  const merged = mergePreview(keep, absorb, title);
  const problem = mergeProblem(keep, absorb);
  return (
    <Dialog open onClose={onClose} wide title={`Merge ${absorb.id} into ${keep.id}?`}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabledReason={busy ? 'Saving…' : problem} onClick={async () => { setBusy(true); await onSave(title.trim() && title.trim() !== keep.title ? title.trim() : undefined); setBusy(false); }}>Merge</Button></>}>
      <p className="small" style={{ marginTop: 0, fontWeight: 500 }}>The merged card</p>
      <div className="ws-preview"><PreviewCard c={merged} extra={merged.alsoServes.length ? `Serves also ${merged.alsoServes.join(', ')} · ${plural(merged.tests, 'test')}` : plural(merged.tests, 'test')} /></div>
      <Field label="Title" htmlFor="ws-merge-title"><input id="ws-merge-title" className="input" value={title} maxLength={255} onChange={(e) => setTitle(e.target.value)} /></Field>
      <p className="xsmall muted">There is no undo for a merge. {absorb.id} can be restored from Removed items on the Governance screen, but its links stay with {keep.id}.</p>
    </Dialog>
  );
}

function PreviewCard({ c, extra }: { c: CardPreview; extra?: string }) {
  return (
    <div className="ws-pcard">
      <div className="ws-card-head"><span className="id">{c.id}</span><span className="spacer" /><span className="xsmall muted">{plural(c.acceptance.length, 'criterion', 'criteria')}</span></div>
      <p className="ws-title">{c.title}</p>
      {c.acceptance.length ? <ul className="ws-pac">{c.acceptance.map((a, i) => <li key={i}>{criterionText(a)}</li>)}</ul> : <p className="xsmall amber-text">No acceptance criteria.</p>}
      {extra && <p className="xsmall muted" style={{ margin: 0 }}>{extra}</p>}
      <p className="xsmall muted" style={{ margin: 0 }}>{c.note}</p>
    </div>
  );
}
