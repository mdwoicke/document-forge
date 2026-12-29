// Jira connection settings: the one Jira site and account email for this installation (GET/PUT /jira/site,
// admin to change), a connection test against a chosen project, and the write-only secrets the server reads:
// jira_token for Jira itself, xray_client_id and xray_client_secret for Xray, zephyr_token for Zephyr Scale.
import { useCallback, useEffect, useState } from 'react';
import { SecretField } from './ProviderSettings.tsx';
import { api, ApiError, messageOf, JIRA_SECRETS, type JiraConnectionReport, type JiraSite } from '../../api/client.ts';
import { can, useRole } from '../../store/session.ts';
import { useProject } from '../../store/project.ts';
import { toast } from '../../store/ui.ts';
import { Button, Callout, Field, Section } from '../../components/primitives.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Loading } from '../../components/states.tsx';
import '../../styles/screens-jira.css';

export default function JiraSettings() {
  const list = useProject((s) => s.list);
  const [stored, setStored] = useState<Record<string, boolean>>({});
  const [pk, setPk] = useState<string>();
  useEffect(() => { void useProject.getState().loadList(); }, []);
  useEffect(() => { if (!pk && list?.length) setPk(list[0].key); }, [list, pk]);
  const loadSecrets = useCallback(() => { api.system.secrets().then((l) => setStored(Object.fromEntries(l.map((s) => [s.name, s.set])))).catch(() => {}); }, []);
  useEffect(loadSecrets, [loadSecrets]);

  return (
    <div className="stack" style={{ gap: 32 }}>
      <p className="muted">The one Jira site and account this Document Forge uses, for pushing a backlog directly and for reading build status. Exporting a file for Jira works without it.</p>
      <p className="small muted jira-hint" style={{ margin: 0, lineHeight: 1.8 }}>
        <Icon name="info" size={14} /> No Jira site to try this with? Run <code>npm run fake-jira</code> in the project folder, then use the site <code>http://localhost:4899</code>, any email and the token <code>fake-token</code>.
      </p>
      <Section title="Site and account">
        {!list || (list.length && !pk) ? <Loading lines={3} />
          : <SiteForm projectKey={pk} projects={list.map((p) => ({ key: p.key, name: p.name }))} onProject={setPk} />}
      </Section>
      <Section title="Jira API token">
        <SecretField name={JIRA_SECRETS.token} label="Jira API token" stored={stored[JIRA_SECRETS.token]} onSaved={loadSecrets}
          hint="Create one in your Atlassian account under Security, then API tokens. It is used with the account email above. Write-only: it is stored encrypted and never shown again." />
      </Section>
      <Section title="Test management (optional)" aside={<span className="small muted">Only needed when test cases go to Xray or Zephyr Scale instead of a Jira issue type.</span>}>
        <div className="stack">
          <SecretField name={JIRA_SECRETS.xrayId} label="Xray client id" stored={stored[JIRA_SECRETS.xrayId]} onSaved={loadSecrets} hint="From Xray's Global Settings, API Keys." />
          <SecretField name={JIRA_SECRETS.xraySecret} label="Xray client secret" stored={stored[JIRA_SECRETS.xraySecret]} onSaved={loadSecrets} hint="Shown once by Xray when the key is created." />
          <SecretField name={JIRA_SECRETS.zephyr} label="Zephyr Scale API token" stored={stored[JIRA_SECRETS.zephyr]} onSaved={loadSecrets} hint="From your Jira profile menu, Zephyr API keys." />
        </div>
      </Section>
    </div>
  );
}

function SiteForm({ projectKey, projects, onProject }: { projectKey?: string; projects: { key: string; name: string }[]; onProject: (k: string) => void }) {
  const admin = can.admin(useRole());
  const [cur, setCur] = useState<JiraSite>();
  const [site, setSite] = useState('');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState<'save' | 'test'>();
  const [report, setReport] = useState<{ ok: boolean; text: string; r?: JiraConnectionReport }>();
  useEffect(() => {
    api.jira.site().then((m) => { setCur(m); setSite(m.site ?? ''); setEmail(m.email ?? ''); }, (e) => toast(messageOf(e), 'red'));
  }, []);
  useEffect(() => setReport(undefined), [projectKey]);
  const siteErr = site && !/^https?:\/\/[^\s/]+/.test(site) ? 'Start with https:// (or http:// for a local fake site).' : undefined;
  const save = async () => {
    setBusy('save');
    try { const m = await api.jira.saveSite({ site: site.trim().replace(/\/+$/, ''), email: email.trim() }); setCur(m); setSite(m.site); setEmail(m.email); toast('Site and email saved.', 'green'); }
    catch (e) { toast(messageOf(e), 'red'); } finally { setBusy(undefined); }
  };
  const test = async () => {
    if (!projectKey) return;
    setBusy('test');
    try { const r = await api.jira.testConnection(projectKey); setReport({ ok: r.ok, text: r.ok ? `Signed in to ${r.site} as ${r.user ?? email}.${r.project ? ` Project ${r.project.key} found.` : ''}` : r.message, r }); }
    catch (e) { setReport({ ok: false, text: e instanceof ApiError && e.code === 'jira-unreachable' ? `Jira is unreachable. ${messageOf(e)}` : messageOf(e) }); }
    finally { setBusy(undefined); }
  };
  if (!cur) return <Loading lines={3} />;
  const dirty = site !== (cur.site ?? '') || email !== (cur.email ?? '');
  const readOnly = admin ? undefined : 'Only an admin can change the Jira site.';
  return (
    <div className="card card-pad stack" data-present-cover>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 16 }}>
        <Field label="Jira site" htmlFor="jira-site" hint="For example https://your-team.atlassian.net. Every project pushes to this site." error={siteErr}>
          <input id="jira-site" className="input" value={site} onChange={(e) => setSite(e.target.value)} placeholder="https://your-team.atlassian.net" spellCheck={false} disabled={!!readOnly} title={readOnly} />
        </Field>
        <Field label="Account email" htmlFor="jira-email" hint="The Atlassian account the API token belongs to.">
          <input id="jira-email" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} spellCheck={false} disabled={!!readOnly} title={readOnly} />
        </Field>
      </div>
      <div className="row wrap">
        <Button variant="primary" onClick={() => void save()} disabled={!dirty || !!siteErr || !!busy} disabledReason={readOnly}>Save</Button>
        <span className="spacer" />
        {projects.length > 1 && (
          <label className="row small" htmlFor="jira-proj" style={{ gap: 8 }}>
            <span className="muted">Test with the Jira project of</span>
            <select id="jira-proj" className="select" value={projectKey} onChange={(e) => onProject(e.target.value)}>
              {projects.map((p) => <option key={p.key} value={p.key}>{p.name} ({p.key})</option>)}
            </select>
          </label>
        )}
        <Button icon="refresh" onClick={() => void test()} disabled={!!busy || dirty || !projectKey}
          disabledReason={dirty ? 'Save first, then test.' : !projectKey ? 'Create a project first; the test also checks its Jira project and issue types.' : undefined}>{busy === 'test' ? 'Testing...' : 'Test the connection'}</Button>
      </div>
      {report && <Callout tone={report.ok ? 'green' : 'red'} icon={report.ok ? 'check' : 'alert'}>{report.text}</Callout>}
    </div>
  );
}
