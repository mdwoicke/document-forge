// Stage 9, Jira: two separate paths. The export file always works (validation, preview, CSV or Excel,
// import steps). Pushing directly is optional: connection, field mapping, a dry run that shows exactly
// what would change, a deliberate confirm, the result, and a history with roll back.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { JiraPlanItem, LevelNames } from '@shared/types.ts';
import { api, ApiError, MOCK, messageOf, type JiraConnectionReport, type JiraDryRunOut, type JiraNotice, type JiraMappingView, type JiraPushOut, type JiraRollbackPreview, type JiraValidation, type JiraRowsView } from '../../api/client.ts';
import { useProject } from '../../store/project.ts';
import { can, useRole, whyNot } from '../../store/session.ts';
import { toast } from '../../store/ui.ts';
import { useScreenAction, SHORTCUTS } from '../../shell/keyboard.ts';
import { Button, Callout, Field, PageHead, Section, Segmented, Stat, Tabs, TabPanel, Tag, plural } from '../../components/primitives.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { Diff } from '../../components/Diff.tsx';
import { ErrorState, Loading, Empty } from '../../components/states.tsx';
import { lastTest, rememberTest, testedWhen } from './lastConnection.ts';
import { TraceTarget } from '../../trace/TraceTarget.tsx';
import { addShortcutGroup } from '../automation/CommandBlock.tsx';
import '../../styles/screens-jira.css';
import { REGISTER_JIRA_NOTE, SHARED_JIRA_MESSAGE, useRegisterMode } from '../register/register-mode.ts';

addShortcutGroup(SHORTCUTS, 'Jira', [
  { keys: ['Ctrl', 'K'], does: 'Then "dry run", "download CSV" or "test the Jira connection"' },
]);

type TabId = 'export' | 'push' | 'history';
const fmtTime = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const keyList = (keys: string[]) => (keys.length > 8 ? `${keys.slice(0, 8).join(', ')} and ${keys.length - 8} more` : keys.join(', '));
const browse = (site: string, key: string) => `${site.replace(/\/+$/, '')}/browse/${key}`;

export default function JiraScreen() {
  const { key = '' } = useParams();
  const [tab, setTab] = useState<TabId>('export');
  const [pushes, setPushes] = useState<JiraPushOut[]>();
  const loadPushes = useCallback(() => { api.jira.pushes(key).then(setPushes, () => setPushes([])); }, [key]);
  useEffect(loadPushes, [loadPushes]);
  const toPush = useCallback(() => setTab('push'), []);
  useScreenAction('jira.open-push', 'Push to Jira: connection, mapping and dry run', toPush);
  // shared Jira mode: the server refuses every push, dry run, connection test and rollback, so the controls are not offered
  const { mode: regMode } = useRegisterMode(key);
  return (
    <div className="jira-screen">
      <PageHead eyebrow="Stage 9 · Jira" title="Jira"
        lede="Two ways to get the backlog into Jira. Download a file and import it yourself, which always works, or push directly after a dry run that shows every change first." />
      {(regMode.sharedJira || regMode.register) && (
        <div data-testid="jira-register-notice" style={{ display: 'grid', gap: 'var(--s2)', marginBottom: 'var(--s4)' }}>
          {regMode.sharedJira && <Callout tone="amber" icon="lock">{SHARED_JIRA_MESSAGE}</Callout>}
          {regMode.register && <Callout icon="info">{REGISTER_JIRA_NOTE} <Link to={`/p/${encodeURIComponent(key)}/register/jira`}>Open Register, Jira file</Link></Callout>}
        </div>
      )}
      <Tabs idBase="jira" label="Jira" value={tab} onChange={setTab} tabs={[
        { id: 'export', label: 'Export file' },
        { id: 'push', label: 'Push to Jira' },
        { id: 'history', label: 'Push history', count: pushes?.length || undefined },
      ]} />
      <TabPanel idBase="jira" id={tab}>
        {tab === 'export' && <ExportPath projectKey={key} />}
        {tab === 'push' && (regMode.sharedJira ? <Callout tone="amber" icon="lock">The connection test, the dry run and the push are switched off while shared Jira mode is on. Use the Export file tab.</Callout> : <PushPath projectKey={key} onPushed={loadPushes} goHistory={() => setTab('history')} />)}
        {tab === 'history' && (regMode.sharedJira
          ? <><Callout tone="amber" icon="lock">Rollback is switched off while shared Jira mode is on. Past pushes are listed for the record.</Callout>
            <fieldset disabled aria-label="Push history, rollback switched off" style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}><History projectKey={key} pushes={pushes} onChange={loadPushes} /></fieldset></>
          : <History projectKey={key} pushes={pushes} onChange={loadPushes} />)}
      </TabPanel>
    </div>
  );
}

// ======================================================= export path
interface PreviewRow { id: string; type: string; summary: string; parent: string; points: string; forgeId: string; depth: number }
/** The preview rows from GET /jira/rows: the same rows as the CSV, with the depth worked out from Parent. */
function toRows(view: JiraRowsView): PreviewRow[] {
  const col = (n: string) => view.headers.findIndex((h) => h.trim().toLowerCase() === n.toLowerCase());
  const pts = col('Story Points');
  const rows = view.meta.map((m, i) => ({ id: m.issueId, type: m.issueType, summary: m.summary, parent: m.parentIssueId, points: pts >= 0 ? view.rows[i]?.[pts] ?? '' : '', forgeId: m.nodeId, depth: 0 }));
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const r of rows) { let d = 0; let p = r.parent; const seen = new Set<string>(); while (p && byId.has(p) && !seen.has(p) && d < 6) { seen.add(p); d++; p = byId.get(p)!.parent; } r.depth = d; }
  return rows;
}

function ExportPath({ projectKey }: { projectKey: string }) {
  const [val, setVal] = useState<JiraValidation>();
  const [rows, setRows] = useState<PreviewRow[]>();
  const [trace, setTrace] = useState<boolean>();
  const [linkCol, setLinkCol] = useState<string>();
  const [err, setErr] = useState<string>();
  const load = useCallback(async () => {
    try {
      setErr(undefined);
      const view = await api.jira.rows(projectKey);
      setVal(view.validation); setRows(toRows(view)); setTrace(view.traceIncluded);
      setLinkCol(view.headers.find((h) => /^(outward|inward) issue link \(/i.test(h.trim())));
    } catch (e) { setErr(messageOf(e)); }
  }, [projectKey]);
  useEffect(() => { void load(); }, [load]);
  const download = useCallback(async (format: 'csv' | 'xlsx') => {
    if (!MOCK) { const a = document.createElement('a'); a.href = api.jira.exportUrl(projectKey, format); a.download = ''; document.body.appendChild(a); a.click(); a.remove(); return; }
    try {
      if (format === 'xlsx') { await api.jira.validate(projectKey); throw new ApiError('invalid', 'The mock server cannot build an Excel workbook. Run the real server, or download the CSV.'); }
      const text = await api.jira.exportText(projectKey);
      const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
      const a = document.createElement('a'); a.href = url; a.download = `${projectKey.toLowerCase()}-jira-import.csv`; a.click(); URL.revokeObjectURL(url);
    } catch (e) { toast(messageOf(e), 'red'); }
  }, [projectKey]);
  const csv = useCallback(() => void download('csv'), [download]);
  useScreenAction('jira.download-csv', 'Download the Jira import file (CSV)', csv);

  if (err) return <ErrorState message={err} onRetry={() => void load()} />;
  if (!val || !rows) return <Loading lines={8} label="Checking the export" />;
  const counts = rows.reduce<Record<string, number>>((m, r) => ({ ...m, [r.type]: (m[r.type] ?? 0) + 1 }), {});
  return (
    <div className="stack-lg">
      <Section title="1. Check" aside={<span className="muted small">Jira's importer keeps the hierarchy only when every parent comes before its children.</span>}>
        {!val.ok
          ? <Callout tone="red" icon="alert"><b>The file would not import cleanly.</b> Fix these first; the rows are numbered as in the file.</Callout>
          : val.warnings.length
            ? <Callout tone="amber" icon="alert"><b>Passes with {plural(val.warnings.length, 'warning')}.</b> {plural(val.rows, 'row')}, every parent listed before its children, every Issue ID unique. The file imports, but read the warnings below: each one changes what lands in Jira.</Callout>
            : <Callout tone="green" icon="check"><b>The file passes the hierarchy checks.</b> {plural(val.rows, 'row')}, every parent listed before its children, every Issue ID unique.</Callout>}
        {val.errors.length > 0 && <ul className="jira-issues list-plain">{val.errors.map((e, i) => <li key={i}><span className="id">row {e.row}</span> <span className="id">{e.issueId}</span> {e.message}</li>)}</ul>}
        {val.warnings.length > 0 && <ExportWarnings projectKey={projectKey} val={val} onChanged={() => void load()} />}
      </Section>
      <TraceAddress included={trace} onSaved={() => void load()} />
      <Section title="2. Preview" aside={<span className="muted small">{Object.entries(counts).map(([t, n]) => plural(n, t.toLowerCase(), t.toLowerCase().replace(/y$/, 'ie') + 's')).join(', ')}</span>}>
        <div className="table-wrap jira-preview" style={{ maxHeight: 420 }}>
          <table className="table">
            <thead><tr><th className="tight">Issue ID</th><th>Summary</th><th className="tight">Type</th><th className="tight">Parent</th><th className="tight num">Points</th><th className="tight">Forge ID</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <TraceTarget key={r.id} id={r.forgeId} as="tr" title={r.summary}>
                  <td className="num tight">{r.id}</td>
                  <td><span className="indent" style={{ paddingLeft: r.depth * 18 }}>{r.depth > 0 && <span className="elbow" aria-hidden="true" />}{r.summary}</span></td>
                  <td className="tight"><span className={`itype t-${r.type.toLowerCase().replace(/[^a-z]/g, '')}`}>{r.type}</span></td>
                  <td className="num tight muted">{r.parent || '-'}</td>
                  <td className="num tight">{r.points}</td>
                  <td className="tight"><span className="id">{r.forgeId}</span></td>
                </TraceTarget>
              ))}
            </tbody>
          </table>
        </div>
        <p className="small muted">Features are not sent as issues unless a Feature work type is mapped on the Push to Jira tab: Jira has no level between epic and story by default. Each story names its feature in the description and carries the label feature-&lt;id&gt;. Test cases are standard Test issues, so they cannot sit under a story; each names its story's Issue ID in the issue link column, which the importer turns into a link, and also carries the label tests-&lt;story id&gt;.</p>
      </Section>
      <Section title="3. Download">
        <div className="row wrap">
          <Button variant="primary" icon="file" onClick={() => void download('csv')}>Download CSV</Button>
          <Button icon="file" onClick={() => void download('xlsx')}>Download Excel</Button>
          <span className="small muted">The Excel file has the same rows plus a sheet with these import steps.</span>
        </div>
      </Section>
      <Section title="4. Import into Jira">
        <p className="small">The file works with both kinds of Jira. Some columns are for one of them only, so map them as shown and leave the others unmapped.</p>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Column</th><th>Jira Cloud</th><th>Jira Data Center</th></tr></thead>
            <tbody>
              <tr><td>Issue ID</td><td>Work item ID</td><td>Issue Id</td></tr>
              <tr><td>Parent</td><td>Parent</td><td>Leave unmapped</td></tr>
              <tr><td>Epic Name</td><td>Leave unmapped</td><td>Epic Name</td></tr>
              <tr><td>Epic Link</td><td>Leave unmapped</td><td>Epic Link</td></tr>
              <tr><td>Parent (sub-tasks only)</td><td>Leave unmapped</td><td>Parent Id</td></tr>
              {linkCol && <tr><td>{linkCol}</td><td>Map to a link type, then choose <i>tests</i></td><td>Issue link, type <i>Tests</i></td></tr>}
            </tbody>
          </table>
        </div>
        <ol className="import-steps">
          <li>In Jira Cloud, open the project, then <b>Settings</b> (the cog, top right) and choose <b>System</b>, then <b>External system import</b>, then <b>CSV</b>. On a team-managed project use <b>Import work items</b> from the project's menu instead. In Jira Data Center, open <b>Administration</b>, then <b>System</b>, then <b>External system import</b>, then <b>CSV</b>.</li>
          <li>Choose the downloaded file. Leave the delimiter as a comma and the encoding as UTF-8.</li>
          <li>Pick the Jira project to import into. Check that its issue types include the ones in the file: {Object.keys(counts).join(', ')}.</li>
          <li>On the field mapping page, map the hierarchy columns as in the table above; that is what keeps epics, stories and sub-tasks together. Map every <b>Labels</b> column to <i>Labels</i>, <b>Story Points</b> and <b>Acceptance Criteria</b> to your site's fields, and <b>Forge ID</b> to a text field so the issues can be traced back.</li>
          {linkCol && <li>Map <b>{linkCol}</b> to an issue link so each test is linked to the story it checks: in Jira Cloud choose <i>Map to a link type</i>, then <i>tests</i>; in Jira Data Center choose the link type <i>Tests</i>. The link type must already exist in Jira (an admin adds it under Issue linking). If your site has no Tests link type, choose <i>relates to</i> instead. The column holds the story's Issue ID from this file.</li>}
          <li>Run the validation step Jira offers, then start the import. Jira creates parents first because they come first in the file.</li>
          <li>Keep the file: importing it again creates duplicate issues and duplicate links, so to send later changes use a new export of only the new items, or the direct push (Jira Cloud only).</li>
        </ol>
      </Section>
    </div>
  );
}

const NOTICE_GROUP: Record<JiraNotice['code'], string> = {
  'two-parents': 'Items with more than one parent',
  'test-without-story': 'Test cases linked to no story',
  'subtask-without-parent': 'Sub-tasks without a parent story',
  'skips-a-level': 'Items that skip a Jira level',
  'parent-loop': 'Parent loops',
  'epic-name-shared': 'Epics that share a name',
};

/** A backlog item or test case id as a link to the item on its own screen. */
function ItemLink({ projectKey, id, kind, title }: { projectKey: string; id: string; kind: 'backlog' | 'test'; title?: string }) {
  return <Link className="id item-link" to={`/p/${projectKey}/${kind === 'test' ? 'tests' : 'backlog'}?item=${encodeURIComponent(id)}`} title={title ? `${id}: ${title}` : id}>{id}</Link>;
}

/** The notice's message with each of its item ids turned into a link to the item. */
function linkIds(projectKey: string, n: JiraNotice): ReactNode {
  const byId = new Map(n.items.map((it) => [it.id, it]));
  if (!byId.size) return n.message;
  const esc = [...byId.keys()].sort((a, b) => b.length - a.length).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return n.message.split(new RegExp(`\\b(${esc.join('|')})\\b`)).map((part, i) => {
    const it = byId.get(part);
    return it ? <ItemLink key={i} projectKey={projectKey} {...it} /> : part;
  });
}

/**
 * Every warning under the check banner, grouped, with the items as links. An item with two parents says
 * which parent Jira gets and why, and an author or admin can choose the other one for the next export.
 */
function ExportWarnings({ projectKey, val, onChanged }: { projectKey: string; val: JiraValidation; onChanged: () => void }) {
  const role = useRole();
  const [busy, setBusy] = useState<string>();
  const notices = val.notices ?? [];
  const covered = new Set(notices.map((n) => n.message));
  const other = val.warnings.filter((w) => !covered.has(w));
  const groups = (Object.keys(NOTICE_GROUP) as JiraNotice['code'][]).map((code) => ({ code, list: notices.filter((n) => n.code === code) })).filter((g) => g.list.length);
  const editWhy = can.edit(role) ? undefined : `Your role is ${role ?? 'unknown'}. Only an author or an admin can choose the parent.`;
  const choose = async (childId: string, parentId: string | null) => {
    setBusy(childId);
    try { await api.jira.chooseParent(projectKey, childId, parentId); toast(parentId ? `${childId} goes under ${parentId} in the next export and push.` : `${childId} goes back under the parent linked first.`, 'green'); onChanged(); }
    catch (e) { toast(messageOf(e), 'red'); }
    finally { setBusy(undefined); }
  };
  return (
    <div className="jira-warnings stack-sm" aria-label="Warnings">
      {groups.map((g) => (
        <div key={g.code} className="warn-group">
          <h4>{NOTICE_GROUP[g.code]} <span className="muted">({g.list.length})</span></h4>
          <ul className="list-plain">
            {g.list.map((n, i) => {
              const c = n.choice;
              if (!c) return <li key={i}><Icon name="alert" size={14} /><span>{linkIds(projectKey, n)}</span></li>;
              const child = n.items.find((it) => it.id === c.childId);
              const others = c.candidates.filter((x) => x.id !== c.chosen);
              return (
                <li key={i}>
                  <Icon name="alert" size={14} />
                  <span className="grow">
                    <ItemLink projectKey={projectKey} id={c.childId} kind="backlog" title={child?.title} /> has {c.candidates.length} parents: {c.candidates.map((x, j) => <span key={x.id}>{j > 0 && ', '}<ItemLink projectKey={projectKey} id={x.id} kind="backlog" title={x.title} /></span>)}. Jira allows one, so the file uses <b>{c.chosen}</b>{' '}
                    {c.why === 'person' ? <>because {c.chosenBy ?? 'a person'} chose it{c.chosenAt ? ` on ${fmtTime(c.chosenAt)}` : ''}.</> : <>because it was linked first.</>}
                    <span className="row wrap warn-actions">
                      {others.map((x) => <Button key={x.id} size="sm" onClick={() => void choose(c.childId, x.id)} disabled={busy === c.childId} disabledReason={editWhy}>Use {x.id} instead</Button>)}
                      {c.why === 'person' && <Button size="sm" variant="ghost" onClick={() => void choose(c.childId, null)} disabled={busy === c.childId} disabledReason={editWhy}>Go back to the parent linked first</Button>}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {other.length > 0 && (
        <div className="warn-group">
          {groups.length > 0 && <h4>Other notes <span className="muted">({other.length})</span></h4>}
          <ul className="list-plain">{other.map((w, i) => <li key={i}><Icon name="alert" size={14} /><span>{w}</span></li>)}</ul>
        </div>
      )}
      {groups.some((g) => g.code === 'two-parents') && <p className="xsmall muted">Choosing a parent changes only what is sent to Jira, not the backlog. It is used by the next download and the next dry run.</p>}
    </div>
  );
}

/** Trace links in Jira descriptions need the address people open Document Forge at. Admins set it here. */
function TraceAddress({ included, onSaved }: { included?: boolean; onSaved: () => void }) {
  const role = useRole();
  const [site, setSite] = useState<string>();
  const [val, setVal] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => { api.jira.site().then((s) => { setSite(s.publicUrl ?? ''); setVal(s.publicUrl ?? ''); }, () => setSite('')); }, []);
  if (included === undefined || site === undefined) return null;
  const save = async () => {
    setSaving(true);
    try { const s = await api.jira.saveSite({ publicUrl: val.trim() }); setSite(s.publicUrl ?? ''); setVal(s.publicUrl ?? ''); toast(s.publicUrl ? 'Trace links will point to this address.' : 'Trace links are turned off.', 'green'); onSaved(); }
    catch (e) { toast(messageOf(e), 'red'); }
    finally { setSaving(false); }
  };
  const form = can.admin(role) && (
    <div className="row wrap">
      <Field label="Document Forge address" htmlFor="jira-public-url" hint="The address people open Document Forge at, for example https://forge.example.com. Leave empty for no trace links.">
        <input id="jira-public-url" className="input" value={val} onChange={(e) => setVal(e.target.value)} placeholder="https://" />
      </Field>
      <Button onClick={() => void save()} disabled={saving || val.trim() === site}>Save address</Button>
    </div>
  );
  if (included) return (
    <div className="stack-sm">
      <p className="small muted"><Icon name="info" size={14} /> Each description ends with a trace link to {site || 'Document Forge'}.</p>
      {form}
    </div>
  );
  return (
    <div className="stack-sm">
      <Callout icon="info"><b>No trace links in this file.</b> Document Forge does not know the address people open it at, so the descriptions leave the trace link out rather than point at this computer. {can.admin(role) ? 'Set the address below, or start the server with FORGE_PUBLIC_URL set.' : 'Ask an admin to set the Document Forge address on this screen.'}</Callout>
      {form}
    </div>
  );
}

// ======================================================= push path
type ConnState = { kind: 'idle' } | { kind: 'checking' } | { kind: 'ok'; report: JiraConnectionReport } | { kind: 'unset'; message: string } | { kind: 'down'; message: string } | { kind: 'error'; message: string };

function PushPath({ projectKey, onPushed, goHistory }: { projectKey: string; onPushed: () => void; goHistory: () => void }) {
  const role = useRole();
  const [map, setMap] = useState<JiraMappingView>();
  const [mapErr, setMapErr] = useState<string>();
  // The last result from this browser tab, if any; opening the tab never tests the connection.
  const [conn, setConnState] = useState<ConnState>(() => lastTest<ConnState>(projectKey)?.state ?? { kind: 'idle' });
  const [testedAt, setTestedAt] = useState<string | undefined>(() => lastTest<ConnState>(projectKey)?.at);
  const setConn = useCallback((c: ConnState) => {
    setConnState(c);
    if (c.kind !== 'checking' && c.kind !== 'idle') { rememberTest(projectKey, c); setTestedAt(lastTest<ConnState>(projectKey)?.at); }
  }, [projectKey]);
  const [dry, setDry] = useState<JiraDryRunOut>();
  const [dryBusy, setDryBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [result, setResult] = useState<JiraPushOut>();
  const [after, setAfter] = useState<JiraDryRunOut>();

  const loadMap = useCallback(() => { api.jira.mapping(projectKey).then(setMap, (e) => setMapErr(messageOf(e))); }, [projectKey]);
  useEffect(loadMap, [loadMap]);
  const test = useCallback(async () => {
    setConn({ kind: 'checking' });
    try { setConn({ kind: 'ok', report: await api.jira.testConnection(projectKey) }); }
    catch (e) {
      const m = messageOf(e);
      if (e instanceof ApiError && e.code === 'jira-unreachable') setConn({ kind: 'down', message: m });
      else if (e instanceof ApiError && e.code === 'invalid' && /not set up|missing|token|site/i.test(m)) setConn({ kind: 'unset', message: m });
      else setConn({ kind: 'error', message: m });
    }
  }, [setConn]);

  const runDry = useCallback(async () => {
    setDryBusy(true); setResult(undefined); setAfter(undefined);
    try { setDry(await api.jira.dryRun(projectKey)); }
    catch (e) {
      if (e instanceof ApiError && e.code === 'jira-unreachable') setConn({ kind: 'down', message: messageOf(e) });
      toast(messageOf(e), 'red');
    } finally { setDryBusy(false); }
  }, [projectKey]);
  const push = async () => {
    if (!dry) return;
    setPushing(true);
    try {
      const r = await api.jira.push(projectKey, dry.id, dry.confirmToken);
      setResult(r); setConfirm(false); setDry(undefined); onPushed();
      toast(r.failed.length ? `Pushed with ${plural(r.failed.length, 'failure')}. See the list below.` : `Pushed: ${r.created} created, ${r.updated} updated.`, r.failed.length ? 'amber' : 'green');
      api.jira.dryRun(projectKey).then(setAfter, () => undefined);
    } catch (e) { toast(messageOf(e), 'red'); setConfirm(false); }
    finally { setPushing(false); }
  };
  const decideWhy = can.decide(role) ? undefined : whyNot.decide(role);
  useScreenAction('jira.dry-run', 'Run a Jira dry run', runDry, { disabledReason: decideWhy });
  useScreenAction('jira.test', 'Test the Jira connection', test, { disabledReason: decideWhy });

  if (mapErr) return <ErrorState message={mapErr} onRetry={loadMap} />;
  if (!map) return <Loading lines={6} />;
  const connected = conn.kind === 'ok';
  const changes = dry ? dry.totals.create + dry.totals.update : 0;
  const pushWhy = !can.edit(role) ? `Your role is ${role}. Only an author or an admin can push to Jira; a reviewer can run the dry run.` : !dry ? 'Run a dry run first.' : changes === 0 ? 'The dry run found nothing to create or update.' : undefined;

  return (
    <div className="stack-lg">
      <p className="hint-line"><Icon name="info" size={14} /> The direct push works with Jira Cloud only. For Jira Data Center, download the export file and import it.</p>
      <p className="hint-line"><Icon name="info" size={14} /> Trying this without a real site? Run <code>npm run fake-jira</code> in the project folder, then use site <code>http://localhost:4899</code>, any email and the token <code>fake-token</code>.</p>
      <Connection state={conn} testedAt={testedAt} map={map} onTest={() => void test()} decideWhy={decideWhy} />
      <Mapping projectKey={projectKey} map={map} report={conn.kind === 'ok' ? conn.report : undefined} onSaved={(m) => { setMap(m); setDry(undefined); }} />
      <Section title="Dry run" aside={<span className="muted small">Reads Jira and works out every change. Nothing is written.</span>}>
        <div className="row wrap">
          <Button variant={dry ? 'default' : 'primary'} icon="refresh" onClick={() => void runDry()} disabled={dryBusy || conn.kind === 'down' || conn.kind === 'unset'} disabledReason={decideWhy ?? (conn.kind === 'down' ? 'Jira is unreachable. Retry the connection first.' : conn.kind === 'unset' ? 'Jira is not set up yet.' : undefined)}>{dry ? 'Run the dry run again' : 'Run a dry run'}</Button>
          {dry && <Button variant="approve" icon="jira" onClick={() => setConfirm(true)} disabledReason={pushWhy}>Push {plural(changes, 'change')} to Jira</Button>}
          {conn.kind === 'idle' && <span className="small muted">The dry run signs in to Jira as it reads it. Test the connection first to check the mapping against the site.</span>}
          {!connected && conn.kind !== 'checking' && conn.kind !== 'idle' && <span className="small muted">A dry run needs a working connection.</span>}
        </div>
        {dryBusy && <Loading lines={4} label="Reading Jira" />}
        {dry && !dryBusy && <DryRunView dry={dry} />}
        {!dry && !dryBusy && result && <PushResult r={result} after={after} goHistory={goHistory} />}
      </Section>
      {dry && <ConfirmPush open={confirm} dry={dry} busy={pushing} canPush={can.edit(role)} onClose={() => setConfirm(false)} onConfirm={() => void push()} />}
    </div>
  );
}

function Connection({ state, testedAt, map, onTest, decideWhy }: { state: ConnState; testedAt?: string; map: JiraMappingView; onTest: () => void; decideWhy?: string }) {
  const nav = useNavigate();
  const role = useRole();
  let body: ReactNode;
  if (state.kind === 'idle') body = <p className="small muted">{decideWhy ?? 'Press Test the connection to sign in to the site and check the project, issue types and fields.'}</p>;
  else if (state.kind === 'checking') body = <p className="small muted">Signing in to {map.site || 'Jira'}...</p>;
  else if (state.kind === 'ok') {
    const r = state.report;
    body = (
      <dl className="dl">
        <dt>Site</dt><dd><a href={r.site} target="_blank" rel="noreferrer">{r.site}</a></dd>
        <dt>Signed in as</dt><dd>{r.user ?? map.email}</dd>
        <dt>Project</dt><dd>{r.project ? <>{r.project.key}, {r.project.name}</> : <span className="red-text">No project with the key {map.projectKey}</span>}</dd>
        <dt>Issue types</dt><dd>{r.issueTypes.map((t) => t.name).join(', ')}</dd>
      </dl>
    );
  } else if (state.kind === 'down') {
    body = (
      <div className="conn-down">
        <p>{state.message}</p>
        <p className="small muted">Nothing was sent. The export file does not need Jira at all, so you can still download it and import it by hand.</p>
      </div>
    );
  } else if (state.kind === 'unset') {
    body = (
      <div className="stack-sm">
        <p><b>Not connected.</b> {state.message}</p>
        {can.admin(role) ? <div><Button size="sm" icon="gear" onClick={() => nav('/settings/jira')}>Open Jira settings</Button></div> : <p className="small muted">Ask an admin to add the site, the account email and the API token in Settings.</p>}
      </div>
    );
  } else body = <p><b>Jira refused the connection.</b> {state.message}</p>;
  const tone = state.kind === 'ok' ? 'ok' : state.kind === 'down' ? 'down' : state.kind === 'unset' || state.kind === 'error' ? 'bad' : '';
  return (
    <section className={`card conn ${tone}`} aria-live="polite">
      <div className="card-head">
        <span className={`conn-dot ${tone}`} aria-hidden="true" />
        <h3>{state.kind === 'ok' ? `Connected to ${state.report.site.replace(/^https?:\/\//, '')}` : state.kind === 'down' ? 'Jira is unreachable' : state.kind === 'unset' ? 'Jira is not set up' : state.kind === 'checking' ? 'Checking the connection' : state.kind === 'error' ? 'Not connected' : 'Not tested yet'}</h3>
        {testedAt && state.kind !== 'checking' && state.kind !== 'idle' && <span className="xsmall muted" data-testid="conn-tested-at">{testedWhen(testedAt)}</span>}
        <Button size="sm" icon="refresh" onClick={onTest} disabled={state.kind === 'checking'} disabledReason={decideWhy}>{state.kind === 'down' ? 'Retry' : 'Test the connection'}</Button>
      </div>
      <div className="card-body">{body}</div>
    </section>
  );
}

const LEVELS: (keyof LevelNames)[] = ['l0', 'l1', 'l2', 'l3', 'l4'];
function Mapping({ projectKey, map, report, onSaved }: { projectKey: string; map: JiraMappingView; report?: JiraConnectionReport; onSaved: (m: JiraMappingView) => void }) {
  const role = useRole();
  const names = useProject((s) => s.project?.settings.levelNames) ?? { l0: 'Parent Epic', l1: 'Epic', l2: 'Feature', l3: 'Story', l4: 'Sub-task' };
  const [m, setM] = useState(map);
  const [labels, setLabels] = useState(map.labels.join(', '));
  const [saving, setSaving] = useState(false);
  useEffect(() => { setM(map); setLabels(map.labels.join(', ')); }, [map]);
  const types = report?.issueTypes.map((t) => t.name) ?? ['Epic', 'Story', 'Task', 'Sub-task', 'Bug', 'Test'];
  const missingType = (name: string) => !!report && !!name && report.missingTypes.includes(name);
  const missingField = (id?: string) => !!report && !!id && report.customFields.some((f) => f.id === id && !f.found);
  const editWhy = can.edit(role) ? undefined : whyNot.edit(role);
  const dirty = JSON.stringify({ ...m, labels: labels.split(',').map((x) => x.trim()).filter(Boolean) }) !== JSON.stringify(map);
  const save = async () => {
    setSaving(true);
    try {
      const out = await api.jira.saveMapping(projectKey, { projectKey: m.projectKey, issueTypes: m.issueTypes, fields: m.fields, testTarget: m.testTarget, labels: labels.split(',').map((x) => x.trim()).filter(Boolean), flattenParentEpic: m.flattenParentEpic, includeTests: m.includeTests });
      onSaved(out); toast('Mapping saved. Run a new dry run to see its effect.', 'green');
    } catch (e) { toast(messageOf(e), 'red'); }
    finally { setSaving(false); }
  };
  const typeSelect = (lvl: keyof JiraMappingView['issueTypes'], label: string, hint?: string) => {
    const v = m.issueTypes[lvl] ?? '';
    const opts = [...new Set([...types, ...(v ? [v] : [])])];
    return (
      <Field label={label} htmlFor={`map-${lvl}`} hint={hint} error={missingType(v) ? `This site has no issue type called ${v}.` : undefined}>
        <select id={`map-${lvl}`} className="select" value={v} disabled={!!editWhy} onChange={(e) => setM({ ...m, issueTypes: { ...m.issueTypes, [lvl]: e.target.value } })}>
          <option value="">{lvl === 'l2' ? 'Not sent: a label on each of its stories' : 'Not sent'}</option>
          {opts.map((t) => <option key={t} value={t}>{t}{missingType(t) ? ' (not on this site)' : ''}</option>)}
        </select>
      </Field>
    );
  };
  return (
    <Section title="Field mapping" aside={<span className="muted small">How each backlog level and field lands in Jira.{report ? '' : ' Test the connection to check them against the site.'}</span>}>
      {report && (report.missingTypes.length > 0 || report.missingFields.length > 0) && (
        <Callout tone="amber" icon="alert"><b>The site lacks part of this mapping.</b> {report.messages.length ? report.messages.join(' ') : `Missing: ${[...report.missingTypes.map((t) => `issue type ${t}`), ...report.missingFields].join('; ')}.`}</Callout>
      )}
      {report && !report.missingTypes.length && !report.missingFields.length && <Callout tone="green" icon="check">Every mapped issue type and field exists on {report.site.replace(/^https?:\/\//, '')}.</Callout>}
      <div className="card card-pad map-grid">
        <Field label="Jira project key" htmlFor="map-key"><input id="map-key" className="input num" value={m.projectKey} disabled={!!editWhy} onChange={(e) => setM({ ...m, projectKey: e.target.value.toUpperCase() })} /></Field>
        <div className="map-levels">
          {LEVELS.map((l) => <div key={l}>{typeSelect(l, `${names[l]} (level ${l.slice(1)})`, l === 'l0' && m.flattenParentEpic ? 'Flattened below: sent as a label instead.' : l === 'l2' && !m.issueTypes.l2 ? 'Jira has no level between epic and story by default, so stories sit under the epic and name their feature. Map a Feature type only if your site has one above Story.' : undefined)}</div>)}
        </div>
        <fieldset className="map-tests">
          <legend>Test cases</legend>
          <label className="check"><input type="checkbox" checked={m.includeTests} disabled={!!editWhy} onChange={(e) => setM({ ...m, includeTests: e.target.checked })} /> <span>Send test cases too</span></label>
          <Segmented label="Where test cases go" value={m.testTarget} onChange={(v) => setM({ ...m, testTarget: v })} options={[{ value: 'issue-type', label: 'A Jira issue type' }, { value: 'xray', label: 'Xray' }, { value: 'zephyr', label: 'Zephyr Scale' }]} />
          {m.testTarget === 'issue-type' && typeSelect('test', 'Issue type for test cases')}
          {m.testTarget === 'xray' && <p className="small muted">{map.hasXray ? 'Xray client credentials are stored.' : 'Xray needs a client id and secret, which an admin adds in Settings, Jira.'}</p>}
          {m.testTarget === 'zephyr' && <p className="small muted">{map.hasZephyr ? 'A Zephyr Scale token is stored.' : 'Zephyr Scale needs an API token, which an admin adds in Settings, Jira.'}</p>}
        </fieldset>
        <div className="map-fields">
          <Field label="Story points field" htmlFor="map-sp" hint="Looks like customfield_10016" error={missingField(m.fields.storyPoints) ? 'This field does not exist on the site.' : undefined}>
            <input id="map-sp" className="input num" value={m.fields.storyPoints ?? ''} disabled={!!editWhy} onChange={(e) => setM({ ...m, fields: { ...m.fields, storyPoints: e.target.value || undefined } })} />
          </Field>
          <Field label="Acceptance criteria field" htmlFor="map-ac" hint="Leave empty to put them in the description" error={missingField(m.fields.acceptanceCriteria) ? 'This field does not exist on the site; acceptance criteria will go into the description.' : undefined}>
            <input id="map-ac" className="input num" value={m.fields.acceptanceCriteria ?? ''} disabled={!!editWhy} onChange={(e) => setM({ ...m, fields: { ...m.fields, acceptanceCriteria: e.target.value || undefined } })} />
          </Field>
          <Field label="Labels on every issue" htmlFor="map-labels" hint="Separate with commas; no spaces inside a label">
            <input id="map-labels" className="input" value={labels} disabled={!!editWhy} onChange={(e) => setLabels(e.target.value)} />
          </Field>
          <label className="check"><input type="checkbox" checked={m.flattenParentEpic} disabled={!!editWhy} onChange={(e) => setM({ ...m, flattenParentEpic: e.target.checked })} /> <span>Flatten the parent epic: send its name as a label on each epic instead of as an issue</span></label>
        </div>
        <div className="row map-save">
          <span className="small muted">{dirty ? 'Unsaved changes.' : 'Saved.'}</span>
          <span className="spacer" />
          <Button variant="primary" onClick={() => void save()} disabled={!dirty || saving} disabledReason={editWhy}>Save mapping</Button>
        </div>
      </div>
    </Section>
  );
}

const ACTION_LABEL: Record<JiraPlanItem['action'], string> = { create: 'Create', update: 'Update', skip: 'Skip', delete: 'Delete' };
function useCountdown(iso: string) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), 15000); return () => clearInterval(t); }, []);
  return Math.max(0, Math.round((Date.parse(iso) - now) / 60000));
}

function DryRunView({ dry }: { dry: JiraDryRunOut }) {
  const [filter, setFilter] = useState<'all' | JiraPlanItem['action']>('all');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const mins = useCountdown(dry.expiresAt);
  const tree = useMemo(() => {
    const ids = new Set(dry.items.map((i) => i.nodeId));
    const kids = new Map<string, JiraPlanItem[]>();
    const roots: JiraPlanItem[] = [];
    for (const i of dry.items) { if (i.parentNodeId && ids.has(i.parentNodeId)) kids.set(i.parentNodeId, [...(kids.get(i.parentNodeId) ?? []), i]); else roots.push(i); }
    const out: { item: JiraPlanItem; depth: number }[] = [];
    const walk = (i: JiraPlanItem, d: number) => { out.push({ item: i, depth: d }); for (const k of kids.get(i.nodeId) ?? []) walk(k, d + 1); };
    roots.forEach((r) => walk(r, 0));
    return out;
  }, [dry.items]);
  const shown = filter === 'all' ? tree : tree.filter((t) => t.item.action === filter);
  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <div className="dry stack">
      <div className="stats dry-stats">
        <Stat value={dry.totals.create} label="to create" tone={dry.totals.create ? 'green' : undefined} />
        <Stat value={dry.totals.update} label="to update" tone={dry.totals.update ? 'amber' : undefined} />
        <Stat value={dry.totals.skip} label="unchanged or skipped" />
        <div className="stat"><span className="v dry-exp num">{mins ? `${mins} min` : 'expired'}</span><span className="l">{mins ? `until this dry run expires at ${new Date(dry.expiresAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}` : 'run it again before pushing'}</span></div>
      </div>
      <p className="small muted">Worked out against <b>{dry.site}</b> at {fmtTime(dry.createdAt)}. Nothing has been written to Jira.</p>
      {dry.warnings.length > 0 && <ul className="jira-warn list-plain">{dry.warnings.map((w, i) => <li key={i}><Icon name="alert" size={14} />{w}</li>)}</ul>}
      <div className="row">
        <Segmented label="Show" value={filter} onChange={setFilter} options={[{ value: 'all', label: `All ${dry.items.length}` }, { value: 'create', label: `Create ${dry.totals.create}` }, { value: 'update', label: `Update ${dry.totals.update}` }, { value: 'skip', label: `Skip ${dry.totals.skip}` }]} />
      </div>
      <ul className="plan-tree list-plain" aria-label="Issues as they will be created or changed">
        {shown.map(({ item: i, depth }) => (
          <li key={i.nodeId} className={`plan-item a-${i.action}`}>
            <TraceTarget id={i.nodeId} as="div" title={i.summary} className="plan-row" style={{ paddingLeft: 12 + (filter === 'all' ? depth : 0) * 20 }}>
              <span className={`act act-${i.action}`} aria-label={ACTION_LABEL[i.action]}>{i.action === 'create' ? '+' : i.action === 'update' ? '~' : i.action === 'delete' ? '-' : '='}</span>
              <span className={`itype t-${i.issueType.toLowerCase().replace(/[^a-z]/g, '')}`}>{i.issueType}</span>
              <span className="plan-sum ellipsis">{i.summary}</span>
              <span className="id">{i.nodeId}</span>
              {i.jiraKey && <a className="jkey" href={browse(dry.site, i.jiraKey)} target="_blank" rel="noreferrer">{i.jiraKey}</a>}
              {i.action === 'update' && i.changes?.length ? <button type="button" className="chg-toggle" aria-expanded={open.has(i.nodeId)} onClick={() => toggle(i.nodeId)}>{plural(i.changes.length, 'field')}<Icon name={open.has(i.nodeId) ? 'chevronDown' : 'chevronRight'} size={13} /></button> : null}
              {i.action === 'skip' && i.reason && <span className="xsmall muted plan-reason">{i.reason}</span>}
            </TraceTarget>
            {i.action === 'update' && open.has(i.nodeId) && (
              <div className="chg" style={{ marginLeft: 44 + (filter === 'all' ? depth : 0) * 20 }}>
                {i.changes!.map((c) => (
                  <div key={c.field} className="chg-field">
                    <span className="eyebrow">{c.field}</span>
                    <Diff before={c.from} after={c.to} beforeLabel="In Jira now" afterLabel="After the push" mode="inline" />
                  </div>
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ConfirmPush({ open, dry, busy, canPush, onClose, onConfirm }: { open: boolean; dry: JiraDryRunOut; busy: boolean; canPush: boolean; onClose: () => void; onConfirm: () => void }) {
  const mins = useCountdown(dry.expiresAt);
  const site = dry.site.replace(/^https?:\/\//, '');
  return (
    <Dialog open={open} onClose={onClose} title={`Push to ${site}?`} description="Check the totals. This writes to Jira."
      footer={<>
        <Button variant="ghost" onClick={onClose} autoFocus>Cancel</Button>
        <Button variant="approve" icon="jira" onClick={onConfirm} disabled={busy || !mins} disabledReason={canPush ? (mins ? undefined : 'This dry run has expired. Run it again.') : 'Only an author or an admin can push to Jira.'}>
          {busy ? 'Pushing...' : `Create ${dry.totals.create} and update ${dry.totals.update}`}
        </Button>
      </>}>
      <div className="confirm-body">
        <p className="confirm-lead">Nothing has been written yet.</p>
        <ul className="confirm-totals list-plain">
          <li><span className="num big">{dry.totals.create}</span> new {dry.totals.create === 1 ? 'issue' : 'issues'} will be created</li>
          <li><span className="num big">{dry.totals.update}</span> existing {dry.totals.update === 1 ? 'issue' : 'issues'} will be changed, field by field as the dry run shows</li>
          <li><span className="num big">{dry.totals.skip}</span> {dry.totals.skip === 1 ? 'item is' : 'items are'} left alone</li>
        </ul>
        <dl className="dl">
          <dt>Site</dt><dd>{dry.site}</dd>
          <dt>Dry run</dt><dd>{fmtTime(dry.createdAt)}, expires in {mins} min</dd>
        </dl>
        <p className="small muted">An issue that someone changed in Jira after this dry run is left as it is and listed afterwards. If the result is wrong, a reviewer or an admin can roll the push back from Push history after checking the list of what would be deleted and restored.</p>
      </div>
    </Dialog>
  );
}

function PushResult({ r, after, goHistory }: { r: JiraPushOut; after?: JiraDryRunOut; goHistory: () => void }) {
  const linked = after?.items.filter((i) => i.jiraKey) ?? [];
  return (
    <div className="stack push-result">
      <Callout tone={r.failed.length ? 'amber' : 'green'} icon={r.failed.length ? 'alert' : 'check'}>
        <b>{r.failed.length ? 'Pushed, with failures.' : 'Pushed.'}</b> {r.created} created, {r.updated} updated{typeof r.skipped === 'number' ? `, ${r.skipped} left alone` : ''}{r.failed.length ? `, ${r.failed.length} failed` : ''}. <button type="button" className="linkish" onClick={goHistory}>See push history</button>
      </Callout>
      {r.failed.length > 0 && (
        <ul className="jira-issues list-plain">
          {r.failed.map((f) => <TraceTarget key={f.nodeId} id={f.nodeId} as="li"><span className="id">{f.nodeId}</span> {f.error}</TraceTarget>)}
        </ul>
      )}
      {r.conflicts && r.conflicts.length > 0 && (
        <Callout tone="amber" icon="question">
          <b>{plural(r.conflicts.length, 'issue was', 'issues were')} not updated, because someone changed {r.conflicts.length === 1 ? 'it' : 'them'} in Jira after the dry run.</b> Their Jira values were kept. Run a new dry run to compare, then decide.
          <ul className="list-plain small">{r.conflicts.map((c) => <li key={c.nodeId}><span className="id">{c.jiraKey}</span> {c.message}</li>)}</ul>
        </Callout>
      )}
      {r.notes?.map((n, i) => <p key={i} className="small muted">{n}</p>)}
      {linked.length > 0 && after && (
        <div className="card">
          <div className="card-head"><h3>In Jira now</h3><span className="small muted">{plural(linked.length, 'item')} linked to an issue</span></div>
          <ul className="jlinked list-plain">
            {linked.slice(0, 60).map((i) => (
              <TraceTarget key={i.nodeId} id={i.nodeId} as="li" title={i.summary} className="row">
                <a className="jkey" href={browse(after.site, i.jiraKey!)} target="_blank" rel="noreferrer">{i.jiraKey}</a>
                <span className={`itype t-${i.issueType.toLowerCase().replace(/[^a-z]/g, '')}`}>{i.issueType}</span>
                <span className="ellipsis">{i.summary}</span>
              </TraceTarget>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

// ======================================================= history
const canConfirmRollback = (r?: string) => r === 'admin' || r === 'reviewer';

function History({ projectKey, pushes, onChange }: { projectKey: string; pushes?: JiraPushOut[]; onChange: () => void }) {
  const role = useRole();
  const [preview, setPreview] = useState<JiraRollbackPreview>();
  const [previewing, setPreviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [force, setForce] = useState(false);
  const [done, setDone] = useState<JiraPushOut>();
  if (!pushes) return <Loading lines={4} />;
  if (!pushes.length) return <Empty icon="jira" title="Nothing has been pushed yet" why="Each push is listed here with what it created, changed and skipped. The last push can be rolled back." />;
  // A push that wrote nothing does not hide the one before it (the server rolls back the most recent push that changed Jira).
  const lastWrite = pushes.find((p) => p.rolledBack || p.created > 0 || p.updated > 0);
  const last = lastWrite ? (lastWrite.rolledBack ? undefined : lastWrite) : pushes.find((p) => !p.rolledBack);
  const look = async () => {
    if (!last) return;
    setPreviewing(true); setForce(false);
    try { setPreview(await api.jira.rollbackPreview(projectKey, last.id)); }
    catch (e) { toast(messageOf(e), 'red'); }
    finally { setPreviewing(false); }
  };
  const roll = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      const r = await api.jira.rollback(projectKey, preview.id, preview.confirmToken, force);
      setDone(r); setPreview(undefined); onChange();
      const kept = r.rollback?.skippedChanged?.length ?? 0;
      toast(`Rolled back: ${r.rollback?.deleted.length ?? 0} deleted, ${r.rollback?.restored.length ?? 0} restored${kept ? `, ${kept} left alone` : ''}.`, kept ? 'amber' : 'green');
    } catch (e) { toast(messageOf(e), 'red'); }
    finally { setBusy(false); }
  };
  const previewWhy = !can.decide(role) ? `Your role is ${role ?? 'unknown'}. Only a reviewer, author or admin can preview a rollback.` : last ? undefined : 'Every push has already been rolled back.';
  const kept = done?.rollback?.skippedChanged ?? [];
  return (
    <div className="stack-lg">
      <div className="row">
        <p className="small muted grow">Newest first. Rolling back undoes one push: issues it created are deleted, issues it changed get their earlier values back. You see the full list first, and a reviewer or an admin confirms it.</p>
        <Button variant="danger" icon="refresh" onClick={() => void look()} disabled={!last || previewing} disabledReason={previewWhy}>{previewing ? 'Reading Jira...' : 'Roll back the last push'}</Button>
      </div>
      {done && (
        <Callout tone={kept.length || done.rollback?.failed.length ? 'amber' : 'green'} icon={kept.length ? 'question' : 'check'}>
          <b>{done.rolledBack ? 'Rolled back.' : 'Partly rolled back.'}</b> {done.rollback?.deleted.length ? `Deleted ${keyList(done.rollback.deleted)}.` : 'Nothing needed deleting.'} {done.rollback?.restored.length ? `Restored ${keyList(done.rollback.restored)}.` : ''}
          {kept.length ? ` Left alone, because they changed in Jira after the push: ${keyList(kept.map((k) => k.key))}. To undo them too, roll back again and choose to include them.` : ''}
          {done.rollback?.failed.length ? ` ${done.rollback.failed.length} could not be undone: ${done.rollback.failed.map((f) => `${f.key} (${f.error})`).join('; ')}.` : ''}
          {done.rollback?.notRemovable.length ? ` Not removable: ${done.rollback.notRemovable.join(', ')}.` : ''}
          {done.rollback?.unlinked?.length ? ` Removed ${plural(done.rollback.unlinked.length, 'test-to-story link')}.` : ''}
        </Callout>
      )}
      <ol className="push-list list-plain">
        {pushes.map((p) => (
          <li key={p.id} className={`push ${p.rolledBack ? 'rolled' : ''} ${p.failed.length ? 'hasfail' : ''}`}>
            <div className="row">
              <span className="push-when num">{fmtTime(p.pushedAt)}</span>
              <span className="small">by {p.pushedBy}</span>
              <span className="spacer" />
              {p.rolledBack ? <Tag>rolled back</Tag> : p === last ? <Tag tone="teal">latest</Tag> : null}
            </div>
            <p className="push-sum">
              <b className="num">{p.created}</b> created · <b className="num">{p.updated}</b> updated · <b className="num">{p.skipped ?? 0}</b> left alone{p.failed.length ? <> · <b className="num red-text">{p.failed.length}</b> failed</> : null}{p.conflicts?.length ? <> · <b className="num">{p.conflicts.length}</b> kept as edited in Jira</> : null}
            </p>
            {p.failed.length > 0 && <ul className="list-plain xsmall">{p.failed.map((f) => <li key={f.nodeId}><span className="id">{f.nodeId}</span> {f.error}</li>)}</ul>}
            {p.notes?.map((n, i) => <p key={i} className="xsmall muted">{n}</p>)}
            {p.rollback && <p className="xsmall muted">Rolled back{p.rollback.at ? ` ${fmtTime(p.rollback.at)}` : ''}{p.rollback.by ? ` by ${p.rollback.by}` : ''}: {p.rollback.deleted.length} deleted, {p.rollback.restored.length} restored{p.rollback.skippedChanged?.length ? `, ${p.rollback.skippedChanged.length} left alone` : ''}.</p>}
          </li>
        ))}
      </ol>
      {preview && <ConfirmRollback preview={preview} busy={busy} force={force} setForce={setForce} canConfirm={canConfirmRollback(role)} role={role} onClose={() => setPreview(undefined)} onConfirm={() => void roll()} />}
    </div>
  );
}

function ConfirmRollback({ preview, busy, force, setForce, canConfirm, role, onClose, onConfirm }: { preview: JiraRollbackPreview; busy: boolean; force: boolean; setForce: (v: boolean) => void; canConfirm: boolean; role?: string; onClose: () => void; onConfirm: () => void }) {
  const mins = useCountdown(preview.expiresAt);
  const held = (i: JiraRollbackPreview['items'][number]) => i.changedSincePush.length > 0 || !!i.unverified || !!i.keptBecause;
  const deletes = preview.items.filter((i) => i.action === 'delete' && (force || !held(i)));
  const restores = preview.items.filter((i) => i.action === 'restore' && (force || !held(i)));
  const changed = preview.items.filter((i) => (i.action === 'delete' || i.action === 'restore') && held(i));
  const other = preview.items.filter((i) => i.action === 'not-removable' || i.action === 'gone');
  const nothing = !deletes.length && !restores.length;
  const why = !canConfirm ? `Your role is ${role ?? 'unknown'}. Only a reviewer or an admin can confirm a rollback, so the person who pushed is not the only one deciding.` : !mins ? 'This preview has expired. Close it and preview the rollback again.' : nothing ? 'Nothing would be undone. Include the issues changed in Jira, or close this.' : undefined;
  const why2 = (i: JiraRollbackPreview['items'][number]) => i.keptBecause && !i.changedSincePush.length && !i.unverified ? `kept because ${i.keptBecause}, created under it, is kept` : i.unverified ? 'cannot be checked: this push did not record what it wrote' : `changed in Jira after the push: ${i.changedSincePush.join(', ')}`;
  return (
    <Dialog open onClose={onClose} title="Roll back the last push?" description={`The push of ${fmtTime(preview.pushedAt)} by ${preview.pushedBy}, read from ${preview.site.replace(/^https?:\/\//, '')} just now. Nothing has been changed yet.`}
      footer={<>
        <Button variant="ghost" onClick={onClose} autoFocus>Keep it</Button>
        <Button variant="danger" onClick={onConfirm} disabled={busy || !!why} disabledReason={why}>{busy ? 'Rolling back...' : `Delete ${deletes.length} and restore ${restores.length}`}</Button>
      </>}>
      <div className="confirm-body stack">
        <Callout tone="red" icon="alert"><b>Deleted Jira issues cannot be recovered.</b> Comments, attachments and logged work on them are deleted with them. Jira has no undo for this.</Callout>
        <ul className="confirm-totals list-plain">
          <li><span className="num big">{deletes.length}</span> {deletes.length === 1 ? 'issue' : 'issues'} that this push created will be <b>deleted</b> from Jira.</li>
          <li><span className="num big">{restores.length}</span> {restores.length === 1 ? 'issue' : 'issues'} that this push changed will get <b>their earlier field values back</b>.</li>
          {preview.links && preview.links.length > 0 && <li><span className="num big">{preview.links.filter((l) => l.action === 'remove' || (force && l.action === 'kept')).length}</span> test-to-story {preview.links.length === 1 ? 'link' : 'links'} that this push made will be <b>removed</b>.</li>}
        </ul>
        {changed.length > 0 && (
          <Callout tone="amber" icon="question">
            <b>{plural(changed.length, 'issue has', 'issues have')} changed in Jira since the push.</b> {force ? 'They are included and will be undone as well, losing those edits.' : 'They are left alone, so nobody\'s later work is lost.'}
            <ul className="list-plain small">{changed.map((i) => <li key={i.key}><span className="id">{i.key}</span> {i.summary}: {why2(i)}.</li>)}</ul>
            <label className="check"><input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} /> <span>Undo these too, and lose the changes made in Jira</span></label>
          </Callout>
        )}
        {deletes.length > 0 && (
          <details>
            <summary>Issues to delete ({deletes.length})</summary>
            <ul className="list-plain small">{deletes.map((i) => <li key={i.key}><span className="id">{i.key}</span> {i.summary}</li>)}</ul>
          </details>
        )}
        {restores.length > 0 && (
          <details>
            <summary>Issues to restore ({restores.length})</summary>
            <ul className="list-plain small">{restores.map((i) => (
              <li key={i.key}><span className="id">{i.key}</span> {i.summary}
                {i.changes?.map((c) => <div key={c.field} className="chg-field"><span className="eyebrow">{c.field}</span><Diff before={c.from} after={c.to} beforeLabel="In Jira now" afterLabel="After the rollback" mode="inline" /></div>)}
              </li>
            ))}</ul>
          </details>
        )}
        {other.length > 0 && <p className="small muted">Not touched: {other.map((i) => `${i.key} (${i.action === 'gone' ? 'already deleted in Jira' : 'a Zephyr Scale test case, archive it in Zephyr Scale'})`).join(', ')}.</p>}
        {preview.warnings.map((w, i) => <p key={i} className="small muted">{w}</p>)}
        <p className="small muted">This preview expires in {mins} min. Issues the push left alone and earlier pushes are not touched.</p>
      </div>
    </Dialog>
  );
}
