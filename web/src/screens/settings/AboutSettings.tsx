import { useEffect, useState } from 'react';
import { api, messageOf } from '../../api/client.ts';
import type { SystemInfo } from '../../api/contract.ts';
import { toast, useUi } from '../../store/ui.ts';
import { Button, Callout, Section } from '../../components/primitives.tsx';
import { ErrorState, Loading } from '../../components/states.tsx';

export default function AboutSettings() {
  const [s, setS] = useState<SystemInfo | undefined>(useUi.getState().system);
  const [err, setErr] = useState<string>();
  const load = async () => { try { setErr(undefined); const x = await api.system.get(); setS(x); useUi.getState().set({ system: x }); } catch (e) { setErr(messageOf(e)); } };
  useEffect(() => { void load(); }, []);
  if (err) return <ErrorState title="System information could not be loaded" message={err} onRetry={load} />;
  if (!s) return <Loading lines={4} label="Loading system information" />;
  const url = s.lan[0];
  const copy = async () => { try { await navigator.clipboard.writeText(url); toast('The address is on the clipboard.', 'neutral'); } catch { toast('The clipboard is not available here. Select the address and copy it by hand.', 'neutral'); } };
  return (
    <div className="stack" style={{ gap: 32 }}>
      <p className="muted">How teammates open this app from their own computers, and which version is running.</p>
      <Section title="Reach this computer from the network">
        <div className="card network-card" data-present-cover>
          {s.qrSvg ? <div className="qr" role="img" aria-label={`QR code for ${url}`} dangerouslySetInnerHTML={{ __html: s.qrSvg }} /> : <div className="qr muted small">No QR code</div>}
          <div className="stack">
            {url ? <>
              <span className="eyebrow">Address for teammates</span>
              <div className="row wrap"><span className="lan-url mono">{url}</span><Button size="sm" icon="copy" onClick={copy}>Copy</Button></div>
              {s.lan.slice(1).map((u) => <span key={u} className="mono small muted">{u}</span>)}
              <p className="small muted">Teammates on the same network open this address in a browser, or scan the code with a phone. They sign in with their own username.</p>
            </> : <p className="small">No network address was found. The computer may be offline or connected only through a VPN.</p>}
            <Callout>The connection is plain HTTP on the local network. Use it only on a trusted network; it is not reachable from the internet.</Callout>
          </div>
        </div>
      </Section>
      <Section title="About">
        <dl className="dl">
          <dt>Version</dt><dd className="num">{s.version}</dd>
          <dt>Notice</dt><dd>{s.notice}</dd>
          <dt>Model</dt><dd>{s.providers.find((p) => p.active)?.label ?? 'None selected'}</dd>
        </dl>
      </Section>
    </div>
  );
}
