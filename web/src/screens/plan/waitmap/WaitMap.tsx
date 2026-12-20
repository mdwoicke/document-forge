// Plan > Who waits on whom: what waits on what (stories, organisations, systems, roles, dated deliveries, questions), where each link
// comes from, and what has moved since the plan a person saved. Top to bottom: how to read it, the saved plan it is
// compared with, the page in short, the alerts, the map or the list, and the suggestions. Slack, the critical path and go-live are the
// planner's own figures, sent by the server; nothing on this screen works them out. A write answers with the whole map,
// so the screen always shows what the server holds. There is no live feed: the page says when it was worked out.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import type { MapLink, SlipAlert, SlipKind, WaitMap as WaitMapData } from '@shared/waitmap.ts';
import { api, ApiError, messageOf } from '../../../api/client.ts';
import { Icon } from '../../../components/Icon.tsx';
import { Button, Segmented } from '../../../components/primitives.tsx';
import { Empty, ErrorState, Loading } from '../../../components/states.tsx';
import { useProject } from '../../../store/project.ts';
import { useOnGraphChange, useRemoval } from '../../../store/removal.ts';
import { can, useRole } from '../../../store/session.ts';
import { toast } from '../../../store/ui.ts';
import { download } from '../../documents/DocumentsScreen.tsx';
import { Alerts } from './Alerts.tsx';
import { AddLinkDialog, ConfirmDialog, DateDialog, MessageDialog, TextDialog } from './Dialogs.tsx';
import { GroupMap, Short, type Spot } from './GroupMap.tsx';
import { LinkTable } from './LinkTable.tsx';
import { Fold, LinkLine, type Act } from './parts.tsx';
import { useSlips, waitmapApi } from './waitmap-api.ts';
import {
  ackRule, BASIS, baselineText, basisWord, clockText, dayText, indexMap, NO_FILTERS, planSignature, plural, restNotes, ruleWord, SLIP, suggestionGroups,
  type Filters, type Lens, type MapIndex, type SuggestionGroup, type ViewMode,
} from './waitmap-logic.ts';
import '../../../styles/waitmap.css';

const VIEW_KEY = 'forge.waitmap.view';
const savedView = (): ViewMode => { try { return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'map'; } catch { return 'map'; } };

type Ask =
  | { kind: 'baseline' } | { kind: 'add' } | { kind: 'ack'; alert: SlipAlert } | { kind: 'message'; text: string }
  | { kind: 'dismiss' | 'remove' | 'date' | 'backlog'; link: MapLink; /** The id of the second fact to take back, when the pair is told more than one way. */ also?: string } | { kind: 'bulk'; group: SuggestionGroup };

export function WaitMap() {
  const { key = '' } = useParams();
  const [params] = useSearchParams();
  const role = useRole();
  const signature = useProject((s) => planSignature(s.key, s.project?.settings, s.stages));
  const [data, setData] = useState<WaitMapData>();
  const [err, setErr] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ask, setAskState] = useState<Ask>();
  // what the server refused in the dialog that is open, shown beside the field it is about
  const [refused, setRefused] = useState<string>();
  const setAsk = (a?: Ask) => { setRefused(undefined); setAskState(a); };
  const [view, setViewState] = useState<ViewMode>(savedView);
  const [lens, setLensState] = useState<Lens>('epic');
  const [spot, setSpot] = useState<Spot>({});
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const host = useRef<HTMLDivElement>(null);
  const asked = useRef(0);
  const ownWrite = useRef(false);

  const load = useCallback(async () => {
    const mine = ++asked.current;
    setErr(undefined); setLoading(true);
    try { const m = await waitmapApi.get(key); if (mine === asked.current) setData(m); return true; }
    catch (e) { if (mine === asked.current) setErr(messageOf(e)); return false; }
    finally { if (mine === asked.current) setLoading(false); }
  }, [key]);
  // opening the page reads the count again too, so the tab and the page say the same
  useEffect(() => { setData(undefined); setSpot({}); setFilters(NO_FILTERS); useSlips.getState().load(key); void load(); }, [load, key]);
  // a stage that ran or sprint settings that were saved move the plan this is read from
  const seen = useRef<string>();
  useEffect(() => { const before = seen.current; seen.current = signature; if (before && signature && before !== signature) void load(); }, [signature, load]);
  useOnGraphChange(() => { if (ownWrite.current) { ownWrite.current = false; return; } void load(); });

  const ix = useMemo(() => (data ? indexMap(data) : undefined), [data]);
  const wanted = params.get('item') ?? undefined;
  const arrived = useRef<string>();
  // a link from the Questions page or a copied address opens its alert, or the item when it has none
  useEffect(() => {
    if (!data || !ix || !wanted || arrived.current === wanted) return;
    arrived.current = wanted;
    const a = data.alerts.find((x) => x.itemId === wanted && !x.ack);
    if (a) window.setTimeout(() => focusOn(`[data-alert="${CSS.escape(a.key)}"]`), 50);
    else if (ix.item.has(wanted)) showItem(wanted);
  }, [data, ix, wanted]); // eslint-disable-line react-hooks/exhaustive-deps

  const focusOn = (sel: string) => {
    const el = host.current?.querySelector<HTMLElement>(sel);
    el?.focus(); el?.scrollIntoView({ block: 'nearest' });
    return !!el;
  };
  const setView = (v: ViewMode) => { setViewState(v); try { localStorage.setItem(VIEW_KEY, v); } catch { /* private mode */ } };
  const setLens = (l: Lens) => { setLensState(l); setSpot({}); setFilters((f) => ({ ...f, group: 'all' })); };
  const showItem = (id: string) => { setView('map'); setSpot({ item: id }); window.setTimeout(() => host.current?.querySelector('[data-testid="wait-map-item"]')?.scrollIntoView({ block: 'start' }), 60); };

  /** Run a change, show the map the server sends back, say what happened, and tell the other screens in this tab. */
  const act = async (run: () => Promise<WaitMapData>, done: string | ((m: WaitMapData) => string), ids: string[], after?: string): Promise<boolean> => {
    setBusy(true); setRefused(undefined);
    const mine = ++asked.current;
    try {
      const m = await run();
      if (mine === asked.current) { setData(m); setErr(undefined); setLoading(false); }
      ownWrite.current = true;
      useRemoval.getState().changed(ids);
      setAsk(undefined);
      toast(typeof done === 'string' ? done : done(m), 'green');
      // the button that was pressed may have gone: the keyboard stays on the same link, or goes to the section's heading
      window.setTimeout(() => {
        const row = after && host.current?.querySelector<HTMLElement>(`[data-link="${CSS.escape(after)}"]`);
        const el = row ? (row.closest<HTMLElement>('tr') ?? row) : host.current?.querySelector<HTMLElement>(after === 'alerts' ? '#wm-alerts-h' : '#wm-what-h');
        if (el?.checkVisibility() && (!document.activeElement || document.activeElement === document.body)) el.focus();
      }, 60);
      return true;
    } catch (e) {
      // a typed name or date that was refused stays in the dialog, so it can be corrected
      if (e instanceof ApiError && (ask?.kind === 'add' || ask?.kind === 'date') && (e.status === 400 || e.status === 409)) {
        setRefused(messageOf(e));
        if (e.status === 409) void load();
        return false;
      }
      // the page was out of date: show it as it is now
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
        setAsk(undefined);
        useSlips.getState().load(key, true);
        await load();
        toast(ask?.kind === 'ack' && e.status === 409 ? 'This alert changed after you opened the page: the item moved, or other work waits on it now. Nothing was acknowledged. Read the alert as it is now.' : messageOf(e), 'amber');
      } else toast(messageOf(e), 'red');
      return false;
    } finally { setBusy(false); }
  };

  if (err && !data) return <div data-testid="wait-map"><ErrorState compact title="What waits on what could not be worked out" message={err} onRetry={load} /></div>;
  if (!data || !ix) return <div data-testid="wait-map"><Loading lines={6} label="Working out what waits on what" /></div>;

  const decide = can.decide(role);
  const edit = can.edit(role);
  const name = (id: string) => { const i = ix.item.get(id); return i && i.kind !== 'story' && i.kind !== 'question' ? i.title : id; };
  const says = (l: MapLink) => `${name(l.waiting)} waiting on ${name(l.on)}`;
  const acts: Act = {
    may: { decide, edit }, busy,
    confirm: (l) => void act(() => waitmapApi.link(key, 'confirm', l.id), `Confirmed: ${says(l)}. It counts from now on.`, [l.waiting], l.id),
    reopen: (l, also) => void act(() => waitmapApi.link(key, 'reopen', also ?? l.id), also ? `The suggestion about ${says(l)} is open again. The link itself still counts.` : `${says(l)} is a suggestion again.`, [l.waiting], l.id),
    dismiss: (l) => setAsk({ kind: 'dismiss', link: l }), remove: (l, also) => setAsk({ kind: 'remove', link: l, also }),
    changeDate: (l) => setAsk({ kind: 'date', link: l }), addToBacklog: (l) => setAsk({ kind: 'backlog', link: l }),
  };
  const copy = async (a: SlipAlert) => {
    try { await navigator.clipboard.writeText(a.message); toast('Message copied. Paste it into an email or a chat and send it yourself.', 'green'); }
    catch { setAsk({ kind: 'message', text: a.message }); }
  };
  const reload = () => { useSlips.getState().load(key, true); void load().then((ok) => ok && toast('Worked out again.', 'green')); };
  const suggestions = suggestionGroups(data);
  const notes = restNotes(data);
  const close = () => setAsk(undefined);

  return (
    <div className="stack wm" data-testid="wait-map" ref={host}>
      <div className="wm-top">
        <p className="wm-lead">What waits on what in this project, and what has moved since the plan was saved.</p>
        <div className="row wrap">
          <span className="xsmall muted" data-testid="wait-worked-out">Worked out at {clockText(data.generatedAt)}</span>
          <Button size="sm" icon="refresh" disabled={loading} onClick={reload}>{loading ? 'Reading' : 'Reload'}</Button>
          <Button size="sm" icon="doc" onClick={() => download(waitmapApi.csvUrl(key), 'Who waits on whom CSV')}>Export CSV</Button>
        </div>
      </div>
      {err && <p className="small wm-note" role="alert"><Icon name="alert" /> The page could not be read again, so it shows what it had. {err}</p>}
      <HowToRead rule={ackRule(data)} />
      <BaselineBar map={data} edit={edit} decide={decide} busy={busy} onSave={() => setAsk({ kind: 'baseline' })}
        onJira={() => { let said = ''; void act(() => waitmapApi.readJira(key).then((r) => { said = r.message; return r.map; }), () => said || 'Jira was read.', []); }} />
      {!decide && <p className="small muted" data-testid="wait-viewer">You can read and copy everything here. A reviewer, author or admin decides about links and acknowledges alerts; an author or admin saves the baseline.</p>}

      {data.totals.stories > 0 && <Short map={data} ix={ix} lens={lens} onShow={showItem} />}
      <Alerts map={data} ix={ix} decide={decide} busy={busy} onCopy={copy} onAck={(a) => setAsk({ kind: 'ack', alert: a })} onShow={showItem} highlight={wanted} />

      {!data.totals.stories ? (
        <Empty icon="network" title="There are no stories yet" why="What waits on what appears once the Backlog stage has stories. Run it, then come back here." />
      ) : (
        <section className="stack" aria-labelledby="wm-what-h">
          <div className="row wrap wm-bar">
            <h3 id="wm-what-h" tabIndex={-1}>What waits on what</h3>
            <span className="small muted" data-testid="wait-totals">{plural(data.totals.counted, 'link')} counted, {plural(data.totals.suggested, 'suggestion')} not counted</span>
            <span className="spacer" />
            <Segmented label="Group by" value={lens} onChange={setLens} options={[{ value: 'epic', label: 'By epic' }, { value: 'system', label: 'By system' }]} />
            <Segmented label="Show as" value={view} onChange={setView} options={[{ value: 'map', label: 'Overview' }, { value: 'list', label: 'List' }]} />
            {decide && <Button size="sm" icon="plus" onClick={() => setAsk({ kind: 'add' })}>Add a link</Button>}
          </div>
          {!data.links.length && <p className="small">Nothing waits on anything yet: the backlog has no dependencies, and no organisation, system, role, dated delivery or blocking question was found.</p>}
          {view === 'map' ? <GroupMap map={data} ix={ix} lens={lens} spot={spot} setSpot={setSpot} act={acts} /> : <LinkTable map={data} ix={ix} lens={lens} act={acts} filters={filters} setFilters={setFilters} />}
        </section>
      )}

      {suggestions.length > 0 && <Suggestions groups={suggestions} total={data.totals.suggested} ix={ix} act={acts} onBulk={(group) => setAsk({ kind: 'bulk', group })} />}
      {notes.length > 0 && <ul className="list-plain wm-notes xsmall muted">{notes.map((n) => <li key={n}>{n}</li>)}</ul>}

      {ask?.kind === 'baseline' && (
        <TextDialog title="Save the plan as the baseline" label="Note (optional)" hint="For example: agreed at the December review." button="Save the baseline" busy={busy} onClose={close}
          onSave={(note) => void act(() => waitmapApi.saveBaseline(key, note || undefined), 'Baseline saved. From now on this page shows what moves after it.', [], 'alerts')}>
          <p>The sprint forecast of every story, the delivery dates and the questions that hold work are kept as they are now. From then on this page compares the plan with them.</p>
          {data.baseline && <p><b>Alerts that compare with the baseline are cleared</b>, acknowledged or not, because nothing has moved since the new baseline. Alerts that compare with the plan itself (a question past its latest safe date, a Jira due date after its sprint, a story not done after its sprint) stay until the plan or the answer changes. The earlier baseline stays in the list but is no longer compared with.</p>}
        </TextDialog>
      )}
      {ask?.kind === 'ack' && (
        <TextDialog title="Acknowledge this alert" description={ask.alert.what} label="Note (optional)" hint="For example: told the courier. Do not name people." button="Acknowledge" busy={busy} onClose={close}
          onSave={(note) => void act(() => waitmapApi.ack(key, { key: ask.alert.key, fingerprint: ask.alert.fingerprint, ...(note ? { note } : {}) }), 'Acknowledged. It is in the Acknowledged list.', [ask.alert.itemId], 'alerts')}>
          <p>It leaves the count of open alerts and moves to the Acknowledged list, with your role and the date.</p>
          <p className="small muted">{ackRule(data)}</p>
        </TextDialog>
      )}
      {ask?.kind === 'message' && <MessageDialog text={ask.text} onClose={close} />}
      {ask?.kind === 'dismiss' && (
        <TextDialog title="Dismiss this suggestion" description={says(ask.link)} label="Why is this not a real dependency?" button="Dismiss" required busy={busy} onClose={close}
          onSave={(reason) => void act(() => waitmapApi.link(key, 'dismiss', ask.link.id, reason), `Dismissed: ${says(ask.link)}.`, [ask.link.waiting], ask.link.id)} />
      )}
      {ask?.kind === 'remove' && (
        <ConfirmDialog title="Remove this link?" button="Remove" busy={busy} onClose={close} onYes={() => void act(() => waitmapApi.link(key, 'remove', ask.also ?? ask.link.id), ask.also ? `Removed what a person added. ${says(ask.link)} still counts.` : `Removed: ${says(ask.link)}.`, [ask.link.waiting], ask.also ? ask.link.id : undefined)}>
          {ask.also ? <p>Only what a person added goes. {says(ask.link)} stays on the map and still counts, because it is also there as: {basisWord(ask.link).toLowerCase()}.</p>
            : <p>{says(ask.link)} was added by a person. It leaves the map and raises no more alerts.</p>}
        </ConfirmDialog>
      )}
      {ask?.kind === 'date' && ix.item.get(ask.link.on) && (
        <DateDialog item={ix.item.get(ask.link.on)!} refused={refused} busy={busy} onClose={close}
          onSave={(date, reason) => void act(() => waitmapApi.setDate(key, ask.link.id, { date, reason }), `Date changed to ${dayText(date)}.`, [ask.link.waiting], ask.link.id)} />
      )}
      {ask?.kind === 'backlog' && (
        <ConfirmDialog title="Add this dependency to the backlog?" button="Add to the backlog" busy={busy} onClose={close}
          onYes={() => void act(async () => {
            await api.graph.addEdge(key, { from: ask.link.waiting, to: ask.link.on, type: 'depends-on' });
            void useProject.getState().refreshStages();
            return waitmapApi.get(key);
          }, `Added to the backlog: ${says(ask.link)}. The sprint forecast was worked out again.`, [ask.link.waiting, ask.link.on], `depends-on:${ask.link.waiting}>${ask.link.on}`)}>
          <p><b>The sprint forecast will change.</b> {ask.link.waiting} will be forecast in the same sprint as {ask.link.on} or a later one, so it can move later, and so can everything that waits on it. Go-live can move too.</p>
          <p className="small muted">You can take the dependency off again on the Backlog screen.</p>
        </ConfirmDialog>
      )}
      {ask?.kind === 'bulk' && (
        <ConfirmDialog title={`Confirm ${plural(ask.group.links.length, 'suggestion')}?`} button="Confirm all" busy={busy} onClose={close}
          onYes={() => void act(() => waitmapApi.bulkConfirm(key, ask.group.rule, ask.group.on), (m) => {
            // the server says how many it confirmed and how many it left out; what is left for another reason is counted here
            const left = m.links.filter((l) => l.state === 'suggested' && l.rule === ask.group.rule && l.on === ask.group.on).length - (m.bulk?.skipped ?? 0);
            return `${m.bulk?.message ?? 'Confirmed.'}${left > 0 ? ` ${left} still ${left === 1 ? 'needs' : 'need'} a person to read ${left === 1 ? 'it' : 'them'}.` : ''}`;
          }, ask.group.links.map((l) => l.waiting))}>
          <p>Every suggestion that something waits on {name(ask.group.on)} ({ruleWord(ask.group.rule).toLowerCase()}) becomes a counted link. You can still reopen one afterwards.</p>
        </ConfirmDialog>
      )}
      {ask?.kind === 'add' && (
        <AddLinkDialog map={data} refused={refused} busy={busy} onClose={close} onSave={(waiting, on, reason) => void act(() => waitmapApi.addLink(key, { waiting, on, reason }), `Link added for ${waiting}.`, [waiting])} />
      )}
    </div>
  );
}

// ---------- how to read this ----------
function HowToRead({ rule }: { rule: string }) {
  const { key = '' } = useParams();
  return (
    <Fold title="How to read this" testid="wait-how">
      <p className="small">The documents name systems, roles and outside organisations. They do not say which team builds which story, so this map shows what waits on what, not who sits where.</p>
      <p className="small">Slack, the critical path and go-live come from <Link to={`/p/${key}/plan?tab=deps`}>Dependencies</Link> and <Link to={`/p/${key}/plan?tab=poles`}>Long poles</Link>. The planner reads the backlog, not this map: a link confirmed or added here is counted and can raise an alert, but it does not move a story to another sprint.</p>
      <p className="small">{rule}</p>
      <p className="small">Once stories are linked to Jira, their due dates and status can be read from there on this page. Nothing is written to Jira.</p>
      <div className="wm-legends">
        <div><h4>Where a link comes from</h4>
          <dl>{Object.values(BASIS).map((b) => <div key={b.word}><dt><span className="wm-shape" aria-hidden="true">{b.shape}</span> {b.word}</dt><dd>{b.meaning}</dd></div>)}</dl></div>
        <div><h4>What raises an alert</h4>
          <dl>{(Object.keys(SLIP) as SlipKind[]).map((k) => <div key={k}><dt><span className="wm-shape" aria-hidden="true">{SLIP[k].shape}</span> {SLIP[k].word}</dt><dd>{SLIP[k].meaning}</dd></div>)}</dl></div>
      </div>
    </Fold>
  );
}

// ---------- the saved plan ----------
function BaselineBar({ map, edit, decide, busy, onSave, onJira }: { map: WaitMapData; edit: boolean; decide: boolean; busy: boolean; onSave: () => void; onJira: () => void }) {
  const b = map.baseline;
  const older = map.baselines.filter((x) => x.id !== b?.id);
  return (
    <section className={`card wm-baseline${b ? '' : ' first'}`} aria-label="The saved plan this page compares with">
      <div className="wm-baseline-row">
        <div data-testid="wait-baseline">
          {b ? <p><b>{baselineText(b)}</b>{b.note && <span className="muted"> "{b.note}"</span>}</p>
            : <p><b>No baseline has been saved, so there is nothing to compare with yet.</b> Save the plan as it stands; from then on this page shows what has moved since.</p>}
          {older.length > 0 && (
            <details className="small"><summary>Earlier baselines ({older.length})</summary>
              <ul className="wm-plain">{older.map((x) => <li key={x.id}>{dayText(x.savedAt)}, saved by the {x.savedRole} role{x.note ? `: "${x.note}"` : ''}</li>)}</ul></details>
          )}
        </div>
        {edit && map.totals.stories > 0 && <Button size="sm" variant={b ? 'default' : 'primary'} disabled={busy} onClick={onSave}>Save the plan as the baseline</Button>}
      </div>
      {map.jira.linked > 0 && <div className="wm-baseline-row small">
        <p className="muted" data-testid="wait-jira">
          Jira last read: {map.jira.readAt ? `${dayText(map.jira.readAt)} at ${clockText(map.jira.readAt)}. Dates and status are as of then.` : 'never.'}
          {map.jira.message && ` ${map.jira.message}`}
        </p>
        {decide && <Button size="sm" variant="ghost" icon="jira" disabled={busy} onClick={onJira}>Read dates and status from Jira</Button>}
      </div>}
    </section>
  );
}

// ---------- suggestions ----------
function Suggestions({ groups, total, ix, act, onBulk }: { groups: SuggestionGroup[]; total: number; ix: MapIndex; act: Act; onBulk: (g: SuggestionGroup) => void }) {
  return (
    <Fold title="Suggestions, not counted" count={total} testid="wait-suggestions">
      <p className="small muted">Worked out from the components, the interfaces and the wording of the requirements. {act.may.decide ? 'Confirm the ones that are real and dismiss the rest. Only a confirmed one counts and can raise an alert.' : 'A reviewer, author or admin confirms or dismisses them. Only a confirmed one counts and can raise an alert.'}</p>
      <ul className="list-plain wm-groups">
        {groups.map((g) => {
          const on = ix.item.get(g.on);
          const title = on ? (on.kind === 'story' ? `${on.id} ${on.title}` : on.title) : g.on;
          return (
            <li key={g.key} className="wm-group" data-suggestions={g.key}>
              <details>
                <summary className="small"><b>{title}</b> <span className="muted">{ruleWord(g.rule)} · {plural(g.links.length, 'story waits', 'stories wait')} on it</span></summary>
                {act.may.decide && g.links.length > 1 && <Button size="sm" disabled={act.busy} onClick={() => onBulk(g)} aria-label={`Confirm all ${g.links.length} suggested for ${title}`}>Confirm all {g.links.length}</Button>}
                <ul className="list-plain wm-lines">{g.links.map((l) => <LinkLine key={l.id} l={l} ix={ix} act={act} />)}</ul>
              </details>
            </li>
          );
        })}
      </ul>
    </Fold>
  );
}
