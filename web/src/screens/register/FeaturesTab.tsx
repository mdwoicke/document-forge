// Register > Features (design 5.4): the feature register. A feature groups Dev requirements for sign-off and the
// developer handshake; it is a linked object, not a level. Proposed groupings come from rules on the register's own
// columns and are never counted as features until a person confirms them. Authors and admins change features;
// reviewers, authors and admins record the sign-off state a person set on the form; everyone reads.
import { useCallback, useEffect, useRef, useState } from 'react';
import { FEATURE_LEDE, type FeaturesPage, type FeatureWriteResult } from '../../../../shared/reqregister-group.ts';
import type { FeatureProposal } from '../../../../shared/reqregister.ts';
import { ApiError, messageOf } from '../../api/client.ts';
import { Callout, Stat } from '../../components/primitives.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import { can, useRole } from '../../store/session.ts';
import { toast } from '../../store/ui.ts';
import { refreshRegisterMode } from './register-mode.ts';
import { featuresApi } from './features-api.ts';
import { countsSentence } from './features-logic.ts';
import { Proposals } from './features-proposals.tsx';
import { FeatureTable } from './features-table.tsx';
import { FeatureDetail } from './features-detail.tsx';
import '../../styles/register-features.css';

/** "Not a feature" hides a proposal for this visit only: kept in memory per project, never stored. */
const hiddenByProject = new Map<string, Set<string>>();

export type Act = (run: () => Promise<FeatureWriteResult>, opts?: { counts?: boolean; open?: string | null; focus?: string }) => Promise<FeatureWriteResult | undefined>;

export interface Rights { edit: boolean; decide: boolean; editWhy?: string; decideWhy?: string }

export default function FeaturesTab({ projectKey }: { projectKey: string }) {
  const role = useRole();
  const [data, setData] = useState<FeaturesPage>();
  const [err, setErr] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(() => new Set(hiddenByProject.get(projectKey) ?? []));
  const host = useRef<HTMLDivElement>(null);
  const ask = useRef(0);

  const rights: Rights = {
    edit: can.edit(role), decide: can.decide(role),
    editWhy: can.edit(role) ? undefined : `Your role is ${role ?? 'unknown'}. Only an author or an admin can change features.`,
    decideWhy: can.decide(role) ? undefined : `Your role is ${role ?? 'unknown'}. Only a reviewer, author or admin can record a sign-off state.`,
  };

  const load = useCallback(async () => {
    const mine = ++ask.current;
    setErr(undefined);
    try { const r = await featuresApi.get(projectKey); if (mine === ask.current) setData(r); }
    catch (e) { if (mine === ask.current) setErr(messageOf(e)); }
  }, [projectKey]);
  useEffect(() => { void load(); }, [load]);

  const focusLater = (sel?: string) => sel && window.setTimeout(() => host.current?.querySelector<HTMLElement>(sel)?.focus(), 60);

  const act: Act = async (run, opts = {}) => {
    setBusy(true);
    try {
      const r = await run();
      setSaid(r.message);
      toast(r.message, 'green');
      if (opts.open !== undefined) setOpenId(opts.open);
      await load();
      if (opts.counts) void refreshRegisterMode(projectKey);
      focusLater(opts.focus);
      return r;
    } catch (e) {
      const m = messageOf(e);
      setSaid(m);
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) { await load(); toast(m, 'amber'); }
      else toast(m, 'red');
      return undefined;
    } finally { setBusy(false); }
  };

  const hide = (p: FeatureProposal) => {
    const next = new Set(hidden); next.add(p.key);
    hiddenByProject.set(projectKey, next); setHidden(next);
    setSaid(`The grouping of ${p.rowIds.length === 1 ? p.rowIds[0] : `${p.rowIds.length} rows`} is hidden for this visit. Nothing was stored.`);
  };
  const unhideAll = () => { hiddenByProject.delete(projectKey); setHidden(new Set()); setSaid('Hidden groupings are shown again.'); };

  if (err) return <div data-testid="register-features"><ErrorState compact title="The features could not be loaded" message={err} onRetry={load} /></div>;
  if (!data) return <div data-testid="register-features"><Loading lines={6} label="Reading the features and working out the proposed groupings" /></div>;

  const c = data.counts;
  const open = data.features.find((f) => f.id === openId);
  return (
    <div className="stack feat" data-testid="register-features" data-project={projectKey} ref={host}>
      <div className="feat-top">
        <p className="feat-lede">{FEATURE_LEDE}</p>
        <div className="feat-stats" data-testid="features-counts">
          <Stat value={c.dev} label="Dev rows" />
          <Stat value={c.inFeature} label="In a feature" tone={c.dev > 0 && c.inFeature === c.dev ? 'green' : undefined} />
          <Stat value={c.notInFeature} label="Not in a feature" tone={c.notInFeature ? 'amber' : undefined} />
        </div>
        <p className="small" data-testid="features-sentence">{countsSentence(c)}</p>
        {!rights.edit && (
          <p className="small muted" data-testid="features-role-note">
            {rights.editWhy} {rights.decide ? 'You can record the sign-off state of a feature.' : 'You can read everything here.'}
          </p>
        )}
        <p className="small feat-said" role="status" aria-live="polite" data-testid="features-said">{said}</p>
      </div>

      {c.dev === 0 && data.features.length === 0 ? (
        <Empty icon="file" title="No Dev rows yet"
          why="A feature holds Dev rows only: rows whose Solution is Dev. Set Solution on the Rows tab (Normalise fixes spellings such as dev or DEV in one click), then come back to see the proposed groupings." />
      ) : (
        <>
          <Proposals projectKey={projectKey} data={data} hidden={hidden} onHide={hide} onUnhideAll={unhideAll} rights={rights} busy={busy} act={act} />
          <FeatureTable projectKey={projectKey} data={data} openId={openId} onOpen={(id) => { setOpenId(id); focusLater('#feat-detail-title'); }} />
          {open ? (
            <FeatureDetail key={open.id} projectKey={projectKey} feature={open} data={data} rights={rights} busy={busy} act={act}
              onClose={() => { const id = open.id; setOpenId(null); focusLater(`[data-feature-open="${id}"]`); }} />
          ) : data.features.length > 0 && (
            <Callout icon="info"><span>Choose a feature in the table to rename it, size it, set its wave, owner and sign-off state, or change its rows.</span></Callout>
          )}
        </>
      )}
    </div>
  );
}
