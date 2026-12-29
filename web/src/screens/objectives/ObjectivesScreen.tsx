// Objectives (#/p/KEY/objectives): the business objectives in the BRD's own words, and how far each one has got. What
// is found and what is suggested counts for nothing until a person confirms it, and a figure with no data says so.
// Wording and lists live in objectives-logic.ts, the calls in objectives-api.ts, the figures on the server.
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ACCEPTED_WORD, BUILT_WORD, GROUP_WORD, TESTED_WORD, reasonText, removedStatedLines, staleLine, type AddObjectiveBody, type Figure, type Objective, type ObjectiveLink, type ObjectiveRequirement, type ObjectivesReport, type ObjectiveSource } from '@shared/objectives.ts';
import type { Sentence } from '@shared/types.ts';
import { downloadUrl, messageOf } from '../../api/client.ts';
import { can, useRole, whyNot } from '../../store/session.ts';
import { toast, useUi } from '../../store/ui.ts';
import { useTrace } from '../../store/trace.ts';
import { useOnGraphChange } from '../../store/removal.ts';
import { Button, Callout, Field, PageHead, Pill, Section, Stat, Tag } from '../../components/primitives.tsx';
import { Dialog, Drawer } from '../../components/Dialog.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import { download } from '../share/PackEditor.tsx';
import { objectivesApi } from './objectives-api.ts';
import {
  dayOf, decidedText, definitionsOpen, emptyText, figureSentence, findRequirement, headline, jiraLine, lastSection, linkGroups, linkText, nameOf, partsOf,
  plural, rememberDefinitions, storyText, strongOf, testText, untiedNotes, type PartKey,
} from './objectives-logic.ts';
import '../../styles/objectives.css';

const store = () => { try { return window.localStorage; } catch { return undefined; } };
const UNTIED_SHOWN = 15;
type Change = (what: () => Promise<ObjectivesReport>, said: string) => Promise<boolean>;

/** Opens the source panel at the sentence or row the objective was read from. */
function showSource(s: ObjectiveSource, text: string) {
  const [docVersionId, idx] = s.sentenceId.split(':');
  const sentence: Sentence = { id: s.sentenceId, docId: s.docId, docVersionId, idx: Number(idx) || 0, sectionPath: s.section.split(' > '), kind: 'prose', text, hash: '' };
  useUi.getState().toggleSource(true);
  useTrace.setState({ focusId: s.sentenceId, seed: undefined, trace: { focus: s.sentenceId, upstream: [], downstream: [], sentences: [sentence] }, loading: false, error: undefined, lineage: new Set([s.sentenceId]), focusSentence: s.sentenceId, stripOpen: false });
}

export default function ObjectivesScreen() {
  const { key = '' } = useParams();
  const role = useRole();
  const [report, setReport] = useState<ObjectivesReport>();
  const [err, setErr] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [said, setSaid] = useState('');
  const [adding, setAdding] = useState(false);
  const [list, setList] = useState<{ objective: string; figure: Figure['key'] }>();
  const [defs, setDefs] = useState(() => definitionsOpen(store()));

  const load = useCallback(async () => {
    setErr(undefined);
    try { setReport(await objectivesApi.get(key)); } catch (e) { setErr(messageOf(e)); }
  }, [key]);
  useEffect(() => { setReport(undefined); void load(); }, [load]);
  useOnGraphChange(load);

  const change: Change = async (what, text) => {
    setBusy(true);
    try { setReport(await what()); setSaid(text); return true; } catch (e) { const m = messageOf(e); setSaid(m); toast(m, 'red'); return false; } finally { setBusy(false); }
  };
  const readJira = async () => {
    setReading(true); setSaid('Reading build status from Jira.');
    try { const r = await objectivesApi.readJira(key); setReport(r.report); setSaid(r.message); toast(r.message, 'green'); } catch (e) { const m = messageOf(e); setSaid(m); toast(m, 'red'); } finally { setReading(false); }
  };
  const save = (format: 'docx' | 'pdf' | 'xlsx', what: string) => download(downloadUrl(objectivesApi.exportPath(key, format)), what);

  const lede = 'What the business asked for, in its own words, and how far each objective has got.';
  if (err && !report) return <div className="stack obj" data-testid="objectives"><PageHead title="Objectives" lede={lede} /><ErrorState message={err} onRetry={load} /></div>;
  if (!report) return <div className="stack obj" data-testid="objectives"><PageHead title="Objectives" lede={lede} /><Loading label="Working out the objectives" /></div>;

  const shown = report.objectives.filter((o) => o.state !== 'dismissed');
  const dismissed = report.objectives.filter((o) => o.state === 'dismissed');
  const empty = emptyText(report);
  const addButton = can.edit(role) ? <Button icon="plus" onClick={() => setAdding(true)} disabled={busy}>Add an objective</Button> : undefined;
  const opened = list && report.objectives.find((o) => o.key === list.objective);
  const figure = opened?.figures?.find((f) => f.key === list?.figure);

  return (
    <div className="stack obj" data-testid="objectives">
      <PageHead title="Objectives" lede={lede} actions={<>
        {can.decide(role) && <Button icon="jira" onClick={() => void readJira()} disabled={reading || busy}>{reading ? 'Reading Jira' : 'Read build status from Jira'}</Button>}
        <div className="obj-exports" role="group" aria-label="Export this report">
          <Button icon="file" onClick={() => save('docx', 'The Word report')}>Word</Button>
          <Button onClick={() => save('pdf', 'The PDF report')}>PDF</Button>
          <Button onClick={() => save('xlsx', 'The Excel report')}>Excel</Button>
        </div>
      </>} />
      <p className="sr-only" role="status" aria-live="polite">{said}</p>

      <div className="obj-head" data-testid="objectives-header">
        <div className="obj-stats">{headline(report).map((h) => <Stat key={h.label} value={h.value} label={h.label} tone={h.tone} />)}</div>
        <p><Icon name="info" /> <span data-testid="objectives-evidence">{report.evidenceText}</span></p>
        <p><Icon name="jira" /> <span data-testid="objectives-jira">{jiraLine(report)}</span></p>
      </div>

      <details className="obj-defs" open={defs} onToggle={(e) => { const open = e.currentTarget.open; setDefs(open); rememberDefinitions(store(), open); }}>
        <summary>How these are counted</summary>
        <dl>{report.definitions.map((d) => <div key={d.term}><dt>{d.term}</dt><dd>{d.meaning}</dd></div>)}</dl>
      </details>

      {!shown.length && !dismissed.length ? <Empty icon="growUp" title={empty.title} why={empty.why} action={addButton} /> : (
        <section className="obj-list" aria-label="Objectives">
          {!shown.length && <p className="muted">Every objective was dismissed. They are listed below and can be reopened.</p>}
          {shown.map((o) => <Card key={o.key} o={o} report={report} projectKey={key} busy={busy} change={change} openFigure={(f) => setList({ objective: o.key, figure: f })} />)}
          {addButton && <div>{addButton}</div>}
        </section>
      )}

      <Untied report={report} projectKey={key} />

      {dismissed.length > 0 && (
        <details className="obj-aside" data-testid="objectives-dismissed">
          <summary>Dismissed ({dismissed.length})</summary>
          <ul>{dismissed.map((o) => (
            <li key={o.key}>
              <span className="grow"><b>{o.sourceRef ?? ''}</b> {o.text} <span className="muted small">Dismissed {decidedText(o.decided)}.{reasonText(o.decided)}</span></span>
              {can.edit(role) && <Button size="sm" icon="restore" disabled={busy} aria-label={`Reopen ${nameOf(o)}`} onClick={() => void change(() => objectivesApi.decide(key, o.key, { action: 'reopen' }), `${nameOf(o)} was reopened.`)}>Reopen</Button>}
            </li>
          ))}</ul>
        </details>
      )}

      <AddDialog open={adding} busy={busy} onClose={() => setAdding(false)} onAdd={(b) => change(() => objectivesApi.add(key, b), 'The objective was added.')} />
      <Drawer open={!!figure} onClose={() => setList(undefined)} title={opened && figure ? `${nameOf(opened)}: ${figure.label}` : ''}>
        {figure && <FigureList f={figure} report={report} projectKey={key} onLeave={() => setList(undefined)} />}
      </Drawer>
    </div>
  );
}

// ---------- one objective ----------

interface CardProps { o: Objective; report: ObjectivesReport; projectKey: string; busy: boolean; change: Change; openFigure: (f: Figure['key']) => void }
function Card({ o, report, projectKey, busy, change, openFigure }: CardProps) {
  const role = useRole();
  const name = nameOf(o);
  const { tied, suggested, aside } = linkGroups(o);
  const [dismissing, setDismissing] = useState(false);
  const [removing, setRemoving] = useState<ObjectiveLink>();
  const confirmed = o.state === 'confirmed';
  const decide = (action: 'confirm' | 'dismiss' | 'reopen', text: string, reason?: string) => change(() => objectivesApi.decide(projectKey, o.key, { action, ...(reason ? { reason } : {}) }), text);
  const link = (reqId: string, action: 'confirm' | 'dismiss' | 'add' | 'remove', text: string, reason?: string) => change(() => objectivesApi.link(projectKey, o.key, { reqId, action, ...(reason ? { reason } : {}) }), text);
  const mayLink = can.decide(role) && confirmed;
  const strong = strongOf(suggested);
  const removed = removedStatedLines(o, dayOf);

  return (
    <article className={`card obj-card ${confirmed ? '' : 'waiting'}`} data-objective={o.key} aria-labelledby={`obj-${o.key}`}>
      <div className="obj-card-top">
        <div className="obj-words">
          {o.sourceRef && <span className="obj-ref">{o.sourceRef}</span>}
          <h2 id={`obj-${o.key}`}>{o.text}</h2>
          <p>{o.measure ? <><span className="muted">Measure:</span> {o.measure}</> : <span className="muted">No measure is stated.</span>}</p>
          <p className="small muted">
            {o.source ? <><button type="button" className="linklike" onClick={() => showSource(o.source!, o.text)}>From {o.source.docName}, section {lastSection(o.source)}</button>{o.alsoIn.length > 0 && ` Also in ${o.alsoIn.map((s) => `${s.docName}, section ${lastSection(s)}`).join('; ')}`}</> : 'Added by a person, not found in the documents.'}
          </p>
        </div>
        <div className="obj-state">
          {confirmed ? <Pill tone="green">Confirmed</Pill> : <Pill tone="amber">Found, not confirmed</Pill>}
          {o.decided && <span className="small muted">{decidedText(o.decided)}</span>}
          {can.edit(role) && (
            <div className="row wrap">
              {!confirmed && <Button size="sm" variant="primary" icon="check" disabled={busy} aria-label={`Confirm ${name} as an objective`} onClick={() => void decide('confirm', `${name} was confirmed.`)}>Confirm</Button>}
              <Button size="sm" variant="ghost" disabled={busy} aria-label={`Dismiss ${name}: not an objective`} onClick={() => setDismissing(true)}>Not an objective</Button>
            </div>
          )}
        </div>
      </div>

      {o.changed && (
        <Callout tone="amber">
          <b>The wording changed in version {o.changed.version} after a person decided.</b> It was: {o.changed.text}{o.changed.measure ? ` Measure: ${o.changed.measure}` : ''}
          {can.edit(role) && confirmed && <div className="obj-gap"><Button size="sm" disabled={busy} onClick={() => void decide('confirm', `${name} was confirmed with its new wording.`)}>Confirm the new wording</Button></div>}
        </Callout>
      )}
      {o.notFound && <Callout tone="amber">This is no longer in the current version of the document. It is kept because a person decided on it. Dismiss it if it no longer applies.</Callout>}

      {removed.length > 0 && <div data-testid="objective-removed"><Callout tone="amber">{removed.map((t) => <p key={t}>{t}</p>)}</Callout></div>}

      {o.figures ? (
        <div className="obj-figures" role="group" aria-label={`How far ${name} has got, over ${plural(o.requirements, 'requirement')}`}>
          {o.figures.map((f) => <FigureButton key={f.key} f={f} onOpen={() => openFigure(f.key)} />)}
        </div>
      ) : <p className="obj-none">{o.noFigures}</p>}

      {o.stale.length > 0 && <p className="small obj-warn" data-testid="objective-stale"><Icon name="alert" size={12} /> {staleLine(o.stale.length)}.</p>}

      {o.open.length > 0 && (
        <div className="obj-open" data-testid="objective-open">
          <h3>Still open</h3>
          <ul>{o.open.map((g) => (
            <li key={g.key}><b>{g.label}</b> ({g.items.length}): {g.items.map((i, n) => <span key={i.id}>{n > 0 && ', '}<ReqButton id={i.id} title={i.note} /></span>)}</li>
          ))}</ul>
        </div>
      )}

      {tied.length > 0 && (
        <details className="obj-links" data-testid="objective-tied">
          <summary>Requirements tied to it ({tied.length}){!confirmed && ', counted once the objective is confirmed'}</summary>
          <ul>{tied.map((l) => (
            <LinkRow key={l.reqId} l={l}>
              {mayLink && <Button size="sm" variant="ghost" disabled={busy} aria-label={`Remove ${l.reqId} from ${name}`} onClick={() => setRemoving(l)}>Remove</Button>}
            </LinkRow>
          ))}</ul>
        </details>
      )}

      {suggested.length > 0 && (
        <details className="obj-links" data-testid="objective-suggested">
          <summary>Suggested requirements ({suggested.length}), not counted</summary>
          <p className="small muted">{confirmed ? 'These share words with the objective, the strongest first. A person decides whether they serve it. Weak matches are confirmed one by one.' : 'These share words with the objective. Confirm the objective first, then decide on each one.'}</p>
          <ul>{suggested.map((l) => (
            <LinkRow key={l.reqId} l={l}>
              {mayLink && <>
                <Button size="sm" icon="check" disabled={busy} aria-label={`Confirm that ${l.reqId} serves ${name}`} onClick={() => void link(l.reqId, 'confirm', `${l.reqId} now counts towards ${name}.`)}>Confirm</Button>
                <Button size="sm" variant="ghost" disabled={busy} aria-label={`Dismiss ${l.reqId} for ${name}`} onClick={() => void link(l.reqId, 'dismiss', `${l.reqId} was dismissed for ${name}.`)}>Dismiss</Button>
              </>}
            </LinkRow>
          ))}</ul>
          {mayLink && strong.length > 1 && <Button size="sm" disabled={busy} onClick={() => void change(() => objectivesApi.bulkConfirm(projectKey, o.key, strong.map((l) => l.reqId)), `${plural(strong.length, 'requirement')} now count towards ${name}.`)}>Confirm the {strong.length} strong matches</Button>}
        </details>
      )}

      {mayLink && <AddLink name={name} known={report.requirements} busy={busy} onAdd={(id) => link(id, 'add', `${id} now counts towards ${name}.`)} />}

      {aside.length > 0 && (
        <details className="obj-links">
          <summary>Dismissed or removed requirements ({aside.length})</summary>
          <ul>{aside.map((l) => (
            <LinkRow key={l.reqId} l={l}>
              {mayLink && <Button size="sm" variant="ghost" icon="restore" disabled={busy} aria-label={`Put ${l.reqId} back under ${name}`} onClick={() => void link(l.reqId, 'add', `${l.reqId} now counts towards ${name}.`)}>Put back</Button>}
            </LinkRow>
          ))}</ul>
        </details>
      )}

      <ReasonDialog open={dismissing} title={`Dismiss ${name}`} text={`${o.origin === 'document' ? 'The document states it as an objective. Say why it is not one. ' : ''}It moves to the dismissed list, with no figures. It can be reopened.`} action="Dismiss" required={o.origin === 'document'} busy={busy}
        onClose={() => setDismissing(false)} onSave={(r) => decide('dismiss', `${name} was dismissed.`, r)} />
      <ReasonDialog open={!!removing} title={`Remove ${removing?.reqId ?? ''} from ${name}`} required={removing?.state === 'stated'} action="Remove" busy={busy}
        text={removing?.state === 'stated' ? 'The source itself ties this requirement to the objective. Say why it should not count.' : 'It no longer counts towards this objective. It can be put back.'}
        onClose={() => setRemoving(undefined)} onSave={(r) => link(removing!.reqId, 'remove', `${removing!.reqId} no longer counts towards ${name}.`, r)} />
    </article>
  );
}

/** A requirement id that opens its trace. */
function ReqButton({ id, title }: { id: string; title?: string }) {
  return <button type="button" className="linklike mono" title={title} aria-label={`Trace ${id}${title ? `: ${title}` : ''}`} onClick={() => void useTrace.getState().select(id, { kind: 'requirement' })}>{id}</button>;
}

function LinkRow({ l, children }: { l: ObjectiveLink; children?: ReactNode }) {
  return (
    <li data-link={l.reqId} data-state={l.state}>
      <div className="grow">
        <ReqButton id={l.reqId} /> {l.title}
        <span className="small muted obj-why">{linkText(l)}</span>
        {l.stale && <span className="small obj-warn"><Icon name="alert" size={12} /> Out of date: {l.stale}</span>}
        {l.notCounted && <span className="small obj-warn"><Icon name="alert" size={12} /> Not counted: {l.notCounted.charAt(0).toLowerCase() + l.notCounted.slice(1)}.</span>}
      </div>
      <div className="row">{children}</div>
    </li>
  );
}

// ---------- figures ----------

const PART_ICON: Record<PartKey, string> = { yes: 'check', no: 'close', noData: 'question', noUat: 'info' };
function FigureButton({ f, onOpen }: { f: Figure; onOpen: () => void }) {
  return (
    <button type="button" className={`obj-figure ${f.known ? '' : 'unknown'}`} data-figure={f.key} onClick={onOpen} aria-haspopup="dialog" aria-label={`${figureSentence(f)} Show the requirements.`}>
      <span className="obj-figure-label">{f.label}</span>
      <span className="obj-bar" aria-hidden="true">{f.known ? partsOf(f).map((p) => <span key={p.key} className={p.key} style={{ flexGrow: p.ids.length }} />) : <span className="noData" style={{ flexGrow: 1 }} />}</span>
      <span className="obj-figure-text">{f.text}</span>
      {f.reason && <span className="small muted">{f.reason}</span>}
    </button>
  );
}

function FigureList({ f, report, projectKey, onLeave }: { f: Figure; report: ObjectivesReport; projectKey: string; onLeave: () => void }) {
  const byId = new Map(report.requirements.map((r) => [r.id, r]));
  return (
    <div className="obj obj-drawer">
      <p>{figureSentence(f)}</p>
      {partsOf(f).map((p) => (
        <section key={p.key} aria-label={p.label}>
          <h3><Icon name={PART_ICON[p.key]} /> {p.label} ({p.ids.length})</h3>
          <ul>{p.ids.map((id) => { const r = byId.get(id); return r ? <Requirement key={id} r={r} projectKey={projectKey} onLeave={onLeave} /> : null; })}</ul>
        </section>
      ))}
    </div>
  );
}

function Requirement({ r, projectKey, onLeave }: { r: ObjectiveRequirement; projectKey: string; onLeave: () => void }) {
  return (
    <li className="obj-req">
      <div><b className="mono">{r.id}</b> {r.statement} {r.group && <Tag>{GROUP_WORD[r.group]}</Tag>}</div>
      <div className="small">Built: {BUILT_WORD[r.built]}. Tested: {TESTED_WORD[r.tested]}. Accepted: {ACCEPTED_WORD[r.accepted]}.</div>
      {r.stale && <div className="small obj-warn"><Icon name="alert" size={12} /> Out of date: {r.stale}</div>}
      <dl className="small">
        <div><dt>Stories</dt><dd>{r.stories.length ? r.stories.map((s) => <span key={s.id}><span className="mono">{s.id}</span> {s.title} <span className="muted">({storyText(s)})</span></span>) : 'None yet'}</dd></div>
        <div><dt>Tests</dt><dd>{r.tests.length ? r.tests.map((t) => <span key={t.id}><span className="mono">{t.id}</span> {t.title}{t.uat ? ' (acceptance test)' : ''} <span className="muted">({testText(t)})</span></span>) : 'None yet'}</dd></div>
        {r.unsettled && <div><dt>Unsettled</dt><dd>{r.unsettled}</dd></div>}
      </dl>
      <Link className="small" to={`/p/${projectKey}/traceability?item=${encodeURIComponent(r.id)}`} data-move-title={r.statement} onClick={onLeave}>See the full trace row</Link>
    </li>
  );
}

// ---------- tied to nothing ----------

function Untied({ report, projectKey }: { report: ObjectivesReport; projectKey: string }) {
  const [all, setAll] = useState(false);
  const { untied, totals } = report;
  const rows = all ? untied : untied.slice(0, UNTIED_SHOWN);
  if (!totals.requirements) return null;
  return (
    <Section id="objectives-untied" title="Requirements tied to no objective" aside={`${untied.length} of ${totals.requirements}`}>
      {!untied.length ? <p>Every in-scope requirement is tied to a confirmed objective.</p> : <>
        <p className="small muted">No confirmed objective explains why these are being built. Tie each one to an objective, or ask the business why it is needed.</p>
        <ul className="obj-untied" data-testid="objectives-untied-list">{rows.map((u) => (
          <li key={u.id}>
            <div><ReqButton id={u.id} /> {u.title} {u.group && <Tag>{GROUP_WORD[u.group]}</Tag>}</div>
            {u.stale && <span className="small obj-warn"><Icon name="alert" size={12} /> Out of date: {u.stale}</span>}
            {untiedNotes(u, report.objectives).map((n) => <span key={n} className="small muted obj-why">{n}</span>)}
            <Link className="small" to={`/p/${projectKey}/traceability?item=${encodeURIComponent(u.id)}`} data-move-title={u.title} aria-label={`See the full trace row of ${u.id}`}>See the full trace row</Link>
          </li>
        ))}</ul>
        {untied.length > UNTIED_SHOWN && <div><Button size="sm" aria-expanded={all} onClick={() => setAll(!all)}>{all ? `Show the first ${UNTIED_SHOWN}` : `Show all ${untied.length}`}</Button></div>}
      </>}
    </Section>
  );
}

// ---------- forms ----------

function AddLink({ name, known, busy, onAdd }: { name: string; known: { id: string }[]; busy: boolean; onAdd: (id: string) => Promise<boolean> }) {
  const [id, setId] = useState('');
  const submit = async (e: FormEvent) => { e.preventDefault(); if (id.trim() && await onAdd(findRequirement(id, known))) setId(''); };
  return (
    <form className="obj-addlink" onSubmit={(e) => void submit(e)}>
      <label>Tie a requirement by its id <input className="input sm" value={id} onChange={(e) => setId(e.target.value)} placeholder="REQ-012" aria-label={`Requirement id to tie to ${name}`} maxLength={40} /></label>
      <Button size="sm" type="submit" disabled={busy || !id.trim()}>Add</Button>
    </form>
  );
}

function ReasonDialog({ open, title, text, action, required, busy, onClose, onSave }: { open: boolean; title: string; text: string; action: string; required?: boolean; busy: boolean; onClose: () => void; onSave: (reason: string) => Promise<boolean> }) {
  const [reason, setReason] = useState('');
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (open) setReason(''); }, [open]);
  const save = async () => { if (await onSave(reason.trim())) onClose(); };
  return (
    <Dialog open={open} onClose={onClose} title={title} description={text}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" onClick={() => void save()} disabled={busy} disabledReason={required && !reason.trim() ? 'Write the reason first.' : undefined}>{action}</Button></>}>
      <Field label={required ? 'Reason' : 'Reason (optional)'} htmlFor="obj-reason"><textarea id="obj-reason" ref={field} className="textarea" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </Dialog>
  );
}

function AddDialog({ open, busy, onClose, onAdd }: { open: boolean; busy: boolean; onClose: () => void; onAdd: (b: AddObjectiveBody) => Promise<boolean> }) {
  const [b, setB] = useState({ text: '', measure: '', sourceRef: '' });
  useEffect(() => { if (open) setB({ text: '', measure: '', sourceRef: '' }); }, [open]);
  const role = useRole();
  const save = async () => { if (await onAdd({ text: b.text, ...(b.measure.trim() ? { measure: b.measure } : {}), ...(b.sourceRef.trim() ? { sourceRef: b.sourceRef } : {}) })) onClose(); };
  return (
    <Dialog open={open} onClose={onClose} title="Add an objective" description="For an objective the documents do not state under a heading. It is marked as added by a person."
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy} onClick={() => void save()} disabledReason={!can.edit(role) ? whyNot.edit(role) : !b.text.trim() ? 'Write the objective first.' : undefined}>Add</Button></>}>
      <div className="stack">
        <Field label="Objective, in the words of the business" htmlFor="obj-text"><textarea id="obj-text" className="textarea" rows={3} maxLength={1000} value={b.text} onChange={(e) => setB({ ...b, text: e.target.value })} /></Field>
        <Field label="Measure (optional)" hint="How the business will know it was met." htmlFor="obj-measure"><input id="obj-measure" className="input" maxLength={1000} value={b.measure} onChange={(e) => setB({ ...b, measure: e.target.value })} /></Field>
        <Field label="Id (optional)" hint="Letters and a number, such as OBJ-6." htmlFor="obj-id"><input id="obj-id" className="input" maxLength={20} value={b.sourceRef} onChange={(e) => setB({ ...b, sourceRef: e.target.value })} /></Field>
      </div>
    </Dialog>
  );
}
