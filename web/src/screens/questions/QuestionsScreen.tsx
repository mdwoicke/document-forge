// Questions (#/p/KEY/questions?role=&view=&item=): every question the project is waiting on, which role is asked, since
// when, and what work waits. Read by business owners who do not know the pipeline, so it explains its own words. Ages
// come from the server and always stand beside their start date. Answering uses the same form as everywhere else: the
// trace strip. Roles and sections only, never a person (shared/questionqueue.ts).
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  askedLines, clockNotes, followUpMark, followUpText, GUARDRAIL, holdsText, MAX_FOLLOW_UP_DAYS, MIN_FOLLOW_UP_DAYS, NO_SECTION_LABEL, openText, roleText, STATE_LABEL,
  type FollowUp, type QueueItem, type QueueSource, type QuestionQueue,
} from '@shared/questionqueue.ts';
import { messageOf } from '../../api/client.ts';
import { Icon } from '../../components/Icon.tsx';
import { Button, Callout, Field, PageHead, plural, Segmented, Tag } from '../../components/primitives.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import { useProject } from '../../store/project.ts';
import { useOnGraphChange } from '../../store/removal.ts';
import { can, useRole, useSession } from '../../store/session.ts';
import { useTrace } from '../../store/trace.ts';
import { toast, useUi } from '../../store/ui.ts';
import { readRole } from '../home/home-logic.ts';
import { QuickFireButton } from '../quickfire/QuickFireButton.tsx';
import { PREVIEW, questionsApi } from './questions-api.ts';
import {
  ALL, countsText, filterTile, groupsOf, itemsOf, oldestText, parseDays, pickRole, roleOption, roleParam, summaryText, tiles, viewOf, type Group, type TileId, type View,
} from './questions-logic.ts';
import '../../styles/questions.css';

const LEDE = 'Every question the project is waiting on: who is asked, since when, and what work waits for the answer.';
const store = () => (typeof localStorage === 'undefined' ? undefined : localStorage);
function saveFile({ fileName, blob }: { fileName: string; blob: Blob }) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = fileName; document.body.appendChild(a); a.click(); a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
const timeText = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

export default function QuestionsScreen() {
  const { key = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const userId = useSession((s) => s.user?.id);
  const role = useRole();
  const stages = useProject((s) => s.stages);
  const [data, setData] = useState<QuestionQueue>();
  const [err, setErr] = useState<string>();
  const [tile, setTile] = useState<TileId>();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [said, setSaid] = useState('');
  const [csvError, setCsvError] = useState<string>();
  const [exporting, setExporting] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const ask = useRef(0);
  const selectId = useId();

  const load = useCallback(async () => {
    const mine = ++ask.current;
    try {
      const q = await questionsApi.get(key);
      if (mine !== ask.current) return undefined;
      setData(q); setErr(undefined);
      return q;
    } catch (e) { if (mine === ask.current) setErr(messageOf(e)); return undefined; }
  }, [key]);
  useEffect(() => { setData(undefined); setErr(undefined); setTile(undefined); setOpen({}); setCsvError(undefined); }, [key]);
  useEffect(() => { void load(); }, [load, stages]);
  useEffect(() => () => { ask.current++; }, []);
  useOnGraphChange(() => { void load(); });
  useEffect(() => { document.title = `Questions · ${key} · Document Forge`; }, [key]);

  const view = viewOf(params.get('view'));
  const wanted = params.get('item') ?? undefined;
  const address = params.get('role');
  const picked = useMemo(() => (data ? pickRole(data, address, readRole(store(), userId, key)) : {}), [data, address, userId, key]);
  const mine = useMemo(() => (data ? itemsOf(data, picked) : []), [data, picked]);
  const shown = useMemo(() => filterTile(mine, tile), [mine, tile]);
  const groups = useMemo(() => (data ? groupsOf(data, shown, view) : []), [data, shown, view]);
  const set = (change: Record<string, string | undefined>) => setParams((p) => {
    const n = new URLSearchParams(p);
    for (const [k, v] of Object.entries(change)) { if (v === undefined) n.delete(k); else n.set(k, v); }
    return n;
  }, { replace: true });

  // a link to one question: show every filter it needs, open its group and move to its row, once
  const target = wanted ? data?.items.find((x) => x.id === wanted) : undefined;
  const went = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!wanted) { went.current = undefined; return; }
    if (!data || !target || went.current === wanted) return;
    if (!mine.includes(target)) { set({ role: ALL }); return; }
    if (tile) { setTile(undefined); return; }
    went.current = wanted;
    const g = view === 'list' ? 'list' : view === 'role' ? target.roleKey : target.sectionKey;
    setOpen((o) => ({ ...o, [`${view}:${g}`]: true }));
    window.setTimeout(() => {
      const row = host.current?.querySelector<HTMLElement>(`[data-item="${CSS.escape(wanted)}"]`);
      row?.scrollIntoView({ block: 'center' }); row?.focus({ preventScroll: true });
    }, 60);
  });

  if (!data) return (
    <div data-testid="questions-screen">
      <PageHead title="Questions" lede={LEDE} />
      {err ? <ErrorState title="The questions could not be loaded" message={err} onRetry={() => { setErr(undefined); void load(); }} /> : <Loading lines={8} label="Finding the questions and what waits on them" />}
    </div>
  );

  const who = picked.unknown ?? picked.role?.label ?? 'All roles';
  const tileList = tiles(mine, data.followUp);
  const filterName = tileList.find((t) => t.id === tile)?.label;
  const isOpen = (g: Group, i: number) => open[`${view}:${g.key}`] ?? (groups.length === 1 || i === 0);
  const allOpen = groups.every(isOpen);
  const reload = async () => { const q = await load(); if (q) setSaid(`Reloaded. ${plural(q.items.length, 'question')} on the list.`); };
  const copy = async () => {
    try { await navigator.clipboard.writeText(summaryText(data, shown, who, filterName)); toast('Summary copied. Paste it into an email or a status note.', 'green'); setSaid('Summary copied.'); }
    catch { toast('The browser did not allow copying. Export the CSV instead.', 'amber'); setSaid('The summary was not copied.'); }
  };
  const exportCsv = async () => {
    setExporting(true); setCsvError(undefined); setSaid(`Exporting every question for ${who}.`);
    try { saveFile(await questionsApi.exportCsv(key, picked.role && roleParam(picked.role))); setSaid(`Exported every question for ${who}.`); }
    catch (e) { setCsvError(messageOf(e)); setSaid(''); }
    finally { setExporting(false); }
  };

  return (
    <div className="qq" data-testid="questions-screen" ref={host}>
      <PageHead title="Questions" lede={LEDE} actions={(
        <>
          <span className="xsmall muted" data-testid="qq-time">Worked out at {timeText(data.generatedAt)}</span>
          <QuickFireButton projectKey={key} stamp={data.generatedAt} />
          <Button icon="refresh" onClick={reload}>Reload</Button>
        </>
      )} />
      <p className="sr-only" role="status" aria-live="polite" data-testid="qq-said">{said}</p>
      <p className="qq-guard" data-testid="qq-guardrail">{GUARDRAIL}</p>
      {err && <Callout tone="amber">The list could not be reloaded, so it may be out of date. {err} <Button size="sm" onClick={reload}>Try again</Button></Callout>}

      <div className="qq-folds">
        <AgePanel note={data.ageNote} notes={data.notes} />
        <FollowUpPanel f={data.followUp} edit={can.edit(role)} save={async (days) => {
          const f = await questionsApi.setFollowUp(key, days);
          toast('Follow-up time saved.', 'green'); setSaid(`Follow-up time saved: ${followUpText(f)}.`);
          await load();
        }} />
      </div>

      {wanted && !target && <Callout>{wanted} is not on this list. It may have been answered or removed. <Button size="sm" variant="ghost" onClick={() => set({ item: undefined })}>Close this note</Button></Callout>}

      {!data.items.length ? (
        data.totals.answered
          ? <Empty icon="check" title="Every question is answered." why={`${plural(data.totals.answered, 'question has', 'questions have')} an answer. New ones appear here when the Quality stage raises them.`} />
          : <Empty icon="question" title="The Quality stage has not raised any questions yet." why="Questions come from gaps and conflicts found in the requirements. Once the Quality stage has run, they are listed here for the role that can answer them." />
      ) : (
        <>
          <div className="qq-who">
            <label htmlFor={selectId}>Whose questions?</label>
            <select id={selectId} className="select" data-testid="qq-role" value={picked.unknown ? '(unknown)' : picked.role?.key ?? ALL}
              onChange={(e) => { const r = data.roles.find((x) => x.key === e.target.value); setTile(undefined); set({ role: r ? roleParam(r) : ALL, item: undefined }); setSaid(`Showing ${r ? roleOption(r) : `all roles (${data.items.length})`}.`); }}>
              <option value={ALL}>All roles ({data.items.length})</option>
              {data.roles.map((r) => <option key={r.key} value={r.key}>{roleOption(r)}</option>)}
              {picked.unknown && <option value="(unknown)">{picked.unknown} (0)</option>}
            </select>
          </div>

          {picked.unknown ? (
            <Empty icon="check" title={`No question waits on ${picked.unknown}.`} why="Nothing open or still to be confirmed is addressed to this role." action={<Button onClick={() => set({ role: ALL })}>Show all roles</Button>} />
          ) : (
            <>
              <div className="qq-tiles" role="group" aria-label={`Show only some of the questions for ${who}`}>
                {tileList.map((t) => (
                  <button key={t.id} type="button" className={`qq-tile ${t.id} ${t.n ? '' : 'none'}`} data-testid={`qq-tile-${t.id}`} aria-pressed={tile === t.id}
                    onClick={() => { const on = tile === t.id ? undefined : t.id; setTile(on); set({ item: undefined }); setSaid(on ? `Showing ${t.n}: ${t.label}.` : `Showing all ${mine.length}.`); }}>
                    <span className="qq-tile-n"><span aria-hidden="true">{t.mark}</span> <b>{t.n}</b></span>
                    <span className="qq-tile-l">{t.label}</span>
                    <span className="qq-tile-s">{t.note}</span>
                  </button>
                ))}
              </div>

              <div className="row wrap qq-controls">
                <Segmented<View> label="Arrange the questions" value={view} onChange={(v) => set({ view: v })} options={[{ value: 'role', label: 'By role' }, { value: 'section', label: 'By source section' }, { value: 'list', label: 'One list' }]} />
                {groups.length > 1 && <Button size="sm" variant="ghost" onClick={() => setOpen((o) => ({ ...o, ...Object.fromEntries(groups.map((g) => [`${view}:${g.key}`, !allOpen])) }))}>{allOpen ? 'Close all' : 'Open all'}</Button>}
                <span className="spacer" />
                <Button size="sm" icon="copy" onClick={copy}>Copy summary</Button>
                <Button size="sm" icon="doc" onClick={exportCsv} disabled={exporting}>{exporting ? 'Exporting' : 'Export CSV'}</Button>
              </div>
              {csvError && <p className="small qq-error" role="alert" data-testid="qq-csv-error"><Icon name="alert" /> The CSV was not exported. {csvError}</p>}
              <p className="small muted" data-testid="qq-shown">
                {tile ? `Showing ${shown.length} of ${mine.length}: ${filterName}. ` : `${plural(mine.length, 'question')} ${picked.role ? `for ${who}` : 'across all roles'}. `}
                {tile && <Button size="sm" variant="ghost" onClick={() => { setTile(undefined); setSaid(`Showing all ${mine.length}.`); }}>Show all {mine.length}</Button>}
                {!can.decide(role) && <span data-testid="qq-viewer"> A reviewer, author or admin can record the answer.</span>}
              </p>

              {!shown.length ? <p className="small" data-testid="qq-none">No question for {who} is in this group.</p> : (
                <div className="qq-groups">
                  {groups.map((g, i) => (
                    <GroupCard key={`${view}:${g.key}`} g={g} view={view} open={isOpen(g, i)} onToggle={() => setOpen({ ...open, [`${view}:${g.key}`]: !isOpen(g, i) })}>
                      {g.items.map((x) => <Row key={x.id} x={x} data={data} projectKey={key} answer={can.decide(role)} showRole={view !== 'role'} />)}
                    </GroupCard>
                  ))}
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

// ---------- panels ----------

function Fold({ title, aside, testid, children }: { title: string; aside?: string; testid: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <section className="card qq-fold" data-testid={testid}>
      <h2><button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}><Icon name={open ? 'chevronDown' : 'chevronRight'} />{title}{aside && <span className="small muted">{aside}</span>}</button></h2>
      {open && <div id={id} className="qq-fold-body">{children}</div>}
    </section>
  );
}

const AGE_ROWS: [string, string][] = [
  ['It was raised', 'The count starts on the day the question was written in this project, by the date where the server runs. The matter may have come up in the business earlier; that day is not known here.'],
  ['It was sent to another role', 'The count keeps running. A second count, "With this role", starts on that day.'],
  ['It was put in a pack', 'Nothing starts or stops. The row says when the pack was prepared and last exported. This app never sends anything itself.'],
  ['It was accepted as an assumption', 'It is not settled, so the count keeps running until someone confirms the answer.'],
  ['It was answered', 'The count stops and the question leaves this list.'],
  ['Its answer was removed', 'A new count starts on that day. The row still says when it was first raised.'],
  ['Its wording changed', 'The count is kept. The row says when the wording changed.'],
  ['It was written again under a new id', 'The new question starts its own count, because nothing proves it is the same matter.'],
  ['Part of its history is missing', 'The date is "Not recorded" and the age is "Not known". It is never guessed.'],
];
function AgePanel({ note, notes }: { note: string; notes: string[] }) {
  return (
    <Fold title="How age is counted" testid="qq-age">
      <p>{note}</p>
      <div className="table-wrap"><table className="table">
        <thead><tr><th scope="col">What happened to the question</th><th scope="col">What the count does</th></tr></thead>
        <tbody>{AGE_ROWS.map(([a, b]) => <tr key={a}><th scope="row">{a}</th><td>{b}</td></tr>)}</tbody>
      </table></div>
      <p>A blocking question here is one that stories wait on in the sprint forecast. Documents may also call a question blocking when it touches a must-have requirement.</p>
      {notes.map((n) => <p key={n}>{n}</p>)}
    </Fold>
  );
}

function FollowUpPanel({ f, edit, save }: { f: FollowUp; edit: boolean; save: (days: number) => Promise<void> }) {
  const [text, setText] = useState(String(f.days));
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const id = useId();
  useEffect(() => { setText(String(f.days)); }, [f.days]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const v = parseDays(text);
    if ('error' in v) { setError(v.error); return; }
    setBusy(true); setError(undefined);
    try { await save(v.days); } catch (x) { setError(messageOf(x)); } finally { setBusy(false); }
  };
  return (
    <Fold title="Follow-up time" aside={followUpText(f)} testid="qq-follow-up">
      <p>A question that has been with the same role for longer than this is marked &quot;{followUpMark(f)}&quot;, as a reminder to ask again.{f.confirmed ? '' : ' Nobody has agreed this number yet, so it is a placeholder wherever it is used.'}</p>
      {edit ? (
        <form className="qq-days" onSubmit={submit} noValidate>
          <Field label="Follow up after this many working days" htmlFor={id} error={error} hint={`From ${MIN_FOLLOW_UP_DAYS} to ${MAX_FOLLOW_UP_DAYS}. Saving confirms the number, even when you leave it as it is.`}>
            <input id={id} className="input" inputMode="numeric" autoComplete="off" value={text} aria-invalid={!!error} onChange={(e) => { setText(e.target.value); setError(undefined); }} />
          </Field>
          <Button type="submit" variant="primary" disabled={busy}>{busy ? 'Saving' : f.confirmed ? 'Save' : 'Save and confirm'}</Button>
        </form>
      ) : <p className="muted">An author or admin can set it.</p>}
    </Fold>
  );
}

// ---------- groups and rows ----------

function GroupCard({ g, view, open, onToggle, children }: { g: Group; view: View; open: boolean; onToggle: () => void; children: React.ReactNode }) {
  const id = useId();
  return (
    <section className="card qq-group" data-testid="qq-group" data-group={g.key}>
      <h2><button type="button" aria-expanded={open} aria-controls={id} onClick={onToggle}>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} />
        <span className="qq-group-t">{view === 'section' && g.docName && <span className="qq-doc">{g.docName}</span>}<span>{g.label}</span></span>
        <span className="small muted qq-group-n">{countsText(g.items)}; {oldestText(g.items)}</span>
      </button></h2>
      {open && <ul id={id} className="qq-rows" aria-label={`Questions: ${g.label}`}>{children}</ul>}
    </section>
  );
}

function Row({ x, data, projectKey, answer, showRole }: { x: QueueItem; data: QuestionQueue; projectKey: string; answer: boolean; showRole: boolean }) {
  const roleSince = roleText(x.clock);
  const openAnswer = () => {
    if (PREVIEW) { toast('This preview shows invented questions, so there is nothing to answer. Run Document Forge with its server.', 'neutral'); return; }
    void useTrace.getState().select(x.id, { kind: 'question', title: x.question }, { open: true });
  };
  // the source panel needs the question's own sources first, then the one sentence that was pressed
  const showSource = async (s: QueueSource) => {
    const t = useTrace.getState();
    await t.select(x.id, { kind: 'question', title: x.question }, { open: t.stripOpen });
    t.focusCitation(s.sentenceId);
    useUi.getState().toggleSource(true);
  };
  const first = x.sources[0]; const more = x.sources.length - 1;
  return (
    <li className="qq-row" data-item={x.id} tabIndex={-1} aria-labelledby={`qq-${x.id}`}>
      <div className="qq-row-head">
        <span className="id">{x.id}</span>
        <Tag tone={x.state === 'assumed' ? 'amber' : undefined}>{STATE_LABEL[x.state]}</Tag>
        {x.blocking && <Tag tone="amber">Blocking</Tag>}
        {x.pastFollowUp && <Tag>{followUpMark(data.followUp)}</Tag>}
        {showRole && <span className="small">For: <b>{x.role || 'no role named'}</b></span>}
      </div>
      <p className="qq-q" id={`qq-${x.id}`}>{x.question}</p>
      {x.why && <p className="small muted">{x.why}</p>}
      <dl className="qq-facts small">
        <div><dt>Age</dt><dd>
          <span data-testid="qq-age-text">{openText(x.clock)}</span>
          {x.clock.openSince.calendarDays !== undefined && <span className="muted"> ({plural(x.clock.openSince.calendarDays, 'calendar day')})</span>}
          {roleSince && <span className="qq-line">{roleSince}{x.firstRole ? `. First asked of the ${x.firstRole}` : ''}</span>}
          {clockNotes(x.clock).map((n) => <span key={n} className="qq-line muted">{n}</span>)}
          {x.assumedNoValue && <span className="qq-line muted">The assumption does not say what is assumed.</span>}
        </dd></div>
        <div><dt>Asked</dt><dd>{askedLines(x).map((l) => <span key={l} className="qq-line">{l}</span>)}</dd></div>
        <div><dt>Waiting</dt><dd data-testid="qq-holds">
          <span className="qq-line">{holdsText(x, data.work)}</span>
          {x.pole && <span className="qq-line" data-testid="qq-pole">{x.pole.sentence} <Link to={`/p/${projectKey}/plan?tab=poles`}>Long poles</Link></span>}
          {x.holds.length > 0 && (
            <details className="qq-stories"><summary>Show {plural(x.holds.length, 'story', 'stories')}</summary>
              <ul>{x.holds.map((s) => <li key={s.id}><span className="id">{s.id}</span> {s.title} <span className="muted">({s.points ? plural(s.points, 'story point') : 'no estimate'}, {s.sprint === null ? 'not in a sprint' : `sprint ${s.sprint}`})</span></li>)}</ul>
            </details>
          )}
        </dd></div>
        <div><dt>Comes from</dt><dd>
          {first ? (
            <button type="button" className="qq-link" onClick={() => void showSource(first)} disabled={PREVIEW}>{first.docName}, {first.section || 'no section name'}</button>
          ) : <span>{x.section || NO_SECTION_LABEL}</span>}
          {more > 0 && <span className="muted"> and {plural(more, 'more place', 'more places')}</span>}
          {x.requirements.length > 0 && <span className="qq-line">Raised by {x.requirements.map((r) => (
            <button key={r.id} type="button" className="qq-link id" title={r.title} aria-label={`Trace ${r.id}: ${r.title}`} onClick={() => void useTrace.getState().select(r.id, { kind: 'requirement', title: r.title }, { open: true })}>{r.id}</button>
          ))}</span>}
        </dd></div>
      </dl>
      <div className="qq-acts">
        {answer && <Button size="sm" variant="primary" icon="edit" onClick={openAnswer} aria-label={`${x.state === 'assumed' ? 'Confirm or answer' : 'Answer'} ${x.id}`}>{x.state === 'assumed' ? 'Confirm or answer' : 'Answer'}</Button>}
        <Link className="btn sm" to={`/p/${projectKey}/quality`}>Open in the Quality gate</Link>
        {answer && x.role && <Link className="btn sm" to={`/p/${projectKey}/share?role=${encodeURIComponent(x.role)}`}>Prepare a pack for this role</Link>}
      </div>
    </li>
  );
}
