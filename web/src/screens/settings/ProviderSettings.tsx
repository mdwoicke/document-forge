import { useEffect, useState } from 'react';
import type { ProviderStatus } from '@shared/types.ts';
import { api, messageOf } from '../../api/client.ts';
import { SECRET, type ProviderConfig, type ProviderSettings as PS, type ProviderSettingsPatch } from '../../api/contract.ts';
import { toast, useUi } from '../../store/ui.ts';
import { Button, Field, Pill, Segmented, Section } from '../../components/primitives.tsx';
import { ErrorState, Loading } from '../../components/states.tsx';

/** A write-only secret field: shows whether a value is stored, never the value. */
export function SecretField({ name, label, stored, hint, onSaved }: { name: string; label: string; stored?: boolean; hint?: string; onSaved?: (stored: boolean) => void }) {
  const [v, setV] = useState('');
  const [busy, setBusy] = useState(false);
  const [has, setHas] = useState(stored);
  useEffect(() => setHas(stored), [stored]);
  const id = `secret-${name.replace(/\W/g, '-')}`;
  const save = async (value: string | null) => {
    setBusy(true);
    try { const r = await api.system.setSecret(name, value); setV(''); setHas(r.set); onSaved?.(r.set); toast(value ? `${label} saved. It is stored encrypted and cannot be shown again.` : `${label} removed.`, 'neutral'); }
    catch (e) { toast(messageOf(e), 'red'); } finally { setBusy(false); }
  };
  return (
    <Field label={<>{label} {has ? <Pill tone="green">stored</Pill> : <Pill tone="quiet">not set</Pill>}</>} htmlFor={id} hint={hint ?? 'Write-only: a stored key is never sent back to the browser. Type a new one to replace it.'}>
      <div className="row">
        <input id={id} className="input" type="password" autoComplete="off" spellCheck={false} placeholder={has ? '•••••••• (stored)' : 'Paste the key'} value={v} onChange={(e) => setV(e.target.value)} />
        <Button onClick={() => save(v)} disabled={!v || busy}>Save</Button>
        {has && <Button variant="ghost" onClick={() => save(null)} disabled={busy}>Remove</Button>}
      </div>
    </Field>
  );
}

const MODE: Record<ProviderStatus['id'], string> = { claude: 'Live', 'openai-compatible': 'Live', mock: 'Replay' };

export default function ProviderSettings() {
  const [s, setS] = useState<PS>();
  const [cfg, setCfg] = useState<ProviderConfig>();
  const [err, setErr] = useState<string>();
  const [busy, setBusy] = useState(false);
  const take = (p: PS) => { setS(p); setCfg(p.settings); };
  const load = async () => {
    try { setErr(undefined); take(await api.system.providerSettings()); }
    catch (e) { setErr(messageOf(e)); }
  };
  useEffect(() => { void load(); }, []);
  if (err) return <ErrorState title="Provider settings could not be loaded" message={err} onRetry={load} />;
  if (!s || !cfg) return <Loading lines={5} label="Loading provider settings" />;
  const save = async (patch: ProviderSettingsPatch) => {
    setBusy(true);
    try { take(await api.system.saveProviderSettings(patch)); useUi.getState().set({ system: await api.system.get() }); toast('Provider settings saved.', 'green'); }
    catch (e) { toast(messageOf(e), 'red'); } finally { setBusy(false); }
  };
  const claude = (p: Partial<ProviderConfig['claude']>) => setCfg({ ...cfg, claude: { ...cfg.claude, ...p } });
  const openai = (p: Partial<ProviderConfig['openai']>) => setCfg({ ...cfg, openai: { ...cfg.openai, ...p } });
  const mark = (k: string, v: boolean) => setS({ ...s, secrets: { ...s.secrets, [k]: v } });

  return (
    <div className="stack" style={{ gap: 32 }}>
      <p className="muted">Choose which model writes the first drafts. Text from uploaded files is sent to it only with personal details already masked, and replay mode sends nothing at all.</p>
      <Section title="Which model drafts the stages">
        <div className="provider-list" role="radiogroup" aria-label="Active provider">
          {s.statuses.map((p) => (
            <label key={p.id} className={`provider card ${s.active === p.id ? 'is-active' : ''}`}>
              <input type="radio" name="provider" checked={s.active === p.id} onChange={() => save({ active: p.id })} disabled={busy} />
              <div className="grow">
                <div className="row wrap"><b>{p.label}</b><span className="tag">{MODE[p.id]}</span>
                  {p.reachable === false ? <Pill tone="red">not reachable</Pill> : p.configured ? <Pill tone="green">ready</Pill> : <Pill tone="quiet">not configured</Pill>}
                  {p.model && <span className="id">{p.model}</span>}
                </div>
                <p className="small muted" data-present-hide>{p.detail}</p>
              </div>
            </label>
          ))}
        </div>
      </Section>

      <Section title="Claude">
        <Field label="How to reach Claude" hint="The default runs the claude command already signed in on this computer, so no key is stored here. Choose API key to call the Anthropic API with a key kept in this app instead.">
          <Segmented label="Claude transport" value={cfg.claude.transport === 'api' ? 'api' : 'cli'} onChange={(v) => save({ claude: { transport: v } })}
            options={[{ value: 'cli', label: 'Signed-in claude command (default)' }, { value: 'api', label: 'API key' }]} />
        </Field>
        <div className="form-grid">
          <Field label="API model" htmlFor="claude-model"><input id="claude-model" className="input mono" value={cfg.claude.model} onChange={(e) => claude({ model: e.target.value })} /></Field>
          <Field label="Command model" htmlFor="claude-cli-model"><input id="claude-cli-model" className="input mono" value={cfg.claude.cliModel} onChange={(e) => claude({ cliModel: e.target.value })} /></Field>
          <Field label="Timeout, seconds" htmlFor="claude-timeout"><input id="claude-timeout" className="input num" type="number" min={10} value={Math.round(cfg.claude.timeoutMs / 1000)} onChange={(e) => claude({ timeoutMs: Number(e.target.value) * 1000 })} /></Field>
        </div>
        <div className="row"><Button onClick={() => save({ claude: { model: cfg.claude.model, cliModel: cfg.claude.cliModel, timeoutMs: cfg.claude.timeoutMs } })} disabled={busy}>Save Claude settings</Button></div>
        {cfg.claude.transport === 'api' && <SecretField name={SECRET.anthropic} label="Anthropic API key" stored={s.secrets[SECRET.anthropic]} onSaved={(v) => mark(SECRET.anthropic, v)} />}
      </Section>

      <Section title="OpenAI-compatible or Azure OpenAI" aside="for an enterprise endpoint">
        <div className="form-grid" data-present-cover>
          <Field label="Base URL" htmlFor="oa-url"><input id="oa-url" className="input mono" value={cfg.openai.baseUrl} placeholder="https://" onChange={(e) => openai({ baseUrl: e.target.value })} /></Field>
          <Field label="Model" htmlFor="oa-model"><input id="oa-model" className="input mono" value={cfg.openai.model} onChange={(e) => openai({ model: e.target.value })} /></Field>
          <label className="check"><input type="checkbox" checked={cfg.openai.azure} onChange={(e) => openai({ azure: e.target.checked })} /> <span>Azure mode (api-key header, deployment name and API version)</span></label>
          {cfg.openai.azure && <>
            <Field label="Deployment" htmlFor="oa-dep"><input id="oa-dep" className="input mono" value={cfg.openai.deployment} onChange={(e) => openai({ deployment: e.target.value })} /></Field>
            <Field label="API version" htmlFor="oa-ver"><input id="oa-ver" className="input mono" value={cfg.openai.apiVersion} onChange={(e) => openai({ apiVersion: e.target.value })} /></Field>
          </>}
        </div>
        <div className="row"><Button onClick={() => { const { timeoutMs: _t, ...o } = cfg.openai; void save({ openai: o }); }} disabled={busy}>Save endpoint</Button></div>
        <SecretField name={SECRET.openai} label="Endpoint key" stored={s.secrets[SECRET.openai]} onSaved={(v) => mark(SECRET.openai, v)} />
      </Section>
    </div>
  );
}
