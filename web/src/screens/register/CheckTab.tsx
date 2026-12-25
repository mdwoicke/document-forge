// Register > Check: the Jira debt check (design 4.2 to 4.4). The gate banner, then one section per rule that has
// findings, errors first, each with what the rule means, its count, its fix where there is one and its rows as links.
// Dismissed findings sit in a closed section with the role, the date, the reason and Put back. Rules only: no model.
// Cell text is shown as text only (React escapes it). Fixes call the existing row routes; after each the check is read
// again and the result is announced.
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { SOLUTIONS, type Finding } from '../../../../shared/reqregister.ts';
import { ApiError, MOCK } from '../../api/client.ts';
import { Button } from '../../components/primitives.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Empty, ErrorState, Loading } from '../../components/states.tsx';
import { useRole } from '../../store/session.ts';
import { checkApi } from './check-api.ts';
import {
  PAGE, MAX_REASON, countWords, dateOnly, fixLabel, fixResult, reasonProblem, rowHref, sectionsOf, whyNot, windowed,
  type CheckReport, type CheckSection, type Role,
} from './check-logic.ts';
import { GateBanner } from './GateBanner.tsx';
import { refreshRegisterMode } from './register-mode.ts';
import { registerHref } from './register-shell-logic.ts';
import '../../styles/register-check.css';

type Busy = string | null;

export default function CheckTab({ projectKey }: { projectKey: string }) {
  const role = useRole() as Role | undefined;
  const [report, setReport] = useState<CheckReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [said, setSaid] = useState('');
  const [problem, setProblem] = useState('');
  const [showDismissed, setShowDismissed] = useState(false);
  const saidRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await checkApi.get(projectKey);
      setReport(r);
      setError(null);
      return r;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    }
  }, [projectKey]);

  useEffect(() => { void load(); }, [load]);

  /** Runs a change, reads the check again and says what happened. A 409 reloads and says so. */
  const act = async (id: string, fn: () => Promise<{ count: number; report?: CheckReport }>, say: (count: number, r: CheckReport) => string, rowsChanged: boolean) => {
    setBusy(id);
    setProblem('');
    try {
      const out = await fn();
      const fresh = out.report ?? (await checkApi.get(projectKey));
      setReport(fresh);
      setSaid(say(out.count, fresh));
      if (rowsChanged) void refreshRegisterMode(projectKey);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (e instanceof ApiError && e.status === 409) {
        await load();
        setProblem(`${msg}`);
      } else {
        setProblem(msg);
      }
      setSaid(`Nothing was changed. ${msg}`);
    } finally {
      setBusy(null);
      // The control that was pressed is often gone with its finding: then focus moves to the result line.
      requestAnimationFrame(() => {
        const a = document.activeElement;
        if (!a || a === document.body || !a.isConnected) saidRef.current?.focus();
      });
    }
  };

  if (error && !report) {
    return (
      <div data-testid="register-check" className="reg-check">
        <ErrorState title="The check could not be loaded" message={error} onRetry={() => void load()} />
      </div>
    );
  }
  if (!report) {
    return <div data-testid="register-check" className="reg-check"><Loading lines={6} label="Running the check" /></div>;
  }
  if (!report.hasRegister) {
    return (
      <div data-testid="register-check" className="reg-check">
        <Empty icon="rules" title="There is nothing to check yet"
          why="The check looks at the rows of an imported register. Import the register on Set up first; the check then runs on its own."
          action={<a className="btn primary" href={registerHref(projectKey, 'setup')}>Go to Set up</a>} />
      </div>
    );
  }

  const r = report;
  const sections = sectionsOf(r.open);
  const fixWhy = whyNot('fix', role);
  const dismissWhy = whyNot('dismiss', role);
  const ackWhy = whyNot('acknowledge', role);

  const acknowledge = () => act('ack', () => checkApi.acknowledge(projectKey, r.gate.warningsHash ?? ''), (n, fresh) => fixResult('acknowledge', n, fresh.gate), false);

  return (
    <div data-testid="register-check" className="reg-check">
      <div className="reg-check-top">
        <div>
          <h2 className="reg-sr">Jira debt check</h2>
          <p>
            The check reads every row that goes to Jira and lists what would leave debt there: errors that block the Jira file and
            warnings a person must look at. It uses rules only; no model reads the register. Rows left out of Jira are not checked.
          </p>
        </div>
        <div className="reg-check-actions">
          {MOCK
            ? <Button icon="file" disabledReason="The offline preview has no file to download.">Download the check as Excel</Button>
            : <a className="btn" href={checkApi.exportUrl(projectKey)} download data-testid="register-check-download"><Icon name="file" />Download the check as Excel</a>}
        </div>
      </div>

      <GateBanner gate={r.gate} projectKey={projectKey} onAcknowledge={acknowledge} busy={busy === 'ack'} acknowledgeDisabledReason={ackWhy} />

      <ul className="reg-check-counts" aria-label="Counts">
        <li><strong>{r.counts.checked.toLocaleString('en-GB')}</strong> rows checked</li>
        <li><strong>{r.counts.excluded.toLocaleString('en-GB')}</strong> left out of Jira, not checked</li>
        <li><strong>{r.counts.errors.toLocaleString('en-GB')}</strong> {r.counts.errors === 1 ? 'error' : 'errors'}</li>
        <li><strong>{r.counts.warnings.toLocaleString('en-GB')}</strong> open {r.counts.warnings === 1 ? 'warning' : 'warnings'}</li>
        <li><strong>{r.counts.dismissed.toLocaleString('en-GB')}</strong> dismissed</li>
      </ul>

      <div className="reg-live" role="status" aria-live="polite" tabIndex={-1} ref={saidRef} data-testid="register-check-said">{said}</div>
      {problem && <div className="callout red" role="alert"><Icon name="alert" /><div>{problem}</div></div>}

      {sections.length === 0 ? (
        <div className="reg-nothing" data-testid="register-check-nothing">
          <span className="reg-gate-icon" aria-hidden="true"><Icon name="check" size={20} /></span>
          <div>
            <p><strong>Nothing to fix</strong></p>
            <p>No errors and no open warnings. {r.counts.dismissed ? 'The dismissed findings are listed below. ' : ''}The Jira file can be made on the Jira file tab.</p>
          </div>
        </div>
      ) : (
        <>
          <p className="reg-check-legend">
            <span><span className="reg-sev error">Error</span> blocks the Jira file until it is fixed.</span>
            <span><span className="reg-sev warning">Warning</span> needs a look; once errors are fixed, the open warnings are acknowledged together.</span>
          </p>
          <div className="reg-check-sections">
            {sections.map((s) => (
              <RuleSection key={s.rule} section={s} report={r} projectKey={projectKey} busy={busy} fixWhy={fixWhy} dismissWhy={dismissWhy} act={act} />
            ))}
          </div>
        </>
      )}

      <section className="reg-dismissed" aria-labelledby="reg-dismissed-h">
        <h3 id="reg-dismissed-h" style={{ margin: 0, fontSize: 'var(--fs-md)' }}>
          <button type="button" className="reg-fold" aria-expanded={showDismissed} onClick={() => setShowDismissed((v) => !v)} data-testid="register-check-dismissed-toggle">
            <Icon name={showDismissed ? 'chevronDown' : 'chevronRight'} />Dismissed ({r.dismissed.length})
          </button>
        </h3>
        {showDismissed && (r.dismissed.length === 0
          ? <p className="muted">Nothing is dismissed. A near-duplicate, a row that reads like another capability, a name in a data column, a partly struck capability or a partly struck requirement can be dismissed with a reason.</p>
          : (
            <ul className="reg-findings">
              {r.dismissed.map((f) => (
                <li key={f.key} className="reg-finding" data-testid="register-dismissed-item">
                  <div className="reg-finding-head">
                    <span className="reg-finding-msg">{f.message}</span>
                    <Button size="sm" icon="restore" disabledReason={dismissWhy} disabled={!!busy}
                      onClick={() => act(`restore:${f.key}`, () => checkApi.restore(projectKey, f.key), (n, fresh) => fixResult('restore', n, fresh.gate), false)}>
                      Put back
                    </Button>
                  </div>
                  <RowLinks ids={f.rowIds} report={r} projectKey={projectKey} />
                  <p className="reg-dismissed-why">Dismissed by the {f.dismissal.byRole} role on {dateOnly(f.dismissal.at)}. Reason: {f.dismissal.reason}</p>
                </li>
              ))}
            </ul>
          ))}
      </section>
    </div>
  );
}

type Act = (id: string, fn: () => Promise<{ count: number; report?: CheckReport }>, say: (count: number, r: CheckReport) => string, rowsChanged: boolean) => Promise<void>;

function RuleSection({ section: s, report: r, projectKey, busy, fixWhy, dismissWhy, act }: {
  section: CheckSection; report: CheckReport; projectKey: string; busy: Busy; fixWhy?: string; dismissWhy?: string; act: Act;
}) {
  const [shown, setShown] = useState(PAGE);
  const hid = useId();
  const w = windowed(s.findings, shown);
  const spelling = s.rule === 'solution-spelling' ? s.findings[0] : undefined;
  return (
    <section className={`reg-sec ${s.severity}`} aria-labelledby={hid} data-testid={`register-check-section-${s.rule}`}>
      <div className="reg-sec-head">
        <h3 id={hid}>{s.title}</h3>
        <span className={`reg-sev ${s.severity}`}>{s.severity === 'error' ? 'Error' : 'Warning'}</span>
        <span className="small muted">{countWords(s.findings.length, 'finding')}, {countWords(s.rowCount, 'row')}</span>
      </div>
      <p className="reg-sec-meaning">{s.meaning}</p>
      <p className="reg-sec-todo">What to do: {s.action}</p>
      {spelling?.fix?.kind === 'normalise' && (
        <div className="reg-fix">
          <Button variant="primary" icon="check" disabledReason={fixWhy} disabled={!!busy} data-testid="register-fix-normalise"
            onClick={() => act('normalise', () => checkApi.normalise(projectKey, r.rev), (n, fresh) => fixResult('normalise', n, fresh.gate), true)}>
            {busy === 'normalise' ? 'Normalising...' : fixLabel(spelling)}
          </Button>
          <span className="small muted">Rewrites the Solution to Dev, Config or Business Process on these rows only. Audited.</span>
        </div>
      )}
      <ul className="reg-findings">
        {w.items.map((f) => (
          <FindingItem key={f.key} f={f} report={r} projectKey={projectKey} busy={busy} fixWhy={fixWhy} dismissWhy={dismissWhy} act={act} />
        ))}
      </ul>
      {w.more > 0 && (
        <Button size="sm" className="reg-more" onClick={() => setShown((n) => n + PAGE)}>
          Show {w.next} more ({w.more.toLocaleString('en-GB')} not shown)
        </Button>
      )}
    </section>
  );
}

function FindingItem({ f, report: r, projectKey, busy, fixWhy, dismissWhy, act }: {
  f: Finding; report: CheckReport; projectKey: string; busy: Busy; fixWhy?: string; dismissWhy?: string; act: Act;
}) {
  const [solution, setSolution] = useState<string>('Dev');
  const [target, setTarget] = useState<string>('');
  const [dismissing, setDismissing] = useState(false);
  const [reason, setReason] = useState('');
  const [reasonErr, setReasonErr] = useState('');
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const ids = useId();
  const backToOpener = useRef(false);
  useEffect(() => {
    if (dismissing) reasonRef.current?.focus();
    else if (backToOpener.current) { backToOpener.current = false; openerRef.current?.focus(); }
  }, [dismissing]);
  const cancel = () => { backToOpener.current = true; setDismissing(false); };

  const submitDismiss = () => {
    const p = reasonProblem(reason);
    if (p) { setReasonErr(p); reasonRef.current?.focus(); return; }
    void act(`dismiss:${f.key}`, () => checkApi.dismiss(projectKey, f.key, reason.trim()), (n, fresh) => fixResult('dismiss', n, fresh.gate), false);
  };

  return (
    <li className="reg-finding" data-testid="register-finding" data-rule={f.rule}>
      <div className="reg-finding-head">
        <span className="reg-finding-msg">{f.message}</span>
      </div>
      <RowLinks ids={f.rowIds} report={r} projectKey={projectKey} />
      <div className="reg-finding-actions">
        {f.fix?.kind === 'set-solution' && (() => {
          const fix = f.fix;
          return (
            <span className="reg-fix">
              <label htmlFor={`${ids}-sol`}>{fixLabel(f)}</label>
              <select id={`${ids}-sol`} className="select" value={solution} onChange={(e) => setSolution(e.target.value)} disabled={!!fixWhy}>
                {SOLUTIONS.map((s) => <option key={s} value={s}>{s}</option>)}
                <option value="">Blank</option>
              </select>
              <Button size="sm" variant="primary" disabledReason={fixWhy} disabled={!!busy} data-testid="register-fix-set-solution"
                onClick={() => act(`set:${f.key}`, () => checkApi.setSolutionFromText(projectKey, fix.fromText, solution, r.rev), (n, fresh) => fixResult('set-solution', n, fresh.gate), true)}>
                Set
              </Button>
            </span>
          );
        })()}
        {f.fix?.kind === 'exclude' && (
          <span className="reg-fix">
            <Button size="sm" disabledReason={fixWhy} disabled={!!busy} data-testid="register-fix-exclude"
              onClick={() => act(`exclude:${f.key}`, () => checkApi.decide(projectKey, f.rowIds, 'exclude', r.rev), (n, fresh) => fixResult('exclude', n, fresh.gate), true)}>
              Leave out of Jira
            </Button>
          </span>
        )}
        {f.fix?.kind === 'decide' && (
          <span className="reg-fix">
            <Button size="sm" disabledReason={fixWhy} disabled={!!busy} data-testid="register-fix-exclude"
              onClick={() => act(`exclude:${f.key}`, () => checkApi.decide(projectKey, f.rowIds, 'exclude', r.rev), (n, fresh) => fixResult('exclude', n, fresh.gate), true)}>
              Leave out of Jira
            </Button>
            <label htmlFor={`${ids}-mv`} className="small">or move to</label>
            <select id={`${ids}-mv`} className="select" value={target} onChange={(e) => setTarget(e.target.value)} disabled={!!fixWhy}>
              <option value="">Choose a capability</option>
              {r.moveTargets.map((t) => <option key={t.number} value={t.number}>{t.number} {t.title}</option>)}
            </select>
            <Button size="sm" disabledReason={fixWhy ?? (target ? undefined : 'Choose a capability to move to first.')} disabled={!!busy} data-testid="register-fix-move"
              onClick={() => act(`move:${f.key}`, () => checkApi.decide(projectKey, f.rowIds, 'move', r.rev, { capability: target }), (n, fresh) => fixResult('move', n, fresh.gate), true)}>
              Move
            </Button>
          </span>
        )}
        {f.dismissible && !dismissing && (
          <Button ref={openerRef} size="sm" variant="ghost" disabledReason={dismissWhy} disabled={!!busy} onClick={() => { setDismissing(true); setReasonErr(''); }} data-testid="register-dismiss-open">
            Dismiss with a reason
          </Button>
        )}
      </div>
      {dismissing && (
        <div className="reg-dismiss-form" role="group" aria-label="Dismiss this finding">
          <label htmlFor={`${ids}-why`} className="small" style={{ width: '100%' }}>
            Why does this not need fixing? (shown to everyone with the role that dismissed it; at most {MAX_REASON} characters)
          </label>
          <textarea id={`${ids}-why`} ref={reasonRef} className="input" value={reason} maxLength={MAX_REASON + 50}
            aria-invalid={!!reasonErr} aria-describedby={reasonErr ? `${ids}-err` : undefined}
            onChange={(e) => { setReason(e.target.value); setReasonErr(''); }}
            onKeyDown={(e) => { if (e.key === 'Escape') cancel(); }} data-testid="register-dismiss-reason" />
          <Button size="sm" variant="primary" disabled={!!busy} onClick={submitDismiss} data-testid="register-dismiss-confirm">Dismiss</Button>
          <Button size="sm" variant="ghost" onClick={cancel}>Cancel</Button>
          {reasonErr && <p id={`${ids}-err`} className="small" style={{ color: 'var(--red)', width: '100%', margin: 0 }}>{reasonErr}</p>}
        </div>
      )}
    </li>
  );
}

function RowLinks({ ids, report: r, projectKey }: { ids: string[]; report: CheckReport; projectKey: string }) {
  const [shown, setShown] = useState(PAGE);
  if (!ids.length) return null;
  const w = windowed(ids, shown);
  return (
    <>
    <ul className="reg-finding-rows" aria-label={`Rows (${countWords(ids.length, 'row')})`}>
      {w.items.map((id) => {
        const ref = r.rows[id];
        return (
          <li key={id} style={{ listStyle: 'none' }}>
            <a className="reg-row-link" href={rowHref(projectKey, id)}>{id}</a>{' '}
            {ref && <span className="reg-row-ref">{ref.sheet} row {ref.rowNo}{ref.capability ? `, ${ref.capability}` : ', no capability'}</span>}
            {ref?.text && <span className="reg-row-text">{': '}{ref.text}</span>}
          </li>
        );
      })}
    </ul>
    {w.more > 0 && (
      <Button size="sm" className="reg-more" onClick={() => setShown((n) => n + PAGE)}>
        Show {w.next} more rows ({w.more.toLocaleString('en-GB')} not shown)
      </Button>
    )}
    </>
  );
}
