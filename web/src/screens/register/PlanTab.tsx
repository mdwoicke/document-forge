// Register > Plan (design 13.2, updates 8 and 9): Dev-only sizing, Dev capacity per sprint up to a target date with
// holidays and the year-end break, priority waves and day one. The plan is a forecast worked out in the browser from one
// read (shared/reqregister-plan.ts, the same code the server's tests run). Three what-ifs (add a developer, move the
// date, defer features not needed on day one) change nothing until Confirm; Cancel or leaving the tab drops them.
// Authors and admins save; everyone reads and may try the what-ifs.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  PLAN_LIMITS, buildPlan, notDayOne, planOptions, whatIfDate, whatIfDefer, whatIfDevelopers, type PlanPage, type PlanResult,
  type PlanWriteResult, type WhatIfKind,
} from '../../../../shared/reqregister-plan.ts';
import { ApiError, messageOf } from '../../api/client.ts';
import { Button, Stat } from '../../components/primitives.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import { can, useRole } from '../../store/session.ts';
import { toast } from '../../store/ui.ts';
import { planApi } from './plan-api.ts';
import { OUTCOME_WORD, compareLines, dateText, gapSentence, plural, points } from './plan-logic.ts';
import { CapacityForm, SizingForm, WavesTable } from './plan-inputs.tsx';
import { FeatureTable, SprintTable } from './plan-tables.tsx';
import { registerHref } from './register-shell-logic.ts';
import '../../styles/register-plan.css';

export interface PlanRights { edit: boolean; editWhy?: string }
export type PlanAct = (run: () => Promise<PlanWriteResult>, opts?: { focus?: string }) => Promise<PlanWriteResult | undefined>;

export const PLAN_LEDE = 'A forecast of the Dev work: how many story points the features need against how many the Dev team can take on before the target date. It is a forecast, not a commitment.';

const OUTCOME_TONE = { fits: 'green', 'fits-low': 'amber', 'does-not-fit': 'red', nothing: '' } as const;

export default function PlanTab({ projectKey }: { projectKey: string }) {
  const role = useRole();
  const [data, setData] = useState<PlanPage>();
  const [err, setErr] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState('');
  const [whatIf, setWhatIf] = useState<WhatIfKind | null>(null);
  const [extra, setExtra] = useState(1);
  const [dateChoice, setDateChoice] = useState<'high' | 'low'>('high');
  const host = useRef<HTMLDivElement>(null);
  const ask = useRef(0);
  const rights: PlanRights = { edit: can.edit(role), editWhy: can.edit(role) ? undefined : `Your role is ${role ?? 'unknown'}. Only an author or an admin can save the plan's numbers. You can still try the what-ifs.` };

  const load = useCallback(async () => {
    const mine = ++ask.current;
    setErr(undefined);
    try { const r = await planApi.get(projectKey); if (mine === ask.current) setData(r); }
    catch (e) { if (mine === ask.current) setErr(messageOf(e)); }
  }, [projectKey]);
  useEffect(() => { void load(); }, [load]);

  const focusLater = (sel?: string) => sel && window.setTimeout(() => host.current?.querySelector<HTMLElement>(sel)?.focus(), 60);
  const act: PlanAct = async (run, opts = {}) => {
    setBusy(true);
    try {
      const r = await run();
      setSaid(r.message); toast(r.message, 'green');
      setWhatIf(null);
      await load();
      focusLater(opts.focus);
      return r;
    } catch (e) {
      const m = messageOf(e);
      setSaid(m);
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) { await load(); toast(m, 'amber'); } else toast(m, 'red');
      return undefined;
    } finally { setBusy(false); }
  };

  const opts = data ? planOptions(data) : null;
  const plan = useMemo(() => (data && opts ? buildPlan(data.features, data.sprints, data.sizing.value, opts) : null), [data]); // eslint-disable-line react-hooks/exhaustive-deps

  if (err) return <div data-testid="register-plan"><ErrorState compact title="The plan could not be loaded" message={err} onRetry={load} /></div>;
  if (!data || !plan || !opts) return <div data-testid="register-plan"><Loading lines={6} label="Reading the features, the settings and the sprint calendar" /></div>;

  const deferredOn = !!data.capacity.value.deferNotDayOne;
  const tone = OUTCOME_TONE[plan.outcome];
  return (
    <div className="stack plan" data-testid="register-plan" data-project={projectKey} ref={host}>
      <div className="plan-top">
        <p className="plan-lede">{PLAN_LEDE}</p>
        <details className="plan-help" data-testid="plan-help">
          <summary>How to read this plan</summary>
          <ul>
            <li><b>Demand</b> is the Dev work the features need, in story points. Only features are planned, and a feature holds Dev requirements only. Each feature&apos;s T-shirt size becomes a low and a high number of points.</li>
            <li><b>The range</b> runs from the low numbers (every feature at the bottom of its size&apos;s range) to the high numbers (every feature at the top). The truth is usually in between.</li>
            <li><b>Capacity</b> is how many points the Dev team can take on: developers x points per developer per sprint, less federal holidays and the year-end break. Only sprints that end on or before the target date count towards it.</li>
            <li><b>The gap</b> is how many points, and how many sprints, the work runs past the target date.</li>
            <li><b>The what-ifs</b> try a change without saving it: add a developer, move the target date, or defer features the team marked as not needed on day one. Nothing is saved until you press Confirm.</li>
            <li><b>Waves</b> set the order: wave 1 first. Within a wave, features needed on day one go first.</li>
            <li>Words, not colours, carry every state: Fits, Fits only on the low numbers, Does not fit.</li>
          </ul>
        </details>
      </div>

      {data.features.length === 0 ? (
        <Empty icon="file" title="No features to plan yet"
          why={<>The plan places features, and a feature groups Dev rows. Confirm features on the <a href={registerHref(projectKey, 'features')}>Features</a> tab and give each a T-shirt size, then come back. The numbers below can be set already.</>} />
      ) : (
        <section className={`card plan-summary ${tone}`} aria-labelledby="plan-sum-h" data-testid="plan-summary">
          <div className="plan-sum-head">
            <h3 id="plan-sum-h">Demand against capacity</h3>
            <span className={`plan-outcome ${tone}`} data-testid="plan-outcome">{OUTCOME_WORD[plan.outcome]}</span>
          </div>
          <div className="plan-stats">
            <Stat value={`${plan.demand.low === plan.demand.high ? plan.demand.low : `${plan.demand.low} to ${plan.demand.high}`}`} label="Demand in points" />
            <Stat value={plan.capacityToTarget} label={`Capacity by ${dateText(opts.targetDate)}`} />
            <Stat value={plan.gapPoints.high === 0 ? 0 : plan.gapPoints.low === plan.gapPoints.high ? plan.gapPoints.high : `${plan.gapPoints.low} to ${plan.gapPoints.high}`} label="Points short" tone={plan.gapPoints.high > 0 ? 'amber' : undefined} />
            <Stat value={plan.notSized.length} label="Features not sized" tone={plan.notSized.length ? 'amber' : undefined} />
          </div>
          <p className="plan-gap" data-testid="plan-gap">{gapSentence(data, plan, opts.targetDate)}</p>
          {!rights.edit && <p className="small muted" data-testid="plan-role-note">{rights.editWhy}</p>}
        </section>
      )}
      <p className="small plan-said" role="status" aria-live="polite" data-testid="plan-said">{said}</p>

      {data.features.length > 0 && (
        <WhatIfs page={data} plan={plan} kind={whatIf} setKind={(k) => { setWhatIf(k); setExtra(1); setDateChoice('high'); setSaid(k ? 'Trying a what-if. Nothing is saved until you press Confirm.' : 'What-if cancelled. Nothing was saved.'); }}
          extra={extra} setExtra={setExtra} dateChoice={dateChoice} setDateChoice={setDateChoice} rights={rights} busy={busy} deferredOn={deferredOn}
          confirm={(body) => act(() => planApi.settings(projectKey, { ...body, rev: data.rev }), { focus: '#plan-whatif-h' })} />
      )}

      <div className="plan-inputs">
        <CapacityForm projectKey={projectKey} page={data} rights={rights} busy={busy} act={act} />
        <SizingForm projectKey={projectKey} page={data} rights={rights} busy={busy} act={act} />
      </div>

      {data.features.length > 0 && (
        <>
          <SprintTable page={data} plan={plan} />
          <FeatureTable projectKey={projectKey} page={data} plan={plan} ids={plan.order} testid="plan-planned" rights={rights} busy={busy} act={act}
            title="Planned features" intro="In the order they are placed. Set a feature's own wave to move it ahead of or behind its capability, and say whether it is needed on day one. An empty wave box takes the capability's wave." />
          <FeatureTable projectKey={projectKey} page={data} plan={plan} ids={plan.deferred} testid="plan-deferred" rights={rights} busy={busy} act={act}
            title="Deferred: not needed on day one" intro={deferredOn ? 'The team confirmed deferring the features not needed on day one, so these are left out of the demand. Set Day one to Yes to bring one back.' : 'Nothing is deferred. Confirm the what-if "Defer features not needed on day one" to leave the features marked No out of the demand.'} />
          <FeatureTable projectKey={projectKey} page={data} plan={plan} ids={plan.notSized} testid="plan-notsized" rights={rights} busy={busy} act={act}
            title="Not sized: left out of the demand" intro="A feature with no T-shirt size is never counted, so the demand above does not include these. Give each a size on the Features tab." />
        </>
      )}

      <WavesTable projectKey={projectKey} page={data} rights={rights} busy={busy} act={act} />
    </div>
  );
}

function WhatIfs({ page, plan, kind, setKind, extra, setExtra, dateChoice, setDateChoice, rights, busy, deferredOn, confirm }: {
  page: PlanPage; plan: PlanResult; kind: WhatIfKind | null; setKind: (k: WhatIfKind | null) => void; extra: number; setExtra: (n: number) => void;
  dateChoice: 'high' | 'low'; setDateChoice: (c: 'high' | 'low') => void; rights: PlanRights; busy: boolean; deferredOn: boolean;
  confirm: (body: { developers?: number; targetDate?: string; deferNotDayOne?: boolean }) => Promise<unknown>;
}) {
  const o = planOptions(page);
  const waiting = notDayOne(page.features);
  const deferWhy = deferredOn || waiting.length ? undefined : 'No sized feature is marked "No, can wait" for day one. Set that on a feature below first.';
  const maxExtra = Math.min(PLAN_LIMITS.maxAddDevelopers, PLAN_LIMITS.maxDevelopers - o.developers);
  let after: PlanResult | null = null; let writes: { developers?: number; targetDate?: string; deferNotDayOne?: boolean } | null = null; let text = ''; let noConfirm: string | undefined;
  if (kind === 'developers') {
    const w = whatIfDevelopers(page.features, page.sprints, page.sizing.value, o, extra);
    after = w.plan; writes = w.writes;
    text = `With ${plural(w.writes.developers, 'developer')} instead of ${o.developers}. Confirm saves developers as ${w.writes.developers}; nothing else changes.`;
  } else if (kind === 'date') {
    const w = whatIfDate(page.features, page.sprints, page.sizing.value, o);
    const chosen = dateChoice === 'high' ? w.high : w.low;
    after = dateChoice === 'high' ? w.planHigh : w.planLow;
    writes = chosen ? { targetDate: chosen } : null;
    noConfirm = chosen ? (chosen === o.targetDate ? 'That is the target date already.' : undefined) : `On the ${dateChoice} numbers the work does not finish within the ${page.sprints.length} sprints worked out, so there is no date to offer.`;
    text = `The earliest sprint end at which the work fits: ${w.high ? dateText(w.high) : 'none within the sprints worked out'} on the high numbers, ${w.low ? dateText(w.low) : 'none within the sprints worked out'} on the low numbers. Confirm saves the chosen date as the target date; nothing else changes.`;
  } else if (kind === 'defer') {
    const w = whatIfDefer(page.features, page.sprints, page.sizing.value, o);
    after = w.plan; writes = w.writes;
    text = deferredOn
      ? `Bring back the ${plural(plan.deferred.length, 'deferred feature')}: they count in the demand again. Confirm saves that; nothing else changes.`
      : `Leave out the ${plural(waiting.length, 'feature')} marked "No, can wait" for day one (${waiting.slice(0, 8).join(', ')}${waiting.length > 8 ? ` and ${waiting.length - 8} more` : ''}). They are listed apart as deferred. Confirm saves that; nothing else changes.`;
  }
  const btn = (k: WhatIfKind, label: string, why?: string) => (
    <Button aria-pressed={kind === k} variant={kind === k ? 'primary' : 'default'} disabled={busy} disabledReason={why} onClick={() => setKind(kind === k ? null : k)} data-testid={`plan-whatif-${k}`}>{label}</Button>
  );
  return (
    <section className="card plan-section plan-whatifs" aria-labelledby="plan-whatif-h" data-testid="plan-whatifs">
      <h3 id="plan-whatif-h" tabIndex={-1}>What if</h3>
      <p className="small">{plan.outcome === 'fits' ? 'The work fits by the target date. You can still try a change.' : 'Try a change to close the gap. Nothing is saved until you press Confirm, and Cancel or leaving this tab drops it.'}</p>
      <div className="plan-whatif-btns" role="group" aria-label="What-ifs">
        {btn('developers', 'Add a developer')}
        {btn('date', 'Move the date')}
        {btn('defer', deferredOn ? 'Bring deferred features back' : 'Defer features not needed on day one', deferWhy)}
      </div>
      {kind && (
        <div className="plan-whatif" data-testid="plan-whatif-panel" data-kind={kind}>
          <p className="plan-whatif-note"><b>Trying a what-if: not saved.</b> {text}</p>
          {kind === 'developers' && (
            <div className="plan-stepper" role="group" aria-label="Developers to add">
              <Button size="sm" aria-label="One developer fewer" disabled={extra <= 1} onClick={() => setExtra(extra - 1)}>-</Button>
              <label htmlFor="plan-extra" className="small">Developers to add</label>
              <input id="plan-extra" className="input sm plan-num" type="number" min={1} max={maxExtra} value={extra}
                onChange={(e) => setExtra(Math.max(1, Math.min(maxExtra, Math.floor(Number(e.target.value) || 1))))} data-testid="plan-extra" />
              <Button size="sm" aria-label="One developer more" disabled={extra >= maxExtra} onClick={() => setExtra(extra + 1)}>+</Button>
            </div>
          )}
          {kind === 'date' && (
            <fieldset className="plan-choice">
              <legend className="small">Which date to save</legend>
              <label><input type="radio" name="plan-date" checked={dateChoice === 'high'} onChange={() => setDateChoice('high')} /> When the high numbers fit (safer)</label>
              <label><input type="radio" name="plan-date" checked={dateChoice === 'low'} onChange={() => setDateChoice('low')} /> When the low numbers fit</label>
            </fieldset>
          )}
          {after && (
            <table className="table plan-compare" data-testid="plan-compare">
              <caption className="sr-only">The plan as it stands and with this change</caption>
              <thead><tr><th scope="col"><span className="sr-only">Measure</span></th><th scope="col">As it stands</th><th scope="col">With this change</th></tr></thead>
              <tbody>
                {compareLines(plan, after, page.sprints).map((l) => <tr key={l.label}><th scope="row">{l.label}</th><td>{l.before}</td><td>{l.after}</td></tr>)}
                {kind === 'date' && writes?.targetDate && <tr><th scope="row">Target date</th><td>{dateText(o.targetDate)}</td><td>{dateText(writes.targetDate)}</td></tr>}
              </tbody>
            </table>
          )}
          <div className="plan-actions">
            <Button variant="primary" icon="check" disabled={busy || !writes} disabledReason={rights.editWhy ?? noConfirm} onClick={() => writes && void confirm(writes)} data-testid="plan-whatif-confirm">Confirm</Button>
            <Button onClick={() => setKind(null)} data-testid="plan-whatif-cancel">Cancel</Button>
            {after && <span className="small muted">With this change: {OUTCOME_WORD[after.outcome]}, {points(after.capacityToTarget)} of capacity by the target.</span>}
          </div>
        </div>
      )}
    </section>
  );
}
