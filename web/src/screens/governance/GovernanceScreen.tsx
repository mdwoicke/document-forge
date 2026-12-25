// Governance: who did what (audit log), what each stage's agent is allowed to do (agent cards), how the
// prompts score against a fixed evaluation set, regenerated items waiting for a person, what personal
// data was scrubbed, and a plain statement of responsible use. Available whatever stage the project is at.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import type { AgentCard, AuditEntry, EvalCase, EvalRun, SourceDocVersion, StageId } from '@shared/types.ts';
import type { Proposal } from '../../api/contract.ts';
import { api, messageOf } from '../../api/client.ts';
import { useProject } from '../../store/project.ts';
import { can, useRole, whyNot } from '../../store/session.ts';
import { toast, useUi } from '../../store/ui.ts';
import { Button, Callout, PageHead, Pill, Stat, Tabs, TabPanel, Tag, plural } from '../../components/primitives.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Table, type Column } from '../../components/Table.tsx';
import { Diff } from '../../components/Diff.tsx';
import { ErrorState, Loading, Empty } from '../../components/states.tsx';
import { STAGES, stageMeta, stageOfKind } from '../../lib/stages.ts';
import { RemovedItemsTab } from './RemovedItems.tsx';
import { useOnGraphChange } from '../../store/removal.ts';
import '../../styles/screens-governance.css';

type TabId = 'audit' | 'removed' | 'cards' | 'evals' | 'proposals' | 'scrub' | 'use';
const TAB_IDS: TabId[] = ['audit', 'removed', 'cards', 'evals', 'proposals', 'scrub', 'use'];
type Run = EvalRun & { projectId?: string };
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export default function GovernanceScreen() {
  const { key = '' } = useParams();
  // ?tab=removed opens a tab directly (the command palette's "Removed items")
  const [params, setParams] = useSearchParams();
  const wanted = params.get('tab') as TabId | null;
  const [tab, setTab] = useState<TabId>(wanted && TAB_IDS.includes(wanted) ? wanted : 'audit');
  useEffect(() => {
    if (!wanted) return;
    if (TAB_IDS.includes(wanted)) setTab(wanted);
    setParams((p) => { p.delete('tab'); return p; }, { replace: true });
  }, [wanted, setParams]);
  const [openProps, setOpenProps] = useState<number>();
  const [removedN, setRemovedN] = useState<number>();
  useEffect(() => { api.graph.proposals(key).then((p) => setOpenProps(p.length)).catch(() => undefined); }, [key]);
  useEffect(() => { api.graph.removed(key).then((r) => setRemovedN(r.length)).catch(() => undefined); }, [key]);
  useOnGraphChange(() => { api.graph.removed(key).then((r) => setRemovedN(r.length)).catch(() => undefined); });
  const TABS: { id: TabId; label: string; count?: number; countTone?: 'amber' }[] = [
    { id: 'audit', label: 'Audit log' }, { id: 'removed', label: 'Removed items', count: removedN || undefined }, { id: 'cards', label: 'Agent cards' }, { id: 'evals', label: 'Evaluation set' },
    { id: 'proposals', label: 'Regeneration proposals', count: openProps || undefined, countTone: 'amber' }, { id: 'scrub', label: 'Scrub report' }, { id: 'use', label: 'Responsible use' },
  ];
  useEffect(() => {
    const offs = TABS.map((t) => useUi.getState().registerAction({ id: `gov-tab-${t.id}`, label: `Governance: ${t.label}`, run: () => setTab(t.id) }));
    return () => offs.forEach((f) => f());
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="gov-screen">
      <PageHead eyebrow="Governance" title="Governance and audit"
        lede="Every action a person or an agent took on this project, what each agent is allowed to do, how the prompts score on a fixed evaluation set, and what personal data never left this machine." />
      <Tabs idBase="gov" label="Governance views" tabs={TABS} value={tab} onChange={setTab} />
      <TabPanel idBase="gov" id={tab}>
        {tab === 'audit' && <AuditTab projectKey={key} />}
        {tab === 'removed' && <RemovedItemsTab projectKey={key} onCount={setRemovedN} />}
        {tab === 'cards' && <CardsTab />}
        {tab === 'evals' && <EvalsTab />}
        {tab === 'proposals' && <ProposalsTab projectKey={key} onCount={setOpenProps} />}
        {tab === 'scrub' && <ScrubTab projectKey={key} />}
        {tab === 'use' && <ResponsibleUse />}
      </TabPanel>
    </div>
  );
}

// ---------- audit log ----------
const ACTION_WORDS: Record<string, string> = {
  'project.create': 'Created the project', 'project.update': 'Changed the project settings', 'project.exit-criteria': 'Changed an exit criterion', 'project.delete': 'Deleted a project',
  'sample.load': 'Loaded the sample project', 'sample.reset': 'Reset the sample project',
  'intake.upload': 'Uploaded a document', 'intake.version': 'Uploaded a new version of a document', 'intake.doc-update': 'Changed a document type',
  'stage.run': 'Ran a stage', 'stage.run.start': 'Started a stage run', 'stage.run.failed': 'A stage run failed', 'stage.approve': 'Approved a stage', 'stage.reopen': 'Sent a stage back',
  'node.edit': 'Edited an item', 'node.create': 'Added an item', 'node.retire': 'Removed an item', 'node.remove': 'Removed items', 'node.restore': 'Restored items', 'edge.add': 'Linked two items', 'edge.remove': 'Removed a link',
  'question.answer': 'Answered a question', 'question.accept': 'Accepted a question as an assumption',
  'decisions.read': 'Read meetings for decisions', 'decisions.accept': 'Accepted a decision from a meeting', 'decisions.dismiss': 'Dismissed a decision from a meeting',
  'proposal.accept': 'Accepted a regenerated item', 'proposal.dismiss': 'Dismissed a regenerated item',
  'document.edit': 'Edited a document block', 'document.revert': 'Reverted a document block', 'document.snapshot': 'Saved a document version', 'document.export': 'Exported a document', 'document.export-package': 'Downloaded the document package', 'storyboard.export': 'Downloaded the storyboard slides',
  'document.conflict.keep-edit': 'Kept a human edit over new text', 'document.conflict.accept-generated': 'Took regenerated text over an edit',
  'plan.replan': 'Replanned the sprints',
  'jira.export': 'Downloaded the Jira import file', 'jira.mapping': 'Changed the Jira mapping', 'jira.site': 'Changed the Jira site', 'jira.dry-run': 'Ran a Jira dry run',
  'jira.push': 'Pushed to Jira', 'jira.push-refused': 'A Jira push was refused', 'jira.rollback': 'Rolled back a Jira push',
  'automation.download': 'Downloaded the automation pack',
  'results.ingest': 'Loaded test results', 'results.manual': 'Recorded manual test results', 'results.token-rotate': 'Issued a new results upload token', 'results.token-issue': 'Issued the first results upload token', 'ingest.fail': 'A results upload was refused', 'stakeholders.view': 'Viewed the stakeholder register', 'stakeholders.edit': 'Changed the stakeholder register', 'stakeholders.export': 'Downloaded the stakeholder register', 'user.require-password-change': 'Required a password change',
  'defect.raise': 'Raised a defect', 'defect.update': 'Updated a defect',
  'ripple.propose': 'Proposed a change ripple', 'ripple.approve': 'Approved a change ripple', 'ripple.dismiss': 'Dismissed a change ripple',
  'evals.run': 'Ran the evaluation set', 'settings.provider': 'Changed the model provider', 'secret.set': 'Stored a secret', 'secret.clear': 'Cleared a secret',
  'results.run-delete': 'Deleted a test run',
  'intake.doc-delete': 'Deleted an uploaded document',
  'document.snapshot-delete': 'Deleted a saved document version',
  'trace.package': 'Built a traceability review package',
  'gates.lead-time': 'Set a review lead time', 'gates.type': 'Switched a review type on or off', 'gates.flag-confirm': 'Confirmed a review is needed', 'gates.flag-dismiss': 'Dismissed a suggested review',
  'gates.flag-add': 'Added a review by hand', 'gates.flag-reopen': 'Reopened a review decision', 'gates.bulk-confirm': 'Confirmed all suggested reviews of one type',
  'objectives.add': 'Added an objective by hand', 'objectives.confirm': 'Confirmed an objective', 'objectives.dismiss': 'Marked a suggestion as not an objective', 'objectives.reopen': 'Reopened an objective decision',
  'objectives.link-confirm': 'Confirmed a requirement serves an objective', 'objectives.link-dismiss': 'Dismissed a suggested link to an objective', 'objectives.link-add': 'Tied a requirement to an objective by hand',
  'objectives.link-remove': 'Removed a requirement from an objective', 'objectives.bulk-confirm': 'Confirmed all suggested requirements of an objective', 'objectives.jira-read': 'Read build status from Jira', 'objectives.export': 'Exported the objectives report',
  'questionqueue.follow-up': 'Set the follow-up time for questions', 'questionqueue.export': 'Exported the question list',
  'waitmap.baseline-save': 'Saved the plan as the baseline', 'waitmap.link-confirm': 'Confirmed a suggested link', 'waitmap.link-dismiss': 'Dismissed a suggested link', 'waitmap.link-reopen': 'Put a link back to suggested',
  'waitmap.link-add': 'Added a link by hand', 'waitmap.link-remove': 'Removed a link added by hand', 'waitmap.delivery-date': 'Changed the date of an added delivery', 'waitmap.bulk-confirm': 'Confirmed several suggested links',
  'waitmap.alert-ack': 'Acknowledged a slip alert', 'waitmap.jira-read': 'Read dates and status from Jira', 'waitmap.export': 'Exported the list of who waits on whom',
  'user.create': 'Added a user', 'user.update': 'Changed a user', 'auth.login': 'Signed in', 'auth.logout': 'Signed out', 'auth.password': 'Changed a password',
};
/** A plain label for any action, including ones added after this list was written. */
const actionWords = (a: string) => ACTION_WORDS[a] ?? (a.charAt(0).toUpperCase() + a.slice(1)).replace(/[._-]+/g, ' ');
/** Heuristic runs carry no model name; say what actually drafted them. */
const modelWords = (m: string) => (/^(unknown|heuristic|rules?|none|mock-heuristic)$/i.test(m) ? 'built-in rules' : m);
const STAGE_IDS = new Set<string>(STAGES.map((s) => s.id));
function stageOf(a: AuditEntry): StageId | undefined {
  if (a.stage) return a.stage; // the server derives it for every entry it can
  if (a.target && STAGE_IDS.has(a.target)) return a.target as StageId;
  const p = a.action.split('.')[0];
  if (p === 'document') return 'documents';
  if (p === 'plan') return 'plan';
  if (p === 'intake') return 'intake';
  if (p === 'question') return 'quality';
  if (p === 'jira') return 'jira';
  if (p === 'results') return 'progress';
  if (a.target) {
    const pre = a.target.split('-')[0];
    const kind = ({ REQ: 'requirement', Q: 'question', CAP: 'capability', CMP: 'component', STO: 'backlog', TC: 'test', RSK: 'risk', SEC: 'section' } as const)[pre as 'REQ'];
    if (kind) { const s = stageOfKind(kind); return s === 'change' ? undefined : s; }
  }
  return undefined;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Who did it, as a person reads it: never a raw user id. */
function personOf(r: { userName?: string; userId?: string }): string {
  const n = (r.userName || r.userId || '').trim();
  if (!n) return 'Unknown';
  if (n === 'source-documents') return 'From the source documents';
  if (n === 'planner' || n === 'system') return 'Document Forge';
  if (UUID.test(n)) return 'A former user';
  return n;
}

function AuditTab({ projectKey }: { projectKey: string }) {
  const [rows, setRows] = useState<AuditEntry[]>();
  const [err, setErr] = useState<string>();
  const [who, setWho] = useState('');
  const [action, setAction] = useState('');
  const [stage, setStage] = useState('');
  const load = useCallback(() => { setErr(undefined); api.governance.audit({ project: projectKey, limit: 500 }).then(setRows).catch((e) => setErr(messageOf(e))); }, [projectKey]);
  useEffect(load, [load]);
  const people = useMemo(() => [...new Set((rows ?? []).map(personOf))].sort(), [rows]);
  const actions = useMemo(() => [...new Set((rows ?? []).map((r) => r.action))].sort(), [rows]);
  const shown = useMemo(() => (rows ?? []).filter((r) => (!who || personOf(r) === who) && (!action || r.action === action) && (!stage || stageOf(r) === stage)), [rows, who, action, stage]);
  if (err) return <ErrorState compact title="The audit log could not be loaded" message={err} onRetry={load} />;
  if (!rows) return <Loading lines={8} label="Loading the audit log" />;
  const generated = rows.filter((r) => r.model).length;
  const cols: Column<AuditEntry>[] = [
    { key: 'at', header: 'When', tight: true, sort: (r) => r.at, render: (r) => <span className="num nowrap">{when(r.at)}</span> },
    { key: 'who', header: 'Who', sort: personOf, render: (r) => personOf(r) },
    { key: 'what', header: 'What happened', sort: (r) => r.action, render: (r) => (
      <div className="audit-what">
        <span>{actionWords(r.action)}{r.target && !UUID.test(r.target) && <> <span className="id">{r.target}</span></>}</span>
        {r.detail && <span className="small muted">{r.detail}</span>}
        {r.model && <span className="xsmall gen-line"><Icon name="chip" size={12} /> Generated by <b>{modelWords(r.model)}</b>{r.promptVersion && <> with prompt <code>{r.promptVersion}</code></>}</span>}
      </div>
    ) },
    { key: 'stage', header: 'Stage', tight: true, sort: (r) => stageMeta(stageOf(r) ?? '')?.n ?? 99, render: (r) => { const s = stageMeta(stageOf(r) ?? ''); return s ? <span className="small">{s.n}. {s.label}</span> : <span className="muted small">Project</span>; } },
  ];
  return (
    <div className="stack">
      <div className="row wrap audit-filters">
        <label className="small" htmlFor="af-who">Person</label>
        <select id="af-who" className="select sm" value={who} onChange={(e) => setWho(e.target.value)}><option value="">Everyone</option>{people.map((p) => <option key={p}>{p}</option>)}</select>
        <label className="small" htmlFor="af-action">Action</label>
        <select id="af-action" className="select sm" value={action} onChange={(e) => setAction(e.target.value)}><option value="">Any action</option>{actions.map((a) => <option key={a} value={a}>{actionWords(a)}</option>)}</select>
        <label className="small" htmlFor="af-stage">Stage</label>
        <select id="af-stage" className="select sm" value={stage} onChange={(e) => setStage(e.target.value)}><option value="">Any stage</option>{STAGES.map((s) => <option key={s.id} value={s.id}>{s.n}. {s.label}</option>)}</select>
        <span className="spacer" />
        <span className="small muted">{shown.length} of {plural(rows.length, 'entry', 'entries')} · {generated} generated by a model</span>
      </div>
      <Table rows={shown} columns={cols} rowKey={(r) => r.id} label="Audit log" initialSort={{ key: 'at', dir: 'desc' }}
        empty={<Empty icon="governance" title="Nothing matches these filters" why="Clear a filter to see more of the log." />} />
      <p className="xsmall muted">The log is append-only. Entries are written by the server when an action succeeds; nobody, including an admin, can edit or remove them from this screen.</p>
    </div>
  );
}

// ---------- agent cards ----------
function CardsTab() {
  const { key = '' } = useParams();
  const [cards, setCards] = useState<AgentCard[]>();
  const [err, setErr] = useState<string>();
  const load = useCallback(() => { setErr(undefined); api.pipeline.agentCards().then(setCards).catch((e) => setErr(messageOf(e))); }, []);
  useEffect(load, [load]);
  const exportAll = () => saveJson('agent-cards.json', cards);
  if (err) return <ErrorState compact title="The agent cards could not be loaded" message={err} onRetry={load} />;
  if (!cards) return <Loading variant="cards" label="Loading the agent cards" />;
  return (
    <div className="stack">
      <div className="row wrap">
        <p className="small muted cards-lead">One card per stage: what the agent does, the human role it supports, what it reads and produces, the prompt version in use, and the human gate that must be passed. The cards are reusable on other projects.</p>
        <span className="spacer" />
        <Link className="btn sm primary" to={`/p/${key}/storyboard`}><Icon name="play" />Play the storyboard</Link>
        <Button size="sm" icon="file" onClick={exportAll}>Export all as JSON</Button>
      </div>
      <div className="agent-grid">
        {cards.map((c) => {
          const s = stageMeta(c.stage);
          return (
            <article key={c.stage} className="card agent-card" aria-labelledby={`ac-${c.stage}`}>
              <header className="agent-head">
                <span className="eyebrow">Stage {s?.n} · {s?.label}</span>
                <h3 id={`ac-${c.stage}`}>{c.agentName}</h3>
                <span className="small muted">Supports the {c.supportsRole}</span>
              </header>
              <p className="small">{c.purpose}</p>
              <div className="agent-io">
                <div><span className="eyebrow">Reads</span><ul>{c.inputs.map((x) => <li key={x}>{x}</li>)}</ul></div>
                <div><span className="eyebrow">Produces</span><ul>{c.deliverables.map((x) => <li key={x}>{x}</li>)}</ul></div>
              </div>
              <p className="agent-gate small"><Icon name="shield" size={14} /> <span><b>Human gate.</b> {c.humanGate}</span></p>
              <footer className="row agent-foot">
                <span className="xsmall muted">Prompt</span><code className="xsmall">{c.promptVersion}</code>
                <span className="spacer" />
                <Button size="sm" variant="ghost" icon="copy" onClick={() => { void navigator.clipboard.writeText(JSON.stringify(c, null, 2)).then(() => toast(`The ${c.agentName} card was copied as JSON.`, 'green'), () => toast('The browser did not allow copying.', 'amber')); }}>Copy JSON</Button>
              </footer>
            </article>
          );
        })}
      </div>
    </div>
  );
}
function saveJson(name: string, data: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- evaluation set ----------
function EvalsTab() {
  const role = useRole();
  const project = useProject((s) => s.project);
  const [data, setData] = useState<{ cases: EvalCase[]; runs: Run[] }>();
  const [err, setErr] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState<string>();
  const load = useCallback(() => { if (!project) return; setErr(undefined); api.governance.evals(project.id).then((d) => { setData(d); setPick(d.runs[0]?.id); }).catch((e) => setErr(messageOf(e))); }, [project]);
  useEffect(load, [load]);
  const run = async () => {
    if (!project) return;
    setBusy(true);
    try { const r = await api.governance.runEvals(project.id); toast(`Scored ${fmt(r.total)} of ${r.max}${r.previousTotal !== undefined ? ` (previously ${fmt(r.previousTotal)})` : ''}.`, 'green'); load(); }
    catch (e) { toast(messageOf(e), 'red'); } finally { setBusy(false); }
  };
  if (err) return <ErrorState compact title="The evaluation set could not be loaded" message={err} onRetry={load} />;
  if (!data) return <Loading lines={8} label="Loading the evaluation set" />;
  const cur = data.runs.find((r) => r.id === pick) ?? data.runs[0];
  const prev = cur ? data.runs[data.runs.indexOf(cur) + 1] : undefined;
  const delta = cur && cur.previousTotal !== undefined ? cur.total - cur.previousTotal : undefined;
  const reason = can.admin(role) ? undefined : whyNot.admin(role);
  const rows = data.cases.map((c) => ({ c, s: cur?.scores.find((x) => x.caseId === c.id), p: prev?.scores.find((x) => x.caseId === c.id) }));
  const cols: Column<(typeof rows)[number]>[] = [
    { key: 'case', header: 'Case', sort: (r) => r.c.name, render: (r) => <div className="eval-case"><b>{r.c.name}</b><span className="small muted">{r.c.description}</span></div> },
    { key: 'stage', header: 'Stage', tight: true, sort: (r) => stageMeta(r.c.stage)?.n ?? 0, render: (r) => <span className="small">{stageMeta(r.c.stage)?.label}</span> },
    { key: 'score', header: 'Score', tight: true, num: true, sort: (r) => r.s?.score ?? -1, render: (r) => r.s ? <ScoreCell s={r.s.score} max={r.s.max} prev={r.p?.score} /> : <span className="muted">Not run</span> },
    { key: 'notes', header: 'Notes', render: (r) => r.s?.notes.length ? <ul className="eval-notes">{r.s.notes.map((n, i) => <li key={i}>{n}</li>)}</ul> : <span className="muted small">No notes</span> },
  ];
  return (
    <div className="stack">
      <div className="eval-summary card">
        {cur ? (
          <>
            <div className="eval-total">
              <span className="eyebrow">Latest total</span>
              <span className="big num">{fmt(cur.total)}<span className="muted"> / {cur.max}</span></span>
              {delta !== undefined && <span className={`delta ${delta > 0 ? 'up' : delta < 0 ? 'down' : ''}`}>{delta > 0 ? '▲' : delta < 0 ? '▼' : '='} {delta > 0 ? '+' : ''}{fmt(delta)} on the previous run ({fmt(cur.previousTotal!)})</span>}
            </div>
            <dl className="dl eval-meta">
              <dt>Ran</dt><dd>{when(cur.ranAt)}</dd>
              <dt>Provider</dt><dd>{cur.provider} · <code>{cur.model}</code></dd>
              <dt>Prompts</dt><dd className="row wrap">{Object.entries(cur.promptVersions).map(([k, v]) => <code key={k} className="pv" title={k}>{v}</code>)}</dd>
            </dl>
          </>
        ) : <p className="muted">The evaluation set has not been run on this project yet.</p>}
        <div className="eval-actions">
          <Button variant="primary" icon="play" onClick={run} disabled={busy} disabledReason={reason}>{busy ? 'Scoring' : 'Run the evaluation set'}</Button>
          <span className="xsmall muted">Scores the current graph against {plural(data.cases.length, 'fixed case')}. It does not call the model.</span>
        </div>
      </div>
      {data.runs.length > 1 && (
        <div className="row wrap eval-runs">
          <span className="small muted">Runs</span>
          {data.runs.map((r) => (
            <button key={r.id} type="button" className={`run-chip${r.id === cur?.id ? ' on' : ''}`} aria-pressed={r.id === cur?.id} onClick={() => setPick(r.id)}>
              <span className="num">{fmt(r.total)}/{r.max}</span><span className="xsmall muted">{new Date(r.ranAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</span>
            </button>
          ))}
        </div>
      )}
      <Table rows={rows} columns={cols} rowKey={(r) => r.c.id} label="Evaluation cases" rowClass={(r) => (r.s && r.s.score < r.s.max * 0.6 ? 'amber-row' : undefined)} />
    </div>
  );
}
const fmt = (n: number) => (Math.round(n * 10) / 10).toString();
function ScoreCell({ s, max, prev }: { s: number; max: number; prev?: number }) {
  const d = prev === undefined ? 0 : s - prev;
  return (
    <span className="score-cell">
      <span className="score-bar" aria-hidden="true"><span style={{ width: `${(s / max) * 100}%` }} className={s >= max ? 'full' : s < max * 0.6 ? 'low' : ''} /></span>
      <span className="num">{fmt(s)}</span>
      {d !== 0 && <span className={`delta xsmall ${d > 0 ? 'up' : 'down'}`} title={`Previous run: ${fmt(prev!)}`}>{d > 0 ? '▲' : '▼'}</span>}
    </span>
  );
}

// ---------- regeneration proposals ----------
const nodeText = (n?: { title: string; data: unknown }) => {
  if (!n) return '';
  const d = (n.data ?? {}) as Record<string, unknown>;
  return String(d.statement ?? d.description ?? d.question ?? n.title ?? '');
};
function ProposalsTab({ projectKey, onCount }: { projectKey: string; onCount: (n: number) => void }) {
  const role = useRole();
  const [rows, setRows] = useState<Proposal[]>();
  const [err, setErr] = useState<string>();
  const load = useCallback(() => { setErr(undefined); api.graph.proposals(projectKey).then((p) => { setRows(p); onCount(p.length); }).catch((e) => setErr(messageOf(e))); }, [projectKey, onCount]);
  useEffect(load, [load]);
  const decide = async (p: Proposal, accept: boolean) => {
    try {
      if (accept) await api.graph.acceptProposal(projectKey, p.id); else await api.graph.dismissProposal(projectKey, p.id);
      toast(accept ? `${p.nodeId} now uses the regenerated text.` : `Kept the human edit on ${p.nodeId}.`, 'green'); load();
    } catch (e) { toast(messageOf(e), 'red'); }
  };
  if (err) return <ErrorState compact title="The proposals could not be loaded" message={err} onRetry={load} />;
  if (!rows) return <Loading lines={5} label="Loading proposals" />;
  if (!rows.length) return <Empty icon="check" title="No proposals waiting" why="When a stage is run again and the model writes something different for an item a person edited, the new text waits here instead of overwriting the edit." />;
  const reason = can.edit(role) ? undefined : whyNot.edit(role);
  return (
    <div className="stack">
      <p className="small muted">A stage was run again after a person edited these items. The edit is kept until someone chooses.</p>
      {rows.map((p) => {
        const s = stageMeta(p.stage ?? '');
        return (
          <article key={p.id} className="card gov-proposal" aria-labelledby={`pr-${p.id}`}>
            <div className="card-head"><h3 id={`pr-${p.id}`}><span className="id">{p.nodeId}</span> {p.current?.title ?? p.proposed.title}</h3><span className="spacer" />{s && <Pill tone="quiet" dot={false}>{s.n}. {s.label}</Pill>}<span className="xsmall muted">{when(p.createdAt)}</span></div>
            <div className="card-body stack">
              <Diff mode="side" before={nodeText(p.current)} after={nodeText(p.proposed)} beforeLabel="Human edit (in use)" afterLabel="Regenerated" />
              {p.proposed.assumption && <Tag tone="amber">The regenerated text is an assumption</Tag>}
              <div className="row"><Button variant="primary" icon="check" onClick={() => void decide(p, false)} disabledReason={reason}>Keep mine</Button><Button onClick={() => void decide(p, true)} disabledReason={reason}>Use regenerated</Button></div>
            </div>
          </article>
        );
      })}
    </div>
  );
}

// ---------- scrub report ----------
const CAT: Record<string, string> = { ssn: 'Social security numbers', phone: 'Phone numbers', email: 'Email addresses', dob: 'Dates of birth', 'member-id': 'Member identifiers', mrn: 'Medical record numbers', name: 'Personal names', address: 'Street addresses', npi: 'Provider identifiers', account: 'Account numbers', ip: 'IP addresses' };
function ScrubTab({ projectKey }: { projectKey: string }) {
  const docs = useProject((s) => s.docs);
  const [versions, setVersions] = useState<Record<string, SourceDocVersion | 'error'>>({});
  useEffect(() => {
    for (const d of docs) api.intake.version(projectKey, d.id, d.currentVersion).then((v) => setVersions((s) => ({ ...s, [d.id]: v }))).catch(() => setVersions((s) => ({ ...s, [d.id]: 'error' })));
  }, [docs, projectKey]);
  if (!docs.length) return <Empty icon="scrub" title="No documents uploaded" why="Upload documents in Intake. Each one is scrubbed of personal data before anything else reads it." />;
  const loaded = Object.values(versions).filter((v): v is SourceDocVersion => v !== 'error');
  const totals: Record<string, number> = {};
  for (const v of loaded) for (const [k, n] of Object.entries(v.scrub.counts)) totals[k] = (totals[k] ?? 0) + n;
  const all = Object.values(totals).reduce((a, b) => a + b, 0);
  const cats = Object.keys(totals).sort((a, b) => totals[b] - totals[a]);
  return (
    <div className="stack">
      <div className="stats">
        <Stat value={docs.length} label={docs.length === 1 ? 'document scanned' : 'documents scanned'} />
        <Stat value={all} label="values replaced" tone={all ? 'green' : undefined} />
        <Stat value={cats.length} label="kinds of personal data" />
      </div>
      <Callout tone="green" icon="scrub">Personal data is replaced with placeholders such as <code>[MEMBER-ID-1]</code> when a file is read. The model, every screen and all 31 generated documents only ever see the scrubbed text, so exports never carry the original values.</Callout>
      <div className="table-wrap">
        <table className="table scrub-table">
          <thead><tr><th scope="col">Document</th>{cats.map((c) => <th key={c} scope="col" className="num">{CAT[c] ?? c}</th>)}<th scope="col" className="num">Total</th></tr></thead>
          <tbody>
            {docs.map((d) => {
              const v = versions[d.id];
              return (
                <tr key={d.id}>
                  <td className="scrub-doc"><Icon name="file" size={14} /><span><span className="scrub-name">{d.name}</span><span className="xsmall muted">Version {d.currentVersion}</span></span></td>
                  {v === 'error' ? <td colSpan={cats.length + 1} className="muted small">The scrub report for this document could not be loaded.</td> : !v ? <td colSpan={cats.length + 1} className="muted small">Loading</td> : (
                    <>{cats.map((c) => <td key={c} className="num">{v.scrub.counts[c] || <span className="muted">0</span>}</td>)}<td className="num"><b>{Object.values(v.scrub.counts).reduce((a, b) => a + b, 0)}</b></td></>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="xsmall muted">Counts are for the current version of each document. Masked previews of each finding are on the Intake screen.</p>
    </div>
  );
}

// ---------- responsible use ----------
function ResponsibleUse() {
  const system = useUi((s) => s.system);
  const active = system?.providers.find((p) => p.active);
  const replay = !active || active.id === 'mock';
  return (
    <div className="use-panel">
      <section className="card use-card">
        <h3><Icon name="shield" size={16} /> For internal delivery work only</h3>
        <p>Document Forge drafts requirements, designs, backlogs, tests and documents for a delivery team to check and own. It is not a system of record and does not make decisions about members, patients, claims or payments.</p>
      </section>
      <section className="card use-card">
        <h3><Icon name="network" size={16} /> What leaves this machine</h3>
        {replay
          ? <p><b>Nothing, right now.</b> The app is in replay mode: stages are drafted from recorded responses and no text is sent anywhere.</p>
          : <p>Only <b>scrubbed text</b> (sentences with personal data already replaced by placeholders) is sent, and only to the configured provider: <b>{active?.label}</b>. Uploaded files, original values and the scrub map stay on this machine.</p>}
        <p className="small muted">In replay mode nothing is sent at all. An admin chooses the provider in Settings.</p>
      </section>
      <section className="card use-card">
        <h3><Icon name="users" size={16} /> A person approves every stage</h3>
        <p>No stage moves forward on its own. Each one waits for a named person to approve it, and every approval, edit, run and export is written to the audit log with who did it and when. Anything the source does not state is marked as an assumption until a person confirms it.</p>
      </section>
      <section className="card use-card">
        <h3><Icon name="rules" size={16} /> How quality is checked</h3>
        <p>A fixed evaluation set scores each run of the prompts, and the score is kept with the provider, model and prompt versions used, so a change that makes drafts worse is visible before it reaches a project.</p>
      </section>
    </div>
  );
}
